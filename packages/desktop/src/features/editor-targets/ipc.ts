import { ipcMain } from "electron";
import type { EditorTarget, EditorTargetRuntime } from "./target.js";
import type { EditorTargetIpcHandlers } from "./ipc-impl.js";
import type * as EditorTargetIpcImpl from "./ipc-impl.js";

interface IpcHandlerRegistry {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

export function registerEditorTargetHandlers(
  options: {
    ipc?: IpcHandlerRegistry;
    runtime?: EditorTargetRuntime;
    targets?: readonly EditorTarget[];
  } = {},
): void {
  const ipc = options.ipc ?? ipcMain;
  let handlers: EditorTargetIpcHandlers | undefined;
  const getHandlers = () => {
    if (!handlers) {
      // Keep Zod and editor target discovery off the synchronous main entry.
      const { createEditorTargetIpcHandlers } =
        require("./ipc-impl.js") as typeof EditorTargetIpcImpl;
      handlers = createEditorTargetIpcHandlers(options);
    }
    return handlers;
  };

  ipc.handle("paseo:editor:listTargets", () => getHandlers().listTargets());
  ipc.handle("paseo:editor:openTarget", (event, payload: unknown) =>
    getHandlers().openTarget(event, payload),
  );
}
