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

    const managed = createManagedProxyFetch({ getProxyPolicy: () => policy, fetch: mockFetch });
    const acct1 = managed.forRoute("openai-codex", "openai-codex:cred:1");
    const acct2 = managed.forRoute("openai-codex", "openai-codex:cred:2");
    const endpoint = "https://chatgpt.com/backend-api/wham/usage";

    await acct1(endpoint);
    await acct1(endpoint);
    await acct2(endpoint);

    expect(seenDispatchers).toHaveLength(3);
    // Same account reuses its own pool; different accounts never share a dispatcher.
    expect(seenDispatchers[0]).toBe(seenDispatchers[1]);
    expect(seenDispatchers[0]).not.toBe(seenDispatchers[2]);

    managed.evict({ provider: "openai-codex", accountKey: "openai-codex:cred:1" });
    await acct1(endpoint);
    await acct2(endpoint);
    expect(seenDispatchers[3]).not.toBe(seenDispatchers[0]);
    expect(seenDispatchers[4]).toBe(seenDispatchers[2]);

    managed.evict();
  });

  it("evicts the least recently used pool across account routes", async () => {
    let dispatcher: unknown;
    const managed = createManagedProxyFetch({
      getProxyPolicy: () => ({ enabled: false }),
      fetch: async (_input, init) => {
        if (!init || !("dispatcher" in init)) throw new Error("Missing dispatcher");
        dispatcher = init.dispatcher;
        return new Response(null, { status: 204 });
      },
    });
    const fetchAccount = async (id: number) => {
      await managed.forRoute("openai-codex", `cred:${id}`)("https://example.test/usage");
      return dispatcher;
    };
    try {
      const first = await fetchAccount(1);
      const second = await fetchAccount(2);
      for (let id = 3; id <= 64; id++) await fetchAccount(id);
      expect(await fetchAccount(1)).toBe(first);
      await fetchAccount(65);
      expect(await fetchAccount(1)).toBe(first);
      expect(await fetchAccount(2)).not.toBe(second);
    } finally {
      managed.evict();
    }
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
      fetch: mockFetch,
    });

    const accountFetch = managed.forRoute("openai-codex", "openai-codex:cred:1");
    await expect(accountFetch("://not-a-valid-url")).rejects.toThrow(ServerProxyStrictError);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
