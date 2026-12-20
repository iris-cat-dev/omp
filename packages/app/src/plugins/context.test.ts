import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCAL_MODEL_BRIDGE_POLICY_CAPABILITY, type PluginInstallation } from "@omp-desktop/plugin";
import { createActivationScope, type PluginActivationScope } from "@omp-desktop/plugin/host";
import { localModelBridgePolicies } from "@/runtime/local-model-bridge-policy";
import { setupPluginClient } from "./context";

vi.mock("@/runtime/host-runtime", () => ({ getHostRuntimeStore: vi.fn() }));

const scopes: PluginActivationScope[] = [];
const unavailable = (): never => {
  throw new Error("Unexpected host API access");
};

async function activate(
  installation: Partial<PluginInstallation> = {},
  activationSource: PluginInstallation["owner"] = "desktop",
  mode: "active" | "manage" = "active",
) {
  const scope = createActivationScope(1);
  scopes.push(scope);
  const instance = await setupPluginClient({
    activationSource,
    hostId: "desktop",
    installation: {
      id: "guard",
      packageId: "guard",
      owner: "desktop",
      version: "1.0.0",
      generation: 1,
      enabled: true,
      declaredCapabilities: [LOCAL_MODEL_BRIDGE_POLICY_CAPABILITY],
      grantedCapabilities: [LOCAL_MODEL_BRIDGE_POLICY_CAPABILITY],
      ...installation,
    },
    mode,
    format: "package",
    scope,
    services: {
      getOmp: unavailable,
      storage: { get: unavailable, patch: unavailable },
      secrets: { configured: unavailable, set: unavailable, delete: unavailable },
      native: { invoke: unavailable, subscribe: unavailable },
      invoke: unavailable,
    },
    setup() {},
  });
  if (!instance) throw new Error("Activation was cancelled");
  return instance;
}

afterEach(async () => {
  await Promise.all(scopes.splice(0).map((scope) => scope.dispose()));
});

describe("plugin client local model bridge", () => {
  it("rejects forged ownership and never gives a daemon named desktop the bridge", async () => {
    await expect(activate({}, "daemon")).rejects.toThrow("activation source");
    const daemon = await activate({ owner: "daemon" }, "daemon");
    expect(daemon.context.localModelBridge).toBeUndefined();
  });

  it("requires an enabled installation in active mode", async () => {
    const disabled = await activate({ enabled: false });
    const managing = await activate({}, "desktop", "manage");
    for (const { context } of [disabled, managing]) {
      expect(() => context.localModelBridge!.registerPolicy({ id: "guard" })).toThrow(
        "requires an active Desktop plugin",
      );
    }
  });

  it.each(["declaredCapabilities", "grantedCapabilities"])("requires %s", async (field) => {
    const { context } = await activate({ [field]: [] });
    expect(() => context.localModelBridge!.registerPolicy({ id: "guard" })).toThrow(
      LOCAL_MODEL_BRIDGE_POLICY_CAPABILITY,
    );
  });

  it("isolates same-name policies by installation and revokes only the retired client", async () => {
    const first = await activate({ id: "first" });
    const second = await activate({ id: "second" });
    const a = first.context.localModelBridge!;
    const b = second.context.localModelBridge!;
    a.registerPolicy({ id: "guard" });
    b.registerPolicy({ id: "guard" });
    expect(() => a.registerPolicy({ id: "guard" })).toThrow(/duplicate/i);
    expect(b.getProtectionState().activePolicyIds).toEqual(["first/guard", "second/guard"]);
    await first.scope.dispose();
    expect(() => a.getProtectionState()).toThrow("generation is no longer active");
    expect(b.getProtectionState().activePolicyIds).toEqual(["second/guard"]);
    await second.scope.dispose();
    expect(localModelBridgePolicies.getProtectionState().activePolicyIds).toEqual([]);
  });

  it("does not persist a queued protection change after the client is revoked", async () => {
    const { scope, context } = await activate();
    const key = "omp.localModelBridge.protection.v1";
    const gate = Promise.withResolvers<void>();
    vi.stubGlobal("window", { localStorage });
    vi.stubGlobal("navigator", {
      locks: {
        request: async (_name: string, update: () => Promise<unknown>) => {
          await gate.promise;
          return update();
        },
      },
    });
    try {
      const pending = context.localModelBridge!.setProtectionState({ defaultProtectAll: true });
      await scope.dispose();
      gate.resolve();
      await expect(pending).rejects.toBeDefined();
      expect(localStorage.getItem(key)).toBeNull();
      expect(localModelBridgePolicies.isProtected("host")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
