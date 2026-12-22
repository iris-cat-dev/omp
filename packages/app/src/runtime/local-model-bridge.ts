import deepEqual from "fast-deep-equal";
import type { DaemonClient, DaemonEvent } from "@omp-desktop/client/internal/daemon-client";
import type {
  PluginLocalModelBridgeCancelReason,
  PluginLocalModelBridgeDecision,
} from "@omp-desktop/plugin";
import {
  LOCAL_MODEL_OWNER_CONFLICT,
  LocalModelInferenceRequestSchema,
  type LocalModel,
  type LocalModelStreamFrame,
} from "@omp-desktop/protocol/local-models";
import type { ProvidersSnapshotUpdateMessage } from "@omp-desktop/protocol/messages";
import {
  buildPolicyRejectionFrames,
  localModelBridgePolicies,
  type BridgeAdmission,
  type LocalModelBridgePolicyRegistry,
} from "./local-model-bridge-policy";
import { LocalModelStream } from "./local-model-stream";
import type { HostProfile } from "@/types/host-connection";

type SnapshotModel = NonNullable<
  ProvidersSnapshotUpdateMessage["payload"]["entries"][number]["models"]
>[number];

export type LocalModelBridgeClient = Pick<
  DaemonClient,
  | "subscribe"
  | "openLocalModelSource"
  | "closeLocalModelSource"
  | "requestLocalModel"
  | "cancelLocalModel"
  | "attachLocalModels"
  | "detachLocalModels"
  | "sendLocalModelFrame"
>;

export interface ModelBridgeConnection {
  client: LocalModelBridgeClient;
  generation: string;
  supportsLocalModels?: boolean;
}

export interface LocalModelBridgeStatus {
  profile: Pick<HostProfile, "serverId" | "modelSource"> & { label?: string };
  status: "remote" | "connecting" | "ready" | "error";
  error: string | null;
  modelCount: number;
}

interface Binding {
  connection: ModelBridgeConnection;
  source: ModelBridgeConnection | null;
  active: boolean;
  ready: boolean;
  revision: number;
  attachRetry?: ReturnType<typeof setTimeout>;
  attachFailures: number;
  advertisedModels: LocalModel[];
  advertisedIds: Set<string>;
  policyError: string | null;
  authorizing: Map<string, AbortController>;
  unsubscribe: () => void;
  pending: Map<string, string>;
}

const SOURCE_UNAVAILABLE =
  "Local model source is disconnected. Keep OMP Desktop and its local daemon running. No remote model fallback is used.";
const POLICY_CHANGED = "本机模型策略已更新，请重新发起请求。";

/** One renderer-owned source session; requests never enter a global host broadcast. */
export class LocalModelBridgeController {
  private profiles = new Map<string, LocalModelBridgeStatus["profile"]>();
  private statuses = new Map<string, LocalModelBridgeStatus>();
  private listeners = new Set<() => void>();
  private bindings = new Map<string, Binding>();
  private queues = new Map<string, Promise<void>>();
  private detaching = new Set<string>();
  private remoteSelections = new Map<string, ModelBridgeConnection>();
  private sourceCatalog: Promise<{ models: LocalModel[] }> | null = null;
  private availableSource: ModelBridgeConnection | null = null;
  private catalogReaders = 0;
  private closingSource = Promise.resolve();
  private source: ModelBridgeConnection | null = null;
  private sourceUnsubscribe: (() => void) | null = null;
  private requests = new Map<
    string,
    {
      binding: Binding;
      requestId: string;
      decision: BridgeAdmission;
      started: boolean;
      stream?: LocalModelStream;
    }
  >();
  private requestSequence = 0;
  private readonly namespace = crypto.randomUUID();

  constructor(
    private readonly policies: LocalModelBridgePolicyRegistry = localModelBridgePolicies,
  ) {}

  async getLocalCatalog(): Promise<LocalModel[]> {
    if (!this.availableSource) throw new Error(SOURCE_UNAVAILABLE);
    this.catalogReaders++;
    try {
      this.updateSource(this.availableSource);
      const catalog = this.sourceCatalog;
      if (!catalog) throw new Error(SOURCE_UNAVAILABLE);
      const { models } = await catalog;
      if (catalog !== this.sourceCatalog) throw new Error(SOURCE_UNAVAILABLE);
      return structuredClone(models);
    } finally {
      this.catalogReaders--;
      this.closeUnusedSource();
    }
  }

