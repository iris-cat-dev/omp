import type {
  BackgroundProcess,
  BackgroundProcessOutput,
} from "@omp-desktop/protocol/background-processes";
import type { AgentBtwEvent, AgentBtwRecord } from "@omp-desktop/protocol/agent-btw";
import type {
  AgentProviderNotice,
  AgentTaskItem,
  AgentUserMessageRewindStatus,
  AgentUsage,
  ProviderOptions,
  ShellExecution,
  ToolFileChange,
  ToolPolicy,
} from "@omp-desktop/protocol/agent-types";
import type {
  AgentAttachment,
  AgentComposerPrediction,
  AgentComposerPredictionOptions,
  AgentGoalAction,
  AgentGoalLimits,
  AgentGoalSnapshot,
  AgentSandbox,
  OmpCustomProviderInput,
  OmpInstallationStatus,
  OmpProviderAccountQuota,
  OmpCodexResetCreditConsumeResult,
  OmpClaudeLimitResetConsumeResult,
  OmpSubagentSettings,
  OmpCodexResetSettings,
  OmpMemorySettings,
  OmpMemorySettingsPatch,
} from "@omp-desktop/protocol/messages";
import type { OmpStatsRange, OmpStatsResult } from "@omp-desktop/protocol/omp-stats";
import type { ProxyPolicy } from "@omp-desktop/protocol/provider-config";
import type { PaseoToolCatalog } from "./tools/types.js";
import type { ImageGenerationRuntimeConfig } from "../daemon-config-store.js";
import type {
  OmpLocalModelGateway,
  OmpLocalModelGatewayOptions,
} from "./providers/omp/local-model-gateway.js";
import type { RuntimeResource } from "@omp-desktop/protocol/runtime-resources";
import type { AgentPromptContext } from "@omp-desktop/protocol/prompt-context";
import type { OmpHistoryInput, OmpHistoryPageInput } from "./providers/omp/history.js";
import type { AgentTimelineFetchResult } from "./agent-timeline-store-types.js";

export type { AgentProviderNotice, AgentTaskItem, AgentUsage };

export type AgentProvider = string;

export interface AgentMetadata {
  [key: string]: unknown;
}

/**
 * Stdio-based MCP server (spawns a subprocess).
 */
export interface McpStdioServerConfig {
  type: "stdio";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  /**
   * When true, all tools from this server are always included in the prompt
   * and never deferred behind tool search. Honored by the Claude provider.
   */
  alwaysLoad?: boolean;
}

/**
 * HTTP-based MCP server.
 */
export interface McpHttpServerConfig {
  type: "http";
  url: string;
  headers?: Record<string, string>;
  /**
   * When true, all tools from this server are always included in the prompt
   * and never deferred behind tool search. Honored by the Claude provider.
   */
  alwaysLoad?: boolean;
}

/**
 * SSE-based MCP server (Server-Sent Events over HTTP).
 */
export interface McpSseServerConfig {
  type: "sse";
  url: string;
  headers?: Record<string, string>;
  /**
   * When true, all tools from this server are always included in the prompt
   * and never deferred behind tool search. Honored by the Claude provider.
   */
  alwaysLoad?: boolean;
}

/**
 * Canonical MCP server configuration.
 * Discriminated union by `type` field.
 * Each provider normalizes this to their expected format.
 */
export type McpServerConfig = McpStdioServerConfig | McpHttpServerConfig | McpSseServerConfig;

export interface AgentMode {
  id: string;
  label: string;
  description?: string;
  icon?: string;
  colorTier?: string;
  isUnattended?: boolean;
}

export type ProviderStatus = "ready" | "loading" | "error" | "unavailable";

export interface AgentModelDefinition {
  provider: AgentProvider;
  id: string;
  aliases?: string[];
  isSelectable?: boolean;
  label: string;
  description?: string;
  isDefault?: boolean;
  metadata?: AgentMetadata;
  contextWindowMaxTokens?: number;
  intelligenceScore?: number;
  /** USD per million tokens, when known. */
  pricing?: { input: number; output: number };
  thinkingOptions?: AgentSelectOption[];
  defaultThinkingOptionId?: string;
}

export interface AgentSelectOption {
  id: string;
  label: string;
  description?: string;
  isDefault?: boolean;
  metadata?: AgentMetadata;
}

export function normalizeAgentModelDefinition(model: AgentModelDefinition): AgentModelDefinition {
  const defaultThinkingOptionId =
    model.defaultThinkingOptionId ?? model.thinkingOptions?.find((option) => option.isDefault)?.id;
  if (!defaultThinkingOptionId || defaultThinkingOptionId === model.defaultThinkingOptionId) {
    return model;
  }
  return { ...model, defaultThinkingOptionId };
}

