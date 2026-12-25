import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { app, ipcMain } from "electron";
import type * as LocalModels from "@omp-desktop/protocol/local-models";
import { mainWindowIpc } from "../window/main-window-ipc.js";

export function registerLocalModelProtectionIpc(appUrl: string): void {
  const windows = mainWindowIpc(appUrl);
  const file = path.join(app.getPath("userData"), "local-model-bridge-protection.json");
  let snapshot: LocalModels.LocalModelProtectionSnapshot = { revision: 0, raw: null };
  let queue: Promise<unknown> = Promise.resolve();

  // Keep the revision process-local: all renderer documents restart with the main process.
  // Compare and replace in one queue turn, never hold a lock while a renderer reads its hosts.
  function access(
    event: Electron.IpcMainInvokeEvent,
    write?: LocalModels.LocalModelProtectionWrite,
  ): Promise<LocalModels.LocalModelProtectionResult> {
    const pending = queue.then(async () => {
      if (!windows.accepts(event)) throw new Error("Invalid model protection sender");
      let raw: string | null;
      try {
        raw = await readFile(file, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        raw = null;
      }
      if (snapshot.raw !== raw) snapshot = { revision: snapshot.revision + 1, raw };
      if (!write || write.expectedRevision !== snapshot.revision) {
        return { committed: false, snapshot };
      }

      const next = JSON.stringify(write.protection);
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, next, { flag: "wx", mode: 0o600 });
        if (!windows.accepts(event)) throw new Error("Invalid model protection sender");
        await rename(temporary, file);
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => undefined);
        throw error;
      }
      snapshot = { revision: snapshot.revision + 1, raw: next };
      windows.broadcast("omp:local-model-protection:changed", snapshot);
      return { committed: true, snapshot };
    });
    queue = pending.catch(() => undefined);
    return pending;
  }

  ipcMain.handle(
    "omp:local-model-protection:read",
    async (event) => (await access(event)).snapshot,
  );
  ipcMain.handle("omp:local-model-protection:write", (event, input: unknown) => {
    if (!windows.accepts(event)) throw new Error("Invalid model protection sender");
    const { LocalModelProtectionWriteSchema } =
      require("@omp-desktop/protocol/local-models") as typeof LocalModels;
    return access(event, LocalModelProtectionWriteSchema.parse(input));
  });
}
