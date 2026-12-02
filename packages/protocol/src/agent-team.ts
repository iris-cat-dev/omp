import { z } from "zod";

export const TEAM_WORKER_LABEL = "omp.team.worker";
export const TEAM_SETUP_FEATURE_ID = "team_setup";
export const TeamAgentIdSchema = z.guid();
export const TeamNameSchema = z.string().trim().min(1).max(80);
const ModelIdSchema = z.string().min(1);
const CycleNumberSchema = z.int().positive();
const RevisionSchema = z.int().nonnegative();
const CursorSchema = z.int().nonnegative();
export const TeamProfileSchema = z
  .object({
    id: z.uuid(),
    name: TeamNameSchema,
    modelId: ModelIdSchema.nullable(),
  })
  .strict();

export const TeamSetupSchema = z
  .object({
    workers: z.array(TeamProfileSchema).min(1).max(8),
    maxParallel: z.int().min(1).max(8).default(3),
    modelRouting: z.enum(["manual", "score"]).default("manual"),
  })
  .strict()
  .superRefine(({ workers }, ctx) => {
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
  });

export type TeamSetup = z.output<typeof TeamSetupSchema>;
export type TeamProfile = z.output<typeof TeamProfileSchema>;
export function defaultTeamSetup(): TeamSetup {
  return {
    workers: [{ id: "00000000-0000-4000-8000-000000000001", name: "Worker", modelId: null }],
    maxParallel: 3,
    modelRouting: "manual",
  };
}

export const TeamPresetSchema = z
  .object({ id: z.uuid(), name: TeamNameSchema, setup: TeamSetupSchema })
  .strict();
export const TeamPhaseSchema = z.enum([
  "ready",
  "running",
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
    .object({ kind: z.literal("score"), difficulty: TeamDifficultySchema, score: z.number() })
    .strict(),
]);
export type TeamPreset = z.output<typeof TeamPresetSchema>;
export type TeamPhase = z.output<typeof TeamPhaseSchema>;
export type TeamWorkerPhase = z.output<typeof TeamWorkerPhaseSchema>;
export type TeamDifficulty = z.output<typeof TeamDifficultySchema>;
export type TeamApprovalStage = z.output<typeof TeamApprovalStageSchema>;
export type TeamModelSelection = z.output<typeof TeamModelSelectionSchema>;

export const TeamWorkerViewSchema = z
  .object({
    id: TeamAgentIdSchema,
    name: z.string(),
    modelId: ModelIdSchema,
    modelSelection: TeamModelSelectionSchema,
    phase: TeamWorkerPhaseSchema,
    waitingReason: z.string().nullable(),
    summary: z.string().nullable(),
    error: z.string().nullable(),
    approvalStage: TeamApprovalStageSchema.nullable(),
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

export const TeamMessageSchema = z
  .object({
    seq: z.int().positive(),
    senderId: TeamAgentIdSchema,
    to: z.union([z.literal("lead"), z.literal("all"), TeamAgentIdSchema]),
    recipients: z.array(TeamAgentIdSchema),
    text: z.string(),
  })
  .strict();
export const TeamNoteSchema = z.object({ key: z.string(), value: z.string() }).strict();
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

export const TeamRequestSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("get"),
      leadId: TeamAgentIdSchema,
      cycle: CycleNumberSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("setup"),
      leadId: TeamAgentIdSchema,
      setup: TeamSetupSchema,
      expectedRevision: RevisionSchema,
    })
    .strict(),
  z.object({ op: z.literal("pause"), leadId: TeamAgentIdSchema }).strict(),
  z.object({ op: z.literal("resume"), leadId: TeamAgentIdSchema }).strict(),
  z.object({ op: z.literal("stop"), leadId: TeamAgentIdSchema }).strict(),
  z
    .object({
      op: z.literal("cancelWorker"),
      leadId: TeamAgentIdSchema,
      workerId: TeamAgentIdSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("activity"),
      leadId: TeamAgentIdSchema,
      cycle: CycleNumberSchema,
      after: CursorSchema.optional(),
      limit: z.int().min(1).max(20).optional(),
    })
    .strict(),
  z.object({ op: z.literal("watch"), leadId: TeamAgentIdSchema }).strict(),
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
]);
export type TeamRequest = z.output<typeof TeamRequestSchema>;
export type TeamResult = z.output<typeof TeamResultSchema>;
export type TeamPresetLibrary = Extract<TeamResult, { kind: "presets" }>;

export const AgentTeamRequestMessageSchema = z.object({
  type: z.literal("agent.team.request"),
  requestId: z.string(),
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
