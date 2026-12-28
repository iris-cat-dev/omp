import { z } from "zod";

export const TEAM_WORKER_LABEL = "omp.team.worker";
export const TEAM_SETUP_FEATURE_ID = "team_setup";
export const TEAM_USER_SENDER_ID = "user";
export const TEAM_REVIEWER_PROFILE_ID = "00000000-0000-4000-8000-0000000000ff";
export const TeamAgentIdSchema = z.guid();
export const TeamSenderIdSchema = z.union([z.literal(TEAM_USER_SENDER_ID), TeamAgentIdSchema]);
export const TeamNameSchema = z.string().trim().min(1).max(80);
export const TeamWorkerProviderSchema = z.enum(["omp", "antigravity"]);
export type TeamWorkerProvider = z.output<typeof TeamWorkerProviderSchema>;
export const TeamWorkerSpeedSchema = z.enum(["standard", "fast", "ultrafast"]);
export type TeamWorkerSpeed = z.output<typeof TeamWorkerSpeedSchema>;
export const TEAM_WORKER_FAST_MODE = {
  standard: "off",
  fast: "on",
  ultrafast: "ultrafast",
} as const satisfies Record<TeamWorkerSpeed, string>;

export function teamWorkerSpeedOptions(
  provider: string | undefined,
  metadata: unknown,
): readonly TeamWorkerSpeed[] {
  if (provider !== "omp" || !metadata || typeof metadata !== "object") return [];
  if (!("draftFeatures" in metadata) || !Array.isArray(metadata.draftFeatures)) return [];
  const feature = metadata.draftFeatures.find((entry) => entry?.id === "fast_mode");
  if (feature?.type === "toggle") return ["standard", "fast"];
  if (feature?.type !== "select" || !Array.isArray(feature.options)) return [];
  const ids = new Set(feature.options.map((option: { id?: unknown } | null) => option?.id));
  return TeamWorkerSpeedSchema.options.filter((speed) => ids.has(TEAM_WORKER_FAST_MODE[speed]));
}

const ModelIdSchema = z.string().min(1);
const ThinkingOptionIdSchema = z.string().trim().min(1).max(80);
// Management credential row ID, never an OAuth token or upstream account identifier.
export const TeamAccountIdSchema = z
  .string()
  .max(16)
  .refine((id) => {
    const value = Number(id);
    return Number.isSafeInteger(value) && value > 0 && String(value) === id;
  }, "Invalid credential ID");

export function isTeamCodexModel(
  provider: TeamWorkerProvider | undefined,
  modelId: string | null | undefined,
): boolean {
  return (
    provider !== "antigravity" &&
    Boolean(modelId?.startsWith("openai-codex/") && modelId.length > "openai-codex/".length)
  );
}

const CycleNumberSchema = z.int().positive();
const RevisionSchema = z.int().nonnegative();
const CursorSchema = z.int().nonnegative();
export const TeamProfileSchema = z
  .object({
    id: z.uuid(),
    name: TeamNameSchema,
    provider: TeamWorkerProviderSchema.optional(),
    modelId: ModelIdSchema.nullable(),
    thinkingOptionId: ThinkingOptionIdSchema.nullable().optional(),
    speed: TeamWorkerSpeedSchema.optional(),
    accountId: TeamAccountIdSchema.optional(),
  })
  .strict()
  .refine(({ provider, modelId, accountId }) => !accountId || isTeamCodexModel(provider, modelId), {
    path: ["accountId"],
    message: "A pinned account requires an explicit Codex model",
  });

export const TeamRoutingPolicySchema = z.enum(["cheap", "balanced", "best"]);

export const TeamSetupSchema = z
  .object({
    leadName: TeamNameSchema.optional(),
    leadAccountId: TeamAccountIdSchema.optional(),
    reviewerName: TeamNameSchema.optional(),
    reviewerProvider: TeamWorkerProviderSchema.optional(),
    reviewerModelId: ModelIdSchema.nullable().optional(),
    reviewerThinkingOptionId: ThinkingOptionIdSchema.nullable().optional(),
    reviewerAccountId: TeamAccountIdSchema.optional(),
    workers: z.array(TeamProfileSchema).min(1).max(8),
    // Accept the retired limit from older clients, saved conversations, and presets.
    maxParallel: z.int().min(1).max(8).optional(),
    modelRouting: z.enum(["manual", "score"]).default("manual"),
    routingPolicy: TeamRoutingPolicySchema.optional(),
    reviewGate: z.boolean().optional(),
  })
  .strict()
  .superRefine(({ workers, reviewerProvider, reviewerModelId, reviewerAccountId }, ctx) => {
    if (reviewerAccountId && !isTeamCodexModel(reviewerProvider, reviewerModelId)) {
      ctx.addIssue({
        code: "custom",
        path: ["reviewerAccountId"],
        message: "A pinned account requires an explicit Codex model",
      });
    }
    const ids = new Set<string>();
    const names = new Set<string>();
    for (const [index, worker] of workers.entries()) {
      const id = worker.id.toLowerCase();
      const name = worker.name.toLowerCase();
      if (ids.has(id))
        ctx.addIssue({
          code: "custom",
          path: ["workers", index, "id"],
          message: "Duplicate Worker configuration ID",
        });
      if (names.has(name))
        ctx.addIssue({
          code: "custom",
          path: ["workers", index, "name"],
          message: "Duplicate Worker configuration name",
        });
      ids.add(id);
      names.add(name);
    }
  })
  .transform((setup): Omit<typeof setup, "maxParallel"> => {
    delete setup.maxParallel;
    return setup;
  });

