import type { AgentGoalLimits } from "@omp-desktop/protocol/messages";
import type {
  OmpRuntime,
  OmpRuntimeLaunch,
  OmpPlanControl,
  OmpRuntimeSession,
  OmpStartSessionInput,
  OmpUserMessageOptions,
  OmpBranchMessage,
} from "../runtime.js";
import type {
  OmpAbortAndRestoreQueueResult,
  OmpApprovalMode,
  OmpExtensionUiResponse,
  OmpRpcHostToolDefinition,
  OmpRpcHostToolResult,
  OmpRpcHostToolUpdate,
  OmpAgentMessage,
  OmpFastModeResult,
  OmpFastModeSelection,
  OmpLoginProvider,
  OmpGoal,
  OmpGoalResult,
  OmpModel,
  OmpPlanReview,
  OmpPlanState,
  OmpPromptAck,
  OmpRpcSlashCommand,
  OmpRuntimeEvent,
  OmpSessionState,
  OmpSessionStats,
  OmpThinkingLevel,
} from "../rpc-types.js";
import {
  OmpSubagentSnapshotSchema,
  OmpSubagentMessagesSelectorSchema,
  parseOmpSubagentMessagesResult,
  type OmpSubagentSnapshot,
  type OmpSubagentMessagesSelector,
  type OmpSubagentMessagesResult,
} from "../subagent-rpc.js";
import { buildOmpLaunch } from "../runtime.js";
import { resolveOmpApprovalMode } from "../provider-config.js";
import { ProxyPolicySchema, type ProxyPolicy } from "@omp-desktop/protocol/provider-config";
import { isOmpUltrafastModel } from "../service-tier-extension.js";

type FakeOmpSubagentSubscriptionLevel = "off" | "progress" | "events";

export interface FakeOmpLoginFlow {
  url: string;
  launchUrl?: string;
  instructions?: string;
}

function getRequestedModel(input: OmpStartSessionInput): OmpModel | null {
  if ((!input.noSession && !input.desktopTeamWorker) || !input.model) return null;
  const separator = input.model.indexOf("/");
  if (separator <= 0) return null;
  return { provider: input.model.slice(0, separator), id: input.model.slice(separator + 1) };
}

export class FakeOmp implements OmpRuntime {
  readonly recordedLaunches: OmpRuntimeLaunch[] = [];
  supportsDesktopTeamWorkflow = false;
  desktopTeamWorkerAvailable = true;
  private readonly sessions: FakeOmpSession[] = [];
  private readonly command: [string, ...string[]];
  private readonly queuedCommands: OmpRpcSlashCommand[][] = [];
  private readonly queuedModels: OmpModel[][] = [];
  private readonly queuedLoginProviders: OmpLoginProvider[][] = [];
  private readonly queuedLoginFlows: FakeOmpLoginFlow[] = [];
  private fastModeSupported = true;
  private ultrafastSupported = false;
  private initialFastModeTier: string | null | undefined;
  private initialModel: OmpModel | null = null;
  private initialStats: OmpSessionStats | null = null;
  private initialActiveCredential: OmpSessionState["activeCredential"];
  private initialSessionTitle: Pick<OmpSessionState, "sessionName" | "titleSource"> = {};
  private initialSessionFile: string | undefined;
  initialPlanState: OmpPlanState = { enabled: false };
  initialGoal: OmpSessionState["goal"];
  initialThinkingLevel: OmpThinkingLevel = "medium";
  private readonly queuedStartErrors: Error[] = [];

  constructor(command: [string, ...string[]] = ["omp"]) {
    this.command = command;
  }

