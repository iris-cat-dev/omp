import type { Dispatcher } from "undici";
import { describe, expect, it, vi } from "vitest";
import type { ProxyPolicy } from "@omp-desktop/protocol/provider-config";
import {
  createManagedProxyFetch,
  resolveProxyUrlForPolicy,
  ServerProxyStrictError,
} from "./proxy-fetch.js";

describe("createManagedProxyFetch", () => {
  it("isolates undici dispatchers per account even when sharing one ISP proxy URL", async () => {
    const policy: ProxyPolicy = {
      enabled: true,
      default: { mode: "proxy", url: "http://user:pass@isp.example:8080/" },
    };
    const seenDispatchers: Dispatcher[] = [];
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenDispatchers.push((init as { dispatcher: Dispatcher }).dispatcher);
      return new Response("ok", { status: 200 });
    });

    const acct1 = createManagedProxyFetch({
      getProxyPolicy: () => policy,
      provider: "openai-codex",
      accountKey: "openai-codex:cred:1",
      fetch: mockFetch,
    });
    const acct2 = createManagedProxyFetch({
      getProxyPolicy: () => policy,
      provider: "openai-codex",
      accountKey: "openai-codex:cred:2",
      fetch: mockFetch,
    });

    await acct1.fetch("https://chatgpt.com/backend-api/wham/usage");
    await acct1.fetch("https://chatgpt.com/backend-api/wham/usage");
    await acct2.fetch("https://chatgpt.com/backend-api/wham/usage");

    expect(seenDispatchers).toHaveLength(3);
    // Same account reuses its own pool; different accounts never share a dispatcher.
    expect(seenDispatchers[0]).toBe(seenDispatchers[1]);
    expect(seenDispatchers[0]).not.toBe(seenDispatchers[2]);

    acct1.evictAccount("openai-codex:cred:1");
    await acct1.fetch("https://chatgpt.com/backend-api/wham/usage");
    expect(seenDispatchers[3]).not.toBe(seenDispatchers[0]);

    acct1.evictAccount();
    acct2.evictAccount();
  });

  it("prefers per-account override over provider and default proxy routes", () => {
    const policy: ProxyPolicy = {
      enabled: true,
      default: { mode: "proxy", url: "http://default.example:8080/" },
      providers: {
        "openai-codex": { mode: "proxy", url: "http://codex-isp.example:8080/" },
      },
      accounts: {
        "openai-codex:cred:9": { mode: "proxy", url: "http://dedicated-9.example:8080/" },
      },
    };

    expect(resolveProxyUrlForPolicy(policy, "openai-codex", "openai-codex:cred:9")).toBe(
      "http://dedicated-9.example:8080/",
    );
    expect(resolveProxyUrlForPolicy(policy, "openai-codex", "openai-codex:cred:2")).toBe(
      "http://codex-isp.example:8080/",
    );
    expect(resolveProxyUrlForPolicy(policy, "anthropic")).toBe("http://default.example:8080/");
    expect(resolveProxyUrlForPolicy({ enabled: false, default: policy.default }, "openai-codex")).toBeUndefined();
  });

  it("fails closed with ServerProxyStrictError when strictMode is enabled on invalid target URL", async () => {
    const policy: ProxyPolicy = {
      enabled: true,
      default: { mode: "proxy", url: "http://isp.example:8080/" },
    };
    const mockFetch = vi.fn(async () => new Response("ok"));
    const managed = createManagedProxyFetch({
      getProxyPolicy: () => policy,
      provider: "openai-codex",
      accountKey: "openai-codex:cred:1",
      fetch: mockFetch,
    });

    await expect(managed.fetch("://not-a-valid-url")).rejects.toThrow(ServerProxyStrictError);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
