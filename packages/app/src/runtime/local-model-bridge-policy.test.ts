import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalModelStreamFrameSchema } from "@omp-desktop/protocol/local-models";
import type {
  LocalModel,
  LocalModelInferenceRequest,
  LocalModelProtectionSnapshot,
} from "@omp-desktop/protocol/local-models";
import type { DesktopHostBridge } from "@/desktop/host";
import {
  buildPolicyRejectionFrames,
  LocalModelBridgePolicyRegistry,
} from "./local-model-bridge-policy";

const models: LocalModel[] = ["a", "b", "c"].map((id) => ({ provider: "p", id, api: "test" }));
const body: LocalModelInferenceRequest = {
  modelId: "p/a",
  context: { messages: [] },
  stream: true,
};
const input = {
  serverId: "host",
  hostLabel: "Host",
  requestId: "1",
  body,
  advertisedModels: models,
};
const storageKey = "omp.localModelBridge.protection.v1";

function memoryStorage(raw: string | null = null) {
  const values = new Map<string, string>();
  if (raw !== null) values.set(storageKey, raw);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem(key: string, value: string) {
      values.set(key, value);
    },
  };
}

describe("desktop model protection without Web Locks", () => {
  function openWindow(
    localModelProtection: NonNullable<DesktopHostBridge["localModelProtection"]>,
    localStorage = memoryStorage(),
  ) {
    vi.stubGlobal("window", { localStorage, paseoDesktop: { localModelProtection } });
    vi.stubGlobal("navigator", {});
    return new LocalModelBridgePolicyRegistry();
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps models locked during startup and ignores replies older than a host change", async () => {
    const initial = Promise.withResolvers<LocalModelProtectionSnapshot>();
    let notify!: (snapshot: LocalModelProtectionSnapshot) => void;
    const registry = openWindow({
      read: () => initial.promise,
      write: vi.fn(),
      onChanged(listener) {
        notify = listener;
        return () => {};
      },
    });
    expect(await registry.authorizeRequest(input)).toMatchObject({ allowed: false });
    notify({
      revision: 1,
      raw: JSON.stringify({ defaultProtectAll: false, protectedServerIds: ["host"] }),
    });
    initial.resolve({ revision: 0, raw: null });
    await registry.ready;
    expect(registry.lockState("host")).toBe("host");
    expect(registry.lockState("other")).toBeNull();
  });

  it("rebases a plugin patch on a concurrent window's protection, not the legacy copy", async () => {
    const legacy = memoryStorage(
      JSON.stringify({ defaultProtectAll: false, protectedServerIds: ["old"] }),
    );
    const latest = {
      revision: 1,
      raw: JSON.stringify({ defaultProtectAll: false, protectedServerIds: ["new"] }),
    };
    const registry = openWindow(
      {
        read: async () => ({ revision: 0, raw: null }),
        async write({ expectedRevision, protection }) {
          if (expectedRevision === 0) return { committed: false, snapshot: latest };
          return { committed: true, snapshot: { revision: 2, raw: JSON.stringify(protection) } };
        },
        onChanged: vi.fn(),
      },
      legacy,
    );
    await registry.ready;
    expect(registry.lockState("old")).toBe("host");
    expect(await registry.setProtectionState({ defaultProtectAll: true })).toEqual({
      defaultProtectAll: true,
      protectedServerIds: ["new"],
      activePolicyIds: [],
    });
  });

  it("does not release a protected host or notify listeners after a rejected write", async () => {
    const registry = openWindow({
      read: async () => ({
        revision: 1,
        raw: JSON.stringify({ defaultProtectAll: false, protectedServerIds: ["host"] }),
      }),
      write: async () => {
        throw new Error("disk full");
      },
      onChanged: vi.fn(),
    });
    await registry.ready;
    const changed = vi.fn();
    registry.subscribe(changed);
    await expect(registry.setProtectionState({ protectedServerIds: [] })).rejects.toThrow(
      "disk full",
    );
    expect(changed).not.toHaveBeenCalled();
    expect(await registry.authorizeRequest(input)).toMatchObject({ allowed: false });
  });
});

