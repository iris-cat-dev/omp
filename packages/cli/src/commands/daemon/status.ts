import type { Command } from "commander";
import { createRequire } from "node:module";
import { findExecutable, execCommand } from "@omp-desktop/server";
import type { CommandOptions, ListResult, OutputSchema } from "../../output/index.js";
import { resolveLocalDaemonState, type LocalDaemonState } from "./local-daemon.js";
import { probeLocalDaemon, resolveLocalServerId, type DaemonProbe } from "./status-probe.js";
import { resolveNodePathFromPid } from "./runtime-toolchain.js";

interface ProviderBinaryStatus {
  label: string;
  path: string | null;
  version: string | null;
  source?: "daemon" | "local";
}

interface DaemonStatus {
  serverId: string | null;
  localDaemon: DaemonProbe["localDaemon"];
  connectedDaemon: DaemonProbe["connectedDaemon"];
  home: string;
  listen: string;
  relay: string;
  hostname: string | null;
  pid: number | null;
  startedAt: string | null;
  owner: string | null;
  logPath: string;
  daemonNode: string;
  cliNode: string;
  cliVersion: string;
  daemonVersion: string | null;
  desktopManaged: boolean;
  desktopDistributionIdentity: string | null;
  providers: ProviderBinaryStatus[];
  note?: string;
}

interface StatusRow {
  key: string;
  value: string;
}

interface CliPackageJson {
  version?: unknown;
}

const require = createRequire(import.meta.url);

function normalizeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function shortenMessage(message: string, max = 120): string {
  const normalized = message.replace(/\s+/g, " ").trim();
  if (normalized.length <= max) {
    return normalized;
  }
  return `${normalized.slice(0, max - 3)}...`;
}

function appendNote(current: string | undefined, next: string | undefined): string | undefined {
  if (!next) return current;
  if (!current) return next;
  return `${current}; ${next}`;
}

function resolveCliVersion(): string {
  try {
    const packageJson = require("../../../package.json") as CliPackageJson;
    if (typeof packageJson.version === "string" && packageJson.version.trim().length > 0) {
      return packageJson.version.trim();
    }
  } catch {
    // Fall through.
  }
  return "unknown";
}

function createStatusSchema(status: DaemonStatus): OutputSchema<StatusRow> {
  return {
    idField: "key",
    columns: [
      { header: "KEY", field: "key" },
      {
        header: "VALUE",
        field: "value",
        color: (_, item) => {
          if (item.key === "Local Daemon") {
            if (item.value === "running") return "green";
            if (item.value === "starting" || item.value === "unresponsive") return "yellow";
            return "red";
          }
          if (item.key === "Connected Daemon") {
            if (item.value === "reachable") return "green";
            if (item.value === "not_probed" || item.value === "auth_required") return "yellow";
            return "red";
          }
          if (item.key.startsWith("  ")) {
            if (item.value === "not found" || item.value === "not found (daemon)") return "red";
            if (item.value.endsWith("(--version failed)")) return "yellow";
            return "green";
          }
          return undefined;
        },
      },
    ],
    serialize: () => status,
  };
}

function toStatusRows(status: DaemonStatus): StatusRow[] {
  const rows: StatusRow[] = [
    { key: "Server ID", value: status.serverId ?? "-" },
    { key: "Local Daemon", value: status.localDaemon },
    { key: "Connected Daemon", value: status.connectedDaemon },
    { key: "Home", value: status.home },
    { key: "Listen", value: status.listen },
    { key: "Relay", value: status.relay },
    { key: "Hostname", value: status.hostname ?? "-" },
    { key: "PID", value: status.pid === null ? "-" : String(status.pid) },
    { key: "Started", value: status.startedAt ?? "-" },
    { key: "Owner", value: status.owner ?? "-" },
    { key: "Logs", value: status.logPath },
    { key: "Daemon Node", value: status.daemonNode },
    { key: "CLI Node", value: status.cliNode },
    { key: "CLI", value: status.cliVersion },
    { key: "Daemon Version", value: status.daemonVersion ?? "-" },
  ];

  if (status.note) {
    rows.push({ key: "Note", value: status.note });
  }

  rows.push({ key: "", value: "" });
  rows.push({ key: "Providers", value: "" });
  for (const provider of status.providers) {
    if (provider.source === "daemon") {
      if (!provider.path) {
        rows.push({ key: `  ${provider.label}`, value: "not found (daemon)" });
      } else {
        rows.push({ key: `  ${provider.label}`, value: `${provider.path} (daemon)` });
      }
    } else if (!provider.path) {
      rows.push({ key: `  ${provider.label}`, value: "not found" });
    } else if (!provider.version) {
      rows.push({ key: `  ${provider.label}`, value: `${provider.path} (--version failed)` });
    } else {
      rows.push({ key: `  ${provider.label}`, value: `${provider.path} (${provider.version})` });
    }
  }

  return rows;
}