  async startSession(input: OmpStartSessionInput): Promise<FakeOmpSession> {
    const startError = this.queuedStartErrors.shift();
    if (startError) throw startError;
    const launch = buildOmpLaunch({
      command: this.command,
      session: input,
    });
    this.recordedLaunches.push(launch);
    const session = new FakeOmpSession(launch);
    session.planState = this.initialPlanState;
    if (input.proxyPolicy) await session.setProxyPolicy(input.proxyPolicy);
    session.state = {
      ...session.state,
      model: this.initialModel ?? getRequestedModel(input),
      goal: this.initialGoal,
      goalReviewSupported:
        input.enableGoalContinuation === true &&
        !input.sandbox &&
        !input.noSession &&
        !input.desktopTeamWorker,
      thinkingLevel: this.initialThinkingLevel,
      ...(input.desktopTeamWorker &&
      this.supportsDesktopTeamWorkflow &&
      this.desktopTeamWorkerAvailable
        ? { desktopTeamWorker: true }
        : {}),
      activeCredential: this.initialActiveCredential,
      ...this.initialSessionTitle,
      sessionFile: input.session ?? this.initialSessionFile ?? session.state.sessionFile,
    };
    session.nativeUltrafastSupported = this.ultrafastSupported;
    if (this.initialFastModeTier !== undefined) {
      const tier = this.initialFastModeTier;
      session.nativeOpenAITier = tier;
      session.state = {
        ...session.state,
        fastModeTier: tier,
        fastModeEnabled: tier === "priority" || tier === "ultrafast",
        fastModeActive:
          tier === "priority" ||
          (tier === "ultrafast" && isOmpUltrafastModel(session.state.model ?? undefined)),
      };
    }
    session.state.ultrafastSupported =
      this.ultrafastSupported && isOmpUltrafastModel(session.state.model ?? undefined);
    if (!this.fastModeSupported) {
      session.state = { ...session.state, fastModeEnabled: undefined, fastModeActive: undefined };
    }
    if (this.initialStats) {
      session.stats = this.initialStats;
    }
    session.commands = this.queuedCommands.shift() ?? [];
    session.models = this.queuedModels.shift() ?? [];
    session.loginProviders = this.queuedLoginProviders.shift() ?? [];
    session.loginFlow = this.queuedLoginFlows.shift();
    this.sessions.push(session);
    return session;
  }

  queueCommands(commands: OmpRpcSlashCommand[]): void {
    this.queuedCommands.push(commands);
  }
  queueModels(models: OmpModel[]): void {
    this.queuedModels.push(models);
  }

  queueLoginProviders(providers: OmpLoginProvider[]): void {
    this.queuedLoginProviders.push(providers);
  }
  setFastModeSupported(supported: boolean): void {
    this.fastModeSupported = supported;
  }
  setUltrafastSupported(supported: boolean): void {
    this.ultrafastSupported = supported;
  }
  setInitialFastModeTier(tier: string | null | undefined): void {
    this.initialFastModeTier = tier;
  }
  setInitialModel(model: OmpModel | null): void {
    this.initialModel = model;
  }
  setInitialActiveCredential(activeCredential: OmpSessionState["activeCredential"]): void {
    this.initialActiveCredential = activeCredential;
  }
  setInitialSessionTitle(sessionName: string, titleSource?: "auto" | "user"): void {
    this.initialSessionTitle = { sessionName, titleSource };
  }
  setInitialSessionFile(sessionFile: string): void {
    this.initialSessionFile = sessionFile;
  }
  setInitialStats(stats: OmpSessionStats): void {
    this.initialStats = stats;
  }
  queueLoginFlow(flow: FakeOmpLoginFlow): void {
    this.queuedLoginFlows.push(flow);
  }

  failNextStart(error: Error): void {
    this.queuedStartErrors.push(error);
  }

  latestSession(): FakeOmpSession {
    const session = this.sessions.at(-1);
    if (!session) {
      throw new Error("FakeOmp has no sessions");
    }
    return session;
  }
}

export class FakeOmpSession implements OmpRuntimeSession {
  private goalSequence = 0;
  readonly goalRequests: Array<{
    op: Parameters<OmpRuntimeSession["controlGoal"]>[0];
    objective?: string;
    limits?: AgentGoalLimits;
    deferContinuation?: boolean;
  }> = [];

  async controlGoal(
    op: "get" | "create" | "resume" | "pause" | "drop",
    objective?: string,
    limits?: AgentGoalLimits,
    deferContinuation?: boolean,
  ): Promise<OmpGoalResult> {
    this.goalRequests.push({ op, objective, limits, deferContinuation });
    const previous = this.state.goal?.goal;
    if (op === "get") return { goal: previous ?? null, state: this.state.goal ?? null };
    if (op === "drop") {
      this.state.goal = null;
      if (previous) this.emit({ type: "goal_updated", goal: { ...previous, status: "dropped" } });
      return { goal: null, state: null };
    }
    if (op === "create" && previous) throw new Error("A goal already exists");
    const goal: OmpGoal | undefined =
      op === "create"
        ? { id: `native-goal-${++this.goalSequence}`, objective, status: "active", ...limits }
        : previous && { ...previous, status: op === "pause" ? "paused" : "active" };
    if (!goal) return { goal: null, state: null };
    if (op === "resume") delete goal.stopReason;
    const state = { enabled: goal.status === "active", mode: "active", goal };
    this.emit({ type: "goal_updated", goal, state });
    return { goal, state };
  }

