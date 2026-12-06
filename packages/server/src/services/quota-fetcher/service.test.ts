import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "pino";
import { describe, expect, it, vi } from "vitest";
import {
  ProviderUsageListResponseMessageSchema,
  type ProviderUsage,
} from "../../server/messages.js";
import type { ProviderUsageFetcher } from "./provider.js";
import { ProviderUsageService } from "./service.js";

function mockFetch(handlers: Map<string, () => Response>): typeof fetch {
  return vi.fn(async (url: RequestInfo | URL) => {
    const key = url.toString();
    const handler = handlers.get(key);
    if (!handler) throw new Error(`Unmocked fetch: ${key}`);
    return handler();
  }) as unknown as typeof fetch;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createLogger(): Logger {
  const logger = {
    debug: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    child: () => logger,
  };
  return logger as unknown as Logger;
}

function usageFetcher(usage: ProviderUsage): ProviderUsageFetcher {
  return {
    providerId: usage.providerId,
    displayName: usage.displayName,
    fetchUsage: async () => usage,
  };
}

describe("ProviderUsageService", () => {
  it("returns arbitrary registered providers and windows as normalized usage data", async () => {
    const service = new ProviderUsageService({
      logger: createLogger(),
      now: () => Date.parse("2026-06-19T00:00:00.000Z"),
      fetchers: [
        usageFetcher({
          providerId: "glm",
          displayName: "GLM coding plan",
          status: "available",
          planLabel: "GLM coding plan",
          windows: [
            {
              id: "biweekly",
              label: "Biweekly",
              usedPct: 23,
              remainingPct: 77,
              resetsAt: "2026-07-03T00:00:00.000Z",
            },
          ],
        }),
      ],
    });

    await expect(service.listUsage()).resolves.toEqual({
      fetchedAt: "2026-06-19T00:00:00.000Z",
      providers: [
        {
          providerId: "glm",
          displayName: "GLM coding plan",
          status: "available",
          planLabel: "GLM coding plan",
          windows: [
            {
              id: "biweekly",
              label: "Biweekly",
              usedPct: 23,
              remainingPct: 77,
              resetsAt: "2026-07-03T00:00:00.000Z",
            },
          ],
        },
      ],
    });
  });

  it("caches usage until forced to refresh", async () => {
    let now = Date.parse("2026-06-19T00:00:00.000Z");
    let calls = 0;
    const service = new ProviderUsageService({
      logger: createLogger(),
      now: () => now,
      cacheTtlMs: 60_000,
      fetchers: [
        {
          providerId: "claude",
          displayName: "Claude",
          fetchUsage: async () => {
            calls += 1;
            return {
              providerId: "claude",
              displayName: "Claude",
              status: "available",
              planLabel: "Max 20x",
              windows: [{ id: "session", label: "Session", usedPct: calls }],
            };
          },
        },
      ],
    });

    const first = await service.listUsage();
    now += 30_000;
    const cached = await service.listUsage();
    const refreshed = await service.listUsage({ forceRefresh: true });
    service.invalidateCache();
    const invalidated = await service.listUsage();

    expect(calls).toBe(3);
    expect(cached).toEqual(first);
    expect(refreshed.providers[0]?.windows[0]?.usedPct).toBe(2);
    expect(invalidated.providers[0]?.windows[0]?.usedPct).toBe(3);
  });

  it("deduplicates concurrent cache misses", async () => {
    let calls = 0;
    let resolveUsage!: (usage: ProviderUsage) => void;
    const service = new ProviderUsageService({
      logger: createLogger(),
      now: () => Date.parse("2026-06-19T00:00:00.000Z"),
      fetchers: [
        {
          providerId: "claude",
          displayName: "Claude",
          fetchUsage: () => {
            calls += 1;
            return new Promise<ProviderUsage>((resolve) => {
              resolveUsage = resolve;
            });
          },
        },
      ],
    });

    const first = service.listUsage();
    const second = service.listUsage();

    expect(calls).toBe(1);
    resolveUsage({
      providerId: "claude",
      displayName: "Claude",
      status: "available",
      planLabel: "Max 20x",
      windows: [{ id: "session", label: "Session", usedPct: 12 }],
    });

    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult).toEqual(secondResult);
    expect(calls).toBe(1);
  });

  it("shares an Antigravity flight between scoped and host-wide requests for five minutes", async () => {
    let now = Date.parse("2026-12-06T00:00:00.000Z");
    const agy = usageFetcher({
      providerId: "antigravity",
      displayName: "Antigravity CLI",
      status: "available",
      planLabel: null,
      windows: [],
    });
    const cursor = usageFetcher({
      providerId: "cursor",
      displayName: "Cursor",
      status: "available",
      planLabel: null,
      windows: [],
    });
    const deferred = Promise.withResolvers<ProviderUsage>();
    const fetchAgy = vi.fn(agy.fetchUsage).mockReturnValueOnce(deferred.promise);
    const fetchCursor = vi.fn(cursor.fetchUsage);
    const service = new ProviderUsageService({
      logger: createLogger(),
      now: () => now,
      fetchers: [
        { ...agy, fetchUsage: fetchAgy },
        { ...cursor, fetchUsage: fetchCursor },
      ],
    });

    const scoped = service.listUsage({ providerId: "antigravity" });
    expect(fetchAgy).toHaveBeenCalledTimes(1);
    expect(fetchCursor).not.toHaveBeenCalled();

    const host = service.listUsage();
    expect(fetchAgy).toHaveBeenCalledTimes(1);
    expect(fetchCursor).toHaveBeenCalledTimes(1);
    deferred.resolve(await agy.fetchUsage());

    const scopedResult = await scoped;
    expect(scopedResult.providers.map((usage) => usage.providerId)).toEqual(["antigravity"]);
    expect((await host).providers.map((usage) => usage.providerId)).toEqual(["antigravity", "cursor"]);

    now += 5 * 60_000 - 1;
    await expect(service.listUsage({ providerId: "antigravity" })).resolves.toEqual(scopedResult);
    expect(fetchAgy).toHaveBeenCalledTimes(1);
    now += 1;
    await service.listUsage({ providerId: "antigravity" });
    expect(fetchAgy).toHaveBeenCalledTimes(2);
    expect(fetchCursor).toHaveBeenCalledTimes(1);
  });

  it("matches account families and exact accounts without querying unrelated providers", async () => {
    const fetchers = ["cursor:1", "cursor:2", "zhipu-coding-plan:5", "zhipu-coding-plan:6"].map(
      (providerId) => {
        const fetcher = usageFetcher({
          providerId,
          displayName: providerId,
          status: "available",
          planLabel: null,
          windows: [],
        });
        return Object.assign(fetcher, { fetchUsage: vi.fn(fetcher.fetchUsage) });
      },
    );
    const service = new ProviderUsageService({ logger: createLogger(), fetchers });
    const exact = await service.listUsage({ providerId: "zhipu-coding-plan:5" });
    expect(exact.providers.map((usage) => usage.providerId)).toEqual(["zhipu-coding-plan:5"]);
    expect(fetchers.map(({ fetchUsage }) => fetchUsage.mock.calls.length)).toEqual([0, 0, 1, 0]);
    const family = await service.listUsage({ providerId: "CURSOR" });
    expect(family.providers.map((usage) => usage.providerId)).toEqual(["cursor:1", "cursor:2"]);
    expect(fetchers.map(({ fetchUsage }) => fetchUsage.mock.calls.length)).toEqual([1, 1, 1, 0]);
    await expect(service.listUsage({ providerId: "unknown" })).resolves.toMatchObject({
      providers: [],
    });
    expect(fetchers.map(({ fetchUsage }) => fetchUsage.mock.calls.length)).toEqual([1, 1, 1, 0]);
  });

  it("supersedes an ordinary read on force and coalesces overlapping forced scopes", async () => {
    const older = Promise.withResolvers<ProviderUsage>();
    const newer = Promise.withResolvers<ProviderUsage>();
    const fetchUsage = vi.fn<ProviderUsageFetcher["fetchUsage"]>()
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    const service = new ProviderUsageService({
      logger: createLogger(),
      fetchers: [{ providerId: "antigravity", displayName: "Antigravity CLI", fetchUsage }],
    });
    const ordinary = service.listUsage({ providerId: "antigravity" });
    const forcedScoped = service.listUsage({ providerId: "antigravity", forceRefresh: true });
    const forcedHost = service.listUsage({ forceRefresh: true });
    expect(fetchUsage).toHaveBeenCalledTimes(2);

    const fresh: ProviderUsage = {
      providerId: "antigravity",
      displayName: "Antigravity CLI",
      status: "available",
      planLabel: null,
      windows: [{ id: "newer", label: "Newer" }],
    };
    newer.resolve(fresh);
    await expect(forcedScoped).resolves.toMatchObject({ providers: [fresh] });
    await expect(forcedHost).resolves.toMatchObject({ providers: [fresh] });
    older.resolve({ ...fresh, windows: [{ id: "older", label: "Older" }] });
    await ordinary;
    await expect(service.listUsage()).resolves.toMatchObject({ providers: [fresh] });
  });

  it("prevents invalidated or superseded in-flight reads from poisoning the cache", async () => {
    const resolvers: Array<(usage: ProviderUsage) => void> = [];
    const service = new ProviderUsageService({
      logger: createLogger(),
      now: () => Date.parse("2026-06-19T00:00:00.000Z"),
      cacheTtlMs: 60_000,
      fetchers: [
        {
          providerId: "cursor",
          displayName: "Cursor",
          fetchUsage: () =>
            new Promise<ProviderUsage>((resolve) => {
              resolvers.push(resolve);
            }),
        },
      ],
    });

    const staleFlight = service.listUsage();
    service.invalidateCache();
    const freshFlight = service.listUsage();
    expect(resolvers).toHaveLength(2);

    resolvers[1]!({
      providerId: "cursor",
      displayName: "Cursor",
      status: "available",
      planLabel: "Enterprise",
      windows: [{ id: "cursor_models", label: "Cursor Models", usedPct: 20 }],
    });
    const freshResult = await freshFlight;

    resolvers[0]!({
      providerId: "cursor",
      displayName: "Cursor",
      status: "unavailable",
      planLabel: null,
      windows: [],
    });
    await staleFlight;

    const cached = await service.listUsage();
    expect(cached).toEqual(freshResult);
    expect(cached.providers[0]?.status).toBe("available");

    const forcedFlight = service.listUsage({ forceRefresh: true });
    expect(resolvers).toHaveLength(3);
    resolvers[2]!({
      providerId: "cursor",
      displayName: "Cursor",
      status: "available",
      planLabel: "Enterprise",
      windows: [{ id: "cursor_models", label: "Cursor Models", usedPct: 35 }],
    });
    const forcedResult = await forcedFlight;
    expect(forcedResult.providers[0]?.windows[0]?.usedPct).toBe(35);
    expect(await service.listUsage()).toEqual(forcedResult);
  });

  it("isolates one provider error without dropping other providers", async () => {
    const service = new ProviderUsageService({
      logger: createLogger(),
      now: () => Date.parse("2026-06-19T00:00:00.000Z"),
      fetchers: [
        {
          providerId: "claude",
          displayName: "Claude",
          fetchUsage: async () => {
            throw new Error("Claude auth expired");
          },
        },
        usageFetcher({
          providerId: "codex",
          displayName: "Codex",
          status: "available",
          planLabel: "Pro 20x",
          windows: [{ id: "weekly", label: "Weekly", usedPct: 29 }],
        }),
      ],
    });

    await expect(service.listUsage()).resolves.toEqual({
      fetchedAt: "2026-06-19T00:00:00.000Z",
      providers: [
        {
          providerId: "claude",
          displayName: "Claude",
          status: "error",
          planLabel: null,
          windows: [],
          balances: [],
          details: [],
          error: "Provider usage request failed",
        },
        {
          providerId: "codex",
          displayName: "Codex",
          status: "available",
          planLabel: "Pro 20x",
          windows: [{ id: "weekly", label: "Weekly", usedPct: 29 }],
        },
      ],
    });
  });

  it("reads the current configured providers file without any provider probes", async () => {
    const agentDir = await mkdtemp(join(tmpdir(), "provider-usage-config-"));
    try {
      const fetchForProvider = vi.fn();
      const service = new ProviderUsageService({
        logger: createLogger(),
        fetchForProvider,
        getEnv: () => ({ PI_CODING_AGENT_DIR: agentDir, OMP_PROFILE: "default" }),
      });
      await expect(service.readProviderConfig()).resolves.toBe("");
      await writeFile(join(agentDir, "models.yaml"), "providers: {}");
      await expect(service.readProviderConfig()).resolves.toBe("providers: {}");
      await writeFile(join(agentDir, "models.yml"), "providers:\n  custom: {}");
      await expect(service.readProviderConfig()).resolves.toBe("providers:\n  custom: {}");
      expect(fetchForProvider).not.toHaveBeenCalled();
    } finally {
      await rm(agentDir, { recursive: true, force: true });
    }
  });
});