export function filterSelectableAgentModels(
  models: AgentModelDefinition[] | undefined,
): AgentModelDefinition[] {
  return models?.filter((model) => model.isSelectable !== false) ?? [];
}

export interface ProviderSnapshotEntry {
  provider: AgentProvider;
  status: ProviderStatus;
  enabled: boolean;
  source?: "builtin" | "custom";
  error?: string;
  models?: AgentModelDefinition[];
  modes?: AgentMode[];
  fetchedAt?: string;
  label?: string;
  description?: string;
  defaultModeId?: string | null;
}

export interface AgentCreateConfigParent {
  provider: AgentProvider;
  modeId: string | null;
  isUnattended: boolean;
}

export interface ResolveAgentCreateConfigInput {
  provider: AgentProvider;
  requestedMode: string | undefined;
  featureValues: Record<string, unknown> | undefined;
  parent: AgentCreateConfigParent | null;
  unattended: boolean;
  availableModes: AgentMode[] | undefined;
}

export interface ResolveAgentCreateConfigResult {
  modeId: string | undefined;
  featureValues: Record<string, unknown> | undefined;
}

export interface AgentCreateConfigUnattendedInput {
  modeId: string | null;
  config: AgentSessionConfig;
  features?: AgentFeature[];
  availableModes: AgentMode[];
}

export interface AgentFeatureToggle {
  type: "toggle";
  id: string;
  label: string;
  description?: string;
  tooltip?: string;
  icon?: string;
  value: boolean;
}

export interface AgentFeatureSelect {
  type: "select";
  id: string;
  label: string;
  description?: string;
  tooltip?: string;
  icon?: string;
  value: string | null;
  effectiveValue?: string | null;
  options: AgentSelectOption[];
}

export type AgentFeature = AgentFeatureToggle | AgentFeatureSelect;

export interface AgentCapabilityFlags {
  [capability: string]: boolean | undefined;
  supportsStreaming: boolean;
  supportsSessionPersistence: boolean;
  supportsProxyPolicy?: boolean;
  supportsSessionListing?: boolean;
  supportsBtw?: boolean;
  supportsDynamicModes: boolean;
  supportsMcpServers: boolean;
  supportsNativePaseoTools?: boolean;
  supportsReasoningStream: boolean;
  supportsToolInvocations: boolean;
  supportsRewindConversation?: boolean;
  supportsRewindFiles?: boolean;
  supportsRewindBoth?: boolean;
}

export interface AgentPersistenceHandle {
  provider: AgentProvider;
  sessionId: string;
  /** Provider specific handle (Codex thread id, Claude resume token, etc). */
  nativeHandle?: string;
  metadata?: AgentMetadata;
}

export type AgentPromptContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | AgentAttachment;

export type AgentPromptInput = string | AgentPromptContentBlock[];

export interface AgentRunOptions {
  outputSchema?: unknown;
  resumeFrom?: AgentPersistenceHandle;
  maxThinkingTokens?: number;
  clientMessageId?: string;
  /** Sending agent for an agent-to-agent prompt; absent for direct user/tool input. */
  sourceAgentId?: string;
  sourceKind?: "user" | "service" | "agent";
  /** Validated Desktop UI locale of this specific submission, not session preferences. */
  workflowLocale?: string;
  /** Trusted daemon Team orchestration; never part of public run input. */
  desktopTeamBrief?: string;
  desktopTeamAccountId?: number;
  desktopTeamTicket?: object;
  desktopTeamPredictionUser?: string;
}

export type AgentInterruptReason = "user" | "replacement" | "reload" | "rewind";

export interface AgentSteerOptions extends AgentRunOptions {
  /** Deny permissions that block this steer. An accepted steer must honor this contract. */
  clearPendingPermissions?: boolean;
}

export type SteerUnavailableReason = "unsupported" | "no_active_turn" | "turn_mismatch";

export type SteerResult =
  | {
      status: "accepted";
      /** The provider will emit the canonical user message when it consumes the steer. */
      userMessageEcho?: "provider";
    }
  | { status: "unavailable"; reason: SteerUnavailableReason };

export interface SteerActiveTurnOptions extends AgentSteerOptions {
  expectedTurnId: string;
  /** Called once on an identified live consumption, never for enqueue, history or withdrawal. */
  onConsumed?: () => void;
}