export type TeamSetup = z.output<typeof TeamSetupSchema>;
export type TeamProfile = z.output<typeof TeamProfileSchema>;
export type TeamRoutingPolicy = z.output<typeof TeamRoutingPolicySchema>;
export function defaultTeamSetup(): TeamSetup {
  return {
    workers: [{ id: "00000000-0000-4000-8000-000000000001", name: "Worker", modelId: null }],
    modelRouting: "manual",
  };
}

export const TeamPresetSchema = z
  .object({ id: z.uuid(), name: TeamNameSchema, setup: TeamSetupSchema })
  .strict();
export const TeamPhaseSchema = z.enum([
  "ready",
  "running",
  "awaiting_user",
  "pausing",
  "paused",
  "interrupted",
  "stopped",
  "completed",
]);
export const TeamWorkerPhaseSchema = z.enum([
  "queued",
  "starting",
  "running",
  "waiting_children",
  "completed",
  "failed",
  "blocked",
  "canceled",
  "interrupted",
]);
export const TeamDifficultySchema = z.enum(["routine", "standard", "complex"]);
export const TeamApprovalStageSchema = z.enum(["lead", "human"]);
export const TeamModelSelectionSchema = z.union([
  z.literal("explicit"),
  z.literal("inherit"),
  z
    .object({
      kind: z.literal("score"),
      difficulty: TeamDifficultySchema,
      score: z.number(),
      policy: TeamRoutingPolicySchema.optional(),
    })
    .strict(),
]);
export type TeamPreset = z.output<typeof TeamPresetSchema>;
export type TeamPhase = z.output<typeof TeamPhaseSchema>;
export type TeamWorkerPhase = z.output<typeof TeamWorkerPhaseSchema>;
export type TeamDifficulty = z.output<typeof TeamDifficultySchema>;
export type TeamApprovalStage = z.output<typeof TeamApprovalStageSchema>;
export type TeamModelSelection = z.output<typeof TeamModelSelectionSchema>;

const MAX_REVIEW_EVIDENCE_BYTES = 4096;
const teamTextEncoder = new TextEncoder();

export function teamTextBytes(text: string): number {
  return teamTextEncoder.encode(text).byteLength;
}

export const TeamReviewFocusSchema = z.string().trim().min(1).max(80);
export const TeamReviewReportSchema = z
  .object({
    verdict: z.enum(["pass", "block"]),
    evidence: z
      .string()
      .trim()
      .min(1)
      .refine(
        (text) =>
          text.length <= MAX_REVIEW_EVIDENCE_BYTES &&
          teamTextBytes(text) <= MAX_REVIEW_EVIDENCE_BYTES,
        `Evidence must be at most ${MAX_REVIEW_EVIDENCE_BYTES} UTF-8 bytes`,
      ),
  })
  .strict();
export const TeamCheckpointSchema = z
  .object({
    summary: z.string().max(2048),
    nextSteps: z.string().max(2048),
    blocker: z.string().max(1024).nullable(),
  })
  .strict();
export const TeamReviewGateViewSchema = z
  .object({
    state: z.enum(["waiting", "reviewing", "blocked", "passed"]),
    required: z.number(),
    passed: z.number(),
  })
  .strict();
export type TeamReviewFocus = z.output<typeof TeamReviewFocusSchema>;
export type TeamReviewReport = z.output<typeof TeamReviewReportSchema>;
export type TeamCheckpoint = z.output<typeof TeamCheckpointSchema>;
export type TeamReviewGateView = z.output<typeof TeamReviewGateViewSchema>;

