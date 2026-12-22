import { type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { app, dialog, ipcMain, powerMonitor } from "electron";
import log from "electron-log/main";
import { resolvePaseoHome } from "@omp-desktop/server/paseo-home";
import { spawnProcess } from "@omp-desktop/server/utils/spawn";
import type * as StatusProbe from "@omp-desktop/cli/dist/commands/daemon/status-probe.js";
import {
  copyAttachmentFileToManagedStorage,
  deleteManagedAttachmentFile,
  garbageCollectManagedAttachmentFiles,
  ManagedAttachmentReferenceRegistry,
  readManagedFileBase64,
  writeAttachmentBase64,
  writeAttachmentBytes,
} from "../features/attachments.js";
import { readReplicaCache, writeReplicaCache } from "../features/replica-cache.js";
import type { AppUpdateCheckIntent, AppReleaseChannel } from "../features/auto-updater.js";
import type * as AppUpdater from "../features/auto-updater.js";
import { getBundledCliShimPath } from "../integrations/cli-install/paths.js";
import {
  openLocalTransportSession,
  sendLocalTransportMessage,
  closeLocalTransportSession,
} from "./local-transport.js";
import {
  createNodeEntrypointInvocation,
  resolveDesktopSdkRoot,
  resolveDaemonRunnerEntrypoint,
} from "./runtime-paths.js";
import { runExternalCliJsonCommand, runExternalCliTextCommand } from "./cli/external.js";
import {
  createDesktopSettingsCommandHandlers,
  type DesktopCommandHandler,
} from "../settings/desktop-settings-commands.js";
import type { DesktopSettings } from "../settings/desktop-settings.js";
import {
  getDesktopSettingsStore,
  launchAtLoginController,
} from "../settings/desktop-settings-electron.js";
import { isRunningUnderARM64Translation } from "../system/arm64-translation.js";
import { getDesktopAppLogs } from "../diagnostics/app-logs.js";
import {
  deleteLegacySkillSelection,
  readLegacySkillSelection,
} from "../integrations/legacy-skill-selection.js";
import { tailFile } from "../diagnostics/tail-file.js";
import { wallpaperMediaRegistry } from "../wallpaper/media-registry.js";
import type * as WallpaperCommands from "../wallpaper/commands.js";
import type * as WallpaperProtocol from "@omp-desktop/protocol/desktop-wallpaper";
import { getMainWindows, isMainWindowSender } from "../window/main-windows.js";
import type { registerLocalPluginHost } from "../plugins/local-runtime-host.js";
import { DESKTOP_DISTRIBUTION_IDENTITY } from "../distribution.js";
import { waitForLoginShellEnv } from "../login-shell-env.js";
const DAEMON_LOG_FILENAME = "daemon.log";
const STARTUP_POLL_INTERVAL_MS = 200;
const STARTUP_POLL_MAX_ATTEMPTS = 150;
const ATTACHMENT_GC_MINIMUM_AGE_MS = 60 * 60 * 1000;
const DETACHED_READINESS_TIMEOUT_MS = 30_000;
const PRESTART_HANDOFF_TTL_MS = 15_000;

type DesktopDaemonState = "starting" | "running" | "stopped" | "errored";
const DESKTOP_DAEMON_STOP_REASON_VALUES = [
  "manual_ipc",
  "settings",
  "host_remove",
  "quit",
  "app_update",
  "version_mismatch",
  "restart",
] as const;
export type DesktopDaemonStopReason = (typeof DESKTOP_DAEMON_STOP_REASON_VALUES)[number];

const DESKTOP_DAEMON_STOP_REASONS = new Set<string>(DESKTOP_DAEMON_STOP_REASON_VALUES);
const DEFAULT_DESKTOP_DAEMON_STOP_REASON: DesktopDaemonStopReason = "manual_ipc";

export interface DesktopDaemonStatus {
  serverId: string;
  status: DesktopDaemonState;
  listen: string | null;
  hostname: string | null;
  pid: number | null;
  home: string;
  version: string | null;
  desktopManaged: boolean;
  distributionIdentity: string | null;
  error: string | null;
}

interface DesktopDaemonLogs {
  logPath: string;
  contents: string;
}

function parseReleaseChannel(
  args: Record<string, unknown> | undefined,
): AppReleaseChannel | undefined {
  if (args?.releaseChannel === "beta") {
    return "beta";
  }
  if (args?.releaseChannel === "stable") {
    return "stable";
  }
  return undefined;
}

function parseAppUpdateCheckIntent(
  args: Record<string, unknown> | undefined,
): AppUpdateCheckIntent {
  return args?.intent === "manual" ? "manual" : "automatic";
}

function parseDesktopDaemonStopReason(
  args: Record<string, unknown> | undefined,
): DesktopDaemonStopReason {
  const reason = args?.reason;
  if (typeof reason === "string" && DESKTOP_DAEMON_STOP_REASONS.has(reason)) {
    return reason as DesktopDaemonStopReason;
  }
  return DEFAULT_DESKTOP_DAEMON_STOP_REASON;
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function getPaseoHome(): string {
  return resolvePaseoHome(process.env);
}

function logFilePath(): string {
  return path.join(getPaseoHome(), DAEMON_LOG_FILENAME);
}

export function isDesktopManagedDaemonRunningSync(): boolean {
  try {
    const raw = readFileSync(path.join(getPaseoHome(), "omp-desktop.pid"), "utf-8");
    const lock = JSON.parse(raw) as { pid?: unknown; desktopManaged?: unknown };
    if (lock.desktopManaged !== true) return false;
    if (typeof lock.pid !== "number" || !Number.isInteger(lock.pid)) return false;
    return isProcessRunning(lock.pid);
  } catch {
    return false;
  }
}

function summarizeDesktopDaemonStatus(status: DesktopDaemonStatus): Record<string, unknown> {
  return {
    status: status.status,
    pid: status.pid,
    listen: status.listen,
    serverId: status.serverId || null,
    version: status.version,
    desktopManaged: status.desktopManaged,
    distributionIdentity: status.distributionIdentity,
    error: status.error,
  };
}

const DESKTOP_DAEMON_STOP_CLI_ARGS = [
  "daemon",
  "stop",
  "--json",
  "--timeout",
  "5",
  "--force",
  "--kill-timeout",
  "5",
];

async function runDesktopDaemonStopViaCli({
  reason,
  statusBefore,
  resolveStatusAfter = false,
}: {
  reason: DesktopDaemonStopReason;
  statusBefore?: DesktopDaemonStatus | null;
  resolveStatusAfter?: boolean;
}): Promise<{
  cliResult: unknown;
  statusAfter: DesktopDaemonStatus | null;
}> {
  logDesktopDaemonLifecycle("desktop daemon stop requested", {
    reason,
    statusBefore: statusBefore ? summarizeDesktopDaemonStatus(statusBefore) : null,
  });

  const cliResult = await runExternalCliJsonCommand(DESKTOP_DAEMON_STOP_CLI_ARGS);
  // A status command started during shutdown cannot describe its result.
  statusQuery = undefined;
  const statusAfter = resolveStatusAfter ? await resolveDesktopDaemonStatus() : null;

  logDesktopDaemonLifecycle("desktop daemon stop completed", {
    reason,
    cliResult,
    statusAfter: statusAfter ? summarizeDesktopDaemonStatus(statusAfter) : null,
  });

  return { cliResult, statusAfter };
}

export async function stopDesktopDaemonViaCli(
  reason: DesktopDaemonStopReason = DEFAULT_DESKTOP_DAEMON_STOP_REASON,
): Promise<void> {
  invalidatePrestartedDaemon();
  await waitForLoginShellEnv();
  let statusBefore: DesktopDaemonStatus | undefined;
  if (reason === "quit") {
    statusBefore = await resolveDesktopDaemonStatus();
    if (!isMatchingManagedDaemon(statusBefore)) {
      logDesktopDaemonLifecycle("automatic quit preserved an unverified or incompatible daemon", {
        statusBefore: summarizeDesktopDaemonStatus(statusBefore),
      });
      return;
    }
  }
  await runDesktopDaemonStopViaCli({ reason, statusBefore });
}

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && err.code === "EPERM") {
      return true;
    }
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function logDesktopDaemonLifecycle(message: string, details?: Record<string, unknown>): void {
  log.info("[desktop daemon]", message, {
    pid: process.pid,
    ...details,
  });
}

function resolveDesktopAppVersion(): string {
  if (app.isPackaged) {
    return app.getVersion();
  }

  try {
    const packageJsonPath = path.join(__dirname, "..", "..", "package.json");
    const pkg = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
      version?: unknown;
    };
    if (typeof pkg.version === "string" && pkg.version.trim().length > 0) {
      return pkg.version.trim();
    }
  } catch {
    // Fall back to Electron's default version if the package metadata is unavailable.
  }

  return app.getVersion();
}

