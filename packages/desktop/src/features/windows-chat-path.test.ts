import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { clipboard, dialog, ipcMain, shell } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMainWindowDocumentVersion, getMainWindows } from "../window/main-windows.js";
import { createExternalAppRuntime } from "./external-app-runtime.js";
import { registerOpenerHandlers } from "./opener.js";
import { DEFAULT_DESKTOP_SETTINGS } from "../settings/desktop-settings.js";

vi.mock("electron", () => ({
  clipboard: { writeText: vi.fn() },
  dialog: { showMessageBox: vi.fn() },
  ipcMain: { handle: vi.fn() },
  shell: { openPath: vi.fn(), showItemInFolder: vi.fn() },
}));
vi.mock("../window/main-windows.js", () => ({
  getMainWindows: vi.fn(),
  getMainWindowDocumentVersion: vi.fn(),
}));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof fs>();
  return {
    ...actual,
    open: vi.fn(actual.open),
    realpath: vi.fn(actual.realpath),
    stat: vi.fn(actual.stat),
  };
});

const realFs = await vi.importActual<typeof fs>("node:fs/promises");
const openBrowser = vi.fn(async (_url: string) => {});
const mainFrame = {};
const sender = { mainFrame, isDestroyed: () => false };
const owner = { webContents: sender } as Electron.BrowserWindow;
const event = { sender, senderFrame: mainFrame } as Electron.IpcMainInvokeEvent;

let fixture: string;
let handle: (event: Electron.IpcMainInvokeEvent, input: unknown) => unknown;

// On non-Windows hosts, preserve real file identity and junction behavior using a virtual drive.
const toWindows = (filePath: string) =>
  process.platform === "win32" ? filePath : `C:${filePath.replaceAll("/", "\\")}`;
const toDisk = (filePath: string) =>
  process.platform === "win32" ? filePath : filePath.slice(2).replaceAll("\\", "/");

beforeEach(async () => {
  vi.resetAllMocks();
  fixture = await realFs.realpath(await fs.mkdtemp(path.join(tmpdir(), "omp-chat-path-")));
  await fs.mkdir(path.join(fixture, "workspace"));
  await fs.mkdir(path.join(fixture, "Downloads"));
  vi.mocked(getMainWindows).mockReturnValue([owner]);
  vi.mocked(getMainWindowDocumentVersion).mockReturnValue(1);
  vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 2, checkboxChecked: false });
  vi.mocked(shell.openPath).mockResolvedValue("");
  vi.mocked(fs.open).mockImplementation((filePath, flags) =>
    realFs.open(toDisk(String(filePath)), flags),
  );
  vi.mocked(fs.realpath).mockImplementation(async (filePath) =>
    toWindows(await realFs.realpath(toDisk(String(filePath)))),
  );
  vi.mocked(fs.stat).mockImplementation((filePath) =>
    realFs.stat(toDisk(String(filePath)), { bigint: true }),
  );
  registerOpenerHandlers({
    runtime: createExternalAppRuntime({ platform: "win32" }),
    settingsStore: { get: async () => DEFAULT_DESKTOP_SETTINGS },
    openSystemUrl: openBrowser,
  });
  const registered = vi
    .mocked(ipcMain.handle)
    .mock.calls.find(([channel]) => channel === "paseo:opener:openWindowsChatPath");
  if (!registered) throw new Error("Windows chat path handler was not registered");
  handle = registered[1];
});

afterEach(async () => {
  await fs.rm(fixture, { recursive: true, force: true });
});

async function file(relative: string) {
  const absolute = path.join(fixture, relative);
  await fs.writeFile(absolute, "inert test file");
  return toWindows(absolute);
}

const click = (target: string, locale = "en") => handle(event, { path: target, locale });

function choose(response: number) {
  vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response, checkboxChecked: false });
}

