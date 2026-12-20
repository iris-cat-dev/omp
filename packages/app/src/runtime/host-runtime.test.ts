import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  DaemonClient,
  ConnectionState,
  FetchAgentsEntry,
  FetchAgentsOptions,
  FetchAgentTimelinePayload,
} from "@omp-desktop/client/internal/daemon-client";
import type { ConnectionOffer } from "@omp-desktop/protocol/connection-offer";
import type { SessionOutboundMessage } from "@omp-desktop/protocol/messages";
import type { AgentPermissionRequest } from "@omp-desktop/protocol/agent-types";
import {
  connectionFromListen,
  type HostConnection,
  type HostProfile,
} from "@/types/host-connection";
import { defaultHostAppearance } from "@/hosts/appearance";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { createUserMessage } from "@/types/stream";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { isAgentArchiving, setAgentArchiving } from "@/hooks/use-archive-agent";
import { queryClient } from "@/data/query-client";
import {
  HostRuntimeController,
  HostRuntimeStore,
  readInitialDaemonConnectionHint,
  type HostRuntimeControllerDeps,
  type HostRuntimeStorage,
} from "./host-runtime";
import { DaemonStartService } from "./daemon-start-service";
import { LocalModelBridgePolicyRegistry } from "./local-model-bridge-policy";
import type { DesktopDaemonStatus } from "@/desktop/daemon/desktop-daemon";
import { ReplicaCache } from "./replica-cache";
import {
  moveQueuedComposerMessageTo,
  sendQueuedComposerMessageNow,
  type QueueWriter,
} from "@/composer/actions";

class FakeDaemonClient {
  private state: ConnectionState = { status: "idle" };
  private listeners = new Set<(status: ConnectionState) => void>();
  private error: string | null = null;
  private heartbeatRttMs: number | null = null;
  private latencyMeasurementFailure: Error | null = null;
  private latencyMeasurementsRequested: Array<{ timeoutMs?: number }> = [];
  public connectCalls = 0;
  public closeCalls = 0;
  public reconnectEnabledCalls: boolean[] = [];
  public fetchAgentsCalls: FetchAgentsOptions[] = [];
  public fetchAgentsResponses: Array<
    Awaited<ReturnType<DaemonClient["fetchAgents"]>> | ReturnType<DaemonClient["fetchAgents"]>
  > = [];
  public fetchAgentTimelineResponses: FetchAgentTimelinePayload[] = [];
  public sentAgentMessages: Array<Parameters<DaemonClient["sendAgentMessage"]>> = [];
  public sendAgentMessageFailures: Error[] = [];
  public sendAgentMessageResponses: Promise<void>[] = [];
  private agentUpdateListeners = new Set<
    (message: Extract<SessionOutboundMessage, { type: "agent_update" }>) => void
  >();
  private fetchWaiters = new Set<() => void>();
  private agentListenerWaiters = new Set<() => void>();
  private sentMessageWaiters = new Set<() => void>();

  on(
    type: "agent_update",
    listener: (message: Extract<SessionOutboundMessage, { type: "agent_update" }>) => void,
  ): () => void {
    if (type === "agent_update") this.agentUpdateListeners.add(listener);
    for (const waiter of this.agentListenerWaiters) waiter();
    return () => this.agentUpdateListeners.delete(listener);
  }

  async waitForAgentUpdates(): Promise<void> {
    if (this.agentUpdateListeners.size > 0) return;
    await new Promise<void>((resolve) => {
      const waiter = () => {
        if (this.agentUpdateListeners.size === 0) return;
        this.agentListenerWaiters.delete(waiter);
        resolve();
      };
      this.agentListenerWaiters.add(waiter);
    });
  }

  agentUpdate(payload: Extract<SessionOutboundMessage, { type: "agent_update" }>["payload"]): void {
    for (const listener of this.agentUpdateListeners) {
      listener({ type: "agent_update", payload });
    }
  }

  async connect(): Promise<void> {
    this.connectCalls += 1;
    this.setConnectionState({ status: "connected" });
  }

  async close(): Promise<void> {
    this.closeCalls += 1;
    this.setConnectionState({ status: "disconnected", reason: "client_closed" });
  }

  async sendAgentMessage(
    ...args: Parameters<DaemonClient["sendAgentMessage"]>
  ): ReturnType<DaemonClient["sendAgentMessage"]> {
    this.sentAgentMessages.push(args);
    for (const waiter of this.sentMessageWaiters) waiter();
    const response = this.sendAgentMessageResponses.shift();
    if (response) await response;
    const failure = this.sendAgentMessageFailures.shift();
    if (failure) throw failure;
  }

  async waitForSentMessages(count: number): Promise<void> {
    if (this.sentAgentMessages.length >= count) return;
    await new Promise<void>((resolve) => {
      const waiter = () => {
        if (this.sentAgentMessages.length < count) return;
        this.sentMessageWaiters.delete(waiter);
        resolve();
      };
      this.sentMessageWaiters.add(waiter);
    });
  }

  ensureConnected(): void {
    if (this.state.status !== "connected") {
      this.setConnectionState({ status: "connected" });
    }
  }

  getConnectionState(): ConnectionState {
    return this.state;
  }

  subscribeConnectionStatus(listener: (status: ConnectionState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  get lastError(): string | null {
    return this.error;
  }

  async fetchAgents(
    options?: FetchAgentsOptions,
  ): Promise<Awaited<ReturnType<DaemonClient["fetchAgents"]>>> {
    this.fetchAgentsCalls.push(options ?? {});
    for (const waiter of this.fetchWaiters) waiter();
    const queued = this.fetchAgentsResponses.shift();
    if (queued) {
      return await queued;
    }
    return makeFetchAgentsPayload({
      entries: [],
      subscriptionId: options?.subscribe?.subscriptionId ?? undefined,
    });
  }

  async fetchAgentTimeline(
    _agentId: string,
    _options?: Parameters<DaemonClient["fetchAgentTimeline"]>[1],
  ): Promise<FetchAgentTimelinePayload> {
    const queued = this.fetchAgentTimelineResponses.shift();
    if (!queued) throw new Error("Missing fake timeline response");
    return queued;
  }

  async waitForFetches(count: number): Promise<void> {
    if (this.fetchAgentsCalls.length >= count) return;
    await new Promise<void>((resolve) => {
      const waiter = () => {
        if (this.fetchAgentsCalls.length < count) return;
        this.fetchWaiters.delete(waiter);
        resolve();
      };
      this.fetchWaiters.add(waiter);
    });
  }

  async ping(): Promise<{ rttMs: number }> {
    return { rttMs: 0 };
  }

  async measureLatency(params?: { timeoutMs?: number }): Promise<number> {
    this.latencyMeasurementsRequested.push(params ?? {});
    if (this.latencyMeasurementFailure) {
      throw this.latencyMeasurementFailure;
    }
    const result = await this.ping();
    return result.rttMs;
  }

  setReconnectEnabled(enabled: boolean): void {
    this.reconnectEnabledCalls.push(enabled);
  }

  getLastLivenessRttMs(): number | null {
    return this.heartbeatRttMs;
  }

  heartbeatReportsRtt(rttMs: number | null): void {
    this.heartbeatRttMs = rttMs;
  }

  latencyMeasurementsFailWith(message: string): void {
    this.latencyMeasurementFailure = new Error(message);
  }

  latencyMeasurements(): Array<{ timeoutMs?: number }> {
    return this.latencyMeasurementsRequested;
  }

  clearLatencyMeasurements(): void {
    this.latencyMeasurementsRequested = [];
  }

  isDisposed(): boolean {
    return this.state.status === "disconnected" && this.state.reason === "client_closed";
  }

  setConnectionState(next: ConnectionState): void {
    this.state = next;
    if (next.status === "disconnected") {
      this.error = next.reason ?? this.error;
    }
    for (const listener of this.listeners) {
      listener(next);
    }
  }
}

afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as Record<string, unknown>).__PASEO_INITIAL_DAEMON_CONNECTION__;
  delete (globalThis as { window?: unknown }).window;
});

function useHostRuntimeClock(): void {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
  });
}

function makeFetchAgentsPayload(input: {
  entries: FetchAgentsEntry[];
  hasMore?: boolean;
  nextCursor?: string | null;
  subscriptionId?: string;
}): Awaited<ReturnType<DaemonClient["fetchAgents"]>> {
  return {
    entries: input.entries,
    pageInfo: {
      nextCursor: input.nextCursor ?? null,
      prevCursor: null,
      hasMore: input.hasMore ?? false,
    } as Awaited<ReturnType<DaemonClient["fetchAgents"]>>["pageInfo"],
    ...(input.subscriptionId ? { subscriptionId: input.subscriptionId } : {}),
    requestId: "req_test",
  };
}

function makeFetchAgentTimelinePayload(
  agent: FetchAgentsEntry["agent"],
): FetchAgentTimelinePayload {
  return {
    requestId: "req_timeline_test",
    agentId: agent.id,
    agent,
    direction: "tail",
    projection: "projected",
    epoch: "epoch",
    reset: false,
    staleCursor: false,
    gap: false,
    window: { minSeq: 0, maxSeq: 0, nextSeq: 0 },
    startCursor: null,
    endCursor: null,
    hasOlder: false,
    hasNewer: false,
    entries: [],
    error: null,
  };
}

class Deferred<T> {
  readonly promise: Promise<T>;
  private resolvePromise!: (value: T) => void;
  private rejectPromise!: (error: Error) => void;

  constructor() {
    this.promise = new Promise((resolve, reject) => {
      this.resolvePromise = resolve;
      this.rejectPromise = reject;
    });
  }

  resolve(value: T): void {
    this.resolvePromise(value);
  }

  reject(error: Error): void {
    this.rejectPromise(error);
  }
}

async function waitForDirectoryReady(store: HostRuntimeStore, serverId: string): Promise<void> {
  if (store.getSnapshot(serverId)?.agentDirectoryStatus === "ready") return;
  await new Promise<void>((resolve) => {
    const unsubscribe = store.subscribe(serverId, () => {
      if (store.getSnapshot(serverId)?.agentDirectoryStatus !== "ready") return;
      unsubscribe();
      resolve();
    });
  });
}

function makeFetchAgentsEntry(input: {
  id: string;
  cwd: string;
  updatedAt: string;
  title?: string | null;
  requiresAttention?: boolean;
  attentionReason?: "permission" | "error" | null;
  archivedAt?: string | null;
}): FetchAgentsEntry {
  return {
    agent: {
      id: input.id,
      provider: "codex",
      status: "idle",
      createdAt: input.updatedAt,
      updatedAt: input.updatedAt,
      lastUserMessageAt: null,
      lastError: undefined,
      runtimeInfo: {
        provider: "codex",
        sessionId: null,
      },
      capabilities: {
        supportsStreaming: true,
        supportsSessionPersistence: true,
        supportsDynamicModes: true,
        supportsMcpServers: true,
        supportsReasoningStream: true,
        supportsToolInvocations: true,
      },
      currentModeId: null,
      availableModes: [],
      pendingPermissions: [],
      persistence: null,
      title: input.title ?? null,
      cwd: input.cwd,
      model: null,
      thinkingOptionId: null,
      requiresAttention: input.requiresAttention ?? false,
      attentionReason: input.attentionReason ?? null,
      attentionTimestamp: input.requiresAttention && input.attentionReason ? input.updatedAt : null,
      archivedAt: input.archivedAt ?? null,
      labels: {},
    },
    project: {
      projectKey: input.cwd,
      projectName: "workspace",
      checkout: {
        cwd: input.cwd,
        isGit: false,
        currentBranch: null,
        remoteUrl: null,
        worktreeRoot: null,
        isPaseoOwnedWorktree: false,
        mainRepoRoot: null,
      },
    },
  };
}

function replicaAgent(snapshot: FetchAgentsEntry["agent"], serverId: string): Agent {
  return { ...normalizeAgentSnapshot(snapshot, serverId), projectPlacement: null };
}

function seedFileExplorer(serverId: string, workspaceStateKeys: string[] = ["root:/repo"]): void {
  useSessionStore.getState().setFileExplorer(
    serverId,
    new Map(
      workspaceStateKeys.map(
        (workspaceStateKey) =>
          [
            workspaceStateKey,
            {
              requestScope: {},
              directories: new Map(),
              files: new Map(),
              refreshRevision: 0,
              isLoading: false,
              lastError: null,
              pendingRequest: null,
              currentPath: ".",
              history: ["."],
              lastVisitedPath: ".",
              selectedEntryPath: null,
            },
          ] as const,
      ),
    ),
  );
}

function fileExplorerRefreshRevision(serverId: string, workspaceStateKey = "root:/repo") {
  return useSessionStore.getState().sessions[serverId]?.fileExplorer.get(workspaceStateKey)
    ?.refreshRevision;
}

function agentPermission(id: string): AgentPermissionRequest {
  return { id, provider: "codex", name: id, kind: "tool", title: id };
}

function makeHost(input?: Partial<HostProfile>): HostProfile {
  const direct: HostConnection = {
    id: "direct:lan:6767",
    type: "directTcp",
    endpoint: "lan:6767",
  };
  const relay: HostConnection = {
    id: "relay:relay.paseo.sh:443",
    type: "relay",
    relayEndpoint: "relay.paseo.sh:443",
    daemonPublicKeyB64: "pk_test",
  };

  return {
    serverId: input?.serverId ?? "srv_test",
    label: input?.label ?? "test host",
    appearance: input?.appearance ?? defaultHostAppearance(),
    lifecycle: input?.lifecycle ?? {},
    connections: input?.connections ?? [direct, relay],
    preferredConnectionId: input?.preferredConnectionId ?? direct.id,
    createdAt: input?.createdAt ?? new Date(0).toISOString(),
    updatedAt: input?.updatedAt ?? new Date(0).toISOString(),
  };
}

function makeDesktopDaemonStatus(serverId: string, listen = "127.0.0.1:6767"): DesktopDaemonStatus {
  return {
    serverId,
    status: "running",
    listen,
    hostname: "desktop-hostname",
    pid: 1234,
    home: "/test-home",
    version: "0.0.0",
    desktopManaged: true,
    error: null,
  };
}

function makeOffer(input?: Partial<ConnectionOffer>): ConnectionOffer {
  return {
    v: 2,
    serverId: input?.serverId ?? "srv_offer",
    daemonPublicKeyB64: input?.daemonPublicKeyB64 ?? "pk_test_offer",
    relay: {
      endpoint: input?.relay?.endpoint ?? "relay.paseo.sh:443",
      useTls: input?.relay?.useTls ?? false,
    },
  };
}

function encodeOfferUrl(payload: unknown): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  return `https://app.paseo.sh/#offer=${encoded}`;
}

function makeDeps(
  latencyByConnectionId: Record<string, number | Error>,
  createdClients: FakeDaemonClient[],
): HostRuntimeControllerDeps {
  return {
    createClient: () => {
      const client = new FakeDaemonClient();
      createdClients.push(client);
      return client as unknown as DaemonClient;
    },
    connectToDaemon: async ({ host, connection }) => {
      const readLatency = (): number => {
        const value = latencyByConnectionId[connection.id];
        if (value instanceof Error) {
          throw value;
        }
        if (typeof value !== "number") {
          throw new Error(`missing latency for ${connection.id}`);
        }
        return value;
      };
      readLatency();
      const client = new FakeDaemonClient();
      client.connectCalls = 1;
      client.setConnectionState({ status: "connected" });
      client.ping = async () => ({ rttMs: readLatency() });
      createdClients.push(client);
      return {
        client: client as unknown as DaemonClient,
        serverId: host.serverId,
        hostname: host.label ?? null,
      };
    },
    getClientId: async () => "cid_test_runtime",
  };
}

function createDeferred<T>() {
  let resolve: ((value: T | PromiseLike<T>) => void) | null = null;
  let reject: ((reason?: unknown) => void) | null = null;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {
    promise,
    resolve: (value: T | PromiseLike<T>) => resolve?.(value),
    reject: (reason?: unknown) => reject?.(reason),
  };
}

function makeConnectedProbeClient(latencyMs: number): FakeDaemonClient {
  const client = new FakeDaemonClient();
  client.connectCalls = 1;
  client.setConnectionState({ status: "connected" });
  client.ping = async () => ({ rttMs: latencyMs });
  return client;
}

function createMemoryHostRuntimeStorage(entries: Record<string, string> = {}): HostRuntimeStorage {
  const values = new Map(Object.entries(entries));
  return {
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => {
      values.set(key, value);
    },
    removeItem: async (key) => {
      values.delete(key);
    },
  };
}

async function createGloballyLockedRegistry() {
  const values = new Map<string, string>();
  const registry = new LocalModelBridgePolicyRegistry({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  });
  await registry.setProtectionState({ defaultProtectAll: true });
  return registry;
}

function createAppearanceStore(storage: HostRuntimeStorage): HostRuntimeStore {
  return new HostRuntimeStore({
    storage,
    deps: {
      createClient: () => {
        throw new Error("createClient should not be called");
      },
      connectToDaemon: async () => {
        throw new Error("connectToDaemon should not be called");
      },
      getClientId: async () => "cid_test_appearance",
    },
  });
}

function onceHostListMatches(store: HostRuntimeStore, predicate: () => boolean): Promise<void> {
  if (predicate()) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let unsubscribe = (): void => {};
    unsubscribe = store.subscribeHostList(() => {
      if (!predicate()) {
        return;
      }
      unsubscribe();
      resolve();
    });
  });
}

class BrowserClientLifecycle {
  public active: Array<{ serverId: string; connectionId: string }> = [];

  mount(input: { host: HostProfile; connection: HostConnection }): () => void {
    const entry = { serverId: input.host.serverId, connectionId: input.connection.id };
    this.active.push(entry);
    return () => {
      this.active = this.active.filter((current) => current !== entry);
    };
  }
}

