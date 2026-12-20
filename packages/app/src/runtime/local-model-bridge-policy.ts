import { z } from "zod";
import type {
  PluginCleanup,
  PluginLocalModelBridgeApi,
  PluginLocalModelBridgeCancelReason,
  PluginLocalModelBridgeDecision,
  PluginLocalModelBridgePolicy,
  PluginLocalModelBridgeProtectionState,
} from "@omp-desktop/plugin";
import {
  LocalModelCatalogSchema,
  LocalModelStreamFrameSchema,
  type LocalModel,
  type LocalModelStreamFrame,
} from "@omp-desktop/protocol/local-models";

const STORAGE_KEY = "omp.localModelBridge.protection.v1";
const protectionSchema = z.strictObject({
  defaultProtectAll: z.boolean(),
  protectedServerIds: z.array(z.string().trim().min(1)),
});
type Protection = z.infer<typeof protectionSchema>;
type ProtectionPatch = Parameters<PluginLocalModelBridgeApi["setProtectionState"]>[0];
type AuthorizeInput = Parameters<NonNullable<PluginLocalModelBridgePolicy["authorizeRequest"]>>[0];
type ChangeListener = (affected: (serverId: string) => boolean) => void;
export type BridgeAdmission = Extract<PluginLocalModelBridgeDecision, { allowed: true }>;
type Denial = Extract<PluginLocalModelBridgeDecision, { allowed: false }>;

const LOCKED =
  "本机模型受控锁定：保护策略未运行。请重新启用策略插件，或在本机主机设置中解除受控锁定。";
const CORRUPTED = "本机模型保护配置损坏，已安全锁定。请在本机主机设置中解除受控锁定。";
const POLICY_FAILURE = "本机模型策略执行失败，已拒绝访问。";

export function buildPolicyRejectionFrames(denial: Denial): LocalModelStreamFrame[] {
  const status = denial.status ?? 403;
  const type =
    (typeof denial.errorType === "string" && denial.errorType) || "local_model_policy_denied";
  const message = (typeof denial.message === "string" && denial.message) || POLICY_FAILURE;
  const chunk = LocalModelStreamFrameSchema.safeParse({
    type: "chunk",
    data: JSON.stringify({ error: { type, message } }),
  });
  return [
    {
      type: "headers",
      status: Number.isInteger(status) && status >= 400 && status <= 599 ? status : 403,
      contentType: "application/json; charset=utf-8",
    },
    // Exceeding the protocol's chunk limit would turn a denial into HTTP 410.
    chunk.success
      ? chunk.data
      : {
          type: "chunk",
          data: JSON.stringify({
            error: { type: "local_model_policy_denied", message: POLICY_FAILURE },
          }),
        },
    { type: "end" },
  ];
}

// A broken plugin callback must not prevent the remaining reservations from settling.
function notify(callback: () => void): void {
  try {
    callback();
  } catch (error) {
    console.error("[LocalModelBridge] Policy callback failed", error);
  }
}

function modelId(model: LocalModel): string {
  return `${model.provider}/${model.id}`;
}

export class LocalModelBridgePolicyRegistry {
  private readonly policies = new Map<string, PluginLocalModelBridgePolicy>();
  private readonly listeners = new Set<ChangeListener>();
  private protection: Protection = { defaultProtectAll: false, protectedServerIds: [] };
  private corruptedFailClosed = false;