  planState: OmpPlanState = { enabled: false };
  readonly planModeChanges: boolean[] = [];
  readonly planDecisions: Array<{ reviewId: string; choice: "approve" | "refine" }> = [];
  readonly plan: OmpPlanControl = {
    getState: async () => this.planState,
    setMode: async (enabled) => {
      this.planModeChanges.push(enabled);
      return (this.planState = { enabled });
    },
    resolve: async (reviewId, choice) => {
      if (this.planState.review?.id !== reviewId)
        throw new Error("Plan review is no longer pending");
      this.planDecisions.push({ reviewId, choice });
      return (this.planState = { enabled: choice === "refine" });
    },
  };

  submitPlan(review: OmpPlanReview): void {
    this.planState = { enabled: true, review };
    this.emit({ type: "plan_review", review });
  }

  readonly prompts: Array<{ message: string; imageCount: number }> = [];
  readonly promptUserMessageOptions: OmpUserMessageOptions[] = [];
  readonly steerUserMessageOptions: OmpUserMessageOptions[] = [];
  readonly followUpUserMessageOptions: OmpUserMessageOptions[] = [];
  readonly compactRequests: Array<{ customInstructions?: string }> = [];
  readonly sessionAnnotations: Array<{ customType: string; data: unknown }> = [];
  annotationError: Error | null = null;
  annotationCalls = 0;
  annotationBarrier: Promise<void> | null = null;
  readonly setAutoCompactionRequests: boolean[] = [];
  readonly subagentMessageRequests: OmpSubagentMessagesSelector[] = [];
  readonly setModelRequests: Array<{ provider: string; modelId: string }> = [];
  readonly setThinkingLevelRequests: OmpThinkingLevel[] = [];
  readonly setFastModeRequests: boolean[] = [];
  proxyPolicy: ProxyPolicy = { enabled: false };
  readonly setFastModeTierRequests: OmpFastModeSelection[] = [];
  nativeUltrafastSupported = false;
  nativeOpenAITier: string | null | undefined;
  readonly handoffRequests: Array<{ customInstructions?: string }> = [];
  readonly steerRequests: Array<{ message: string; imageCount: number }> = [];
  readonly followUpRequests: Array<{ message: string; imageCount: number }> = [];
  readonly hostToolSetRequests: OmpRpcHostToolDefinition[][] = [];
  readonly hostToolResults: OmpRpcHostToolResult[] = [];
  readonly hostToolUpdates: OmpRpcHostToolUpdate[] = [];
  getStateRequestCount = 0;
  abortRequested = false;
  abortError: Error | null = null;
  abortAndRestoreQueueRequested = false;
  restoredQueue: OmpAbortAndRestoreQueueResult = { steering: [], followUp: [] };
  onAbort: (() => void) | null = null;
  readonly canceledSubagentIds: string[] = [];
  cancelSubagentError: Error | null = null;
  cancelSubagentResult = true;
  readonly canceledExtensionUiRequests: string[] = [];
  readonly extensionUiResponses: Array<{
    id: string;
    response: OmpExtensionUiResponse;
  }> = [];
  setModelResult: OmpModel | null = null;
  models: OmpModel[] = [];
  loginProviders: OmpLoginProvider[] = [];
  loginFlow: FakeOmpLoginFlow | undefined;
  readonly loginRequests: string[] = [];
  messages: OmpAgentMessage[] = [];
  stats: OmpSessionStats = {
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
  };
  commands: OmpRpcSlashCommand[] = [];
  subagents: OmpSubagentSnapshot[] = [];
  compactError: Error | null = null;
  emitCompactStart = true;
  emitCompactEnd = true;
  getStateError: Error | null = null;
  setApprovalModeError: Error | null = null;
  setActiveToolsError: Error | null = null;
  readonly activeToolSetRequests: Array<readonly string[] | null> = [];
  readonly activeToolRoles: Array<"lead" | "worker" | undefined> = [];
  readonly pluginPromptResults: Array<{ id: string; contributions: unknown[]; error?: string }> =
    [];
  promptAck: OmpPromptAck = {};
  branchResponse: { text?: string; cancelled?: boolean } = { text: "" };
  branchMessages: OmpBranchMessage[] = [];
  branchMessagesError: Error | null = null;
  branchMessageLookups = 0;
  readonly branchRequests: string[] = [];
  activeBranchEntryId?: string;
  closed = false;
  state: OmpSessionState;

