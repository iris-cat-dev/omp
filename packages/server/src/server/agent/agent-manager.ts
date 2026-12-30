import { ProxyPolicySchema, type ProxyPolicy } from "@omp-desktop/protocol/provider-config";
import type { AgentBtwEvent } from "@omp-desktop/protocol/agent-btw";
import { readOmpBtwCommand } from "./providers/omp/commands.js";
import { randomUUID } from "node:crypto";
import equal from "fast-deep-equal";
import {
  AgentGoalLimitsSchema,
  type AgentGoalAction,
  type AgentGoalLimits,
  type AgentGoalSnapshot,
  ListCommandsResponseSchema,
} from "@omp-desktop/protocol/messages";
import {
  isChoicePermissionRequest,
  type AgentAttentionNotificationData,
} from "@omp-desktop/protocol/agent-attention-notification";
import type {
  BackgroundProcess,
  BackgroundProcessOutput,
} from "@omp-desktop/protocol/background-processes";
import {
  RUNTIME_KEEP_LABEL,
  type AgentRuntimeRetention,
} from "@omp-desktop/protocol/runtime-resources";
import { resolve } from "node:path";
import { stat } from "node:fs/promises";
import {
  AGENT_LIFECYCLE_STATUSES,
  type AgentLifecycleStatus,
} from "@omp-desktop/protocol/agent-lifecycle";
import {
  getParentAgentIdFromLabels,
  hasOpenAgentTab,
  isDelegatedAgent,
  isOpenAgentTabLabel,
  PARENT_AGENT_ID_LABEL,
} from "@omp-desktop/protocol/agent-labels";
import {
  isTeamCodexModel,
  TEAM_SETUP_FEATURE_ID,
  TEAM_WORKER_FAST_MODE,
  TEAM_WORKER_LABEL,
  TeamSetupSchema,
} from "@omp-desktop/protocol/agent-team";
import type { Logger } from "pino";
import type {
  AgentUserMessageRewindStatus,
  ProviderOptions,
  ToolPolicy,
} from "@omp-desktop/protocol/agent-types";
import { z } from "zod";
import type { TerminalManager } from "../../terminal/terminal-manager.js";
import type { ImageGenerationRuntimeConfig } from "../daemon-config-store.js";

import {
  getAgentStreamEventTurnId,
  type AgentCapabilityFlags,
  type AgentClient,
  type AgentCreateSessionOptions,
  type AgentResumeSessionOptions,
  type AgentFeature,
  type AgentLaunchContext,
  type AgentSlashCommand,
  type AgentMode,
  type AgentModelDefinition,
  type AgentPermissionRequest,
  type AgentPermissionResponse,
  type AgentPermissionResult,
  type AgentPersistenceHandle,
  type AgentProviderNotice,
  type AgentPromptInput,
  type AgentInterruptReason,
  type AgentProvider,
  type AgentRunOptions,
  type AgentSteerOptions,
  type AgentRunResult,
  type AgentSession,
  type AgentSessionConfig,
  type SteerResult,
  type SteerUnavailableReason,
  type AgentStreamEvent,
  type AgentTimelineItem,
  type AgentUsage,
  type AgentRuntimeInfo,
  type ImportedTimelineEntry,
  type ImportableProviderSession,
  type ListImportableSessionsOptions,
} from "./agent-sdk-types.js";
import { buildArchivedAgentRecord, type ArchivedStoredAgentRecord } from "./agent-archive.js";
import type { StoredAgentRecord, AgentStorage } from "./agent-storage.js";
import type { AgentOwner } from "./agent-owner.js";
import {
  InMemoryAgentTimelineStore,
  type SeedAgentTimelineOptions,
} from "./agent-timeline-store.js";
import type {
  AgentTimelineFetchOptions,
  AgentTimelineFetchResult,
  AgentTimelineRow,
  AgentTimelineStore,
} from "./agent-timeline-store-types.js";
import {
  AGENT_STREAM_COALESCE_DEFAULT_WINDOW_MS,
  AgentStreamCoalescer,
} from "./agent-stream-coalescer.js";
import { limitAgentTimelineItemContent } from "./agent-timeline-content.js";
import {
  AgentRunState,
  type ForegroundTurnWaiter,
  type PendingForegroundRun,
  type TrackedAgentRun,
} from "./agent-run-state.js";
import { AgentRewindError, invokeRewindCapability, type RewindMode } from "./rewind/rewind.js";
import { isSystemInjectedEnvelope, restorePromptSource } from "./agent-prompt.js";
import { stripInternalPaseoMcpServer, withRuntimePaseoMcpServer } from "./runtime-mcp-config.js";
import { resolveCreateAgentTitles } from "./create-agent-title.js";
import { ensureAgentLoaded } from "./agent-loading.js";
import { startAgentRun } from "./agent-prompt.js";
import type {
  PaseoToolCatalog,
  PaseoToolCatalogFactory,
  PaseoToolDefinition,
} from "./tools/types.js";
import { OMP_FAST_MODE_FEATURE_ID } from "./providers/omp/agent.js";
import { isOmpRpcUiToolApproval } from "./providers/omp/rpc-ui-permission-mapper.js";
import { inspectOmpSessionHistoryAvailability } from "./providers/omp/session-descriptor.js";
import {
  createOmpWorkflowFeature,
  isOmpWorkflowSelection,
  migrateOmpWorkflowValues,
  normalizeOmpWorkflowSelection,
  OMP_WORKFLOW_FEATURE_ID,
  OMP_WORKFLOW_LOCALE_FEATURE_ID,
  OMP_WORKFLOW_RESUME_FROM,
  parseOmpWorkflowLocale,
  parseOmpWorkflowSelection,
  stripOmpDesktopTeamFeatureValues,
} from "./providers/omp/workflow-config.js";
import { createAntigravityWorkflowFeature } from "./providers/antigravity/team-mcp-bridge.js";
import { ProviderSubagentCoalescer } from "./provider-subagents/coalescer.js";
import {
  ProviderSubagentStore,
  type ProviderSubagentDescriptor,
  type ProviderSubagentInputEvent,
  type ProviderSubagentStoreEvent,
} from "./provider-subagents/store.js";
import { OMP_SDK_TEAM_ACCOUNT_REQUIRED } from "./providers/omp/sdk-host-protocol.js";
import { TEAM_SDK_REQUIRED, TEAM_WORKER_MANAGED, type TeamService } from "./team/service.js";
import type { TeamWorker } from "./team/store.js";
import { createTeamToolCatalog } from "./team/tools.js";
import type { PermissionOrigin } from "./team/approvals.js";

const RELOAD_SESSION_CLOSE_TIMEOUT_MS = 3_000;
const INTERRUPT_SESSION_TIMEOUT_MS = 15_000;
const IDLE_RUNTIME_TIMEOUT_MS = 5 * 60_000;
const TEAM_WORKER_IDLE_RUNTIME_TIMEOUT_MS = 30_000;
const IDLE_RUNTIME_RECHECK_MS = 30_000;
const CLOSED_TIMELINE_CACHE_BYTES = 32 * 1024 * 1024;
const STORED_AGENT_CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: false,
  supportsSessionPersistence: true,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: true,
  supportsRewindConversation: false,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
};

type TimeoutResult = "completed" | "timed_out";

function submittedPromptText(prompt: AgentPromptInput): string {
  if (typeof prompt === "string") {
    return prompt;
  }
  return prompt
    .flatMap((block) => (block.type === "text" && !("mimeType" in block) ? [block.text] : []))
    .join("\n")
    .trim();
}

function teamPredictionUser(
  provider: AgentProvider,
  text: string,
  options?: AgentRunOptions,
): string | undefined {
  if (provider !== "antigravity" || options?.sourceKind !== "user" || options.sourceAgentId) {
    return undefined;
  }
  return text.slice(-2000) || undefined;
}

export class AgentManagerShuttingDownError extends Error {
  constructor() {
    super("Agent manager is shutting down");
    this.name = "AgentManagerShuttingDownError";
  }
}

export class AgentRunCancellationError extends Error {
  readonly code: "agent_cancellation_unacknowledged" | "team_lead_cancellation_unacknowledged";

  constructor(
    agentId: string,
    action: "reload" | "replace" | "replace_team_lead" | "rewind" | "stop",
    detail?: string,
  ) {
    const leadOnly = action === "replace_team_lead";
    super(
      leadOnly
        ? `Could not confirm cancellation of Team leader ${agentId}'s turn. The message was not sent. Wait for the turn to settle, then retry.`
        : `Cannot ${action} agent ${agentId} because its active run cancellation was not acknowledged.${detail ? ` ${detail}.` : ""} Use the conversation's Recover runtime action, or kill_agent with force: true, to terminate only this runtime without deleting history. Completed side effects are not rolled back; inspect them before retrying.`,
    );
    this.code = leadOnly
      ? "team_lead_cancellation_unacknowledged"
      : "agent_cancellation_unacknowledged";
    this.name = "AgentRunCancellationError";
  }
}

class AgentRunAdmissionCancelledError extends Error {
  constructor(agentId: string) {
    super(`Agent ${agentId} stopped before work could be admitted`);
    this.name = "AgentRunAdmissionCancelledError";
  }
}

export class AgentRuntimeRetainedError extends Error {
  constructor(public readonly retention: AgentRuntimeRetention) {
    super(
      `Runtime cannot be unloaded: ${retention.reasons.map((reason) => reason.detail ?? reason.code).join(", ")}`,
    );
    this.name = "AgentRuntimeRetainedError";
  }
}

export type AgentRunCancellationResult =
  | { status: "not_running" }
  | { status: "settled" }
  | { status: "refused" };

type ManagedLaunchContext = AgentLaunchContext & { agentId: string };

interface NormalizeConfigOptions {
  resolveDefaultModel?: boolean;
  env?: Record<string, string>;
}

interface TimeoutOptions {
  operation: Promise<void>;
  timeoutMs: number;
  onLateError?: (error: unknown) => void;
}

function formatProviderList(providers: readonly string[]): string {
  return providers.length > 0 ? providers.join(", ") : "none";
}

function isProviderSubagentReadOnly(subagent: ProviderSubagentDescriptor): boolean {
  return subagent.provider === "antigravity";
}

function buildStoredAgentConfig(record: StoredAgentRecord): AgentSessionConfig {
  const config: AgentSessionConfig = {
    provider: record.provider,
    cwd: record.cwd,
  };
  if (!record.config) {
    return config;
  }
  if (record.config.modeId != null) config.modeId = record.config.modeId;
  if (record.config.model != null) config.model = record.config.model;
  if (record.config.thinkingOptionId != null) {
    config.thinkingOptionId = record.config.thinkingOptionId;
  }
  if (record.config.featureValues != null) {
    config.featureValues = record.config.featureValues;
  }
  if (record.config.providerOptions != null) {
    config.providerOptions = record.config.providerOptions;
  }
  if (record.config.toolPolicy != null) config.toolPolicy = record.config.toolPolicy;
  if (record.config.systemPrompt != null) {
    config.systemPrompt = record.config.systemPrompt;
  }
  if (record.config.mcpServers != null) config.mcpServers = record.config.mcpServers;
  if (record.config.proxyPolicy !== undefined) config.proxyPolicy = record.config.proxyPolicy;
  if (record.config.sandbox) config.sandbox = { ...record.config.sandbox };
  return stripInternalPaseoMcpServer(config);
}

export { AGENT_LIFECYCLE_STATUSES, type AgentLifecycleStatus };
export type {
  AgentTimelineCursor,
  AgentTimelineFetchDirection,
  AgentTimelineFetchOptions,
  AgentTimelineFetchResult,
  AgentTimelineRow,
  AgentTimelineWindow,
} from "./agent-timeline-store-types.js";

export type AgentManagerEvent =
  | { type: "agent_state"; agent: ManagedAgent }
  | { type: "stored_agent_state"; record: StoredAgentRecord }
  | { type: "agent_deleted"; agentId: string; workspaceId: string | null; internal: boolean }
  | { type: "agent_btw"; agentId: string; event: AgentBtwEvent }
  | { type: "provider_subagent"; event: ProviderSubagentStoreEvent }
  | { type: "provider_subagents_reset"; parentAgentId: string }
  | {
      type: "agent_stream";
      agentId: string;
      event: AgentStreamEvent;
      seq?: number;
      contentVersion?: number;
      epoch?: string;
      timestamp?: string;
    };

export type AgentSubscriber = (event: AgentManagerEvent) => void;

export interface SubscribeOptions {
  agentId?: string;
  replayState?: boolean;
}

interface HydrateTimelineOptions {
  force?: boolean;
  broadcast?: boolean | (() => boolean);
}

export type ImportablePersistedAgentQueryOptions = ListImportableSessionsOptions & {
  /**
   * When set, only providers in this set are scanned, in addition to the
   * built-in importable allowlist + enabled + non-derived rules.
   */
  providerFilter?: Set<string>;
};

export interface ManagedImportableProviderSession extends ImportableProviderSession {
  provider: AgentProvider;
}

interface AgentAttentionOptions {
  windowsNotification?: AgentAttentionNotificationData["windowsNotification"];
  windowsOnly?: boolean;
  permissionRequest?: AgentPermissionRequest;
}

export type AgentAttentionCallback = (
  params: {
    agentId: string;
    provider: AgentProvider;
    reason: "finished" | "error" | "permission";
  } & AgentAttentionOptions,
) => void;

export type AgentArchivedCallback = (agentId: string) => Promise<void> | void;

export interface ProviderAvailability {
  provider: AgentProvider;
  available: boolean;
  error: string | null;
}

interface AgentManagerRescueTimeouts {
  reloadSessionCloseMs?: number;
  interruptSessionMs?: number;
}

interface ProviderEnabledFlag {
  enabled: boolean;
  derivedFromProviderId?: string | null;
  validateOptions?: (options: ProviderOptions | undefined) => ProviderOptions | undefined;
  applyOptions?: (
    config: AgentSessionConfig,
    options: ProviderOptions | undefined,
  ) => AgentSessionConfig;
  applyToolPolicy?: (
    config: AgentSessionConfig,
    toolPolicy: ToolPolicy | undefined,
  ) => AgentSessionConfig;
}
type ProviderEnabledMap = Partial<Record<AgentProvider, ProviderEnabledFlag>>;
type ProviderClientMap = Partial<Record<AgentProvider, AgentClient>>;

export interface CreateAgentOptions {
  labels?: Record<string, string>;
  initialPrompt?: string;
  env?: Record<string, string>;
  persistSession?: boolean;
  initialTitle?: string | null;
  // undefined is an explicit decision: the agent never appears in the sidebar.
  workspaceId: string | undefined;
  owner?: AgentOwner;
  sourceKind?: AgentRunOptions["sourceKind"];
  desktopTeamTicket?: object;
}

export class WorkspaceRootConflictError extends Error {
  constructor(
    public readonly workspaceId: string,
    public readonly existingAgentIds: readonly string[],
  ) {
    const rootLabel = existingAgentIds.length === 1 ? "root agent" : "root agents";
    super(
      `Workspace "${workspaceId}" already has an unarchived ${rootLabel}: ${existingAgentIds.join(", ")}. ` +
        "One workspace can have only one independent root conversation. " +
        "To create another independent conversation, call create_workspace first, then call " +
        "create_agent with the new workspaceId.",
    );
    this.name = "WorkspaceRootConflictError";
  }
}

export interface AgentManagerOptions {
  clients?: ProviderClientMap;
  providerDefinitions?: ProviderEnabledMap;
  idFactory?: () => string;
  registry?: AgentStorage;
  onAgentAttention?: AgentAttentionCallback;
  onWorkspaceStateMayHaveChanged?: (params: { cwd: string }) => void;
  durableTimelineStore?: AgentTimelineStore;
  terminalManager?: TerminalManager | null;
  mcpBaseUrl?: string;
  mcpAuthToken?: string;
  paseoToolsEnabled?: boolean;
  paseoToolCatalogFactory?: PaseoToolCatalogFactory;
  createAntigravityBrowserTools?: (agentId: string) => PaseoToolCatalog | undefined;
  getImageGenerationConfig?: () => ImageGenerationRuntimeConfig | null;
  appendSystemPrompt?: string;
  agentStreamCoalesceWindowMs?: number;
  /** OMP runtime inactivity timeout; zero disables automatic retirement. */
  idleRuntimeTimeoutMs?: number;
  /** Reloadable closed timelines only; active and memory-only sessions stay pinned. */
  closedTimelineCacheBytes?: number;
  rescueTimeouts?: AgentManagerRescueTimeouts;
  beforeSteerUnavailableFallback?: (input: {
    agentId: string;
    expectedTurnId: string;
  }) => Promise<void>;
  logger: Logger;
}

export interface ActiveTurnSteerDispatchOptions extends AgentSteerOptions {
  /** Replace the foreground turn when steering is unsupported. Defaults true. */
  replaceOnUnavailable?: boolean;
}

export type ActiveTurnSteerDispatchResult =
  | { status: "inactive" | "steered" }
  | { status: "unavailable"; reason: SteerUnavailableReason }
  | { status: "replaced"; iterator: AsyncGenerator<AgentStreamEvent> };

function stripSteerOptions(options?: ActiveTurnSteerDispatchOptions): AgentRunOptions | undefined {
  if (!options) return undefined;
  const { clearPendingPermissions: _, replaceOnUnavailable: _replace, ...runOptions } = options;
  return runOptions;
}

export interface WaitForAgentOptions {
  signal?: AbortSignal;
  waitForActive?: boolean;
}

export interface WaitForAgentResult {
  status: AgentLifecycleStatus;
  permission: AgentPermissionRequest | null;
  lastMessage: string | null;
}

export interface WaitForAgentStartOptions {
  signal?: AbortSignal;
}

type AttentionState =
  | { requiresAttention: false }
  | {
      requiresAttention: true;
      attentionReason: "finished" | "error" | "permission";
      attentionTimestamp: Date;
    };

function resolveInitialAttention(input: AttentionState | undefined): AttentionState {
  if (input == null || !input.requiresAttention) {
    return { requiresAttention: false };
  }
  return {
    requiresAttention: true,
    attentionReason: input.attentionReason,
    attentionTimestamp: new Date(input.attentionTimestamp),
  };
}

interface StreamEventFlags {
  shouldDispatchEvent: boolean;
  shouldNotifyWaiters: boolean;
}

type ActiveTurnTerminalDisposition = "closed_current" | "stale" | "untracked";

interface HandleStreamEventOptions {
  fromHistory?: boolean;
}

interface ManagedAgentBase {
  id: string;
  provider: AgentProvider;
  cwd: string;
  /**
   * Workspace this agent belongs to, stamped at creation. Independent of cwd:
   * cwd answers "where does it run", workspaceId answers "which workspace owns it".
   * Null/undefined for legacy agents created before ownership stamping.
   */
  workspaceId?: string;
  owner?: AgentOwner;
  capabilities: AgentCapabilityFlags;
  config: AgentSessionConfig;
  runtimeInfo?: AgentRuntimeInfo;
  runtimeRetention?: AgentRuntimeRetention;
  createdAt: Date;
  updatedAt: Date;
  availableModes: AgentMode[];
  features?: AgentFeature[];
  currentModeId: string | null;
  pendingPermissions: Map<string, AgentPermissionRequest>;
  bufferedPermissionResolutions: Map<
    string,
    Extract<AgentStreamEvent, { type: "permission_resolved" }>
  >;
  inFlightPermissionResponses: Set<string>;
  pendingReplacement: boolean;
  persistence: AgentPersistenceHandle | null;
  historyPrimed: boolean;
  lastUserMessageAt: Date | null;
  activeTurnId: string | null;
  activeTurnStartedAt: Date | null;
  workingIntent?: string;
  lastUsage?: AgentUsage;
  retainedUsage?: AgentUsage;
  lastError?: string;
  attention: AttentionState;
  foregroundTurnWaiters: Set<ForegroundTurnWaiter>;
  finalizedForegroundTurnIds: Set<string>;
  unsubscribeSession: (() => void) | null;
  /**
   * Internal agents are hidden from listings and don't trigger notifications.
   */
  internal?: boolean;
  /**
   * User-defined labels for categorizing agents (e.g., { surface: "workspace" }).
   */
  labels: Record<string, string>;
}

type ManagedAgentWithSession = ManagedAgentBase & {
  session: AgentSession;
};

type ManagedAgentInitializing = ManagedAgentWithSession & {
  lifecycle: "initializing";
  activeForegroundTurnId: null;
};

type ManagedAgentIdle = ManagedAgentWithSession & {
  lifecycle: "idle";
  activeForegroundTurnId: null;
};

type ManagedAgentRunning = ManagedAgentWithSession & {
  lifecycle: "running";
  activeForegroundTurnId: string | null;
};

type ManagedAgentError = ManagedAgentWithSession & {
  lifecycle: "error";
  activeForegroundTurnId: null;
  lastError: string;
};

type ManagedAgentClosed = ManagedAgentBase & {
  lifecycle: "closed";
  session: null;
  activeForegroundTurnId: null;
};

export type ManagedAgent =
  | ManagedAgentInitializing
  | ManagedAgentIdle
  | ManagedAgentRunning
  | ManagedAgentError
  | ManagedAgentClosed;

export interface AgentMetricsSnapshot {
  total: number;
  subscriptionCount: number;
  byLifecycle: Record<string, number>;
  withActiveForegroundTurn: number;
  timelineStats: {
    totalItems: number;
    maxItemsPerAgent: number;
  };
}

type ActiveManagedAgent =
  | ManagedAgentInitializing
  | ManagedAgentIdle
  | ManagedAgentRunning
  | ManagedAgentError;

type LiveManagedAgent = ActiveManagedAgent;
type AgentLabelPatch = Record<string, string | null>;

function attachManagedTurnIdentity(
  agent: ActiveManagedAgent,
  event: AgentStreamEvent,
  fromHistory: boolean,
): { event: AgentStreamEvent; turnId: string | undefined } {
  const existingTurnId = getAgentStreamEventTurnId(event);
  if (fromHistory || existingTurnId !== undefined) {
    return { event, turnId: existingTurnId };
  }
  const turnId = resolveLiveManagedTurnId(agent, event);
  if (event.type === "turn_started") {
    return { event: { ...event, turnId }, turnId };
  }
  if (
    event.type === "timeline" ||
    event.type === "turn_completed" ||
    event.type === "turn_failed" ||
    event.type === "turn_canceled"
  ) {
    return turnId ? { event: { ...event, turnId }, turnId } : { event, turnId };
  }
  return { event, turnId };
}

function resolveLiveManagedTurnId(
  agent: ActiveManagedAgent,
  event: AgentStreamEvent,
): string | undefined {
  switch (event.type) {
    case "turn_started":
      return agent.activeForegroundTurnId ?? agent.activeTurnId ?? `autonomous-${randomUUID()}`;
    case "turn_completed":
    case "turn_failed":
    case "turn_canceled":
      return agent.activeForegroundTurnId ?? agent.activeTurnId ?? undefined;
    case "timeline": {
      // Background plugin records carry a separately validated origin (or deliberately none).
      // Never infer ownership from whichever foreground turn happens to be active on delivery.
      if (event.item.type === "assistant_message" && event.item.customMessage) {
        return undefined;
      }
      if (
        event.item.type === "tool_call" &&
        event.item.detail?.type === "sub_agent" &&
        event.item.status !== "running"
      ) {
        return undefined;
      }
      // Live provider items belong to the foreground turn that owns their dispatch.
      // Provider history deliberately keeps absent IDs because it has no daemon turn identity.
      return agent.activeForegroundTurnId ?? agent.activeTurnId ?? undefined;
    }
    default:
      return undefined;
  }
}

function limitAgentStreamEventContent(event: AgentStreamEvent): AgentStreamEvent {
  return event.type === "timeline"
    ? { ...event, item: limitAgentTimelineItemContent(event.item) }
    : event;
}

interface WriteLabelsResult {
  record: StoredAgentRecord | null;
  live: boolean;
}

interface AgentMetadataPatch {
  title?: string;
  labels?: AgentLabelPatch;
}

const SYSTEM_ERROR_PREFIX = "[System Error]";

function attachPersistenceCwd(
  handle: AgentPersistenceHandle | null,
  cwd: string,
): AgentPersistenceHandle | null {
  if (!handle) {
    return null;
  }
  return {
    ...handle,
    metadata: {
      ...handle.metadata,
      cwd,
    },
  };
}

interface SubscriptionRecord {
  callback: AgentSubscriber;
  agentId: string | null;
}

interface SteerEventBarrier {
  events: AgentStreamEvent[];
}

const BUSY_STATUSES: Set<AgentLifecycleStatus> = new Set(["initializing", "running"]);
const AgentIdSchema = z.guid();

function isAgentBusy(status: AgentLifecycleStatus): boolean {
  return BUSY_STATUSES.has(status);
}

function isTurnTerminalEvent(event: AgentStreamEvent): boolean {
  return (
    event.type === "turn_completed" ||
    event.type === "turn_failed" ||
    event.type === "turn_canceled"
  );
}

function abortMessage(reason: unknown, fallbackMessage: string): string {
  if (typeof reason === "string") return reason;
  if (reason instanceof Error) return reason.message;
  return fallbackMessage;
}

function createAbortError(signal: AbortSignal | undefined, fallbackMessage: string): Error {
  const message = abortMessage(signal?.reason, fallbackMessage);
  return Object.assign(new Error(message), { name: "AbortError" });
}

function validateAgentId(agentId: string, source: string): string {
  const result = AgentIdSchema.safeParse(agentId);
  if (!result.success) {
    throw new Error(`${source}: agentId must be a UUID`);
  }
  return result.data;
}

function assertWorkerPersistence(
  existing: ManagedAgent | StoredAgentRecord,
  lead: ManagedAgent | StoredAgentRecord,
  worker: TeamWorker,
  resumeDefault: boolean,
): void {
  const provider = worker.provider ?? "omp";
  const { config, labels } = existing;
  const savedModel = provider === "omp" ? config?.model : (config?.model ?? null);
  if (
    labels[TEAM_WORKER_LABEL] !== lead.id ||
    labels[PARENT_AGENT_ID_LABEL] !== (worker.parentWorkerId ?? lead.id) ||
    existing.workspaceId !== lead.workspaceId ||
    existing.cwd !== lead.cwd ||
    existing.provider !== provider ||
    (!resumeDefault && savedModel !== worker.modelId) ||
    (provider === "antigravity" &&
      (config?.thinkingOptionId ?? null) !== (worker.thinkingOptionId ?? null))
  ) {
    throw new Error("Worker persistence does not match the Team assignment");
  }
}

function assertLabelPatchAllowed(
  agent: {
    labels: Record<string, string>;
    config?: { featureValues?: Record<string, unknown> | null } | null;
  },
  patch: AgentLabelPatch,
): void {
  if (Object.hasOwn(patch, TEAM_WORKER_LABEL)) throw new Error(TEAM_WORKER_MANAGED);
  if (
    Object.hasOwn(patch, PARENT_AGENT_ID_LABEL) &&
    (agent.labels[TEAM_WORKER_LABEL] ||
      agent.config?.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team")
  ) {
    throw new Error("Team roles cannot be changed through labels");
  }
}

function applyLabelPatch(
  labels: Record<string, string>,
  patch: AgentLabelPatch,
): Record<string, string> {
  const nextLabels = { ...labels };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete nextLabels[key];
    } else {
      nextLabels[key] = value;
    }
  }
  return nextLabels;
}

function buildExplicitTimelineSeedForRegister(
  now: Date,
  options:
    | {
        timeline?: AgentTimelineItem[];
        timelineRows?: AgentTimelineRow[];
        timelineNextSeq?: number;
        createdAt?: Date;
        updatedAt?: Date;
      }
    | undefined,
): SeedAgentTimelineOptions | null {
  const hasTimeline = Boolean(options?.timeline?.length);
  const hasTimelineRows = Boolean(options?.timelineRows?.length);
  const hasTimelineNextSeq = options?.timelineNextSeq !== undefined;
  if (!hasTimeline && !hasTimelineRows && !hasTimelineNextSeq) {
    return null;
  }
  return {
    items: options?.timeline,
    rows: options?.timelineRows,
    nextSeq: options?.timelineNextSeq,
    timestamp: (options?.updatedAt ?? options?.createdAt ?? now).toISOString(),
  };
}

function buildImportedTimelineRows(entries: readonly ImportedTimelineEntry[]): AgentTimelineRow[] {
  const rows: AgentTimelineRow[] = [];
  for (const entry of entries) {
    if (entry.item.type === "user_message" && isSystemInjectedEnvelope(entry.item.text)) {
      continue;
    }
    rows.push({
      seq: rows.length + 1,
      timestamp: entry.timestamp ?? new Date().toISOString(),
      item: limitAgentTimelineItemContent(entry.item),
    });
  }
  return rows;
}

function resolveImportedAgentTitle(
  config: AgentSessionConfig,
  timelineRows: readonly AgentTimelineRow[],
): string | null {
  const initialPrompt = getFirstUserMessageTextFromRows(timelineRows);
  if (!initialPrompt) {
    return null;
  }
  const { explicitTitle, provisionalTitle } = resolveCreateAgentTitles({
    configTitle: config.title,
    initialPrompt,
  });
  return explicitTitle ?? provisionalTitle ?? null;
}

function getFirstUserMessageTextFromRows(rows: readonly AgentTimelineRow[]): string | null {
  for (const row of rows) {
    const item = row.item;
    if (item.type !== "user_message") {
      continue;
    }
    const text = item.text.trim();
    if (text) {
      return text;
    }
  }
  return null;
}

function shouldDetachFromArchivedParent(
  parent: StoredAgentRecord,
  child: StoredAgentRecord,
): boolean {
  const isCrossWorkspace =
    parent.workspaceId !== undefined &&
    child.workspaceId !== undefined &&
    parent.workspaceId !== child.workspaceId;
  return isCrossWorkspace || hasOpenAgentTab(child.labels);
}

function detachedAgentLabelPatch(labels: Record<string, string>): AgentLabelPatch {
  const patch: AgentLabelPatch = { [PARENT_AGENT_ID_LABEL]: null };
  for (const label of Object.keys(labels)) {
    if (isOpenAgentTabLabel(label)) {
      patch[label] = null;
    }
  }
  return patch;
}

export class AgentManager {
  private readonly clients = new Map<AgentProvider, AgentClient>();
  private readonly providerEnabled = new Map<AgentProvider, boolean>();
  private readonly providerDefinitions = new Map<AgentProvider, ProviderEnabledFlag>();
  private readonly agents = new Map<string, LiveManagedAgent>();
  private readonly timelineStore = new InMemoryAgentTimelineStore();
  private readonly closedTimelineCache = new Map<
    string,
    { provider: AgentProvider; bytes: number }
  >();
  private readonly closedTimelineCacheBytes: number;
  private readonly providerSubagents = new ProviderSubagentStore();
  private readonly providerSubagentCoalescer: ProviderSubagentCoalescer;
  private readonly providerSubagentHistory = new WeakMap<AgentSession, Promise<void>>();
  private readonly providerSubagentReplayEvents = new Map<string, AgentStreamEvent[]>();
  private readonly agentsAwaitingInitialSnapshotPersist = new Set<string>();
  private readonly sessionEventTails = new Map<string, Promise<void>>();
  private readonly steerEventBarriers = new Map<string, SteerEventBarrier>();
  private readonly pendingPromptSources = new Map<string, Map<string, string>>();
  private readonly pendingPromptKinds = new Map<
    string,
    Map<string, "user" | "service" | "agent">
  >();
  private readonly foregroundMutationTails = new Map<string, Promise<void>>();
  private readonly runs = new AgentRunState();
  private readonly startingForegroundRunTokens = new Set<string>();
  private readonly stoppingAgentIds = new Map<string, number>();
  private readonly recoveryBlockedAgentIds = new Set<string>();
  private readonly stopEpochs = new Map<string, number>();
  private readonly subscribers = new Set<SubscriptionRecord>();
  private readonly idFactory: () => string;
  private readonly registry?: AgentStorage;
  private readonly durableTimelineStore?: AgentTimelineStore;
  private readonly durableTimelineWrites = new Map<
    string,
    {
      pending: Map<number, { row: AgentTimelineRow; insert: boolean }>;
      task: Promise<void>;
    }
  >();
  private readonly previousStatuses = new Map<string, AgentLifecycleStatus>();
  private readonly backgroundTasks = new Set<Promise<void>>();
  private readonly agentRegistrationTasks = new Map<Promise<void>, string | undefined>();
  private readonly inFlightAgentCloses = new Map<string, Promise<void>>();
  // Keep the detached snapshot addressable until close/reload finishes persisting
  // it, so reads during that gap update the same object as the final write.
  private readonly closingAgentSnapshots = new Map<string, ManagedAgentClosed>();
  private readonly lifecycleMutationTails = new Map<string, Promise<void>>();
  private readonly idleRuntimeTimers = new Map<string, NodeJS.Timeout>();
  private readonly idleRuntimeTimeoutMs: number;
  private readonly runtimeInventoryReasons = new Map<string, AgentRuntimeRetention["reasons"]>();
  private readonly runtimeInventoryRefreshes = new Map<string, Promise<void>>();
  private readonly agentStreamCoalescer: AgentStreamCoalescer;
  private readonly workspaceRootCreationTails = new Map<string, Promise<void>>();
  private mcpBaseUrl: string | null;
  private readonly mcpAuthToken: string | null;
  private paseoToolsEnabled = true;
  private teamService: TeamService | undefined;
  private paseoToolCatalogFactory: PaseoToolCatalogFactory | null = null;
  private readonly createAntigravityBrowserTools?: AgentManagerOptions["createAntigravityBrowserTools"];
  private readonly getImageGenerationConfig?: AgentManagerOptions["getImageGenerationConfig"];
  private appendSystemPrompt: string;
  private onAgentAttention?: AgentAttentionCallback;
  private onAgentArchived?: AgentArchivedCallback;
  private onWorkspaceStateMayHaveChanged?: (params: { cwd: string }) => void;
  private logger: Logger;
  private readonly rescueTimeouts: Required<AgentManagerRescueTimeouts>;
  private readonly beforeSteerUnavailableFallback?: AgentManagerOptions["beforeSteerUnavailableFallback"];
  private acceptingAgentRegistrations = true;