  /** Compare fields common to the initial provider snapshot and the gateway's raw catalog. */
  async matchesSourceCatalog(models: readonly SnapshotModel[]): Promise<boolean> {
    const catalog = this.sourceCatalog;
    if (!catalog) return false;
    const snapshot = await catalog.catch(() => null);
    if (!snapshot || catalog !== this.sourceCatalog) return false;
    if (snapshot.models.length !== models.length) return false;
    const byId = new Map(snapshot.models.map((model) => [`${model.provider}/${model.id}`, model]));
    return models.every((model) => {
      const raw = byId.get(model.id);
      if (!raw) return false;
      // Provider snapshots omit unpriced rows and price placeholders.
      const priced = raw.cost && raw.cost.input > 0 && raw.cost.output > 0;
      return (
        model.label === (raw.name ?? raw.id) &&
        model.contextWindowMaxTokens === raw.contextWindow &&
        Boolean(model.metadata?.supportsImages) === (raw.input?.includes("image") === true) &&
        Boolean(model.thinkingOptions?.length) === Boolean(raw.reasoning) &&
        deepEqual(model.metadata?.serviceTiers, raw.serviceTiers) &&
        (model.pricing
          ? model.pricing.input === raw.cost?.input && model.pricing.output === raw.cost?.output
          : !priced)
      );
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getStatus(serverId: string): LocalModelBridgeStatus | null {
    return this.statuses.get(serverId) ?? null;
  }

  setProfile(serverId: string, profile: LocalModelBridgeStatus["profile"] | null): void {
    const previous = this.profiles.get(serverId);
    if (!profile) {
      this.profiles.delete(serverId);
      return;
    }
    this.profiles.set(serverId, profile);
    const binding = this.bindings.get(serverId);
    if (
      binding &&
      this.policies.hasPolicies &&
      profile.modelSource === "local" &&
      previous?.label !== profile.label
    ) {
      this.refreshCatalog(serverId, binding);
    }
  }

  reconcile(
    source: ModelBridgeConnection | null,
    connections: ReadonlyMap<string, ModelBridgeConnection>,
  ): void {
    const wanted = new Map(
      [...connections].filter(([serverId]) => {
        const profile = this.profiles.get(serverId);
        return profile?.modelSource === "local";
      }),
    );
    this.availableSource = source;
    if (!this.sameConnection(this.source, source)) this.updateSource(null);

    for (const [serverId, binding] of this.bindings) {
      const hostRetained = this.sameConnection(binding.connection, wanted.get(serverId));
      const nextSource = this.policies.lockMessage(serverId) ? null : source;
      if (hostRetained && this.sameConnection(binding.source, nextSource)) continue;
      binding.active = false;
      binding.unsubscribe();
      this.cancelPending(binding, hostRetained ? "source_disconnect" : "host_disconnect");
      this.bindings.delete(serverId);
    }

    for (const [serverId, profile] of this.profiles) {
      if (profile.modelSource !== "local") {
        const connection = connections.get(serverId);
        if (
          profile.modelSource === "remote" &&
          connection &&
          !this.sameConnection(this.remoteSelections.get(serverId), connection)
        ) {
          this.remoteSelections.set(serverId, connection);
          this.detaching.add(serverId);
          this.publish(serverId, { profile, status: "connecting", error: null, modelCount: 0 });
          this.enqueue(serverId, async () => {
            if (connection.supportsLocalModels !== false) {
              // A reconnected session must acquire ownership before clearing retained local mode.
              await connection.client.attachLocalModels([]);
              await connection.client.detachLocalModels();
            }
            this.detaching.delete(serverId);
            if (this.profiles.get(serverId)?.modelSource === "remote") {
              this.publish(serverId, {
                profile: this.profiles.get(serverId) ?? profile,
                status: "remote",
                error: null,
                modelCount: 0,
              });
            }
          });
        }
        if (!this.detaching.has(serverId)) {
          this.publish(serverId, { profile, status: "remote", error: null, modelCount: 0 });
        } else if (this.statuses.get(serverId)?.status !== "error") {
          this.publish(serverId, { profile, status: "connecting", error: null, modelCount: 0 });
        }
        continue;
      }
      this.remoteSelections.delete(serverId);
      const connection = wanted.get(serverId);
      if (!connection) {
        this.publish(serverId, {
          profile,
          status: "error",
          error:
            "Remote host is disconnected. Local models are unavailable; no remote fallback is used.",
          modelCount: 0,
        });
        continue;
      }
      if (this.bindings.has(serverId)) continue;
      const binding: Binding = {
        connection,
        source: null,
        active: true,
        ready: false,
        revision: 0,
        attachFailures: 0,
        advertisedModels: [],
        advertisedIds: new Set(),
        policyError: null,
        authorizing: new Map(),
        unsubscribe: () => undefined,
        pending: new Map(),
      };
      this.bindings.set(serverId, binding);
      // Subscribe before attaching: the daemon may issue inference immediately after attach.
      const unsubscribe = connection.client.subscribe((event) =>
        this.handleRemoteEvent(serverId, binding, event),
      );
      const offPolicies = this.policies.subscribe((affected) => {
        if (binding.active && affected(serverId)) this.refreshCatalog(serverId, binding);
      });
      binding.unsubscribe = () => {
        clearTimeout(binding.attachRetry);
        unsubscribe();
        offPolicies();
      };
      this.refreshCatalog(serverId, binding);
    }
    this.closeUnusedSource();
    for (const serverId of this.statuses.keys()) {
      if (!this.profiles.has(serverId)) {
        this.statuses.delete(serverId);
        this.remoteSelections.delete(serverId);
        this.detaching.delete(serverId);
        this.emit();
      }
    }
  }

  private refreshCatalog(serverId: string, binding: Binding): void {
    const profile = this.profiles.get(serverId);
    if (!profile) return;
    const lock = this.policies.lockMessage(serverId);
    if (lock && binding.policyError === lock) return;
    clearTimeout(binding.attachRetry);
    const revision = ++binding.revision;
    const current = () => binding.active && binding.revision === revision;
    binding.policyError = lock ?? (revision > 1 && this.availableSource ? POLICY_CHANGED : null);
    this.cancelPending(binding, "policy_replaced");
    this.publish(serverId, { profile, status: "connecting", error: null, modelCount: 0 });
    if (!current()) return;
    const fail = (error: unknown) => {
      if (!current()) return;
      this.cancelPending(binding, "request_error");
      this.publish(serverId, {
        profile,
        status: "error",
        error: error instanceof Error ? error.message : String(error),
        modelCount: 0,
      });
    };
    const attach = (models: LocalModel[], error: string | null, policyError = error) => {
      if (!current()) return;
      this.enqueue(serverId, async () => {
        if (!current()) return;
        binding.policyError = policyError;
        binding.advertisedModels = models;
        binding.advertisedIds = new Set(models.map((model) => `${model.provider}/${model.id}`));
        // Requests can arrive during attach, before the daemon acknowledges it.
        binding.ready = !error;
        try {
          await binding.connection.client.attachLocalModels(models);
          if (!current()) return;
          binding.attachFailures = 0;
          this.publish(serverId, {
            profile: this.profiles.get(serverId) ?? profile,
            status: error ? "error" : "ready",
            error,
            modelCount: models.length,
          });
        } catch (cause) {
          fail(cause);
          // A reconnected client may race its previous physical socket's lease.
          // Only retry the rejected attach, never an inference or a policy denial.
          if (
            current() &&
            !error &&
            models.length &&
            binding.source &&
            cause instanceof Error &&
            "requestType" in cause &&
            cause.requestType === "local_model.attach" &&
            "code" in cause &&
            cause.code === LOCAL_MODEL_OWNER_CONFLICT
          ) {
            const delay = [3000, 9000, 20000][binding.attachFailures++] ?? 30000;
            binding.attachRetry = setTimeout(() => {
              if (current() && !this.policies.lockMessage(serverId))
                this.refreshCatalog(serverId, binding);
            }, delay);
          }
        }
      });
    };
    // Clearing the remote catalog must not wait for the source or a stale policy filter.
    if (lock) {
      if (binding.source) {
        binding.source = null;
        this.closeUnusedSource();
      }
      attach([], lock);
      return;
    }
    this.updateSource(this.availableSource);
    binding.source = this.source;
    const catalog = this.sourceCatalog;
    if (!catalog) return fail(SOURCE_UNAVAILABLE);
    void catalog
      .then(async ({ models: raw }) => {
        if (!current()) return undefined;
        if (!raw.length) {
          return attach(
            [],
            "No local models are configured. Open local model settings before continuing.",
            null,
          );
        }
        const { models, error } = await this.policies.evaluateCatalog(
          serverId,
          profile.label ?? serverId,
          raw,
        );
        return attach(models, error);
      })
      .catch(fail);
  }

  private closeUnusedSource(): void {
    if (!this.source || this.catalogReaders) return;
    for (const binding of this.bindings.values()) {
      if (binding.source) return;
    }
    this.updateSource(null);
  }

  private updateSource(nextSource: ModelBridgeConnection | null): void {
    if (this.sameConnection(this.source, nextSource)) return;
    const previousSource = this.source;
    if (previousSource && this.sourceUnsubscribe) {
      this.sourceUnsubscribe();
      this.sourceUnsubscribe = null;
      this.closingSource = previousSource.client.closeLocalModelSource().catch(() => undefined);
    }
    this.sourceCatalog = null;
    this.source = nextSource;
    if (!nextSource) return;
    const catalog: Promise<{ models: LocalModel[] }> = this.closingSource.then(() => {
      if (this.sourceCatalog !== catalog) throw new Error(SOURCE_UNAVAILABLE);
      this.sourceUnsubscribe = nextSource.client.subscribe((event) => {
        if (event.type !== "local_model_frame" || this.source !== nextSource) return;
        const request = this.requests.get(event.requestId);
        if (!request?.binding.active || request.binding.source !== nextSource) return;
        request.started = true;
        if (event.frame.type === "end" || event.frame.type === "error") {
          this.requests.delete(event.requestId);
          request.binding.pending.delete(request.requestId);
        }
        if (
          event.frame.type === "headers" &&
          /^text\/event-stream\b/i.test(event.frame.contentType)
        ) {
          request.stream = new LocalModelStream((frame) =>
            this.sendFrame(request.binding, request.requestId, frame),
          );
        }
        if (request.stream) request.stream.push(event.frame);
        else this.sendFrame(request.binding, request.requestId, event.frame);
        request.decision.onFrame?.(event.frame);
        if (event.frame.type === "error") {
          request.decision.onCancel?.("request_error", { dispatched: true });
        }
      });
      return nextSource.client.openLocalModelSource();
    });
    this.sourceCatalog = catalog;
  }

  private sameConnection(
    left: ModelBridgeConnection | null | undefined,
    right: ModelBridgeConnection | null | undefined,
  ): boolean {
    return left?.client === right?.client && left?.generation === right?.generation;
  }

  private handleRemoteEvent(serverId: string, binding: Binding, event: DaemonEvent): void {
    if (!binding.active) return;
    if (event.type === "local_model_cancel") {
      this.cancelRequest(binding, event.requestId, "remote_cancel");
    } else if (event.type === "local_model_request") {
      if (binding.authorizing.has(event.requestId) || binding.pending.has(event.requestId)) return;
      void this.authorizeAndForward(serverId, binding, event);
    }
  }

  private async authorizeAndForward(
    serverId: string,
    binding: Binding,
    event: Extract<DaemonEvent, { type: "local_model_request" }>,
  ): Promise<void> {
    const { requestId } = event;
    const denied = this.policies.lockMessage(serverId) ?? binding.policyError;
    if (denied) {
      this.reject(binding, requestId, { allowed: false, message: denied });
      return;
    }
    if (!binding.source || !binding.ready) {
      this.sendFrame(binding, requestId, {
        type: "error",
        message: this.statuses.get(serverId)?.error ?? SOURCE_UNAVAILABLE,
      });
      return;
    }
    let decision: PluginLocalModelBridgeDecision = { allowed: true };
    if (this.policies.hasPolicies) {
      const authorization = new AbortController();
      binding.authorizing.set(requestId, authorization);
      decision = await this.policies.authorizeRequest(
        {
          serverId,
          hostLabel: this.profiles.get(serverId)?.label ?? serverId,
          requestId,
          body: event.body,
          advertisedModels: binding.advertisedModels,
        },
        authorization.signal,
      );
      if (binding.authorizing.get(requestId) !== authorization) {
        // Cancellation may have arrived after approval, before this continuation ran.
        if (decision.allowed) {
          decision.onCancel?.(authorization.signal.reason, { dispatched: false });
        }
        return;
      }
      binding.authorizing.delete(requestId);
      if (!decision.allowed) {
        this.reject(binding, requestId, decision);
        return;
      }
    }
    this.forwardRequest(binding, binding.source.client, event, decision);
  }

  private forwardRequest(
    binding: Binding,
    client: LocalModelBridgeClient,
    event: Extract<DaemonEvent, { type: "local_model_request" }>,
    decision: BridgeAdmission,
  ): void {
    const { requestId } = event;
    let body;
    try {
      body = LocalModelInferenceRequestSchema.parse(decision.request ?? event.body);
    } catch {
      decision.onCancel?.("request_error", { dispatched: false });
      this.reject(binding, requestId, { allowed: false, message: "本机模型策略返回的请求无效。" });
      return;
    }
    if (!binding.advertisedIds.has(body.modelId)) {
      decision.onCancel?.("request_error", { dispatched: false });
      this.reject(binding, requestId, {
        allowed: false,
        message: "该模型不在本机允许的模型目录中。",
      });
      return;
    }
    const localId = `${this.namespace}:${++this.requestSequence}`;
    binding.pending.set(requestId, localId);
    this.requests.set(localId, { binding, requestId, decision, started: false });
    try {
      client.requestLocalModel(localId, body);
    } catch (error) {
      if (!this.requests.delete(localId)) return;
      binding.pending.delete(requestId);
      decision.onCancel?.("request_error", { dispatched: false });
      this.sendFrame(binding, requestId, {
        type: "error",
        message: error instanceof Error ? error.message : SOURCE_UNAVAILABLE,
      });
    }
  }

  private reject(
    binding: Binding,
    requestId: string,
    denial: Extract<PluginLocalModelBridgeDecision, { allowed: false }>,
  ): void {
    for (const frame of buildPolicyRejectionFrames(denial)) {
      this.sendFrame(binding, requestId, frame);
    }
  }

  private sendFrame(binding: Binding, requestId: string, frame: LocalModelStreamFrame): void {
    try {
      binding.connection.client.sendLocalModelFrame(requestId, frame);
    } catch {
      /* A disconnected remote session already cancels its requests. */
    }
  }

  private cancelRequest(
    binding: Binding,
    requestId: string,
    reason: PluginLocalModelBridgeCancelReason,
  ): void {
    const authorization = binding.authorizing.get(requestId);
    if (authorization) {
      binding.authorizing.delete(requestId);
      authorization.abort(reason);
    } else {
      const localId = binding.pending.get(requestId);
      if (!localId) return;
      const request = this.requests.get(localId);
      binding.pending.delete(requestId);
      this.requests.delete(localId);
      request?.stream?.cancel();
      try {
        binding.source?.client.cancelLocalModel(localId);
      } catch {
        /* Source session closed. */
      }
      request?.decision.onCancel?.(reason, { dispatched: true });
      if (reason === "policy_replaced" && request?.started) {
        // Headers are already committed. A second status line would invalidate the stream.
        this.sendFrame(binding, requestId, { type: "end" });
        return;
      }
    }
    if (reason === "policy_replaced") {
      this.reject(binding, requestId, {
        allowed: false,
        message: binding.policyError ?? POLICY_CHANGED,
      });
    } else if (reason !== "remote_cancel") {
      this.sendFrame(binding, requestId, { type: "error", message: SOURCE_UNAVAILABLE });
    }
  }

  private cancelPending(binding: Binding, reason: PluginLocalModelBridgeCancelReason): void {
    binding.ready = false;
    for (const requestId of binding.authorizing.keys()) {
      this.cancelRequest(binding, requestId, reason);
    }
    for (const requestId of binding.pending.keys()) this.cancelRequest(binding, requestId, reason);
  }

  private enqueue(serverId: string, operation: () => Promise<void>): void {
    const next = (this.queues.get(serverId) ?? Promise.resolve())
      .then(operation)
      .catch((error: unknown) => {
        const status = this.statuses.get(serverId);
        if (status)
          this.publish(serverId, {
            ...status,
            status: "error",
            error: error instanceof Error ? error.message : String(error),
          });
      });
    this.queues.set(serverId, next);
    void next.then(() => {
      if (this.queues.get(serverId) === next) this.queues.delete(serverId);
      return undefined;
    });
  }

  private publish(serverId: string, status: LocalModelBridgeStatus): void {
    const previous = this.statuses.get(serverId);
    if (
      previous?.profile === status.profile &&
      previous.status === status.status &&
      previous.error === status.error &&
      previous.modelCount === status.modelCount
    )
      return;
    this.statuses.set(serverId, status);
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
