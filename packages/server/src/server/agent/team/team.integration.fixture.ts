import { randomUUID } from "node:crypto";
import { EventEmitter, on } from "node:events";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { expect } from "vitest";
import type { TeamRequest, TeamSetup, TeamView } from "@omp-desktop/protocol/agent-team";
import type { SessionOutboundMessage } from "../../messages.js";
import {
  createDaemonTestContext,
  type DaemonTestContext,
} from "../../test-utils/daemon-test-context.js";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import { createTestAgentClients } from "../../test-utils/fake-agent-client.js";
import { OmpAgentClient } from "../providers/omp/agent.js";
import type { AgentManager } from "../agent-manager.js";
import type {
  AgentCapabilityFlags,
  AgentClient,
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentPersistenceHandle,
  AgentPromptInput,
  AgentRunOptions,
  AgentRunResult,
  AgentRuntimeInfo,
  AgentSession,
  AgentSessionConfig,
  AgentStreamEvent,
  ProviderCatalog,
} from "../agent-sdk-types.js";
import type { OmpAgentMessage, OmpModel, OmpSessionState } from "../providers/omp/rpc-types.js";
import type { OmpStartSessionInput } from "../providers/omp/runtime.js";
import { isOmpUltrafastModel } from "../providers/omp/service-tier-extension.js";
import { FakeOmp, type FakeOmpSession } from "../providers/omp/test-utils/fake-omp.js";
import { ompHistoryRuntimeSettings } from "../providers/omp/test-utils/history-sdk.js";

const eventDeadline = () => AbortSignal.timeout(8_000);

export interface NativeTurn extends Pick<OmpSessionState, "fastModeTier" | "fastModeActive"> {
  agentId: string;
  prompt: string;
  session: FakeOmpSession;
  launch: Pick<OmpStartSessionInput, "model" | "session">;
  desktopTeamAccountId: number | null;
  stream(text: string): Promise<OmpAgentMessage>;
  finish(text?: string): Promise<void>;
}

export function modelId(model: OmpModel): string {
  return `${model.provider}/${model.id}`;
}

/** Script only the native RPC peer; the daemon owns all Team behavior and storage. */
export class ScriptedOmp extends FakeOmp {
  override supportsDesktopTeamWorkflow = true;
  supportsDesktopTeamAccountSelection = false;
  readonly revokedTeamAccounts = new Set<number>();
  readonly turns: NativeTurn[] = [];
  readonly conversations: Array<{ agentId: string }> = [];
  nextPromptError: Error | null = null;
  private readonly events = new EventEmitter();

  constructor(
    private readonly dir: string,
    public catalog: OmpModel[],
    private readonly deferWorkerPromptEcho = false,
  ) {
    super();
  }

