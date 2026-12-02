import { z } from "zod";
import {
  TeamAgentIdSchema,
  TeamCheckpointSchema,
  TeamReviewReportSchema,
} from "@omp-desktop/protocol/agent-team";
import type { PaseoToolCatalog, PaseoToolDefinition } from "../tools/types.js";
import type { TeamService } from "./service.js";
import { teamDispatchSchema } from "./scheduler.js";
import type { TeamWorker } from "./store.js";
import {
  TeamNotesSchema,
  TeamNotesToolParameters,
  TeamReadMailboxSchema,
  TeamSendMessageSchema,
  readTeamMailbox,
  readWriteTeamNotes,
  sendTeamMessage,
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
    "Inspect Team status and review gate. Dispatchers also see Worker profiles and routing policy. Get a complete result by Worker ID.",
    z
      .object({
        workerId: TeamAgentIdSchema.optional(),
        after: z.int().nonnegative().optional(),
      })
      .strict(),
    async ({ workerId, after = 0 }) => {
      const state = await service.store.read(leadId);
      const cycle = service.authorizeActor(state?.cycle ?? null, leadId, agentId);
      const worker = workerId
        ? cycle.workers.find((candidate) => candidate.id === workerId)
        : undefined;
      if (workerId && !worker) throw new Error("Worker does not belong to this Team cycle");
      const rows = await service.project(state!);
      const visible = rows.cycle!.workers;
      return {
        leadId,
        cycle: cycle.number,
        reviewGate: rows.cycle!.reviewGate,
        ...(canDelegate && {
          modelRouting: state!.setup.modelRouting,
          routingPolicy:
            state!.setup.modelRouting === "score"
              ? (state!.setup.routingPolicy ?? "balanced")
              : null,
          profiles: state!.setup.workers,
        }),
        workers: worker
          ? visible.filter((item) => item.id === worker.id)
          : visible.slice(after, after + 16),
        nextCursor: !worker && visible.length > after + 16 ? after + 16 : null,
      };
    },
  );
  define(
    "team_send_message",
    'Send a private or broadcast message. Ordinary messages do not start or interrupt turns. A Worker can set urgent:true only when sending directly to "lead"; it wakes the leader once idle.',
    TeamSendMessageSchema,
    (input, signal) => sendTeamMessage(service, leadId, agentId, input, signal),
  );
  define(
    "team_read_mailbox",
    "Read messages addressed to you. Omit limit for up to 20 messages; when hasMore is true, pass nextCursor as after.",
    TeamReadMailboxSchema,
    (input, signal) => readTeamMailbox(service, leadId, agentId, input, signal),
  );
  define(
    "team_notes",
    'Manage shared notes: use {"action":"list"} to list them. "get" and "delete" require key; "set" requires key and value.',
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
      'Queue bounded assignments and use previous Worker IDs for dependencies. If score routing is enabled, use profileId "auto" with difficulty; otherwise choose an explicit profile ID, or omit it with a single profile. For independent review the leader sets role "reviewer", distinct reviewFocus and files:[]. Direct Workers may delegate one layer, constrained to their own scope.',
      teamDispatchSchema,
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
      "team_finish",
      "After verifying the Worker's results, finish the Team cycle. Completion is committed only when your current turn ends successfully.",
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
    define(
      "team_list_approvals",
      "List pending Team approvals. Only entries in the lead stage are eligible for your decision.",
      z.object({}).strict(),
      async () => {
        const state = await service.store.read(leadId);
        const cycle = service.authorizeActor(state?.cycle ?? null, leadId, agentId);
        return service.approvals.list(leadId, cycle.number);
      },
    );
    define(
      "team_resolve_approval",
      "Resolve a preauthorized command once. Deny if unnecessary; escalate if authorization or intent is unclear.",
      z
        .object({
          requestId: z.string().min(1).max(128),
          decision: z.enum(["approve", "deny", "escalate"]),
          reason: boundedText(512),
        })
        .strict(),
      async ({ requestId, decision }) => {
        const token = service.getLeadToken(leadId);
        if (!token) throw new Error("The Team leader has no active turn");
        const state = await service.store.read(leadId);
        const cycle = service.authorizeActor(state?.cycle ?? null, leadId, agentId);
        await service.approvals.leadDecision(leadId, cycle.number, token, requestId, decision);
        return { requestId, decision };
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
