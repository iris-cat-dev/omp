import { EventEmitter } from "node:events";
import type * as FsPromises from "node:fs/promises";
import {
  link,
  lstat,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerMainWindow } from "../window/main-windows.js";
import { registerLocalFileSaveHandlers } from "./local-file-save.js";

const { handlers, showSaveDialog } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  showSaveDialog: vi.fn(),
}));
vi.mock("electron", () => ({
  BrowserWindow: {},
  dialog: { showSaveDialog },
  ipcMain: { handle: handlers.set.bind(handlers) },
}));
vi.mock("electron-log/main", () => ({ default: { warn: vi.fn() } }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof FsPromises>();
  return { ...fs, link: vi.fn(fs.link), lstat: vi.fn(fs.lstat), rename: vi.fn(fs.rename) };
});

const windows: EventEmitter[] = [];
function caller(registered = true) {
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: { detached: false },
    isDestroyed: () => false,
    id: windows.length + 1,
  });
  const window = Object.assign(new EventEmitter(), {
    webContents: sender,
    isDestroyed: () => false,
  });
  windows.push(window);
  if (registered) registerMainWindow(window as unknown as Electron.BrowserWindow);
  const event = { sender, senderFrame: sender.mainFrame };
  const invoke = async (operation: string, ...args: unknown[]) =>
    handlers.get(`omp:local-file-save:${operation}`)!(event, ...args);
  return {
    event,
    window,
    begin: (name = "doc.md") =>
      invoke("begin", name) as Promise<{ saveId: string; fileName: string }>,
    commit: (id: string, bytes: unknown) => invoke("commit", id, bytes),
    abort: (id: string) => invoke("abort", id),
  };
}

let directory: string;
let target: string;
beforeEach(async () => {
  registerLocalFileSaveHandlers();
  directory = await mkdtemp(join(tmpdir(), "omp-save-"));
  target = join(directory, "原文.md");
  showSaveDialog.mockResolvedValue({ canceled: false, filePath: target });
});

afterEach(async () => {
  for (const window of windows.splice(0)) window.emit("closed");
  vi.useRealTimers();
  vi.clearAllMocks();
  await rm(directory, { recursive: true, force: true });
});

