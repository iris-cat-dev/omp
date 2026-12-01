import type { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ipcMain, Notification } from "electron";
import { registerNotificationHandlers } from "./notifications";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDesktopSettingsStore } from "../settings/desktop-settings";

const { instances, settingsStore } = vi.hoisted(() => ({
  instances: [] as EventEmitter[],
  settingsStore: vi.fn(),
}));
vi.mock("electron", async () => {
  // vi.mock factories run before static imports are initialized.
  const { EventEmitter } = await import("node:events");
  return {
    app: { name: "OMP Desktop" },
    BrowserWindow: {},
    ipcMain: { handle: vi.fn() },
    shell: { openExternal: vi.fn() },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    Notification: class extends EventEmitter {
      static isSupported = () => true;
      constructor() {
        super();
        instances.push(this);
      }
      show() {}
      close() {
        this.emit("close");
      }
    },
  };
});
vi.mock("../settings/desktop-settings-electron.js", () => ({
  getDesktopSettingsStore: settingsStore,
}));
vi.mock("../window/main-windows.js", () => ({
  selectMainWindow: vi.fn(),
  showMainWindow: vi.fn(),
}));

let send: (event: unknown, payload: unknown) => Promise<boolean>;
const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
beforeEach(() => {
  vi.useFakeTimers();
  instances.length = 0;
  settingsStore.mockReturnValue({ get: async () => ({ notifications: { playSound: true } }) });
  vi.mocked(ipcMain.handle).mockClear();
  registerNotificationHandlers();
  send = vi
    .mocked(ipcMain.handle)
    .mock.calls.find(([name]) => name === "paseo:notification:send")![1];
});
afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(process, "platform", originalPlatform);
  vi.useRealTimers();
});

async function startSend() {
  const result = send({ sender: {} }, { title: "Notification test", body: "Delivery" });
  await Promise.resolve();
  return { result, notification: instances[0]! };
}

describe("native notification delivery", () => {
  it("does not report success until the operating system accepts the notification", async () => {
    const { result, notification } = await startSend();
    const settled = vi.fn();
    void result.then(settled);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    notification.emit("show");
    expect(await result).toBe(true);
    notification.emit("close");
  });

  it("reports asynchronous OS rejection instead of success", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result, notification } = await startSend();
    notification.emit("failed", {}, "Notifications are not allowed for this application");
    expect(await result).toBe(false);
  });

  it("reports synchronous native delivery failures", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(Notification.prototype, "show").mockImplementation(() => {
      throw new Error("OS rejected delivery");
    });
    expect(await send({ sender: {} }, { title: "Notification test" })).toBe(false);
  });

  it("ends an unacknowledged delivery without leaving the sender waiting forever", async () => {
    const { result, notification } = await startSend();
    const close = vi.spyOn(notification as EventEmitter & { close: () => void }, "close");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toBe(false);
    expect(close).toHaveBeenCalledOnce();
    expect(notification.listenerCount("failed")).toBe(0);
  });

  it("reports closure before acknowledgement as undelivered", async () => {
    const { result, notification } = await startSend();
    notification.emit("close");
    expect(await result).toBe(false);
  });
});

describe("Windows notification preferences", () => {
  function deliver(data?: Record<string, unknown>) {
    return send({ sender: {} }, { title: "Notification", data });
  }

  it.each([
    [true, false],
    [false, true],
    [true, true],
    [false, false],
  ])("honors choice=%s and finished=%s independently after a restart", async (choice, finished) => {
    vi.useRealTimers();
    const userDataPath = await mkdtemp(join(tmpdir(), "omp-notification-settings-"));
    try {
      const store = createDesktopSettingsStore({ userDataPath });
      await store.patch({ notifications: { notifyOnChoice: choice } });
      await store.patch({ notifications: { notifyOnFinished: finished } });
      settingsStore.mockReturnValue(createDesktopSettingsStore({ userDataPath }));
      Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
      vi.spyOn(Notification.prototype, "show").mockImplementation(function (this: EventEmitter) {
        this.emit("show");
        this.emit("close");
      });

      expect(await deliver({ reason: "permission", windowsNotification: "choice" })).toBe(choice);
      expect(await deliver({ reason: "finished" })).toBe(finished);
      expect(await deliver({ reason: "finished", windowsNotification: "skip" })).toBe(false);
      expect(await deliver({ reason: "permission" })).toBe(true);
      expect(await deliver({ terminalId: "terminal-1" })).toBe(true);
      expect(await deliver()).toBe(true);
    } finally {
      await rm(userDataPath, { recursive: true, force: true });
    }
  });

  it("does not apply Windows preferences on other desktop platforms", async () => {
    Object.defineProperty(process, "platform", { configurable: true, value: "darwin" });
    settingsStore.mockReturnValue({
      get: async () => ({
        notifications: { playSound: true, notifyOnChoice: false, notifyOnFinished: false },
      }),
    });
    vi.spyOn(Notification.prototype, "show").mockImplementation(function (this: EventEmitter) {
      this.emit("show");
      this.emit("close");
    });
    expect(await send({ sender: {} }, { title: "Finished", data: { reason: "finished" } })).toBe(
      true,
    );
  });
});