  constructor(
    private readonly storage: Pick<Storage, "getItem" | "setItem"> = {
      getItem: (key) =>
        typeof window === "undefined" && !globalThis.localStorage
          ? null
          : globalThis.localStorage.getItem(key),
      setItem: (key, value) => globalThis.localStorage.setItem(key, value),
    },
  ) {
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (raw !== null) this.protection = protectionSchema.parse(JSON.parse(raw));
    } catch {
      this.protection.defaultProtectAll = true;
      this.corruptedFailClosed = true;
    }
  }

  subscribe = (listener: ChangeListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private changed(affected: (serverId: string) => boolean = () => true): void {
    for (const listener of this.listeners) notify(() => listener(affected));
  }

  getProtectionState(): PluginLocalModelBridgeProtectionState {
    return {
      defaultProtectAll: this.protection.defaultProtectAll,
      protectedServerIds: [...this.protection.protectedServerIds],
      activePolicyIds: [...this.policies.keys()],
    };
  }

  isProtected(serverId: string): boolean {
    return (
      this.protection.defaultProtectAll || this.protection.protectedServerIds.includes(serverId)
    );
  }

  get hasPolicies(): boolean {
    return this.policies.size !== 0;
  }

  lockState(serverId: string): "corrupted" | "all" | "host" | null {
    if (this.corruptedFailClosed) return "corrupted";
    if (this.policies.size || !this.isProtected(serverId)) return null;
    return this.protection.defaultProtectAll ? "all" : "host";
  }

  lockMessage(serverId: string): string | null {
    const lock = this.lockState(serverId);
    if (lock === "corrupted") return CORRUPTED;
    return lock ? LOCKED : null;
  }

  setProtectionState(input: ProtectionPatch): PluginLocalModelBridgeProtectionState {
    if (this.corruptedFailClosed) throw new Error(CORRUPTED);
    this.persist(protectionSchema.parse({ ...this.protection, ...input }));
    return this.getProtectionState();
  }

  // Only the local settings surface may recover an unreadable protection record.
  unlockHost(serverId: string, knownHosts: readonly string[]): void {
    if (!this.lockMessage(serverId)) return;
    const ids = new Set(this.protection.protectedServerIds);
    if (this.protection.defaultProtectAll) {
      for (const id of knownHosts) ids.add(id);
    }
    ids.delete(serverId);
    this.persist({ defaultProtectAll: false, protectedServerIds: [...ids] });
  }

  private persist(next: Protection): void {
    next.protectedServerIds = [...new Set(next.protectedServerIds)];
    const previous = this.protection;
    const corrupted = this.corruptedFailClosed;
    if (
      !corrupted &&
      previous.defaultProtectAll === next.defaultProtectAll &&
      previous.protectedServerIds.length === next.protectedServerIds.length &&
      next.protectedServerIds.every((id, i) => previous.protectedServerIds[i] === id)
    )
      return;
    this.storage.setItem(STORAGE_KEY, JSON.stringify(next));
    this.protection = next;
    this.corruptedFailClosed = false;
    this.changed(
      (id) =>
        corrupted ||
        (previous.defaultProtectAll || previous.protectedServerIds.includes(id)) !==
          this.isProtected(id),
    );
  }

  registerPolicy(policy: PluginLocalModelBridgePolicy, signal?: AbortSignal): PluginCleanup {
    signal?.throwIfAborted();
    const id = policy.id.trim();
    if (!id || this.policies.has(id)) throw new Error(`Invalid or duplicate bridge policy: ${id}`);
    let revoked = false;
    const revoke = () => {
      if (revoked) return;
      revoked = true;
      this.policies.delete(id);
      this.changed();
    };
    const unsubscribe = policy.subscribe?.(() => {
      if (!revoked && this.policies.get(id) === policy) this.changed();
    });
    if (signal?.aborted) {
      void unsubscribe?.();
      signal.throwIfAborted();
    }
    this.policies.set(id, policy);
    // Activation cleanup can await other resources. Stop granting access at abort, not later.
    signal?.addEventListener("abort", revoke, { once: true });
    this.changed();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      signal?.removeEventListener("abort", revoke);
      revoke();
      return unsubscribe?.();
    };
  }

  async evaluateCatalog(serverId: string, hostLabel: string, models: LocalModel[]) {
    const lock = this.lockMessage(serverId);
    if (lock) return { models: [], error: lock };
    try {
      for (const policy of this.policies.values()) {
        if (!policy.filterModels) continue;
        const filtered = await policy.filterModels({
          serverId,
          hostLabel,
          models: structuredClone(models),
        });
        const currentById = new Map(models.map((model) => [modelId(model), model]));
        models = [];
        for (const item of LocalModelCatalogSchema.parse(filtered)) {
          const key = modelId(item);
          const orig = currentById.get(key);
          if (!orig) continue;
          currentById.delete(key);
          models.push({ ...item, provider: orig.provider, id: orig.id, api: orig.api });
        }
      }
      return { models, error: null };
    } catch {
      return { models: [], error: POLICY_FAILURE };
    }
  }

  async authorizeRequest(
    input: AuthorizeInput,
    cancelled?: () => PluginLocalModelBridgeCancelReason | undefined,
  ): Promise<PluginLocalModelBridgeDecision> {
    const lock = this.lockMessage(input.serverId);
    if (lock) return { allowed: false, message: lock };
    const admissions: BridgeAdmission[] = [];
    let released = false;
    const onCancel: NonNullable<BridgeAdmission["onCancel"]> = (
      reason,
      info = { dispatched: false },
    ) => {
      if (released) return;
      released = true;
      for (const admission of admissions) notify(() => admission.onCancel?.(reason, info));
    };
    try {
      let body = input.body;
      for (const policy of this.policies.values()) {
        if (!policy.authorizeRequest) continue;
        const decision = await policy.authorizeRequest({ ...input, body });
        if (decision.allowed !== true) {
          onCancel(cancelled?.() ?? "request_error");
          return decision.allowed === false && typeof decision.message === "string"
            ? decision
            : { allowed: false, message: POLICY_FAILURE };
        }
        admissions.push(decision);
        body = decision.request ?? body;
        if (cancelled?.()) break;
      }
      return {
        allowed: true,
        request: body,
        onFrame(frame) {
          for (const admission of admissions) notify(() => admission.onFrame?.(frame));
        },
        onCancel,
      };
    } catch {
      onCancel(cancelled?.() ?? "request_error");
      return { allowed: false, message: POLICY_FAILURE };
    }
  }
}

export const localModelBridgePolicies = new LocalModelBridgePolicyRegistry();
