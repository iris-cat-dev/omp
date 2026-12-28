import { z } from "zod";
import {
  TEAM_MAILBOX_PAGE_SIZE,
  TEAM_MESSAGE_MAX_BYTES,
  TEAM_NOTE_LIMIT,
  TEAM_NOTE_MAX_BYTES,
  TEAM_SHARED_MESSAGE_LIMIT,
  TeamAgentIdSchema,
  TeamCheckpointSchema,
  TeamReviewReportSchema,
} from "@omp-desktop/protocol/agent-team";
import type { PaseoToolCatalog, PaseoToolDefinition } from "../tools/types.js";
import type { TeamService } from "./service.js";
import { teamDispatchSchema, teamWorkerDispatchSchema } from "./scheduler.js";
import type { TeamWorker } from "./store.js";
import {
  TeamNotesSchema,
  TeamNotesToolParameters,
  TeamReadMailboxSchema,
  TeamSendMessageSchema,
  readTeamMailbox,
  readWriteTeamNotes,
  sendTeamMessage,
  teamCommunicationCapacity,
} from "./communication.js";

function boundedText(maxBytes: number) {
  return z
    .string()
    .trim()
    .min(1)
    .refine((text) => Buffer.byteLength(text) <= maxBytes, `Text exceeds ${maxBytes} bytes`);
}

