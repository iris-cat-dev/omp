import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import equal from "fast-deep-equal";
import type {
  ContentBlock,
  LoadSessionRequest,
  LoadSessionResponse,
  NewSessionRequest,
  NewSessionResponse,
  RequestError as AcpRequestError,
  RequestPermissionRequest,
  RequestPermissionResponse,
  ResumeSessionRequest,
  ResumeSessionResponse,
  SessionConfigOption,
  SessionNotification,
  ToolCallUpdate,
} from "@agentclientprotocol/sdk";
import type {
  AgentComposerPrediction,
  AgentComposerPredictionOptions,
} from "@omp-desktop/protocol/messages";
import type { ProxyPolicy } from "@omp-desktop/protocol/provider-config";
import {
  ANTIGRAVITY_AUTO_APPROVAL_MODE,
  ANTIGRAVITY_DEFAULT_MODE,
  ANTIGRAVITY_MODES,
} from "@omp-desktop/protocol/provider-manifest";

type AcpSdkModule = typeof import("@agentclientprotocol/sdk");
let loadedAcpSdk: AcpSdkModule | null = null;
let acpSdkPromise: Promise<AcpSdkModule> | null = null;

function loadAcpSdk(): Promise<AcpSdkModule> {
  if (loadedAcpSdk) {
    return Promise.resolve(loadedAcpSdk);
  }
  // Cold-start deferral: keep @agentclientprotocol/sdk off daemon boot until an Antigravity session opens.
  acpSdkPromise ??= import("@agentclientprotocol/sdk").then((mod) => {
    loadedAcpSdk = mod;
    return mod;
  });
  return acpSdkPromise;
}

function isAcpRequestError(error: unknown): error is AcpRequestError {
  return loadedAcpSdk !== null && error instanceof loadedAcpSdk.RequestError;
}
import type {
  AgentCapabilityFlags,
  AgentClient,
  AgentFeature,
  AgentLaunchContext,
  AgentMode,
  AgentModelDefinition,
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentPersistenceHandle,
  AgentPromptInput,
  AgentResumeSessionOptions,
  AgentRunOptions,
  AgentRunResult,
  AgentRuntimeInfo,
  AgentSession,
  AgentSessionConfig,
  AgentSlashCommand,
  AgentStreamEvent,
  AgentTimelineItem,
  ComposerPredictionGenerator,
  FetchCatalogOptions,
  ProviderCatalog,
  ProviderRefreshContext,
} from "../../agent-sdk-types.js";
import { captureLocalSubmission } from "../../prompt-attachments.js";
import {
  listAgyModels,
  openAcpProcess,
  resolveAgyExecutable,
  type AcpProcess,
} from "./acp-process.js";
import {
  ANTIGRAVITY_MISSING_CLI_MESSAGE,
  ANTIGRAVITY_MODELS_EMPTY_MESSAGE,
  ANTIGRAVITY_SIGN_IN_MESSAGE,
  classifyAgyModelsFailure,
  inferThinkingFromModelOption,
  mergeSessionConfigOptionsIntoCatalog,
  parseAgyModelsOutput,
  parseEffortSuffix,
  resolveAcpModelSelection,
  resolveAcpModelVariantForThinking,
  resolveAcpThinkingChoice,
} from "./catalog.js";
import {
  applyToolUpdate,
  configSelect,
  hasSelectableConfigOptions,
  makeToolRows,
  promptBlocks,
  resolveSessionConfigOptions,
  selectFeature,
  type AntigravityImageContext,
  type ConfigSelect,
  type LegacySessionModelState,
} from "./events.js";
import { isAgyConversationId } from "./subagent-transcript.js";
import { AntigravitySubagents } from "./subagents.js";
import { resolveOmpDiagnosticPaths } from "../omp/provider-config.js";
import { OMP_WORKFLOW_FEATURE_ID } from "../omp/workflow-config.js";
import {
  ANTIGRAVITY_DESKTOP_MCP_SERVER_NAME,
  ANTIGRAVITY_QR_PRESENTATION_SYSTEM_PROMPT,
  ANTIGRAVITY_TEAM_MCP_SERVER_NAME,
  ANTIGRAVITY_TEAM_LEAD_SYSTEM_PROMPT,
  ANTIGRAVITY_TEAM_REVIEWER_SYSTEM_PROMPT,
  createAntigravityWorkflowFeature,
  openAntigravityMcpBridge,
  type AntigravityMcpBridge,
} from "./team-mcp-bridge.js";
const PROVIDER = "antigravity";
const CONTROL_TIMEOUT_MS = 25_000;
const CANCEL_TIMEOUT_MS = 3_000;
const CATALOG_CACHE_TTL_MS = 5 * 60_000;
const AUTH_REQUIRED = -32000;
const FAST_MODEL_CATALOG_RETRY_THRESHOLD_MS = 5_000;
const MODEL_CATALOG_ERROR =
  /⚠\s*(?:failed to construct executor|agent executor error):[^\n]*(?:unknown model key\s+\S+:\s*model not found\b|plan model not specified;\s*you must specify a valid model\b)/i;
const SIGN_IN = ANTIGRAVITY_SIGN_IN_MESSAGE;
const MISSING_CLI = ANTIGRAVITY_MISSING_CLI_MESSAGE;
function controlDeadline() {
  return {
    cancellationSignal: AbortSignal.timeout(CONTROL_TIMEOUT_MS),
    stopWaitingOnCancel: true,
  };
}
const CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: true,
  supportsToolInvocations: true,
};

type TimelineEvent = Extract<AgentStreamEvent, { type: "timeline" }>;
type TurnResult = { result: AgentRunResult } | { error: Error };

interface SessionResponseWithModels {
  configOptions?: SessionConfigOption[] | null;
  models?: LegacySessionModelState | null;
}

interface ComposerPrediction {
  turnId: string;
  user: string;
  assistant: string;
  controller: AbortController;
  result?: Promise<string | null>;
}

interface Turn {
  id: string;
  predictionUser?: string;
  text: string[];
  tools: Map<string, ToolCallUpdate>;
  textQuestions: TextQuestions;
  done: PromiseWithResolvers<TurnResult>;
  stopping?: Promise<void>;
  canceled: boolean;
  hasStreamedOutput: boolean;
  pendingWarning?: { text: string; messageId?: string };
  // Desktop already journals streamed rows; only collect an extra copy for run().
  timeline?: AgentTimelineItem[];
}

interface PendingPermission {
  request: AgentPermissionRequest;
  turnId: string;
  reply: PromiseWithResolvers<RequestPermissionResponse>;
}

function safeAcpError(error: unknown, action: string): Error {
  if (isAcpRequestError(error) && error.code === AUTH_REQUIRED) return new Error(SIGN_IN);
  // Peer error messages and data may contain credentials or local configuration.
  const code = isAcpRequestError(error) ? ` (ACP ${error.code})` : "";
  return new Error(`Antigravity could not ${action}${code}.`);
}

