import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IpcMainInvokeEvent } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerLocalModelProtectionIpc } from "./local-model-protection.js";

const host = vi.hoisted(() => ({
  profile: "",
  handlers: new Map<string, (event: IpcMainInvokeEvent, request?: unknown) => Promise<unknown>>(),
  send: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => host.profile },
  ipcMain: { handle: host.handlers.set.bind(host.handlers) },
}));
const frame = { url: "omp-desktop://app/", detached: false, send: host.send };
const sender = { mainFrame: frame, isDestroyed: () => false };
const caller = { sender, senderFrame: frame } as unknown as IpcMainInvokeEvent;
vi.mock("../window/main-windows.js", () => ({
  isMainWindowSender: (source: unknown) => source === sender,
  getMainWindows: () => [{ webContents: sender }],
}));

beforeEach(async () => {
  host.profile = await mkdtemp(path.join(tmpdir(), "omp-model-protection-"));
  host.send.mockClear();
  registerLocalModelProtectionIpc(frame.url);
});
afterEach(async () => {
  host.handlers.clear();
  await rm(host.profile, { recursive: true, force: true });
});

it("accepts only one writer per revision and keeps the winner across restart", async () => {
  const read = host.handlers.get("omp:local-model-protection:read")!;
  const write = host.handlers.get("omp:local-model-protection:write")!;
  const protection = { defaultProtectAll: false, protectedServerIds: ["host"] };
  const { revision } = (await read(caller)) as { revision: number };
  const [first, stale] = await Promise.all([
    write(caller, { expectedRevision: revision, protection }),
    write(caller, {
      expectedRevision: revision,
      protection: { ...protection, protectedServerIds: [] },
    }),
  ]);
  const latest = await read(caller);
  expect(first).toEqual({ committed: true, snapshot: latest });
  expect(stale).toEqual({ committed: false, snapshot: latest });
  expect(host.send).toHaveBeenCalledExactlyOnceWith("omp:local-model-protection:changed", latest);
  registerLocalModelProtectionIpc(frame.url);
  expect(await host.handlers.get("omp:local-model-protection:read")!(caller)).toMatchObject({
    raw: JSON.stringify(protection),
  });
});

it("does not replace a record that became unreadable during an unlock", async () => {
  const read = host.handlers.get("omp:local-model-protection:read")!;
  const write = host.handlers.get("omp:local-model-protection:write")!;
  const { revision } = (await read(caller)) as { revision: number };
  await writeFile(path.join(host.profile, "local-model-bridge-protection.json"), "{");
  await expect(
    write(caller, {
      expectedRevision: revision,
      protection: { defaultProtectAll: false, protectedServerIds: [] },
    }),
  ).resolves.toMatchObject({ committed: false, snapshot: { raw: "{" } });
  expect(host.send).not.toHaveBeenCalled();
  expect(await read(caller)).toMatchObject({ raw: "{" });
});