export const TOOL_CALL_ICON_NAMES = [
  "wrench",
  "square_terminal",
  "eye",
  "pencil",
  "search",
  "bot",
  "sparkles",
  "brain",
  "mic_vocal",
] as const;

export type ToolCallIconName = (typeof TOOL_CALL_ICON_NAMES)[number];

export type ToolCallDetail =
  | {
      type: "shell";
      command: string;
      cwd?: string;
      output?: string;
      exitCode?: number | null;
      execution?: ShellExecution;
    }
  | {
      type: "read";
      filePath: string;
      content?: string;
      offset?: number;
      limit?: number;
    }
  | {
      type: "edit";
      filePath: string;
      oldString?: string;
      newString?: string;
      unifiedDiff?: string;
      fileChanges?: ToolFileChange[];
    }
  | {
      type: "write";
      filePath: string;
      content?: string;
      fileChanges?: ToolFileChange[];
    }
  | {
      type: "search";
      query: string;
      toolName?: "search" | "grep" | "glob" | "web_search";
      content?: string;
      filePaths?: string[];
      webResults?: Array<{
        title: string;
        url: string;
      }>;
      annotations?: string[];
      numFiles?: number;
      numMatches?: number;
      durationMs?: number;
      durationSeconds?: number;
      truncated?: boolean;
      mode?: "content" | "files_with_matches" | "count";
    }
  | {
      type: "fetch";
      url: string;
      prompt?: string;
      result?: string;
      code?: number;
      codeText?: string;
      bytes?: number;
      durationMs?: number;
    }
  | {
      type: "worktree_setup";
      worktreePath: string;
      branchName: string;
      log: string;
      commands: Array<{
        index: number;
        command: string;
        cwd: string;
        log: string;
        status: "running" | "completed" | "failed";
        exitCode: number | null;
        durationMs?: number;
      }>;
      truncated?: boolean;
    }
  | {
      type: "sub_agent";
      subAgentType?: string;
      description?: string;
      childSessionId?: string;
      log: string;
      actions?: Array<{
        index: number;
        toolName: string;
        summary?: string;
      }>;
    }
  | {
      type: "plain_text";
      label?: string;
      text?: string;
      icon?: ToolCallIconName;
      preview?: {
        type: "image";
        source: string;
        mimeType?: string;
        alt?: string;
      };
    }
  | {
      type: "plan";
      text: string;
    }
  | {
      type: "unknown";
      input: unknown;
      output: unknown;
    };

interface ToolCallBase {
  [key: string]: unknown;
  type: "tool_call";
  callId: string;
  /** Monotonic revision of this tool's materialized timeline row, within its epoch. */
  revision?: number;
  name: string;
  detail: ToolCallDetail;
  metadata?: Record<string, unknown>;
}

type ToolCallRunningTimelineItem = ToolCallBase & {
  status: "running";
  error: null;
};

type ToolCallCompletedTimelineItem = ToolCallBase & {
  status: "completed";
  error: null;
};

type ToolCallFailedTimelineItem = ToolCallBase & {
  status: "failed";
  error: unknown;
};

type ToolCallCanceledTimelineItem = ToolCallBase & {
  status: "canceled";
  error: null;
};

export type ToolCallTimelineItem =
  | ToolCallRunningTimelineItem
  | ToolCallCompletedTimelineItem
  | ToolCallFailedTimelineItem
  | ToolCallCanceledTimelineItem;

export interface CompactionTimelineItem {
  [key: string]: unknown;
  type: "compaction";
  status: "loading" | "completed";
  trigger?: "auto" | "manual";
  preTokens?: number;
}
export type AssistantMessagePresentation = "plan";

export type AgentTimelineItem =
  | {
      type: "user_message";
      text: string;
      messageId?: string;
      clientMessageId?: string;
      rewindStatus?: AgentUserMessageRewindStatus;
      sourceAgentId?: string;
      sourceKind?: "user" | "service" | "agent";
      /** Original work start retained when a steer continues through a replacement turn. */
      workingStartedAt?: string;
      images?: Array<{ data: string; mimeType: string }>;
      attachments?: AgentAttachment[];
    }
  | {
      type: "assistant_message";
      text: string;
      messageId?: string;
      presentation?: AssistantMessagePresentation;
      /** Original native custom record metadata; never interpreted as foreground-turn authority. */
      customMessage?: { customType: string; details?: unknown };
      nativeUsage?: AgentUsage;
    }
  | { type: "reasoning"; text: string }
  | ToolCallTimelineItem
  | { type: "todo"; items: AgentTaskItem[] }
  | { type: "error"; message: string }
  | {
      type: "system_notice";
      notice: "fast_mode_enabled" | "fast_mode_disabled" | "ultrafast_mode_enabled";
    }
  | { type: "system_notice"; notice: "model_changed"; modelId: string }
  | { type: "system_notice"; notice: "thinking_changed"; thinkingOptionId: string }
  | { type: "extension_notification"; message: string; level: "info" | "warning" | "error" }
  | CompactionTimelineItem;

