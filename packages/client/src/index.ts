import type {
  AgentSnapshotPayload,
  CreateAgentRequestMessage,
  FetchAgentsResponseMessage,
  FetchWorkspacesRequestMessage,
  FetchWorkspacesResponseMessage,
  GetProvidersSnapshotResponseMessage,
  ListAvailableProvidersResponse,
  ListProviderFeaturesRequestMessage,
  ListProviderFeaturesResponseMessage,
  ListProviderFeaturesScope,
  ListProviderModelsResponseMessage,
  ListProviderModesResponseMessage,
  MutableDaemonConfig,
  ForgeAuthLoginStartResponse,
  ForgeAuthLoginFinishResponse,
  ForgeAuthLoginCancelResponse,
  FileWriteResult,
  WorkspaceFileTarget,
  ForgeAuthLogoutResponse,
  MutableDaemonConfigPatch,
  OmpCustomProviderInput,
  OmpProviderLoginFinishResponseMessage,
  OmpProviderLoginCancelResponseMessage,
  OmpProviderLoginStartResponseMessage,
  OmpProviderApiKeySetResponseMessage,
  OmpCodexAccountsImportResponseMessage,
  OmpCodexAccountPriorityResponseMessage,
  OmpInstallationStatus,
  OmpProviderManagementGetResponseMessage,
  OmpCodexResetSettingsGetResponseMessage,
  OmpCodexResetSettingsUpdateResponseMessage,
  OmpCodexResetCreditConsumeResult,
  OmpClaudeLimitResetConsumeResult,
  OmpProviderManagementSaveResponseMessage,
  OmpSubagentSettingsGetResponseMessage,
  OmpSubagentSettingsUpdateResponseMessage,
  OmpSubagentSettingsEnabledUpdateResponseMessage,
  OmpMemorySettingsGetResponseMessage,
  OmpMemorySettingsUpdateResponseMessage,
  OmpMemorySettingsPatch,
  OmpProviderContextWindowOverridesUpdateResponseMessage,
  OmpProviderManagementAddResponseMessage,
  OmpProviderManagementRemoveResponseMessage,
  ProviderDiagnosticResponseMessage,
  ProjectPlacementPayload,
  RefreshProvidersSnapshotResponseMessage,
  SendAgentMessageRequest,
  SessionOutboundMessage,
  ServerInfoStatusPayload,
  WorkspaceProjectDescriptorPayload,
  WorkspaceDescriptorPayload,
  WorkspaceCreateRequest,
} from "@omp-desktop/protocol/messages";
import { DaemonClient } from "./daemon-client.js";
import { createDesktopPluginActions, type DesktopPluginActions } from "./desktop-plugins.js";
import type { AgentPermissionResponse } from "@omp-desktop/protocol/agent-types";
import type {
  TeamActivity,
  TeamMessage,
  TeamRequest,
  TeamResult,
  TeamView,
} from "@omp-desktop/protocol/agent-team";
import type { GeneratedImage, ImageGenerationInput } from "@omp-desktop/protocol/image-generation";
export type { GeneratedImage, ImageGenerationInput } from "@omp-desktop/protocol/image-generation";
export type {
  TeamActivity,
  TeamMessage,
  TeamNote,
  TeamPhase,
  TeamView,
  TeamWorkerPhase,
  TeamWorkerView,
} from "@omp-desktop/protocol/agent-team";
export type {
  DesktopPluginActions,
  PluginCatalogSnapshot,
  PluginConfigurationSnapshot,
  PluginApproval,
  PluginExpectedInstallation,
} from "./desktop-plugins.js";
import type {
  FetchAgentsEntry,
  FetchAgentsOptions,
  FetchAgentsPageInfo,
  FetchAgentTimelineCursor,
  FetchAgentTimelineDirection,
  FetchAgentTimelinePayload,
  FetchAgentTimelineProjection,
  WaitForFinishResult,
  WorkspaceFileEntry,
  WorkspaceFileWriteInput,
  WorkspaceTextFile,
} from "./daemon-client.js";
export type { AgentPromptContextPayload } from "./daemon-client.js";
export type { FileWriteResult, WorkspaceFileTarget } from "@omp-desktop/protocol/messages";
export type {
  WorkspaceFileEntry,
  WorkspaceFileVersion,
  WorkspaceFileWriteInput,
  WorkspaceTextFile,
} from "./daemon-client.js";

/**
 * Coding turns routinely run for minutes, so the handle waits far longer than
 * the transport's own conservative default.
 */
const DEFAULT_WAIT_FOR_FINISH_MS = 10 * 60_000;

export type ConnectionState =
  | { status: "idle" }
  | { status: "connecting"; attempt: number }
  | { status: "connected" }
  | { status: "disconnected"; reason?: string }
  | { status: "disposed" };

