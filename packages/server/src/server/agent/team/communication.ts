import { randomUUID } from "node:crypto";
import {
  TEAM_USER_SENDER_ID,
  TeamAgentIdSchema,
  type TeamActivity,
  type TeamMessage,
} from "@omp-desktop/protocol/agent-team";
import { z } from "zod";
import type { TeamService } from "./service.js";
import type { TeamCycle, TeamState } from "./store.js";

const MAX_MESSAGES = 256;
const MAX_NOTES = 64;
const MAX_PAGE_SIZE = 20;
const KeySchema = z.string().min(1).max(80);
const PageSchema = z
  .object({
    after: z
      .int()
      .nonnegative()
      .nullable()
      .transform((value) => value ?? undefined)
      .optional()
      .describe("The previous mailbox nextCursor. Omit or pass null to read from the beginning."),
    limit: z
      .int()
      .min(1)
      .max(MAX_PAGE_SIZE)
      .nullable()
      .transform((value) => value ?? undefined)
      .optional()
      .describe(`Maximum messages to return. Omit or pass null for ${MAX_PAGE_SIZE}.`),
  })
  .strict();

export const TeamSendMessageSchema = z
  .object({
    key: z.string().trim().min(1).max(80),
    to: z.union([z.literal("lead"), z.literal("all"), TeamAgentIdSchema]),
    urgent: z
      .boolean()
      .nullable()
      .transform((value) => value ?? undefined)
      .optional()
      .describe(
        'Omit or pass null for an ordinary message. Only Workers sending to "lead" may use true.',
      ),
    text: z
      .string()
      .trim()
      .min(1)
      .refine((value) => Buffer.byteLength(value) <= 2048, {
        message: "A Team message may contain at most 2048 UTF-8 bytes",
      }),
  })
  .strict();

const NoteValueSchema = z
  .string()
  .min(1)
  .refine((value) => Buffer.byteLength(value) <= 4096, {
    message: "A Team note may contain at most 4096 UTF-8 bytes",
  });

export const TeamReadMailboxSchema = PageSchema;

const UnusedNoteFieldSchema = z.null().optional();

export const TeamNotesSchema = z.discriminatedUnion("action", [
  z
    .object({ action: z.literal("list"), key: UnusedNoteFieldSchema, value: UnusedNoteFieldSchema })
    .strict(),
  z.object({ action: z.literal("get"), key: KeySchema, value: UnusedNoteFieldSchema }).strict(),
  z
    .object({
      action: z.literal("set"),
      key: KeySchema,
      value: NoteValueSchema,
    })
    .strict(),
  z.object({ action: z.literal("delete"), key: KeySchema, value: UnusedNoteFieldSchema }).strict(),
]);

// OMP's host tool adapter needs named properties on the root object.
// Keep the action-specific validation in TeamNotesSchema.
export const TeamNotesToolParameters = z.toJSONSchema(
  z
    .object({
      action: z.enum(TeamNotesSchema.options.map(({ shape }) => shape.action.value)),
      key: KeySchema.nullish().describe(
        'Required for "get", "set", and "delete". Omit or pass null for "list".',
      ),
      value: NoteValueSchema.nullish().describe(
        'Required for "set". Omit or pass null for all other actions.',
      ),
    })
    .strict(),
  { target: "draft-07", io: "input" },
);

type StoredMessage = TeamCycle["messages"][number];
type PageInput = z.output<typeof PageSchema>;

/** Keep persisted idempotency keys out of both model responses and Desktop activity. */
function projectMessage({
  seq,
  senderId,
  to,
  recipients,
  text,
  urgent,
}: StoredMessage): TeamMessage {
  return { seq, senderId, to, recipients, text, ...(urgent ? { urgent } : {}) };
}

function pageMessages(
  messages: readonly StoredMessage[],
  { after = 0, limit = MAX_PAGE_SIZE }: PageInput,
  recipientId?: string,
): Pick<TeamActivity, "messages" | "nextCursor" | "hasMore"> {
  const page: TeamMessage[] = [];
  let hasMore = false;
  for (const message of messages) {
    if (
      message.seq <= after ||
      (recipientId !== undefined && !message.recipients.includes(recipientId))
    )
      continue;
    if (page.length === limit) {
      hasMore = true;
      break;
    }
    page.push(projectMessage(message));
  }
  return { messages: page, nextCursor: page.at(-1)?.seq ?? null, hasMore };
}