// ---------------------------------------------------------------------------
// Daemon lifecycle
// ---------------------------------------------------------------------------

export async function resolveDesktopDaemonStatus(): Promise<DesktopDaemonStatus> {
  return resolveDaemonStatus();
}

function classifyDesktopDaemonState(
  localDaemon: string,
  connectedDaemon: string,
  requireApiReachable: boolean,
): DesktopDaemonState {
  if (localDaemon === "starting") return "starting";
  if (connectedDaemon === "reachable") return "running";
  if (localDaemon === "running") return requireApiReachable ? "errored" : "running";
  return localDaemon === "unresponsive" ? "errored" : "stopped";
}

let statusProbeModule: Promise<typeof StatusProbe> | undefined;
let statusQuery: Promise<StatusProbe.LocalDaemonStatus> | undefined;

function queryDaemonStatus(home: string): Promise<StatusProbe.LocalDaemonStatus> {
  if (statusQuery) return statusQuery;
  // Keep the transport and its schemas out of the synchronous main entry.
  statusProbeModule ??= import("@omp-desktop/cli/dist/commands/daemon/status-probe.js");
  const query = statusProbeModule
    .then(({ queryLocalDaemonStatus }) => queryLocalDaemonStatus(home))
    .finally(() => {
      if (statusQuery === query) statusQuery = undefined;
    });
  statusQuery = query;
  return query;
}