describe("HostRuntimeController", () => {
  it("replaces the active relay client when re-pairing changes the daemon public key", async () => {
    const oldRelay: HostConnection = {
      id: "relay:wss:relay.paseo.sh:443",
      type: "relay",
      relayEndpoint: "relay.paseo.sh:443",
      useTls: true,
      daemonPublicKeyB64: "pk_old",
    };
    const newRelay: HostConnection = {
      ...oldRelay,
      daemonPublicKeyB64: "pk_new",
    };
    const createdClients: Array<{ client: FakeDaemonClient; connection: HostConnection }> = [];
    const controller = new HostRuntimeController({
      host: makeHost({
        connections: [oldRelay],
        preferredConnectionId: oldRelay.id,
      }),
      deps: {
        createClient: ({ connection }) => {
          const client = new FakeDaemonClient();
          createdClients.push({ client, connection });
          return client as unknown as DaemonClient;
        },
        connectToDaemon: async ({ host, connection }) => ({
          client: makeConnectedProbeClient(5) as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: connection.id,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    await controller.activateConnection({ connectionId: oldRelay.id });
    expect(controller.getSnapshot().client).toBe(createdClients[0]?.client);

    await controller.updateHost(
      makeHost({
        connections: [newRelay],
        preferredConnectionId: newRelay.id,
      }),
    );

    expect(createdClients.map((entry) => entry.connection)).toEqual([oldRelay, newRelay]);
    expect(createdClients[0]?.client.isDisposed()).toBe(true);
    expect(controller.getSnapshot().client).toBe(createdClients[1]?.client);
  });

  it("keeps known hosts in connecting when a created client reports idle during connect", async () => {
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const idleClient = new FakeDaemonClient();
    const deps: HostRuntimeControllerDeps = {
      createClient: () => idleClient as unknown as DaemonClient,
      connectToDaemon: async () => {
        throw new Error("probe unavailable");
      },
      getClientId: async () => "cid_test_runtime",
    };
    const controller = new HostRuntimeController({
      host,
      deps,
    });

    idleClient.connect = async () => {
      idleClient.connectCalls += 1;
      // Intentionally do not emit a connected state; stay in idle.
    };

    await controller.activateConnection({ connectionId: "direct:lan:6767" });

    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");
    expect(controller.getSnapshot().connectionStatus).toBe("connecting");
    expect(controller.getSnapshot().agentDirectoryStatus).toBe("initial_loading");
  });

  it("passes resolved client id into created active clients", async () => {
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const seenClientIds: string[] = [];
    const fakeClient = new FakeDaemonClient();
    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: ({ clientId }) => {
          seenClientIds.push(clientId);
          return fakeClient as unknown as DaemonClient;
        },
        connectToDaemon: async () => {
          throw new Error("probe unavailable");
        },
        getClientId: async () => "cid_runtime_stable",
      },
    });

    await controller.activateConnection({ connectionId: "direct:lan:6767" });

    expect(seenClientIds).toEqual(["cid_runtime_stable"]);
    expect(controller.getSnapshot().connectionStatus).toBe("online");
  });

  it("keeps browser client lifecycle tied to the active host runtime client", async () => {
    const host = makeHost({ preferredConnectionId: "direct:lan:6767" });
    const fakeClient = makeConnectedProbeClient(12);
    const lifecycle = new BrowserClientLifecycle();
    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile, connection }) => ({
          client: makeConnectedProbeClient(10) as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: connection.id,
        }),
        getClientId: async () => "cid_runtime_stable",
        mountClientHandlers: (input) => lifecycle.mount(input),
      },
    });

    await controller.start({
      autoProbe: false,
      initialConnection: {
        connectionId: "direct:lan:6767",
        existingClient: fakeClient as unknown as DaemonClient,
      },
    });

    expect(lifecycle.active).toEqual([{ serverId: "srv_test", connectionId: "direct:lan:6767" }]);

    await controller.stop();

    expect(lifecycle.active).toEqual([]);
  });

  it("adopts the first successful probe on startup", async () => {
    const host = makeHost({ preferredConnectionId: "direct:lan:6767" });
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 82,
      "relay:relay.paseo.sh:443": 18,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    await controller.start({ autoProbe: false });
    const snapshot = controller.getSnapshot();
    expect(snapshot.activeConnectionId).toBe("direct:lan:6767");
    expect(snapshot.connectionStatus).toBe("online");
    expect(clients).toHaveLength(2);
    expect(snapshot.client).toBe(clients[0] as unknown as DaemonClient);
    expect(clients[0]?.connectCalls).toBe(1);
    expect(clients[1]?.isDisposed()).toBe(true);
  });

  it("activates the first successful probe without waiting for slower probes", async () => {
    const host = makeHost({ preferredConnectionId: "direct:lan:6767" });
    const slowPing = createDeferred<number>();
    const clients: FakeDaemonClient[] = [];

    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => {
          throw new Error("should adopt the probe client");
        },
        connectToDaemon: async ({ host: hostProfile, connection }) => {
          const client = makeConnectedProbeClient(connection.id === "direct:lan:6767" ? 12 : 30);
          if (connection.id === "relay:relay.paseo.sh:443") {
            client.ping = async () => ({ rttMs: await slowPing.promise });
          }
          clients.push(client);
          return {
            client: client as unknown as DaemonClient,
            serverId: hostProfile.serverId,
            hostname: hostProfile.label ?? null,
          };
        },
        getClientId: async () => "cid_test_runtime",
      },
    });

    const probeCycle = controller.runProbeCycleNow();

    const timeoutAt = Date.now() + 200;
    while (Date.now() < timeoutAt) {
      const snapshot = controller.getSnapshot();
      if (
        snapshot.activeConnectionId === "direct:lan:6767" &&
        snapshot.connectionStatus === "online"
      ) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");
    expect(controller.getSnapshot().connectionStatus).toBe("online");

    slowPing.resolve(30);
    await probeCycle;
  });

  it("ranks the live connection by its heartbeat RTT without pinging it again", async () => {
    useHostRuntimeClock();
    const host = makeHost({ preferredConnectionId: "direct:lan:6767" });
    const probeAttempts: string[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 12,
      "relay:relay.paseo.sh:443": 65,
    };
    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => {
          throw new Error("should adopt probe clients");
        },
        connectToDaemon: async ({ host: hostProfile, connection }) => {
          probeAttempts.push(connection.id);
          const value = latencies[connection.id];
          if (value instanceof Error) {
            throw value;
          }
          if (typeof value !== "number") {
            throw new Error(`missing latency for ${connection.id}`);
          }
          return {
            client: makeConnectedProbeClient(value) as unknown as DaemonClient,
            serverId: hostProfile.serverId,
            hostname: hostProfile.label ?? null,
          };
        },
        getClientId: async () => "cid_test_runtime",
      },
    });

    await controller.start({ autoProbe: false });
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");

    probeAttempts.length = 0;
    const activeClient = controller.getSnapshot().client as unknown as FakeDaemonClient;
    activeClient.heartbeatReportsRtt(42);
    activeClient.clearLatencyMeasurements();
    activeClient.ping = async () => ({ rttMs: 9 });
    await vi.advanceTimersByTimeAsync(10_000);
    await controller.runProbeCycleNow();

    expect(probeAttempts).toEqual([]);
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");
    expect(controller.getSnapshot().connectionStatus).toBe("online");
    expect(controller.getSnapshot().probeByConnectionId.get("direct:lan:6767")).toEqual({
      status: "available",
      latencyMs: 42,
    });
    expect(activeClient.latencyMeasurements()).toEqual([]);
  });

  it("rejects probes that resolve to a different server id", async () => {
    const host = makeHost({
      serverId: "srv_old",
      connections: [
        {
          id: "direct:localhost:6767",
          type: "directTcp",
          endpoint: "localhost:6767",
        },
      ],
    });
    const mismatchedClient = makeConnectedProbeClient(8);
    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => {
          throw new Error("should not create active client");
        },
        connectToDaemon: async () => ({
          client: mismatchedClient as unknown as DaemonClient,
          serverId: "srv_current",
          hostname: "current host",
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    await controller.start({ autoProbe: false });

    expect(controller.getSnapshot().connectionStatus).toBe("connecting");
    expect(controller.getSnapshot().activeConnectionId).toBeNull();
    expect(controller.getSnapshot().probeByConnectionId.get("direct:localhost:6767")).toEqual({
      status: "unavailable",
      latencyMs: null,
    });
    expect(mismatchedClient.isDisposed()).toBe(true);
  });

  it("keeps the live connection when one probe cycle looks slow", async () => {
    useHostRuntimeClock();
    const host = makeHost({ preferredConnectionId: "direct:lan:6767" });
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 15,
      "relay:relay.paseo.sh:443": 55,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    await controller.start({ autoProbe: false });
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");
    const initialClient = controller.getSnapshot().client;
    expect(initialClient).toBeTruthy();

    const activeClient = initialClient as unknown as FakeDaemonClient;
    activeClient.heartbeatReportsRtt(200);
    activeClient.latencyMeasurementsFailWith("active measurement failed");
    latencies["relay:relay.paseo.sh:443"] = 42;
    await vi.advanceTimersByTimeAsync(120_000);
    await controller.runProbeCycleNow();

    const snapshot = controller.getSnapshot();
    expect(snapshot.activeConnectionId).toBe("direct:lan:6767");
    expect(snapshot.connectionStatus).toBe("online");
    expect(snapshot.client).toBe(initialClient);
    expect(activeClient.isDisposed()).toBe(false);
  });

  it("does not mark the live connection unavailable before its first heartbeat resolves", async () => {
    useHostRuntimeClock();
    const direct: HostConnection = {
      id: "direct:lan:6767",
      type: "directTcp",
      endpoint: "lan:6767",
    };
    const host = makeHost({
      connections: [direct],
      preferredConnectionId: direct.id,
    });
    const activeClient = new FakeDaemonClient();
    activeClient.setConnectionState({ status: "connected" });
    activeClient.latencyMeasurementsFailWith("heartbeat has not resolved");
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps({ [direct.id]: 12 }, []),
    });

    await controller.start({
      autoProbe: false,
      initialConnection: {
        connectionId: direct.id,
        existingClient: activeClient as unknown as DaemonClient,
      },
    });

    const snapshot = controller.getSnapshot();
    expect(snapshot.activeConnectionId).toBe(direct.id);
    expect(snapshot.connectionStatus).toBe("online");
    expect(snapshot.probeByConnectionId.get(direct.id)).toEqual({
      status: "pending",
      latencyMs: null,
    });
  });

  it("backs off inactive connection probes while a host is online", async () => {
    useHostRuntimeClock();
    const host = makeHost({ preferredConnectionId: "direct:lan:6767" });
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 10,
      "relay:relay.paseo.sh:443": 50,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    await controller.start({ autoProbe: false });
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");
    const activeClient = controller.getSnapshot().client as unknown as FakeDaemonClient;
    const initialClientCount = clients.length;
    const initialRelayProbe = controller
      .getSnapshot()
      .probeByConnectionId.get("relay:relay.paseo.sh:443");

    latencies["direct:lan:6767"] = 12;
    latencies["relay:relay.paseo.sh:443"] = 25;
    activeClient.heartbeatReportsRtt(12);
    await vi.advanceTimersByTimeAsync(60_000);

    await controller.runProbeCycleNow();

    const snapshot = controller.getSnapshot();
    expect(clients.length).toBe(initialClientCount);
    expect(snapshot.probeByConnectionId.get("direct:lan:6767")).toEqual({
      status: "available",
      latencyMs: 12,
    });
    expect(snapshot.probeByConnectionId.get("relay:relay.paseo.sh:443")).toEqual(initialRelayProbe);
  });

  it("switches only after the faster alternative wins consecutive probes", async () => {
    useHostRuntimeClock();
    const host = makeHost({ preferredConnectionId: "direct:lan:6767" });
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 15,
      "relay:relay.paseo.sh:443": 60,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    await controller.start({ autoProbe: false });
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");
    const activeClient = controller.getSnapshot().client as unknown as FakeDaemonClient;

    latencies["direct:lan:6767"] = 95;
    latencies["relay:relay.paseo.sh:443"] = 30;
    activeClient.heartbeatReportsRtt(95);
    await vi.advanceTimersByTimeAsync(120_000);
    await controller.runProbeCycleNow();
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");

    await vi.advanceTimersByTimeAsync(120_000);
    await controller.runProbeCycleNow();
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");

    let switched = controller.getSnapshot().activeConnectionId === "relay:relay.paseo.sh:443";
    for (let index = 0; index < 6 && !switched; index += 1) {
      await vi.advanceTimersByTimeAsync(120_000);
      await controller.runProbeCycleNow();
      switched = controller.getSnapshot().activeConnectionId === "relay:relay.paseo.sh:443";
    }
    expect(switched).toBe(true);
    expect(controller.getSnapshot().client).not.toBeNull();
  });

  it("does not switch on a transient latency spike", async () => {
    useHostRuntimeClock();
    const host = makeHost({ preferredConnectionId: "direct:lan:6767" });
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 15,
      "relay:relay.paseo.sh:443": 80,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    await controller.start({ autoProbe: false });
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");
    const activeClient = controller.getSnapshot().client as unknown as FakeDaemonClient;

    latencies["direct:lan:6767"] = 100;
    latencies["relay:relay.paseo.sh:443"] = 20;
    activeClient.heartbeatReportsRtt(100);
    await vi.advanceTimersByTimeAsync(120_000);
    await controller.runProbeCycleNow();
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");

    latencies["direct:lan:6767"] = 20;
    latencies["relay:relay.paseo.sh:443"] = 90;
    activeClient.heartbeatReportsRtt(20);
    await vi.advanceTimersByTimeAsync(120_000);
    await controller.runProbeCycleNow();
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");

    latencies["direct:lan:6767"] = 100;
    latencies["relay:relay.paseo.sh:443"] = 20;
    activeClient.heartbeatReportsRtt(100);
    await vi.advanceTimersByTimeAsync(120_000);
    await controller.runProbeCycleNow();
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");

    await vi.advanceTimersByTimeAsync(120_000);
    await controller.runProbeCycleNow();
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");

    let switched = controller.getSnapshot().activeConnectionId === "relay:relay.paseo.sh:443";
    for (let index = 0; index < 6 && !switched; index += 1) {
      await vi.advanceTimersByTimeAsync(120_000);
      await controller.runProbeCycleNow();
      switched = controller.getSnapshot().activeConnectionId === "relay:relay.paseo.sh:443";
    }
    expect(switched).toBe(true);
  });

  it("exposes one snapshot with active connection and status from same source", async () => {
    const host = makeHost();
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 12,
      "relay:relay.paseo.sh:443": 65,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    const observed = new Array<ReturnType<typeof controller.getSnapshot>>();
    const unsubscribe = controller.subscribe(() => {
      observed.push(controller.getSnapshot());
    });

    await controller.start({ autoProbe: false });

    clients[0]?.setConnectionState({
      status: "disconnected",
      reason: "transport closed",
    });

    const latest = observed[observed.length - 1];
    expect(latest?.activeConnectionId).toBe("direct:lan:6767");
    expect(latest?.connectionStatus).toBe("error");
    expect(latest?.lastError).toBe("transport closed");
    unsubscribe();
  });

  it("preserves transport disconnect reasons on the runtime snapshot", async () => {
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const clients: FakeDaemonClient[] = [];
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(
        {
          "direct:lan:6767": 12,
        },
        clients,
      ),
    });

    await controller.start({ autoProbe: false });
    clients[0]?.setConnectionState({
      status: "disconnected",
      reason: "transport closed",
    });

    expect(controller.getSnapshot()).toMatchObject({
      connectionStatus: "error",
      lastError: "transport closed",
    });
  });

  it("does not emit legacy typed reason-code transition logs", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const host = makeHost({
        connections: [
          {
            id: "direct:lan:6767",
            type: "directTcp",
            endpoint: "lan:6767",
          },
        ],
      });
      const clients: FakeDaemonClient[] = [];
      const controller = new HostRuntimeController({
        host,
        deps: makeDeps(
          {
            "direct:lan:6767": 12,
          },
          clients,
        ),
      });

      await controller.start({ autoProbe: false });
      clients[0]?.setConnectionState({
        status: "disconnected",
        reason: "transport closed",
      });

      const transitionPayloads = infoSpy.mock.calls
        .filter((call) => call[0] === "[HostRuntimeTransition]")
        .map((call) => call[1] as { reasonCode?: string | null });
      const lastTransition = transitionPayloads[transitionPayloads.length - 1] ?? null;

      expect(lastTransition?.reasonCode).toBeUndefined();
    } finally {
      infoSpy.mockRestore();
    }
  });

  it("marks directory loading on first connection before any directory sync succeeds", async () => {
    const host = makeHost();
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 12,
      "relay:relay.paseo.sh:443": 65,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    await controller.start({ autoProbe: false });

    const snapshot = controller.getSnapshot();
    expect(snapshot.connectionStatus).toBe("online");
    expect(snapshot.hasEverLoadedAgentDirectory).toBe(false);
    expect(snapshot.agentDirectoryStatus).toBe("initial_loading");
  });

  it("keeps directory ready through reconnects after the first successful directory load", async () => {
    const host = makeHost();
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 12,
      "relay:relay.paseo.sh:443": 65,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    await controller.start({ autoProbe: false });
    const firstEpoch = controller.getSnapshot().connectionEpoch;
    controller.markAgentDirectorySyncReady();
    expect(controller.getSnapshot().agentDirectoryStatus).toBe("ready");
    expect(controller.getSnapshot().hasEverLoadedAgentDirectory).toBe(true);

    clients[0]?.setConnectionState({
      status: "disconnected",
      reason: "client_closed",
    });
    expect(controller.getSnapshot().connectionStatus).toBe("offline");
    expect(controller.getSnapshot().agentDirectoryStatus).toBe("ready");

    clients[0]?.setConnectionState({ status: "connected" });
    expect(controller.getSnapshot().connectionStatus).toBe("online");
    expect(controller.getSnapshot().agentDirectoryStatus).toBe("ready");
    expect(controller.getSnapshot().connectionEpoch).toBe(firstEpoch + 1);
  });

  it("stores directory sync errors as non-blocking after a successful directory load", async () => {
    const host = makeHost();
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 12,
      "relay:relay.paseo.sh:443": 65,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    await controller.start({ autoProbe: false });
    controller.markAgentDirectorySyncReady();
    controller.markAgentDirectorySyncError("bootstrap failed");

    const snapshot = controller.getSnapshot();
    expect(snapshot.agentDirectoryStatus).toBe("error_after_ready");
    expect(snapshot.agentDirectoryError).toBe("bootstrap failed");
    expect(snapshot.hasEverLoadedAgentDirectory).toBe(true);
  });

  it("keeps online snapshots coupled to a live client reference", async () => {
    const host = makeHost();
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 12,
      "relay:relay.paseo.sh:443": 65,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    const observed = new Array<ReturnType<typeof controller.getSnapshot>>();
    const unsubscribe = controller.subscribe(() => {
      observed.push(controller.getSnapshot());
    });

    await controller.start({ autoProbe: false });

    for (const snapshot of observed) {
      if (snapshot.connectionStatus === "online") {
        expect(snapshot.client).toBeTruthy();
      }
    }
    expect(controller.getSnapshot().connectionStatus).toBe("online");
    expect(controller.getSnapshot().client).toBeTruthy();
    unsubscribe();
  });

  it("ignores stale switch failures after a newer connection is already online", async () => {
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
        {
          id: "relay:relay.paseo.sh:443",
          type: "relay",
          relayEndpoint: "relay.paseo.sh:443",
          daemonPublicKeyB64: "pk_test",
        },
      ],
    });
    const firstConnectGate = createDeferred<void>();
    const createdClients: FakeDaemonClient[] = [];
    const deps: HostRuntimeControllerDeps = {
      createClient: ({ connection }) => {
        const client = new FakeDaemonClient();
        if (connection.id === "direct:lan:6767") {
          client.connect = async () => {
            client.connectCalls += 1;
            await firstConnectGate.promise;
            throw new Error("stale direct connect failed");
          };
        }
        createdClients.push(client);
        return client as unknown as DaemonClient;
      },
      connectToDaemon: async ({ host: hostProfile }) => ({
        client: makeConnectedProbeClient(10) as unknown as DaemonClient,
        serverId: hostProfile.serverId,
        hostname: hostProfile.label ?? null,
      }),
      getClientId: async () => "cid_test_runtime",
    };
    const controller = new HostRuntimeController({
      host,
      deps,
    });

    const waitUntil = async (predicate: () => boolean, timeoutMs = 200): Promise<void> => {
      const timeoutAt = Date.now() + timeoutMs;
      while (!predicate()) {
        if (Date.now() >= timeoutAt) {
          throw new Error("timed out waiting for predicate");
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    };

    const switchDirect = controller.activateConnection({ connectionId: "direct:lan:6767" });
    await waitUntil(() => {
      const snapshot = controller.getSnapshot();
      return (
        createdClients.length === 1 &&
        snapshot.activeConnectionId === "direct:lan:6767" &&
        snapshot.connectionStatus === "connecting"
      );
    });

    const switchRelay = controller.activateConnection({
      connectionId: "relay:relay.paseo.sh:443",
    });
    await waitUntil(() => {
      const snapshot = controller.getSnapshot();
      return (
        snapshot.activeConnectionId === "relay:relay.paseo.sh:443" &&
        snapshot.connectionStatus === "online"
      );
    });

    firstConnectGate.resolve();
    await Promise.allSettled([switchDirect, switchRelay]);

    const snapshot = controller.getSnapshot();
    expect(snapshot.activeConnectionId).toBe("relay:relay.paseo.sh:443");
    expect(snapshot.connectionStatus).toBe("online");
    expect(snapshot.lastError).toBeNull();
    expect(createdClients).toHaveLength(2);
    expect(createdClients[0]?.isDisposed()).toBe(true);
  });

  it("coalesces overlapping probe cycles instead of invalidating the in-flight result", async () => {
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const slowProbe = createDeferred<number>();
    let probeCalls = 0;

    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => {
          probeCalls += 1;
          const client = new FakeDaemonClient();
          client.connectCalls = 1;
          client.setConnectionState({ status: "connected" });
          client.ping = async () => {
            if (probeCalls === 1) {
              return { rttMs: await slowProbe.promise };
            }
            throw new Error("unexpected probe call");
          };
          return {
            client: client as unknown as DaemonClient,
            serverId: hostProfile.serverId,
            hostname: hostProfile.label ?? null,
          };
        },
        getClientId: async () => "cid_test_runtime",
      },
    });

    const first = controller.runProbeCycleNow();
    const second = controller.runProbeCycleNow();
    expect(probeCalls).toBe(1);

    slowProbe.resolve(900);
    await Promise.all([first, second]);
    const probeAfterCycle = controller.getSnapshot().probeByConnectionId.get("direct:lan:6767");
    expect(probeAfterCycle).toEqual({
      status: "available",
      latencyMs: 900,
    });
  });

  it("keeps active client generation stable during background probe cycles", async () => {
    useHostRuntimeClock();
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const createdClients: FakeDaemonClient[] = [];

    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => {
          const client = new FakeDaemonClient();
          createdClients.push(client);
          return client as unknown as DaemonClient;
        },
        connectToDaemon: async ({ host: hostProfile }) => {
          const client = makeConnectedProbeClient(10);
          return {
            client: client as unknown as DaemonClient,
            serverId: hostProfile.serverId,
            hostname: hostProfile.label ?? null,
          };
        },
        getClientId: async () => "cid_test_runtime",
      },
    });

    await controller.start({ autoProbe: false });
    const activeClientBeforeProbes = controller.getSnapshot().client;
    const generationBeforeProbes = controller.getSnapshot().clientGeneration;

    await vi.advanceTimersByTimeAsync(10_000);
    await controller.runProbeCycleNow();
    expect(controller.getSnapshot().client).toBe(activeClientBeforeProbes);
    expect(controller.getSnapshot().clientGeneration).toBe(generationBeforeProbes);
    expect(createdClients).toHaveLength(0);
  });

  it("keeps a disabled controller offline and closes an adopted client", async () => {
    const host = makeHost({
      lifecycle: { autoConnect: false },
      connections: [makeHost().connections[0]!],
    });
    const existingClient = makeConnectedProbeClient(5);
    let probeCalls = 0;
    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => {
          throw new Error("disabled host must not create a client");
        },
        connectToDaemon: async () => {
          probeCalls += 1;
          throw new Error("disabled host must not probe");
        },
        getClientId: async () => "cid_disabled",
      },
    });

    await controller.start({
      autoProbe: false,
      initialConnection: {
        connectionId: host.connections[0]!.id,
        existingClient: existingClient as unknown as DaemonClient,
      },
    });
    controller.ensureConnected();
    await controller.runProbeCycleNow();

    expect(controller.getSnapshot()).toMatchObject({
      connectionStatus: "offline",
      activeConnectionId: null,
      client: null,
    });
    expect(probeCalls).toBe(0);
    expect(existingClient.isDisposed()).toBe(true);
    expect(existingClient.reconnectEnabledCalls).toContain(false);
  });

  it("invalidates an in-flight startup probe across rapid disable and reconnect", async () => {
    const host = makeHost({ connections: [makeHost().connections[0]!] });
    const firstProbeGate = createDeferred<void>();
    const probeClients: FakeDaemonClient[] = [];
    let probeCalls = 0;
    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => {
          throw new Error("probe clients should be adopted");
        },
        connectToDaemon: async ({ host: hostProfile }) => {
          probeCalls += 1;
          const client = makeConnectedProbeClient(probeCalls === 1 ? 50 : 5);
          probeClients.push(client);
          if (probeCalls === 1) {
            await firstProbeGate.promise;
          }
          return {
            client: client as unknown as DaemonClient,
            serverId: hostProfile.serverId,
            hostname: hostProfile.label,
          };
        },
        getClientId: async () => "cid_probe_toggle",
      },
    });

    const startup = controller.start({ autoProbe: false });
    expect(probeCalls).toBe(1);

    await controller.updateHost({ ...host, lifecycle: { autoConnect: false } });
    await controller.updateHost({ ...host, lifecycle: { autoConnect: true } });

    expect(probeCalls).toBe(2);
    expect(controller.getSnapshot().connectionStatus).toBe("online");
    expect(controller.getSnapshot().client).toBe(probeClients[1] as unknown as DaemonClient);

    firstProbeGate.resolve();
    await startup;

    expect(probeClients[0]?.isDisposed()).toBe(true);
    expect(probeClients[0]?.reconnectEnabledCalls).toContain(false);
    expect(controller.getSnapshot().connectionStatus).toBe("online");
    expect(controller.getSnapshot().client).toBe(probeClients[1] as unknown as DaemonClient);
    await controller.stop();
  });

  it("closes a client whose connect continuation finishes after manual disable", async () => {
    const host = makeHost({ connections: [makeHost().connections[0]!] });
    const connectGate = createDeferred<void>();
    const client = new FakeDaemonClient();
    client.connect = async () => {
      client.connectCalls += 1;
      await connectGate.promise;
      client.setConnectionState({ status: "connected" });
    };
    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => client as unknown as DaemonClient,
        connectToDaemon: async () => {
          throw new Error("manual switch test must not probe");
        },
        getClientId: async () => "cid_switch_toggle",
      },
    });

    const switching = controller.activateConnection({ connectionId: host.connections[0]!.id });
    for (
      let attempt = 0;
      attempt < 20 && controller.getSnapshot().client !== (client as unknown as DaemonClient);
      attempt += 1
    ) {
      await Promise.resolve();
    }
    expect(controller.getSnapshot().client).toBe(client as unknown as DaemonClient);

    await controller.updateHost({ ...host, lifecycle: { autoConnect: false } });
    connectGate.resolve();
    await switching;

    expect(controller.getSnapshot()).toMatchObject({
      connectionStatus: "offline",
      activeConnectionId: null,
      client: null,
    });
    expect(client.isDisposed()).toBe(true);
    expect(client.reconnectEnabledCalls).toContain(false);
  });
});