export type AgentStreamEvent =
  | { type: "thread_started"; sessionId: string; provider: AgentProvider }
  | {
      type: "session_title_changed";
      provider: AgentProvider;
      sessionId: string;
      title: string;
      source?: "auto" | "user";
    }
  | { type: "turn_started"; provider: AgentProvider; turnId?: string }
  | { type: "working_intent"; provider: AgentProvider; turnId: string; intent: string }
  | {
      type: "turn_completed";
      provider: AgentProvider;
      usage?: AgentUsage;
      turnId?: string;
      composerPrediction?: true;
    }
  | { type: "usage_updated"; provider: AgentProvider; usage: AgentUsage; turnId?: string }
  | { type: "features_changed"; provider: AgentProvider }
  | {
      type: "mode_changed";
      provider: AgentProvider;
      currentModeId: string | null;
      availableModes: AgentMode[];
    }
  | { type: "model_changed"; provider: AgentProvider; runtimeInfo: AgentRuntimeInfo }
  | {
      type: "thinking_option_changed";
      provider: AgentProvider;
      thinkingOptionId: string | null;
    }
  | {
      type: "turn_failed";
      provider: AgentProvider;
      error: string;
      code?: string;
      diagnostic?: string;
      turnId?: string;
    }
  | { type: "turn_canceled"; provider: AgentProvider; reason: string; turnId?: string }
  | { type: "btw"; provider: AgentProvider; event: AgentBtwEvent }
  | {
      type: "timeline";
      item: AgentTimelineItem;
      provider: AgentProvider;
      turnId?: string;
      timestamp?: string;
    }
  | {
      type: "permission_requested";
      provider: AgentProvider;
      request: AgentPermissionRequest;
      turnId?: string;
    }
  | {
      type: "permission_resolved";
      provider: AgentProvider;
      requestId: string;
      resolution: AgentPermissionResponse;
      turnId?: string;
    }
  | {
      type: "attention_required";
      provider: AgentProvider;
      reason: "finished" | "error" | "permission";
      timestamp: string;
    }
  | {
      type: "provider_subagent";
      provider: AgentProvider;
      event: import("./provider-subagents/store.js").ProviderSubagentInputEvent;
    };

export function getAgentStreamEventTurnId(event: AgentStreamEvent): string | undefined {
  return "turnId" in event ? event.turnId : undefined;
}

export type AgentPermissionRequestKind = "tool" | "plan" | "question" | "mode" | "other";

export type AgentPermissionUpdate = AgentMetadata;

export interface AgentPermissionAction {
  id: string;
  label: string;
  behavior: "allow" | "deny";
  variant?: "primary" | "secondary" | "danger";
  intent?: "implement" | "implement_resume" | "dismiss";
}

export interface AgentPermissionRequest {
  id: string;
  provider: AgentProvider;
  name: string;
  kind: AgentPermissionRequestKind;
  title?: string;
  description?: string;
  input?: AgentMetadata;
  detail?: ToolCallDetail;
  suggestions?: AgentPermissionUpdate[];
  actions?: AgentPermissionAction[];
  metadata?: AgentMetadata;
}

export type AgentPermissionResponse =
  | {
      behavior: "allow";
      selectedActionId?: string;
      updatedInput?: AgentMetadata;
      updatedPermissions?: AgentPermissionUpdate[];
    }
  | {
      behavior: "deny";
      selectedActionId?: string;
      message?: string;
      interrupt?: boolean;
    };

export interface AgentRunResult {
  sessionId: string;
  finalText: string;
  usage?: AgentUsage;
  timeline: AgentTimelineItem[];
  canceled?: boolean;
}

export interface AgentRuntimeInfo {
  provider: AgentProvider;
  sessionId: string | null;
  model?: string | null;
  thinkingOptionId?: string | null;
  modeId?: string | null;
  extra?: AgentMetadata;
}

export type AgentSlashCommandKind = "command" | "skill";

/**
 * Represents a slash command available in an agent session.
 * Commands are executed by sending them as prompts with / prefix.
 */
export interface AgentSlashCommand {
  name: string;
  description: string;
  argumentHint: string;
  kind?: AgentSlashCommandKind;
}