function orderedNotes(cycle: TeamCycle): TeamCycle["notes"] {
  return [...cycle.notes].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** Bind authorization before any filesystem wait; an old call must not inherit a new turn. */
function bindActor(service: TeamService, leadId: string, agentId: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const isLead = leadId === agentId;
  const leadToken = isLead ? service.getLeadToken(leadId) : undefined;
  const ticket = isLead ? undefined : service.getWorkerTicket(agentId);
  if (isLead ? !leadToken : !ticket || ticket.leadId !== leadId) {
    throw new Error("This Team member does not have an active turn");
  }
  return (state: TeamState | null): TeamCycle => {
    signal?.throwIfAborted();
    if (
      isLead
        ? service.getLeadToken(leadId) !== leadToken
        : !service.hasWorkerTicket(agentId, ticket)
    ) {
      throw new Error("This Team turn is no longer active");
    }
    const cycle = service.authorizeActor(state?.cycle ?? null, leadId, agentId);
    if (
      !isLead &&
      !cycle.workers.some(
        (worker) =>
          worker.id === agentId &&
          worker.attempt === ticket?.attempt &&
          (worker.phase === "starting" || worker.phase === "running"),
      )
    )
      throw new Error("This Team attempt is no longer active");
    return cycle;
  };
}

function resolveRecipients(
  cycle: TeamCycle,
  leadId: string,
  senderId: string,
  to: TeamMessage["to"],
): string[] {
  if (to === "all") {
    const recipients = senderId === leadId ? [] : [leadId];
    for (const worker of cycle.workers) {
      if (worker.id !== senderId && worker.phase !== "canceled") recipients.push(worker.id);
    }
    if (recipients.length === 0)
      throw new Error("No teammates are available to receive this message");
    return recipients;
  }
  const recipient = to === "lead" ? leadId : to;
  if (recipient === senderId) throw new Error("A Team message cannot be sent to yourself");
  if (to !== "lead" && !cycle.workers.some(({ id, phase }) => id === to && phase !== "canceled")) {
    throw new Error("The recipient is not available in this Team cycle");
  }
  return [recipient];
}

export async function sendTeamMessage(
  service: TeamService,
  leadId: string,
  agentId: string,
  input: z.output<typeof TeamSendMessageSchema>,
  signal?: AbortSignal,
): Promise<{ message: TeamMessage }> {
  const authorize = bindActor(service, leadId, agentId, signal);
  const { key, to, text, urgent = false } = input;
  if (urgent && (to !== "lead" || agentId === leadId))
    throw new Error("Only a Worker can send an urgent notification directly to the Team leader");
  let message!: StoredMessage;
  let deliver = false;
  await service.update(leadId, (draft) => {
    const cycle = authorize(draft);
    const existing = cycle.messages.find(
      (message) => message.senderId === agentId && message.key === key,
    );
    if (existing) {
      if (existing.to !== to || existing.text !== text || Boolean(existing.urgent) !== urgent)
        throw new Error("Team message key already used with different content");
      message = existing;
      return false;
    }
    if (cycle.messages.length >= MAX_MESSAGES) throw new Error("Team message limit reached");
    const recipients = resolveRecipients(cycle, leadId, agentId, to);
    const seq = (cycle.messages.at(-1)?.seq ?? 0) + 1;
    message = { key, seq, senderId: agentId, to, recipients, text, ...(urgent ? { urgent } : {}) };
    cycle.messages.push(message);
    deliver = urgent;
    return true;
  });
  if (deliver) service.kick(leadId);
  return { message: projectMessage(message) };
}

export async function readTeamMailbox(
  service: TeamService,
  leadId: string,
  agentId: string,
  input: z.output<typeof TeamReadMailboxSchema>,
  signal?: AbortSignal,
) {
  const authorize = bindActor(service, leadId, agentId, signal);
  const cycle = authorize(await service.store.read(leadId));
  return { cycle: cycle.number, ...pageMessages(cycle.messages, input, agentId) };
}

export async function readWriteTeamNotes(
  service: TeamService,
  leadId: string,
  agentId: string,
  input: z.output<typeof TeamNotesSchema>,
  signal?: AbortSignal,
) {
  const authorize = bindActor(service, leadId, agentId, signal);
  if (input.action === "list" || input.action === "get") {
    const cycle = authorize(await service.store.read(leadId));
    if (input.action === "list") return { notes: orderedNotes(cycle) };
    return { note: cycle.notes.find(({ key }) => key === input.key) ?? null };
  }
  let deleted = false;
  await service.update(leadId, (draft) => {
    const cycle = authorize(draft);
    const index = cycle.notes.findIndex(({ key }) => key === input.key);
    if (input.action === "delete") {
      if (index < 0) return false;
      cycle.notes.splice(index, 1);
      deleted = true;
      return true;
    }
    if (index >= 0) {
      if (cycle.notes[index].value === input.value) return false;
      cycle.notes[index].value = input.value;
      return true;
    }
    if (cycle.notes.length >= MAX_NOTES) throw new Error("Team note limit reached");
    cycle.notes.push({ key: input.key, value: input.value });
    return true;
  });
  return input.action === "delete" ? { deleted } : { note: { key: input.key, value: input.value } };
}


function requireCollaborativeCycle(state: TeamState | null): TeamCycle {
  const cycle = state?.cycle;
  if (!cycle || cycle.phase === "completed" || cycle.phase === "stopped") {
    throw new Error("Team collaboration requires an active or paused Team cycle");
  }
  return cycle;
}

export async function sendUserTeamMessage(
  service: TeamService,
  leadId: string,
  input: { to: TeamMessage["to"]; text: string; urgent?: boolean },
): Promise<TeamActivity> {
  const text = input.text.trim();
  if (!text) throw new Error("Team message cannot be empty");
  if (Buffer.byteLength(text) > 2048) {
    throw new Error("A Team message may contain at most 2048 UTF-8 bytes");
  }
  const urgent = input.urgent ?? input.to === "lead";
  let wakeLead = false;
  let cycleNumber = 0;
  await service.update(leadId, (draft) => {
    const cycle = requireCollaborativeCycle(draft);
    if (cycle.messages.length >= MAX_MESSAGES) throw new Error("Team message limit reached");
    const recipients = resolveRecipients(cycle, leadId, TEAM_USER_SENDER_ID, input.to);
    if (urgent && !recipients.includes(leadId)) {
      throw new Error("Urgent user messages must include the Team leader");
    }
    const seq = (cycle.messages.at(-1)?.seq ?? 0) + 1;
    cycle.messages.push({
      key: `user:${randomUUID()}`,
      seq,
      senderId: TEAM_USER_SENDER_ID,
      to: input.to,
      recipients,
      text,
      ...(urgent ? { urgent: true } : {}),
    });
    cycleNumber = cycle.number;
    wakeLead = urgent && cycle.phase === "running";
    return true;
  });
  if (wakeLead) service.kick(leadId);
  return getTeamActivity(service, leadId, cycleNumber, {});
}

export async function setUserTeamNote(
  service: TeamService,
  leadId: string,
  input: { key: string; value: string },
): Promise<TeamActivity> {
  const key = KeySchema.parse(input.key.trim());
  const value = NoteValueSchema.parse(input.value);
  let cycleNumber = 0;
  await service.update(leadId, (draft) => {
    const cycle = requireCollaborativeCycle(draft);
    cycleNumber = cycle.number;
    const index = cycle.notes.findIndex((note) => note.key === key);
    if (index >= 0) {
      if (cycle.notes[index]!.value === value) return false;
      cycle.notes[index]!.value = value;
      return true;
    }
    if (cycle.notes.length >= MAX_NOTES) throw new Error("Team note limit reached");
    cycle.notes.push({ key, value });
    return true;
  });
  return getTeamActivity(service, leadId, cycleNumber, {});
}

export async function deleteUserTeamNote(
  service: TeamService,
  leadId: string,
  keyInput: string,
): Promise<TeamActivity> {
  const key = KeySchema.parse(keyInput.trim());
  let cycleNumber = 0;
  await service.update(leadId, (draft) => {
    const cycle = requireCollaborativeCycle(draft);
    cycleNumber = cycle.number;
    const index = cycle.notes.findIndex((note) => note.key === key);
    if (index < 0) return false;
    cycle.notes.splice(index, 1);
    return true;
  });
  return getTeamActivity(service, leadId, cycleNumber, {});
}
/** Desktop activity can read all recipients, but only for its requested current or historical cycle. */
export async function getTeamActivity(
  service: TeamService,
  leadId: string,
  cycleNumber: number,
  page: PageInput,
): Promise<TeamActivity> {
  const state = await service.store.read(leadId);
  if (!state) throw new Error("Unknown Team cycle");
  const cycle = await service.store.readCycle(state, cycleNumber);
  return { cycle: cycle.number, ...pageMessages(cycle.messages, page), notes: orderedNotes(cycle) };
}