async function resolveDaemonStatus(requireApiReachable = false): Promise<DesktopDaemonStatus> {
  await waitForLoginShellEnv();
  const home = getPaseoHome();

  try {
    const payload = await queryDaemonStatus(home);
    const localDaemon = typeof payload.localDaemon === "string" ? payload.localDaemon : "stopped";
    const connectedDaemon =
      typeof payload.connectedDaemon === "string" ? payload.connectedDaemon : "not_probed";
    const hasRunningLocalProcess = localDaemon === "running";
    const hasLocalProcess =
      hasRunningLocalProcess || localDaemon === "starting" || localDaemon === "unresponsive";
    const desktopManaged = payload.desktopManaged === true;
    const status = classifyDesktopDaemonState(localDaemon, connectedDaemon, requireApiReachable);

    return {
      serverId: typeof payload.serverId === "string" ? payload.serverId : "",
      status,
      listen: typeof payload.listen === "string" ? payload.listen : null,
      hostname:
        status === "running" && typeof payload.hostname === "string" ? payload.hostname : null,
      pid: hasLocalProcess && typeof payload.pid === "number" ? payload.pid : null,
      home,
      version: typeof payload.daemonVersion === "string" ? payload.daemonVersion : null,
      desktopManaged,
      distributionIdentity:
        typeof payload.desktopDistributionIdentity === "string"
          ? payload.desktopDistributionIdentity
          : null,
      error: null,
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logDesktopDaemonLifecycle("daemon status probe failed", { error: errorMessage });
    return {
      serverId: "",
      status: "stopped",
      listen: null,
      hostname: null,
      pid: null,
      home,
      version: null,
      desktopManaged: false,
      distributionIdentity: null,
      error: errorMessage,
    };
  }
}

function normalizeVersion(version: string | null): string | null {
  const trimmed = version?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/^v/i, "");
}