describe("HostRuntimeStore", () => {
  it("removes only the retired browser index on boot", async () => {
    const host = makeHost();
    const registry = JSON.stringify([host]);
    const storage = createMemoryHostRuntimeStorage({
      "@omp-desktop:daemon-registry": registry,
      "@omp-desktop:e2e": "1",
      "workspace-browser-store": JSON.stringify({ state: { browsersById: { old: {} } } }),
      "workspace-layout-state": JSON.stringify({ workspaces: ["unchanged"] }),
    });
    const store = new HostRuntimeStore({ storage, deps: makeDeps({}, []) });

    await store.boot();

    expect(await storage.getItem("workspace-browser-store")).toBeNull();
    expect(await storage.getItem("workspace-layout-state")).toBe(
      JSON.stringify({ workspaces: ["unchanged"] }),
    );
    expect(await storage.getItem("@omp-desktop:daemon-registry")).toBe(registry);
  });

  it("revokes push notifications before removing a host", async () => {
    const host = makeHost({ connections: [makeHost().connections[0]!] });
    const revocation = createDeferred<void>();
    const storage = createMemoryHostRuntimeStorage({
      "@omp-desktop:daemon-registry": JSON.stringify([host]),
      "@omp-desktop:e2e": "1",
    });
    const store = new HostRuntimeStore({
      storage,
      deps: makeDeps({}, []),
      revokePushNotifications: async ({ serverId }) => {
        expect(serverId).toBe(host.serverId);
        expect(store.getHosts().map((candidate) => candidate.serverId)).toEqual([host.serverId]);
        await revocation.promise;
      },
    });
    await store.boot();

    const removal = store.removeHost(host.serverId);
    expect(store.getHosts().map((candidate) => candidate.serverId)).toEqual([host.serverId]);
    revocation.resolve();
    await removal;

    expect(store.getHosts()).toEqual([]);
  });

  it("revokes push notifications when removing a host's final connection", async () => {
    const host = makeHost({ connections: [makeHost().connections[0]!] });
    const revokedServerIds: string[] = [];
    const storage = createMemoryHostRuntimeStorage({
      "@omp-desktop:daemon-registry": JSON.stringify([host]),
      "@omp-desktop:e2e": "1",
    });
    const store = new HostRuntimeStore({
      storage,
      deps: makeDeps({}, []),
      revokePushNotifications: async ({ serverId }) => {
        revokedServerIds.push(serverId);
      },
    });
    await store.boot();

    await store.removeConnection(host.serverId, host.connections[0]!.id);

    expect(revokedServerIds).toEqual([host.serverId]);
    expect(store.getHosts()).toEqual([]);
  });

  it("restores the display replica before declaring the host registry loaded", async () => {
    const host = makeHost();
    const storage = createMemoryHostRuntimeStorage();
    await storage.setItem("@omp-desktop:daemon-registry", JSON.stringify([host]));
    await storage.setItem("@omp-desktop:e2e", "1");

    const cachedAgent = replicaAgent(
      makeFetchAgentsEntry({
        id: "cached-agent",
        cwd: "/repo/paseo",
        updatedAt: "2026-07-18T08:00:00.000Z",
        title: "Cached agent",
      }).agent,
      host.serverId,
    );
    const session = useSessionStore.getState();
    session.initializeSession(host.serverId, null);
    session.setAgents(host.serverId, new Map([[cachedAgent.id, cachedAgent]]));
    session.setFocusedAgentId(host.serverId, cachedAgent.id);
    session.setAgentStreamTail(
      host.serverId,
      new Map([
        [
          cachedAgent.id,
          [
            {
              kind: "assistant_message",
              id: "cached-message",
              text: "Already painted",
              timestamp: new Date("2026-07-18T08:01:00.000Z"),
            },
          ],
        ],
      ]),
    );
    const cache = new ReplicaCache(storage);
    cache.setHosts([host.serverId]);
    await cache.flush();
    session.clearSession(host.serverId);

    const store = new HostRuntimeStore({
      storage,
      deps: {
        createClient: () => {
          throw new Error("createClient should not be called");
        },
        connectToDaemon: async () => {
          throw new Error("connectToDaemon should not be called");
        },
        getClientId: async () => "cid_test_runtime",
      },
    });
    const registryLoaded = onceHostListMatches(store, () => store.isHostRegistryLoaded());
    store.boot();
    await registryLoaded;

    const restored = useSessionStore.getState().sessions[host.serverId];
    expect(restored?.agents.get(cachedAgent.id)?.title).toBe("Cached agent");
    expect(restored?.agentStreamTail.get(cachedAgent.id)?.[0]).toMatchObject({
      text: "Already painted",
      timestamp: new Date("2026-07-18T08:01:00.000Z"),
    });
    expect(restored?.hasHydratedAgents).toBe(false);

    store.syncHosts([]);
    session.clearSession(host.serverId);
  });

  it("marks the host registry loaded after boot reads storage", async () => {
    const previousOverride = process.env.EXPO_PUBLIC_LOCAL_DAEMON;
    process.env.EXPO_PUBLIC_LOCAL_DAEMON = "not-an-endpoint";
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => {
          throw new Error("createClient should not be called");
        },
        connectToDaemon: async () => {
          throw new Error("connectToDaemon should not be called");
        },
        getClientId: async () => "cid_test_runtime",
      },
    });

    try {
      let hostListNotifications = 0;
      let unsubscribeHostList = () => {};
      const registryLoaded = new Promise<void>((resolve) => {
        unsubscribeHostList = store.subscribeHostList(() => {
          hostListNotifications += 1;
          if (store.isHostRegistryLoaded()) {
            unsubscribeHostList();
            resolve();
          }
        });
      });

      store.boot();
      await registryLoaded;

      expect(store.isHostRegistryLoaded()).toBe(true);
      expect(hostListNotifications).toBe(2);
    } finally {
      if (previousOverride === undefined) {
        delete process.env.EXPO_PUBLIC_LOCAL_DAEMON;
      } else {
        process.env.EXPO_PUBLIC_LOCAL_DAEMON = previousOverride;
      }
    }
  });

  it("exposes the default appearance for a host stored before the field existed", async () => {
    const storage = createMemoryHostRuntimeStorage();
    await storage.setItem(
      "@omp-desktop:daemon-registry",
      JSON.stringify([
        {
          serverId: "srv_legacy",
          label: "Legacy",
          connections: [
            { id: "socket:/tmp/legacy.sock", type: "directSocket", path: "/tmp/legacy.sock" },
          ],
          preferredConnectionId: "socket:/tmp/legacy.sock",
        },
      ]),
    );
    await storage.setItem("@omp-desktop:e2e", "1");
    const store = createAppearanceStore(storage);

    const registryLoaded = onceHostListMatches(store, () => store.isHostRegistryLoaded());
    store.boot();
    await registryLoaded;

    expect(store.getHosts()[0]?.appearance).toEqual({ color: "none", badgeDisplay: null });

    store.syncHosts([]);
  });

  it("keeps both newly persisted and in-memory hosts locked when unlocking one host", async () => {
    const first = makeHost({ serverId: "first", lifecycle: { autoConnect: false } });
    const live = makeHost({ serverId: "live", lifecycle: { autoConnect: false } });
    const storage = createMemoryHostRuntimeStorage({
      "@omp-desktop:daemon-registry": JSON.stringify([first, live]),
      "@omp-desktop:e2e": "1",
    });
    const store = createAppearanceStore(storage);
    await store.boot();
    const registry = await createGloballyLockedRegistry();
    const otherWindow = JSON.stringify([first, makeHost({ serverId: "new" })]);
    await storage.setItem("@omp-desktop:daemon-registry", otherWindow);

    await registry.unlockHost(first.serverId, () => store.readKnownHostIds());

    expect(registry.lockState(first.serverId)).toBeNull();
    expect(registry.lockState("new")).toBe("host");
    expect(registry.lockState(live.serverId)).toBe("host");
    expect(store.getHosts().map((host) => host.serverId)).toEqual(["first", "live"]);
    expect(await storage.getItem("@omp-desktop:daemon-registry")).toBe(otherWindow);
    store.syncHosts([]);
  });

  it.each([
    null,
    "{",
    JSON.stringify([{ serverId: "missing-connections" }]),
    JSON.stringify([{ serverId: "bad-socket", connections: [{ type: "directSocket", path: "" }] }]),
  ])("preserves global protection and an invalid host registry (%s)", async (raw) => {
    const key = "@omp-desktop:daemon-registry";
    const storage = createMemoryHostRuntimeStorage();
    if (raw !== null) await storage.setItem(key, raw);
    const store = createAppearanceStore(storage);
    const registry = await createGloballyLockedRegistry();

    await expect(registry.unlockHost("first", () => store.readKnownHostIds())).rejects.toThrow();
    expect(registry.lockState("first")).toBe("all");
    expect(await storage.getItem(key)).toBe(raw);
  });

  it("keeps global protection when the latest host registry cannot be read", async () => {
    const storage = createMemoryHostRuntimeStorage();
    storage.getItem = async () => {
      throw new Error("storage unavailable");
    };
    const store = createAppearanceStore(storage);
    const registry = await createGloballyLockedRegistry();

    await expect(registry.unlockHost("first", () => store.readKnownHostIds())).rejects.toThrow(
      "storage unavailable",
    );
    expect(registry.lockState("first")).toBe("all");
  });

  it("persists independent model choices for TCP and paired hosts across restart", async () => {
    const first = makeHost({ serverId: "tcp-model-host", lifecycle: { autoConnect: false } });
    const second = makeHost({ serverId: "paired-model-host", lifecycle: { autoConnect: false } });
    const storage = createMemoryHostRuntimeStorage({
      "@omp-desktop:daemon-registry": JSON.stringify([first, second]),
      "@omp-desktop:e2e": "1",
    });
    const store = createAppearanceStore(storage);
    store.boot();
    await onceHostListMatches(store, () => store.isHostRegistryLoaded());
    await Promise.all([
      store.setHostModelSource(first.serverId, "local"),
      store.setHostColor(first.serverId, "teal"),
      store.setHostModelSource(second.serverId, "remote"),
    ]);
    store.syncHosts([]);
    const restarted = createAppearanceStore(storage);
    restarted.boot();
    await onceHostListMatches(restarted, () => restarted.isHostRegistryLoaded());
    expect(restarted.getHosts()).toMatchObject([
      {
        serverId: first.serverId,
        modelSource: "local",
        appearance: { color: "teal" },
        lifecycle: { autoConnect: false },
      },
      { serverId: second.serverId, modelSource: "remote", lifecycle: { autoConnect: false } },
    ]);
    restarted.syncHosts([]);
  });

  it("does not activate a model choice that failed to persist", async () => {
    const host = makeHost({ serverId: "model-host", lifecycle: { autoConnect: false } });
    const storage = createMemoryHostRuntimeStorage({
      "@omp-desktop:daemon-registry": JSON.stringify([host]),
      "@omp-desktop:e2e": "1",
    });
    const store = createAppearanceStore(storage);
    store.boot();
    await onceHostListMatches(store, () => store.isHostRegistryLoaded());
    storage.setItem = async () => {
      throw new Error("disk full");
    };
    await expect(store.setHostModelSource(host.serverId, "local")).rejects.toThrow("disk full");
    expect(store.getHosts()[0]?.modelSource).toBeUndefined();
    store.syncHosts([]);
  });

  it("migrates SSH choices while keeping generic host choices authoritative", async () => {
    const hosts = ["legacy-local", "legacy-remote", "selected", "paired"].map((serverId) => ({
      ...makeHost({ serverId, lifecycle: { autoConnect: false } }),
      ...(serverId === "selected" ? { modelSource: "remote" } : {}),
    }));
    const storage = createMemoryHostRuntimeStorage({
      "@omp-desktop:daemon-registry": JSON.stringify(hosts),
      "@omp-desktop:e2e": "1",
    });
    Reflect.set(globalThis, "window", {
      paseoDesktop: {
        remoteSsh: {
          getProfile: async (serverId: string) =>
            serverId === "paired"
              ? null
              : {
                  serverId,
                  target: { host: serverId },
                  runtimeRoot: "/tmp/omp",
                  deployedVersion: "1.0.0",
                  ...(serverId === "legacy-remote" ? { modelSource: "remote" } : {}),
                },
        },
      },
    });
    const store = createAppearanceStore(storage);
    store.boot();
    await onceHostListMatches(store, () => store.isHostRegistryLoaded());
    expect(store.getHosts().map((host) => host.modelSource)).toEqual([
      "local",
      "remote",
      "remote",
      undefined,
    ]);
    const persisted = JSON.parse((await storage.getItem("@omp-desktop:daemon-registry"))!);
    expect(persisted.map((host: HostProfile) => host.modelSource)).toEqual([
      "local",
      "remote",
      "remote",
      undefined,
    ]);
    store.syncHosts([]);
  });

  it("records a chosen host color and writes it through to storage", async () => {
    const host = makeHost({ serverId: "srv_appearance", updatedAt: new Date(0).toISOString() });
    const storage = createMemoryHostRuntimeStorage();
    await storage.setItem("@omp-desktop:daemon-registry", JSON.stringify([host]));
    await storage.setItem("@omp-desktop:e2e", "1");
    const store = createAppearanceStore(storage);

    const registryLoaded = onceHostListMatches(store, () => store.isHostRegistryLoaded());
    store.boot();
    await registryLoaded;

    const hostListChanged = onceHostListMatches(
      store,
      () => store.getHosts()[0]?.appearance.color === "teal",
    );
    await store.setHostColor("srv_appearance", "teal");
    await hostListChanged;

    const updated = store.getHosts()[0];
    expect(updated?.appearance).toEqual({ color: "teal", badgeDisplay: null });
    expect(updated?.updatedAt).not.toBe(host.updatedAt);

    const persisted = await storage.getItem("@omp-desktop:daemon-registry");
    expect(JSON.parse(persisted ?? "[]")[0].appearance).toEqual({
      color: "teal",
      badgeDisplay: null,
    });

    store.syncHosts([]);
  });

  it("records a chosen badge display without disturbing the color", async () => {
    const host = makeHost({
      serverId: "srv_appearance",
      appearance: { color: "amber", badgeDisplay: null },
    });
    const storage = createMemoryHostRuntimeStorage();
    await storage.setItem("@omp-desktop:daemon-registry", JSON.stringify([host]));
    await storage.setItem("@omp-desktop:e2e", "1");
    const store = createAppearanceStore(storage);

    const registryLoaded = onceHostListMatches(store, () => store.isHostRegistryLoaded());
    store.boot();
    await registryLoaded;

    const hostListChanged = onceHostListMatches(
      store,
      () => store.getHosts()[0]?.appearance.badgeDisplay === "icon",
    );
    await store.setHostBadgeDisplay("srv_appearance", "icon");
    await hostListChanged;

    expect(store.getHosts()[0]?.appearance).toEqual({ color: "amber", badgeDisplay: "icon" });

    const persisted = await storage.getItem("@omp-desktop:daemon-registry");
    expect(JSON.parse(persisted ?? "[]")[0].appearance).toEqual({
      color: "amber",
      badgeDisplay: "icon",
    });

    store.syncHosts([]);
  });

  it("keeps host appearance unchanged when persistence fails", async () => {
    const host = makeHost({ serverId: "srv_appearance" });
    const storage = createMemoryHostRuntimeStorage();
    await storage.setItem("@omp-desktop:daemon-registry", JSON.stringify([host]));
    await storage.setItem("@omp-desktop:e2e", "1");
    const store = createAppearanceStore(storage);

    const registryLoaded = onceHostListMatches(store, () => store.isHostRegistryLoaded());
    store.boot();
    await registryLoaded;

    storage.setItem = async () => {
      throw new Error("disk full");
    };

    await expect(store.setHostColor("srv_appearance", "teal")).rejects.toThrow("disk full");
    expect(store.getHosts()[0]?.appearance).toEqual(defaultHostAppearance());

    store.syncHosts([]);
  });

  it("serializes overlapping host appearance writes", async () => {
    const host = makeHost({ serverId: "srv_appearance" });
    const storage = createMemoryHostRuntimeStorage();
    await storage.setItem("@omp-desktop:daemon-registry", JSON.stringify([host]));
    await storage.setItem("@omp-desktop:e2e", "1");
    const store = createAppearanceStore(storage);

    const registryLoaded = onceHostListMatches(store, () => store.isHostRegistryLoaded());
    store.boot();
    await registryLoaded;

    const firstWrite = createDeferred<void>();
    let writeCount = 0;
    const setItem = storage.setItem.bind(storage);
    storage.setItem = async (key, value) => {
      writeCount += 1;
      if (writeCount === 1) await firstWrite.promise;
      await setItem(key, value);
    };

    const color = store.setHostColor("srv_appearance", "teal");
    const display = store.setHostBadgeDisplay("srv_appearance", "icon");
    await Promise.resolve();
    expect(writeCount).toBe(1);

    firstWrite.resolve();
    await Promise.all([color, display]);

    expect(store.getHosts()[0]?.appearance).toEqual({ color: "teal", badgeDisplay: "icon" });
    const persistedHosts = JSON.parse(
      (await storage.getItem("@omp-desktop:daemon-registry")) ?? "[]",
    );
    expect(persistedHosts[0]?.appearance).toEqual({ color: "teal", badgeDisplay: "icon" });
    store.syncHosts([]);
  });

  it("disconnects without deleting the host, session, connections, or credentials", async () => {
    const connection: HostConnection = {
      id: "direct:lan:6767",
      type: "directTcp",
      endpoint: "lan:6767",
      useTls: false,
      password: "secret",
    };
    const host = makeHost({ connections: [connection], preferredConnectionId: connection.id });
    const storage = createMemoryHostRuntimeStorage({
      "@omp-desktop:daemon-registry": JSON.stringify([host]),
      "@omp-desktop:e2e": "1",
    });
    const clients: FakeDaemonClient[] = [];
    let probeCalls = 0;
    let revokeCalls = 0;
    const store = new HostRuntimeStore({
      storage,
      deps: {
        createClient: () => {
          throw new Error("probe client should be adopted");
        },
        connectToDaemon: async ({ host: hostProfile }) => {
          probeCalls += 1;
          const client = makeConnectedProbeClient(5);
          clients.push(client);
          return {
            client: client as unknown as DaemonClient,
            serverId: hostProfile.serverId,
            hostname: hostProfile.label,
          };
        },
        getClientId: async () => "cid_store_disconnect",
      },
      revokePushNotifications: async () => {
        revokeCalls += 1;
      },
    });
    await store.boot();
    for (
      let attempt = 0;
      attempt < 20 && store.getSnapshot(host.serverId)?.connectionStatus !== "online";
      attempt += 1
    ) {
      await Promise.resolve();
    }
    expect(store.getSnapshot(host.serverId)?.connectionStatus).toBe("online");
    expect(useSessionStore.getState().sessions[host.serverId]).toBeDefined();

    await store.setHostConnectionEnabled(host.serverId, false);

    expect(store.getHosts()).toHaveLength(1);
    expect(store.getHosts()[0]).toMatchObject({
      serverId: host.serverId,
      lifecycle: { autoConnect: false },
      connections: [connection],
    });
    expect(store.getSnapshot(host.serverId)).toMatchObject({
      connectionStatus: "offline",
      activeConnectionId: null,
      client: null,
    });
    expect(useSessionStore.getState().sessions[host.serverId]).toBeDefined();
    expect(clients[0]?.isDisposed()).toBe(true);
    expect(revokeCalls).toBe(0);

    const probesAfterDisconnect = probeCalls;
    store.ensureConnectedAll();
    await store.runProbeCycleNow(host.serverId);
    store.syncHosts(store.getHosts());
    await store.setHostColor(host.serverId, "teal");
    await store.upsertDirectConnection({
      serverId: host.serverId,
      endpoint: connection.endpoint,
      useTls: connection.useTls,
      password: connection.password,
    });
    await Promise.resolve();

    expect(probeCalls).toBe(probesAfterDisconnect);
    expect(store.getHosts()[0]?.lifecycle).toEqual({ autoConnect: false });
    expect(store.getSnapshot(host.serverId)?.connectionStatus).toBe("offline");

    const persisted = JSON.parse((await storage.getItem("@omp-desktop:daemon-registry")) ?? "[]");
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({
      serverId: host.serverId,
      lifecycle: { autoConnect: false },
      connections: [connection],
    });

    let reloadProbeCalls = 0;
    const reloaded = new HostRuntimeStore({
      storage,
      deps: {
        createClient: () => {
          throw new Error("reloaded disabled host must not create a client");
        },
        connectToDaemon: async () => {
          reloadProbeCalls += 1;
          throw new Error("reloaded disabled host must not probe");
        },
        getClientId: async () => "cid_store_reload",
      },
    });
    await reloaded.boot();

    expect(reloaded.getHosts()[0]?.lifecycle).toEqual({ autoConnect: false });
    expect(reloaded.getSnapshot(host.serverId)?.connectionStatus).toBe("offline");
    expect(reloadProbeCalls).toBe(0);

    store.syncHosts([]);
    reloaded.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("does not change visible connection state when lifecycle persistence fails", async () => {
    const host = makeHost({
      lifecycle: { autoConnect: false },
      connections: [makeHost().connections[0]!],
    });
    const storage = createMemoryHostRuntimeStorage({
      "@omp-desktop:daemon-registry": JSON.stringify([host]),
      "@omp-desktop:e2e": "1",
    });
    let probeCalls = 0;
    const store = new HostRuntimeStore({
      storage,
      deps: {
        createClient: () => {
          throw new Error("disabled host must not create a client");
        },
        connectToDaemon: async () => {
          probeCalls += 1;
          throw new Error("disabled host must not probe");
        },
        getClientId: async () => "cid_store_failure",
      },
    });
    await store.boot();
    storage.setItem = async () => {
      throw new Error("disk full");
    };

    await expect(store.setHostConnectionEnabled(host.serverId, true)).rejects.toThrow("disk full");

    expect(store.getHosts()[0]?.lifecycle).toEqual({ autoConnect: false });
    expect(store.getSnapshot(host.serverId)?.connectionStatus).toBe("offline");
    expect(probeCalls).toBe(0);
    store.syncHosts([]);
  });

  it("serializes rapid connection toggles and persists the final state", async () => {
    const host = makeHost({
      lifecycle: { autoConnect: false },
      connections: [makeHost().connections[0]!],
    });
    const storage = createMemoryHostRuntimeStorage({
      "@omp-desktop:daemon-registry": JSON.stringify([host]),
      "@omp-desktop:e2e": "1",
    });
    const createdClients: FakeDaemonClient[] = [];
    const store = new HostRuntimeStore({
      storage,
      deps: {
        createClient: () => {
          throw new Error("probe client should be adopted");
        },
        connectToDaemon: async ({ host: hostProfile }) => {
          const client = makeConnectedProbeClient(5);
          createdClients.push(client);
          return {
            client: client as unknown as DaemonClient,
            serverId: hostProfile.serverId,
            hostname: hostProfile.label,
          };
        },
        getClientId: async () => "cid_rapid_toggle",
      },
    });
    await store.boot();

    const firstWrite = createDeferred<void>();
    const setItem = storage.setItem.bind(storage);
    let writeCount = 0;
    storage.setItem = async (key, value) => {
      writeCount += 1;
      if (writeCount === 1) {
        await firstWrite.promise;
      }
      await setItem(key, value);
    };

    const enable = store.setHostConnectionEnabled(host.serverId, true);
    const disable = store.setHostConnectionEnabled(host.serverId, false);
    await Promise.resolve();
    expect(writeCount).toBe(1);

    firstWrite.resolve();
    await Promise.all([enable, disable]);
    await Promise.resolve();

    expect(store.getHosts()[0]?.lifecycle).toEqual({ autoConnect: false });
    expect(store.getSnapshot(host.serverId)?.connectionStatus).toBe("offline");
    const persisted = JSON.parse((await storage.getItem("@omp-desktop:daemon-registry")) ?? "[]");
    expect(persisted[0]?.lifecycle).toEqual({ autoConnect: false });
    for (
      let attempt = 0;
      attempt < 20 && createdClients.some((client) => !client.isDisposed());
      attempt += 1
    ) {
      await Promise.resolve();
    }
    expect(createdClients.length).toBeGreaterThan(0);
    expect(createdClients.every((client) => client.isDisposed())).toBe(true);

    await store.setHostConnectionEnabled(host.serverId, true);
    for (
      let attempt = 0;
      attempt < 20 && store.getSnapshot(host.serverId)?.connectionStatus !== "online";
      attempt += 1
    ) {
      await Promise.resolve();
    }

    expect(store.getHosts()[0]?.lifecycle).toEqual({ autoConnect: true });
    expect(store.getSnapshot(host.serverId)?.connectionStatus).toBe("online");
    const reconnectedPersisted = JSON.parse(
      (await storage.getItem("@omp-desktop:daemon-registry")) ?? "[]",
    );
    expect(reconnectedPersisted[0]?.lifecycle).toEqual({ autoConnect: true });
    store.syncHosts([]);
  });

  it("keeps an explicitly re-paired disabled host disconnected", async () => {
    const connection = makeHost().connections[0]!;
    const host = makeHost({
      lifecycle: { autoConnect: false },
      connections: [connection],
      preferredConnectionId: connection.id,
    });
    const storage = createMemoryHostRuntimeStorage({
      "@omp-desktop:daemon-registry": JSON.stringify([host]),
      "@omp-desktop:e2e": "1",
    });
    const pairClient = makeConnectedProbeClient(5);
    let pairCalls = 0;
    const store = new HostRuntimeStore({
      storage,
      deps: {
        createClient: () => {
          throw new Error("disabled host must not create a client");
        },
        connectToDaemon: async () => {
          pairCalls += 1;
          return {
            client: pairClient as unknown as DaemonClient,
            serverId: host.serverId,
            hostname: host.label,
          };
        },
        getClientId: async () => "cid_disabled_repair",
      },
    });
    await store.boot();

    const result = await store.probeAndUpsertConnection({ connection });

    expect(result.profile.lifecycle).toEqual({ autoConnect: false });
    expect(store.getHosts()[0]?.lifecycle).toEqual({ autoConnect: false });
    expect(store.getSnapshot(host.serverId)?.connectionStatus).toBe("offline");
    expect(pairCalls).toBe(1);
    expect(pairClient.isDisposed()).toBe(true);
    expect(pairClient.reconnectEnabledCalls).toContain(false);
    store.syncHosts([]);
  });

  it("tracks connection status transitions independently of agent panels", async () => {
    useHostRuntimeClock();
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: hostProfile.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    store.syncHosts([host]);
    await fakeClient.waitForFetches(1);
    await waitForDirectoryReady(store, host.serverId);
    await vi.advanceTimersByTimeAsync(1_500);

    const outageStartedAt = Date.now();
    fakeClient.setConnectionState({ status: "disconnected", reason: "transport closed" });
    expect(store.getConnectionStatusSince(host.serverId)).toBe(outageStartedAt);

    await vi.advanceTimersByTimeAsync(500);
    expect(store.getConnectionStatusSince(host.serverId)).toBe(outageStartedAt);

    const reconnectStartedAt = Date.now();
    fakeClient.setConnectionState({ status: "connected" });
    expect(store.getConnectionStatusSince(host.serverId)).toBe(reconnectStartedAt);

    store.syncHosts([]);
  });

  it("bootstraps agent directory subscription when host transitions online", async () => {
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: hostProfile.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    useSessionStore
      .getState()
      .initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    store.syncHosts([host]);

    await fakeClient.waitForFetches(1);
    await waitForDirectoryReady(store, host.serverId);

    expect(fakeClient.fetchAgentsCalls).toHaveLength(1);
    expect(fakeClient.fetchAgentsCalls[0]).toEqual({
      scope: "active",
      sort: [{ key: "updated_at", direction: "desc" }],
      subscribe: { subscriptionId: "app:srv_test" },
      page: { limit: 200 },
    });

    const snapshot = store.getSnapshot(host.serverId);
    expect(snapshot?.agentDirectoryStatus).toBe("ready");
    expect(snapshot?.hasEverLoadedAgentDirectory).toBe(true);

    await store.refreshAgentDirectory({ serverId: host.serverId });
    expect(fakeClient.fetchAgentsCalls[1]).toEqual({
      scope: "active",
      sort: [{ key: "updated_at", direction: "desc" }],
      page: { limit: 200 },
    });

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("owns the session replica for the registered host lifecycle", async () => {
    const host = makeHost({
      serverId: "srv_no_session",
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: hostProfile.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    store.syncHosts([host]);

    await fakeClient.waitForFetches(1);
    await waitForDirectoryReady(store, host.serverId);

    const session = useSessionStore.getState().sessions[host.serverId];
    expect(session?.client).toBe(fakeClient);
    expect(session?.clientGeneration).toBe(1);
    expect(fakeClient.fetchAgentsCalls).toHaveLength(1);
    expect(fakeClient.fetchAgentsCalls[0]).toEqual({
      scope: "active",
      sort: [{ key: "updated_at", direction: "desc" }],
      subscribe: { subscriptionId: "app:srv_no_session" },
      page: { limit: 200 },
    });

    store.syncHosts([]);
    expect(useSessionStore.getState().sessions[host.serverId]).toBeUndefined();
  });

  it("bootstraps legacy daemons from unscoped agents and creates path-backed workspaces", async () => {
    const host = makeHost({
      serverId: "srv_legacy_workspace_daemon",
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [
          makeFetchAgentsEntry({
            id: "agent-legacy",
            cwd: "/repo/legacy-app",
            updatedAt: "2026-06-18T12:00:00.000Z",
            title: "Legacy daemon agent",
          }),
        ],
        subscriptionId: "app:srv_legacy_workspace_daemon",
      }),
    );
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: hostProfile.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.updateSessionServerInfo(host.serverId, {
      serverId: host.serverId,
      hostname: null,
      version: "0.1.96",
    });
    store.syncHosts([host]);

    await fakeClient.waitForFetches(1);
    await waitForDirectoryReady(store, host.serverId);

    expect(fakeClient.fetchAgentsCalls).toEqual([
      {
        sort: [{ key: "updated_at", direction: "desc" }],
        subscribe: { subscriptionId: "app:srv_legacy_workspace_daemon" },
        page: { limit: 200 },
      },
    ]);
    const session = useSessionStore.getState().sessions[host.serverId];
    expect(session?.agents.get("agent-legacy")?.workspaceId).toBe("/repo/legacy-app");
    expect(Array.from(session?.workspaces.values() ?? [])).toEqual([
      expect.objectContaining({
        id: "/repo/legacy-app",
        workspaceDirectory: "/repo/legacy-app",
        name: "legacy-app",
      }),
    ]);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("drains legacy snapshot and buffered running transitions exactly once", async () => {
    const host = makeHost({
      serverId: "srv_legacy_transitions",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const pageTwo = new Deferred<Awaited<ReturnType<DaemonClient["fetchAgents"]>>>();
    const snapshotAgent = makeFetchAgentsEntry({
      id: "legacy-snapshot",
      cwd: "/legacy/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
    });
    const bufferedAgent = makeFetchAgentsEntry({
      id: "legacy-buffered",
      cwd: "/legacy/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
    });
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [
          { ...snapshotAgent, agent: { ...snapshotAgent.agent, status: "idle" } },
          { ...bufferedAgent, agent: { ...bufferedAgent.agent, status: "running" } },
        ],
        hasMore: true,
        nextCursor: "legacy-page-two",
      }),
      pageTwo.promise,
    );
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_legacy_transitions",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.updateSessionServerInfo(host.serverId, {
      serverId: host.serverId,
      hostname: null,
      version: "0.1.96",
    });
    sessionStore.setAgents(
      host.serverId,
      new Map([
        [
          "legacy-snapshot",
          { ...replicaAgent(snapshotAgent.agent, host.serverId), status: "running" },
        ],
        [
          "legacy-buffered",
          { ...replicaAgent(bufferedAgent.agent, host.serverId), status: "running" },
        ],
      ]),
    );
    sessionStore.setQueuedMessages(
      host.serverId,
      new Map([
        ["legacy-snapshot", [{ id: "legacy-snapshot-message", text: "snapshot", attachments: [] }]],
        ["legacy-buffered", [{ id: "legacy-buffered-message", text: "buffered", attachments: [] }]],
      ]),
    );
    store.syncHosts([host]);
    await fakeClient.waitForFetches(2);
    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...bufferedAgent.agent, status: "idle" },
      project: bufferedAgent.project,
    });
    pageTwo.resolve(makeFetchAgentsPayload({ entries: [] }));
    await waitForDirectoryReady(store, host.serverId);
    await fakeClient.waitForSentMessages(1);
    await vi.waitFor(() => {
      expect(
        useSessionStore.getState().sessions[host.serverId]?.queuedMessages.has("legacy-snapshot"),
      ).toBe(false);
    });
    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...snapshotAgent.agent, status: "running" },
      project: snapshotAgent.project,
    });
    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...snapshotAgent.agent, status: "idle" },
      project: snapshotAgent.project,
    });
    await fakeClient.waitForSentMessages(2);

    expect(fakeClient.sentAgentMessages.map(([agentId, text]) => [agentId, text])).toEqual([
      ["legacy-snapshot", "snapshot"],
      ["legacy-buffered", "buffered"],
    ]);
    expect(
      Array.from(useSessionStore.getState().sessions[host.serverId]?.agents.values() ?? []).map(
        ({ id, status, workspaceId }) => [id, status, workspaceId],
      ),
    ).toEqual([
      ["legacy-snapshot", "idle", "/legacy/repo"],
      ["legacy-buffered", "idle", "/legacy/repo"],
    ]);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("fetches all pages during bootstrap within the active agent scope", async () => {
    const host = makeHost({
      serverId: "srv_paged",
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [
          makeFetchAgentsEntry({
            id: "agent-recent",
            cwd: "/workspaces/paseo",
            updatedAt: "2026-03-04T12:00:00.000Z",
            title: "Recent agent",
          }),
        ],
        hasMore: true,
        nextCursor: "cursor-page-2",
        subscriptionId: "app:srv_paged",
      }),
      makeFetchAgentsPayload({
        entries: [
          makeFetchAgentsEntry({
            id: "agent-stale-attention",
            cwd: "/workspaces/paseo-pr67-review",
            updatedAt: "2026-02-20T08:00:00.000Z",
            title: "Needs triage",
            requiresAttention: true,
            attentionReason: "error",
          }),
        ],
        hasMore: false,
      }),
    );
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: hostProfile.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    useSessionStore
      .getState()
      .initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    store.syncHosts([host]);

    await fakeClient.waitForFetches(2);
    await waitForDirectoryReady(store, host.serverId);

    expect(fakeClient.fetchAgentsCalls).toHaveLength(2);
    expect(fakeClient.fetchAgentsCalls[0]).toEqual({
      scope: "active",
      sort: [{ key: "updated_at", direction: "desc" }],
      subscribe: { subscriptionId: "app:srv_paged" },
      page: { limit: 200 },
    });
    expect(fakeClient.fetchAgentsCalls[1]).toEqual({
      scope: "active",
      sort: [{ key: "updated_at", direction: "desc" }],
      page: { limit: 200, cursor: "cursor-page-2" },
    });

    const staleAgent =
      useSessionStore.getState().sessions[host.serverId]?.agents?.get("agent-stale-attention") ??
      null;
    expect(staleAgent?.requiresAttention).toBe(true);
    expect(staleAgent?.attentionReason).toBe("error");

    const snapshot = store.getSnapshot(host.serverId);
    expect(snapshot?.agentDirectoryStatus).toBe("ready");
    expect(snapshot?.hasEverLoadedAgentDirectory).toBe(true);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("replays agent updates received while a later bootstrap page is loading", async () => {
    const host = makeHost({
      serverId: "srv_paged_delta",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    let finishPageTwo!: (payload: Awaited<ReturnType<DaemonClient["fetchAgents"]>>) => void;
    const pageTwo = new Promise<Awaited<ReturnType<DaemonClient["fetchAgents"]>>>((resolve) => {
      finishPageTwo = resolve;
    });
    const pageOneAgent = makeFetchAgentsEntry({
      id: "agent-a",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
      title: "snapshot",
    });
    const recoveredAgent = makeFetchAgentsEntry({
      id: "agent-recovered",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
      title: "before refresh",
    });
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [pageOneAgent],
        hasMore: true,
        nextCursor: "page-two",
        subscriptionId: "app:srv_paged_delta",
      }),
      pageTwo,
    );
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_paged_delta",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.setAgents(
      host.serverId,
      new Map([[recoveredAgent.agent.id, replicaAgent(recoveredAgent.agent, host.serverId)]]),
    );
    sessionStore.setAgentTimelineCursor(
      host.serverId,
      new Map([[recoveredAgent.agent.id, { epoch: "epoch", startSeq: 10, endSeq: 20 }]]),
    );
    store.syncHosts([host]);
    await fakeClient.waitForFetches(2);

    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...pageOneAgent.agent, title: "live" },
      project: pageOneAgent.project,
    });
    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...recoveredAgent.agent, title: "recovered by delta" },
      project: recoveredAgent.project,
    });
    finishPageTwo(
      makeFetchAgentsPayload({
        entries: [
          makeFetchAgentsEntry({
            id: "agent-b",
            cwd: "/repo",
            updatedAt: "2026-07-12T09:00:00.000Z",
          }),
        ],
      }),
    );
    await waitForDirectoryReady(store, host.serverId);

    expect(
      Array.from(useSessionStore.getState().sessions[host.serverId]?.agents.values() ?? []).map(
        (agent) => [agent.id, agent.title],
      ),
    ).toEqual([
      ["agent-a", "live"],
      ["agent-b", null],
      ["agent-recovered", "recovered by delta"],
    ]);
    expect(
      useSessionStore
        .getState()
        .sessions[host.serverId]?.agentTimelineCursor.get(recoveredAgent.agent.id),
    ).toEqual({ epoch: "epoch", startSeq: 10, endSeq: 20 });

    const agentB = makeFetchAgentsEntry({
      id: "agent-b",
      cwd: "/repo",
      updatedAt: "2026-07-12T11:00:00.000Z",
      title: "immediate",
    });
    fakeClient.agentUpdate({ kind: "upsert", agent: agentB.agent, project: agentB.project });
    expect(useSessionStore.getState().sessions[host.serverId]?.agents.get("agent-b")?.title).toBe(
      "immediate",
    );
    fakeClient.agentUpdate({ kind: "remove", agentId: "agent-b" });
    expect(useSessionStore.getState().sessions[host.serverId]?.agents.has("agent-b")).toBe(false);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("applies agent updates received during initial directory bootstrap", async () => {
    const host = makeHost({
      serverId: "srv_pre_session",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const snapshotEntry = makeFetchAgentsEntry({
      id: "agent-pre-session",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
      title: "snapshot",
    });
    fakeClient.fetchAgentsResponses.push(makeFetchAgentsPayload({ entries: [snapshotEntry] }));
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_pre_session",
      },
    });

    store.syncHosts([host]);
    await fakeClient.waitForAgentUpdates();
    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...snapshotEntry.agent, title: "before-session" },
      project: snapshotEntry.project,
    });
    useSessionStore.getState().updateSessionServerInfo(host.serverId, {
      serverId: host.serverId,
      hostname: null,
      version: "test",
    });
    await fakeClient.waitForFetches(1);
    await waitForDirectoryReady(store, host.serverId);

    expect(
      useSessionStore.getState().sessions[host.serverId]?.agents.get("agent-pre-session")?.title,
    ).toBe("before-session");

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("rejects a superseded refresh without overwriting the newer replica", async () => {
    const host = makeHost({
      serverId: "srv_overlap",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    fakeClient.fetchAgentsResponses.push(makeFetchAgentsPayload({ entries: [] }));
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_overlap",
      },
    });
    useSessionStore
      .getState()
      .initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    store.syncHosts([host]);
    await fakeClient.waitForFetches(1);
    await waitForDirectoryReady(store, host.serverId);
    const olderPage = new Deferred<Awaited<ReturnType<DaemonClient["fetchAgents"]>>>();
    fakeClient.fetchAgentsResponses.push(olderPage.promise);
    const olderRefresh = store.refreshAgentDirectory({ serverId: host.serverId });
    await fakeClient.waitForFetches(2);
    const newerEntry = makeFetchAgentsEntry({
      id: "newer",
      cwd: "/repo",
      updatedAt: "2026-07-12T11:00:00.000Z",
    });
    fakeClient.fetchAgentsResponses.push(makeFetchAgentsPayload({ entries: [newerEntry] }));

    const newerRefresh = store.refreshAgentDirectory({ serverId: host.serverId });
    await fakeClient.waitForFetches(3);
    await newerRefresh;
    olderPage.resolve(
      makeFetchAgentsPayload({
        entries: [
          makeFetchAgentsEntry({
            id: "older",
            cwd: "/repo",
            updatedAt: "2026-07-12T09:00:00.000Z",
          }),
        ],
      }),
    );
    await expect(olderRefresh).rejects.toThrow();

    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...newerEntry.agent, title: "after cleanup" },
      project: newerEntry.project,
    });

    expect(
      Array.from(useSessionStore.getState().sessions[host.serverId]?.agents.values() ?? []).map(
        ({ id, title }) => [id, title],
      ),
    ).toEqual([["newer", "after cleanup"]]);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("replays inherited deltas when a superseding refresh fails", async () => {
    const host = makeHost({
      serverId: "srv_overlap_failure",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    fakeClient.fetchAgentsResponses.push(makeFetchAgentsPayload({ entries: [] }));
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_overlap_failure",
      },
    });
    useSessionStore
      .getState()
      .initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    store.syncHosts([host]);
    await fakeClient.waitForFetches(1);
    await waitForDirectoryReady(store, host.serverId);

    const olderPage = new Deferred<Awaited<ReturnType<DaemonClient["fetchAgents"]>>>();
    fakeClient.fetchAgentsResponses.push(olderPage.promise);
    const olderRefresh = store.refreshAgentDirectory({ serverId: host.serverId });
    await fakeClient.waitForFetches(2);
    const liveEntry = makeFetchAgentsEntry({
      id: "live-delta",
      cwd: "/repo",
      updatedAt: "2026-07-17T10:00:00.000Z",
      title: "preserved",
    });
    fakeClient.agentUpdate({ kind: "upsert", agent: liveEntry.agent, project: liveEntry.project });

    const newerPage = new Deferred<Awaited<ReturnType<DaemonClient["fetchAgents"]>>>();
    fakeClient.fetchAgentsResponses.push(newerPage.promise);
    const newerRefresh = store.refreshAgentDirectory({ serverId: host.serverId });
    await fakeClient.waitForFetches(3);
    newerPage.reject(new Error("newer refresh failed"));
    await expect(newerRefresh).rejects.toThrow("newer refresh failed");

    expect(
      useSessionStore.getState().sessions[host.serverId]?.agents.get("live-delta")?.title,
    ).toBe("preserved");

    olderPage.resolve(makeFetchAgentsPayload({ entries: [] }));
    await expect(olderRefresh).rejects.toThrow();
    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("rejects a refresh when the session generation changes before commit", async () => {
    const host = makeHost({
      serverId: "srv_stale_generation",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const existingEntry = makeFetchAgentsEntry({
      id: "existing",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
    });
    fakeClient.fetchAgentsResponses.push(makeFetchAgentsPayload({ entries: [existingEntry] }));
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_stale_generation",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    store.syncHosts([host]);
    await fakeClient.waitForFetches(1);
    await waitForDirectoryReady(store, host.serverId);
    const stalePage = new Deferred<Awaited<ReturnType<DaemonClient["fetchAgents"]>>>();
    fakeClient.fetchAgentsResponses.push(stalePage.promise);

    const refresh = store.refreshAgentDirectory({ serverId: host.serverId });
    await fakeClient.waitForFetches(2);
    sessionStore.updateSessionClient(host.serverId, fakeClient as unknown as DaemonClient, 2);
    stalePage.resolve(
      makeFetchAgentsPayload({
        entries: [
          makeFetchAgentsEntry({
            id: "stale",
            cwd: "/repo",
            updatedAt: "2026-07-12T11:00:00.000Z",
          }),
        ],
      }),
    );

    await expect(refresh).rejects.toThrow();
    expect(
      Array.from(useSessionStore.getState().sessions[host.serverId]?.agents.keys() ?? []),
    ).toEqual(["existing"]);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("drains queued messages once for snapshot and buffered running transitions", async () => {
    const host = makeHost({
      serverId: "srv_queued_transitions",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const pageTwo = new Deferred<Awaited<ReturnType<DaemonClient["fetchAgents"]>>>();
    const snapshotAgent = makeFetchAgentsEntry({
      id: "snapshot-transition",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
    });
    const bufferedAgent = makeFetchAgentsEntry({
      id: "buffered-transition",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
    });
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [
          { ...snapshotAgent, agent: { ...snapshotAgent.agent, status: "idle" } },
          { ...bufferedAgent, agent: { ...bufferedAgent.agent, status: "running" } },
        ],
        hasMore: true,
        nextCursor: "page-two",
      }),
      pageTwo.promise,
    );
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_queued_transitions",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.setAgents(
      host.serverId,
      new Map([
        [
          "snapshot-transition",
          { ...replicaAgent(snapshotAgent.agent, host.serverId), status: "running" },
        ],
        [
          "buffered-transition",
          { ...replicaAgent(bufferedAgent.agent, host.serverId), status: "running" },
        ],
      ]),
    );
    sessionStore.setFileExplorer(
      host.serverId,
      new Map([
        [
          "root:/repo",
          {
            requestScope: {},
            directories: new Map(),
            files: new Map(),
            refreshRevision: 0,
            isLoading: false,
            lastError: null,
            pendingRequest: null,
            currentPath: ".",
            history: ["."],
            lastVisitedPath: ".",
            selectedEntryPath: null,
          },
        ],
      ]),
    );
    sessionStore.setQueuedMessages(
      host.serverId,
      new Map([
        [
          "snapshot-transition",
          [{ id: "message-snapshot", text: "snapshot queued", attachments: [] }],
        ],
        [
          "buffered-transition",
          [{ id: "message-buffered", text: "buffered queued", attachments: [] }],
        ],
      ]),
    );
    store.syncHosts([host]);
    await fakeClient.waitForFetches(2);
    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...bufferedAgent.agent, status: "idle" },
      project: bufferedAgent.project,
    });
    pageTwo.resolve(makeFetchAgentsPayload({ entries: [] }));
    await waitForDirectoryReady(store, host.serverId);
    await fakeClient.waitForSentMessages(1);
    await vi.waitFor(() => {
      expect(
        useSessionStore
          .getState()
          .sessions[host.serverId]?.queuedMessages.has("snapshot-transition"),
      ).toBe(false);
    });
    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...snapshotAgent.agent, status: "running" },
      project: snapshotAgent.project,
    });
    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...snapshotAgent.agent, status: "idle" },
      project: snapshotAgent.project,
    });
    await fakeClient.waitForSentMessages(2);

    expect(fakeClient.sentAgentMessages.map(([agentId, text]) => [agentId, text])).toEqual([
      ["snapshot-transition", "snapshot queued"],
      ["buffered-transition", "buffered queued"],
    ]);
    await vi.waitFor(() => {
      expect(useSessionStore.getState().sessions[host.serverId]?.queuedMessages.size).toBe(0);
    });
    expect(
      useSessionStore.getState().sessions[host.serverId]?.fileExplorer.get("root:/repo")
        ?.refreshRevision,
    ).toBe(3);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it.each([
    ["before", false],
    ["after", false],
    ["after", true],
  ] as const)(
    "continues queued messages after normal completion with the submission ACK %s completion (new active turn: %s)",
    async (ackOrder, interveningTurn) => {
      const host = makeHost({
        serverId: `srv_queue_completion_${ackOrder}_${interveningTurn}`,
        connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
      });
      const fakeClient = new FakeDaemonClient();
      fakeClient.setConnectionState({ status: "connected" });
      const firstSend = new Deferred<void>();
      fakeClient.sendAgentMessageResponses.push(firstSend.promise);
      const entry = makeFetchAgentsEntry({
        id: "agent",
        cwd: "/repo",
        updatedAt: "2026-07-12T10:00:00.000Z",
      });
      const originalTurn = { turnId: "original-turn", startedAt: "2026-07-12T10:00:00.000Z" };
      fakeClient.fetchAgentsResponses.push(
        makeFetchAgentsPayload({
          entries: [
            { ...entry, agent: { ...entry.agent, status: "running", activeTurn: originalTurn } },
          ],
        }),
      );
      const store = new HostRuntimeStore({
        deps: {
          createClient: () => fakeClient as unknown as DaemonClient,
          connectToDaemon: async () => ({
            client: fakeClient as unknown as DaemonClient,
            serverId: host.serverId,
            hostname: null,
          }),
          getClientId: async () => `cid_queue_completion_${ackOrder}`,
        },
      });
      useSessionStore
        .getState()
        .initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
      useSessionStore.getState().updateSessionServerInfo(host.serverId, {
        serverId: host.serverId,
        hostname: null,
        version: null,
        features: { canonicalSubmittedPrompts: true },
      });
      store.syncHosts([host]);
      await vi.waitFor(() => {
        expect(store.getSnapshot(host.serverId)?.agentDirectoryStatus).toBe("ready");
        expect(store.getSnapshot(host.serverId)?.connectionStatus).toBe("online");
      });
      const messages = [
        { id: "B", text: "run B", attachments: [] },
        {
          id: "C",
          text: "run C",
          attachments: [
            {
              kind: "file" as const,
              attachment: {
                type: "uploaded_file" as const,
                id: "queued-file",
                fileName: "evidence.txt",
                mimeType: "text/plain",
                size: 42,
                path: "/uploads/evidence.txt",
              },
            },
          ],
        },
      ];
      useSessionStore.getState().setQueuedMessages(host.serverId, new Map([["agent", messages]]));
      expect(fakeClient.sentAgentMessages).toEqual([]);
      expect(
        useSessionStore.getState().sessions[host.serverId]?.agents.get("agent")?.activeTurn?.turnId,
      ).toBe("original-turn");

      let revision = 0;
      const update = (status: "running" | "idle", turnId: string | null) => {
        fakeClient.agentUpdate({
          kind: "upsert",
          agent: {
            ...entry.agent,
            status,
            updatedAt: new Date(Date.parse(entry.agent.updatedAt) + ++revision).toISOString(),
            activeTurn: turnId ? { turnId, startedAt: originalTurn.startedAt } : null,
          },
          project: entry.project,
        });
      };
      try {
        // Only production directory events drive the scheduler; no manual drain or reevaluation.
        update("idle", null);
        await vi.waitFor(() => expect(fakeClient.sentAgentMessages).toHaveLength(1));
        expect(fakeClient.sentAgentMessages[0]?.[1]).toBe("run B");
        update("running", "B-turn");
        if (ackOrder === "before") {
          firstSend.resolve();
          await vi.waitFor(() => {
            expect(
              useSessionStore
                .getState()
                .sessions[host.serverId]?.messageSubmissions.get("agent")?.[0]?.rpcSettled,
            ).toBe(true);
          });
        }
        expect(fakeClient.sentAgentMessages).toHaveLength(1);
        update("idle", null);
        update("idle", null);
        if (ackOrder === "after") {
          expect(fakeClient.sentAgentMessages).toHaveLength(1);
          if (interveningTurn) update("running", "intervening-turn");
          firstSend.resolve();
          if (interveningTurn) {
            await vi.waitFor(() => {
              expect(
                useSessionStore
                  .getState()
                  .sessions[host.serverId]?.messageSubmissions.get("agent")?.[0]?.rpcSettled,
              ).toBe(true);
            });
            expect(fakeClient.sentAgentMessages).toHaveLength(1);
            update("idle", null);
          }
        }
        await vi.waitFor(() => expect(fakeClient.sentAgentMessages).toHaveLength(2));
        update("running", "C-turn");
        update("idle", null);
        update("idle", null);
        await vi.waitFor(() => {
          expect(useSessionStore.getState().sessions[host.serverId]?.queuedMessages.size).toBe(0);
        });
        expect(fakeClient.sentAgentMessages.map(([, text]) => text)).toEqual(["run B", "run C"]);
        expect(fakeClient.sentAgentMessages[1]?.[2]?.attachments).toEqual([
          messages[1]!.attachments[0]!.attachment,
        ]);
        expect(
          fakeClient.sentAgentMessages.every(([, , options]) => !options?.activeTurnBehavior),
        ).toBe(true);
      } finally {
        firstSend.resolve();
        store.syncHosts([]);
        useSessionStore.getState().clearSession(host.serverId);
      }
    },
  );

  it.each(["running", "initializing", "pending-initialization"] as const)(
    "does not let a %s conversation block another conversation's pending messages",
    async (blockedState) => {
      const host = makeHost({ serverId: `srv_independent_queue_${blockedState}` });
      const fakeClient = new FakeDaemonClient();
      const store = new HostRuntimeStore();
      const sessionStore = useSessionStore.getState();
      const blocked = makeFetchAgentsEntry({
        id: "blocked",
        cwd: "/repo",
        updatedAt: "2026-07-12T10:00:00.000Z",
      });
      const ready = makeFetchAgentsEntry({
        id: "ready",
        cwd: "/repo",
        updatedAt: "2026-07-12T10:00:00.000Z",
      });
      sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
      sessionStore.setAgents(
        host.serverId,
        new Map([
          [
            "blocked",
            {
              ...replicaAgent(blocked.agent, host.serverId),
              status: blockedState === "pending-initialization" ? "idle" : blockedState,
            },
          ],
          ["ready", { ...replicaAgent(ready.agent, host.serverId), status: "idle" }],
        ]),
      );
      if (blockedState === "pending-initialization") {
        sessionStore.setInitializingAgents(host.serverId, new Map([["blocked", true]]));
      }
      const blockedMessage = { id: "blocked-1", text: "wait for my turn", attachments: [] };
      sessionStore.setQueuedMessages(
        host.serverId,
        new Map([
          ["blocked", [blockedMessage]],
          ["ready", [{ id: "ready-1", text: "run independently", attachments: [] }]],
        ]),
      );

      try {
        store.reevaluateQueuedAgentMessages(host.serverId);
        await vi.waitFor(() => {
          expect(fakeClient.sentAgentMessages).toEqual([
            [
              "ready",
              "run independently",
              expect.objectContaining({ images: [], attachments: [] }),
            ],
          ]);
        });
        expect(
          useSessionStore.getState().sessions[host.serverId]?.queuedMessages.get("blocked"),
        ).toEqual([blockedMessage]);
        expect(
          useSessionStore.getState().sessions[host.serverId]?.agents.get("blocked")?.status,
        ).toBe(blockedState === "pending-initialization" ? "idle" : blockedState);
      } finally {
        sessionStore.clearSession(host.serverId);
      }
    },
  );

  it("holds a cancelling conversation's queue without blocking independent conversations", async () => {
    const host = makeHost({ serverId: "srv_queue_cancellation" });
    const fakeClient = new FakeDaemonClient();
    const store = new HostRuntimeStore();
    const state = useSessionStore.getState();
    state.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    state.setQueuedMessages(
      host.serverId,
      new Map([
        ["stopping", [{ id: "stop-1", text: "after cleanup", attachments: [] }]],
        ["other", [{ id: "other-1", text: "independent work", attachments: [] }]],
      ]),
    );
    const requestId = state.beginAgentCancellation(host.serverId, "stopping");
    try {
      store.reevaluateQueuedAgentMessages(host.serverId);
      await fakeClient.waitForSentMessages(1);
      expect(fakeClient.sentAgentMessages.map(([id]) => id)).toEqual(["other"]);
      expect(state.getSession(host.serverId)?.queuedMessages.get("stopping")?.[0]?.id).toBe(
        "stop-1",
      );
      state.settleAgentCancellation(host.serverId, "stopping", requestId);
      store.reevaluateQueuedAgentMessages(host.serverId);
      await fakeClient.waitForSentMessages(2);
      expect(fakeClient.sentAgentMessages.map(([id]) => id)).toEqual(["other", "stopping"]);
    } finally {
      state.clearSession(host.serverId);
    }
  });

  it("waits for a manual submission's ACK, not its delayed timeline echo, before dispatching the queue", async () => {
    const host = makeHost({ serverId: "srv_queue_manual_ack" });
    const fakeClient = new FakeDaemonClient();
    const store = new HostRuntimeStore();
    const state = useSessionStore.getState();
    state.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    state.beginAgentMessageSubmission(
      host.serverId,
      "agent",
      createUserMessage({
        text: "manual first",
        clientMessageId: "manual-rpc",
        timestamp: new Date(0),
      }),
    );
    state.setQueuedMessages(
      host.serverId,
      new Map([
        [
          "agent",
          [
            {
              id: "next",
              text: "queued second",
              attachments: [],
            },
          ],
        ],
      ]),
    );
    try {
      store.reevaluateQueuedAgentMessages(host.serverId);
      expect(fakeClient.sentAgentMessages).toEqual([]);
      expect(state.getSession(host.serverId)?.queuedMessages.get("agent")?.[0]?.id).toBe("next");
      state.acceptAgentMessageSubmission(host.serverId, "agent", "manual-rpc");
      store.reevaluateQueuedAgentMessages(host.serverId);
      await fakeClient.waitForSentMessages(1);
      expect(fakeClient.sentAgentMessages[0]?.[1]).toBe("queued second");
      await vi.waitFor(() =>
        expect(state.getSession(host.serverId)?.queuedMessages.has("agent")).toBe(false),
      );
    } finally {
      state.clearSession(host.serverId);
    }
  });

  it("does not resend a cancellation-failed queue item when its runtime closes", async () => {
    const host = makeHost({ serverId: "srv_queue_manual_retry" });
    const fakeClient = new FakeDaemonClient();
    const store = new HostRuntimeStore();
    const state = useSessionStore.getState();
    state.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    const first = { id: "failed-1", text: "keep for manual retry", attachments: [] };
    const second = { id: "next-2", text: "keep behind first", attachments: [] };
    state.setQueuedMessages(host.serverId, new Map([["agent", [first, second]]]));
    const queue: QueueWriter = {
      read: (id) => state.getSession(host.serverId)?.queuedMessages.get(id) ?? [],
      write: (update) => state.setQueuedMessages(host.serverId, update),
    };
    fakeClient.sendAgentMessageFailures.push(
      Object.assign(new Error("cleanup pending"), {
        code: "agent_cancellation_unacknowledged",
      }),
    );
    try {
      store.drainQueuedAgentMessage(host.serverId, "agent");
      await vi.waitFor(() => expect(queue.read("agent")[0]?.requiresManualRetry).toBe(true));
      const entry = makeFetchAgentsEntry({
        id: "agent",
        cwd: "/repo",
        updatedAt: "2026-07-12T10:00:00.000Z",
      });
      state.setAgents(
        host.serverId,
        new Map([
          [
            "agent",
            {
              ...replicaAgent(entry.agent, host.serverId),
              status: "closed",
            },
          ],
        ]),
      );
      store.drainQueuedAgentMessage(host.serverId, "agent");
      store.reevaluateQueuedAgentMessages(host.serverId);
      expect(fakeClient.sentAgentMessages).toHaveLength(1);
      expect(queue.read("agent").map((item) => item.id)).toEqual([first.id, second.id]);
      await sendQueuedComposerMessageNow({
        agentId: "agent",
        messageId: first.id,
        queue,
        submitMessage: ({ text }) => fakeClient.sendAgentMessage("agent", text),
      });
      expect(fakeClient.sentAgentMessages.map(([, text]) => text)).toEqual([
        first.text,
        first.text,
      ]);
      expect(queue.read("agent").map((item) => item.id)).toEqual([second.id]);
    } finally {
      state.clearSession(host.serverId);
    }
  });

  it("continues each conversation independently while another submission is awaiting its ACK", async () => {
    const host = makeHost({ serverId: "srv_independent_ack" });
    const fakeClient = new FakeDaemonClient();
    const firstAck = new Deferred<void>();
    fakeClient.sendAgentMessageResponses.push(firstAck.promise);
    const store = new HostRuntimeStore();
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.setQueuedMessages(
      host.serverId,
      new Map([
        [
          "first",
          [
            { id: "first-1", text: "first one", attachments: [] },
            { id: "first-2", text: "first two", attachments: [] },
          ],
        ],
        [
          "second",
          [
            { id: "second-1", text: "second one", attachments: [] },
            { id: "second-2", text: "second two", attachments: [] },
          ],
        ],
      ]),
    );
    const sent = () => fakeClient.sentAgentMessages.map(([id, text]) => [id, text]);
    try {
      store.reevaluateQueuedAgentMessages(host.serverId);
      await vi.waitFor(() => {
        expect(sent()).toEqual([
          ["first", "first one"],
          ["second", "second one"],
        ]);
      });
      // Reevaluation is not a completion: neither conversation may submit its next item.
      store.reevaluateQueuedAgentMessages(host.serverId);
      expect(sent()).toEqual([
        ["first", "first one"],
        ["second", "second one"],
      ]);
      store.drainQueuedAgentMessage(host.serverId, "second");
      await vi.waitFor(() => {
        expect(sent()).toEqual([
          ["first", "first one"],
          ["second", "second one"],
          ["second", "second two"],
        ]);
      });
      // A fast first turn can finish before its ACK; only its own next item must wait.
      store.drainQueuedAgentMessage(host.serverId, "first");
      expect(
        useSessionStore.getState().sessions[host.serverId]?.queuedMessages.get("first")?.[0]?.id,
      ).toBe("first-2");
      firstAck.resolve();
      await vi.waitFor(() => {
        expect(sent()).toEqual([
          ["first", "first one"],
          ["second", "second one"],
          ["second", "second two"],
          ["first", "first two"],
        ]);
      });
    } finally {
      firstAck.resolve();
      sessionStore.clearSession(host.serverId);
    }
  });

  it("drains a reordered conversation in visible order without interrupting its active turn", async () => {
    const host = makeHost({ serverId: "srv_reordered_messages" });
    const fakeClient = new FakeDaemonClient();
    const store = new HostRuntimeStore();
    const sessionStore = useSessionStore.getState();
    const entry = makeFetchAgentsEntry({
      id: "agent",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
    });
    const activeTurn = { turnId: "original-turn", startedAt: new Date(0) };
    const running = {
      ...replicaAgent(entry.agent, host.serverId),
      status: "running" as const,
      activeTurn,
    };
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.setAgents(host.serverId, new Map([["agent", running]]));
    const messages = [
      { id: "A", text: "做 A", attachments: [] },
      { id: "B", text: "做 B", attachments: [] },
      {
        id: "C",
        text: "做 C",
        attachments: [
          {
            kind: "file" as const,
            attachment: {
              type: "uploaded_file" as const,
              id: "queued-file",
              fileName: "evidence.txt",
              mimeType: "text/plain",
              size: 42,
              path: "/uploads/evidence.txt",
            },
          },
        ],
      },
    ];
    sessionStore.setQueuedMessages(host.serverId, new Map([["agent", messages]]));
    const queue: QueueWriter = {
      read: (id) =>
        useSessionStore.getState().sessions[host.serverId]!.queuedMessages.get(id) ?? [],
      write: (update) => sessionStore.setQueuedMessages(host.serverId, update),
    };
    moveQueuedComposerMessageTo({
      agentId: "agent",
      messageId: "C",
      targetMessageId: "A",
      queue,
    });
    store.reevaluateQueuedAgentMessages(host.serverId);

    expect(queue.read("agent")).toEqual([messages[2], messages[0], messages[1]]);
    expect(fakeClient.sentAgentMessages).toEqual([]);
    expect(
      useSessionStore.getState().sessions[host.serverId]?.agents.get("agent")?.activeTurn,
    ).toBe(activeTurn);

    const send = fakeClient.sendAgentMessage.bind(fakeClient);
    fakeClient.sendAgentMessage = async (...args) => {
      sessionStore.setAgents(host.serverId, new Map([["agent", running]]));
      await send(...args);
    };
    for (const count of [1, 2, 3]) {
      sessionStore.setAgents(
        host.serverId,
        new Map([["agent", { ...running, status: "idle", activeTurn: null }]]),
      );
      await vi.waitFor(() => {
        store.drainQueuedAgentMessage(host.serverId, "agent");
        expect(fakeClient.sentAgentMessages).toHaveLength(count);
      });
    }

    expect(fakeClient.sentAgentMessages.map(([, text]) => text)).toEqual(["做 C", "做 A", "做 B"]);
    expect(fakeClient.sentAgentMessages[0]?.[2]?.attachments).toEqual([
      messages[2]!.attachments[0]!.attachment,
    ]);
    expect(queue.read("agent")).toEqual([]);
    moveQueuedComposerMessageTo({
      agentId: "agent",
      messageId: "B",
      targetMessageId: "C",
      queue,
    });
    store.reevaluateQueuedAgentMessages(host.serverId);
    expect(fakeClient.sentAgentMessages).toHaveLength(3);
    expect(queue.read("agent")).toEqual([]);
    sessionStore.clearSession(host.serverId);
  });

  it("submits an automatically drained message through the submission producer", async () => {
    const host = makeHost({ serverId: "srv_drain_submission" });
    const fakeClient = new FakeDaemonClient();
    const send = new Deferred<void>();
    fakeClient.sendAgentMessageResponses.push(send.promise);
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_drain_submission",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.updateSessionServerInfo(host.serverId, {
      serverId: host.serverId,
      hostname: null,
      version: null,
      features: { canonicalSubmittedPrompts: true },
    });
    sessionStore.setQueuedMessages(
      host.serverId,
      new Map([
        [
          "agent",
          [
            {
              id: "queued-with-attachment",
              text: "read this file",
              attachments: [
                {
                  kind: "workspace_file" as const,
                  path: "src/main.ts",
                  selection: { kind: "whole_file" as const },
                },
              ],
            },
          ],
        ],
      ]),
    );

    store.drainQueuedAgentMessage(host.serverId, "agent");
    await fakeClient.waitForSentMessages(1);

    // The row and the pending submission must exist while the RPC is still in flight —
    // the user sees their message and the working footer immediately, exactly as when
    // they press send.
    const session = useSessionStore.getState().sessions[host.serverId];
    const tail = session?.agentStreamTail.get("agent") ?? [];
    expect(tail).toHaveLength(1);
    expect(tail[0]).toMatchObject({
      kind: "user_message",
      text: "read this file",
      attachments: [{ type: "text", title: "main.ts", text: "Workspace file: src/main.ts" }],
    });
    expect(session?.messageSubmissions.get("agent")).toBeDefined();

    send.resolve();
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("retains the original queued message and attachments when completion precedes a failed ACK", async () => {
    const host = makeHost({
      serverId: "srv_failed_queue_drain",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const send = new Deferred<void>();
    fakeClient.sendAgentMessageResponses.push(send.promise);
    fakeClient.sendAgentMessageFailures.push(new Error("connection lost"));
    const entry = makeFetchAgentsEntry({
      id: "agent",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
    });
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [{ ...entry, agent: { ...entry.agent, status: "running" } }],
      }),
    );
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_failed_queue_drain",
      },
    });
    useSessionStore
      .getState()
      .initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    store.syncHosts([host]);
    await vi.waitFor(() => {
      expect(store.getSnapshot(host.serverId)?.agentDirectoryStatus).toBe("ready");
      expect(store.getSnapshot(host.serverId)?.connectionStatus).toBe("online");
    });
    const messages = [
      {
        id: "first",
        text: "retry me",
        attachments: [
          {
            kind: "workspace_file" as const,
            path: "src/main.ts",
            selection: { kind: "whole_file" as const },
          },
        ],
      },
      { id: "second", text: "keep me behind", attachments: [] },
    ];
    useSessionStore.getState().setQueuedMessages(host.serverId, new Map([["agent", messages]]));
    const update = (status: "idle" | "running", revision: number) => {
      fakeClient.agentUpdate({
        kind: "upsert",
        agent: {
          ...entry.agent,
          status,
          updatedAt: new Date(Date.parse(entry.agent.updatedAt) + revision).toISOString(),
        },
        project: entry.project,
      });
    };
    try {
      update("idle", 1);
      await vi.waitFor(() => expect(fakeClient.sentAgentMessages).toHaveLength(1));
      update("running", 2);
      update("idle", 3);
      send.resolve();
      await vi.waitFor(() => {
        const queue = useSessionStore
          .getState()
          .sessions[host.serverId]?.queuedMessages.get("agent");
        expect(queue).toEqual(messages);
        expect(queue?.[0]).toBe(messages[0]);
        expect(queue?.[0]?.attachments).toBe(messages[0]!.attachments);
      });
      expect(fakeClient.sentAgentMessages).toHaveLength(1);
    } finally {
      send.resolve();
      store.syncHosts([]);
      useSessionStore.getState().clearSession(host.serverId);
    }
  });

  it("does not retry a failed queued submission when another conversation completes", async () => {
    const host = makeHost({ serverId: "srv_independent_failure" });
    const fakeClient = new FakeDaemonClient();
    fakeClient.sendAgentMessageFailures.push(new Error("submission rejected"));
    const store = new HostRuntimeStore();
    const sessionStore = useSessionStore.getState();
    const failedMessage = { id: "failed-1", text: "keep for retry", attachments: [] };
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.setQueuedMessages(
      host.serverId,
      new Map([
        ["failed", [failedMessage]],
        ["other", [{ id: "other-1", text: "continue independently", attachments: [] }]],
      ]),
    );
    try {
      store.drainQueuedAgentMessage(host.serverId, "failed");
      await vi.waitFor(() => {
        expect(fakeClient.sentAgentMessages).toHaveLength(1);
        expect(
          useSessionStore.getState().sessions[host.serverId]?.queuedMessages.get("failed"),
        ).toEqual([failedMessage]);
      });
      store.drainQueuedAgentMessage(host.serverId, "other");
      await vi.waitFor(() => {
        expect(fakeClient.sentAgentMessages).toEqual([
          ["failed", "keep for retry", expect.anything()],
          ["other", "continue independently", expect.anything()],
        ]);
      });
      expect(
        useSessionStore.getState().sessions[host.serverId]?.queuedMessages.get("failed"),
      ).toEqual([failedMessage]);
    } finally {
      sessionStore.clearSession(host.serverId);
    }
  });

  it("serializes queued-message drains for the same agent", async () => {
    const host = makeHost({ serverId: "srv_serialized_queue_drain" });
    const fakeClient = new FakeDaemonClient();
    const send = new Deferred<void>();
    fakeClient.sendAgentMessageResponses.push(send.promise);
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_serialized_queue_drain",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.setQueuedMessages(
      host.serverId,
      new Map([["agent", [{ id: "first", text: "send once", attachments: [] }]]]),
    );

    store.drainQueuedAgentMessage(host.serverId, "agent");
    store.drainQueuedAgentMessage(host.serverId, "agent");
    await fakeClient.waitForSentMessages(1);
    expect(fakeClient.sentAgentMessages).toHaveLength(1);

    send.resolve();
    await vi.waitFor(() => {
      expect(
        useSessionStore.getState().sessions[host.serverId]?.queuedMessages.get("agent"),
      ).toBeUndefined();
    });
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("uses legacy GitHub attachments when draining a queue for an old daemon", async () => {
    const host = makeHost({ serverId: "srv_legacy_queue_attachment" });
    const fakeClient = new FakeDaemonClient();
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_legacy_queue_attachment",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.updateSessionServerInfo(host.serverId, {
      serverId: host.serverId,
      hostname: null,
      version: "0.1.105",
      features: { forgeSearch: false },
    });
    sessionStore.setQueuedMessages(
      host.serverId,
      new Map([
        [
          "agent",
          [
            {
              id: "queued-legacy-attachment",
              text: "review this",
              attachments: [
                {
                  kind: "github_pr" as const,
                  item: {
                    kind: "change_request" as const,
                    number: 42,
                    title: "Compatibility fix",
                    url: "https://github.com/acme/repo/pull/42",
                    state: "open" as const,
                    body: "Details",
                    labels: [],
                    baseRefName: "main",
                    headRefName: "fix",
                  },
                },
              ],
            },
          ],
        ],
      ]),
    );

    store.drainQueuedAgentMessage(host.serverId, "agent");
    await fakeClient.waitForSentMessages(1);

    expect(fakeClient.sentAgentMessages[0]?.[2]?.attachments).toEqual([
      {
        type: "github_pr",
        mimeType: "application/github-pr",
        number: 42,
        title: "Compatibility fix",
        url: "https://github.com/acme/repo/pull/42",
        body: "Details",
        baseRefName: "main",
        headRefName: "fix",
      },
    ]);
    sessionStore.clearSession(host.serverId);
  });

  it("applies buffered stale side effects from the accepted page agent", async () => {
    const host = makeHost({
      serverId: "srv_buffered_stale_side_effects",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const pageTwo = new Deferred<Awaited<ReturnType<DaemonClient["fetchAgents"]>>>();
    const base = makeFetchAgentsEntry({
      id: "stale-side-effects",
      cwd: "/repo",
      updatedAt: "2026-07-12T12:00:00.000Z",
      title: "newer page",
    });
    const pageAgent = {
      ...base.agent,
      status: "running" as const,
      lastUsage: { inputTokens: 10, outputTokens: 5 },
      pendingPermissions: [agentPermission("current-permission")],
    };
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [{ ...base, agent: pageAgent }],
        hasMore: true,
        nextCursor: "page-two",
      }),
      pageTwo.promise,
    );
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_buffered_stale_side_effects",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.setAgents(
      host.serverId,
      new Map([
        [
          pageAgent.id,
          replicaAgent({ ...pageAgent, updatedAt: "2026-07-12T10:00:00.000Z" }, host.serverId),
        ],
      ]),
    );
    sessionStore.setAgentLastActivity(pageAgent.id, new Date("2026-07-12T12:00:00.000Z"));
    sessionStore.flushAgentLastActivity();
    setAgentArchiving({
      queryClient,
      serverId: host.serverId,
      agentId: pageAgent.id,
      isArchiving: true,
    });
    store.syncHosts([host]);
    await fakeClient.waitForFetches(2);
    fakeClient.agentUpdate({
      kind: "upsert",
      agent: {
        ...pageAgent,
        status: "idle",
        title: "stale live",
        updatedAt: "2026-07-12T11:00:00.000Z",
        lastUsage: { inputTokens: 20, outputTokens: 8 },
        pendingPermissions: [agentPermission("stale-permission")],
        archivedAt: "2026-07-12T11:00:00.000Z",
      },
      project: base.project,
    });
    pageTwo.resolve(makeFetchAgentsPayload({ entries: [] }));
    await waitForDirectoryReady(store, host.serverId);
    sessionStore.flushAgentLastActivity();

    const state = useSessionStore.getState();
    const agent = state.sessions[host.serverId]?.agents.get(pageAgent.id);
    expect({
      title: agent?.title,
      status: agent?.status,
      usage: agent?.lastUsage,
      permissions: Array.from(state.sessions[host.serverId]?.pendingPermissions.values() ?? []).map(
        ({ request }) => request.id,
      ),
      archivePending: isAgentArchiving({
        queryClient,
        serverId: host.serverId,
        agentId: pageAgent.id,
      }),
      activity: state.agentLastActivity.get(pageAgent.id)?.toISOString(),
      sentMessages: fakeClient.sentAgentMessages.length,
    }).toEqual({
      title: "newer page",
      status: "running",
      usage: { inputTokens: 20, outputTokens: 8 },
      permissions: ["current-permission"],
      archivePending: true,
      activity: "2026-07-12T12:00:00.000Z",
      sentMessages: 0,
    });

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("re-subscribes agent directory updates after reconnect", async () => {
    const host = makeHost({
      serverId: "srv_resubscribe",
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: hostProfile.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    useSessionStore
      .getState()
      .initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    store.syncHosts([host]);

    await fakeClient.waitForFetches(1);
    await waitForDirectoryReady(store, host.serverId);

    fakeClient.setConnectionState({ status: "connected" });
    await Promise.resolve();
    await Promise.resolve();
    expect(fakeClient.fetchAgentsCalls).toHaveLength(1);

    fakeClient.setConnectionState({
      status: "disconnected",
      reason: "client_closed",
    });
    fakeClient.setConnectionState({ status: "connected" });

    await fakeClient.waitForFetches(2);
    await waitForDirectoryReady(store, host.serverId);

    expect(fakeClient.fetchAgentsCalls).toEqual([
      {
        scope: "active",
        sort: [{ key: "updated_at", direction: "desc" }],
        subscribe: { subscriptionId: "app:srv_resubscribe" },
        page: { limit: 200 },
      },
      {
        scope: "active",
        sort: [{ key: "updated_at", direction: "desc" }],
        subscribe: { subscriptionId: "app:srv_resubscribe" },
        page: { limit: 200 },
      },
    ]);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("refreshes the old workspace when a reconnect snapshot omits a running agent", async () => {
    const host = makeHost({
      serverId: "srv_reconnect_running_omission",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const runningEntry = makeFetchAgentsEntry({
      id: "agent",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
    });
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [
          {
            ...runningEntry,
            agent: { ...runningEntry.agent, status: "running" },
          },
        ],
        subscriptionId: "app:srv_reconnect_running_omission",
      }),
      makeFetchAgentsPayload({
        entries: [],
        subscriptionId: "app:srv_reconnect_running_omission",
      }),
    );
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: hostProfile.label ?? null,
        }),
        getClientId: async () => "cid_reconnect_running_omission",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    seedFileExplorer(host.serverId, ["root:/repo", "root:/other"]);
    store.syncHosts([host]);
    await fakeClient.waitForFetches(1);
    await waitForDirectoryReady(store, host.serverId);
    expect(fileExplorerRefreshRevision(host.serverId)).toBe(0);

    fakeClient.setConnectionState({ status: "disconnected", reason: "transport closed" });
    fakeClient.setConnectionState({ status: "connected" });

    await fakeClient.waitForFetches(2);
    await vi.waitFor(() => {
      expect(fileExplorerRefreshRevision(host.serverId)).toBe(1);
    });
    expect(fileExplorerRefreshRevision(host.serverId, "root:/other")).toBe(0);
    expect(useSessionStore.getState().sessions[host.serverId]?.agents.has("agent")).toBe(false);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("refreshes once when a timeline snapshot reports idle before the directory update", async () => {
    const host = makeHost({
      serverId: "srv_timeline_idle_refresh",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const runningEntry = makeFetchAgentsEntry({
      id: "agent",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
    });
    runningEntry.agent.workspaceId = "timeline-workspace";
    const idleAgent = {
      ...runningEntry.agent,
      status: "idle" as const,
      updatedAt: "2026-07-12T10:01:00.000Z",
    };
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [{ ...runningEntry, agent: { ...runningEntry.agent, status: "running" } }],
        subscriptionId: "app:srv_timeline_idle_refresh",
      }),
    );
    fakeClient.fetchAgentTimelineResponses.push(makeFetchAgentTimelinePayload(idleAgent));
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: hostProfile.label ?? null,
        }),
        getClientId: async () => "cid_timeline_idle_refresh",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    seedFileExplorer(host.serverId, ["workspace:timeline-workspace", "root:/other"]);
    store.syncHosts([host]);
    await fakeClient.waitForFetches(1);
    await waitForDirectoryReady(store, host.serverId);

    await store.fetchAgentTimeline(host.serverId, "agent", {
      direction: "tail",
      projection: "projected",
    });

    expect(fileExplorerRefreshRevision(host.serverId, "workspace:timeline-workspace")).toBe(1);
    expect(fileExplorerRefreshRevision(host.serverId, "root:/other")).toBe(0);
    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...idleAgent, updatedAt: "2026-07-12T10:02:00.000Z" },
      project: runningEntry.project,
    });
    expect(fileExplorerRefreshRevision(host.serverId, "workspace:timeline-workspace")).toBe(1);
    expect(fileExplorerRefreshRevision(host.serverId, "root:/other")).toBe(0);
    expect(useSessionStore.getState().sessions[host.serverId]?.agents.get("agent")?.status).toBe(
      "idle",
    );

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("refreshes the old workspace when a live update removes a running agent", async () => {
    const host = makeHost({
      serverId: "srv_live_running_removal",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const runningEntry = makeFetchAgentsEntry({
      id: "agent",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
    });
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [{ ...runningEntry, agent: { ...runningEntry.agent, status: "running" } }],
        subscriptionId: "app:srv_live_running_removal",
      }),
    );
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: hostProfile.label ?? null,
        }),
        getClientId: async () => "cid_live_running_removal",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    seedFileExplorer(host.serverId, ["root:/repo", "root:/other"]);
    store.syncHosts([host]);
    await fakeClient.waitForFetches(1);
    await waitForDirectoryReady(store, host.serverId);

    fakeClient.agentUpdate({ kind: "remove", agentId: "agent" });

    expect(fileExplorerRefreshRevision(host.serverId)).toBe(1);
    expect(fileExplorerRefreshRevision(host.serverId, "root:/other")).toBe(0);
    expect(useSessionStore.getState().sessions[host.serverId]?.agents.has("agent")).toBe(false);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("replaces stale active session state when active bootstrap omits an agent", async () => {
    const host = makeHost({
      serverId: "srv_archived_rehydrate",
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [],
        subscriptionId: "app:srv_archived_rehydrate",
      }),
    );
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: hostProfile.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    useSessionStore
      .getState()
      .initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    useSessionStore.getState().setAgents(host.serverId, () => {
      const stale = makeFetchAgentsEntry({
        id: "agent-archived",
        cwd: "/workspaces/paseo",
        updatedAt: "2026-03-30T15:29:00.000Z",
        archivedAt: null,
        title: "Stale active copy",
      }).agent;
      const staleAgent: Agent = {
        ...stale,
        activeTurn: stale.activeTurn
          ? {
              turnId: stale.activeTurn.turnId,
              startedAt: stale.activeTurn.startedAt ? new Date(stale.activeTurn.startedAt) : null,
            }
          : null,
        serverId: host.serverId,
        createdAt: new Date(stale.createdAt),
        updatedAt: new Date(stale.updatedAt),
        lastUserMessageAt: null,
        lastActivityAt: new Date(stale.updatedAt),
        archivedAt: stale.archivedAt ? new Date(stale.archivedAt) : null,
        attentionTimestamp: stale.attentionTimestamp ? new Date(stale.attentionTimestamp) : null,
        parentAgentId: null,
      };
      return new Map([[stale.id, staleAgent]]);
    });

    store.syncHosts([host]);

    await fakeClient.waitForFetches(1);
    await waitForDirectoryReady(store, host.serverId);

    expect(useSessionStore.getState().sessions[host.serverId]?.agents.has("agent-archived")).toBe(
      false,
    );

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("records unavailable startup probes when no connection can be established", async () => {
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => {
          throw new Error("create client failed");
        },
        connectToDaemon: async () => {
          throw new Error("probe unavailable");
        },
        getClientId: async () => "cid_test_runtime",
      },
    });

    store.syncHosts([host]);
    let snapshot = store.getSnapshot(host.serverId);
    const timeoutAt = Date.now() + 100;
    while (
      snapshot?.probeByConnectionId.get("direct:lan:6767")?.status !== "unavailable" &&
      Date.now() < timeoutAt
    ) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      snapshot = store.getSnapshot(host.serverId);
    }

    expect(snapshot?.connectionStatus).toBe("connecting");
    expect(snapshot?.lastError).toBeNull();
    expect(snapshot?.probeByConnectionId.get("direct:lan:6767")).toEqual({
      status: "unavailable",
      latencyMs: null,
    });
  });

  it("renameHost updates label in memory", async () => {
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ host }) => ({
          client: makeConnectedProbeClient(5) as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: host.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    // upsertDirectConnection goes through setHostsAndSync, which both sets
    // this.hosts and syncs controllers — matching the real init path.
    await store.upsertDirectConnection({
      serverId: "srv_rename",
      endpoint: "lan:6767",
      label: "old name",
    });
    expect(store.getHosts().find((h) => h.serverId === "srv_rename")?.label).toBe("old name");

    // persistHosts may throw in test env (no AsyncStorage/window), but the
    // in-memory state should still be updated by setHostsAndSync.
    await store.renameHost("srv_rename", "new name").catch(() => undefined);

    const renamed = store.getHosts().find((h) => h.serverId === "srv_rename");
    expect(renamed?.label).toBe("new name");

    store.syncHosts([]);
  });

  it("preserves a manual host rename when desktop status re-advertises the daemon hostname", async () => {
    const advertisedHostname = "macbook-pro.local";
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ host }) => ({
          client: makeConnectedProbeClient(5) as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: advertisedHostname,
        }),
        getClientId: async () => "cid_test_runtime",
      },
      storage: createMemoryHostRuntimeStorage(),
    });

    try {
      await store.upsertConnectionFromListen({
        listenAddress: "127.0.0.1:6767",
        serverId: "srv_desktop",
        hostname: advertisedHostname,
      });
      await store.renameHost("srv_desktop", "mac-dev");

      await store.upsertConnectionFromListen({
        listenAddress: "127.0.0.1:6767",
        serverId: "srv_desktop",
        hostname: advertisedHostname,
      });

      expect(store.getHosts().find((h) => h.serverId === "srv_desktop")?.label).toBe("mac-dev");
    } finally {
      store.syncHosts([]);
    }
  });

  it("connects a ready local daemon before the offline probe backoff expires", async () => {
    useHostRuntimeClock();
    const local = connectionFromListen("127.0.0.1:6767")!;
    const host = makeHost({ connections: [local], preferredConnectionId: local.id });
    const client = new FakeDaemonClient();
    let probeCalls = 0;
    const store = new HostRuntimeStore({
      storage: createMemoryHostRuntimeStorage({
        "@omp-desktop:daemon-registry": JSON.stringify([host]),
        "@omp-desktop:e2e": "1",
      }),
      deps: {
        createClient: () => client as unknown as DaemonClient,
        connectToDaemon: async () => {
          probeCalls += 1;
          throw new Error("daemon not ready yet");
        },
        getClientId: async () => "cid_ready_backoff",
      },
    });
    await store.boot();
    try {
      await store.runProbeCycleNow(host.serverId);
      expect(store.getSnapshot(host.serverId)?.probeByConnectionId.get(local.id)?.status).toBe(
        "unavailable",
      );
      const probesBeforeReady = probeCalls;
      const readyAt = performance.now();
      const service = new DaemonStartService({
        store,
        startDesktopDaemon: async () => makeDesktopDaemonStatus(host.serverId),
      });

      expect(await service.start()).toEqual({ ok: true });

      expect(performance.now()).toBe(readyAt);
      expect(probeCalls).toBe(probesBeforeReady);
      expect(client.connectCalls).toBe(1);
      expect(store.getSnapshot(host.serverId)).toMatchObject({
        activeConnectionId: local.id,
        connectionStatus: "online",
        client,
      });
    } finally {
      store.syncHosts([]);
    }
  });

  it.each([
    { listen: "127.0.0.1:6767", staleLocalFails: false },
    { listen: "127.0.0.1:6771", staleLocalFails: true },
  ])(
    "connects ready $listen without waiting for old local and relay probes",
    async ({ listen, staleLocalFails }) => {
      const local = connectionFromListen("127.0.0.1:6767")!;
      const readyLocal = connectionFromListen(listen)!;
      const relay = makeHost().connections[1]!;
      const host = makeHost({ connections: [local, relay], preferredConnectionId: relay.id });
      const localGate = createDeferred<void>();
      const relayGate = createDeferred<void>();
      const staleClients: FakeDaemonClient[] = [];
      const client = new FakeDaemonClient();
      const activatedConnections: HostConnection[] = [];
      const store = new HostRuntimeStore({
        storage: createMemoryHostRuntimeStorage({
          "@omp-desktop:daemon-registry": JSON.stringify([host]),
          "@omp-desktop:e2e": "1",
        }),
        deps: {
          createClient: ({ connection }) => {
            activatedConnections.push(connection);
            return client as unknown as DaemonClient;
          },
          connectToDaemon: async ({ host: profile, connection }) => {
            await (connection.type === "relay" ? relayGate.promise : localGate.promise);
            if (connection.type !== "relay" && staleLocalFails) {
              throw new Error("stale local startup failure");
            }
            const staleClient = makeConnectedProbeClient(1);
            staleClients.push(staleClient);
            return {
              client: staleClient as unknown as DaemonClient,
              serverId: profile.serverId,
              hostname: profile.label,
            };
          },
          getClientId: async () => "cid_ready_inflight",
        },
      });
      await store.boot();
      const oldCycle = store.runProbeCycleNow(host.serverId);
      let oldCycleSettled = false;
      void oldCycle.then(() => {
        oldCycleSettled = true;
      });
      try {
        const service = new DaemonStartService({
          store,
          startDesktopDaemon: async () => makeDesktopDaemonStatus(host.serverId, listen),
        });

        expect(await service.start()).toEqual({ ok: true });

        expect(oldCycleSettled).toBe(false);
        expect(activatedConnections).toMatchObject([readyLocal]);
        expect(store.getHosts()[0]).toMatchObject({
          label: host.label,
          preferredConnectionId: relay.id,
          connections: listen === "127.0.0.1:6767" ? [local, relay] : [local, relay, readyLocal],
        });
        const readySnapshot = store.getSnapshot(host.serverId)!;
        expect(readySnapshot).toMatchObject({
          activeConnectionId: readyLocal.id,
          connectionStatus: "online",
          client,
        });

        localGate.resolve();
        relayGate.resolve();
        await oldCycle;

        expect(store.getSnapshot(host.serverId)).toMatchObject({
          activeConnectionId: readyLocal.id,
          connectionStatus: "online",
          client,
          clientGeneration: readySnapshot.clientGeneration,
          connectionEpoch: readySnapshot.connectionEpoch,
          lastError: null,
        });
        expect(staleClients.every((staleClient) => staleClient.isDisposed())).toBe(true);
        expect(client.closeCalls).toBe(0);
      } finally {
        store.syncHosts([]);
        localGate.resolve();
        relayGate.resolve();
        await oldCycle;
      }
    },
  );

  it("adds the ready local endpoint while preserving a disabled relay host", async () => {
    const relay = makeHost().connections[1]!;
    const host = makeHost({
      label: "My disabled desktop",
      lifecycle: { autoConnect: false },
      connections: [relay],
      preferredConnectionId: relay.id,
    });
    let connectionAttempts = 0;
    const storage = createMemoryHostRuntimeStorage({
      "@omp-desktop:daemon-registry": JSON.stringify([host]),
      "@omp-desktop:e2e": "1",
    });
    const store = new HostRuntimeStore({
      storage,
      deps: {
        createClient: () => {
          connectionAttempts += 1;
          return new FakeDaemonClient() as unknown as DaemonClient;
        },
        connectToDaemon: async () => {
          connectionAttempts += 1;
          throw new Error("disabled host must not connect");
        },
        getClientId: async () => "cid_ready_disabled",
      },
    });
    await store.boot();
    try {
      const service = new DaemonStartService({
        store,
        startDesktopDaemon: async () => makeDesktopDaemonStatus(host.serverId),
      });

      expect(await service.start()).toEqual({ ok: true });

      expect(connectionAttempts).toBe(0);
      expect(store.getSnapshot(host.serverId)).toMatchObject({
        connectionStatus: "offline",
        activeConnectionId: null,
        client: null,
      });
      expect(store.getHosts()[0]).toMatchObject({
        label: host.label,
        appearance: host.appearance,
        lifecycle: { autoConnect: false },
        preferredConnectionId: relay.id,
        connections: [relay, connectionFromListen("127.0.0.1:6767")],
      });
      const persisted = JSON.parse((await storage.getItem("@omp-desktop:daemon-registry"))!);
      expect(persisted[0].lifecycle).toEqual({ autoConnect: false });
    } finally {
      store.syncHosts([]);
    }
  });

  it("keeps an online relay client when readiness adds or changes the local listen address", async () => {
    const relay = makeHost().connections[1]!;
    const host = makeHost({ connections: [relay], preferredConnectionId: relay.id });
    const relayClient = makeConnectedProbeClient(30);
    const store = new HostRuntimeStore({
      storage: createMemoryHostRuntimeStorage({
        "@omp-desktop:daemon-registry": JSON.stringify([host]),
        "@omp-desktop:e2e": "1",
      }),
      deps: {
        createClient: () => {
          throw new Error("online relay must not be replaced");
        },
        connectToDaemon: async ({ host: profile, connection }) => {
          if (connection.type !== "relay") throw new Error("local probe unavailable");
          return {
            client: relayClient as unknown as DaemonClient,
            serverId: profile.serverId,
            hostname: profile.label,
          };
        },
        getClientId: async () => "cid_ready_online",
      },
    });
    await store.boot();
    try {
      await store.runProbeCycleNow(host.serverId);
      const onlineSnapshot = store.getSnapshot(host.serverId)!;
      expect(onlineSnapshot.connectionStatus).toBe("online");

      for (const listen of ["127.0.0.1:6767", "127.0.0.1:6771", "127.0.0.1:6771"]) {
        const service = new DaemonStartService({
          store,
          startDesktopDaemon: async () => makeDesktopDaemonStatus(host.serverId, listen),
        });
        expect(await service.start()).toEqual({ ok: true });
        expect(store.getSnapshot(host.serverId)).toMatchObject({
          activeConnectionId: relay.id,
          connectionStatus: "online",
          client: relayClient,
          clientGeneration: onlineSnapshot.clientGeneration,
          connectionEpoch: onlineSnapshot.connectionEpoch,
          lastOnlineAt: onlineSnapshot.lastOnlineAt,
        });
        expect(relayClient.closeCalls).toBe(0);
      }
      expect(store.getHosts()[0]?.connections).toEqual([
        relay,
        connectionFromListen("127.0.0.1:6767"),
        connectionFromListen("127.0.0.1:6771"),
      ]);
    } finally {
      store.syncHosts([]);
    }
  });

  it.each(["127.0.0.1:6767", "unix:///test/daemon.sock", "pipe://test-daemon"])(
    "activates a new desktop host using the ready local endpoint %s",
    async (listen) => {
      const client = new FakeDaemonClient();
      const store = new HostRuntimeStore({
        storage: createMemoryHostRuntimeStorage(),
        deps: {
          createClient: () => client as unknown as DaemonClient,
          connectToDaemon: async () => {
            throw new Error("startup probe completed before readiness");
          },
          getClientId: async () => "cid_ready_new",
        },
      });
      try {
        const service = new DaemonStartService({
          store,
          startDesktopDaemon: async () => makeDesktopDaemonStatus("srv_desktop", listen),
        });

        expect(await service.start()).toEqual({ ok: true });

        expect(store.getHosts()).toMatchObject([
          {
            serverId: "srv_desktop",
            label: "desktop-hostname",
            connections: [connectionFromListen(listen)],
          },
        ]);
        expect(store.getSnapshot("srv_desktop")).toMatchObject({
          connectionStatus: "online",
          activeConnectionId: connectionFromListen(listen)!.id,
          client,
        });
        expect(client.connectCalls).toBe(1);
      } finally {
        store.syncHosts([]);
      }
    },
  );

  it("keeps the ready local client for its normal reconnect after a connection failure", async () => {
    const client = new FakeDaemonClient();
    client.connect = async () => {
      client.connectCalls += 1;
      client.setConnectionState({ status: "disconnected", reason: "connection refused" });
      throw new Error("connection refused");
    };
    const store = new HostRuntimeStore({
      storage: createMemoryHostRuntimeStorage(),
      deps: {
        createClient: () => client as unknown as DaemonClient,
        connectToDaemon: async () => {
          throw new Error("daemon not ready yet");
        },
        getClientId: async () => "cid_ready_reconnect",
      },
    });
    try {
      const service = new DaemonStartService({
        store,
        startDesktopDaemon: async () => makeDesktopDaemonStatus("srv_desktop"),
      });

      expect(await service.start()).toEqual({ ok: true });

      const failedSnapshot = store.getSnapshot("srv_desktop")!;
      expect(failedSnapshot).toMatchObject({
        connectionStatus: "error",
        lastError: "connection refused",
        client,
      });
      expect(client.reconnectEnabledCalls).not.toContain(false);

      client.setConnectionState({ status: "connected" });

      expect(store.getSnapshot("srv_desktop")).toMatchObject({
        connectionStatus: "online",
        lastError: null,
        client,
        clientGeneration: failedSnapshot.clientGeneration,
      });
      expect(client.connectCalls).toBe(1);
    } finally {
      store.syncHosts([]);
    }
  });

  it("upsertDirectConnection stores SSL and password settings", async () => {
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ host }) => ({
          client: makeConnectedProbeClient(5) as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: host.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    await store.upsertDirectConnection({
      serverId: "srv_tls_password",
      endpoint: "example.paseo.test:7443",
      useTls: true,
      password: "shared-secret",
      label: "tls host",
    });

    const host = store.getHosts().find((entry) => entry.serverId === "srv_tls_password");
    expect(host?.connections).toEqual([
      {
        id: "direct:example.paseo.test:7443",
        type: "directTcp",
        endpoint: "example.paseo.test:7443",
        useTls: true,
        password: "shared-secret",
      },
    ]);

    store.syncHosts([]);
  });

  it("probeAndUpsertConnection learns the real server id before storing a direct host", async () => {
    const connection: HostConnection = {
      id: "direct:lan:6767",
      type: "directTcp",
      endpoint: "lan:6767",
    };
    const probeClient = makeConnectedProbeClient(5);
    const seenProbeHosts: string[] = [];
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ host, connection: probedConnection }) => {
          seenProbeHosts.push(host.serverId);
          expect(probedConnection).toEqual(connection);
          return {
            client: probeClient as unknown as DaemonClient,
            serverId: "srv_real_direct",
            hostname: "mbp",
          };
        },
        getClientId: async () => "cid_test_runtime",
      },
    });

    const result = await store.probeAndUpsertConnection({ connection });

    expect(result.serverId).toBe("srv_real_direct");
    expect(result.hostname).toBe("mbp");
    expect(seenProbeHosts).toEqual([""]);
    expect(probeClient.isDisposed()).toBe(false);
    expect(store.getHosts()).toMatchObject([
      {
        serverId: "srv_real_direct",
        label: "mbp",
        connections: [connection],
      },
    ]);

    store.syncHosts([]);
  });

  it("probeAndUpsertConnection replaces a matching placeholder host with the real server id", async () => {
    const connection: HostConnection = {
      id: "direct:lan:6767",
      type: "directTcp",
      endpoint: "lan:6767",
    };
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: makeConnectedProbeClient(5) as unknown as DaemonClient,
          serverId: "srv_real_direct",
          hostname: "mbp",
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });
    (
      store as unknown as {
        hosts: HostProfile[];
      }
    ).hosts = [
      makeHost({
        serverId: "local:lan:6767",
        label: "local:lan:6767",
        connections: [connection],
        preferredConnectionId: connection.id,
      }),
    ];

    await store.probeAndUpsertConnection({ connection });

    expect(store.getHosts().map((host) => host.serverId)).toEqual(["srv_real_direct"]);
    expect(store.getHosts()[0]?.label).toBe("mbp");

    store.syncHosts([]);
  });

  it("uses the advertised hostname when adding a relay host from a pairing offer", async () => {
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ host }) => ({
          client: makeConnectedProbeClient(5) as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: host.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    await store.upsertConnectionFromOffer(makeOffer(), "mbp");

    const pairedHost = store.getHosts().find((host) => host.serverId === "srv_offer");
    expect(pairedHost?.label).toBe("mbp");

    store.syncHosts([]);
  });

  it("stores relay TLS from a pairing offer", async () => {
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ host }) => ({
          client: makeConnectedProbeClient(5) as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: host.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    await store.upsertConnectionFromOffer(
      makeOffer({
        relay: {
          endpoint: "relay.example.com:443",
          useTls: true,
        },
      }),
      "tls relay",
    );

    const pairedHost = store.getHosts().find((host) => host.serverId === "srv_offer");
    expect(pairedHost?.connections).toEqual([
      {
        id: "relay:wss:relay.example.com:443",
        type: "relay",
        relayEndpoint: "relay.example.com:443",
        useTls: true,
        daemonPublicKeyB64: "pk_test_offer",
      },
    ]);

    store.syncHosts([]);
  });

  it("uses TLS for old pairing URLs that omit relay TLS on port 443", async () => {
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ host }) => ({
          client: makeConnectedProbeClient(5) as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: host.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });
    const oldPairingUrl = encodeOfferUrl({
      v: 2,
      serverId: "srv_offer",
      daemonPublicKeyB64: "pk_test_offer",
      relay: { endpoint: "relay.paseo.sh:443" },
    });

    await store.upsertConnectionFromOfferUrl(oldPairingUrl, "old relay");

    const pairedHost = store.getHosts().find((host) => host.serverId === "srv_offer");
    expect(pairedHost?.connections).toEqual([
      {
        id: "relay:wss:relay.paseo.sh:443",
        type: "relay",
        relayEndpoint: "relay.paseo.sh:443",
        useTls: true,
        daemonPublicKeyB64: "pk_test_offer",
      },
    ]);

    store.syncHosts([]);
  });

  it("preserves the existing host label when re-pairing an existing relay host", async () => {
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ host }) => ({
          client: makeConnectedProbeClient(5) as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: host.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
      storage: createMemoryHostRuntimeStorage(),
    });

    await store.upsertRelayConnection({
      serverId: "srv_offer",
      relayEndpoint: "relay.paseo.sh:443",
      daemonPublicKeyB64: "pk_test_offer",
      label: "Custom name",
    });

    await store.upsertConnectionFromOffer(makeOffer(), "mbp");

    const pairedHost = store.getHosts().find((host) => host.serverId === "srv_offer");
    expect(pairedHost?.label).toBe("Custom name");

    store.syncHosts([]);
  });
});

