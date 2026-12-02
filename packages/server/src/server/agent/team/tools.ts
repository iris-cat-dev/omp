import { z } from "zod";
import { TeamAgentIdSchema } from "@omp-desktop/protocol/agent-team";
import type { PaseoToolCatalog, PaseoToolDefinition } from "../tools/types.js";
import type { TeamService } from "./service.js";
import { teamDispatchSchema } from "./scheduler.js";
import {
  TeamNotesSchema,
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
): PaseoToolCatalog {
  const tools = new Map<string, PaseoToolDefinition>();
  const define = <T>(
    name: string,
    description: string,
    schema: z.ZodType<T>,
    execute: (input: T, signal?: AbortSignal) => Promise<unknown>,
  ): void => {
    tools.set(name, {
      name,
      description,
      inputSchema: schema,
      async handler(input, context) {
        context.signal?.throwIfAborted();
        const data = await execute(schema.parse(input), context.signal);
        return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
      },
    });
  };
  define(
    "team_list",
    "View work and selected models for your active Team cycle. Get a complete result by Worker ID.",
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
        workers: worker
          ? visible.filter((item) => item.id === worker.id)
          : visible.slice(after, after + 16),
        nextCursor: !worker && visible.length > after + 16 ? after + 16 : null,
      };
    },
  );
  define(
    "team_send_message",
    "Send a private or broadcast message to active Team members. Messages do not start or steer turns.",
    TeamSendMessageSchema,
    (input, signal) => sendTeamMessage(service, leadId, agentId, input, signal),
  );
  define(
    "team_read_mailbox",
    "Read messages addressed to you in the active Team cycle.",
    TeamReadMailboxSchema,
    (input, signal) => readTeamMailbox(service, leadId, agentId, input, signal),
  );
  define(
    "team_notes",
    "Read, write, or remove a shared note for this Team cycle.",
    TeamNotesSchema,
    (input, signal) => readWriteTeamNotes(service, leadId, agentId, input, signal),
  );
  if (agentId === leadId) {
    define(
      "team_dispatch",
      "Queue a batch of Worker assignments. Select a configured profile UUID, or auto with difficulty when score routing is enabled. Use only dependencies already returned by the Team, paths relative to this checkout, and readOnly with no paths for reviewing without edits.",
      teamDispatchSchema,
      async ({ assignments }) => ({ assignments: await service.dispatch(leadId, assignments) }),
    );
    define(
      "team_followup",
      "Send a new assignment to a settled Worker in this cycle, retaining its model and transcript.",
      z
        .object({
          workerId: TeamAgentIdSchema,
          key: z.string().trim().min(1).max(80),
          assignment: boundedText(8192),
        })
        .strict(),
      ({ workerId, key, assignment }) => service.followup(leadId, workerId, key, assignment),
    );
    define(
      "team_cancel_worker",
      "Cancel one Worker in this cycle without stopping the rest of the Team.",
      z
        .object({
          workerId: TeamAgentIdSchema,
        })
        .strict(),
      async ({ workerId }) => {
        await service.cancelWorker(leadId, workerId, true);
        return { workerId, canceled: true };
      },
    );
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