describe("local file save", () => {
  it.each([
    ["../../文档.md", "文档.md"],
    ["\\\\server\\share\\x.txt", "x.txt"],
    ['D:doc\0<>:"|?*.md.. ', "doc.md"],
    ["..", "file"],
    ["con.txt", "file"],
    ["PRN", "file"],
    ["aux.bin", "file"],
    ["NUL .bin", "file"],
    ["Com1.md", "file"],
    ["lpt9.", "file"],
  ])("sanitizes %s and cancels without writing", async (input, expected) => {
    const owner = caller();
    showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: target });
    expect(await owner.begin(input)).toBeNull();
    expect(showSaveDialog).toHaveBeenCalledWith(owner.window, { defaultPath: expected });
    expect(await readdir(directory)).toEqual([]);
  });

  it("replaces the destination with exactly the selected bytes, including an empty view", async () => {
    const owner = caller();
    await writeFile(target, "original");
    const content = Uint8Array.of(7, 239, 187, 191, 13, 10, 0, 255, 9);
    for (const bytes of [content.subarray(1, 8), content.subarray(1, 1)]) {
      const choice = await owner.begin();
      expect(choice).toEqual({ saveId: expect.any(String), fileName: "原文.md" });
      const pending = owner.commit(choice.saveId, bytes);
      await expect(owner.commit(choice.saveId, content)).rejects.toThrow("INVALID_SAVE_ID");
      await pending;
      expect(await readFile(target)).toEqual(Buffer.from(bytes));
      expect(await readdir(directory)).toEqual(["原文.md"]);
    }
  });

  it("does not overwrite a file that appeared after the dialog", async () => {
    const owner = caller();
    const { saveId } = await owner.begin();
    await writeFile(target, "created elsewhere");
    await expect(owner.commit(saveId, Uint8Array.of(1))).rejects.toThrow(/^FILE_SAVE_CONFLICT$/);
    expect(await readFile(target, "utf8")).toBe("created elsewhere");
    expect(await readdir(directory)).toEqual(["原文.md"]);
  });

  it.each(["edited", "replaced"])("preserves a file %s after the dialog", async (change) => {
    const owner = caller();
    await writeFile(target, "original");
    const timestamp = new Date("2000-01-01T00:00:00Z");
    await utimes(target, timestamp, timestamp);
    const { saveId } = await owner.begin();
    if (change === "edited") {
      await writeFile(target, "modified");
    } else {
      const replacement = join(directory, "replacement");
      await writeFile(replacement, "modified");
      await utimes(replacement, timestamp, timestamp);
      await rename(replacement, target);
    }
    await expect(owner.commit(saveId, Uint8Array.of(1))).rejects.toThrow(/^FILE_SAVE_CONFLICT$/);
    expect(await readFile(target, "utf8")).toBe("modified");
    expect(await readdir(directory)).toEqual(["原文.md"]);
  });

  it("does not recreate a file removed after the dialog", async () => {
    const owner = caller();
    await writeFile(target, "original");
    const { saveId } = await owner.begin();
    await rm(target);
    await expect(owner.commit(saveId, Uint8Array.of(1))).rejects.toThrow(/^FILE_SAVE_CONFLICT$/);
    expect(await readdir(directory)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("does not follow a selected symlink", async () => {
    const original = join(directory, "original");
    await writeFile(original, "original");
    await symlink(original, target);
    await expect(caller().begin()).rejects.toThrow(/^FILE_SAVE_CONFLICT$/);
    expect((await lstat(target)).isSymbolicLink()).toBe(true);
    expect(await readFile(original, "utf8")).toBe("original");
  });

  it("does not let two windows both replace the same version", async () => {
    const first = caller();
    const second = caller();
    await writeFile(target, "original");
    const firstChoice = await first.begin();
    const secondChoice = await second.begin();
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const fs = await vi.importActual<typeof FsPromises>("node:fs/promises");
    vi.mocked(rename).mockImplementationOnce(async (source, destination) => {
      started.resolve();
      await resume.promise;
      await fs.rename(source, destination);
    });
    const pending = first.commit(firstChoice.saveId, Uint8Array.of(1));
    await started.promise;
    try {
      await expect(second.commit(secondChoice.saveId, Uint8Array.of(2))).rejects.toThrow(
        /^FILE_SAVE_CONFLICT$/,
      );
      expect(await readFile(target, "utf8")).toBe("original");
    } finally {
      resume.resolve();
      await pending;
    }
    expect(await readFile(target)).toEqual(Buffer.of(1));
    expect(await readdir(directory)).toEqual(["原文.md"]);
  });

  it("redacts snapshot errors and fails closed if hard links are unsupported", async () => {
    const owner = caller();
    vi.mocked(lstat).mockRejectedValueOnce(new Error(`EACCES: ${target}`));
    await expect(owner.begin()).rejects.toThrow(/^FILE_SAVE_FAILED$/);
    const { saveId } = await owner.begin();
    vi.mocked(link).mockRejectedValueOnce(new Error(`ENOTSUP: ${target}`));
    await expect(owner.commit(saveId, Uint8Array.of(1))).rejects.toThrow(/^FILE_SAVE_FAILED$/);
    expect(await readdir(directory)).toEqual([]);
  });

  it("preserves the original and removes the temporary file if replacement fails", async () => {
    const owner = caller();
    await writeFile(target, "original");
    vi.mocked(rename).mockRejectedValueOnce(new Error(`EPERM: ${target}`));
    const { saveId } = await owner.begin();
    await expect(owner.commit(saveId, Uint8Array.of(1))).rejects.toThrow(/^FILE_SAVE_FAILED$/);
    expect(await readFile(target, "utf8")).toBe("original");
    expect(await readdir(directory)).toEqual(["原文.md"]);
  });

  it("rejects non-main windows, subframes and detached frames", async () => {
    await expect(caller(false).begin()).rejects.toThrow("INVALID_SAVE_SENDER");
    const owner = caller();
    owner.event.senderFrame = { detached: false };
    await expect(owner.begin()).rejects.toThrow("INVALID_SAVE_SENDER");
    owner.event.senderFrame = owner.event.sender.mainFrame;
    owner.event.senderFrame.detached = true;
    await expect(owner.begin()).rejects.toThrow("INVALID_SAVE_SENDER");
    expect(showSaveDialog).not.toHaveBeenCalled();
  });

  it("does not let another window commit or revoke the owner's choice", async () => {
    const owner = caller();
    const other = caller();
    const { saveId } = await owner.begin();
    await expect(other.commit(saveId, Uint8Array.of(2))).rejects.toThrow("INVALID_SAVE_ID");
    await other.abort(saveId);
    await owner.commit(saveId, Uint8Array.of(1));
    expect(await readFile(target)).toEqual(Buffer.of(1));
    expect(await readdir(directory)).toEqual(["原文.md"]);
  });

  it("invalidates pending dialogs and completed choices on navigation", async () => {
    const owner = caller();
    const navigate = () => owner.event.sender.emit("did-start-navigation", {}, "app:", false, true);
    const pending = owner.begin();
    navigate();
    await expect(pending).rejects.toThrow("INVALID_SAVE_SENDER");
    const { saveId } = await owner.begin();
    navigate();
    await expect(owner.commit(saveId, Uint8Array.of(1))).rejects.toThrow("INVALID_SAVE_ID");
    expect(await readdir(directory)).toEqual([]);
  });

  it("revokes uncommitted choices on abort, destruction, crash or expiry", async () => {
    vi.useFakeTimers();
    const owner = caller();
    for (const revoke of [
      (id: string) => owner.abort(id),
      () => owner.event.sender.emit("destroyed"),
      () => owner.event.sender.emit("render-process-gone"),
      () => vi.advanceTimersByTime(600_000),
    ]) {
      const { saveId } = await owner.begin();
      await revoke(saveId);
      await expect(owner.commit(saveId, Uint8Array.of(1))).rejects.toThrow("INVALID_SAVE_ID");
    }
    expect(await readdir(directory)).toEqual([]);
  });

  it("rejects non-byte or oversized payloads and consumes their grants", async () => {
    const owner = caller();
    for (const bytes of [new Uint16Array(2), new Uint8Array(50 * 1024 * 1024 + 1)]) {
      const { saveId } = await owner.begin();
      await expect(owner.commit(saveId, bytes)).rejects.toThrow(
        bytes instanceof Uint16Array ? "INVALID_FILE_BYTES" : "FILE_TOO_LARGE",
      );
      await expect(owner.commit(saveId, Uint8Array.of(1))).rejects.toThrow("INVALID_SAVE_ID");
    }
    expect(await readdir(directory)).toEqual([]);
  });
});
