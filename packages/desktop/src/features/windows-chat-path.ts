import { open, realpath, stat } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import { win32 } from "node:path";
import { clipboard, dialog, shell, type IpcMainInvokeEvent } from "electron";
import {
  imagePreviewMimeTypeForExtension,
  isSystemMediaFilePath,
  MAX_LOCAL_IMAGE_PREVIEW_BYTES,
  MAX_LOCAL_TEXT_PREVIEW_BYTES,
} from "@omp-desktop/protocol/path-utils";
import { getMainWindowDocumentVersion, getMainWindows } from "../window/main-windows.js";
import { getWindowsChatPathCopy, type WindowsChatPathCopy } from "./windows-chat-path-copy.js";

const INSTALLERS: Record<string, true> = { ".exe": true, ".msi": true, ".msix": true };
const TEXT_DOCUMENT = /\.(?:md|markdown|txt)$/i;
const DOCUMENTS: Record<string, true> = {
  ".7z": true,
  ".doc": true,
  ".docx": true,
  ".gif": true,
  ".jpeg": true,
  ".jpg": true,
  ".pdf": true,
  ".png": true,
  ".rar": true,
  ".tar": true,
  ".webp": true,
  ".xls": true,
  ".xlsx": true,
  ".xz": true,
  ".zip": true,
};

interface ResolvedChatPath {
  target: string;
  info: BigIntStats;
}

type ChatPathPrompt = "confirm" | "redirected" | "blocked" | "failed";

function classifyChatPath(
  source: string,
  { target, info }: ResolvedChatPath,
): ChatPathPrompt | "document" | "html" {
  // A directly named Downloads file is allowed. An alias to it (even from inside the
  // workspace) is not the same user action: only offer to locate or copy its real path.
  if (win32.resolve(source).toLowerCase() !== target.toLowerCase()) return "redirected";
  if (info.isDirectory()) return "document";
  const extension = win32.extname(target).toLowerCase();
  if (INSTALLERS[extension] === true) return "confirm";
  if (extension === ".html" || extension === ".htm") return "html";
  return DOCUMENTS[extension] === true || isSystemMediaFilePath(target) ? "document" : "blocked";
}

function isDrivePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-z]:[\\/]/i.test(value) &&
    // Do not pass alternate streams, device names, or ambiguous Win32 spellings to the shell.
    !/[:<>"|?*\p{Cc}\p{Bidi_Control}]/u.test(value.slice(2)) &&
    value
      .slice(3)
      .split(/[\\/]/)
      .every(
        (part) =>
          !/[. ]$/.test(part) && !/^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(part),
      )
  );
}

async function inspectPath(source: string): Promise<ResolvedChatPath | null> {
  const target = await realpath(source);
  if (!isDrivePath(target)) return null;
  const info = await stat(target, { bigint: true });
  if (!info.isFile() && !info.isDirectory()) return null;
  return { target, info };
}

