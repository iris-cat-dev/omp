import type { ClientApp, ClientConnection, InitializeResponse } from "@agentclientprotocol/sdk";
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
import { Readable, Writable } from "node:stream";
import { spawnProcess } from "../../../../utils/spawn.js";
import { terminateWithTreeKill } from "../../../../utils/tree-kill.js";
import { resolveDaemonVersion } from "../../../daemon-version.js";

const INITIALIZE_TIMEOUT_MS = 15_000;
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

export function proxyEnvOverlay(
  policy: ProxyPolicy | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  if (!policy?.enabled) return {};
  const route = policy.antigravity ?? policy.default;
  if (!route) return {};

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
  const rules = policy.noProxy?.map((rule) => rule.replace(/^\./, "")).join(",");
  env.NO_PROXY = rules ? `${LOCAL_BYPASS},${rules}` : LOCAL_BYPASS;
  return env;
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
  proxyPolicy?: ProxyPolicy;
}): Promise<AcpProcess> {
  const { cwd, app, signal, executable } = options;
  if (signal?.aborted) throw canceledError();
  if (!isDirectExecutablePath(executable)) throw new Error("Invalid Antigravity CLI path.");

  const version = resolveDaemonVersion();
  // Stderr is not part of ACP and may contain sensitive diagnostics. Never capture it.
  const child = spawnProcess(resolve(executable), ["acp"], {
    cwd,
    shell: false,
    stdio: ["pipe", "pipe", "ignore"],
    envOverlay: proxyEnvOverlay(options.proxyPolicy),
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
