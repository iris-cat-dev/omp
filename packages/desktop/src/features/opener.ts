import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { shell, ipcMain } from "electron";
import { isSystemMediaFilePath } from "@omp-desktop/protocol/path-utils";

import { listBrowserTargets, openBrowserTarget } from "./browser-targets.js";
import { createExternalAppRuntime, type ExternalAppRuntime } from "./external-app-runtime.js";
import {
  getDefaultIsolatedLoginManager,
  type IsolatedBrowserLoginManager,
  type IsolatedLoginBrowserResult,
} from "./isolated-browser-login.js";
import { getDesktopSettingsStore } from "../settings/desktop-settings-electron.js";
import type { DesktopSettingsStore } from "../settings/desktop-settings.js";
import { openSystemBrowser } from "./system-browser.js";
import { createWindowsChatPathHandler } from "./windows-chat-path.js";
import { waitForLoginShellEnv } from "../login-shell-env.js";

const ALLOWED_EXTERNAL_URL_PROTOCOLS: Record<string, true> = { "http:": true, "https:": true };
// Electron may launch these targets rather than showing their contents.
const EXECUTABLE_EXTENSIONS: Record<string, true> = {
  ".app": true,
  ".bat": true,
  ".cmd": true,
  ".com": true,
  ".command": true,
  ".desktop": true,
  ".exe": true,
  ".hta": true,
  ".jar": true,
  ".js": true,
  ".jse": true,
  ".lnk": true,
  ".msi": true,
  ".msp": true,
  ".msix": true,
  ".pkg": true,
  ".ps1": true,
  ".py": true,
  ".pyw": true,
  ".reg": true,
  ".run": true,
  ".scpt": true,
  ".scr": true,
  ".sh": true,
  ".url": true,
  ".vbe": true,
  ".vbs": true,
  ".wsf": true,
};

export function isAllowedExternalUrl(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }

  try {
    const url = new URL(value);
    return ALLOWED_EXTERNAL_URL_PROTOCOLS[url.protocol] === true;
  } catch {
    return false;
  }
}

function isAbsoluteLocalPath(value: unknown): value is string {
  if (typeof value !== "string" || value.includes("\0")) {
    return false;
  }

  if (process.platform === "win32") {
    // Win32 considers drive-relative and UNC/device paths differently from ordinary local files.
    return /^[a-zA-Z]:[\\/]/.test(value) && path.win32.isAbsolute(value);
  }

  // A POSIX absolute path starts with "/" (which win32 also treats as absolute).
  // Reject UNC-style roots and Windows drive syntax without rejecting normal POSIX roots.
  return (
    path.posix.isAbsolute(value) && !value.startsWith("//") && !/^\/[a-zA-Z]:[\\/]/.test(value)
  );
}

async function isWorkspacePathRevealOnly(requestedPath: string, target: string): Promise<boolean> {
  const executableExtension =
    EXECUTABLE_EXTENSIONS[path.extname(requestedPath).toLowerCase()] === true ||
    EXECUTABLE_EXTENSIONS[path.extname(target).toLowerCase()] === true;
  const mediaRequested = isSystemMediaFilePath(requestedPath);
  if (!mediaRequested && (executableExtension || process.platform === "win32")) {
    return executableExtension;
  }

  const targetStat = await stat(target);
  if (mediaRequested && (!targetStat.isFile() || !isSystemMediaFilePath(target))) {
    throw new Error("Path does not resolve to a supported media file");
  }
  // On Unix the file manager can also launch files with executable mode bits.
  return (
    executableExtension ||
    (process.platform !== "win32" && targetStat.isFile() && (targetStat.mode & 0o111) !== 0)
  );
}

async function resolveWorkspacePath(
  input: unknown,
  action: "open" | "reveal" = "open",
): Promise<{ target: string; revealOnly: boolean }> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("Invalid workspace path");
  }

  const { path: targetPath, workspaceRoot } = input as Record<string, unknown>;
  if (!isAbsoluteLocalPath(targetPath) || !isAbsoluteLocalPath(workspaceRoot)) {
    throw new Error("Invalid workspace path");
  }

  // realpath requires both paths to exist and resolves symlinks before containment is checked.
  const [root, target] = await Promise.all([realpath(workspaceRoot), realpath(targetPath)]);
  if (!isAbsoluteLocalPath(root) || !isAbsoluteLocalPath(target)) {
    throw new Error("Invalid workspace path");
  }
  // Explicit reveal never reads or launches the target, including outside the workspace.
  if (action === "reveal") return { target, revealOnly: true };
  const relative = path.relative(root, target);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("Path is outside workspace");
  }

  return { target, revealOnly: await isWorkspacePathRevealOnly(targetPath, target) };
}

