import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  resolveIsolatedBrowserExecutable,
  type BrowserTargetId,
  type ResolvedIsolatedBrowser,
} from "./browser-targets.js";
import type { ExternalAppRuntime } from "./external-app-runtime.js";
import { startLoginProxyBridge, type LoginProxyBridge } from "./login-proxy-bridge.js";

const ISOLATED_LOGIN_ROOT_NAME = "omp-codex-login";
const DEFAULT_STALE_DIR_MAX_AGE_MS = 30 * 60_000;
const SESSION_AUTO_CLEANUP_TIMEOUT_MS = 15 * 60_000;

const RUNTIME_CONTROL_ENV_KEYS = [
  "PASEO_NODE_ENV",
  "PASEO_DESKTOP_MANAGED",
  "PASEO_SUPERVISED",
  "ELECTRON_RUN_AS_NODE",
  "ELECTRON_NO_ATTACH_CONSOLE",
] as const;

const AMBIENT_PROXY_ENV_KEYS = [
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "ALL_PROXY",
  "all_proxy",
  "NO_PROXY",
  "no_proxy",
] as const;

export interface IsolatedLoginBrowserInput {
  flowId: string;
  url: string;
  proxyUrl?: string;
  strictProxy?: boolean;
}

export interface IsolatedLoginBrowserResult {
  browserId: ResolvedIsolatedBrowser["id"];
  browserLabel: string;
  usingProxyBridge: boolean;
}

export interface SpawnedBrowserProcess {
  once(event: "error", handler: (error: Error) => void): SpawnedBrowserProcess;
  once(event: "spawn", handler: () => void): SpawnedBrowserProcess;
  once(event: "exit", handler: () => void): SpawnedBrowserProcess;
  unref(): void;
}

export interface IsolatedLoginManagerOptions {
  tempRootDir?: string;
  spawn?: (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ) => SpawnedBrowserProcess;
  startBridge?: (proxyUrl: string) => Promise<LoginProxyBridge>;
  autoCleanupMs?: number;
}

interface OpenIsolatedLoginOptions {
  resolvePreferredTarget: () => BrowserTargetId | Promise<BrowserTargetId>;
  runtime: ExternalAppRuntime;
}

interface ActiveIsolatedLoginSession {
  controller: AbortController;
  profileDir: string;
  bridge?: LoginProxyBridge;
  childExited: boolean;
  pendingDirCleanupOnExit: boolean;
  timer?: NodeJS.Timeout;
  launch?: Promise<IsolatedLoginBrowserResult>;
  disposal?: Promise<void>;
}

function sanitizeFlowId(flowId: string): string {
  const cleaned = flowId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
  if (!cleaned) {
    throw new Error("Invalid login flow identifier");
  }
  return cleaned;
}

function defaultTempRootDir(): string {
  return path.join(os.tmpdir(), ISOLATED_LOGIN_ROOT_NAME);
}

function createIsolatedBrowserEnv(
  baseEnv: NodeJS.ProcessEnv,
  usingProxyBridge: boolean,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  for (const key of RUNTIME_CONTROL_ENV_KEYS) {
    delete env[key];
  }
  if (usingProxyBridge) {
    for (const key of AMBIENT_PROXY_ENV_KEYS) {
      delete env[key];
    }
  }
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete env[key];
  }
  return env;
}

function buildFirefoxUserJs(bridgePort?: number): string {
  const lines = [
    'user_pref("browser.shell.checkDefaultBrowser", false);',
    'user_pref("browser.startup.homepage_override.mstone", "ignore");',
    'user_pref("browser.cache.disk.enable", false);',
    'user_pref("browser.cache.disk.capacity", 0);',
    'user_pref("datareporting.policy.firstRunURL", "");',
    'user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);',
  ];
  if (bridgePort !== undefined) {
    lines.push(
      'user_pref("network.proxy.type", 1);',
      'user_pref("network.proxy.http", "127.0.0.1");',
      `user_pref("network.proxy.http_port", ${bridgePort});`,
      'user_pref("network.proxy.ssl", "127.0.0.1");',
      `user_pref("network.proxy.ssl_port", ${bridgePort});`,
      'user_pref("network.proxy.no_proxies_on", "localhost, 127.0.0.1, [::1]");',
      'user_pref("network.proxy.allow_hijacking_localhost", false);',
    );
  }
  return `${lines.join("\n")}\n`;
}

