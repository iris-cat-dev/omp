import { z } from "zod";
import { AgentBtwRecordSchema } from "@omp-desktop/protocol/agent-btw";
import { AgentGoalLimitsSchema, AgentGoalSnapshotSchema } from "@omp-desktop/protocol/messages";
import { ProxyPolicySchema } from "@omp-desktop/protocol/provider-config";
export const OmpSessionAnnotationResultSchema = z.object({ entryId: z.string().min(1) });
export const OmpBtwResultSchema = z.object({ record: AgentBtwRecordSchema });
export const OmpBtwCancelResultSchema = z.object({ cancelled: z.boolean() });
export const OmpBtwHistoryResultSchema = z.object({ records: z.array(AgentBtwRecordSchema) });

export const OmpThinkingLevelSchema = z.enum([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "persistent",
]);

export const OmpApprovalModeSchema = z.enum(["always-ask", "always-ask-cached", "write", "yolo"]);

export const OmpImageContentSchema = z
  .object({ type: z.literal("image"), data: z.string(), mimeType: z.string() })
  .passthrough();
export const OmpTextContentSchema = z
  .object({ type: z.literal("text"), text: z.string() })
  .passthrough();
export const OmpThinkingContentSchema = z
  .object({ type: z.literal("thinking"), thinking: z.string() })
  .passthrough();
export const OmpToolCallContentSchema = z
  .object({
    type: z.literal("toolCall"),
    id: z.string(),
    name: z.string(),
    arguments: z.unknown(),
    intent: z.string().optional(),
  })
  .passthrough();

export const OmpAssistantContentSchema = z.discriminatedUnion("type", [
  OmpTextContentSchema,
  OmpThinkingContentSchema,
  OmpToolCallContentSchema,
  OmpImageContentSchema,
]);

const OmpUserMessageSchema = z
  .object({
    role: z.literal("user"),
    timestamp: z.number().optional(),
    clientMessageId: z.string().optional(),
    content: z.union([z.string(), z.array(z.union([OmpTextContentSchema, OmpImageContentSchema]))]),
  })
  .passthrough();
const OmpDeveloperMessageSchema = z
  .object({
    role: z.literal("developer"),
    timestamp: z.number().optional(),
    content: z.union([z.string(), z.array(z.union([OmpTextContentSchema, OmpImageContentSchema]))]),
  })
  .passthrough();
const OmpCustomMessageSchema = z
  .object({
    role: z.literal("custom"),
    content: z.union([z.string(), z.array(z.union([OmpTextContentSchema, OmpImageContentSchema]))]),
  })
  .passthrough();
const OmpAssistantUsageSchema = z
  .object({
    input: z.number().optional(),
    output: z.number().optional(),
    cacheRead: z.number().optional(),
    cacheWrite: z.number().optional(),
    cost: z.object({ total: z.number().optional() }).passthrough().optional(),
  })
  .passthrough();

const OmpAssistantMessageSchema = z
  .object({
    role: z.literal("assistant"),
    content: z.array(OmpAssistantContentSchema),
    provider: z.string().optional(),
    model: z.string().optional(),
    api: z.string().optional(),
    credentialId: z.number().int().positive().optional(),
    entryId: z.string().optional(),
    timestamp: z.number().nullable().optional(),
    duration: z.number().nullable().optional(),
    completedAt: z.number().nullable().optional(),
    usage: OmpAssistantUsageSchema.optional(),
    stopDetails: z.object({ type: z.string().optional() }).passthrough().optional(),
    responseId: z.string().optional(),
    responseModel: z.string().optional(),
    errorMessage: z.string().nullable().optional(),
    errorStatus: z.number().nullable().optional(),
    stopReason: z.string().optional(),
  })
  .passthrough();
const OmpToolResultMessageSchema = z
  .object({
    role: z.literal("toolResult"),
    toolCallId: z.string(),
    toolName: z.string(),
    content: z.unknown(),
    timestamp: z.number().optional(),
    isError: z.boolean().optional(),
    details: z.unknown().optional(),
  })
  .passthrough();
const OmpBashExecutionMessageSchema = z
  .object({
    role: z.literal("bashExecution"),
    command: z.string(),
    output: z.string().optional(),
    exitCode: z.number().nullable().optional(),
    cancelled: z.boolean().optional(),
    timestamp: z.number(),
  })
  .passthrough();

export const OmpAgentMessageSchema = z.discriminatedUnion("role", [
  OmpUserMessageSchema,
  OmpDeveloperMessageSchema,
  OmpCustomMessageSchema,
  OmpAssistantMessageSchema,
  OmpToolResultMessageSchema,
  OmpBashExecutionMessageSchema,
]);