export interface OmpLogger {
  debug(obj: object, msg?: string): void;
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

export interface OmpClientConfig {
  url: string;
  clientId?: string;
  appVersion?: string;
  runtimeGeneration?: number | null;
  password?: string;
  authHeader?: string;
  suppressSendErrors?: boolean;
  logger?: OmpLogger;
  connectTimeoutMs?: number;
  e2ee?: {
    enabled?: boolean;
    daemonPublicKeyB64?: string;
  };
  reconnect?: {
    enabled?: boolean;
    baseDelayMs?: number;
    maxDelayMs?: number;
  };
  runtimeMetricsIntervalMs?: number;
  runtimeMetricsWindowMs?: number;
}

export type OmpWorkspace = WorkspaceDescriptorPayload;
export type OmpAgent = AgentSnapshotPayload;
export type OmpAgentListOptions = FetchAgentsOptions;

export interface OmpAgentListResult {
  requestId: string;
  subscriptionId?: string | null;
  entries: FetchAgentsEntry[];
  pageInfo: FetchAgentsPageInfo;
  sync?: FetchAgentsResponseMessage["payload"]["sync"];
}
export type OmpWorkspaceListOptions = Omit<FetchWorkspacesRequestMessage, "type" | "requestId"> & {
  requestId?: string;
};

export interface OmpWorkspaceListResult {
  requestId: string;
  subscriptionId?: string | null;
  entries: OmpWorkspace[];
  emptyProjects: WorkspaceProjectDescriptorPayload[];
  pageInfo: FetchWorkspacesResponseMessage["payload"]["pageInfo"];
}

export interface OmpWorkspaceOpenOptions {
  cwd: string;
  requestId?: string;
}

export type OmpWorkspaceCreateOptions = Omit<WorkspaceCreateRequest, "type" | "requestId"> & {
  requestId?: string;
};

export interface OmpWorkspaceArchiveResult {
  requestId: string;
  workspaceId: string;
  archivedAt: string | null;
  error: string | null;
}

export type OmpWorkspaceUpdate = Extract<
  SessionOutboundMessage,
  { type: "workspace_update" }
>["payload"];

export type OmpWorkspaceUpdateHandler = (update: OmpWorkspaceUpdate) => void;

export interface OmpWorkspaceHandle {
  readonly id: string;
  readonly projectId: string | null;
  readonly directory: string | null;
  readonly name: string | null;
  readonly status: OmpWorkspace["status"] | null;
  readonly agents: {
    create(options: OmpWorkspaceAgentCreateOptions): Promise<OmpAgentHandle>;
  };
  current(): OmpWorkspace | null;
  refresh(options?: { requestId?: string }): Promise<OmpWorkspace | null>;
  setTitle(title: string | null, requestId?: string): Promise<{ title: string | null }>;
  archive(requestId?: string): Promise<OmpWorkspaceArchiveResult>;
  /**
   * Subscribes to already-emitted daemon workspace_update events for this id.
   * This returns a local unsubscribe function; it does not own app cache state or
   * send a daemon unsubscribe RPC. Call `workspaces.list({ subscribe: {} })` when
   * the daemon should start streaming workspace directory updates.
   */
  subscribe(handler: (update: OmpWorkspaceUpdate) => void): () => void;
}

export interface OmpWorkspaceActions {
  list(options?: OmpWorkspaceListOptions): Promise<OmpWorkspaceListResult>;
  ref(workspace: string | OmpWorkspace): OmpWorkspaceHandle;
  open(input: string | OmpWorkspaceOpenOptions, requestId?: string): Promise<OmpWorkspaceHandle>;
  create(options: OmpWorkspaceCreateOptions): Promise<OmpWorkspaceHandle>;
  archive(
    workspace: string | OmpWorkspaceHandle,
    requestId?: string,
  ): Promise<OmpWorkspaceArchiveResult>;
  /**
   * Local event subscription over the low-level driver's workspace_update stream.
   * The returned function only removes this SDK listener.
   */
  subscribe(handler: OmpWorkspaceUpdateHandler): () => void;
}

type OmpAgentSessionConfig = CreateAgentRequestMessage["config"];
export type OmpAgentProvider = OmpAgentSessionConfig["provider"];

export type OmpProviderFeatureValues = Record<string, unknown>;

export interface OmpAgentConfig {
  /** Provider id, optionally followed by `/model`; omission uses the provider default. */
  provider: string;
  modeId?: OmpAgentSessionConfig["modeId"];
  thinkingOptionId?: OmpAgentSessionConfig["thinkingOptionId"];
  featureValues?: OmpProviderFeatureValues;
  /** JSON-safe provider-native settings, validated by the selected provider. */
  options?: OmpAgentSessionConfig["providerOptions"];
  systemPrompt?: OmpAgentSessionConfig["systemPrompt"];
  toolPolicy?: OmpAgentSessionConfig["toolPolicy"];
  mcpServers?: OmpAgentSessionConfig["mcpServers"];
  sandbox?: OmpAgentSessionConfig["sandbox"];
  proxyPolicy?: OmpAgentSessionConfig["proxyPolicy"];
}

export interface OmpAgentConfiguration extends OmpAgentConfig {
  model?: string;
  cwd: string;
  title?: string | null;
}

export interface OmpProviderResolveCreateConfigInput {
  provider: string;
  cwd: string;
  model?: string | null;
  modeId?: string | null;
  thinkingOptionId?: string | null;
  featureValues?: OmpProviderFeatureValues;
}

export interface OmpProviderResolvedCreateConfig {
  provider: string;
  model?: string;
  modeId?: string;
  thinkingOptionId?: string;
  featureValues?: OmpProviderFeatureValues;
}

export interface OmpAgentCreateOptions {
  config: OmpAgentConfig;
  cwd: string;
  parent?: string | OmpAgentHandle;
  title?: OmpAgentSessionConfig["title"];
  env?: CreateAgentRequestMessage["env"];
  locale?: CreateAgentRequestMessage["locale"];
  prompt?: string;
  clientMessageId?: string;
  outputSchema?: Record<string, unknown>;
  images?: CreateAgentRequestMessage["images"];
  attachments?: CreateAgentRequestMessage["attachments"];
  git?: CreateAgentRequestMessage["git"];
  worktree?: CreateAgentRequestMessage["worktree"];
  autoArchive?: CreateAgentRequestMessage["autoArchive"];
  unattended?: boolean;
  background?: boolean;
  notifyOnFinish?: boolean;
  requestId?: string;
  labels?: Record<string, string>;
}

export type OmpWorkspaceAgentCreateOptions = Omit<OmpAgentCreateOptions, "cwd">;

export interface OmpAgentRefetchResult {
  agent: OmpAgent;
  project: ProjectPlacementPayload | null;
}

export interface OmpAgentTimelineRefetchOptions {
  direction?: FetchAgentTimelineDirection;
  cursor?: FetchAgentTimelineCursor;
  limit?: number;
  projection?: FetchAgentTimelineProjection;
  requestId?: string;
}

export interface OmpAgentSendOptions {
  messageId?: string;
  images?: Array<{ data: string; mimeType: string }>;
  attachments?: SendAgentMessageRequest["attachments"];
  /** Reject atomically if the target already has an active run. */
  requireIdle?: boolean;
  /** Only host-bound plugin service sessions may assert service origin. */
  sourceKind?: "service";
}

export interface OmpAgentRunOptions extends OmpAgentSendOptions {
  timeoutMs?: number;
  /** Cancels this wait only; the underlying agent continues running. */
  signal?: AbortSignal;
}

export type OmpAgentRunResult = WaitForFinishResult;

export type OmpAgentUpdate = Extract<SessionOutboundMessage, { type: "agent_update" }>["payload"];

export type OmpAgentStream = Extract<SessionOutboundMessage, { type: "agent_stream" }>["payload"];

export type OmpAgentUpdateHandler = (update: OmpAgentUpdate) => void;

export interface OmpAgentTimelineHandle {
  /**
   * Fetches a fresh timeline page through the existing daemon RPC. If the daemon
   * includes an agent snapshot in the response, the parent handle is updated to
   * that value.
   */
  refetch(options?: OmpAgentTimelineRefetchOptions): Promise<FetchAgentTimelinePayload>;
  /**
   * Local listener for agent_stream events matching this handle id. It does not
   * retain timeline entries or own application cache state.
   */
  subscribe(handler: (event: OmpAgentStream) => void): () => void;
}
export interface OmpAgentObservation {
  snapshot: OmpAgent;
  timeline: FetchAgentTimelinePayload;
  unsubscribe: () => void;
}

export interface OmpAgentHandle {
  readonly id: string;
  readonly workspaceId: string | null;
  readonly cwd: string | null;
  readonly status: OmpAgent["status"] | null;
  readonly timeline: OmpAgentTimelineHandle;
  current(): OmpAgent | null;
  refresh(requestId?: string): Promise<OmpAgentRefetchResult | null>;
  /** Reads persisted create configuration without activating the agent runtime. */
  configuration(): Promise<OmpAgentConfiguration>;
  send(text: string, options?: OmpAgentSendOptions): Promise<void>;
  /** Sends a prompt and resolves when that turn finishes or needs attention. */
  run(text: string, options?: OmpAgentRunOptions): Promise<OmpAgentRunResult>;
  /** Waits for the current turn, including one started with `prompt`. */
  waitForFinish(timeoutMs?: number): Promise<OmpAgentRunResult>;
  archive(): Promise<{ archivedAt: string }>;
  detach(): Promise<void>;
  subscribe(handler: (update: OmpAgentUpdate) => void): () => void;
  stop(): Promise<void>;
  compact(): Promise<void>;
  setModel(modelId: string | null): Promise<void>;
  respondToPermission(requestId: string, response: AgentPermissionResponse): Promise<void>;
  observe(handler: (stream: OmpAgentStream) => void): Promise<OmpAgentObservation>;
}

export interface OmpAgentActions {
  list(options?: OmpAgentListOptions): Promise<OmpAgentListResult>;
  ref(agent: string | OmpAgent): OmpAgentHandle;
  create(options: OmpAgentCreateOptions): Promise<OmpAgentHandle>;
  /** Leases global agent changes, including archive and deletion, independently of UI listings. */
  watch(handler: OmpAgentUpdateHandler): Promise<() => void>;
  /**
   * Local event subscription over the low-level driver's agent_update stream.
   * The returned function only removes this SDK listener.
   */
  subscribe(handler: OmpAgentUpdateHandler): () => void;
}

export type OmpProviderModelsResult = ListProviderModelsResponseMessage["payload"];
export type OmpProviderModesResult = ListProviderModesResponseMessage["payload"];
type OmpProviderFeaturesDraft = ListProviderFeaturesRequestMessage["draftConfig"];
export interface OmpProviderFeaturesInput extends Omit<
  OmpProviderFeaturesDraft,
  "provider" | "model"
> {
  /** Provider id, optionally followed by `/model`. */
  provider: string;
}
export type OmpProviderFeaturesResult = ListProviderFeaturesResponseMessage["payload"];
export type OmpProviderAvailabilityResult = ListAvailableProvidersResponse["payload"];
export type OmpProviderSnapshotResult = GetProvidersSnapshotResponseMessage["payload"];
export type OmpProviderSnapshotUpdate = Extract<
  SessionOutboundMessage,
  { type: "providers_snapshot_update" }
>["payload"];
export type OmpProviderRefreshResult = RefreshProvidersSnapshotResponseMessage["payload"];
export type OmpProviderDiagnosticResult = ProviderDiagnosticResponseMessage["payload"];

export interface OmpProviderListOptions {
  cwd?: string;
  requestId?: string;
}

export interface OmpProviderRefreshOptions {
  cwd?: string;
  providers?: OmpAgentProvider[];
  requestId?: string;
}

export interface OmpProviderWaitOptions extends OmpProviderListOptions {
  timeoutMs?: number;
}

export interface OmpProviderActions {
  resolveCreateConfig(
    config: OmpProviderResolveCreateConfigInput,
  ): Promise<OmpProviderResolvedCreateConfig>;
  listModels(
    provider: OmpAgentProvider,
    options?: OmpProviderListOptions,
  ): Promise<OmpProviderModelsResult>;
  listModes(
    provider: OmpAgentProvider,
    options?: OmpProviderListOptions,
  ): Promise<OmpProviderModesResult>;
  listFeatures(
    draftConfig: OmpProviderFeaturesInput,
    options?: {
      requestId?: string;
      scope?: ListProviderFeaturesScope;
      allowTeam?: boolean;
    },
  ): Promise<OmpProviderFeaturesResult>;
  listAvailable(options?: { requestId?: string }): Promise<OmpProviderAvailabilityResult>;
  snapshot(options?: OmpProviderListOptions): Promise<OmpProviderSnapshotResult>;
  /** Resolves after the daemon's lazy provider discovery has finished. */
  waitForReady(options?: OmpProviderWaitOptions): Promise<OmpProviderSnapshotResult>;
  refresh(options?: OmpProviderRefreshOptions): Promise<OmpProviderRefreshResult>;
  diagnostic(
    provider: OmpAgentProvider,
    options?: { requestId?: string },
  ): Promise<OmpProviderDiagnosticResult>;
  subscribe(handler: (update: OmpProviderSnapshotUpdate) => void): () => void;
}

export interface OmpConfigActions {
  /**
   * Reads daemon config through the existing config RPC. Provider profiles,
   * custom provider entries, keys/env, custom binaries, and provider enablement
   * are currently config-file-shaped daemon state, so the SDK exposes this raw
   * typed surface instead of pretending there are higher-level provider-settings
   * RPCs.
   */
  get(requestId?: string): Promise<{ requestId: string; config: MutableDaemonConfig }>;
  /**
   * Patches daemon config through the existing config RPC. The daemon validates
   * and persists supported fields; unsupported provider/settings workflows remain
   * daemon gaps until first-class RPCs exist.
   */
  patch(
    config: MutableDaemonConfigPatch,
    requestId?: string,
  ): Promise<{ requestId: string; config: MutableDaemonConfig }>;
}
export interface OmpNativePluginActions {
  list: DaemonClient["listOmpPlugins"];
  install: DaemonClient["installOmpPlugin"];
  upgrade: DaemonClient["upgradeOmpPlugin"];
  remove: DaemonClient["removeOmpPlugin"];
  setEnabled: DaemonClient["setOmpPluginEnabled"];
  doctor: DaemonClient["runOmpPluginDoctor"];
  getManagement: DaemonClient["getOmpPluginManagement"];
  updateManagement: DaemonClient["updateOmpPluginManagement"];
  marketplaces: {
    list: DaemonClient["listOmpPluginMarketplaces"];
    add: DaemonClient["addOmpPluginMarketplace"];
    remove: DaemonClient["removeOmpPluginMarketplace"];
    update: DaemonClient["updateOmpPluginMarketplace"];
  };
}

export interface OmpProviderManagementActions {
  plugins: OmpNativePluginActions;
  getProviderManagement(options?: {
    requestId?: string;
  }): Promise<OmpProviderManagementGetResponseMessage["payload"]>;
  getCodexResetSettings(options?: {
    requestId?: string;
  }): Promise<OmpCodexResetSettingsGetResponseMessage["payload"]>;
  updateCodexResetSettings(
    enabled: boolean,
    options?: { requestId?: string },
  ): Promise<OmpCodexResetSettingsUpdateResponseMessage["payload"]>;
  consumeCodexResetCredit(
    credentialId: number,
    creditId: string,
    redeemRequestId: string,
  ): Promise<OmpCodexResetCreditConsumeResult>;
  consumeClaudeLimitReset(
    credentialId: number,
    grantId: string,
    redeemRequestId: string,
  ): Promise<OmpClaudeLimitResetConsumeResult>;
  saveProviderConfig(
    configYaml: string,
    options?: { requestId?: string },
  ): Promise<OmpProviderManagementSaveResponseMessage["payload"]>;
  getSubagentSettings(options?: {
    requestId?: string;
  }): Promise<OmpSubagentSettingsGetResponseMessage["payload"]>;
  updateSubagentModel(
    agentName: string,
    model: string | null,
    options?: { requestId?: string; fastMode?: boolean | "ultrafast" | null },
  ): Promise<OmpSubagentSettingsUpdateResponseMessage["payload"]>;
  updateSubagentSettingsEnabled(
    enabled: boolean,
    options?: { requestId?: string },
  ): Promise<OmpSubagentSettingsEnabledUpdateResponseMessage["payload"]>;
  getMemorySettings(options?: {
    requestId?: string;
  }): Promise<OmpMemorySettingsGetResponseMessage["payload"]>;
  updateMemorySettings(
    expectedRevision: string,
    patch: OmpMemorySettingsPatch,
    options?: { requestId?: string },
  ): Promise<OmpMemorySettingsUpdateResponseMessage["payload"]>;
  updateModelContextWindowOverrides(
    providerId: string,
    overrides: Record<string, number | null>,
    options?: { requestId?: string },
  ): Promise<OmpProviderContextWindowOverridesUpdateResponseMessage["payload"]>;
  addProvider(
    provider: OmpCustomProviderInput,
    options?: { requestId?: string },
  ): Promise<OmpProviderManagementAddResponseMessage["payload"]>;
  removeProvider(
    providerId: string,
    options?: { requestId?: string },
  ): Promise<OmpProviderManagementRemoveResponseMessage["payload"]>;
  getInstallationStatus(options?: {
    requestId?: string;
    checkForUpdates?: boolean;
  }): Promise<OmpInstallationStatus>;
  install(options?: {
    requestId?: string;
    strategy?: "immediate" | "stop-agents" | "defer";
  }): Promise<OmpInstallationStatus>;
  cancelInstall(options?: { requestId?: string }): Promise<OmpInstallationStatus>;
  setProviderApiKey(
    providerId: string,
    apiKey: string,
    options?: { requestId?: string },
  ): Promise<OmpProviderApiKeySetResponseMessage["payload"]>;
  importCodexRefreshToken(
    refreshToken: string,
    options?: { requestId?: string },
  ): Promise<OmpCodexAccountsImportResponseMessage["payload"]>;
  setCodexAccountPriority(
    credentialId: number,
    priority: number | null,
    options?: { requestId?: string },
  ): Promise<OmpCodexAccountPriorityResponseMessage["payload"]>;
  startProviderLogin(
    providerId: string,
    options?: { requestId?: string },
  ): Promise<OmpProviderLoginStartResponseMessage["payload"]>;
  finishProviderLogin(
    flowId: string,
    input?: string,
    options?: { requestId?: string },
  ): Promise<OmpProviderLoginFinishResponseMessage["payload"]>;
  cancelProviderLogin(
    flowId: string,
    options?: { requestId?: string },
  ): Promise<OmpProviderLoginCancelResponseMessage["payload"]>;
}

export interface OmpForgeAuthActions {
  start(
    input: { forge: string; cwd?: string; host?: string },
    requestId?: string,
  ): Promise<ForgeAuthLoginStartResponse["payload"]>;
  finish(flowId: string, requestId?: string): Promise<ForgeAuthLoginFinishResponse["payload"]>;
  cancel(flowId: string, requestId?: string): Promise<ForgeAuthLoginCancelResponse["payload"]>;
  logout(
    input: { forge: string; cwd?: string; host?: string },
    requestId?: string,
  ): Promise<ForgeAuthLogoutResponse["payload"]>;
}

export interface OmpImageActions {
  /** Generates an image on this host. Aborting also cancels the host request. */
  generate(
    input: ImageGenerationInput,
    options?: { signal?: AbortSignal },
  ): Promise<GeneratedImage>;
}

/** Files relative to a registered project root or workspace checkout on this host. */
export interface OmpWorkspaceFileActions {
  /** Lists a directory, or returns null if it does not exist. Use "." for the scope root. */
  list(target: WorkspaceFileTarget): Promise<WorkspaceFileEntry[] | null>;
  /** Reads UTF-8 text and its revision, or returns null if the file does not exist. */
  read(target: WorkspaceFileTarget): Promise<WorkspaceTextFile | null>;
  /** Creates a directory; succeeds if the target is already a directory. */
  mkdir(target: WorkspaceFileTarget): Promise<void>;
  /** Creates a complete file atomically. Returns false if any entry already exists. */
  create(input: WorkspaceFileTarget & { content: string }): Promise<boolean>;
  /** Replaces text only at the expected revision (or modification time if no revision was supplied). */
  write(input: WorkspaceFileWriteInput): Promise<FileWriteResult>;
}

export interface OmpTeamViewOptions {
  includeAssignments?: boolean;
}

export interface OmpTeamGetOptions extends OmpTeamViewOptions {
  cycle?: number;
}

export interface OmpTeamActivityOptions {
  after?: number;
  limit?: number;
}

export interface OmpTeamSendMessageInput {
  to: TeamMessage["to"];
  text: string;
  urgent?: boolean;
}

export interface OmpTeamChangedEvent {
  leadId: string;
  revision: number;
}

export interface OmpTeamActions {
  get(leadId: string, options?: OmpTeamGetOptions): Promise<TeamView | null>;
  watch(leadId: string, options?: OmpTeamViewOptions): Promise<TeamView | null>;
  unwatch(leadId: string): Promise<void>;
  activity(leadId: string, cycle: number, options?: OmpTeamActivityOptions): Promise<TeamActivity>;
  pause(leadId: string, options?: OmpTeamViewOptions): Promise<TeamView | null>;
  resume(leadId: string, options?: OmpTeamViewOptions): Promise<TeamView | null>;
  stop(leadId: string, options?: OmpTeamViewOptions): Promise<TeamView | null>;
  cancelWorker(
    leadId: string,
    workerId: string,
    options?: OmpTeamViewOptions,
  ): Promise<TeamView | null>;
  sendMessage(leadId: string, input: OmpTeamSendMessageInput): Promise<TeamActivity>;
  setNote(leadId: string, input: { key: string; value: string }): Promise<TeamActivity>;
  deleteNote(leadId: string, key: string): Promise<TeamActivity>;
  subscribe(handler: (event: OmpTeamChangedEvent) => void): () => void;
}

export interface OmpApi {
  readonly hostId: string;
  readonly host: { info(): Promise<ServerInfoStatusPayload> };
  readonly plugins: DesktopPluginActions;
  readonly workspaces: OmpWorkspaceActions;
  readonly workspaceFiles: OmpWorkspaceFileActions;
  readonly agents: OmpAgentActions;
  readonly teams: OmpTeamActions;
  readonly images: OmpImageActions;
  readonly providers: OmpProviderActions;
  readonly config: OmpConfigActions;
  readonly omp: OmpProviderManagementActions;
  readonly forgeAuth: OmpForgeAuthActions;
}

export interface OmpClient extends OmpApi {
  connect(): Promise<void>;
  close(): Promise<void>;
  ensureConnected(): void;
  getConnectionState(): ConnectionState;
}

export function createOmpClient(config: OmpClientConfig): OmpClient {
  const daemonClient = new DaemonClient({
    ...config,
    clientId: config.clientId ?? createGeneratedClientId(),
    clientType: "cli",
  });
  return Object.assign(createOmpApi(daemonClient), {
    connect: () => daemonClient.connect(),
    close: () => daemonClient.close(),
    ensureConnected: () => daemonClient.ensureConnected(),
    getConnectionState: () => daemonClient.getConnectionState(),
  });
}

export function createOmpApi(daemonClient: DaemonClient): OmpApi {
  const createAgentHandle = createAgentHandleFactory(daemonClient);
  const createAgent = async (
    options: OmpAgentCreateOptions,
    placement?: { workspaceId: string; cwd: string },
  ) => {
    const { config: agentConfig, cwd, parent, title, prompt, ...requestOptions } = options;
    const { provider: providerModel, options: providerOptions, ...runtimeConfig } = agentConfig;
    const { provider, model } = parseProviderModel(providerModel);
    const effectiveCwd = placement?.cwd ?? cwd;
    const agent = await daemonClient.createAgent({
      ...requestOptions,
      config: {
        ...runtimeConfig,
        provider,
        model,
        cwd: effectiveCwd,
        ...(title !== undefined ? { title } : {}),
        ...(providerOptions !== undefined ? { providerOptions } : {}),
      },
      ...(placement ? { workspaceId: placement.workspaceId } : {}),
      ...(parent ? { callerAgentId: resolveAgentId(parent) } : {}),
      ...(prompt !== undefined ? { initialPrompt: prompt } : {}),
    });
    return createAgentHandle(agent);
  };
  const createWorkspaceHandle = createWorkspaceHandleFactory(daemonClient, createAgent);

  return {
    get hostId() {
      const host = daemonClient.getLastServerInfoMessage()?.serverId;
      if (!host) throw new Error("Selected daemon host is not connected");
      return host;
    },
    host: {
      info: async () => {
        const info = daemonClient.getLastServerInfoMessage();
        if (!info) throw new Error("Selected daemon host is not connected");
        return info;
      },
    },
    plugins: createDesktopPluginActions(daemonClient),
    workspaces: {
      list: (options) => daemonClient.fetchWorkspaces(options),
      ref: (workspace) => createWorkspaceHandle(workspace),
      open: (input, requestId) =>
        openWorkspace(daemonClient, createWorkspaceHandle, input, requestId),
      create: async ({ requestId, ...options }) => {
        const result = await daemonClient.createWorkspace(options, requestId);
        if (result.error || !result.workspace) {
          throw new Error(result.error ?? "The daemon did not create a workspace");
        }
        return createWorkspaceHandle(result.workspace);
      },
      archive: (workspace, requestId) =>
        daemonClient.archiveWorkspace(resolveWorkspaceId(workspace), undefined, requestId),
      subscribe: (handler) =>
        daemonClient.on("workspace_update", (message) => {
          handler(message.payload);
        }),
    },
    workspaceFiles: {
      list: (target) => daemonClient.listWorkspaceFiles(target),
      read: (target) => daemonClient.readWorkspaceFile(target),
      mkdir: async (target) => {
        await daemonClient.createWorkspaceFileEntry(target, { kind: "directory" });
      },
      create: (input) =>
        daemonClient.createWorkspaceFileEntry(input, { kind: "file", content: input.content }),
      write: (input) => daemonClient.writeWorkspaceFile(input),
    },
    agents: {
      list: (options) => daemonClient.fetchAgents(options),
      ref: (agent) => createAgentHandle(agent),
      create: (options) => createAgent(options),
      watch: (handler) => daemonClient.watchAgents(handler),
      subscribe: (handler) =>
        daemonClient.on("agent_update", (message) => {
          handler(message.payload);
        }),
    },
    teams: createTeamActions(daemonClient),
    images: {
      generate: (input, options) => daemonClient.generateImage(input, options),
    },
    providers: {
      resolveCreateConfig: ({ provider: providerModel, model: requestedModel, ...config }) => {
        const { provider, model } = parseProviderModel(providerModel);
        return daemonClient.resolveProviderCreateConfig({
          ...config,
          provider,
          model: requestedModel ?? model,
        });
      },
      listModels: (provider, options) => daemonClient.listProviderModels(provider, options),
      listModes: (provider, options) => daemonClient.listProviderModes(provider, options),
      listFeatures: ({ provider: providerModel, ...draftConfig }, options) => {
        const { provider, model } = parseProviderModel(providerModel);
        return daemonClient.listProviderFeatures({ ...draftConfig, provider, model }, options);
      },
      listAvailable: (options) => daemonClient.listAvailableProviders(options),
      snapshot: (options) => daemonClient.getProvidersSnapshot(options),
      waitForReady: (options) => waitForProvidersReady(daemonClient, options),
      refresh: (options) => daemonClient.refreshProvidersSnapshot(options),
      diagnostic: (provider, options) => daemonClient.getProviderDiagnostic(provider, options),
      subscribe: (handler) =>
        daemonClient.on("providers_snapshot_update", (message) => {
          handler(message.payload);
        }),
    },
    config: {
      get: (requestId) => daemonClient.getDaemonConfig(requestId),
      patch: (patch, requestId) => daemonClient.patchDaemonConfig(patch, requestId),
    },
    omp: {
      plugins: {
        list: (cwd) => daemonClient.listOmpPlugins(cwd),
        install: (input) => daemonClient.installOmpPlugin(input),
        upgrade: (name, scope, cwd) => daemonClient.upgradeOmpPlugin(name, scope, cwd),
        remove: (name, scope, cwd) => daemonClient.removeOmpPlugin(name, scope, cwd),
        setEnabled: (name, enabled, scope, cwd) =>
          daemonClient.setOmpPluginEnabled(name, enabled, scope, cwd),
        doctor: (fix, cwd) => daemonClient.runOmpPluginDoctor(fix, cwd),
        getManagement: (input) => daemonClient.getOmpPluginManagement(input),
        updateManagement: (input) => daemonClient.updateOmpPluginManagement(input),
        marketplaces: {
          list: (cwd) => daemonClient.listOmpPluginMarketplaces(cwd),
          add: (source, cwd) => daemonClient.addOmpPluginMarketplace(source, cwd),
          remove: (name, cwd) => daemonClient.removeOmpPluginMarketplace(name, cwd),
          update: (name, cwd) => daemonClient.updateOmpPluginMarketplace(name, cwd),
        },
      },
      getProviderManagement: (options) => daemonClient.getOmpProviderManagement(options),
      getCodexResetSettings: (options) => daemonClient.getOmpCodexResetSettings(options),
      updateCodexResetSettings: (enabled, options) =>
        daemonClient.updateOmpCodexResetSettings(enabled, options),
      consumeCodexResetCredit: (credentialId, creditId, redeemRequestId) =>
        daemonClient.consumeOmpCodexResetCredit(credentialId, creditId, redeemRequestId),
      consumeClaudeLimitReset: (credentialId, grantId, redeemRequestId) =>
        daemonClient.consumeOmpClaudeLimitReset(credentialId, grantId, redeemRequestId),
      saveProviderConfig: (configYaml, options) =>
        daemonClient.saveOmpProviderConfig(configYaml, options),
      getSubagentSettings: (options) => daemonClient.getOmpSubagentSettings(options),
      updateSubagentModel: (agentName, model, options) =>
        daemonClient.updateOmpSubagentModel(agentName, model, options),
      updateSubagentSettingsEnabled: (enabled, options) =>
        daemonClient.updateOmpSubagentSettingsEnabled(enabled, options),
      getMemorySettings: (options) => daemonClient.getOmpMemorySettings(options),
      updateMemorySettings: (expectedRevision, patch, options) =>
        daemonClient.updateOmpMemorySettings(expectedRevision, patch, options),
      updateModelContextWindowOverrides: (providerId, overrides, options) =>
        daemonClient.updateOmpModelContextWindowOverrides(providerId, overrides, options),
      addProvider: (provider, options) => daemonClient.addOmpProvider(provider, options),
      removeProvider: (providerId, options) => daemonClient.removeOmpProvider(providerId, options),
      getInstallationStatus: (options) => daemonClient.getOmpInstallationStatus(options),
      install: (options) => daemonClient.installOmp(options),
      cancelInstall: (options) => daemonClient.cancelOmpInstall(options),
      setProviderApiKey: (providerId, apiKey, options) =>
        daemonClient.setOmpProviderApiKey(providerId, apiKey, options),
      importCodexRefreshToken: (refreshToken, options) =>
        daemonClient.importOmpCodexRefreshToken(refreshToken, options),
      setCodexAccountPriority: (credentialId, priority, options) =>
        daemonClient.setOmpCodexAccountPriority(credentialId, priority, options),
      startProviderLogin: (providerId, options) =>
        daemonClient.startOmpProviderLogin(providerId, options),
      finishProviderLogin: (flowId, input, options) =>
        daemonClient.finishOmpProviderLogin(flowId, input, options),
      cancelProviderLogin: (flowId, options) =>
        daemonClient.cancelOmpProviderLogin(flowId, options),
    },
    forgeAuth: {
      start: (input, requestId) => daemonClient.startForgeLogin(input, requestId),
      finish: (flowId, requestId) => daemonClient.finishForgeLogin(flowId, requestId),
      cancel: (flowId, requestId) => daemonClient.cancelForgeLogin(flowId, requestId),
      logout: (input, requestId) => daemonClient.logoutForge(input, requestId),
    },
  };
}

type WorkspaceHandleFactory = (workspace: string | OmpWorkspace) => OmpWorkspaceHandle;
type AgentHandleFactory = (agent: string | OmpAgent) => OmpAgentHandle;
type CreateAgent = (
  options: OmpAgentCreateOptions,
  placement?: { workspaceId: string; cwd: string },
) => Promise<OmpAgentHandle>;

function createWorkspaceHandleFactory(
  daemonClient: DaemonClient,
  createAgent: CreateAgent,
): WorkspaceHandleFactory {
  return (workspace) => {
    const id = typeof workspace === "string" ? workspace : workspace.id;
    let current = typeof workspace === "string" ? null : workspace;

    const refresh = async (options?: { requestId?: string }) => {
      let cursor: string | undefined;
      let requestId = options?.requestId;
      do {
        const result = await daemonClient.fetchWorkspaces({
          requestId,
          page: { limit: 200, ...(cursor ? { cursor } : {}) },
        });
        const match = result.entries.find((entry) => entry.id === id);
        if (match) {
          current = match;
          return current;
        }
        cursor = result.pageInfo.nextCursor ?? undefined;
        requestId = undefined;
      } while (cursor);
      current = null;
      return current;
    };

    return {
      id,
      get projectId() {
        return current?.projectId ?? null;
      },
      get directory() {
        return current?.workspaceDirectory ?? null;
      },
      get name() {
        return current?.name ?? null;
      },
      get status() {
        return current?.status ?? null;
      },
      agents: {
        create: async (options) => {
          const snapshot = current ?? (await refresh());
          if (!snapshot?.workspaceDirectory) {
            throw new Error(`Workspace ${id} has no available directory`);
          }
          return createAgent(
            { ...options, cwd: snapshot.workspaceDirectory },
            { workspaceId: id, cwd: snapshot.workspaceDirectory },
          );
        },
      },
      current: () => current,
      refresh,
      setTitle: (title, requestId) => daemonClient.setWorkspaceTitle(id, title, requestId),
      archive: async (requestId) => {
        const result = await daemonClient.archiveWorkspace(id, undefined, requestId);
        if (current) {
          current = { ...current, archivingAt: result.archivedAt };
        }
        return result;
      },
      subscribe: (handler) =>
        daemonClient.on("workspace_update", (message) => {
          const update = message.payload;
          if (update.kind === "upsert" && update.workspace.id === id) {
            current = update.workspace;
            handler(update);
          }
          if (update.kind === "remove" && update.id === id) {
            current = null;
            handler(update);
          }
        }),
    };
  };
}

function createAgentHandleFactory(daemonClient: DaemonClient): AgentHandleFactory {
  return (agent) => {
    const id = typeof agent === "string" ? agent : agent.id;
    let current = typeof agent === "string" ? null : agent;

    const handle: OmpAgentHandle = {
      id,
      timeline: {
        refetch: async (options) => {
          const result = await daemonClient.fetchAgentTimeline(id, options);
          if (result.agent) {
            current = result.agent;
          }
          return result;
        },
        subscribe: (handler) =>
          daemonClient.on("agent_stream", (message) => {
            if (message.payload.agentId === id) {
              handler(message.payload);
            }
          }),
      },
      get workspaceId() {
        return current?.workspaceId ?? null;
      },
      get cwd() {
        return current?.cwd ?? null;
      },
      get status() {
        return current?.status ?? null;
      },
      current: () => current,
      refresh: async (requestId) => {
        const result = await daemonClient.fetchAgent({ agentId: id, requestId });
        current = result?.agent ?? null;
        return result;
      },
      configuration: async () => {
        const { providerOptions, ...config } = await daemonClient.getAgentConfiguration(id);
        return {
          ...config,
          provider: config.model ? `${config.provider}/${config.model}` : config.provider,
          ...(providerOptions !== undefined ? { options: providerOptions } : {}),
        };
      },
      send: async (text, options) => {
        await daemonClient.sendAgentMessage(id, text, options);
      },
      run: async (text, options) => {
        const result = await daemonClient.runAgent(id, text, {
          ...options,
          timeoutMs: options?.timeoutMs ?? DEFAULT_WAIT_FOR_FINISH_MS,
        });
        if (result.final) {
          current = result.final;
        }
        return result;
      },
      waitForFinish: async (timeoutMs) => {
        const result = await daemonClient.waitForFinish(
          id,
          timeoutMs ?? DEFAULT_WAIT_FOR_FINISH_MS,
        );
        if (result.final) {
          current = result.final;
        }
        return result;
      },
      archive: async () => {
        const result = await daemonClient.archiveAgent(id);
        if (current) {
          current = { ...current, archivedAt: result.archivedAt };
        }
        return result;
      },
      detach: async () => {
        await daemonClient.detachAgent(id);
      },
      stop: () => daemonClient.cancelAgent(id),
      compact: () => daemonClient.sendAgentMessage(id, "/compact"),
      setModel: (modelId) => daemonClient.setAgentModel(id, modelId),
      respondToPermission: (requestId, response) =>
        daemonClient.respondToPermission(id, requestId, response),
      observe: async (handler) => {
        let ready = false;
        let disposed = false;
        let flush: ReturnType<typeof setTimeout> | undefined;
        let release: (() => void) | undefined;
        const buffered: OmpAgentStream[] = [];
        const unsubscribe = daemonClient.on("agent_stream", (message) => {
          if (message.payload.agentId !== id || disposed) return;
          if (ready) handler(message.payload);
          else buffered.push(message.payload);
        });
        const dispose = () => {
          if (disposed) return;
          disposed = true;
          clearTimeout(flush);
          buffered.length = 0;
          unsubscribe();
          release?.();
        };
        try {
          release = await daemonClient.acquireAgentTimelineSubscription(id);
          const timeline = await daemonClient.fetchAgentTimeline(id, {
            direction: "tail",
            limit: 0,
            projection: "canonical",
          });
          const fetched = await daemonClient.fetchAgent({ agentId: id });
          if (!fetched?.agent) throw new Error(`Agent is unavailable: ${id}`);
          current = fetched.agent;
          const boundary = timeline.endCursor;
          const contentVersion = boundary?.contentVersion ?? timeline.contentVersion ?? 0;
          // Promise-wrapped SDK callers must hydrate the snapshot before buffered live delivery.
          flush = setTimeout(() => {
            flush = undefined;
            if (disposed) return;
            ready = true;
            for (const event of buffered) {
              if (disposed) break;
              if (
                event.seq !== undefined &&
                boundary &&
                event.epoch === boundary.epoch &&
                event.seq <= boundary.seq &&
                (event.contentVersion ?? 0) <= contentVersion
              )
                continue;
              handler(event);
            }
            buffered.length = 0;
          }, 0);
          return { snapshot: fetched.agent, timeline, unsubscribe: dispose };
        } catch (error) {
          dispose();
          throw error;
        }
      },
      subscribe: (handler) =>
        daemonClient.on("agent_update", (message) => {
          const update = message.payload;
          if (update.kind === "upsert" && update.agent.id === id) {
            current = update.agent;
            handler(update);
          }
          if (update.kind === "remove" && update.agentId === id) {
            current = null;
            handler(update);
          }
        }),
    };

    return handle;
  };
}

async function openWorkspace(
  daemonClient: DaemonClient,
  createWorkspaceHandle: WorkspaceHandleFactory,
  input: string | OmpWorkspaceOpenOptions,
  requestId?: string,
): Promise<OmpWorkspaceHandle> {
  const options = typeof input === "string" ? { cwd: input, requestId } : input;
  const result = await daemonClient.openProject(options.cwd, options.requestId);
  if (result.error || !result.workspace) {
    throw new Error(result.error ?? `The daemon did not open a workspace for ${options.cwd}`);
  }
  return createWorkspaceHandle(result.workspace);
}

function resolveWorkspaceId(workspace: string | OmpWorkspaceHandle): string {
  return typeof workspace === "string" ? workspace : workspace.id;
}

function resolveAgentId(agent: string | OmpAgentHandle): string {
  return typeof agent === "string" ? agent : agent.id;
}

function parseProviderModel(selection: string): { provider: string; model?: string } {
  const separator = selection.indexOf("/");
  if (separator === -1 && selection.length > 0) return { provider: selection };
  if (separator <= 0 || separator === selection.length - 1) {
    throw new Error('Expected config.provider in "provider/model" format');
  }
  return {
    provider: selection.slice(0, separator),
    model: selection.slice(separator + 1),
  };
}

function waitForProvidersReady(
  daemonClient: DaemonClient,
  options: OmpProviderWaitOptions = {},
): Promise<OmpProviderSnapshotResult> {
  // COMPAT(providersSnapshotCwd): added in v0.3.2, remove gate after 2027-02-10.
  if (daemonClient.getLastServerInfoMessage()?.features?.providersSnapshotCwd !== true) {
    return Promise.reject(new Error("Update the host to wait for provider discovery."));
  }

  const { timeoutMs = 60_000, ...snapshotOptions } = options;

  return new Promise((resolve, reject) => {
    let settled = false;
    let requestId: string | null = null;
    let snapshotCwd: string | undefined;
    const pendingUpdates = new Map<string | undefined, OmpProviderSnapshotUpdate>();
    let latestEntries: OmpProviderSnapshotResult["entries"] = [];

    const cleanup = () => {
      clearTimeout(timeout);
      unsubscribe();
    };
    const finish = (snapshot: OmpProviderSnapshotResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(snapshot);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    const updateMatches = (update: OmpProviderSnapshotUpdate) => update.cwd === snapshotCwd;

    const unsubscribe = daemonClient.on("providers_snapshot_update", (message) => {
      const update = message.payload;
      if (!requestId) {
        pendingUpdates.set(update.cwd, update);
        return;
      }
      if (!updateMatches(update)) return;
      latestEntries = update.entries;
      if (update.entries.some((entry) => entry.status === "loading")) return;
      finish({ ...update, requestId });
    });

    const timeout = setTimeout(() => {
      const loading = latestEntries
        .filter((entry) => entry.status === "loading")
        .map((entry) => entry.provider)
        .join(", ");
      fail(
        new Error(
          loading
            ? `Timed out waiting for providers: ${loading}`
            : "Timed out waiting for provider discovery",
        ),
      );
    }, timeoutMs);

    void daemonClient
      .getProvidersSnapshot(snapshotOptions)
      .then((snapshot) => {
        requestId = snapshot.requestId;
        snapshotCwd = snapshot.cwd;
        latestEntries = snapshot.entries;
        if (!snapshot.entries.some((entry) => entry.status === "loading")) {
          finish(snapshot);
          return;
        }
        const pendingUpdate = pendingUpdates.get(snapshotCwd);
        if (pendingUpdate && !pendingUpdate.entries.some((entry) => entry.status === "loading")) {
          finish({ ...pendingUpdate, requestId });
        }
        return undefined;
      })
      .catch(fail);
  });
}

function createTeamActions(daemonClient: DaemonClient): OmpTeamActions {
  const withAssignments = (options?: OmpTeamViewOptions): { includeAssignments?: true } =>
    options?.includeAssignments !== false &&
    daemonClient.getLastServerInfoMessage()?.features?.ompTeamTaskAssignments === true
      ? { includeAssignments: true }
      : {};

  const expectTeamView = (result: TeamResult, leadId: string): TeamView | null => {
    if (result.kind !== "team" || (result.team && result.team.leadId !== leadId)) {
      throw new Error("Team data is unavailable");
    }
    return result.team;
  };

  const expectTeamActivity = (result: TeamResult): TeamActivity => {
    if (result.kind !== "activity") {
      throw new Error("Team activity data is unavailable");
    }
    return result.activity;
  };

  const requestTeamView = async (
    input: Extract<
      TeamRequest,
      { op: "get" | "watch" | "pause" | "resume" | "stop" | "cancelWorker" }
    >,
    options?: OmpTeamViewOptions,
  ): Promise<TeamView | null> => {
    const result = await daemonClient.requestAgentTeam({
      ...input,
      ...withAssignments(options),
    });
    return expectTeamView(result, input.leadId);
  };

  return {
    get: (leadId, options) =>
      requestTeamView(
        {
          op: "get",
          leadId,
          ...(options?.cycle !== undefined ? { cycle: options.cycle } : {}),
        },
        options,
      ),
    watch: (leadId, options) => requestTeamView({ op: "watch", leadId }, options),
    unwatch: async (leadId) => {
      await daemonClient.requestAgentTeam({ op: "unwatch", leadId });
    },
    activity: async (leadId, cycle, options) => {
      const result = await daemonClient.requestAgentTeam({
        op: "activity",
        leadId,
        cycle,
        ...(options?.after !== undefined ? { after: options.after } : {}),
        ...(options?.limit !== undefined ? { limit: options.limit } : {}),
      });
      return expectTeamActivity(result);
    },
    pause: (leadId, options) => requestTeamView({ op: "pause", leadId }, options),
    resume: (leadId, options) => requestTeamView({ op: "resume", leadId }, options),
    stop: (leadId, options) => requestTeamView({ op: "stop", leadId }, options),
    cancelWorker: (leadId, workerId, options) =>
      requestTeamView({ op: "cancelWorker", leadId, workerId }, options),
    sendMessage: async (leadId, input) => {
      const result = await daemonClient.requestAgentTeam({
        op: "sendMessage",
        leadId,
        to: input.to,
        text: input.text,
        ...(input.urgent !== undefined ? { urgent: input.urgent } : {}),
      });
      return expectTeamActivity(result);
    },
    setNote: async (leadId, input) => {
      const result = await daemonClient.requestAgentTeam({
        op: "setNote",
        leadId,
        key: input.key,
        value: input.value,
      });
      return expectTeamActivity(result);
    },
    deleteNote: async (leadId, key) => {
      const result = await daemonClient.requestAgentTeam({
        op: "deleteNote",
        leadId,
        key,
      });
      return expectTeamActivity(result);
    },
    subscribe: (handler) =>
      daemonClient.on("agent.team.changed", (message) => {
        handler(message.payload);
      }),
  };
}

function createGeneratedClientId(): string {
  const randomId =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return `omp-sdk-${randomId}`;
}