export function buildIsolatedBrowserLaunchArgs(
  browser: ResolvedIsolatedBrowser,
  profileDir: string,
  url: string,
  bridge?: Pick<LoginProxyBridge, "port" | "proxyServerUrl">,
): string[] {
  if (browser.family === "firefox") {
    return ["--profile", profileDir, "--no-remote", "--new-window", url];
  }
  const args = [
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--new-window",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disk-cache-size=1",
  ];
  if (bridge) {
    args.push(
      `--proxy-server=${bridge.proxyServerUrl}`,
      "--proxy-bypass-list=<-loopback>;localhost;127.0.0.1;[::1]",
    );
  }
  args.push(url);
  return args;
}

async function tryRemoveDirectory(targetDir: string): Promise<boolean> {
  try {
    await rm(targetDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return true;
    return false;
  }
}

export class IsolatedBrowserLoginManager {
  private readonly tempRootDir: string;
  private readonly spawnFn: NonNullable<IsolatedLoginManagerOptions["spawn"]>;
  private readonly startBridgeFn: NonNullable<IsolatedLoginManagerOptions["startBridge"]>;
  private readonly autoCleanupMs: number;
  private readonly sessions = new Map<string, ActiveIsolatedLoginSession>();
  private readonly activeDirs = new Set<string>();

  constructor(options: IsolatedLoginManagerOptions = {}) {
    this.tempRootDir = options.tempRootDir ?? defaultTempRootDir();
    this.spawnFn =
      options.spawn ??
      ((command, args, spawnOptions) =>
        nodeSpawn(command, args, spawnOptions) as ChildProcess as SpawnedBrowserProcess);
    this.startBridgeFn = options.startBridge ?? startLoginProxyBridge;
    this.autoCleanupMs = options.autoCleanupMs ?? SESSION_AUTO_CLEANUP_TIMEOUT_MS;
  }

  async open(
    input: IsolatedLoginBrowserInput,
    options: OpenIsolatedLoginOptions,
  ): Promise<IsolatedLoginBrowserResult> {
    const { flowId } = input;
    const safeFlowId = sanitizeFlowId(flowId);
    const proxyUrl = input.proxyUrl?.trim() || undefined;
    if (input.strictProxy && !proxyUrl) {
      throw new Error("Strict proxy mode requires a proxy for Codex login.");
    }

    const session: ActiveIsolatedLoginSession = {
      controller: new AbortController(),
      profileDir: path.join(this.tempRootDir, `${safeFlowId}-${randomBytes(4).toString("hex")}`),
      childExited: true,
      pendingDirCleanupOnExit: false,
    };
    const previous = this.sessions.get(flowId);
    const previousDisposal = previous ? this.disposeSession(flowId, previous) : undefined;
    this.sessions.set(flowId, session);
    try {
      session.launch = this.launchSession(session, input.url, proxyUrl, options, previousDisposal);
      const result = await session.launch;
      session.controller.signal.throwIfAborted();
      session.timer = setTimeout(() => {
        void this.disposeSession(flowId, session);
      }, this.autoCleanupMs);
      session.timer.unref();
      return result;
    } catch (error) {
      await this.disposeSession(flowId, session);
      throw error;
    }
  }

  private async launchSession(
    session: ActiveIsolatedLoginSession,
    url: string,
    proxyUrl: string | undefined,
    options: OpenIsolatedLoginOptions,
    previousDisposal: Promise<void> | undefined,
  ): Promise<IsolatedLoginBrowserResult> {
    const { signal } = session.controller;
    await previousDisposal;
    signal.throwIfAborted();
    const preferredTarget = await options.resolvePreferredTarget();
    signal.throwIfAborted();
    const browser = resolveIsolatedBrowserExecutable(preferredTarget, options.runtime);
    if (!browser) {
      throw new Error(
        "No supported browser (Chrome, Edge, Brave, Chromium, or Firefox) was found for isolated login.",
      );
    }

    const { profileDir } = session;
    this.activeDirs.add(profileDir);
    await mkdir(profileDir, { recursive: true, mode: 0o700 });
    signal.throwIfAborted();
    if (proxyUrl) {
      session.bridge = await this.startBridgeFn(proxyUrl);
      signal.throwIfAborted();
    }
    if (browser.family === "firefox") {
      await writeFile(path.join(profileDir, "user.js"), buildFirefoxUserJs(session.bridge?.port), {
        encoding: "utf8",
        mode: 0o600,
      });
      signal.throwIfAborted();
    }

    const args = buildIsolatedBrowserLaunchArgs(browser, profileDir, url, session.bridge);
    const child = this.spawnFn(browser.command, args, {
      detached: options.runtime.platform !== "win32",
      stdio: "ignore",
      windowsHide: false,
      env: createIsolatedBrowserEnv(options.runtime.env, Boolean(session.bridge)),
    });
    child.once("exit", () => {
      session.childExited = true;
      if (session.pendingDirCleanupOnExit) {
        session.pendingDirCleanupOnExit = false;
        void tryRemoveDirectory(profileDir).finally(() => this.activeDirs.delete(profileDir));
      }
    });
    const { promise: spawned, resolve, reject } = Promise.withResolvers<void>();
    child.once("error", reject);
    child.once("spawn", () => {
      session.childExited = false;
      child.unref();
      resolve();
    });
    await spawned;
    return {
      browserId: browser.id,
      browserLabel: browser.label,
      usingProxyBridge: Boolean(session.bridge),
    };
  }

  async cleanup(flowId: string): Promise<void> {
    const session = this.sessions.get(flowId);
    if (session) await this.disposeSession(flowId, session);
  }

  private disposeSession(flowId: string, session: ActiveIsolatedLoginSession): Promise<void> {
    if (session.disposal) return session.disposal;
    session.controller.abort();
    clearTimeout(session.timer);
    session.disposal = (async () => {
      // Startup owns any resources it has not yet acquired; wait for it to stop before disposing.
      await session.launch?.catch(() => undefined);
      await session.bridge?.close().catch(() => undefined);
      if (this.activeDirs.has(session.profileDir)) {
        const removed = await tryRemoveDirectory(session.profileDir);
        if (removed || session.childExited) {
          this.activeDirs.delete(session.profileDir);
        } else {
          // Windows may hold the profile files open until the browser exits.
          session.pendingDirCleanupOnExit = true;
        }
      }
      if (this.sessions.get(flowId) === session) this.sessions.delete(flowId);
    })();
    return session.disposal;
  }

  async cleanupAll(): Promise<void> {
    const flowIds = Array.from(this.sessions.keys());
    await Promise.all(flowIds.map((flowId) => this.cleanup(flowId)));
  }

  async sweepStaleDirs(maxAgeMs = DEFAULT_STALE_DIR_MAX_AGE_MS, nowMs = Date.now()): Promise<number> {
    let entries: string[];
    try {
      entries = await readdir(this.tempRootDir);
    } catch {
      return 0;
    }

    let removedCount = 0;
    for (const entry of entries) {
      const candidate = path.join(this.tempRootDir, entry);
      if (this.activeDirs.has(candidate)) continue;
      try {
        const info = await stat(candidate);
        if (!info.isDirectory()) continue;
        if (nowMs - info.mtimeMs < maxAgeMs) continue;
        if (await tryRemoveDirectory(candidate)) {
          removedCount += 1;
        }
      } catch {
        // Ignore racing removals or locked directories.
      }
    }
    return removedCount;
  }
}

const defaultIsolatedLoginManager = new IsolatedBrowserLoginManager();

export function getDefaultIsolatedLoginManager(): IsolatedBrowserLoginManager {
  return defaultIsolatedLoginManager;
}