export interface ListImportableSessionsOptions {
  /** Null lists all sessions; omitted uses the provider's recent-session default. */
  limit?: number | null;
  /**
   * Optional cwd hint. Providers that can cheaply pre-filter importable
   * sessions by working directory should do so before doing expensive work.
   */
  cwd?: string;
}

export interface ImportableProviderSession {
  providerHandleId: string;
  cwd: string;
  title: string | null;
  firstPromptPreview: string | null;
  lastPromptPreview: string | null;
  lastActivityAt: Date;
}

export interface ImportProviderSessionInput {
  providerHandleId: string;
  cwd: string;
}

export interface ImportProviderSessionContext {
  config: AgentSessionConfig;
  storedConfig: AgentSessionConfig;
  launchContext?: AgentLaunchContext;
}

export interface ImportedTimelineEntry {
  item: AgentTimelineItem;
  timestamp?: string;
}

export interface ImportedProviderSession {
  session: AgentSession;
  config: AgentSessionConfig;
  persistence: AgentPersistenceHandle;
  timeline: ImportedTimelineEntry[];
  providerSubagentEvents?: Extract<AgentStreamEvent, { type: "provider_subagent" }>[];
}

export interface AgentSessionConfig {
  provider: AgentProvider;
  cwd: string;
  sandbox?: AgentSandbox;
  /**
   * Provider-agnostic system/developer instruction string.
   * Mapped by each provider to its native instruction field.
   */
  systemPrompt?: string;
  /**
   * Daemon-level instructions appended at runtime. This is deliberately not
   * persisted into agent config so daemon setting changes apply cleanly.
   */
  daemonAppendSystemPrompt?: string;
  modeId?: string;
  model?: string;
  thinkingOptionId?: string;
  featureValues?: Record<string, unknown>;
  title?: string | null;
  providerOptions?: ProviderOptions;
  toolPolicy?: ToolPolicy;
  mcpServers?: Record<string, McpServerConfig>;
  proxyPolicy?: ProxyPolicy;
  /**
   * Internal agents are hidden from listings and don't trigger notifications.
   * They are used for ephemeral system tasks like commit/PR generation.
   */
  internal?: boolean;
}

export interface AgentLaunchContext {
  agentId?: string;
  env?: Record<string, string>;
  /** Private native image preferences; refreshed per turn and never persisted with the session. */
  getImageGenerationConfig?: () => ImageGenerationRuntimeConfig | null;
  /**
   * Runtime-only internal Paseo tools. This must never be persisted into
   * AgentSessionConfig; providers may adapt it to their native tool surface.
   */
  paseoTools?: PaseoToolCatalog;
  /** Scoped Desktop tools for a local ACP session; recomputed on each ACP connection. */
  getAntigravityHostTools?: (workflow: "standard" | "team") => Promise<PaseoToolCatalog[]>;
  /** This session's options are private and must not update the shared provider catalog. */
  suppressProviderCatalogUpdates?: boolean;
  /** Runtime-only Team tool and role configuration from the Desktop daemon. */
  desktopTeam?: {
    available: boolean;
    worker?: { readOnly: boolean };
    accountId?: number;
    tools: PaseoToolCatalog;
  };
}

export interface AgentCreateSessionOptions {
  /**
   * Whether the provider should leave a durable native session behind.
   * Defaults to true. Providers that cannot honor false should no-op.
   */
  persistSession?: boolean;
}

/** Runtime-only intent for a persisted-session resume. Never persist this option. */
export interface AgentResumeSessionOptions {
  /** Defaults to interactive. History loading may be read-only for archived native sessions. */
  purpose?: "interactive" | "history";
}

/**
 * Returned by respondToPermission when the permission resolution requires
 * a follow-up turn (e.g. Codex plan approval → implementation).
 */
export interface AgentPermissionResult {
  followUpPrompt?: AgentPromptInput;
}

export interface AgentBtwAskOptions {
  modelId?: string;
  thinkingOptionId?: string;
}

export interface AgentBtwControls {
  ask(question: string, recordId?: string, options?: AgentBtwAskOptions): Promise<AgentBtwRecord>;
  cancel(recordId?: string): Promise<boolean>;
  history(): Promise<AgentBtwRecord[]>;
}

export type ComposerPredictionGenerator = (input: {
  user: string;
  assistant: string;
  signal: AbortSignal;
}) => Promise<string | null>;

