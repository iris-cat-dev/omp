import { ipcMain, type IpcMainInvokeEvent } from "electron";
import log from "electron-log/main";
import { getMainWindows, getMainWindowDocumentVersion, isMainWindowSender } from "../window/main-windows.js";
import { wallpaperMediaRegistry } from "../wallpaper/media-registry.js";
import { getCommittedWallpaperDocumentIdentity } from "../wallpaper/media-request-authorization.js";
import type * as PluginRuntime from "./local-runtime-electron.js";

const pluginActions = [
  "bind", "openClientScope", "releaseClientScope", "startup-ready", "get", "patch",
  "inspectDirectory", "installDirectory", "getLogs", "selectBackground", "reload", "remove",
  "reinstall", "clearData", "invoke",
] as const;
export type LocalPluginAction = (typeof pluginActions)[number];
export type LocalPluginHandler = (event: IpcMainInvokeEvent, raw: unknown) => unknown;
export interface LocalPluginNavigation {
  openApp(): void | Promise<void>;
  openAgent(target: { serverId: string; agentId: string }): void | Promise<void>;
  startupBarrier: Promise<void>;
}

export function requireLocalPluginDocument(event: IpcMainInvokeEvent, expectedEpoch?: number): number {
  if (!isMainWindowSender(event.sender) || event.sender.isDestroyed() || !event.senderFrame || event.senderFrame.detached || event.senderFrame !== event.sender.mainFrame) throw new Error("Plugin operation requires a main application document.");
  const window = getMainWindows().find((candidate) => candidate.webContents === event.sender)!;
  const owner = wallpaperMediaRegistry.getOwner(event.sender);
  const committed = getCommittedWallpaperDocumentIdentity(event.sender);
  if (owner?.nativeIdentity) {
    if (!committed) throw new Error("Committed native document identity is unavailable.");
    if (committed.contentsId !== owner.nativeIdentity.contentsId || committed.frameId !== owner.nativeIdentity.frameId ||
        committed.navigationToken !== owner.nativeIdentity.navigationToken) throw new Error("Plugin document has not committed the current native owner.");
  } else if (committed) throw new Error("Plugin native document is not active.");
  const epoch = getMainWindowDocumentVersion(window);
  if (epoch === undefined || (expectedEpoch !== undefined && epoch !== expectedEpoch)) throw new Error("Plugin document was replaced.");
  return epoch;
}

export function registerLocalPluginHost(navigation: LocalPluginNavigation, firstPresentation: Promise<void>) {
  let module: typeof PluginRuntime | undefined;
  let initializing: Promise<void> | undefined;
  let handlers: ReturnType<typeof PluginRuntime.createLocalPluginIpcHandlers> | undefined;
  let closing = false;

  async function withRuntime(event: IpcMainInvokeEvent, run: (runtime: typeof PluginRuntime) => unknown) {
    const epoch = requireLocalPluginDocument(event);
    await firstPresentation;
    requireLocalPluginDocument(event, epoch);
    if (closing) throw new Error("Desktop plugins are shutting down.");
    if (!module) {
      // Use mini-electron's CommonJS resolver for modules that depend on Electron.
      module = require("./local-runtime-electron.js") as typeof PluginRuntime;
      initializing = module.setupLocalPlugins(navigation);
      void initializing.catch((error) => log.error("[desktop-plugins] Local plugin startup failed", error));
    }
    await initializing;
    requireLocalPluginDocument(event, epoch);
    if (closing) throw new Error("Desktop plugins are shutting down.");
    return run(module);
  }

  for (const action of pluginActions) {
    ipcMain.handle(`omp:plugins:${action}`, (event, raw: unknown) => withRuntime(event, (runtime) => {
      handlers ??= runtime.createLocalPluginIpcHandlers();
      return handlers[action](event, raw);
    }));
  }

  return {
    getSnapshot: (event: IpcMainInvokeEvent) => withRuntime(event, (runtime) => runtime.getLocalPluginRuntime().getSnapshot()),
    patch: (event: IpcMainInvokeEvent, raw: unknown) => withRuntime(event, (runtime) => runtime.patchLocalPluginCommand(raw)),
    releaseDocument: (senderId: number) => module?.releaseLocalPluginDocument(senderId),
    handleOverlay: (hostname: string, pathname: string) => module?.handleLocalPluginResource(hostname, pathname) ?? new Response("Not found", { status: 404 }),
    async dispose(): Promise<void> {
      closing = true;
      try {
        await initializing?.catch(() => undefined);
        await module?.getLocalPluginRuntime().dispose();
      } catch (error) {
        closing = false;
        throw error;
      }
    },
  };
}