describe("local model bridge protection", () => {
  it("keeps protection but not live policies across a restart", async () => {
    const storage = memoryStorage();
    const registry = new LocalModelBridgePolicyRegistry(storage);
    const release = registry.registerPolicy("quota", {
      id: "guard",
      authorizeRequest: () => ({ allowed: true }),
    });
    await registry.setProtectionState({ protectedServerIds: ["host", "host"] });
    expect(registry.lockMessage("host")).toBeNull();
    const restarted = new LocalModelBridgePolicyRegistry(storage);
    expect(restarted.getProtectionState()).toEqual({
      defaultProtectAll: false,
      protectedServerIds: ["host"],
      activePolicyIds: [],
    });
    expect(await restarted.evaluateCatalog("host", "Host", models)).toMatchObject({
      models: [],
      error: expect.any(String),
    });
    expect(await restarted.authorizeRequest(input)).toMatchObject({ allowed: false });
    expect(await restarted.authorizeRequest({ ...input, serverId: "other" })).toMatchObject({
      allowed: true,
    });
    await release();
    expect(registry.lockMessage("host")).not.toBeNull();
    await registry.setProtectionState({ defaultProtectAll: true });
    expect(registry.lockMessage("new-host")).not.toBeNull();
  });

  it("merges patches with the latest persisted protection even before a storage event", async () => {
    const storage = memoryStorage();
    const owner = new LocalModelBridgePolicyRegistry(storage);
    const other = new LocalModelBridgePolicyRegistry(storage);
    await owner.setProtectionState({ protectedServerIds: ["host"] });
    await other.setProtectionState({ defaultProtectAll: true });
    expect(other.getProtectionState().protectedServerIds).toEqual(["host"]);
    const changed: boolean[] = [];
    owner.subscribe((affected) => changed.push(affected("other")));
    await owner.refreshProtection();
    expect(owner.lockState("other")).toBe("all");
    expect(changed).toEqual([true]);
    await owner.unlockHost("host", async () => ["host", "other"]);
    await other.refreshProtection();
    expect(other.lockState("host")).toBeNull();
    expect(other.lockState("other")).toBe("host");
  });

  it("keeps all hosts protected when a complete host list cannot be read", async () => {
    const storage = memoryStorage();
    const registry = new LocalModelBridgePolicyRegistry(storage);
    await registry.setProtectionState({ defaultProtectAll: true });
    await expect(
      registry.unlockHost("host", async () => {
        throw new Error("unavailable");
      }),
    ).rejects.toThrow("unavailable");
    expect(new LocalModelBridgePolicyRegistry(storage).lockState("host")).toBe("all");
  });

  it("locks live policies on external corruption until local recovery in another window", async () => {
    const storage = memoryStorage();
    const registry = new LocalModelBridgePolicyRegistry(storage);
    registry.registerPolicy("quota", { id: "guard", filterModels: ({ models: subset }) => subset });
    storage.setItem(storageKey, "{");
    await registry.refreshProtection();
    expect(registry.lockState("host")).toBe("corrupted");
    const other = new LocalModelBridgePolicyRegistry(storage);
    await other.unlockHost("host", async () => ["host"]);
    await registry.refreshProtection();
    expect(registry.lockState("host")).toBeNull();
  });

  it.each(["{", "null", '{"defaultProtectAll":false,"protectedServerIds":[1]}'])(
    "requires local recovery of corrupted storage (%s) even after a plugin starts",
    async (raw) => {
      const storage = memoryStorage(raw);
      const registry = new LocalModelBridgePolicyRegistry(storage);
      const authorizeRequest = vi.fn(() => ({ allowed: true as const }));
      registry.registerPolicy("quota", { id: "guard", authorizeRequest });
      await expect(registry.setProtectionState({ defaultProtectAll: false })).rejects.toThrow();
      expect(storage.getItem(storageKey)).toBe(raw);
      expect(await registry.authorizeRequest(input)).toMatchObject({ allowed: false });
      expect(authorizeRequest).not.toHaveBeenCalled();
      await registry.unlockHost("host", async () => ["host", "other"]);
      const restarted = new LocalModelBridgePolicyRegistry(storage);
      expect(restarted.lockMessage("host")).toBeNull();
      expect(restarted.lockMessage("other")).not.toBeNull();
    },
  );

  it("keeps the safety lock if recovery cannot be persisted", async () => {
    const registry = new LocalModelBridgePolicyRegistry({
      getItem: () => "{",
      setItem: () => {
        throw new Error("disk full");
      },
    });
    await expect(registry.unlockHost("host", async () => ["host"])).rejects.toThrow("disk full");
    expect(registry.lockMessage("host")).not.toBeNull();
    await expect(registry.setProtectionState({ protectedServerIds: [] })).rejects.toThrow();
  });

  it("intersects filters by identity while passing trimmed metadata to later policies", async () => {
    const registry = new LocalModelBridgePolicyRegistry();
    registry.registerPolicy("quota", {
      id: "first",
      filterModels: ({ models: subset }) => {
        subset[2]!.maxTokens = 64;
        return subset.slice(1);
      },
    });
    const seen: LocalModel[] = [];
    registry.registerPolicy("quota", {
      id: "second",
      filterModels: async ({ models: subset }) => {
        seen.push(...subset);
        return [models[0]!, { ...subset[1]!, api: "substituted" }, models[2]!];
      },
    });
    expect(await registry.evaluateCatalog("host", "Host", models)).toEqual({
      models: [{ ...models[2], maxTokens: 64 }],
      error: null,
    });
    expect(seen).toEqual([models[1], { ...models[2], maxTokens: 64 }]);
    registry.registerPolicy("quota", {
      id: "broken",
      filterModels: () => {
        throw new Error("unavailable");
      },
    });
    expect(await registry.evaluateCatalog("host", "Host", models)).toEqual({
      models: [],
      error: expect.any(String),
    });
  });

  it("fails closed instead of advertising malformed model metadata", async () => {
    const registry = new LocalModelBridgePolicyRegistry();
    registry.registerPolicy("quota", {
      id: "invalid",
      filterModels: () => [{ ...models[0]!, maxTokens: 0 }],
    });
    expect(await registry.evaluateCatalog("host", "Host", models)).toEqual({
      models: [],
      error: expect.any(String),
    });
  });

  it("isolates nested catalog metadata between approvals, hosts and the source", async () => {
    const registry = new LocalModelBridgePolicyRegistry();
    const catalog = [{ ...models[0]!, thinking: { efforts: ["high"] } }];
    const seen: string[][] = [];
    registry.registerPolicy("quota", {
      id: "edit",
      authorizeRequest({ serverId, advertisedModels }) {
        if (serverId === "host") advertisedModels[0]!.thinking!.efforts!.push("low");
        return { allowed: true };
      },
    });
    registry.registerPolicy("quota", {
      id: "observe",
      authorizeRequest({ advertisedModels }) {
        seen.push(advertisedModels[0]!.thinking!.efforts!);
        return { allowed: true };
      },
    });
    for (const serverId of ["host", "other"]) {
      const result = await registry.evaluateCatalog(serverId, serverId, catalog);
      await registry.authorizeRequest({ ...input, serverId, advertisedModels: result.models });
    }
    expect(seen).toEqual([["high"], ["high"]]);
    expect(catalog[0]!.thinking.efforts).toEqual(["high"]);
  });

  it.each(["deny", "throw"])("releases earlier reservations on a later %s", async (failure) => {
    const registry = new LocalModelBridgePolicyRegistry();
    const onCancel = vi.fn();
    const rewritten = { ...body, options: { maxTokens: 42 } };
    registry.registerPolicy("quota", {
      id: "reserve",
      authorizeRequest: () => ({ allowed: true, request: rewritten, onCancel }),
    });
    const inspect = vi.fn();
    registry.registerPolicy("quota", {
      id: "limit",
      authorizeRequest: async (request) => {
        inspect(request.body);
        if (failure === "throw") throw new Error("private upstream details");
        return { allowed: false, status: 429, message: "Quota" };
      },
    });
    const decision = await registry.authorizeRequest(input);
    expect(inspect).toHaveBeenCalledWith(rewritten);
    expect(onCancel).toHaveBeenCalledExactlyOnceWith("request_error", { dispatched: false });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.message).not.toContain("private upstream details");
      expect(buildPolicyRejectionFrames(decision)[0]).toMatchObject({
        status: failure === "throw" ? 403 : 429,
      });
    }
  });

  it("revokes access before asynchronous cleanup and does not remove a replacement lease", async () => {
    const registry = new LocalModelBridgePolicyRegistry(memoryStorage());
    await registry.setProtectionState({ defaultProtectAll: true });
    const activation = new AbortController();
    const policy = { id: "guard", authorizeRequest: () => ({ allowed: true as const }) };
    const release = registry.registerPolicy("quota", policy, activation.signal);
    activation.abort();
    expect(registry.lockState("host")).toBe("all");
    registry.registerPolicy("quota", policy);
    await release();
    expect(registry.lockState("host")).toBeNull();
  });

  it("retains a valid JSON rejection when a plugin exceeds the stream chunk limit", () => {
    const frames = buildPolicyRejectionFrames({
      allowed: false,
      status: 429,
      message: "x".repeat(140000),
    });
    const chunk = LocalModelStreamFrameSchema.parse(frames[1]);
    expect(frames[0]).toMatchObject({ type: "headers", status: 429 });
    expect(chunk.type).toBe("chunk");
    if (chunk.type === "chunk") {
      expect(JSON.parse(chunk.data)).toMatchObject({
        error: { type: "local_model_policy_denied" },
      });
    }
  });

  it.each([undefined, 200, 399, 401.5, 600, Number.NaN])(
    "normalizes invalid rejection status %s",
    (status) => {
      expect(buildPolicyRejectionFrames({ allowed: false, status, message: "Denied" })).toEqual([
        { type: "headers", status: 403, contentType: "application/json; charset=utf-8" },
        {
          type: "chunk",
          data: JSON.stringify({ error: { type: "local_model_policy_denied", message: "Denied" } }),
        },
        { type: "end" },
      ]);
    },
  );
});