function shouldRestartForVersion(current: DesktopDaemonStatus): boolean {
  if (!current.desktopManaged) return false;
  const appVersion = normalizeVersion(resolveDesktopAppVersion());
  const daemonVersion = normalizeVersion(current.version);
  return Boolean(appVersion && daemonVersion && appVersion !== daemonVersion);
}

function assertCompatibleDaemonDistribution(current: DesktopDaemonStatus): void {
  if (
    (current.desktopManaged || current.distributionIdentity !== null) &&
    current.distributionIdentity !== DESKTOP_DISTRIBUTION_IDENTITY
  ) {
    throw new Error(
      "The running daemon belongs to a different or unverified OMP Desktop distribution. " +
        "Stop it explicitly after its tasks finish, then retry. Existing tasks were not stopped.",
    );
  }
}

function isMatchingManagedDaemon(current: DesktopDaemonStatus): boolean {
  return (
    current.status === "running" &&
    current.desktopManaged &&
    current.distributionIdentity === DESKTOP_DISTRIBUTION_IDENTITY
  );
}

function assertBuiltInDaemonManagementEnabled(settings: DesktopSettings): void {
  if (!settings.daemon.manageBuiltInDaemon) {
    throw new Error("Built-in daemon management is disabled.");
  }
}

function buildStartupFailureError(result: {
  code: number | null;
  signal: string | null;
  error?: Error;
}): Error {
  const reason = result.error
    ? result.error.message
    : `exit code ${result.code ?? "unknown"}${result.signal ? ` (${result.signal})` : ""}`;
  const parts = [`Daemon failed to start: ${reason}`];
  const logs = tailFile(logFilePath(), 15);
  if (logs) parts.push(`Recent logs (${logFilePath()}):\n${logs}`);
  return new Error(parts.join("\n\n"));
}

async function pollForRunningDaemon(
  expectedPid?: number,
  signal?: AbortSignal,
): Promise<DesktopDaemonStatus> {
  let lastStatus: DesktopDaemonStatus | null = null;
  for (let attempt = 0; attempt < STARTUP_POLL_MAX_ATTEMPTS; attempt += 1) {
    signal?.throwIfAborted();
    const status = await resolveDaemonStatus(true);
    signal?.throwIfAborted();
    lastStatus = status;
    if (attempt === 0 || attempt === STARTUP_POLL_MAX_ATTEMPTS - 1 || attempt % 10 === 9) {
      logDesktopDaemonLifecycle("polling daemon status after detached start", {
        attempt: attempt + 1,
        status: status.status,
        pid: status.pid,
        listen: status.listen,
        serverId: status.serverId || null,
      });
    }
    if (status.status === "running") assertCompatibleDaemonDistribution(status);
    if (
      status.status === "running" &&
      status.serverId.trim() &&
      (expectedPid === undefined || status.pid === expectedPid) &&
      status.listen?.trim() &&
      status.distributionIdentity === DESKTOP_DISTRIBUTION_IDENTITY
    ) {
      return status;
    }
    await sleep(STARTUP_POLL_INTERVAL_MS);
  }
  throw new Error(
    `Timed out waiting for desktop daemon readiness. Last status: ${lastStatus?.status ?? "unknown"}` +
      `${lastStatus?.error ? ` (${lastStatus.error})` : ""}. Existing supervisor was not stopped.`,
  );
}