describe("custom provider balance capability", () => {
  it.each([
    "https://api.openai.com/v1",
    "https://api.openai.com/v1/",
    "https://api.openai.com",
    "https://API.OPENAI.COM:443/v1",
    "https://api.openai.com/v1/responses",
    "https://api.openai.com/proxy/v1",
  ])("reports unsupported official balance without sending credentials to %s", async (baseUrl) => {
    const fetchApi = vi.fn(async () => {
      throw new Error("No official usage or costs endpoint should be called");
    });
    const service = new ProviderUsageService({ logger: createLogger(), fetch: fetchApi });
    const usage = await service.fetchCustomUsage({
      providerId: "official-openai",
      displayName: "OpenAI official API",
      baseUrl,
      apiKey: "sk-model-call-key",
    });
    const response = ProviderUsageListResponseMessageSchema.parse({
      type: "provider.usage.list.response",
      payload: { requestId: "balance", fetchedAt: "2026-11-16T00:00:00Z", providers: [usage] },
    });
    expect(response.payload.providers).toEqual([
      {
        providerId: "official-openai",
        displayName: "OpenAI official API",
        status: "unavailable",
        unsupportedReason: "openai_balance_credentials",
        planLabel: null,
        windows: [],
        balances: [],
        details: [],
        error: null,
      },
    ]);
    expect(fetchApi).not.toHaveBeenCalled();
  });

  it.each([
    ["https://third-party.example/v1", "https://third-party.example/v1/usage"],
    ["https://api.openai.com.evil.example/v1", "https://api.openai.com.evil.example/v1/usage"],
    ["https://api.openai.com@proxy.example/v1", "https://api.openai.com@proxy.example/v1/usage"],
    ["https://proxy.example/openai/v1", "https://proxy.example/openai/v1/usage"],
    ["https://api.openai.com:8443/v1", "https://api.openai.com:8443/v1/usage"],
    ["http://api.openai.com/v1", "http://api.openai.com/v1/usage"],
  ])(
    "preserves the generic usage contract for the non-official endpoint %s",
    async (baseUrl, endpoint) => {
      const fetchApi = mockFetch(new Map([[endpoint, () => jsonResponse({ remaining: 12.5 })]]));
      const service = new ProviderUsageService({ logger: createLogger(), fetch: fetchApi });
      const usage = await service.fetchCustomUsage({
        providerId: "custom",
        baseUrl,
        apiKey: "third-party-key",
      });
      expect(usage).toMatchObject({
        status: "available",
        balances: [{ id: "balance", remaining: 12.5, unit: "usd" }],
        error: null,
      });
      expect(usage.unsupportedReason).toBeUndefined();
      expect(fetchApi).toHaveBeenCalledExactlyOnceWith(
        endpoint,
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: "Bearer third-party-key" }),
        }),
      );
    },
  );

  it.each(["transport", "http", "invalid-key", "parse"])(
    "sanitizes credential-bearing %s failures without reporting unsupported balance",
    async (failure) => {
      const secret = "sk-do-not-expose";
      const logger = createLogger();
      const fetchApi = vi.fn(async () => {
        if (failure === "transport") throw new Error(`Bearer ${secret}`);
        if (failure === "http") return jsonResponse({ message: secret }, 401);
        if (failure === "invalid-key") return jsonResponse({ isValid: false, message: secret });
        return jsonResponse({ remaining: secret });
      });
      const service = new ProviderUsageService({ logger, fetch: fetchApi });
      const usage = await service.fetchCustomUsage({
        providerId: "custom",
        baseUrl: "https://third-party.example/v1",
        apiKey: secret,
      });
      expect(usage).toMatchObject({
        status: "error",
        error: "Custom provider usage request failed",
        windows: [],
        balances: [],
      });
      expect(usage.unsupportedReason).toBeUndefined();
      expect(JSON.stringify(usage)).not.toContain(secret);
      expect(logger.debug).toHaveBeenCalledWith(
        { providerId: "custom" },
        "Provider usage fetch failed",
      );
    },
  );
});
