import type {
  PluginCleanup,
  PluginLocalModelBridgeApi,
  PluginLocalModelBridgeDecision,
  PluginLocalModelBridgePolicy,
  PluginLocalModelBridgeProtectionState,
} from "@omp-desktop/plugin";
import {
  LocalModelCatalogSchema,
  LocalModelProtectionSchema,
  LocalModelStreamFrameSchema,
  type LocalModel,
  type LocalModelProtection as Protection,
  type LocalModelProtectionSnapshot,
  type LocalModelStreamFrame,
} from "@omp-desktop/protocol/local-models";
import { getDesktopHost, type DesktopHostBridge } from "@/desktop/host";

const STORAGE_KEY = "omp.localModelBridge.protection.v1";
type ProtectionPatch = Parameters<PluginLocalModelBridgeApi["setProtectionState"]>[0];
type AuthorizeInput = Parameters<NonNullable<PluginLocalModelBridgePolicy["authorizeRequest"]>>[0];
type ChangeListener = (affected: (serverId: string) => boolean) => void;
export type BridgeAdmission = Extract<PluginLocalModelBridgeDecision, { allowed: true }>;
type Denial = Extract<PluginLocalModelBridgeDecision, { allowed: false }>;

const browserStorage: Pick<Storage, "getItem" | "setItem"> = {
  getItem: (key) => (typeof window === "undefined" ? null : window.localStorage.getItem(key)),
  setItem: (key, value) => window.localStorage.setItem(key, value),
};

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
  private readonly desktop: DesktopHostBridge["localModelProtection"];
  private revision = -1;
  readonly ready: Promise<void>;

  constructor(private readonly storage = browserStorage) {
    if (storage === browserStorage && typeof window !== "undefined")
      this.desktop = getDesktopHost()?.localModelProtection;
    if (this.desktop) {
      // Do not expose any models while the authoritative record is still loading.
      this.protection.defaultProtectAll = true;
      this.desktop.onChanged((snapshot) => this.loadProtection(snapshot));
    }
    this.ready = this.refreshProtection().catch((error) => {
      console.error("[LocalModelBridge] Failed to load protection", error);
    });
  }

  // Read the latest value rather than replaying possibly out-of-order storage events.
  async refreshProtection(): Promise<void> {
    if (!this.desktop) return this.loadProtection();
    try {
      this.loadProtection(await this.desktop.read());
    } catch (error) {
      this.applyProtection({ defaultProtectAll: true, protectedServerIds: [] }, true);
      throw error;
    }
  }

  private loadProtection(snapshot?: LocalModelProtectionSnapshot): void {
    if (snapshot) {
      // A broadcast can overtake a pending read or commit reply.
      if (snapshot.revision < this.revision) return;
      this.revision = snapshot.revision;
    }
    let next: Protection;
    try {
      // Until the first desktop commit, retain the existing v1 protection and recovery rules.
      const raw = snapshot?.raw ?? this.storage.getItem(STORAGE_KEY);
      next =
        raw === null
          ? { defaultProtectAll: false, protectedServerIds: [] }
          : LocalModelProtectionSchema.parse(JSON.parse(raw));
    } catch {
      this.applyProtection({ defaultProtectAll: true, protectedServerIds: [] }, true);
      return;
    }
    this.applyProtection(next, false);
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

  private async updateProtection(
    change: () => Protection | Promise<Protection | undefined>,
    signal?: AbortSignal,
  ): Promise<void> {
    const update = async () => {
      if (this.desktop) await this.refreshProtection();
      else this.loadProtection();
      for (;;) {
        signal?.throwIfAborted();
        const expectedRevision = this.revision;
        // Keep synchronous storage patches in one turn. Only an unlock may need the host list.
        const proposal = change();
        const next = proposal instanceof Promise ? await proposal : proposal;
        if (!next) return;
        signal?.throwIfAborted();
        next.protectedServerIds = [...new Set(next.protectedServerIds)];
        if (!this.desktop) {
          this.storage.setItem(STORAGE_KEY, JSON.stringify(next));
          this.applyProtection(next, false);
          return;
        }
        const result = await this.desktop.write({ expectedRevision, protection: next });
        this.loadProtection(result.snapshot);
        if (result.committed) return;
        // Another window committed first. Recompute the patch or unlock on its snapshot.
      }
    };
    if (this.desktop || this.storage !== browserStorage || typeof window === "undefined")
      return update();
    if (!navigator.locks) throw new Error("Secure browser storage locking is unavailable");
    return navigator.locks.request(STORAGE_KEY, update);
  }

  async setProtectionState(
    input: ProtectionPatch,
    signal?: AbortSignal,
  ): Promise<PluginLocalModelBridgeProtectionState> {
    await this.updateProtection(() => {
      if (this.corruptedFailClosed) throw new Error(CORRUPTED);
      return LocalModelProtectionSchema.parse({ ...this.protection, ...input });
    }, signal);
    return this.getProtectionState();
  }

  // Only the local settings surface may recover an unreadable protection record.
  unlockHost(serverId: string, readKnownHosts: () => Promise<readonly string[]>): Promise<void> {
    return this.updateProtection(async () => {
      if (!this.lockMessage(serverId)) return;
      const ids = new Set(this.protection.protectedServerIds);
      if (this.protection.defaultProtectAll) {
        for (const id of await readKnownHosts()) ids.add(id);
        if (!this.lockMessage(serverId)) return;
      }
      ids.delete(serverId);
      return { defaultProtectAll: false, protectedServerIds: [...ids] };
    });
  }

  private applyProtection(next: Protection, corrupted: boolean): void {
    const previous = this.protection;
    const corruptionChanged = this.corruptedFailClosed !== corrupted;
    if (
      !corruptionChanged &&
      previous.defaultProtectAll === next.defaultProtectAll &&
      previous.protectedServerIds.length === next.protectedServerIds.length &&
      next.protectedServerIds.every((id, i) => previous.protectedServerIds[i] === id)
    )
      return;
    this.protection = next;
    this.corruptedFailClosed = corrupted;
    this.changed(
      (id) =>
        corruptionChanged ||
        (previous.defaultProtectAll || previous.protectedServerIds.includes(id)) !==
          this.isProtected(id),
    );
  }

  registerPolicy(
    installationId: string,
    policy: PluginLocalModelBridgePolicy,
    signal?: AbortSignal,
  ): PluginCleanup {
    signal?.throwIfAborted();
    const policyId = policy.id.trim();
    const id = `${installationId}/${policyId}`;
    if (!policyId || this.policies.has(id))
      throw new Error(`Invalid or duplicate bridge policy: ${id}`);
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
    signal?: AbortSignal,
  ): Promise<PluginLocalModelBridgeDecision> {
    const lock = this.lockMessage(input.serverId);
    if (lock) return { allowed: false, message: lock };
    if (signal?.aborted) return { allowed: false, message: POLICY_FAILURE };
    const admissions: BridgeAdmission[] = [];
    let released = false;
    const onCancel: NonNullable<BridgeAdmission["onCancel"]> = (
      reason,
      info = { dispatched: false },
    ) => {
      if (released) return;
      released = true;
      for (const admission of admissions) notify(() => admission.onCancel?.(reason, info));
      admissions.length = 0;
    };
    const abort = () => onCancel(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      let body = input.body;
      for (const policy of this.policies.values()) {
        if (!policy.authorizeRequest) continue;
        const decision = await policy.authorizeRequest({
          ...input,
          body,
          advertisedModels: structuredClone(input.advertisedModels),
        });
        if (signal?.aborted) {
          // Earlier reservations were released by the abort listener while this policy waited.
          if (decision.allowed === true) {
            notify(() => decision.onCancel?.(signal.reason, { dispatched: false }));
          }
          return { allowed: false, message: POLICY_FAILURE };
        }
        if (decision.allowed !== true) {
          onCancel("request_error");
          return decision.allowed === false && typeof decision.message === "string"
            ? decision
            : { allowed: false, message: POLICY_FAILURE };
        }
        admissions.push(decision);
        body = decision.request ?? body;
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
      onCancel("request_error");
      return { allowed: false, message: POLICY_FAILURE };
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }
}

export const localModelBridgePolicies = new LocalModelBridgePolicyRegistry();

if (
  typeof window !== "undefined" &&
  window.addEventListener &&
  !getDesktopHost()?.localModelProtection
) {
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY || event.key === null)
      void localModelBridgePolicies.refreshProtection();
  });
}
