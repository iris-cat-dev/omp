import { ipcMain } from "electron";
import { resolvePaseoHome } from "@omp-desktop/server/paseo-home";
import type * as BrowserApproval from "@omp-desktop/server/browser-script-approval-key";
import { isMainWindowSender } from "../window/main-windows.js";

export function registerBrowserScriptApprovalIpc(appUrl: string): void {
  const allowed = new URL(appUrl);
  ipcMain.handle("omp:browser-script-decision", async (event, id: unknown, decision: unknown) => {
    const frame = event.senderFrame;
    const document = frame && URL.parse(frame.url);
    if (
      !isMainWindowSender(event.sender) ||
      !frame ||
      frame.detached ||
      frame !== event.sender.mainFrame ||
      !document ||
      document.protocol !== allowed.protocol ||
      document.host !== allowed.host
    ) {
      throw new Error("Browser script approval requires the main application document");
    }
    if (
      typeof id !== "string" ||
      !/^[a-f0-9-]{36}$/u.test(id) ||
      (decision !== "approved" && decision !== "cancelled")
    ) {
      throw new Error("Invalid browser script decision");
    }
    const { signDesktopBrowserApproval } =
      require("@omp-desktop/server/browser-script-approval-key") as typeof BrowserApproval;
    return signDesktopBrowserApproval(resolvePaseoHome(), id, decision);
  });
}
