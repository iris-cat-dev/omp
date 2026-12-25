import type { IpcMainInvokeEvent, WebFrameMain } from "electron";
import { getMainWindows, isMainWindowSender } from "./main-windows.js";

export function mainWindowIpc(appUrl: string) {
  const allowed = new URL(appUrl);
  function isAppDocument(frame: WebFrameMain | null): frame is WebFrameMain {
    if (!frame || frame.detached) return false;
    // URL.origin is null for the packaged custom scheme.
    const document = URL.parse(frame.url);
    return (
      document !== null && document.protocol === allowed.protocol && document.host === allowed.host
    );
  }

  return {
    accepts({ sender, senderFrame }: IpcMainInvokeEvent): boolean {
      return (
        isMainWindowSender(sender) && isAppDocument(senderFrame) && senderFrame === sender.mainFrame
      );
    },
    broadcast(channel: string, change: unknown): void {
      for (const { webContents } of getMainWindows()) {
        try {
          if (webContents.isDestroyed()) continue;
          const target = webContents.mainFrame;
          if (isAppDocument(target)) target.send(channel, change);
        } catch {
          // A window going away must not prevent delivery to the remaining documents.
        }
      }
    },
  };
}
