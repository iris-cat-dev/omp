import type {
  BackgroundProcess,
  BackgroundProcessOutput,
} from "@omp-desktop/protocol/background-processes";
import type { RuntimeResource } from "@omp-desktop/protocol/runtime-resources";
import type { AgentPromptContext } from "@omp-desktop/protocol/prompt-context";
import type { AgentGoalLimits, AgentSandbox } from "@omp-desktop/protocol/messages";
import type { AgentBtwRecord } from "@omp-desktop/protocol/agent-btw";
import type {
  OmpAbortAndRestoreQueueResult,
  OmpApprovalMode,
  OmpAgentMessage,
  OmpExtensionUiResponse,
  OmpFastModeResult,
  OmpFastModeSelection,
  OmpGoalResult,
  OmpModel,
  OmpLoginProvider,
  OmpPlanState,
  OmpPromptAck,
  OmpRpcHostToolDefinition,
  OmpRpcHostToolResult,
  OmpRpcHostToolUpdate,
  OmpRpcSlashCommand,
  OmpRuntimeEvent,
  OmpSessionState,
  OmpSessionStats,
  OmpSubagentSubscriptionLevel,
  OmpThinkingLevel,
} from "./rpc-types.js";
import type {
  OmpSubagentSnapshot,
  OmpSubagentMessagesSelector,
  OmpSubagentMessagesResult,
} from "./subagent-rpc.js";
import type { ProviderRuntimeSettings } from "../../provider-launch-config.js";
import type { OmpImageSettingsGetter } from "./image-settings.js";
import type { ProxyPolicy } from "@omp-desktop/protocol/provider-config";
import type { PluginAgentPromptSelection } from "@omp-desktop/plugin/server";
import type {
  OmpProviderApiKeyOperation,
  OmpProviderApiKeyResult,
} from "./provider-api-key-extension.js";

export interface OmpRuntimeLaunch {
  cwd: string;
  argv: string[];
  env?: Record<string, string>;
  proxyPolicy?: ProxyPolicy;
  protocolMode?: "rpc" | "rpc-ui";
  model?: string;
  thinkingOptionId?: string;
  modeId?: string;
  session?: string;
  noSession?: boolean;
  autoTitle?: boolean;
  systemPrompt?: string;
  extraArgs?: string[];
}

export interface OmpRuntimeRetirement {
  close(): Promise<void>;
}

export interface OmpStartSessionInput {
  cwd: string;
  sandbox?: AgentSandbox;
  signal?: AbortSignal;
  onActivity?: (stage: "prepareMs" | "startMs", elapsedMs: number) => void;
  /** Transfers retirement ownership before readiness/protocol negotiation can fail. */
  onRetirementCreated?: (retirement: OmpRuntimeRetirement) => void;
  getImageGenerationConfig?: OmpImageSettingsGetter;
  proxyPolicy?: ProxyPolicy;
  localModelGateway?: boolean;
  env?: Record<string, string>;
  protocolMode?: "rpc" | "rpc-ui";
  /** Enable native side-question RPC for conversation sessions, not provider probes. */
  enableBtw?: boolean;
  /** Only user-facing Desktop conversations may opt into automatic Goal turns. */
  enableGoalContinuation?: boolean;
  /** Enable the private credential IPC only on an SDK management session. */
  providerApiKeyManagement?: true;
  /** Private Desktop worker launch. Never translate this into CLI arguments. */
  desktopTeamWorker?: { readOnly: boolean };
  /** Managed Workers do not load extensions. Only explicit speed assignments need this bridge. */
  enableTeamWorkerSpeed?: boolean;
  desktopTeamAccountId?: number;
  model?: string;
  thinkingOptionId?: string;
  modeId?: string;
  session?: string;
  noSession?: boolean;
  autoTitle?: boolean;
  systemPrompt?: string;
  extraArgs?: string[];
}

export interface OmpServiceTierCapabilities {
  fastMode: boolean;
  ultrafast: boolean;
}

export interface OmpUserMessageOptions {
  clientMessageId?: string;
  subagentTitleLocale?: string;
}