export interface AgentSession {
  readonly provider: AgentProvider;
  readonly id: string | null;
  readonly capabilities: AgentCapabilityFlags;
  readonly features?: AgentFeature[];
  readonly btw?: AgentBtwControls;
  /** Side-question work retains the runtime without occupying a foreground turn. */
  hasPendingBtw?(): boolean;
  /** Apply the editor's turn filter before starting any model work. */
  predictNextMessage?(
    options?: AgentComposerPredictionOptions,
    generate?: ComposerPredictionGenerator,
  ): Promise<AgentComposerPrediction | null>;
  run(prompt: AgentPromptInput, options?: AgentRunOptions): Promise<AgentRunResult>;
  startTurn(prompt: AgentPromptInput, options?: AgentRunOptions): Promise<{ turnId: string }>;
  steerActiveTurn?(prompt: AgentPromptInput, options: SteerActiveTurnOptions): Promise<SteerResult>;
  subscribe(callback: (event: AgentStreamEvent) => void): () => void;
  streamHistory(): AsyncGenerator<AgentStreamEvent>;
  /** Restores native children without replaying an already durable parent timeline. */
  streamSubagentHistory?(): AsyncGenerator<AgentStreamEvent>;
  getRuntimeInfo(): Promise<AgentRuntimeInfo>;
  getAvailableModes(): Promise<AgentMode[]>;
  getCurrentMode(): Promise<string | null>;
  setMode(modeId: string): Promise<void | AgentProviderNotice>;
  /** Rename the native session explicitly, when supported by the provider. */
  setTitle?(title: string): Promise<void>;
  getPendingPermissions(): AgentPermissionRequest[];
  respondToPermission(
    requestId: string,
    response: AgentPermissionResponse,
  ): Promise<AgentPermissionResult | void>;
  describePersistence(): AgentPersistenceHandle | null;
  /**
   * Resolve once every foreground turn that predates this call can no longer run or become active.
   * Calling while already idle is a successful no-op. Reject only when foreground ownership is
   * still uncertain.
   */
  interrupt(reason?: AgentInterruptReason): Promise<void>;
  /** Stop exactly one provider-owned subagent; false means it already completed. */
  cancelProviderSubagent?(subagentId: string): Promise<boolean>;
  /** Release live runtime resources without archiving or deleting the durable native session. */
  close(): Promise<void>;
  /** Fence this runtime and confirm process exit and host-tool settlement before resolving. */
  terminate?(): Promise<void>;
  listCommands?(): Promise<AgentSlashCommand[]>;
  listBackgroundProcesses?(): Promise<BackgroundProcess[]>;
  getBackgroundProcessOutput?(processId: string, cursor?: number): Promise<BackgroundProcessOutput>;
  stopBackgroundProcess?(processId: string): Promise<boolean>;
  stopAllBackgroundProcesses?(): Promise<number>;
  getRuntimeResources?(): Promise<RuntimeResource[]>;
  getPromptContext?(): Promise<AgentPromptContext>;
  releaseRuntimeResource?(resourceId: string): Promise<void>;
  hasBackgroundOwnershipTransition?(): boolean;
  beginRuntimeUnload?(): () => void;
  setModel?(modelId: string | null): Promise<void>;
  setProxyPolicy?(policy: ProxyPolicy | undefined): Promise<void>;
  setThinkingOption?(thinkingOptionId: string | null): Promise<void | AgentProviderNotice>;
  setFeature?(featureId: string, value: unknown): Promise<void>;
  verifyTeamWorkerSpeed?(modelId: string, expected: "off" | "on" | "ultrafast"): Promise<void>;
  setGoalObjective?(objective: string, limits?: AgentGoalLimits): Promise<void>;
  controlGoal?(action: AgentGoalAction): Promise<AgentGoalSnapshot | null>;
  /** Non-destructively resolve a submitted prompt's authoritative native message ID. */
  resolveUserMessageId?(input: { clientMessageId: string; text: string }): Promise<string | null>;
  revertConversation?(input: { messageId: string }): Promise<void>;
  revertFiles?(input: { messageId: string }): Promise<void>;
  revertBoth?(input: { messageId: string }): Promise<void>;
  /**
   * Out-of-band prompt handler. When non-null, the manager runs the returned
   * handler instead of allocating a turn. The handler emits stream events
   * directly via the provided `emit` callback, which routes through the
   * manager's persistence + broadcast pipeline. The active foreground turn
   * (if any) is left untouched, so this is how mid-turn side-effect commands
   * (e.g. /compact) reach the provider without canceling the running turn.
   */
  tryHandleOutOfBand?(
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): {
    run(ctx: { emit: (event: AgentStreamEvent) => void }): Promise<void>;
  } | null;
}