  private readonly subscribers = new Set<(event: OmpRuntimeEvent) => void>();
  private readonly stateReports: OmpSessionState[] = [];
  private readonly stateRequestWaiters: Array<{ count: number; resolve: () => void }> = [];
  private readonly hostToolResultWaiters: Array<(result: OmpRpcHostToolResult) => void> = [];
  private readonly promptWaiters: Array<() => void> = [];
  private readonly subagentMessageResults = new Map<string, OmpSubagentMessagesResult[]>();
  private nextHeldPrompt: {
    promise: Promise<void>;
    resolve: () => void;
    reject: (error: Error) => void;
  } | null = null;
  private activeHeldPrompt: {
    promise: Promise<void>;
    resolve: () => void;
    reject: (error: Error) => void;
  } | null = null;
  private releaseLogin: (() => void) | null = null;

  constructor(launch: OmpRuntimeLaunch) {
    this.state = {
      model: null,
      thinkingLevel: "medium",
      approvalMode: resolveOmpApprovalMode(launch.modeId ?? "full"),
      isStreaming: false,
      isCompacting: false,
      autoCompactionEnabled: true,
      fastModeEnabled: false,
      fastModeActive: false,
      sessionFile: launch.session ?? "/tmp/omp-session",
      sessionId: "omp-session-1",
      messageCount: 0,
      queuedMessageCount: 0,
    };
  }

  onEvent(callback: (event: OmpRuntimeEvent) => void): () => void {
    this.subscribers.add(callback);
    return () => {
      this.subscribers.delete(callback);
    };
  }

  async prompt(
    message: string,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
    options?: OmpUserMessageOptions,
  ): Promise<OmpPromptAck> {
    // The CLI runtime always sends streamingBehavior "steer": a busy OMP session admits
    // the prompt into its live run instead of throwing AgentBusyError.
    this.prompts.push({ message, imageCount: images?.length ?? 0 });
    this.promptUserMessageOptions.push(options ?? {});
    this.promptWaiters.shift()?.();
    const heldPrompt = this.nextHeldPrompt;
    if (heldPrompt) {
      this.nextHeldPrompt = null;
      this.activeHeldPrompt = heldPrompt;
      try {
        await heldPrompt.promise;
      } finally {
        if (this.activeHeldPrompt === heldPrompt) {
          this.activeHeldPrompt = null;
        }
      }
    }
    return this.promptAck;
  }

  nextPrompt(): Promise<void> {
    return new Promise((resolve) => this.promptWaiters.push(resolve));
  }

  holdNextPrompt(): void {
    if (this.nextHeldPrompt || this.activeHeldPrompt) {
      throw new Error("FakeOmp already has a held prompt");
    }
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.nextHeldPrompt = { promise, resolve, reject };
  }

