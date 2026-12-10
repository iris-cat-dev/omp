import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, utimes } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ExternalAppRuntime } from "./external-app-runtime.js";
import {
  IsolatedBrowserLoginManager,
  type SpawnedBrowserProcess,
} from "./isolated-browser-login.js";
import { parseUpstreamHttpProxyUrl, startLoginProxyBridge, type LoginProxyBridge } from "./login-proxy-bridge.js";

function createMockRuntime(overrides: Partial<ExternalAppRuntime> = {}): ExternalAppRuntime {
  return {
    platform: "win32",
    env: {
      ProgramFiles: "C:/Program Files",
      HTTP_PROXY: "http://ambient-proxy.local:9999",
      HTTPS_PROXY: "http://ambient-proxy.local:9999",
    },
    pathExists: () => true,
    resolveCommand: (commands) => commands[0] ?? null,
    spawnDetached: vi.fn(async () => {}),
    hasMacApplication: () => false,
    openMacApplication: vi.fn(async () => {}),
    ...overrides,
  };
}

class FakeChildProcess extends EventEmitter implements SpawnedBrowserProcess {
  unref = vi.fn();

  override once(event: "error", handler: (error: Error) => void): this;
  override once(event: "spawn", handler: () => void): this;
  override once(event: "exit", handler: () => void): this;
  override once(event: string | symbol, handler: (...args: any[]) => void): this {
    return super.once(event, handler);
  }
}

describe("login-proxy-bridge", () => {
  it("parses authenticated HTTP/HTTPS proxy URLs and rejects SOCKS5", () => {
    const parsed = parseUpstreamHttpProxyUrl("http://alice:p%40ss%3A1@proxy.example:8080/");
    expect(parsed).toEqual({
      protocol: "http:",
      host: "proxy.example",
      port: 8080,
      proxyAuthorization: `Basic ${Buffer.from("alice:p@ss:1").toString("base64")}`,
    });
    expect(() => parseUpstreamHttpProxyUrl("socks5://127.0.0.1:1080")).toThrow(/HTTP or HTTPS/i);
  });

  it("forwards CONNECT tunnels with Basic Proxy-Authorization and tears down cleanly", async () => {
    // 1. Local echo target simulating the remote HTTPS server.
    const echoServer = net.createServer((socket) => {
      socket.on("data", (chunk) => {
        socket.write(Buffer.from(`ECHO:${chunk.toString("utf8")}`));
      });
    });
    await new Promise<void>((resolve) => echoServer.listen(0, "127.0.0.1", resolve));
    const echoPort = (echoServer.address() as net.AddressInfo).port;

    // 2. Mock upstream authenticated HTTP proxy.
    let observedProxyAuth: string | undefined;
    let observedAuthority: string | undefined;
    const upstreamProxy = http.createServer();
    upstreamProxy.on("connect", (req, clientSocket, head) => {
      observedProxyAuth = req.headers["proxy-authorization"];
      observedAuthority = req.url;
      const [targetHost, targetPortRaw] = (req.url ?? "").split(":");
      const targetSocket = net.connect(Number(targetPortRaw), targetHost, () => {
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) targetSocket.write(head);
        targetSocket.pipe(clientSocket);
        clientSocket.pipe(targetSocket);
      });
      targetSocket.on("error", () => clientSocket.destroy());
    });
    await new Promise<void>((resolve) => upstreamProxy.listen(0, "127.0.0.1", resolve));
    const upstreamPort = (upstreamProxy.address() as net.AddressInfo).port;

    const bridge = await startLoginProxyBridge(
      `http://isp_user:s%40cret@127.0.0.1:${upstreamPort}/`,
    );

    try {
      const responseText = await new Promise<string>((resolve, reject) => {
        const client = net.connect(bridge.port, "127.0.0.1", () => {
          client.write(
            `CONNECT 127.0.0.1:${echoPort} HTTP/1.1\r\nHost: 127.0.0.1:${echoPort}\r\n\r\n`,
          );
        });
        let tunnelReady = false;
        let buf = Buffer.alloc(0);
        client.on("data", (chunk) => {
          if (!tunnelReady) {
            buf = Buffer.concat([buf, chunk]);
            const idx = buf.indexOf("\r\n\r\n");
            if (idx !== -1) {
              const header = buf.subarray(0, idx).toString("latin1");
              if (!header.includes("200")) {
                reject(new Error(`Unexpected CONNECT response: ${header}`));
                client.destroy();
                return;
              }
              tunnelReady = true;
              client.write("hello-codex");
            }
            return;
          }
          resolve(chunk.toString("utf8"));
          client.end();
        });
        client.on("error", reject);
      });

      expect(responseText).toBe("ECHO:hello-codex");
      expect(observedAuthority).toBe(`127.0.0.1:${echoPort}`);
      expect(observedProxyAuth).toBe(
        `Basic ${Buffer.from("isp_user:s@cret", "utf8").toString("base64")}`,
      );
    } finally {
      await bridge.close();
      await new Promise<void>((resolve) => upstreamProxy.close(() => resolve()));
      await new Promise<void>((resolve) => echoServer.close(() => resolve()));
    }
  });
});