function readRequestedOption(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

export class AntigravityAgentClient implements AgentClient {
  readonly provider = PROVIDER;
  readonly capabilities = CAPABILITIES;
  readonly #sessions = new Set<AntigravitySession>();
  readonly #catalogListeners = new Set<(catalog: ProviderCatalog) => void>();
  #cachedModels: AgentModelDefinition[] | null = null;
  #cachedAtMs: number | null = null;
  #catalogVersion = 0;
  #inFlightCatalog: Promise<AgentModelDefinition[]> | null = null;
  private proxyPolicy: ProxyPolicy | undefined;

  constructor(proxyPolicy?: ProxyPolicy) {
    this.proxyPolicy = proxyPolicy;
  }

  onCatalogUpdated(listener: (catalog: ProviderCatalog) => void): () => void {
    this.#catalogListeners.add(listener);
    return () => this.#catalogListeners.delete(listener);
  }

  #notifyCatalogUpdated(models: AgentModelDefinition[]): void {
    const catalog: ProviderCatalog = {
      models: structuredClone(models),
      modes: ANTIGRAVITY_MODES,
      defaultModeId: ANTIGRAVITY_DEFAULT_MODE,
    };
    for (const listener of this.#catalogListeners) {
      listener(catalog);
    }
  }

  #syncCatalogFromSessionOptions(options: readonly SessionConfigOption[]): void {
    // Only `agy models` can seed the host default. ACP describes a single session.
    if (!this.#cachedModels) return;
    const merged = mergeSessionConfigOptionsIntoCatalog(this.#cachedModels, options);
    if (equal(this.#cachedModels, merged)) return;
    this.#cachedModels = merged;
    this.#notifyCatalogUpdated(merged);
  }

  async setDefaultProxyPolicy(policy: ProxyPolicy): Promise<void> {
    const changed = !equal(this.proxyPolicy, policy);
    this.proxyPolicy = policy;
    if (!changed) return;
    this.#catalogVersion += 1;
    this.#cachedModels = null;
    this.#cachedAtMs = null;
    this.#inFlightCatalog = null;
    await Promise.allSettled(
      Array.from(this.#sessions, (session) => session.handleProxyPolicyChanged()),
    );
  }

  async isAvailable(): Promise<boolean> {
    return (await resolveAgyExecutable()) !== null;
  }

  async getDiagnostic(): Promise<{ diagnostic: string }> {
    return {
      diagnostic: (await this.isAvailable())
        ? `The official Antigravity CLI is available. ${SIGN_IN}`
        : MISSING_CLI,
    };
  }

  async fetchCatalog(
    options?: FetchCatalogOptions,
    context?: ProviderRefreshContext,
  ): Promise<ProviderCatalog> {
    const executable = await resolveAgyExecutable();
    if (!executable) {
      throw new Error(MISSING_CLI);
    }
    const force = options?.force === true;
    if (
      !force &&
      this.#cachedModels &&
      this.#cachedModels.length > 0 &&
      this.#cachedAtMs !== null &&
      Date.now() - this.#cachedAtMs < CATALOG_CACHE_TTL_MS
    ) {
      return {
        models: structuredClone(this.#cachedModels),
        modes: ANTIGRAVITY_MODES,
        defaultModeId: ANTIGRAVITY_DEFAULT_MODE,
      };
    }

    const models = await this.#loadModelsFromCli(executable, force, context);
    return {
      models: structuredClone(models),
      modes: ANTIGRAVITY_MODES,
      defaultModeId: ANTIGRAVITY_DEFAULT_MODE,
    };
  }

  async #loadModelsFromCli(
    executable: string,
    force: boolean,
    context?: ProviderRefreshContext,
  ): Promise<AgentModelDefinition[]> {
    if (!force && this.#inFlightCatalog && !context?.signal) {
      return this.#inFlightCatalog;
    }
    const version = this.#catalogVersion;
    const run = async (): Promise<AgentModelDefinition[]> => {
      const result = context
        ? await context.runActivity("models", () =>
            listAgyModels({
              executable,
              proxyPolicy: this.proxyPolicy,
              signal: context.signal,
            }),
          )
        : await listAgyModels({
            executable,
            proxyPolicy: this.proxyPolicy,
          });
      if (result.exitCode !== 0) {
        throw classifyAgyModelsFailure(result.stderr, result.exitCode);
      }
      const parsed = parseAgyModelsOutput(result.stdout);
      if (parsed.length === 0) {
        throw new Error(ANTIGRAVITY_MODELS_EMPTY_MESSAGE);
      }
      if (this.#catalogVersion === version) {
        this.#cachedModels = parsed;
        this.#cachedAtMs = Date.now();
      }
      return parsed;
    };

    const promise = run();
    if (!context?.signal) {
      this.#inFlightCatalog = promise;
      const clearInFlight = () => {
        if (this.#inFlightCatalog === promise) {
          this.#inFlightCatalog = null;
        }
      };
      void promise.then(clearInFlight, clearInFlight);
    }
    return promise;
  }

  async listFeatures(config: AgentSessionConfig): Promise<AgentFeature[]> {
    return [
      createAntigravityWorkflowFeature(config.featureValues?.[OMP_WORKFLOW_FEATURE_ID], false),
    ];
  }

  async createSession(
    config: AgentSessionConfig,
    launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    const session = new AntigravitySession(
      config,
      null,
      () => this.proxyPolicy,
      false,
      launchContext,
      () => this.#sessions.delete(session),
      launchContext?.suppressProviderCatalogUpdates
        ? undefined
        : (options) => this.#syncCatalogFromSessionOptions(options),
    );
    this.#sessions.add(session);
    try {
      await session.open();
      return session;
    } catch (error) {
      this.#sessions.delete(session);
      throw error;
    }
  }

  async resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    launchContext?: AgentLaunchContext,
    options?: AgentResumeSessionOptions,
  ): Promise<AgentSession> {
    const cwd = overrides?.cwd ?? handle.metadata?.cwd;
    if (handle.provider !== PROVIDER || !handle.sessionId || typeof cwd !== "string") {
      throw new Error("Antigravity resume requires its native session ID and workspace directory.");
    }
    const session = new AntigravitySession(
      { ...overrides, provider: PROVIDER, cwd },
      handle.sessionId,
      () => this.proxyPolicy,
      options?.purpose === "history",
      launchContext,
      () => this.#sessions.delete(session),
      options?.purpose === "history" || launchContext?.suppressProviderCatalogUpdates
        ? undefined
        : (sessionOptions) => this.#syncCatalogFromSessionOptions(sessionOptions),
    );
    this.#sessions.add(session);
    try {
      await session.open();
      return session;
    } catch (error) {
      this.#sessions.delete(session);
      throw error;
    }
  }
}

class AntigravitySession implements AgentSession {
  readonly provider = PROVIDER;
  readonly capabilities = { ...CAPABILITIES };
  readonly #events = new Set<(event: AgentStreamEvent) => void>();
  readonly #permissions = new Map<string, PendingPermission>();
  readonly #lifetime = new AbortController();
  readonly #config: AgentSessionConfig;
  readonly #historyOnly: boolean;
  readonly #desktopTeam: AgentLaunchContext["desktopTeam"];
  #requestedModel: string | undefined;
  #requestedThinking: string | undefined;
  #selectionPending = false;
  #modeId: typeof ANTIGRAVITY_DEFAULT_MODE | typeof ANTIGRAVITY_AUTO_APPROVAL_MODE;
  #workflowMode: "standard" | "team";
  #mcpBridge: AntigravityMcpBridge | undefined;
  #hasPresentImageTool = false;
  #imageContext?: AntigravityImageContext;
  #id: string | null;
  #process: AcpProcess | undefined;
  #subagents?: AntigravitySubagents;
  #subagentProcessClosed?: Promise<void>;
  #opening: Promise<AcpProcess> | undefined;
  #turn: Turn | undefined;
  #prediction?: ComposerPrediction;
  #options: SessionConfigOption[] = [];
  #modelViaLegacySetModel = false;
  #proxyDirty = false;
  #commands: AgentSlashCommand[] = [];
  #history: TimelineEvent[] = [];
  #pendingNotifications: Array<{ message: string; level: "info" | "warning" | "error" }> = [];
  #closing: Promise<void> | undefined;

  constructor(
    config: AgentSessionConfig,
    id: string | null,
    private readonly getProxyPolicy: () => ProxyPolicy | undefined,
    historyOnly = false,
    private readonly launchContext?: AgentLaunchContext,
    private readonly onClose?: () => void,
    private readonly onOptionsObserved?: (options: readonly SessionConfigOption[]) => void,
  ) {
    if (config.sandbox)
      throw new Error("Desktop-managed sandboxes are not supported by Antigravity.");
    if (Object.keys(config.mcpServers ?? {}).length) {
      throw new Error(
        "Configure MCP servers in the Antigravity CLI on this host for Antigravity sessions.",
      );
    }
    this.#config = config;
    this.#requestedModel = readRequestedOption(config.model ?? config.featureValues?.model);
    this.#requestedThinking = readRequestedOption(
      config.thinkingOptionId ?? config.featureValues?.thinking,
    );
    this.#id = id;
    this.#historyOnly = historyOnly;
    const desktopTeam = (this.#desktopTeam = launchContext?.desktopTeam);
    this.#modeId =
      config.modeId === ANTIGRAVITY_AUTO_APPROVAL_MODE
        ? ANTIGRAVITY_AUTO_APPROVAL_MODE
        : ANTIGRAVITY_DEFAULT_MODE;
    this.#workflowMode =
      !historyOnly &&
      desktopTeam?.available === true &&
      !desktopTeam.worker &&
      config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team"
        ? "team"
        : "standard";
  }

  get id(): string | null {
    return this.#id;
  }

  get #teamAvailableForLead(): boolean {
    return (
      !this.#historyOnly &&
      this.#desktopTeam?.available === true &&
      !this.#desktopTeam.worker &&
      this.#desktopTeam.tools.tools.size > 0
    );
  }

  get #isTeamReviewerWorker(): boolean {
    return (
      !this.#historyOnly &&
      this.#desktopTeam?.available === true &&
      this.#desktopTeam.worker !== undefined &&
      this.#desktopTeam.tools.tools.size > 0
    );
  }

  get features(): AgentFeature[] {
    const list: AgentFeature[] = [];
    if (this.#teamAvailableForLead) {
      list.push(createAntigravityWorkflowFeature(this.#workflowMode, true));
    }
    for (const id of ["model", "thinking"] as const) {
      const option = configSelect(this.#options, id);
      if (option) list.push(selectFeature(id, option));
    }
    return list;
  }

  async open(): Promise<void> {
    await this.#connect(true);
  }

  #connect(initial = false): Promise<AcpProcess> {
    this.#lifetime.signal.throwIfAborted();
    if (this.#opening) return this.#opening;
    if (this.#process && !this.#process.connection.signal.aborted)
      return Promise.resolve(this.#process);
    this.#opening = this.#openProcess(initial).finally(() => {
      this.#opening = undefined;
    });
    return this.#opening;
  }

  async #openProcess(initial: boolean): Promise<AcpProcess> {
    await this.#process?.close();
    await this.#closeMcpBridge();
    await this.#subagentProcessClosed;
    const executable = await resolveAgyExecutable();
    if (!executable) throw new Error(MISSING_CLI);
    const existingId = this.#id;
    const earlyUpdates: SessionNotification[] = [];
    let acceptUpdate: (notification: SessionNotification) => void = (notification) => {
      earlyUpdates.push(notification);
    };
    const { client } = await loadAcpSdk();
    const app = client()
      .onNotification("session/update", ({ params }) => acceptUpdate(params))
      .onRequest("session/request_permission", ({ params }) => this.#requestPermission(params));
    const process = await openAcpProcess({
      cwd: this.#config.cwd,
      app,
      executable,
      proxyPolicy: this.getProxyPolicy(),
      autoApprove: !this.#historyOnly && this.#modeId === ANTIGRAVITY_AUTO_APPROVAL_MODE,
      signal: this.#lifetime.signal,
    });
    try {
      const previousRuntime = this.#runtimeInfo();
      const caps = process.initialization.agentCapabilities;
      this.capabilities.supportsSessionPersistence =
        caps?.loadSession === true || caps?.sessionCapabilities?.resume != null;
      let creationReturnedOptions = false;
      if (existingId) {
        const replay = new Replay(initial ? this.#history : null, this.#images(existingId));
        acceptUpdate = ({ sessionId, update }) => {
          if (sessionId === existingId) replay.accept(update);
        };
        await this.#reopen(process, existingId, initial, replay);
        replay.finish();
      } else {
        creationReturnedOptions = await this.#create(process);
      }
      acceptUpdate = (notification) => this.#onUpdate(notification);
      for (const notification of earlyUpdates) {
        // A creation response supersedes earlier config snapshots, but some peers
        // only advertise options through notifications.
        if (
          !creationReturnedOptions ||
          notification.update.sessionUpdate !== "config_option_update"
        ) {
          this.#onUpdate(notification);
        }
      }
      earlyUpdates.length = 0;
      await this.#applyRequestedOptions(process);
      if (!this.#isTeamReviewerWorker && isAgyConversationId(this.#id)) {
        const subagents = (this.#subagents ??= new AntigravitySubagents(
          join(homedir(), ".gemini", "antigravity-cli", "brain"),
          this.#id,
          initial && existingId !== null,
          (event) => this.#emit(event),
        ));
        await subagents.connect(!this.#historyOnly);
        if (!this.#historyOnly) {
          this.#subagentProcessClosed = process.connection.closed.then(async () => {
            const terminated = await process.close().then(
              () => true,
              () => false,
            );
            return subagents.disconnect(terminated);
          });
        }
      }
      this.#process = process;
      this.#publishOptions(previousRuntime);
      return process;
    } catch (error) {
      await Promise.allSettled([this.#closeMcpBridge(), process.close()]);
      throw safeAcpError(error, existingId ? "reopen the session" : "start a session");
    }
  }

  async #applyRequestedOptions(process: AcpProcess): Promise<void> {
    if (this.#historyOnly) return;
    this.#selectionPending = true;
    let thinking = this.#requestedThinking;
    if (this.#requestedModel) {
      const model = configSelect(this.#options, "model");
      // An absent catalog is not evidence that a previously selected model was retired.
      if (!model?.options.length) return;
      const resolved = resolveAcpModelSelection(model, this.#requestedModel, thinking);
      if (!resolved) {
        this.#warnModelFallback(model, this.#requestedModel);
        this.#selectionPending = false;
        return;
      }
      await this.#setOption(process, "model", resolved.value);
      if (configSelect(this.#options, "model")?.currentValue !== resolved.value) return;
      thinking ??= resolved.inferredThinking;
    }
    if (thinking && !(await this.#applyInitialThinking(process, thinking))) return;
    this.#selectionPending = false;
  }

  #warnModelFallback(modelOption: ConfigSelect, requestedModel: string): void {
    const activeChoice = selectFeature("model", modelOption).options.find(
      (choice) => choice.id === modelOption.currentValue,
    );
    const fallbackLabel = activeChoice?.label ?? modelOption.currentValue;
    this.#pendingNotifications.push({
      level: "warning",
      message: `Antigravity model '${requestedModel}' is no longer available; switched to ${fallbackLabel}.`,
    });
  }

  async #applyInitialThinking(process: AcpProcess, requestedThinking: string): Promise<boolean> {
    const thinkingOption = configSelect(this.#options, "thinking");
    const modelOption = configSelect(this.#options, "model");
    if (thinkingOption) {
      const resolvedThinking = resolveAcpThinkingChoice(thinkingOption, requestedThinking);
      if (!resolvedThinking) return false;
      await this.#setOption(process, "thinking", resolvedThinking);
      return (
        configSelect(this.#options, "thinking")?.currentValue === resolvedThinking &&
        (!this.#requestedModel ||
          configSelect(this.#options, "model")?.currentValue === modelOption?.currentValue)
      );
    }
    const currentModel = modelOption?.currentValue;
    if (!modelOption || !currentModel) return false;
    const variant = resolveAcpModelVariantForThinking(modelOption, currentModel, requestedThinking);
    if (!variant) return false;
    await this.#setOption(process, "model", variant);
    return configSelect(this.#options, "model")?.currentValue === variant;
  }

  #images(sessionId: string): AntigravityImageContext {
    return (this.#imageContext ??= {
      sessionId,
      imageOutputDir: join(dirname(resolveOmpDiagnosticPaths().agentDb), "blobs"),
    });
  }

  async #resolveSessionMcpServers(process: AcpProcess): Promise<NewSessionRequest["mcpServers"]> {
    if (this.#historyOnly) return [];
    const attachTeamMcp = this.#isTeamReviewerWorker || this.#workflowMode === "team";
    const hostTools = this.#isTeamReviewerWorker
      ? []
      : ((await this.launchContext?.getAntigravityHostTools?.(this.#workflowMode)) ?? []);
    const catalogs =
      attachTeamMcp && this.#desktopTeam ? [this.#desktopTeam.tools, ...hostTools] : hostTools;
    this.#hasPresentImageTool = catalogs.some((catalog) => catalog.tools.has("present_image"));
    if (!catalogs.some((catalog) => catalog.tools.size > 0)) return [];
    this.#lifetime.signal.throwIfAborted();
    const bridge = await openAntigravityMcpBridge({
      name: attachTeamMcp ? ANTIGRAVITY_TEAM_MCP_SERVER_NAME : ANTIGRAVITY_DESKTOP_MCP_SERVER_NAME,
      catalogs,
    });
    this.#mcpBridge = bridge;
    void process.connection.closed.then(() => bridge.close()).catch(() => {});
    return [bridge.acpServer];
  }

  async #closeMcpBridge(): Promise<void> {
    const bridge = this.#mcpBridge;
    this.#mcpBridge = undefined;
    await bridge?.close();
  }

  #resolveSessionMeta(process: AcpProcess): Record<string, unknown> | undefined {
    let appendPrompt: string | null = null;
    if (this.#isTeamReviewerWorker) {
      appendPrompt = ANTIGRAVITY_TEAM_REVIEWER_SYSTEM_PROMPT;
    } else if (this.#workflowMode === "team" && this.#teamAvailableForLead) {
      appendPrompt = ANTIGRAVITY_TEAM_LEAD_SYSTEM_PROMPT;
    } else if (
      !this.#historyOnly &&
      this.#workflowMode === "standard" &&
      this.#hasPresentImageTool
    ) {
      appendPrompt = ANTIGRAVITY_QR_PRESENTATION_SYSTEM_PROMPT;
    }
    if (!appendPrompt) return undefined;
    const meta = process.initialization.agentCapabilities?._meta as
      | { antigravity?: { systemPrompt?: { append?: boolean } } }
      | undefined;
    if (meta?.antigravity?.systemPrompt?.append !== true) return undefined;
    return {
      antigravity: {
        systemPrompt: { append: appendPrompt },
      },
    };
  }

  async #reopen(
    process: AcpProcess,
    sessionId: string,
    initial: boolean,
    replay: Replay,
  ): Promise<void> {
    const caps = process.initialization.agentCapabilities;
    const canResume = caps?.sessionCapabilities?.resume != null;
    const mcpServers = await this.#resolveSessionMcpServers(process);
    const _meta = this.#resolveSessionMeta(process);
    const request = {
      cwd: this.#config.cwd,
      mcpServers,
      sessionId,
      ...(_meta ? { _meta } : {}),
    };
    // Load replays history. Keep it off the live timeline, which has its own journal.
    let result: SessionResponseWithModels | undefined;
    if (caps?.loadSession && (initial || !canResume)) {
      result = await process.connection.agent.request<
        LoadSessionResponse | undefined,
        LoadSessionRequest
      >("session/load", request, controlDeadline());
    } else if (canResume) {
      result = await process.connection.agent.request<
        ResumeSessionResponse | undefined,
        ResumeSessionRequest
      >("session/resume", request, controlDeadline());
    } else {
      throw new Error("The installed Antigravity CLI cannot resume ACP sessions.");
    }
    const resolved = resolveSessionConfigOptions(result?.configOptions, result?.models);
    const useResult =
      hasSelectableConfigOptions(resolved.options) || !hasSelectableConfigOptions(replay.options);
    this.#modelViaLegacySetModel = useResult ? resolved.synthesizedModel : false;
    let nextOptions = replay.options ?? [];
    if (useResult && resolved.options.length > 0) {
      nextOptions = resolved.options;
    }
    this.#replaceOptions(nextOptions);
    this.#commands = replay.commands ?? this.#commands;
  }

  async #create(process: AcpProcess): Promise<boolean> {
    const mcpServers = await this.#resolveSessionMcpServers(process);
    const _meta = this.#resolveSessionMeta(process);
    const result = await process.connection.agent.request<NewSessionResponse, NewSessionRequest>(
      "session/new",
      { cwd: this.#config.cwd, mcpServers, ...(_meta ? { _meta } : {}) },
      controlDeadline(),
    );
    if (!result.sessionId) throw new Error("Antigravity returned no session ID.");
    this.#id = result.sessionId;
    const resolved = resolveSessionConfigOptions(
      result.configOptions,
      (result as SessionResponseWithModels).models,
    );
    this.#options = resolved.options;
    this.#modelViaLegacySetModel = resolved.synthesizedModel;
    return hasSelectableConfigOptions(resolved.options);
  }

  subscribe(callback: (event: AgentStreamEvent) => void): () => void {
    this.#events.add(callback);
    return () => this.#events.delete(callback);
  }

  #emit(event: AgentStreamEvent): void {
    for (const listener of this.#events) listener(event);
  }

  #timeline(turn: Turn, item: AgentTimelineItem): void {
    turn.timeline?.push(item);
    this.#emit({ type: "timeline", provider: PROVIDER, turnId: turn.id, item });
  }

  #onConfigUpdate(options: SessionConfigOption[]): void {
    if (configSelect(options, "model")) {
      this.#modelViaLegacySetModel = false;
    } else if (this.#modelViaLegacySetModel) {
      const legacyModel = configSelect(this.#options, "model");
      if (legacyModel) options = [legacyModel, ...options];
    } else if (this.#requestedModel) {
      this.#selectionPending = true;
    }
    this.#replaceOptions(options);
  }

  #onUpdate({ sessionId, update }: SessionNotification): void {
    if (sessionId !== this.#id || this.#lifetime.signal.aborted) return;
    if (update.sessionUpdate === "config_option_update") {
      this.#onConfigUpdate(update.configOptions);
      return;
    }
    if (update.sessionUpdate === "available_commands_update") {
      this.#commands = mapCommands(update.availableCommands);
      return;
    }
    if (update.sessionUpdate === "session_info_update") {
      if (update.title)
        this.#emit({
          type: "session_title_changed",
          provider: PROVIDER,
          sessionId,
          title: update.title,
        });
      return;
    }
    const turn = this.#turn;
    if (!turn || turn.canceled) return;
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
        if (update.content.type === "text") {
          this.#handleMessageChunk(turn, update.content.text, update.messageId ?? undefined);
        }
        break;
      case "agent_thought_chunk":
        if (update.content.type === "text") {
          this.#flushPendingWarning(turn);
          turn.hasStreamedOutput = true;
          this.#timeline(turn, { type: "reasoning", text: update.content.text });
        }
        break;
      case "tool_call":
      case "tool_call_update": {
        this.#flushPendingWarning(turn);
        turn.hasStreamedOutput = true;
        const tool = applyToolUpdate(turn.tools.get(update.toolCallId), update);
        turn.tools.set(tool.toolCallId, tool);
        turn.textQuestions.acceptTool(update);
        for (const item of makeToolRows(tool, this.#images(sessionId))) this.#timeline(turn, item);
        this.#subagents?.acceptTool(tool);
        break;
      }
    }
  }

  #handleMessageChunk(turn: Turn, text: string, messageId?: string): void {
    if (
      !turn.hasStreamedOutput &&
      !turn.pendingWarning &&
      turn.tools.size === 0 &&
      text.trimStart().startsWith("⚠")
    ) {
      turn.pendingWarning = { text, messageId };
      return;
    }
    this.#flushPendingWarning(turn);
    turn.hasStreamedOutput = true;
    turn.text.push(text);
    turn.textQuestions.acceptText(text);
    this.#timeline(turn, { type: "assistant_message", text, messageId });
  }

  #flushPendingWarning(turn: Turn): void {
    const pending = turn.pendingWarning;
    if (!pending) return;
    turn.pendingWarning = undefined;
    turn.hasStreamedOutput = true;
    turn.text.push(pending.text);
    this.#timeline(turn, {
      type: "assistant_message",
      text: pending.text,
      messageId: pending.messageId,
    });
  }

  async #resetProcess(process: AcpProcess): Promise<void> {
    if (this.#process === process) this.#process = undefined;
    await process.close().catch(() => {});
  }

  async handleProxyPolicyChanged(): Promise<void> {
    if (this.#historyOnly || this.#lifetime.signal.aborted) return;
    if (this.#turn) {
      this.#proxyDirty = true;
      return;
    }
    if (!this.capabilities.supportsSessionPersistence || !this.#id) return;
    const missingModel = !configSelect(this.#options, "model");
    if (this.#process) {
      await this.#resetProcess(this.#process);
    }
    if (missingModel && !this.#lifetime.signal.aborted) {
      await this.#connect().catch(() => {});
    }
  }

  async #requestPermission(params: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const turn = this.#turn;
    if (!turn || turn.canceled || params.sessionId !== this.#id || this.#lifetime.signal.aborted) {
      return { outcome: { outcome: "cancelled" } };
    }
    const actions = params.options.map((option) => ({
      id: option.optionId,
      label: option.name,
      behavior:
        option.kind === "allow_once" || option.kind === "allow_always"
          ? ("allow" as const)
          : ("deny" as const),
    }));
    if (!actions.length) return { outcome: { outcome: "cancelled" } };
    const answer = Promise.withResolvers<RequestPermissionResponse>();
    const tool = applyToolUpdate(turn.tools.get(params.toolCall.toolCallId), params.toolCall);
    const item = makeToolRows(tool, this.#images(params.sessionId))[0]!;
    const request: AgentPermissionRequest = {
      id: randomUUID(),
      provider: PROVIDER,
      kind: "tool",
      name: item.name,
      title: item.name,
      detail: item.detail,
      actions,
    };
    this.#permissions.set(request.id, { request, turnId: turn.id, reply: answer });
    this.#emit({ type: "permission_requested", provider: PROVIDER, turnId: turn.id, request });
    return answer.promise;
  }

  getPendingPermissions(): AgentPermissionRequest[] {
    return Array.from(this.#permissions.values(), (entry) => entry.request);
  }

  async respondToPermission(id: string, response: AgentPermissionResponse): Promise<void> {
    const entry = this.#permissions.get(id);
    if (!entry) throw new Error("This Antigravity approval is no longer pending.");
    const action = entry.request.actions?.find(
      (candidate) => candidate.id === response.selectedActionId,
    );
    if (response.selectedActionId !== undefined && action?.behavior !== response.behavior) {
      throw new Error("This Antigravity approval choice is invalid.");
    }
    // A generic Allow must never choose Allow Always on the user's behalf.
    if (response.behavior === "allow" && !action)
      throw new Error("Choose an Antigravity approval option.");
    this.#permissions.delete(id);
    entry.reply.resolve({
      outcome: action ? { outcome: "selected", optionId: action.id } : { outcome: "cancelled" },
    });
    this.#emit({
      type: "permission_resolved",
      provider: PROVIDER,
      requestId: id,
      resolution: response,
      turnId: entry.turnId,
    });
  }

  #cancelPermissions(turn: Turn): void {
    for (const [id, entry] of this.#permissions) {
      if (entry.turnId !== turn.id) continue;
      this.#permissions.delete(id);
      entry.reply.resolve({ outcome: { outcome: "cancelled" } });
      this.#emit({
        type: "permission_resolved",
        provider: PROVIDER,
        requestId: id,
        resolution: { behavior: "deny" },
        turnId: turn.id,
      });
    }
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {
    yield* this.#history;
    yield* this.streamSubagentHistory();
  }

  async *streamSubagentHistory(): AsyncGenerator<AgentStreamEvent> {
    if (this.#subagents) yield* this.#subagents.history();
  }

  #clearPrediction(): void {
    const prediction = this.#prediction;
    this.#prediction = undefined;
    prediction?.controller.abort();
  }

  async predictNextMessage(
    { turnId, excludeTurnId }: AgentComposerPredictionOptions = {},
    generate?: ComposerPredictionGenerator,
  ): Promise<AgentComposerPrediction | null> {
    const prediction = this.#prediction;
    if (
      !generate ||
      !prediction ||
      prediction.turnId === excludeTurnId ||
      (turnId !== undefined && turnId !== prediction.turnId)
    ) {
      return null;
    }
    prediction.result ??= generate({
      user: prediction.user,
      assistant: prediction.assistant,
      signal: prediction.controller.signal,
    }).catch(() => null);
    const text = await prediction.result;
    return this.#prediction === prediction ? { turnId: prediction.turnId, text } : null;
  }

  async run(prompt: AgentPromptInput, options?: AgentRunOptions): Promise<AgentRunResult> {
    const turn = this.#start(prompt, options, []);
    const result = await turn.done.promise;
    if ("error" in result) throw result.error;
    return result.result;
  }

  async startTurn(
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<{ turnId: string }> {
    return { turnId: this.#start(prompt, options).id };
  }

  #predictionInput(text: string, options?: AgentRunOptions): string | undefined {
    if (this.#desktopTeam?.worker || options?.sourceAgentId) return undefined;
    // 总控由 Worker 汇报唤醒时，沿用用户原话，不把内部调度消息发给预测模型。
    if (
      this.#workflowMode === "team" &&
      options?.sourceKind === "service" &&
      options.desktopTeamTicket
    ) {
      return options.desktopTeamPredictionUser;
    }
    if (options?.sourceKind && options.sourceKind !== "user") return undefined;
    return text.slice(-2000);
  }

  #start(
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
    timeline?: AgentTimelineItem[],
  ): Turn {
    if (this.#historyOnly || this.#lifetime.signal.aborted)
      throw new Error("Antigravity session is not active.");
    if (this.#turn) throw new Error("An Antigravity turn is already active.");
    const rawBlocks = promptBlocks(prompt);
    const brief =
      this.#isTeamReviewerWorker || this.#workflowMode === "team"
        ? options?.desktopTeamBrief?.trim()
        : undefined;
    const blocks: ContentBlock[] = brief
      ? [
          { type: "text", text: `<desktop_team_brief>\n${brief}\n</desktop_team_brief>\n\n` },
          ...rawBlocks,
        ]
      : rawBlocks;
    const submission = captureLocalSubmission(prompt, options?.clientMessageId ?? null);
    const predictionUser = this.#predictionInput(submission.text, options);
    const turn: Turn = {
      id: randomUUID(),
      predictionUser,
      text: [],
      tools: new Map(),
      textQuestions: new TextQuestions(),
      done: Promise.withResolvers<TurnResult>(),
      canceled: false,
      hasStreamedOutput: false,
      timeline,
    };
    this.#turn = turn;
    this.#clearPrediction();
    this.#emit({ type: "turn_started", provider: PROVIDER, turnId: turn.id });
    this.#timeline(turn, {
      ...submission,
      sourceKind: options?.sourceKind,
      sourceAgentId: options?.sourceAgentId,
    });
    void this.#prompt(turn, blocks);
    return turn;
  }

  async #prompt(turn: Turn, blocks: ContentBlock[]): Promise<void> {
    let failure: Error | undefined;
    let endTurn = false;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const outcome = await this.#runPromptAttempt(turn, blocks, attempt === 0);
        if (outcome.retry) continue;
        failure = outcome.failure;
        endTurn = outcome.endTurn === true;
        break;
      }
    } catch (error) {
      this.#flushPendingWarning(turn);
      failure = safeAcpError(error, "complete the turn");
    } finally {
      this.#flushPendingWarning(turn);
      this.#subagents?.promptRunning(false);
      this.#settleTurnTools(turn, endTurn, failure);
      if (this.#proxyDirty && !this.#lifetime.signal.aborted) {
        this.#proxyDirty = false;
        const staleProcess = this.#process;
        if (staleProcess) void this.#resetProcess(staleProcess);
      }
      const finalText = turn.text.join("");
      if (turn.canceled) {
        this.#emit({
          type: "turn_canceled",
          provider: PROVIDER,
          turnId: turn.id,
          reason: "Antigravity turn canceled",
        });
      } else if (failure) {
        this.#emit({
          type: "turn_failed",
          provider: PROVIDER,
          turnId: turn.id,
          error: failure.message,
        });
      } else {
        if (
          endTurn &&
          turn.predictionUser?.trim() &&
          finalText.trim() &&
          !this.#turn &&
          !this.#lifetime.signal.aborted
        ) {
          this.#prediction = {
            turnId: turn.id,
            user: turn.predictionUser,
            assistant: finalText.slice(-4000),
            controller: new AbortController(),
          };
        }
        this.#emit({
          type: "turn_completed",
          provider: PROVIDER,
          turnId: turn.id,
          ...(this.#prediction ? { composerPrediction: true } : {}),
        });
      }
      turn.done.resolve(
        failure && !turn.canceled
          ? { error: failure }
          : {
              result: {
                sessionId: this.#id!,
                finalText,
                timeline: turn.timeline ?? [],
                canceled: turn.canceled,
              },
            },
      );
    }
  }

  async #recoverModelCatalog(
    process: AcpProcess,
    canRetry: boolean,
    warning?: { text: string; elapsedMs: number },
  ): Promise<{ retry: true } | { failure: Error }> {
    await this.#resetProcess(process);
    if (
      canRetry &&
      this.capabilities.supportsSessionPersistence &&
      (!warning || warning.elapsedMs < FAST_MODEL_CATALOG_RETRY_THRESHOLD_MS)
    ) {
      return { retry: true };
    }
    if (!warning) {
      return {
        failure: new Error(
          "Antigravity CLI could not apply the selected model or thinking level. Check the available models and network/proxy settings, then retry.",
        ),
      };
    }
    const detail = warning.text.trim().replace(/^⚠\s*/, "");
    return {
      failure: new Error(
        `${detail}. Antigravity CLI could not load its model catalog; check network/proxy settings or sign in again with \`agy acp --login\`, then retry.`,
      ),
    };
  }

  async #runPromptAttempt(
    turn: Turn,
    blocks: ContentBlock[],
    canRetry: boolean,
  ): Promise<{ retry?: true; failure?: Error; endTurn?: boolean }> {
    const process = await this.#connect();
    if (turn.canceled) return {};
    if (
      blocks.some((block) => block.type === "image") &&
      !process.initialization.agentCapabilities?.promptCapabilities?.image
    ) {
      return {
        failure: new Error("The installed Antigravity CLI does not support ACP image prompts."),
      };
    }
    // A late config_option_update can supply the missing choices on the same process.
    // Never submit a prompt against the CLI default while a selection is outstanding.
    if (this.#selectionPending) {
      await this.#applyRequestedOptions(process);
      if (turn.canceled) return {};
      if (this.#selectionPending) return this.#recoverModelCatalog(process, canRetry);
    }
    for (const notice of this.#pendingNotifications) {
      this.#timeline(turn, { type: "extension_notification", ...notice });
    }
    this.#pendingNotifications.length = 0;
    this.#subagents?.promptRunning(true);
    const startedAt = Date.now();
    const result = await process.connection.agent.request("session/prompt", {
      sessionId: this.#id!,
      prompt: blocks,
    });
    turn.canceled ||= result.stopReason === "cancelled";
    if (result.stopReason === "refusal") {
      this.#flushPendingWarning(turn);
      return { failure: new Error("Antigravity refused this request.") };
    }
    const pendingWarning = turn.pendingWarning;
    if (
      !turn.canceled &&
      !turn.hasStreamedOutput &&
      turn.tools.size === 0 &&
      pendingWarning &&
      pendingWarning.text.trimStart().search(MODEL_CATALOG_ERROR) === 0
    ) {
      const elapsedMs = Date.now() - startedAt;
      turn.pendingWarning = undefined;
      return this.#recoverModelCatalog(process, canRetry, { text: pendingWarning.text, elapsedMs });
    }
    this.#flushPendingWarning(turn);
    if (!turn.canceled && MODEL_CATALOG_ERROR.test(turn.text.join(""))) {
      // Earlier steps already ran; do not replay side effects, but drop the poisoned
      // subprocess so the next turn reconnects with a fresh model catalog.
      turn.predictionUser = undefined;
      await this.#resetProcess(process);
    }
    return { endTurn: result.stopReason === "end_turn" };
  }

  #settleTurnTools(turn: Turn, endTurn: boolean, failure?: Error): void {
    this.#cancelPermissions(turn);
    this.#turn = undefined;
    const delivered =
      endTurn && !turn.canceled && !failure ? turn.textQuestions.delivered : undefined;
    for (const tool of turn.tools.values()) {
      if (isTerminalTool(tool)) continue;
      const deliveredAsText = delivered?.has(tool.toolCallId);
      for (const item of makeToolRows(tool, this.#imageContext)) {
        if (turn.canceled || deliveredAsText) {
          this.#timeline(turn, {
            ...item,
            status: turn.canceled ? "canceled" : "completed",
            error: null,
          });
        } else {
          this.#timeline(turn, {
            ...item,
            status: "failed",
            error: failure?.message ?? "Antigravity did not report a tool result.",
          });
        }
      }
    }
  }

  interrupt(): Promise<void> {
    const turn = this.#turn;
    if (!turn) return Promise.resolve();
    if (turn.stopping) return turn.stopping;
    turn.canceled = true;
    this.#cancelPermissions(turn);
    turn.stopping = this.#stopTurn(turn);
    return turn.stopping;
  }

  async #stopTurn(turn: Turn): Promise<void> {
    const process = this.#process;
    if (!process || process.connection.signal.aborted) {
      if (process) await process.close();
      await turn.done.promise;
      return;
    }
    void process.connection.agent
      .notify("session/cancel", { sessionId: this.#id! })
      .catch(() => {});
    const deadline = Promise.withResolvers<void>();
    const timer = setTimeout(deadline.resolve, CANCEL_TIMEOUT_MS);
    try {
      await Promise.race([turn.done.promise, deadline.promise]);
      if (this.#turn === turn) await process.close();
      await turn.done.promise;
    } finally {
      clearTimeout(timer);
    }
  }

  describePersistence(): AgentPersistenceHandle | null {
    return this.#id && this.capabilities.supportsSessionPersistence
      ? { provider: PROVIDER, sessionId: this.#id, metadata: { cwd: this.#config.cwd } }
      : null;
  }

  async getRuntimeInfo(): Promise<AgentRuntimeInfo> {
    return this.#runtimeInfo();
  }

  #runtimeInfo(): AgentRuntimeInfo {
    const modelOption = configSelect(this.#options, "model");
    const thinkingOption = configSelect(this.#options, "thinking");
    return {
      provider: PROVIDER,
      sessionId: this.#id,
      model: modelOption?.currentValue ?? null,
      thinkingOptionId: thinkingOption?.currentValue ?? inferThinkingFromModelOption(modelOption),
      modeId: this.#modeId,
    };
  }

  #replaceOptions(options: SessionConfigOption[]): void {
    // Opening a process can report CLI defaults before the configured choices are restored.
    const before = this.#opening ? undefined : this.#runtimeInfo();
    this.#options = options;
    if (before) this.#publishOptions(before);
  }

  #publishOptions(before: AgentRuntimeInfo): void {
    const after = this.#runtimeInfo();
    if (this.onOptionsObserved && hasSelectableConfigOptions(this.#options)) {
      this.onOptionsObserved(this.#options);
    }
    if (after.model !== before.model) {
      this.#clearPrediction();
      this.#emit({ type: "model_changed", provider: PROVIDER, runtimeInfo: after });
    }
    if (after.thinkingOptionId !== before.thinkingOptionId)
      this.#emit({
        type: "thinking_option_changed",
        provider: PROVIDER,
        thinkingOptionId: after.thinkingOptionId ?? null,
      });
    this.#emit({ type: "features_changed", provider: PROVIDER });
  }
  async #setOption(process: AcpProcess, id: "model" | "thinking", value: string): Promise<void> {
    const option = configSelect(this.#options, id);
    if (!option || !selectFeature(id, option).options.some((choice) => choice.id === value)) {
      throw new Error(`This Antigravity ${id} option is no longer available.`);
    }
    if (option.currentValue === value) return;
    if (id === "model") this.#clearPrediction();
    if (id === "model" && this.#modelViaLegacySetModel) {
      await process.connection.agent
        .request<unknown, { sessionId: string; modelId: string }>(
          "session/set_model",
          {
            sessionId: this.#id!,
            modelId: value,
          },
          controlDeadline(),
        )
        .catch(async (error: unknown) => {
          if (isAcpRequestError(error) && error.code === -32800) await process.close();
          throw safeAcpError(error, `change ${id}`);
        });
      if (this.#modelViaLegacySetModel) {
        this.#replaceOptions(
          this.#options.map((entry) =>
            entry.type === "select" && (entry.category === "model" || entry.id === "model")
              ? { ...entry, currentValue: value }
              : entry,
          ),
        );
      }
      return;
    }
    const result = await process.connection.agent
      .request(
        "session/set_config_option",
        {
          sessionId: this.#id!,
          configId: option.id,
          value,
        },
        controlDeadline(),
      )
      .catch(async (error: unknown) => {
        // After an uncertain control operation, reopen the durable session rather
        // than trusting a stale choice while the subprocess may still apply it.
        if (isAcpRequestError(error) && error.code === -32800) await process.close();
        throw safeAcpError(error, `change ${id}`);
      });
    if (configSelect(result.configOptions, "model")) {
      this.#modelViaLegacySetModel = false;
    }
    this.#replaceOptions(result.configOptions);
  }

  async setFeature(id: string, value: unknown): Promise<void> {
    if (id === OMP_WORKFLOW_FEATURE_ID) {
      if (!this.#teamAvailableForLead) {
        throw new Error("Team workflow is unavailable for this Antigravity session.");
      }
      if (value !== "standard" && value !== "team") {
        throw new Error(`Invalid Antigravity workflow '${String(value)}'`);
      }
      if (this.#turn || this.#opening) {
        throw new Error("Wait for the current Antigravity turn to finish before changing options.");
      }
      if (this.#workflowMode === value) return;
      this.#workflowMode = value;
      const process = this.#process;
      this.#process = undefined;
      // Reopen with only the new role's tools. Abort calls from the old role before waiting for ACP.
      await Promise.all([this.#closeMcpBridge(), process?.close()]);
      this.#emit({ type: "features_changed", provider: PROVIDER });
      return;
    }
    if (id === "model") {
      if (typeof value !== "string") {
        throw new Error(
          "Antigravity supports only the model and thinking options advertised by agy.",
        );
      }
      await this.setModel(value);
      return;
    }
    if (id === "thinking") {
      if (typeof value !== "string") {
        throw new Error(
          "Antigravity supports only the model and thinking options advertised by agy.",
        );
      }
      await this.setThinkingOption(value);
      return;
    }
    throw new Error("Antigravity supports only the model and thinking options advertised by agy.");
  }

  async setModel(value: string | null): Promise<void> {
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(
        "Antigravity supports only the model and thinking options advertised by agy.",
      );
    }
    if (this.#turn) {
      throw new Error("Wait for the current Antigravity turn to finish before changing options.");
    }
    const process = await this.#connect();
    const modelOption = configSelect(this.#options, "model");
    if (!modelOption) {
      throw new Error("This Antigravity model option is no longer available.");
    }
    const currentThinking = this.#runtimeInfo().thinkingOptionId;
    const resolved = resolveAcpModelSelection(modelOption, value, currentThinking);
    if (!resolved) {
      throw new Error("This Antigravity model option is no longer available.");
    }
    await this.#setOption(process, "model", resolved.value);
    if (resolved.inferredThinking) {
      const thinkingOption = configSelect(this.#options, "thinking");
      const resolvedThinking = thinkingOption
        ? resolveAcpThinkingChoice(thinkingOption, resolved.inferredThinking)
        : null;
      if (resolvedThinking && thinkingOption?.currentValue !== resolvedThinking) {
        await this.#setOption(process, "thinking", resolvedThinking);
      }
    }
    this.#requestedModel = value.trim();
  }

  async setThinkingOption(value: string | null): Promise<void> {
    if (value === null) {
      this.#requestedThinking = undefined;
      return;
    }
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(
        "Antigravity supports only the model and thinking options advertised by agy.",
      );
    }
    if (this.#turn) {
      throw new Error("Wait for the current Antigravity turn to finish before changing options.");
    }
    const process = await this.#connect();
    const thinkingOption = configSelect(this.#options, "thinking");
    if (thinkingOption) {
      const resolved = resolveAcpThinkingChoice(thinkingOption, value);
      if (!resolved) {
        throw new Error("This Antigravity thinking option is no longer available.");
      }
      await this.#setOption(process, "thinking", resolved);
      this.#requestedThinking = value.trim();
      return;
    }
    const modelOption = configSelect(this.#options, "model");
    const currentModel = modelOption?.currentValue;
    if (modelOption && currentModel) {
      const variant = resolveAcpModelVariantForThinking(modelOption, currentModel, value);
      if (variant) {
        await this.#setOption(process, "model", variant);
        this.#requestedThinking = value.trim();
        return;
      }
      const parsedCurrent = parseEffortSuffix(currentModel);
      if (parsedCurrent && parsedCurrent.effort === value.trim().toLowerCase()) {
        this.#requestedThinking = value.trim();
        return;
      }
    }
    throw new Error("This Antigravity thinking option is no longer available.");
  }
  async getAvailableModes(): Promise<AgentMode[]> {
    return ANTIGRAVITY_MODES;
  }
  async getCurrentMode(): Promise<string> {
    return this.#modeId;
  }
  async setMode(modeId: string): Promise<void> {
    if (modeId !== ANTIGRAVITY_DEFAULT_MODE && modeId !== ANTIGRAVITY_AUTO_APPROVAL_MODE) {
      throw new Error(`Unknown Antigravity approval mode '${modeId}'.`);
    }
    if (modeId === this.#modeId) return;
    if (this.#turn || this.#opening) {
      throw new Error(
        "Wait for the current Antigravity turn to finish before changing approval mode.",
      );
    }
    if (!this.capabilities.supportsSessionPersistence) {
      throw new Error(
        "This Antigravity CLI cannot resume the conversation to change approval mode.",
      );
    }
    this.#modeId = modeId;
    // The permission flag is process-scoped. The next turn resumes the same ACP session.
    if (this.#process) await this.#resetProcess(this.#process);
  }
  async listCommands(): Promise<AgentSlashCommand[]> {
    return this.#commands;
  }

  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    this.#clearPrediction();
    const turn = this.#turn;
    if (turn) {
      turn.canceled = true;
      this.#cancelPermissions(turn);
    }
    this.#lifetime.abort(new Error("Antigravity session closed"));
    await this.#opening?.catch(() => {});
    await this.#closeMcpBridge();
    await this.#process?.close();
    await this.#subagentProcessClosed;
    await turn?.done.promise;
    this.#events.clear();
    this.onClose?.();
  }

  async terminate(): Promise<void> {
    await this.close();
  }
}

function mapCommands(
  commands: Array<{ name: string; description: string; input?: { hint: string } | null }>,
): AgentSlashCommand[] {
  return commands.map((command) => ({
    name: command.name.replace(/^\//, ""),
    description: command.description,
    argumentHint: command.input?.hint ?? "",
  }));
}

function isTerminalTool(tool: ToolCallUpdate): boolean {
  return tool.status === "completed" || tool.status === "failed";
}

// agy ACP presents ask_question as assistant text and waits for a new prompt
// rather than completing the tool call in the current turn.
class TextQuestions {
  #awaitingText?: Set<string>;
  #delivered?: Set<string>;

  get delivered(): ReadonlySet<string> | undefined {
    return this.#delivered;
  }

  acceptTool(update: ToolCallUpdate): void {
    if (update.name !== "ask_question" && update.title !== "Run ask_question") return;
    if (!isTerminalTool(update) && !this.#delivered?.has(update.toolCallId)) {
      (this.#awaitingText ??= new Set()).add(update.toolCallId);
    }
  }

  acceptText(text: string): void {
    if (!this.#awaitingText || !/\S/.test(text)) return;
    if (!this.#delivered) {
      this.#delivered = this.#awaitingText;
    } else {
      for (const id of this.#awaitingText) this.#delivered.add(id);
    }
    this.#awaitingText = undefined;
  }

  nextTurn(): void {
    this.#awaitingText = undefined;
  }
}

class Replay {
  readonly #tools = new Map<string, ToolCallUpdate>();
  readonly #textQuestions = new TextQuestions();
  options?: SessionConfigOption[];
  commands?: AgentSlashCommand[];

  constructor(
    readonly rows: TimelineEvent[] | null,
    private readonly images: AntigravityImageContext,
  ) {}

  accept(update: SessionNotification["update"]): void {
    let item: AgentTimelineItem;
    switch (update.sessionUpdate) {
      case "config_option_update":
        this.options = update.configOptions;
        return;
      case "available_commands_update":
        this.commands = mapCommands(update.availableCommands);
        return;
      case "tool_call":
      case "tool_call_update": {
        if (!this.rows) return;
        const tool = applyToolUpdate(this.#tools.get(update.toolCallId), update);
        this.#tools.set(tool.toolCallId, tool);
        this.#textQuestions.acceptTool(update);
        for (const row of makeToolRows(tool, this.images))
          this.rows.push({ type: "timeline", provider: PROVIDER, item: row });
        return;
      }
      case "agent_message_chunk":
      case "user_message_chunk":
        if (update.sessionUpdate === "user_message_chunk") this.#textQuestions.nextTurn();
        if (update.content.type !== "text") return;
        if (update.sessionUpdate === "agent_message_chunk") {
          this.#textQuestions.acceptText(update.content.text);
        }
        item = {
          type:
            update.sessionUpdate === "agent_message_chunk" ? "assistant_message" : "user_message",
          text: update.content.text,
          messageId: update.messageId ?? undefined,
        };
        break;
      case "agent_thought_chunk":
        if (update.content.type !== "text") return;
        item = { type: "reasoning", text: update.content.text };
        break;
      default:
        return;
    }
    this.rows?.push({ type: "timeline", provider: PROVIDER, item });
  }

  finish(): void {
    const { rows } = this;
    const delivered = this.#textQuestions.delivered;
    if (!rows || !delivered) return;
    // Load replays messages, not prompt responses. Only infer completion from
    // text in the same turn, and let any explicit terminal update win.
    for (const id of delivered) {
      const tool = this.#tools.get(id);
      if (!tool || isTerminalTool(tool)) continue;
      for (const item of makeToolRows({ ...tool, status: "completed" }, this.images)) {
        rows.push({ type: "timeline", provider: PROVIDER, item });
      }
    }
  }
}