describe("readInitialDaemonConnectionHint", () => {
  it("returns null when no hint is present", () => {
    expect(readInitialDaemonConnectionHint({ isWebRuntime: true })).toBeNull();
  });

  it("parses a valid listen-only hint", () => {
    (globalThis as Record<string, unknown>).__PASEO_INITIAL_DAEMON_CONNECTION__ = {
      listen: "localhost:6767",
    };
    expect(readInitialDaemonConnectionHint({ isWebRuntime: true })).toEqual({
      listen: "localhost:6767",
      useTls: false,
    });
  });

  it("preserves useTls when explicitly true", () => {
    (globalThis as Record<string, unknown>).__PASEO_INITIAL_DAEMON_CONNECTION__ = {
      listen: "paseo.example.com:443",
      useTls: true,
    };
    expect(readInitialDaemonConnectionHint({ isWebRuntime: true })).toEqual({
      listen: "paseo.example.com:443",
      useTls: true,
    });
  });

  it("ignores invalid shapes", () => {
    (globalThis as Record<string, unknown>).__PASEO_INITIAL_DAEMON_CONNECTION__ = "localhost:6767";
    expect(readInitialDaemonConnectionHint({ isWebRuntime: true })).toBeNull();

    (globalThis as Record<string, unknown>).__PASEO_INITIAL_DAEMON_CONNECTION__ = {
      useTls: true,
    };
    expect(readInitialDaemonConnectionHint({ isWebRuntime: true })).toBeNull();
  });
});