export const TeamWorkerViewSchema = z
  .object({
    id: TeamAgentIdSchema,
    name: z.string(),
    profileName: TeamNameSchema.optional(),
    assignment: z.string().optional(),
    provider: TeamWorkerProviderSchema.optional(),
    modelId: ModelIdSchema.nullable(),
    thinkingOptionId: ThinkingOptionIdSchema.nullable().optional(),
    requestedSpeed: TeamWorkerSpeedSchema.optional(),
    effectiveSpeed: TeamWorkerSpeedSchema.optional(),
    accountId: TeamAccountIdSchema.optional(),
    modelSelection: TeamModelSelectionSchema,
    phase: TeamWorkerPhaseSchema,
    waitingReason: z.string().nullable(),
    summary: z.string().nullable(),
    error: z.string().nullable(),
    approvalStage: TeamApprovalStageSchema.nullable(),
    files: z.array(z.string()).optional(),
    readOnly: z.boolean().optional(),
    parentWorkerId: z.uuid().nullable().optional(),
    role: z.enum(["worker", "reviewer"]).optional(),
    reviewFocus: TeamReviewFocusSchema.nullable().optional(),
    reviewReport: TeamReviewReportSchema.nullable().optional(),
    checkpoint: TeamCheckpointSchema.nullable().optional(),
  })
  .strict();
export const TeamCycleViewSchema = z
  .object({
    number: CycleNumberSchema,
    objective: z.string(),
    phase: TeamPhaseSchema,
    error: z.string().nullable(),
    summary: z.string().nullable(),
    workers: z.array(TeamWorkerViewSchema),
    reviewGate: TeamReviewGateViewSchema.nullable().optional(),
  })
  .strict();
export const TeamViewSchema = z
  .object({
    leadId: TeamAgentIdSchema,
    revision: RevisionSchema,
    setup: TeamSetupSchema,
    cycle: TeamCycleViewSchema.nullable(),
    availableCycles: z.array(CycleNumberSchema),
  })
  .strict();
export type TeamWorkerView = z.output<typeof TeamWorkerViewSchema>;
export type TeamCycleView = z.output<typeof TeamCycleViewSchema>;
export type TeamView = z.output<typeof TeamViewSchema>;

export const TEAM_MESSAGE_MAX_BYTES = 8 * 1024;
export const TEAM_NOTE_MAX_BYTES = 16 * 1024;
export const TEAM_SHARED_MESSAGE_LIMIT = 1024;
export const TEAM_USER_MESSAGE_RESERVE = 64;
export const TEAM_CYCLE_MESSAGE_LIMIT = TEAM_SHARED_MESSAGE_LIMIT + TEAM_USER_MESSAGE_RESERVE;
export const TEAM_NOTE_LIMIT = 64;
export const TEAM_MAILBOX_PAGE_SIZE = 20;

function checkTeamBytes(field: string, limit: number) {
  return (text: string, ctx: z.RefinementCtx) => {
    // Avoid encoding short strings on every cycle read: at most 3 bytes per UTF-16 code unit.
    if (text.length * 3 <= limit) return;
    const bytes = teamTextBytes(text);
    if (bytes > limit) {
      ctx.addIssue({
        code: "custom",
        message: `${field} is ${bytes} UTF-8 bytes (limit: ${limit}). Shorten it or send a summary with a reference to the full report.`,
      });
    }
  };
}

const checkMessageBytes = checkTeamBytes("Team message text", TEAM_MESSAGE_MAX_BYTES);
export const TeamMessageTextSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine(checkMessageBytes)
  .describe(`Message text, at most ${TEAM_MESSAGE_MAX_BYTES} UTF-8 bytes after trimming.`);
export const TeamNoteValueSchema = z
  .string()
  .min(1)
  .superRefine(checkTeamBytes("Team note value", TEAM_NOTE_MAX_BYTES))
  .describe(`Shared note value, at most ${TEAM_NOTE_MAX_BYTES} UTF-8 bytes.`);
export const TeamPageLimitSchema = z
  .int()
  .positive()
  .transform((limit) => Math.min(limit, TEAM_MAILBOX_PAGE_SIZE));

export const TeamMessageSchema = z
  .object({
    seq: z.int().positive(),
    senderId: TeamSenderIdSchema,
    to: z.union([z.literal("lead"), z.literal("all"), TeamAgentIdSchema]),
    recipients: z.array(TeamAgentIdSchema),
    text: z.string().superRefine(checkMessageBytes),
    urgent: z.boolean().optional(),
  })
  .strict();
export const TeamNoteSchema = z.object({ key: z.string(), value: TeamNoteValueSchema }).strict();
export const TeamActivitySchema = z
  .object({
    cycle: CycleNumberSchema,
    messages: z.array(TeamMessageSchema),
    notes: z.array(TeamNoteSchema),
    nextCursor: CursorSchema.nullable(),
    hasMore: z.boolean(),
  })
  .strict();