export const OmpModelThinkingSchema = z
  .object({
    mode: z.string().optional(),
    efforts: z.array(z.string()).optional(),
    defaultLevel: z.string().optional(),
    effortMap: z.record(z.string(), z.string()).optional(),
  })
  .passthrough();

export const OmpModelSchema = z
  .object({
    provider: z.string(),
    id: z.string(),
    name: z.string().optional(),
    reasoning: z.boolean().optional(),
    thinking: OmpModelThinkingSchema.optional(),
    contextWindow: z.number().nullable().optional(),
    int: z.number().nullable().optional().catch(undefined),
    maxTokens: z.number().nullable().optional(),
    api: z.string().optional(),
    baseUrl: z.string().optional(),
    input: z.array(z.string()).optional(),
    cost: z.record(z.string(), z.unknown()).optional(),
    serviceTiers: z.array(z.string()).optional(),
    compat: z.unknown().optional(),
  })
  .passthrough();
export const OmpLoginProviderSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    available: z.boolean(),
    authenticated: z.boolean(),
  })
  .passthrough();

const OmpContextUsageSchema = z
  .object({
    tokens: z.number().nullable().optional(),
    contextWindow: z.number().nullable().optional(),
    percent: z.number().nullable().optional(),
  })
  .passthrough();

export const OmpActiveCredentialSchema = z.object({
  provider: z.string(),
  credentialId: z.number().int().positive(),
});

const OmpGoalTimestampSchema = z.union([
  z.string(),
  z
    .number()
    .min(-8.64e15)
    .max(8.64e15)
    .transform((value) => new Date(value).toISOString()),
]);

// Older workers can report partial snapshots; persisted SDK timestamps are epoch milliseconds.
export const OmpGoalSchema = AgentGoalSnapshotSchema.partial()
  .extend({
    createdAt: OmpGoalTimestampSchema.optional(),
    updatedAt: OmpGoalTimestampSchema.optional(),
  })
  .passthrough();
export const OmpGoalModeStateSchema = z
  .object({
    enabled: z.boolean().optional(),
    mode: z.string().optional(),
    reason: z.string().optional(),
    goal: OmpGoalSchema.optional(),
  })
  .passthrough();
export const OmpGoalResultSchema = z.object({
  goal: OmpGoalSchema.nullable(),
  state: OmpGoalModeStateSchema.nullable(),
});
export const OmpSessionStateSchema = z
  .object({
    model: OmpModelSchema.nullable().optional(),
    thinkingLevel: OmpThinkingLevelSchema.optional(),
    approvalMode: OmpApprovalModeSchema.optional(),
    /** Set by the SDK only for a trusted Desktop Team Worker session. */
    desktopTeamWorker: z.boolean().optional(),
    isStreaming: z.boolean(),
    isCompacting: z.boolean(),
    autoCompactionEnabled: z.boolean().optional(),
    fastModeEnabled: z.boolean().optional(),
    fastModeActive: z.boolean().optional(),
    /** Desktop's private native extension readback; undefined on older hosts. */
    fastModeTier: z.string().nullable().optional(),
    ultrafastSupported: z.boolean().optional(),
    sessionFile: z.string().optional(),
    sessionId: z.string(),
    sessionName: z.string().optional(),
    titleSource: z.enum(["auto", "user"]).optional(),
    messageCount: z.number().int().nonnegative(),
    queuedMessageCount: z.number().int().nonnegative(),
    contextUsage: OmpContextUsageSchema.optional(),
    activeCredential: OmpActiveCredentialSchema.nullable().optional(),
    goal: OmpGoalModeStateSchema.nullable().optional(),
    goalReviewSupported: z.boolean().optional(),
    isSettled: z.boolean().optional(),
    todoPhases: z.unknown().optional(),
    /** Active native presentation, used to confirm Team tools without mutating them. */
    dumpTools: z.array(z.object({ name: z.string() }).passthrough()).optional(),
  })
  .passthrough();

export const OmpFastModeSelectionSchema = z.enum(["off", "on", "ultrafast"]);
export type OmpFastModeSelection = z.infer<typeof OmpFastModeSelectionSchema>;

export const OmpNativeServiceTierSnapshotSchema = z.object({
  available: z.boolean(),
  model: z.object({ provider: z.string(), id: z.string() }).nullable(),
  openaiFamily: z.boolean(),
  tier: z.string().nullable(),
  ultrafastAvailable: z.boolean(),
});

export const OmpFastModeResultSchema = z
  .object({
    enabled: z.boolean(),
    active: z.boolean(),
    tier: z.string().nullable().optional(),
  })
  .passthrough();

export const OmpSessionStatsSchema = z
  .object({
    tokens: z
      .object({
        input: z.number().optional(),
        output: z.number().optional(),
        cacheRead: z.number().optional(),
        cacheWrite: z.number().optional(),
        total: z.number().optional(),
      })
      .passthrough()
      .optional(),
    cost: z.number().optional(),
    contextUsage: OmpContextUsageSchema.optional(),
    compactionCount: z.number().int().nonnegative().optional(),
  })
  .passthrough();