describe("HostRuntimeStore initial connection hint bootstrap", () => {
  it("bootstraps the explicit initial connection hint", async () => {
    const seenProbes: { endpoint: string; useTls?: boolean }[] = [];
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ connection }) => {
          if (connection.type === "directTcp") {
            seenProbes.push({ endpoint: connection.endpoint, useTls: connection.useTls });
          }
          return {
            client: makeConnectedProbeClient(5) as unknown as DaemonClient,
            serverId: "srv_hint",
            hostname: "hint host",
          };
        },
        getClientId: async () => "cid_test_runtime",
        readInitialConnectionHint: () => ({
          listen: "daemon-origin:6767",
          useTls: true,
        }),
      },
      storage: createMemoryHostRuntimeStorage(),
    });

    const hostAdded = onceHostListMatches(store, () => store.getHosts().length > 0);
    store.boot();
    await hostAdded;

    expect(seenProbes).toContainEqual({ endpoint: "daemon-origin:6767", useTls: true });
    const host = store.getHosts()[0];
    expect(host?.serverId).toBe("srv_hint");
    expect(host?.connections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ endpoint: "daemon-origin:6767", useTls: true }),
      ]),
    );

    store.syncHosts([]);
  });

  it("boots standalone Web without probing localhost or the static asset origin", async () => {
    const seenProbes: { endpoint: string; useTls?: boolean }[] = [];
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ connection }) => {
          if (connection.type === "directTcp") {
            seenProbes.push({ endpoint: connection.endpoint, useTls: connection.useTls });
          }
          throw new Error("probe unavailable");
        },
        getClientId: async () => "cid_test_runtime",
        readInitialConnectionHint: () => null,
      },
      storage: createMemoryHostRuntimeStorage(),
    });

    (globalThis as { window?: unknown }).window = {
      location: { host: "metro-host:8081", protocol: "http:" },
    };
    await store.boot();

    expect(seenProbes).toEqual([]);
    expect(store.isHostRegistryLoaded()).toBe(true);
    expect(store.getHosts()).toHaveLength(0);
  });
});