function sameFile(before: BigIntStats, after: BigIntStats): boolean {
  return (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.ctimeNs === after.ctimeNs &&
    before.mtimeNs === after.mtimeNs &&
    before.size === after.size
  );
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function readChatPreview(
  source: string,
  { target, info }: ResolvedChatPath,
  copy: WindowsChatPathCopy,
  isCurrent: () => boolean,
) {
  if (win32.resolve(source).toLowerCase() !== target.toLowerCase()) {
    throw new Error(copy.redirected);
  }
  const image = imagePreviewMimeTypeForExtension(win32.extname(target)) !== undefined;
  if (!info.isFile() || (!image && !TEXT_DOCUMENT.test(target))) {
    return { error: "unsupported" as const };
  }
  const limit = image ? MAX_LOCAL_IMAGE_PREVIEW_BYTES : MAX_LOCAL_TEXT_PREVIEW_BYTES;
  if (info.size > limit) return { error: image ? "imageTooLarge" : "tooLarge" } as const;
  const handle = await open(target, "r");
  try {
    const before = await handle.stat({ bigint: true });
    if (!sameFile(info, before)) throw new Error(copy.changed);
    const bytes = new Uint8Array(Number(before.size));
    const { bytesRead } = await handle.read({ buffer: bytes, length: bytes.length, position: 0 });
    if (bytesRead !== bytes.length || !sameFile(before, await handle.stat({ bigint: true }))) {
      throw new Error(copy.changed);
    }
    return isCurrent() ? { bytes } : undefined;
  } finally {
    await handle.close();
  }
}

async function promptForPathAction(
  owner: Electron.BrowserWindow,
  source: string,
  { target, info }: ResolvedChatPath,
  prompt: ChatPathPrompt,
  copy: WindowsChatPathCopy,
  isCurrent: () => boolean,
): Promise<void> {
  const opensFile = prompt === "confirm";
  // Renderer supplies neither the display path, the warning text, nor the chosen action.
  const { response } = await dialog.showMessageBox(owner, {
    type: "warning",
    message: copy[prompt],
    detail: target,
    buttons: [opensFile ? copy.run : copy.copy, copy.reveal, copy.cancel],
    defaultId: 2,
    cancelId: 2,
    noLink: true,
  });
  if (!isCurrent() || (response !== 0 && response !== 1)) return;
  if (!opensFile && response === 0) {
    clipboard.writeText(target);
    return;
  }
  const current = await inspectPath(source).catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
  if (!isCurrent()) return;
  if (current?.target !== target) throw new Error(copy.changed);
  if (response === 1) {
    shell.showItemInFolder(target);
    return;
  }
  if (!current.info.isFile() || !sameFile(info, current.info)) throw new Error(copy.changed);
  // Use the Windows shell with the exact approved path, without spawning an installer
  // directly, elevating it, or bypassing Windows security prompts.
  const error = await shell.openPath(target);
  if (error) throw new Error(error);
}

export function createWindowsChatPathHandler(
  openDocument: (target: string, html: boolean) => Promise<void>,
) {
  const prompting = new WeakSet<Electron.WebContents>();
  return async (
    event: IpcMainInvokeEvent,
    input: unknown,
  ): Promise<
    | { bytes: Uint8Array<ArrayBuffer> }
    | { error: "unsupported" | "tooLarge" | "imageTooLarge" }
    | void
  > => {
    const { sender, senderFrame } = event;
    const owner = getMainWindows().find((window) => window.webContents === sender);
    if (!owner || !senderFrame || senderFrame !== sender.mainFrame) {
      throw new Error("Chat file opening is restricted to the main application window");
    }
    const version = getMainWindowDocumentVersion(owner);
    const isCurrent = () =>
      !sender.isDestroyed() &&
      senderFrame === sender.mainFrame &&
      version === getMainWindowDocumentVersion(owner);
    if (!input || typeof input !== "object") throw new Error("Invalid chat file path");
    const { path: source, locale, preview } = input as Record<string, unknown>;
    const copy = getWindowsChatPathCopy(locale);
    if (!isDrivePath(source)) throw new Error(copy.invalid);

    const resolved = await inspectPath(source).catch((error: unknown) => {
      if (isMissing(error)) throw new Error(copy.missing);
      throw error;
    });
    if (!resolved) throw new Error(copy.invalid);
    if (!isCurrent()) return;
    if (preview === true) return readChatPreview(source, resolved, copy, isCurrent);

    const kind = classifyChatPath(source, resolved);
    let prompt: ChatPathPrompt;
    if (kind === "document" || kind === "html") {
      try {
        await openDocument(resolved.target, kind === "html");
        return;
      } catch {
        prompt = "failed";
      }
    } else {
      prompt = kind;
    }

    if (!isCurrent() || prompting.has(sender)) return;
    prompting.add(sender);
    try {
      await promptForPathAction(owner, source, resolved, prompt, copy, isCurrent);
    } finally {
      prompting.delete(sender);
    }
  };
}
