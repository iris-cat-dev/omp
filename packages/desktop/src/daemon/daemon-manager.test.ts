import { EventEmitter } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { setImmediate as nextTurn } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_DESKTOP_SETTINGS } from "../settings/desktop-settings";
import {
  resetLoginShellEnvForTesting,
  startLoginShellEnvInheritance,
} from "../login-shell-env";
import {
  createDaemonCommandHandlers,
  prestartDesktopDaemon,
  resetDesktopDaemonPrestartForTesting,
  stopDesktopDaemonViaCli,
} from "./daemon-manager";

const mocks = vi.hoisted(() => ({
  paseoHome: "/tmp/paseo-desktop-daemon-manager-test-home",
  settings: {
    releaseChannel: "stable",
    daemon: {
      manageBuiltInDaemon: true,
      keepRunningAfterQuit: true,
    },
  },
  daemonOperation: vi.fn(),
  prepareForAppUpdate: vi.fn(),
  runExternalCliTextCommand: vi.fn(),
  createNodeEntrypointInvocation: vi.fn(() => ({
    command: "node",
    args: [],
    env: { PATH: "/usr/bin" },
  })),
  spawnProcess: vi.fn(),
  logInfo: vi.fn(),
  logError: vi.fn(),
  appLogPath: "/tmp/paseo-desktop-daemon-manager-test-main.log",
  getElectronLogFile: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    getPath: vi.fn(() => "/tmp/paseo-user-data"),
    getVersion: vi.fn(() => "1.2.3"),
    isPackaged: true,
  },
  ipcMain: { handle: vi.fn() },
  powerMonitor: { getSystemIdleTime: vi.fn(() => 0) },
}));

vi.mock("electron-log/main", () => ({
  default: {
    info: mocks.logInfo,
    error: mocks.logError,
    transports: {
      file: {
        getFile: mocks.getElectronLogFile,
      },
    },
  },
}));

vi.mock("@omp-desktop/server/paseo-home", () => ({
  resolvePaseoHome: vi.fn(() => mocks.paseoHome),
}));

vi.mock("@omp-desktop/server/utils/spawn", () => ({
  spawnProcess: mocks.spawnProcess,
}));

vi.mock("../settings/desktop-settings-electron.js", () => ({
  getDesktopSettingsStore: () => ({
    get: async () => mocks.settings,
    patch: vi.fn(),
    migrateLegacyRendererSettings: vi.fn(),
  }),
  launchAtLoginController: { get: vi.fn(), set: vi.fn() },
}));

vi.mock("./runtime-paths.js", () => ({
  createNodeEntrypointInvocation: mocks.createNodeEntrypointInvocation,
  resolveDesktopSdkRoot: vi.fn(
    () => "/tmp/resources/omp-sdk/node_modules/@oh-my-pi/pi-coding-agent",
  ),
  resolveDaemonRunnerEntrypoint: vi.fn(() => ({
    entryPath: "/tmp/daemon.js",
    execArgv: [],
  })),
}));

vi.mock("./cli/external.js", () => ({
  runExternalCliJsonCommand: (args: string[]) => mocks.daemonOperation(args),
  runExternalCliTextCommand: mocks.runExternalCliTextCommand,
}));

vi.mock("@omp-desktop/cli/dist/commands/daemon/status-probe.js", () => ({
  queryLocalDaemonStatus: () => mocks.daemonOperation("status"),
}));

function desktopSettingsWithManagement(enabled: boolean) {
  return {
    ...DEFAULT_DESKTOP_SETTINGS,
    daemon: {
      ...DEFAULT_DESKTOP_SETTINGS.daemon,
      manageBuiltInDaemon: enabled,
    },
  };
}

type MockChildProcess = EventEmitter & {
  pid: number;
  spawnfile: string;
  spawnargs: string[];
  unref: ReturnType<typeof vi.fn>;
};

function createMockChildProcess(): MockChildProcess {
  const child = new EventEmitter() as MockChildProcess;
  child.pid = 1234;
  child.spawnfile = "node";
  child.spawnargs = ["node", "daemon.js"];
  child.unref = vi.fn();
  return child;
}

function scheduleFailedStartup(child: MockChildProcess): void {
  setImmediate(() => {
    child.emit("exit", 1, null);
  });
}

