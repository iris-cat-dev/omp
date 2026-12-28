import type { ProxyPolicy } from "@omp-desktop/protocol/provider-config";
import type { AgentBtwEvent, AgentBtwRecord } from "@omp-desktop/protocol/agent-btw";
import type {
  ActionFile,
  QuickActionDefinition,
  QuickActionDeleteResult,
  QuickActionListResult,
  QuickActionReadResult,
  QuickActionStartInput,
  RunDetail,
  RunPage,
  RunSummary,
} from "@omp-desktop/protocol/quick-actions";
import type {
  AgentBtwRequestMessage,
  AgentBtwResponseMessage,
  AgentComposerPrediction,
  AgentComposerPredictionOptions,
} from "@omp-desktop/protocol/messages";
import type { TeamRequest, TeamResult, TeamView } from "@omp-desktop/protocol/agent-team";
import {
  IMAGE_GENERATION_TIMEOUT_MS,
  type GeneratedImage,
  type ImageGenerationInput,
} from "@omp-desktop/protocol/image-generation";
import type {
  VisualFeedbackRequest,
  VisualFeedbackResponse,
} from "@omp-desktop/protocol/visual-feedback";
import type {
  LocalModel,
  LocalModelInferenceRequest,
  LocalModelStreamFrame,
} from "@omp-desktop/protocol/local-models";
import type { OmpStatsGetResponseMessage, OmpStatsRange } from "@omp-desktop/protocol/omp-stats";
import type { z } from "zod";
import { CLIENT_CAPS, type ClientCapability } from "@omp-desktop/protocol/client-capabilities";
import {
  COMPRESSED_JSON_OPCODE,
  compressJsonFrame,
  decompressJsonFrame,
  JSON_COMPRESSION_THRESHOLD_BYTES,
  MAX_COMPRESSED_JSON_DECODED_BYTES,
  supportsJsonCompression,
} from "@omp-desktop/protocol/json-compression";
import type { AgentAttentionNotificationPayload } from "@omp-desktop/protocol/agent-attention-notification";
import {
  AgentCreateFailedStatusPayloadSchema,
  AgentCreatedStatusPayloadSchema,
  AgentRefreshedStatusPayloadSchema,
  AgentInitializationProgressStatusPayloadSchema,
  AgentResumedStatusPayloadSchema,
  AgentTimelineEntryPayloadSchema,
  FetchAgentTimelineResponseMessageSchema,
  WSSessionOutboundSchema,
  CheckoutRenameBranchResponseSchema,
  MAX_WORKSPACE_FILE_BYTES,
  parseServerInfoStatusPayload,
  RenameTerminalResponseSchema,
  RestartRequestedStatusPayloadSchema,
  ShutdownRequestedStatusPayloadSchema,
  DaemonUpdateResponseSchema,
  SessionInboundMessageSchema,
  type ActiveTurnBehavior,
  type AgentInitializationProgressStatusPayload,
  type ServerInfoStatusPayload,
} from "@omp-desktop/protocol/messages";
import type {
  AgentStreamEventPayload,
  AgentSnapshotPayload,
  AgentGoalAction,
  AgentGoalLimits,
  AgentGoalSnapshot,
  ProjectPlacementPayload,
  AgentPermissionResolvedMessage,
  CreateAgentRequestMessage,
  CreatePaseoWorktreeRequest,
  FileDownloadTokenResponse,
  FileUploadResponse,
  FileExplorerResponse,
  FileVersion,
  FileWriteResult,
  WorkspaceFileTarget,
  WorkspaceFileWriteRequest,
  FetchAgentTimelineResponseMessage,
  AgentForkContextResponseMessage,
  GitSetupOptions,
  CheckoutStatusResponse,
  CheckoutCommit,
  ParsedDiffFile,
  CheckoutCommitResponse,
  CheckoutMergeResponse,
  CheckoutMergeFromBaseResponse,
  CheckoutPullResponse,
  CheckoutPushResponse,
  CheckoutRefreshResponse,
  CheckoutStageChangesResponse,
  CheckoutPrCreateResponse,
  CheckoutPrMergeResponse,
  CheckoutPrMergeMethod,
  CheckoutForgeSetAutoMergeResponse,
  CheckoutGithubSetAutoMergeResponse,
  CheckoutForgeGetCheckDetailsResponse,
  CheckoutGithubGetCheckDetailsResponse,
  CheckoutPrStatusResponse,
  PullRequestTimelineResponse,
  CheckoutSwitchBranchResponse,
  StashSaveResponse,
  StashPopResponse,
  StashListResponse,
  ValidateBranchResponse,
  BranchSuggestionsResponse,
  ForgeSearchResponse,
  ForgeSearchRequest,
  ForgeAuthLoginStartResponse,
  ForgeAuthLoginFinishResponse,
  ForgeAuthLoginCancelResponse,
  ForgeAuthLogoutResponse,
  GitHubSearchResponse,
  GitHubSearchRequest,
  DirectorySuggestionsResponse,
  WorkspaceTextSearchRequest,
  WorkspaceTextSearchResponse,
  DirectoryExistsResponse,
  FilesystemRootsResponse,
  PaseoWorktreeListResponse,
  PaseoWorktreeArchiveResponse,
  ProjectIconSource,
  ProjectIconResponse,
  ProjectIconGetResponse,
  ProjectAddResponse,
  ProjectCreateDirectoryResponse,
  OpenProjectResponseMessage,
  WorkspaceGithubSearchRepositoriesResponse,
  ProjectGithubCloneProtocol,
  ProjectGithubCloneResponse,
  ArchiveWorkspaceResponseMessage,
  DeleteWorkspaceResponseMessage,
  WorkspaceSetupStatusResponseMessage,
  ListCommandsResponse,
  ListProviderFeaturesRequestMessage,
  ListProviderFeaturesResponseMessage,
  ListProviderFeaturesScope,
  ListProviderModelsResponseMessage,
  ListProviderModesResponseMessage,
  ListAvailableProvidersResponse,
  GetProvidersSnapshotResponseMessage,
  RefreshProvidersSnapshotResponseMessage,
  ProviderDiagnosticResponseMessage,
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
  OmpProviderAccountOrderUpdateResponseMessage,
  OmpProviderManagementAddResponseMessage,
  OmpProviderManagementRemoveResponseMessage,
  OmpCustomProviderInput,
  OmpProviderModelDiscoveryResponseMessage,
  OmpProviderLoginStartResponseMessage,
  OmpProviderLoginFinishResponseMessage,
  OmpProviderLoginCancelResponseMessage,
  OmpProviderApiKeySetResponseMessage,
  OmpCodexAccountsImportResponseMessage,
  OmpCodexAccountPriorityResponseMessage,
  OmpProviderLogoutResponseMessage,
  OmpInstallStatusResponseMessage,
  OmpInstallResponseMessage,
  ProviderUsageListResponseMessage,
  DaemonGetStatusResponse,
  DaemonGetPairingOfferResponse,
  DaemonConfigReloadResponse,
  DiagnosticsResponse,
  AgentRewindResponseMessage,
  AgentRewindSyncResponseMessage,
  ListTerminalsResponse,
  CreateTerminalResponse,
  SubscribeTerminalResponse,
  SubscribeTerminalRequest,
  CloseItemsResponse,
  KillTerminalResponse,
  CaptureTerminalResponse,
  TerminalInput,
  SessionInboundMessage,
  SessionOutboundMessage,
  SendAgentMessageRequest,
  ResolveProviderCreateConfigRequest,
  PaseoConfigRaw,
  PaseoConfigRevision,
  WorkspaceCreateRequest,
  WorkspaceRecoveryState,
  PluginListItem,
  PluginLogEntry,
  AgentSkillSelection,
  AgentSkillsStatus,
  AgentSkillsSaveResult,
  OmpPluginInfo,
  OmpMarketplacePluginInfo,
  OmpPluginMarketplaceInfo,
  OmpPluginDoctorCheck,
} from "@omp-desktop/protocol/messages";
import type {
  DesktopPluginCatalogEntry,
  DesktopPluginExpectedInstallation,
} from "@omp-desktop/protocol/desktop-plugins";

import type {
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentPersistenceHandle,
  AgentProviderNotice,
  AgentProvider,
  AgentSessionConfig,
} from "@omp-desktop/protocol/agent-types";
import type {
  AgentConfigApply,
  MutableDaemonConfig,
  MutableDaemonConfigPatch,
} from "@omp-desktop/protocol/messages";
import { terminalSubscriptionKey } from "@omp-desktop/protocol/terminal-subscription-key";
import {
  asUint8Array,
  decodeFileTransferFrame,
  decodeJsonMessageChunk,
  encodeFileTransferFrame,
  decodeTerminalStreamFrame,
  FileTransferOpcode,
  JSON_MESSAGE_CHUNK_OPCODE,
  JsonMessageReassembler,
  TerminalStreamOpcode,
  type FileBegin,
  type FileTransferFrame,
} from "@omp-desktop/protocol/binary-frames/index";
import { isRelayClientWebSocketUrl } from "@omp-desktop/protocol/daemon-endpoints";
import {
  createRelayE2eeTransportFactory,
  createWebSocketTransportFactory,
  decodeMessageData,
  defaultWebSocketFactory,
  describeTransportClose,
  describeTransportError,
  type DaemonTransport,
  type DaemonTransportFactory,
  type WebSocketFactory,
} from "./daemon-client-transport.js";
import { DaemonClientRuntimeMetrics } from "./daemon-client-runtime-metrics.js";
import {
  normalizeListProviderModelsPayload,
  normalizeProviderSnapshotUpdateMessage,
  normalizeProvidersSnapshotPayload,
} from "./compat/normalize-provider-models.js";
import { TerminalStreamRouter, type TerminalStreamEvent } from "./terminal-stream-router.js";
type WSOutboundMessageValidator =
  typeof import("@omp-desktop/protocol/validation/ws-outbound").validateWSOutboundMessage;

let loadedWSOutboundMessageValidator: WSOutboundMessageValidator | null = null;
let wsOutboundMessageValidatorPromise: Promise<WSOutboundMessageValidator> | null = null;

function loadWSOutboundMessageValidator(): Promise<WSOutboundMessageValidator> {
  if (loadedWSOutboundMessageValidator) return Promise.resolve(loadedWSOutboundMessageValidator);
  wsOutboundMessageValidatorPromise ??= import("@omp-desktop/protocol/validation/ws-outbound").then(
    ({ validateWSOutboundMessage }) =>
      (loadedWSOutboundMessageValidator = validateWSOutboundMessage),
    (error) => {
      wsOutboundMessageValidatorPromise = null;
      throw error;
    },
  );
  return wsOutboundMessageValidatorPromise;
}

export interface Logger {
  debug(obj: object, msg?: string): void;
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

const consoleLogger: Logger = {
  debug: () => {},
  info: (obj, msg) => console.log(msg, obj),
  warn: (obj, msg) => console.warn(msg, obj),
  error: (obj, msg) => console.error(msg, obj),
};

const perfNow: () => number =
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? () => performance.now()
    : () => Date.now();

const PROJECT_GITHUB_CLONE_TIMEOUT_MS = 5 * 60 * 1000;

interface ImportAgentInputBase {
  cwd?: string;
  workspaceId?: string;
  labels?: Record<string, string>;
}

export type ImportAgentInput =
  | (ImportAgentInputBase & {
      providerId: string;
      providerHandleId: string;
    })
  | (ImportAgentInputBase & {
      provider: AgentProvider;
      sessionId: string;
    });

function normalizePassword(value: string | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  return value.length > 0 ? value : null;
}

// Only used after the generated validator rejects a history page. Keep the
// envelope and cursors strict, and never replace a replica with an unreadable page.
const timelinePayload = FetchAgentTimelineResponseMessageSchema.shape.payload;
const recoverableRows = AgentTimelineEntryPayloadSchema.nullable().catch(null).array();
const recoverableTimelineResponse = WSSessionOutboundSchema.extend({
  message: FetchAgentTimelineResponseMessageSchema.extend({
    payload: timelinePayload.extend({
      agent: timelinePayload.shape.agent.catch(null),
      entries: recoverableRows
        .refine((rows) => rows.length === 0 || rows.some((row) => row !== null))
        .transform((rows) => rows.filter((row) => row !== null)),
      revisedEntries: recoverableRows
        .transform((rows) => rows.filter((row) => row !== null))
        .optional(),
    }),
  }),
});

function extractCorrelatedResponseIdentity(input: unknown): CorrelatedResponseIdentity | null {
  if (!input || typeof input !== "object") {
    return null;
  }

  const envelope = input as { type?: unknown; message?: unknown };
  if (envelope.type !== "session" || !envelope.message || typeof envelope.message !== "object") {
    return null;
  }

  const message = envelope.message as { type?: unknown; payload?: unknown };
  if (
    typeof message.type !== "string" ||
    !(
      message.type === "rpc_error" ||
      message.type.endsWith("_response") ||
      message.type.endsWith(".response") ||
      message.type.endsWith("/response")
    )
  ) {
    return null;
  }
  if (!message.payload || typeof message.payload !== "object") {
    return null;
  }

  const payload = message.payload as { requestId?: unknown };
  if (typeof payload.requestId !== "string") {
    return null;
  }

  return {
    requestId: payload.requestId,
    responseType: message.type,
  };
}

export type {
  DaemonTransport,
  DaemonTransportFactory,
  WebSocketFactory,
  WebSocketLike,
} from "./daemon-client-transport.js";

export type { TerminalStreamEvent };

export type ConnectionState =
  | { status: "idle" }
  | { status: "connecting"; attempt: number }
  | { status: "connected" }
  | { status: "disconnected"; reason?: string }
  | { status: "disposed" };

export interface TeamWatchLease {
  view: TeamView | null;
  unsubscribe: () => Promise<void>;
}

interface TeamWatchRegistration {
  owners: number;
  opening: Promise<TeamView | null> | null;
  closing: Promise<void> | null;
}

export type DaemonEvent =
  | { type: "visual_feedback_requests"; requests: VisualFeedbackRequest[] }
  | { type: "local_model_request"; requestId: string; body: LocalModelInferenceRequest }
  | { type: "local_model_cancel"; requestId: string }
  | { type: "local_model_frame"; requestId: string; frame: LocalModelStreamFrame }
  | {
      type: "agent_update";
      agentId: string;
      payload: Extract<SessionOutboundMessage, { type: "agent_update" }>["payload"];
    }
  | {
      type: "workspace_update";
      workspaceId: string;
      payload: Extract<SessionOutboundMessage, { type: "workspace_update" }>["payload"];
    }
  | {
      type: "project.update";
      payload: Extract<SessionOutboundMessage, { type: "project.update" }>["payload"];
    }
  | {
      type: "workspace_setup_progress";
      workspaceId: string;
      payload: Extract<SessionOutboundMessage, { type: "workspace_setup_progress" }>["payload"];
    }
  | {
      type: "agent_stream";
      agentId: string;
      event: AgentStreamEventPayload;
      timestamp: string;
      seq?: number;
      epoch?: string;
    }
  | { type: "status"; payload: { status: string } & Record<string, unknown> }
  | { type: "agent_deleted"; agentId: string }
  | {
      type: "agent_permission_request";
      agentId: string;
      request: AgentPermissionRequest;
    }
  | {
      type: "agent_permission_resolved";
      agentId: string;
      requestId: string;
      resolution: AgentPermissionResponse;
    }
  | {
      type: "providers_snapshot_update";
      payload: Extract<SessionOutboundMessage, { type: "providers_snapshot_update" }>["payload"];
    }
  | { type: "error"; message: string };

export type DaemonEventHandler = (event: DaemonEvent) => void;

export interface DaemonClientConfig {
  url: string;
  clientId: string;
  clientType?: "mobile" | "browser" | "cli" | "mcp";
  appVersion?: string;
  runtimeGeneration?: number | null;
  password?: string;
  authHeader?: string;
  suppressSendErrors?: boolean;
  transportFactory?: DaemonTransportFactory;
  webSocketFactory?: WebSocketFactory;
  logger?: Logger;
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
  trace?: DaemonClientTrace;
  capabilities?: Partial<Record<ClientCapability, unknown>>;
}

export interface DaemonClientTrace {
  isEnabled(): boolean;
  beginSection(name: string, args?: Record<string, string>): void;
  endSection(): void;
}

export interface SendMessageOptions {
  messageId?: string;
  activeTurnBehavior?: ActiveTurnBehavior;
  images?: Array<{ data: string; mimeType: string }>;
  attachments?: SendAgentMessageRequest["attachments"];
  requireIdle?: boolean;
  sourceKind?: "service";
  workflowLocale?: SendAgentMessageRequest["workflowLocale"];
  /** Local observer called once the request is handed to the transport. */
  onDispatched?: () => void;
}

export interface AgentAttentionRequiredNotification {
  agentId: string;
  reason: "finished" | "error" | "permission";
  timestamp: string;
  shouldNotify: boolean;
  notification?: AgentAttentionNotificationPayload;
}

type AgentConfigOverrides = Partial<Omit<AgentSessionConfig, "provider" | "cwd">>;

export interface CreateAgentRequestOptions extends AgentConfigOverrides {
  config?: AgentSessionConfig;
  provider?: AgentProvider;
  cwd?: string;
  env?: CreateAgentRequestMessage["env"];
  workspaceId?: string;
  callerAgentId?: string;
  initialPrompt?: string;
  locale?: CreateAgentRequestMessage["locale"];
  clientMessageId?: string;
  outputSchema?: Record<string, unknown>;
  images?: CreateAgentRequestMessage["images"];
  attachments?: CreateAgentRequestMessage["attachments"];
  git?: GitSetupOptions;
  worktree?: CreateAgentRequestMessage["worktree"];
  autoArchive?: CreateAgentRequestMessage["autoArchive"];
  unattended?: boolean;
  background?: boolean;
  notifyOnFinish?: boolean;
  // COMPAT(createAgentWorktree): low-level old callers may still send the
  // create-agent worktree field. Added in v0.2.0; remove after 2027-01-17.
  worktreeName?: string;
  requestId?: string;
  labels?: Record<string, string>;
  /** Local observer called once the request is handed to the transport. */
  onDispatched?: () => void;
}

export interface CreatePaseoWorktreeInput extends Pick<
  CreatePaseoWorktreeRequest,
  | "cwd"
  | "projectId"
  | "worktreeSlug"
  | "firstAgentContext"
  | "refName"
  | "action"
  | "checkoutSource"
  | "githubPrNumber"
> {}

type CheckoutStatusPayload = CheckoutStatusResponse["payload"];
type SubscribeCheckoutDiffPayload = Extract<
  SessionOutboundMessage,
  { type: "subscribe_checkout_diff_response" }
>["payload"];
type CheckoutDiffPayload = Omit<SubscribeCheckoutDiffPayload, "subscriptionId">;
type CheckoutCommitPayload = CheckoutCommitResponse["payload"];
type CheckoutMergePayload = CheckoutMergeResponse["payload"];
type CheckoutMergeFromBasePayload = CheckoutMergeFromBaseResponse["payload"];
type CheckoutPullPayload = CheckoutPullResponse["payload"];
type CheckoutPushPayload = CheckoutPushResponse["payload"];
type CheckoutRefreshPayload = CheckoutRefreshResponse["payload"];
type CheckoutStageChangesPayload = CheckoutStageChangesResponse["payload"];
type CheckoutPrCreatePayload = CheckoutPrCreateResponse["payload"];
type CheckoutPrMergePayload = CheckoutPrMergeResponse["payload"];
type CheckoutForgeSetAutoMergePayload = CheckoutForgeSetAutoMergeResponse["payload"];
type CheckoutGithubSetAutoMergePayload = CheckoutGithubSetAutoMergeResponse["payload"];
type CheckoutForgeGetCheckDetailsPayload = CheckoutForgeGetCheckDetailsResponse["payload"];
type CheckoutGithubGetCheckDetailsPayload = CheckoutGithubGetCheckDetailsResponse["payload"];
type CheckoutPrStatusPayload = CheckoutPrStatusResponse["payload"];
type PullRequestTimelinePayload = PullRequestTimelineResponse["payload"];
type CheckoutSwitchBranchPayload = CheckoutSwitchBranchResponse["payload"];
export type RenameBranchResult = z.infer<typeof CheckoutRenameBranchResponseSchema>["payload"];
type StashSavePayload = StashSaveResponse["payload"];
type StashPopPayload = StashPopResponse["payload"];
type StashListPayload = StashListResponse["payload"];
type ValidateBranchPayload = ValidateBranchResponse["payload"];
type BranchSuggestionsPayload = BranchSuggestionsResponse["payload"];
type ForgeSearchPayload = ForgeSearchResponse["payload"];
type GitHubSearchPayload = GitHubSearchResponse["payload"];
type DirectorySuggestionsPayload = DirectorySuggestionsResponse["payload"];
type WorkspaceTextSearchPayload = WorkspaceTextSearchResponse["payload"];
type DirectoryExistsPayload = DirectoryExistsResponse["payload"];
type FilesystemRootsPayload = FilesystemRootsResponse["payload"];
type PaseoWorktreeListPayload = PaseoWorktreeListResponse["payload"];
type PaseoWorktreeArchivePayload = PaseoWorktreeArchiveResponse["payload"];
type CreatePaseoWorktreePayload = Extract<
  SessionOutboundMessage,
  { type: "create_paseo_worktree_response" }
>["payload"];
type WorkspaceCreatePayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.create.response" }
>["payload"];
type FileExplorerPayload = FileExplorerResponse["payload"];
export type FileExplorerDirectoryPayload = NonNullable<FileExplorerPayload["directory"]>;
type LegacyFileExplorerFilePayload = NonNullable<FileExplorerPayload["file"]>;
export interface FileReadResult {
  bytes: Uint8Array;
  mime: string;
  size: number;
  path: string;
  kind: LegacyFileExplorerFilePayload["kind"];
  modifiedAt: string;
  revision?: string;
}

export interface WorkspaceFileVersion {
  modifiedAt: string;
  revision?: string;
}

export interface WorkspaceTextFile extends WorkspaceFileVersion {
  content: string;
}

export type WorkspaceFileEntry = Pick<
  FileExplorerDirectoryPayload["entries"][number],
  "name" | "kind"
>;

export interface WorkspaceFileWriteInput extends WorkspaceFileTarget {
  content: string;
  expectedModifiedAt: string;
  expectedRevision?: string;
}
export interface FileUploadInput {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array | ArrayBuffer;
  modifiedAt?: string;
  requestId?: string;
  chunkSize?: number;
}
export type FileUploadResult = FileUploadResponse["payload"];
type FileDownloadTokenPayload = FileDownloadTokenResponse["payload"];
type ListProviderFeaturesPayload = ListProviderFeaturesResponseMessage["payload"];
type ListProviderModelsPayload = ListProviderModelsResponseMessage["payload"];
type ListProviderModesPayload = ListProviderModesResponseMessage["payload"];
type ListAvailableProvidersPayload = ListAvailableProvidersResponse["payload"];
type GetProvidersSnapshotPayload = GetProvidersSnapshotResponseMessage["payload"];
type RefreshProvidersSnapshotPayload = RefreshProvidersSnapshotResponseMessage["payload"];
type ProviderDiagnosticPayload = ProviderDiagnosticResponseMessage["payload"];
type OmpProviderManagementGetPayload = OmpProviderManagementGetResponseMessage["payload"];
type OmpCodexResetSettingsGetPayload = OmpCodexResetSettingsGetResponseMessage["payload"];
type OmpCodexResetSettingsUpdatePayload = OmpCodexResetSettingsUpdateResponseMessage["payload"];
type OmpProviderManagementSavePayload = OmpProviderManagementSaveResponseMessage["payload"];
type OmpSubagentSettingsGetPayload = OmpSubagentSettingsGetResponseMessage["payload"];
type OmpSubagentSettingsUpdatePayload = OmpSubagentSettingsUpdateResponseMessage["payload"];
type OmpSubagentSettingsEnabledUpdatePayload =
  OmpSubagentSettingsEnabledUpdateResponseMessage["payload"];
type OmpProviderContextWindowOverridesUpdatePayload =
  OmpProviderContextWindowOverridesUpdateResponseMessage["payload"];
type OmpProviderAccountOrderUpdatePayload = OmpProviderAccountOrderUpdateResponseMessage["payload"];
type OmpProviderManagementAddPayload = OmpProviderManagementAddResponseMessage["payload"];
type OmpProviderManagementRemovePayload = OmpProviderManagementRemoveResponseMessage["payload"];
type OmpProviderModelDiscoveryPayload = OmpProviderModelDiscoveryResponseMessage["payload"];
type OmpProviderLoginStartPayload = OmpProviderLoginStartResponseMessage["payload"];
type OmpProviderLoginFinishPayload = OmpProviderLoginFinishResponseMessage["payload"];
type OmpProviderLoginCancelPayload = OmpProviderLoginCancelResponseMessage["payload"];
type OmpProviderLogoutPayload = OmpProviderLogoutResponseMessage["payload"];
type ForgeAuthLoginStartPayload = ForgeAuthLoginStartResponse["payload"];
type ForgeAuthLoginFinishPayload = ForgeAuthLoginFinishResponse["payload"];
type ForgeAuthLoginCancelPayload = ForgeAuthLoginCancelResponse["payload"];
type ForgeAuthLogoutPayload = ForgeAuthLogoutResponse["payload"];
type OmpInstallStatusPayload = OmpInstallStatusResponseMessage["payload"];
type OmpInstallPayload = OmpInstallResponseMessage["payload"];
type ProviderUsageListPayload = ProviderUsageListResponseMessage["payload"];
type OmpStatsGetPayload = OmpStatsGetResponseMessage["payload"];
type DaemonStatusPayload = DaemonGetStatusResponse["payload"];
type DaemonPairingOfferPayload = DaemonGetPairingOfferResponse["payload"];
type DiagnosticsPayload = DiagnosticsResponse["payload"];
type ReadProjectConfigPayload = Extract<
  SessionOutboundMessage,
  { type: "read_project_config_response" }
>["payload"];
type WriteProjectConfigPayload = Extract<
  SessionOutboundMessage,
  { type: "write_project_config_response" }
>["payload"];

type ListCommandsPayload = ListCommandsResponse["payload"];
type ListCommandsDraftConfig = Pick<
  AgentSessionConfig,
  "provider" | "cwd" | "modeId" | "model" | "thinkingOptionId" | "featureValues"
>;
type ListProviderFeaturesDraftConfig = ListProviderFeaturesRequestMessage["draftConfig"];
export interface WriteProjectConfigInput {
  repoRoot: string;
  config: PaseoConfigRaw;
  expectedRevision: PaseoConfigRevision | null;
  requestId?: string;
}
interface ListCommandsOptions {
  agentId: string;
  requestId?: string;
  draftConfig?: ListCommandsDraftConfig;
  resumeIfNeeded?: boolean;
}
type LegacyListCommandsOptions = Omit<ListCommandsOptions, "agentId">;
type AgentPermissionResolvedPayload = AgentPermissionResolvedMessage["payload"];
type ListTerminalsPayload = ListTerminalsResponse["payload"];
type CreateTerminalPayload = CreateTerminalResponse["payload"];
export type RenameTerminalResult = z.infer<typeof RenameTerminalResponseSchema>["payload"];
type SubscribeTerminalPayload = SubscribeTerminalResponse["payload"];
type CloseItemsPayload = CloseItemsResponse["payload"];
type KillTerminalPayload = KillTerminalResponse["payload"];
type CaptureTerminalPayload = CaptureTerminalResponse["payload"];
type ScheduleCreatePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/create/response" }
>["payload"];
type ScheduleListPayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/list/response" }
>["payload"];
type ScheduleInspectPayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/inspect/response" }
>["payload"];
type ScheduleLogsPayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/logs/response" }
>["payload"];
type SchedulePausePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/pause/response" }
>["payload"];
type ScheduleResumePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/resume/response" }
>["payload"];
type ScheduleDeletePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/delete/response" }
>["payload"];
type ScheduleRunOncePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/run-once/response" }
>["payload"];
type ScheduleUpdatePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule/update/response" }
>["payload"];
export type FetchAgentTimelinePayload = FetchAgentTimelineResponseMessage["payload"];
export type AgentForkContextPayload = AgentForkContextResponseMessage["payload"];
export type AgentPromptContextPayload = Extract<
  SessionOutboundMessage,
  { type: "agent_prompt_context_response" }
>["payload"];
export type AgentRuntimeResourcesPayload = Extract<
  SessionOutboundMessage,
  { type: "agent_runtime_resources_response" }
>["payload"];
export type AgentRuntimeResourceReleasePayload = Extract<
  SessionOutboundMessage,
  { type: "agent_runtime_resource_release_response" }
>["payload"];
export type UnloadAgentRuntimePayload = Extract<
  SessionOutboundMessage,
  { type: "unload_agent_runtime_response" }
>["payload"];

export type FetchAgentTimelineDirection = FetchAgentTimelinePayload["direction"];
export type FetchAgentTimelineProjection = FetchAgentTimelinePayload["projection"];
export type FetchAgentTimelineCursor = NonNullable<FetchAgentTimelinePayload["startCursor"]>;
export interface FetchAgentOptions {
  agentId: string;
  requestId?: string;
  timeout?: number;
}
type LegacyFetchAgentOptions = Omit<FetchAgentOptions, "agentId">;
export interface FetchAgentTimelineOptions {
  direction?: FetchAgentTimelineDirection;
  cursor?: FetchAgentTimelineCursor;
  limit?: number;
  projection?: FetchAgentTimelineProjection;
  mergeWindow?: boolean;
  requestId?: string;
  timeout?: number;
  onInitializationProgress?: (progress: AgentInitializationProgressStatusPayload) => void;
}

export type AgentTimelinePromptIndexPayload = Extract<
  SessionOutboundMessage,
  { type: "agent.timeline.list_prompts.response" }
>["payload"];

export type ProviderSubagentListPayload = Extract<
  SessionOutboundMessage,
  { type: "agent.provider_subagents.list.response" }
>["payload"];
export type ProviderSubagentTimelinePayload = Extract<
  SessionOutboundMessage,
  { type: "agent.provider_subagents.timeline.get.response" }
>["payload"];
export interface ProviderSubagentSubscriptions {
  parentAgentIds: string[];
  timelines: { parentAgentId: string; subagentId: string }[];
}
export interface FetchProviderSubagentTimelineOptions {
  direction?: ProviderSubagentTimelinePayload["direction"];
  cursor?: FetchAgentTimelineCursor;
  limit?: number;
  requestId?: string;
  timeout?: number;
}

// COMPAT(daemon-client-object-options): added in v0.1.102; remove after
// 2026-12-29 once SDK callers have migrated to object parameters.
function normalizeFetchAgentOptions(
  input: FetchAgentOptions | string,
  legacyOptions?: LegacyFetchAgentOptions | string,
): FetchAgentOptions {
  if (typeof input !== "string") {
    return input;
  }
  if (typeof legacyOptions === "string") {
    return { agentId: input, requestId: legacyOptions };
  }
  return { agentId: input, ...legacyOptions };
}

function normalizeListCommandsOptions(
  input: ListCommandsOptions | string,
  legacyOptions?: LegacyListCommandsOptions | string,
): ListCommandsOptions {
  if (typeof input !== "string") {
    return input;
  }
  if (typeof legacyOptions === "string") {
    return { agentId: input, requestId: legacyOptions };
  }
  return { agentId: input, ...legacyOptions };
}
export interface AgentForkContextOptions {
  boundaryCursor?: FetchAgentTimelineCursor;
  boundaryMessageId?: string;
  requestId?: string;
}

type AgentRefreshedStatusPayload = z.infer<typeof AgentRefreshedStatusPayloadSchema>;
type RestartRequestedStatusPayload = z.infer<typeof RestartRequestedStatusPayloadSchema>;
type ShutdownRequestedStatusPayload = z.infer<typeof ShutdownRequestedStatusPayloadSchema>;
export interface ShutdownServerOptions {
  requestId?: string;
  timeout?: number;
}
export interface DaemonStatusOptions {
  requestId?: string;
  timeout?: number;
}
export interface DaemonPairingOfferOptions {
  requestId?: string;
  timeout?: number;
  qrFormat?: "png";
}
type DaemonUpdateResponse = z.infer<typeof DaemonUpdateResponseSchema>;
type FetchAgentsPayload = Extract<
  SessionOutboundMessage,
  { type: "fetch_agents_response" }
>["payload"];
type FetchAgentsRequest = Extract<SessionInboundMessage, { type: "fetch_agents_request" }>;
export type FetchAgentsOptions = Omit<FetchAgentsRequest, "type" | "requestId"> & {
  requestId?: string;
  timeout?: number;
};
export type FetchAgentsEntry = FetchAgentsPayload["entries"][number];
export type FetchAgentsPageInfo = FetchAgentsPayload["pageInfo"];
type FetchAgentHistoryPayload = Extract<
  SessionOutboundMessage,
  { type: "fetch_agent_history_response" }
>["payload"];
type FetchAgentHistoryRequest = Extract<
  SessionInboundMessage,
  { type: "fetch_agent_history_request" }
>;
export type FetchAgentHistoryOptions = Omit<FetchAgentHistoryRequest, "type" | "requestId"> & {
  requestId?: string;
};
export type FetchAgentHistoryEntry = FetchAgentHistoryPayload["entries"][number];
export type FetchAgentHistoryPageInfo = FetchAgentHistoryPayload["pageInfo"];
type FetchRecentProviderSessionsPayload = Extract<
  SessionOutboundMessage,
  { type: "fetch_recent_provider_sessions_response" }
>["payload"];
type FetchRecentProviderSessionsRequest = Extract<
  SessionInboundMessage,
  { type: "fetch_recent_provider_sessions_request" }
>;
export type FetchRecentProviderSessionsOptions = Omit<
  FetchRecentProviderSessionsRequest,
  "type" | "requestId"
> & {
  requestId?: string;
};
export type FetchRecentProviderSessionEntry = FetchRecentProviderSessionsPayload["entries"][number];
type FetchWorkspacesPayload = Extract<
  SessionOutboundMessage,
  { type: "fetch_workspaces_response" }
>["payload"];
type FetchWorkspacesRequest = Extract<SessionInboundMessage, { type: "fetch_workspaces_request" }>;
export type FetchWorkspacesOptions = Omit<FetchWorkspacesRequest, "type" | "requestId"> & {
  requestId?: string;
};
export type FetchWorkspacesEntry = FetchWorkspacesPayload["entries"][number];
export type FetchWorkspacesPageInfo = FetchWorkspacesPayload["pageInfo"];
export type WorkspaceLabelListPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.list.response" }
>["payload"];
export type WorkspaceLabelAssignmentPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.assignment.set.response" }
>["payload"];
export type WorkspaceLabelUpdatePayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.update.response" }
>["payload"];
export type WorkspaceLabelDeletePayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.delete.response" }
>["payload"];
export type WorkspaceLabelDeleteInspectPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.delete.inspect.response" }
>["payload"];
export type ProjectListPayload = Extract<
  SessionOutboundMessage,
  { type: "project.list.response" }
>["payload"];
type ProjectListRequest = Extract<SessionInboundMessage, { type: "project.list.request" }>;
export type ProjectListOptions = Omit<ProjectListRequest, "type" | "requestId"> & {
  requestId?: string;
};
export interface CreateScheduleOptions {
  prompt: string;
  name?: string | null;
  cadence: {
    type: "cron";
    expression: string;
    timezone?: string;
  };
  target:
    | {
        type: "self";
        agentId: string;
      }
    | {
        type: "agent";
        agentId: string;
      }
    | {
        type: "new-agent";
        config: {
          provider: AgentProvider;
          cwd: string;
          modeId?: string;
          model?: string;
          thinkingOptionId?: string;
          archiveOnFinish?: boolean;
          isolation?: "local" | "worktree";
          title?: string | null;
          providerOptions?: AgentSessionConfig["providerOptions"];
          systemPrompt?: string;
          mcpServers?: AgentSessionConfig["mcpServers"];
        };
      };
  maxRuns?: number;
  expiresAt?: string;
  runOnCreate?: boolean;
  requestId?: string;
}
export interface InspectScheduleOptions {
  id: string;
  requestId?: string;
}
export interface UpdateScheduleNewAgentConfig {
  provider?: string;
  model?: string | null;
  modeId?: string | null;
  thinkingOptionId?: string | null;
  archiveOnFinish?: boolean;
  isolation?: "local" | "worktree";
  cwd?: string;
}
export interface UpdateScheduleOptions {
  id: string;
  name?: string | null;
  prompt?: string;
  cadence?: {
    type: "cron";
    expression: string;
    timezone?: string;
  };
  newAgentConfig?: UpdateScheduleNewAgentConfig;
  maxRuns?: number | null;
  expiresAt?: string | null;
  requestId?: string;
}
export interface RenameBranchInput {
  cwd: string;
  branch: string;
  requestId?: string;
}
export interface RenameTerminalInput {
  terminalId: string;
  title: string;
  requestId?: string;
}
type OpenProjectPayload = OpenProjectResponseMessage["payload"];
type ProjectAddPayload = ProjectAddResponse["payload"];
export type ProjectCreateDirectoryPayload = ProjectCreateDirectoryResponse["payload"];
export type WorkspaceGithubSearchRepositoriesPayload =
  WorkspaceGithubSearchRepositoriesResponse["payload"];
type ProjectGithubClonePayload = ProjectGithubCloneResponse["payload"];
type ArchiveWorkspacePayload = ArchiveWorkspaceResponseMessage["payload"];
type DeleteWorkspacePayload = DeleteWorkspaceResponseMessage["payload"];
type WorkspaceSetupStatusPayload = WorkspaceSetupStatusResponseMessage["payload"];

export interface FetchAgentResult {
  agent: AgentSnapshotPayload;
  project: ProjectPlacementPayload | null;
}

export interface WaitForFinishResult {
  status: "idle" | "error" | "permission" | "timeout";
  final: AgentSnapshotPayload | null;
  error: string | null;
  lastMessage: string | null;
  /** Present for runAgent: observed from real turn events. */
  canceled?: boolean;
  finalText?: string;
  output?: string;
}

interface Waiter<T> {
  predicate: (msg: SessionOutboundMessage) => T | null;
  resolve(value: T): void;
  reject(error: Error): void;
  timeoutHandle: ReturnType<typeof setTimeout> | null;
  requestId?: string;
}

interface WaitHandle<T> {
  promise: Promise<T>;
  cancel: (error: Error) => void;
}

interface WaitOptions {
  skipQueue?: boolean;
  requestId?: string;
}

interface CorrelatedResponseIdentity {
  requestId: string;
  responseType?: string;
}

interface PendingBinaryFileRead {
  cwd: string;
  path: string;
  maxBytes?: number;
  resetIdleTimeout?: () => void;
  transfer?: {
    metadata: FileBegin["metadata"];
    received: number;
    buffer: Uint8Array | Uint8Array[];
  };
  result?: FileReadResult;
}

type RpcWaitResult<T> = { kind: "ok"; value: T } | { kind: "error"; error: DaemonRpcError };
type GetDaemonConfigResponse = Extract<
  SessionOutboundMessage,
  { type: "get_daemon_config_response" }
>;
type SetDaemonConfigResponse = Extract<
  SessionOutboundMessage,
  { type: "set_daemon_config_response" }
>;
type CorrelatedResponseMessage =
  | Extract<SessionOutboundMessage, { payload: { requestId: string } }>
  | GetDaemonConfigResponse
  | PullRequestTimelineResponse
  | SetDaemonConfigResponse;
type CorrelatedResponseType = CorrelatedResponseMessage["type"];
type CorrelatedResponsePayload<TType extends CorrelatedResponseType> = Extract<
  CorrelatedResponseMessage,
  { type: TType }
>["payload"];

export class DaemonRpcError extends Error {
  readonly requestId: string;
  readonly requestType?: string;
  readonly code?: string;