describe("Windows chat path opener", () => {
  it("returns workspace-external Markdown bytes without invoking the shell", async () => {
    const target = await file("Downloads/SKILL.md");
    expect(await handle(event, { path: target, preview: true })).toEqual({
      bytes: new TextEncoder().encode("inert test file"),
    });
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it("previews a workspace-external PNG as binary data without launching it", async () => {
    const png = await fs.readFile(new URL("../../assets/64x64.png", import.meta.url));
    const target = path.join(fixture, "Downloads", "海滩 全景.PNG");
    await fs.writeFile(target, png);
    const result = await handle(event, { path: toWindows(target), preview: true });
    expect(result).toEqual({ bytes: new Uint8Array(png) });
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it.each([
    ["photo.webp", 16, "imageTooLarge"],
    ["notes.txt", 2, "tooLarge"],
  ] as const)("rejects %s above its preview limit before reading it", async (name, mib, error) => {
    const target = await file(`Downloads/${name}`);
    await fs.truncate(toDisk(target), mib * 1024 * 1024 + 1);
    expect(await handle(event, { path: target, preview: true })).toEqual({ error });
    expect(fs.open).not.toHaveBeenCalled();
  });

  it("does not expose installer bytes through preview", async () => {
    const target = await file("Downloads/installer.exe");
    expect(await handle(event, { path: target, preview: true })).toEqual({ error: "unsupported" });
    expect(shell.openPath).not.toHaveBeenCalled();
  });
  it.each(["workspace/installer.exe", "Downloads/安装 包.MSI", "Downloads/setup.msix"])(
    "opens %s only after confirmation of its exact path",
    async (name) => {
      const target = await file(name);
      const decision = Promise.withResolvers<Electron.MessageBoxReturnValue>();
      vi.mocked(dialog.showMessageBox).mockReturnValueOnce(decision.promise);
      const pending = click(target.replaceAll("\\", "/"), "zh-CN");
      await vi.waitFor(() =>
        expect(dialog.showMessageBox).toHaveBeenCalledWith(owner, {
          type: "warning",
          message: "要运行此安装程序吗？",
          detail: target,
          buttons: ["运行安装程序", "在资源管理器中显示", "取消"],
          defaultId: 2,
          cancelId: 2,
          noLink: true,
        }),
      );
      expect(shell.openPath).not.toHaveBeenCalled();
      decision.resolve({ response: 0, checkboxChecked: false });
      await pending;
      expect(shell.openPath).toHaveBeenCalledExactlyOnceWith(target);
      expect(shell.showItemInFolder).not.toHaveBeenCalled();
    },
  );

  it("dismisses an installer without opening it, and can reveal without launching", async () => {
    const target = await file("Downloads/setup.exe");
    await click(target);
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
    choose(1);
    await click(target);
    expect(shell.showItemInFolder).toHaveBeenCalledExactlyOnceWith(target);
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it("opens ordinary files and directories locally, and uses the selected browser for HTML", async () => {
    const workspace = await file("workspace/report.pdf");
    const downloads = await file("Downloads/image.png");
    const audio = await file("Downloads/试听 音频.WAV");
    const video = await file("Downloads/短片.MP4");
    const downloadDir = toWindows(path.join(fixture, "Downloads"));
    const html = await file("Downloads/中文 page.html");
    await click(workspace);
    await click(downloads);
    await click(audio);
    await click(video);
    await click(`${downloadDir}/`);
    await click(html);
    expect(vi.mocked(shell.openPath).mock.calls).toEqual([
      [workspace],
      [downloads],
      [audio],
      [video],
      [downloadDir],
    ]);
    expect(openBrowser).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^file:\/\/\/[A-Za-z]:\/.*\/%E4%B8%AD%E6%96%87%20page\.html$/),
    );
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it.each([".cmd", ".ps1", ".lnk", ".svg", ".bin"])(
    "gives reveal and copy, but no ability to launch a %s file",
    async (extension) => {
      const target = await file(`Downloads/payload${extension}`);
      choose(0);
      await click(target);
      expect(dialog.showMessageBox).toHaveBeenCalledWith(
        owner,
        expect.objectContaining({
          message: "This file type cannot be opened from chat.",
          buttons: ["Copy path", "Show in File Explorer", "Cancel"],
        }),
      );
      expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith(target);
      choose(1);
      await click(target);
      expect(shell.showItemInFolder).toHaveBeenCalledExactlyOnceWith(target);
      expect(shell.openPath).not.toHaveBeenCalled();
      expect(openBrowser).not.toHaveBeenCalled();
    },
  );

  it("offers to locate a supported file when Windows has no usable association", async () => {
    const target = await file("Downloads/report.pdf");
    vi.mocked(shell.openPath).mockResolvedValueOnce("No association");
    choose(1);
    await click(target);
    expect(dialog.showMessageBox).toHaveBeenCalledWith(
      owner,
      expect.objectContaining({
        message: "Windows could not open this file or folder.",
        detail: target,
      }),
    );
    expect(shell.showItemInFolder).toHaveBeenCalledExactlyOnceWith(target);
  });

  it("reveals a junction target but does not open it as a document or installer", async () => {
    const inside = path.join(fixture, "workspace", "linked");
    await fs.symlink(path.join(fixture, "Downloads"), inside, "junction");
    for (const name of ["setup.exe", "report.pdf", "试听.WAV", "短片.MP4"]) {
      const target = await file(`Downloads/${name}`);
      choose(1);
      await click(toWindows(path.join(inside, name)));
      expect(dialog.showMessageBox).toHaveBeenLastCalledWith(
        owner,
        expect.objectContaining({
          message: expect.stringContaining("different location"),
          detail: target,
          buttons: ["Copy path", "Show in File Explorer", "Cancel"],
        }),
      );
      expect(shell.showItemInFolder).toHaveBeenLastCalledWith(target);
    }
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it("shows a missing-file error and rejects a replacement at the same path after confirmation", async () => {
    const target = await file("Downloads/setup.exe");
    const decision = Promise.withResolvers<Electron.MessageBoxReturnValue>();
    vi.mocked(dialog.showMessageBox).mockReturnValueOnce(decision.promise);
    const pending = expect(click(target)).rejects.toThrow("changed");
    await vi.waitFor(() => expect(dialog.showMessageBox).toHaveBeenCalledTimes(1));
    await fs.rename(toDisk(target), path.join(fixture, "Downloads", "moved.exe"));
    await expect(click(target)).rejects.toThrow("moved or removed");
    await fs.writeFile(toDisk(target), "replacement file");
    decision.resolve({ response: 0, checkboxChecked: false });
    await pending;
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it("rejects foreign frames and dangerous path syntax without invoking the shell", async () => {
    const target = await file("Downloads/setup.exe");
    await expect(handle({ ...event, senderFrame: null }, { path: target })).rejects.toThrow(
      "main application window",
    );
    for (const invalid of [
      "C:setup.exe",
      "C:/setup.exe:stream",
      "C:/aux.txt",
      "C:/shell.exe./",
      "\\\\server\\share\\setup.exe",
      "file:///C:/setup.exe",
    ]) {
      await expect(click(invalid)).rejects.toThrow("not a supported local Windows path");
    }
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it("ignores a pending confirmation after the owning document reloads", async () => {
    const target = await file("Downloads/setup.exe");
    const decision = Promise.withResolvers<Electron.MessageBoxReturnValue>();
    vi.mocked(dialog.showMessageBox).mockReturnValueOnce(decision.promise);
    const pending = click(target);
    await vi.waitFor(() => expect(dialog.showMessageBox).toHaveBeenCalledTimes(1));
    vi.mocked(getMainWindowDocumentVersion).mockReturnValue(2);
    decision.resolve({ response: 0, checkboxChecked: false });
    await pending;
    expect(shell.openPath).not.toHaveBeenCalled();
  });
});
