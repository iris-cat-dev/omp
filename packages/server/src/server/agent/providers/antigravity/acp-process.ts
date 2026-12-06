import type { ClientApp, ClientConnection, InitializeResponse } from "@agentclientprotocol/sdk";
import { execFile } from "node:child_process";
import type { ProxyPolicy } from "@omp-desktop/protocol/provider-config";
import { constants } from "node:fs";

type AcpSdkModule = typeof import("@agentclientprotocol/sdk");
let acpSdkPromise: Promise<AcpSdkModule> | null = null;
function loadAcpSdk(): Promise<AcpSdkModule> {
  // Cold-start deferral: keep @agentclientprotocol/sdk off daemon boot until an Antigravity session opens.
  acpSdkPromise ??= import("@agentclientprotocol/sdk");
  return acpSdkPromise;
}
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, extname, isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";
import { Readable, Writable } from "node:stream";
import { spawnProcess } from "../../../../utils/spawn.js";
import { terminateWithTreeKill } from "../../../../utils/tree-kill.js";
import { resolveDaemonVersion } from "../../../daemon-version.js";

const execFileAsync = promisify(execFile);
const SYSTEM_PROXY_TIMEOUT_MS = 1_500;
const INITIALIZE_TIMEOUT_MS = 15_000;
const CLI_QUERY_TIMEOUT_MS = 20_000;
const MAX_CLI_STDOUT_BYTES = 512 * 1024;
const MAX_CLI_STDERR_BYTES = 64 * 1024;
const GRACEFUL_SHUTDOWN_TIMEOUT_MS = 2_000;
const FORCE_SHUTDOWN_TIMEOUT_MS = 1_000;
const IS_WINDOWS = process.platform === "win32";

// Match the host policy's automatic bypasses in the CLI's NO_PROXY syntax.
const LOCAL_BYPASS = [
  "localhost",
  "metadata.google.internal",
  "0.0.0.0/8",
  "10.0.0.0/8",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "::",
  "::1",
  "fe80::/10",
  "fc00::/7",
].join(",");

function hasInheritedProxyEnv(baseEnv: NodeJS.ProcessEnv): boolean {
  return Object.entries(baseEnv).some(
    ([key, value]) =>
      /^(?:https?|all)_proxy$/i.test(key) && typeof value === "string" && value.trim().length > 0,
  );
}

function formatHostPort(host: string, port: string): string {
  const trimmedHost = host.trim();
  const normalizedHost =
    trimmedHost.includes(":") && !trimmedHost.startsWith("[") ? `[${trimmedHost}]` : trimmedHost;
  return `${normalizedHost}:${port.trim()}`;
}