  constructor(params: { requestId: string; error: string; requestType?: string; code?: string }) {
    super(params.error);
    this.name = "DaemonRpcError";
    this.requestId = params.requestId;
    this.requestType = params.requestType;
    this.code = params.code;
  }
}

class DaemonProtocolError extends Error {
  readonly requestId: string;
  readonly responseType?: string;
  readonly code = "invalid_response";

  constructor(identity: CorrelatedResponseIdentity) {
    const responseLabel = identity.responseType ?? "unknown response";
    super(`Response validation failed for ${responseLabel}`);
    this.name = "DaemonProtocolError";
    this.requestId = identity.requestId;
    this.responseType = identity.responseType;
  }
}

class PingTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Ping timed out (${timeoutMs}ms)`);
    this.name = "PingTimeoutError";
  }
}

function toTimeoutError(error: unknown, label: string, timeoutMs: number): Error {
  if (error instanceof PingTimeoutError) {
    return new Error(`${label} timed out (${timeoutMs}ms)`);
  }
  return error instanceof Error ? error : new Error(String(error));
}

const DEFAULT_RECONNECT_BASE_DELAY_MS = 1500;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 30000;
const DEFAULT_SESSION_RPC_TIMEOUT_MS = 60_000;
// Both restore paths may need to prune stale registrations and recreate a Git worktree.
const WORKSPACE_RECOVERY_TIMEOUT_MS = 150_000;
const PUSH_TOKEN_REVOCATION_TIMEOUT_MS = 2_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_LIVENESS_TIMEOUT_MS = 5000;
const LIVENESS_HEARTBEAT_INTERVAL_MS = 10_000;
const LIVENESS_HEARTBEAT_TIMEOUT_MS = 15_000;
const LIVENESS_FAILURE_RECONNECT_THRESHOLD = 2;
const MAX_BINARY_FILE_BYTES = 50 * 1024 * 1024;
const BINARY_FILE_IDLE_TIMEOUT_MS = 60_000;
// Leave time to commit the download within the desktop's ten-minute save grant.
const BINARY_FILE_READ_TIMEOUT_MS = 9 * 60_000;
const FILE_TOO_LARGE_MESSAGE = "File is too large to display";

/** Default timeout for waiting for connection before sending queued messages */
const DEFAULT_SEND_QUEUE_TIMEOUT_MS = DEFAULT_SESSION_RPC_TIMEOUT_MS;

function normalizeClientId(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = globalThis.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function encodeWorkspaceFileContent(content: string): string | null {
  // UTF-8 uses at least one byte per UTF-16 code unit. Check this inexpensive
  // bound before allocating the byte array.
  if (content.length > MAX_WORKSPACE_FILE_BYTES) return null;
  const bytes = new TextEncoder().encode(content);
  if (bytes.length > MAX_WORKSPACE_FILE_BYTES) return null;

  // Encode whole Base64 groups until the final chunk without a Node dependency.
  const chunkSize = 24 * 1024;
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))));
  }
  return chunks.join("");
}

function legacyExplorerFileToBytes(file: LegacyFileExplorerFilePayload): FileReadResult {
  let bytes: Uint8Array;
  if (file.encoding === "base64" && file.content) {
    bytes = decodeBase64ToBytes(file.content);
  } else if (file.encoding === "utf-8" && file.content) {
    bytes = new TextEncoder().encode(file.content);
  } else {
    bytes = new Uint8Array();
  }

  return {
    bytes,
    mime: file.mimeType ?? "application/octet-stream",
    size: file.size,
    path: file.path,
    kind: file.kind,
    modifiedAt: file.modifiedAt,
    revision: file.revision,
  };
}

function binaryFileKind(mime: string, encoding: string): FileReadResult["kind"] {
  if (mime.startsWith("image/")) {
    return "image";
  }
  if (encoding === "utf-8" || mime.startsWith("text/") || mime === "application/json") {
    return "text";
  }
  return "binary";
}

function concatByteChunks(chunks: Uint8Array[], size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function getTransportFrameSize(frame: string | Uint8Array | ArrayBuffer): number {
  if (typeof frame === "string") {
    return frame.length;
  }
  return frame.byteLength;
}

function describeInboundTransportFrame(
  frame: unknown,
  rawBytes: Uint8Array | null,
): Record<string, string> {
  if (typeof frame === "string") {
    return { kind: "text", size: String(frame.length) };
  }
  if (rawBytes) {
    return { kind: "binary", size: String(rawBytes.byteLength) };
  }
  return { kind: "unknown", size: "0" };
}

function hashForLog(value: string): string {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0;
  }
  return `h_${Math.abs(hash).toString(16)}`;
}

function toReasonCode(reason: string | null | undefined): string | null {
  if (!reason) {
    return null;
  }
  const normalized = reason.toLowerCase();
  if (normalized.includes("timed out")) {
    return "connect_timeout";
  }
  if (normalized.includes("disposed")) {
    return "disposed";
  }
  if (normalized.includes("client closed")) {
    return "client_closed";
  }
  if (normalized.includes("transport")) {
    return "transport_error";
  }
  if (normalized.includes("failed to connect")) {
    return "connect_failed";
  }
  return "unknown";
}

interface PendingSend {
  message: SessionInboundMessage;
  onDispatched?: () => void;
  resolve: () => void;
  reject: (error: Error) => void;
  timeoutHandle: ReturnType<typeof setTimeout>;
}

interface PingProbe {
  promise: Promise<number>;
  resolve: (value: number) => void;
  reject: (error: Error) => void;
  timeoutHandle: ReturnType<typeof setTimeout>;
  startedAt: number;
  // Whether a timeout on this ping should be recorded as a liveness failure. Only the
  // heartbeat sets this; a latency measurement never drives teardown, even when a
  // heartbeat tick shares (dedupes onto) an in-flight measurement ping.
  drivesLivenessFailure: boolean;
}

interface PendingTransportMessage {
  data: unknown;
  byteLength: number;
  next: PendingTransportMessage | null;
}

// This bounds frames waiting for asynchronous decoding, not a logical JSON message.
const MAX_PENDING_TRANSPORT_MESSAGE_BYTES = 64 * 1024 * 1024;

export class DaemonClient {
  private transport: DaemonTransport | null = null;
  private transportCleanup: Array<() => void> = [];
  private transportValidationEpoch = 0;
  private readonly jsonMessageReassembler = new JsonMessageReassembler();
  private decodingTransportMessage = false;
  private pendingTransportMessageHead: PendingTransportMessage | null = null;
  private pendingTransportMessageTail: PendingTransportMessage | null = null;
  private pendingTransportMessageBytes = 0;
  private advertisedGzipJsonMessages = false;
  private gzipJsonMessages = false;
  private outboundJsonQueue: { pending: Promise<void>; bytes: number; count: number } | null = null;
  private rawMessageListeners: Set<(message: SessionOutboundMessage) => void> = new Set();
  private messageHandlers: Map<
    SessionOutboundMessage["type"],
    Set<(message: SessionOutboundMessage) => void>
  > = new Map();
  private eventListeners: Set<DaemonEventHandler> = new Set();
  private waiters: Set<Waiter<unknown>> = new Set();
  private checkoutStatusInFlight: Map<string, Promise<CheckoutStatusPayload>> = new Map();
  private connectionListeners: Set<(status: ConnectionState) => void> = new Set();
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private connectTimeout: ReturnType<typeof setTimeout> | null = null;
  private pendingGenericTransportErrorTimeout: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private shouldReconnect = true;
  private connectPromise: Promise<void> | null = null;
  private connectResolve: (() => void) | null = null;
  private connectReject: ((error: Error) => void) | null = null;
  private lastErrorValue: string | null = null;
  private connectionState: ConnectionState = { status: "idle" };
  private readonly teamWatches = new Map<string, TeamWatchRegistration>();
  private checkoutDiffSubscriptions = new Map<
    string,
    {
      cwd: string;
      compare: {
        mode: "uncommitted" | "staged" | "unstaged" | "base";
        baseRef?: string;
        ignoreWhitespace?: boolean;
        detail?: "summary" | "full";
        paths?: string[];
      };
    }
  >();
  private terminalDirectorySubscriptions = new Map<string, { cwd: string; workspaceId?: string }>();
  private fileSubscriptions = new Map<
    string,
    { cwd: string; path: string; onUpdate: (version: FileVersion) => void }
  >();
  private readonly terminalStreams = new TerminalStreamRouter();
  private pendingBinaryFileReads = new Map<string, PendingBinaryFileRead>();
  private logger: Logger;
  private pendingSendQueue: PendingSend[] = [];
  private readonly logConnectionPath: "direct" | "relay";
  private readonly logServerId: string | null;
  private readonly logClientIdHash: string;
  private readonly logGeneration: number | null;
  private lastServerInfoMessage: ServerInfoStatusPayload | null = null;
  private baseTimelineSubscriptions: string[] = [];
  private readonly leasedTimelineSubscriptions = new Map<string, number>();
  private timelineSubscriptionUpdates: Promise<void> = Promise.resolve();
  private readonly providerSubagentParentLeases = new Map<string, number>();
  private readonly providerSubagentTimelineLeases = new Map<string, Map<string, number>>();
  private providerSubagentSubscriptionUpdates: Promise<void> | null = null;
  private providerSubagentSubscriptionWake: (() => void) | null = null;
  private acknowledgedProviderSubagentSubscriptions: { epoch: number; signature: string } | null =
    null;
  private runtimeMetricsInterval: ReturnType<typeof setInterval> | null = null;
  private runtimeMetrics: DaemonClientRuntimeMetrics | null = null;
  private pingProbe: PingProbe | null = null;
  private livenessHeartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private lastLivenessRttMs: number | null = null;
  private consecutiveLivenessFailures = 0;

  constructor(private config: DaemonClientConfig) {
    this.logger = config.logger ?? consoleLogger;
    this.logConnectionPath = isRelayClientWebSocketUrl(this.config.url) ? "relay" : "direct";
    let parsedUrlForLog: URL | null = null;
    try {
      parsedUrlForLog = new URL(this.config.url);
    } catch {
      parsedUrlForLog = null;
    }
    const parsedServerIdForLog = normalizeClientId(parsedUrlForLog?.searchParams.get("serverId"));
    this.logServerId = parsedServerIdForLog ?? parsedUrlForLog?.host ?? null;
    const resolvedClientId = normalizeClientId(this.config.clientId);
    if (!resolvedClientId) {
      throw new Error("Daemon client requires a non-empty clientId");
    }
    this.config.clientId = resolvedClientId;
    this.logClientIdHash = hashForLog(resolvedClientId);
    this.logGeneration =
      typeof this.config.runtimeGeneration === "number" &&
      Number.isFinite(this.config.runtimeGeneration)
        ? this.config.runtimeGeneration
        : null;
    const runtimeMetricsIntervalMs =
      typeof config.runtimeMetricsIntervalMs === "number" && config.runtimeMetricsIntervalMs > 0
        ? config.runtimeMetricsIntervalMs
        : 0;
    if (runtimeMetricsIntervalMs > 0) {
      const runtimeMetricsWindowMs =
        typeof config.runtimeMetricsWindowMs === "number" && config.runtimeMetricsWindowMs > 0
          ? Math.max(config.runtimeMetricsWindowMs, runtimeMetricsIntervalMs)
          : undefined;
      this.runtimeMetrics = new DaemonClientRuntimeMetrics(
        this.logger,
        {
          connectionPath: this.logConnectionPath,
          serverId: this.logServerId,
          getConnectionStatus: () => this.connectionState.status,
        },
        runtimeMetricsWindowMs ? { windowMs: runtimeMetricsWindowMs } : undefined,
      );
      this.runtimeMetricsInterval = setInterval(() => {
        this.runtimeMetrics?.flush();
      }, runtimeMetricsIntervalMs);
    }
  }

  // ============================================================================
  // Connection
  // ============================================================================

  async connect(): Promise<void> {
    if (this.connectionState.status === "disposed") {
      throw new Error("Daemon client is disposed");
    }
    if (this.connectionState.status === "connected") {
      return;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.shouldReconnect = true;
    this.connectPromise = new Promise((resolve, reject) => {
      this.connectResolve = resolve;
      this.connectReject = reject;
      this.attemptConnect();
    });

    return this.connectPromise;
  }

  private attemptConnect(): void {
    if (this.connectionState.status === "disposed") {
      this.rejectConnect(new Error("Daemon client is disposed"));
      return;
    }
    if (!this.shouldReconnect) {
      this.rejectConnect(new Error("Daemon client is closed"));
      return;
    }

    if (this.connectionState.status === "connecting") {
      return;
    }

    const headers: Record<string, string> = {};
    const password = normalizePassword(this.config.password);
    if (password) {
      headers.Authorization = `Bearer ${password}`;
    } else if (this.config.authHeader) {
      headers.Authorization = this.config.authHeader;
    }
    const protocols = password ? [`paseo.bearer.${password}`] : undefined;

    try {
      // Reconnect can overlap with browser close/error delivery ordering.
      // Always dispose previous transport before constructing the next one.
      this.disposeTransport();
      const baseTransportFactory =
        this.config.transportFactory ??
        createWebSocketTransportFactory(this.config.webSocketFactory ?? defaultWebSocketFactory);
      const transportUrl = this.resolveTransportUrlForAttempt();
      let transportFactory = baseTransportFactory;
      // Relay v2 never carries plaintext application traffic, including hello.
      if (isRelayClientWebSocketUrl(transportUrl)) {
        const daemonPublicKeyB64 = this.config.e2ee?.daemonPublicKeyB64;
        if (!daemonPublicKeyB64) {
          throw new Error("daemonPublicKeyB64 is required for relay E2EE");
        }
        transportFactory = createRelayE2eeTransportFactory({
          baseFactory: baseTransportFactory,
          daemonPublicKeyB64,
          logger: this.logger,
        });
      }
      const transport = transportFactory({
        url: transportUrl,
        headers,
        ...(protocols ? { protocols } : {}),
      });
      this.transport = transport;
      const transportEpoch = this.transportValidationEpoch;
      this.lastServerInfoMessage = null;

      this.updateConnectionState(
        {
          status: "connecting",
          attempt: this.reconnectAttempt,
        },
        { event: "CONNECT_REQUEST" },
      );
      this.resetConnectTimeout();
      const timeoutMs = Math.max(1, this.config.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS);
      this.connectTimeout = setTimeout(() => {
        if (this.connectionState.status !== "connecting") {
          return;
        }
        this.lastErrorValue = "Connection timed out";
        this.disposeTransport(1001, "Connection timed out");
        this.scheduleReconnect({
          reason: "Connection timed out",
          event: "CONNECT_TIMEOUT",
          reasonCode: "connect_timeout",
        });
      }, timeoutMs);

      this.transportCleanup = [
        transport.onOpen(() => {
          if (this.pendingGenericTransportErrorTimeout) {
            clearTimeout(this.pendingGenericTransportErrorTimeout);
            this.pendingGenericTransportErrorTimeout = null;
          }
          this.lastErrorValue = null;
          this.sendHelloMessage();
        }),
        transport.onClose((event) => {
          this.resetConnectTimeout();
          if (this.pendingGenericTransportErrorTimeout) {
            clearTimeout(this.pendingGenericTransportErrorTimeout);
            this.pendingGenericTransportErrorTimeout = null;
          }
          const reason = describeTransportClose(event);
          if (reason) {
            this.lastErrorValue = reason;
          }
          this.scheduleReconnect({
            reason,
            event: "TRANSPORT_CLOSE",
            reasonCode: "transport_closed",
          });
        }),
        transport.onError((event) => {
          this.resetConnectTimeout();
          const reason = describeTransportError(event);
          const isGeneric = reason === "Transport error";
          // Browser WebSocket.onerror often provides no useful details and is followed
          // by a close event (often with code 1006). Prefer surfacing the close details
          // instead of immediately disconnecting with a generic "Transport error".
          if (isGeneric) {
            this.lastErrorValue ??= reason;
            if (!this.pendingGenericTransportErrorTimeout) {
              this.pendingGenericTransportErrorTimeout = setTimeout(() => {
                this.pendingGenericTransportErrorTimeout = null;
                if (
                  this.connectionState.status === "connected" ||
                  this.connectionState.status === "connecting"
                ) {
                  this.lastErrorValue = reason;
                  this.scheduleReconnect({
                    reason,
                    event: "TRANSPORT_ERROR",
                    reasonCode: "transport_error",
                  });
                }
              }, 250);
            }
            return;
          }

          if (this.pendingGenericTransportErrorTimeout) {
            clearTimeout(this.pendingGenericTransportErrorTimeout);
            this.pendingGenericTransportErrorTimeout = null;
          }
          this.lastErrorValue = reason;
          this.scheduleReconnect({
            reason,
            event: "TRANSPORT_ERROR",
            reasonCode: "transport_error",
          });
        }),
        transport.onMessage((data) => this.handleTransportMessage(data, transportEpoch)),
      ];
    } catch (error) {
      this.resetConnectTimeout();
      const message = error instanceof Error ? error.message : "Failed to connect";
      this.lastErrorValue = message;
      this.scheduleReconnect({
        reason: message,
        event: "CONNECT_FAILED",
        reasonCode: "connect_failed",
      });
      this.rejectConnect(error instanceof Error ? error : new Error(message));
    }
  }

  private resolveConnect(): void {
    if (this.connectResolve) {
      this.connectResolve();
    }
    this.connectPromise = null;
    this.connectResolve = null;
    this.connectReject = null;
  }

  private rejectConnect(error: Error): void {
    if (this.connectReject) {
      this.connectReject(error);
    }
    this.connectPromise = null;
    this.connectResolve = null;
    this.connectReject = null;
  }

  async close(): Promise<void> {
    if (this.connectionState.status === "disposed") {
      return;
    }
    this.shouldReconnect = false;
    this.connectPromise = null;
    this.connectResolve = null;
    this.connectReject = null;
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    this.resetConnectTimeout();
    this.disposeTransport(1000, "Client closed");
    this.clearWaiters(new Error("Daemon client closed"));
    this.rejectPendingSendQueue(new Error("Daemon client closed"));
    this.rejectPingProbe(new Error("Daemon client closed"));
    this.terminalStreams.clearSlots();
    this.fileSubscriptions.clear();
    this.lastServerInfoMessage = null;
    if (this.runtimeMetricsInterval) {
      clearInterval(this.runtimeMetricsInterval);
      this.runtimeMetricsInterval = null;
      this.runtimeMetrics?.flush({ final: true });
      this.runtimeMetrics = null;
    }
    this.updateConnectionState(
      { status: "disposed" },
      { event: "DISPOSE", reason: "Client closed", reasonCode: "disposed" },
    );
  }

  ensureConnected(): void {
    if (this.connectionState.status === "disposed") {
      return;
    }
    if (!this.shouldReconnect) {
      this.shouldReconnect = true;
    }
    if (
      this.connectionState.status === "connected" ||
      this.connectionState.status === "connecting"
    ) {
      return;
    }
    void this.connect();
  }

  getConnectionState(): ConnectionState {
    return this.connectionState;
  }

  subscribeConnectionStatus(listener: (status: ConnectionState) => void): () => void {
    this.connectionListeners.add(listener);
    listener(this.connectionState);
    return () => {
      this.connectionListeners.delete(listener);
    };
  }

  get isConnected(): boolean {
    return this.connectionState.status === "connected";
  }

  get isConnecting(): boolean {
    return this.connectionState.status === "connecting";
  }

  get lastError(): string | null {
    return this.lastErrorValue;
  }

  getLastLivenessRttMs(): number | null {
    return this.lastLivenessRttMs;
  }

  // ============================================================================
  // Message Subscription
  // ============================================================================

  subscribe(handler: DaemonEventHandler): () => void {
    this.eventListeners.add(handler);
    return () => this.eventListeners.delete(handler);
  }

  subscribeRawMessages(handler: (message: SessionOutboundMessage) => void): () => void {
    this.rawMessageListeners.add(handler);
    return () => {
      this.rawMessageListeners.delete(handler);
    };
  }

  on<TType extends SessionOutboundMessage["type"]>(
    type: TType,
    handler: (message: Extract<SessionOutboundMessage, { type: TType }>) => void,
  ): () => void;
  on(handler: DaemonEventHandler): () => void;
  on(
    arg1: SessionOutboundMessage["type"] | DaemonEventHandler,
    arg2?: (message: SessionOutboundMessage) => void,
  ): () => void {
    if (typeof arg1 === "function") {
      return this.subscribe(arg1);
    }

    const type = arg1;
    const handler = arg2!;

    if (!this.messageHandlers.has(type)) {
      this.messageHandlers.set(type, new Set());
    }
    this.messageHandlers.get(type)!.add(handler);

    return () => {
      const handlers = this.messageHandlers.get(type);
      if (!handlers) {
        return;
      }
      handlers.delete(handler);
      if (handlers.size === 0) {
        this.messageHandlers.delete(type);
      }
    };
  }

  onAgentAttentionRequired(
    handler: (notification: AgentAttentionRequiredNotification) => void,
  ): () => void {
    const unsubscribeLegacy = this.on("agent_stream", (message) => {
      if (message.payload.event.type !== "attention_required") {
        return;
      }
      const event = message.payload.event;
      handler({
        agentId: message.payload.agentId,
        reason: event.reason,
        timestamp: event.timestamp,
        shouldNotify: event.shouldNotify,
        ...(event.notification ? { notification: event.notification } : {}),
      });
    });
    const unsubscribeDedicated = this.on("agent_attention_required", (message) => {
      handler(message.payload);
    });
    return () => {
      unsubscribeLegacy();
      unsubscribeDedicated();
    };
  }

  // ============================================================================
  // Core Send Helpers
  // ============================================================================

  private beginTraceSection(name: string, args?: Record<string, string>): boolean {
    const trace = this.config.trace;
    if (!trace?.isEnabled()) {
      return false;
    }
    trace.beginSection(name, args);
    return true;
  }

  private endTraceSection(isOpen: boolean): void {
    if (isOpen) {
      this.config.trace?.endSection();
    }
  }

  private traceInstant(name: string, args?: Record<string, string>): void {
    const isOpen = this.beginTraceSection(name, args);
    this.endTraceSection(isOpen);
  }

  private sendJsonMessage(
    envelopeType: string,
    messageType: string,
    message: unknown,
    onDispatched?: () => void,
  ): void {
    this.traceInstant("paseo.ws.message.outbound", {
      envelopeType,
      messageType,
    });
    const carriesCredential =
      messageType === "omp.provider.api_key.set.request" ||
      messageType === "omp.provider.codex.accounts.import.request" ||
      messageType === "omp.provider.login.finish.request";
    try {
      // Streaming snapshots are highly repetitive even below the general gzip threshold.
      const threshold =
        messageType === "local_model.frame" ? 2048 : JSON_COMPRESSION_THRESHOLD_BYTES;
      this.sendTransportFrame(JSON.stringify(message), carriesCredential, onDispatched, threshold);
    } catch (error) {
      if (carriesCredential) throw new Error("Could not send the OMP provider credential request");
      throw error;
    }
  }

  private sendTransportFrame(
    frame: string | Uint8Array | ArrayBuffer,
    carriesCredential = false,
    onDispatched?: () => void,
    threshold = JSON_COMPRESSION_THRESHOLD_BYTES,
  ): void {
    if (!this.transport) {
      throw new Error("Transport not connected");
    }
    const compress =
      this.gzipJsonMessages &&
      typeof frame === "string" &&
      frame.length * 3 >= threshold &&
      frame.length <= MAX_COMPRESSED_JSON_DECODED_BYTES;
    if (compress || this.outboundJsonQueue) {
      let bytes = 0;
      if (this.outboundJsonQueue) {
        bytes = typeof frame === "string" ? frame.length * 2 : frame.byteLength;
      }
      const queue = this.outboundJsonQueue ?? { pending: Promise.resolve(), bytes: 0, count: 0 };
      if (queue.bytes + bytes > MAX_PENDING_TRANSPORT_MESSAGE_BYTES) {
        throw new Error("JSON compression send backlog exceeded");
      }
      this.outboundJsonQueue = queue;
      queue.bytes += bytes;
      queue.count += 1;
      const epoch = this.transportValidationEpoch;
      queue.pending = queue.pending
        .then(async () => {
          queue.bytes -= bytes;
          if (epoch !== this.transportValidationEpoch) return undefined;
          const compressed = compress ? await compressJsonFrame(frame as string, threshold) : null;
          if (epoch === this.transportValidationEpoch) {
            this.sendRawTransportFrame(compressed ?? frame, onDispatched);
          }
          return undefined;
        })
        .catch((error: unknown) => {
          if (epoch !== this.transportValidationEpoch) return;
          this.failTransportMessage(
            !carriesCredential && error instanceof Error
              ? error.message
              : "JSON compression send failed",
            false,
          );
        })
        .finally(() => {
          queue.count -= 1;
          if (queue.count === 0 && this.outboundJsonQueue === queue) this.outboundJsonQueue = null;
        });
      return;
    }
    this.sendRawTransportFrame(frame, onDispatched);
  }

  private sendRawTransportFrame(
    frame: string | Uint8Array | ArrayBuffer,
    onDispatched?: () => void,
  ): void {
    if (!this.transport) throw new Error("Transport not connected");
    const isOpen = this.beginTraceSection("paseo.ws.frame.outbound", {
      kind: typeof frame === "string" ? "text" : "binary",
      size: String(getTransportFrameSize(frame)),
    });
    try {
      this.transport.send(frame);
      try {
        onDispatched?.();
      } catch {
        // A diagnostics observer cannot change the result of a transport send.
      }
    } finally {
      this.endTraceSection(isOpen);
    }
  }

  /**
   * Send a session message. For fire-and-forget messages (heartbeats, etc.),
   * failures are suppressed if `suppressSendErrors` is configured.
   * For RPC methods that wait for responses, use `sendSessionMessageOrThrow` instead.
   */
  private sendSessionMessage(message: SessionInboundMessage): void {
    if (!this.transport || this.connectionState.status !== "connected") {
      if (this.config.suppressSendErrors) {
        return;
      }
      throw new Error(`Transport not connected (status: ${this.connectionState.status})`);
    }
    const payload = SessionInboundMessageSchema.parse(message);
    try {
      this.sendJsonMessage("session", payload.type, { type: "session", message: payload });
    } catch (error) {
      if (this.config.suppressSendErrors) {
        return;
      }
      throw error instanceof Error ? error : new Error(String(error));
    }
  }

  private sendBinaryFrame(frame: Uint8Array): void {
    if (!this.transport || this.connectionState.status !== "connected") {
      if (this.config.suppressSendErrors) {
        return;
      }
      throw new Error(`Transport not connected (status: ${this.connectionState.status})`);
    }
    try {
      this.traceInstant("paseo.ws.message.outbound", {
        envelopeType: "binary",
        messageType: "binary",
      });
      this.sendTransportFrame(frame);
    } catch (error) {
      if (this.config.suppressSendErrors) {
        return;
      }
      throw error instanceof Error ? error : new Error(String(error));
    }
  }

  /**
   * Send a session message for RPC methods that create waiters.
   * If the connection is still being established ("connecting"), the message
   * is queued and will be sent once connected (or rejected after timeout).
   * This prevents waiters from hanging forever when called during connection.
   */
  private sendSessionMessageOrThrow(
    message: SessionInboundMessage,
    onDispatched?: () => void,
  ): Promise<void> {
    const status = this.connectionState.status;

    // If connected, send immediately
    if (this.transport && status === "connected") {
      const payload = SessionInboundMessageSchema.parse(message);
      this.sendJsonMessage(
        "session",
        payload.type,
        { type: "session", message: payload },
        onDispatched,
      );
      return Promise.resolve();
    }

    // If connecting, queue the message to be sent once connected
    if (status === "connecting") {
      return new Promise((resolve, reject) => {
        const timeoutHandle = setTimeout(() => {
          // Remove from queue
          const idx = this.pendingSendQueue.findIndex((p) => p.resolve === resolve);
          if (idx !== -1) {
            this.pendingSendQueue.splice(idx, 1);
          }
          reject(new Error(`Timed out waiting for connection to send message`));
        }, DEFAULT_SEND_QUEUE_TIMEOUT_MS);

        this.pendingSendQueue.push({ message, onDispatched, resolve, reject, timeoutHandle });
      });
    }

    // Not connected and not connecting - fail immediately
    return Promise.reject(new Error(`Transport not connected (status: ${status})`));
  }

  /**
   * Flush pending send queue - called when connection is established.
   */
  private flushPendingSendQueue(): void {
    const queue = this.pendingSendQueue;
    this.pendingSendQueue = [];

    for (const pending of queue) {
      clearTimeout(pending.timeoutHandle);
      try {
        if (this.transport && this.connectionState.status === "connected") {
          const payload = SessionInboundMessageSchema.parse(pending.message);
          this.sendJsonMessage(
            "session",
            payload.type,
            { type: "session", message: payload },
            pending.onDispatched,
          );
          pending.resolve();
        } else {
          pending.reject(new Error("Connection lost before message could be sent"));
        }
      } catch (error) {
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  /**
   * Reject all pending sends - called when connection fails or is closed.
   */
  private rejectPendingSendQueue(error: Error): void {
    const queue = this.pendingSendQueue;
    this.pendingSendQueue = [];

    for (const pending of queue) {
      clearTimeout(pending.timeoutHandle);
      pending.reject(error);
    }
  }

  private async sendRequest<T>(params: {
    requestId: string;
    message: SessionInboundMessage;
    timeout?: number;
    signal?: AbortSignal;
    select: (msg: SessionOutboundMessage) => T | null;
    onDispatched?: () => void;
    options?: { skipQueue?: boolean };
  }): Promise<T> {
    params.signal?.throwIfAborted();
    const timeout = params.timeout ?? DEFAULT_SESSION_RPC_TIMEOUT_MS;
    const { promise, cancel } = this.waitForWithCancel<RpcWaitResult<T>>(
      (msg) => {
        if (msg.type === "rpc_error" && msg.payload.requestId === params.requestId) {
          return {
            kind: "error",
            error: new DaemonRpcError({
              requestId: msg.payload.requestId,
              error: msg.payload.error,
              requestType: msg.payload.requestType,
              code: msg.payload.code,
            }),
          };
        }
        const value = params.select(msg);
        if (value === null) {
          return null;
        }
        return { kind: "ok", value };
      },
      timeout,
      { ...params.options, requestId: params.requestId },
    );

    const onAbort = () =>
      cancel(
        params.signal?.reason instanceof Error
          ? params.signal.reason
          : new DOMException("Agent wait aborted", "AbortError"),
      );
    params.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      try {
        const sent = this.sendSessionMessageOrThrow(params.message, params.onDispatched);
        if (params.signal) await Promise.race([sent, promise]);
        else await sent;
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        cancel(err);
        void promise.catch(() => undefined);
        throw err;
      }
      const result = await promise;
      if (result.kind === "error") throw result.error;
      return result.value;
    } finally {
      params.signal?.removeEventListener("abort", onAbort);
    }
  }

  private async sendCorrelatedRequest<
    TResponseType extends CorrelatedResponseType,
    TResult = CorrelatedResponsePayload<TResponseType>,
  >(params: {
    requestId: string;
    message: SessionInboundMessage;
    timeout?: number;
    signal?: AbortSignal;
    responseType: TResponseType;
    options?: { skipQueue?: boolean };
    selectPayload?: (payload: CorrelatedResponsePayload<TResponseType>) => TResult | null;
  }): Promise<TResult> {
    return this.sendRequest({
      requestId: params.requestId,
      message: params.message,
      timeout: params.timeout,
      signal: params.signal,
      options: params.options,
      select: (msg) => {
        const correlated = msg as CorrelatedResponseMessage;
        if (correlated.type !== params.responseType) {
          return null;
        }
        const payload = correlated.payload as unknown as CorrelatedResponsePayload<TResponseType>;
        if (payload.requestId !== params.requestId) {
          return null;
        }
        if (!params.selectPayload) {
          return payload as TResult;
        }
        return params.selectPayload(payload);
      },
    });
  }

  private sendCorrelatedSessionRequest<
    TResponseType extends CorrelatedResponseType,
    TResult = CorrelatedResponsePayload<TResponseType>,
  >(params: {
    requestId?: string;
    message: { type: SessionInboundMessage["type"] } & Record<string, unknown>;
    responseType: TResponseType;
    timeout?: number;
    selectPayload?: (payload: CorrelatedResponsePayload<TResponseType>) => TResult | null;
  }): Promise<TResult> {
    const resolvedRequestId = this.createRequestId(params.requestId);
    const message = SessionInboundMessageSchema.parse({
      ...params.message,
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: params.responseType,
      timeout: params.timeout,
      options: { skipQueue: true },
      ...(params.selectPayload ? { selectPayload: params.selectPayload } : {}),
    });
  }

  supportsCurrentComposerPrediction(): boolean {
    return this.lastServerInfoMessage?.features?.agentComposerPredictionCurrentTurn === true;
  }

  async predictAgentNextMessage(
    agentId: string,
    { turnId, excludeTurnId }: AgentComposerPredictionOptions = {},
  ): Promise<AgentComposerPrediction | null> {
    if (this.lastServerInfoMessage?.features?.agentComposerPrediction !== true) return null;
    if (turnId === undefined && !this.supportsCurrentComposerPrediction()) return null;
    const { turnId: resolvedTurnId, text } = await this.sendCorrelatedSessionRequest({
      message: { type: "agent.composer_prediction.request", agentId, turnId, excludeTurnId },
      responseType: "agent.composer_prediction.response",
      timeout: 20_000,
      selectPayload: (payload) =>
        payload.agentId === agentId && (turnId === undefined || payload.turnId === turnId)
          ? payload
          : null,
    });
    return resolvedTurnId === null ? null : { turnId: resolvedTurnId, text };
  }

  private async requestAgentBtw<const Action extends AgentBtwRequestMessage["action"]>(
    agentId: string,
    action: Action,
  ): Promise<Extract<AgentBtwResponseMessage["payload"]["result"], { type: Action["type"] }>> {
    if (this.lastServerInfoMessage && !this.lastServerInfoMessage.features?.agentBtw) {
      throw new Error("This daemon does not support /btw");
    }
    if (action.type !== "cancel" && this.leasedTimelineSubscriptions.has(agentId)) {
      await this.timelineSubscriptionUpdates;
    }
    const result = await this.sendCorrelatedSessionRequest({
      message: { type: "agent_btw_request", agentId, action },
      responseType: "agent_btw_response",
      selectPayload: (payload) => (payload.agentId === agentId ? payload.result : null),
    });
    if (result.type === "error") throw new Error(result.message);
    if (result.type !== action.type) throw new Error("Unexpected /btw response");
    return result as Extract<typeof result, { type: Action["type"] }>;
  }

  async askAgentBtw(
    agentId: string,
    question: string,
    recordId?: string,
    options?: { modelId?: string; thinkingOptionId?: string },
  ): Promise<AgentBtwRecord> {
    return (
      await this.requestAgentBtw(agentId, {
        type: "ask",
        question,
        recordId,
        ...(options?.modelId !== undefined ? { modelId: options.modelId } : {}),
        ...(options?.thinkingOptionId !== undefined
          ? { thinkingOptionId: options.thinkingOptionId }
          : {}),
      })
    ).record;
  }

  async cancelAgentBtw(agentId: string, recordId?: string): Promise<boolean> {
    return (await this.requestAgentBtw(agentId, { type: "cancel", recordId })).cancelled;
  }

  async getAgentBtwHistory(agentId: string): Promise<AgentBtwRecord[]> {
    return (await this.requestAgentBtw(agentId, { type: "history" })).records;
  }

  onAgentBtwEvent(agentId: string, callback: (event: AgentBtwEvent) => void): () => void {
    let closed = false;
    let releaseSubscription: (() => void) | undefined;
    const off = this.on("agent_btw_event", (message) => {
      if (message.type === "agent_btw_event" && message.payload.agentId === agentId) {
        callback(message.payload.event);
      }
    });
    void (async () => {
      try {
        const release = await this.acquireAgentTimelineSubscription(agentId);
        if (closed) release();
        else releaseSubscription = release;
      } catch (error) {
        this.logger.warn({ err: error }, "Side question subscription failed");
      }
    })();
    return () => {
      closed = true;
      off();
      releaseSubscription?.();
    };
  }

  private sendNamespacedCorrelatedSessionRequest<
    TResponseType extends CorrelatedResponseType,
    TResult = CorrelatedResponsePayload<TResponseType>,
  >(params: {
    requestId?: string;
    message: { type: Extract<SessionInboundMessage["type"], `${string}.request`> } & Record<
      string,
      unknown
    >;
    timeout?: number;
    selectPayload?: (payload: CorrelatedResponsePayload<TResponseType>) => TResult | null;
  }): Promise<TResult> {
    const responseType = params.message.type.replace(/\.request$/, ".response") as TResponseType;
    return this.sendCorrelatedSessionRequest({
      ...params,
      responseType,
    });
  }

  async clearAgentAttention(agentId: string | string[]): Promise<void> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "clear_agent_attention",
      agentId,
      requestId,
    });
    const response = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "clear_agent_attention_response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (response.error) throw new Error(response.error);
  }

  async clearWorkspaceAttention(workspaceId: string | string[]): Promise<void> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "workspace.clear_attention.request",
      workspaceId,
      requestId,
    });
    const response = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "workspace.clear_attention.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!response.success) {
      throw new Error(response.error ?? "Failed to clear workspace attention");
    }
  }

  sendHeartbeat(params: {
    deviceType: "web" | "mobile";
    focusedAgentId: string | null;
    focusedTerminalId?: string | null;
    lastActivityAt: string;
    appVisible: boolean;
    appVisibilityChangedAt?: string;
  }): void {
    this.sendSessionMessage({
      type: "client_heartbeat",
      deviceType: params.deviceType,
      focusedAgentId: params.focusedAgentId,
      focusedTerminalId: params.focusedTerminalId ?? null,
      lastActivityAt: params.lastActivityAt,
      appVisible: params.appVisible,
      appVisibilityChangedAt: params.appVisibilityChangedAt,
    });
  }

  registerPushToken(token: string): void {
    this.sendSessionMessage({
      type: "register_push_token",
      token,
    });
  }

  async unregisterPushToken(token: string): Promise<void> {
    const requestId = this.createRequestId();
    await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "push.unregister.request", token, requestId },
      responseType: "push.unregister.response",
      timeout: PUSH_TOKEN_REVOCATION_TIMEOUT_MS,
    });
  }

  async ping(params?: { requestId?: string; timeoutMs?: number }): Promise<{
    requestId: string;
    clientSentAt: number;
    serverReceivedAt: number;
    serverSentAt: number;
    rttMs: number;
  }> {
    const requestId =
      params?.requestId ?? `ping-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const clientSentAt = Date.now();