  override async startSession(input: OmpStartSessionInput): Promise<FakeOmpSession> {
    const requireAvailableTeamAccount = (id: number | null) => {
      if (id !== null && this.revokedTeamAccounts.has(id)) {
        throw new Error("The selected Codex OAuth account is unavailable");
      }
    };
    let desktopTeamAccountId = input.desktopTeamAccountId ?? null;
    requireAvailableTeamAccount(desktopTeamAccountId);
    const session = await super.startSession(input);
    session.models = this.catalog;
    if (input.model) {
      session.state.model =
        this.catalog.find((model) => modelId(model) === input.model) ?? session.state.model;
      // FakeOmp initially sees only provider/id, before this catalog supplies service tiers.
      session.state.ultrafastSupported =
        session.nativeUltrafastSupported && isOmpUltrafastModel(session.state.model ?? undefined);
      if (session.state.fastModeTier === "ultrafast") {
        session.state.fastModeActive = session.state.ultrafastSupported;
      }
    }
    Object.assign(session, {
      async setDesktopTeamAccount(id: number | null) {
        requireAvailableTeamAccount(id);
        desktopTeamAccountId = id;
      },
    });
    const owner = input.env?.OMP_DESKTOP_SERVICE_OWNER;
    if (!owner?.startsWith("desktop:") || input.noSession) return session;
    const agentId = owner.slice("desktop:".length);
    const previousEntries = input.session
      ? (await readFile(input.session, "utf8"))
          .trimEnd()
          .split("\n")
          .map((line) => JSON.parse(line) as { id: string })
      : [];
    const nativeId = previousEntries[0]?.id ?? randomUUID();
    const file = input.session ?? join(this.dir, `${nativeId}.jsonl`);
    if (!input.session) {
      await writeFile(
        file,
        `${JSON.stringify({ type: "session", version: 3, id: nativeId, cwd: input.cwd, timestamp: new Date().toISOString() })}\n`,
      );
    }
    session.state = { ...session.state, sessionFile: file, sessionId: nativeId };
    // Journal entries are linked so a fresh OMP session can replay the same branch.
    let parentId = previousEntries.length > 1 ? previousEntries.at(-1)!.id : null;
    const append = async (message: OmpAgentMessage, id: string) => {
      await appendFile(
        file,
        `${JSON.stringify({ type: "message", id, parentId, timestamp: new Date().toISOString(), message })}\n`,
      );
      parentId = id;
    };
    const nativePrompt = session.prompt.bind(session);
    session.prompt = async (prompt, images, options) => {
      requireAvailableTeamAccount(desktopTeamAccountId);
      if (this.nextPromptError) {
        const error = this.nextPromptError;
        this.nextPromptError = null;
        throw error;
      }
      const { fastModeTier, fastModeActive } = session.state;
      const ack = await nativePrompt(prompt, images, options);
      const entryId = randomUUID();
      await append({ role: "user", content: prompt }, entryId);
      session.beginTurn();
      const deferPromptEcho = this.deferWorkerPromptEcho && input.desktopTeamWorker !== undefined;
      if (!deferPromptEcho) session.acceptPrompt(prompt, entryId, options?.clientMessageId);
      const stream = async (text: string): Promise<OmpAgentMessage> => {
        const responseId = randomUUID();
        const message = {
          role: "assistant",
          content: [{ type: "text", text }],
          responseId,
        } satisfies OmpAgentMessage;
        await append(message, responseId);
        session.streamAssistantText(text, responseId);
        if (deferPromptEcho) session.acceptPrompt(prompt, entryId, options?.clientMessageId);
        return message;
      };
      this.turns.push({
        agentId,
        prompt,
        session,
        launch: { model: input.model, session: input.session },
        desktopTeamAccountId,
        fastModeTier,
        fastModeActive,
        stream,
        finish: async (text) => {
          if (text === undefined) {
            session.finishTurnWithEmptyAgentEnd();
            return;
          }
          session.finishTurn(await stream(text));
        },
      });
      this.events.emit("turn");
      return ack;
    };
    this.conversations.push({ agentId });
    return session;
  }

  async turn(agentId: string, number = 1): Promise<NativeTurn> {
    const turns = on(this.events, "turn", { signal: eventDeadline() });
    try {
      for (;;) {
        const turn = this.turns.filter((entry) => entry.agentId === agentId)[number - 1];
        if (turn) return turn;
        await turns.next();
      }
    } catch (cause) {
      throw new Error(
        `Native turn ${number} did not start for ${agentId}; saw ${this.turns.map((entry) => entry.agentId).join(", ")}`,
        { cause },
      );
    } finally {
      await turns.return?.();
    }
  }
}

export type ScriptedAntigravityTurn = {
  agentId: string;
  prompt: string;
  config: AgentSessionConfig;
  permissionResponses: Array<{ requestId: string; response: AgentPermissionResponse }>;
  requestToolPermission(id: string, command: string): Promise<AgentPermissionResponse>;
  finish(text: string): Promise<void>;
};

class ScriptedAntigravitySession implements AgentSession {
  readonly provider = "antigravity";
  readonly capabilities: AgentCapabilityFlags = {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
  };
  private readonly listeners = new Set<(event: AgentStreamEvent) => void>();
  private readonly pending = new Map<
    string,
    {
      request: AgentPermissionRequest;
      turnId: string;
      resolve: (response: AgentPermissionResponse) => void;
    }
  >();
  private turn:
    | {
        id: string;
        done: PromiseWithResolvers<AgentRunResult>;
        responses: Array<{ requestId: string; response: AgentPermissionResponse }>;
      }
    | undefined;

  constructor(
    readonly config: AgentSessionConfig,
    private readonly agentId: string,
    private readonly onTurn: (turn: ScriptedAntigravityTurn) => void,
    readonly id: string = randomUUID(),
  ) {}