export type FetchCatalogOptions =
  | {
      scope: "global";
      force: boolean;
    }
  | {
      scope: "workspace";
      cwd: string;
      force: boolean;
    };

export interface ProviderRefreshContext {
  readonly signal: AbortSignal;
  /** Track an upstream operation so timeout errors identify the work still pending. */
  runActivity<T>(name: string, operation: () => Promise<T>): Promise<T>;
}

export interface ProviderCatalog {
  models: AgentModelDefinition[];
  modes: AgentMode[];
  defaultModeId?: string | null;
}

export interface ResolveAgentDefaultModeInput {
  config: AgentSessionConfig;
  env?: Record<string, string>;
  signal?: AbortSignal;
}
export interface OmpProviderManagement {
  configPath: string;
  configYaml: string;
  providerModels: Array<{
    id: string;
    modelCount: number;
    source?: "built-in" | "custom";
    models?: Array<{
      id: string;
      name: string;
      contextWindow?: number;
      contextWindowOverride?: number;
    }>;
  }>;
  runtimeError?: string;
  supportsCodexRefreshTokenImport?: boolean;
  supportsCodexAccountPriority?: boolean;
  loginProviders: Array<{
    id: string;
    name: string;
    available: boolean;
    supportsBrowserLogin?: boolean;
    authenticated: boolean;
    supportsApiKey?: boolean;
    accounts?: Array<{
      credentialId: number;
      accountNumber?: number;
      identityKey?: string;
      priority?: number;
      quota?: OmpProviderAccountQuota;
    }>;
  }>;
}
export interface OmpProviderLoginStart {
  flowId: string;
  providerId: string;
  url: string;
  launchUrl?: string;
  instructions?: string;
  proxyUrl?: string;
  strictProxy?: boolean;
}

export class OmpProviderLoginInputRequiredError extends Error {
  constructor() {
    super("Paste the OAuth code or redirect URL to complete login");
    this.name = "OmpProviderLoginInputRequiredError";
  }
}

