import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createExternalAppRuntime, type ExternalSpawnedProcess } from "./external-app-runtime.js";

function createSpawnedProcess(): ExternalSpawnedProcess {
  const child = new EventEmitter() as ExternalSpawnedProcess;
  child.unref = vi.fn();
  queueMicrotask(() => {
    child.emit("spawn");
  });
  return child;
}

describe("createExternalAppRuntime", () => {
  it("hides transient Windows command script consoles while keeping GUI executables visible", async () => {
    const spawn = vi.fn(createSpawnedProcess);
    const runtime = createExternalAppRuntime({ platform: "win32", env: {}, spawn });

    await runtime.spawnDetached({
      command: "C:\\Users\\alice\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd",
      args: ["C:\\repo"],
    });
    expect(spawn).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.any(Array),
      expect.objectContaining({
        detached: true,
        shell: true,
        stdio: "ignore",
        windowsHide: true,
      }),
    );

    await runtime.spawnDetached({
      command: "C:\\Program Files\\Microsoft VS Code\\Code.exe",
      args: ["C:\\repo"],
    });
    expect(spawn).toHaveBeenLastCalledWith(
      "C:\\Program Files\\Microsoft VS Code\\Code.exe",
      ["C:\\repo"],
      expect.objectContaining({
        detached: true,
        shell: false,
        stdio: "ignore",
        windowsHide: false,
      }),
    );
  });
});