export const OmpRpcSlashCommandSchema = z
  .object({
    name: z.string(),
    description: z.string().optional(),
    source: z.string().optional(),
    sourceInfo: z.record(z.string(), z.unknown()).optional(),
    input: z.object({ hint: z.string().optional() }).passthrough().nullable().optional(),
    subcommands: z.array(z.object({ name: z.string() }).passthrough()).optional(),
  })
  .passthrough();

export const OmpAgentToolResultSchema = z
  .object({
    content: z.array(z.object({ type: z.string(), text: z.string().optional() }).passthrough()),
    details: z.unknown().optional(),
    isError: z.boolean().optional(),
  })
  .passthrough();

export const OmpRpcHostToolDefinitionSchema = z
  .object({
    name: z.string(),
    label: z.string().optional(),
    description: z.string(),
    loadMode: z.enum(["essential", "discoverable"]).optional(),
    parameters: z.record(z.string(), z.unknown()),
    hidden: z.boolean().optional(),
  })
  .passthrough();
export const OmpRpcHostToolCallRequestSchema = z
  .object({
    type: z.literal("host_tool_call"),
    id: z.string(),
    toolCallId: z.string(),
    toolName: z.string(),
    arguments: z.record(z.string(), z.unknown()),
  })
  .passthrough();
export const OmpRpcHostToolCancelRequestSchema = z
  .object({
    type: z.literal("host_tool_cancel"),
    id: z.string(),
    targetId: z.string(),
  })
  .passthrough();
export const OmpRpcHostToolUpdateSchema = z
  .object({
    type: z.literal("host_tool_update"),
    id: z.string(),
    partialResult: OmpAgentToolResultSchema,
  })
  .passthrough();
export const OmpRpcHostToolResultSchema = z
  .object({
    type: z.literal("host_tool_result"),
    id: z.string(),
    result: OmpAgentToolResultSchema,
    isError: z.boolean().optional(),
  })
  .passthrough();

export const OmpSubagentSubscriptionLevelSchema = z.enum(["off", "progress", "events"]);
export const OmpSubagentStatusSchema = z.enum([
  "pending",
  "running",
  "completed",
  "failed",
  "aborted",
]);

export const OmpSubagentLifecyclePayloadSchema = z
  .object({
    id: z.string(),
    agent: z.string(),
    agentSource: z.string().optional(),
    description: z.string().optional(),
    status: z.enum(["started", "completed", "failed", "aborted"]),
    sessionFile: z.string().optional(),
    parentToolCallId: z.string().optional(),
    index: z.number().int().nonnegative(),
    detached: z.boolean().optional(),
  })
  .passthrough();
export const OmpSubagentProgressSchema = z
  .object({
    id: z.string(),
    status: OmpSubagentStatusSchema,
    description: z.string().optional(),
    currentTool: z.string().optional(),
    currentToolArgs: z.string().optional(),
    currentToolArgsKey: z.string().optional(),
    currentToolIntent: z.string().optional(),
    currentToolStartMs: z.number().optional(),
    recentTools: z
      .array(
        z
          .object({ tool: z.string(), args: z.string().optional(), endMs: z.number().optional() })
          .passthrough(),
      )
      .optional(),
    recentOutput: z.array(z.unknown()).optional(),
    resolvedModel: z.string().optional(),
  })
  .passthrough();
export const OmpSubagentProgressPayloadSchema = z
  .object({
    index: z.number().int().nonnegative(),
    agent: z.string(),
    agentSource: z.string().optional(),
    task: z.string(),
    parentToolCallId: z.string().optional(),
    assignment: z.string().optional(),
    progress: OmpSubagentProgressSchema,
    sessionFile: z.string().optional(),
    detached: z.boolean().optional(),
  })
  .passthrough();

export const OmpAssistantMessageEventSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("text_delta"),
      contentIndex: z.number().optional(),
      delta: z.string().optional(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("thinking_delta"),
      contentIndex: z.number().optional(),
      delta: z.string().optional(),
    })
    .passthrough(),
  z.object({ type: z.literal("start") }).passthrough(),
  z.object({ type: z.literal("text_start"), contentIndex: z.number().optional() }).passthrough(),
  z
    .object({
      type: z.literal("text_end"),
      contentIndex: z.number().optional(),
      content: z.string().optional(),
    })
    .passthrough(),
  z
    .object({ type: z.literal("thinking_start"), contentIndex: z.number().optional() })
    .passthrough(),
  z
    .object({
      type: z.literal("thinking_end"),
      contentIndex: z.number().optional(),
      content: z.string().optional(),
    })
    .passthrough(),
  z
    .object({ type: z.literal("toolcall_start"), contentIndex: z.number().optional() })
    .passthrough(),
  z
    .object({
      type: z.literal("toolcall_delta"),
      contentIndex: z.number().optional(),
      delta: z.string().optional(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("toolcall_end"),
      contentIndex: z.number().optional(),
      toolCall: OmpToolCallContentSchema.optional(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("image_end"),
      contentIndex: z.number().optional(),
      content: OmpImageContentSchema.optional(),
    })
    .passthrough(),
  z.object({ type: z.literal("done") }).passthrough(),
  z.object({ type: z.literal("error"), reason: z.string().optional() }).passthrough(),
]);