describe("IsolatedBrowserLoginManager", () => {
  const tempRoots: string[] = [];

  afterEach(async () => {
    for (const root of tempRoots.splice(0)) {
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  async function createTempRoot(): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), "omp-isolated-login-test-"));
    tempRoots.push(dir);
    return dir;
  }

  it("does not launch a browser when cancelled while the proxy bridge is starting", async () => {
    const tempRoot = await createTempRoot();
    const { promise: starting, resolve: markStarting } = Promise.withResolvers<void>();
    const { promise: pendingBridge, resolve: startBridge } = Promise.withResolvers<LoginProxyBridge>();
    const close = vi.fn(async () => {});
    const spawn = vi.fn(() => {
      const child = new FakeChildProcess();
      queueMicrotask(() => child.emit("spawn"));
      return child;
    });
    const manager = new IsolatedBrowserLoginManager({
      tempRootDir: tempRoot,
      startBridge: () => {
        markStarting();
        return pendingBridge;
      },
      spawn,
    });
    const opening = manager.open(
      { flowId: "cancel", url: "https://example.test/", proxyUrl: "http://127.0.0.1:7890" },
      { resolvePreferredTarget: () => "chrome", runtime: createMockRuntime() },
    );
    const didAbort = expect(opening).rejects.toMatchObject({ name: "AbortError" });
    await starting;
    const cancelling = manager.cleanup("cancel");
    startBridge({ port: 43210, proxyServerUrl: "http://127.0.0.1:43210", close });
    await cancelling;
    await didAbort;
    expect(spawn).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
    expect(await readdir(tempRoot)).toEqual([]);
  });

  it("spawns Chromium with ephemeral user-data-dir, loopback proxy bridge, no credentials in argv, and cleans up", async () => {
    const tempRoot = await createTempRoot();
    const spawned: Array<{ command: string; args: readonly string[]; env: NodeJS.ProcessEnv | undefined }> = [];
    const bridgeClose = vi.fn(async () => {});
    const manager = new IsolatedBrowserLoginManager({
      tempRootDir: tempRoot,
      startBridge: async () => ({
        port: 43210,
        proxyServerUrl: "http://127.0.0.1:43210",
        close: bridgeClose,
      }),
      spawn: (command, args, options) => {
        spawned.push({ command, args, env: options.env });
        const child = new FakeChildProcess();
        queueMicrotask(() => child.emit("spawn"));
        return child;
      },
    });

    const result = await manager.open(
      {
        flowId: "flow-codex-1",
        url: "https://auth.openai.com/oauth/authorize?client_id=test",
        proxyUrl: "http://secretuser:secretpass@isp.example:8080/",
        strictProxy: true,
      },
      {
        resolvePreferredTarget: () => "system",
        runtime: createMockRuntime(),
      },
    );

    expect(result).toEqual({
      browserId: "chrome",
      browserLabel: "Google Chrome",
      usingProxyBridge: true,
    });
    expect(spawned).toHaveLength(1);
    const launch = spawned[0]!;
    const userDataArg = launch.args.find((arg) => arg.startsWith("--user-data-dir="));
    expect(userDataArg).toBeDefined();
    const profileDir = userDataArg!.slice("--user-data-dir=".length);
    expect(path.dirname(profileDir)).toBe(tempRoot);
    expect((await stat(profileDir)).isDirectory()).toBe(true);
    expect(launch.args).toContain("--proxy-server=http://127.0.0.1:43210");
    expect(launch.args).toContain("--proxy-bypass-list=<-loopback>;localhost;127.0.0.1;[::1]");
    expect(launch.args.join(" ")).not.toContain("secretuser");
    expect(launch.args.join(" ")).not.toContain("secretpass");
    expect(launch.env?.HTTP_PROXY).toBeUndefined();
    expect(launch.env?.HTTPS_PROXY).toBeUndefined();

    await manager.cleanup("flow-codex-1");
    expect(bridgeClose).toHaveBeenCalledTimes(1);
    await expect(stat(profileDir)).rejects.toThrow();
  });

  it("writes Firefox user.js with bridge proxy and launches --profile --no-remote", async () => {
    const tempRoot = await createTempRoot();
    const spawned: Array<{ command: string; args: readonly string[] }> = [];
    const manager = new IsolatedBrowserLoginManager({
      tempRootDir: tempRoot,
      startBridge: async () => ({
        port: 44444,
        proxyServerUrl: "http://127.0.0.1:44444",
        close: async () => {},
      }),
      spawn: (command, args) => {
        spawned.push({ command, args });
        const child = new FakeChildProcess();
        queueMicrotask(() => child.emit("spawn"));
        return child;
      },
    });

    const result = await manager.open(
      {
        flowId: "flow-ff-1",
        url: "https://auth.openai.com/oauth/authorize",
        proxyUrl: "http://isp.example:8080/",
      },
      {
        resolvePreferredTarget: () => "firefox",
        runtime: createMockRuntime({
          resolveCommand: (commands) =>
            commands.find((candidate) => candidate.toLowerCase().includes("firefox")) ?? null,
        }),
      },
    );

    expect(result.browserId).toBe("firefox");
    const profileIdx = spawned[0]!.args.indexOf("--profile");
    const profileDir = spawned[0]!.args[profileIdx + 1]!;
    expect(spawned[0]!.args).toContain("--no-remote");
    const userJs = await readFile(path.join(profileDir, "user.js"), "utf8");
    expect(userJs).toContain('user_pref("network.proxy.type", 1);');
    expect(userJs).toContain('user_pref("network.proxy.ssl_port", 44444);');
    expect(userJs).toContain('user_pref("network.proxy.no_proxies_on", "localhost, 127.0.0.1, [::1]");');

    await manager.cleanup("flow-ff-1");
    await expect(stat(profileDir)).rejects.toThrow();
  });

  it("isolates user-data-dir without proxy flags in direct/system-VPN mode and sweeps stale orphan dirs", async () => {
    const tempRoot = await createTempRoot();
    const staleDir = path.join(tempRoot, "stale-old-flow");
    await mkdir(staleDir, { recursive: true });
    const oldTime = new Date(Date.now() - 60 * 60_000);
    await utimes(staleDir, oldTime, oldTime);

    const startBridge = vi.fn();
    const spawned: Array<{ args: readonly string[] }> = [];
    const manager = new IsolatedBrowserLoginManager({
      tempRootDir: tempRoot,
      startBridge,
      spawn: (_command, args) => {
        spawned.push({ args });
        const child = new FakeChildProcess();
        queueMicrotask(() => child.emit("spawn"));
        return child;
      },
    });

    const result = await manager.open(
      {
        flowId: "flow-vpn-1",
        url: "https://auth.openai.com/oauth/authorize",
      },
      {
        resolvePreferredTarget: () => "chrome",
        runtime: createMockRuntime(),
      },
    );

    expect(result.usingProxyBridge).toBe(false);
    expect(startBridge).not.toHaveBeenCalled();
    expect(spawned[0]!.args.some((arg) => arg.startsWith("--proxy-server="))).toBe(false);

    const swept = await manager.sweepStaleDirs(30 * 60_000);
    expect(swept).toBe(1);
    await expect(stat(staleDir)).rejects.toThrow();

    await manager.cleanup("flow-vpn-1");
  });
});
