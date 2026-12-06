import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, test, vi } from "vitest";
import { spawnProcess } from "../../../../utils/spawn.js";
import type * as SpawnUtilities from "../../../../utils/spawn.js";
import { terminateWithTreeKill } from "../../../../utils/tree-kill.js";
import {
  AgyCommandTimeoutError,
  parseMacSystemProxy,
  parseWindowsSystemProxy,
  proxyEnvOverlay,
  queryAgyUsage,
} from "./acp-process.js";

vi.mock("../../../../utils/spawn.js", async (importOriginal) => ({
  ...(await importOriginal<typeof SpawnUtilities>()),
  spawnProcess: vi.fn(),
}));
vi.mock("../../../../utils/tree-kill.js", () => ({ terminateWithTreeKill: vi.fn() }));

function mockChild() {
  const child = Object.assign(new EventEmitter(), {
    pid: 123,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  vi.mocked(spawnProcess).mockReturnValueOnce(child as unknown as ChildProcess);
  return child;
}

const INHERITED_ENV: NodeJS.ProcessEnv = {
  PATH: "/usr/bin",
  HTTP_PROXY: "http://127.0.0.1:7890",
  https_proxy: "http://127.0.0.1:7890",
  ALL_PROXY: "socks5://127.0.0.1:7891",
  no_proxy: "corp.local",
  Grpc_Proxy: "http://127.0.0.1:7892",
};

describe("proxyEnvOverlay", () => {
  test("preserves inherited host proxy variables when policy is omitted or disabled", () => {
    expect(proxyEnvOverlay(undefined, INHERITED_ENV)).toEqual({});
    expect(
      proxyEnvOverlay(
        {
          enabled: false,
          default: { mode: "proxy", url: "http://127.0.0.1:8888" },
          antigravity: { mode: "proxy", url: "http://127.0.0.1:9999" },
        },
        INHERITED_ENV,
      ),
    ).toEqual({});
  });

  test("preserves inherited host proxy variables when only other provider overrides are configured", () => {
    expect(
      proxyEnvOverlay(
        {
          enabled: true,
          providers: { "openai-codex": { mode: "proxy", url: "http://127.0.0.1:8888" } },
        },
        INHERITED_ENV,
      ),
    ).toEqual({});
  });

  test("clears inherited proxy variables when Antigravity or default route is explicitly direct", () => {
    const cleared = {
      HTTP_PROXY: undefined,
      https_proxy: undefined,
      ALL_PROXY: undefined,
      no_proxy: undefined,
      Grpc_Proxy: undefined,
    };
    expect(
      proxyEnvOverlay(
        {
          enabled: true,
          default: { mode: "proxy", url: "http://127.0.0.1:8888" },
          antigravity: { mode: "direct" },
        },
        INHERITED_ENV,
      ),
    ).toEqual(cleared);
    expect(
      proxyEnvOverlay(
        {
          enabled: true,
          default: { mode: "direct" },
        },
        INHERITED_ENV,
      ),
    ).toEqual(cleared);
  });

  test("applies Antigravity override ahead of default proxy and appends noProxy rules", () => {
    const overlay = proxyEnvOverlay(
      {
        enabled: true,
        default: { mode: "proxy", url: "http://127.0.0.1:8888" },
        antigravity: { mode: "proxy", url: "http://127.0.0.1:9999" },
        noProxy: [".internal.example", "corp.test"],
      },
      INHERITED_ENV,
    );
    expect(overlay.HTTP_PROXY).toBe("http://127.0.0.1:9999");
    expect(overlay.HTTPS_PROXY).toBe("http://127.0.0.1:9999");
    expect(overlay.https_proxy).toBeUndefined();
    expect(overlay.ALL_PROXY).toBeUndefined();
    expect(overlay.no_proxy).toBeUndefined();
    expect(overlay.Grpc_Proxy).toBeUndefined();
    expect(overlay.NO_PROXY).toContain("localhost");
    expect(overlay.NO_PROXY).toContain("internal.example,corp.test");
  });

  test("inherits default proxy when Antigravity override is omitted", () => {
    const overlay = proxyEnvOverlay(
      {
        enabled: true,
        default: { mode: "proxy", url: "http://127.0.0.1:8888" },
      },
      INHERITED_ENV,
    );
    expect(overlay.HTTP_PROXY).toBe("http://127.0.0.1:8888");
    expect(overlay.HTTPS_PROXY).toBe("http://127.0.0.1:8888");
    expect(overlay.ALL_PROXY).toBeUndefined();
  });

  test("falls back to OS system proxy only when policy is inactive and no host proxy env is set", () => {
    const systemProxy: NodeJS.ProcessEnv = {
      HTTP_PROXY: "http://127.0.0.1:7897",
      HTTPS_PROXY: "http://127.0.0.1:7897",
      NO_PROXY: "localhost,127.0.0.0/8",
    };
    expect(proxyEnvOverlay(undefined, { PATH: "/usr/bin" }, systemProxy)).toEqual(systemProxy);
    expect(proxyEnvOverlay({ enabled: false }, { PATH: "/usr/bin" }, systemProxy)).toEqual(
      systemProxy,
    );
    // Inherited env vars take precedence over OS system proxy fallback.
    expect(proxyEnvOverlay(undefined, INHERITED_ENV, systemProxy)).toEqual({});
    // Explicit direct policy must not fall back to OS system proxy.
    expect(
      proxyEnvOverlay(
        { enabled: true, default: { mode: "direct" } },
        { PATH: "/usr/bin" },
        systemProxy,
      ),
    ).toEqual({});
  });
});

describe("parseWindowsSystemProxy", () => {
  test("returns empty overlay when Windows system proxy is disabled", () => {
    const output = [
      "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
      "    ProxyEnable    REG_DWORD    0x0",
      "    ProxyServer    REG_SZ    127.0.0.1:7897",
    ].join("\r\n");
    expect(parseWindowsSystemProxy(output)).toEqual({});
  });

  test("parses host:port Windows system proxy and merges ProxyOverride into NO_PROXY", () => {
    const output = [
      "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
      "    ProxyEnable    REG_DWORD    0x1",
      "    ProxyServer    REG_SZ    127.0.0.1:7897",
      "    ProxyOverride    REG_SZ    localhost;127.*;10.*;*.corp.local;<local>",
    ].join("\r\n");
    const env = parseWindowsSystemProxy(output);
    expect(env.HTTP_PROXY).toBe("http://127.0.0.1:7897");
    expect(env.HTTPS_PROXY).toBe("http://127.0.0.1:7897");
    expect(env.ALL_PROXY).toBeUndefined();
    expect(env.NO_PROXY).toContain("localhost");
    expect(env.NO_PROXY).toContain(".corp.local");
    expect(env.NO_PROXY).not.toContain("<local>");
    expect(env.NO_PROXY).not.toContain("127.*");
  });

  test("parses per-protocol Windows ProxyServer including HTTP CONNECT https= and socks=", () => {
    const output = [
      "    ProxyEnable    REG_DWORD    0x1",
      "    ProxyServer    REG_SZ    http=127.0.0.1:7890;https=127.0.0.1:7890;socks=127.0.0.1:7891",
    ].join("\r\n");
    const env = parseWindowsSystemProxy(output);
    expect(env.HTTP_PROXY).toBe("http://127.0.0.1:7890");
    expect(env.HTTPS_PROXY).toBe("http://127.0.0.1:7890");
    expect(env.ALL_PROXY).toBe("socks5://127.0.0.1:7891");
  });

  test("parses socks-only Windows ProxyServer", () => {
    const output = [
      "    ProxyEnable    REG_DWORD    0x1",
      "    ProxyServer    REG_SZ    socks=127.0.0.1:1080",
    ].join("\r\n");
    const env = parseWindowsSystemProxy(output);
    expect(env.HTTP_PROXY).toBe("socks5://127.0.0.1:1080");
    expect(env.HTTPS_PROXY).toBe("socks5://127.0.0.1:1080");
    expect(env.ALL_PROXY).toBe("socks5://127.0.0.1:1080");
  });
});

describe("parseMacSystemProxy", () => {
  test("parses scutil HTTP/HTTPS proxy and ExceptionsList", () => {
    const output = [
      "<dictionary> {",
      "  ExceptionsList : <array> {",
      "    0 : *.local",
      "    1 : corp.internal",
      "  }",
      "  HTTPEnable : 1",
      "  HTTPPort : 7890",
      "  HTTPProxy : 127.0.0.1",
      "  HTTPSEnable : 1",
      "  HTTPSPort : 7890",
      "  HTTPSProxy : 127.0.0.1",
      "}",
    ].join("\n");
    const env = parseMacSystemProxy(output);
    expect(env.HTTP_PROXY).toBe("http://127.0.0.1:7890");
    expect(env.HTTPS_PROXY).toBe("http://127.0.0.1:7890");
    expect(env.NO_PROXY).toContain(".local");
    expect(env.NO_PROXY).toContain("corp.internal");
  });

  test("falls back to SOCKS proxy in scutil when HTTP/HTTPS are disabled", () => {
    const output = [
      "<dictionary> {",
      "  HTTPEnable : 0",
      "  HTTPSEnable : 0",
      "  SOCKSEnable : 1",
      "  SOCKSPort : 7891",
      "  SOCKSProxy : 127.0.0.1",
      "}",
    ].join("\n");
    const env = parseMacSystemProxy(output);
    expect(env.HTTP_PROXY).toBe("socks5://127.0.0.1:7891");
    expect(env.HTTPS_PROXY).toBe("socks5://127.0.0.1:7891");
    expect(env.ALL_PROXY).toBe("socks5://127.0.0.1:7891");
  });
});

describe("queryAgyUsage", () => {
  test("kills the process tree and keeps the timeout even when cleanup closes the child", async () => {
    vi.useFakeTimers();
    const child = mockChild();
    vi.mocked(terminateWithTreeKill).mockImplementationOnce(async () => {
      child.emit("close", 0);
      return "terminated";
    });
    try {
      const pending = queryAgyUsage({
        executable: process.execPath,
        proxyPolicy: { enabled: true, antigravity: { mode: "direct" } },
        timeoutMs: 10,
      });
      const timedOut = expect(pending).rejects.toBeInstanceOf(AgyCommandTimeoutError);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(10);
      await timedOut;
      expect(terminateWithTreeKill).toHaveBeenCalledExactlyOnceWith(
        child,
        expect.objectContaining({ gracefulTimeoutMs: 2_000, forceTimeoutMs: 1_000 }),
      );
      expect(child.stdout.destroyed).toBe(true);
      expect(child.stderr.destroyed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
