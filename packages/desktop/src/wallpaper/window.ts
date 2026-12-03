import type { BrowserWindow } from "electron";
import { wallpaperMediaRegistry } from "./media-registry.js";
import { getCommittedWallpaperDocumentIdentity } from "./media-request-authorization.js";

export function registerWallpaperWindow(
  window: BrowserWindow,
  registry = wallpaperMediaRegistry,
): void {
  const contents = window.webContents;
  // Revoke before a replacement document can request resources, even if navigation fails.
  contents.on("did-start-navigation", (_event, _url, isSameDocument, isMainFrame) => {
    if (isMainFrame && !isSameDocument) dispose();
  });
  contents.on("did-frame-navigate", (_event, _url, _status, _text, isMainFrame) => {
    if (!isMainFrame) return;
    const owner = registry.getOwner(contents);
    // Preserve a canonical Request's pending binding; its native commit is the same tuple.
    if (owner?.nativeIdentity) return;
    const identity = getCommittedWallpaperDocumentIdentity(contents);
    if (identity) registry.bindNativeDocument(contents, identity);
    else if (!owner) registry.activateOwner(contents);
  });
  const dispose = () => {
    const owner = registry.getOwner(contents);
    if (owner) registry.disposeOwner(owner);
  };
  contents.on("render-process-gone", dispose);
  contents.once("destroyed", dispose);
  window.once("closed", dispose);
}