  constructor(options: AgentManagerOptions) {
    this.idFactory = options?.idFactory ?? (() => randomUUID());
    this.registry = options.registry;
    this.durableTimelineStore = options?.durableTimelineStore;
    this.closedTimelineCacheBytes = options.closedTimelineCacheBytes ?? CLOSED_TIMELINE_CACHE_BYTES;
    this.idleRuntimeTimeoutMs = options.idleRuntimeTimeoutMs ?? IDLE_RUNTIME_TIMEOUT_MS;
    this.onAgentAttention = options?.onAgentAttention;
    this.onWorkspaceStateMayHaveChanged = options?.onWorkspaceStateMayHaveChanged;
    this.mcpBaseUrl = options?.mcpBaseUrl ?? null;
    this.mcpAuthToken = options?.mcpAuthToken ?? null;
    this.configurePaseoTools(options);
    this.createAntigravityBrowserTools = options.createAntigravityBrowserTools;
    this.getImageGenerationConfig = options.getImageGenerationConfig;
    this.appendSystemPrompt = options.appendSystemPrompt ?? "";
    this.logger = options.logger.child({ module: "agent", component: "agent-manager" });
    this.rescueTimeouts = {
      reloadSessionCloseMs:
        options.rescueTimeouts?.reloadSessionCloseMs ?? RELOAD_SESSION_CLOSE_TIMEOUT_MS,
      interruptSessionMs:
        options.rescueTimeouts?.interruptSessionMs ?? INTERRUPT_SESSION_TIMEOUT_MS,
    };
    this.beforeSteerUnavailableFallback = options.beforeSteerUnavailableFallback;
    this.agentStreamCoalescer = new AgentStreamCoalescer({
      windowMs: options.agentStreamCoalesceWindowMs ?? AGENT_STREAM_COALESCE_DEFAULT_WINDOW_MS,
      timers: { setTimeout, clearTimeout },
      onFlush: ({ agentId, item, provider, turnId }) => {
        const event = this.recordAndDispatchTimelineItem(agentId, item, provider, turnId);
        this.notifyForegroundTurnWaiters(agentId, event);
      },
    });
    this.providerSubagentCoalescer = new ProviderSubagentCoalescer({
      windowMs: options.agentStreamCoalesceWindowMs ?? AGENT_STREAM_COALESCE_DEFAULT_WINDOW_MS,
      timers: { setTimeout, clearTimeout },
      onFlush: (parentAgentId, provider, event) => {
        const update = this.providerSubagents.apply(parentAgentId, provider, event);
        if (update) this.dispatch({ type: "provider_subagent", event: update });
      },
    });
    this.updateProviderRegistry({
      providerDefinitions: options.providerDefinitions ?? {},
      clients: options.clients ?? {},
    });
  }

  private configurePaseoTools(options: AgentManagerOptions): void {
    this.paseoToolsEnabled = options.paseoToolsEnabled ?? true;
    this.paseoToolCatalogFactory = options.paseoToolCatalogFactory ?? null;
  }

  bindTeamService(service: TeamService): void {
    this.teamService = service;
    service.bindRuntime({
      leaderModel: async (id) => {
        const lead = this.getAgent(id);
        return (
          lead?.runtimeInfo?.model ??
          lead?.config.model ??
          (await this.registry?.get(id))?.config?.model ??
          null
        );
      },
      leaderSpec: async (id) => {
        const live = this.getAgent(id);
        const stored = live ? null : await this.registry?.get(id);
        const provider = live?.provider ?? stored?.provider;
        if (provider !== "omp" && provider !== "antigravity") return null;
        return {
          provider,
          modelId: live?.runtimeInfo?.model ?? live?.config.model ?? stored?.config?.model ?? null,
          thinkingOptionId:
            live?.runtimeInfo?.thinkingOptionId ??
            live?.config.thinkingOptionId ??
            stored?.config?.thinkingOptionId ??
            null,
        };
      },
      isProviderAvailable: async (provider) => {
        if (provider === "omp") return this.supportsOmpTeamWorkflow();
        if (this.providerEnabled.get(provider) === false) return false;
        const client = this.clients.get(provider);
        return client ? client.isAvailable() : false;
      },
      supportsAccountSelection: () => this.supportsOmpTeamAccountSelection(),
      openWorker: async (ticket, worker) => {
        const registry = this.requireRegistry();
        const lead = this.getAgent(ticket.leadId) ?? (await registry.get(ticket.leadId));
        if (
          !lead?.workspaceId ||
          (lead.provider !== "omp" && lead.provider !== "antigravity") ||
          lead.config?.featureValues?.[OMP_WORKFLOW_FEATURE_ID] !== "team"
        )
          throw new Error("Team leader is no longer eligible");
        if (!service.hasWorkerTicket(worker.id, ticket))
          throw new Error("Team Worker launch expired");
        const workerProvider = worker.provider ?? "omp";
        const useDefault = workerProvider === "antigravity" && worker.modelId === null;
        const resumeDefault = useDefault && ticket.attempt > 1;
        const existing = this.getAgent(worker.id) ?? (await registry.get(worker.id));
        const parentId = worker.parentWorkerId ?? ticket.leadId;
        if (existing) assertWorkerPersistence(existing, lead, worker, resumeDefault);
        if (!service.hasWorkerTicket(worker.id, ticket))
          throw new Error("Team Worker launch expired");
        const createConfig: AgentSessionConfig =
          workerProvider === "antigravity"
            ? {
                provider: "antigravity",
                cwd: lead.cwd,
                ...(worker.modelId ? { model: worker.modelId } : {}),
                ...(worker.thinkingOptionId ? { thinkingOptionId: worker.thinkingOptionId } : {}),
                proxyPolicy: lead.config?.proxyPolicy,
              }
            : {
                provider: "omp",
                cwd: lead.cwd,
                modeId: "full",
                model: worker.modelId!,
                ...(worker.requestedSpeed && {
                  featureValues: {
                    [OMP_FAST_MODE_FEATURE_ID]: TEAM_WORKER_FAST_MODE[worker.requestedSpeed],
                  },
                }),
                ...(worker.thinkingOptionId ? { thinkingOptionId: worker.thinkingOptionId } : {}),
                proxyPolicy: lead.config?.proxyPolicy,
              };
        const agent = existing
          ? await ensureAgentLoaded(worker.id, {
              agentManager: this,
              agentStorage: registry,
              // Legacy Teams kept modelId null. Restore the last ACP choice before
              // session/load can replace it with today's default.
              modelId: resumeDefault ? (existing.runtimeInfo?.model ?? undefined) : undefined,
              logger: this.logger,
            })
          : await this.createAgent(createConfig, worker.id, {
              labels: {
                [PARENT_AGENT_ID_LABEL]: parentId,
                [TEAM_WORKER_LABEL]: ticket.leadId,
              },
              workspaceId: lead.workspaceId,
              persistSession: true,
              initialTitle: worker.name,
              desktopTeamTicket: ticket,
            });
        if (workerProvider === "omp" && agent.runtimeInfo?.model !== worker.modelId)
          throw new Error(`Worker did not start with its assigned model: ${worker.modelId}`);
        if (useDefault) {
          if (!service.hasWorkerTicket(worker.id, ticket))
            throw new Error("Team Worker launch expired");
          return { resolvedModelId: await this.pinAntigravityWorkerModel(worker.id) };
        }
        const { requestedSpeed, modelId } = worker;
        if (!requestedSpeed) return;
        const session = agent.session;
        if (workerProvider !== "omp" || !modelId || !session?.verifyTeamWorkerSpeed)
          throw new Error(`Cannot verify Worker speed: ${requestedSpeed}`);
        const verify = session.verifyTeamWorkerSpeed.bind(
          session,
          modelId,
          TEAM_WORKER_FAST_MODE[requestedSpeed],
        );
        await verify();
        return { verifySpeed: verify };
      },
      streamWorker: (ticket, assignment, brief) =>
        this.streamAgent(ticket.workerId, assignment, {
          sourceKind: "service",
          desktopTeamTicket: ticket,
          desktopTeamBrief: brief,
        }),
      busy: (id) => this.hasInFlightRun(id),
      review: async (id, prompt, ticket) => {
        await ensureAgentLoaded(id, {
          agentManager: this,
          agentStorage: this.requireRegistry(),
          logger: this.logger,
        });
        await startAgentRun(this, id, prompt, this.logger, {
          requireIdle: true,
          outOfBandCommands: false,
          runOptions: { sourceKind: "service", desktopTeamTicket: ticket },
        });
      },
      cancelTree: async (id) => (await this.cancelManagedRunTree(id, "user")).status,
    });
  }

  private async pinAntigravityWorkerModel(workerId: string): Promise<string | undefined> {
    const agent = this.requireSessionAgent(workerId);
    const model = agent.runtimeInfo?.model;
    if (!model || model === agent.config.model) return agent.config.model;

    // The CLI catalog may be missing, stale, or list a family rather than the
    // effective ACP variant. Keep both in-process reconnects and cold loads on it.
    await agent.session.setModel?.(model);
    agent.config.model = model;
    await this.persistSnapshot(agent);
    return model;
  }

  getTeamService(): TeamService | undefined {
    return this.teamService;
  }

  supportsOmpTeamWorkflow(): boolean {
    const client = this.clients.get("omp");
    return (
      !!this.teamService &&
      this.paseoToolsEnabled &&
      !!this.paseoToolCatalogFactory &&
      this.providerEnabled.get("omp") !== false &&
      client?.capabilities.supportsNativePaseoTools === true &&
      client.capabilities.supportsDesktopTeamWorkflow === true
    );
  }

  supportsOmpBtw(): boolean {
    return (
      this.providerEnabled.get("omp") !== false &&
      this.clients.get("omp")?.capabilities.supportsBtw === true
    );
  }

  supportsOmpTeamAccountSelection(): boolean {
    return (
      this.supportsOmpTeamWorkflow() &&
      this.clients.get("omp")?.capabilities.supportsDesktopTeamAccountSelection === true
    );
  }

  supportsAntigravityTeamWorkflow(): boolean {
    return (
      !!this.teamService &&
      this.providerEnabled.get("antigravity") !== false &&
      this.clients.has("antigravity")
    );
  }

  supportsTeamWorkflowForProvider(provider: string): boolean {
    if (provider === "omp") return this.supportsOmpTeamWorkflow();
    if (provider === "antigravity") return this.supportsAntigravityTeamWorkflow();
    return false;
  }
  private async assertNotTeamWorker(agentId: string): Promise<void> {
    const agent = this.agents.get(agentId) ?? (await this.registry?.get(agentId));
    if (agent?.labels?.[TEAM_WORKER_LABEL]) throw new Error(TEAM_WORKER_MANAGED);
  }

  registerClient(provider: AgentProvider, client: AgentClient): void {
    this.clients.set(provider, client);
  }

  /** Return only the selected client; inspection must not discover or activate a runtime. */
  getRegisteredClient(provider: AgentProvider): AgentClient | undefined {
    return this.clients.get(provider);
  }

  updateProviderRegistry(input: {
    providerDefinitions: ProviderEnabledMap;
    clients: ProviderClientMap;
  }): void {
    this.providerEnabled.clear();
    this.providerDefinitions.clear();
    for (const [provider, definition] of Object.entries(input.providerDefinitions)) {
      if (definition) {
        this.providerEnabled.set(provider, definition.enabled);
        this.providerDefinitions.set(provider, definition);
      }
    }

    this.clients.clear();
    for (const [provider, client] of Object.entries(input.clients)) {
      if (client) {
        this.clients.set(provider, client);
      }
    }
  }

  getRegisteredProviderIds(): AgentProvider[] {
    return Array.from(this.clients.keys());
  }

  setAgentAttentionCallback(callback: AgentAttentionCallback): void {
    this.onAgentAttention = callback;
  }

  setAgentArchivedCallback(callback: AgentArchivedCallback): void {
    this.onAgentArchived = callback;
  }

  setMcpBaseUrl(url: string | null): void {
    this.mcpBaseUrl = url;
  }

  prepareForShutdown(): void {
    this.acceptingAgentRegistrations = false;
    for (const timer of this.idleRuntimeTimers.values()) clearTimeout(timer);
    this.idleRuntimeTimers.clear();
  }

  setPaseoToolsEnabled(enabled: boolean): void {
    this.paseoToolsEnabled = enabled;
  }

  setPaseoToolCatalogFactory(factory: PaseoToolCatalogFactory | null): void {
    this.paseoToolCatalogFactory = factory;
  }

  /**
   * Capability token the daemon's own MCP clients must present to the Agent MCP
   * endpoint when a daemon password is configured. Read by the per-client
   * session to authenticate its own MCP connection. Stays in the daemon — never
   * sent to remote clients.
   */
  getMcpAuthToken(): string | null {
    return this.mcpAuthToken;
  }

  setAppendSystemPrompt(prompt: string | null | undefined): void {
    this.appendSystemPrompt = prompt ?? "";
  }

  public getMetricsSnapshot(): AgentMetricsSnapshot {
    const byLifecycle: Record<string, number> = {};
    let withActiveForegroundTurn = 0;
    let totalItems = 0;
    let maxItemsPerAgent = 0;

    for (const agent of this.agents.values()) {
      byLifecycle[agent.lifecycle] = (byLifecycle[agent.lifecycle] ?? 0) + 1;

      if (agent.activeForegroundTurnId !== null) {
        withActiveForegroundTurn++;
      }

      if (!this.timelineStore.has(agent.id)) {
        continue;
      }

      const len = this.timelineStore.getItems(agent.id).length;
      totalItems += len;
      if (len > maxItemsPerAgent) {
        maxItemsPerAgent = len;
      }
    }

    return {
      total: this.agents.size,
      subscriptionCount: this.subscribers.size,
      byLifecycle,
      withActiveForegroundTurn,
      timelineStats: {
        totalItems,
        maxItemsPerAgent,
      },
    };
  }

  private touchUpdatedAt(agent: ManagedAgent): Date {
    const nowMs = Date.now();
    const previousMs = agent.updatedAt.getTime();
    const nextMs = nowMs > previousMs ? nowMs : previousMs + 1;
    const next = new Date(nextMs);
    agent.updatedAt = next;
    return next;
  }

  private nextStoredUpdatedAt(record: StoredAgentRecord): string {
    const previousMs = Date.parse(record.updatedAt);
    const nowMs = Date.now();
    const nextMs = nowMs > previousMs ? nowMs : previousMs + 1;
    return new Date(nextMs).toISOString();
  }

  hasInFlightRun(agentId: string): boolean {
    const agent = this.agents.get(agentId);
    if (!agent) {
      return false;
    }

    return (
      agent.lifecycle === "running" ||
      Boolean(agent.activeTurnId) ||
      Boolean(agent.activeForegroundTurnId) ||
      this.runs.hasRun(agentId)
    );
  }

  subscribe(callback: AgentSubscriber, options?: SubscribeOptions): () => void {
    const targetAgentId =
      options?.agentId == null ? null : validateAgentId(options.agentId, "subscribe");
    const record: SubscriptionRecord = {
      callback,
      agentId: targetAgentId,
    };
    this.subscribers.add(record);

    if (options?.replayState !== false) {
      if (record.agentId) {
        const agent = this.agents.get(record.agentId);
        if (agent) {
          callback({
            type: "agent_state",
            agent: { ...agent },
          });
        }
      } else {
        // For global subscribers, skip internal agents during replay
        for (const agent of this.agents.values()) {
          if (agent.internal) {
            continue;
          }
          callback({
            type: "agent_state",
            agent: { ...agent },
          });
        }
      }
    }

    return () => {
      this.subscribers.delete(record);
    };
  }

  subscriptionCount(): number {
    return this.subscribers.size;
  }

  listAgents(options: { includeInternal?: boolean } = {}): ManagedAgent[] {
    const agents: ManagedAgent[] = [];
    for (const agent of this.agents.values()) {
      if (options.includeInternal !== true && agent.internal) continue;
      const snapshot = { ...agent };
      snapshot.runtimeRetention = this.buildRuntimeRetention(agent);
      agents.push(snapshot);
    }
    return agents;
  }

  async listImportableSessions(
    options?: ImportablePersistedAgentQueryOptions,
  ): Promise<ManagedImportableProviderSession[]> {
    const providerEntries = Array.from(this.clients.entries()).filter(
      ([provider, client]) =>
        client.capabilities.supportsSessionListing &&
        !!client.listImportableSessions &&
        this.isProviderImportable(provider, options?.providerFilter),
    );
    const sessionLists = await Promise.all(
      providerEntries.map(async ([provider, client]) => {
        try {
          return (
            await client.listImportableSessions!({
              limit: options?.limit,
              cwd: options?.cwd,
            })
          ).map((session) => Object.assign(session, { provider }));
        } catch (error) {
          this.logger.warn(
            { err: error, provider },
            "Failed to list importable sessions for provider",
          );
          return [];
        }
      }),
    );
    const sessions: ManagedImportableProviderSession[] = sessionLists.flat();

    sessions.sort((a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime());
    return options?.limit === null ? sessions : sessions.slice(0, options?.limit ?? 20);
  }

  private isProviderImportable(
    provider: AgentProvider,
    providerFilter: Set<string> | undefined,
  ): boolean {
    if (this.providerEnabled.get(provider) === false) {
      return false;
    }
    if (providerFilter && !providerFilter.has(provider)) {
      return false;
    }
    return true;
  }

  async listProviderAvailability(): Promise<ProviderAvailability[]> {
    return Promise.all(
      Array.from(this.clients.keys()).map((provider) => this.getProviderAvailability(provider)),
    );
  }

  async getProviderAvailability(provider: AgentProvider): Promise<ProviderAvailability> {
    const client = this.clients.get(provider);
    if (!client) {
      return {
        provider,
        available: false,
        error: `No client registered for provider '${provider}'`,
      };
    }

    try {
      const available = await client.isAvailable();
      return {
        provider,
        available,
        error: null,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn({ err: error, provider }, "Failed to check provider availability");
      return {
        provider,
        available: false,
        error: message,
      };
    }
  }

  async listDraftCommands(config: AgentSessionConfig): Promise<AgentSlashCommand[]> {
    const normalizedConfig = await this.normalizeConfig(config, { resolveDefaultModel: false });
    const client = this.requireClient(normalizedConfig.provider);
    const stored = await this.findStoredInspection(normalizedConfig, "commands");
    if (stored) {
      return ListCommandsResponseSchema.shape.payload.shape.commands.parse(
        stored.persistence?.metadata?.commands,
      );
    }
    if (client.listCommands) return client.listCommands(normalizedConfig);
    throw new Error(
      `Command metadata is unavailable for ${normalizedConfig.provider}. Start or resume a session explicitly to refresh commands.`,
    );
  }

  private canUseDraftTeamWorkflow(
    config: AgentSessionConfig,
    options?: { allowTeam?: boolean },
  ): boolean {
    return Boolean(
      options?.allowTeam &&
      this.supportsTeamWorkflowForProvider(config.provider) &&
      !config.sandbox &&
      !config.internal,
    );
  }

  private applyDraftTeamWorkflowFeature(
    features: AgentFeature[],
    config: AgentSessionConfig,
    options?: { allowTeam?: boolean },
  ): AgentFeature[] {
    if (!this.canUseDraftTeamWorkflow(config, options)) return features;
    return features.map((feature) =>
      feature.type === "select" && feature.id === OMP_WORKFLOW_FEATURE_ID
        ? createOmpWorkflowFeature(
            config.featureValues?.[OMP_WORKFLOW_FEATURE_ID],
            feature.options.some(({ id }) => id === "plan"),
            true,
          )
        : feature,
    );
  }

  async listDraftFeatures(
    config: AgentSessionConfig,
    options?: { allowTeam?: boolean; scope?: "all" | "base" },
  ): Promise<AgentFeature[]> {
    const scope = options?.scope ?? "all";
    const normalizedConfig = await this.normalizeConfig(config, { resolveDefaultModel: false });
    const client = this.requireClient(normalizedConfig.provider);
    if (normalizedConfig.provider === "antigravity") {
      const teamAvailable = this.canUseDraftTeamWorkflow(normalizedConfig, options);
      return [
        createAntigravityWorkflowFeature(
          normalizedConfig.featureValues?.[OMP_WORKFLOW_FEATURE_ID],
          teamAvailable,
        ),
      ];
    }
    if (scope === "base") {
      if (client.listBaseFeatures) {
        const baseFeatures = await client.listBaseFeatures(normalizedConfig);
        return this.applyDraftTeamWorkflowFeature(baseFeatures, normalizedConfig, options);
      }
      if (normalizedConfig.provider === "omp") {
        return [
          createOmpWorkflowFeature(
            normalizedConfig.featureValues?.[OMP_WORKFLOW_FEATURE_ID],
            false,
            this.canUseDraftTeamWorkflow(normalizedConfig, options),
            !normalizedConfig.sandbox && !normalizedConfig.internal,
          ),
        ];
      }
      return [];
    }
    if (normalizedConfig.provider !== "omp") {
      const stored = await this.findStoredInspection(normalizedConfig, "features");
      if (stored?.features) return stored.features;
    }
    if (client.listFeatures) {
      const features = await client.listFeatures(normalizedConfig);
      return this.applyDraftTeamWorkflowFeature(features, normalizedConfig, options);
    }
    throw new Error(
      `Feature metadata is unavailable for ${normalizedConfig.provider}. Start or resume a session explicitly to refresh capabilities.`,
    );
  }

  private async findStoredInspection(
    config: AgentSessionConfig,
    kind: "commands" | "features",
  ): Promise<StoredAgentRecord | null> {
    if (!this.registry) return null;
    let latest: StoredAgentRecord | null = null;
    for (const record of await this.registry.list()) {
      if (!this.matchesStoredInspectionConfig(record, config)) continue;
      if (
        kind === "features" &&
        config.featureValues !== undefined &&
        !equal(record.config?.featureValues ?? {}, config.featureValues)
      )
        continue;
      const available =
        kind === "features"
          ? record.features !== undefined
          : ListCommandsResponseSchema.shape.payload.shape.commands.safeParse(
              record.persistence?.metadata?.commands,
            ).success;
      if (available && (!latest || record.updatedAt > latest.updatedAt)) latest = record;
    }
    return latest;
  }

  private matchesStoredInspectionConfig(
    record: StoredAgentRecord,
    config: AgentSessionConfig,
  ): boolean {
    return !(
      record.internal ||
      record.provider !== config.provider ||
      record.cwd !== config.cwd ||
      (record.config?.model ?? null) !== (config.model ?? null) ||
      (record.config?.modeId ?? record.lastModeId ?? null) !== (config.modeId ?? null) ||
      (record.config?.thinkingOptionId ?? null) !== (config.thinkingOptionId ?? null)
    );
  }

  private copyAgentWithRuntimeRetention(agent: ManagedAgent): ManagedAgent {
    return { ...agent, runtimeRetention: this.buildRuntimeRetention(agent) };
  }

  getAgent(id: string): ManagedAgent | null {
    const agent = this.agents.get(id);
    return agent ? this.copyAgentWithRuntimeRetention(agent) : null;
  }

  async waitForAgentClose(agentId: string): Promise<void> {
    await this.inFlightAgentCloses?.get(agentId)?.catch(() => undefined);
  }

  getTimeline(id: string): AgentTimelineItem[] {
    this.requireAgent(id);
    return this.timelineStore.getItems(id);
  }

  async getTimelineRows(id: string): Promise<AgentTimelineRow[]> {
    this.requireAgent(id);
    if (this.durableTimelineStore) {
      await this.durableTimelineWrites.get(id)?.task;
      return await this.durableTimelineStore.getCommittedRows(id);
    }
    return this.timelineStore.getRows(id);
  }

  fetchTimeline(id: string, options?: AgentTimelineFetchOptions): AgentTimelineFetchResult {
    if (!this.hasRetainedAntigravityTimeline(id)) this.requireAgent(id);
    return this.timelineStore.fetch(id, options);
  }

  hasRetainedAntigravityTimeline(id: string): boolean {
    return this.closedTimelineCache.get(id)?.provider === "antigravity";
  }

  async listPersistedBackgroundProcesses(
    record: StoredAgentRecord,
  ): Promise<BackgroundProcess[] | null> {
    await this.waitForAgentClose(record.id);
    if (this.agents.has(record.id) || record.internal || record.archivedAt || !record.persistence) {
      return null;
    }
    const client = this.clients.get(record.provider);
    if (!client?.listPersistedBackgroundProcesses) return null;
    const processes = await client.listPersistedBackgroundProcesses(record.persistence, record.cwd);
    if (this.agents.has(record.id)) return null;
    for (const entry of processes) {
      entry.ownerAgentId = entry.scope === "agent" ? record.id : null;
    }
    return processes;
  }

  async listBackgroundProcesses(agentId: string): Promise<BackgroundProcess[]> {
    const agent = this.requirePublicAgent(agentId);
    const processes = (await agent.session?.listBackgroundProcesses?.()) ?? [];
    for (const entry of processes) {
      entry.ownerAgentId = entry.scope === "agent" ? agentId : null;
    }
    return processes;
  }

  async getBackgroundProcessOutput(
    agentId: string,
    processId: string,
    cursor?: number,
  ): Promise<BackgroundProcessOutput> {
    const agent = this.requirePublicAgent(agentId);
    if (!agent.session?.getBackgroundProcessOutput) {
      throw new Error("Background process output is unavailable");
    }
    return agent.session.getBackgroundProcessOutput(processId, cursor);
  }
  async stopBackgroundProcess(agentId: string, processId: string): Promise<boolean> {
    await this.assertNotTeamWorker(agentId);
    const agent = this.requirePublicAgent(agentId);
    if (!agent.session?.stopBackgroundProcess) {
      throw new Error("Background process cannot be stopped");
    }
    return agent.session.stopBackgroundProcess(processId);
  }

  async stopAllBackgroundProcesses(agentId: string): Promise<number> {
    await this.assertNotTeamWorker(agentId);
    const agent = this.requirePublicAgent(agentId);
    return (await agent.session?.stopAllBackgroundProcesses?.()) ?? 0;
  }

  listProviderSubagents(parentAgentId: string): ProviderSubagentDescriptor[] {
    this.requirePublicAgent(parentAgentId);
    return this.providerSubagents.list(parentAgentId);
  }

  listProviderSubagentActivity(): ProviderSubagentDescriptor[] {
    const publicParentIds = new Set(
      Array.from(this.agents.values())
        .filter((agent) => !agent.internal)
        .map((agent) => agent.id),
    );
    return this.providerSubagents
      .listAll()
      .filter((subagent) => publicParentIds.has(subagent.parentAgentId));
  }

  getProviderSubagent(
    parentAgentId: string,
    subagentId: string,
  ): ProviderSubagentDescriptor | null {
    this.requirePublicAgent(parentAgentId);
    return this.providerSubagents.get(parentAgentId, subagentId);
  }

  async cancelProviderSubagent(parentAgentId: string, subagentId: string): Promise<void> {
    await this.cancelProviderSubagentBeforeDeadline(
      parentAgentId,
      subagentId,
      Date.now() + this.rescueTimeouts.interruptSessionMs,
    );
  }

  private async cancelProviderSubagentBeforeDeadline(
    parentAgentId: string,
    subagentId: string,
    deadline: number,
  ): Promise<void> {
    const parent = this.requirePublicAgent(parentAgentId, true);
    const child = this.providerSubagents.get(parentAgentId, subagentId);
    if (!child) throw new Error(`Subagent ${subagentId} does not belong to agent ${parentAgentId}`);
    if (isProviderSubagentReadOnly(child)) {
      throw new Error("Antigravity native subagents are read-only and cannot be stopped directly");
    }
    if (child.status !== "running") return;
    if (!parent.session?.cancelProviderSubagent) {
      throw new Error("Stopping native OMP subagents requires OMP v18.4.9 or newer");
    }
    let cancelled = false;
    const cancellation = await this.waitWithTimeout({
      operation: (async () => {
        cancelled = await parent.session!.cancelProviderSubagent!(subagentId);
      })(),
      timeoutMs: Math.max(0, deadline - Date.now()),
      onLateError: (error) => {
        this.logger.warn(
          { err: error, parentAgentId, subagentId },
          "Native child stop failed after timeout",
        );
      },
    });
    if (cancellation === "timed_out") {
      throw new AgentRunCancellationError(
        parentAgentId,
        "stop",
        `Subagent ${subagentId} cancellation was not acknowledged`,
      );
    }
    if (cancelled && this.providerSubagents.get(parentAgentId, subagentId)?.status === "running") {
      this.applyProviderSubagentEvent(parentAgentId, child.provider, {
        type: "upsert",
        id: subagentId,
        status: "canceled",
      });
    }
    const drained = await this.waitWithTimeout({
      operation: this.drainSessionEvents(parentAgentId),
      timeoutMs: Math.max(0, deadline - Date.now()),
    });
    if (drained === "timed_out") {
      throw new AgentRunCancellationError(
        parentAgentId,
        "stop",
        `Subagent ${subagentId} cancellation events did not settle`,
      );
    }
    if (!cancelled && this.providerSubagents.get(parentAgentId, subagentId)?.status === "running") {
      throw new AgentRunCancellationError(
        parentAgentId,
        "stop",
        `Subagent ${subagentId} is still running after cancellation`,
      );
    }
  }

  fetchProviderSubagentTimeline(
    parentAgentId: string,
    subagentId: string,
    options?: AgentTimelineFetchOptions,
  ): AgentTimelineFetchResult {
    this.requirePublicAgent(parentAgentId);
    return this.providerSubagents.fetchTimeline(parentAgentId, subagentId, options);
  }

  hasPendingAgentRegistrations(workspaceId: string): boolean {
    for (const owner of this.agentRegistrationTasks.values()) {
      if (owner === undefined || owner === workspaceId) return true;
    }
    return false;
  }

  async createAgent(
    config: AgentSessionConfig,
    agentId: string | undefined,
    options: CreateAgentOptions,
  ): Promise<ManagedAgent> {
    const admission = this.captureRunAdmission(getParentAgentIdFromLabels(options.labels));
    return this.trackAgentRegistrationOperation(
      this.createAgentWithWorkspaceRootGuard(config, agentId, options, admission),
      options.workspaceId,
    );
  }

  private async createAgentWithWorkspaceRootGuard(
    config: AgentSessionConfig,
    agentId: string | undefined,
    options: CreateAgentOptions,
    admission: ReadonlyMap<string, number>,
  ): Promise<ManagedAgent> {
    if (agentId && (this.agents.has(agentId) || (await this.registry?.get(agentId)))) {
      // Loading or replacing a persisted legacy root must not be mistaken for
      // creating another root in an already-invalid workspace.
      return this.createAgentInternal(config, agentId, options, admission);
    }

    const workspaceId = options.workspaceId;
    if (
      config.internal ||
      !workspaceId ||
      !(await this.isWorkspaceRootCreate(workspaceId, options.labels))
    ) {
      return this.createAgentInternal(config, agentId, options, admission);
    }

    return this.serializeWorkspaceRootCreate(workspaceId, async () => {
      const existingAgentIds = await this.listUnarchivedWorkspaceRootAgentIds(workspaceId, agentId);
      if (existingAgentIds.length > 0) {
        throw new WorkspaceRootConflictError(workspaceId, existingAgentIds);
      }
      return this.createAgentInternal(config, agentId, options, admission);
    });
  }

  private async isWorkspaceRootCreate(
    workspaceId: string,
    labels: Record<string, string> | undefined,
  ): Promise<boolean> {
    const parentAgentId = getParentAgentIdFromLabels(labels);
    if (!parentAgentId) {
      return true;
    }
    const parent = this.agents.get(parentAgentId) ?? (await this.registry?.get(parentAgentId));
    return parent ? parent.workspaceId !== workspaceId : false;
  }

  async listUnarchivedWorkspaceRootAgentIds(
    workspaceId: string,
    replacingAgentId?: string,
  ): Promise<string[]> {
    const workspaceAgents = new Map<
      string,
      Pick<StoredAgentRecord, "id" | "workspaceId" | "labels" | "archivedAt" | "internal">
    >();
    for (const record of (await this.registry?.listByWorkspace(workspaceId)) ?? []) {
      workspaceAgents.set(record.id, record);
    }
    for (const agent of this.agents.values()) {
      if (agent.workspaceId !== workspaceId) continue;
      workspaceAgents.set(agent.id, {
        id: agent.id,
        workspaceId: agent.workspaceId,
        labels: agent.labels,
        archivedAt: null,
        internal: agent.internal,
      });
    }

    const rootAgentIds: string[] = [];
    for (const agent of workspaceAgents.values()) {
      if (agent.id === replacingAgentId || agent.archivedAt || agent.internal) continue;
      const parentAgentId = getParentAgentIdFromLabels(agent.labels);
      if (parentAgentId) {
        const parent =
          workspaceAgents.get(parentAgentId) ??
          this.agents.get(parentAgentId) ??
          (await this.registry?.get(parentAgentId));
        if (!parent || parent.workspaceId === workspaceId) continue;
      }
      rootAgentIds.push(agent.id);
    }
    return rootAgentIds.sort();
  }

  private async serializeWorkspaceRootCreate<T>(
    workspaceId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = this.workspaceRootCreationTails.get(workspaceId) ?? Promise.resolve();
    let release!: () => void;
    const released = new Promise<void>((releaseLock) => {
      release = releaseLock;
    });
    const current = previous.catch(() => undefined).then(() => released);
    this.workspaceRootCreationTails.set(workspaceId, current);
    await previous.catch(() => undefined);
    try {
      return await operation();
    } finally {
      release();
      if (this.workspaceRootCreationTails.get(workspaceId) === current) {
        this.workspaceRootCreationTails.delete(workspaceId);
      }
    }
  }

  private async createAgentInternal(
    config: AgentSessionConfig,
    agentId: string | undefined,
    options: CreateAgentOptions,
    admission: ReadonlyMap<string, number>,
  ): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    this.assertRunAdmission(admission, getParentAgentIdFromLabels(options.labels));
    const resolvedAgentId = validateAgentId(agentId ?? this.idFactory(), "createAgent");
    const features = config.featureValues;
    if (features && Object.hasOwn(features, OMP_WORKFLOW_RESUME_FROM)) {
      throw new Error("Cannot set an internal workflow resume marker on creation");
    }
    const teamSelected = features?.[OMP_WORKFLOW_FEATURE_ID] === "team";
    const workerLead = options.labels?.[TEAM_WORKER_LABEL];
    if (
      features?.[OMP_WORKFLOW_FEATURE_ID] === "goal" &&
      (config.provider !== "omp" || workerLead || config.internal || config.sandbox)
    ) {
      throw new Error("Goal requires a regular OMP conversation");
    }
    const existing =
      this.agents.get(resolvedAgentId) ?? (await this.registry?.get(resolvedAgentId));
    if (workerLead !== undefined) {
      const validWorkerProvider = config.provider === "omp" || config.provider === "antigravity";
      const validWorkerMode = config.provider === "omp" ? config.modeId === "full" : true;
      if (
        !this.teamService?.hasWorkerTicket(resolvedAgentId, options.desktopTeamTicket) ||
        options.desktopTeamTicket.leadId !== workerLead ||
        options.labels?.[PARENT_AGENT_ID_LABEL] !==
          (options.desktopTeamTicket.parentWorkerId ?? workerLead) ||
        existing ||
        !validWorkerProvider ||
        config.sandbox ||
        config.internal ||
        !validWorkerMode ||
        !options.workspaceId ||
        options.persistSession !== true
      ) {
        throw new Error(TEAM_WORKER_MANAGED);
      }
    } else if (
      existing?.labels?.[TEAM_WORKER_LABEL] ||
      existing?.config?.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team"
    ) {
      throw new Error("Cannot replace a Team session through the create API");
    }
    if (!teamSelected && features && Object.hasOwn(features, TEAM_SETUP_FEATURE_ID)) {
      throw new Error("Initial Team setup requires the Team workflow");
    }
    let storedConfig: AgentSessionConfig;
    if (teamSelected) {
      if (
        options.sourceKind !== "user" ||
        workerLead !== undefined ||
        !options.workspaceId ||
        getParentAgentIdFromLabels(options.labels) ||
        config.internal ||
        config.sandbox ||
        (config.provider !== "omp" && config.provider !== "antigravity") ||
        options.persistSession === false ||
        existing
      ) {
        throw new Error(
          "Team workflow requires a new top-level Desktop OMP or Antigravity conversation",
        );
      }
      if (!this.teamService || !this.supportsTeamWorkflowForProvider(config.provider))
        throw new Error(TEAM_SDK_REQUIRED);
      const suppliedSetup = features?.[TEAM_SETUP_FEATURE_ID];
      const setup = suppliedSetup === undefined ? undefined : TeamSetupSchema.parse(suppliedSetup);
      if (
        setup?.leadAccountId !== undefined &&
        (config.provider !== "omp" || !isTeamCodexModel("omp", config.model?.trim()))
      ) {
        throw new Error("A Team lead Codex account requires an explicit OMP Codex model");
      }
      const featureValues = { ...features };
      delete featureValues[TEAM_SETUP_FEATURE_ID];
      // Validate inherited Worker speeds against the same resolved model we launch.
      storedConfig = await this.normalizeConfig({ ...config, featureValues }, { env: options.env });
      await this.teamService.configure(resolvedAgentId, setup, {
        provider: config.provider,
        modelId: storedConfig.model ?? null,
        thinkingOptionId: storedConfig.thinkingOptionId ?? null,
      });
    } else {
      storedConfig = await this.normalizeConfig(config, { env: options.env });
    }
    await this.deleteAgentState(resolvedAgentId);
    this.requireEnabledProvider(storedConfig.provider);
    const client = await this.requireAvailableClient({
      provider: storedConfig.provider,
    });
    const launchContext = await this.buildLaunchContext(
      resolvedAgentId,
      client,
      storedConfig,
      options?.env,
      options.labels,
      options.workspaceId,
    );
    const providerLaunchConfig = this.resolveProviderLaunchConfig(
      client,
      storedConfig,
      launchContext,
    );
    const createOptions = this.buildCreateSessionOptions(options);
    const session = await client.createSession(providerLaunchConfig, launchContext, createOptions);
    await this.requireExternalMcpSupport(session, storedConfig);
    return this.registerSession(session, storedConfig, resolvedAgentId, {
      labels: options.labels,
      initialTitle: options.initialTitle,
      workspaceId: options.workspaceId,
      owner: options.owner,
      historyPrimed: true,
      admission,
    });
  }

  private buildCreateSessionOptions(options?: {
    persistSession?: boolean;
  }): AgentCreateSessionOptions | undefined {
    return options?.persistSession === undefined
      ? undefined
      : { persistSession: options.persistSession };
  }

  // Reconstruct an agent from provider persistence. Callers should explicitly
  // hydrate timeline history after resume.
  async resumeAgentFromPersistence(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    agentId?: string,
    options?: {
      createdAt?: Date;
      updatedAt?: Date;
      lastUserMessageAt?: Date | null;
      labels?: Record<string, string>;
      workspaceId?: string;
      owner?: AgentOwner;
    },
    resumeOptions?: AgentResumeSessionOptions,
  ): Promise<ManagedAgent> {
    const admission = this.captureRunAdmission(getParentAgentIdFromLabels(options?.labels));
    return this.trackAgentRegistrationOperation(
      this.resumeAgentFromPersistenceInternal(
        handle,
        overrides,
        agentId,
        options,
        resumeOptions,
        admission,
      ),
      options?.workspaceId,
    );
  }

  private async resumeAgentFromPersistenceInternal(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    agentId?: string,
    options?: {
      createdAt?: Date;
      updatedAt?: Date;
      lastUserMessageAt?: Date | null;
      labels?: Record<string, string>;
      workspaceId?: string;
      owner?: AgentOwner;
    },
    resumeOptions?: AgentResumeSessionOptions,
    admission?: ReadonlyMap<string, number>,
  ): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    const resolvedAgentId = validateAgentId(
      agentId ?? this.idFactory(),
      "resumeAgentFromPersistence",
    );
    const metadata = (handle.metadata ?? {}) as Partial<AgentSessionConfig>;
    const mergedConfig = {
      ...metadata,
      ...overrides,
      sandbox: metadata.sandbox ?? overrides?.sandbox,
      provider: handle.provider,
    } as AgentSessionConfig;
    if (
      handle.provider === "omp" &&
      mergedConfig.thinkingOptionId === "persistent" &&
      mergedConfig.model !== metadata.model &&
      !Object.hasOwn(overrides ?? {}, "thinkingOptionId")
    ) {
      mergedConfig.thinkingOptionId = undefined;
    }
    const saved = await this.registry?.get(resolvedAgentId);
    const isSavedResume =
      saved?.persistence?.sessionId === handle.sessionId && saved.provider === handle.provider;
    if (!isSavedResume) {
      mergedConfig.featureValues = stripOmpDesktopTeamFeatureValues(mergedConfig.featureValues);
    } else if (
      saved?.config?.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team" &&
      resumeOptions?.purpose !== "history" &&
      mergedConfig.featureValues?.[OMP_WORKFLOW_FEATURE_ID] !== "team"
    ) {
      throw new Error("A persisted Team workflow cannot be changed while resuming");
    }
    if (
      options?.labels &&
      Object.hasOwn(options.labels, TEAM_WORKER_LABEL) &&
      (!isSavedResume || options.labels[TEAM_WORKER_LABEL] !== saved?.labels?.[TEAM_WORKER_LABEL])
    ) {
      throw new Error(TEAM_WORKER_MANAGED);
    }
    const storedConfig = await this.normalizeConfig(stripInternalPaseoMcpServer(mergedConfig), {
      resolveDefaultModel: handle.provider !== "antigravity",
    });

    const client = this.requireClient(handle.provider);
    const available = await client.isAvailable();
    if (!available) {
      throw new Error(
        `Provider '${handle.provider}' is not available. Please ensure the CLI is installed.`,
      );
    }
    const isTeamHistory =
      resumeOptions?.purpose === "history" &&
      (mergedConfig.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team" ||
        saved?.labels?.[TEAM_WORKER_LABEL]);
    const launchContext = isTeamHistory
      ? { agentId: resolvedAgentId }
      : await this.buildLaunchContext(
          resolvedAgentId,
          client,
          storedConfig,
          undefined,
          saved?.labels ?? options?.labels,
          options?.workspaceId ?? saved?.workspaceId ?? undefined,
        );
    const providerLaunchConfig = this.resolveProviderLaunchConfig(
      client,
      storedConfig,
      launchContext,
    );
    const session = await client.resumeSession(
      handle,
      providerLaunchConfig,
      launchContext,
      resumeOptions,
    );
    if (
      handle.provider === "omp" &&
      resumeOptions?.purpose !== "history" &&
      storedConfig.featureValues &&
      Object.hasOwn(storedConfig.featureValues, OMP_WORKFLOW_RESUME_FROM)
    ) {
      const featureValues = { ...storedConfig.featureValues };
      delete featureValues[OMP_WORKFLOW_RESUME_FROM];
      storedConfig.featureValues = featureValues;
    }
    await this.requireExternalMcpSupport(session, storedConfig);
    return this.registerSession(session, storedConfig, resolvedAgentId, {
      ...options,
      persistence: handle,
      retainedUsage: isSavedResume ? saved?.lastUsage : undefined,
      admission,
    });
  }

