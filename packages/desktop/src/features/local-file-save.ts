import { randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { link, lstat, open, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { types } from "node:util";
import { app, dialog, ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import {
  getMainWindowDocumentVersion,
  getMainWindows,
  isMainWindowSender,
} from "../window/main-windows.js";

const MAX_SAVE_BYTES = 50 * 1024 * 1024;
const SAVE_TIMEOUT_MS = 10 * 60 * 1000;

function suggestedName(input: unknown): string {
  if (typeof input !== "string") return "file";
  const name = input
    .slice(Math.max(input.lastIndexOf("/"), input.lastIndexOf("\\")) + 1)
    .replace(/^[a-z]:/i, "")
    .replace(/[\p{Cc}<>:"|?*]/gu, "")
    .trim()
    .replace(/[. ]+$/, "");
  if (!name || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(name)) return "file";
  return name;
}

interface SaveDestination {
  id: string;
  path: string;
  original: BigIntStats | null;
  expires: number;
}

class SaveConflict extends Error {}

function throwSaveError(error: unknown): never {
  // Native filesystem errors include the private destination path.
  throw new Error(error instanceof SaveConflict ? "FILE_SAVE_CONFLICT" : "FILE_SAVE_FAILED");
}

async function snapshot(path: string): Promise<BigIntStats | null> {
  const info = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (info && !info.isFile()) throw new SaveConflict();
  return info;
}

// Guard check + rename across windows, including aliases of the same file.
const replacing = new Set<string>();

async function replaceUnchanged(temporary: string, path: string, original: BigIntStats) {
  const identity = `${original.dev}:${original.ino}`;
  if (replacing.has(identity)) throw new SaveConflict();
  replacing.add(identity);
  try {
    const current = await snapshot(path);
    if (
      !current ||
      current.dev !== original.dev ||
      current.ino !== original.ino ||
      current.ctimeNs !== original.ctimeNs ||
      current.mtimeNs !== original.mtimeNs ||
      current.size !== original.size
    )
      throw new SaveConflict();
    // Never unlink the destination, even when Windows refuses to replace a locked file.
    await rename(temporary, path);
  } finally {
    replacing.delete(identity);
  }
}

async function writeAtomically(
  { path, original }: SaveDestination,
  bytes: Uint8Array,
): Promise<void> {
  const temporary = join(dirname(path), `.omp-${randomUUID()}.tmp`);
  const file = await open(temporary, "wx", 0o600);
  let renamed = false;
  try {
    try {
      await file.writeFile(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    } finally {
      await file.close();
    }
    if (original) {
      await replaceUnchanged(temporary, path, original);
      renamed = true;
    } else {
      // Publish only if still absent. A rename fallback could overwrite a newly created file.
      await link(temporary, path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "EEXIST") throw new SaveConflict();
        throw error;
      });
    }
  } finally {
    if (!renamed) await unlink(temporary);
  }
}

function callerWindow({ sender, senderFrame }: IpcMainInvokeEvent) {
  if (
    isMainWindowSender(sender) &&
    senderFrame &&
    !senderFrame.detached &&
    senderFrame === sender.mainFrame
  ) {
    const parent = getMainWindows().find((window) => window.webContents === sender);
    if (parent) return parent;
  }
  throw new Error("INVALID_SAVE_SENDER");
}

interface SaveRequest {
  frame: Electron.WebFrameMain;
  documentVersion: number;
  destination?: SaveDestination;
  release: () => void;
}

export function registerLocalFileSaveHandlers(): void {
  const active = new WeakMap<WebContents, SaveRequest>();

  ipcMain.handle("omp:local-file-save:begin", async (event, suggestion: unknown) => {
    const parent = callerWindow(event);
    const { sender } = event;
    const documentVersion = getMainWindowDocumentVersion(parent);
    if (documentVersion === undefined || active.has(sender)) throw new Error("SAVE_UNAVAILABLE");
    let timer: NodeJS.Timeout | undefined;
    const onNavigation = (_event: unknown, _url: string, sameDocument: boolean, main: boolean) => {
      if (main && !sameDocument) release();
    };
    const release = () => {
      if (active.get(sender) !== request) return;
      active.delete(sender);
      clearTimeout(timer);
      sender.off("did-start-navigation", onNavigation);
      sender.off("render-process-gone", release);
      sender.off("destroyed", release);
      parent.off("closed", release);
    };
    const request: SaveRequest = { frame: sender.mainFrame, documentVersion, release };
    active.set(sender, request);
    sender.on("did-start-navigation", onNavigation);
    sender.once("render-process-gone", release);
    sender.once("destroyed", release);
    parent.once("closed", release);
    try {
      const name = suggestedName(suggestion);
      // Windows mini-electron only fills the filename if defaultPath has a directory.
      const defaultPath =
        process.platform === "win32" && process.versions.miniElectron
          ? join(app.getPath("downloads"), name)
          : name;
      const result = await dialog.showSaveDialog(parent, { defaultPath });
      if (result.canceled || !result.filePath) return null;
      const assertCurrent = () => {
        if (
          active.get(sender) !== request ||
          callerWindow(event) !== parent ||
          sender.mainFrame !== request.frame ||
          getMainWindowDocumentVersion(parent) !== documentVersion
        )
          throw new Error("INVALID_SAVE_SENDER");
      };
      assertCurrent();
      const original = await snapshot(result.filePath).catch(throwSaveError);
      assertCurrent();
      const saveId = randomUUID();
      timer = setTimeout(release, SAVE_TIMEOUT_MS);
      request.destination = {
        id: saveId,
        path: result.filePath,
        original,
        expires: Date.now() + SAVE_TIMEOUT_MS,
      };
      return { saveId, fileName: basename(result.filePath) };
    } finally {
      if (!request.destination) release();
    }
  });

  function consume(event: IpcMainInvokeEvent, saveId: unknown): SaveDestination | undefined {
    const parent = callerWindow(event);
    const request = active.get(event.sender);
    const destination = request?.destination;
    if (!request || !destination || destination.id !== saveId) return;
    request.release();
    if (
      request.frame !== event.senderFrame ||
      request.documentVersion !== getMainWindowDocumentVersion(parent) ||
      Date.now() >= destination.expires
    )
      return;
    return destination;
  }

  ipcMain.handle("omp:local-file-save:abort", (event, saveId: unknown) => {
    consume(event, saveId);
  });
  ipcMain.handle("omp:local-file-save:commit", async (event, saveId: unknown, bytes: unknown) => {
    const target = consume(event, saveId);
    if (!target) throw new Error("INVALID_SAVE_ID");
    if (!types.isUint8Array(bytes) || !types.isArrayBuffer(bytes.buffer))
      throw new Error("INVALID_FILE_BYTES");
    if (bytes.byteLength > MAX_SAVE_BYTES) throw new Error("FILE_TOO_LARGE");
    await writeAtomically(target, bytes).catch(throwSaveError);
  });
}