const PROVIDER_BINARIES: { label: string; binary: string }[] = [
  { label: "Oh My Pi", binary: "omp" },
];

async function checkProviderBinary(
  binary: string,
): Promise<{ path: string | null; version: string | null }> {
  const binaryPath = await findExecutable(binary);
  if (!binaryPath) {
    return { path: null, version: null };
  }
  try {
    const { stdout } = await execCommand(binaryPath, ["--version"], {
      timeout: 5000,
    });
    return { path: binaryPath, version: stdout.trim() || null };
  } catch {
    return { path: binaryPath, version: null };
  }
}

async function checkProviderBinaries(): Promise<ProviderBinaryStatus[]> {
  const results = await Promise.all(
    PROVIDER_BINARIES.map(async ({ label, binary }) => {
      const result = await checkProviderBinary(binary);
      return Object.assign({ label }, result);
    }),
  );
  return results;
}

function resolveOwnerLabel(uid: number | undefined, hostname: string | undefined): string | null {
  if (uid === undefined && !hostname) {
    return null;
  }
  const uidPart = uid === undefined ? "?" : String(uid);
  const hostPart = hostname ?? "unknown-host";
  return `${uidPart}@${hostPart}`;
}

async function resolveDaemonNodeLabel(state: LocalDaemonState): Promise<string> {
  if (!state.running) return "-";
  if (!state.pidInfo?.pid) return "unknown (no PID available)";
  const fromPid = await resolveNodePathFromPid(state.pidInfo.pid);
  return fromPid.nodePath ?? `unknown (${fromPid.error ?? "could not resolve from PID"})`;
}

interface RelayStatusConfig {
  enabled: boolean;
  endpoint: string;
  publicEndpoint: string;
  useTls: boolean;
  publicUseTls: boolean;
}

function relayConfigFromLocalState(state: LocalDaemonState): RelayStatusConfig {
  return {
    enabled: state.relayEnabled,
    endpoint: state.relayEndpoint,
    publicEndpoint: state.relayEndpoint,
    useTls: state.relayUseTls,
    publicUseTls: state.relayPublicUseTls,
  };
}

export function selectRelayStatus(input: {
  persisted: RelayStatusConfig;
  live?: RelayStatusConfig;
}): string {
  const relay = input.live ?? input.persisted;
  if (!relay.enabled) return "disabled";
  const scheme = relay.publicUseTls ? "wss" : "ws";
  return `${scheme}://${relay.publicEndpoint}`;
}

export type StatusResult = ListResult<StatusRow>;

export async function runStatusCommand(
  options: CommandOptions,
  _command: Command,
): Promise<StatusResult> {
  const home = typeof options.home === "string" ? options.home : undefined;
  const state = resolveLocalDaemonState({ home });
  const probe = await probeLocalDaemon(state, true);
  const { localDaemon, connectedDaemon, daemonVersion, desktopDistributionIdentity, details } =
    probe;
  let { note } = probe;
  const owner = resolveOwnerLabel(state.pidInfo?.uid, state.pidInfo?.hostname);
  const daemonNode = details?.nodePath ?? (await resolveDaemonNodeLabel(state));
  const cliNode = process.execPath;
  const relayStatus = selectRelayStatus({
    persisted: relayConfigFromLocalState(state),
    live: details?.relay ?? undefined,
  });

  const cliVersion = resolveCliVersion();

  const { serverId, error } = resolveLocalServerId(state.home);
  if (error !== null) {
    note = appendNote(note, `serverId unavailable: ${shortenMessage(normalizeError(error))}`);
  }

  const providers: ProviderBinaryStatus[] =
    details?.providers.map((p) => ({
      label: PROVIDER_BINARIES.find(({ binary }) => binary === p.provider)?.label ?? p.provider,
      path: p.available ? "available" : null,
      version: p.available ? null : (p.error ?? null),
      source: "daemon",
    })) ?? (await checkProviderBinaries());

  const daemonStatus: DaemonStatus = {
    serverId,
    localDaemon,
    connectedDaemon,
    home: state.home,
    listen: state.listen,
    relay: relayStatus,
    hostname: state.pidInfo?.hostname ?? null,
    pid: state.pidInfo?.pid ?? null,
    startedAt: state.pidInfo?.startedAt ?? null,
    owner,
    logPath: state.logPath,
    daemonNode,
    cliNode,
    cliVersion,
    daemonVersion,
    desktopManaged: state.pidInfo?.desktopManaged === true,
    desktopDistributionIdentity,
    providers,
    note,
  };

  return {
    type: "list",
    data: toStatusRows(daemonStatus),
    schema: createStatusSchema(daemonStatus),
  };
}