  async releaseHeldPrompt(): Promise<void> {
    const heldPrompt = this.activeHeldPrompt ?? this.nextHeldPrompt;
    if (!heldPrompt) {
      throw new Error("FakeOmp has no held prompt");
    }
    heldPrompt.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  async failHeldPrompt(error: Error): Promise<void> {
    const heldPrompt = this.activeHeldPrompt ?? this.nextHeldPrompt;
    if (!heldPrompt) {
      throw new Error("FakeOmp has no held prompt");
    }
    heldPrompt.reject(error);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  async compact(customInstructions?: string): Promise<void> {
    this.compactRequests.push(customInstructions === undefined ? {} : { customInstructions });
    if (this.emitCompactStart) {
      this.emit({ type: "compaction_start", reason: "manual" });
    }
    if (this.emitCompactEnd) {
      this.emit({ type: "compaction_end", reason: "manual" });
    }
    if (this.compactError) {
      throw this.compactError;
    }
  }

  async setAutoCompaction(enabled: boolean): Promise<void> {
    this.setAutoCompactionRequests.push(enabled);
    this.state = {
      ...this.state,
      autoCompactionEnabled: enabled,
    };
  }

  async abort(): Promise<void> {
    if (this.abortError) {
      throw this.abortError;
    }
    this.abortRequested = true;
    this.onAbort?.();
  }

  async abortAndRestoreQueue(): Promise<OmpAbortAndRestoreQueueResult> {
    this.abortAndRestoreQueueRequested = true;
    const restored = this.restoredQueue;
    this.restoredQueue = { steering: [], followUp: [] };
    await this.abort();
    return restored;
  }

  async cancelSubagent(subagentId: string): Promise<boolean> {
    this.canceledSubagentIds.push(subagentId);
    if (this.cancelSubagentError) throw this.cancelSubagentError;
    return this.cancelSubagentResult;
  }

  async getState(): Promise<OmpSessionState> {
    this.getStateRequestCount += 1;
    for (const waiter of this.stateRequestWaiters.splice(0)) {
      if (this.getStateRequestCount >= waiter.count) waiter.resolve();
      else this.stateRequestWaiters.push(waiter);
    }
    if (this.getStateError) {
      throw this.getStateError;
    }
    const report = this.stateReports.shift();
    if (report) {
      this.state = report;
    }
    return this.state;
  }

  queueStateReports(states: OmpSessionState[]): void {
    this.stateReports.push(...states);
  }

  waitForStateRequests(count: number): Promise<void> {
    if (this.getStateRequestCount >= count) return Promise.resolve();
    return new Promise((resolve) => this.stateRequestWaiters.push({ count, resolve }));
  }

  async getMessages(): Promise<OmpAgentMessage[]> {
    return this.messages;
  }

  async appendSessionAnnotation(customType: string, data: unknown): Promise<string> {
    this.annotationCalls += 1;
    await this.annotationBarrier;
    if (this.annotationError) throw this.annotationError;
    this.sessionAnnotations.push({ customType, data });
    return `annotation-${this.sessionAnnotations.length}`;
  }

  async getAvailableModels(_timeoutMs?: number | null): Promise<OmpModel[]> {
    return this.models;
  }
  async getServiceTierCapabilities() {
    return {
      fastMode: typeof this.state.fastModeEnabled === "boolean",
      ultrafast: this.nativeUltrafastSupported,
    };
  }
  async getLoginProviders(): Promise<OmpLoginProvider[]> {
    return this.loginProviders;
  }

  async login(providerId: string): Promise<void> {
    this.loginRequests.push(providerId);
    if (!this.loginFlow) return;
    this.emit({
      type: "extension_ui_request",
      id: `login-${providerId}`,
      method: "open_url",
      ...this.loginFlow,
    });
    await new Promise<void>((resolve) => {
      this.releaseLogin = resolve;
    });
  }

  async setApprovalMode(mode: OmpApprovalMode): Promise<OmpApprovalMode> {
    if (this.setApprovalModeError) throw this.setApprovalModeError;
    this.state = { ...this.state, approvalMode: mode };
    return mode;
  }

  async setSessionName(name: string): Promise<void> {
    this.state = { ...this.state, sessionName: name, titleSource: "user" };
    this.emit({
      type: "session_info_update",
      sessionId: this.state.sessionId,
      title: name,
      titleSource: "user",
    });
  }

  async setModel(provider: string, modelId: string): Promise<OmpModel> {
    this.setModelRequests.push({ provider, modelId });
    if (!this.setModelResult) {
      throw new Error("FakeOmp setModel requires setModelResult to be scripted");
    }
    const model = this.setModelResult;
    const openaiFamily =
      model.provider === "openai" ||
      model.provider === "openai-codex" ||
      (model.provider !== "fireworks" &&
        model.provider !== "github-copilot" &&
        typeof model.identity === "object" &&
        model.identity !== null &&
        "class" in model.identity &&
        model.identity.class === "openai" &&
        ["openai-responses", "openai-completions", "openai-codex-responses"].includes(
          model.api ?? "",
        ));
    const tier = openaiFamily ? this.nativeOpenAITier : undefined;
    this.state = {
      ...this.state,
      model,
      ultrafastSupported: this.nativeUltrafastSupported && isOmpUltrafastModel(model),
      fastModeTier: tier,
      ...(this.nativeOpenAITier !== undefined
        ? {
            fastModeEnabled: openaiFamily && (tier === "priority" || tier === "ultrafast"),
            fastModeActive:
              openaiFamily &&
              (tier === "priority" || (tier === "ultrafast" && isOmpUltrafastModel(model))),
          }
        : {}),
    };
    return this.setModelResult;
  }

  async setFastMode(enabled: boolean): Promise<OmpFastModeResult> {
    if (this.state.fastModeEnabled === undefined) {
      throw new Error("FakeOmp set_fast_mode is unsupported");
    }
    this.setFastModeRequests.push(enabled);
    let tier: OmpFastModeResult["tier"];
    if (this.state.fastModeTier !== undefined) tier = enabled ? "priority" : null;
    if (tier !== undefined) this.nativeOpenAITier = tier;
    this.state = {
      ...this.state,
      fastModeEnabled: enabled,
      fastModeActive: enabled,
      fastModeTier: tier,
    };
    return { enabled, active: enabled, ...(tier !== undefined ? { tier } : {}) };
  }

  async setFastModeTier(
    value: OmpFastModeSelection,
    model: { provider: string; id: string },
  ): Promise<OmpFastModeResult> {
    if (
      !this.state.ultrafastSupported ||
      this.state.model?.provider !== model.provider ||
      this.state.model.id !== model.id
    )
      throw new Error("OMP Ultrafast is unavailable for the current model");
    if (
      value === "on" &&
      this.state.model.api === "openai-codex-responses" &&
      this.state.model.serviceTiers?.length &&
      !this.state.model.serviceTiers.includes("priority")
    ) {
      throw new Error("OMP Fast is unavailable for the current model");
    }
    this.setFastModeTierRequests.push(value);
    const selectedTier = value === "on" ? "priority" : value;
    const tier = selectedTier === "off" ? null : selectedTier;
    this.nativeOpenAITier = tier;
    this.state = {
      ...this.state,
      fastModeTier: tier,
      fastModeEnabled: value !== "off",
      fastModeActive: value !== "off",
    };
    return { enabled: value !== "off", active: value !== "off", tier };
  }

  async setProxyPolicy(policy: ProxyPolicy): Promise<void> {
    this.proxyPolicy = ProxyPolicySchema.parse(policy);
  }

  async setThinkingLevel(level: OmpThinkingLevel): Promise<void> {
    this.setThinkingLevelRequests.push(level);
    this.state = { ...this.state, thinkingLevel: level };
  }

  async getSessionStats(): Promise<OmpSessionStats> {
    return this.stats;
  }

  async setSubagentSubscription(_level: FakeOmpSubagentSubscriptionLevel): Promise<void> {}

  async setHostTools(tools: OmpRpcHostToolDefinition[]): Promise<string[]> {
    this.hostToolSetRequests.push(tools);
    return tools.map((tool) => tool.name);
  }

  async setActiveTools(
    tools: readonly string[] | null,
    desktopTeamRole?: "lead" | "worker",
  ): Promise<string[]> {
    if (this.setActiveToolsError) throw this.setActiveToolsError;
    this.activeToolSetRequests.push(tools === null ? null : [...tools]);
    this.activeToolRoles.push(desktopTeamRole);
    this.state = { ...this.state, dumpTools: (tools ?? []).map((name) => ({ name })) };
    return tools === null ? [] : [...tools];
  }

  async branch(entryId: string): Promise<{ text: string }> {
    this.branchRequests.push(entryId);
    if (this.branchResponse.cancelled === true) {
      throw new Error("OMP branch was cancelled");
    }
    if (typeof this.branchResponse.text !== "string") {
      throw new Error("FakeOmp branch response requires text");
    }
    this.activeBranchEntryId = undefined;
    return { text: this.branchResponse.text };
  }

  async getBranchMessages(): Promise<OmpBranchMessage[]> {
    this.branchMessageLookups += 1;
    if (this.branchMessagesError) throw this.branchMessagesError;
    return this.branchMessages;
  }

  async steer(
    message: string,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
    options?: OmpUserMessageOptions,
  ): Promise<void> {
    this.steerRequests.push({ message, imageCount: images?.length ?? 0 });
    this.steerUserMessageOptions.push(options ?? {});
  }

  followUp(
    message: string,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
    options?: OmpUserMessageOptions,
  ): void {
    this.followUpRequests.push({ message, imageCount: images?.length ?? 0 });
    this.followUpUserMessageOptions.push(options ?? {});
  }

  sendHostToolResult(result: OmpRpcHostToolResult): void {
    this.hostToolResults.push(result);
    this.hostToolResultWaiters.shift()?.(result);
  }

  sendHostToolUpdate(update: OmpRpcHostToolUpdate): void {
    this.hostToolUpdates.push(update);
  }

  sendPluginPromptResult(id: string, contributions: unknown[], error?: string): void {
    this.pluginPromptResults.push({ id, contributions, ...(error !== undefined ? { error } : {}) });
  }

  nextHostToolResult(): Promise<OmpRpcHostToolResult> {
    return new Promise((resolve) => this.hostToolResultWaiters.push(resolve));
  }

  async getSubagents(): Promise<OmpSubagentSnapshot[]> {
    return this.subagents.map((snapshot) => OmpSubagentSnapshotSchema.parse(snapshot));
  }

  async getSubagentMessages(
    selector: OmpSubagentMessagesSelector,
  ): Promise<OmpSubagentMessagesResult> {
    const validated = OmpSubagentMessagesSelectorSchema.parse(selector);
    this.subagentMessageRequests.push(validated);
    const snapshot = this.subagents.find((child) => child.id === validated.subagentId);
    const key = validated.subagentId
      ? (snapshot?.sessionFile ?? validated.subagentId)
      : validated.sessionFile!;
    const results = this.subagentMessageResults.get(key);
    const result = results?.shift();
    if (!result) {
      throw new Error(`FakeOmp has no subagent messages queued for ${key}`);
    }
    return parseOmpSubagentMessagesResult(validated, result);
  }

  queueSubagentMessages(result: OmpSubagentMessagesResult): void {
    const results = this.subagentMessageResults.get(result.sessionFile) ?? [];
    results.push(result);
    this.subagentMessageResults.set(result.sessionFile, results);
  }

  async getCommands(): Promise<OmpRpcSlashCommand[]> {
    return this.commands;
  }

  async handoff(customInstructions?: string): Promise<void> {
    this.handoffRequests.push(customInstructions ? { customInstructions } : {});
  }

  respondToExtensionUiRequest(id: string, response: OmpExtensionUiResponse): void {
    this.extensionUiResponses.push({ id, response });
  }

  cancelExtensionUiRequest(id: string): void {
    this.canceledExtensionUiRequests.push(id);
    this.respondToExtensionUiRequest(id, { cancelled: true });
  }

  async close(): Promise<void> {
    this.closed = true;
    this.releaseLogin?.();
    this.releaseLogin = null;
  }

  emit(event: OmpRuntimeEvent): void {
    if (event.type === "goal_updated") {
      const goal = event.goal === undefined ? event.state?.goal : event.goal;
      if (goal === null || goal?.status === "dropped" || goal?.status === "complete") {
        this.state.goal = null;
      } else if (goal) {
        this.state.goal = { enabled: goal.status === "active", mode: "active", ...event.state, goal };
      }
    }
    for (const subscriber of this.subscribers) {
      subscriber(event);
    }
  }

  finishTurn(message: OmpAgentMessage = { role: "assistant", content: [] }): void {
    this.messages = [...this.messages, message];
    this.emit({ type: "agent_end", messages: this.messages });
  }

  finishTurnWithEmptyAgentEnd(message: OmpAgentMessage = { role: "assistant", content: [] }): void {
    this.messages = [...this.messages, message];
    this.emit({ type: "message_end", message });
    this.emit({ type: "agent_end", messages: [] });
  }

  beginTurn(): void {
    this.emit({ type: "turn_start" });
  }

  acceptPrompt(text: string, entryId = "omp-user-1", clientMessageId?: string): void {
    this.emit({
      type: "message_end",
      message: {
        role: "user",
        content: text,
        entryId,
        ...(clientMessageId ? { clientMessageId } : {}),
      } as OmpAgentMessage,
    });
  }

  acceptCustomMessage(content: string): void {
    this.emit({
      type: "message_end",
      message: { role: "custom", content },
    });
  }

  streamAssistantText(text: string, responseId = "omp-assistant-1"): void {
    const message: OmpAgentMessage = {
      role: "assistant",
      content: [],
      responseId,
    };
    this.emit({ type: "message_start", message });
    this.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "text_delta", delta: text },
    });
  }

  requestToolApproval(input: {
    id: string;
    tool: "bash" | "edit" | "write";
    detail: string;
  }): void {
    let detailLabel = "Path";
    if (input.tool === "bash") {
      detailLabel = "Command";
    } else if (input.tool === "edit") {
      detailLabel = "File";
    }
    this.emit({
      type: "extension_ui_request",
      id: input.id,
      method: "select",
      title: `Allow tool: ${input.tool}\n${detailLabel}: ${input.detail}`,
      options: ["Approve", "Deny"],
    });
  }
}
