import { describe, expect, it, vi } from "vitest";
import { LocalModelStreamFrameSchema } from "@omp-desktop/protocol/local-models";
import type { LocalModel, LocalModelInferenceRequest } from "@omp-desktop/protocol/local-models";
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

describe("local model bridge protection", () => {
  it("keeps protection but not live policies across a restart", async () => {
    const storage = memoryStorage();
    const registry = new LocalModelBridgePolicyRegistry(storage);
    const release = registry.registerPolicy({
      id: "guard",
      authorizeRequest: () => ({ allowed: true }),
    });
    registry.setProtectionState({ protectedServerIds: ["host", "host"] });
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
    registry.setProtectionState({ defaultProtectAll: true });
    expect(registry.lockMessage("new-host")).not.toBeNull();
  });

  it.each(["{", "null", '{"defaultProtectAll":false,"protectedServerIds":[1]}'])(
    "requires local recovery of corrupted storage (%s) even after a plugin starts",
    async (raw) => {
      const storage = memoryStorage(raw);
      const registry = new LocalModelBridgePolicyRegistry(storage);
      const authorizeRequest = vi.fn(() => ({ allowed: true as const }));
      registry.registerPolicy({ id: "guard", authorizeRequest });
      expect(() => registry.setProtectionState({ defaultProtectAll: false })).toThrow();
      expect(storage.getItem(storageKey)).toBe(raw);
      expect(await registry.authorizeRequest(input)).toMatchObject({ allowed: false });
      expect(authorizeRequest).not.toHaveBeenCalled();
      registry.unlockHost("host", ["host", "other"]);
      const restarted = new LocalModelBridgePolicyRegistry(storage);
      expect(restarted.lockMessage("host")).toBeNull();
      expect(restarted.lockMessage("other")).not.toBeNull();
    },
  );

  it("keeps the safety lock if recovery cannot be persisted", () => {
    const registry = new LocalModelBridgePolicyRegistry({
      getItem: () => "{",
      setItem: () => {
        throw new Error("disk full");
      },
    });
    expect(() => registry.unlockHost("host", ["host"])).toThrow("disk full");
    expect(registry.lockMessage("host")).not.toBeNull();
    expect(() => registry.setProtectionState({ protectedServerIds: [] })).toThrow();
  });

  it("intersects filters by identity while passing trimmed metadata to later policies", async () => {
    const registry = new LocalModelBridgePolicyRegistry();
    registry.registerPolicy({
      id: "first",
      filterModels: ({ models: subset }) => {
        subset[2]!.maxTokens = 64;
        return subset.slice(1);
      },
    });
    const seen: LocalModel[] = [];
    registry.registerPolicy({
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
    registry.registerPolicy({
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
    registry.registerPolicy({
      id: "invalid",
      filterModels: () => [{ ...models[0]!, maxTokens: 0 }],
    });
    expect(await registry.evaluateCatalog("host", "Host", models)).toEqual({
      models: [],
      error: expect.any(String),
    });
  });

  it.each(["deny", "throw"])("releases earlier reservations on a later %s", async (failure) => {
    const registry = new LocalModelBridgePolicyRegistry();
    const onCancel = vi.fn();
    const rewritten = { ...body, options: { maxTokens: 42 } };
    registry.registerPolicy({
      id: "reserve",
      authorizeRequest: () => ({ allowed: true, request: rewritten, onCancel }),
    });
    const inspect = vi.fn();
    registry.registerPolicy({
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
    registry.setProtectionState({ defaultProtectAll: true });
    const activation = new AbortController();
    const policy = { id: "guard", authorizeRequest: () => ({ allowed: true as const }) };
    const release = registry.registerPolicy(policy, activation.signal);
    activation.abort();
    expect(registry.lockState("host")).toBe("all");
    registry.registerPolicy(policy);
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