interface IpcHandlerRegistry {
  handle(
    channel: string,
    listener: (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown,
  ): void;
}

interface BrowserOpenerOptions {
  ipc?: IpcHandlerRegistry;
  runtime?: ExternalAppRuntime;
  settingsStore?: Pick<DesktopSettingsStore, "get">;
  openSystemUrl?: (url: string) => Promise<void>;
  isolatedLoginManager?: IsolatedBrowserLoginManager;
  getLocalDaemonServerId?: () => Promise<string>;
}

const defaultBrowserRuntime = createExternalAppRuntime();
const defaultSystemUrlOpener = (url: string) => shell.openExternal(url);

export async function openExternalUrl(
  url: unknown,
  options: Omit<BrowserOpenerOptions, "ipc"> = {},
): Promise<void> {
  if (!isAllowedExternalUrl(url)) {
    throw new Error("Unsupported external URL");
  }
  await waitForLoginShellEnv();
  const settingsStore = options.settingsStore ?? getDesktopSettingsStore();
  await waitForLoginShellEnv();
  const settings = await settingsStore.get();
  await openBrowserTarget(
    settings.browser.target,
    url,
    options.runtime ?? defaultBrowserRuntime,
    options.openSystemUrl ?? defaultSystemUrlOpener,
    settings.browser.custom,
  );
}

export async function openIsolatedLoginUrl(
  input: unknown,
  options: Omit<BrowserOpenerOptions, "ipc"> = {},
): Promise<IsolatedLoginBrowserResult> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("Invalid isolated login payload");
  }
  const { flowId, url, proxyUrl, strictProxy, serverId } = input as Record<string, unknown>;
  if (typeof flowId !== "string" || !flowId.trim()) {
    throw new Error("Invalid login flow identifier");
  }
  if (!isAllowedExternalUrl(url)) {
    throw new Error("Unsupported external URL");
  }
  if (proxyUrl !== undefined && typeof proxyUrl !== "string") {
    throw new Error("Invalid login proxy URL");
  }
  const effectiveProxyUrl = typeof proxyUrl === "string" ? proxyUrl.trim() : "";
  const manager = options.isolatedLoginManager ?? getDefaultIsolatedLoginManager();
  return await manager.open(
    {
      flowId: flowId.trim(),
      url,
      ...(effectiveProxyUrl ? { proxyUrl: effectiveProxyUrl } : {}),
      ...(strictProxy === true ? { strictProxy: true } : {}),
    },
    {
      resolvePreferredTarget: async () => {
        if (effectiveProxyUrl) {
          const localServerId = await options.getLocalDaemonServerId?.();
          if (!localServerId || serverId !== localServerId) {
            throw new Error(
              "Cannot use a remote host's proxy on this device. Sign in from the OMP terminal on that host.",
            );
          }
        }
        await waitForLoginShellEnv();
        const settings = await (options.settingsStore ?? getDesktopSettingsStore()).get();
        return settings.browser.target;
      },
      runtime: options.runtime ?? defaultBrowserRuntime,
    },
  );
}

export function registerOpenerHandlers(options: BrowserOpenerOptions = {}): void {
  const ipc = options.ipc ?? ipcMain;
  const runtime = options.runtime ?? defaultBrowserRuntime;
  const isolatedLoginManager = options.isolatedLoginManager ?? getDefaultIsolatedLoginManager();
  void isolatedLoginManager.sweepStaleDirs().catch(() => undefined);
  ipc.handle("paseo:opener:listBrowsers", async () => {
    await waitForLoginShellEnv();
    return listBrowserTargets(runtime);
  });
  ipc.handle("paseo:opener:openUrl", async (_event, url: unknown) => {
    await openExternalUrl(url, {
      runtime,
      settingsStore: options.settingsStore,
      openSystemUrl: options.openSystemUrl,
    });
  });
  ipc.handle("paseo:opener:openIsolatedLogin", async (_event, input: unknown) => {
    return await openIsolatedLoginUrl(input, {
      runtime,
      settingsStore: options.settingsStore,
      isolatedLoginManager,
      getLocalDaemonServerId: options.getLocalDaemonServerId,
    });
  });
  ipc.handle("paseo:opener:cleanupIsolatedLogin", async (_event, flowId: unknown) => {
    if (typeof flowId !== "string" || !flowId.trim()) return;
    await isolatedLoginManager.cleanup(flowId.trim());
  });

  const openDocument = async (target: string, html: boolean) => {
    if (html) {
      await waitForLoginShellEnv();
      const settings = await (options.settingsStore ?? getDesktopSettingsStore()).get();
      await openBrowserTarget(
        settings.browser.target,
        pathToFileURL(target, { windows: runtime.platform === "win32" }).href,
        runtime,
        options.openSystemUrl ?? ((url) => openSystemBrowser(url, runtime)),
        settings.browser.custom,
      );
      return;
    }
    const error = await shell.openPath(target);
    if (error) {
      throw new Error(error);
    }
  };

  if (runtime.platform === "win32") {
    ipc.handle("paseo:opener:openWindowsChatPath", createWindowsChatPathHandler(openDocument));
  }

  ipc.handle("paseo:opener:openPath", async (_event, input: unknown) => {
    const { target, revealOnly } = await resolveWorkspacePath(input);
    if (revealOnly) {
      shell.showItemInFolder(target);
      return;
    }
    await openDocument(target, /\.html?$/i.test(target) && (await stat(target)).isFile());
  });

  ipc.handle("paseo:opener:revealPath", async (_event, input: unknown) => {
    const { target } = await resolveWorkspacePath(input, "reveal");
    shell.showItemInFolder(target);
  });
}