    const payload = await this.sendRequest({
      requestId,
      message: { type: "ping", requestId, clientSentAt },
      timeout: params?.timeoutMs ?? 5000,
      select: (msg) => {
        if (msg.type !== "pong") return null;
        if (msg.payload.requestId !== requestId) return null;
        if (typeof msg.payload.serverReceivedAt !== "number") return null;
        if (typeof msg.payload.serverSentAt !== "number") return null;
        return msg.payload;
      },
    });

    return {
      requestId,
      clientSentAt,
      serverReceivedAt: payload.serverReceivedAt,
      serverSentAt: payload.serverSentAt,
      rttMs: Date.now() - clientSentAt,
    };
  }

  measureLatency(params?: { timeoutMs?: number }): Promise<number> {
    const timeoutMs = Math.max(1, params?.timeoutMs ?? DEFAULT_LIVENESS_TIMEOUT_MS);
    return this.sendPingAwaitRtt({ timeoutMs, drivesLivenessFailure: false }).catch((error) => {
      throw toTimeoutError(error, "Latency measurement", timeoutMs);
    });
  }

  private async livenessPing(params?: { timeoutMs?: number }): Promise<number> {
    const timeoutMs = Math.max(1, params?.timeoutMs ?? DEFAULT_LIVENESS_TIMEOUT_MS);
    try {
      const rttMs = await this.sendPingAwaitRtt({ timeoutMs, drivesLivenessFailure: true });
      this.lastLivenessRttMs = rttMs;
      return rttMs;
    } catch (error) {
      throw toTimeoutError(error, "Liveness check", timeoutMs);
    }
  }

  private sendPingAwaitRtt(params: {
    timeoutMs: number;
    drivesLivenessFailure: boolean;
  }): Promise<number> {
    if (this.connectionState.status !== "connected" || !this.transport) {
      return Promise.reject(
        new Error(`Transport not connected (status: ${this.connectionState.status})`),
      );
    }

    if (this.pingProbe) {
      return this.pingProbe.promise;
    }

    const startedAt = perfNow();
    const timeoutMs = params.timeoutMs;
    let resolveProbe: ((value: number) => void) | null = null;
    let rejectProbe: ((error: Error) => void) | null = null;
    const promise = new Promise<number>((resolve, reject) => {
      resolveProbe = resolve;
      rejectProbe = reject;
    });
    const probe: PingProbe = {
      promise,
      resolve: (value) => resolveProbe?.(value),
      reject: (error) => rejectProbe?.(error),
      timeoutHandle: setTimeout(() => {
        if (this.pingProbe !== probe) {
          return;
        }
        this.pingProbe = null;
        const error = new PingTimeoutError(timeoutMs);
        probe.reject(error);
        if (probe.drivesLivenessFailure) {
          this.recordLivenessFailure(toTimeoutError(error, "Liveness check", timeoutMs));
        }
      }, timeoutMs),
      startedAt,
      drivesLivenessFailure: params.drivesLivenessFailure,
    };
    this.pingProbe = probe;

    try {
      this.sendJsonMessage("ping", "ping", { type: "ping" });
    } catch (error) {
      this.clearPingProbe();
      const sendError = error instanceof Error ? error : new Error(String(error));
      if (probe.drivesLivenessFailure) {
        this.recordLivenessFailure(sendError);
      }
      return Promise.reject(sendError);
    }

    return promise;
  }

  private startLivenessHeartbeat(): void {
    this.stopLivenessHeartbeat();
    this.lastLivenessRttMs = null;
    this.scheduleNextLivenessHeartbeat();
  }

  private stopLivenessHeartbeat(): void {
    if (!this.livenessHeartbeatTimer) {
      return;
    }
    clearTimeout(this.livenessHeartbeatTimer);
    this.livenessHeartbeatTimer = null;
  }

  private scheduleNextLivenessHeartbeat(): void {
    if (this.connectionState.status !== "connected" || this.livenessHeartbeatTimer) {
      return;
    }
    this.livenessHeartbeatTimer = setTimeout(() => {
      this.livenessHeartbeatTimer = null;
      this.livenessPing({ timeoutMs: LIVENESS_HEARTBEAT_TIMEOUT_MS })
        .catch(() => {})
        .finally(() => {
          this.scheduleNextLivenessHeartbeat();
        });
    }, LIVENESS_HEARTBEAT_INTERVAL_MS);
  }

  // ============================================================================
  // Agent RPCs (requestId-correlated)
  // ============================================================================

  async watchAgents(
    handler: (update: Extract<SessionOutboundMessage, { type: "agent_update" }>["payload"]) => void,
  ): Promise<() => void> {
    const subscriptionId = crypto.randomUUID();
    const requestId = this.createRequestId();
    let active = true;
    const unsubscribe = this.on("agent.events.update", (message) => {
      if (active && message.payload.subscriptionId === subscriptionId)
        handler(message.payload.update);
    });
    const release = () => {
      if (!active) return;
      active = false;
      unsubscribe();
      this.sendSessionMessage({ type: "agent.events.unsubscribe", subscriptionId });
    };
    try {
      await this.sendCorrelatedRequest({
        requestId,
        message: SessionInboundMessageSchema.parse({
          type: "agent.events.subscribe.request",
          requestId,
          subscriptionId,
        }),
        responseType: "agent.events.subscribe.response",
        options: { skipQueue: true },
      });
      return release;
    } catch (error) {
      release();
      throw error;
    }
  }

  async fetchAgents(options?: FetchAgentsOptions): Promise<FetchAgentsPayload> {
    const resolvedRequestId = this.createRequestId(options?.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "fetch_agents_request",
      requestId: resolvedRequestId,
      ...(options?.scope ? { scope: options.scope } : {}),
      ...(options?.filter ? { filter: options.filter } : {}),
      ...(options?.sort ? { sort: options.sort } : {}),
      ...(options?.page ? { page: options.page } : {}),
      ...(options?.subscribe ? { subscribe: options.subscribe } : {}),
      ...(options?.sync ? { sync: options.sync } : {}),
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: options?.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "fetch_agents_response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  async fetchAgentHistory(options?: FetchAgentHistoryOptions): Promise<FetchAgentHistoryPayload> {
    const resolvedRequestId = this.createRequestId(options?.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "fetch_agent_history_request",
      requestId: resolvedRequestId,
      ...(options?.filter ? { filter: options.filter } : {}),
      ...(options?.search ? { search: options.search } : {}),
      ...(options?.sort ? { sort: options.sort } : {}),
      ...(options?.page ? { page: options.page } : {}),
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "fetch_agent_history_response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  async fetchRecentProviderSessions(
    options?: FetchRecentProviderSessionsOptions,
  ): Promise<FetchRecentProviderSessionsPayload> {
    const resolvedRequestId = this.createRequestId(options?.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "fetch_recent_provider_sessions_request",
      requestId: resolvedRequestId,
      ...(options?.cwd ? { cwd: options.cwd } : {}),
      ...(options?.providers ? { providers: options.providers } : {}),
      ...(options?.since ? { since: options.since } : {}),
      ...(options?.limit !== undefined ? { limit: options.limit } : {}),
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "fetch_recent_provider_sessions_response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  async fetchWorkspaces(options?: FetchWorkspacesOptions): Promise<FetchWorkspacesPayload> {
    const resolvedRequestId = this.createRequestId(options?.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "fetch_workspaces_request",
      requestId: resolvedRequestId,
      ...(options?.filter ? { filter: options.filter } : {}),
      ...(options?.sort ? { sort: options.sort } : {}),
      ...(options?.page ? { page: options.page } : {}),
      ...(options?.subscribe ? { subscribe: options.subscribe } : {}),
      ...(options?.sync ? { sync: options.sync } : {}),
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "fetch_workspaces_response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  listWorkspaceLabels(options: {
    subscriptionId: string;
    sync?: { generation: string; afterSeq: number };
    requestId?: string;
  }): Promise<WorkspaceLabelListPayload> {
    return this.sendNamespacedCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "workspace.label.list.request",
        subscribe: { subscriptionId: options.subscriptionId },
        ...(options.sync ? { sync: options.sync } : {}),
      },
    });
  }

  setWorkspaceLabel(options: {
    workspaceId: string;
    label: Extract<
      SessionInboundMessage,
      { type: "workspace.label.assignment.set.request" }
    >["label"];
    assigned: boolean;
    requestId?: string;
  }): Promise<WorkspaceLabelAssignmentPayload> {
    return this.sendNamespacedCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "workspace.label.assignment.set.request",
        workspaceId: options.workspaceId,
        label: options.label,
        assigned: options.assigned,
      },
    });
  }

  updateWorkspaceLabel(options: {
    name: string;
    newName?: string;
    color?: Extract<SessionInboundMessage, { type: "workspace.label.update.request" }>["color"];
    requestId?: string;
  }): Promise<WorkspaceLabelUpdatePayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.label.update.response">({
      requestId: options.requestId,
      message: {
        type: "workspace.label.update.request",
        name: options.name,
        ...(options.newName === undefined ? {} : { newName: options.newName }),
        ...(options.color === undefined ? {} : { color: options.color }),
      },
    });
  }

  deleteWorkspaceLabel(options: {
    name: string;
    requestId?: string;
  }): Promise<WorkspaceLabelDeletePayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.label.delete.response">({
      requestId: options.requestId,
      message: { type: "workspace.label.delete.request", name: options.name },
    });
  }

  inspectWorkspaceLabelDelete(options: {
    name: string;
    requestId?: string;
  }): Promise<WorkspaceLabelDeleteInspectPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.label.delete.inspect.response">({
      requestId: options.requestId,
      message: {
        type: "workspace.label.delete.inspect.request",
        name: options.name,
      },
    });
  }

  async listProjects(options?: string | ProjectListOptions): Promise<ProjectListPayload> {
    const requestId = typeof options === "string" ? options : options?.requestId;
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "project.list.request",
      requestId: resolvedRequestId,
      ...(typeof options === "object" && options.sync ? { sync: options.sync } : {}),
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "project.list.response") return null;
        if (msg.payload.requestId !== resolvedRequestId) return null;
        return msg.payload;
      },
    });
  }

  async openProject(cwd: string, requestId?: string): Promise<OpenProjectPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "open_project_request",
        cwd,
      },
      responseType: "open_project_response",
    });
  }

  async addProject(cwd: string, requestId?: string): Promise<ProjectAddPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "project.add.request",
        cwd,
      },
      responseType: "project.add.response",
    });
  }

  async createProjectDirectory(
    input: { parentPath: string; name: string },
    requestId?: string,
  ): Promise<ProjectCreateDirectoryPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"project.create_directory.response">({
      requestId,
      message: {
        type: "project.create_directory.request",
        parentPath: input.parentPath,
        name: input.name,
      },
    });
  }

  async searchGithubRepositories(
    input: { query: string; limit?: number },
    requestId?: string,
  ): Promise<WorkspaceGithubSearchRepositoriesPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.github.search_repositories.response">(
      {
        requestId,
        message: {
          type: "workspace.github.search_repositories.request",
          query: input.query,
          limit: input.limit,
        },
      },
    );
  }

  async startForgeLogin(
    input: { forge: string; cwd?: string; host?: string },
    requestId?: string,
  ): Promise<ForgeAuthLoginStartPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"forge.auth.login.start.response">({
      requestId,
      message: {
        type: "forge.auth.login.start.request",
        forge: input.forge,
        cwd: input.cwd,
        host: input.host,
      },
      timeout: 180_000,
    });
  }

  async finishForgeLogin(flowId: string, requestId?: string): Promise<ForgeAuthLoginFinishPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"forge.auth.login.finish.response">({
      requestId,
      message: { type: "forge.auth.login.finish.request", flowId },
      timeout: 17 * 60_000,
    });
  }

  async cancelForgeLogin(flowId: string, requestId?: string): Promise<ForgeAuthLoginCancelPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"forge.auth.login.cancel.response">({
      requestId,
      message: { type: "forge.auth.login.cancel.request", flowId },
    });
  }

  async logoutForge(
    input: { forge: string; cwd?: string; host?: string },
    requestId?: string,
  ): Promise<ForgeAuthLogoutPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"forge.auth.logout.response">({
      requestId,
      message: {
        type: "forge.auth.logout.request",
        forge: input.forge,
        cwd: input.cwd,
        host: input.host,
      },
    });
  }

  async cloneGithubProject(
    input: { repo: string; targetDirectory: string; cloneProtocol?: ProjectGithubCloneProtocol },
    requestId?: string,
  ): Promise<ProjectGithubClonePayload> {
    const message = {
      type: "project.github.clone.request",
      repo: input.repo,
      targetDirectory: input.targetDirectory,
      ...(input.cloneProtocol ? { cloneProtocol: input.cloneProtocol } : {}),
    } as const;
    return this.sendNamespacedCorrelatedSessionRequest<"project.github.clone.response">({
      requestId,
      message,
      timeout: PROJECT_GITHUB_CLONE_TIMEOUT_MS,
    });
  }

  async startWorkspaceScript(
    workspaceId: string,
    scriptName: string,
    requestId?: string,
  ): Promise<
    Extract<SessionOutboundMessage, { type: "start_workspace_script_response" }>["payload"]
  > {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "start_workspace_script_request",
        workspaceId,
        scriptName,
      },
      responseType: "start_workspace_script_response",
    });
  }

  async listWorkspaceScripts(
    workspaceId: string,
    requestId?: string,
  ): Promise<
    Extract<SessionOutboundMessage, { type: "workspace.script.list.response" }>["payload"]
  > {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "workspace.script.list.request", workspaceId },
      responseType: "workspace.script.list.response",
    });
  }

  async startWorkspaceScriptWithStatus(
    workspaceId: string,
    scriptName: string,
    requestId?: string,
  ): Promise<
    Extract<SessionOutboundMessage, { type: "workspace.script.start.response" }>["payload"]
  > {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "workspace.script.start.request", workspaceId, scriptName },
      responseType: "workspace.script.start.response",
    });
  }

  async stopWorkspaceScript(
    workspaceId: string,
    scriptName: string,
    requestId?: string,
  ): Promise<
    Extract<SessionOutboundMessage, { type: "workspace.script.stop.response" }>["payload"]
  > {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "workspace.script.stop.request", workspaceId, scriptName },
      responseType: "workspace.script.stop.response",
    });
  }

  async listQuickActions(
    input: { projectId: string },
    requestId?: string,
  ): Promise<QuickActionListResult> {
    const { result } = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "quick_action.list.request", projectId: input.projectId },
      responseType: "quick_action.list.response",
    });
    return result;
  }

  async readQuickAction(
    input: { projectId: string; id: string },
    requestId?: string,
  ): Promise<QuickActionReadResult> {
    const { result } = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "quick_action.read.request", projectId: input.projectId, id: input.id },
      responseType: "quick_action.read.response",
    });
    return result;
  }

  async saveQuickAction(
    input: {
      projectId: string;
      id: string;
      expectedRevision: string | null;
    } & ({ definition: QuickActionDefinition } | { yaml: string }),
    requestId?: string,
  ): Promise<ActionFile> {
    const { result } = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "quick_action.save.request",
        projectId: input.projectId,
        id: input.id,
        expectedRevision: input.expectedRevision,
        ...("definition" in input ? { definition: input.definition } : { yaml: input.yaml }),
      },
      responseType: "quick_action.save.response",
    });
    return result;
  }

  async deleteQuickAction(
    input: { projectId: string; id: string; expectedRevision: string },
    requestId?: string,
  ): Promise<QuickActionDeleteResult> {
    const { result } = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "quick_action.delete.request",
        projectId: input.projectId,
        id: input.id,
        expectedRevision: input.expectedRevision,
      },
      responseType: "quick_action.delete.response",
    });
    return result;
  }

  async startQuickAction(input: QuickActionStartInput, requestId?: string): Promise<RunSummary> {
    const { result } = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "quick_action.start.request",
        workspaceId: input.workspaceId,
        projectId: input.projectId,
        id: input.id,
        expectedRevision: input.expectedRevision,
        selection: input.selection,
      },
      responseType: "quick_action.start.response",
    });
    return result;
  }

  async stopQuickAction(
    input: { workspaceId: string; runId: string },
    requestId?: string,
  ): Promise<RunSummary> {
    const { result } = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "quick_action.stop.request",
        workspaceId: input.workspaceId,
        runId: input.runId,
      },
      responseType: "quick_action.stop.response",
    });
    return result;
  }

  async listQuickActionRuns(
    input: { workspaceId: string; before?: string },
    requestId?: string,
  ): Promise<RunPage> {
    const { result } = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "quick_action.runs.request",
        workspaceId: input.workspaceId,
        ...(input.before !== undefined ? { before: input.before } : {}),
      },
      responseType: "quick_action.runs.response",
    });
    return result;
  }

  async inspectQuickActionRun(
    input: { workspaceId: string; runId: string; afterSeq?: number },
    requestId?: string,
  ): Promise<RunDetail> {
    const { result } = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "quick_action.inspect.request",
        workspaceId: input.workspaceId,
        runId: input.runId,
        ...(input.afterSeq !== undefined ? { afterSeq: input.afterSeq } : {}),
      },
      responseType: "quick_action.inspect.response",
    });
    return result;
  }

  async archiveWorkspace(
    workspaceId: string,
    options?: { onlyIfEmpty?: boolean; hideEmptyWorktree?: boolean },
    requestId?: string,
  ): Promise<ArchiveWorkspacePayload> {
    if (
      options?.hideEmptyWorktree &&
      this.lastServerInfoMessage?.features?.workspaceHideEmptyWorktree !== true
    ) {
      throw new Error("Update the host to hide an empty worktree without removing it from disk.");
    }
    if (
      options?.onlyIfEmpty &&
      this.lastServerInfoMessage?.features?.workspaceArchiveIfEmpty !== true
    ) {
      throw new Error("Update the host to safely archive an unused workspace.");
    }
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "archive_workspace_request",
        workspaceId,
        ...(options?.hideEmptyWorktree
          ? { onlyIfEmpty: true, hideEmptyWorktree: true }
          : options?.onlyIfEmpty !== undefined
            ? { onlyIfEmpty: options.onlyIfEmpty }
            : {}),
      },
      responseType: "archive_workspace_response",
    });
  }

  async deleteWorkspace(workspaceId: string, requestId?: string): Promise<DeleteWorkspacePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "delete_workspace_request",
        workspaceId,
      },
      responseType: "delete_workspace_response",
    });
  }

  async fetchWorkspaceSetupStatus(
    workspaceId: string,
    requestId?: string,
  ): Promise<WorkspaceSetupStatusPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace_setup_status_request",
        workspaceId,
      },
      responseType: "workspace_setup_status_response",
    });
  }

  async fetchAgent(options: FetchAgentOptions): Promise<FetchAgentResult | null>;
  async fetchAgent(agentId: string, requestId?: string): Promise<FetchAgentResult | null>;
  async fetchAgent(
    agentId: string,
    options?: LegacyFetchAgentOptions,
  ): Promise<FetchAgentResult | null>;
  async fetchAgent(
    input: FetchAgentOptions | string,
    legacyOptions?: LegacyFetchAgentOptions | string,
  ): Promise<FetchAgentResult | null> {
    const options = normalizeFetchAgentOptions(input, legacyOptions);
    const resolvedRequestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "fetch_agent_request",
      requestId: resolvedRequestId,
      agentId: options.agentId,
    });
    const payload = await this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "fetch_agent_response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    if (!payload.agent) {
      return null;
    }
    return { agent: payload.agent, project: payload.project ?? null };
  }

  private resubscribeCheckoutDiffSubscriptions(): void {
    if (this.checkoutDiffSubscriptions.size === 0) {
      return;
    }
    for (const [subscriptionId, subscription] of this.checkoutDiffSubscriptions) {
      const message = SessionInboundMessageSchema.parse({
        type: "subscribe_checkout_diff_request",
        subscriptionId,
        cwd: subscription.cwd,
        compare: subscription.compare,
        requestId: this.createRequestId(),
      });
      this.sendSessionMessage(message);
    }
  }

  private resubscribeTerminalDirectorySubscriptions(): void {
    if (this.terminalDirectorySubscriptions.size === 0) {
      return;
    }
    for (const subscription of this.terminalDirectorySubscriptions.values()) {
      this.sendSessionMessage({
        type: "subscribe_terminals_request",
        cwd: subscription.cwd,
        ...(subscription.workspaceId !== undefined
          ? { workspaceId: subscription.workspaceId }
          : {}),
      });
    }
  }

  private resubscribeFileSubscriptions(): void {
    for (const [subscriptionId, subscription] of this.fileSubscriptions) {
      void this.sendCorrelatedSessionRequest({
        message: {
          type: "fs.file.subscribe.request",
          cwd: subscription.cwd,
          path: subscription.path,
          subscriptionId,
        },
        responseType: "fs.file.subscribe.response",
      })
        .then((payload) => subscription.onUpdate(payload.initial))
        .catch(() => undefined);
    }
  }

  // ============================================================================
  // Agent Lifecycle
  // ============================================================================

  async createAgent(options: CreateAgentRequestOptions): Promise<AgentSnapshotPayload> {
    const requestId = this.createRequestId(options.requestId);
    const config = resolveAgentConfig(options);

    const message = SessionInboundMessageSchema.parse({
      type: "create_agent_request",
      requestId,
      config,
      ...(options.env ? { env: options.env } : {}),
      ...(options.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
      ...(options.callerAgentId !== undefined ? { callerAgentId: options.callerAgentId } : {}),
      ...(options.initialPrompt ? { initialPrompt: options.initialPrompt } : {}),
      ...(options.locale ? { locale: options.locale } : {}),
      ...(options.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
      ...(options.outputSchema ? { outputSchema: options.outputSchema } : {}),
      ...(options.images && options.images.length > 0 ? { images: options.images } : {}),
      ...(options.attachments && options.attachments.length > 0
        ? { attachments: options.attachments }
        : {}),
      ...(options.git ? { git: options.git } : {}),
      ...(options.worktree ? { worktree: options.worktree } : {}),
      ...(options.autoArchive !== undefined ? { autoArchive: options.autoArchive } : {}),
      ...(options.unattended !== undefined ? { unattended: options.unattended } : {}),
      ...(options.background !== undefined ? { background: options.background } : {}),
      ...(options.notifyOnFinish !== undefined ? { notifyOnFinish: options.notifyOnFinish } : {}),
      ...(options.worktreeName ? { worktreeName: options.worktreeName } : {}),
      ...(options.labels && Object.keys(options.labels).length > 0
        ? { labels: options.labels }
        : {}),
    });

    const status = await this.sendRequest({
      requestId,
      message,
      onDispatched: options.onDispatched,
      // OMP conversation startup may make one bounded 30-second retry.
      timeout: 75_000,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "status") {
          return null;
        }
        const created = AgentCreatedStatusPayloadSchema.safeParse(msg.payload);
        if (created.success && created.data.requestId === requestId) {
          return created.data;
        }
        const failed = AgentCreateFailedStatusPayloadSchema.safeParse(msg.payload);
        if (failed.success && failed.data.requestId === requestId) {
          return failed.data;
        }
        return null;
      },
    });
    if (status.status === "agent_create_failed") {
      throw new Error(status.error);
    }

    return status.agent;
  }

  async deleteAgent(agentId: string): Promise<void> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "delete_agent_request",
      agentId,
      requestId,
    });
    await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent_deleted") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  async archiveAgent(agentId: string): Promise<{ archivedAt: string }> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "archive_agent_request",
      agentId,
      requestId,
    });
    const result = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent_archived") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    return { archivedAt: result.archivedAt };
  }

  async detachAgent(agentId: string): Promise<void> {
    const payload = await this.sendNamespacedCorrelatedSessionRequest<"agent.detach.response">({
      message: {
        type: "agent.detach.request",
        agentId,
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "detachAgent rejected");
    }
  }

  async unarchiveAgent(agentId: string): Promise<void> {
    const payload = await this.sendNamespacedCorrelatedSessionRequest<"agent.unarchive.response">({
      message: {
        type: "agent.unarchive.request",
        agentId,
      },
      timeout: WORKSPACE_RECOVERY_TIMEOUT_MS,
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "unarchiveAgent rejected");
    }
  }

  async updateAgent(
    agentId: string,
    updates: { name?: string; labels?: Record<string, string> },
  ): Promise<void> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "update_agent_request",
      agentId,
      ...(updates.name !== undefined ? { name: updates.name } : {}),
      ...(updates.labels && Object.keys(updates.labels).length > 0
        ? { labels: updates.labels }
        : {}),
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "update_agent_response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "updateAgent rejected");
    }
  }

  async renameProject(
    projectId: string,
    customName: string | null,
    requestId?: string,
  ): Promise<{ customName: string | null }> {
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "project.rename.request",
        projectId,
        customName,
      },
      responseType: "project.rename.response",
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "renameProject rejected");
    }
    return { customName: payload.customName };
  }

  async setProjectIcon(
    projectId: string,
    source: ProjectIconSource,
    requestId?: string,
  ): Promise<void> {
    const payload = await this.sendNamespacedCorrelatedSessionRequest<"project.icon.set.response">({
      requestId,
      message: { type: "project.icon.set.request", projectId, source },
    });
    if (!payload.accepted) throw new Error(payload.error ?? "setProjectIcon rejected");
  }

  async removeProject(
    projectId: string,
    requestId?: string,
  ): Promise<{ removedWorkspaceIds: string[] }> {
    const payload = await this.sendNamespacedCorrelatedSessionRequest<"project.remove.response">({
      requestId,
      message: {
        type: "project.remove.request",
        projectId,
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "removeProject rejected");
    }
    return { removedWorkspaceIds: payload.removedWorkspaceIds };
  }

  async setWorkspaceTitle(
    workspaceId: string,
    title: string | null,
    requestId?: string,
  ): Promise<{ title: string | null }> {
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace.title.set.request",
        workspaceId,
        title,
      },
      responseType: "workspace.title.set.response",
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "setWorkspaceTitle rejected");
    }
    return { title: payload.title };
  }

  async setWorkspacePinned(
    workspaceId: string,
    pinned: boolean,
    requestId?: string,
  ): Promise<{ pinnedAt: string | null }> {
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace.pin.set.request",
        workspaceId,
        pinned,
      },
      responseType: "workspace.pin.set.response",
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "setWorkspacePinned rejected");
    }
    return { pinnedAt: payload.pinnedAt };
  }

  async inspectWorkspaceRecovery(
    workspaceId: string,
    requestId?: string,
  ): Promise<WorkspaceRecoveryState> {
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"workspace.recovery.inspect.response">({
        requestId,
        message: {
          type: "workspace.recovery.inspect.request",
          workspaceId,
        },
      });
    return payload.state;
  }

  async restoreWorkspace(workspaceId: string, requestId?: string): Promise<void> {
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"workspace.recovery.restore.response">({
        requestId,
        message: {
          type: "workspace.recovery.restore.request",
          workspaceId,
        },
        timeout: WORKSPACE_RECOVERY_TIMEOUT_MS,
      });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "Workspace recovery was rejected by the host");
    }
  }

  async resumeAgent(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
  ): Promise<AgentSnapshotPayload> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "resume_agent_request",
      requestId,
      handle,
      ...(overrides ? { overrides } : {}),
    });

    const status = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "status") {
          return null;
        }
        const resumed = AgentResumedStatusPayloadSchema.safeParse(msg.payload);
        if (resumed.success && resumed.data.requestId === requestId) {
          return resumed.data;
        }
        return null;
      },
    });

    return status.agent;
  }

  async importAgent(input: ImportAgentInput): Promise<AgentSnapshotPayload> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "import_agent_request",
      requestId,
      ...("providerId" in input
        ? { providerId: input.providerId, providerHandleId: input.providerHandleId }
        : { provider: input.provider, sessionId: input.sessionId }),
      ...(input.cwd ? { cwd: input.cwd } : {}),
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.labels && Object.keys(input.labels).length > 0 ? { labels: input.labels } : {}),
    });

    const status = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "status") {
          return null;
        }
        const resumed = AgentResumedStatusPayloadSchema.safeParse(msg.payload);
        if (resumed.success && resumed.data.requestId === requestId) {
          return resumed.data;
        }

        const failed = AgentCreateFailedStatusPayloadSchema.safeParse(msg.payload);
        if (failed.success && failed.data.requestId === requestId) {
          return failed.data;
        }

        return null;
      },
    });

    if (status.status === "agent_create_failed") {
      throw new Error(status.error);
    }

    return status.agent;
  }

  async refreshAgent(agentId: string, requestId?: string): Promise<AgentRefreshedStatusPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "refresh_agent_request",
      agentId,
      requestId: resolvedRequestId,
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "status") {
          return null;
        }
        const refreshed = AgentRefreshedStatusPayloadSchema.safeParse(msg.payload);
        if (refreshed.success && refreshed.data.requestId === resolvedRequestId) {
          return refreshed.data;
        }
        return null;
      },
    });
  }

  async getAgentPromptContext(agentId: string): Promise<AgentPromptContextPayload> {
    const requestId = this.createRequestId();
    return this.sendRequest({
      requestId,
      message: SessionInboundMessageSchema.parse({
        type: "agent_prompt_context_request",
        requestId,
        agentId,
      }),
      options: { skipQueue: true },
      select: (msg) =>
        msg.type === "agent_prompt_context_response" && msg.payload.requestId === requestId
          ? msg.payload
          : null,
    });
  }

  async getAgentRuntimeResources(agentId: string): Promise<AgentRuntimeResourcesPayload> {
    const requestId = this.createRequestId();
    const payload = await this.sendRequest({
      requestId,
      message: SessionInboundMessageSchema.parse({
        type: "agent_runtime_resources_request",
        requestId,
        agentId,
      }),
      options: { skipQueue: true },
      select: (msg) =>
        msg.type === "agent_runtime_resources_response" && msg.payload.requestId === requestId
          ? msg.payload
          : null,
    });
    if (payload.error) throw new Error(payload.error);
    return payload;
  }

  async releaseAgentRuntimeResource(
    agentId: string,
    resourceId: string,
  ): Promise<AgentRuntimeResourceReleasePayload> {
    const requestId = this.createRequestId();
    const payload = await this.sendRequest({
      requestId,
      message: SessionInboundMessageSchema.parse({
        type: "agent_runtime_resource_release_request",
        requestId,
        agentId,
        resourceId,
      }),
      options: { skipQueue: true },
      select: (msg) =>
        msg.type === "agent_runtime_resource_release_response" &&
        msg.payload.requestId === requestId
          ? msg.payload
          : null,
    });
    if (payload.error) throw new Error(payload.error);
    return payload;
  }

  async prepareAgentRuntime(agentId: string): Promise<void> {
    const requestId = this.createRequestId();
    const payload = await this.sendRequest({
      requestId,
      message: SessionInboundMessageSchema.parse({
        type: "prepare_agent_runtime_request",
        requestId,
        agentId,
      }),
      options: { skipQueue: true },
      select: (msg) =>
        msg.type === "prepare_agent_runtime_response" && msg.payload.requestId === requestId
          ? msg.payload
          : null,
    });
    if (payload.error) throw new Error(payload.error);
  }

  async unloadAgentRuntime(agentId: string): Promise<UnloadAgentRuntimePayload> {
    const requestId = this.createRequestId();
    const payload = await this.sendRequest({
      requestId,
      message: SessionInboundMessageSchema.parse({
        type: "unload_agent_runtime_request",
        requestId,
        agentId,
      }),
      options: { skipQueue: true },
      select: (msg) =>
        msg.type === "unload_agent_runtime_response" && msg.payload.requestId === requestId
          ? msg.payload
          : null,
    });
    if (payload.error) throw new Error(payload.error);
    return payload;
  }

  async fetchAgentTimeline(
    agentId: string,
    options: FetchAgentTimelineOptions = {},
  ): Promise<FetchAgentTimelinePayload> {
    const resolvedRequestId = this.createRequestId(options.requestId);
    const unsubscribe = options.onInitializationProgress
      ? this.on("status", (status) => {
          const progress = AgentInitializationProgressStatusPayloadSchema.safeParse(status.payload);
          if (
            progress.success &&
            progress.data.agentId === agentId &&
            progress.data.requestId === resolvedRequestId
          ) {
            options.onInitializationProgress?.(progress.data);
          }
        })
      : undefined;
    try {
      const message = SessionInboundMessageSchema.parse({
        type: "fetch_agent_timeline_request",
        agentId,
        requestId: resolvedRequestId,
        ...(options.direction ? { direction: options.direction } : {}),
        ...(options.cursor ? { cursor: options.cursor } : {}),
        ...(typeof options.limit === "number" ? { limit: options.limit } : {}),
        ...(options.projection ? { projection: options.projection } : {}),
        ...(options.mergeWindow === true ? { mergeWindow: true } : {}),
      });
      const payload = await this.sendRequest({
        requestId: resolvedRequestId,
        message,
        timeout: options.timeout,
        options: { skipQueue: true },
        select: (msg) => {
          if (msg.type !== "fetch_agent_timeline_response") {
            return null;
          }
          if (msg.payload.requestId !== resolvedRequestId) {
            return null;
          }
          return msg.payload;
        },
      });

      if (payload.error) {
        throw new Error(payload.error);
      }

      return payload;
    } finally {
      unsubscribe?.();
      options.onInitializationProgress?.({
        status: "agent_initialization_progress",
        agentId,
        requestId: resolvedRequestId,
        phase: null,
      });
    }
  }

  async listAgentTimelinePrompts(
    agentId: string,
    options: { requestId?: string; timeout?: number } = {},
  ): Promise<AgentTimelinePromptIndexPayload> {
    const requestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.timeline.list_prompts.request",
      agentId,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (response) =>
        response.type === "agent.timeline.list_prompts.response" &&
        response.payload.requestId === requestId
          ? response.payload
          : null,
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    return payload;
  }

  async listBackgroundProcesses(agentId: string) {
    const requestId = this.createRequestId();
    return this.sendRequest({
      requestId,
      message: SessionInboundMessageSchema.parse({
        type: "agent.background_processes.list.request",
        agentId,
        requestId,
      }),
      options: { skipQueue: true },
      select: (response) =>
        response.type === "agent.background_processes.list.response" &&
        response.payload.requestId === requestId
          ? response.payload
          : null,
    });
  }

  async getBackgroundProcessOutput(agentId: string, processId: string, cursor?: number) {
    const requestId = this.createRequestId();
    return this.sendRequest({
      requestId,
      message: SessionInboundMessageSchema.parse({
        type: "agent.background_processes.output.request",
        agentId,
        processId,
        cursor,
        requestId,
      }),
      options: { skipQueue: true },
      select: (response) =>
        response.type === "agent.background_processes.output.response" &&
        response.payload.requestId === requestId
          ? response.payload
          : null,
    });
  }
  async stopBackgroundProcess(agentId: string, processId: string) {
    const requestId = this.createRequestId();
    return this.sendRequest({
      requestId,
      message: SessionInboundMessageSchema.parse({
        type: "agent.background_processes.stop.request",
        agentId,
        processId,
        requestId,
      }),
      options: { skipQueue: true },
      select: (response) =>
        response.type === "agent.background_processes.stop.response" &&
        response.payload.requestId === requestId
          ? response.payload
          : null,
    });
  }

  async acquireProviderSubagentSubscription(
    parentAgentId: string,
    subagentId?: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<() => void> {
    const { signal } = options;
    if (signal?.aborted)
      throw signal.reason ?? new DOMException("Subscription canceled", "AbortError");
    this.providerSubagentParentLeases.set(
      parentAgentId,
      (this.providerSubagentParentLeases.get(parentAgentId) ?? 0) + 1,
    );
    if (subagentId !== undefined) {
      let children = this.providerSubagentTimelineLeases.get(parentAgentId);
      if (!children) {
        children = new Map();
        this.providerSubagentTimelineLeases.set(parentAgentId, children);
      }
      children.set(subagentId, (children.get(subagentId) ?? 0) + 1);
    }
    let active = true;
    const release = () => {
      if (!active) return;
      active = false;
      signal?.removeEventListener("abort", onAbort);
      const parents = this.providerSubagentParentLeases;
      const count = parents.get(parentAgentId) ?? 0;
      if (count <= 1) parents.delete(parentAgentId);
      else parents.set(parentAgentId, count - 1);
      if (subagentId !== undefined) {
        const children = this.providerSubagentTimelineLeases.get(parentAgentId);
        const childCount = children?.get(subagentId) ?? 0;
        if (childCount <= 1) children?.delete(subagentId);
        else children?.set(subagentId, childCount - 1);
        if (children?.size === 0) this.providerSubagentTimelineLeases.delete(parentAgentId);
      }
      this.providerSubagentSubscriptionWake?.();
      void this.syncProviderSubagentSubscriptions().catch((error: unknown) => {
        this.logger.warn({ err: error }, "Provider subagent unsubscribe failed");
      });
    };
    let rejectAborted: ((reason?: unknown) => void) | undefined;
    const aborted = signal
      ? new Promise<never>((_resolve, reject) => {
          rejectAborted = reject;
        })
      : undefined;
    const onAbort = () => {
      release();
      rejectAborted?.(signal?.reason ?? new DOMException("Subscription canceled", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    this.providerSubagentSubscriptionWake?.();
    try {
      const synchronized = this.syncProviderSubagentSubscriptions();
      await (aborted ? Promise.race([synchronized, aborted]) : synchronized);
      return release;
    } catch (error) {
      release();
      throw error;
    }
  }

  getProviderSubagentSubscriptions(): ProviderSubagentSubscriptions {
    const parentAgentIds = [...this.providerSubagentParentLeases.keys()].sort();
    const timelines: ProviderSubagentSubscriptions["timelines"] = [];
    for (const parentAgentId of [...this.providerSubagentTimelineLeases.keys()].sort()) {
      for (const subagentId of [
        ...this.providerSubagentTimelineLeases.get(parentAgentId)!.keys(),
      ].sort()) {
        timelines.push({ parentAgentId, subagentId });
      }
    }
    return { parentAgentIds, timelines };
  }

  syncProviderSubagentSubscriptions(): Promise<void> {
    if (this.providerSubagentSubscriptionUpdates) return this.providerSubagentSubscriptionUpdates;
    const update = Promise.resolve()
      .then(async () => {
        // Read desired leases again after each ACK: changes made during the request
        // belong to this same flight, including the final release of a hidden view.
        while (true) {
          const subscriptions = this.getProviderSubagentSubscriptions();
          if (this.connectionState.status === "disposed")
            throw new Error("Daemon client is disposed");
          if (this.connectionState.status !== "connected") {
            if (subscriptions.parentAgentIds.length === 0 && subscriptions.timelines.length === 0)
              return;
            if (
              this.config.reconnect?.enabled === false &&
              this.connectionState.status !== "connecting"
            )
              throw new Error(`Transport not connected (status: ${this.connectionState.status})`);
            await new Promise<void>((resolve, reject) => {
              const wake = () => {
                this.connectionListeners.delete(onConnection);
                this.providerSubagentSubscriptionWake = null;
                resolve();
              };
              const onConnection = (connection: ConnectionState) => {
                if (connection.status === "disposed") {
                  this.connectionListeners.delete(onConnection);
                  this.providerSubagentSubscriptionWake = null;
                  reject(new Error("Daemon client is disposed"));
                } else if (
                  connection.status === "connected" ||
                  (connection.status === "disconnected" && this.config.reconnect?.enabled === false)
                ) {
                  wake();
                }
              };
              this.providerSubagentSubscriptionWake = wake;
              this.connectionListeners.add(onConnection);
            });
            continue;
          }
          const signature = JSON.stringify(subscriptions);
          const epoch = this.transportValidationEpoch;
          const acknowledged = this.acknowledgedProviderSubagentSubscriptions;
          if (acknowledged?.epoch === epoch && acknowledged.signature === signature) return;
          const requestId = this.createRequestId();
          try {
            await this.sendRequest({
              requestId,
              message: SessionInboundMessageSchema.parse({
                type: "agent.provider_subagents.set_subscription.request",
                ...subscriptions,
                requestId,
              }),
              options: { skipQueue: true },
              select: (response) =>
                response.type === "agent.provider_subagents.set_subscription.response" &&
                response.payload.requestId === requestId
                  ? response.payload
                  : null,
            });
          } catch (error) {
            if (epoch !== this.transportValidationEpoch || !this.isConnected) continue;
            throw error;
          }
          if (epoch === this.transportValidationEpoch) {
            this.acknowledgedProviderSubagentSubscriptions = { epoch, signature };
          }
        }
      })
      .finally(() => {
        this.providerSubagentSubscriptionUpdates = null;
      });
    this.providerSubagentSubscriptionUpdates = update;
    return update;
  }

  async listProviderSubagents(
    parentAgentId: string,
    options: { requestId?: string; timeout?: number } = {},
  ): Promise<ProviderSubagentListPayload> {
    const requestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.provider_subagents.list.request",
      parentAgentId,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (response) =>
        response.type === "agent.provider_subagents.list.response" &&
        response.payload.requestId === requestId
          ? response.payload
          : null,
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    return payload;
  }

  async fetchProviderSubagentTimeline(
    parentAgentId: string,
    subagentId: string,
    options: FetchProviderSubagentTimelineOptions = {},
  ): Promise<ProviderSubagentTimelinePayload> {
    const requestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.provider_subagents.timeline.get.request",
      parentAgentId,
      subagentId,
      requestId,
      ...(options.direction ? { direction: options.direction } : {}),
      ...(options.cursor ? { cursor: options.cursor } : {}),
      ...(typeof options.limit === "number" ? { limit: options.limit } : {}),
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (response) =>
        response.type === "agent.provider_subagents.timeline.get.response" &&
        response.payload.requestId === requestId
          ? response.payload
          : null,
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    return payload;
  }

  async setAgentTimelineSubscription(agentIds: string[]): Promise<void> {
    this.baseTimelineSubscriptions = agentIds;
    return this.updateTimelineSubscriptions();
  }

  async acquireAgentTimelineSubscription(agentId: string): Promise<() => void> {
    this.leasedTimelineSubscriptions.set(
      agentId,
      (this.leasedTimelineSubscriptions.get(agentId) ?? 0) + 1,
    );
    const release = () => {
      const count = this.leasedTimelineSubscriptions.get(agentId) ?? 0;
      if (count <= 1) this.leasedTimelineSubscriptions.delete(agentId);
      else this.leasedTimelineSubscriptions.set(agentId, count - 1);
      void this.updateTimelineSubscriptions().catch((error) =>
        this.config.logger?.warn({ err: error }, "Timeline unsubscribe failed"),
      );
    };
    try {
      await this.updateTimelineSubscriptions();
    } catch (error) {
      release();
      throw error;
    }
    let active = true;
    return () => {
      if (active) {
        active = false;
        release();
      }
    };
  }

  private updateTimelineSubscriptions(): Promise<void> {
    const result = this.timelineSubscriptionUpdates.then(() => this.sendTimelineSubscriptions());
    this.timelineSubscriptionUpdates = result.catch(() => undefined);
    return result;
  }

  private async sendTimelineSubscriptions(): Promise<void> {
    const agentIds = [
      ...this.baseTimelineSubscriptions,
      ...this.leasedTimelineSubscriptions.keys(),
    ];
    // COMPAT(selectiveAgentTimeline): added in v0.1.106. Old daemons keep their
    // legacy global stream and do not understand this RPC. Remove after
    // 2027-01-12 once the supported daemon floor is >= v0.1.106.
    if (
      !this.lastServerInfoMessage?.features?.selectiveAgentTimeline &&
      !this.lastServerInfoMessage?.features?.agentBtw
    ) {
      return;
    }

    const requestId = this.createRequestId();
    const normalizedAgentIds = [...new Set(agentIds)].sort();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.timeline.set_subscription.request",
      agentIds: normalizedAgentIds,
      requestId,
    });

    await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (response) => {
        if (response.type !== "agent.timeline.set_subscription.response") {
          return null;
        }
        return response.payload.requestId === requestId ? response.payload : null;
      },
    });
  }

  async buildAgentForkContext(
    agentId: string,
    options: AgentForkContextOptions = {},
  ): Promise<AgentForkContextPayload> {
    const resolvedRequestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.fork_context.request",
      agentId,
      requestId: resolvedRequestId,
      ...(options.boundaryCursor ? { boundaryCursor: options.boundaryCursor } : {}),
      ...(options.boundaryMessageId ? { boundaryMessageId: options.boundaryMessageId } : {}),
    });

    const payload = await this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: 15000,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.fork_context.response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });

    if (payload.error) {
      throw new Error(payload.error);
    }

    return payload;
  }

  // ============================================================================
  // Agent Interaction
  // ============================================================================

  async getAgentConfiguration(agentId: string): Promise<AgentSessionConfig> {
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedRequest({
      requestId,
      message: SessionInboundMessageSchema.parse({
        type: "agent.configuration.request",
        requestId,
        agentId,
      }),
      responseType: "agent.configuration.response",
    });
    return payload.config;
  }

  async resolveProviderCreateConfig(config: ResolveProviderCreateConfigRequest["config"]) {
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedRequest({
      requestId,
      message: SessionInboundMessageSchema.parse({
        type: "provider.resolve_create_config.request",
        requestId,
        config,
      }),
      responseType: "provider.resolve_create_config.response",
    });
    return payload.config;
  }

  async generateImage(
    input: ImageGenerationInput,
    options?: { signal?: AbortSignal },
  ): Promise<GeneratedImage> {
    const signal = options?.signal;
    signal?.throwIfAborted();
    const transport = this.transport;
    // A paid operation must not queue for a later connection.
    if (!transport || this.connectionState.status !== "connected") {
      throw new Error("Image generation requires a connected host");
    }

    const requestId = this.createRequestId();
    const message = { type: "images.generate.request", requestId, input } as const;
    let payload: CorrelatedResponsePayload<"images.generate.response">;
    try {
      payload = await this.sendCorrelatedRequest({
        requestId,
        message,
        responseType: "images.generate.response",
        timeout: IMAGE_GENERATION_TIMEOUT_MS + 5_000,
        signal,
        options: { skipQueue: true },
      });
    } catch (error) {
      if (
        signal?.aborted &&
        this.transport === transport &&
        this.connectionState.status === "connected"
      ) {
        try {
          this.sendSessionMessage({ type: "images.generate.cancel", requestId });
        } catch {
          // A disconnected socket also cancels its host requests.
        }
      }
      throw error;
    }
    signal?.throwIfAborted();
    if (!payload.ok) {
      throw new DaemonRpcError({ requestId, requestType: message.type, error: payload.error });
    }
    return payload.image;
  }

  async runAgent(
    agentId: string,
    text: string,
    options: Omit<SendMessageOptions, "workflowLocale"> & {
      timeoutMs?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<WaitForFinishResult> {
    const { signal, timeoutMs = 60000, ...sendOptions } = options;
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "run_agent_request",
      requestId,
      agentId,
      text,
      ...sendOptions,
      messageId: sendOptions.messageId ?? crypto.randomUUID(),
      timeoutMs,
    });
    const payload = await this.sendCorrelatedRequest({
      requestId,
      message,
      responseType: "run_agent_response",
      timeout: timeoutMs > 0 ? timeoutMs + 5000 : 0,
      signal,
      options: { skipQueue: true },
    });
    return payload;
  }

  async sendAgentMessage(
    agentId: string,
    text: string,
    options?: SendMessageOptions,
  ): Promise<void> {
    const requestId = this.createRequestId();
    const messageId = options?.messageId ?? crypto.randomUUID();
    const message = SessionInboundMessageSchema.parse({
      type: "send_agent_message_request",
      requestId,
      agentId,
      text,
      ...(messageId ? { messageId } : {}),
      ...(options?.activeTurnBehavior ? { activeTurnBehavior: options.activeTurnBehavior } : {}),
      ...(options?.requireIdle !== undefined ? { requireIdle: options.requireIdle } : {}),
      ...(options?.sourceKind ? { sourceKind: options.sourceKind } : {}),
      ...(options?.images ? { images: options.images } : {}),
      ...(options?.attachments ? { attachments: options.attachments } : {}),
      ...(options?.workflowLocale ? { workflowLocale: options.workflowLocale } : {}),
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      onDispatched: options?.onDispatched,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "send_agent_message_response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.accepted) {
      throw new DaemonRpcError({
        requestId,
        requestType: message.type,
        error: payload.error ?? "sendAgentMessage rejected",
        code: payload.errorCode,
      });
    }
  }

  async sendMessage(agentId: string, text: string, options?: SendMessageOptions): Promise<void> {
    await this.sendAgentMessage(agentId, text, options);
  }

  async rewindAgent(
    agentId: string,
    messageId: string,
    mode: "conversation" | "files" | "both",
  ): Promise<AgentRewindResponseMessage["payload"]> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.rewind.request",
      requestId,
      agentId,
      messageId,
      mode,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.rewind.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.ok) {
      throw new DaemonRpcError({
        requestId,
        requestType: message.type,
        error: payload.error ?? "Agent rewind failed",
        code: payload.errorCode,
      });
    }
    return payload;
  }

  async syncAgentRewindMessage(
    agentId: string,
    messageId: string,
  ): Promise<AgentRewindSyncResponseMessage["payload"]> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.rewind.sync.request",
      requestId,
      agentId,
      messageId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.rewind.sync.response" || msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.ok) {
      throw new DaemonRpcError({
        requestId,
        requestType: message.type,
        error: payload.error ?? "Message synchronization failed",
        code: payload.errorCode,
      });
    }
    return payload;
  }

  async cancelAgent(agentId: string, options?: { force?: boolean }): Promise<void> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "cancel_agent_request",
      agentId,
      ...(options?.force ? { force: true } : {}),
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "cancel_agent_response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (payload.error) {
      throw new DaemonRpcError({
        requestId,
        requestType: message.type,
        error: payload.error,
        code: payload.errorCode,
      });
    }
  }

  async cancelProviderSubagent(parentAgentId: string, subagentId: string): Promise<void> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "cancel_provider_subagent_request",
      parentAgentId,
      subagentId,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) =>
        msg.type === "cancel_provider_subagent_response" && msg.payload.requestId === requestId
          ? msg.payload
          : null,
    });
    if (payload.error) {
      throw new DaemonRpcError({
        requestId,
        requestType: message.type,
        error: payload.error,
        code: payload.errorCode,
      });
    }
  }

  async setAgentMode(agentId: string, modeId: string): Promise<AgentProviderNotice | null> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "set_agent_mode_request",
      agentId,
      modeId,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "set_agent_mode_response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "setAgentMode rejected");
    }
    return payload.notice ?? null;
  }

  async setAgentModel(agentId: string, modelId: string | null): Promise<void> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "set_agent_model_request",
      agentId,
      modelId,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "set_agent_model_response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "setAgentModel rejected");
    }
  }

  async setAgentProxyPolicy(agentId: string, policy: ProxyPolicy | null): Promise<void> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "set_agent_proxy_policy_request",
      agentId,
      policy,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) =>
        msg.type === "set_agent_proxy_policy_response" && msg.payload.requestId === requestId
          ? msg.payload
          : null,
    });
    if (!payload.accepted) throw new Error(payload.error ?? "setAgentProxyPolicy rejected");
  }

  async setAgentFeature(agentId: string, featureId: string, value: unknown): Promise<void> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "set_agent_feature_request",
      agentId,
      featureId,
      value,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "set_agent_feature_response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "setAgentFeature rejected");
    }
  }

  async setAgentGoalObjective(
    agentId: string,
    objective: string,
    limits?: AgentGoalLimits,
  ): Promise<void> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "set_agent_goal_objective_request",
      agentId,
      objective,
      limits,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) =>
        msg.type === "set_agent_goal_objective_response" && msg.payload.requestId === requestId
          ? msg.payload
          : null,
    });
    if (!payload.accepted) throw new Error(payload.error ?? "setAgentGoalObjective rejected");
  }

  async controlAgentGoal(
    agentId: string,
    action: AgentGoalAction,
  ): Promise<AgentGoalSnapshot | null> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "control_agent_goal_request",
      agentId,
      action,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) =>
        msg.type === "control_agent_goal_response" && msg.payload.requestId === requestId
          ? msg.payload
          : null,
    });
    if (!payload.accepted) throw new Error(payload.error ?? "controlAgentGoal rejected");
    if (payload.goal === undefined || (action === "start" && payload.goal?.status !== "active")) {
      throw new Error("The daemon did not confirm the requested goal change");
    }
    return payload.goal;
  }

  async requestAgentTeam(input: TeamRequest): Promise<TeamResult> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.team.request",
      requestId,
      supportsAwaitingUser: true,
      supportsWorkerSpeed: true,
      supportsWorkerProfileName: true,
      input,
    });
    const { result, error } = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) =>
        msg.type === "agent.team.response" && msg.payload.requestId === requestId
          ? msg.payload
          : null,
    });
    if (error !== null || result === null)
      throw new Error(error ?? "The daemon did not confirm the Team request");
    return result;
  }

  async watchAgentTeam(
    leadId: string,
    options?: { includeAssignments?: boolean },
  ): Promise<TeamWatchLease> {
    const connection = this.connectionState;
    if (connection.status !== "connected") {
      throw new Error(`Transport not connected (status: ${connection.status})`);
    }

    let watch = this.teamWatches.get(leadId);
    while (watch?.closing) {
      await watch.closing;
      if (this.connectionState !== connection) throw new Error("Connection lost");
      watch = this.teamWatches.get(leadId);
    }

    const includeAssignments =
      options?.includeAssignments !== false &&
      this.lastServerInfoMessage?.features?.ompTeamTaskAssignments === true;
    const input = { leadId, ...(includeAssignments ? { includeAssignments: true as const } : {}) };
    let initial: Promise<TeamView | null> | undefined;
    if (!watch) {
      // Publish the pending registration before sending so other owners can join it.
      const registration: TeamWatchRegistration = { owners: 0, opening: null, closing: null };
      initial = Promise.resolve().then(async () => {
        if (this.connectionState !== connection) throw new Error("Connection lost");
        const view = await this.requestTeamWatchView({ op: "watch", ...input });
        registration.opening = null;
        return view;
      });
      registration.opening = initial;
      this.teamWatches.set(leadId, registration);
      watch = registration;
    }

    const registration = watch;
    registration.owners++;
    let release: Promise<void> | undefined;
    const unsubscribe = () => (release ??= this.releaseTeamWatch(connection, leadId, registration));
    try {
      let view: TeamView | null;
      if (initial) {
        view = await initial;
      } else {
        if (registration.opening) await registration.opening;
        if (this.connectionState !== connection) throw new Error("Connection lost");
        // An existing watch may have an old snapshot or a different assignment preference.
        view = await this.requestTeamWatchView({ op: "get", ...input });
      }
      if (this.connectionState !== connection) throw new Error("Connection lost");
      return { view, unsubscribe };
    } catch (error) {
      void unsubscribe();
      throw error;
    }
  }

  private async requestTeamWatchView(
    input: Extract<TeamRequest, { op: "get" | "watch" }>,
  ): Promise<TeamView | null> {
    const result = await this.requestAgentTeam(input);
    if (result.kind !== "team" || (result.team && result.team.leadId !== input.leadId)) {
      throw new Error("Team data is unavailable");
    }
    return result.team;
  }

  private releaseTeamWatch(
    connection: ConnectionState,
    leadId: string,
    registration: TeamWatchRegistration,
  ): Promise<void> {
    if (--registration.owners !== 0 || this.connectionState !== connection) {
      return Promise.resolve();
    }
    // Reserve the closing registration before sending; a replacement must wait for unwatch.
    registration.closing = (async () => {
      await Promise.resolve();
      try {
        if (this.connectionState === connection) {
          await this.requestAgentTeam({ op: "unwatch", leadId });
        }
      } catch {
        // The request may already have taken effect; do not prevent later acquisition.
      } finally {
        if (this.connectionState === connection) this.teamWatches.delete(leadId);
      }
    })();
    return registration.closing;
  }

  async setAgentThinkingOption(
    agentId: string,
    thinkingOptionId: string | null,
  ): Promise<AgentProviderNotice | null> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "set_agent_thinking_request",
      agentId,
      thinkingOptionId,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "set_agent_thinking_response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "setAgentThinkingOption rejected");
    }
    return payload.notice ?? null;
  }

  /**
   * Applies a whole agent-config bundle in one request. Use this instead of
   * chaining the single-field setters when the values belong together so client
   * interruption and other mutations cannot interleave between steps. A
   * provider rejection can still leave earlier steps applied.
   * Gated on `server_info.features.agentConfigApply`.
   */
  async applyAgentConfig(
    agentId: string,
    config: AgentConfigApply,
  ): Promise<AgentProviderNotice | null> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.config.apply.request",
      agentId,
      config,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.config.apply.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "applyAgentConfig rejected");
    }
    return payload.notice ?? null;
  }

  async restartServer(reason?: string, requestId?: string): Promise<RestartRequestedStatusPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "restart_server_request",
      ...(reason && reason.trim().length > 0 ? { reason } : {}),
      requestId: resolvedRequestId,
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "status") {
          return null;
        }
        const restarted = RestartRequestedStatusPayloadSchema.safeParse(msg.payload);
        if (!restarted.success) {
          return null;
        }
        if (restarted.data.requestId !== resolvedRequestId) {
          return null;
        }
        return restarted.data;
      },
    });
  }

  async shutdownServer(options?: ShutdownServerOptions): Promise<ShutdownRequestedStatusPayload> {
    const resolvedRequestId = this.createRequestId(options?.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "shutdown_server_request",
      requestId: resolvedRequestId,
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: options?.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "status") {
          return null;
        }
        const shutdown = ShutdownRequestedStatusPayloadSchema.safeParse(msg.payload);
        if (!shutdown.success) {
          return null;
        }
        if (shutdown.data.requestId !== resolvedRequestId) {
          return null;
        }
        return shutdown.data;
      },
    });
  }

  async updateDaemon(requestId?: string): Promise<DaemonUpdateResponse["payload"]> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "daemon.update.request",
      requestId: resolvedRequestId,
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: 300_000, // 5 minutes — npm update can be slow on remote machines
      options: { skipQueue: true },
      select: (msg) => {
        const parsed = DaemonUpdateResponseSchema.safeParse(msg);
        if (!parsed.success) {
          return null;
        }
        if (parsed.data.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return parsed.data.payload;
      },
    });
  }

  // ============================================================================
  // Git Operations
  // ============================================================================

  async getCheckoutStatus(
    cwd: string,
    options?: { requestId?: string },
  ): Promise<CheckoutStatusPayload> {
    const requestId = options?.requestId;

    if (!requestId) {
      const existing = this.checkoutStatusInFlight.get(cwd);
      if (existing) {
        return existing;
      }
    }

    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "checkout_status_request",
      cwd,
      requestId: resolvedRequestId,
    });

    const responsePromise = this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "checkout_status_response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });

    if (!requestId) {
      this.checkoutStatusInFlight.set(cwd, responsePromise);
      void responsePromise
        .finally(() => {
          if (this.checkoutStatusInFlight.get(cwd) === responsePromise) {
            this.checkoutStatusInFlight.delete(cwd);
          }
        })
        .catch(() => undefined);
    }

    return responsePromise;
  }

  private normalizeCheckoutDiffCompare(compare: {
    mode: "uncommitted" | "staged" | "unstaged" | "base";
    baseRef?: string;
    ignoreWhitespace?: boolean;
    detail?: "summary" | "full";
    paths?: string[];
  }): {
    mode: "uncommitted" | "staged" | "unstaged" | "base";
    baseRef?: string;
    ignoreWhitespace?: boolean;
    detail?: "summary" | "full";
    paths?: string[];
  } {
    const baseRef = compare.mode === "base" ? compare.baseRef?.trim() : undefined;
    return {
      mode: compare.mode,
      ...(baseRef ? { baseRef } : {}),
      ...(compare.ignoreWhitespace === true ? { ignoreWhitespace: true } : {}),
      ...(compare.detail !== undefined ? { detail: compare.detail } : {}),
      ...(compare.paths !== undefined ? { paths: [...compare.paths] } : {}),
    };
  }

  async getCheckoutDiff(
    cwd: string,
    compare: {
      mode: "uncommitted" | "staged" | "unstaged" | "base";
      baseRef?: string;
      ignoreWhitespace?: boolean;
      detail?: "summary" | "full";
      paths?: string[];
    },
    requestId?: string,
  ): Promise<CheckoutDiffPayload> {
    const oneShotSubscriptionId = `oneshot-checkout-diff:${crypto.randomUUID()}`;
    try {
      const payload = await this.subscribeCheckoutDiff(cwd, compare, {
        subscriptionId: oneShotSubscriptionId,
        requestId,
      });
      return {
        cwd: payload.cwd,
        files: payload.files,
        error: payload.error,
        diffTooLarge: payload.diffTooLarge,
        staging: payload.staging,
        requestId: payload.requestId,
      };
    } finally {
      try {
        this.unsubscribeCheckoutDiff(oneShotSubscriptionId);
      } catch {
        // Ignore disconnect races during one-shot cleanup.
      }
    }
  }

  async subscribeCheckoutDiff(
    cwd: string,
    compare: {
      mode: "uncommitted" | "staged" | "unstaged" | "base";
      baseRef?: string;
      ignoreWhitespace?: boolean;
      detail?: "summary" | "full";
      paths?: string[];
    },
    options?: { subscriptionId?: string; requestId?: string },
  ): Promise<SubscribeCheckoutDiffPayload> {
    const subscriptionId = options?.subscriptionId ?? crypto.randomUUID();
    const normalizedCompare = this.normalizeCheckoutDiffCompare(compare);
    const previousSubscription = this.checkoutDiffSubscriptions.get(subscriptionId) ?? null;
    this.checkoutDiffSubscriptions.set(subscriptionId, {
      cwd,
      compare: normalizedCompare,
    });

    const resolvedRequestId = this.createRequestId(options?.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "subscribe_checkout_diff_request",
      subscriptionId,
      cwd,
      compare: normalizedCompare,
      requestId: resolvedRequestId,
    });

    try {
      return await this.sendCorrelatedRequest({
        requestId: resolvedRequestId,
        message,
        responseType: "subscribe_checkout_diff_response",
        options: { skipQueue: true },
        selectPayload: (payload) => {
          if (payload.subscriptionId !== subscriptionId) {
            return null;
          }
          return payload;
        },
      });
    } catch (error) {
      if (previousSubscription) {
        this.checkoutDiffSubscriptions.set(subscriptionId, previousSubscription);
      } else {
        this.checkoutDiffSubscriptions.delete(subscriptionId);
      }
      throw error;
    }
  }

  unsubscribeCheckoutDiff(subscriptionId: string): void {
    this.checkoutDiffSubscriptions.delete(subscriptionId);
    this.sendSessionMessage({
      type: "unsubscribe_checkout_diff_request",
      subscriptionId,
    });
  }

  async checkoutCommit(
    cwd: string,
    input: { message?: string },
    requestId?: string,
  ): Promise<CheckoutCommitPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout_commit_request",
        cwd,
        message: input.message,
      },
      responseType: "checkout_commit_response",
    });
  }

  async generateCheckoutCommitMessage(cwd: string, requestId?: string): Promise<string> {
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"checkout.commit_message.generate.response">(
        {
          requestId,
          message: {
            type: "checkout.commit_message.generate.request",
            cwd,
          },
          timeout: 120000,
        },
      );
    if (payload.error) {
      throw new Error(payload.error.message);
    }
    if (!payload.message) {
      throw new Error("Commit message generation returned an empty message");
    }
    return payload.message;
  }

  async checkoutMerge(
    cwd: string,
    input: { baseRef?: string; strategy?: "merge" | "squash"; requireCleanTarget?: boolean },
    requestId?: string,
  ): Promise<CheckoutMergePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout_merge_request",
        cwd,
        baseRef: input.baseRef,
        strategy: input.strategy,
        requireCleanTarget: input.requireCleanTarget,
      },
      responseType: "checkout_merge_response",
    });
  }

  async checkoutMergeFromBase(
    cwd: string,
    input: { baseRef?: string; requireCleanTarget?: boolean },
    requestId?: string,
  ): Promise<CheckoutMergeFromBasePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout_merge_from_base_request",
        cwd,
        baseRef: input.baseRef,
        requireCleanTarget: input.requireCleanTarget,
      },
      responseType: "checkout_merge_from_base_response",
    });
  }

  async checkoutPull(cwd: string, requestId?: string): Promise<CheckoutPullPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout_pull_request",
        cwd,
      },
      responseType: "checkout_pull_response",
    });
  }

  async checkoutPush(cwd: string, requestId?: string): Promise<CheckoutPushPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout_push_request",
        cwd,
      },
      responseType: "checkout_push_response",
    });
  }

  async checkoutRefresh(cwd: string, requestId?: string): Promise<CheckoutRefreshPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.refresh.request",
        cwd,
      },
      responseType: "checkout.refresh.response",
    });
  }

  async checkoutStageChanges(
    cwd: string,
    input: { operation: "stage" | "unstage"; paths: string[] },
    requestId?: string,
  ): Promise<CheckoutStageChangesPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.stage_changes.request",
        cwd,
        operation: input.operation,
        paths: input.paths,
      },
      responseType: "checkout.stage_changes.response",
    });
  }

  async listCheckoutCommits(
    cwd: string,
    requestId?: string,
  ): Promise<{ baseRef: string | null; commits: CheckoutCommit[] }> {
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"checkout.commits.list.response">({
        requestId,
        message: {
          type: "checkout.commits.list.request",
          cwd,
        },
        timeout: 60000,
      });
    if (payload.error) {
      throw new Error(payload.error.message);
    }
    return { baseRef: payload.baseRef, commits: payload.commits };
  }

  async getCommitFileDiff(
    cwd: string,
    sha: string,
    path: string,
    requestId?: string,
  ): Promise<{ file: ParsedDiffFile | null }> {
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"checkout.commits.file_diff.response">({
        requestId,
        message: {
          type: "checkout.commits.file_diff.request",
          cwd,
          sha,
          path,
        },
        timeout: 60000,
      });
    if (payload.error) {
      throw new Error(payload.error.message);
    }
    return { file: payload.file };
  }

  async checkoutPrCreate(
    cwd: string,
    input: { title?: string; body?: string; baseRef?: string },
    requestId?: string,
  ): Promise<CheckoutPrCreatePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout_pr_create_request",
        cwd,
        title: input.title,
        body: input.body,
        baseRef: input.baseRef,
      },
      responseType: "checkout_pr_create_response",
    });
  }

  async checkoutPrMerge(
    cwd: string,
    input: { method: CheckoutPrMergeMethod },
    requestId?: string,
  ): Promise<CheckoutPrMergePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout_pr_merge_request",
        cwd,
        mergeMethod: input.method,
      },
      responseType: "checkout_pr_merge_response",
    });
  }

  async checkoutForgeSetAutoMerge(
    cwd: string,
    input: { enabled: true; method: CheckoutPrMergeMethod } | { enabled: false },
    requestId?: string,
  ): Promise<CheckoutForgeSetAutoMergePayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"checkout.forge.set_auto_merge.response">({
      requestId,
      message: {
        type: "checkout.forge.set_auto_merge.request",
        cwd,
        enabled: input.enabled,
        ...(input.enabled ? { mergeMethod: input.method } : {}),
      },
      timeout: 60000,
    });
  }

  async checkoutGithubSetAutoMerge(
    cwd: string,
    input: { enabled: true; method: CheckoutPrMergeMethod } | { enabled: false },
    requestId?: string,
  ): Promise<CheckoutGithubSetAutoMergePayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"checkout.github.set_auto_merge.response">({
      requestId,
      message: {
        type: "checkout.github.set_auto_merge.request",
        cwd,
        enabled: input.enabled,
        ...(input.enabled ? { mergeMethod: input.method } : {}),
      },
    });
  }

  async checkoutForgeGetCheckDetails(
    input: {
      cwd: string;
      repoOwner?: string;
      repoName?: string;
      checkRunId?: number;
      workflowRunId?: number;
      changeRequestNumber?: number;
    },
    requestId?: string,
  ): Promise<CheckoutForgeGetCheckDetailsPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"checkout.forge.get_check_details.response">(
      {
        requestId,
        message: {
          type: "checkout.forge.get_check_details.request",
          cwd: input.cwd,
          repoOwner: input.repoOwner,
          repoName: input.repoName,
          checkRunId: input.checkRunId,
          workflowRunId: input.workflowRunId,
          changeRequestNumber: input.changeRequestNumber,
        },
        timeout: 60000,
      },
    );
  }

  async checkoutGithubGetCheckDetails(
    input: {
      cwd: string;
      repoOwner?: string;
      repoName?: string;
      checkRunId?: number;
      workflowRunId?: number;
    },
    requestId?: string,
  ): Promise<CheckoutGithubGetCheckDetailsPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"checkout.github.get_check_details.response">(
      {
        requestId,
        message: {
          type: "checkout.github.get_check_details.request",
          cwd: input.cwd,
          repoOwner: input.repoOwner,
          repoName: input.repoName,
          checkRunId: input.checkRunId,
          workflowRunId: input.workflowRunId,
        },
      },
    );
  }

  async checkoutPrStatus(cwd: string, requestId?: string): Promise<CheckoutPrStatusPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout_pr_status_request",
        cwd,
      },
      responseType: "checkout_pr_status_response",
    });
  }

  async pullRequestTimeline(
    input: { cwd: string; prNumber: number; repoOwner: string; repoName: string },
    requestId?: string,
  ): Promise<PullRequestTimelinePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "pull_request_timeline_request",
        cwd: input.cwd,
        prNumber: input.prNumber,
        repoOwner: input.repoOwner,
        repoName: input.repoName,
      },
      responseType: "pull_request_timeline_response",
    });
  }

  async checkoutSwitchBranch(
    cwd: string,
    branch: string,
    requestId?: string,
  ): Promise<CheckoutSwitchBranchPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout_switch_branch_request",
        cwd,
        branch,
      },
      responseType: "checkout_switch_branch_response",
    });
  }

  async renameBranch(input: RenameBranchInput): Promise<RenameBranchResult> {
    return this.sendCorrelatedSessionRequest({
      requestId: input.requestId,
      message: {
        type: "checkout.rename_branch.request",
        cwd: input.cwd,
        branch: input.branch,
      },
      responseType: "checkout.rename_branch.response",
    });
  }

  async stashSave(
    cwd: string,
    options?: { branch?: string },
    requestId?: string,
  ): Promise<StashSavePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "stash_save_request",
        cwd,
        branch: options?.branch,
      },
      responseType: "stash_save_response",
    });
  }

  async stashPop(cwd: string, stashIndex: number, requestId?: string): Promise<StashPopPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "stash_pop_request",
        cwd,
        stashIndex,
      },
      responseType: "stash_pop_response",
    });
  }

  async stashList(
    cwd: string,
    options?: { paseoOnly?: boolean },
    requestId?: string,
  ): Promise<StashListPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "stash_list_request",
        cwd,
        paseoOnly: options?.paseoOnly,
      },
      responseType: "stash_list_response",
    });
  }

  async getPaseoWorktreeList(
    input: { cwd?: string; repoRoot?: string },
    requestId?: string,
  ): Promise<PaseoWorktreeListPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "paseo_worktree_list_request",
        cwd: input.cwd,
        repoRoot: input.repoRoot,
      },
      responseType: "paseo_worktree_list_response",
    });
  }

  async archivePaseoWorktree(
    input: {
      worktreePath?: string;
      repoRoot?: string;
      branchName?: string;
      workspaceId?: string;
      scope?: "workspace" | "worktree";
    },
    requestId?: string,
  ): Promise<PaseoWorktreeArchivePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "paseo_worktree_archive_request",
        worktreePath: input.worktreePath,
        repoRoot: input.repoRoot,
        branchName: input.branchName,
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
        ...(input.scope !== undefined ? { scope: input.scope } : {}),
      },
      responseType: "paseo_worktree_archive_response",
    });
  }

  async createPaseoWorktree(
    input: CreatePaseoWorktreeInput,
    requestId?: string,
  ): Promise<CreatePaseoWorktreePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "create_paseo_worktree_request",
        cwd: input.cwd,
        ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
        worktreeSlug: input.worktreeSlug,
        ...(input.firstAgentContext !== undefined
          ? { firstAgentContext: input.firstAgentContext }
          : {}),
        ...(input.refName !== undefined ? { refName: input.refName } : {}),
        ...(input.action !== undefined ? { action: input.action } : {}),
        ...(input.checkoutSource !== undefined ? { checkoutSource: input.checkoutSource } : {}),
        ...(input.githubPrNumber !== undefined ? { githubPrNumber: input.githubPrNumber } : {}),
      },
      responseType: "create_paseo_worktree_response",
    });
  }

  async createWorkspace(
    input: {
      source: WorkspaceCreateRequest["source"];
      title?: string;
      firstAgentContext?: WorkspaceCreateRequest["firstAgentContext"];
    },
    requestId?: string,
  ): Promise<WorkspaceCreatePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace.create.request",
        source: input.source,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.firstAgentContext !== undefined
          ? { firstAgentContext: input.firstAgentContext }
          : {}),
      },
      responseType: "workspace.create.response",
    });
  }

  async validateBranch(
    options: { cwd: string; branchName: string },
    requestId?: string,
  ): Promise<ValidateBranchPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "validate_branch_request",
        cwd: options.cwd,
        branchName: options.branchName,
      },
      responseType: "validate_branch_response",
    });
  }

  async getBranchSuggestions(
    options: { cwd: string; query?: string; limit?: number },
    requestId?: string,
  ): Promise<BranchSuggestionsPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "branch_suggestions_request",
        cwd: options.cwd,
        query: options.query,
        limit: options.limit,
      },
      responseType: "branch_suggestions_response",
    });
  }

  async searchForge(
    options: { cwd: string; query: string; limit?: number; kinds?: ForgeSearchRequest["kinds"] },
    requestId?: string,
  ): Promise<ForgeSearchPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "forge.search.request",
        cwd: options.cwd,
        query: options.query,
        limit: options.limit,
        kinds: options.kinds,
      },
      responseType: "forge.search.response",
      timeout: 15000,
    });
  }

  async searchGitHub(
    options: { cwd: string; query: string; limit?: number; kinds?: GitHubSearchRequest["kinds"] },
    requestId?: string,
  ): Promise<GitHubSearchPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "github_search_request",
        cwd: options.cwd,
        query: options.query,
        limit: options.limit,
        kinds: options.kinds,
      },
      responseType: "github_search_response",
    });
  }

  async getDirectorySuggestions(
    options: {
      query: string;
      limit?: number;
      cwd?: string;
      includeFiles?: boolean;
      includeDirectories?: boolean;
      matchMode?: "fuzzy" | "suffix";
    },
    requestId?: string,
  ): Promise<DirectorySuggestionsPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "directory_suggestions_request",
        query: options.query,
        cwd: options.cwd,
        includeFiles: options.includeFiles,
        includeDirectories: options.includeDirectories,
        matchMode: options.matchMode,
        limit: options.limit,
      },
      responseType: "directory_suggestions_response",
      // Home-tree scans on large home dirs can take several seconds; don't cut
      // the suggestion request off early (it would surface as an empty list).
    });
  }

  async searchWorkspaceText(
    options: Omit<WorkspaceTextSearchRequest, "type" | "requestId">,
    requestId?: string,
  ): Promise<WorkspaceTextSearchPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace_text_search_request",
        ...options,
      },
      responseType: "workspace_text_search_response",
      timeout: 15000,
    });
  }

  cancelWorkspaceTextSearch(searchId: string): void {
    this.sendSessionMessage({
      type: "workspace_text_search_cancel",
      searchId,
    });
  }

  async directoryExists(cwd: string, requestId?: string): Promise<boolean> {
    const payload: DirectoryExistsPayload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "directory_exists_request",
        cwd,
      },
      responseType: "directory_exists_response",
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    return payload.exists;
  }

  async getFilesystemRoots(requestId?: string): Promise<FilesystemRootsPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "filesystem_roots_request",
      },
      responseType: "filesystem_roots_response",
    });
  }

  // ============================================================================
  // File Explorer
  // ============================================================================

  private async requestFileExplorer(
    target: { cwd: string; path: string } | WorkspaceFileTarget,
    mode: "list" | "file",
    requestId?: string,
    read?: { maxBytes?: number; timeout?: number },
  ): Promise<FileExplorerPayload> {
    // Older daemons trim the path and can silently read a different sibling.
    if (
      "cwd" in target &&
      target.path !== target.path.trim() &&
      !this.lastServerInfoMessage?.features?.exactFileExplorerPaths
    ) {
      throw new Error("EXACT_FILE_PATH_REQUIRED");
    }
    const location =
      "workspaceId" in target
        ? {
            type: "workspace.files.explore.request" as const,
            workspaceId: target.workspaceId,
            scope: target.scope,
            path: target.path,
          }
        : { type: "file_explorer_request" as const, cwd: target.cwd, path: target.path };
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        ...location,
        mode,
        ...(read ? { acceptBinary: true } : {}),
        ...(read?.maxBytes ? { maxBytes: read.maxBytes } : {}),
      },
      responseType: "file_explorer_response",
      timeout: read?.timeout,
    });
  }

  async listDirectory(
    cwd: string,
    path: string,
    requestId?: string,
  ): Promise<FileExplorerDirectoryPayload> {
    const payload = await this.requestFileExplorer({ cwd, path }, "list", requestId);
    if (payload.error) {
      throw new Error(payload.error);
    }
    if (!payload.directory) {
      throw new Error("Directory listing unavailable.");
    }
    if (!this.lastServerInfoMessage?.features?.exactFileExplorerPaths) {
      // Legacy listings can expose two different names with the very same path.
      // Never offer actions on an entry whose path names a different file.
      const entries = payload.directory.entries.filter(
        (entry) => entry.name === entry.path.slice(entry.path.lastIndexOf("/") + 1),
      );
      return { ...payload.directory, entries };
    }
    return payload.directory;
  }

  async readFile(
    cwd: string,
    path: string,
    requestId?: string,
    maxBytes?: number,
  ): Promise<FileReadResult> {
    const result = await this.readFileTransfer({ cwd, path }, { requestId, maxBytes });
    if (!result) throw new Error("File unavailable.");
    return result;
  }

  async readFileBinary(
    cwd: string,
    path: string,
    maxBytes = MAX_BINARY_FILE_BYTES,
  ): Promise<Uint8Array> {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
      throw new RangeError("maxBytes must be a positive safe integer.");
    }
    const result = await this.readFileTransfer(
      { cwd, path },
      { maxBytes: Math.min(maxBytes, MAX_BINARY_FILE_BYTES), binaryOnly: true },
    );
    if (!result) throw new Error("BINARY_TRANSFER_REQUIRED");
    return result.bytes;
  }

  private async readFileTransfer(
    target: { cwd: string; path: string } | WorkspaceFileTarget,
    options: { requestId?: string; maxBytes?: number; binaryOnly?: boolean },
  ): Promise<FileReadResult | null> {
    const { requestId, maxBytes, binaryOnly } = options;
    const resolvedRequestId = this.createRequestId(requestId);
    const scoped = "workspaceId" in target;
    const pending: PendingBinaryFileRead = {
      cwd: scoped ? "" : target.cwd,
      path: target.path,
      maxBytes,
    };
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    if (binaryOnly) {
      const onIdle = () =>
        this.rejectWaitersForRequestId(
          resolvedRequestId,
          new Error(`Timeout waiting for binary file data (${BINARY_FILE_IDLE_TIMEOUT_MS}ms)`),
        );
      pending.resetIdleTimeout = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(onIdle, BINARY_FILE_IDLE_TIMEOUT_MS);
      };
      pending.resetIdleTimeout();
    }
    this.pendingBinaryFileReads.set(resolvedRequestId, pending);
    try {
      const payload = await this.requestFileExplorer(target, "file", resolvedRequestId, {
        maxBytes,
        timeout: binaryOnly ? BINARY_FILE_READ_TIMEOUT_MS : undefined,
      });
      if (scoped && payload.errorCode === "not_found") return null;
      if (payload.error !== null) {
        if (binaryOnly && payload.error === FILE_TOO_LARGE_MESSAGE) {
          throw new Error("FILE_TOO_LARGE");
        }
        throw new Error(payload.error);
      }
      if (pending.result) return pending.result;
      if (binaryOnly) return null;
      if (!payload.file) {
        throw new Error("File unavailable.");
      }
      if (
        scoped &&
        payload.file.kind === "text" &&
        (payload.file.encoding !== "utf-8" || payload.file.content === undefined)
      ) {
        throw new Error("Host returned malformed workspace file content.");
      }
      return legacyExplorerFileToBytes(payload.file);
    } finally {
      clearTimeout(idleTimer);
      this.pendingBinaryFileReads.delete(resolvedRequestId);
    }
  }

  private requireWorkspaceFiles(): void {
    if (this.lastServerInfoMessage?.features?.scopedWorkspaceFiles !== true) {
      throw new Error("Update the host to use scoped workspace files.");
    }
  }

  async listWorkspaceFiles(target: WorkspaceFileTarget): Promise<WorkspaceFileEntry[] | null> {
    this.requireWorkspaceFiles();
    const payload = await this.requestFileExplorer(target, "list");
    if (payload.errorCode === "not_found") return null;
    if (payload.error !== null) throw new Error(payload.error);
    if (!payload.directory) throw new Error("Directory listing unavailable.");
    return payload.directory.entries.map(({ name, kind }) => ({ name, kind }));
  }

  async readWorkspaceFile(target: WorkspaceFileTarget): Promise<WorkspaceTextFile | null> {
    this.requireWorkspaceFiles();
    const file = await this.readFileTransfer(target, { maxBytes: MAX_WORKSPACE_FILE_BYTES });
    if (!file) return null;
    if (file.kind !== "text") throw new Error("Requested file is not a UTF-8 text file.");
    return {
      content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(file.bytes),
      modifiedAt: file.modifiedAt,
      revision: file.revision,
    };
  }

  async createWorkspaceFileEntry(
    target: WorkspaceFileTarget,
    entry: { kind: "directory" } | { kind: "file"; content: string },
  ): Promise<boolean> {
    this.requireWorkspaceFiles();
    const contentBase64 = entry.kind === "file" ? encodeWorkspaceFileContent(entry.content) : null;
    if (entry.kind === "file" && contentBase64 === null)
      throw new Error("File is too large to create");
    const { result } = await this.sendCorrelatedSessionRequest({
      message: {
        type: "workspace.files.create.request",
        workspaceId: target.workspaceId,
        scope: target.scope,
        path: target.path,
        entry: contentBase64 === null ? { kind: "directory" } : { kind: "file", contentBase64 },
      },
      responseType: "workspace.files.create.response",
    });
    if (result.status === "error") throw new Error(result.error);
    return result.status === "created";
  }

  async writeWorkspaceFile(input: WorkspaceFileWriteInput): Promise<FileWriteResult> {
    this.requireWorkspaceFiles();
    const contentBase64 = encodeWorkspaceFileContent(input.content);
    if (contentBase64 === null) return { status: "error", error: "File is too large to edit" };
    const message: Omit<WorkspaceFileWriteRequest, "requestId"> = {
      type: "workspace.files.write.request",
      workspaceId: input.workspaceId,
      scope: input.scope,
      path: input.path,
      contentBase64,
      expectedModifiedAt: input.expectedModifiedAt,
      expectedRevision: input.expectedRevision,
    };
    const { result } = await this.sendCorrelatedSessionRequest({
      message,
      responseType: "fs.file.write.response",
    });
    return result;
  }

  async subscribeFile(
    input: { cwd: string; path: string },
    onUpdate: (version: FileVersion) => void,
  ): Promise<{ initial: FileVersion; unsubscribe: () => void }> {
    const subscriptionId = this.createRequestId();
    this.fileSubscriptions.set(subscriptionId, { ...input, onUpdate });
    try {
      const payload = await this.sendCorrelatedSessionRequest({
        message: {
          type: "fs.file.subscribe.request",
          cwd: input.cwd,
          path: input.path,
          subscriptionId,
        },
        responseType: "fs.file.subscribe.response",
      });
      return {
        initial: payload.initial,
        unsubscribe: () => {
          if (!this.fileSubscriptions.delete(subscriptionId)) return;
          void this.sendCorrelatedSessionRequest({
            message: { type: "fs.file.unsubscribe.request", subscriptionId },
            responseType: "fs.file.unsubscribe.response",
          }).catch(() => undefined);
        },
      };
    } catch (error) {
      this.fileSubscriptions.delete(subscriptionId);
      throw error;
    }
  }

  watchDirectory(input: { cwd: string; path: string }, onInvalidate: () => void): () => void {
    let subscriptionId: string | null = null;
    const stopUpdates = this.on("fs.directory.update", ({ payload }) => {
      if (payload.subscriptionId !== subscriptionId) return;
      if (payload.error !== null) {
        this.logger.warn({ ...input, error: payload.error }, "Directory watch stopped");
      }
      onInvalidate();
    });
    const stopConnection = this.subscribeConnectionStatus(({ status }) => {
      if (status !== "connected") {
        subscriptionId = null;
        return;
      }
      if (this.lastServerInfoMessage?.features?.fsDirectoryWatch !== true || subscriptionId) return;
      const id = this.createRequestId();
      subscriptionId = id;
      void this.sendCorrelatedSessionRequest({
        message: { type: "fs.directory.subscribe.request", ...input, subscriptionId: id },
        responseType: "fs.directory.subscribe.response",
      })
        .then(({ error }) => {
          if (subscriptionId !== id) return;
          if (error !== null) {
            this.logger.warn({ ...input, error }, "Directory watch unavailable");
            return;
          }
          // Read once after the watch is armed to cover changes during setup or reconnect.
          onInvalidate();
        })
        .catch((err: unknown) => {
          if (subscriptionId === id) this.logger.warn({ ...input, err }, "Directory watch failed");
        });
    });
    return () => {
      stopConnection();
      stopUpdates();
      const id = subscriptionId;
      subscriptionId = null;
      if (id && this.isConnected) {
        try {
          this.sendSessionMessage({ type: "fs.directory.unsubscribe", subscriptionId: id });
        } catch (err) {
          this.logger.warn({ ...input, err }, "Failed to release directory watch");
        }
      }
    };
  }

  async writeFile(input: {
    cwd: string;
    path: string;
    content: string;
    expectedModifiedAt: string;
    expectedRevision?: string;
  }): Promise<FileWriteResult> {
    const payload = await this.sendCorrelatedSessionRequest({
      message: { type: "fs.file.write.request", ...input },
      responseType: "fs.file.write.response",
    });
    return payload.result;
  }

  async createFileEntry(input: {
    cwd: string;
    parentPath: string;
    name: string;
    kind: "file" | "directory";
  }): Promise<CorrelatedResponsePayload<"fs.entry.create.response">> {
    return this.sendNamespacedCorrelatedSessionRequest<"fs.entry.create.response">({
      message: { type: "fs.entry.create.request", ...input },
    });
  }

  async renameFileEntry(input: {
    cwd: string;
    path: string;
    name: string;
  }): Promise<CorrelatedResponsePayload<"fs.entry.rename.response">> {
    return this.sendNamespacedCorrelatedSessionRequest<"fs.entry.rename.response">({
      message: { type: "fs.entry.rename.request", ...input },
    });
  }
  async moveFileEntry(input: {
    cwd: string;
    path: string;
    parentPath: string;
  }): Promise<CorrelatedResponsePayload<"fs.entry.move.response">> {
    return this.sendNamespacedCorrelatedSessionRequest<"fs.entry.move.response">({
      message: { type: "fs.entry.move.request", ...input },
    });
  }

  async duplicateFileEntry(input: {
    cwd: string;
    path: string;
  }): Promise<CorrelatedResponsePayload<"fs.entry.duplicate.response">> {
    return this.sendNamespacedCorrelatedSessionRequest<"fs.entry.duplicate.response">({
      message: { type: "fs.entry.duplicate.request", ...input },
    });
  }

  async deleteFileEntry(input: {
    cwd: string;
    path: string;
  }): Promise<CorrelatedResponsePayload<"fs.entry.delete.response">> {
    return this.sendNamespacedCorrelatedSessionRequest<"fs.entry.delete.response">({
      message: { type: "fs.entry.delete.request", ...input },
    });
  }

  async checkoutDiscardChanges(
    cwd: string,
    input: { paths: string[]; scope?: "all" | "unstaged" },
  ): Promise<CorrelatedResponsePayload<"checkout.discard_changes.response">> {
    return this.sendNamespacedCorrelatedSessionRequest<"checkout.discard_changes.response">({
      message: {
        type: "checkout.discard_changes.request",
        cwd,
        paths: input.paths,
        ...(input.scope ? { scope: input.scope } : {}),
      },
    });
  }

  async uploadFile(input: FileUploadInput): Promise<FileUploadResult> {
    const bytes = asUint8Array(input.bytes);
    if (!bytes) {
      throw new Error("File bytes are required.");
    }
    const resolvedRequestId = this.createRequestId(input.requestId);
    const modifiedAt = input.modifiedAt ?? new Date().toISOString();
    const responsePromise = this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message: {
        type: "file.upload.request",
        fileName: input.fileName,
        mimeType: input.mimeType,
        size: bytes.byteLength,
        modifiedAt,
        requestId: resolvedRequestId,
      },
      responseType: "file.upload.response",
      options: { skipQueue: true },
    });

    this.sendBinaryFrame(
      encodeFileTransferFrame({
        opcode: FileTransferOpcode.FileBegin,
        requestId: resolvedRequestId,
        metadata: {
          mime: input.mimeType,
          size: bytes.byteLength,
          encoding: "binary",
          modifiedAt,
          fileName: input.fileName,
        },
      }),
    );

    const chunkSize = input.chunkSize ?? 1024 * 1024;
    for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
      this.sendBinaryFrame(
        encodeFileTransferFrame({
          opcode: FileTransferOpcode.FileChunk,
          requestId: resolvedRequestId,
          payload: bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength)),
        }),
      );
    }

    this.sendBinaryFrame(
      encodeFileTransferFrame({
        opcode: FileTransferOpcode.FileEnd,
        requestId: resolvedRequestId,
      }),
    );

    return responsePromise;
  }

  async requestDownloadToken(
    cwd: string,
    path: string,
    requestId?: string,
  ): Promise<FileDownloadTokenPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "file_download_token_request",
        cwd,
        path,
      },
      responseType: "file_download_token_response",
    });
  }

  async requestProjectIcon(
    cwd: string,
    requestId?: string,
  ): Promise<ProjectIconResponse["payload"]> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "project_icon_request",
        cwd,
      },
      responseType: "project_icon_response",
    });
  }

  async getProjectIcon(
    projectId: string,
    requestId?: string,
  ): Promise<ProjectIconGetResponse["payload"]> {
    return this.sendNamespacedCorrelatedSessionRequest<"project.icon.get.response">({
      requestId,
      message: { type: "project.icon.get.request", projectId },
    });
  }

  // ============================================================================
  // Provider Models / Commands
  // ============================================================================

  async listProviderModels(
    provider: AgentProvider,
    options?: { cwd?: string; requestId?: string },
  ): Promise<ListProviderModelsPayload> {
    const payload = await this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "list_provider_models_request",
        provider,
        cwd: options?.cwd,
      },
      responseType: "list_provider_models_response",
      // Provider SDK cold starts (especially model discovery) can exceed 60s.
      timeout: 90000,
    });
    return normalizeListProviderModelsPayload(payload);
  }

  async listProviderModes(
    provider: AgentProvider,
    options?: { cwd?: string; requestId?: string },
  ): Promise<ListProviderModesPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "list_provider_modes_request",
        provider,
        cwd: options?.cwd,
      },
      responseType: "list_provider_modes_response",
      timeout: 90000,
    });
  }

  async listProviderFeatures(
    draftConfig: ListProviderFeaturesDraftConfig,
    options?: {
      requestId?: string;
      scope?: ListProviderFeaturesScope;
      allowTeam?: boolean;
    },
  ): Promise<ListProviderFeaturesPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "list_provider_features_request",
        draftConfig,
        ...(options?.scope ? { scope: options.scope } : {}),
        ...(options?.allowTeam !== undefined ? { allowTeam: options.allowTeam } : {}),
      },
      responseType: "list_provider_features_response",
      timeout: 90000,
    });
  }

  async listAvailableProviders(options?: {
    requestId?: string;
  }): Promise<ListAvailableProvidersPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "list_available_providers_request",
      },
      responseType: "list_available_providers_response",
    });
  }

  async getProvidersSnapshot(options?: {
    cwd?: string;
    ifNoneMatch?: string;
    requestId?: string;
  }): Promise<GetProvidersSnapshotPayload> {
    const payload = await this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "get_providers_snapshot_request",
        cwd: options?.cwd,
        ifNoneMatch: options?.ifNoneMatch,
      },
      responseType: "get_providers_snapshot_response",
    });
    return normalizeProvidersSnapshotPayload(payload);
  }

  async getDaemonConfig(
    requestId?: string,
  ): Promise<{ requestId: string; config: MutableDaemonConfig }> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "get_daemon_config_request",
      },
      responseType: "get_daemon_config_response",
    });
  }

  async getDaemonStatus(options?: DaemonStatusOptions): Promise<DaemonStatusPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "daemon.get_status.request",
      },
      responseType: "daemon.get_status.response",
      timeout: options?.timeout,
    });
  }

  async reloadDaemonConfig(requestId?: string): Promise<DaemonConfigReloadResponse["payload"]> {
    this.requireDaemonConfigReloadSupport();
    return this.sendNamespacedCorrelatedSessionRequest({
      requestId,
      message: { type: "daemon.config.reload.request" },
    });
  }

  async connectHub(hubUrl: string, token: string, requestId?: string) {
    this.requireHubRelationshipSupport();
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "hub.management.daemon.connect.request", hubUrl, token },
      responseType: "hub.management.daemon.connect.response",
    });
  }

  async getHubStatus(requestId?: string) {
    this.requireHubRelationshipSupport();
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "hub.management.daemon.get_status.request" },
      responseType: "hub.management.daemon.get_status.response",
    });
  }

  async disconnectHub(force = false, requestId?: string) {
    this.requireHubRelationshipSupport();
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "hub.management.daemon.disconnect.request", force },
      responseType: "hub.management.daemon.disconnect.response",
    });
  }

  async getDaemonPairingOffer(
    options?: DaemonPairingOfferOptions,
  ): Promise<DaemonPairingOfferPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "daemon.get_pairing_offer.request",
        qrFormat: options?.qrFormat,
      },
      responseType: "daemon.get_pairing_offer.response",
      timeout: options?.timeout,
    });
  }

  async rotateDaemonPairingOffer(
    options?: DaemonPairingOfferOptions,
  ): Promise<DaemonPairingOfferPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "daemon.rotate_pairing_offer.request",
        qrFormat: options?.qrFormat,
      },
      responseType: "daemon.rotate_pairing_offer.response",
      timeout: options?.timeout,
    });
  }

  async collectDiagnostics(requestId?: string): Promise<DiagnosticsPayload> {
    return this.sendNamespacedCorrelatedSessionRequest({
      requestId,
      message: {
        type: "diagnostics.request",
      },
    });
  }

  async patchDaemonConfig(
    config: MutableDaemonConfigPatch,
    requestId?: string,
  ): Promise<{ requestId: string; config: MutableDaemonConfig }> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "set_daemon_config_request",
        config,
      },
      responseType: "set_daemon_config_response",
    });
  }

  async readProjectConfig(repoRoot: string, requestId?: string): Promise<ReadProjectConfigPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "read_project_config_request",
        repoRoot,
      },
      responseType: "read_project_config_response",
    });
  }

  async writeProjectConfig(input: WriteProjectConfigInput): Promise<WriteProjectConfigPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: input.requestId,
      message: {
        type: "write_project_config_request",
        repoRoot: input.repoRoot,
        config: input.config,
        expectedRevision: input.expectedRevision,
      },
      responseType: "write_project_config_response",
    });
  }

  supportsVisualFeedback(): boolean {
    return this.lastServerInfoMessage?.features?.visualFeedback === true;
  }

  async listVisualFeedbackRequests(): Promise<VisualFeedbackRequest[]> {
    if (!this.supportsVisualFeedback())
      throw new Error("This daemon does not support visual feedback");
    const result = await this.sendCorrelatedSessionRequest({
      message: { type: "visual_feedback.list" },
      responseType: "visual_feedback.list.response",
    });
    return result.requests;
  }

  async respondToVisualFeedback(
    requestId: string,
    response: VisualFeedbackResponse,
    desktopProof?: string,
  ): Promise<void> {
    if (!this.supportsVisualFeedback())
      throw new Error("This daemon does not support visual feedback");
    await this.sendCorrelatedSessionRequest({
      message: {
        type: "visual_feedback.respond",
        feedbackRequestId: requestId,
        response,
        desktopProof,
      },
      responseType: "visual_feedback.respond.response",
    });
  }

  supportsLocalModelBridge(): boolean {
    return this.lastServerInfoMessage?.features?.localModelBridge === true;
  }

  private requireLocalModelBridge(): void {
    if (!this.supportsLocalModelBridge()) {
      throw new Error("Upgrade this host's daemon to use models from your local machine.");
    }
  }

  async openLocalModelSource(): Promise<{ models: LocalModel[] }> {
    this.requireLocalModelBridge();
    const result = await this.sendCorrelatedSessionRequest({
      message: { type: "local_model.source.open" },
      responseType: "local_model.source.open.response",
      timeout: 180000,
    });
    return { models: result.models };
  }

  async closeLocalModelSource(): Promise<void> {
    this.requireLocalModelBridge();
    await this.sendCorrelatedSessionRequest({
      message: { type: "local_model.source.close" },
      responseType: "local_model.source.close.response",
    });
  }

  requestLocalModel(requestId: string, body: LocalModelInferenceRequest): void {
    this.requireLocalModelBridge();
    this.sendSessionMessage({ type: "local_model.source.request", requestId, body });
  }

  cancelLocalModel(requestId: string): void {
    this.requireLocalModelBridge();
    this.sendSessionMessage({ type: "local_model.source.cancel", requestId });
  }

  async attachLocalModels(models: LocalModel[]): Promise<void> {
    this.requireLocalModelBridge();
    await this.sendCorrelatedSessionRequest({
      message: { type: "local_model.attach", models },
      responseType: "local_model.attach.response",
      timeout: 180000,
    });
  }

  async detachLocalModels(): Promise<void> {
    this.requireLocalModelBridge();
    await this.sendCorrelatedSessionRequest({
      message: { type: "local_model.detach" },
      responseType: "local_model.detach.response",
      timeout: 180000,
    });
  }

  sendLocalModelFrame(requestId: string, frame: LocalModelStreamFrame): void {
    this.requireLocalModelBridge();
    this.sendSessionMessage({ type: "local_model.frame", requestId, frame });
  }

  async refreshProvidersSnapshot(options?: {
    cwd?: string;
    providers?: AgentProvider[];
    requestId?: string;
  }): Promise<RefreshProvidersSnapshotPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "refresh_providers_snapshot_request",
        cwd: options?.cwd,
        providers: options?.providers,
      },
      responseType: "refresh_providers_snapshot_response",
      timeout: 120000,
    });
  }

  async getProviderDiagnostic(
    provider: AgentProvider,
    options?: { requestId?: string },
  ): Promise<ProviderDiagnosticPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "provider_diagnostic_request",
        provider,
      },
      responseType: "provider_diagnostic_response",
      timeout: 180000,
    });
  }
  async getOmpProviderManagement(options?: {
    requestId?: string;
  }): Promise<OmpProviderManagementGetPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "omp.provider.management.get.request" },
      responseType: "omp.provider.management.get.response",
      timeout: 180000,
    });
  }

  async getOmpCodexResetSettings(options?: {
    requestId?: string;
  }): Promise<OmpCodexResetSettingsGetPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "omp.codex.reset_settings.get.request" },
      responseType: "omp.codex.reset_settings.get.response",
      timeout: 30_000,
    });
  }

  async updateOmpCodexResetSettings(
    enabled: boolean,
    options?: { requestId?: string },
  ): Promise<OmpCodexResetSettingsUpdatePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "omp.codex.reset_settings.update.request", enabled },
      responseType: "omp.codex.reset_settings.update.response",
      timeout: 30_000,
    });
  }

  async consumeOmpCodexResetCredit(
    credentialId: number,
    creditId: string,
    redeemRequestId: string,
  ): Promise<OmpCodexResetCreditConsumeResult> {
    return this.sendCorrelatedSessionRequest({
      message: {
        type: "omp.codex.reset_credit.consume.request",
        credentialId,
        creditId,
        redeemRequestId,
      },
      responseType: "omp.codex.reset_credit.consume.response",
      timeout: 45_000,
    });
  }

  async consumeOmpClaudeLimitReset(
    credentialId: number,
    grantId: string,
    redeemRequestId: string,
  ): Promise<OmpClaudeLimitResetConsumeResult> {
    return this.sendCorrelatedSessionRequest({
      message: {
        type: "omp.claude.limit_reset.consume.request",
        credentialId,
        grantId,
        redeemRequestId,
      },
      responseType: "omp.claude.limit_reset.consume.response",
      // Two 15s preflight reads plus the native 25s POST deadline and RPC overhead.
      timeout: 75_000,
    });
  }

  async saveOmpProviderConfig(
    configYaml: string,
    options?: { requestId?: string },
  ): Promise<OmpProviderManagementSavePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "omp.provider.management.save.request", configYaml },
      responseType: "omp.provider.management.save.response",
      timeout: 180000,
    });
  }
  async getOmpSubagentSettings(options?: {
    requestId?: string;
  }): Promise<OmpSubagentSettingsGetPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "omp.subagents.management.get.request" },
      responseType: "omp.subagents.management.get.response",
      timeout: 30_000,
    });
  }

  async updateOmpSubagentModel(
    agentName: string,
    model: string | null,
    options?: { requestId?: string; fastMode?: boolean | "ultrafast" | null },
  ): Promise<OmpSubagentSettingsUpdatePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "omp.subagents.management.update.request",
        agentName,
        model,
        ...(options?.fastMode !== undefined ? { fastMode: options.fastMode } : {}),
      },
      responseType: "omp.subagents.management.update.response",
      timeout: 30_000,
    });
  }
  async updateOmpSubagentSettingsEnabled(
    enabled: boolean,
    options?: { requestId?: string },
  ): Promise<OmpSubagentSettingsEnabledUpdatePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "omp.subagents.management.enabled.update.request", enabled },
      responseType: "omp.subagents.management.enabled.update.response",
      timeout: 30_000,
    });
  }

  async getOmpMemorySettings(options?: {
    requestId?: string;
  }): Promise<OmpMemorySettingsGetResponseMessage["payload"]> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "omp.memory.settings.get.request" },
      responseType: "omp.memory.settings.get.response",
      timeout: 30_000,
    });
  }

  async updateOmpMemorySettings(
    expectedRevision: string,
    patch: OmpMemorySettingsPatch,
    options?: { requestId?: string },
  ): Promise<OmpMemorySettingsUpdateResponseMessage["payload"]> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "omp.memory.settings.update.request",
        expectedRevision,
        patch,
      },
      responseType: "omp.memory.settings.update.response",
      timeout: 30_000,
    });
  }

  async updateOmpModelContextWindowOverrides(
    providerId: string,
    overrides: Record<string, number | null>,
    options?: { requestId?: string },
  ): Promise<OmpProviderContextWindowOverridesUpdatePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "omp.provider.management.context_windows.update.request",
        providerId,
        overrides,
      },
      responseType: "omp.provider.management.context_windows.update.response",
      timeout: 180000,
    });
  }
  async reorderOmpProviderAccounts(
    providerId: string,
    credentialIds: number[],
    options?: { requestId?: string },
  ): Promise<OmpProviderAccountOrderUpdatePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "omp.provider.management.accounts.reorder.request",
        providerId,
        credentialIds,
      },
      responseType: "omp.provider.management.accounts.reorder.response",
      timeout: 180000,
    });
  }
  async addOmpProvider(
    provider: OmpCustomProviderInput,
    options?: { requestId?: string },
  ): Promise<OmpProviderManagementAddPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "omp.provider.management.add.request", provider },
      responseType: "omp.provider.management.add.response",
      timeout: 180000,
    });
  }
  async discoverOmpProviderModels(
    input: { baseUrl: string; apiKey: string },
    options?: { requestId?: string },
  ): Promise<OmpProviderModelDiscoveryPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "omp.provider.models.discover.request", ...input },
      responseType: "omp.provider.models.discover.response",
      timeout: 60_000,
    });
  }

  async removeOmpProvider(
    providerId: string,
    options?: { requestId?: string },
  ): Promise<OmpProviderManagementRemovePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "omp.provider.management.remove.request", providerId },
      responseType: "omp.provider.management.remove.response",
      timeout: 180000,
    });
  }
  async getOmpInstallationStatus(options?: {
    requestId?: string;
    checkForUpdates?: boolean;
  }): Promise<OmpInstallStatusPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "omp.install.status.request",
        checkForUpdates: options?.checkForUpdates,
      },
      responseType: "omp.install.status.response",
      timeout: 90_000,
    });
  }

  async installOmp(options?: {
    requestId?: string;
    strategy?: "immediate" | "stop-agents" | "defer";
  }): Promise<OmpInstallPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "omp.install.request",
        ...(options?.strategy ? { strategy: options.strategy } : {}),
      },
      responseType: "omp.install.response",
      timeout: 960_000,
    });
  }

  async cancelOmpInstall(options?: { requestId?: string }): Promise<OmpInstallPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "omp.install.request", action: "cancel" },
      responseType: "omp.install.response",
      timeout: 90_000,
    });
  }

  async setOmpProviderApiKey(
    providerId: string,
    apiKey: string,
    options?: { requestId?: string },
  ): Promise<OmpProviderApiKeySetResponseMessage["payload"]> {
    if (this.lastServerInfoMessage?.features?.ompProviderApiKey !== true) {
      throw new Error("This host does not support saving OMP provider API keys.");
    }
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "omp.provider.api_key.set.request", providerId, apiKey },
      responseType: "omp.provider.api_key.set.response",
      timeout: 180_000,
    });
  }

  async importOmpCodexRefreshToken(
    refreshToken: string,
    options?: { requestId?: string },
  ): Promise<OmpCodexAccountsImportResponseMessage["payload"]> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "omp.provider.codex.accounts.import.request", refreshToken },
      responseType: "omp.provider.codex.accounts.import.response",
      timeout: 180_000,
    });
  }

  async setOmpCodexAccountPriority(
    credentialId: number,
    priority: number | null,
    options?: { requestId?: string },
  ): Promise<OmpCodexAccountPriorityResponseMessage["payload"]> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "omp.provider.codex.accounts.priority.request", credentialId, priority },
      responseType: "omp.provider.codex.accounts.priority.response",
      timeout: 180_000,
    });
  }

  async startOmpProviderLogin(
    providerId: string,
    options?: { requestId?: string },
  ): Promise<OmpProviderLoginStartPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "omp.provider.login.start.request", providerId },
      responseType: "omp.provider.login.start.response",
      timeout: 180000,
    });
  }

  async finishOmpProviderLogin(
    flowId: string,
    input?: string,
    options?: { requestId?: string },
  ): Promise<OmpProviderLoginFinishPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "omp.provider.login.finish.request",
        flowId,
        ...(input ? { input } : {}),
      },
      responseType: "omp.provider.login.finish.response",
      timeout: 660000,
    });
  }
  async cancelOmpProviderLogin(
    flowId: string,
    options?: { requestId?: string },
  ): Promise<OmpProviderLoginCancelPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "omp.provider.login.cancel.request",
        flowId,
      },
      responseType: "omp.provider.login.cancel.response",
    });
  }
  async logoutOmpProvider(
    providerId: string,
    options?: { requestId?: string; credentialId?: number },
  ): Promise<OmpProviderLogoutPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "omp.provider.logout.request",
        providerId,
        ...(options?.credentialId === undefined ? {} : { credentialId: options.credentialId }),
      },
      responseType: "omp.provider.logout.response",
    });
  }

  async listProviderUsage(options?: {
    requestId?: string;
    providerId?: string;
    forceRefresh?: boolean;
  }): Promise<ProviderUsageListPayload> {
    return this.sendNamespacedCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "provider.usage.list.request",
        ...(options?.providerId ? { providerId: options.providerId } : {}),
        ...(options?.forceRefresh ? { forceRefresh: true } : {}),
      },
    });
  }

  async getOmpStats(options?: {
    requestId?: string;
    range?: OmpStatsRange;
  }): Promise<OmpStatsGetPayload> {
    return this.sendNamespacedCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "omp.stats.get.request", range: options?.range ?? "24h" },
    });
  }

  async listCommands(options: ListCommandsOptions): Promise<ListCommandsPayload>;
  async listCommands(agentId: string, requestId?: string): Promise<ListCommandsPayload>;
  async listCommands(
    agentId: string,
    options?: LegacyListCommandsOptions,
  ): Promise<ListCommandsPayload>;
  async listCommands(
    input: ListCommandsOptions | string,
    legacyOptions?: LegacyListCommandsOptions | string,
  ): Promise<ListCommandsPayload> {
    const options = normalizeListCommandsOptions(input, legacyOptions);
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "list_commands_request",
        agentId: options.agentId,
        ...(options.draftConfig ? { draftConfig: options.draftConfig } : {}),
        ...(options.resumeIfNeeded ? { resumeIfNeeded: true } : {}),
      },
      responseType: "list_commands_response",
    });
  }

  // ============================================================================
  // Permissions
  // ============================================================================

  async respondToPermission(
    agentId: string,
    requestId: string,
    response: AgentPermissionResponse,
  ): Promise<void> {
    this.sendSessionMessage({
      type: "agent_permission_response",
      agentId,
      requestId,
      response,
    });
  }

  async getPluginCatalogSnapshot() {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "plugin.catalog.get.request", requestId },
      responseType: "plugin.catalog.get.response",
    });
  }

  async getPluginCatalog(): Promise<DesktopPluginCatalogEntry[]> {
    return (await this.getPluginCatalogSnapshot()).plugins;
  }

  async getPluginStorage(pluginId: string, generation: number) {
    const requestId = this.createRequestId();
    return (
      await this.sendCorrelatedSessionRequest({
        requestId,
        message: { type: "plugin.storage.get.request", requestId, pluginId, generation },
        responseType: "plugin.storage.get.response",
      })
    ).snapshot;
  }
  async patchPluginStorage(
    pluginId: string,
    patch: Record<string, unknown>,
    expectedRevision: number,
    generation: number,
  ) {
    const requestId = this.createRequestId();
    return (
      await this.sendCorrelatedSessionRequest({
        requestId,
        message: {
          type: "plugin.storage.patch.request",
          requestId,
          pluginId,
          patch,
          expectedRevision,
          generation,
        },
        responseType: "plugin.storage.patch.response",
      })
    ).snapshot;
  }
  async setPluginSecret(
    pluginId: string,
    key: string,
    operation: "configured" | "set" | "delete",
    value: string | undefined,
    generation: number,
  ) {
    const requestId = this.createRequestId();
    return (
      await this.sendCorrelatedSessionRequest({
        requestId,
        message: {
          type: "plugin.secret.request",
          requestId,
          pluginId,
          key,
          operation,
          value,
          generation,
        },
        responseType: "plugin.secret.response",
      })
    ).configured;
  }
  async approvePlugin(
    pluginId: string,
    approval: { trusted: true; version: string; capabilities: string[] },
    expectedInstallation: DesktopPluginExpectedInstallation,
  ) {
    const requestId = this.createRequestId();
    return (
      await this.sendCorrelatedSessionRequest({
        requestId,
        message: {
          type: "plugin.approve.request",
          requestId,
          pluginId,
          approval,
          expectedInstallation,
        },
        responseType: "plugin.approve.response",
      })
    ).plugin;
  }
  async revokePluginTrust(pluginId: string) {
    const requestId = this.createRequestId();
    return (
      await this.sendCorrelatedSessionRequest({
        requestId,
        message: { type: "plugin.trust.revoke.request", requestId, pluginId },
        responseType: "plugin.trust.revoke.response",
      })
    ).plugin;
  }
  async clearPluginData(pluginId: string) {
    const requestId = this.createRequestId();
    await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "plugin.data.clear.request", requestId, pluginId },
      responseType: "plugin.data.clear.response",
    });
  }

  async listPlugins(): Promise<PluginListItem[]> {
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "plugin.list.request", requestId },
      responseType: "plugin.list.response",
    });
    return payload.plugins;
  }

  async getOmpPluginManagement(
    input: Omit<
      Extract<SessionInboundMessage, { type: "ompPlugins.management.get.request" }>,
      "type" | "requestId"
    >,
  ): Promise<
    Extract<SessionOutboundMessage, { type: "ompPlugins.management.get.response" }>["payload"]
  > {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "ompPlugins.management.get.request", ...input },
      responseType: "ompPlugins.management.get.response",
      timeout: 70 * 1000,
    });
  }

  async updateOmpPluginManagement(
    input: Omit<
      Extract<SessionInboundMessage, { type: "ompPlugins.management.update.request" }>,
      "type" | "requestId"
    >,
  ): Promise<
    Extract<SessionOutboundMessage, { type: "ompPlugins.management.update.response" }>["payload"]
  > {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "ompPlugins.management.update.request", ...input },
      responseType: "ompPlugins.management.update.response",
      timeout: 130 * 1000,
    });
  }

  async listOmpPlugins(cwd?: string): Promise<{
    requestId: string;
    plugins: OmpPluginInfo[];
    marketplace: OmpMarketplacePluginInfo[];
    rawOutput?: string;
  }> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "ompPlugins.list.request", cwd },
      responseType: "ompPlugins.list.response",
      timeout: 70 * 1000,
    });
  }

  async installOmpPlugin(input: {
    spec: string;
    scope?: "user" | "project";
    dryRun?: boolean;
    cwd?: string;
  }): Promise<{
    requestId: string;
    ok: boolean;
    plugin: OmpPluginInfo | null;
    output?: string;
  }> {
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "ompPlugins.install.request", ...input },
      responseType: "ompPlugins.install.response",
      timeout: 16 * 60 * 1000,
    });
    return { ...payload, plugin: payload.plugin ?? null };
  }

  async upgradeOmpPlugin(
    name: string,
    scope?: "user" | "project",
    cwd?: string,
  ): Promise<{ requestId: string; ok: boolean; output?: string }> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "ompPlugins.upgrade.request", name, scope, cwd },
      responseType: "ompPlugins.upgrade.response",
      // Allow the CLI's 15-minute install window plus response delivery.
      timeout: 16 * 60 * 1000,
    });
  }

  async removeOmpPlugin(
    name: string,
    scope?: "user" | "project",
    cwd?: string,
  ): Promise<{ requestId: string; ok: boolean; output?: string }> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "ompPlugins.remove.request", name, scope, cwd },
      responseType: "ompPlugins.remove.response",
      timeout: 70 * 1000,
    });
  }

  async setOmpPluginEnabled(
    name: string,
    enabled: boolean,
    scope?: "user" | "project",
    cwd?: string,
  ): Promise<{ requestId: string; ok: boolean; name: string; enabled: boolean; output?: string }> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "ompPlugins.setEnabled.request", name, enabled, scope, cwd },
      responseType: "ompPlugins.setEnabled.response",
      timeout: 130 * 1000,
    });
  }

  async runOmpPluginDoctor(
    fix?: boolean,
    cwd?: string,
  ): Promise<{
    requestId: string;
    checks: OmpPluginDoctorCheck[];
    rawOutput?: string;
  }> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "ompPlugins.doctor.request", cwd, ...(fix ? { fix: true } : {}) },
      responseType: "ompPlugins.doctor.response",
      timeout: 130 * 1000,
    });
  }

  async listOmpPluginMarketplaces(cwd?: string): Promise<{
    requestId: string;
    marketplaces: OmpPluginMarketplaceInfo[];
    rawOutput?: string;
  }> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "ompPlugins.marketplace.list.request", cwd },
      responseType: "ompPlugins.marketplace.list.response",
    });
  }

  async addOmpPluginMarketplace(
    source: string,
    cwd?: string,
  ): Promise<{
    requestId: string;
    ok: boolean;
    marketplace: OmpPluginMarketplaceInfo | null;
    output?: string;
  }> {
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "ompPlugins.marketplace.add.request", source, cwd },
      responseType: "ompPlugins.marketplace.add.response",
      timeout: 11 * 60 * 1000,
    });
    return { ...payload, marketplace: payload.marketplace ?? null };
  }

  async removeOmpPluginMarketplace(
    name: string,
    cwd?: string,
  ): Promise<{ requestId: string; ok: boolean; output?: string }> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "ompPlugins.marketplace.remove.request", name, cwd },
      responseType: "ompPlugins.marketplace.remove.response",
      timeout: 70 * 1000,
    });
  }

  async updateOmpPluginMarketplace(
    name: string,
    cwd?: string,
  ): Promise<{ requestId: string; ok: boolean; output?: string }> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "ompPlugins.marketplace.update.request", name, cwd },
      responseType: "ompPlugins.marketplace.update.response",
      timeout: 11 * 60 * 1000,
    });
  }

  async getPluginLogs(pluginId: string): Promise<PluginLogEntry[]> {
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "plugin.logs.get.request", requestId, pluginId },
      responseType: "plugin.logs.get.response",
    });
    return payload.entries;
  }

  async getAgentSkillsStatus(): Promise<AgentSkillsStatus> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      message: { type: "agent.skills.get_status.request", requestId },
      responseType: "agent.skills.get_status.response",
    });
  }

  async reconcileAgentSkills(): Promise<AgentSkillsStatus> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      message: { type: "agent.skills.reconcile.request", requestId },
      responseType: "agent.skills.reconcile.response",
    });
  }

  async uninstallAgentSkills(): Promise<AgentSkillsStatus> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      message: { type: "agent.skills.uninstall.request", requestId },
      responseType: "agent.skills.uninstall.response",
    });
  }

  async saveAgentSkillsSelection(
    selection: AgentSkillSelection,
    confirmedRemovals?: readonly string[],
  ): Promise<AgentSkillsSaveResult> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      message: {
        type: "agent.skills.save_selection.request",
        requestId,
        selection,
        ...(confirmedRemovals ? { confirmedRemovals: [...confirmedRemovals] } : {}),
      },
      responseType: "agent.skills.save_selection.response",
    });
  }

  async importLegacyAgentSkillsSelection(selection: AgentSkillSelection): Promise<{
    imported: boolean;
    selection: AgentSkillSelection;
  }> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      message: {
        type: "agent.skills.import_legacy_selection.request",
        requestId,
        selection,
      },
      responseType: "agent.skills.import_legacy_selection.response",
    });
  }

  async installDirectoryPlugin(
    path: string,
    id?: string,
    options?: {
      trusted?: boolean;
      enabled?: boolean;
      approval?: { trusted: true; version: string; capabilities: string[] };
    },
  ): Promise<PluginListItem> {
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "plugin.directory.install.request",
        requestId,
        path,
        ...(id ? { id } : {}),
        ...options,
      },
      responseType: "plugin.directory.install.response",
    });
    return payload.plugin;
  }

  async inspectDirectoryPlugin(path: string) {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "plugin.directory.inspect.request", requestId, path },
      responseType: "plugin.directory.inspect.response",
    });
  }

  async reloadPlugin(pluginId: string): Promise<PluginListItem> {
    return this.managePlugin("reload", pluginId);
  }

  async enablePlugin(pluginId: string): Promise<PluginListItem> {
    return this.managePlugin("enable", pluginId);
  }

  async disablePlugin(pluginId: string): Promise<PluginListItem> {
    return this.managePlugin("disable", pluginId);
  }

  async removePlugin(pluginId: string): Promise<void> {
    const requestId = this.createRequestId();
    await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "plugin.remove.request", requestId, pluginId },
      responseType: "plugin.remove.response",
    });
  }

  private async managePlugin(
    action: "reload" | "enable" | "disable",
    pluginId: string,
  ): Promise<PluginListItem> {
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: `plugin.${action}.request`, requestId, pluginId },
      responseType: `plugin.${action}.response`,
    });
    return payload.plugin;
  }

  async invokePluginRpc(
    pluginId: string,
    method: string,
    input: unknown,
    generation: number,
  ): Promise<unknown> {
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "plugin.rpc.invoke.request",
        requestId,
        pluginId,
        method,
        input,
        generation,
      },
      responseType: "plugin.rpc.invoke.response",
    });
    return payload.output;
  }

  async respondToPermissionAndWait(
    agentId: string,
    requestId: string,
    response: AgentPermissionResponse,
    timeout = 15000,
  ): Promise<AgentPermissionResolvedPayload> {
    const message = SessionInboundMessageSchema.parse({
      type: "agent_permission_response",
      agentId,
      requestId,
      response,
    });
    return this.sendRequest({
      requestId,
      message,
      timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent_permission_resolved") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        if (msg.payload.agentId !== agentId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  // ============================================================================
  // Waiting / Streaming Helpers
  // ============================================================================

  async waitForAgentUpsert(
    agentId: string,
    predicate: (snapshot: AgentSnapshotPayload) => boolean,
    timeout = 60000,
  ): Promise<AgentSnapshotPayload> {
    const deadline = Date.now() + timeout;
    const remainingTimeoutMs = () => Math.max(1, deadline - Date.now());
    const timeoutError = () => new Error(`Timed out waiting for agent ${agentId}`);
    const fetchAgentWithinDeadline = () =>
      this.fetchAgent({ agentId, timeout: remainingTimeoutMs() }).catch(() => null);

    const initialResult = await fetchAgentWithinDeadline();
    if (initialResult && predicate(initialResult.agent)) {
      return initialResult.agent;
    }
    if (Date.now() >= deadline) {
      throw timeoutError();
    }

    return await new Promise<AgentSnapshotPayload>((resolve, reject) => {
      let settled = false;
      let pollInFlight = false;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
      let unsubscribe: (() => void) | null = null;

      const finish = (
        result: { kind: "ok"; snapshot: AgentSnapshotPayload } | { kind: "error"; error: Error },
      ) => {
        if (settled) {
          return;
        }
        settled = true;
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
        if (result.kind === "ok") {
          resolve(result.snapshot);
          return;
        }
        reject(result.error);
      };

      const maybeResolve = (snapshot: AgentSnapshotPayload | null) => {
        if (!snapshot) {
          return false;
        }
        if (!predicate(snapshot)) {
          return false;
        }
        finish({ kind: "ok", snapshot });
        return true;
      };

      const poll = async () => {
        if (settled || pollInFlight) {
          return;
        }
        pollInFlight = true;
        try {
          const result = await fetchAgentWithinDeadline();
          maybeResolve(result?.agent ?? null);
        } finally {
          pollInFlight = false;
        }
      };

      unsubscribe = this.on("agent_update", (message) => {
        if (settled) {
          return;
        }
        if (message.payload.kind !== "upsert") {
          return;
        }
        const snapshot = message.payload.agent;
        if (snapshot.id !== agentId) {
          return;
        }
        maybeResolve(snapshot);
      });

      const remaining = Math.max(1, deadline - Date.now());
      timeoutTimer = setTimeout(() => {
        finish({
          kind: "error",
          error: timeoutError(),
        });
      }, remaining);

      pollTimer = setInterval(() => {
        void poll();
      }, 250);
      void poll();
    });
  }

  async quickAsk(input: {
    config: {
      provider: string;
      cwd: string;
      modeId?: string;
      model?: string;
      thinkingOptionId?: string;
      featureValues?: Record<string, unknown>;
    };
    selectedText: string;
    question: string;
    sourceAgentId?: string;
  }): Promise<string> {
    const payload = await this.sendCorrelatedSessionRequest({
      message: { type: "quick_ask_request", ...input },
      responseType: "quick_ask_response",
      timeout: 5 * 60_000,
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    if (!payload.answer) {
      throw new Error("AI returned an empty answer");
    }
    return payload.answer;
  }

  async waitForFinish(agentId: string, timeout = 60000): Promise<WaitForFinishResult> {
    const requestId = this.createRequestId();
    const hasTimeout = Number.isFinite(timeout) && timeout > 0;
    const message = SessionInboundMessageSchema.parse({
      type: "wait_for_finish_request",
      requestId,
      agentId,
      ...(hasTimeout ? { timeoutMs: timeout } : {}),
    });
    const payload = await this.sendCorrelatedRequest({
      requestId,
      message,
      responseType: "wait_for_finish_response",
      timeout: hasTimeout ? timeout + 5000 : 0,
      options: { skipQueue: true },
    });
    return {
      status: payload.status,
      final: payload.final,
      error: payload.error,
      lastMessage: payload.lastMessage,
    };
  }

  // ============================================================================
  // Terminals
  // ============================================================================

  subscribeTerminals(input: { cwd: string; workspaceId?: string }): void {
    this.terminalDirectorySubscriptions.set(terminalSubscriptionKey(input.cwd, input.workspaceId), {
      cwd: input.cwd,
      workspaceId: input.workspaceId,
    });
    if (!this.transport || this.connectionState.status !== "connected") {
      return;
    }
    this.sendSessionMessage({
      type: "subscribe_terminals_request",
      cwd: input.cwd,
      ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
    });
  }

  unsubscribeTerminals(input: { cwd: string; workspaceId?: string }): void {
    this.terminalDirectorySubscriptions.delete(
      terminalSubscriptionKey(input.cwd, input.workspaceId),
    );
    if (!this.transport || this.connectionState.status !== "connected") {
      return;
    }
    this.sendSessionMessage({
      type: "unsubscribe_terminals_request",
      cwd: input.cwd,
      ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
    });
  }

  async listTerminals(
    cwd?: string,
    requestId?: string,
    options?: { workspaceId?: string },
  ): Promise<ListTerminalsPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "list_terminals_request",
      ...(cwd === undefined ? {} : { cwd }),
      ...(options?.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: "list_terminals_response",
      options: { skipQueue: true },
    });
  }

  async createTerminal(
    cwd: string,
    name?: string,
    requestId?: string,
    options?: {
      agentId?: string;
      command?: string;
      args?: string[];
      workspaceId?: string;
      size?: { rows: number; cols: number };
    },
  ): Promise<CreateTerminalPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "create_terminal_request",
      cwd,
      name,
      agentId: options?.agentId,
      command: options?.command,
      args: options?.args,
      ...(options?.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
      ...(options?.size !== undefined ? { size: options.size } : {}),
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: "create_terminal_response",
      options: { skipQueue: true },
    });
  }

  async renameTerminal(input: RenameTerminalInput): Promise<RenameTerminalResult> {
    return this.sendCorrelatedSessionRequest({
      requestId: input.requestId,
      message: {
        type: "terminal.rename.request",
        terminalId: input.terminalId,
        title: input.title,
      },
      responseType: "terminal.rename.response",
    });
  }

  async subscribeTerminal(
    terminalId: string,
    optionsOrRequestId?:
      | { restore?: SubscribeTerminalRequest["restore"]; requestId?: string }
      | string,
  ): Promise<SubscribeTerminalPayload> {
    const restore = typeof optionsOrRequestId === "object" ? optionsOrRequestId.restore : undefined;
    const requestId =
      typeof optionsOrRequestId === "object" ? optionsOrRequestId.requestId : optionsOrRequestId;
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "subscribe_terminal_request",
      terminalId,
      requestId: resolvedRequestId,
      ...(restore ? { restore } : {}),
    });
    const payload = await this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: "subscribe_terminal_response",
      options: { skipQueue: true },
    });
    if (payload.error === null) {
      this.terminalStreams.setSlot(terminalId, payload.slot);
    }
    return payload;
  }

  unsubscribeTerminal(terminalId: string): void {
    this.terminalStreams.removeTerminal(terminalId);
    this.sendSessionMessage({
      type: "unsubscribe_terminal_request",
      terminalId,
    });
  }

  sendTerminalInput(terminalId: string, message: TerminalInput["message"]): void {
    const frame = this.terminalStreams.encodeInput(terminalId, message);
    if (frame) {
      this.sendBinaryFrame(frame);
      return;
    }
    this.sendSessionMessage({
      type: "terminal_input",
      terminalId,
      message,
    });
  }

  async killTerminal(terminalId: string, requestId?: string): Promise<KillTerminalPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "kill_terminal_request",
      terminalId,
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: "kill_terminal_response",
      options: { skipQueue: true },
    });
  }

  async closeItems(
    input: { agentIds?: string[]; terminalIds?: string[] },
    requestId?: string,
  ): Promise<CloseItemsPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "close_items_request",
      agentIds: input.agentIds ?? [],
      terminalIds: input.terminalIds ?? [],
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: "close_items_response",
      options: { skipQueue: true },
    });
  }

  async captureTerminal(
    terminalId: string,
    options?: { start?: number; end?: number; stripAnsi?: boolean },
    requestId?: string,
  ): Promise<CaptureTerminalPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "capture_terminal_request",
      terminalId,
      ...(options?.start === undefined ? {} : { start: options.start }),
      ...(options?.end === undefined ? {} : { end: options.end }),
      ...(options?.stripAnsi === undefined ? {} : { stripAnsi: options.stripAnsi }),
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: "capture_terminal_response",
      options: { skipQueue: true },
    });
  }

  async scheduleCreate(options: CreateScheduleOptions): Promise<ScheduleCreatePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "schedule/create",
        prompt: options.prompt,
        cadence: options.cadence,
        target: options.target,
        ...(options.name ? { name: options.name } : {}),
        ...(typeof options.maxRuns === "number" ? { maxRuns: options.maxRuns } : {}),
        ...(options.expiresAt ? { expiresAt: options.expiresAt } : {}),
        ...(typeof options.runOnCreate === "boolean" ? { runOnCreate: options.runOnCreate } : {}),
      },
      responseType: "schedule/create/response",
    });
  }

  async scheduleList(requestId?: string): Promise<ScheduleListPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "schedule/list",
      },
      responseType: "schedule/list/response",
    });
  }

  async scheduleInspect(options: InspectScheduleOptions): Promise<ScheduleInspectPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "schedule/inspect",
        scheduleId: options.id,
      },
      responseType: "schedule/inspect/response",
    });
  }

  async scheduleLogs(options: InspectScheduleOptions): Promise<ScheduleLogsPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "schedule/logs",
        scheduleId: options.id,
      },
      responseType: "schedule/logs/response",
    });
  }

  async schedulePause(options: InspectScheduleOptions): Promise<SchedulePausePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "schedule/pause",
        scheduleId: options.id,
      },
      responseType: "schedule/pause/response",
    });
  }

  async scheduleResume(options: InspectScheduleOptions): Promise<ScheduleResumePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "schedule/resume",
        scheduleId: options.id,
      },
      responseType: "schedule/resume/response",
    });
  }

  async scheduleDelete(options: InspectScheduleOptions): Promise<ScheduleDeletePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "schedule/delete",
        scheduleId: options.id,
      },
      responseType: "schedule/delete/response",
    });
  }

  async scheduleRunOnce(options: InspectScheduleOptions): Promise<ScheduleRunOncePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "schedule/run-once",
        scheduleId: options.id,
      },
      responseType: "schedule/run-once/response",
    });
  }

  async scheduleUpdate(options: UpdateScheduleOptions): Promise<ScheduleUpdatePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "schedule/update",
        scheduleId: options.id,
        ...(options.name !== undefined ? { name: options.name } : {}),
        ...(options.prompt !== undefined ? { prompt: options.prompt } : {}),
        ...(options.cadence !== undefined ? { cadence: options.cadence } : {}),
        ...(options.newAgentConfig !== undefined ? { newAgentConfig: options.newAgentConfig } : {}),
        ...(options.maxRuns !== undefined ? { maxRuns: options.maxRuns } : {}),
        ...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
      },
      responseType: "schedule/update/response",
    });
  }

  onTerminalStreamEvent(handler: (event: TerminalStreamEvent) => void): () => void {
    return this.terminalStreams.onEvent(handler);
  }

  async waitForTerminalStreamEvent(
    predicate: (event: TerminalStreamEvent) => boolean,
    timeout = 5000,
  ): Promise<TerminalStreamEvent> {
    return new Promise<TerminalStreamEvent>((resolve, reject) => {
      const timeoutHandle = setTimeout(() => {
        unsubscribe();
        reject(new Error(`Timeout waiting for terminal stream event (${timeout}ms)`));
      }, timeout);

      const unsubscribe = this.onTerminalStreamEvent((event) => {
        if (!predicate(event)) {
          return;
        }
        clearTimeout(timeoutHandle);
        unsubscribe();
        resolve(event);
      });
    });
  }

  // ============================================================================
  // Internals
  // ============================================================================

  private createRequestId(requestId?: string): string {
    return requestId ?? crypto.randomUUID();
  }

  getLastServerInfoMessage(): ServerInfoStatusPayload | null {
    return this.lastServerInfoMessage;
  }

  private requireHubRelationshipSupport(): void {
    // COMPAT(hubRelationship): added in v0.1.X, drop the gate when floor >= v0.1.X.
    if (this.lastServerInfoMessage?.features?.hubRelationship !== true) {
      throw new Error("Update the host to use Hub relationship management.");
    }
  }

  private requireDaemonConfigReloadSupport(): void {
    // COMPAT(daemonConfigReload): added in v0.4.0, remove gate after 2027-02-14.
    if (this.lastServerInfoMessage?.features?.daemonConfigReload !== true) {
      throw new Error("Update the host to reload daemon configuration.");
    }
  }

  private resolveTransportUrlForAttempt(): string {
    return this.config.url;
  }

  private sendHelloMessage(): void {
    if (!this.transport) {
      this.scheduleReconnect({
        reason: "Transport unavailable before hello",
        event: "HELLO_TRANSPORT_MISSING",
        reasonCode: "transport_error",
      });
      return;
    }

    this.advertisedGzipJsonMessages =
      supportsJsonCompression() &&
      this.config.capabilities?.[CLIENT_CAPS.gzipJsonMessages] !== false;
    try {
      this.sendJsonMessage("hello", "hello", {
        type: "hello",
        clientId: this.config.clientId,
        clientType: this.config.clientType ?? "cli",
        protocolVersion: 1,
        capabilities: {
          [CLIENT_CAPS.customModeIcons]: true,
          [CLIENT_CAPS.reasoningMergeEnum]: true,
          [CLIENT_CAPS.terminalReflowableSnapshot]: true,
          [CLIENT_CAPS.providerSubagents]: true,
          [CLIENT_CAPS.agentBtw]: true,
          [CLIENT_CAPS.projectUpdates]: true,
          [CLIENT_CAPS.compactProviderSnapshots]: true,
          [CLIENT_CAPS.chunkedJsonMessages]: true,
          ...this.config.capabilities,
          [CLIENT_CAPS.gzipJsonMessages]: this.advertisedGzipJsonMessages,
        },
        ...(this.config.appVersion ? { appVersion: this.config.appVersion } : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to send hello message";
      this.lastErrorValue = message;
      this.scheduleReconnect({
        reason: message,
        event: "HELLO_SEND_FAILED",
        reasonCode: "transport_error",
      });
    }
  }

  private disposeTransport(code = 1001, reason = "Reconnecting"): void {
    this.stopLivenessHeartbeat();
    this.cleanupTransport();
    if (this.transport) {
      try {
        this.transport.close(code, reason);
      } catch {
        // no-op
      }
      this.transport = null;
    }
  }

  private cleanupTransport(): void {
    this.resetConnectTimeout();
    if (this.pendingGenericTransportErrorTimeout) {
      clearTimeout(this.pendingGenericTransportErrorTimeout);
      this.pendingGenericTransportErrorTimeout = null;
    }
    for (const cleanup of this.transportCleanup) {
      try {
        cleanup();
      } catch {
        // no-op
      }
    }
    this.transportCleanup = [];
    this.transportValidationEpoch += 1;
    this.jsonMessageReassembler.reset();
    this.decodingTransportMessage = false;
    this.pendingTransportMessageHead = null;
    this.pendingTransportMessageTail = null;
    this.pendingTransportMessageBytes = 0;
    this.advertisedGzipJsonMessages = false;
    this.gzipJsonMessages = false;
    this.outboundJsonQueue = null;
  }

  private resetConnectTimeout(): void {
    if (!this.connectTimeout) {
      return;
    }
    clearTimeout(this.connectTimeout);
    this.connectTimeout = null;
  }

  private handleTransportMessage(data: unknown, transportEpoch: number): void {
    if (transportEpoch !== this.transportValidationEpoch) return;
    const rawData = data && typeof data === "object" && "data" in data ? data.data : data;
    if (this.decodingTransportMessage) {
      let byteLength: number;
      if (typeof rawData === "string") byteLength = rawData.length * 2;
      else if (typeof Blob !== "undefined" && rawData instanceof Blob) byteLength = rawData.size;
      else byteLength = asUint8Array(rawData)?.byteLength ?? 1;
      byteLength = Math.max(1, byteLength);
      if (this.pendingTransportMessageBytes + byteLength > MAX_PENDING_TRANSPORT_MESSAGE_BYTES) {
        this.failTransportMessage("WebSocket decoding backlog exceeded", false);
        return;
      }
      const pending: PendingTransportMessage = { data: rawData, byteLength, next: null };
      if (this.pendingTransportMessageTail) this.pendingTransportMessageTail.next = pending;
      else this.pendingTransportMessageHead = pending;
      this.pendingTransportMessageTail = pending;
      this.pendingTransportMessageBytes += byteLength;
      return;
    }
    this.processTransportMessage(rawData, transportEpoch);
  }

  private completeTransportMessage(
    buffer: string | Uint8Array | ArrayBuffer,
    transportEpoch: number,
  ): void {
    if (transportEpoch !== this.transportValidationEpoch) return;
    this.decodingTransportMessage = false;
    this.processTransportMessage(buffer, transportEpoch);
    while (
      transportEpoch === this.transportValidationEpoch &&
      !this.decodingTransportMessage &&
      this.pendingTransportMessageHead
    ) {
      const pending = this.pendingTransportMessageHead;
      this.pendingTransportMessageHead = pending.next;
      if (!pending.next) this.pendingTransportMessageTail = null;
      this.pendingTransportMessageBytes -= pending.byteLength;
      this.processTransportMessage(pending.data, transportEpoch);
    }
  }

  private processTransportMessage(rawData: unknown, transportEpoch: number): void {
    if (transportEpoch !== this.transportValidationEpoch) return;
    if (typeof Blob !== "undefined" && rawData instanceof Blob) {
      this.decodingTransportMessage = true;
      let decoded: Promise<ArrayBuffer>;
      try {
        decoded = rawData.arrayBuffer();
      } catch {
        this.failTransportMessage("Failed to decode WebSocket Blob", false);
        return;
      }
      void decoded.then(
        (buffer) => this.completeTransportMessage(buffer, transportEpoch),
        () => {
          if (transportEpoch !== this.transportValidationEpoch) return;
          this.failTransportMessage("Failed to decode WebSocket Blob", false);
        },
      );
      return;
    }

    const rawBytes = asUint8Array(rawData);
    if (rawBytes?.[0] === COMPRESSED_JSON_OPCODE) {
      if (!this.advertisedGzipJsonMessages) {
        this.failTransportMessage("Received unnegotiated compressed JSON");
        return;
      }
      this.decodingTransportMessage = true;
      void decompressJsonFrame(rawBytes).then(
        (decoded) => this.completeTransportMessage(decoded, transportEpoch),
        (error: unknown) => {
          if (transportEpoch !== this.transportValidationEpoch) return;
          this.failTransportMessage(
            error instanceof Error ? error.message : "Invalid compressed JSON",
          );
        },
      );
      return;
    }
    const isOpen = this.beginTraceSection(
      "paseo.ws.frame.inbound",
      describeInboundTransportFrame(rawData, rawBytes),
    );
    let traceEndDeferred = false;
    try {
      if (rawBytes && typeof rawData !== "string") {
        const result = this.tryHandleBinaryFrame(rawBytes, () => this.endTraceSection(isOpen));
        if (result !== null) {
          traceEndDeferred = result === "deferred";
          return;
        }
      }
      const payload = decodeMessageData(rawData);
      if (!payload) {
        return;
      }
      traceEndDeferred = this.handleJsonPayload(payload, rawBytes?.byteLength, () =>
        this.endTraceSection(isOpen),
      );
    } finally {
      if (!traceEndDeferred) this.endTraceSection(isOpen);
    }
  }

  private handleJsonPayload(
    payload: string,
    rawBytesLength: number | undefined,
    completeDeferredTrace: () => void,
    chunked = false,
  ): boolean {
    const bytes = rawBytesLength ?? payload.length;
    const startMs = perfNow();
    let parsedJson: unknown;
    const parseTraceOpen = this.beginTraceSection("paseo.ws.json.parse", {
      size: String(bytes),
    });
    try {
      parsedJson = JSON.parse(payload);
    } catch {
      if (chunked) this.failTransportMessage("Invalid chunked JSON payload");
      return false;
    } finally {
      this.endTraceSection(parseTraceOpen);
    }

    if (loadedWSOutboundMessageValidator) {
      this.handleParsedJsonPayload(parsedJson, bytes, startMs, loadedWSOutboundMessageValidator);
      return false;
    }

    const validationEpoch = this.transportValidationEpoch;
    void loadWSOutboundMessageValidator().then(
      (validate) => {
        try {
          if (validationEpoch !== this.transportValidationEpoch) return undefined;
          this.handleParsedJsonPayload(parsedJson, bytes, startMs, validate);
          return undefined;
        } finally {
          completeDeferredTrace();
        }
      },
      (error) => {
        try {
          if (validationEpoch !== this.transportValidationEpoch) return undefined;
          this.logger.warn(
            { error: error instanceof Error ? error.message : String(error) },
            "Message validator failed to load",
          );
          return undefined;
        } finally {
          completeDeferredTrace();
        }
      },
    );
    return true;
  }

  private handleParsedJsonPayload(
    parsedJson: unknown,
    bytes: number,
    startMs: number,
    validate: WSOutboundMessageValidator,
  ): void {
    let parsed = validate(parsedJson);
    if (!parsed.success) {
      const responseIdentity = extractCorrelatedResponseIdentity(parsedJson);
      const envelopeType =
        parsedJson != null &&
        typeof parsedJson === "object" &&
        "type" in parsedJson &&
        typeof parsedJson.type === "string"
          ? parsedJson.type
          : "unknown";
      const msgType = responseIdentity?.responseType ?? envelopeType;
      this.logger.warn({ msgType, error: parsed.error.message }, "Message validation failed");
      if (msgType === "fetch_agent_timeline_response") {
        parsed = recoverableTimelineResponse.safeParse(parsedJson);
      }
      if (!parsed.success) {
        if (responseIdentity) {
          this.rejectWaitersForRequestId(
            responseIdentity.requestId,
            new DaemonProtocolError(responseIdentity),
          );
        }
        return;
      }
    }

    this.consecutiveLivenessFailures = 0;

    if (parsed.data.type === "pong") {
      this.traceInstant("paseo.ws.message.inbound", {
        envelopeType: "pong",
        messageType: "pong",
      });
      this.resolvePingProbe();
      this.runtimeMetrics?.recordMessage("pong", bytes, perfNow() - startMs);
      return;
    }

    this.traceInstant("paseo.ws.message.inbound", {
      envelopeType: "session",
      messageType: parsed.data.message.type,
    });
    this.handleSessionMessage(parsed.data.message);
    const msgType = parsed.data.message.type;
    this.runtimeMetrics?.recordMessage(msgType, bytes, perfNow() - startMs);
    if (parsed.data.message.type === "agent_stream") {
      this.runtimeMetrics?.recordAgentStream(parsed.data.message.payload);
    }
  }

  private tryHandleBinaryFrame(
    rawBytes: Uint8Array,
    completeDeferredTrace: () => void,
  ): "handled" | "deferred" | null {
    if (rawBytes[0] === JSON_MESSAGE_CHUNK_OPCODE) {
      let completed: { json: string; byteLength: number } | null;
      try {
        const chunk = decodeJsonMessageChunk(rawBytes);
        if (!chunk) throw new Error("Invalid JSON message chunk");
        completed = this.jsonMessageReassembler.push(chunk);
      } catch {
        this.failTransportMessage("Invalid JSON message chunk sequence or UTF-8");
        return "handled";
      }
      this.consecutiveLivenessFailures = 0;
      this.runtimeMetrics?.recordBinaryFrame("other", rawBytes.byteLength, 0);
      if (!completed) return "handled";
      return this.handleJsonPayload(
        completed.json,
        completed.byteLength,
        completeDeferredTrace,
        true,
      )
        ? "deferred"
        : "handled";
    }
    const fileFrame = decodeFileTransferFrame(rawBytes);
    if (fileFrame) {
      this.traceInstant("paseo.ws.message.inbound", {
        envelopeType: "binary",
        messageType: "file",
        opcode: String(fileFrame.opcode),
      });
      this.consecutiveLivenessFailures = 0;
      this.handleFileTransferFrame(fileFrame);
      this.runtimeMetrics?.recordBinaryFrame("other", rawBytes.byteLength, 0);
      return "handled";
    }

    if (
      rawBytes[0] === FileTransferOpcode.FileBegin ||
      rawBytes[0] === FileTransferOpcode.FileEnd
    ) {
      // The decoder rejects malformed metadata (including invalid sizes) before returning an ID.
      // Recover only the length-prefixed ID so this read fails without waiting for an RPC timeout.
      const length = rawBytes[1];
      if (length > 0 && length <= rawBytes.byteLength - 2) {
        const requestId = new TextDecoder().decode(rawBytes.subarray(2, 2 + length));
        this.finishBinaryFileRead(requestId, "Invalid binary file transfer frame.");
      }
      return "handled";
    }

    const frame = decodeTerminalStreamFrame(rawBytes);
    if (!frame) {
      return null;
    }
    this.traceInstant("paseo.ws.message.inbound", {
      envelopeType: "binary",
      messageType: "terminal",
      opcode: String(frame.opcode),
    });
    this.consecutiveLivenessFailures = 0;
    const binaryStartMs = perfNow();
    this.terminalStreams.handleFrame(frame);
    let frameKind: "output" | "snapshot" | "other" = "other";
    if (frame.opcode === TerminalStreamOpcode.Output) {
      frameKind = "output";
    } else if (frame.opcode === TerminalStreamOpcode.Snapshot) {
      frameKind = "snapshot";
    } else if (frame.opcode === TerminalStreamOpcode.Restore) {
      frameKind = "output";
    }
    this.runtimeMetrics?.recordBinaryFrame(
      frameKind,
      rawBytes.byteLength,
      perfNow() - binaryStartMs,
    );
    return "handled";
  }

  private failTransportMessage(reason: string, protocolError = true): void {
    this.logger.warn({ reason }, "WebSocket message processing failed");
    this.disposeTransport(protocolError ? 1002 : 1001, reason);
    this.scheduleReconnect({
      reason,
      event: protocolError ? "PROTOCOL_ERROR" : "TRANSPORT_ERROR",
      reasonCode: protocolError ? "protocol_error" : "transport_error",
    });
  }

  private handleFileTransferFrame(frame: FileTransferFrame): void {
    const { requestId } = frame;
    const pending = this.pendingBinaryFileReads.get(requestId);
    if (!pending) return;
    const { maxBytes, transfer } = pending;

    if (frame.opcode === FileTransferOpcode.FileBegin) {
      const { size } = frame.metadata;
      if (transfer || !Number.isSafeInteger(size) || size < 0) {
        return this.finishBinaryFileRead(requestId, "Invalid binary file transfer header.");
      }
      if (maxBytes !== undefined && size > maxBytes) {
        return this.finishBinaryFileRead(requestId, FILE_TOO_LARGE_MESSAGE);
      }
      pending.transfer = {
        metadata: frame.metadata,
        received: 0,
        // Keep unbounded readFile compatible without allocating an arbitrarily large claimed size.
        buffer: size <= MAX_BINARY_FILE_BYTES ? new Uint8Array(size) : [],
      };
      pending.resetIdleTimeout?.();
      return;
    }

    if (!transfer) {
      return this.finishBinaryFileRead(requestId, "Missing binary file transfer header.");
    }
    const { buffer, received, metadata } = transfer;
    if (frame.opcode === FileTransferOpcode.FileChunk) {
      if (frame.payload.byteLength === 0) return;
      const next = received + frame.payload.byteLength;
      if (maxBytes !== undefined && next > maxBytes) {
        return this.finishBinaryFileRead(requestId, FILE_TOO_LARGE_MESSAGE);
      }
      if (next > metadata.size) {
        return this.finishBinaryFileRead(requestId, "Binary file size mismatch.");
      }
      if (buffer instanceof Uint8Array) buffer.set(frame.payload, received);
      else buffer.push(frame.payload);
      transfer.received = next;
      pending.resetIdleTimeout?.();
      return;
    }

    if (received !== metadata.size) {
      return this.finishBinaryFileRead(requestId, "Binary file size mismatch.");
    }
    pending.result = {
      bytes: buffer instanceof Uint8Array ? buffer : concatByteChunks(buffer, received),
      mime: metadata.mime,
      size: received,
      path: pending.path,
      kind: binaryFileKind(metadata.mime, metadata.encoding),
      modifiedAt: metadata.modifiedAt,
      revision: metadata.revision,
    };
    this.finishBinaryFileRead(requestId, null);
  }

  private finishBinaryFileRead(requestId: string, error: string | null): void {
    const pending = this.pendingBinaryFileReads.get(requestId);
    if (!pending) return;
    pending.transfer = undefined;
    this.handleSessionMessage({
      type: "file_explorer_response",
      payload: {
        cwd: pending.cwd,
        path: pending.path,
        mode: "file",
        directory: null,
        file: null,
        error,
        requestId,
      },
    });
  }

  private updateConnectionState(
    next: ConnectionState,
    metadata?: { event: string; reason?: string; reasonCode?: string },
  ): void {
    const previous = this.connectionState;
    this.connectionState = next;
    if (previous.status === "connected" && previous !== next) this.teamWatches.clear();
    const reasonFromNext =
      next.status === "disconnected" && typeof next.reason === "string" ? next.reason : null;
    const reason = metadata?.reason ?? reasonFromNext;
    const reasonCode = metadata?.reasonCode ?? toReasonCode(reason);
    this.logger.debug(
      {
        serverId: this.logServerId,
        clientIdHash: this.logClientIdHash,
        from: previous.status,
        to: next.status,
        event: metadata?.event ?? "STATE_UPDATE",
        connectionPath: this.logConnectionPath,
        generation: this.logGeneration,
        reasonCode,
        reason,
      },
      "DaemonClientTransition",
    );
    for (const listener of this.connectionListeners) {
      try {
        listener(next);
      } catch {
        // no-op
      }
    }
  }

  setReconnectEnabled(enabled: boolean): void {
    this.config = { ...this.config, reconnect: { ...this.config.reconnect, enabled } };
    this.providerSubagentSubscriptionWake?.();
  }

  private scheduleReconnect(input?: {
    reason?: string;
    event?: string;
    reasonCode?: string;
  }): void {
    this.cleanupTransport();
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    const wasDisposed = this.connectionState.status === "disposed";
    const reason = input?.reason;

    if (typeof reason === "string" && reason.trim().length > 0) {
      this.lastErrorValue = reason.trim();
    }

    // Clear all pending waiters and queued sends since the connection was lost
    // and responses from the previous connection will never arrive.
    this.clearWaiters(new Error(reason ?? "Connection lost"));
    this.rejectPendingSendQueue(new Error(reason ?? "Connection lost"));
    this.rejectPingProbe(new Error(reason ?? "Connection lost"));
    this.terminalStreams.clearSlots();
    this.lastServerInfoMessage = null;

    if (wasDisposed) {
      this.rejectConnect(new Error(reason ?? "Daemon client is disposed"));
      return;
    }
    this.emitDisconnectedStateForReconnect(reason, input);
    if (!this.shouldReconnect || this.config.reconnect?.enabled === false) {
      this.rejectConnect(new Error(reason ?? "Transport disconnected before connect"));
      return;
    }

    this.armReconnectTimer();
  }

  private emitDisconnectedStateForReconnect(
    reason: string | undefined,
    input: { reason?: string; event?: string; reasonCode?: string } | undefined,
  ): void {
    this.updateConnectionState(
      {
        status: "disconnected",
        ...(reason ? { reason } : {}),
      },
      {
        event: input?.event ?? "TRANSPORT_CLOSE",
        ...(reason ? { reason } : {}),
        ...(input?.reasonCode ? { reasonCode: input.reasonCode } : {}),
      },
    );
  }

  private armReconnectTimer(): void {
    const attempt = this.reconnectAttempt;
    const baseDelay = this.config.reconnect?.baseDelayMs ?? DEFAULT_RECONNECT_BASE_DELAY_MS;
    const maxDelay = this.config.reconnect?.maxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS;
    const delay = Math.min(baseDelay * 2 ** attempt, maxDelay);
    this.reconnectAttempt = attempt + 1;
    this.reconnectTimeout = setTimeout(() => {
      this.reconnectTimeout = null;
      if (!this.shouldReconnect) {
        return;
      }
      this.attemptConnect();
    }, delay);
  }

  private resolvePingProbe(): void {
    const probe = this.pingProbe;
    if (!probe) {
      return;
    }
    this.pingProbe = null;
    clearTimeout(probe.timeoutHandle);
    probe.resolve(perfNow() - probe.startedAt);
  }

  private clearPingProbe(): void {
    const probe = this.pingProbe;
    if (!probe) {
      return;
    }
    this.pingProbe = null;
    clearTimeout(probe.timeoutHandle);
  }

  private rejectPingProbe(error: Error): void {
    const probe = this.pingProbe;
    if (!probe) {
      return;
    }
    this.pingProbe = null;
    clearTimeout(probe.timeoutHandle);
    probe.reject(error);
  }

  private recordLivenessFailure(error: Error): void {
    this.consecutiveLivenessFailures += 1;
    if (this.consecutiveLivenessFailures < LIVENESS_FAILURE_RECONNECT_THRESHOLD) {
      return;
    }
    this.consecutiveLivenessFailures = 0;
    this.lastErrorValue = error.message;
    this.disposeTransport(1001, "Liveness check timed out");
    this.scheduleReconnect({
      reason: error.message,
      event: "LIVENESS_TIMEOUT",
      reasonCode: "liveness_timeout",
    });
  }

  private handleFileSessionMessage(msg: SessionOutboundMessage): void {
    if (msg.type === "file_explorer_response" || msg.type === "rpc_error") {
      // Stop accepting frames synchronously, before listeners run or the RPC promise resumes.
      this.pendingBinaryFileReads.delete(msg.payload.requestId);
    } else if (msg.type === "fs.file.update") {
      this.fileSubscriptions.get(msg.payload.subscriptionId)?.onUpdate(msg.payload.version);
    }
  }

  private handleSessionMessage(msg: SessionOutboundMessage): void {
    const consumerMessage = normalizeProviderSnapshotUpdateMessage(msg);

    if (consumerMessage.type === "status") {
      const serverInfo = parseServerInfoStatusPayload(consumerMessage.payload);
      if (serverInfo) {
        this.lastServerInfoMessage = serverInfo;
        this.gzipJsonMessages =
          this.advertisedGzipJsonMessages && serverInfo.features?.gzipJsonMessages === true;
        if (this.connectionState.status === "connecting") {
          this.resetConnectTimeout();
          this.reconnectAttempt = 0;
          this.updateConnectionState({ status: "connected" }, { event: "HELLO_SERVER_INFO" });
          this.startLivenessHeartbeat();
          this.resubscribeCheckoutDiffSubscriptions();
          this.resubscribeTerminalDirectorySubscriptions();
          this.resubscribeFileSubscriptions();
          if (serverInfo.features?.agentBtw && this.leasedTimelineSubscriptions.size > 0) {
            void this.updateTimelineSubscriptions().catch((error: unknown) => {
              this.logger.warn({ err: error }, "Side question resubscribe failed");
            });
          }
          if (this.providerSubagentParentLeases.size > 0) {
            void this.syncProviderSubagentSubscriptions().catch((error: unknown) => {
              this.logger.warn({ err: error }, "Provider subagent resubscribe failed");
            });
          }
          this.flushPendingSendQueue();
          this.resolveConnect();
        }
      }
    }

    if (consumerMessage.type === "terminal_stream_exit") {
      this.terminalStreams.removeTerminal(consumerMessage.payload.terminalId);
    }

    this.handleFileSessionMessage(consumerMessage);

    if (this.rawMessageListeners.size > 0) {
      for (const handler of this.rawMessageListeners) {
        try {
          handler(consumerMessage);
        } catch {
          // no-op
        }
      }
    }

    const handlers = this.messageHandlers.get(consumerMessage.type);
    if (handlers) {
      for (const handler of handlers) {
        try {
          handler(consumerMessage);
        } catch {
          // no-op
        }
      }
    }

    const event = this.toEvent(consumerMessage);
    if (event) {
      for (const handler of this.eventListeners) {
        handler(event);
      }
    }

    this.resolveWaiters(consumerMessage);
  }

  private resolveWaiters(msg: SessionOutboundMessage): void {
    for (const waiter of Array.from(this.waiters)) {
      const result = waiter.predicate(msg);
      if (result !== null) {
        this.waiters.delete(waiter);
        if (waiter.timeoutHandle) {
          clearTimeout(waiter.timeoutHandle);
        }
        waiter.resolve(result);
      }
    }
  }

  private rejectWaitersForRequestId(requestId: string, error: Error): void {
    for (const waiter of Array.from(this.waiters)) {
      if (waiter.requestId !== requestId) {
        continue;
      }
      this.waiters.delete(waiter);
      if (waiter.timeoutHandle) {
        clearTimeout(waiter.timeoutHandle);
      }
      waiter.reject(error);
    }
  }

  private clearWaiters(error: Error): void {
    for (const waiter of Array.from(this.waiters)) {
      if (waiter.timeoutHandle) {
        clearTimeout(waiter.timeoutHandle);
      }
      waiter.reject(error);
    }
    this.waiters.clear();
  }

  private toEvent(msg: SessionOutboundMessage): DaemonEvent | null {
    switch (msg.type) {
      case "visual_feedback.requests":
        return { type: "visual_feedback_requests", ...msg.payload };
      case "local_model.request":
        return { type: "local_model_request", ...msg.payload };
      case "local_model.cancel":
        return { type: "local_model_cancel", ...msg.payload };
      case "local_model.source.frame":
        return { type: "local_model_frame", ...msg.payload };
      case "agent_update":
        return {
          type: "agent_update",
          agentId: msg.payload.kind === "upsert" ? msg.payload.agent.id : msg.payload.agentId,
          payload: msg.payload,
        };
      case "workspace_update":
        return {
          type: "workspace_update",
          workspaceId: msg.payload.kind === "upsert" ? msg.payload.workspace.id : msg.payload.id,
          payload: msg.payload,
        };
      case "project.update":
        return { type: "project.update", payload: msg.payload };
      case "workspace_setup_progress":
        return {
          type: "workspace_setup_progress",
          workspaceId: msg.payload.workspaceId,
          payload: msg.payload,
        };
      case "agent_stream":
        return {
          type: "agent_stream",
          agentId: msg.payload.agentId,
          event: msg.payload.event,
          timestamp: msg.payload.timestamp,
          ...(typeof msg.payload.seq === "number" ? { seq: msg.payload.seq } : {}),
          ...(typeof msg.payload.epoch === "string" ? { epoch: msg.payload.epoch } : {}),
        };
      case "status":
        return { type: "status", payload: msg.payload };
      case "agent_deleted":
        return { type: "agent_deleted", agentId: msg.payload.agentId };
      case "agent_permission_request":
        return {
          type: "agent_permission_request",
          agentId: msg.payload.agentId,
          request: msg.payload.request,
        };
      case "agent_permission_resolved":
        return {
          type: "agent_permission_resolved",
          agentId: msg.payload.agentId,
          requestId: msg.payload.requestId,
          resolution: msg.payload.resolution,
        };
      case "providers_snapshot_update":
        return {
          type: "providers_snapshot_update",
          payload: msg.payload,
        };
      default:
        return null;
    }
  }

  private waitForWithCancel<T>(
    predicate: (msg: SessionOutboundMessage) => T | null,
    timeout = 30000,
    options?: WaitOptions,
  ): WaitHandle<T> {
    // Capture stack trace at call site, not inside setTimeout
    const timeoutError = new Error(`Timeout waiting for message (${timeout}ms)`);

    let waiter: Waiter<T> | null = null;
    let settled = false;
    let rejectFn: ((error: Error) => void) | null = null;

    const promise = new Promise<T>((resolve, reject) => {
      const wrappedResolve = (value: T) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const wrappedReject = (error: Error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      rejectFn = wrappedReject;

      const timeoutHandle =
        timeout > 0
          ? setTimeout(() => {
              if (waiter) {
                this.waiters.delete(waiter);
              }
              wrappedReject(timeoutError);
            }, timeout)
          : null;

      waiter = {
        predicate,
        resolve: wrappedResolve,
        reject: wrappedReject,
        timeoutHandle,
        requestId: options?.requestId,
      };
      this.waiters.add(waiter);
    });

    const cancel = (error: Error) => {
      if (settled) {
        return;
      }

      if (waiter) {
        this.waiters.delete(waiter);
        if (waiter.timeoutHandle) {
          clearTimeout(waiter.timeoutHandle);
        }
      }

      if (rejectFn) {
        rejectFn(error);
        return;
      }

      // Extremely unlikely: cancel called before the Promise executor ran.
      queueMicrotask(() => {
        if (!settled && rejectFn) {
          rejectFn(error);
        }
      });
    };

    return { promise, cancel };
  }
}

function resolveAgentConfig(options: CreateAgentRequestOptions): AgentSessionConfig {
  const {
    config,
    provider,
    cwd,
    env: _env,
    workspaceId: _workspaceId,
    initialPrompt: _initialPrompt,
    images: _images,
    git: _git,
    worktreeName: _worktreeName,
    requestId: _requestId,
    labels: _labels,
    onDispatched: _onDispatched,
    ...overrides
  } = options;

  const baseConfig: Partial<AgentSessionConfig> = {
    ...(provider ? { provider } : {}),
    ...(cwd ? { cwd } : {}),
    ...overrides,
  };

  const merged = config ? { ...baseConfig, ...config } : baseConfig;

  if (!merged.provider || !merged.cwd) {
    throw new Error("createAgent requires provider and cwd");
  }

  return {
    ...merged,
    provider: merged.provider,
    cwd: merged.cwd,
  };
}
