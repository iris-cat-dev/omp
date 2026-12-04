import { describe, expect, test } from "vitest";
import { proxyEnvOverlay } from "./acp-process.js";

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
});