function normalizeProxyUrl(raw: string, defaultScheme: "http" | "socks5"): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `${defaultScheme}://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (!parsed.hostname) return null;
    if (!/^(?:https?|socks5h?):$/i.test(parsed.protocol)) return null;
    return candidate;
  } catch {
    return null;
  }
}

function buildNoProxyValue(extraRules: readonly string[]): string {
  const seen = new Set(LOCAL_BYPASS.split(","));
  const merged = [...seen];
  for (const raw of extraRules) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toLowerCase() === "<local>") continue;
    const normalized = trimmed.startsWith("*.") ? trimmed.slice(1) : trimmed;
    // Go's httpproxy does not support glob wildcards like `127.*`; loopback/RFC1918
    // ranges are already covered by LOCAL_BYPASS CIDRs.
    if (normalized.includes("*")) continue;
    const key = normalized.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(normalized);
    }
  }
  return merged.join(",");
}

function parseWindowsKeyedProxyServer(serverRaw: string): NodeJS.ProcessEnv {
  const entries = new Map<string, string>();
  for (const part of serverRaw.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const scheme = part.slice(0, eq).trim().toLowerCase();
    const target = part.slice(eq + 1).trim();
    if (scheme && target) entries.set(scheme, target);
  }
  const env: NodeJS.ProcessEnv = {};
  // WinINET `https=host:port` specifies an HTTP CONNECT proxy for HTTPS traffic unless
  // an explicit scheme is included.
  const httpTarget = entries.get("http");
  const httpsTarget = entries.get("https");
  const socksTarget = entries.get("socks") ?? entries.get("socks5") ?? entries.get("socks4");
  const httpUrl = httpTarget ? normalizeProxyUrl(httpTarget, "http") : null;
  const httpsUrl = httpsTarget ? normalizeProxyUrl(httpsTarget, "http") : null;
  const socksUrl = socksTarget ? normalizeProxyUrl(socksTarget, "socks5") : null;
  if (httpUrl) env.HTTP_PROXY = httpUrl;
  if (httpsUrl) env.HTTPS_PROXY = httpsUrl;
  if (socksUrl) {
    env.HTTP_PROXY ??= socksUrl;
    env.HTTPS_PROXY ??= socksUrl;
    env.ALL_PROXY = socksUrl;
  }
  return env;
}

function parseWindowsSimpleProxyServer(serverRaw: string): NodeJS.ProcessEnv {
  const url = normalizeProxyUrl(serverRaw, "http");
  if (!url) return {};
  const env: NodeJS.ProcessEnv = { HTTP_PROXY: url, HTTPS_PROXY: url };
  if (/^socks5h?:\/\//i.test(url)) env.ALL_PROXY = url;
  return env;
}

export function parseWindowsSystemProxy(regOutput: string): NodeJS.ProcessEnv {
  const values = new Map<string, string>();
  for (const line of regOutput.split(/\r?\n/)) {
    const match = /^\s*(\S+)\s+REG_\S+\s+(.*)$/i.exec(line);
    if (match) values.set(match[1].toLowerCase(), match[2].trim());
  }
  const enableRaw = values.get("proxyenable");
  if (!enableRaw || Number.parseInt(enableRaw, 0) !== 1) return {};

  const serverRaw = values.get("proxyserver")?.trim() ?? "";
  if (!serverRaw) return {};

  const env = serverRaw.includes("=")
    ? parseWindowsKeyedProxyServer(serverRaw)
    : parseWindowsSimpleProxyServer(serverRaw);
  if (!env.HTTP_PROXY && !env.HTTPS_PROXY && !env.ALL_PROXY) return {};
  const overrides = (values.get("proxyoverride") ?? "").split(";");
  env.NO_PROXY = buildNoProxyValue(overrides);
  return env;
}

function parseScutilProxyOutput(scutilOutput: string): {
  fields: Map<string, string>;
  exceptions: string[];
} {
  const fields = new Map<string, string>();
  const exceptions: string[] = [];
  let inExceptions = false;
  for (const line of scutilOutput.split(/\r?\n/)) {
    if (inExceptions) {
      if (/^\s*\}/.test(line)) {
        inExceptions = false;
      } else {
        const item = /^\s*\d+\s*:\s*(.+)$/.exec(line);
        if (item) exceptions.push(item[1].trim());
      }
      continue;
    }
    if (/^\s*ExceptionsList\s*:\s*<array>\s*\{/.test(line)) {
      inExceptions = true;
      continue;
    }
    const match = /^\s*([A-Za-z0-9_]+)\s*:\s*(.+)$/.exec(line);
    if (match) fields.set(match[1], match[2].trim());
  }
  return { fields, exceptions };
}

function readScutilEndpoint(
  fields: ReadonlyMap<string, string>,
  prefix: "HTTP" | "HTTPS" | "SOCKS",
  defaultScheme: "http" | "socks5",
): string | null {
  if (fields.get(`${prefix}Enable`) !== "1") return null;
  const host = fields.get(`${prefix}Proxy`);
  const port = fields.get(`${prefix}Port`);
  if (!host || !port) return null;
  return normalizeProxyUrl(formatHostPort(host, port), defaultScheme);
}

export function parseMacSystemProxy(scutilOutput: string): NodeJS.ProcessEnv {
  const { fields, exceptions } = parseScutilProxyOutput(scutilOutput);
  const env: NodeJS.ProcessEnv = {};
  const httpUrl = readScutilEndpoint(fields, "HTTP", "http");
  const httpsUrl = readScutilEndpoint(fields, "HTTPS", "http");
  if (httpUrl) env.HTTP_PROXY = httpUrl;
  if (httpsUrl) env.HTTPS_PROXY = httpsUrl;
  if (!env.HTTP_PROXY && !env.HTTPS_PROXY) {
    const socksUrl = readScutilEndpoint(fields, "SOCKS", "socks5");
    if (socksUrl) {
      env.HTTP_PROXY = socksUrl;
      env.HTTPS_PROXY = socksUrl;
      env.ALL_PROXY = socksUrl;
    }
  }
  if (!env.HTTP_PROXY && !env.HTTPS_PROXY && !env.ALL_PROXY) return {};
  env.NO_PROXY = buildNoProxyValue(exceptions);
  return env;
}

async function resolveOsSystemProxyEnv(): Promise<NodeJS.ProcessEnv> {
  try {
    if (process.platform === "win32") {
      const { stdout } = await execFileAsync(
        "reg.exe",
        ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"],
        { timeout: SYSTEM_PROXY_TIMEOUT_MS, windowsHide: true },
      );
      return parseWindowsSystemProxy(stdout);
    }
    if (process.platform === "darwin") {
      const { stdout } = await execFileAsync("/usr/sbin/scutil", ["--proxy"], {
        timeout: SYSTEM_PROXY_TIMEOUT_MS,
      });
      return parseMacSystemProxy(stdout);
    }
  } catch {
    // Best-effort fallback only: never fail session creation when OS proxy lookup is unavailable.
  }
  return {};
}

export function proxyEnvOverlay(
  policy: ProxyPolicy | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
  fallbackSystemProxyEnv?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const route = policy?.enabled ? (policy.antigravity ?? policy.default) : undefined;
  if (!route) {
    if (hasInheritedProxyEnv(baseEnv)) return {};
    return fallbackSystemProxyEnv ? { ...fallbackSystemProxyEnv } : {};
  }

  const env: NodeJS.ProcessEnv = {};
  // An explicit Desktop route (proxy or direct) overrides inherited proxy variables. Remove
  // lowercase/mixed-case aliases too; they may otherwise win on Windows or in agy child processes.
  for (const key of Object.keys(baseEnv)) {
    if (/^(?:https?|all|no|grpc)_proxy$/i.test(key)) env[key] = undefined;
  }
  if (route.mode !== "proxy") return env;

  env.HTTP_PROXY = route.url;
  env.HTTPS_PROXY = route.url;
  // OMP matches both the bare domain and its subdomains, even with a leading dot.
  const rules = policy?.noProxy?.map((rule) => rule.replace(/^\./, "")).join(",");
  env.NO_PROXY = rules ? `${LOCAL_BYPASS},${rules}` : LOCAL_BYPASS;
  return env;
}

async function resolveAcpProxyEnvOverlay(
  policy: ProxyPolicy | undefined,
  baseEnv: NodeJS.ProcessEnv,
): Promise<NodeJS.ProcessEnv> {
  const hasExplicitRoute = Boolean(policy?.enabled && (policy.antigravity ?? policy.default));
  const systemProxyEnv =
    !hasExplicitRoute && !hasInheritedProxyEnv(baseEnv)
      ? await resolveOsSystemProxyEnv()
      : undefined;
  return proxyEnvOverlay(policy, baseEnv, systemProxyEnv);
}

export interface AcpProcess {
  connection: ClientConnection;
  initialization: InitializeResponse;
  close(): Promise<void>;
}

function isDirectExecutablePath(path: string): boolean {
  return isAbsolute(path) && (!IS_WINDOWS || extname(path).toLowerCase() === ".exe");
}

async function isExecutableFile(path: string): Promise<boolean> {
  if (!isDirectExecutablePath(path)) return false;
  try {
    if (!(await stat(path)).isFile()) return false;
    if (!IS_WINDOWS) await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function resolveAgyExecutable(): Promise<string | null> {
  const override = process.env.OMP_AGY_PATH;
  if (override !== undefined) {
    // A configured but unusable override must not start a different binary.
    return (await isExecutableFile(override)) ? resolve(override) : null;
  }
  const binaryName = IS_WINDOWS ? "agy.exe" : "agy";
  // GUI daemons and SSH services may not inherit the installer's shell PATH.
  const defaultDirectory = IS_WINDOWS
    ? process.env.LOCALAPPDATA && resolve(process.env.LOCALAPPDATA, "agy", "bin")
    : resolve(homedir(), ".local", "bin");
  if (defaultDirectory) {
    const candidate = resolve(defaultDirectory, binaryName);
    if (await isExecutableFile(candidate)) return candidate;
  }
  // Do not search for .cmd/.bat shims or implicitly search the workspace cwd.
  const path = process.env.PATH ?? (IS_WINDOWS ? process.env.Path : undefined) ?? "";
  for (const entry of path.split(delimiter)) {
    const directory = IS_WINDOWS ? entry.replace(/^"(.*)"$/, "$1") : entry;
    if (!isAbsolute(directory)) continue;
    const candidate = resolve(directory, binaryName);
    if (await isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function canceledError(): DOMException {
  return new DOMException("The Antigravity ACP process was canceled", "AbortError");
}

export async function openAcpProcess(options: {
  cwd: string;
  app: ClientApp;
  signal?: AbortSignal;
  executable: string;
  autoApprove?: boolean;
  proxyPolicy?: ProxyPolicy;
}): Promise<AcpProcess> {
  const { cwd, app, signal, executable } = options;
  if (signal?.aborted) throw canceledError();
  if (!isDirectExecutablePath(executable)) throw new Error("Invalid Antigravity CLI path.");

  const version = resolveDaemonVersion();
  const envOverlay = await resolveAcpProxyEnvOverlay(options.proxyPolicy, process.env);
  // Stderr is not part of ACP and may contain sensitive diagnostics. Never capture it.
  const args = options.autoApprove ? ["acp", "--dangerously-skip-permissions"] : ["acp"];
  const child = spawnProcess(resolve(executable), args, {
    cwd,
    shell: false,
    stdio: ["pipe", "pipe", "ignore"],
    envOverlay,
  });
  const childClosed = Promise.withResolvers<void>();
  child.once("close", () => childClosed.resolve());
  let connection: ClientConnection | undefined;
  let closing: Promise<void> | undefined;
  let closingReason: Error | undefined;

  function close(reason?: Error): Promise<void> {
    if (closing) return closing;
    closingReason = reason ?? new Error("The Antigravity ACP process was closed");
    // Publish the shutdown promise before close() can invoke any connection callbacks.
    closing = Promise.resolve().then(shutdown);
    return closing;
  }

  async function shutdown(): Promise<void> {
    signal?.removeEventListener("abort", onAbort);
    connection?.close(closingReason);
    try {
      // No pid on a spawn failure: Node emits 'close', but never 'exit'.
      if (child.pid !== undefined) {
        const result = await terminateWithTreeKill(child, {
          gracefulTimeoutMs: GRACEFUL_SHUTDOWN_TIMEOUT_MS,
          forceTimeoutMs: FORCE_SHUTDOWN_TIMEOUT_MS,
        });
        if (result === "kill-timeout") {
          throw new Error("Could not confirm Antigravity ACP process exit");
        }
      }
    } finally {
      child.stdin?.destroy();
      // A descendant may have inherited stdout after the direct child exited.
      child.stdout?.destroy();
    }
    await childClosed.promise;
  }

  function closeInBackground(reason: Error): void {
    void close(reason).catch(() => undefined);
  }
  function onAbort(): void {
    closeInBackground(canceledError());
  }

  child.on("error", () => {
    closeInBackground(new Error("Could not start or communicate with the Antigravity ACP process"));
  });
  child.once("exit", (code, exitSignal) => {
    closeInBackground(
      new Error(`The Antigravity ACP process exited (${exitSignal ?? `code ${code}`})`),
    );
  });
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    if (!child.stdin || !child.stdout) throw new Error("Could not open Antigravity ACP stdio");
    const { ndJsonStream, PROTOCOL_VERSION } = await loadAcpSdk();
    connection = app.connect(
      ndJsonStream(
        Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
        Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
      ),
    );
    const closed = connection.closed;
    void closed.then(() => closeInBackground(new Error("The Antigravity ACP connection closed")));
    if (signal?.aborted) onAbort();

    const timeout = setTimeout(() => {
      closeInBackground(new Error("The Antigravity ACP initialization timed out"));
    }, INITIALIZE_TIMEOUT_MS);
    let initialization: InitializeResponse;
    try {
      initialization = await connection.agent.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: "omp-desktop", title: "OMP Desktop", version },
      });
    } catch {
      // The peer controls JSON-RPC error messages and data. Do not surface them as diagnostics.
      throw closingReason ?? new Error("Antigravity ACP initialization failed");
    } finally {
      clearTimeout(timeout);
    }
    if (closingReason || connection.signal.aborted) {
      throw (
        closingReason ?? new Error("The Antigravity ACP connection closed during initialization")
      );
    }
    if (initialization?.protocolVersion !== PROTOCOL_VERSION) {
      throw new Error("Antigravity did not negotiate ACP protocol version 1");
    }
    return { connection, initialization, close: () => close() };
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
}

interface AgyCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

interface AgyCommandOptions {
  executable: string;
  proxyPolicy?: ProxyPolicy;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export class AgyCommandTimeoutError extends Error {
  constructor(command: "models" | "usage") {
    super(
      `Timed out loading ${command} from Antigravity CLI. Check network/proxy settings, then retry.`,
    );
    this.name = "AgyCommandTimeoutError";
  }
}

function appendBoundedChunk(
  chunks: Buffer[],
  currentBytes: number,
  chunk: Buffer,
  maxBytes: number,
): number {
  if (currentBytes >= maxBytes || chunk.length === 0) return currentBytes;
  const remaining = maxBytes - currentBytes;
  const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
  chunks.push(slice);
  return currentBytes + slice.length;
}

export function listAgyModels(options: AgyCommandOptions): Promise<AgyCommandResult> {
  return runAgyCommand("models", options);
}

export function queryAgyUsage(options: AgyCommandOptions): Promise<AgyCommandResult> {
  return runAgyCommand("usage", options);
}

async function runAgyCommand(
  command: "models" | "usage",
  options: AgyCommandOptions,
): Promise<AgyCommandResult> {
  const { executable, proxyPolicy, signal } = options;
  const timeoutMs = options.timeoutMs ?? CLI_QUERY_TIMEOUT_MS;
  if (signal?.aborted) throw canceledError();
  if (!isDirectExecutablePath(executable)) throw new Error("Invalid Antigravity CLI path.");

  const envOverlay = await resolveAcpProxyEnvOverlay(proxyPolicy, process.env);
  if (signal?.aborted) throw canceledError();

  const args = command === "usage" ? ["usage", "--json"] : ["models"];
  const child = spawnProcess(resolve(executable), args, {
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    envOverlay,
  });

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  child.stdout?.on("data", (chunk: Buffer | string) => {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    stdoutBytes = appendBoundedChunk(stdoutChunks, stdoutBytes, buf, MAX_CLI_STDOUT_BYTES);
  });
  child.stderr?.on("data", (chunk: Buffer | string) => {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    stderrBytes = appendBoundedChunk(stderrChunks, stderrBytes, buf, MAX_CLI_STDERR_BYTES);
  });

  const settled = Promise.withResolvers<AgyCommandResult>();
  let finished = false;
  let aborting: Promise<void> | undefined;

  const terminateAndReject = (reason: Error): void => {
    if (finished || aborting) return;
    // Publish the timeout/cancel state before termination can deliver 'close'.
    aborting = Promise.resolve().then(async () => {
      try {
        if (child.pid !== undefined) {
          await terminateWithTreeKill(child, {
            gracefulTimeoutMs: GRACEFUL_SHUTDOWN_TIMEOUT_MS,
            forceTimeoutMs: FORCE_SHUTDOWN_TIMEOUT_MS,
          });
        }
      } catch {
        // Best-effort cleanup before propagating cancellation/timeout.
      } finally {
        child.stdout?.destroy();
        child.stderr?.destroy();
        if (!finished) {
          finished = true;
          settled.reject(reason);
        }
      }
    });
  };

  const onAbort = () => terminateAndReject(canceledError());
  const timeout = setTimeout(() => {
    terminateAndReject(new AgyCommandTimeoutError(command));
  }, timeoutMs);

  signal?.addEventListener("abort", onAbort, { once: true });

  child.once("error", () => {
    if (finished || aborting) return;
    finished = true;
    settled.reject(
      new Error(
        command === "models"
          ? "Could not start Antigravity CLI to list available models."
          : "Could not start Antigravity CLI to check usage.",
      ),
    );
  });
  child.once("close", (exitCode) => {
    if (finished || aborting) return;
    finished = true;
    settled.resolve({
      stdout: Buffer.concat(stdoutChunks).toString("utf8"),
      stderr: Buffer.concat(stderrChunks).toString("utf8"),
      exitCode,
    });
  });

  try {
    return await settled.promise;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", onAbort);
    await aborting;
  }
}