  async importProviderSession(input: {
    provider: AgentProvider;
    providerHandleId: string;
    cwd: string;
    workspaceId: string;
    labels?: Record<string, string>;
  }): Promise<ManagedAgent> {
    const admission = this.captureRunAdmission(getParentAgentIdFromLabels(input.labels));
    return this.trackAgentRegistrationOperation(
      this.importProviderSessionInternal(input, admission),
      input.workspaceId,
    );
  }

  private async importProviderSessionInternal(
    input: {
      provider: AgentProvider;
      providerHandleId: string;
      cwd: string;
      workspaceId: string;
      labels?: Record<string, string>;
    },
    admission: ReadonlyMap<string, number>,
  ): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    if (input.labels && Object.hasOwn(input.labels, TEAM_WORKER_LABEL))
      throw new Error(TEAM_WORKER_MANAGED);
    const resolvedAgentId = validateAgentId(this.idFactory(), "importProviderSession");
    this.requireEnabledProvider(input.provider);

    const client = await this.requireAvailableClient({ provider: input.provider });
    if (!client.importSession) {
      throw new Error(`Provider '${input.provider}' does not support importing sessions`);
    }

    const storedConfig = await this.normalizeConfig({ provider: input.provider, cwd: input.cwd });
    const launchContext = await this.buildLaunchContext(resolvedAgentId, client, storedConfig);
    const providerLaunchConfig = this.resolveProviderLaunchConfig(
      client,
      storedConfig,
      launchContext,
    );
    const imported = await client.importSession(
      {
        providerHandleId: input.providerHandleId,
        cwd: input.cwd,
      },
      { config: providerLaunchConfig, storedConfig, launchContext },
    );
    let handedToRegistration = false;
    try {
      const importedConfig = await this.normalizeConfig(
        stripInternalPaseoMcpServer(imported.config),
      );
      const timelineRows = buildImportedTimelineRows(imported.timeline);
      const initialTitle = resolveImportedAgentTitle(importedConfig, timelineRows);

      handedToRegistration = true;
      const agent = await this.registerSession(imported.session, importedConfig, resolvedAgentId, {
        labels: input.labels,
        workspaceId: input.workspaceId,
        timelineRows,
        timelineNextSeq: timelineRows.length + 1,
        persistence: imported.persistence,
        historyPrimed: true,
        initialTitle,
        publishWhenReady: true,
        admission,
      });
      if (!imported.session.streamSubagentHistory) {
        let changed = false;
        for (const event of imported.providerSubagentEvents ?? []) {
          if (this.providerSubagents.apply(agent.id, event.provider, event.event)) changed = true;
        }
        if (changed) this.dispatch({ type: "provider_subagents_reset", parentAgentId: agent.id });
      }
      return agent;
    } finally {
      if (!handedToRegistration) {
        await this.closeUnregisteredSession(imported.session);
      }
    }
  }

  // Hot-reload an active agent session with config overrides. By default the
  // in-memory timeline is preserved for lightweight config swaps. When
  // `rehydrateFromDisk` is set, the timeline is wiped so a
  // new epoch is minted and provider history is re-streamed — this is what the
  // user-facing "Reload agent" action wants when the on-disk session was
  // mutated outside Paseo.
  reloadAgentSession(
    agentId: string,
    overrides?: Partial<AgentSessionConfig>,
    options?: { rehydrateFromDisk?: boolean },
  ): Promise<ManagedAgent> {
    return this.trackAgentRegistrationOperation(
      this.reloadAgentSessionInternal(agentId, overrides, options),
      this.agents.get(agentId)?.workspaceId,
    );
  }

  private async reloadAgentSessionInternal(
    agentId: string,
    overrides?: Partial<AgentSessionConfig>,
    options?: { rehydrateFromDisk?: boolean },
  ): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    let existing = this.requireSessionAgent(agentId);
    await this.assertNotTeamWorker(agentId);
    if (
      existing.config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team" ||
      overrides?.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team" ||
      Object.hasOwn(overrides?.featureValues ?? {}, TEAM_SETUP_FEATURE_ID)
    ) {
      throw new Error("Stop the Team and change the workflow before reloading");
    }
    if (this.hasInFlightRun(agentId)) {
      await this.cancelAgentRunBefore(agentId, "reload");
      existing = this.requireSessionAgent(agentId);
    }
    const rehydrateFromDisk = options?.rehydrateFromDisk ?? false;
    const preservedHistoryPrimed = existing.historyPrimed;
    const preservedLastUsage = existing.lastUsage;
    const preservedLastError = existing.lastError;
    const handle = existing.persistence;
    const provider = handle?.provider ?? existing.provider;
    const client = this.requireClient(provider);
    const refreshConfig = {
      ...existing.config,
      ...overrides,
      sandbox: existing.config.sandbox ?? overrides?.sandbox,
      provider,
    } as AgentSessionConfig;
    if (
      provider === "omp" &&
      refreshConfig.thinkingOptionId === "persistent" &&
      refreshConfig.model !== existing.config.model &&
      !Object.hasOwn(overrides ?? {}, "thinkingOptionId")
    ) {
      refreshConfig.thinkingOptionId = undefined;
    }
    const storedConfig = await this.normalizeConfig(refreshConfig);
    const launchContext = await this.buildLaunchContext(
      agentId,
      client,
      storedConfig,
      undefined,
      existing.labels,
      existing.workspaceId ?? undefined,
    );
    const providerLaunchConfig = this.resolveProviderLaunchConfig(
      client,
      storedConfig,
      launchContext,
    );

    const session = handle
      ? await client.resumeSession(handle, providerLaunchConfig, launchContext)
      : await client.createSession(providerLaunchConfig, launchContext);
    await this.requireExternalMcpSupport(session, storedConfig);

    let handedToRegistration = false;
    let closedExisting: ManagedAgentClosed | undefined;
    try {
      this.assertAcceptingAgentRegistrations();

      this.cancelRunningProviderSubagents(agentId);
      closedExisting = this.prepareAgentForClosure(existing, "agent reloaded");
      try {
        await this.persistSnapshot(closedExisting);
      } finally {
        await this.closeReloadedSession(existing.session, agentId);
      }

      if (rehydrateFromDisk) {
        // Wipe the in-memory timeline so registerSession mints a new epoch and
        // hydrateTimelineFromProvider re-streams the freshly read provider history.
        this.timelineStore.delete(agentId);
        this.providerSubagentCoalescer.clearParent(agentId, true);
        for (const event of this.providerSubagents.deleteParent(agentId)) {
          this.dispatch({ type: "provider_subagent", event });
        }
      }

      // Preserve existing labels and timeline during reload.
      handedToRegistration = true;
      return await this.registerSession(session, storedConfig, agentId, {
        labels: existing.labels,
        workspaceId: existing.workspaceId,
        owner: existing.owner,
        createdAt: existing.createdAt,
        updatedAt: closedExisting.updatedAt,
        lastUserMessageAt: existing.lastUserMessageAt,
        historyPrimed: rehydrateFromDisk ? false : preservedHistoryPrimed,
        lastUsage: preservedLastUsage,
        retainedUsage: existing.retainedUsage,
        lastError: preservedLastError,
        attention: closedExisting.attention,
      });
    } finally {
      if (closedExisting && this.closingAgentSnapshots.get(agentId) === closedExisting) {
        this.closingAgentSnapshots.delete(agentId);
      }
      if (!handedToRegistration) {
        await this.closeUnregisteredSession(session);
      }
    }
  }

  private async closeReloadedSession(session: AgentSession, agentId: string): Promise<void> {
    try {
      const result = await this.waitWithTimeout({
        operation: session.close(),
        timeoutMs: this.rescueTimeouts.reloadSessionCloseMs,
        onLateError: (error) => {
          this.logger.warn(
            { err: error, agentId },
            "Previous session close failed after refresh timeout",
          );
        },
      });

      if (result === "timed_out") {
        this.logger.warn(
          { agentId, timeoutMs: this.rescueTimeouts.reloadSessionCloseMs },
          "Timed out closing previous session during refresh",
        );
      }
    } catch (error) {
      this.logger.warn({ err: error, agentId }, "Failed to close previous session during refresh");
    }
  }

  private async waitWithTimeout(options: TimeoutOptions): Promise<TimeoutResult> {
    let didTimeOut = false;
    let timer: NodeJS.Timeout | null = null;
    const operation = options.operation
      .then((): TimeoutResult => "completed")
      .catch((error) => {
        if (didTimeOut) {
          options.onLateError?.(error);
          return "timed_out" as const;
        }
        throw error;
      });

    try {
      return await Promise.race([
        operation,
        new Promise<TimeoutResult>((resolvePromise) => {
          timer = setTimeout(() => {
            didTimeOut = true;
            resolvePromise("timed_out");
          }, options.timeoutMs);
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  async closeAgent(
    agentId: string,
    options?: { requireCancellation?: boolean; teamCleanup?: boolean },
  ): Promise<void> {
    if (!options?.teamCleanup && this.teamService) {
      await this.assertNotTeamWorker(agentId);
      await this.stopSelectedTeam(agentId);
    }
    return this.beginAgentClose(
      agentId,
      options?.requireCancellation ? "unload" : "close",
      options?.requireCancellation,
    );
  }

  async unloadAgentRuntime(agentId: string): Promise<void> {
    if (this.teamService) {
      await this.assertNotTeamWorker(agentId);
      await this.stopSelectedTeam(agentId);
    }
    return this.beginAgentClose(agentId, "unload");
  }

  recoverAgentRuntime(agentId: string): Promise<void> {
    const agent = this.getAgent(agentId);
    const teamLead =
      agent?.labels?.[TEAM_WORKER_LABEL] ??
      (agent?.config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team" ? agentId : undefined);
    if (teamLead && this.teamService) {
      return this.teamService.store.read(teamLead).then((state) => {
        if (state?.cycle?.phase !== "pausing" || !state.cycle.error) {
          throw new Error("Recovery is available only after Team cancellation was refused");
        }
        return this.recoverAgentRuntimeNow(agentId);
      });
    }
    return this.recoverAgentRuntimeNow(agentId);
  }

  private recoverAgentRuntimeNow(agentId: string): Promise<void> {
    const existing = this.inFlightAgentCloses.get(agentId);
    if (existing) return existing;
    const agent = this.requireSessionAgent(agentId);
    if (!agent.session.terminate) {
      throw new Error(`Controlled target-runtime recovery is not supported by ${agent.provider}`);
    }
    // Retain the stop fence on failure. A subsequent explicit recovery can retry,
    // but new input must not race a process or host side effect of uncertain ownership.
    this.recoveryBlockedAgentIds.add(agentId);
    this.stopEpochs.set(agentId, (this.stopEpochs.get(agentId) ?? 0) + 1);
    let closed: ManagedAgentClosed | undefined;
    const recovery = (async () => {
      await agent.session.terminate!();
      await this.drainSessionEvents(agentId);
      this.cancelRunningProviderSubagents(agentId);
      closed = this.prepareAgentForClosure(agent, "target runtime recovered");
      await this.persistSnapshot(closed);
      this.emitClosedAgent(closed, { persist: false });
      await this.retainClosedTimeline(closed);
      this.recoveryBlockedAgentIds.delete(agentId);
    })();
    this.inFlightAgentCloses.set(agentId, recovery);
    const settled = () => {
      if (this.inFlightAgentCloses.get(agentId) === recovery) {
        if (closed && this.closingAgentSnapshots.get(agentId) === closed) {
          this.closingAgentSnapshots.delete(agentId);
        }
        this.inFlightAgentCloses.delete(agentId);
      }
    };
    void recovery.then(settled, settled);
    return recovery;
  }

  private beginAgentClose(
    agentId: string,
    mode: "close" | "unload" | "idle",
    requireCancellation = false,
  ): Promise<void> {
    const existing = this.inFlightAgentCloses.get(agentId);
    if (existing) return existing;
    // Publish the admission fence before running any async provider operation.
    const close = Promise.resolve().then(() =>
      this.closeAgentRuntime(agentId, mode, requireCancellation),
    );
    this.inFlightAgentCloses.set(agentId, close);
    const current = this.agents.get(agentId);
    if (current) {
      current.runtimeRetention = this.buildRuntimeRetention(current);
      this.dispatch({ type: "agent_state", agent: { ...current } });
    }
    const clearClose = () => {
      if (this.inFlightAgentCloses.get(agentId) !== close) return;
      this.inFlightAgentCloses.delete(agentId);
      const remainingAgent = this.agents.get(agentId);
      if (remainingAgent) this.emitState(remainingAgent, { persist: false });
    };
    void close.then(clearClose, clearClose);
    return close;
  }

  private async closeAgentRuntime(
    agentId: string,
    mode: "close" | "unload" | "idle",
    requireCancellation: boolean,
  ): Promise<void> {
    const agent = this.requireAgent(agentId, true);
    if ((requireCancellation || mode !== "close") && this.recoveryBlockedAgentIds.has(agentId)) {
      throw new Error("Target runtime recovery is not confirmed; retry explicit forced recovery");
    }
    if (requireCancellation && this.hasInFlightRun(agentId)) {
      await this.cancelAgentRunBefore(agentId, "stop");
    }
    this.logger.trace(
      {
        agentId,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: agent.activeForegroundTurnId ?? undefined,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        pendingPermissions: agent.pendingPermissions.size,
      },
      "agent.manager.close.start",
    );
    const cancelUnloads: Array<() => void> = [];
    let closedAgent: ManagedAgentClosed | undefined;
    try {
      this.beginRunTreeRuntimeUnload(agentId, cancelUnloads);
      if (mode !== "close") {
        await this.readRuntimeInventory(agent);
        await this.drainSessionEvents(agentId);
        // The drain can deliver a background start or ownership transition. Re-read
        // authoritative inventories while provider and manager admission are fenced.
        await this.readRuntimeInventory(agent);
        this.assertRuntimeCanUnload(agent, mode);
      } else {
        await this.drainSessionEvents(agentId);
      }
      // No await between final admission checks and invoking provider disposal.
      this.cancelRunningProviderSubagents(agentId);
      try {
        await agent.session.close();
      } catch (error) {
        this.recoveryBlockedAgentIds.add(agentId);
        throw error;
      }
      await this.drainSessionEvents(agentId);
      closedAgent = this.prepareAgentForClosure(agent, "agent closed");
      let persistError: unknown;
      try {
        await this.persistSnapshot(closedAgent);
      } catch (error) {
        persistError = error;
      }
      this.emitClosedAgent(closedAgent, { persist: false });
      this.logger.trace(
        {
          agentId,
          provider: closedAgent.provider,
          sessionId: closedAgent.persistence?.sessionId ?? undefined,
        },
        "agent.manager.close.complete",
      );
      if (persistError !== undefined) throw persistError;
      this.recoveryBlockedAgentIds.delete(agentId);
      if (mode === "close" || closedAgent.provider === "antigravity") {
        await this.retainClosedTimeline(closedAgent);
      } else {
        this.discardRetainedAgentState(agentId);
      }
    } finally {
      if (closedAgent && this.closingAgentSnapshots.get(agentId) === closedAgent) {
        this.closingAgentSnapshots.delete(agentId);
      }
      for (let index = cancelUnloads.length - 1; index >= 0; index--) cancelUnloads[index]!();
    }
  }

  private beginRunTreeRuntimeUnload(agentId: string, cancelUnloads: Array<() => void>): void {
    for (const candidate of this.agents.values()) {
      if (!candidate.session || !this.isAgentInRunTree(candidate.id, agentId)) continue;
      const cancelUnload = candidate.session.beginRuntimeUnload?.();
      if (cancelUnload) cancelUnloads.push(cancelUnload);
    }
  }

  private assertRuntimeCanUnload(agent: LiveManagedAgent, mode: "unload" | "idle"): void {
    const retention = this.buildRuntimeRetention(agent, agent.id);
    if (
      this.agents.get(agent.id) !== agent ||
      !retention.canUnload ||
      (mode === "idle" &&
        Date.now() - agent.updatedAt.getTime() < this.getIdleRuntimeTimeout(agent))
    ) {
      throw new AgentRuntimeRetainedError(retention);
    }
  }

  private clearIdleRuntimeTimer(agentId: string): void {
    clearTimeout(this.idleRuntimeTimers.get(agentId));
    this.idleRuntimeTimers.delete(agentId);
  }

  private getIdleRuntimeTimeout(agent: ManagedAgent): number {
    return agent.provider === "antigravity" && agent.labels[TEAM_WORKER_LABEL]
      ? Math.min(this.idleRuntimeTimeoutMs, TEAM_WORKER_IDLE_RUNTIME_TIMEOUT_MS)
      : this.idleRuntimeTimeoutMs;
  }

  private scheduleIdleRuntimeRetirement(agent: ManagedAgent, recheck = false): void {
    this.clearIdleRuntimeTimer(agent.id);
    if (
      !this.acceptingAgentRegistrations ||
      this.idleRuntimeTimeoutMs <= 0 ||
      !this.registry ||
      agent.internal ||
      !(agent.provider === "omp"
        ? agent.persistence?.nativeHandle
        : agent.provider === "antigravity" &&
          agent.capabilities.supportsSessionPersistence &&
          agent.persistence?.sessionId) ||
      (agent.lifecycle !== "idle" && agent.lifecycle !== "error")
    )
      return;

    const timeout = this.getIdleRuntimeTimeout(agent);
    const remaining = timeout - (Date.now() - agent.updatedAt.getTime());
    let delay: number;
    if (remaining > 0) {
      delay = remaining;
    } else if (recheck) {
      delay = Math.min(timeout, IDLE_RUNTIME_RECHECK_MS);
    } else {
      delay = 1;
    }
    const timer = setTimeout(() => {
      this.idleRuntimeTimers.delete(agent.id);
      const task = this.retireIdleRuntime(agent.id)
        .catch((err) =>
          this.logger.warn(
            { err, agentId: agent.id, provider: agent.provider },
            "Failed to retire idle runtime",
          ),
        )
        .finally(() => {
          const current = this.agents.get(agent.id);
          if (current) this.scheduleIdleRuntimeRetirement(current, true);
        });
      this.trackBackgroundTask(task);
    }, delay);
    timer.unref();
    this.idleRuntimeTimers.set(agent.id, timer);
  }

  private buildRuntimeRetention(
    agent: ManagedAgent,
    ignoredCloseId?: string,
  ): AgentRuntimeRetention {
    const recoverable = Boolean(
      this.registry &&
      agent.persistence &&
      (agent.provider !== "antigravity" ||
        (agent.capabilities.supportsSessionPersistence && agent.persistence.sessionId)),
    );
    if (!agent.session) {
      return { state: "unloaded", reasons: [], canUnload: false, recoverable, idleSince: null };
    }
    const reasons: AgentRuntimeRetention["reasons"] = [];
    for (const candidate of this.agents.values()) {
      if (!this.isAgentInRunTree(candidate.id, agent.id)) continue;
      this.appendRuntimeRetentionReasons(candidate, agent.id, ignoredCloseId, reasons);
    }
    if (!recoverable) reasons.push({ code: "unrecoverable" });
    return {
      state:
        this.inFlightAgentCloses.has(agent.id) && agent.id !== ignoredCloseId
          ? "unloading"
          : "resident",
      reasons,
      canUnload: reasons.length === 0,
      recoverable,
      idleSince:
        agent.lifecycle === "idle" || agent.lifecycle === "error"
          ? agent.updatedAt.toISOString()
          : null,
    };
  }

  private appendRuntimeRetentionReasons(
    candidate: ManagedAgent,
    rootAgentId: string,
    ignoredCloseId: string | undefined,
    reasons: AgentRuntimeRetention["reasons"],
  ): void {
    const detail = candidate.id === rootAgentId ? undefined : `Agent ${candidate.id}`;
    if (candidate.lifecycle === "initializing") reasons.push({ code: "initializing", detail });
    if (
      candidate.lifecycle === "running" ||
      this.hasInFlightRun(candidate.id) ||
      candidate.activeTurnId ||
      this.providerSubagents.list(candidate.id).some((child) => child.status === "running")
    )
      reasons.push({ code: "running", detail });
    if (candidate.pendingPermissions.size || candidate.inFlightPermissionResponses.size) {
      reasons.push({ code: "permission", detail });
    }
    if (this.hasPendingRuntimeSubmission(candidate, ignoredCloseId)) {
      reasons.push({ code: "submission", detail });
    }
    if (candidate.labels[RUNTIME_KEEP_LABEL] === "true") {
      reasons.push({ code: "user_keep", detail });
    }
    const inventory = this.runtimeInventoryReasons.get(candidate.id);
    if (inventory) reasons.push(...inventory);
    else if (candidate.provider === "omp") reasons.push({ code: "checking", detail });
  }

  private hasPendingRuntimeSubmission(
    candidate: ManagedAgent,
    ignoredCloseId: string | undefined,
  ): boolean {
    return Boolean(
      candidate.pendingReplacement ||
      this.stoppingAgentIds.has(candidate.id) ||
      this.recoveryBlockedAgentIds.has(candidate.id) ||
      // A Worker ticket reserves its runtime between opening it and admitting its turn.
      (candidate.provider === "antigravity" && this.teamService?.getWorkerTicket(candidate.id)) ||
      this.foregroundMutationTails.has(candidate.id) ||
      this.lifecycleMutationTails.has(candidate.id) ||
      this.sessionEventTails.has(candidate.id) ||
      this.durableTimelineWrites.has(candidate.id) ||
      candidate.session?.hasBackgroundOwnershipTransition?.() ||
      candidate.session?.hasPendingBtw?.() ||
      (candidate.id !== ignoredCloseId && this.inFlightAgentCloses.has(candidate.id)),
    );
  }

  private async readRuntimeInventory(agent: LiveManagedAgent): Promise<void> {
    for (const candidate of this.agents.values()) {
      if (!candidate.session || !this.isAgentInRunTree(candidate.id, agent.id)) continue;
      const reasons: AgentRuntimeRetention["reasons"] = [];
      try {
        const processes = (await candidate.session.listBackgroundProcesses?.()) ?? [];
        for (const process of processes) {
          if (["exited", "failed", "cancelled"].includes(process.status)) continue;
          reasons.push({ code: "background", detail: `${process.id} (${process.status})` });
        }
        const resources = (await candidate.session.getRuntimeResources?.()) ?? [];
        for (const resource of resources) {
          reasons.push({
            code: "kernel",
            resourceId: resource.id,
            detail: `${resource.kind}: ${resource.retentionReasons.join(", ") || resource.state}`,
          });
        }
        this.runtimeInventoryReasons.set(candidate.id, reasons);
      } catch (error) {
        this.runtimeInventoryReasons.set(candidate.id, [
          { code: "checking", detail: "Runtime inventory unavailable" },
        ]);
        throw error;
      }
    }
  }

  private refreshRuntimeRetention(agent: ManagedAgent): void {
    agent.runtimeRetention = this.buildRuntimeRetention(agent);
    if (
      !agent.session ||
      this.inFlightAgentCloses.has(agent.id) ||
      this.runtimeInventoryRefreshes.has(agent.id)
    )
      return;
    const refresh = this.readRuntimeInventory(agent)
      .catch((err) =>
        this.logger.debug({ err, agentId: agent.id }, "Runtime inventory refresh failed"),
      )
      .then(() => {
        if (this.agents.get(agent.id) !== agent) return undefined;
        const retention = this.buildRuntimeRetention(agent);
        if (JSON.stringify(retention) === JSON.stringify(agent.runtimeRetention)) return undefined;
        agent.runtimeRetention = retention;
        this.dispatch({ type: "agent_state", agent: { ...agent } });
        return undefined;
      })
      .finally(() => {
        if (this.runtimeInventoryRefreshes.get(agent.id) === refresh) {
          this.runtimeInventoryRefreshes.delete(agent.id);
        }
      });
    this.runtimeInventoryRefreshes.set(agent.id, refresh);
    this.trackBackgroundTask(refresh);
  }

  private async retireIdleRuntime(agentId: string): Promise<void> {
    const agent = this.agents.get(agentId);
    if (
      !agent ||
      !this.acceptingAgentRegistrations ||
      (agent.lifecycle !== "idle" && agent.lifecycle !== "error") ||
      Date.now() - agent.updatedAt.getTime() < this.getIdleRuntimeTimeout(agent) ||
      this.inFlightAgentCloses.has(agentId)
    )
      return;
    const retention = this.buildRuntimeRetention(agent);
    if (retention.reasons.some((reason) => reason.code !== "checking")) {
      this.refreshRuntimeRetention(agent);
      return;
    }
    try {
      await this.beginAgentClose(agentId, "idle");
    } catch (error) {
      if (!(error instanceof AgentRuntimeRetainedError)) throw error;
    }
  }

  private cancelRunningProviderSubagents(parentAgentId: string): void {
    this.providerSubagentCoalescer.clearParent(parentAgentId);
    for (const subagent of this.providerSubagents.list(parentAgentId)) {
      // Read-only children have no cancellation acknowledgment; keep their last observed state.
      if (subagent.status !== "running" || isProviderSubagentReadOnly(subagent)) {
        continue;
      }
      this.applyProviderSubagentEvent(parentAgentId, subagent.provider, {
        type: "upsert",
        id: subagent.id,
        status: "canceled",
      });
    }
  }

  async archiveAgent(agentId: string): Promise<{ archivedAt: string }> {
    if (this.teamService) {
      await this.assertNotTeamWorker(agentId);
      await this.stopSelectedTeam(agentId);
    }
    return this.runLifecycleMutation(agentId, () => this.archiveAgentUnlocked(agentId));
  }

  private async archiveAgentUnlocked(agentId: string): Promise<{ archivedAt: string }> {
    const agent = this.requireAgent(agentId);
    if (!this.registry) {
      throw new Error("Agent storage is not configured");
    }

    await this.registry.applySnapshot(agent, {
      internal: agent.internal,
    });
    const stored = await this.registry.get(agentId);
    if (!stored) {
      throw new Error(`Agent ${agentId} not found in storage after snapshot`);
    }

    const { archivedAt } = await this.markRecordArchived(stored);
    agent.updatedAt = new Date(archivedAt);
    await this.closeAgent(agentId, { teamCleanup: true });
    this.discardRetainedAgentState(agentId);

    await this.cascadeArchiveChildren(agentId);

    return { archivedAt };
  }

  // Children created via the MCP `create_agent` tool carry the parent-agent-id
  // label pointing back at the caller. Archiving the parent cascades to those
  // children so subagent fleets don't outlive their orchestrator. Detached
  // handoff agents omit this label, so they stand outside the cascade.
  private async cascadeArchiveChildren(parentAgentId: string): Promise<void> {
    const registry = this.registry;
    if (!registry) {
      return;
    }
    const records = await registry.list();
    const parent = records.find((record) => record.id === parentAgentId);
    if (!parent) {
      throw new Error(`Archived parent ${parentAgentId} not found in storage`);
    }
    for (const record of records) {
      if (record.archivedAt) {
        continue;
      }
      if (record.labels?.[PARENT_AGENT_ID_LABEL] !== parentAgentId) {
        continue;
      }
      const child = await registry.get(record.id);
      if (!child || child.archivedAt || child.labels?.[PARENT_AGENT_ID_LABEL] !== parentAgentId) {
        continue;
      }
      await this.runLifecycleMutation(child.id, async () => {
        const currentChild = await registry.get(child.id);
        if (
          !currentChild ||
          currentChild.archivedAt ||
          currentChild.labels?.[PARENT_AGENT_ID_LABEL] !== parentAgentId
        ) {
          return;
        }
        if (
          !currentChild.labels?.[TEAM_WORKER_LABEL] &&
          shouldDetachFromArchivedParent(parent, currentChild)
        ) {
          await this.detachAgentUnlocked(currentChild.id);
        } else if (this.agents.has(currentChild.id)) {
          await this.archiveAgentUnlocked(currentChild.id);
        } else {
          await this.archiveSnapshot(currentChild.id, new Date().toISOString(), {
            teamCleanup: true,
          });
        }
      });
    }
  }

  private async markRecordArchived(record: StoredAgentRecord): Promise<ArchivedStoredAgentRecord> {
    const registry = this.requireRegistry();
    const archivedAt = new Date().toISOString();
    const archivedRecord = buildArchivedAgentRecord(record, { archivedAt, updatedAt: archivedAt });

    await registry.upsert(archivedRecord);

    await this.archiveNativeSessionBestEffort(record.provider, record.persistence);

    if (this.agents.has(record.id)) {
      this.notifyAgentState(record.id);
    } else if (!archivedRecord.internal) {
      this.dispatchArchivedStoredAgent(archivedRecord);
    }

    await this.fireAgentArchived(record.id);

    return archivedRecord;
  }

  private async fireAgentArchived(agentId: string): Promise<void> {
    const callback = this.onAgentArchived;
    if (!callback) {
      return;
    }
    try {
      await callback(agentId);
    } catch (error) {
      this.logger.warn({ err: error, agentId }, "onAgentArchived callback failed");
    }
  }

  private dispatchArchivedStoredAgent(record: StoredAgentRecord): void {
    const updatedAt = new Date(record.updatedAt);
    this.dispatch({
      type: "agent_state",
      agent: {
        id: record.id,
        provider: record.provider,
        cwd: record.cwd,
        workspaceId: record.workspaceId,
        owner: record.owner,
        session: null,
        capabilities: STORED_AGENT_CAPABILITIES,
        config: buildStoredAgentConfig(record),
        runtimeInfo: undefined,
        lifecycle: "closed",
        createdAt: new Date(record.createdAt),
        updatedAt,
        availableModes: [],
        features: record.features,
        currentModeId: record.lastModeId ?? null,
        pendingPermissions: new Map(),
        bufferedPermissionResolutions: new Map(),
        inFlightPermissionResponses: new Set(),
        pendingReplacement: false,
        activeForegroundTurnId: null,
        activeTurnId: null,
        activeTurnStartedAt: null,
        foregroundTurnWaiters: new Set(),
        finalizedForegroundTurnIds: new Set(),
        unsubscribeSession: null,
        persistence: record.persistence ?? null,
        historyPrimed: true,
        lastUserMessageAt: record.lastUserMessageAt ? new Date(record.lastUserMessageAt) : null,
        retainedUsage: record.lastUsage,
        lastError: record.lastError ?? undefined,
        attention: { requiresAttention: false },
        internal: record.internal,
        labels: record.labels,
      },
    });
  }

  async setAgentMode(agentId: string, modeId: string): Promise<AgentProviderNotice | null> {
    await this.assertNotTeamWorker(agentId);
    const agent = this.requireSessionAgent(agentId);
    const notice = (await agent.session.setMode(modeId)) ?? null;
    await this.drainSessionEvents(agentId);
    const currentMode = (await agent.session.getCurrentMode()) ?? modeId;
    agent.config.modeId = currentMode ?? undefined;
    agent.currentModeId = currentMode;
    // Update runtimeInfo to reflect the new mode
    if (agent.runtimeInfo) {
      agent.runtimeInfo = { ...agent.runtimeInfo, modeId: currentMode };
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
    return notice;
  }

  async setAgentModel(agentId: string, modelId: string | null): Promise<void> {
    await this.assertNotTeamWorker(agentId);
    const agent = this.requireSessionAgent(agentId);
    const normalizedModelId =
      typeof modelId === "string" && modelId.trim().length > 0 ? modelId : null;

    if (agent.session.setModel) {
      try {
        await agent.session.setModel(normalizedModelId);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (normalizedModelId && /^Model not found:/i.test(message)) {
          await this.reloadAgentSession(agentId, { model: normalizedModelId });
          return;
        }
        throw error;
      }
    }
    await this.drainSessionEvents(agentId);

    agent.config.model = normalizedModelId ?? undefined;
    if (agent.runtimeInfo) {
      agent.runtimeInfo = { ...agent.runtimeInfo, model: normalizedModelId };
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  async setAgentProxyPolicy(agentId: string, policy: ProxyPolicy | null): Promise<void> {
    await this.assertNotTeamWorker(agentId);
    const agent = this.requireSessionAgent(agentId);
    if (!agent.session.setProxyPolicy) {
      throw new Error(
        `Provider '${agent.provider}' does not support per-conversation proxy policies`,
      );
    }
    const nextPolicy = policy === null ? undefined : ProxyPolicySchema.parse(policy);
    await agent.session.setProxyPolicy(nextPolicy);
    if (nextPolicy === undefined) delete agent.config.proxyPolicy;
    else agent.config.proxyPolicy = nextPolicy;
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  async setAgentThinkingOption(
    agentId: string,
    thinkingOptionId: string | null,
  ): Promise<AgentProviderNotice | null> {
    await this.assertNotTeamWorker(agentId);
    const agent = this.requireSessionAgent(agentId);
    const normalizedThinkingOptionId =
      typeof thinkingOptionId === "string" && thinkingOptionId.trim().length > 0
        ? thinkingOptionId
        : null;

    let notice: AgentProviderNotice | null = null;
    if (agent.session.setThinkingOption) {
      notice = (await agent.session.setThinkingOption(normalizedThinkingOptionId)) ?? null;
    }
    await this.drainSessionEvents(agentId);

    agent.config.thinkingOptionId = normalizedThinkingOptionId ?? undefined;
    if (
      agent.provider === "antigravity" &&
      normalizedThinkingOptionId === null &&
      agent.config.featureValues &&
      Object.hasOwn(agent.config.featureValues, "thinking")
    ) {
      const featureValues = { ...agent.config.featureValues };
      delete featureValues.thinking;
      agent.config.featureValues = featureValues;
    }
    if (agent.runtimeInfo) {
      agent.runtimeInfo = {
        ...agent.runtimeInfo,
        thinkingOptionId: normalizedThinkingOptionId,
      };
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
    return notice;
  }

  async setAgentFeature(agentId: string, featureId: string, value: unknown): Promise<void> {
    await this.assertNotTeamWorker(agentId);
    if (featureId === TEAM_SETUP_FEATURE_ID || featureId === OMP_WORKFLOW_RESUME_FROM) {
      throw new Error("Use the Team configuration controls");
    }
    if (
      featureId === OMP_WORKFLOW_FEATURE_ID &&
      (value === "team" || this.getAgent(agentId)?.config.featureValues?.[featureId] === "team")
    ) {
      throw new Error("Use the Desktop Workflow menu to change the Team workflow");
    }
    const agent = this.requireAgent(agentId);
    const isOmpWorkflow = agent.provider === "omp" && featureId === OMP_WORKFLOW_FEATURE_ID;
    if (
      agent.provider === "omp" &&
      ["goal_objective", "goal_limits", "goal_status"].includes(featureId)
    ) {
      throw new Error("Use the Goal controls to update the objective and limits");
    }
    if (isOmpWorkflow) {
      value = parseOmpWorkflowSelection(value);
    }

    if (!agent.session.setFeature) {
      throw new Error("Agent session does not support setting features");
    }

    await agent.session.setFeature(featureId, value);
    await this.drainSessionEvents(agentId);
    if (agent.provider === "antigravity" && typeof value === "string" && featureId === "model") {
      agent.config.model = value.trim();
    } else if (
      agent.provider === "antigravity" &&
      typeof value === "string" &&
      featureId === "thinking"
    ) {
      agent.config.thinkingOptionId = value.trim();
    } else {
      const values = { ...agent.config.featureValues, [featureId]: value };
      agent.config.featureValues = isOmpWorkflow ? migrateOmpWorkflowValues(values) : values;
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  async trySetOmpWorkflow(
    agentId: string,
    values: Record<string, unknown>,
    options?: { allowTeam?: boolean },
  ): Promise<boolean> {
    return this.runLifecycleMutation(
      agentId,
      async () => {
        await this.waitForAgentClose(agentId);
        const registry = this.requireRegistry();
        const record = await registry.get(agentId);
        const agent = this.agents.get(agentId);
        const runtimeConfig = agent?.config ?? record?.config;
        const labels = agent?.labels ?? record?.labels;
        if (labels?.[TEAM_WORKER_LABEL]) throw new Error(TEAM_WORKER_MANAGED);
        if (Object.hasOwn(values, TEAM_SETUP_FEATURE_ID))
          throw new Error("Use the Team configuration controls");
        const provider = agent?.provider ?? record?.provider;
        if (provider === "antigravity") {
          if (!Object.hasOwn(values, OMP_WORKFLOW_FEATURE_ID)) return false;
          if (record?.archivedAt) throw new Error(`Agent is archived: ${agentId}`);
          const rawMode = values[OMP_WORKFLOW_FEATURE_ID];
          if (rawMode !== "standard" && rawMode !== "team") {
            throw new Error(`Invalid Antigravity workflow '${String(rawMode)}'`);
          }
          const previousMode = runtimeConfig?.featureValues?.[OMP_WORKFLOW_FEATURE_ID];
          if (rawMode !== previousMode) {
            if (!options?.allowTeam)
              throw new Error("Change the Team workflow from the Desktop Workflow menu");
            if (this.hasInFlightRun(agentId) || agent?.activeTurnId)
              throw new Error("Stop the active turn before changing the Team workflow");
            await this.teamService?.assertSwitchable(agentId);
            if (rawMode === "team") {
              if (!this.teamService || !this.supportsAntigravityTeamWorkflow())
                throw new Error(TEAM_SDK_REQUIRED);
              if (
                !(agent?.workspaceId ?? record?.workspaceId) ||
                (agent?.internal ?? record?.internal) ||
                runtimeConfig?.sandbox ||
                getParentAgentIdFromLabels(labels)
              ) {
                throw new Error(
                  "Team workflow requires a top-level Desktop OMP or Antigravity conversation",
                );
              }
              await this.teamService.configure(agentId);
            }
          }
          if (agent?.session) {
            if (!agent.session.setFeature) return false;
            await agent.session.setFeature(OMP_WORKFLOW_FEATURE_ID, rawMode);
            await this.drainSessionEvents(agentId);
            agent.config.featureValues = {
              ...agent.config.featureValues,
              [OMP_WORKFLOW_FEATURE_ID]: rawMode,
            };
            this.touchUpdatedAt(agent);
            this.syncFeaturesFromSession(agent);
            await this.persistSnapshot(agent);
            this.emitState(agent, { persist: false });
            return true;
          }
          if (!record || record.internal) throw new Error(`Agent not found: ${agentId}`);
          const updated = await registry.updateRecord(agentId, (current) => {
            if (current.archivedAt) throw new Error(`Agent is archived: ${agentId}`);
            const featureValues = {
              ...current.config?.featureValues,
              [OMP_WORKFLOW_FEATURE_ID]: rawMode,
            };
            const nextWorkflow = createAntigravityWorkflowFeature(
              rawMode,
              this.supportsAntigravityTeamWorkflow(),
            );
            const features = [
              nextWorkflow,
              ...(current.features ?? []).filter(
                (feature) => feature.id !== OMP_WORKFLOW_FEATURE_ID,
              ),
            ];
            return { ...current, config: { ...current.config, featureValues }, features };
          });
          this.dispatch({ type: "stored_agent_state", record: updated });
          return true;
        }
        if (values[OMP_WORKFLOW_FEATURE_ID] === "team" && provider !== "omp") {
          throw new Error("Team workflow requires OMP or Antigravity");
        }
        if (
          values[OMP_WORKFLOW_FEATURE_ID] === "goal" &&
          (provider !== "omp" || runtimeConfig?.sandbox || agent?.internal || record?.internal)
        ) {
          throw new Error("Goal requires a regular OMP conversation");
        }
        if (provider !== "omp") return false;
        if (record?.archivedAt) throw new Error(`Agent is archived: ${agentId}`);

        const mode = Object.hasOwn(values, OMP_WORKFLOW_FEATURE_ID)
          ? parseOmpWorkflowSelection(values[OMP_WORKFLOW_FEATURE_ID])
          : undefined;
        const locale = Object.hasOwn(values, OMP_WORKFLOW_LOCALE_FEATURE_ID)
          ? parseOmpWorkflowLocale(values[OMP_WORKFLOW_LOCALE_FEATURE_ID])
          : undefined;
        const previousMode = runtimeConfig?.featureValues?.[OMP_WORKFLOW_FEATURE_ID];
        if (
          mode !== undefined &&
          (mode === "team" || previousMode === "team") &&
          mode !== previousMode
        ) {
          if (!options?.allowTeam)
            throw new Error("Change the Team workflow from the Desktop Workflow menu");
          if (this.hasInFlightRun(agentId) || agent?.activeTurnId)
            throw new Error("Stop the active turn before changing the Team workflow");
          await this.teamService?.assertSwitchable(agentId);
          if (mode === "team") {
            if (!this.teamService || !this.supportsOmpTeamWorkflow())
              throw new Error(TEAM_SDK_REQUIRED);
            if (
              !(agent?.workspaceId ?? record?.workspaceId) ||
              (agent?.internal ?? record?.internal) ||
              runtimeConfig?.sandbox ||
              getParentAgentIdFromLabels(labels)
            ) {
              throw new Error("Team workflow requires a top-level Desktop OMP conversation");
            }
            await this.teamService.configure(agentId);
          }
        }

        const currentLocale = (agent?.config ?? record?.config)?.featureValues?.[
          OMP_WORKFLOW_LOCALE_FEATURE_ID
        ];
        if (
          mode === undefined &&
          locale !== undefined &&
          locale === currentLocale &&
          (agent?.session || !record?.internal)
        ) {
          return true;
        }

        if (agent?.session) {
          const session = agent.session;
          if (!session.setFeature) return false;
          if (mode !== undefined) await session.setFeature(OMP_WORKFLOW_FEATURE_ID, mode);
          if (locale !== undefined)
            await session.setFeature(OMP_WORKFLOW_LOCALE_FEATURE_ID, locale);
          await this.drainSessionEvents(agentId);
          agent.config.featureValues = migrateOmpWorkflowValues({
            ...agent.config.featureValues,
            ...(mode !== undefined ? { [OMP_WORKFLOW_FEATURE_ID]: mode } : {}),
            ...(locale !== undefined ? { [OMP_WORKFLOW_LOCALE_FEATURE_ID]: locale } : {}),
          });
          this.touchUpdatedAt(agent);
          this.syncFeaturesFromSession(agent);
          await this.persistSnapshot(agent);
          this.emitState(agent, { persist: false });
          return true;
        }
        if (!record || record.internal) throw new Error(`Agent not found: ${agentId}`);
        const workflow = record.features?.find((feature) => feature.id === OMP_WORKFLOW_FEATURE_ID);
        // An older record with no catalog needs a live capability check for Plan only.
        if (mode === "plan" && !workflow) return false;
        if (
          mode === "plan" &&
          (workflow?.type !== "select" || !workflow.options.some(({ id }) => id === mode))
        ) {
          throw new Error("OMP Plan requires an updated Desktop SDK backend");
        }
        const updated = await registry.updateRecord(agentId, (current) => {
          if (current.archivedAt) throw new Error(`Agent is archived: ${agentId}`);
          const featureValues = { ...current.config?.featureValues };
          if (locale !== undefined) featureValues[OMP_WORKFLOW_LOCALE_FEATURE_ID] = locale;
          let features = current.features;
          if (mode !== undefined) {
            const previous = featureValues[OMP_WORKFLOW_RESUME_FROM];
            const baseline = isOmpWorkflowSelection(previous)
              ? previous
              : normalizeOmpWorkflowSelection(
                  featureValues[OMP_WORKFLOW_FEATURE_ID] ?? workflow?.value,
                );
            if (current.persistence?.nativeHandle && mode !== baseline) {
              featureValues[OMP_WORKFLOW_RESUME_FROM] = baseline;
            } else {
              delete featureValues[OMP_WORKFLOW_RESUME_FROM];
            }
            featureValues[OMP_WORKFLOW_FEATURE_ID] = mode;
            const nextWorkflow = createOmpWorkflowFeature(
              mode,
              workflow?.type === "select" && workflow.options.some(({ id }) => id === "plan"),
              this.supportsOmpTeamWorkflow(),
              !current.config?.sandbox,
            );
            features = [
              nextWorkflow,
              ...(features ?? []).filter((feature) => feature.id !== OMP_WORKFLOW_FEATURE_ID),
            ];
          }
          return {
            ...current,
            config: { ...current.config, featureValues: migrateOmpWorkflowValues(featureValues) },
            features,
          };
        });
        this.dispatch({ type: "stored_agent_state", record: updated });
        return true;
      },
      true,
    );
  }

  async setAgentGoalObjective(
    agentId: string,
    objective: string,
    limits?: AgentGoalLimits,
  ): Promise<void> {
    await this.runLifecycleMutation(agentId, async () => {
      await this.assertNotTeamWorker(agentId);
      const agent = this.requireSessionAgent(agentId);
      if (!agent.session.setGoalObjective) throw new Error("This session does not support goals");
      await agent.session.setGoalObjective(objective, limits);
      await this.drainSessionEvents(agentId);
      agent.config.featureValues = {
        ...agent.config.featureValues,
        goal_objective: objective.trim(),
        goal_limits: limits,
      };
      this.touchUpdatedAt(agent);
      await this.persistSnapshot(agent);
      this.emitState(agent, { persist: false });
    });
  }

  async controlAgentGoal(
    agentId: string,
    action: AgentGoalAction,
  ): Promise<AgentGoalSnapshot | null> {
    return this.runLifecycleMutation(agentId, async () => {
      await this.assertNotTeamWorker(agentId);
      const agent = this.requireSessionAgent(agentId);
      if (!agent.session.controlGoal) throw new Error("This session does not support goals");
      const goal = await agent.session.controlGoal(action);
      await this.drainSessionEvents(agentId);
      this.syncFeaturesFromSession(agent);
      this.touchUpdatedAt(agent);
      await this.persistSnapshot(agent);
      this.emitState(agent, { persist: false });
      return goal;
    });
  }

  async setTitle(agentId: string, title: string): Promise<void> {
    const agent = this.requireAgent(agentId);
    const normalizedTitle = title.trim();
    if (!normalizedTitle) {
      return;
    }
    if (agent.session?.setTitle) {
      await agent.session.setTitle(normalizedTitle);
      await this.drainSessionEvents(agent.id);
      agent.config.title = normalizedTitle;
    } else if (
      this.agentsAwaitingInitialSnapshotPersist.has(agent.id) &&
      this.registry &&
      (await this.registry.get(agent.id)) === null
    ) {
      return;
    }
    this.touchUpdatedAt(agent);
    await this.persistSnapshot(agent, { title: normalizedTitle });
    this.emitState(agent, { persist: false });
  }

  async setLabels(agentId: string, labels: Record<string, string>): Promise<void> {
    await this.runLifecycleMutation(agentId, async () => {
      const agent = this.requireAgent(agentId);
      await this.writeLabels(agent.id, labels);
    });
  }

  private async writeLabels(agentId: string, patch: AgentLabelPatch): Promise<WriteLabelsResult> {
    const liveAgent = this.agents.get(agentId);
    if (liveAgent) {
      assertLabelPatchAllowed(liveAgent, patch);
      liveAgent.labels = applyLabelPatch(liveAgent.labels, patch);
      this.touchUpdatedAt(liveAgent);
      await this.persistSnapshot(liveAgent);
      this.emitState(liveAgent, { persist: false });
      const record = this.registry ? await this.registry.get(agentId) : null;
      return { record, live: true };
    }

    const nextRecord = await this.writeStoredMetadata(agentId, { labels: patch });
    return { record: nextRecord, live: false };
  }

  private async writeStoredMetadata(
    agentId: string,
    patch: AgentMetadataPatch,
  ): Promise<StoredAgentRecord> {
    const registry = this.requireRegistry();
    return registry.updateRecord(agentId, (record) => {
      const { title, labels } = patch;
      if (labels) assertLabelPatchAllowed(record, labels);
      return {
        ...record,
        ...(title ? { title } : {}),
        ...(labels ? { labels: applyLabelPatch(record.labels, labels) } : {}),
        updatedAt: this.nextStoredUpdatedAt(record),
      };
    });
  }

  async detachAgent(agentId: string): Promise<{
    record: StoredAgentRecord;
    live: boolean;
    previousParentAgentId: string | null;
  }> {
    return this.runLifecycleMutation(agentId, () => this.detachAgentUnlocked(agentId));
  }

  private async detachAgentUnlocked(agentId: string): Promise<{
    record: StoredAgentRecord;
    live: boolean;
    previousParentAgentId: string | null;
  }> {
    const registry = this.requireRegistry();
    const liveAgent = this.agents.get(agentId);
    if (liveAgent) {
      if (liveAgent.labels?.[TEAM_WORKER_LABEL]) throw new Error(TEAM_WORKER_MANAGED);
      const previousParentAgentId = getParentAgentIdFromLabels(liveAgent.labels);
      if (!previousParentAgentId) {
        await this.persistSnapshot(liveAgent);
        const record = await registry.get(agentId);
        if (!record) {
          throw new Error(`Agent not found in storage after detach: ${agentId}`);
        }
        return { record, live: true, previousParentAgentId: null };
      }

      const { record } = await this.writeLabels(agentId, detachedAgentLabelPatch(liveAgent.labels));
      if (!record) {
        throw new Error(`Agent not found in storage after detach: ${agentId}`);
      }
      return { record, live: true, previousParentAgentId };
    }

    const record = await registry.get(agentId);
    if (!record) {
      throw new Error(`Agent not found: ${agentId}`);
    }
    if (record.labels?.[TEAM_WORKER_LABEL]) throw new Error(TEAM_WORKER_MANAGED);
    const previousParentAgentId = getParentAgentIdFromLabels(record.labels);
    if (!previousParentAgentId) {
      return { record, live: false, previousParentAgentId: null };
    }

    const result = await this.writeLabels(agentId, detachedAgentLabelPatch(record.labels));
    if (!result.record) {
      throw new Error(`Agent not found in storage after detach: ${agentId}`);
    }
    return { record: result.record, live: false, previousParentAgentId };
  }

  notifyAgentState(agentId: string): void {
    const agent = this.agents.get(agentId);
    if (!agent || agent.internal) {
      return;
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  async clearAgentAttention(agentId: string): Promise<void> {
    const agent = this.agents.get(agentId) ?? this.closingAgentSnapshots.get(agentId);
    if (agent) {
      if (
        (agent.attention.requiresAttention && agent.attention.attentionReason === "permission") ||
        agent.pendingPermissions.size > 0
      ) {
        return;
      }
      if (agent.attention.requiresAttention) {
        agent.attention = { requiresAttention: false };
        this.touchUpdatedAt(agent);
      }
      await this.persistSnapshot(agent);
      const current = this.agents.get(agentId) ?? this.closingAgentSnapshots.get(agentId);
      if (current === agent) this.emitState(agent, { persist: false });
      return;
    }

    const { record, clearedAttention } = await this.requireRegistry().clearAttention(agentId);
    const current = this.agents.get(agentId) ?? this.closingAgentSnapshots.get(agentId);
    if (current) {
      // An in-flight activation may have restored the notification acknowledged
      // on disk. Clear only that same notification, not a later completion or a
      // pending permission, and persist after its registration snapshots.
      if (
        clearedAttention &&
        current.attention.requiresAttention &&
        current.pendingPermissions.size === 0 &&
        current.attention.attentionReason === clearedAttention.attentionReason &&
        current.attention.attentionTimestamp.toISOString() === clearedAttention.attentionTimestamp
      ) {
        current.attention = { requiresAttention: false };
        const persistedUpdatedAt = Date.parse(record.updatedAt);
        if (current.updatedAt.getTime() < persistedUpdatedAt) {
          current.updatedAt = new Date(persistedUpdatedAt);
        }
        this.touchUpdatedAt(current);
        await this.persistSnapshot(current);
      }
      const latest = this.agents.get(agentId) ?? this.closingAgentSnapshots.get(agentId);
      if (latest) this.emitState(latest, { persist: false });
    } else {
      this.dispatch({ type: "stored_agent_state", record });
    }
  }

  async archiveSnapshot(
    agentId: string,
    archivedAt: string,
    options?: { teamCleanup?: boolean },
  ): Promise<StoredAgentRecord> {
    if (this.teamService && !options?.teamCleanup) {
      await this.assertNotTeamWorker(agentId);
      await this.stopSelectedTeam(agentId);
    }
    const registry = this.requireRegistry();
    const liveAgent = this.getAgent(agentId);
    if (liveAgent) {
      await this.persistSnapshot(liveAgent, {
        internal: liveAgent.internal,
      });
    }

    const record = await registry.get(agentId);
    if (!record) {
      throw new Error(`Agent not found: ${agentId}`);
    }

    const nextRecord = buildArchivedAgentRecord(record, { archivedAt });
    await registry.upsert(nextRecord);

    await this.archiveNativeSessionBestEffort(record.provider, record.persistence);

    if (this.agents.has(agentId)) {
      this.notifyAgentState(agentId);
    } else {
      this.discardRetainedAgentState(agentId);
      if (!nextRecord.internal) {
        this.dispatchArchivedStoredAgent(nextRecord);
      }
    }

    await this.fireAgentArchived(agentId);
    await this.cascadeArchiveChildren(agentId);

    return nextRecord;
  }

  async unarchiveSnapshot(
    agentId: string,
    updates?: { workspaceId?: string; labels?: AgentLabelPatch },
  ): Promise<boolean> {
    const registry = this.requireRegistry();
    const record = await registry.get(agentId);
    if (!record || !record.archivedAt) {
      return false;
    }
    if (
      record.labels?.[TEAM_WORKER_LABEL] ||
      Object.hasOwn(updates?.labels ?? {}, TEAM_WORKER_LABEL)
    ) {
      throw new Error(TEAM_WORKER_MANAGED);
    }

    await this.unarchiveNativeSession(record.provider, record.persistence);

    const nextRecord: StoredAgentRecord = {
      ...record,
      ...(updates?.workspaceId ? { workspaceId: updates.workspaceId } : {}),
      ...(updates?.labels ? { labels: applyLabelPatch(record.labels, updates.labels) } : {}),
      archivedAt: null,
      updatedAt: new Date().toISOString(),
    };
    await registry.upsert(nextRecord);

    if (this.getAgent(agentId)) {
      this.notifyAgentState(agentId);
    } else if (!nextRecord.internal) {
      this.dispatch({ type: "stored_agent_state", record: nextRecord });
    }
    return true;
  }

  async unarchiveSnapshotByHandle(handle: AgentPersistenceHandle): Promise<void> {
    const registry = this.requireRegistry();
    const records = await registry.list();
    const matched = records.find(
      (record) =>
        record.persistence?.provider === handle.provider &&
        record.persistence?.sessionId === handle.sessionId,
    );
    if (!matched) {
      return;
    }

    await this.unarchiveSnapshot(matched.id);
  }

  async updateAgentMetadata(
    agentId: string,
    updates: {
      title?: string;
      labels?: Record<string, string>;
    },
  ): Promise<void> {
    await this.runLifecycleMutation(agentId, () =>
      this.updateAgentMetadataUnlocked(agentId, updates),
    );
  }

  private async updateAgentMetadataUnlocked(
    agentId: string,
    updates: {
      title?: string;
      labels?: Record<string, string>;
    },
  ): Promise<void> {
    const liveAgent = this.getAgent(agentId);
    if (liveAgent) {
      if (updates.title) {
        await this.setTitle(agentId, updates.title);
      }
      if (updates.labels) {
        await this.writeLabels(agentId, updates.labels);
      }
      return;
    }

    if (updates.title || updates.labels) await this.writeStoredMetadata(agentId, updates);
  }

  captureRunAdmission(agentId: string | null): ReadonlyMap<string, number> {
    const epochs = new Map<string, number>();
    while (agentId && !epochs.has(agentId)) {
      if (
        this.stoppingAgentIds.has(agentId) ||
        this.recoveryBlockedAgentIds.has(agentId) ||
        this.inFlightAgentCloses.has(agentId)
      ) {
        throw new Error(`Agent ${agentId} is stopping or unloading`);
      }
      epochs.set(agentId, this.stopEpochs.get(agentId) ?? 0);
      agentId = getParentAgentIdFromLabels(this.agents.get(agentId)?.labels);
    }
    return epochs;
  }

  assertRunAdmission(
    epochs: ReadonlyMap<string, number> | undefined,
    ownerId?: string | null,
  ): void {
    if (!epochs) return;
    for (const [agentId, epoch] of epochs) {
      if (ownerId && !this.isAgentInRunTree(ownerId, agentId)) continue;
      if (
        this.stoppingAgentIds.has(agentId) ||
        this.recoveryBlockedAgentIds.has(agentId) ||
        this.inFlightAgentCloses.has(agentId) ||
        (this.stopEpochs.get(agentId) ?? 0) !== epoch
      ) {
        throw new AgentRunAdmissionCancelledError(agentId);
      }
    }
  }

  private isAgentInRunTree(agentId: string, rootAgentId: string): boolean {
    const visited = new Set<string>();
    while (!visited.has(agentId)) {
      if (agentId === rootAgentId) return true;
      visited.add(agentId);
      const labels = this.agents.get(agentId)?.labels;
      // A delegated Worker can be running while its waiting parent is cold after a restart.
      if (labels?.[TEAM_WORKER_LABEL] === rootAgentId) return true;
      const parentId = getParentAgentIdFromLabels(labels);
      if (!parentId) return false;
      agentId = parentId;
    }
    return false;
  }

  private async runLifecycleMutation<T>(
    agentId: string,
    mutation: () => Promise<T>,
    allowClosing = false,
  ): Promise<T> {
    if (!allowClosing && this.inFlightAgentCloses.has(agentId))
      throw new Error(`Agent ${agentId} is unloading`);
    // Parent cascade classifies a child inside the same lane used by open-tab
    // label writes, so a received ownership update cannot be overtaken.
    const previous = this.lifecycleMutationTails.get(agentId) ?? Promise.resolve();
    const result = previous
      .catch(() => undefined)
      .then(() => {
        if (!allowClosing && this.inFlightAgentCloses.has(agentId))
          throw new Error(`Agent ${agentId} is unloading`);
        return mutation();
      });
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.lifecycleMutationTails.set(agentId, tail);
    void tail.finally(() => {
      if (this.lifecycleMutationTails.get(agentId) === tail) {
        this.lifecycleMutationTails.delete(agentId);
      }
    });
    return result;
  }

  async runAgent(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<AgentRunResult> {
    const events = this.streamAgent(agentId, prompt, options);
    const timeline: AgentTimelineItem[] = [];
    let finalText = "";
    let usage: AgentUsage | undefined;
    let canceled = false;

    for await (const event of events) {
      if (event.type === "timeline") {
        timeline.push(event.item);
      } else if (event.type === "turn_completed") {
        usage = event.usage;
      } else if (event.type === "turn_failed") {
        throw new Error(this.formatTurnFailedMessage(event));
      } else if (event.type === "turn_canceled") {
        canceled = true;
      }
    }

    finalText = this.getLastAssistantMessageFromTimeline(timeline) ?? "";

    const agent = this.requireAgent(agentId);
    const sessionId = agent.persistence?.sessionId;
    if (!sessionId) {
      throw new Error(`Agent ${agentId} has no persistence.sessionId after run completed`);
    }
    return {
      sessionId,
      finalText,
      usage,
      timeline,
      canceled,
    };
  }

  /**
   * Try to run a prompt out-of-band — i.e. without allocating a foreground turn
   * and without canceling any active turn. Returns true when the session
   * accepted the prompt as a side-effect command (e.g. /compact). Events
   * emitted by the handler flow through dispatchStream so they persist and
   * broadcast like normal timeline events.
   */
  tryRunOutOfBand(agentId: string, prompt: AgentPromptInput, options?: AgentRunOptions): boolean {
    const agent = this.requireSessionAgent(agentId);
    if (agent.provider === "omp" && readOmpBtwCommand(prompt)) {
      const emit = (event: AgentBtwEvent) => {
        if (this.agents.get(agentId) === agent && !this.recoveryBlockedAgentIds.has(agentId)) {
          this.dispatch({ type: "agent_btw", agentId, event });
        }
      };
      void (async () => {
        try {
          const handler = agent.session.tryHandleOutOfBand?.(prompt, options);
          if (!handler) throw new Error("/btw is unavailable for this conversation");
          await handler.run({
            emit: (event) => {
              if (event.type === "btw") emit(event.event);
            },
          });
        } catch (error) {
          emit({
            type: "notice",
            message: error instanceof Error ? error.message : "Side question failed",
          });
        }
      })();
      return true;
    }
    if (
      agent.labels?.[TEAM_WORKER_LABEL] ||
      agent.config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team"
    )
      return false;
    const handler = agent.session.tryHandleOutOfBand?.(prompt, options);
    if (!handler) {
      return false;
    }
    this.captureRunAdmission(agentId);
    if (options?.clientMessageId) {
      this.recordSubmittedPrompt(agent, prompt, options.clientMessageId, {
        sourceAgentId: options.sourceAgentId,
        sourceKind: options.sourceKind,
      });
      this.emitState(agent);
    }
    const dispatch = (event: AgentStreamEvent): void => {
      // Persist timeline items so they show up in fetchAgentTimeline; broadcast
      // for live subscribers. Other event types are broadcast only.
      if (event.type === "timeline") {
        this.touchUpdatedAt(agent);
        const row = this.recordTimeline(agent.id, event.item, { turnId: event.turnId });
        this.dispatchStream(
          agent.id,
          { ...event, item: row.item },
          {
            seq: row.seq,
            contentVersion: row.contentVersion,
            epoch: this.timelineStore.getEpoch(agent.id),
            timestamp: row.timestamp,
          },
        );
        return;
      }
      this.dispatchStream(agent.id, event, { timestamp: new Date().toISOString() });
    };
    void (async () => {
      try {
        await handler.run({ emit: dispatch });
      } catch (error) {
        const text = error instanceof Error ? error.message : "Out-of-band command failed";
        dispatch({
          type: "timeline",
          provider: agent.provider,
          item: { type: "assistant_message", text: `[Error] ${text}` },
        });
      }
    })();
    return true;
  }

  async appendTimelineItem(agentId: string, item: AgentTimelineItem): Promise<void> {
    const agent = this.requireAgent(agentId);
    item = limitAgentTimelineItemContent(item);
    this.touchUpdatedAt(agent);
    const row = this.recordTimeline(agentId, item);
    this.dispatchStream(
      agentId,
      {
        type: "timeline",
        item: row.item,
        provider: agent.provider,
      },
      {
        seq: row.seq,
        contentVersion: row.contentVersion,
        epoch: this.timelineStore.getEpoch(agentId),
        timestamp: row.timestamp,
      },
    );
    await this.persistSnapshot(agent);
  }

  async emitLiveTimelineItem(agentId: string, item: AgentTimelineItem): Promise<void> {
    const agent = this.requireAgent(agentId);
    this.touchUpdatedAt(agent);
    this.dispatchStream(agentId, {
      type: "timeline",
      item,
      provider: agent.provider,
    });
  }

  private async startPendingForegroundTurn(params: {
    agent: ActiveManagedAgent;
    agentId: string;
    pendingRun: PendingForegroundRun;
    prompt: AgentPromptInput;
    options?: AgentRunOptions;
    admission: ReadonlyMap<string, number>;
  }): Promise<string> {
    const { agent, agentId, pendingRun, prompt, options, admission } = params;
    try {
      this.assertRunAdmission(admission, agentId);
      this.captureRunAdmission(agentId);
      if (pendingRun.settled) {
        throw new Error(`Agent ${agentId} run was canceled before its turn started`);
      }
      this.startingForegroundRunTokens.add(pendingRun.token);
      const team = this.teamService;
      const workerLead = agent.labels?.[TEAM_WORKER_LABEL];
      const isLead = agent.config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team";
      let runOptions = options;
      let result: { turnId: string };
      try {
        if (workerLead) {
          if (
            !team?.hasWorkerTicket(agentId, options?.desktopTeamTicket) ||
            options?.desktopTeamTicket?.leadId !== workerLead ||
            !options.desktopTeamBrief
          )
            throw new Error(TEAM_WORKER_MANAGED);
        } else if (isLead) {
          if (!team || !this.supportsTeamWorkflowForProvider(agent.provider))
            throw new Error(TEAM_SDK_REQUIRED);
          const text = submittedPromptText(prompt);
          const { brief, accountId, predictionUser } = await team.admitLead(
            agentId,
            pendingRun.token,
            text || "Attachment",
            options,
            teamPredictionUser(agent.provider, text, options),
          );
          if (team.getLeadToken(agentId) !== pendingRun.token)
            throw new AgentRunAdmissionCancelledError(agentId);
          runOptions = {
            ...options,
            desktopTeamBrief: brief,
            desktopTeamPredictionUser: predictionUser,
            desktopTeamAccountId: accountId === undefined ? undefined : Number(accountId),
          };
        }
        this.assertRunAdmission(admission, agentId);
        if (pendingRun.settled) throw new AgentRunAdmissionCancelledError(agentId);
        result = await agent.session.startTurn(prompt, runOptions);
      } finally {
        this.startingForegroundRunTokens.delete(pendingRun.token);
      }
      if (pendingRun.settled) {
        throw new Error(`Agent ${agentId} run was canceled before its turn started`);
      }
      return result.turnId;
    } catch (error) {
      await this.teamService?.settleLead(
        agentId,
        pendingRun.token,
        error instanceof Error ? error.message : "Failed to start Team turn",
      );
      if (error instanceof AgentRunAdmissionCancelledError) {
        this.runs.settleForegroundRun(agentId, pendingRun.token);
        throw error;
      }
      if (pendingRun.settled) {
        throw error;
      }
      agent.pendingReplacement = false;
      const errorMsg = error instanceof Error ? error.message : "Failed to start turn";
      await this.handleStreamEvent(agent, {
        type: "turn_failed",
        provider: agent.provider,
        error: errorMsg,
      });
      this.finalizeForegroundTurn(agent);
      this.runs.settleForegroundRun(agentId, pendingRun.token);
      throw error;
    }
  }

  streamAgent(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
    workingStartedAt?: Date,
  ): AsyncGenerator<AgentStreamEvent> {
    const existingAgent = this.requireSessionAgent(agentId);
    if (
      existingAgent.labels?.[TEAM_WORKER_LABEL] &&
      !this.teamService?.hasWorkerTicket(agentId, options?.desktopTeamTicket)
    ) {
      throw new Error(TEAM_WORKER_MANAGED);
    }
    const admission = this.captureRunAdmission(agentId);
    this.logger.trace(
      {
        agentId,
        provider: existingAgent.provider,
        sessionId: existingAgent.persistence?.sessionId ?? undefined,
        turnId: existingAgent.activeForegroundTurnId ?? undefined,
        lifecycle: existingAgent.lifecycle,
        activeForegroundTurnId: existingAgent.activeForegroundTurnId,
        hasTrackedRun: this.runs.hasRun(agentId),
        promptType: typeof prompt === "string" ? "string" : "structured",
        hasRunOptions: Boolean(options),
      },
      "agent.manager.stream.request",
    );
    if (existingAgent.activeForegroundTurnId || this.runs.hasRun(agentId)) {
      this.logger.trace(
        {
          agentId,
          provider: existingAgent.provider,
          sessionId: existingAgent.persistence?.sessionId ?? undefined,
          turnId: existingAgent.activeForegroundTurnId ?? undefined,
          lifecycle: existingAgent.lifecycle,
          hasTrackedRun: this.runs.hasRun(agentId),
        },
        "agent.manager.stream.reject",
      );
      throw new Error(`Agent ${agentId} already has an active run`);
    }

    const agent = existingAgent;
    const isReplacement = agent.pendingReplacement;
    agent.lastError = undefined;

    const pendingRun = this.runs.createPendingRun(agentId);

    const streamForwarder = async function* streamForwarder(this: AgentManager) {
      let turnId: string;
      let turnStream: ReturnType<AgentRunState["createTurnStream"]> | null = null;
      turnId = await this.startPendingForegroundTurn({
        agent,
        agentId,
        pendingRun,
        prompt,
        options,
        admission,
      });

      if (isReplacement) {
        agent.pendingReplacement = false;
      }
      const turnStartedAt = workingStartedAt ?? new Date();
      pendingRun.started = true;
      pendingRun.turnId = turnId;
      agent.activeForegroundTurnId = turnId;
      this.openActiveTurn(agent, turnId, turnStartedAt);
      agent.lifecycle = "running";
      this.touchUpdatedAt(agent);
      // AgentManager owns the accepted-turn boundary. Publish liveness before the canonical
      // prompt so clients can retire optimistic activity without painting an idle frame.
      // The provider's duplicate start for this turn is suppressed at the ingestion boundary.
      this.dispatchStream(
        agent.id,
        { type: "turn_started", provider: agent.provider, turnId },
        { timestamp: turnStartedAt.toISOString() },
      );
      const stagedSubmittedPromptEcho = options?.clientMessageId
        ? pendingRun.stagedEvents.find(
            (event): event is Extract<AgentStreamEvent, { type: "timeline" }> =>
              event.type === "timeline" &&
              event.item.type === "user_message" &&
              event.item.clientMessageId === options.clientMessageId,
          )
        : undefined;
      if (options?.clientMessageId) {
        this.recordSubmittedPrompt(agent, prompt, options.clientMessageId, {
          messageId: options.clientMessageId,
          turnId,
          sourceAgentId: options.sourceAgentId,
          sourceKind: options.sourceKind,
          ...(workingStartedAt ? { workingStartedAt: workingStartedAt.toISOString() } : {}),
          providerMessageId:
            stagedSubmittedPromptEcho?.item.type === "user_message"
              ? stagedSubmittedPromptEcho.item.messageId
              : undefined,
          rewindStatus:
            stagedSubmittedPromptEcho?.item.type === "user_message"
              ? stagedSubmittedPromptEcho.item.rewindStatus
              : undefined,
        });
      }
      for (const stagedEvent of pendingRun.stagedEvents.splice(0)) {
        const isAcceptedTurnStart =
          stagedEvent.type === "turn_started" && getAgentStreamEventTurnId(stagedEvent) === turnId;
        if (isAcceptedTurnStart || stagedEvent === stagedSubmittedPromptEcho) {
          continue;
        }
        this.enqueueSessionEvent(agent.id, stagedEvent);
      }
      this.emitState(agent);
      this.logger.trace(
        {
          agentId,
          provider: agent.provider,
          sessionId: agent.persistence?.sessionId ?? undefined,
          turnId,
          lifecycle: agent.lifecycle,
          activeForegroundTurnId: agent.activeForegroundTurnId,
        },
        "agent.manager.stream.start",
      );

      turnStream = this.runs.createTurnStream(turnId);
      this.runs.addWaiter(agent, turnStream.waiter);

      try {
        const acceptedTurnStartedEvent: AgentStreamEvent = {
          type: "turn_started",
          provider: agent.provider,
          turnId,
        };
        yield acceptedTurnStartedEvent;
        for await (const event of turnStream.events(isTurnTerminalEvent)) {
          yield event;
        }
      } finally {
        if (turnStream) {
          this.runs.deleteWaiter(agent, turnStream.waiter);
        }
        this.runs.settleForegroundRun(agentId, pendingRun.token);
        if (agent.config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team")
          this.teamService?.kick(agentId);
        if (!agent.activeForegroundTurnId) {
          await this.refreshRuntimeInfo(agent);
        }
      }
    }.call(this);

    return streamForwarder;
  }

  private finalizeForegroundTurn(
    agent: ActiveManagedAgent,
    turnId?: string,
    normalCompletion = false,
  ): void {
    const mutableAgent = agent;
    if (turnId) {
      this.runs.rememberFinalizedTurn(mutableAgent, turnId);
    }
    mutableAgent.activeForegroundTurnId = null;
    this.applyActiveTurnTerminal(mutableAgent, turnId);
    const terminalError = mutableAgent.lastError;
    const shouldHoldBusyForReplacement = mutableAgent.pendingReplacement && !terminalError;
    let nextLifecycle: "running" | "error" | "idle";
    if (shouldHoldBusyForReplacement) {
      nextLifecycle = "running";
    } else if (terminalError) {
      nextLifecycle = "error";
    } else {
      nextLifecycle = "idle";
    }
    mutableAgent.lifecycle = nextLifecycle;
    const persistenceHandle =
      mutableAgent.session.describePersistence() ??
      (mutableAgent.runtimeInfo?.sessionId
        ? { provider: mutableAgent.provider, sessionId: mutableAgent.runtimeInfo.sessionId }
        : null);
    if (persistenceHandle) {
      mutableAgent.persistence = attachPersistenceCwd(persistenceHandle, mutableAgent.cwd);
    }
    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: mutableAgent.persistence?.sessionId ?? undefined,
        turnId,
        lifecycle: mutableAgent.lifecycle,
        terminalError,
        pendingReplacement: mutableAgent.pendingReplacement,
      },
      "agent.manager.finalize",
    );
    if (!shouldHoldBusyForReplacement) {
      this.touchUpdatedAt(mutableAgent);
      this.emitState(mutableAgent, { normalCompletion });
    }
  }

  private openActiveTurn(agent: ActiveManagedAgent, turnId: string, startedAt: Date): void {
    if (agent.activeTurnId !== turnId) agent.workingIntent = undefined;
    agent.activeTurnId = turnId;
    agent.activeTurnStartedAt = startedAt;
  }

  private applyActiveTurnTerminal(
    agent: ActiveManagedAgent,
    turnId?: string,
    fromHistory = false,
  ): ActiveTurnTerminalDisposition {
    if (fromHistory) return "stale";
    if (!agent.activeTurnId) return "untracked";
    if (turnId && agent.activeTurnId !== turnId) return "stale";
    agent.activeTurnId = null;
    agent.activeTurnStartedAt = null;
    agent.workingIntent = undefined;
    return "closed_current";
  }

  async replaceAgentRun(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<AsyncGenerator<AgentStreamEvent>> {
    this.requireAgent(agentId);
    const admission = this.captureRunAdmission(agentId);
    if (!this.hasInFlightRun(agentId)) {
      return this.streamAgent(agentId, prompt, options);
    }

    const agent = this.requireSessionAgent(agentId);
    if (agent.labels?.[TEAM_WORKER_LABEL]) throw new Error(TEAM_WORKER_MANAGED);
    if (agent.config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team")
      throw new Error("Use steer or stop for an active Team turn");
    agent.pendingReplacement = true;
    agent.lifecycle = "running";
    this.touchUpdatedAt(agent);
    this.emitState(agent);

    let cancellationConfirmed = false;
    try {
      await this.cancelAgentRunBefore(agentId, "replace");
      cancellationConfirmed = true;
      this.assertRunAdmission(admission, agentId);
      return this.streamAgent(agentId, prompt, options);
    } catch (error) {
      this.finishFailedReplacement(agent, cancellationConfirmed);
      throw error;
    }
  }

  private finishFailedReplacement(agent: ActiveManagedAgent, restoreIfIdle: boolean): void {
    const current = this.agents.get(agent.id);
    if (!current || current.session !== agent.session) return;
    current.pendingReplacement = false;
    if (restoreIfIdle) this.restoreIdleRunLifecycle(current);
  }

  private restoreIdleRunLifecycle(agent: ActiveManagedAgent, cancelReplacement = false): void {
    if (agent.activeTurnId || agent.activeForegroundTurnId || this.runs.hasRun(agent.id)) return;
    if (cancelReplacement) agent.pendingReplacement = false;
    if (agent.pendingReplacement) return;
    const lifecycle = agent.lastError ? "error" : "idle";
    if (agent.lifecycle === lifecycle) return;
    agent.lifecycle = lifecycle;
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  async steerAgentRun(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentSteerOptions,
  ): Promise<SteerResult> {
    const agent = this.requireSessionAgent(agentId);
    if (agent.labels?.[TEAM_WORKER_LABEL]) throw new Error(TEAM_WORKER_MANAGED);
    if (
      agent.config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team" &&
      options?.sourceKind !== "user"
    ) {
      throw new Error("Only a Desktop user can steer an active Team leader");
    }
    const expectedTurnId = agent.activeForegroundTurnId ?? agent.activeTurnId;
    if (!expectedTurnId) {
      return { status: "unavailable", reason: "no_active_turn" };
    }
    if (!agent.session.steerActiveTurn) {
      return { status: "unavailable", reason: "unsupported" };
    }
    const result = await this.runSteerAdmission(agent, expectedTurnId, prompt, options);
    // An unavailable answer is only safe to fall back from while this admission
    // still owns the active turn. Never let an A admission replace a later B.
    if (result.status === "unavailable" && agent.activeTurnId !== expectedTurnId) {
      throw new Error("Active turn changed before steering could be delivered");
    }
    return result;
  }

  async steerOrReplaceActiveTurn(
    agentId: string,
    prompt: AgentPromptInput,
    options?: ActiveTurnSteerDispatchOptions,
  ): Promise<ActiveTurnSteerDispatchResult> {
    const agent = this.requireSessionAgent(agentId);
    if (agent.labels?.[TEAM_WORKER_LABEL]) throw new Error(TEAM_WORKER_MANAGED);
    const isTeamLead = agent.config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team";
    if (isTeamLead && options?.sourceKind !== "user")
      throw new Error("Only a Desktop user can steer an active Team leader");
    const expectedTurnId = agent.activeForegroundTurnId ?? agent.activeTurnId;
    if (!expectedTurnId) {
      return { status: "inactive" };
    }

    const result = agent.session.steerActiveTurn
      ? await this.runSteerAdmission(agent, expectedTurnId, prompt, options)
      : { status: "unavailable" as const, reason: "unsupported" as const };
    if (result.status === "accepted") {
      return { status: "steered" };
    }
    if (result.reason !== "unsupported") {
      return result;
    }
    if (options?.replaceOnUnavailable === false) {
      return result;
    }

    // Only unsupported steering keeps the existing replacement behavior. Identity failures above
    // must remain unavailable so they can never cancel or replace a different active turn.
    if (agent.activeForegroundTurnId === null && agent.activeTurnId === expectedTurnId) {
      return { status: "inactive" };
    }

    await this.beforeSteerUnavailableFallback?.({ agentId, expectedTurnId });
    this.assertSteerAdmissionOwnsTurn(agent, expectedTurnId);
    return {
      status: "replaced",
      iterator: await this.replaceAdmittedForegroundTurn(
        agent,
        expectedTurnId,
        prompt,
        isTeamLead,
        stripSteerOptions(options),
      ),
    };
  }

  private assertSteerAdmissionOwnsTurn(agent: ActiveManagedAgent, expectedTurnId: string): void {
    if (agent.activeTurnId !== expectedTurnId) {
      throw new Error("Active turn changed before steering could be delivered");
    }
  }

  private async runSteerAdmission(
    agent: ActiveManagedAgent,
    expectedTurnId: string,
    prompt: AgentPromptInput,
    options?: AgentSteerOptions,
  ): Promise<SteerResult> {
    const admission = this.captureRunAdmission(agent.id);
    const onConsumed =
      options?.sourceKind === "user" && options.clientMessageId
        ? this.teamService?.bindUserReply(agent.id)
        : undefined;
    return this.runForegroundMutation(agent.id, async () => {
      await this.drainSessionEvents(agent.id);
      this.assertRunAdmission(admission, agent.id);
      this.agentStreamCoalescer.flushFor(agent.id);
      this.assertSteerAdmissionOwnsTurn(agent, expectedTurnId);
      const barrier: SteerEventBarrier = { events: [] };
      this.steerEventBarriers.set(agent.id, barrier);
      try {
        const result = await agent.session.steerActiveTurn!(prompt, {
          ...options,
          expectedTurnId,
          onConsumed,
        });
        if (result.status === "accepted") {
          await this.recordAcceptedSteer(agent, prompt, options, expectedTurnId, result);
        }
        return result;
      } finally {
        if (this.steerEventBarriers.get(agent.id) === barrier) {
          this.steerEventBarriers.delete(agent.id);
        }
        for (const event of barrier.events) {
          this.enqueueSessionEvent(agent.id, event);
        }
        await this.drainSessionEvents(agent.id);
      }
    });
  }

  private async runForegroundMutation<T>(agentId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.foregroundMutationTails.get(agentId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(operation);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.foregroundMutationTails.set(agentId, tail);
    try {
      return await run;
    } finally {
      if (this.foregroundMutationTails.get(agentId) === tail) {
        this.foregroundMutationTails.delete(agentId);
      }
    }
  }

  private async replaceAdmittedForegroundTurn(
    agent: ActiveManagedAgent,
    expectedTurnId: string,
    prompt: AgentPromptInput,
    isTeamLead: boolean,
    options?: AgentRunOptions,
  ): Promise<AsyncGenerator<AgentStreamEvent>> {
    this.assertSteerAdmissionOwnsTurn(agent, expectedTurnId);
    const admission = this.captureRunAdmission(agent.id);
    const workingStartedAt = agent.activeTurnStartedAt ?? undefined;
    agent.pendingReplacement = true;
    agent.lifecycle = "running";
    this.touchUpdatedAt(agent);
    this.emitState(agent);

    let cancellationConfirmed = false;
    try {
      if (isTeamLead) {
        await this.cancelTeamLeadTurnBeforeReplace(agent, expectedTurnId);
      } else {
        await this.cancelAgentRunBefore(agent.id, "replace");
      }
      cancellationConfirmed = true;
      this.assertRunAdmission(admission, agent.id);
      return this.streamAgent(agent.id, prompt, options, workingStartedAt);
    } catch (error) {
      // The Lead may already have published its terminal event before interrupt()
      // rejected or the event drain timed out. Never leave that idle Lead held busy.
      this.finishFailedReplacement(agent, isTeamLead || cancellationConfirmed);
      if (isTeamLead) this.teamService?.kick(agent.id);
      throw error;
    }
  }

  private async cancelTeamLeadTurnBeforeReplace(
    agent: ActiveManagedAgent,
    expectedTurnId: string,
  ): Promise<void> {
    const deadline = Date.now() + this.rescueTimeouts.interruptSessionMs;
    const result = await this.cancelAgentRunInForegroundLane(
      agent.id,
      "replacement",
      agent.session,
      deadline,
      expectedTurnId,
    );
    if (result.status !== "settled") {
      throw new AgentRunCancellationError(agent.id, "replace_team_lead");
    }
  }

  private async recordAcceptedSteer(
    agent: ActiveManagedAgent,
    prompt: AgentPromptInput,
    options: AgentRunOptions | undefined,
    expectedTurnId: string,
    admission: Extract<SteerResult, { status: "accepted" }>,
  ): Promise<void> {
    const clientMessageId = options?.clientMessageId;
    if (!clientMessageId) return;
    if (admission.userMessageEcho === "provider") {
      if (options?.sourceKind) {
        const kinds = this.pendingPromptKinds.get(agent.id) ?? new Map();
        kinds.set(clientMessageId, options.sourceKind);
        this.pendingPromptKinds.set(agent.id, kinds);
      }
      if (options?.sourceAgentId) {
        let sources = this.pendingPromptSources.get(agent.id);
        if (!sources) {
          sources = new Map();
          this.pendingPromptSources.set(agent.id, sources);
        }
        sources.set(clientMessageId, options.sourceAgentId);
      }
      return;
    }
    this.recordSubmittedPrompt(agent, prompt, clientMessageId, {
      messageId: clientMessageId,
      turnId: expectedTurnId,
      sourceAgentId: options?.sourceAgentId,
      sourceKind: options?.sourceKind,
      ...(agent.activeTurnStartedAt
        ? { workingStartedAt: agent.activeTurnStartedAt.toISOString() }
        : {}),
    });
    this.emitState(agent);
  }

  async waitForAgentRunStart(agentId: string, options?: WaitForAgentStartOptions): Promise<void> {
    const snapshot = this.getAgent(agentId);
    if (!snapshot) {
      throw new Error(`Agent ${agentId} not found`);
    }

    const pendingRun = this.runs.getPendingRun(agentId);
    if ((snapshot.lifecycle === "running" || pendingRun?.started) && !snapshot.pendingReplacement) {
      return;
    }

    if (!snapshot.activeForegroundTurnId && !pendingRun && !snapshot.pendingReplacement) {
      throw new Error(`Agent ${agentId} has no pending run`);
    }

    if (options?.signal?.aborted) {
      throw createAbortError(options.signal, "wait_for_agent_start aborted");
    }

    await new Promise<void>((resolvePromise, reject) => {
      if (options?.signal?.aborted) {
        reject(createAbortError(options.signal, "wait_for_agent_start aborted"));
        return;
      }

      let unsubscribe: (() => void) | null = null;
      let abortHandler: (() => void) | null = null;

      const cleanup = () => {
        if (unsubscribe) {
          try {
            unsubscribe();
          } catch {
            // ignore cleanup errors
          }
          unsubscribe = null;
        }
        if (abortHandler && options?.signal) {
          try {
            options.signal.removeEventListener("abort", abortHandler);
          } catch {
            // ignore cleanup errors
          }
          abortHandler = null;
        }
      };

      const finishOk = () => {
        cleanup();
        resolvePromise();
      };

      const finishErr = (error: unknown) => {
        cleanup();
        reject(error);
      };

      if (options?.signal) {
        abortHandler = () =>
          finishErr(createAbortError(options.signal, "wait_for_agent_start aborted"));
        options.signal.addEventListener("abort", abortHandler, { once: true });
      }

      const checkCurrentState = () => {
        const current = this.getAgent(agentId);
        if (!current) {
          finishErr(new Error(`Agent ${agentId} not found`));
          return true;
        }

        const currentPendingRun = this.runs.getPendingRun(agentId);
        if (
          (current.lifecycle === "running" || currentPendingRun?.started) &&
          !current.pendingReplacement
        ) {
          finishOk();
          return true;
        }

        if (
          current.lifecycle === "error" &&
          current.lastError !== undefined &&
          !currentPendingRun?.started
        ) {
          finishErr(new Error(current.lastError || "Provider run failed"));
          return true;
        }

        if (!currentPendingRun && !current.activeForegroundTurnId && !current.pendingReplacement) {
          finishErr(new Error(`Agent ${agentId} run finished before starting`));
          return true;
        }

        return false;
      };

      unsubscribe = this.subscribe(
        (event) => {
          if (event.type !== "agent_state" || event.agent.id !== agentId) {
            return;
          }
          checkCurrentState();
        },
        { agentId, replayState: false },
      );

      checkCurrentState();
    });
  }

  async respondToPermission(
    agentId: string,
    requestId: string,
    response: AgentPermissionResponse,
    origin: PermissionOrigin = "agent",
  ): Promise<AgentPermissionResult | void> {
    const agent = this.requireAgent(agentId);
    if (!agent.labels?.[TEAM_WORKER_LABEL])
      return this.deliverPermissionResponse(agent, requestId, response);
    if (!this.teamService) throw new Error(TEAM_WORKER_MANAGED);
    return this.teamService.approvals.humanDecision(agentId, requestId, response, origin);
  }

  private async deliverPermissionResponse(
    agent: LiveManagedAgent,
    requestId: string,
    response: AgentPermissionResponse,
  ): Promise<AgentPermissionResult | void> {
    agent.inFlightPermissionResponses.add(requestId);

    try {
      const result = await agent.session.respondToPermission(requestId, response);
      agent.pendingPermissions.delete(requestId);

      try {
        await this.refreshSessionState(agent);
      } catch {
        // Ignore refresh errors - state sync after permission approval is best effort.
      }

      this.touchUpdatedAt(agent);
      await this.persistSnapshot(agent);
      this.emitState(agent);

      const bufferedResolution = agent.bufferedPermissionResolutions.get(requestId);
      if (bufferedResolution) {
        agent.bufferedPermissionResolutions.delete(requestId);
        this.dispatchStream(agent.id, bufferedResolution, { timestamp: new Date().toISOString() });
      }

      return result;
    } finally {
      agent.inFlightPermissionResponses.delete(requestId);
      agent.bufferedPermissionResolutions.delete(requestId);
    }
  }

  private async stopSelectedTeam(agentId: string): Promise<boolean> {
    if (!this.teamService) return false;
    const agent = this.agents.get(agentId) ?? (await this.registry?.get(agentId));
    if (agent?.config?.featureValues?.[OMP_WORKFLOW_FEATURE_ID] !== "team") return false;
    await this.teamService.control(agentId, "stop");
    return true;
  }

  async cancelAgentRun(
    agentId: string,
    reason: AgentInterruptReason = "user",
  ): Promise<AgentRunCancellationResult> {
    if (this.teamService) {
      await this.assertNotTeamWorker(agentId);
      try {
        if (await this.stopSelectedTeam(agentId)) return { status: "settled" };
      } catch (error) {
        this.logger.warn({ agentId, error }, "Team stop did not settle");
        return { status: "refused" };
      }
    }
    this.requireSessionAgent(agentId, true);
    return this.cancelManagedRunTree(agentId, reason);
  }

  private async cancelManagedRunTree(
    agentId: string,
    reason: AgentInterruptReason,
  ): Promise<AgentRunCancellationResult> {
    if (reason === "user") {
      this.stoppingAgentIds.set(agentId, (this.stoppingAgentIds.get(agentId) ?? 0) + 1);
      this.stopEpochs.set(agentId, (this.stopEpochs.get(agentId) ?? 0) + 1);
    }
    try {
      return await this.cancelAgentRunTree(agentId, reason);
    } finally {
      if (reason === "user") {
        const remaining = (this.stoppingAgentIds.get(agentId) ?? 1) - 1;
        if (remaining > 0) this.stoppingAgentIds.set(agentId, remaining);
        else this.stoppingAgentIds.delete(agentId);
      }
    }
  }

  private async cancelAgentRunTree(
    rootAgentId: string,
    reason: AgentInterruptReason,
  ): Promise<AgentRunCancellationResult> {
    const deadline = Date.now() + this.rescueTimeouts.interruptSessionMs;
    const attemptedAgents = new Map<string, { session: AgentSession; token: string | null }>();
    const attemptedNativeChildren = new Map<AgentSession, Set<string>>();
    const outcomes: PromiseSettledResult<AgentRunCancellationResult>[] = [];
    const refusal = { status: "fulfilled", value: { status: "refused" } } as const;

    // Ownership classification and cancellation admission share the label lane.
    // Release it before awaiting cleanup: an interrupted tool may itself need
    // setLabels/detach, and overlapping parent/child Stops must not deadlock.
    while (true) {
      const candidates = Array.from(this.agents.values()).filter((agent) => {
        if (!agent.session || !this.isAgentInRunTree(agent.id, rootAgentId)) return false;
        const attempted = attemptedAgents.get(agent.id);
        const run = this.runs.getRun(agent.id);
        return (
          !attempted ||
          attempted.session !== agent.session ||
          (run !== null && attempted.token !== run.token) ||
          this.providerSubagents
            .list(agent.id)
            .some(
              (child) =>
                child.status === "running" &&
                !isProviderSubagentReadOnly(child) &&
                !attemptedNativeChildren.get(agent.session!)?.has(child.id),
            )
        );
      });
      if (candidates.length === 0) break;
      if (Date.now() >= deadline) {
        outcomes.push(refusal);
        break;
      }

      const batches = await Promise.allSettled(
        candidates.map(async (snapshot) => {
          const expectedParentId = getParentAgentIdFromLabels(snapshot.labels);
          let completion: Promise<PromiseSettledResult<AgentRunCancellationResult>[]> =
            Promise.resolve([]);
          const admission = this.runLifecycleMutation(
            snapshot.id,
            async () => {
              if (Date.now() >= deadline) {
                return { completion: Promise.resolve([refusal]) };
              }
              const agent = this.agents.get(snapshot.id);
              if (
                !agent?.session ||
                getParentAgentIdFromLabels(agent.labels) !== expectedParentId ||
                !this.isAgentInRunTree(agent.id, rootAgentId)
              ) {
                return { completion: Promise.resolve([]) };
              }
              const drained = await this.waitWithTimeout({
                operation: this.drainSessionEvents(agent.id),
                timeoutMs: Math.max(0, deadline - Date.now()),
              });
              if (drained === "timed_out" || Date.now() >= deadline) {
                return { completion: Promise.resolve([refusal]) };
              }
              const run = this.getCancellationRun(agent);
              const attempted = attemptedAgents.get(agent.id);
              const cancelOwn =
                !attempted ||
                attempted.session !== agent.session ||
                (run !== null && attempted.token !== run.token);
              attemptedAgents.set(agent.id, { session: agent.session, token: run?.token ?? null });
              let nativeIds = attemptedNativeChildren.get(agent.session);
              if (!nativeIds) {
                nativeIds = new Set();
                attemptedNativeChildren.set(agent.session, nativeIds);
              }
              const nativeChildren = this.providerSubagents
                .list(agent.id)
                .filter(
                  (child) =>
                    child.status === "running" &&
                    !isProviderSubagentReadOnly(child) &&
                    !nativeIds.has(child.id),
                );
              for (const child of nativeChildren) nativeIds.add(child.id);
              // Interrupt the parent concurrently, so it cannot keep admitting work
              // while child cancellation waits for its execution to wind down.
              const expectedSession = agent.session;
              const operations: Promise<AgentRunCancellationResult>[] = [
                ...(cancelOwn
                  ? [
                      this.cancelAgentRunInForegroundLane(
                        agent.id,
                        reason,
                        expectedSession,
                        deadline,
                      ),
                    ]
                  : []),
                ...nativeChildren.map(async (child) => {
                  await this.cancelProviderSubagentBeforeDeadline(agent.id, child.id, deadline);
                  return { status: "settled" } as const;
                }),
              ];
              return { completion: Promise.allSettled(operations) };
            },
            true,
          ).then((batch) => {
            completion = batch.completion;
            return undefined;
          });
          const admitted = await this.waitWithTimeout({
            operation: admission,
            timeoutMs: Math.max(0, deadline - Date.now()),
            onLateError: (error) => {
              this.logger.warn(
                { err: error, agentId: snapshot.id },
                "Cancellation admission failed after timeout",
              );
            },
          });
          if (admitted === "timed_out") {
            return { completion: Promise.resolve([refusal]) };
          }
          return { completion };
        }),
      );
      for (const batch of batches) {
        if (batch.status === "rejected") outcomes.push(batch);
        else outcomes.push(...(await batch.value.completion));
      }
      // A cancellation may itself publish another child or an autonomous turn.
      // Drain every visited owner and repeat until no new work is left to attempt.
      const drained = await this.waitWithTimeout({
        operation: Promise.all(
          Array.from(attemptedAgents.keys(), (id) => this.drainSessionEvents(id)),
        ).then(() => undefined),
        timeoutMs: Math.max(0, deadline - Date.now()),
      });
      if (drained === "timed_out") {
        outcomes.push(refusal);
        break;
      }
    }

    const failure = outcomes.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
    const cancellations = outcomes.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    if (cancellations.some((result) => result.status === "refused")) return { status: "refused" };
    if (cancellations.some((result) => result.status === "settled")) return { status: "settled" };
    return { status: "not_running" };
  }

  private async cancelAgentRunInForegroundLane(
    agentId: string,
    reason: AgentInterruptReason,
    expectedSession: AgentSession,
    deadline: number,
    expectedTurnId?: string,
  ): Promise<AgentRunCancellationResult> {
    let result: AgentRunCancellationResult = { status: "refused" };
    const cancellation = this.runForegroundMutation(agentId, async () => {
      if (Date.now() >= deadline) return { status: "refused" } as const;
      if (this.agents.get(agentId)?.session !== expectedSession) {
        return { status: "not_running" } as const;
      }
      if (expectedTurnId !== undefined) {
        const run = this.runs.getPendingRun(agentId);
        if (run?.turnId !== expectedTurnId) return { status: "not_running" } as const;
        run.interruptedForReplacement = true;
      }
      return this.cancelAgentRunNow(agentId, reason, deadline);
    }).then((outcome) => {
      result = outcome;
      return undefined;
    });
    const settlement = await this.waitWithTimeout({
      operation: cancellation,
      timeoutMs: Math.max(0, deadline - Date.now()),
      onLateError: (error) => {
        this.logger.warn(
          { err: error, agentId },
          "Cancellation failed after foreground lane timeout",
        );
      },
    });
    return settlement === "completed" ? result : { status: "refused" };
  }

  private getCancellationRun(agent: ActiveManagedAgent): TrackedAgentRun | null {
    const run = this.runs.getRun(agent.id);
    if (run) return run;
    const turnId = agent.activeTurnId ?? agent.activeForegroundTurnId;
    return turnId ? this.runs.trackAutonomousRun(agent.id, turnId) : null;
  }

  private async cancelAgentRunNow(
    agentId: string,
    reason: AgentInterruptReason,
    deadline: number,
  ): Promise<AgentRunCancellationResult> {
    const agent = this.requireSessionAgent(agentId, true);
    const run = this.getCancellationRun(agent);
    if (
      run?.kind === "foreground" &&
      !run.started &&
      !this.startingForegroundRunTokens.has(run.token)
    ) {
      // This iterator has never invoked the provider. Withdraw it locally;
      // its later first next() must not start execution after Stop returns.
      this.runs.settleForegroundRun(agentId, run.token);
    }

    const interruptAcknowledged = await this.interruptSession(
      agent.session,
      agentId,
      reason,
      deadline,
    );
    // Idle sessions can still own detached-from-turn tools and background jobs.
    // Attempt these even if interrupt failed, and propagate failures to the caller.
    const stoppedBackgroundProcesses = await this.stopBackgroundProcessesForCancellation(
      agent,
      deadline,
    );
    if (stoppedBackgroundProcesses === null) return { status: "refused" };
    const drained = await this.waitWithTimeout({
      operation: this.drainSessionEvents(agentId),
      timeoutMs: Math.max(0, deadline - Date.now()),
    });
    if (drained === "timed_out") return { status: "refused" };
    if (!interruptAcknowledged) return { status: "refused" };
    // Older replacement races could leave a registry entry with no provider turn.
    // Only retire that entry after acknowledged interruption, owned cleanup, and event drain.
    if (
      run?.kind === "autonomous" &&
      run.turnId === null &&
      this.runs.getRun(agentId) === run &&
      !agent.activeTurnId &&
      !agent.activeForegroundTurnId
    ) {
      this.runs.settleTerminalRun(agentId, undefined);
    }
    if (!run) {
      this.restoreIdleRunLifecycle(agent, reason === "user");
      return { status: stoppedBackgroundProcesses > 0 ? "settled" : "not_running" };
    }
    if (!(await this.waitForCancelledRun(agent, run, interruptAcknowledged, deadline))) {
      return { status: "refused" };
    }
    this.restoreIdleRunLifecycle(agent, reason === "user");

    if (agent.pendingPermissions.size > 0) {
      this.resolvePendingPermissionsForAgent(agent, agent.provider, undefined, "Interrupted");
      this.touchUpdatedAt(agent);
      this.emitState(agent);
    }
    return { status: "settled" };
  }

  private async waitForCancelledRun(
    agent: ActiveManagedAgent,
    run: TrackedAgentRun,
    interruptAcknowledged: boolean,
    deadline: number,
  ): Promise<boolean> {
    const settlement = await this.waitWithTimeout({
      operation: run.settledPromise,
      timeoutMs: Math.max(0, deadline - Date.now()),
    });
    const drained = await this.waitWithTimeout({
      operation: this.drainSessionEvents(agent.id),
      timeoutMs: Math.max(0, deadline - Date.now()),
    });
    if (
      drained === "timed_out" ||
      (settlement === "timed_out" && !run.settled) ||
      (run.turnId !== null && agent.activeForegroundTurnId === run.turnId) ||
      (run.kind === "autonomous" &&
        run.turnId !== null &&
        agent.lifecycle === "running" &&
        agent.activeTurnId === run.turnId)
    ) {
      this.logger.warn(
        { agentId: agent.id, turnId: run.turnId, kind: run.kind, interruptAcknowledged },
        "cancelAgentRun: execution did not settle after interrupt",
      );
      return false;
    }
    return true;
  }

  private async stopBackgroundProcessesForCancellation(
    agent: ActiveManagedAgent,
    deadline: number,
  ): Promise<number | null> {
    let stopped = 0;
    const settlement = await this.waitWithTimeout({
      operation: (async () => {
        stopped = (await agent.session.stopAllBackgroundProcesses?.()) ?? 0;
      })(),
      timeoutMs: Math.max(0, deadline - Date.now()),
      onLateError: (error) => {
        this.logger.warn(
          { err: error, agentId: agent.id },
          "Background stop failed after cancellation timeout",
        );
      },
    });
    return settlement === "completed" ? stopped : null;
  }

  private async cancelAgentRunBefore(
    agentId: string,
    action: "reload" | "replace" | "rewind" | "stop",
  ): Promise<void> {
    let reason: AgentInterruptReason;
    if (action === "stop") reason = "user";
    else if (action === "replace") reason = "replacement";
    else reason = action;
    const result = await this.cancelAgentRun(agentId, reason);
    if (result.status === "refused") {
      throw new AgentRunCancellationError(agentId, action);
    }
  }

  private async interruptSession(
    session: AgentSession,
    agentId: string,
    reason: AgentInterruptReason,
    deadline: number,
  ): Promise<boolean> {
    try {
      const result = await this.waitWithTimeout({
        operation: session.interrupt(reason),
        timeoutMs: Math.max(0, deadline - Date.now()),
        onLateError: (error) => {
          this.logger.warn(
            { err: error, agentId },
            "Session interrupt failed after timeout during cancel",
          );
        },
      });

      if (result === "timed_out") {
        this.logger.warn(
          { agentId, timeoutMs: this.rescueTimeouts.interruptSessionMs },
          "Timed out interrupting session during cancel",
        );
        return false;
      }
      return true;
    } catch (error) {
      this.logger.error({ err: error, agentId }, "Failed to interrupt session");
      return false;
    }
  }

  getPendingPermissions(agentId: string): AgentPermissionRequest[] {
    const agent = this.requireSessionAgent(agentId);
    return Array.from(agent.pendingPermissions.values());
  }

  private peekPendingPermission(agent: ManagedAgent): AgentPermissionRequest | null {
    const iterator = agent.pendingPermissions.values().next();
    return iterator.done ? null : iterator.value;
  }

  /**
   * Hydrates the runtime timeline from provider history. No-ops if already hydrated.
   */
  async hydrateTimelineFromProvider(
    agentId: string,
    options?: HydrateTimelineOptions,
  ): Promise<void> {
    const agent = this.requireSessionAgent(agentId);
    await this.hydrateTimelineFromLegacyProviderHistory(agent, options);
  }

  async rewind(agentId: string, messageId: string, mode: RewindMode): Promise<void> {
    const admission = this.captureRunAdmission(agentId);
    const agent = this.requireSessionAgent(agentId);
    if (
      agent.labels?.[TEAM_WORKER_LABEL] ||
      agent.config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team"
    ) {
      throw new Error("Rewind is unavailable for Team workers or while Team is selected");
    }
    let providerMessageId = messageId;
    this.logger.info({ agentId, provider: agent.provider, messageId, mode }, "agent.rewind.start");
    try {
      while (true) {
        const rewound = await this.runForegroundMutation(agentId, async () => {
          await this.drainSessionEvents(agentId);
          this.assertRunAdmission(admission, agentId);
          const row = this.findUserMessageForRewind(agentId, messageId);
          if (row) {
            const nativeId = this.getNativeUserMessageId(row);
            if (!nativeId) {
              const status = this.getUnresolvedUserMessageStatus(agent, row);
              if (row.item.type === "user_message" && row.item.clientMessageId) {
                this.updateSubmittedPromptRewindStatus(agent, row.item.clientMessageId, status);
              }
              throw new AgentRewindError(
                status === "pending" ? "message_pending" : "message_unavailable",
                agentId,
                messageId,
              );
            }
            providerMessageId = nativeId;
          }
          if (this.hasInFlightRun(agentId)) return false;
          const lock = this.runs.createPendingRun(agentId);
          try {
            await invokeRewindCapability(agent.session, { messageId: providerMessageId, mode });
            if (mode !== "files") {
              await this.hydrateTimelineFromProvider(agentId, { force: true, broadcast: true });
            }
            await this.refreshRuntimeInfo(agent);
            await this.persistSnapshot(agent);
            this.logger.info(
              { agentId, provider: agent.provider, messageId, providerMessageId, mode },
              "agent.rewind.complete",
            );
            return true;
          } finally {
            this.runs.settleForegroundRun(agentId, lock.token);
          }
        });
        if (rewound) return;
        // Tree cancellation takes the same foreground lane. Release it first,
        // then revalidate and reserve the rewind before admitting another prompt.
        await this.cancelAgentRunBefore(agentId, "rewind");
      }
    } catch (error) {
      this.logger.warn(
        {
          err: error,
          agentId,
          provider: agent.provider,
          messageId,
          providerMessageId,
          mode,
          lifecycle: agent.lifecycle,
          errorCode: error instanceof AgentRewindError ? error.code : undefined,
        },
        "agent.rewind.failed",
      );
      throw error;
    }
  }

  async syncAgentRewindMessage(
    agentId: string,
    messageId: string,
  ): Promise<AgentUserMessageRewindStatus> {
    const admission = this.captureRunAdmission(agentId);
    return this.runForegroundMutation(agentId, async () => {
      const agent = this.requireSessionAgent(agentId);
      await this.drainSessionEvents(agentId);
      this.assertRunAdmission(admission, agentId);
      const row = this.findUserMessageForRewind(agentId, messageId);
      if (!row || row.item.type !== "user_message") {
        throw new AgentRewindError("message_unavailable", agentId, messageId);
      }
      if (this.getNativeUserMessageId(row)) return "ready";
      const clientMessageId = row.item.clientMessageId;
      if (!clientMessageId || !row.turnId || !agent.session.resolveUserMessageId) {
        throw new AgentRewindError("message_unavailable", agentId, messageId);
      }
      let nativeId: string | null;
      try {
        nativeId = await agent.session.resolveUserMessageId({
          clientMessageId,
          text: row.item.text,
        });
      } catch (error) {
        await this.drainSessionEvents(agentId);
        this.assertRunAdmission(admission, agentId);
        const latest = this.findUserMessageForRewind(agentId, messageId);
        if (latest && this.getNativeUserMessageId(latest)) return "ready";
        this.updateSubmittedPromptRewindStatus(agent, clientMessageId, "unavailable");
        this.logger.warn(
          { err: error, agentId, messageId, clientMessageId, provider: agent.provider },
          "agent.rewind.sync.failed",
        );
        throw new AgentRewindError("message_sync_failed", agentId, messageId, { cause: error });
      }
      await this.drainSessionEvents(agentId);
      this.assertRunAdmission(admission, agentId);
      const latest = this.findUserMessageForRewind(agentId, messageId);
      if (!latest) throw new AgentRewindError("message_unavailable", agentId, messageId);
      if (this.getNativeUserMessageId(latest)) return "ready";
      const status = nativeId ? "ready" : this.getUnresolvedUserMessageStatus(agent, latest);
      this.updateSubmittedPromptRewindStatus(agent, clientMessageId, status, nativeId ?? undefined);
      this.logger.info(
        { agentId, messageId, clientMessageId, providerMessageId: nativeId, status },
        "agent.rewind.sync.complete",
      );
      return status;
    });
  }

  private findUserMessageForRewind(
    agentId: string,
    messageId: string,
  ): AgentTimelineRow | undefined {
    return this.timelineStore
      .getRows(agentId)
      .find(
        (row) =>
          row.item.type === "user_message" &&
          (row.item.messageId === messageId || row.item.clientMessageId === messageId),
      );
  }

  private getNativeUserMessageId(row: AgentTimelineRow): string | undefined {
    if (row.item.type !== "user_message") return undefined;
    return (
      row.providerMessageId ??
      (row.item.messageId !== row.item.clientMessageId ? row.item.messageId : undefined)
    );
  }

  private getUnresolvedUserMessageStatus(
    agent: ActiveManagedAgent,
    row: AgentTimelineRow,
  ): "pending" | "unavailable" {
    return row.item.type === "user_message" &&
      row.item.rewindStatus !== "unavailable" &&
      row.turnId !== undefined &&
      row.turnId === agent.activeTurnId
      ? "pending"
      : "unavailable";
  }

  async deleteAgent(
    agentId: string,
    options?: { teamParentId?: string },
  ): Promise<{ agentId: string; status: "deleted" | "not_found" }> {
    const storage = this.registry;
    if (!storage) {
      throw new Error("Agent storage is unavailable");
    }
    const agent = this.getAgent(agentId);
    const record = await storage.get(agentId);
    if (!agent && !record) {
      return { agentId, status: "not_found" };
    }
    const workerLead = (agent?.labels ?? record?.labels)?.[TEAM_WORKER_LABEL];
    if (workerLead && workerLead !== options?.teamParentId) throw new Error(TEAM_WORKER_MANAGED);
    if (!workerLead && this.teamService) {
      await this.stopSelectedTeam(agentId);
      if (await this.teamService.store.read(agentId)) {
        const members = (await storage.list()).filter(
          (child) => child.labels?.[TEAM_WORKER_LABEL] === agentId,
        );
        members.sort(
          (a, b) =>
            Number(a.labels?.[PARENT_AGENT_ID_LABEL] === agentId) -
            Number(b.labels?.[PARENT_AGENT_ID_LABEL] === agentId),
        );
        for (const child of members) {
          await this.deleteAgent(child.id, { teamParentId: agentId });
        }
      }
    }
    const workspaceId = agent?.workspaceId ?? record?.workspaceId ?? null;
    const internal = agent?.internal ?? record?.internal ?? false;

    // Fence close-time snapshots before closing, then drain pending persistence
    // so an old background write cannot recreate the deleted record.
    storage.beginDelete(agentId);
    try {
      if (agent) {
        await this.closeAgent(agentId, { teamCleanup: true });
      }
      await this.flush();
      await this.deleteAgentState(agentId);
      await storage.remove(agentId);
      await this.teamService?.store.remove(agentId);
    } catch (error) {
      storage.cancelDelete(agentId);
      throw error;
    }

    this.dispatch({ type: "agent_deleted", agentId, workspaceId, internal });
    return { agentId, status: "deleted" };
  }

  async deleteAgentState(agentId: string): Promise<void> {
    await this.deleteCommittedTimeline(agentId);
    this.discardRetainedAgentState(agentId);
  }

  async deleteCommittedTimeline(agentId: string): Promise<void> {
    await this.durableTimelineWrites.get(agentId)?.task;
    await this.durableTimelineStore?.deleteAgent(agentId);
  }

  async getLastAssistantMessage(agentId: string): Promise<string | null> {
    const agent = this.agents.get(agentId);
    if (!agent) {
      return null;
    }

    return await this.getLastAssistantMessageFromStores(agentId);
  }

  getLastAssistantMessageFromTimeline(timeline: readonly AgentTimelineItem[]): string | null {
    // Collect the last contiguous assistant messages (Claude streams chunks)
    const chunks: string[] = [];
    for (let i = timeline.length - 1; i >= 0; i--) {
      const item = timeline[i];
      if (item.type !== "assistant_message") {
        if (chunks.length) {
          break;
        }
        continue;
      }
      chunks.push(item.text);
    }

    if (!chunks.length) {
      return null;
    }

    return chunks.toReversed().join("");
  }

  private async getLastAssistantMessageFromStores(agentId: string): Promise<string | null> {
    // Durable history is hydrated into the live store during registration.
    const liveMessage = this.getLastAssistantMessageFromTimeline(
      this.timelineStore.getItems(agentId),
    );
    return (
      liveMessage ?? (await this.durableTimelineStore?.getLastAssistantMessage(agentId)) ?? null
    );
  }

  private async getLastItemFromStores(agentId: string): Promise<AgentTimelineItem | null> {
    const lastLiveItem = this.timelineStore.getLastItem(agentId);
    return lastLiveItem ?? (await this.durableTimelineStore?.getLastItem(agentId)) ?? null;
  }

  async waitForAgentEvent(
    agentId: string,
    options?: WaitForAgentOptions,
  ): Promise<WaitForAgentResult> {
    const snapshot = this.getAgent(agentId);
    if (!snapshot) {
      throw new Error(`Agent ${agentId} not found`);
    }

    const pendingForegroundRun = this.runs.getPendingRun(agentId);
    const hasForegroundTurn =
      Boolean(snapshot.activeForegroundTurnId) || Boolean(pendingForegroundRun);

    const immediatePermission = this.peekPendingPermission(snapshot);
    if (immediatePermission) {
      return {
        status: snapshot.lifecycle,
        permission: immediatePermission,
        lastMessage: await this.getLastAssistantMessage(agentId),
      };
    }

    const initialStatus = snapshot.lifecycle;
    const initialBusy = isAgentBusy(initialStatus) || hasForegroundTurn;
    const waitForActive = options?.waitForActive ?? false;
    if (!waitForActive && !initialBusy) {
      return {
        status: initialStatus,
        permission: null,
        lastMessage: await this.getLastAssistantMessage(agentId),
      };
    }
    if (waitForActive && !initialBusy && !hasForegroundTurn) {
      return {
        status: initialStatus,
        permission: null,
        lastMessage: await this.getLastAssistantMessage(agentId),
      };
    }

    if (options?.signal?.aborted) {
      throw createAbortError(options.signal, "wait_for_agent aborted");
    }

    return await new Promise<WaitForAgentResult>((resolvePromise, reject) => {
      // Bug #1 Fix: Check abort signal AGAIN inside Promise constructor
      // to avoid race condition between pre-Promise check and abort listener registration
      if (options?.signal?.aborted) {
        reject(createAbortError(options.signal, "wait_for_agent aborted"));
        return;
      }

      let currentStatus: AgentLifecycleStatus = initialStatus;
      let hasStarted =
        isAgentBusy(initialStatus) ||
        Boolean(snapshot.activeForegroundTurnId) ||
        Boolean(pendingForegroundRun?.started);
      let terminalStatusOverride: AgentLifecycleStatus | null = null;
      let finished = false;

      // Bug #3 Fix: Declare unsubscribe and abortHandler upfront so cleanup can reference them
      let unsubscribe: (() => void) | null = null;
      let abortHandler: (() => void) | null = null;

      const cleanup = () => {
        // Clean up subscription
        if (unsubscribe) {
          try {
            unsubscribe();
          } catch {
            // ignore cleanup errors
          }
          unsubscribe = null;
        }

        // Clean up abort listener
        if (abortHandler && options?.signal) {
          try {
            options.signal.removeEventListener("abort", abortHandler);
          } catch {
            // ignore cleanup errors
          }
          abortHandler = null;
        }
      };

      const finish = (permission: AgentPermissionRequest | null) => {
        if (finished) {
          return;
        }
        finished = true;
        cleanup();
        void this.getLastAssistantMessage(agentId)
          .then((lastMessage) => {
            resolvePromise({
              status: currentStatus,
              permission,
              lastMessage,
            });
            return;
          })
          .catch(reject);
      };

      // Bug #3 Fix: Set up abort handler BEFORE subscription
      // to ensure cleanup handlers exist before callback can fire
      if (options?.signal) {
        abortHandler = () => {
          cleanup();
          reject(createAbortError(options.signal, "wait_for_agent aborted"));
        };
        options.signal.addEventListener("abort", abortHandler, { once: true });
      }

      // Bug #3 Fix: Now subscribe with cleanup handlers already in place
      // This prevents race condition if callback fires synchronously with replayState: true
      unsubscribe = this.subscribe(
        (event) => {
          if (event.type === "agent_state") {
            currentStatus = event.agent.lifecycle;
            const pending = this.peekPendingPermission(event.agent);
            if (pending) {
              finish(pending);
              return;
            }
            if (isAgentBusy(event.agent.lifecycle)) {
              hasStarted = true;
              return;
            }
            if (!waitForActive || hasStarted) {
              if (terminalStatusOverride) {
                currentStatus = terminalStatusOverride;
              }
              finish(null);
            }
            return;
          }

          if (event.type === "agent_stream") {
            if (event.event.type === "permission_requested") {
              finish(event.event.request);
              return;
            }
            if (event.event.type === "turn_failed") {
              hasStarted = true;
              terminalStatusOverride = "error";
              return;
            }
            if (event.event.type === "turn_completed") {
              hasStarted = true;
            }
            if (event.event.type === "turn_canceled") {
              hasStarted = true;
            }
          }
        },
        { agentId, replayState: true },
      );
    });
  }

  private async registerSession(
    session: AgentSession,
    config: AgentSessionConfig,
    agentId: string,
    options?: {
      createdAt?: Date;
      updatedAt?: Date;
      lastUserMessageAt?: Date | null;
      labels?: Record<string, string>;
      timeline?: AgentTimelineItem[];
      timelineRows?: AgentTimelineRow[];
      timelineNextSeq?: number;
      persistence?: AgentPersistenceHandle;
      historyPrimed?: boolean;
      lastUsage?: AgentUsage;
      retainedUsage?: AgentUsage;
      lastError?: string;
      attention?: AttentionState;
      initialTitle?: string | null;
      publishWhenReady?: boolean;
      workspaceId?: string;
      owner?: AgentOwner;
      admission?: ReadonlyMap<string, number>;
    },
  ): Promise<ManagedAgent> {
    let registered = false;
    try {
      this.assertAcceptingAgentRegistrations();
      const resolvedAgentId = validateAgentId(agentId, "registerSession");
      if (this.agents.has(resolvedAgentId)) {
        throw new Error(`Agent with id ${resolvedAgentId} already exists`);
      }

      const now = new Date();
      const { durableTimelineHasRows } = await this.initializeAgentTimelineForRegister({
        agentId: resolvedAgentId,
        now,
        options,
      });
      const closingSnapshot = this.closingAgentSnapshots.get(resolvedAgentId);

      const managed = this.buildManagedAgentForRegister({
        resolvedAgentId,
        session,
        config,
        now,
        durableTimelineHasRows,
        options: {
          ...options,
          attention: closingSnapshot?.attention ?? options?.attention,
          updatedAt: closingSnapshot?.updatedAt ?? options?.updatedAt,
        },
      });

      this.assertAcceptingAgentRegistrations();
      this.assertRunAdmission(options?.admission, getParentAgentIdFromLabels(options?.labels));
      this.agents.set(resolvedAgentId, managed);
      registered = true;
      // Initialize previousStatus to track transitions
      this.previousStatuses.set(resolvedAgentId, managed.lifecycle);
      await this.refreshRuntimeInfo(managed, { emit: false });
      this.assertAgentRegistrationActive(managed, options?.admission);
      await this.persistSnapshot(managed, {
        initialTitle: config.title?.trim() || options?.initialTitle || null,
      });
      this.assertAgentRegistrationActive(managed, options?.admission);
      if (!options?.publishWhenReady) {
        this.emitState(managed, { persist: false });
      }

      await this.refreshSessionState(managed, { emit: false });
      this.assertAgentRegistrationActive(managed, options?.admission);
      managed.lifecycle = "idle";
      this.touchUpdatedAt(managed);
      await this.persistSnapshot(managed);
      this.assertAgentRegistrationActive(managed, options?.admission);
      if (managed.historyPrimed) {
        await this.hydrateProviderSubagentHistory(managed, true);
        this.assertAgentRegistrationActive(managed, options?.admission);
      }
      this.emitState(managed, { persist: false });
      this.subscribeToSession(managed);
      await this.drainSessionEvents(managed.id);
      this.assertAgentRegistrationActive(managed, options?.admission);
      this.assertRunAdmission(options?.admission, getParentAgentIdFromLabels(managed.labels));
      return { ...managed };
    } catch (error) {
      const cleanup = this.cleanupFailedSessionRegistration(session, agentId, registered, error);
      if (cleanup) await cleanup;
      throw error;
    }
  }

  private cleanupFailedSessionRegistration(
    session: AgentSession,
    agentId: string,
    registered: boolean,
    error: unknown,
  ): Promise<void> | undefined {
    if (!registered) {
      return this.closeUnregisteredSession(session);
    } else if (
      error instanceof AgentRunAdmissionCancelledError &&
      this.agents.get(agentId)?.session === session
    ) {
      return this.closeAgent(agentId);
    }
    return undefined;
  }

  private assertAcceptingAgentRegistrations(): void {
    if (!this.acceptingAgentRegistrations) {
      throw new AgentManagerShuttingDownError();
    }
  }

  private assertAgentRegistrationActive(
    agent: ActiveManagedAgent,
    admission?: ReadonlyMap<string, number>,
  ): void {
    if (!this.acceptingAgentRegistrations || this.agents.get(agent.id) !== agent) {
      throw new AgentManagerShuttingDownError();
    }
    if (admission) this.assertRunAdmission(admission, getParentAgentIdFromLabels(agent.labels));
  }

  private async closeUnregisteredSession(session: AgentSession): Promise<void> {
    try {
      await session.close();
    } catch (error) {
      this.logger.warn({ err: error }, "Failed to close unregistered agent session");
    }
  }

  private async requireExternalMcpSupport(
    session: AgentSession,
    storedConfig: AgentSessionConfig,
  ): Promise<void> {
    if (
      Object.keys(storedConfig.mcpServers ?? {}).length === 0 ||
      session.capabilities.supportsMcpServers === true
    ) {
      return;
    }
    await this.closeUnregisteredSession(session);
    throw new Error(`Provider '${storedConfig.provider}' does not support MCP servers`);
  }

  private async initializeAgentTimelineForRegister(params: {
    agentId: string;
    now: Date;
    options:
      | {
          timeline?: AgentTimelineItem[];
          timelineRows?: AgentTimelineRow[];
          timelineNextSeq?: number;
          persistence?: AgentPersistenceHandle;
          createdAt?: Date;
          updatedAt?: Date;
        }
      | undefined;
  }): Promise<{ durableTimelineHasRows: boolean }> {
    const { agentId, now, options } = params;
    this.closedTimelineCache.delete(agentId);
    const timelineAlreadyPrimed = this.timelineStore.has(agentId);
    const explicitTimelineSeed = buildExplicitTimelineSeedForRegister(now, options);
    const shouldSeedFromDurable =
      !explicitTimelineSeed && !this.timelineStore.has(agentId) && this.durableTimelineStore;
    const durableTimelineSeed = shouldSeedFromDurable
      ? await this.loadCommittedTimelineSeed(agentId, now)
      : null;
    const durableTimelineHasRows =
      timelineAlreadyPrimed ||
      (durableTimelineSeed != null && (durableTimelineSeed.nextSeq ?? 1) > 1);
    const timelineSeed = explicitTimelineSeed ?? durableTimelineSeed;
    if (timelineSeed || !this.timelineStore.has(agentId)) {
      this.timelineStore.initialize(agentId, timelineSeed ?? { timestamp: now.toISOString() });
      for (const row of this.timelineStore.getRows(agentId)) {
        if (row.item.type !== "user_message" || !row.item.clientMessageId) continue;
        const updated = this.timelineStore.updateSubmittedUserMessage(
          agentId,
          row.item.clientMessageId,
          {
            rewindStatus: this.getNativeUserMessageId(row) ? "ready" : "unavailable",
          },
        );
        if (updated) this.enqueueDurableTimelineUpdate(agentId, updated);
      }
    }
    if (options?.timelineRows?.length || options?.timeline?.length) {
      this.enqueueDurableTimelineBulkInsert(agentId, this.timelineStore.getRows(agentId));
    }
    return { durableTimelineHasRows };
  }

  private buildManagedAgentForRegister(params: {
    resolvedAgentId: string;
    session: AgentSession;
    config: AgentSessionConfig;
    now: Date;
    durableTimelineHasRows: boolean;
    options:
      | {
          createdAt?: Date;
          updatedAt?: Date;
          lastUserMessageAt?: Date | null;
          labels?: Record<string, string>;
          historyPrimed?: boolean;
          lastUsage?: AgentUsage;
          retainedUsage?: AgentUsage;
          lastError?: string;
          attention?: AttentionState;
          persistence?: AgentPersistenceHandle;
          workspaceId?: string;
          owner?: AgentOwner;
        }
      | undefined;
  }): ActiveManagedAgent {
    const { resolvedAgentId, session, config, now, durableTimelineHasRows, options } = params;
    return {
      id: resolvedAgentId,
      provider: config.provider,
      cwd: config.cwd,
      workspaceId: options?.workspaceId,
      owner: options?.owner,
      session,
      capabilities: session.capabilities,
      config,
      runtimeInfo: undefined,
      lifecycle: "initializing",
      createdAt: options?.createdAt ?? now,
      updatedAt: options?.updatedAt ?? now,
      availableModes: [],
      currentModeId: null,
      pendingPermissions: new Map<string, AgentPermissionRequest>(),
      bufferedPermissionResolutions: new Map(),
      inFlightPermissionResponses: new Set(),
      pendingReplacement: false,
      activeForegroundTurnId: null,
      activeTurnId: null,
      activeTurnStartedAt: null,
      foregroundTurnWaiters: new Set<ForegroundTurnWaiter>(),
      finalizedForegroundTurnIds: new Set<string>(),
      unsubscribeSession: null,
      persistence: attachPersistenceCwd(
        options?.persistence ?? session.describePersistence(),
        config.cwd,
      ),
      historyPrimed: options?.historyPrimed ?? durableTimelineHasRows,
      lastUserMessageAt: options?.lastUserMessageAt ?? null,
      lastUsage: options?.lastUsage,
      retainedUsage: options?.retainedUsage,
      lastError: options?.lastError,
      attention: resolveInitialAttention(options?.attention),
      internal: config.internal ?? false,
      labels: options?.labels ?? {},
    } as ActiveManagedAgent;
  }

  private async loadCommittedTimelineSeed(
    agentId: string,
    now: Date,
  ): Promise<SeedAgentTimelineOptions> {
    if (!this.durableTimelineStore) {
      return { timestamp: now.toISOString() };
    }
    const rows = await this.durableTimelineStore.getCommittedRows(agentId);
    return {
      rows,
      nextSeq: (rows.at(-1)?.seq ?? 0) + 1,
      timestamp: now.toISOString(),
    };
  }

  private prepareAgentForClosure(
    agent: LiveManagedAgent,
    cancelReason: string,
  ): ManagedAgentClosed {
    agent.persistence = attachPersistenceCwd(
      agent.session.describePersistence() ?? agent.persistence,
      agent.cwd,
    );
    this.clearIdleRuntimeTimer(agent.id);
    this.agentStreamCoalescer.flushAndDiscard(agent.id);
    this.providerSubagentReplayEvents.delete(agent.id);
    this.providerSubagentCoalescer.clearParent(agent.id);
    this.agents.delete(agent.id);
    this.previousStatuses.delete(agent.id);
    this.runtimeInventoryReasons.delete(agent.id);
    if (agent.unsubscribeSession) {
      agent.unsubscribeSession();
      agent.unsubscribeSession = null;
    }
    this.runs.cancelWaiters(agent, (turnId) => ({
      type: "turn_canceled",
      provider: agent.provider,
      reason: cancelReason,
      turnId,
    }));
    this.runs.clearAgentRun(agent.id);
    const closed: ManagedAgentClosed = {
      ...agent,
      lifecycle: "closed",
      session: null,
      runtimeRetention: {
        state: "unloaded",
        reasons: [],
        canUnload: false,
        recoverable: Boolean(this.registry && agent.persistence),
        idleSince: null,
      },
      activeForegroundTurnId: null,
      activeTurnId: null,
      activeTurnStartedAt: null,
      pendingPermissions: new Map(),
      bufferedPermissionResolutions: new Map(),
      inFlightPermissionResponses: new Set(),
      pendingReplacement: false,
      foregroundTurnWaiters: new Set(),
      finalizedForegroundTurnIds: new Set(),
      unsubscribeSession: null,
    };
    this.closingAgentSnapshots.set(agent.id, closed);
    return closed;
  }

  private discardRetainedAgentState(agentId: string): void {
    this.closedTimelineCache.delete(agentId);
    this.timelineStore.delete(agentId);
    this.pendingPromptSources.delete(agentId);
    this.pendingPromptKinds.delete(agentId);
    this.providerSubagentReplayEvents.delete(agentId);
    this.providerSubagentCoalescer.clearParent(agentId, true);
    for (const event of this.providerSubagents.deleteParent(agentId)) {
      this.dispatch({ type: "provider_subagent", event });
    }
  }

  private async retainClosedTimeline(agent: ManagedAgentClosed): Promise<void> {
    if (!this.registry || agent.internal || !this.timelineStore.has(agent.id)) return;
    if (agent.provider === "antigravity") {
      if (!agent.persistence?.sessionId || !agent.capabilities.supportsSessionPersistence) return;
    } else {
      const nativeHandle = agent.persistence?.nativeHandle;
      if (
        !["omp", "pi", "codex"].includes(agent.provider) ||
        !nativeHandle ||
        !this.clients.get(agent.provider)?.readHistoryPage
      )
        return;
      // Do not evict the only remaining copy if its native journal disappeared.
      try {
        if ((await inspectOmpSessionHistoryAvailability(nativeHandle)).status !== "available")
          return;
      } catch (error) {
        this.logger.warn({ err: error, agentId: agent.id }, "Retaining unavailable closed history");
        return;
      }
    }
    if (this.agents.has(agent.id) || !this.timelineStore.has(agent.id)) return;
    this.closedTimelineCache.delete(agent.id);
    this.closedTimelineCache.set(agent.id, {
      provider: agent.provider,
      bytes: this.timelineStore.getRetainedBytes(agent.id),
    });
    let bytes = 0;
    for (const entry of this.closedTimelineCache.values()) bytes += entry.bytes;
    for (const [id, entry] of this.closedTimelineCache) {
      // Keep the just-loaded ACP history readable even when it alone exceeds the budget.
      if (
        bytes <= this.closedTimelineCacheBytes ||
        (id === agent.id && entry.provider === "antigravity")
      )
        break;
      this.discardRetainedAgentState(id);
      bytes -= entry.bytes;
    }
  }

  private emitClosedAgent(agent: ManagedAgentClosed, options?: { persist?: boolean }): void {
    this.emitState(agent, options);
  }
  private subscribeToSession(agent: ActiveManagedAgent): void {
    if (agent.unsubscribeSession) {
      return;
    }
    const agentId = agent.id;
    const unsubscribe = agent.session.subscribe((event: AgentStreamEvent) => {
      if (this.agents.get(agentId) !== agent || this.recoveryBlockedAgentIds.has(agentId)) return;
      if (event.type === "btw") {
        this.dispatch({ type: "agent_btw", agentId, event: event.event });
        return;
      }
      this.enqueueSessionEvent(agentId, event);
    });
    agent.unsubscribeSession = unsubscribe;
  }

  private enqueueSessionEvent(agentId: string, event: AgentStreamEvent): void {
    this.logger.trace(
      {
        agentId,
        provider: event.provider,
        sessionId: this.agents.get(agentId)?.persistence?.sessionId ?? undefined,
        turnId: getAgentStreamEventTurnId(event),
        event,
      },
      "agent.manager.enqueue",
    );
    const replayEvents = this.providerSubagentReplayEvents.get(agentId);
    if (replayEvents && event.type === "provider_subagent") {
      replayEvents.push(event);
      return;
    }
    const steerBarrier = this.steerEventBarriers.get(agentId);
    if (steerBarrier && event.type !== "session_title_changed") {
      steerBarrier.events.push(event);
      return;
    }
    const pendingRun = this.runs.getPendingRun(agentId);
    if (pendingRun && !pendingRun.started && event.type !== "session_title_changed") {
      pendingRun.stagedEvents.push(event);
      return;
    }
    const previous = this.sessionEventTails.get(agentId) ?? Promise.resolve();
    const sourceAgent = this.agents.get(agentId);
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const current = this.agents.get(agentId);
        if (!current || current !== sourceAgent || this.recoveryBlockedAgentIds.has(agentId)) {
          return;
        }
        if (current.session == null) {
          return;
        }
        this.logger.trace(
          {
            agentId,
            provider: event.provider,
            sessionId: current.persistence?.sessionId ?? undefined,
            turnId: getAgentStreamEventTurnId(event),
            event,
          },
          "agent.manager.dequeue",
        );
        await this.dispatchSessionEvent(current, event);
        return;
      })
      .catch((err) => {
        this.logger.error(
          { err, agentId, eventType: event.type },
          "Failed to process session event",
        );
      });

    this.sessionEventTails.set(agentId, next);
    this.trackBackgroundTask(next);
    void next.finally(() => {
      if (this.sessionEventTails.get(agentId) === next) {
        this.sessionEventTails.delete(agentId);
      }
    });
  }

  /**
   * Provider mutations may synchronously emit config events that are processed through the
   * asynchronous session queue. Apply those events before committing the mutation's explicit
   * manager state so call order remains authoritative.
   */
  private async drainSessionEvents(agentId: string): Promise<void> {
    while (true) {
      const tail = this.sessionEventTails.get(agentId);
      if (!tail) {
        return;
      }
      await tail;
      if (this.sessionEventTails.get(agentId) === tail) {
        return;
      }
    }
  }

  private applyProviderSubagentEvent(
    parentAgentId: string,
    provider: AgentProvider,
    event: ProviderSubagentInputEvent,
  ): void {
    if (event.type === "timeline") {
      this.providerSubagentCoalescer.handle(parentAgentId, provider, event);
      return;
    }
    if (
      event.type === "remove" ||
      (event.status !== undefined && event.status !== "running") ||
      (event.status === "running" &&
        this.providerSubagents.get(parentAgentId, event.id)?.status !== "running")
    ) {
      this.providerSubagentCoalescer.flushChild(parentAgentId, event.id);
    }
    const update = this.providerSubagents.apply(parentAgentId, provider, event);
    if (update) this.dispatch({ type: "provider_subagent", event: update });
  }

  private async dispatchSessionEvent(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
  ): Promise<void> {
    if (event.type === "provider_subagent") {
      this.applyProviderSubagentEvent(agent.id, event.provider, event.event);
      return;
    }
    const turnId = getAgentStreamEventTurnId(event);
    const matchingWaiters = this.runs.getMatchingWaiters(agent, turnId);
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        matchingWaiterCount: matchingWaiters.length,
        event,
      },
      "agent.manager.dispatch_session_event",
    );

    const shouldNotifyWaiters = await this.handleStreamEvent(agent, event);

    if (!shouldNotifyWaiters) {
      return;
    }

    this.runs.notifyWaiters(matchingWaiters, event, {
      terminal: isTurnTerminalEvent(event),
    });
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        notifiedWaiterCount: matchingWaiters.length,
        terminal: isTurnTerminalEvent(event),
        event,
      },
      "agent.manager.notify_waiters",
    );
  }

  private async persistSnapshot(
    agent: ManagedAgent,
    options?: { title?: string | null; initialTitle?: string | null; internal?: boolean },
  ): Promise<void> {
    if (!this.registry) {
      return;
    }
    // Don't persist internal agents - they're ephemeral system tasks
    if (agent.internal) {
      return;
    }
    const persistence = agent.session?.describePersistence();
    if (persistence) agent.persistence = attachPersistenceCwd(persistence, agent.cwd);
    await this.registry.applySnapshot(agent, options);
  }

  private requireRegistry(): AgentStorage {
    if (!this.registry) {
      throw new Error("Agent storage unavailable");
    }
    return this.registry;
  }

  private async refreshSessionState(
    agent: ActiveManagedAgent,
    options?: { emit?: boolean },
  ): Promise<void> {
    try {
      const modes = await agent.session.getAvailableModes();
      agent.availableModes = modes;
    } catch {
      agent.availableModes = [];
    }

    try {
      agent.currentModeId = await agent.session.getCurrentMode();
    } catch {
      agent.currentModeId = null;
    }

    try {
      const pending = agent.session.getPendingPermissions();
      agent.pendingPermissions = new Map(
        pending
          .filter(
            (request) =>
              !agent.labels?.[TEAM_WORKER_LABEL] ||
              this.teamService?.approvals.isVisible(agent.id, request.id),
          )
          .map((request) => [request.id, request]),
      );
    } catch {
      agent.pendingPermissions.clear();
    }

    this.syncFeaturesFromSession(agent);
    await this.refreshRuntimeInfo(agent, options);
  }

  private async refreshRuntimeInfo(
    agent: ActiveManagedAgent,
    options?: { emit?: boolean },
  ): Promise<void> {
    try {
      const newInfo = await agent.session.getRuntimeInfo();
      const changed =
        newInfo.model !== agent.runtimeInfo?.model ||
        newInfo.thinkingOptionId !== agent.runtimeInfo?.thinkingOptionId ||
        newInfo.sessionId !== agent.runtimeInfo?.sessionId ||
        newInfo.modeId !== agent.runtimeInfo?.modeId;
      agent.runtimeInfo = newInfo;
      if (!agent.persistence && newInfo.sessionId) {
        agent.persistence = attachPersistenceCwd(
          { provider: agent.provider, sessionId: newInfo.sessionId },
          agent.cwd,
        );
      }
      // Emit state if runtimeInfo changed so clients get the updated model
      if (changed && options?.emit !== false) {
        this.emitState(agent);
      }
    } catch {
      // Keep existing runtimeInfo if refresh fails.
    }
  }

  private async hydrateTimelineFromLegacyProviderHistory(
    agent: ActiveManagedAgent,
    options?: HydrateTimelineOptions,
  ): Promise<void> {
    if (agent.historyPrimed && !options?.force) {
      await this.hydrateProviderSubagentHistory(agent, options?.broadcast ?? false);
      return;
    }

    const broadcast = options?.broadcast ?? false;

    const liveEvents: AgentStreamEvent[] = [];
    this.providerSubagentReplayEvents.set(agent.id, liveEvents);
    try {
      await this.drainSessionEvents(agent.id);
      this.providerSubagentCoalescer.clearParent(agent.id, true);
      if (this.agents.get(agent.id) !== agent) return;
      if (options?.force) {
        await this.forceHydrateTimelineFromLegacyProviderHistory(
          agent,
          typeof broadcast === "function" ? broadcast() : broadcast,
        );
      } else {
        await this.primeTimelineFromLegacyProviderHistory(agent, broadcast);
      }
    } finally {
      if (this.providerSubagentReplayEvents.get(agent.id) === liveEvents) {
        this.providerSubagentReplayEvents.delete(agent.id);
        if (this.agents.get(agent.id) === agent) {
          for (const event of liveEvents) this.enqueueSessionEvent(agent.id, event);
        }
      }
    }
  }

  private async hydrateProviderSubagentHistory(
    agent: ActiveManagedAgent,
    broadcast: boolean | (() => boolean),
  ): Promise<void> {
    const source = agent.session.streamSubagentHistory;
    if (!source) return;
    const previous = this.providerSubagentHistory.get(agent.session);
    if (previous) return previous;
    const liveEvents: AgentStreamEvent[] = [];
    this.providerSubagentReplayEvents.set(agent.id, liveEvents);
    const replay = (async () => {
      await this.drainSessionEvents(agent.id);
      this.providerSubagentCoalescer.clearParent(agent.id, true);
      if (this.agents.get(agent.id) !== agent) return;
      this.providerSubagents.deleteParent(agent.id);
      for await (const event of source.call(agent.session)) {
        if (this.agents.get(agent.id) !== agent) return;
        if (event.type !== "provider_subagent") continue;
        this.providerSubagents.apply(agent.id, event.provider, event.event);
      }
      if (this.agents.get(agent.id) !== agent) return;
      if (typeof broadcast === "function" ? broadcast() : broadcast) {
        this.dispatch({ type: "provider_subagents_reset", parentAgentId: agent.id });
      }
    })();
    this.providerSubagentHistory.set(agent.session, replay);
    try {
      await replay;
    } catch (error) {
      if (this.providerSubagentHistory.get(agent.session) === replay) {
        this.providerSubagentHistory.delete(agent.session);
      }
      throw error;
    } finally {
      if (this.providerSubagentReplayEvents.get(agent.id) === liveEvents) {
        this.providerSubagentReplayEvents.delete(agent.id);
        if (this.agents.get(agent.id) === agent) {
          for (const event of liveEvents) this.enqueueSessionEvent(agent.id, event);
        }
      }
    }
  }

  private async getPromptSources(agentId: string): Promise<Record<string, string>> {
    const sources: Record<string, string> = Object.assign(
      Object.create(null),
      await this.registry?.getPromptSources(agentId),
    );
    for (const row of this.timelineStore.getRows(agentId)) {
      if (row.item.type !== "user_message" || !row.item.sourceAgentId) continue;
      const messageId = row.providerMessageId ?? row.item.messageId;
      if (messageId) sources[messageId] = row.item.sourceAgentId;
    }
    return sources;
  }

  private async forceHydrateTimelineFromLegacyProviderHistory(
    agent: ActiveManagedAgent,
    broadcast: boolean,
  ): Promise<void> {
    const historyEvents: Extract<AgentStreamEvent, { type: "timeline" }>[] = [];
    const providerSubagentEvents: Extract<AgentStreamEvent, { type: "provider_subagent" }>[] = [];
    const promptSources = await this.getPromptSources(agent.id);
    for await (const rawEvent of agent.session.streamHistory()) {
      if (this.agents.get(agent.id) !== agent) return;
      const limitedEvent = limitAgentStreamEventContent(rawEvent);
      const event =
        limitedEvent.type === "timeline"
          ? { ...limitedEvent, item: restorePromptSource(limitedEvent.item, promptSources) }
          : limitedEvent;
      if (event.type === "timeline") {
        if (event.item.type === "user_message" && isSystemInjectedEnvelope(event.item.text)) {
          continue;
        }
        historyEvents.push(event);
      } else if (event.type === "provider_subagent") {
        providerSubagentEvents.push(event);
      }
    }

    if (this.agents.get(agent.id) !== agent) return;
    this.agentStreamCoalescer.flushAndDiscard(agent.id);
    await this.deleteCommittedTimeline(agent.id);
    if (this.agents.get(agent.id) !== agent) return;
    this.timelineStore.delete(agent.id);
    this.timelineStore.initialize(agent.id, { timestamp: new Date().toISOString() });
    agent.historyPrimed = true;
    this.providerSubagentHistory.set(agent.session, Promise.resolve());

    this.providerSubagents.deleteParent(agent.id);
    for (const event of providerSubagentEvents) {
      this.providerSubagents.apply(agent.id, event.provider, event.event);
    }
    if (broadcast) this.dispatch({ type: "provider_subagents_reset", parentAgentId: agent.id });
    for (const event of historyEvents) {
      const row = this.recordTimeline(agent.id, event.item, {
        timestamp: event.timestamp,
        turnId: event.turnId,
      });
      if (broadcast) {
        this.dispatchStream(
          agent.id,
          { ...event, item: row.item },
          {
            seq: row.seq,
            contentVersion: row.contentVersion,
            epoch: this.timelineStore.getEpoch(agent.id),
            timestamp: row.timestamp,
          },
        );
      }
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  private async primeTimelineFromLegacyProviderHistory(
    agent: ActiveManagedAgent,
    broadcast: boolean | (() => boolean),
  ): Promise<void> {
    const deferredBroadcast = typeof broadcast === "function";
    const timelineEvents: Array<{
      event: Extract<AgentStreamEvent, { type: "timeline" }>;
      row: AgentTimelineRow;
    }> = [];
    let providerSubagentsChanged = false;
    const promptSources = await this.getPromptSources(agent.id);
    agent.historyPrimed = false;
    try {
      for await (const rawEvent of agent.session.streamHistory()) {
        if (this.agents.get(agent.id) !== agent) return;
        const limitedEvent = limitAgentStreamEventContent(rawEvent);
        const event =
          limitedEvent.type === "timeline"
            ? { ...limitedEvent, item: restorePromptSource(limitedEvent.item, promptSources) }
            : limitedEvent;
        if (event.type === "provider_subagent") {
          if (this.providerSubagents.apply(agent.id, event.provider, event.event)) {
            providerSubagentsChanged = true;
          }
          continue;
        }
        if (event.type !== "timeline") {
          continue;
        }
        if (event.item.type === "user_message" && isSystemInjectedEnvelope(event.item.text)) {
          continue;
        }
        const row = this.recordTimeline(agent.id, event.item, {
          timestamp: event.timestamp,
          turnId: event.turnId,
        });
        if (deferredBroadcast) {
          timelineEvents.push({ event: { ...event, item: row.item }, row });
        } else if (broadcast) {
          this.dispatchStream(
            agent.id,
            { ...event, item: row.item },
            {
              seq: row.seq,
              contentVersion: row.contentVersion,
              epoch: this.timelineStore.getEpoch(agent.id),
              timestamp: row.timestamp,
            },
          );
        }
      }
    } catch (error) {
      this.logger.warn({ err: error, agentId: agent.id }, "Failed to hydrate provider history");
      throw error;
    }
    if (this.agents.get(agent.id) !== agent) return;
    agent.historyPrimed = true;
    this.providerSubagentHistory.set(agent.session, Promise.resolve());
    if (providerSubagentsChanged && (typeof broadcast === "function" ? broadcast() : broadcast)) {
      this.dispatch({ type: "provider_subagents_reset", parentAgentId: agent.id });
    }

    if (typeof broadcast !== "function" || !broadcast()) {
      return;
    }
    for (const { event, row } of timelineEvents) {
      this.dispatchStream(
        agent.id,
        { ...event, item: row.item },
        {
          seq: row.seq,
          contentVersion: row.contentVersion,
          epoch: this.timelineStore.getEpoch(agent.id),
          timestamp: row.timestamp,
        },
      );
    }
  }

  private notifyForegroundTurnWaiters(agentId: string, event: AgentStreamEvent): void {
    const turnId = getAgentStreamEventTurnId(event);
    if (turnId == null) {
      return;
    }

    const agent = this.agents.get(agentId);
    if (!agent) {
      return;
    }

    this.runs.notifyAgentWaiters(agent, event);
    this.logger.trace(
      {
        agentId,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        event,
      },
      "agent.manager.notify_waiters.coalesced",
    );
  }

  private async handleStreamEvent(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    options?: HandleStreamEventOptions,
  ): Promise<boolean> {
    event = limitAgentStreamEventContent(event);
    const identified = attachManagedTurnIdentity(agent, event, options?.fromHistory === true);
    event = identified.event;
    const eventTurnId = identified.turnId;
    const isForegroundEvent = agent.activeForegroundTurnId === eventTurnId;
    this.traceHandleStreamEventStart(agent, event, eventTurnId, isForegroundEvent);
    if (
      eventTurnId &&
      (event.type === "turn_started" || isTurnTerminalEvent(event)) &&
      this.runs.hasFinalizedTurn(agent, eventTurnId)
    ) {
      return false;
    }

    // Only update timestamp for live events, not history replay
    if (!options?.fromHistory) {
      this.touchUpdatedAt(agent);
      if (this.agentStreamCoalescer.handle(agent.id, event)) {
        this.traceCoalescerBuffered(agent, event, eventTurnId);
        return false;
      }
      this.agentStreamCoalescer.flushFor(agent.id);
    }

    let terminalDisposition: ActiveTurnTerminalDisposition = "untracked";
    if (isTurnTerminalEvent(event)) {
      if (!options?.fromHistory && isForegroundEvent && agent.labels?.[TEAM_WORKER_LABEL]) {
        await this.teamService?.approvals.remove(agent.id);
      }
      terminalDisposition = this.applyActiveTurnTerminal(
        agent,
        eventTurnId,
        options?.fromHistory === true,
      );
    }

    const flags: StreamEventFlags = { shouldDispatchEvent: true, shouldNotifyWaiters: true };

    const dispatchPromise = this.dispatchStreamEventByType({
      agent,
      event,
      options,
      isForegroundEvent,
      eventTurnId,
      terminalDisposition,
      flags,
    });
    if (dispatchPromise) {
      await dispatchPromise;
    }

    if (!options?.fromHistory) {
      if (isTurnTerminalEvent(event)) {
        if (terminalDisposition !== "stale") {
          this.markUnresolvedSubmittedPromptsUnavailable(agent, eventTurnId);
        }
        const leadRun =
          isForegroundEvent &&
          terminalDisposition !== "stale" &&
          agent.config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team"
            ? this.runs.getPendingRun(agent.id)
            : undefined;
        this.runs.settleTerminalRun(agent.id, eventTurnId);
        if (isForegroundEvent) {
          this.finalizeForegroundTurn(
            agent,
            eventTurnId,
            event.type === "turn_completed" && terminalDisposition !== "stale",
          );
        }
        if (leadRun) {
          const error =
            event.type === "turn_failed"
              ? event.error
              : event.type === "turn_canceled"
                ? event.reason
                : null;
          await this.teamService?.settleLead(agent.id, leadRun.token, error, {
            replaced: event.type === "turn_canceled" && leadRun.interruptedForReplacement === true,
          });
        }
      }

      if (flags.shouldDispatchEvent) {
        this.dispatchStream(agent.id, event, { timestamp: new Date().toISOString() });
      }
    }

    this.traceHandleStreamEventEnd(agent, event, eventTurnId, flags);

    return flags.shouldNotifyWaiters;
  }

  private traceHandleStreamEventStart(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    turnId: string | undefined,
    isForegroundEvent: boolean,
  ): void {
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        isForegroundEvent,
        event:
          agent.labels?.[TEAM_WORKER_LABEL] && event.type === "permission_requested"
            ? event.type
            : event,
      },
      "agent.manager.handle_stream_event.start",
    );
  }

  private traceCoalescerBuffered(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    turnId: string | undefined,
  ): void {
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        event,
      },
      "agent.manager.coalescer.buffer",
    );
  }

  private traceHandleStreamEventEnd(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    turnId: string | undefined,
    flags: StreamEventFlags,
  ): void {
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        shouldDispatchEvent: flags.shouldDispatchEvent,
        shouldNotifyWaiters: flags.shouldNotifyWaiters,
        event:
          agent.labels?.[TEAM_WORKER_LABEL] && event.type === "permission_requested"
            ? event.type
            : event,
      },
      "agent.manager.handle_stream_event.end",
    );
  }

  private dispatchStreamEventByType(params: {
    agent: ActiveManagedAgent;
    event: AgentStreamEvent;
    options: HandleStreamEventOptions | undefined;
    isForegroundEvent: boolean;
    eventTurnId: string | undefined;
    terminalDisposition: ActiveTurnTerminalDisposition;
    flags: StreamEventFlags;
  }): Promise<void> | undefined {
    const { agent, event, options, isForegroundEvent, eventTurnId, terminalDisposition, flags } =
      params;
    switch (event.type) {
      case "thread_started":
        this.onStreamThreadStarted(agent);
        return undefined;
      case "session_title_changed":
        return this.onStreamSessionTitleChanged(agent, event);
      case "usage_updated":
        this.onStreamUsageUpdated(agent, event);
        return undefined;
      case "features_changed":
      case "mode_changed":
      case "model_changed":
      case "thinking_option_changed":
        this.onStreamControlEvent(agent, event, flags);
        return undefined;
      case "timeline":
        return this.onStreamTimelineEvent({ agent, event, options, flags });
      case "turn_completed":
        this.onStreamTurnCompleted({
          agent,
          event,
          eventTurnId,
          isForegroundEvent,
          terminalDisposition,
          options,
        });
        return undefined;
      case "turn_failed":
        return this.onStreamTurnFailed({
          agent,
          event,
          eventTurnId,
          isForegroundEvent,
          terminalDisposition,
          options,
        });
      case "turn_canceled":
        this.onStreamTurnCanceled({
          agent,
          event,
          eventTurnId,
          isForegroundEvent,
          terminalDisposition,
          options,
        });
        return undefined;
      case "turn_started":
        this.onStreamTurnStarted({ agent, eventTurnId, isForegroundEvent, flags });
        return undefined;
      case "working_intent": {
        const intent = event.intent.trim();
        if (options?.fromHistory || agent.activeTurnId !== event.turnId || !intent) {
          flags.shouldDispatchEvent = false;
        } else {
          agent.workingIntent = intent;
        }
        flags.shouldNotifyWaiters = false;
        return undefined;
      }
      case "permission_requested":
        if (agent.labels?.[TEAM_WORKER_LABEL]) {
          flags.shouldDispatchEvent = false;
          flags.shouldNotifyWaiters = false;
          if (!options?.fromHistory)
            return this.handleTeamWorkerPermission(agent, event, eventTurnId);
          return undefined;
        }
        this.onStreamPermissionRequested(agent, event, options);
        return undefined;
      case "permission_resolved":
        if (agent.labels?.[TEAM_WORKER_LABEL] && !options?.fromHistory) {
          const wasVisible =
            agent.pendingPermissions.has(event.requestId) ||
            agent.inFlightPermissionResponses.has(event.requestId);
          if (!wasVisible) {
            flags.shouldDispatchEvent = false;
            flags.shouldNotifyWaiters = false;
          }
          this.onStreamPermissionResolved({ agent, event, options, flags });
          return this.teamService?.approvals.remove(agent.id, event.requestId);
        }
        this.onStreamPermissionResolved({ agent, event, options, flags });
        return undefined;
      default:
        return undefined;
    }
  }

  private async onStreamSessionTitleChanged(
    agent: ActiveManagedAgent,
    event: Extract<AgentStreamEvent, { type: "session_title_changed" }>,
  ): Promise<void> {
    if (agent.internal) return;
    const title = event.title.trim();
    if (!title || (agent.persistence?.sessionId && agent.persistence.sessionId !== event.sessionId))
      return;
    // A missing source is legacy metadata, never authority to replace an existing title.
    if (event.source !== "user" && agent.config.title?.trim()) return;
    const stored = this.registry ? await this.registry.get(agent.id) : null;
    if (event.source === undefined && stored?.title?.trim()) return;
    const explicitTitleChanged = event.source === "user" && agent.config.title !== title;
    if (event.source === "user") agent.config.title = title;
    if (stored?.title === title && !explicitTitleChanged) return;
    this.touchUpdatedAt(agent);
    await this.persistSnapshot(agent, { title });
    this.emitState(agent, { persist: false });
  }

  private onStreamControlEvent(
    agent: ActiveManagedAgent,
    event: Extract<
      AgentStreamEvent,
      {
        type: "features_changed" | "mode_changed" | "model_changed" | "thinking_option_changed";
      }
    >,
    flags: StreamEventFlags,
  ): void {
    switch (event.type) {
      case "features_changed":
        break;
      case "mode_changed":
        agent.currentModeId = event.currentModeId;
        agent.availableModes = event.availableModes;
        if (agent.runtimeInfo) {
          agent.runtimeInfo = { ...agent.runtimeInfo, modeId: event.currentModeId };
        }
        break;
      case "model_changed":
        agent.runtimeInfo = event.runtimeInfo;
        if (!agent.persistence && event.runtimeInfo.sessionId) {
          agent.persistence = attachPersistenceCwd(
            { provider: agent.provider, sessionId: event.runtimeInfo.sessionId },
            agent.cwd,
          );
        }
        agent.currentModeId = event.runtimeInfo.modeId ?? agent.currentModeId;
        break;
      case "thinking_option_changed":
        // Antigravity reports the effective CLI choice, not the user's saved override.
        if (agent.provider !== "antigravity") {
          agent.config.thinkingOptionId = event.thinkingOptionId ?? undefined;
        }
        if (agent.runtimeInfo) {
          agent.runtimeInfo = {
            ...agent.runtimeInfo,
            thinkingOptionId: event.thinkingOptionId,
          };
        }
        break;
    }
    flags.shouldDispatchEvent = false;
    this.emitState(agent);
  }

  private onStreamThreadStarted(agent: ActiveManagedAgent): void {
    const previousSessionId = agent.persistence?.sessionId ?? null;
    const handle = agent.session.describePersistence();
    if (handle) {
      agent.persistence = attachPersistenceCwd(handle, agent.cwd);
      if (agent.persistence?.sessionId !== previousSessionId) {
        this.emitState(agent);
      }
    }
    void this.refreshRuntimeInfo(agent);
  }

  private updateSessionUsage(agent: ManagedAgent, usage: AgentUsage, merge = false): void {
    const live = merge ? { ...agent.lastUsage, ...usage } : usage;
    agent.lastUsage = live;
    const retained = agent.retainedUsage;
    if (!retained) return;
    // A partial stats probe must not erase the last complete context reading
    // or pair the restored token count with a different live model limit.
    const { contextWindowUsedTokens: used, contextWindowMaxTokens: max } = live;
    if (
      retained.contextWindowUsedTokens === undefined ||
      retained.contextWindowMaxTokens === undefined ||
      (used !== undefined &&
        Number.isFinite(used) &&
        used >= 0 &&
        max !== undefined &&
        Number.isFinite(max) &&
        max > 0)
    ) {
      agent.retainedUsage = undefined;
    }
  }

  private onStreamUsageUpdated(
    agent: ActiveManagedAgent,
    event: Extract<AgentStreamEvent, { type: "usage_updated" }>,
  ): void {
    if (event.usage.scope === "turn") return;
    this.updateSessionUsage(agent, event.usage);
    this.emitState(agent);
  }

  private async onStreamTimelineEvent(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "timeline" }>;
    options: { fromHistory?: boolean } | undefined;
    flags: StreamEventFlags;
  }): Promise<void> {
    const { agent, event, options, flags } = params;

    if (event.item.type === "user_message" && isSystemInjectedEnvelope(event.item.text)) {
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }

    if (
      event.item.type === "user_message" &&
      event.item.clientMessageId &&
      this.reconcileSubmittedPromptEcho(agent, event.item, event.turnId)
    ) {
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }

    if (options?.fromHistory) {
      this.recordTimeline(agent.id, event.item, {
        timestamp: event.timestamp,
        turnId: event.turnId,
      });
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }

    this.recordAndDispatchTimelineItem(agent.id, event.item, event.provider, event.turnId);
    if (event.item.type === "user_message") {
      agent.lastUserMessageAt = new Date();
      this.emitState(agent);
    }
    flags.shouldDispatchEvent = false;
    flags.shouldNotifyWaiters = true;
  }

  private onStreamTurnCompleted(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "turn_completed" }>;
    eventTurnId: string | undefined;
    isForegroundEvent: boolean;
    terminalDisposition: ActiveTurnTerminalDisposition;
    options: HandleStreamEventOptions | undefined;
  }): void {
    const { agent, event, eventTurnId, isForegroundEvent, terminalDisposition } = params;
    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: eventTurnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
      },
      "agent.manager.turn.completed",
    );
    if (terminalDisposition === "stale") return;
    if (event.usage && event.usage.scope !== "turn") {
      this.updateSessionUsage(agent, event.usage, true);
    }
    // If no usage on turn_completed, keep lastUsage as-is so context window
    // data accumulated during streaming isn't lost when the provider omits
    // it from the completion event.
    agent.lastError = undefined;
    if (
      !isForegroundEvent &&
      !agent.activeForegroundTurnId &&
      agent.lifecycle !== "idle" &&
      !agent.pendingReplacement
    ) {
      (agent as ActiveManagedAgent).lifecycle = "idle";
      this.emitState(agent, { normalCompletion: !params.options?.fromHistory });
    }
    void this.refreshRuntimeInfo(agent);
  }

  private async onStreamTurnFailed(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "turn_failed" }>;
    eventTurnId: string | undefined;
    isForegroundEvent: boolean;
    terminalDisposition: ActiveTurnTerminalDisposition;
    options: { fromHistory?: boolean } | undefined;
  }): Promise<void> {
    const { agent, event, eventTurnId, isForegroundEvent, terminalDisposition, options } = params;
    this.logger.warn(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: eventTurnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        eventTurnId,
        error: event.error,
        code: event.code,
        diagnostic: event.diagnostic,
      },
      "handleStreamEvent: turn_failed",
    );
    if (terminalDisposition === "stale") return;
    if (!isForegroundEvent && !agent.activeForegroundTurnId) {
      agent.lifecycle = "error";
    }
    agent.lastError = event.error;
    await this.appendSystemErrorTimelineMessage(
      agent,
      event.provider,
      this.formatTurnFailedMessage(event),
      eventTurnId,
      options,
    );
    this.resolvePendingPermissionsForAgent(agent, event.provider, options, "Turn failed");
    if (!isForegroundEvent && !agent.activeForegroundTurnId) {
      this.emitState(agent);
    }
  }

  private onStreamTurnCanceled(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "turn_canceled" }>;
    eventTurnId: string | undefined;
    isForegroundEvent: boolean;
    terminalDisposition: ActiveTurnTerminalDisposition;
    options:
      | {
          fromHistory?: boolean;
        }
      | undefined;
  }): void {
    const { agent, event, eventTurnId, isForegroundEvent, terminalDisposition, options } = params;
    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: eventTurnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        eventTurnId,
      },
      "agent.manager.turn.canceled",
    );
    if (terminalDisposition === "stale") return;
    if (!isForegroundEvent && !agent.activeForegroundTurnId && !agent.pendingReplacement) {
      agent.lifecycle = "idle";
    }
    agent.lastError = undefined;
    this.resolvePendingPermissionsForAgent(agent, event.provider, options, "Interrupted");
    if (!isForegroundEvent && !agent.activeForegroundTurnId) {
      this.emitState(agent);
    }
  }

  private onStreamTurnStarted(params: {
    agent: ActiveManagedAgent;
    eventTurnId: string | undefined;
    isForegroundEvent: boolean;
    flags: StreamEventFlags;
  }): void {
    const { agent, eventTurnId, isForegroundEvent, flags } = params;
    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: eventTurnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
      },
      "agent.manager.turn.started",
    );
    if (isForegroundEvent) {
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }
    if (agent.activeForegroundTurnId) {
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }
    this.runs.trackAutonomousRun(agent.id, eventTurnId ?? null);
    if (eventTurnId) {
      this.openActiveTurn(agent, eventTurnId, new Date());
    }
    agent.lifecycle = "running";
    this.emitState(agent);
  }

  private async handleTeamWorkerPermission(
    agent: ActiveManagedAgent,
    event: Extract<AgentStreamEvent, { type: "permission_requested" }>,
    turnId: string | undefined,
  ): Promise<void> {
    const service = this.teamService;
    const ticket = service?.getWorkerTicket(agent.id);
    const isActive = () =>
      this.agents.get(agent.id) === agent && agent.activeForegroundTurnId === turnId;
    const { request } = event;
    const supported =
      (request.provider === "omp" &&
        (request.kind === "question" || isOmpRpcUiToolApproval(request))) ||
      (request.provider === "antigravity" && request.kind === "tool");
    try {
      if (!service || !ticket || !turnId || !supported || !isActive()) {
        throw new Error("Expected a native permission from the active Team Worker turn");
      }
      await service.approvals.register({
        ticket,
        request,
        isActive,
        showHuman: () => {
          this.onStreamPermissionRequested(agent, event, undefined);
          this.dispatchStream(agent.id, event, { timestamp: new Date().toISOString() });
        },
        respond: (response) => this.deliverPermissionResponse(agent, request.id, response),
      });
    } catch (error) {
      this.logger.warn(
        { error, workerId: agent.id, requestId: request.id },
        "Could not track native Team Worker permission",
      );
      if (turnId && isActive() && !service?.approvals.isVisible(agent.id, request.id)) {
        await this.deliverPermissionResponse(agent, request.id, { behavior: "deny" }).catch(
          () => undefined,
        );
      }
    }
  }

  private onStreamPermissionRequested(
    agent: ActiveManagedAgent,
    event: Extract<AgentStreamEvent, { type: "permission_requested" }>,
    options: HandleStreamEventOptions | undefined,
  ): void {
    const hadPendingPermissions = agent.pendingPermissions.size > 0;
    const isNewRequest = !agent.pendingPermissions.has(event.request.id);
    agent.pendingPermissions.set(event.request.id, event.request);
    if (!agent.internal) {
      if (!options?.fromHistory && isNewRequest && isChoicePermissionRequest(event.request)) {
        this.broadcastAgentAttention(agent, "permission", {
          windowsNotification: "choice",
          windowsOnly: hadPendingPermissions,
          permissionRequest: event.request,
        });
      } else if (!hadPendingPermissions) {
        this.broadcastAgentAttention(agent, "permission");
      }
    }
    this.emitState(agent);
  }

  private onStreamPermissionResolved(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "permission_resolved" }>;
    options: { fromHistory?: boolean } | undefined;
    flags: StreamEventFlags;
  }): void {
    const { agent, event, options, flags } = params;
    agent.pendingPermissions.delete(event.requestId);
    if (!options?.fromHistory && agent.inFlightPermissionResponses.has(event.requestId)) {
      agent.bufferedPermissionResolutions.set(event.requestId, event);
      flags.shouldDispatchEvent = false;
      return;
    }
    this.emitState(agent);
  }

  private resolvePendingPermissionsForAgent(
    agent: ActiveManagedAgent,
    provider: AgentProvider,
    options: { fromHistory?: boolean } | undefined,
    message: string,
  ): void {
    for (const [requestId] of agent.pendingPermissions) {
      agent.pendingPermissions.delete(requestId);
      if (!options?.fromHistory) {
        this.dispatchStream(agent.id, {
          type: "permission_resolved",
          provider,
          requestId,
          resolution: { behavior: "deny", message },
        });
      }
    }
  }

  private recordAndDispatchTimelineItem(
    agentId: string,
    item: AgentTimelineItem,
    provider: AgentProvider,
    turnId?: string,
    options?: { providerMessageId?: string },
  ): AgentStreamEvent {
    const row = this.recordTimeline(agentId, item, { ...options, turnId });
    const event: AgentStreamEvent = {
      type: "timeline",
      item: row.item,
      provider,
      ...(turnId !== undefined ? { turnId } : {}),
    };
    this.dispatchStream(agentId, event, {
      seq: row.seq,
      contentVersion: row.contentVersion,
      epoch: this.timelineStore.getEpoch(agentId),
      timestamp: row.timestamp,
    });

    if (
      item.type === "tool_call" &&
      item.status === "completed" &&
      item.detail?.type === "shell" &&
      commandMayHaveChangedExternalState(item.detail.command)
    ) {
      const agent = this.agents.get(agentId);
      if (agent) {
        this.onWorkspaceStateMayHaveChanged?.({ cwd: agent.cwd });
      }
    }

    return event;
  }

  private recordSubmittedPrompt(
    agent: ActiveManagedAgent,
    prompt: AgentPromptInput,
    clientMessageId: string,
    options?: {
      messageId?: string;
      providerMessageId?: string;
      turnId?: string;
      rewindStatus?: AgentUserMessageRewindStatus;
      workingStartedAt?: string;
      sourceAgentId?: string;
      sourceKind?: "user" | "service" | "agent";
    },
  ): void {
    if (this.timelineStore.getSubmittedUserMessage(agent.id, clientMessageId)) {
      return;
    }
    this.touchUpdatedAt(agent);
    agent.lastUserMessageAt = new Date();
    let images: Array<{ data: string; mimeType: string }> | undefined;
    let attachments: Extract<AgentTimelineItem, { type: "user_message" }>["attachments"];
    if (typeof prompt !== "string") {
      for (const block of prompt) {
        if (block.type === "image") {
          (images ??= []).push({ data: block.data, mimeType: block.mimeType });
        } else if (block.type !== "text" || "mimeType" in block) (attachments ??= []).push(block);
      }
    }
    const item: AgentTimelineItem = {
      type: "user_message",
      text: submittedPromptText(prompt),
      ...(images ? { images } : {}),
      ...(attachments ? { attachments } : {}),
      clientMessageId,
      rewindStatus: options?.providerMessageId
        ? "ready"
        : (options?.rewindStatus ?? (options?.turnId ? "pending" : "unavailable")),
      ...(options?.workingStartedAt ? { workingStartedAt: options.workingStartedAt } : {}),
      ...(options?.messageId ? { messageId: options.messageId } : {}),
      ...(options?.sourceAgentId ? { sourceAgentId: options.sourceAgentId } : {}),
      ...(options?.sourceKind ? { sourceKind: options.sourceKind } : {}),
    };
    this.recordAndDispatchTimelineItem(agent.id, item, agent.provider, options?.turnId, options);
    if (options?.providerMessageId && options.sourceAgentId) {
      this.persistPromptSource(agent.id, options.providerMessageId, options.sourceAgentId);
    }
  }

  private consumePromptKind(agentId: string, clientMessageId: string) {
    const kinds = this.pendingPromptKinds.get(agentId);
    if (!kinds) return;
    const kind = kinds.get(clientMessageId);
    kinds.delete(clientMessageId);
    if (kinds.size === 0) this.pendingPromptKinds.delete(agentId);
    return kind;
  }

  private reconcileSubmittedPromptEcho(
    agent: ActiveManagedAgent,
    item: Extract<AgentTimelineItem, { type: "user_message" }>,
    turnId?: string,
  ): AgentTimelineRow | null {
    const { clientMessageId, messageId } = item;
    if (!clientMessageId) return null;
    let existing = this.timelineStore.getSubmittedUserMessage(agent.id, clientMessageId);
    const hadSubmittedPrompt = existing !== null;
    const sources = this.pendingPromptSources.get(agent.id);
    const sourceAgentId = item.sourceAgentId ?? sources?.get(clientMessageId);
    sources?.delete(clientMessageId);
    if (sources?.size === 0) this.pendingPromptSources.delete(agent.id);
    const sourceKind =
      this.consumePromptKind(agent.id, clientMessageId) ??
      (existing?.item.type === "user_message" ? existing.item.sourceKind : undefined) ??
      (sourceAgentId ? "agent" : undefined);
    if (!existing) {
      const prompt: AgentPromptInput = item.images?.length
        ? [
            { type: "text", text: item.text },
            ...item.images.map((image) => ({ type: "image" as const, ...image })),
          ]
        : item.text;
      this.recordSubmittedPrompt(agent, prompt, clientMessageId, {
        messageId: clientMessageId,
        ...(messageId ? { providerMessageId: messageId } : {}),
        ...(item.rewindStatus ? { rewindStatus: item.rewindStatus } : {}),
        ...(turnId ? { turnId } : {}),
        ...(sourceAgentId ? { sourceAgentId } : {}),
        ...(sourceKind ? { sourceKind } : {}),
      });
      existing = this.timelineStore.getSubmittedUserMessage(agent.id, clientMessageId);
    }
    if (!existing || existing.item.type !== "user_message") return null;
    const enriched = this.updateSubmittedPromptRewindStatus(
      agent,
      clientMessageId,
      messageId ? "ready" : (item.rewindStatus ?? existing.item.rewindStatus ?? "pending"),
      messageId,
    );
    if (messageId && hadSubmittedPrompt && existing.item.sourceAgentId) {
      this.persistPromptSource(agent.id, messageId, existing.item.sourceAgentId);
    }
    return enriched ?? existing;
  }

  private updateSubmittedPromptRewindStatus(
    agent: ActiveManagedAgent,
    clientMessageId: string,
    rewindStatus: AgentUserMessageRewindStatus,
    providerMessageId?: string,
  ): AgentTimelineRow | null {
    const row = this.timelineStore.updateSubmittedUserMessage(agent.id, clientMessageId, {
      rewindStatus,
      providerMessageId,
    });
    if (!row) return null;
    this.enqueueDurableTimelineUpdate(agent.id, row);
    this.dispatchStream(
      agent.id,
      {
        type: "timeline",
        provider: agent.provider,
        item: row.item,
        ...(row.turnId ? { turnId: row.turnId } : {}),
      },
      {
        seq: row.seq,
        contentVersion: row.contentVersion,
        epoch: this.timelineStore.getEpoch(agent.id),
        timestamp: row.timestamp,
      },
    );
    return row;
  }

  private markUnresolvedSubmittedPromptsUnavailable(
    agent: ActiveManagedAgent,
    turnId: string | undefined,
  ): void {
    if (!turnId) return;
    for (const row of this.timelineStore.getRows(agent.id)) {
      if (
        row.turnId !== turnId ||
        row.item.type !== "user_message" ||
        !row.item.clientMessageId ||
        this.getNativeUserMessageId(row)
      )
        continue;
      this.updateSubmittedPromptRewindStatus(agent, row.item.clientMessageId, "unavailable");
    }
  }

  private persistPromptSource(agentId: string, messageId: string, sourceAgentId: string): void {
    if (!this.registry) return;
    const task = this.registry.setPromptSource(agentId, messageId, sourceAgentId).catch((err) => {
      this.logger.error({ err, agentId, messageId }, "Failed to persist prompt source");
    });
    this.trackBackgroundTask(task);
  }

  private async appendSystemErrorTimelineMessage(
    agent: ActiveManagedAgent,
    provider: AgentProvider,
    message: string,
    turnId: string | undefined,
    options?: { fromHistory?: boolean },
  ): Promise<void> {
    if (options?.fromHistory) {
      return;
    }

    const normalized = message.trim();
    if (!normalized) {
      return;
    }

    const text = `${SYSTEM_ERROR_PREFIX} ${normalized}`;
    const lastItem = await this.getLastItemFromStores(agent.id);
    if (lastItem?.type === "assistant_message" && lastItem.text === text) {
      return;
    }

    const item: AgentTimelineItem = { type: "assistant_message", text };
    this.recordAndDispatchTimelineItem(agent.id, item, provider, turnId);
  }

  private formatTurnFailedMessage(
    event: Extract<AgentStreamEvent, { type: "turn_failed" }>,
  ): string {
    const base = event.error.trim();
    const parts = [base.length > 0 ? base : "Provider run failed"];
    const code = event.code?.trim();
    if (code) {
      parts.push(`code: ${code}`);
    }
    const diagnostic = event.diagnostic?.trim();
    if (diagnostic && diagnostic !== base) {
      parts.push(diagnostic);
    }
    return parts.join("\n\n");
  }

  private recordTimeline(
    agentId: string,
    item: AgentTimelineItem,
    options?: {
      timestamp?: string;
      providerMessageId?: string;
      turnId?: string;
    },
  ): AgentTimelineRow {
    item = limitAgentTimelineItemContent(item);
    const row =
      item.type === "tool_call"
        ? this.timelineStore.upsertToolCall(agentId, item, options)
        : this.timelineStore.append(agentId, item, options);
    if (row.item.type === "tool_call" && (row.item.revision ?? 0) > 1) {
      this.enqueueDurableTimelineUpdate(agentId, row);
    } else {
      this.enqueueDurableTimelineAppend(agentId, row);
    }
    return row;
  }

  private emitState(
    agent: ManagedAgent,
    options?: { persist?: boolean; normalCompletion?: boolean },
  ): void {
    // Keep attention as an edge-triggered unread signal, not a level signal.
    this.checkAndSetAttention(agent, options?.normalCompletion === true);
    this.syncFeaturesFromSession(agent);
    this.refreshRuntimeRetention(agent);
    this.scheduleIdleRuntimeRetirement(agent);
    if (options?.persist !== false) {
      this.enqueueBackgroundPersist(agent);
    }

    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: agent.activeForegroundTurnId ?? undefined,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        pendingPermissions: agent.pendingPermissions.size,
        persist: options?.persist !== false,
      },
      "agent.manager.emit_state",
    );

    this.dispatch({
      type: "agent_state",
      agent: { ...agent },
    });
  }

  private syncFeaturesFromSession(agent: ManagedAgent): void {
    if (!("session" in agent) || !agent.session?.features) {
      return;
    }

    const features = agent.session.features;
    agent.features = features;

    // Persist provider-owned transitions without freezing unconfigured provider defaults.
    const configuredValues = agent.config.featureValues;
    if (!configuredValues) {
      return;
    }

    let nextValues: Record<string, unknown> | null = null;
    for (const feature of features) {
      // OMP reports effective speed separately from the saved user preference.
      // Only an explicit successful setAgentFeature should replace that preference.
      if (agent.provider === "omp" && feature.id === OMP_FAST_MODE_FEATURE_ID) continue;
      if (
        !Object.prototype.hasOwnProperty.call(configuredValues, feature.id) ||
        Object.is(configuredValues[feature.id], feature.value)
      ) {
        continue;
      }
      nextValues ??= { ...configuredValues };
      nextValues[feature.id] = feature.value;
    }
    if (nextValues) {
      agent.config.featureValues =
        agent.provider === "omp" ? migrateOmpWorkflowValues(nextValues) : nextValues;
    }
  }

  private checkAndSetAttention(agent: ManagedAgent, normalCompletion: boolean): void {
    const previousStatus = this.previousStatuses.get(agent.id);
    const currentStatus = agent.lifecycle;

    // Track the new status
    this.previousStatuses.set(agent.id, currentStatus);

    // Skip attention tracking for internal agents
    if (agent.internal) {
      return;
    }

    // Permissions retain priority. Other unread notifications are refreshed by
    // each new completion/error edge so an older in-flight read cannot erase it.
    if (
      agent.pendingPermissions.size > 0 ||
      (agent.attention.requiresAttention && agent.attention.attentionReason === "permission")
    ) {
      return;
    }

    // Check if agent transitioned from running to idle (finished)
    if (previousStatus === "running" && currentStatus === "idle") {
      agent.attention = {
        requiresAttention: true,
        attentionReason: "finished",
        attentionTimestamp: new Date(agent.updatedAt),
      };
      this.broadcastAgentAttention(
        agent,
        "finished",
        normalCompletion ? undefined : { windowsNotification: "skip" },
      );
      return;
    }

    // Check if agent entered error state
    if (previousStatus !== "error" && currentStatus === "error") {
      agent.attention = {
        requiresAttention: true,
        attentionReason: "error",
        attentionTimestamp: new Date(agent.updatedAt),
      };
      this.broadcastAgentAttention(agent, "error");
      return;
    }
  }

  private enqueueBackgroundPersist(agent: ManagedAgent): void {
    const task = this.persistSnapshot(agent).catch((err) => {
      this.logger.error({ err, agentId: agent.id }, "Failed to persist agent snapshot");
    });
    this.trackBackgroundTask(task);
  }

  private enqueueDurableTimelineAppend(agentId: string, row: AgentTimelineRow): void {
    this.enqueueDurableTimelineRows(agentId, [row], true);
  }

  private enqueueDurableTimelineBulkInsert(
    agentId: string,
    rows: readonly AgentTimelineRow[],
  ): void {
    this.enqueueDurableTimelineRows(agentId, rows, true);
  }

  private enqueueDurableTimelineUpdate(agentId: string, row: AgentTimelineRow): void {
    this.enqueueDurableTimelineRows(agentId, [row], false);
  }

  private enqueueDurableTimelineRows(
    agentId: string,
    rows: readonly AgentTimelineRow[],
    insert: boolean,
  ): void {
    const store = this.durableTimelineStore;
    if (!store || rows.length === 0) return;
    let writer = this.durableTimelineWrites.get(agentId);
    if (!writer) {
      const pending = new Map<number, { row: AgentTimelineRow; insert: boolean }>();
      const task = Promise.resolve().then(() =>
        this.drainDurableTimelineWrites(agentId, store, pending),
      );
      writer = { pending, task };
      this.durableTimelineWrites.set(agentId, writer);
      this.trackBackgroundTask(task);
    }
    for (const row of rows) {
      const previous = writer.pending.get(row.seq);
      // Keep only the latest pending snapshot, retaining the first insert.
      // One writer serializes inserts and updates even when storage is async.
      writer.pending.set(row.seq, { row, insert: insert || previous?.insert === true });
    }
  }

  private async drainDurableTimelineWrites(
    agentId: string,
    store: AgentTimelineStore,
    pending: Map<number, { row: AgentTimelineRow; insert: boolean }>,
  ): Promise<void> {
    try {
      while (pending.size > 0) {
        const batch = [...pending.values()];
        pending.clear();
        for (const write of batch) {
          await this.persistDurableTimelineWrite(agentId, store, write);
        }
      }
    } finally {
      this.durableTimelineWrites.delete(agentId);
    }
  }

  private async persistDurableTimelineWrite(
    agentId: string,
    store: AgentTimelineStore,
    write: { row: AgentTimelineRow; insert: boolean },
  ): Promise<void> {
    try {
      if (write.insert) {
        await store.bulkInsert(agentId, [write.row]);
      } else {
        await store.updateCommittedRow(agentId, write.row);
      }
    } catch (err) {
      this.logger.error(
        { err, agentId, seq: write.row.seq, itemType: write.row.item.type },
        "Failed to persist durable timeline row",
      );
    }
  }

  private trackBackgroundTask(task: Promise<void>): void {
    this.backgroundTasks.add(task);
    void task.finally(() => {
      this.backgroundTasks.delete(task);
    });
  }

  private trackAgentRegistrationOperation<T>(
    result: Promise<T>,
    workspaceId: string | undefined,
  ): Promise<T> {
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.agentRegistrationTasks.set(settled, workspaceId);
    void settled.then(() => {
      this.agentRegistrationTasks.delete(settled);
      return undefined;
    });
    return result;
  }

  /**
   * Flush any background persistence work (best-effort).
   */
  async flush(): Promise<void> {
    await this.flushTasks({ includeAgentRegistrations: false });
  }

  /**
   * Flush persistence and agent registrations that crossed the synchronous
   * shutdown barrier. Those registrations own provider sessions until they
   * either install them or close them.
   */
  async flushForShutdown(): Promise<void> {
    await this.flushTasks({ includeAgentRegistrations: true });
  }

  private async flushTasks(options: { includeAgentRegistrations: boolean }): Promise<void> {
    this.agentStreamCoalescer.flushAll();
    this.providerSubagentCoalescer.flushAll();
    // Drain tasks, including tasks spawned while awaiting.
    while (
      this.backgroundTasks.size > 0 ||
      (options.includeAgentRegistrations && this.agentRegistrationTasks.size > 0)
    ) {
      const pending = options.includeAgentRegistrations
        ? [...this.backgroundTasks, ...this.agentRegistrationTasks.keys()]
        : [...this.backgroundTasks];
      await Promise.allSettled(pending);
      this.providerSubagentCoalescer.flushAll();
    }
  }

  private broadcastAgentAttention(
    agent: ManagedAgent,
    reason: "finished" | "error" | "permission",
    options?: AgentAttentionOptions,
  ): void {
    if (isDelegatedAgent(agent)) {
      return;
    }

    this.onAgentAttention?.({
      agentId: agent.id,
      provider: agent.provider,
      reason,
      ...options,
    });
  }

  private dispatchStream(
    agentId: string,
    event: AgentStreamEvent,
    metadata?: {
      seq?: number;
      contentVersion?: number;
      epoch?: string;
      timestamp?: string;
    },
  ): void {
    if (event.type === "timeline") {
      event = {
        ...event,
        item: limitAgentTimelineItemContent(event.item),
      };
    }
    const agent = this.agents.get(agentId);
    this.logger.trace(
      {
        agentId,
        provider: event.provider,
        sessionId: agent?.persistence?.sessionId ?? undefined,
        turnId: getAgentStreamEventTurnId(event),
        metadata,
        event,
      },
      "agent.manager.dispatch_stream",
    );
    this.dispatch({ type: "agent_stream", agentId, event, ...metadata });
  }

  private dispatch(event: AgentManagerEvent): void {
    for (const subscriber of this.subscribers) {
      if (
        subscriber.agentId &&
        (event.type === "agent_stream" ||
          event.type === "agent_deleted" ||
          event.type === "agent_btw") &&
        subscriber.agentId !== event.agentId
      ) {
        continue;
      }
      if (
        subscriber.agentId &&
        event.type === "agent_state" &&
        subscriber.agentId !== event.agent.id
      ) {
        continue;
      }
      if (
        subscriber.agentId &&
        event.type === "stored_agent_state" &&
        subscriber.agentId !== event.record.id
      ) {
        continue;
      }
      if (
        subscriber.agentId &&
        event.type === "provider_subagent" &&
        subscriber.agentId !==
          (event.event.type === "upsert"
            ? event.event.subagent.parentAgentId
            : event.event.parentAgentId)
      ) {
        continue;
      }
      if (
        subscriber.agentId &&
        event.type === "provider_subagents_reset" &&
        subscriber.agentId !== event.parentAgentId
      ) {
        continue;
      }
      // Skip internal agents for global subscribers (those without a specific agentId)
      if (!subscriber.agentId && this.eventBelongsToInternalAgent(event)) {
        continue;
      }
      subscriber.callback(event);
    }
  }

  private eventBelongsToInternalAgent(event: AgentManagerEvent): boolean {
    if (event.type === "agent_state") return event.agent.internal === true;
    if (event.type === "stored_agent_state") return event.record.internal === true;
    if (event.type === "agent_deleted") return event.internal;
    if (event.type === "agent_stream" || event.type === "agent_btw")
      return this.agents.get(event.agentId)?.internal === true;
    if (event.type === "provider_subagents_reset") {
      return this.agents.get(event.parentAgentId)?.internal === true;
    }
    if (event.type !== "provider_subagent") return false;
    const parentAgentId =
      event.event.type === "upsert"
        ? event.event.subagent.parentAgentId
        : event.event.parentAgentId;
    return this.agents.get(parentAgentId)?.internal === true;
  }

  private async normalizeConfig(
    config: AgentSessionConfig,
    options: NormalizeConfigOptions = {},
  ): Promise<AgentSessionConfig> {
    if (config.sandbox && config.provider !== "omp")
      throw new Error("Mandatory sandbox requires the OMP provider");
    const normalized: AgentSessionConfig = { ...config };
    if (normalized.provider === "omp" && normalized.featureValues) {
      normalized.featureValues = migrateOmpWorkflowValues(normalized.featureValues);
      if (normalized.featureValues.goal_limits !== undefined) {
        normalized.featureValues = {
          ...normalized.featureValues,
          goal_limits: AgentGoalLimitsSchema.parse(normalized.featureValues.goal_limits),
        };
      }
    }
    if (normalized.sandbox) normalized.cwd = normalized.sandbox.root;

    // Always resolve cwd to absolute path for consistent history file lookup
    if (normalized.cwd) {
      normalized.cwd = resolve(normalized.cwd);
      try {
        const cwdStats = await stat(normalized.cwd);
        if (!cwdStats.isDirectory()) {
          throw new Error(`Working directory is not a directory: ${normalized.cwd}`);
        }
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          (error as NodeJS.ErrnoException).code === "ENOENT"
        ) {
          throw new Error(`Working directory does not exist: ${normalized.cwd}`, { cause: error });
        }
        if (error instanceof Error) {
          throw error;
        }
        throw new Error(`Failed to access working directory: ${normalized.cwd}`, { cause: error });
      }
    }

    if (typeof normalized.model === "string") {
      const trimmed = normalized.model.trim();
      normalized.model = trimmed.length > 0 && trimmed !== "default" ? trimmed : undefined;
    }

    const shouldResolveDefaultModel = options.resolveDefaultModel ?? true;
    if (shouldResolveDefaultModel && !normalized.model) {
      const defaultModelId = await this.resolveDefaultModelId(normalized);
      if (defaultModelId) {
        normalized.model = defaultModelId;
      }
    }

    return this.applyProviderConfiguration(normalized);
  }

  private applyProviderConfiguration(config: AgentSessionConfig): AgentSessionConfig {
    const definition = this.providerDefinitions.get(config.provider);
    if (config.providerOptions !== undefined && !definition?.validateOptions) {
      throw new Error(`Provider '${config.provider}' does not accept providerOptions`);
    }
    const validatedOptions = definition?.validateOptions?.(config.providerOptions);
    const withOptions = definition?.applyOptions
      ? definition.applyOptions(config, validatedOptions)
      : config;
    this.validateToolPolicyServers(withOptions);
    if (withOptions.toolPolicy && !definition?.applyToolPolicy) {
      throw new Error(
        `Provider '${config.provider}' cannot preapprove exact MCP tools for unattended execution`,
      );
    }
    return definition?.applyToolPolicy
      ? definition.applyToolPolicy(withOptions, withOptions.toolPolicy)
      : withOptions;
  }

  private validateToolPolicyServers(config: AgentSessionConfig): void {
    if (!config.toolPolicy) return;
    const serverNames = new Set(Object.keys(config.mcpServers ?? {}));
    for (const grant of config.toolPolicy.preapproved) {
      if (!serverNames.has(grant.server)) {
        throw new Error(
          `toolPolicy preapproval '${grant.server}.${grant.tool}' requires MCP server '${grant.server}' in the same agent request`,
        );
      }
    }
  }

  async listWorkspaceAgentModels(
    provider: AgentProvider,
    cwd: string,
  ): Promise<AgentModelDefinition[]> {
    const client = this.clients.get(provider);
    if (!client) return [];
    try {
      const catalog = await client.fetchCatalog({ scope: "workspace", cwd, force: false });
      return catalog.models;
    } catch {
      // Providers without model discovery can still select a default at launch.
      return [];
    }
  }

  private async resolveDefaultModelId(config: AgentSessionConfig): Promise<string | undefined> {
    const models = await this.listWorkspaceAgentModels(config.provider, config.cwd);
    return (models.find((model) => model.isDefault) ?? models[0])?.id;
  }

  private applyDaemonAppendSystemPrompt(config: AgentSessionConfig): AgentSessionConfig {
    const daemonAppendSystemPrompt = this.appendSystemPrompt.trim();
    const next = { ...config };
    delete next.daemonAppendSystemPrompt;

    return daemonAppendSystemPrompt
      ? {
          ...next,
          daemonAppendSystemPrompt,
        }
      : next;
  }

  private async buildLaunchContext(
    agentId: string,
    client: AgentClient,
    config: AgentSessionConfig,
    env?: Record<string, string>,
    labels?: Record<string, string>,
    workspaceId?: string,
  ): Promise<ManagedLaunchContext> {
    const context: ManagedLaunchContext = {
      agentId,
      env: {
        ...env,
        PASEO_AGENT_ID: agentId,
        PASEO_AGENT_CWD: config.cwd,
      },
    };
    if (client.provider === "omp" && this.getImageGenerationConfig) {
      context.getImageGenerationConfig = this.getImageGenerationConfig;
    }
    if (
      this.paseoToolsEnabled &&
      client.capabilities.supportsNativePaseoTools &&
      this.paseoToolCatalogFactory
    ) {
      context.paseoTools = await this.paseoToolCatalogFactory({ callerAgentId: agentId });
    }
    const workerLead =
      labels?.[TEAM_WORKER_LABEL] ?? this.agents.get(agentId)?.labels?.[TEAM_WORKER_LABEL];
    context.getAntigravityHostTools = this.resolveAntigravityHostTools(
      client.provider,
      agentId,
      workerLead,
      config.internal,
    );
    const teamSelected = config.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team";
    if (
      (teamSelected && !this.supportsTeamWorkflowForProvider(client.provider)) ||
      (workerLead && !this.supportsOmpTeamWorkflow() && !this.supportsAntigravityTeamWorkflow())
    )
      throw new Error(TEAM_SDK_REQUIRED);
    const eligible =
      workspaceId !== undefined &&
      !config.sandbox &&
      !config.internal &&
      (workerLead !== undefined || !getParentAgentIdFromLabels(labels));
    if ((teamSelected || workerLead) && !eligible)
      throw new Error("Team workflow requires a workspace-backed conversation");
    if (client.provider === "antigravity" && this.teamService && eligible) {
      if (workerLead) {
        const worker = await this.teamService.workerRole(workerLead, agentId);
        if (
          !worker ||
          worker.provider !== "antigravity" ||
          worker.accountId !== undefined ||
          labels?.[PARENT_AGENT_ID_LABEL] !== (worker.parentWorkerId ?? workerLead)
        ) {
          throw new Error(TEAM_WORKER_MANAGED);
        }
        context.suppressProviderCatalogUpdates = true;
        if (worker.role === "reviewer") {
          context.desktopTeam = {
            available: true,
            worker: { readOnly: true },
            tools: createTeamToolCatalog(this.teamService, workerLead, agentId, worker),
          };
        }
      } else if (this.supportsAntigravityTeamWorkflow()) {
        if (teamSelected && !(await this.teamService.store.read(agentId)))
          throw new Error("Team configuration not found");
        context.desktopTeam = {
          available: true,
          tools: createTeamToolCatalog(this.teamService, agentId, agentId),
        };
      }
    } else if (
      client.provider === "omp" &&
      context.paseoTools &&
      this.teamService &&
      this.supportsOmpTeamWorkflow() &&
      eligible
    ) {
      const worker = workerLead ? await this.teamService.workerRole(workerLead, agentId) : null;
      if (
        workerLead &&
        (!worker ||
          (worker.provider ?? "omp") !== "omp" ||
          labels?.[PARENT_AGENT_ID_LABEL] !== (worker.parentWorkerId ?? workerLead) ||
          config.modeId !== "full" ||
          config.model !== worker.modelId)
      )
        throw new Error(TEAM_WORKER_MANAGED);
      if (worker?.requestedSpeed) {
        // Restore the assignment, not a cached presentation value from the session.
        config.featureValues = {
          ...config.featureValues,
          [OMP_FAST_MODE_FEATURE_ID]: TEAM_WORKER_FAST_MODE[worker.requestedSpeed],
        };
      }
      const teamState = teamSelected ? await this.teamService.store.read(agentId) : null;
      if (teamSelected && !teamState) throw new Error("Team configuration not found");
      const accountId =
        worker?.accountId ??
        (!config.model || isTeamCodexModel("omp", config.model)
          ? teamState?.setup.leadAccountId
          : undefined);
      if (accountId !== undefined && !this.supportsOmpTeamAccountSelection())
        throw new Error(OMP_SDK_TEAM_ACCOUNT_REQUIRED);
      context.desktopTeam = {
        available: true,
        ...(worker ? { worker: { readOnly: worker.readOnly } } : {}),
        ...(accountId !== undefined ? { accountId: Number(accountId) } : {}),
        tools: createTeamToolCatalog(
          this.teamService,
          workerLead ?? agentId,
          agentId,
          worker ?? undefined,
        ),
      };
    }
    return context;
  }

  private resolveAntigravityHostTools(
    provider: AgentProvider,
    agentId: string,
    workerLead: string | undefined,
    internal: boolean | undefined,
  ): AgentLaunchContext["getAntigravityHostTools"] {
    if (provider !== "antigravity" || workerLead || internal) return;
    return async (workflow) => {
      if (!this.paseoToolsEnabled) return [];
      const catalogs: PaseoToolCatalog[] = [];
      const browser = this.createAntigravityBrowserTools?.(agentId);
      if (browser) catalogs.push(browser);
      if (this.paseoToolCatalogFactory) {
        const catalog = await this.paseoToolCatalogFactory({ callerAgentId: agentId });
        let tools = catalog.tools;
        if (workflow === "team") {
          const selected = new Map<string, PaseoToolDefinition>();
          const image = catalog.getTool("present_image");
          if (image) {
            selected.set(image.name, {
              ...image,
              handler: (input, context) => catalog.executeTool(image.name, input, context),
            });
          }
          const rename = catalog.getTool("rename_workspace");
          if (rename) {
            const inputSchema = z.object({ title: z.string().trim().min(1) }).strict();
            selected.set(rename.name, {
              ...rename,
              description: "Rename the current workspace.",
              inputSchema,
              handler: (input, context) =>
                catalog.executeTool(rename.name, inputSchema.parse(input), context),
            });
          }
          if (!selected.size) return catalogs;
          tools = selected;
        }
        catalogs.push({
          ...catalog,
          tools,
          getTool: (name) => tools.get(name),
          executeTool: (name, input, execution) => {
            if (!this.paseoToolsEnabled) throw new Error("Desktop tool injection is disabled");
            if (workflow === "standard") return catalog.executeTool(name, input, execution);
            const tool = tools.get(name);
            if (!tool) throw new Error(`Unknown Desktop tool: ${name}`);
            return tool.handler(input, execution ?? {});
          },
        });
      }
      return catalogs;
    };
  }

  private resolveProviderLaunchConfig(
    client: AgentClient,
    storedConfig: AgentSessionConfig,
    launchContext: ManagedLaunchContext,
  ): AgentSessionConfig {
    if (storedConfig.sandbox) return { ...storedConfig };
    const config = this.applyDaemonAppendSystemPrompt(storedConfig);
    if (client.capabilities.supportsMcpServers === false || launchContext.paseoTools) return config;
    return withRuntimePaseoMcpServer({
      config,
      agentId: launchContext.agentId,
      mcpBaseUrl: this.mcpBaseUrl,
      mcpAuthToken: this.mcpAuthToken,
    });
  }

  private async requireAvailableClient(options: { provider: AgentProvider }): Promise<AgentClient> {
    const client = this.clients.get(options.provider);
    if (!client) {
      const configuredProviders = this.getConfiguredProviderIds();
      throw new Error(
        `Unknown provider '${options.provider}'. Configured providers: ${formatProviderList(
          configuredProviders,
        )}.`,
      );
    }

    let unavailableReason: string | null = null;
    try {
      const available = await client.isAvailable();
      if (available) {
        return client;
      }
    } catch (error) {
      unavailableReason = error instanceof Error ? error.message : String(error);
    }

    const availableProviders = (await this.listProviderAvailability())
      .filter((entry) => entry.available)
      .map((entry) => entry.provider);
    const providerList = formatProviderList(availableProviders);
    const reason = unavailableReason ? ` Reason: ${unavailableReason}.` : "";
    throw new Error(
      `Provider '${options.provider}' is not available.${reason} Available providers: ${providerList}. Use one of those providers, or install/configure '${options.provider}'.`,
    );
  }

  private requireEnabledProvider(provider: AgentProvider): void {
    if (this.providerEnabled.get(provider) === false) {
      throw new Error(`Provider '${provider}' is disabled`);
    }
  }

  private getConfiguredProviderIds(): AgentProvider[] {
    return Array.from(new Set([...this.providerEnabled.keys(), ...this.clients.keys()]));
  }

  private requireClient(provider: AgentProvider): AgentClient {
    const client = this.clients.get(provider);
    if (!client) {
      throw new Error(`No client registered for provider '${provider}'`);
    }
    return client;
  }

  async archiveNativeSessionBestEffort(
    provider: AgentProvider,
    persistence: AgentPersistenceHandle | null | undefined,
  ): Promise<void> {
    if (!persistence) return;
    const client = this.clients.get(provider);
    if (!client?.archiveNativeSession) return;
    try {
      await client.archiveNativeSession(persistence);
    } catch (error) {
      this.logger.warn(
        { error, provider, sessionId: persistence.sessionId },
        "Failed to archive native session (best-effort)",
      );
    }
  }

  private async unarchiveNativeSession(
    provider: AgentProvider,
    persistence: AgentPersistenceHandle | null | undefined,
  ): Promise<void> {
    if (!persistence) return;
    const client = this.clients.get(provider);
    if (!client?.unarchiveNativeSession) return;
    await client.unarchiveNativeSession(persistence);
  }

  private requireAgent(id: string, allowClosing = false): LiveManagedAgent {
    const normalizedId = validateAgentId(id, "requireAgent");
    const agent = this.agents.get(normalizedId);
    if (!agent) {
      throw new Error(`Unknown agent '${normalizedId}'`);
    }
    if (!allowClosing && this.inFlightAgentCloses.has(normalizedId)) {
      throw new Error(`Agent ${normalizedId} is unloading`);
    }
    return agent;
  }

  private requireSessionAgent(id: string, allowClosing = false): ActiveManagedAgent {
    const agent = this.requireAgent(id, allowClosing);
    if (agent.session === null) {
      throw new Error(`Agent '${agent.id}' has no managed session`);
    }
    return agent;
  }

  private requirePublicAgent(id: string, allowClosing = false): LiveManagedAgent {
    const agent = this.requireAgent(id, allowClosing);
    if (agent.internal) {
      throw new Error(`Unknown agent '${agent.id}'`);
    }
    return agent;
  }
}

export function commandMayHaveChangedExternalState(command: string): boolean {
  const normalized = command.toLowerCase();
  // Commands that operate on remote state and do NOT trigger local file
  // watchers. Local git mutations (commit, checkout, merge, rebase, reset,
  // pull) are already caught by watchers on .git/HEAD and refs/heads/.
  return (
    // GitHub PR operations (merge, close, create, edit, comment, review)
    /\bgh\s+pr\s+(merge|close|create|edit|comment|review)\b/.test(normalized) ||
    // Pushes to remote — local refs unchanged, but remote state (PR checks,
    // mergeable status) may shift immediately after.
    /\bgit\s+push\b/.test(normalized) ||
    // Fetches update refs/remotes/ which our watchers do not watch, so
    // ahead/behind counts can drift stale until the next refresh.
    /\bgit\s+fetch\b/.test(normalized)
  );
}