export const OmpTodoItemSchema = z
  .object({
    content: z.string(),
    status: z.enum(["pending", "in_progress", "completed", "blocked", "abandoned"]),
  })
  .passthrough();
export const OmpTodoPhaseSchema = z
  .object({ name: z.string(), tasks: z.array(OmpTodoItemSchema) })
  .passthrough();
export const OmpTodoReminderEventSchema = z
  .object({ type: z.literal("todo_reminder"), todos: z.array(OmpTodoItemSchema) })
  .passthrough();
export const OmpNoticeEventSchema = z
  .object({
    type: z.literal("notice"),
    level: z.enum(["info", "warning", "error"]),
    message: z.string(),
    source: z.string().optional(),
  })
  .passthrough();
export const OmpGoalUpdatedEventSchema = z
  .object({
    type: z.literal("goal_updated"),
    goal: OmpGoalSchema.nullable().optional(),
    state: OmpGoalModeStateSchema.optional(),
  })
  .passthrough();
export const OmpAutoRetryStartEventSchema = z
  .object({
    type: z.literal("auto_retry_start"),
    attempt: z.number().int().nonnegative(),
    maxAttempts: z.number().int().positive(),
    delayMs: z.number().nonnegative(),
    errorMessage: z.string(),
    errorId: z.number().int().optional(),
  })
  .passthrough();
export const OmpAutoRetryEndEventSchema = z
  .object({
    type: z.literal("auto_retry_end"),
    success: z.boolean(),
    attempt: z.number().int().nonnegative(),
    finalError: z.string().optional(),
    recoveredErrors: z.unknown().optional(),
  })
  .passthrough();
export const OmpRetryFallbackAppliedEventSchema = z
  .object({
    type: z.literal("retry_fallback_applied"),
    from: z.string(),
    to: z.string(),
    role: z.string(),
  })
  .passthrough();
export const OmpRetryFallbackSucceededEventSchema = z
  .object({ type: z.literal("retry_fallback_succeeded"), model: z.string(), role: z.string() })
  .passthrough();
export const OmpAutoCompactionStartEventSchema = z
  .object({ type: z.literal("auto_compaction_start"), reason: z.string(), action: z.string() })
  .passthrough();
export const OmpAutoCompactionEndEventSchema = z
  .object({
    type: z.literal("auto_compaction_end"),
    action: z.string().optional(),
    result: z.unknown().optional(),
    aborted: z.boolean(),
    willRetry: z.boolean(),
    errorMessage: z.string().optional(),
    skipped: z.boolean().optional(),
  })
  .passthrough();
export const OmpManualCompactionStartEventSchema = z
  .object({ type: z.literal("manual_compaction_start"), mode: z.string().optional() })
  .passthrough();
export const OmpManualCompactionEndEventSchema = z
  .object({
    type: z.literal("manual_compaction_end"),
    result: z.unknown().optional(),
    aborted: z.boolean(),
    skipped: z.boolean().optional(),
    errorMessage: z.string().optional(),
  })
  .passthrough();
export const OmpAvailableCommandSchema = z
  .object({
    name: z.string(),
    description: z.string().optional(),
    source: z.string().optional(),
    input: z.object({ hint: z.string().optional() }).passthrough().nullable().optional(),
  })
  .passthrough();
export const OmpAvailableCommandsUpdateEventSchema = z
  .object({
    type: z.literal("available_commands_update"),
    commands: z.array(OmpAvailableCommandSchema),
  })
  .passthrough();
export const OmpCredentialChangedEventSchema = z
  .object({
    type: z.literal("credential_changed"),
    provider: z.string(),
    credentialId: z.number().int().positive(),
  })
  .passthrough();
