import { ipcMain } from "electron";
import type { RemoteSshIpcHandlers } from "./ipc-impl.js";
import type * as RemoteSshIpcImpl from "./ipc-impl.js";

export function registerRemoteSshHandlers(): void {
  let handlers: RemoteSshIpcHandlers | undefined;
  const getHandlers = () => {
    if (!handlers) {
      // Keep Zod, protocol parsers, and SSH deployment helpers off the cold start entry.
      const { createRemoteSshIpcHandlers } =
        require("./ipc-impl.js") as typeof RemoteSshIpcImpl;
      handlers = createRemoteSshIpcHandlers();
    }
    return handlers;
  };

  ipcMain.handle("paseo:remote-ssh:start", (event, payload: unknown) =>
    getHandlers().start(event, payload),
  );
  ipcMain.handle("paseo:remote-ssh:write-input", (event, payload: unknown) =>
    getHandlers().writeInput(event, payload),
  );
  ipcMain.handle("paseo:remote-ssh:cancel", (event, payload: unknown) =>
    getHandlers().cancel(event, payload),
  );
  ipcMain.handle("paseo:remote-ssh:profile:get", (event, payload: unknown) =>
    getHandlers().getProfile(event, payload),
  );
  ipcMain.handle("paseo:remote-ssh:profile:save", (event, payload: unknown) =>
    getHandlers().saveProfile(event, payload),
  );
  ipcMain.handle("paseo:remote-ssh:profile:remove", (event, payload: unknown) =>
    getHandlers().removeProfile(event, payload),
  );
}