export interface OmpBranchMessage {
  entryId: string;
  text: string;
  clientMessageId?: string;
}

export interface OmpPlanControl {
  getState(): Promise<OmpPlanState>;
  setMode(enabled: boolean): Promise<OmpPlanState>;
  resolve(reviewId: string, choice: "approve" | "refine"): Promise<OmpPlanState>;
}

export interface OmpBtwAskOptions {
  provider?: string;
  modelId?: string;
  thinkingLevel?: OmpThinkingLevel;
}

export interface OmpBtwControls {
  ask(question: string, recordId?: string, options?: OmpBtwAskOptions): Promise<AgentBtwRecord>;
  cancel(recordId?: string): Promise<boolean>;
  history(): Promise<AgentBtwRecord[]>;
}

export interface OmpRuntimeSession {
  onEvent(callback: (event: OmpRuntimeEvent) => void): () => void;
  plan?: OmpPlanControl;
  readonly btw?: OmpBtwControls;
  predictNextMessage?(): Promise<string | null>;
  controlGoal(
    op: "get" | "create" | "resume" | "pause" | "drop",
    objective?: string,
    limits?: AgentGoalLimits,
    deferContinuation?: boolean,
  ): Promise<OmpGoalResult>;
  prompt(
    message: string,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
    options?: OmpUserMessageOptions,
  ): Promise<OmpPromptAck>;
  compact(customInstructions?: string): Promise<void>;
  setAutoCompaction(enabled: boolean): Promise<void>;
  abort(): Promise<void>;
  /** Withdraw queued input, stop owned execution, and wait for settlement without closing the session. */
  abortAndRestoreQueue(): Promise<OmpAbortAndRestoreQueueResult>;
  cancelSubagent?(subagentId: string): Promise<boolean>;
  getState(): Promise<OmpSessionState>;
  /** Native explicit rename; the host records its source as user. */
  setSessionName(name: string): Promise<void>;
  setApprovalMode(mode: OmpApprovalMode): Promise<OmpApprovalMode>;
  listBackgroundJobs?(): Promise<BackgroundProcess[]>;
  getBackgroundJobOutput?(processId: string, cursor?: number): Promise<BackgroundProcessOutput>;
  stopBackgroundJob?(processId: string): Promise<boolean>;
  stopAllBackgroundJobs?(): Promise<number>;
  getRuntimeResources?(): Promise<RuntimeResource[]>;
  getPromptContext?(): Promise<AgentPromptContext>;
  releaseRuntimeResource?(resourceId: string): Promise<void>;
  setFastMode(enabled: boolean): Promise<OmpFastModeResult>;
  setProxyPolicy(policy: ProxyPolicy): Promise<void>;
  setFastModeTier(
    value: OmpFastModeSelection,
    model: { provider: string; id: string },
  ): Promise<OmpFastModeResult>;
  getMessages(): Promise<OmpAgentMessage[]>;
  appendSessionAnnotation(customType: string, data: unknown): Promise<string>;
  getSubagents(): Promise<OmpSubagentSnapshot[]>;
  getSubagentMessages(selector: OmpSubagentMessagesSelector): Promise<OmpSubagentMessagesResult>;
  getAvailableModels(timeoutMs?: number | null, refresh?: boolean): Promise<OmpModel[]>;
  /** Native control availability, independent of the catalog session's selected model. */
  getServiceTierCapabilities?(): Promise<OmpServiceTierCapabilities>;
  getLocalModelGatewayPort?(): Promise<number>;
  getLoginProviders(): Promise<OmpLoginProvider[]>;
  manageProviderApiKeys?(command: OmpProviderApiKeyOperation): Promise<OmpProviderApiKeyResult>;
  login(providerId: string): Promise<void>;
  setModel(provider: string, modelId: string): Promise<OmpModel>;
  setThinkingLevel(level: OmpThinkingLevel): Promise<void>;
  getSessionStats(): Promise<OmpSessionStats>;
  getCommands(): Promise<OmpRpcSlashCommand[]>;
  setSubagentSubscription(level: OmpSubagentSubscriptionLevel): Promise<void>;
  setHostTools(tools: OmpRpcHostToolDefinition[]): Promise<string[]>;
  setActiveTools?(
    tools: readonly string[] | null,
    desktopTeamRole?: "lead" | "worker",
  ): Promise<string[]>;
  setDesktopTeamAccount?(credentialId: number | null): Promise<void>;
  sendHostToolResult(result: OmpRpcHostToolResult): void;
  sendHostToolUpdate(update: OmpRpcHostToolUpdate): void;
  sendPluginPromptResult?(
    id: string,
    contributions: PluginAgentPromptSelection[],
    error?: string,
  ): void;
  branch(entryId: string): Promise<{ text: string }>;
  getBranchMessages(): Promise<OmpBranchMessage[]>;
  activeBranchEntryId?: string;
  steer(
    message: string,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
    options?: OmpUserMessageOptions,
  ): Promise<void>;
  followUp(
    message: string,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
    options?: OmpUserMessageOptions,
  ): void;
  handoff(customInstructions?: string): Promise<void>;
  respondToExtensionUiRequest(id: string, response: OmpExtensionUiResponse): void;
  cancelExtensionUiRequest(id: string): void;
  close(): Promise<void>;
}