export const OmpAgentSessionEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("agent_start") }).passthrough(),
  z.object({ type: z.literal("turn_start") }).passthrough(),
  z
    .object({
      type: z.literal("turn_end"),
      message: OmpAgentMessageSchema,
      toolResults: z.array(OmpAgentMessageSchema).optional(),
    })
    .passthrough(),
  z.object({ type: z.literal("message_start"), message: OmpAgentMessageSchema }).passthrough(),
  z.object({ type: z.literal("message_end"), message: OmpAgentMessageSchema }).passthrough(),
  z
    .object({
      type: z.literal("message_update"),
      message: OmpAgentMessageSchema,
      assistantMessageEvent: OmpAssistantMessageEventSchema,
    })
    .passthrough(),
  z
    .object({
      type: z.literal("tool_execution_start"),
      toolCallId: z.string(),
      toolName: z.string(),
      args: z.unknown(),
      intent: z.string().optional(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("tool_execution_update"),
      toolCallId: z.string(),
      toolName: z.string(),
      args: z.unknown().optional(),
      partialResult: z.unknown(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("tool_stream_update"),
      toolCallId: z.string(),
      toolName: z.string(),
      update: z.unknown(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("tool_execution_end"),
      toolCallId: z.string(),
      toolName: z.string(),
      result: z.unknown(),
      isError: z.boolean().optional(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("compaction_start"),
      reason: z.string().optional(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("compaction_end"),
      reason: z.string().optional(),
      errorMessage: z.string().optional(),
      aborted: z.boolean().optional(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("agent_end"),
      messages: z.array(OmpAgentMessageSchema).optional(),
      isTerminal: z.boolean().optional(),
    })
    .passthrough(),
  OmpAutoRetryStartEventSchema,
  OmpAutoRetryEndEventSchema,
  OmpRetryFallbackAppliedEventSchema,
  OmpRetryFallbackSucceededEventSchema,
  OmpAutoCompactionStartEventSchema,
  OmpAutoCompactionEndEventSchema,
  OmpManualCompactionStartEventSchema,
  OmpManualCompactionEndEventSchema,
  z.object({ type: z.literal("cache_warming_start") }).passthrough(),
  z.object({ type: z.literal("cache_warming_end") }).passthrough(),
  z.object({ type: z.literal("model_changed") }).passthrough(),
  z.object({ type: z.literal("config_warnings_changed") }).passthrough(),
  z.object({ type: z.literal("advisor_cost_changed") }).passthrough(),
  z.object({ type: z.literal("advisor_yielded") }).passthrough(),
  z.object({ type: z.literal("ttsr_triggered"), rules: z.array(z.unknown()) }).passthrough(),
  OmpTodoReminderEventSchema,
  z.object({ type: z.literal("todo_auto_clear") }).passthrough(),
  z.object({ type: z.literal("irc_message"), message: OmpCustomMessageSchema }).passthrough(),
  OmpNoticeEventSchema,
  z
    .object({
      type: z.literal("thinking_level_changed"),
      thinkingLevel: z.string().optional(),
      configured: z.string().optional(),
      resolved: z.string().optional(),
    })
    .passthrough(),
  OmpGoalUpdatedEventSchema,
  z
    .object({
      type: z.literal("queue_update"),
      steering: z.array(z.string()),
      followUp: z.array(z.string()),
      liveSteered: z.number().optional(),
    })
    .passthrough(),
]);

export const OmpAskQuestionSchema = z.object({
  id: z.string(),
  question: z.string(),
  header: z.string().optional(),
  options: z.array(
    z.object({
      label: z.string(),
      description: z.string().optional(),
      preview: z.string().optional(),
    }),
  ),
  multi: z.boolean().optional(),
  recommended: z.number().optional(),
});

export const OmpAskAnswerSchema = z.object({
  id: z.string(),
  selectedOptions: z.array(z.string()),
  customInput: z.string().optional(),
});
export type OmpAskQuestion = z.infer<typeof OmpAskQuestionSchema>;
export type OmpAskAnswer = z.infer<typeof OmpAskAnswerSchema>;
export interface OmpExtensionUiResponse {
  value?: string;
  confirmed?: boolean;
  cancelled?: boolean;
  answers?: OmpAskAnswer[];
}

const OmpExtensionUiRequestSchema = z
  .object({
    type: z.literal("extension_ui_request"),
    id: z.string(),
    method: z.string(),
    targetId: z.string().optional(),
    title: z.string().optional(),
    message: z.string().optional(),
    notifyType: z.enum(["info", "warning", "error"]).optional(),
    options: z.array(z.string()).optional(),
    placeholder: z.string().optional(),
    url: z.string().optional(),
    launchUrl: z.string().optional(),
    instructions: z.string().optional(),
  })
  .passthrough();
const OmpSubagentLifecycleEventSchema = z
  .object({ type: z.literal("subagent_lifecycle"), payload: OmpSubagentLifecyclePayloadSchema })
  .passthrough();
const OmpSubagentProgressEventSchema = z
  .object({ type: z.literal("subagent_progress"), payload: OmpSubagentProgressPayloadSchema })
  .passthrough();
export const OmpSubagentEventPayloadSchema = z
  .object({
    id: z.string(),
    event: z.union([OmpAgentSessionEventSchema, z.object({ type: z.string() }).passthrough()]),
  })
  .passthrough();
const OmpSubagentEventSchema = z
  .object({
    type: z.literal("subagent_event"),
    payload: OmpSubagentEventPayloadSchema,
  })
  .passthrough();

export const OmpPlanReviewSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  path: z.string().startsWith("local://"),
  markdown: z.string().refine((value) => value.trim().length > 0),
});

export const OmpPlanStateSchema = z.object({
  enabled: z.boolean(),
  review: OmpPlanReviewSchema.optional(),
  executionError: z.string().optional(),
});

export const OmpRuntimeEventSchema = z.discriminatedUnion("type", [
  ...OmpAgentSessionEventSchema.options,
  OmpExtensionUiRequestSchema,
  z.object({ type: z.literal("btw_record"), record: AgentBtwRecordSchema }),
  z.object({ type: z.literal("btw_delta"), recordId: z.string(), delta: z.string() }),
  z.object({ type: z.literal("desktop_plugin_prompt_request"), id: z.string() }),
  z.object({ type: z.literal("plan_review"), review: OmpPlanReviewSchema }),
  z
    .object({
      type: z.literal("session_info_update"),
      sessionId: z.string(),
      title: z.string().optional(),
      titleSource: z.enum(["auto", "user"]).optional(),
    })
    .passthrough(),
  z.object({
    type: z.literal("extension_error"),
    extensionPath: z.string(),
    event: z.string(),
    error: z.string(),
  }),
  z.object({ type: z.literal("command_output"), text: z.string().optional() }).passthrough(),
  z
    .object({
      type: z.literal("prompt_result"),
      id: z.string().optional(),
      agentInvoked: z.boolean().optional(),
      status: z.enum(["completed", "aborted", "error"]).optional(),
      error: z
        .object({
          message: z.string(),
          provider: z.string().optional(),
          model: z.string().optional(),
          httpStatus: z.number().optional(),
          retryable: z.boolean().optional(),
          code: z.literal("cost_cap").optional(),
        })
        .passthrough()
        .optional(),
      sessionSettled: z.boolean().optional(),
    })
    .passthrough(),
  z.object({ type: z.literal("process_exit"), error: z.string() }).passthrough(),
  OmpSubagentLifecycleEventSchema,
  OmpSubagentProgressEventSchema,
  OmpSubagentEventSchema,
  OmpAvailableCommandsUpdateEventSchema,
  OmpCredentialChangedEventSchema,
  OmpRpcHostToolCallRequestSchema,
  OmpRpcHostToolCancelRequestSchema,
  OmpRpcHostToolUpdateSchema,
]);

const OmpCommandBase = { id: z.string().optional() };
export const OmpRpcCommandSchema = z.discriminatedUnion("type", [
  z.object({
    ...OmpCommandBase,
    type: z.literal("btw"),
    question: z.string(),
    recordId: z.string().optional(),
    provider: z.string().optional(),
    modelId: z.string().optional(),
    thinkingLevel: OmpThinkingLevelSchema.optional(),
  }),
  z.object({ ...OmpCommandBase, type: z.literal("btw_cancel"), recordId: z.string().optional() }),
  z.object({ ...OmpCommandBase, type: z.literal("get_btw_history") }),
  z.object({ ...OmpCommandBase, type: z.literal("predict_next_message") }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("append_session_annotation"),
    customType: z.string().min(1),
    data: z.unknown(),
  }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("goal"),
    op: z.enum(["get", "create", "resume", "pause", "drop"]),
    objective: z.string().optional(),
    max_iterations: AgentGoalLimitsSchema.shape.maxIterations,
    time_budget_seconds: AgentGoalLimitsSchema.shape.timeBudgetSeconds,
    token_budget: AgentGoalLimitsSchema.shape.tokenBudget,
    acceptance_command: AgentGoalLimitsSchema.shape.acceptanceCommand,
    review_completion: z.boolean().optional(),
    defer_continuation: z.boolean().optional(),
  }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("prompt"),
    message: z.string(),
    images: z.array(OmpImageContentSchema).optional(),
    streamingBehavior: z.enum(["steer", "followUp"]).optional(),
    clientMessageId: z.string().optional(),
    subagentTitleLocale: z.string().optional(),
  }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("steer"),
    message: z.string(),
    images: z.array(OmpImageContentSchema).optional(),
    clientMessageId: z.string().optional(),
    subagentTitleLocale: z.string().optional(),
  }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("compact"),
    customInstructions: z.string().optional(),
  }),
  z.object({ ...OmpCommandBase, type: z.literal("set_auto_compaction"), enabled: z.boolean() }),
  z.object({ ...OmpCommandBase, type: z.literal("abort") }),
  z.object({ ...OmpCommandBase, type: z.literal("abort_and_restore_queue") }),
  z.object({ ...OmpCommandBase, type: z.literal("cancel_subagent"), subagentId: z.string() }),
  z.object({ ...OmpCommandBase, type: z.literal("get_state") }),
  z.object({ ...OmpCommandBase, type: z.literal("set_session_name"), name: z.string() }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("execute_extension_command"),
    name: z.string().min(1),
    args: z.string().optional(),
  }),
  z.object({ ...OmpCommandBase, type: z.literal("get_runtime_resources") }),
  z.object({ ...OmpCommandBase, type: z.literal("get_prompt_context") }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("release_runtime_resource"),
    resourceId: z.string().min(1),
  }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("set_approval_mode"),
    mode: OmpApprovalModeSchema,
  }),
  z.object({ ...OmpCommandBase, type: z.literal("get_plan_state") }),
  z.object({ ...OmpCommandBase, type: z.literal("set_plan_mode"), enabled: z.boolean() }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("resolve_plan_review"),
    reviewId: z.string().min(1),
    choice: z.enum(["approve", "refine"]),
  }),
  z.object({ ...OmpCommandBase, type: z.literal("set_fast_mode"), enabled: z.boolean() }),
  z.object({ ...OmpCommandBase, type: z.literal("set_ask_dialog"), enabled: z.boolean() }),
  z.object({ ...OmpCommandBase, type: z.literal("set_proxy_policy"), policy: ProxyPolicySchema }),
  z.object({ ...OmpCommandBase, type: z.literal("get_messages") }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("get_available_models"),
    refresh: z.boolean().optional(),
  }),
  z.object({ ...OmpCommandBase, type: z.literal("get_login_providers") }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("login"),
    providerId: z.string(),
  }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("set_model"),
    provider: z.string(),
    modelId: z.string(),
  }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("set_thinking_level"),
    level: OmpThinkingLevelSchema,
  }),
  z.object({ ...OmpCommandBase, type: z.literal("get_session_stats") }),
  z.object({ ...OmpCommandBase, type: z.literal("get_available_commands") }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("set_subagent_subscription"),
    level: OmpSubagentSubscriptionLevelSchema,
  }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("set_host_tools"),
    tools: z.array(OmpRpcHostToolDefinitionSchema),
  }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("set_active_tools"),
    tools: z.array(z.string()).nullable(),
    desktopTeamRole: z.enum(["lead", "worker"]).optional(),
  }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("set_desktop_team_account"),
    credentialId: z.int().positive().nullable(),
  }),
  z.object({ ...OmpCommandBase, type: z.literal("branch"), entryId: z.string() }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("get_branch_messages"),
    activeBranchOnly: z.boolean().optional(),
  }),
  z.object({
    ...OmpCommandBase,
    type: z.literal("handoff"),
    customInstructions: z.string().optional(),
  }),
]);

