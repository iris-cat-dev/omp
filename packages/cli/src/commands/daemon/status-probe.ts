import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type { DaemonGetStatusResponse } from "@omp-desktop/protocol/messages";
import { getOrCreateServerId } from "@omp-desktop/server/server-id";
import { connectToDaemon } from "../../utils/client.js";
import {
  isLocalDaemonStarting,
  resolveLocalDaemonState,
  type LocalDaemonState,
} from "./local-daemon.js";

const STATUS_PROBE_TIMEOUT_MS = 1_500;

export interface DaemonProbe {
  localDaemon: "starting" | "running" | "stopped" | "stale_pid" | "unresponsive";
  connectedDaemon: "reachable" | "unreachable" | "auth_required" | "auth_failed" | "not_probed";
  daemonVersion: string | null;
  desktopDistributionIdentity: string | null;
  details?: DaemonGetStatusResponse["payload"];
  note?: string;
}

export async function probeLocalDaemon(
  state: LocalDaemonState,
  includeDetails: boolean,
): Promise<DaemonProbe> {
  const result: DaemonProbe = {
    localDaemon: state.running ? "running" : "stopped",
    connectedDaemon: "not_probed",
    daemonVersion: null,
    desktopDistributionIdentity: null,
  };
  if (isLocalDaemonStarting(state)) {
    result.localDaemon = "starting";
    result.note = "Local daemon supervisor is running; waiting for worker readiness";
    return result;
  }
  if (state.stalePidFile && state.pidInfo) {
    result.localDaemon = "stale_pid";
    result.note = `Stale PID file found for PID ${state.pidInfo.pid}`;
  }
  const host = state.listen.trim();
  if (!host) return result;

  let client: DaemonClient;
  try {
    client = await connectToDaemon({ host, timeout: STATUS_PROBE_TIMEOUT_MS });
  } catch (error) {
    const message = error instanceof Error ? error.message : null;
    if (message === "Password required" || message === "Incorrect password") {
      result.connectedDaemon = message === "Password required" ? "auth_required" : "auth_failed";
      const note =
        message === "Password required"
          ? `Daemon is reachable at ${host} but requires a password. Set PASEO_PASSWORD and retry.`
          : `Daemon is reachable at ${host} but the supplied password was rejected. Check PASEO_PASSWORD and retry.`;
      result.note = result.note ? `${result.note}; ${note}` : note;
    } else {
      result.connectedDaemon = "unreachable";
      if (state.running) {
        result.localDaemon = "unresponsive";
        result.note = `Local daemon PID is running but websocket at ${host} is not reachable`;
      }
    }
    return result;
  }

  try {
    const info = client.getLastServerInfoMessage();
    result.connectedDaemon = "reachable";
    result.daemonVersion = info?.version ?? null;
    result.desktopDistributionIdentity = info?.desktopDistributionIdentity ?? null;
    // An explicit null identifies a non-Desktop daemon. Only old daemons omit the field.
    if (includeDetails || info?.desktopDistributionIdentity === undefined) {
      const details = await client.getDaemonStatus({ timeout: STATUS_PROBE_TIMEOUT_MS });
      result.daemonVersion = details.version ?? result.daemonVersion;
      result.desktopDistributionIdentity =
        details.desktopDistributionIdentity ?? result.desktopDistributionIdentity;
      if (includeDetails) result.details = details;
    }
    if (!state.running) {
      const note = state.pidInfo
        ? `Connected daemon is reachable at ${host} even though local daemon PID ${state.pidInfo.pid} is stale`
        : `Connected daemon is reachable at ${host} but no local daemon PID file was found`;
      result.note = result.note ? `${result.note}; ${note}` : note;
    }
  } catch {
    const note = state.running
      ? `Local daemon PID is running but daemon detail request to ${host} failed`
      : `Connected daemon websocket is reachable at ${host} but daemon status request failed`;
    result.note = result.note ? `${result.note}; ${note}` : note;
  } finally {
    await client.close().catch(() => undefined);
  }
  return result;
}

export function resolveLocalServerId(home: string): { serverId: string | null; error: unknown } {
  try {
    return { serverId: getOrCreateServerId(home), error: null };
  } catch (error) {
    return { serverId: null, error };
  }
}

export interface LocalDaemonStatus extends Omit<DaemonProbe, "details" | "note"> {
  serverId: string | null;
  listen: string;
  hostname: string | null;
  pid: number | null;
  desktopManaged: boolean;
}

/** Desktop lifecycle status: no provider scans, toolchain lookups, or CLI process. */
export async function queryLocalDaemonStatus(home: string): Promise<LocalDaemonStatus> {
  const state = resolveLocalDaemonState({ home });
  const { localDaemon, connectedDaemon, daemonVersion, desktopDistributionIdentity } =
    await probeLocalDaemon(state, false);
  return {
    serverId: resolveLocalServerId(state.home).serverId,
    localDaemon,
    connectedDaemon,
    daemonVersion,
    desktopDistributionIdentity,
    listen: state.listen,
    hostname: state.pidInfo?.hostname ?? null,
    pid: state.pidInfo?.pid ?? null,
    desktopManaged: state.pidInfo?.desktopManaged === true,
  };
}