export interface OmpRuntime {
  readonly supportsBtw?: boolean;
  /** True only when the backend can provide the Desktop Team execution controls. */
  readonly supportsDesktopTeamWorkflow?: boolean;
  readonly supportsDesktopTeamAccountSelection?: boolean;
  startSession(input: OmpStartSessionInput): Promise<OmpRuntimeSession>;
}

export function resolveOmpRuntimeCommand(
  command: readonly [string, ...string[]],
  runtimeSettings?: ProviderRuntimeSettings,
): [string, ...string[]] {
  const configured = runtimeSettings?.command;
  if (configured?.mode === "replace") return [configured.argv[0]!, ...configured.argv.slice(1)];
  return configured?.mode === "append" ? [...command, ...(configured.args ?? [])] : [...command];
}

export function buildOmpLaunch(input: {
  command: [string, ...string[]];
  runtimeSettings?: ProviderRuntimeSettings;
  session: OmpStartSessionInput;
}): OmpRuntimeLaunch {
  const argv = resolveOmpRuntimeCommand(input.command, input.runtimeSettings);

  const protocolMode = input.session.protocolMode ?? "rpc";
  const systemPrompt = input.session.systemPrompt?.trim();
  appendOmpLaunchArgs(argv, input.session, protocolMode, systemPrompt);

  return {
    cwd: input.session.cwd,
    argv,
    env:
      input.runtimeSettings?.env || input.session.env
        ? {
            ...input.runtimeSettings?.env,
            ...input.session.env,
          }
        : undefined,
    proxyPolicy: input.session.proxyPolicy,
    model: input.session.model,
    thinkingOptionId: input.session.thinkingOptionId,
    protocolMode,
    modeId: input.session.modeId,
    session: input.session.session,
    noSession: input.session.noSession,
    autoTitle: input.session.autoTitle,
    systemPrompt,
    extraArgs: input.session.extraArgs,
  };
}

function appendOmpLaunchArgs(
  argv: string[],
  session: OmpStartSessionInput,
  protocolMode: "rpc" | "rpc-ui",
  systemPrompt: string | undefined,
): void {
  if (!hasModeFlag(argv)) {
    argv.push("--mode", protocolMode);
  }
  if (session.extraArgs?.length) {
    argv.push(...session.extraArgs);
  }
  if (session.model) {
    argv.push("--model", session.model);
  }
  if (session.thinkingOptionId) {
    argv.push("--thinking", session.thinkingOptionId);
  }
  if (session.noSession) {
    argv.push("--no-session");
  } else if (session.session) {
    argv.push("--session", session.session);
  }
  if (systemPrompt) {
    argv.push("--append-system-prompt", systemPrompt);
  }
}

function hasModeFlag(argv: string[]): boolean {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--mode") {
      return true;
    }
    if (argv[i]?.startsWith("--mode=")) {
      return true;
    }
  }
  return false;
}