export const OmpPromptAckSchema = z
  .object({ agentInvoked: z.boolean().optional() })
  .passthrough()
  .optional();
const OmpRestoredQueuedMessageSchema = z
  .object({
    text: z.string(),
    images: z.array(OmpImageContentSchema).optional(),
    clientMessageId: z.string().optional(),
  })
  .passthrough();
export const OmpAbortAndRestoreQueueResultSchema = z
  .object({
    steering: z.array(OmpRestoredQueuedMessageSchema),
    followUp: z.array(OmpRestoredQueuedMessageSchema),
    imagesDropped: z.boolean().optional(),
    truncated: z.boolean().optional(),
  })
  .passthrough();
export const OmpMessagesResultSchema = z
  .object({ messages: z.array(OmpAgentMessageSchema).optional() })
  .passthrough();
export const OmpModelsResultSchema = z
  .object({ models: z.array(OmpModelSchema).optional() })
  .passthrough();
export const OmpLoginProvidersResultSchema = z
  .object({ providers: z.array(OmpLoginProviderSchema).optional() })
  .passthrough();
export const OmpCommandsResultSchema = z
  .object({ commands: z.array(OmpRpcSlashCommandSchema).optional() })
  .passthrough();
export const OmpHostToolsResultSchema = z
  .object({ toolNames: z.array(z.string()).optional() })
  .passthrough();