export function createTeamToolCatalog(
  service: TeamService,
  leadId: string,
  agentId: string,
  worker?: TeamWorker,
): PaseoToolCatalog {
  const isLead = agentId === leadId;
  const canDelegate = isLead || (worker && !worker.parentWorkerId && worker.role !== "reviewer");
  const tools = new Map<string, PaseoToolDefinition>();
  const define = <T>(
    name: string,
    description: string,
    schema: z.ZodType<T>,
    execute: (input: T, signal?: AbortSignal) => Promise<unknown>,
    inputJsonSchema?: PaseoToolDefinition["inputJsonSchema"],
  ): void => {
    tools.set(name, {
      name,
      description,
      inputSchema: schema,
      inputJsonSchema,
      async handler(input, context) {
        context.signal?.throwIfAborted();
        const data = await execute(schema.parse(input), context.signal);
        return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
      },
    });
  };
  define(
    "team_list",
    "Call with {} to inspect Team status, remaining message and note capacity, the review gate, and the first page of Workers. Dispatchers also see profiles with optional speed defaults and modelRouting. Only effectiveSpeed confirms a Worker speed. Pass a real workerId from this Team cycle only to get that Worker's details.",
    z
      .object({
        workerId: TeamAgentIdSchema.nullish().describe(
          "A real Worker ID returned by team_list or team_dispatch for this cycle. Omit or pass null to list Workers.",
        ),
        after: z
          .int()
          .nonnegative()
          .nullish()
          .describe("Use the previous team_list nextCursor. Omit or pass null for the first page."),
      })
      .strict(),
    async ({ workerId, after }) => {
      const state = await service.store.read(leadId);
      const cycle = service.authorizeActor(state?.cycle ?? null, leadId, agentId);
      if (workerId != null && !cycle.workers.some((candidate) => candidate.id === workerId))
        throw new Error(
          "Worker does not belong to this Team cycle. Omit workerId to inspect Team status, profiles, and all Workers.",
        );
      const offset = after ?? 0;
      const rows = await service.project(state!);
      const visible = rows.cycle!.workers;
      return {
        leadId,
        cycle: cycle.number,
        capacity: teamCommunicationCapacity(cycle),
        reviewGate: rows.cycle!.reviewGate,
        ...(canDelegate && {
          modelRouting: state!.setup.modelRouting,
          routingPolicy:
            state!.setup.modelRouting === "score"
              ? (state!.setup.routingPolicy ?? "balanced")
              : null,
          reviewerName: state!.setup.reviewerName ?? null,
          reviewerProvider: state!.setup.reviewerProvider ?? null,
          reviewerModelId: state!.setup.reviewerModelId ?? null,
          reviewerThinkingOptionId: state!.setup.reviewerThinkingOptionId ?? null,
          profiles: state!.setup.workers,
        }),
        workers:
          workerId != null
            ? visible.filter((item) => item.id === workerId)
            : visible.slice(offset, offset + 16),
        nextCursor: workerId == null && visible.length > offset + 16 ? offset + 16 : null,
      };
    },
  );
  define(
    "team_send_message",
    `Send a private or broadcast message (text: up to ${TEAM_MESSAGE_MAX_BYTES} UTF-8 bytes). The cycle has ${TEAM_SHARED_MESSAGE_LIMIT} shared slots; check team_list for remaining capacity. Summarize long reports and reference the original instead of splitting them. Retry identical content with the same key. Omit urgent or pass null for an ordinary message, which does not start or interrupt turns. A Worker can set urgent:true only when sending directly to "lead"; it wakes the Lead once idle.`,
    TeamSendMessageSchema,
    (input, signal) => sendTeamMessage(service, leadId, agentId, input, signal),
  );
  define(
    "team_read_mailbox",
    `Read messages addressed to you. Call with {} for the first page, or pass null for after. When hasMore is true, pass nextCursor as after. Positive limit values are capped at ${TEAM_MAILBOX_PAGE_SIZE}, also the default for omitted or null limit. Reading does not free message slots.`,
    TeamReadMailboxSchema,
    (input, signal) => readTeamMailbox(service, leadId, agentId, input, signal),
  );
  define(
    "team_notes",
    `Manage up to ${TEAM_NOTE_LIMIT} shared note keys per cycle. "list" needs neither key nor value; "get" and "delete" require key but not value; "set" requires both key and value (up to ${TEAM_NOTE_MAX_BYTES} UTF-8 bytes). Update an existing key even when full. Omit unused fields or pass null.`,
    TeamNotesSchema,
    (input, signal) => readWriteTeamNotes(service, leadId, agentId, input, signal),
    TeamNotesToolParameters,
  );
  if (worker) {
    define(
      "team_checkpoint",
      "Persist your latest progress, next steps, and blocker (null when none) for team handoff and recovery.",
      TeamCheckpointSchema,
      (checkpoint, signal) => service.saveCheckpoint(leadId, agentId, checkpoint, signal),
    );
    if (worker.role === "reviewer") {
      define(
        "team_submit_review",
        "Submit one independent pass or block verdict with concrete evidence about this delivery revision.",
        TeamReviewReportSchema,
        (report, signal) => service.submitReview(leadId, agentId, report, signal),
      );
    }
  }
  if (canDelegate) {
    define(
      "team_dispatch",
      'Queue bounded assignments as objects, using previously returned Worker IDs for dependencies. Set files to checkout-relative write paths such as "src/index.ts", not absolute paths from native file tools; use files: [] for read-only work. Call team_list with {} for profiles and modelRouting. Use a real profileId from profiles, or omit it or pass null if there is only one profile. Use profileId "auto" with difficulty only if modelRouting is "score". ' +
        (isLead
          ? 'Each assignment may override speed (standard, fast, ultrafast); otherwise use its profile default or retain native behavior if unset. Acceleration may cost more. Only the Lead can assign independent review: set role to "reviewer", a distinct reviewFocus, and files: []. If a dedicated Reviewer is configured, omit profileId or pass null. For ordinary work, omit role and reviewFocus.'
          : "Direct Workers may delegate one layer within their own assignment's file scope and readOnly constraints. Omit role and reviewFocus; only the Lead can assign independent review."),
      isLead ? teamDispatchSchema : teamWorkerDispatchSchema,
      async ({ assignments }, signal) => ({
        assignments: await service.dispatch(leadId, assignments, agentId, signal),
      }),
    );
    define(
      "team_followup",
      "Send a new assignment to a settled Worker you assigned, retaining its model and transcript.",
      z
        .object({
          workerId: TeamAgentIdSchema,
          key: z.string().trim().min(1).max(80),
          assignment: boundedText(8192),
        })
        .strict(),
      ({ workerId, key, assignment }, signal) =>
        service.followup(leadId, workerId, key, assignment, agentId, signal),
    );
    define(
      "team_cancel_worker",
      "Cancel a Worker and its delegated tasks without stopping the rest of the Team. Non-leaders may only cancel their own children.",
      z
        .object({
          workerId: TeamAgentIdSchema,
        })
        .strict(),
      async ({ workerId }, signal) => {
        await service.cancelWorker(leadId, workerId, agentId, signal);
        return { workerId, canceled: true };
      },
    );
  }
  if (isLead) {
    define(
      "team_wait_for_user",
      "Call with {} when all Workers have settled and you need the user's confirmation, decision, information, or an external action before continuing. State what is needed in your final reply; the next user message resumes this cycle. This is not completion and does not require independent reviews.",
      z.object({}).strict(),
      async (_input, signal) => {
        await service.waitForUser(leadId, signal);
        return { pending: true };
      },
    );
    define(
      "team_finish",
      "Finish the final Team delivery after verifying results and satisfying the review gate, if enabled. Completion is committed only when your current turn ends successfully. Use team_wait_for_user instead for an intermediate decision.",
      z
        .object({
          summary: boundedText(4096),
        })
        .strict(),
      async ({ summary }) => {
        await service.finish(leadId, summary);
        return { pending: true };
      },
    );
  }
  return {
    tools,
    getTool: (name) => tools.get(name),
    async executeTool(name, input, context = {}) {
      const tool = tools.get(name);
      if (!tool) throw new Error(`Unknown Team tool: ${name}`);
      return tool.handler(input, context);
    },
  };
}
