import { app, ipcMain } from "electron";
import type * as PluginClientTrust from "@omp-desktop/protocol/plugin-client-trust";
import { mainWindowIpc } from "../window/main-window-ipc.js";
import { createPluginClientTrustStore } from "./client-trust-store.js";

export function registerPluginClientTrustIpc(appUrl: string): void {
  const windows = mainWindowIpc(appUrl);
  const access = createPluginClientTrustStore(app.getPath("userData"));

  ipcMain.handle("omp:plugin-client-trust", async (event, input: unknown) => {
    if (!windows.accepts(event)) {
      throw new Error("Plugin client trust requires the main application document.");
    }
    const { PluginClientTrustRequestSchema } =
      require("@omp-desktop/protocol/plugin-client-trust") as typeof PluginClientTrust;
    const request = PluginClientTrustRequestSchema.parse(input);
    const result = await access(request);
    const { action, hostId, installationId } = request.operation;
    if (result !== null && action !== "check") {
      const change: PluginClientTrust.PluginClientTrustInstallation = { hostId, installationId };
      windows.broadcast("omp:plugin-client-trust-changed", change);
    }
    return result;
  });
}
