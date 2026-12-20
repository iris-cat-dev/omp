import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { render } from "../../output/render.js";
import { runPairCommand } from "./pair.js";
import { runDaemonRelayCommand } from "./relay.js";

const connect = vi.hoisted(() => vi.fn());
vi.mock("../../utils/client.js", () => ({ tryConnectToDaemon: connect }));

const homes: string[] = [];
afterEach(async () => {
  connect.mockReset();
  vi.unstubAllEnvs();
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

function terminal(interactive: boolean) {
  return {
    isInteractive: () => interactive,
    confirmRotation: vi.fn(async () => false),
    confirmRelay: vi.fn(async () => false),
    output: {
      columns: undefined,
      success: vi.fn(),
      writeStdout: vi.fn(),
      writeStderr: vi.fn(),
      setExitCode: vi.fn(),
    },
  };
}

async function localDaemon() {
  const home = await mkdtemp(path.join(os.tmpdir(), "omp-relay-"));
  homes.push(home);
  await writeFile(path.join(home, "server-id"), "srv_local\n");
  const features = { daemonStatusRpc: true, relayConfig: true, relayPairingRotation: true };
  const client = {
    getLastServerInfoMessage: vi.fn().mockReturnValue({ serverId: "srv_local", features }),
    rotateDaemonPairingOffer: vi.fn(),
    getDaemonPairingOffer: vi.fn(),
    patchDaemonConfig: vi.fn(),
    close: vi.fn(async () => undefined),
  };
  connect.mockResolvedValue(client);
  return { home, client, features };
}

test.each([
  { interactive: false, flags: {} },
  { interactive: true, flags: { json: true } },
  { interactive: true, flags: { format: "json" } },
])(
  "rotation requires explicit --yes for $flags (TTY: $interactive)",
  async ({ interactive, flags }) => {
    const io = terminal(interactive);
    await runPairCommand({ rotate: true, ...flags }, io);
    expect(io.output.writeStderr).toHaveBeenCalledWith(expect.stringMatching(/revokes.*--yes/));
    expect(io.output.setExitCode).toHaveBeenCalledWith(1);
    expect(io.confirmRotation).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  },
);

test.each([{ relay: true }, { relayAddress: "wss://relay.example.test" }])(
  "explicit confirmation cannot combine rotation with %o",
  async (flags) => {
    const io = terminal(false);
    await runPairCommand({ rotate: true, yes: true, json: true, ...flags }, io);
    expect(JSON.parse(io.output.writeStderr.mock.calls[0]![0]).code).toBe("INVALID_OPTIONS");
    expect(io.output.setExitCode).toHaveBeenCalledWith(1);
    expect(connect).not.toHaveBeenCalled();
  },
);

test("declining a reset neither connects nor prints an offer", async () => {
  const io = terminal(true);
  await runPairCommand({ rotate: true }, io);
  expect(io.confirmRotation).toHaveBeenCalledOnce();
  expect(io.output.setExitCode).toHaveBeenCalledWith(1);
  expect(io.output.writeStdout).not.toHaveBeenCalled();
  expect(connect).not.toHaveBeenCalled();
});

test("confirmed rotation while off succeeds without enabling relay or fetching an offer", async () => {
  const { home, client } = await localDaemon();
  const io = terminal(true);
  io.confirmRotation.mockResolvedValue(true);
  client.rotateDaemonPairingOffer.mockResolvedValue({ relayEnabled: false, url: "", qr: null });
  await runPairCommand({ home, rotate: true }, io);
  expect(io.confirmRotation).toHaveBeenCalledBefore(client.rotateDaemonPairingOffer);
  expect(client.rotateDaemonPairingOffer).toHaveBeenCalledOnce();
  expect(io.confirmRelay).not.toHaveBeenCalled();
  expect(client.getDaemonPairingOffer).not.toHaveBeenCalled();
  expect(client.patchDaemonConfig).not.toHaveBeenCalled();
  expect(io.output.success).toHaveBeenCalledWith(expect.stringContaining("remains disabled"));
  expect(io.output.setExitCode).not.toHaveBeenCalled();
});

test("offline rotation never falls back to a local pairing offer", async () => {
  const { home } = await localDaemon();
  connect.mockResolvedValue(null);
  const io = terminal(false);
  await runPairCommand({ home, rotate: true, yes: true, json: true }, io);
  expect(io.output.writeStdout).not.toHaveBeenCalled();
  expect(JSON.parse(io.output.writeStderr.mock.calls[0]![0]).code).toBe("ROTATION_FAILED");
  expect(io.output.setExitCode).toHaveBeenCalledWith(1);
});

test("a shell override cannot authorize a different daemon for either mutation", async () => {
  const { home, client, features } = await localDaemon();
  vi.stubEnv("PASEO_SERVER_ID", "srv_other");
  client.getLastServerInfoMessage.mockReturnValue({ serverId: "srv_other", features });
  const io = terminal(false);
  await runPairCommand({ home, rotate: true, yes: true, json: true }, io);
  expect(io.output.writeStderr).toHaveBeenCalledWith(expect.stringContaining("different"));
  await expect(runDaemonRelayCommand("off", { home }, new Command())).rejects.toMatchObject({
    message: expect.stringContaining("different"),
  });
  expect(client.rotateDaemonPairingOffer).not.toHaveBeenCalled();
  expect(client.patchDaemonConfig).not.toHaveBeenCalled();
  expect(client.close).toHaveBeenCalledTimes(2);
});

test("unsupported rotation and launch-locked relay never issue mutation RPCs", async () => {
  const { home, client } = await localDaemon();
  client.getLastServerInfoMessage.mockReturnValue({
    serverId: "srv_local",
    features: { daemonStatusRpc: true, relayConfig: true, relayEnabledMutable: false },
  });
  const io = terminal(false);
  await runPairCommand({ home, rotate: true, yes: true, json: true }, io);
  expect(io.output.writeStderr).toHaveBeenCalledWith(expect.stringContaining("Update"));
  await expect(runDaemonRelayCommand("on", { home }, new Command())).rejects.toMatchObject({
    message: expect.stringContaining("launch override"),
  });
  expect(client.rotateDaemonPairingOffer).not.toHaveBeenCalled();
  expect(client.patchDaemonConfig).not.toHaveBeenCalled();
});

test("toggling relay changes only enabled and does not fetch or print credentials", async () => {
  const { home, client } = await localDaemon();
  client.patchDaemonConfig.mockResolvedValue({
    config: { relay: { enabled: true, endpoint: "private.example.test" }, plugins: {} },
  });
  const result = await runDaemonRelayCommand("on", { home }, new Command());
  expect(client.patchDaemonConfig).toHaveBeenCalledWith({ relay: { enabled: true } });
  expect(client.getDaemonPairingOffer).not.toHaveBeenCalled();
  expect(client.rotateDaemonPairingOffer).not.toHaveBeenCalled();
  expect(JSON.parse(render(result, { format: "json" }))).toEqual({ relayEnabled: true });
  expect(render(result)).toBe("Relay enabled.");
});