describe("daemon-manager commands", () => {
  beforeEach(() => {
    resetDesktopDaemonPrestartForTesting();
    resetLoginShellEnvForTesting();
    mocks.settings = DEFAULT_DESKTOP_SETTINGS;
    mocks.prepareForAppUpdate.mockReset().mockResolvedValue(undefined);
    mocks.daemonOperation.mockReset();
    mocks.runExternalCliTextCommand.mockReset();
    mocks.createNodeEntrypointInvocation.mockReset();
    mocks.createNodeEntrypointInvocation.mockReturnValue({
      command: "node",
      args: [],
      env: { PATH: "/usr/bin" },
    });
    mocks.spawnProcess.mockReset();
    mocks.logInfo.mockReset();
    mocks.logError.mockReset();
    mocks.getElectronLogFile.mockReset();
    mocks.getElectronLogFile.mockReturnValue({ path: mocks.appLogPath });
    rmSync(mocks.paseoHome, { recursive: true, force: true });
    rmSync(mocks.appLogPath, { force: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(mocks.paseoHome, { recursive: true, force: true });
    rmSync(mocks.appLogPath, { force: true });
  });

  it("refuses start and restart while built-in daemon management is disabled", async () => {
    mocks.settings = desktopSettingsWithManagement(false);
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    await expect(handlers.start_desktop_daemon()).rejects.toThrow(
      "Built-in daemon management is disabled.",
    );
    await expect(handlers.restart_desktop_daemon()).rejects.toThrow(
      "Built-in daemon management is disabled.",
    );

    expect(mocks.daemonOperation).not.toHaveBeenCalled();
    expect(mocks.spawnProcess).not.toHaveBeenCalled();
  });

  it("keeps stop callable while built-in daemon management is disabled", async () => {
    mocks.settings = desktopSettingsWithManagement(false);
    mocks.daemonOperation.mockResolvedValue({
      localDaemon: "stopped",
      serverId: "",
    });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    await expect(handlers.stop_desktop_daemon()).resolves.toEqual({
      serverId: "",
      status: "stopped",
      listen: null,
      hostname: null,
      pid: null,
      home: mocks.paseoHome,
      version: null,
      desktopManaged: false,
      distributionIdentity: null,
      error: null,
    });

  });

  it("keeps a live supervisor visibly starting even if its endpoint is reachable", async () => {
    mocks.daemonOperation.mockResolvedValue({
      localDaemon: "starting",
      connectedDaemon: "reachable",
      serverId: "warming-up",
      pid: 4242,
      listen: "127.0.0.1:6767",
      desktopManaged: true,
    });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    await expect(handlers.desktop_daemon_status()).resolves.toMatchObject({
      status: "starting",
      pid: 4242,
      desktopManaged: true,
    });
    expect(mocks.spawnProcess).not.toHaveBeenCalled();
  });

  it("shares startup status checks and verifies the spawned supervisor as soon as it is ready", async () => {
    vi.useFakeTimers();
    const initialStatus = Promise.withResolvers<unknown>();
    const child = createMockChildProcess();
    mocks.spawnProcess.mockReturnValue(child);
    mocks.daemonOperation.mockReturnValueOnce(initialStatus.promise).mockResolvedValue({
      localDaemon: "running",
      connectedDaemon: "reachable",
      serverId: "ready",
      pid: child.pid,
      listen: "127.0.0.1:6767",
      desktopManaged: true,
      desktopDistributionIdentity: "public",
    });
    const handlers = createDaemonCommandHandlers({ prepareForAppUpdate: mocks.prepareForAppUpdate });
    const status = handlers.desktop_daemon_status();
    const firstStart = handlers.start_desktop_daemon();
    const secondStart = handlers.start_desktop_daemon();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.daemonOperation).toHaveBeenCalledTimes(1);

    initialStatus.resolve({ localDaemon: "stopped" });
    await expect(status).resolves.toMatchObject({ status: "stopped" });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.spawnProcess).toHaveBeenCalledTimes(1);
    expect(mocks.daemonOperation).toHaveBeenCalledTimes(1);

    child.emit("message", { type: "paseo:ready", listen: "127.0.0.1:6767" });
    await expect(Promise.all([firstStart, secondStart])).resolves.toEqual([
      expect.objectContaining({ status: "running", pid: child.pid }),
      expect.objectContaining({ status: "running", pid: child.pid }),
    ]);
    expect(mocks.daemonOperation).toHaveBeenCalledTimes(2);
  });

  it("waits for an already-starting supervisor without spawning or reclaiming its lock", async () => {
    vi.useFakeTimers();
    const starting = {
      localDaemon: "starting",
      connectedDaemon: "not_probed",
      serverId: "warming-up",
      pid: 4242,
      listen: "127.0.0.1:6767",
      desktopManaged: true,
    };
    mocks.daemonOperation
      .mockResolvedValueOnce(starting)
      .mockResolvedValueOnce(starting)
      .mockResolvedValue({
        ...starting,
        localDaemon: "running",
        connectedDaemon: "reachable",
        daemonVersion: "1.2.3",
        desktopDistributionIdentity: "public",
      });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });
    const result = handlers.start_desktop_daemon();
    await vi.advanceTimersByTimeAsync(200);

    await expect(result).resolves.toMatchObject({ status: "running", pid: 4242 });
    expect(mocks.spawnProcess).not.toHaveBeenCalled();
    expect(mocks.createNodeEntrypointInvocation).not.toHaveBeenCalled();
    expect(mocks.daemonOperation).not.toHaveBeenCalledWith(
      expect.arrayContaining(["stop"]),
    );
  });

  it.each(["existing", "detached"] as const)(
    "rejects readiness timeout without stopping or duplicating the %s supervisor",
    async (startup) => {
      vi.useFakeTimers();
      const starting = {
        localDaemon: "starting",
        connectedDaemon: "not_probed",
        serverId: "warming-up",
        pid: 4242,
        listen: "127.0.0.1:6767",
        desktopManaged: true,
      };
      mocks.daemonOperation.mockResolvedValue(starting);
      if (startup === "detached") {
        mocks.daemonOperation.mockResolvedValueOnce({ localDaemon: "stopped" });
        mocks.spawnProcess.mockReturnValue(createMockChildProcess());
      }
      const handlers = createDaemonCommandHandlers({
        prepareForAppUpdate: mocks.prepareForAppUpdate,
      });
      const result = handlers.start_desktop_daemon();
      const rejection = expect(result).rejects.toThrow(/Timed out.*daemon readiness/);
      await vi.runAllTimersAsync();
      await rejection;

      expect(mocks.spawnProcess).toHaveBeenCalledTimes(startup === "detached" ? 1 : 0);
      expect(mocks.daemonOperation).not.toHaveBeenCalledWith(
        expect.arrayContaining(["stop"]),
      );
      await expect(handlers.desktop_daemon_status()).resolves.toMatchObject({
        status: "starting",
        pid: 4242,
      });
    },
  );

  it.each(["stopped", "unresponsive"])(
    "rejects when a warming supervisor becomes %s without spawning a replacement",
    async (localDaemon) => {
      vi.useFakeTimers();
      mocks.daemonOperation
        .mockResolvedValueOnce({ localDaemon: "starting", desktopManaged: true, pid: 4242 })
        .mockResolvedValue({ localDaemon, connectedDaemon: "unreachable", desktopManaged: true });
      const handlers = createDaemonCommandHandlers({
        prepareForAppUpdate: mocks.prepareForAppUpdate,
      });
      const rejection = expect(handlers.start_desktop_daemon()).rejects.toThrow(
        /Timed out.*daemon readiness/,
      );
      await vi.runAllTimersAsync();
      await rejection;

      expect(mocks.spawnProcess).not.toHaveBeenCalled();
      expect(mocks.daemonOperation).not.toHaveBeenCalledWith(
        expect.arrayContaining(["stop"]),
      );
    },
  );

  it.each([
    {
      boundary: "unreachable API",
      connectedDaemon: "auth_required",
      serverId: "ready",
      listen: "127.0.0.1:6767",
    },
    {
      boundary: "blank server id",
      connectedDaemon: "reachable",
      serverId: " ",
      listen: "127.0.0.1:6767",
    },
    {
      boundary: "blank listen address",
      connectedDaemon: "reachable",
      serverId: "ready",
      listen: " ",
    },
  ])(
    "does not fulfill readiness with a $boundary",
    async ({ connectedDaemon, serverId, listen }) => {
      vi.useFakeTimers();
      mocks.daemonOperation
        .mockResolvedValueOnce({ localDaemon: "starting", desktopManaged: true, pid: 4242 })
        .mockResolvedValue({
          localDaemon: "running",
          connectedDaemon,
          serverId,
          listen,
          desktopManaged: true,
          desktopDistributionIdentity: "public",
          daemonVersion: "1.2.3",
        });
      const handlers = createDaemonCommandHandlers({
        prepareForAppUpdate: mocks.prepareForAppUpdate,
      });
      const rejection = expect(handlers.start_desktop_daemon()).rejects.toThrow(
        /Timed out.*daemon readiness/,
      );
      await vi.runAllTimersAsync();
      await rejection;

      expect(mocks.spawnProcess).not.toHaveBeenCalled();
      expect(mocks.daemonOperation).not.toHaveBeenCalledWith(
        expect.arrayContaining(["stop"]),
      );
    },
  );

  it("includes status probe failure diagnostics when readiness cannot be established", async () => {
    vi.useFakeTimers();
    mocks.daemonOperation
      .mockResolvedValueOnce({ localDaemon: "starting", desktopManaged: true, pid: 4242 })
      .mockRejectedValue(new Error("daemon status unavailable"));
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });
    const rejection = expect(handlers.start_desktop_daemon()).rejects.toThrow(
      /Timed out.*daemon readiness.*daemon status unavailable/,
    );
    await vi.runAllTimersAsync();
    await rejection;

    expect(mocks.spawnProcess).not.toHaveBeenCalled();
    expect(mocks.daemonOperation).not.toHaveBeenCalledWith(
      expect.arrayContaining(["stop"]),
    );
  });

  it.each([null, `private-three-plugins:${"a".repeat(64)}`])(
    "preserves a warming daemon when readiness reveals incompatible identity %s",
    async (identity) => {
      mocks.daemonOperation
        .mockResolvedValueOnce({
          localDaemon: "starting",
          connectedDaemon: "not_probed",
          pid: 4242,
          desktopManaged: true,
        })
        .mockResolvedValue({
          localDaemon: "running",
          connectedDaemon: "reachable",
          serverId: "other-distribution",
          pid: 4242,
          listen: "127.0.0.1:6767",
          daemonVersion: "1.2.2",
          desktopManaged: true,
          desktopDistributionIdentity: identity,
        });
      const handlers = createDaemonCommandHandlers({
        prepareForAppUpdate: mocks.prepareForAppUpdate,
      });

      await expect(handlers.start_desktop_daemon()).rejects.toThrow(
        "different or unverified OMP Desktop distribution",
      );
      expect(mocks.spawnProcess).not.toHaveBeenCalled();
      expect(mocks.daemonOperation).not.toHaveBeenCalledWith(
        expect.arrayContaining(["stop"]),
      );
    },
  );

  it("checks the version after a warming compatible daemon becomes ready", async () => {
    const ready = {
      localDaemon: "running",
      connectedDaemon: "reachable",
      serverId: "old-version",
      pid: 4242,
      listen: "127.0.0.1:6767",
      daemonVersion: "1.2.2",
      desktopManaged: true,
      desktopDistributionIdentity: "public",
    };
    mocks.daemonOperation
      .mockResolvedValueOnce({ ...ready, localDaemon: "starting", daemonVersion: null })
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce({ action: "stopped" })
      .mockResolvedValue({ localDaemon: "stopped" });
    mocks.spawnProcess.mockImplementation(() => {
      const child = createMockChildProcess();
      scheduleFailedStartup(child);
      return child;
    });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    await expect(handlers.start_desktop_daemon()).rejects.toThrow(
      "Daemon failed to start: exit code 1",
    );
    expect(mocks.daemonOperation).toHaveBeenNthCalledWith(
      4,
      expect.arrayContaining(["daemon", "stop"]),
    );
    expect(mocks.spawnProcess).toHaveBeenCalledTimes(1);
  });

  it("allows an explicit stop while the managed worker is still starting", async () => {
    mocks.daemonOperation
      .mockResolvedValueOnce({
        localDaemon: "starting",
        connectedDaemon: "not_probed",
        serverId: "warming-up",
        pid: 4242,
        listen: "127.0.0.1:6767",
        desktopManaged: true,
      })
      .mockResolvedValueOnce({ action: "stopped", reason: "owner_pid_signal" })
      .mockResolvedValueOnce({ localDaemon: "stopped" });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    await expect(handlers.stop_desktop_daemon()).resolves.toMatchObject({ status: "stopped" });
    expect(mocks.daemonOperation).toHaveBeenNthCalledWith(
      2,
      expect.arrayContaining(["daemon", "stop"]),
    );
  });

  it("reports a fresh state after stopping even if an earlier status read is still pending", async () => {
    const stopping = Promise.withResolvers<void>();
    const stopped = Promise.withResolvers<unknown>();
    const previousStarted = Promise.withResolvers<void>();
    const stale = Promise.withResolvers<unknown>();
    const running = {
      localDaemon: "running",
      connectedDaemon: "reachable",
      pid: 4242,
      desktopManaged: true,
    };
    mocks.daemonOperation
      .mockResolvedValueOnce(running)
      .mockImplementationOnce(() => {
        stopping.resolve();
        return stopped.promise;
      })
      .mockImplementationOnce(() => {
        previousStarted.resolve();
        return stale.promise;
      })
      .mockResolvedValueOnce({ localDaemon: "stopped" });
    const handlers = createDaemonCommandHandlers({ prepareForAppUpdate: mocks.prepareForAppUpdate });

    const stop = handlers.stop_desktop_daemon();
    await stopping.promise;
    const previousStatus = handlers.desktop_daemon_status();
    await previousStarted.promise;
    stopped.resolve({ action: "stopped" });
    await nextTurn();
    stale.resolve(running);
    await expect(previousStatus).resolves.toMatchObject({ status: "running" });
    await expect(stop).resolves.toMatchObject({ status: "stopped" });
  });

  it("routes running desktop daemon stops through external CLI daemon stop", async () => {
    mocks.daemonOperation
      .mockResolvedValueOnce({
        localDaemon: "running",
        serverId: "server-1",
        pid: 4242,
        listen: "127.0.0.1:6767",
        desktopManaged: true,
      })
      .mockResolvedValueOnce({ action: "stopped" })
      .mockResolvedValueOnce({
        localDaemon: "stopped",
        serverId: "",
      });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    await expect(handlers.stop_desktop_daemon()).resolves.toEqual({
      serverId: "",
      status: "stopped",
      listen: null,
      hostname: null,
      pid: null,
      home: mocks.paseoHome,
      version: null,
      desktopManaged: false,
      distributionIdentity: null,
      error: null,
    });

    expect(mocks.daemonOperation).toHaveBeenNthCalledWith(2, [
      "daemon",
      "stop",
      "--json",
      "--timeout",
      "5",
      "--force",
      "--kill-timeout",
      "5",
    ]);
    expect(mocks.logInfo).toHaveBeenCalledWith(
      "[desktop daemon]",
      "desktop daemon stop requested",
      expect.objectContaining({
        reason: "manual_ipc",
        statusBefore: expect.objectContaining({
          status: "running",
          pid: 4242,
          serverId: "server-1",
          desktopManaged: true,
        }),
      }),
    );
    expect(mocks.logInfo).toHaveBeenCalledWith(
      "[desktop daemon]",
      "desktop daemon stop completed",
      expect.objectContaining({
        reason: "manual_ipc",
        cliResult: { action: "stopped" },
        statusAfter: expect.objectContaining({
          status: "stopped",
          serverId: null,
        }),
      }),
    );
  });

  it("routes stale reachable desktop daemon stops through external CLI daemon stop", async () => {
    mocks.daemonOperation
      .mockResolvedValueOnce({
        localDaemon: "stale_pid",
        connectedDaemon: "reachable",
        serverId: "server-1",
        pid: 7675,
        listen: "127.0.0.1:6767",
        daemonVersion: "1.2.2",
        desktopManaged: true,
      })
      .mockResolvedValueOnce({ action: "stopped" })
      .mockResolvedValueOnce({
        localDaemon: "stopped",
        connectedDaemon: "unreachable",
        serverId: "",
      });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    await expect(handlers.stop_desktop_daemon()).resolves.toEqual({
      serverId: "",
      status: "stopped",
      listen: null,
      hostname: null,
      pid: null,
      home: mocks.paseoHome,
      version: null,
      desktopManaged: false,
      distributionIdentity: null,
      error: null,
    });

    expect(mocks.daemonOperation).toHaveBeenNthCalledWith(2, [
      "daemon",
      "stop",
      "--json",
      "--timeout",
      "5",
      "--force",
      "--kill-timeout",
      "5",
    ]);
  });

  it("records the renderer stop reason when stopping the desktop daemon", async () => {
    mocks.daemonOperation
      .mockResolvedValueOnce({
        localDaemon: "running",
        serverId: "server-1",
        pid: 4242,
        listen: "127.0.0.1:6767",
        desktopManaged: true,
      })
      .mockResolvedValueOnce({ action: "stopped", reason: "lifecycle_shutdown_rpc" })
      .mockResolvedValueOnce({
        localDaemon: "stopped",
        serverId: "",
      });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    await handlers.stop_desktop_daemon({ reason: "host_remove" });

    expect(mocks.logInfo).toHaveBeenCalledWith(
      "[desktop daemon]",
      "desktop daemon stop requested",
      expect.objectContaining({ reason: "host_remove" }),
    );
    expect(mocks.logInfo).toHaveBeenCalledWith(
      "[desktop daemon]",
      "desktop daemon stop completed",
      expect.objectContaining({
        reason: "host_remove",
        cliResult: { action: "stopped", reason: "lifecycle_shutdown_rpc" },
      }),
    );
  });

  it.each([null, `private-three-plugins:${"a".repeat(64)}`])(
    "does not reuse or terminate a same-version daemon with incompatible identity %s",
    async (identity) => {
      mocks.daemonOperation.mockResolvedValue({
        localDaemon: "running",
        connectedDaemon: "reachable",
        serverId: "other-distribution",
        pid: 7675,
        listen: "127.0.0.1:6767",
        daemonVersion: "1.2.3",
        desktopManaged: true,
        desktopDistributionIdentity: identity,
      });
      const handlers = createDaemonCommandHandlers({
        prepareForAppUpdate: mocks.prepareForAppUpdate,
      });

      await expect(handlers.start_desktop_daemon()).rejects.toBeInstanceOf(Error);
      expect(mocks.spawnProcess).not.toHaveBeenCalled();
      expect(mocks.daemonOperation).not.toHaveBeenCalledWith(
        expect.arrayContaining(["stop"]),
      );
    },
  );

  it.each([null, `private-three-plugins:${"a".repeat(64)}`])(
    "does not automatically restart a different-version daemon with incompatible identity %s",
    async (identity) => {
      mocks.daemonOperation.mockResolvedValue({
        localDaemon: "running",
        connectedDaemon: "reachable",
        serverId: "other-distribution",
        pid: 7675,
        listen: "127.0.0.1:6767",
        daemonVersion: "1.2.2",
        desktopManaged: true,
        desktopDistributionIdentity: identity,
      });
      const handlers = createDaemonCommandHandlers({
        prepareForAppUpdate: mocks.prepareForAppUpdate,
      });

      await expect(handlers.start_desktop_daemon()).rejects.toBeInstanceOf(Error);
      expect(mocks.spawnProcess).not.toHaveBeenCalled();
      expect(mocks.daemonOperation).not.toHaveBeenCalledWith(
        expect.arrayContaining(["stop"]),
      );
    },
  );

  it.each([null, `private-three-plugins:${"a".repeat(64)}`])(
    "preserves an incompatible managed daemon during automatic quit: %s",
    async (identity) => {
      mocks.daemonOperation.mockResolvedValue({
        localDaemon: "running",
        connectedDaemon: "reachable",
        serverId: "other-distribution",
        pid: 7675,
        listen: "127.0.0.1:6767",
        daemonVersion: "1.2.3",
        desktopManaged: true,
        desktopDistributionIdentity: identity,
      });

      await stopDesktopDaemonViaCli("quit");

      expect(mocks.daemonOperation).not.toHaveBeenCalledWith(
        expect.arrayContaining(["stop"]),
      );
    },
  );

  it("still stops a verified matching managed daemon during automatic quit", async () => {
    mocks.daemonOperation.mockResolvedValue({
      localDaemon: "running",
      connectedDaemon: "reachable",
      serverId: "matching-distribution",
      pid: 7675,
      listen: "127.0.0.1:6767",
      daemonVersion: "1.2.3",
      desktopManaged: true,
      desktopDistributionIdentity: "public",
    });

    await stopDesktopDaemonViaCli("quit");

    expect(mocks.daemonOperation).toHaveBeenCalledWith(expect.arrayContaining(["stop"]));
  });

  it("uses a stale reachable desktop daemon when the version matches", async () => {
    mocks.daemonOperation.mockResolvedValue({
      localDaemon: "stale_pid",
      connectedDaemon: "reachable",
      serverId: "server-1",
      pid: 7675,
      listen: "127.0.0.1:6767",
      hostname: "dev-host",
      daemonVersion: "1.2.3",
      desktopManaged: true,
      desktopDistributionIdentity: "public",
    });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    await expect(handlers.start_desktop_daemon()).resolves.toEqual({
      serverId: "server-1",
      status: "running",
      listen: "127.0.0.1:6767",
      hostname: "dev-host",
      pid: null,
      home: mocks.paseoHome,
      version: "1.2.3",
      desktopManaged: true,
      distributionIdentity: "public",
      error: null,
    });

    expect(mocks.spawnProcess).not.toHaveBeenCalled();
  });

  it("preserves a replacement daemon whose identity changes before automatic restart", async () => {
    mocks.daemonOperation
      .mockResolvedValueOnce({
        localDaemon: "running",
        connectedDaemon: "reachable",
        serverId: "original-distribution",
        pid: 7675,
        listen: "127.0.0.1:6767",
        daemonVersion: "1.2.2",
        desktopManaged: true,
        desktopDistributionIdentity: "public",
      })
      .mockResolvedValue({
        localDaemon: "running",
        connectedDaemon: "reachable",
        serverId: "replacement-distribution",
        pid: 8888,
        listen: "127.0.0.1:6767",
        daemonVersion: "1.2.2",
        desktopManaged: true,
        desktopDistributionIdentity: `private-three-plugins:${"a".repeat(64)}`,
      });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    await expect(handlers.start_desktop_daemon()).rejects.toBeInstanceOf(Error);
    expect(mocks.spawnProcess).not.toHaveBeenCalled();
    expect(mocks.daemonOperation).not.toHaveBeenCalledWith(
      expect.arrayContaining(["stop"]),
    );
  });

  it("restarts a stale reachable desktop daemon when the version differs", async () => {
    const child = createMockChildProcess();
    mocks.daemonOperation
      .mockResolvedValueOnce({
        localDaemon: "stale_pid",
        connectedDaemon: "reachable",
        serverId: "server-1",
        pid: 7675,
        listen: "127.0.0.1:6767",
        hostname: "dev-host",
        daemonVersion: "1.2.2",
        desktopManaged: true,
        desktopDistributionIdentity: "public",
      })
      .mockResolvedValueOnce({
        localDaemon: "stale_pid",
        connectedDaemon: "reachable",
        serverId: "server-1",
        pid: 7675,
        listen: "127.0.0.1:6767",
        daemonVersion: "1.2.2",
        desktopManaged: true,
        desktopDistributionIdentity: "public",
      })
      .mockResolvedValueOnce({ action: "stopped" })
      .mockResolvedValueOnce({
        localDaemon: "stopped",
        connectedDaemon: "unreachable",
        serverId: "",
      })
      .mockResolvedValueOnce({
        localDaemon: "running",
        connectedDaemon: "reachable",
        serverId: "server-2",
        pid: child.pid,
        listen: "127.0.0.1:6767",
        hostname: "dev-host",
        daemonVersion: "1.2.3",
        desktopManaged: true,
        desktopDistributionIdentity: "public",
      });
    mocks.spawnProcess.mockImplementation(() => {
      setImmediate(() => child.emit("message", { type: "paseo:ready", listen: "127.0.0.1:6767" }));
      return child;
    });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    await expect(handlers.start_desktop_daemon()).resolves.toEqual({
      serverId: "server-2",
      status: "running",
      listen: "127.0.0.1:6767",
      hostname: "dev-host",
      pid: child.pid,
      home: mocks.paseoHome,
      version: "1.2.3",
      desktopManaged: true,
      distributionIdentity: "public",
      error: null,
    });

    expect(mocks.daemonOperation).toHaveBeenNthCalledWith(3, [
      "daemon",
      "stop",
      "--json",
      "--timeout",
      "5",
      "--force",
      "--kill-timeout",
      "5",
    ]);
    expect(mocks.spawnProcess).toHaveBeenCalled();
  });

  it("reports the supervisor exit and recent daemon logs on startup failure", async () => {
    mkdirSync(mocks.paseoHome, { recursive: true });
    writeFileSync(
      `${mocks.paseoHome}/daemon.log`,
      ["old log line", "recent daemon failure"].join("\n"),
    );
    mocks.daemonOperation.mockResolvedValue({
      localDaemon: "stopped",
      connectedDaemon: "unreachable",
      serverId: "",
    });
    mocks.spawnProcess.mockImplementation(() => {
      const child = createMockChildProcess();
      scheduleFailedStartup(child);
      return child;
    });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    let thrown: Error | null = null;
    try {
      await handlers.start_desktop_daemon();
    } catch (error) {
      thrown = error instanceof Error ? error : new Error(String(error));
    }

    expect(thrown).toBeInstanceOf(Error);
    const message = thrown?.message ?? "";
    const recentLogsLabel = message.match(/Recent logs \(([^)]*)\):/)?.[1];
    expect(message).toContain("Daemon failed to start: exit code 1");
    expect(recentLogsLabel?.split(/[\\/]/).at(-1)).toBe("daemon.log");
    expect(message).toContain("recent daemon failure");
  });

  it("passes stale lock reclaim only after a live desktop daemon is confirmed unresponsive", async () => {
    mocks.daemonOperation.mockResolvedValue({
      localDaemon: "unresponsive",
      connectedDaemon: "unreachable",
      serverId: "",
      pid: 7675,
      listen: "127.0.0.1:6767",
      desktopManaged: true,
    });
    mocks.spawnProcess.mockImplementation(() => {
      const child = createMockChildProcess();
      scheduleFailedStartup(child);
      return child;
    });

    await expect(
      createDaemonCommandHandlers({
        prepareForAppUpdate: mocks.prepareForAppUpdate,
      }).start_desktop_daemon(),
    ).rejects.toThrow("Daemon failed to start: exit code 1");

    expect(mocks.createNodeEntrypointInvocation).toHaveBeenCalledWith(
      expect.objectContaining({ args: ["--reclaim-stale-pid-lock"] }),
    );
  });

  it("does not pass stale lock reclaim when the status probe fails", async () => {
    mocks.daemonOperation.mockRejectedValue(new Error("status probe failed"));
    mocks.spawnProcess.mockImplementation(() => {
      const child = createMockChildProcess();
      scheduleFailedStartup(child);
      return child;
    });

    await expect(
      createDaemonCommandHandlers({
        prepareForAppUpdate: mocks.prepareForAppUpdate,
      }).start_desktop_daemon(),
    ).rejects.toThrow("Daemon failed to start: exit code 1");

    expect(mocks.createNodeEntrypointInvocation).toHaveBeenCalledWith(
      expect.objectContaining({ args: [] }),
    );
  });

  it("returns the Electron main-process log tail from electron-log", () => {
    writeFileSync(
      mocks.appLogPath,
      Array.from({ length: 105 }, (_value, index) => `main log line ${index + 1}`).join("\n"),
    );
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    expect(handlers.desktop_app_logs()).toEqual({
      logPath: mocks.appLogPath,
      contents: Array.from({ length: 100 }, (_value, index) => `main log line ${index + 6}`).join(
        "\n",
      ),
    });
  });

  it("reuses an in-flight prestart when renderer invokes start_desktop_daemon", async () => {
    const child = createMockChildProcess();
    child.pid = process.pid;
    mocks.spawnProcess.mockReturnValue(child);
    mocks.daemonOperation
      .mockResolvedValueOnce({ localDaemon: "stopped" })
      .mockResolvedValue({
        localDaemon: "running",
        connectedDaemon: "reachable",
        serverId: "prestarted",
        pid: child.pid,
        listen: "127.0.0.1:6767",
        daemonVersion: "1.2.3",
        desktopManaged: true,
        desktopDistributionIdentity: "public",
      });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    const prestart = prestartDesktopDaemon();
    const ipcStart = handlers.start_desktop_daemon();
    await nextTurn();
    await nextTurn();
    expect(mocks.spawnProcess).toHaveBeenCalledTimes(1);

    child.emit("message", { type: "paseo:ready", listen: "127.0.0.1:6767" });
    await expect(ipcStart).resolves.toMatchObject({
      status: "running",
      serverId: "prestarted",
      pid: child.pid,
    });
    await prestart;
    expect(mocks.daemonOperation).toHaveBeenCalledTimes(2);

    // Subsequent start_desktop_daemon does not reuse the already-consumed prestart.
    await expect(handlers.start_desktop_daemon()).resolves.toMatchObject({
      status: "running",
      serverId: "prestarted",
    });
    expect(mocks.daemonOperation).toHaveBeenCalledTimes(3);
  });

  it("hands off a completed verified prestart once, and rechecks on subsequent calls", async () => {
    mocks.daemonOperation.mockResolvedValue({
      localDaemon: "running",
      connectedDaemon: "reachable",
      serverId: "already-live",
      pid: process.pid,
      listen: "127.0.0.1:6767",
      daemonVersion: "1.2.3",
      desktopManaged: true,
      desktopDistributionIdentity: "public",
    });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    await prestartDesktopDaemon();
    expect(mocks.daemonOperation).toHaveBeenCalledTimes(1);

    await expect(handlers.start_desktop_daemon()).resolves.toMatchObject({
      status: "running",
      serverId: "already-live",
      pid: process.pid,
    });
    // Single-use handoff avoided an extra status probe.
    expect(mocks.daemonOperation).toHaveBeenCalledTimes(1);

    await expect(handlers.start_desktop_daemon()).resolves.toMatchObject({
      status: "running",
      serverId: "already-live",
    });
    expect(mocks.daemonOperation).toHaveBeenCalledTimes(2);
  });

  it("discards a prestarted handoff if stopped or if built-in daemon management is disabled", async () => {
    mocks.daemonOperation.mockResolvedValue({
      localDaemon: "running",
      connectedDaemon: "reachable",
      serverId: "live-prestart",
      pid: process.pid,
      listen: "127.0.0.1:6767",
      daemonVersion: "1.2.3",
      desktopManaged: true,
      desktopDistributionIdentity: "public",
    });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    await prestartDesktopDaemon();
    mocks.settings = desktopSettingsWithManagement(false);
    await expect(handlers.start_desktop_daemon()).rejects.toThrow(
      "Built-in daemon management is disabled.",
    );

    mocks.settings = desktopSettingsWithManagement(true);
    mocks.daemonOperation.mockClear();
    await prestartDesktopDaemon();
    expect(mocks.daemonOperation).toHaveBeenCalledTimes(1);

    await handlers.stop_desktop_daemon();
    const callsAfterStop = mocks.daemonOperation.mock.calls.length;
    await handlers.start_desktop_daemon();
    expect(mocks.daemonOperation.mock.calls.length).toBeGreaterThan(callsAfterStop);
  });

  it("falls back to a fresh start when prestart fails or its PID is no longer alive", async () => {
    mocks.daemonOperation.mockResolvedValueOnce({
      localDaemon: "running",
      connectedDaemon: "reachable",
      serverId: "dead-prestart",
      pid: 999_999_999,
      listen: "127.0.0.1:6767",
      daemonVersion: "1.2.3",
      desktopManaged: true,
      desktopDistributionIdentity: "public",
    });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    await prestartDesktopDaemon();
    expect(mocks.daemonOperation).toHaveBeenCalledTimes(1);

    mocks.daemonOperation.mockResolvedValueOnce({
      localDaemon: "running",
      connectedDaemon: "reachable",
      serverId: "fresh-live",
      pid: process.pid,
      listen: "127.0.0.1:6767",
      daemonVersion: "1.2.3",
      desktopManaged: true,
      desktopDistributionIdentity: "public",
    });
    await expect(handlers.start_desktop_daemon()).resolves.toMatchObject({
      serverId: "fresh-live",
    });
    expect(mocks.daemonOperation).toHaveBeenCalledTimes(2);

    // Prestart errors never reject to callers.
    mocks.settings = desktopSettingsWithManagement(false);
    await expect(prestartDesktopDaemon()).resolves.toBeUndefined();
  });

  it("waits for async login-shell env resolution before probing or spawning the daemon", async () => {
    const env: NodeJS.ProcessEnv = { SHELL: "/bin/zsh", PATH: "/usr/bin" };
    let releaseShell!: () => void;
    const shellGate = new Promise<void>((resolve) => {
      releaseShell = resolve;
    });
    const shellTask = startLoginShellEnvInheritance({
      env,
      platform: "darwin",
      logger: { info: vi.fn(), warn: vi.fn() },
      runShellCommand: async (_shell, args) => {
        await shellGate;
        const shellCommand = String(args.at(-1) ?? "");
        const marker = /"([0-9a-f]{12})"/.exec(shellCommand)?.[1] ?? "";
        return {
          stdout: `${marker}${JSON.stringify({ ...env, PATH: "/resolved/bin" })}${marker}`,
          stderr: "",
          status: 0,
          signal: null,
        };
      },
    });

    mocks.daemonOperation.mockResolvedValue({
      localDaemon: "running",
      connectedDaemon: "reachable",
      serverId: "env-ready",
      pid: process.pid,
      listen: "127.0.0.1:6767",
      daemonVersion: "1.2.3",
      desktopManaged: true,
      desktopDistributionIdentity: "public",
    });
    const handlers = createDaemonCommandHandlers({
      prepareForAppUpdate: mocks.prepareForAppUpdate,
    });

    const startPromise = handlers.start_desktop_daemon();
    await nextTurn();
    await nextTurn();
    expect(mocks.daemonOperation).not.toHaveBeenCalled();

    releaseShell();
    await shellTask;
    await expect(startPromise).resolves.toMatchObject({ serverId: "env-ready" });
    expect(mocks.daemonOperation).toHaveBeenCalledTimes(1);
  });
});