  private emit(event: AgentStreamEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  subscribe(callback: (event: AgentStreamEvent) => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {}

  getPendingPermissions(): AgentPermissionRequest[] {
    return [...this.pending.values()].map((entry) => entry.request);
  }

  async respondToPermission(requestId: string, response: AgentPermissionResponse): Promise<void> {
    const entry = this.pending.get(requestId);
    if (!entry) throw new Error("This Antigravity approval is no longer pending.");
    const action = entry.request.actions?.find(
      (candidate) => candidate.id === response.selectedActionId,
    );
    if (response.behavior === "allow" && !action) {
      throw new Error("Choose an Antigravity approval option.");
    }
    this.pending.delete(requestId);
    this.turn?.responses.push({ requestId, response });
    this.emit({
      type: "permission_resolved",
      provider: this.provider,
      requestId,
      resolution: response,
      turnId: entry.turnId,
    });
    entry.resolve(response);
  }

  async run(prompt: AgentPromptInput, options?: AgentRunOptions): Promise<AgentRunResult> {
    await this.startTurn(prompt, options);
    return await this.turn!.done.promise;
  }

  async startTurn(
    prompt: AgentPromptInput,
    _options?: AgentRunOptions,
  ): Promise<{ turnId: string }> {
    const turnId = randomUUID();
    const text =
      typeof prompt === "string"
        ? prompt
        : prompt.map((p) => (p.type === "text" ? p.text : "")).join("");
    const done = Promise.withResolvers<AgentRunResult>();
    const responses: Array<{ requestId: string; response: AgentPermissionResponse }> = [];
    this.turn = { id: turnId, done, responses };
    this.emit({ type: "turn_started", provider: this.provider, turnId });
    this.emit({
      type: "timeline",
      provider: this.provider,
      turnId,
      item: { type: "user_message", text },
    });
    this.onTurn({
      agentId: this.agentId,
      prompt: text,
      config: this.config,
      permissionResponses: responses,
      requestToolPermission: (id, command) => {
        const deferred = Promise.withResolvers<AgentPermissionResponse>();
        const request: AgentPermissionRequest = {
          id,
          provider: this.provider,
          kind: "tool",
          name: "bash",
          title: "Run shell command",
          detail: { type: "shell", command },
          actions: [
            { id: "allow-once", label: "Allow once", behavior: "allow" },
            { id: "deny-once", label: "Deny", behavior: "deny" },
          ],
        };
        this.pending.set(id, { request, turnId, resolve: deferred.resolve });
        this.emit({ type: "permission_requested", provider: this.provider, turnId, request });
        return deferred.promise;
      },
      finish: async (reply) => {
        this.emit({
          type: "timeline",
          provider: this.provider,
          turnId,
          item: { type: "assistant_message", text: reply },
        });
        this.emit({ type: "turn_completed", provider: this.provider, turnId });
        this.turn = undefined;
        done.resolve({ sessionId: this.id, finalText: reply, timeline: [] });
      },
    });
    return { turnId };
  }

  async interrupt(): Promise<void> {
    if (!this.turn) return;
    const active = this.turn;
    this.turn = undefined;
    this.emit({
      type: "turn_canceled",
      provider: this.provider,
      turnId: active.id,
      reason: "Canceled",
    });
    active.done.resolve({ sessionId: this.id, finalText: "", timeline: [] });
  }

  async getRuntimeInfo(): Promise<AgentRuntimeInfo> {
    return {
      provider: this.provider,
      sessionId: this.id,
      model: this.config.model ?? "antigravity/gemini-pro",
      modeId: null,
      thinkingOptionId: this.config.thinkingOptionId ?? null,
    };
  }

  describePersistence(): AgentPersistenceHandle {
    return { provider: this.provider, sessionId: this.id, metadata: { cwd: this.config.cwd } };
  }

  async getAvailableModes() {
    return [];
  }

  async getCurrentMode() {
    return null;
  }

  async setMode() {}
  async close(): Promise<void> {}
}

class ScriptedAntigravityClient implements AgentClient {
  readonly provider = "antigravity";
  readonly capabilities: AgentCapabilityFlags = {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
  };
  readonly turns: ScriptedAntigravityTurn[] = [];
  private readonly events = new EventEmitter();

  constructor(public available = true) {}

  async isAvailable(): Promise<boolean> {
    return this.available;
  }

  async fetchCatalog(): Promise<ProviderCatalog> {
    return { models: [], modes: [], defaultModeId: null };
  }

  async createSession(
    config: AgentSessionConfig,
    launchContext?: { agentId?: string },
  ): Promise<AgentSession> {
    return this.openSession(config, launchContext?.agentId);
  }

  private openSession(
    config: AgentSessionConfig,
    agentId?: string,
    sessionId?: string,
  ): AgentSession {
    return new ScriptedAntigravitySession(
      config,
      agentId ?? "unknown",
      (turn) => {
        this.turns.push(turn);
        this.events.emit("turn");
      },
      sessionId,
    );
  }

  async resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    launchContext?: { agentId?: string },
  ): Promise<AgentSession> {
    return this.openSession(
      {
        provider: this.provider,
        cwd: overrides?.cwd ?? String(handle.metadata?.cwd ?? ""),
        ...overrides,
      },
      launchContext?.agentId,
      handle.sessionId,
    );
  }

  async turn(agentId: string, number = 1): Promise<ScriptedAntigravityTurn> {
    const turns = on(this.events, "turn", { signal: eventDeadline() });
    try {
      for (;;) {
        const turn = this.turns.filter((entry) => entry.agentId === agentId)[number - 1];
        if (turn) return turn;
        await turns.next();
      }
    } finally {
      await turns.return?.();
    }
  }
}

export interface TeamFixture {
  cwd: string;
  readonly paseoHome: string;
  readonly client: DaemonClient;
  readonly agentManager: AgentManager;
  readonly runtime: ScriptedOmp;
  readonly antigravity: ScriptedAntigravityClient;
  createLead(setup: TeamSetup, initialPrompt?: string): Promise<string>;
  reconnect(): Promise<DaemonClient>;
  restart(catalog?: OmpModel[]): Promise<void>;
  close(): Promise<void>;
}

export async function createTeamFixture(
  models: OmpModel[],
  options?: {
    teamAvailableAtStartup?: boolean;
    deferWorkerPromptEcho?: boolean;
    antigravityAvailable?: boolean;
    teamAccountsAvailable?: boolean;
    ultrafastAvailable?: boolean;
  },
): Promise<TeamFixture> {
  const root = await mkdtemp(join(tmpdir(), "desktop-team-e2e-"));
  const cwd = join(root, "checkout");
  const nativeDir = join(root, "native");
  const staticDir = join(root, "static");
  await Promise.all([mkdir(cwd), mkdir(nativeDir), mkdir(staticDir)]);
  const start = async (
    catalog: OmpModel[],
    teamAvailable = true,
  ): Promise<{
    context: DaemonTestContext;
    runtime: ScriptedOmp;
    antigravity: ScriptedAntigravityClient;
  }> => {
    const runtime = new ScriptedOmp(nativeDir, catalog, options?.deferWorkerPromptEcho);
    runtime.supportsDesktopTeamWorkflow = teamAvailable;
    runtime.supportsDesktopTeamAccountSelection = options?.teamAccountsAvailable === true;
    runtime.setUltrafastSupported(options?.ultrafastAvailable === true);
    const antigravity = new ScriptedAntigravityClient(options?.antigravityAvailable ?? true);
    const context = await createDaemonTestContext({
      paseoHomeRoot: root,
      staticDir,
      relayEnabled: false,
      cleanup: false,
      agentClients: {
        ...createTestAgentClients(),
        antigravity,
        omp: new OmpAgentClient({
          logger: pino({ level: "silent" }),
          runtime,
          runtimeSettings: {
            ...ompHistoryRuntimeSettings,
            ompBackend: "cli",
            // OmpAgentClient checks executable availability even when transport is injected.
            command: { mode: "replace", argv: [process.execPath] },
            env: { PI_CODING_AGENT_DIR: nativeDir },
          },
          oauthAccounts: [],
        }),
      },
    });
    return { context, runtime, antigravity };
  };
  let current: {
    context: DaemonTestContext;
    runtime: ScriptedOmp;
    antigravity: ScriptedAntigravityClient;
  };
  try {
    current = await start(models, options?.teamAvailableAtStartup);
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
  return {
    cwd,
    get paseoHome() {
      return current.context.daemon.paseoHome;
    },
    get client() {
      return current.context.client;
    },
    get agentManager() {
      return current.context.daemon.daemon.agentManager;
    },
    get runtime() {
      return current.runtime;
    },
    get antigravity() {
      return current.antigravity;
    },
    async createLead(setup: TeamSetup, initialPrompt = "Coordinate the sample notes.") {
      const lead = await current.context.client.createAgent({
        provider: "omp",
        cwd,
        model: modelId(models[0]!),
        initialPrompt,
        featureValues: { workflow_mode: "team", team_setup: setup },
      });
      await getTeam(current.context.client, { op: "watch", leadId: lead.id });
      return lead.id;
    },
    async reconnect() {
      const client = new DaemonClient({ url: `ws://127.0.0.1:${current.context.daemon.port}/ws` });
      await client.connect();
      return client;
    },
    async restart(catalog = models) {
      await current.context.cleanup();
      current = await start(catalog);
    },
    async close() {
      try {
        await current.context.cleanup();
      } finally {
        await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      }
    },
  };
}

export async function getTeam(
  client: DaemonClient,
  request: Extract<TeamRequest, { leadId: string }>,
): Promise<TeamView> {
  const result = await client.requestAgentTeam(request);
  if (result.kind !== "team" || !result.team)
    throw new Error(`No Team for ${request.op}: ${request.leadId}`);
  return result.team;
}

export async function waitForTeam(
  client: DaemonClient,
  leadId: string,
  match: (view: TeamView) => boolean,
): Promise<TeamView> {
  const notifications = new EventEmitter();
  const changes = on(notifications, "change", { signal: eventDeadline() });
  const unsubscribe = client.on("agent.team.changed", ({ payload }) => {
    if (payload.leadId === leadId) notifications.emit("change");
  });
  let view: TeamView | undefined;
  try {
    for (;;) {
      view = await getTeam(client, { op: "get", leadId });
      if (match(view)) return view;
      await changes.next();
    }
  } catch (cause) {
    throw new Error(
      `Team ${leadId} never reached the requested state; last state: ${JSON.stringify(view?.cycle)}`,
      { cause },
    );
  } finally {
    unsubscribe();
    await changes.return?.();
  }
}

export function socketEvent<T extends SessionOutboundMessage["type"]>(
  client: DaemonClient,
  type: T,
  match: (message: Extract<SessionOutboundMessage, { type: T }>) => boolean,
) {
  const { promise, resolve, reject } =
    Promise.withResolvers<Extract<SessionOutboundMessage, { type: T }>>();
  const unsubscribe = client.on(type, (message) => {
    if (!match(message)) return;
    clearTimeout(timeout);
    unsubscribe();
    resolve(message);
  });
  const timeout = setTimeout(() => {
    unsubscribe();
    reject(new Error(`WebSocket event ${type} did not arrive`));
  }, 8_000);
  timeout.unref();
  return promise;
}

export async function hostCall(
  turn: NativeTurn,
  toolName: string,
  args: Record<string, unknown> = {},
) {
  const id = randomUUID();
  const reply = turn.session.nextHostToolResult();
  turn.session.emit({ type: "host_tool_call", id, toolCallId: id, toolName, arguments: args });
  const result = await reply;
  expect(result.id).toBe(id);
  return result;
}

export async function hostResult<T = unknown>(
  turn: NativeTurn,
  toolName: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const reply = await hostCall(turn, toolName, args);
  expect(reply.isError, JSON.stringify(reply.result)).not.toBe(true);
  return reply.result.details as T;
}

export async function hostReject(
  turn: NativeTurn,
  toolName: string,
  args: Record<string, unknown>,
  error: RegExp,
) {
  const reply = await hostCall(turn, toolName, args);
  expect(reply.isError).toBe(true);
  expect(reply.result.content).toEqual(
    expect.arrayContaining([expect.objectContaining({ text: expect.stringMatching(error) })]),
  );
}

export function requestNativeApproval(turn: NativeTurn, id: string, command: string) {
  const title = `Allow tool: bash\nReason: Explicit tool policy\nCommand: ${command}`;
  turn.session.emit({
    type: "extension_ui_request",
    method: "select",
    id,
    title,
    options: ["Approve", "Deny"],
  });
  return title;
}

export async function rejectedPermission(
  client: DaemonClient,
  agentId: string,
  requestId: string,
  response: AgentPermissionResponse = { behavior: "allow" },
) {
  const rejected = socketEvent(
    client,
    "activity_log",
    ({ payload }) =>
      payload.type === "error" && payload.content.startsWith("Failed to respond to permission:"),
  );
  await client.respondToPermission(agentId, requestId, response);
  return (await rejected).payload.content;
}
