import { randomUUID } from "node:crypto";
import {
  TEAM_CYCLE_MESSAGE_LIMIT,
  TEAM_MAILBOX_PAGE_SIZE,
  TEAM_NOTE_LIMIT,
  TEAM_NOTE_MAX_BYTES,
  TEAM_SHARED_MESSAGE_LIMIT,
  TEAM_USER_MESSAGE_RESERVE,
  TEAM_USER_SENDER_ID,
  TeamAgentIdSchema,
  TeamMessageTextSchema,
  TeamNoteValueSchema,
  TeamPageLimitSchema,
  type TeamActivity,
  type TeamMessage,
} from "@omp-desktop/protocol/agent-team";
import { z } from "zod";
import type { TeamService } from "./service.js";
import type { TeamCycle, TeamState } from "./store.js";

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
    limit: TeamPageLimitSchema.nullable()
      .transform((value) => value ?? undefined)
      .optional()
      .describe(
        `Positive page size. Omit or pass null for ${TEAM_MAILBOX_PAGE_SIZE}; larger values are capped at ${TEAM_MAILBOX_PAGE_SIZE}.`,
      ),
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
    text: TeamMessageTextSchema,
  })
  .strict();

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
      value: TeamNoteValueSchema,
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
      value: TeamNoteValueSchema.nullish().describe(
        `Required for "set" (at most ${TEAM_NOTE_MAX_BYTES} UTF-8 bytes). Omit or pass null for all other actions.`,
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
  { after = 0, limit = TEAM_MAILBOX_PAGE_SIZE }: PageInput,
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
  return [...cycle.notes].sort((a, b) => {
    if (a.key === b.key) return 0;
    return a.key < b.key ? -1 : 1;
  });
}

const messageAdvice = "Reading the mailbox does not free space. Use shared notes or a new cycle.";
const noteAdvice = "Update an existing key or delete an obsolete note before adding a new key.";

function capacity(used: number, limit: number, advice: string) {
  const remaining = limit - used;
  return { used, limit, remaining, ...(remaining <= limit / 10 && { warning: advice }) };
}

export function teamCommunicationCapacity(cycle: TeamCycle) {
  const shared = Math.min(cycle.messages.length, TEAM_SHARED_MESSAGE_LIMIT);
  return {
    messages: capacity(shared, TEAM_SHARED_MESSAGE_LIMIT, messageAdvice),
    userMessageReserve: TEAM_USER_MESSAGE_RESERVE - (cycle.messages.length - shared),
    noteKeys: capacity(cycle.notes.length, TEAM_NOTE_LIMIT, noteAdvice),
  };
}

function requireMessageSpace(cycle: TeamCycle, limit: number) {
  if (cycle.messages.length >= limit) {
    throw new Error(
      `Team cycle message quota exhausted (${cycle.messages.length} messages, limit: ${limit}). Shorter text will not help. ${messageAdvice}`,
    );
  }
}

function setNote(cycle: TeamCycle, key: string, value: string): boolean {
  const existing = cycle.notes.find((note) => note.key === key);
  if (existing) {
    if (existing.value === value) return false;
    existing.value = value;
    return true;
  }
  if (cycle.notes.length >= TEAM_NOTE_LIMIT) {
    throw new Error(
      `Team cycle note key quota exhausted (${cycle.notes.length} keys, limit: ${TEAM_NOTE_LIMIT}). ${noteAdvice}`,
    );
  }
  cycle.notes.push({ key, value });
  return true;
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
      (candidate) => candidate.senderId === agentId && candidate.key === key,
    );
    if (existing) {
      if (existing.to !== to || existing.text !== text || Boolean(existing.urgent) !== urgent)
        throw new Error("Team message key already used with different content");
      message = existing;
      return false;
    }
    requireMessageSpace(cycle, TEAM_SHARED_MESSAGE_LIMIT);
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
    if (input.action === "set") return setNote(cycle, input.key, input.value);
    const index = cycle.notes.findIndex(({ key }) => key === input.key);
    if (index < 0) return false;
    cycle.notes.splice(index, 1);
    deleted = true;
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
): Promise<number> {
  const text = TeamMessageTextSchema.parse(input.text);
  const urgent = input.urgent ?? input.to === "lead";
  let wakeLead = false;
  let cycleNumber = 0;
  await service.update(leadId, (draft) => {
    const cycle = requireCollaborativeCycle(draft);
    requireMessageSpace(cycle, TEAM_CYCLE_MESSAGE_LIMIT);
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
  return cycleNumber;
}

export async function setUserTeamNote(
  service: TeamService,
  leadId: string,
  input: { key: string; value: string },
): Promise<number> {
  const key = KeySchema.parse(input.key.trim());
  const value = TeamNoteValueSchema.parse(input.value);
  let cycleNumber = 0;
  await service.update(leadId, (draft) => {
    const cycle = requireCollaborativeCycle(draft);
    cycleNumber = cycle.number;
    return setNote(cycle, key, value);
  });
  return cycleNumber;
}

export async function deleteUserTeamNote(
  service: TeamService,
  leadId: string,
  keyInput: string,
): Promise<number> {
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
  return cycleNumber;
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