async function waitForDetachedDaemon(child: ChildProcess): Promise<DesktopDaemonStatus> {
  const controller = new AbortController();
  const { promise, resolve, reject } = Promise.withResolvers<DesktopDaemonStatus>();
  const timeout = setTimeout(() => {
    reject(
      new Error("Timed out waiting for desktop daemon readiness. Existing supervisor was not stopped."),
    );
  }, DETACHED_READINESS_TIMEOUT_MS);
  const onError = (error: Error) =>
    reject(buildStartupFailureError({ code: null, signal: null, error }));
  const onExit = (code: number | null, signal: NodeJS.Signals | null) =>
    reject(buildStartupFailureError({ code, signal }));
  const onMessage = (message: unknown) => {
    if (
      !message ||
      typeof message !== "object" ||
      !("type" in message) ||
      message.type !== "paseo:ready"
    ) {
      return;
    }
    child.off("message", onMessage);
    statusQuery = undefined;
    logDesktopDaemonLifecycle("detached supervisor ready; verifying daemon connection", {
      childPid: child.pid,
    });
    void pollForRunningDaemon(child.pid, controller.signal).then(resolve, reject);
  };

  child.on("error", onError);
  child.once("exit", onExit);
  child.on("message", onMessage);
  try {
    return await promise;
  } finally {
    controller.abort();
    clearTimeout(timeout);
    if (child.connected) child.disconnect();
    child.off("message", onMessage);
    child.off("exit", onExit);
    child.off("error", onError);
  }
}

function createDaemonEnvironment(invocationEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const sdkRoot = resolveDesktopSdkRoot(invocationEnv);
  return {
    PASEO_DESKTOP_MANAGED: "1",
    PASEO_DESKTOP_DISTRIBUTION_IDENTITY: DESKTOP_DISTRIBUTION_IDENTITY,
    PASEO_CLI: getBundledCliShimPath(),
    PASEO_WEB_UI_ENABLED: "false",
    OMP_DESKTOP_SDK_ROOT: sdkRoot,
    OMP_COMMAND: undefined,
    OMP_DESKTOP_BUNDLED_PLUGINS: undefined,
  };
}

let daemonStart: Promise<DesktopDaemonStatus> | undefined;
let daemonStartConsumedByIpc = false;
let prestartGeneration = 0;
let prestartedDaemon: { status: DesktopDaemonStatus; expiresAt: number } | undefined;

function invalidatePrestartedDaemon(): void {
  prestartGeneration += 1;
  prestartedDaemon = undefined;
}

export function resetDesktopDaemonPrestartForTesting(): void {
  invalidatePrestartedDaemon();
  daemonStart = undefined;
  daemonStartConsumedByIpc = false;
}

function startDaemon(): Promise<DesktopDaemonStatus> {
  if (!daemonStart) {
    daemonStartConsumedByIpc = false;
    daemonStart = startDaemonOnce().finally(() => {
      daemonStart = undefined;
    });
  }
  return daemonStart;
}

async function startDaemonForIpc(): Promise<DesktopDaemonStatus> {
  if (daemonStart) {
    daemonStartConsumedByIpc = true;
    return daemonStart;
  }

  const cached = prestartedDaemon;
  prestartedDaemon = undefined;
  if (cached) {
    await waitForLoginShellEnv();
    assertBuiltInDaemonManagementEnabled(await getDesktopSettingsStore().get());
    if (
      Date.now() <= cached.expiresAt &&
      cached.status.home === getPaseoHome() &&
      cached.status.pid !== null &&
      isProcessRunning(cached.status.pid) &&
      isMatchingManagedDaemon(cached.status) &&
      !shouldRestartForVersion(cached.status)
    ) {
      logDesktopDaemonLifecycle("reusing verified prestarted daemon", {
        pid: cached.status.pid,
        listen: cached.status.listen,
        serverId: cached.status.serverId || null,
      });
      return cached.status;
    }
  }

  daemonStartConsumedByIpc = true;
  return startDaemon();
}