export type TeamMessage = z.output<typeof TeamMessageSchema>;
export type TeamNote = z.output<typeof TeamNoteSchema>;
export type TeamActivity = z.output<typeof TeamActivitySchema>;

const IncludeAssignmentsSchema = z.literal(true).optional();

export const TeamRequestSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("get"),
      leadId: TeamAgentIdSchema,
      cycle: CycleNumberSchema.optional(),
      includeAssignments: IncludeAssignmentsSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("setup"),
      leadId: TeamAgentIdSchema,
      setup: TeamSetupSchema,
      expectedRevision: RevisionSchema,
      includeAssignments: IncludeAssignmentsSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("pause"),
      leadId: TeamAgentIdSchema,
      includeAssignments: IncludeAssignmentsSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("resume"),
      leadId: TeamAgentIdSchema,
      includeAssignments: IncludeAssignmentsSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("stop"),
      leadId: TeamAgentIdSchema,
      includeAssignments: IncludeAssignmentsSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("cancelWorker"),
      leadId: TeamAgentIdSchema,
      workerId: TeamAgentIdSchema,
      includeAssignments: IncludeAssignmentsSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("activity"),
      leadId: TeamAgentIdSchema,
      cycle: CycleNumberSchema,
      after: CursorSchema.optional(),
      limit: TeamPageLimitSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("watch"),
      leadId: TeamAgentIdSchema,
      includeAssignments: IncludeAssignmentsSchema,
    })
    .strict(),
  z.object({ op: z.literal("unwatch"), leadId: TeamAgentIdSchema }).strict(),
  z.object({ op: z.literal("presets") }).strict(),
  z
    .object({
      op: z.literal("savePreset"),
      id: z.uuid().optional(),
      name: TeamNameSchema,
      setup: TeamSetupSchema,
      expectedRevision: RevisionSchema,
    })
    .strict(),
  z
    .object({ op: z.literal("deletePreset"), id: z.uuid(), expectedRevision: RevisionSchema })
    .strict(),
  z
    .object({
      op: z.literal("sendMessage"),
      leadId: TeamAgentIdSchema,
      to: z.union([z.literal("lead"), z.literal("all"), TeamAgentIdSchema]),
      text: TeamMessageTextSchema,
      urgent: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("setNote"),
      leadId: TeamAgentIdSchema,
      key: z.string().trim().min(1).max(80),
      value: TeamNoteValueSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("deleteNote"),
      leadId: TeamAgentIdSchema,
      key: z.string().trim().min(1).max(80),
    })
    .strict(),
]);
export const TeamResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("team"), team: TeamViewSchema.nullable() }).strict(),
  z
    .object({
      kind: z.literal("presets"),
      revision: RevisionSchema,
      presets: z.array(TeamPresetSchema),
    })
    .strict(),
  z.object({ kind: z.literal("activity"), activity: TeamActivitySchema }).strict(),
  z.object({ kind: z.literal("ack") }).strict(),
]);
export type TeamRequest = z.output<typeof TeamRequestSchema>;
export type TeamResult = z.output<typeof TeamResultSchema>;
export type TeamPresetLibrary = Extract<TeamResult, { kind: "presets" }>;

export const TEAM_PLUGIN_CAPABILITIES = {
  get: "agents.events",
  watch: "agents.events",
  unwatch: "agents.events",
  activity: "agents.events",
  pause: "agents.prompt",
  resume: "agents.prompt",
  stop: "agents.prompt",
  cancelWorker: "agents.prompt",
  sendMessage: "agents.prompt",
  setNote: "agents.prompt",
  deleteNote: "agents.prompt",
} as const satisfies Partial<Record<TeamRequest["op"], string>>;

export const AgentTeamRequestMessageSchema = z.object({
  type: z.literal("agent.team.request"),
  requestId: z.string(),
  // Legacy daemons ignore unknown envelope fields; older clients omit this one.
  supportsAwaitingUser: z.literal(true).optional(),
  supportsWorkerSpeed: z.literal(true).optional(),
  supportsWorkerProfileName: z.literal(true).optional(),
  input: TeamRequestSchema,
});
export const AgentTeamResponseMessageSchema = z.object({
  type: z.literal("agent.team.response"),
  payload: z.object({
    requestId: z.string(),
    result: TeamResultSchema.nullable(),
    error: z.string().nullable(),
  }),
});
export const AgentTeamChangedMessageSchema = z.object({
  type: z.literal("agent.team.changed"),
  payload: z.object({ leadId: TeamAgentIdSchema, revision: RevisionSchema }),
});