export const OmpActiveToolsResultSchema = z
  .object({ toolNames: z.array(z.string()).optional() })
  .passthrough();
export const OmpBranchResultSchema = z
  .object({ text: z.string().optional(), cancelled: z.boolean().optional() })
  .passthrough();
export const OmpBranchMessagesResultSchema = z
  .object({
    messages: z
      .array(
        z
          .object({ entryId: z.string(), text: z.string(), clientMessageId: z.string().optional() })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();

export type OmpThinkingLevel = z.infer<typeof OmpThinkingLevelSchema>;
export type OmpApprovalMode = z.infer<typeof OmpApprovalModeSchema>;
export type OmpImageContent = z.infer<typeof OmpImageContentSchema>;
export type OmpTextContent = z.infer<typeof OmpTextContentSchema>;
export type OmpThinkingContent = z.infer<typeof OmpThinkingContentSchema>;
export type OmpToolCallContent = z.infer<typeof OmpToolCallContentSchema>;
export type OmpLoginProvider = z.infer<typeof OmpLoginProviderSchema>;
export type OmpAssistantContent = z.infer<typeof OmpAssistantContentSchema>;
export type OmpAgentMessage = z.infer<typeof OmpAgentMessageSchema>;
export type OmpModel = z.infer<typeof OmpModelSchema>;
export type OmpModelThinking = z.infer<typeof OmpModelThinkingSchema>;
export type OmpSessionState = z.infer<typeof OmpSessionStateSchema>;
export type OmpPlanReview = z.infer<typeof OmpPlanReviewSchema>;
export type OmpPlanState = z.infer<typeof OmpPlanStateSchema>;
export type OmpFastModeResult = z.infer<typeof OmpFastModeResultSchema>;
export type OmpAbortAndRestoreQueueResult = z.infer<typeof OmpAbortAndRestoreQueueResultSchema>;
export type OmpSessionStats = z.infer<typeof OmpSessionStatsSchema>;
export type OmpRpcSlashCommand = z.infer<typeof OmpRpcSlashCommandSchema>;
export type OmpAgentToolResult = z.infer<typeof OmpAgentToolResultSchema>;
export type OmpRpcHostToolDefinition = z.infer<typeof OmpRpcHostToolDefinitionSchema>;
export type OmpRpcHostToolCallRequest = z.infer<typeof OmpRpcHostToolCallRequestSchema>;
export type OmpRpcHostToolUpdate = z.infer<typeof OmpRpcHostToolUpdateSchema>;
export type OmpRpcHostToolResult = z.infer<typeof OmpRpcHostToolResultSchema>;
export type OmpSubagentSubscriptionLevel = z.infer<typeof OmpSubagentSubscriptionLevelSchema>;
export type OmpSubagentStatus = z.infer<typeof OmpSubagentStatusSchema>;
export type OmpSubagentLifecyclePayload = z.infer<typeof OmpSubagentLifecyclePayloadSchema>;
export type OmpSubagentProgressPayload = z.infer<typeof OmpSubagentProgressPayloadSchema>;
export type OmpSubagentEventPayload = z.infer<typeof OmpSubagentEventPayloadSchema>;
export type OmpAssistantMessageEvent = z.infer<typeof OmpAssistantMessageEventSchema>;
export type OmpAgentSessionEvent = z.infer<typeof OmpAgentSessionEventSchema>;
export type OmpRuntimeEvent = z.infer<typeof OmpRuntimeEventSchema>;
export type OmpPromptResult = Extract<OmpRuntimeEvent, { type: "prompt_result" }>;
export type OmpTodoItem = z.infer<typeof OmpTodoItemSchema>;
export type OmpTodoPhase = z.infer<typeof OmpTodoPhaseSchema>;
export type OmpTodoReminderEvent = z.infer<typeof OmpTodoReminderEventSchema>;
export type OmpNoticeEvent = z.infer<typeof OmpNoticeEventSchema>;
export type OmpGoal = z.infer<typeof OmpGoalSchema>;
export type OmpGoalUpdatedEvent = z.infer<typeof OmpGoalUpdatedEventSchema>;
export type OmpGoalResult = z.infer<typeof OmpGoalResultSchema>;
export type OmpAutoRetryStartEvent = z.infer<typeof OmpAutoRetryStartEventSchema>;
export type OmpAutoRetryEndEvent = z.infer<typeof OmpAutoRetryEndEventSchema>;
export type OmpRetryFallbackAppliedEvent = z.infer<typeof OmpRetryFallbackAppliedEventSchema>;
export type OmpRetryFallbackSucceededEvent = z.infer<typeof OmpRetryFallbackSucceededEventSchema>;
export type OmpAutoCompactionStartEvent = z.infer<typeof OmpAutoCompactionStartEventSchema>;
export type OmpAutoCompactionEndEvent = z.infer<typeof OmpAutoCompactionEndEventSchema>;
export type OmpAvailableCommand = z.infer<typeof OmpAvailableCommandSchema>;
export type OmpAvailableCommandsUpdateEvent = z.infer<typeof OmpAvailableCommandsUpdateEventSchema>;
export type OmpRpcCommand = z.infer<typeof OmpRpcCommandSchema>;
export type OmpPromptAck = z.infer<typeof OmpPromptAckSchema> & { requestId?: string };