export async function prestartDesktopDaemon(): Promise<void> {
  const generation = prestartGeneration;
  try {
    const status = await startDaemon();
    if (
      generation === prestartGeneration &&
      !daemonStartConsumedByIpc &&
      status.status === "running" &&
      status.pid !== null &&
      isMatchingManagedDaemon(status)
    ) {
      prestartedDaemon = {
        status,
        expiresAt: Date.now() + PRESTART_HANDOFF_TTL_MS,
      };
    }
  } catch (error) {
    logDesktopDaemonLifecycle("daemon prestart failed; deferring to renderer startup", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function startDaemonOnce(): Promise<DesktopDaemonStatus> {
  assertBuiltInDaemonManagementEnabled(await getDesktopSettingsStore().get());
  await waitForLoginShellEnv();

  let current = await resolveDesktopDaemonStatus();
  logDesktopDaemonLifecycle("initial status check before start", {
    status: current.status,
    pid: current.pid,
    listen: current.listen,
    serverId: current.serverId || null,
    error: current.error,
    desktopManaged: current.desktopManaged,
  });
  if (current.status === "starting") {
    current = await pollForRunningDaemon();
  }
  if (current.status === "running") {
    assertCompatibleDaemonDistribution(current);
    if (shouldRestartForVersion(current)) {
      logDesktopDaemonLifecycle("daemon version mismatch, restarting", {
        appVersion: normalizeVersion(resolveDesktopAppVersion()),
        daemonVersion: normalizeVersion(current.version),
      });
      await stopDesktopDaemon("version_mismatch");
    } else {
      return current;
    }
  }

  const daemonRunner = resolveDaemonRunnerEntrypoint();
  const reclaimStalePidLock =
    current.status === "errored" && current.desktopManaged && current.error === null;
  const invocation = createNodeEntrypointInvocation({
    entrypoint: daemonRunner,
    argvMode: "node-script",
    args: reclaimStalePidLock ? ["--reclaim-stale-pid-lock"] : [],
    baseEnv: process.env,
  });
  const envOverlay = createDaemonEnvironment(invocation.env);

  logDesktopDaemonLifecycle("starting detached daemon", {
    appIsPackaged: app.isPackaged,
    daemonRunnerEntry: daemonRunner.entryPath,
    daemonRunnerExecArgv: daemonRunner.execArgv,
    command: invocation.command,
    args: invocation.args,
    electronRunAsNode: invocation.env.ELECTRON_RUN_AS_NODE ?? null,
    parentExecPath: process.execPath,
    parentElectronRunAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null,
    electronVersion: process.versions.electron ?? null,
    nodeVersion: process.versions.node,
    platform: process.platform,
    arch: process.arch,
  });

  const child: ChildProcess = spawnProcess(invocation.command, invocation.args, {
    detached: true,
    envMode: "internal",
    env: invocation.env,
    envOverlay,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });

  logDesktopDaemonLifecycle("detached spawn returned", {
    childPid: child.pid ?? null,
    spawnfile: child.spawnfile,
    spawnargs: child.spawnargs,
  });

  child.unref();

  return waitForDetachedDaemon(child);
}

export async function stopDesktopDaemon(
  reason: DesktopDaemonStopReason = DEFAULT_DESKTOP_DAEMON_STOP_REASON,
): Promise<DesktopDaemonStatus> {
  invalidatePrestartedDaemon();
  const status = await resolveDesktopDaemonStatus();
  if (status.status !== "running" && status.status !== "starting") {
    logDesktopDaemonLifecycle("desktop daemon stop skipped", {
      reason,
      statusBefore: summarizeDesktopDaemonStatus(status),
    });
    return status;
  }
  if (reason === "version_mismatch" && !isMatchingManagedDaemon(status)) {
    throw new Error(
      "Automatic restart requires a verified daemon from this Desktop distribution. " +
        "Existing tasks were not stopped.",
    );
  }

  const { statusAfter } = await runDesktopDaemonStopViaCli({
    reason,
    statusBefore: status,
    resolveStatusAfter: true,
  });
  return statusAfter ?? (await resolveDesktopDaemonStatus());
}

async function restartDaemon(): Promise<DesktopDaemonStatus> {
  invalidatePrestartedDaemon();
  assertBuiltInDaemonManagementEnabled(await getDesktopSettingsStore().get());
  await stopDesktopDaemon("restart");
  return startDaemon();
}

function getDaemonLogs(): DesktopDaemonLogs {
  const logPath = logFilePath();
  return {
    logPath,
    contents: tailFile(logPath, 100),
  };
}

async function getCliDaemonStatus(): Promise<string> {
  await waitForLoginShellEnv();
  return await runExternalCliTextCommand(["daemon", "status"]);
}

async function getLocalDaemonVersion(): Promise<{ version: string | null; error: string | null }> {
  const status = await resolveDesktopDaemonStatus();
  if (status.status !== "running") {
    return { version: null, error: "Daemon is not running." };
  }
  return {
    version: status.version,
    error: status.version ? null : "Running daemon did not report a version.",
  };
}

async function resolveRequestedReleaseChannel(
  args: Record<string, unknown> | undefined,
): Promise<AppReleaseChannel> {
  return parseReleaseChannel(args) ?? (await getDesktopSettingsStore().get()).releaseChannel;
}

// ---------------------------------------------------------------------------
// IPC registration
// ---------------------------------------------------------------------------

export function createDaemonCommandHandlers({
  prepareForAppUpdate,
}: {
  prepareForAppUpdate: () => Promise<void>;
}): Record<string, DesktopCommandHandler> {
  return {
    ...createDesktopSettingsCommandHandlers({
      settingsStore: getDesktopSettingsStore(),
      launchAtLoginController,
    }),
    desktop_get_runtime_info: () => ({
      appVersion: resolveDesktopAppVersion(),
      runningUnderARM64Translation: isRunningUnderARM64Translation(),
    }),
    desktop_daemon_status: () => resolveDesktopDaemonStatus(),
    start_desktop_daemon: () => startDaemonForIpc(),
    stop_desktop_daemon: (args) => stopDesktopDaemon(parseDesktopDaemonStopReason(args)),
    restart_desktop_daemon: () => restartDaemon(),
    desktop_daemon_logs: () => getDaemonLogs(),
    desktop_app_logs: () => getDesktopAppLogs(),
    desktop_get_system_idle_time: () => powerMonitor.getSystemIdleTime() * 1000,
    cli_daemon_status: () => getCliDaemonStatus(),
    write_attachment_base64: (args) => writeAttachmentBase64(args ?? {}),
    write_attachment_bytes: (args) => writeAttachmentBytes(args ?? {}),
    copy_attachment_file: (args) => copyAttachmentFileToManagedStorage(args ?? {}),
    read_file_base64: (args) => readManagedFileBase64(args ?? {}),
    delete_attachment_file: (args) => deleteManagedAttachmentFile(args ?? {}),
    open_local_daemon_transport: async (args) => {
      const target = args as { transportType: "socket" | "pipe"; transportPath: string };
      return await openLocalTransportSession(target);
    },
    send_local_daemon_transport_message: async (args) => {
      await sendLocalTransportMessage(
        args as { sessionId: string; text?: string; binaryBase64?: string },
      );
    },
    close_local_daemon_transport: (args) => {
      const sessionId =
        typeof args === "object" && args !== null && "sessionId" in args
          ? (args as { sessionId: string }).sessionId
          : "";
      if (sessionId) closeLocalTransportSession(sessionId);
    },
    check_app_update: async (args) => {
      const currentVersion = resolveDesktopAppVersion();
      // Keep CommonJS lazy loads on mini-electron's native module resolver.
      const { checkForAppUpdate } = require("../features/auto-updater.js") as typeof AppUpdater;
      return checkForAppUpdate({
        currentVersion,
        releaseChannel: await resolveRequestedReleaseChannel(args),
        intent: parseAppUpdateCheckIntent(args),
      });
    },
    install_app_update: async (args) => {
      const currentVersion = resolveDesktopAppVersion();
      const { downloadAndInstallUpdate } =
        require("../features/auto-updater.js") as typeof AppUpdater;
      return downloadAndInstallUpdate(
        { currentVersion, releaseChannel: await resolveRequestedReleaseChannel(args) },
        {
          prepareToQuit: prepareForAppUpdate,
          stopDaemon: () => stopDesktopDaemon("app_update"),
        },
      );
    },
    get_local_daemon_version: () => getLocalDaemonVersion(),
    read_legacy_skill_selection: () => readLegacySkillSelection(),
    delete_legacy_skill_selection: () => deleteLegacySkillSelection(),
  };
}

export function registerDaemonManager(deps: {
  prepareForAppUpdate: () => Promise<void>;
  localPlugins: ReturnType<typeof registerLocalPluginHost>;
}): void {
  const handlers = createDaemonCommandHandlers(deps);
  const attachmentReferences = new ManagedAttachmentReferenceRegistry();
  let attachmentGarbageCollectionTail: Promise<void> = Promise.resolve();
  let handleWallpaperCommand: ReturnType<typeof WallpaperCommands.createWallpaperCommandHandler> | undefined;

  ipcMain.handle("paseo:invoke", async (event, command: string, args?: Record<string, unknown>) => {
    if (command === "read_replica_cache" || command === "write_replica_cache") {
      if (!isMainWindowSender(event.sender)) throw new Error("Replica cache requires a main window");
      const userData = app.getPath("userData");
      return command === "read_replica_cache"
        ? readReplicaCache(userData)
        : writeReplicaCache(userData, args?.value);
    }
    if (command.startsWith("paseo:wallpaper:")) {
      const { isWallpaperCommand } = require("@omp-desktop/protocol/desktop-wallpaper") as typeof WallpaperProtocol;
      const wallpaperCommand = command.slice("paseo:wallpaper:".length);
      if (!isWallpaperCommand(wallpaperCommand)) {
        return { ok: false, code: "invalid-request", message: "Unknown wallpaper command." };
      }
      handleWallpaperCommand ??= (require("../wallpaper/commands.js") as typeof WallpaperCommands).createWallpaperCommandHandler({
        registry: wallpaperMediaRegistry,
        store: getDesktopSettingsStore(),
        getMainWindows,
        showOpenDialog: (window, options) => dialog.showOpenDialog(window, options),
      });
      return handleWallpaperCommand(event, wallpaperCommand, args);
    }
    if (command === "get_desktop_plugins") return deps.localPlugins.getSnapshot(event);
    if (command === "patch_desktop_plugin") return deps.localPlugins.patch(event, args);
    if (command === "garbage_collect_attachment_files") {
      const ownerId = event.sender.id;
      const ownerSession = event.sender.session;
      const referencedIds = Array.isArray(args?.referencedIds)
        ? args.referencedIds.filter((value): value is string => typeof value === "string")
        : [];
      const collect = attachmentGarbageCollectionTail.then(async () => {
        const activeOwnerIds = getMainWindows()
          .map((window) => window.webContents)
          .filter((contents) => !contents.isDestroyed() && contents.session === ownerSession)
          .map((contents) => contents.id);
        const allReferencedIds = attachmentReferences.update({
          ownerId,
          activeOwnerIds,
          referencedIds,
        });
        if (!allReferencedIds) {
          return 0;
        }
        return await garbageCollectManagedAttachmentFiles(
          { referencedIds: [...allReferencedIds] },
          { minimumAgeMs: ATTACHMENT_GC_MINIMUM_AGE_MS },
        );
      });
      attachmentGarbageCollectionTail = collect.then(
        () => undefined,
        () => undefined,
      );
      return await collect;
    }

    const handler = handlers[command];
    if (!handler) {
      throw new Error(`Unknown desktop command: ${command}`);
    }
    return await handler(args);
  });
}