export interface AgentClient {
  readonly provider: AgentProvider;
  readonly capabilities: AgentCapabilityFlags;
  setDefaultProxyPolicy?(policy: ProxyPolicy): Promise<void>;
  /** Read persisted native history through the selected provider without activating a session. */
  readHistoryPage?(
    input: Omit<OmpHistoryPageInput, "runtimeSettings" | "runtimeSession">,
  ): Promise<AgentTimelineFetchResult>;
  streamPersistedSubagentHistory?(
    input: Omit<OmpHistoryInput, "runtimeSettings" | "runtimeSession">,
  ): AsyncGenerator<AgentStreamEvent>;
  createSession(
    config: AgentSessionConfig,
    launchContext?: AgentLaunchContext,
    options?: AgentCreateSessionOptions,
  ): Promise<AgentSession>;
  resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    launchContext?: AgentLaunchContext,
    options?: AgentResumeSessionOptions,
  ): Promise<AgentSession>;
  /**
   * Discover models and modes together. Implementations may use one upstream
   * process, separate upstream calls, static modes, or private helpers; callers
   * outside the provider do not get separate runtime model/mode probes.
   * The registry is responsible for merging configured model overrides.
   * ProviderSnapshotManager supplies a shared context. Providers must pass its
   * signal downstream and finish resource cleanup before rejecting on abort.
   */
  fetchCatalog(
    options: FetchCatalogOptions,
    context?: ProviderRefreshContext,
  ): Promise<ProviderCatalog>;
  /** Optional push subscription when a live session observes fresher catalog models. */
  onCatalogUpdated?(listener: (catalog: ProviderCatalog) => void): () => void;
  /** Apply provider-owned defaults to a model supplied through provider configuration. */
  resolveConfiguredModel?(model: AgentModelDefinition): AgentModelDefinition;
  resolveDefaultModeId?(input: ResolveAgentDefaultModeInput): Promise<string | undefined>;
  resolveCreateConfig?(input: ResolveAgentCreateConfigInput): ResolveAgentCreateConfigResult;
  isCreateConfigUnattended?(input: AgentCreateConfigUnattendedInput): boolean;
  listCommands?(config: AgentSessionConfig): Promise<AgentSlashCommand[]>;
  listBaseFeatures?(config: AgentSessionConfig): Promise<AgentFeature[]> | AgentFeature[];
  listFeatures?(config: AgentSessionConfig): Promise<AgentFeature[]>;
  listImportableSessions?(
    options?: ListImportableSessionsOptions,
  ): Promise<ImportableProviderSession[]>;
  /** Read durable background processes without creating a provider session. */
  listPersistedBackgroundProcesses?(
    handle: AgentPersistenceHandle,
    cwd: string,
  ): Promise<BackgroundProcess[]>;
  importSession?(
    input: ImportProviderSessionInput,
    context: ImportProviderSessionContext,
  ): Promise<ImportedProviderSession>;
  /**
   * Check if this provider is available (CLI binary is installed).
   * Returns true if available, false otherwise.
   */
  isAvailable(signal?: AbortSignal): Promise<boolean>;
  getDiagnostic?(): Promise<{ diagnostic: string }>;
  getOmpProviderManagement?(): Promise<OmpProviderManagement>;
  openLocalModelGateway?(options?: OmpLocalModelGatewayOptions): Promise<OmpLocalModelGateway>;
  getOmpStats?(range: OmpStatsRange): Promise<OmpStatsResult>;
  consumeOmpCodexResetCredit?(
    credentialId: number,
    creditId: string,
    redeemRequestId: string,
  ): Promise<OmpCodexResetCreditConsumeResult>;
  consumeOmpClaudeLimitReset?(
    credentialId: number,
    grantId: string,
    redeemRequestId: string,
  ): Promise<OmpClaudeLimitResetConsumeResult>;
  saveOmpProviderConfig?(configYaml: string): Promise<OmpProviderManagement>;
  getOmpSubagentSettings?(): Promise<OmpSubagentSettings>;
  updateOmpSubagentModel?(
    agentName: string,
    model: string | null,
    options?: { fastMode?: boolean | "ultrafast" | null },
  ): Promise<OmpSubagentSettings>;
  updateOmpSubagentSettingsEnabled?(enabled: boolean): Promise<OmpSubagentSettings>;
  getOmpCodexResetSettings?(): Promise<OmpCodexResetSettings>;
  updateOmpCodexResetSettings?(enabled: boolean): Promise<OmpCodexResetSettings>;
  getOmpMemorySettings?(): Promise<OmpMemorySettings>;
  updateOmpMemorySettings?(
    expectedRevision: string,
    patch: OmpMemorySettingsPatch,
  ): Promise<OmpMemorySettings>;
  updateOmpModelContextWindowOverrides?(
    providerId: string,
    overrides: Record<string, number | null>,
  ): Promise<OmpProviderManagement>;
  addOmpProvider?(input: OmpCustomProviderInput): Promise<OmpProviderManagement>;
  removeOmpProvider?(providerId: string): Promise<OmpProviderManagement>;
  getOmpInstallationStatus?(options?: {
    checkForUpdates?: boolean;
  }): Promise<OmpInstallationStatus>;
  installOmp?(options?: { defer?: boolean }): Promise<OmpInstallationStatus>;
  cancelOmpInstall?(): Promise<OmpInstallationStatus>;
  setOmpProviderApiKey?(providerId: string, apiKey: string): Promise<OmpProviderManagement>;
  importOmpCodexRefreshToken?(refreshToken: string): Promise<OmpProviderManagement>;
  setOmpCodexAccountPriority?(
    credentialId: number,
    priority: number | null,
  ): Promise<OmpProviderManagement>;
  startOmpProviderLogin?(
    providerId: string,
    onCompleted?: (flowId: string) => Promise<void>,
  ): Promise<OmpProviderLoginStart>;
  finishOmpProviderLogin?(flowId: string, input?: string): Promise<OmpProviderManagement>;
  cancelOmpProviderLogin?(flowId: string): Promise<boolean>;
  logoutOmpProvider?(providerId: string, credentialId?: number): Promise<OmpProviderManagement>;
  reorderOmpProviderAccounts?(
    providerId: string,
    credentialIds: readonly number[],
  ): Promise<OmpProviderManagement>;
  /**
   * Archive a durable native session (best-effort). Runtime release belongs to AgentSession.close().
   * Called when Paseo archives an agent so the provider's own UI reflects the same state.
   */
  archiveNativeSession?(handle: AgentPersistenceHandle): Promise<void>;
  /**
   * Unarchive a durable native session in the provider.
   * Called before Paseo clears its archived flag so provider resume can succeed.
   */
  unarchiveNativeSession?(handle: AgentPersistenceHandle): Promise<void>;
  /**
   * Release any provider-owned resources held by this client (background
   * processes, sockets, cached subprocesses, etc.). Called when the daemon
   * shuts down. Must be idempotent.
   */
  shutdown?(): Promise<void>;
}
