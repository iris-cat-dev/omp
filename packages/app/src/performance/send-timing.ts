import type { AgentStreamEvent } from "@omp-desktop/protocol/agent-types";

const MAX_SAMPLES = 100;

type SendKind = "send" | "queued" | "draft";
export type SendTiming = number;
export interface SendActionTime {
  readonly time: number;
  readonly generation: number;
}

interface SendTimingSample {
  id: number;
  kind: SendKind;
  /** All stages are elapsed milliseconds from the send or queue action. */
  actionMs: 0;
  dequeuedMs?: number;
  bubbleMs?: number;
  dispatchedMs?: number;
  /** Successful send/create RPC settlement in the composer. */
  ackMs?: number;
  /** Live timeline echo of the submitted user message. */
  canonicalAckMs?: number;
  firstReplyMs?: number;
  failedMs?: number;
}

interface Entry {
  sample: SendTimingSample;
  action: SendActionTime;
  messageKey?: string;
  serverId?: string;
  agentId?: string;
  previousTurnId?: string;
  replyKey?: string;
  canonicalSeq?: number;
  canonicalEpoch?: string;
}

let enabled = false;
let generation = 0;
let nextId = 0;
const records = new Map<SendTiming, Entry>();
const messages = new Map<string, Entry>();
const replyTurns = new Map<string, Entry>();

function turnKey(serverId: string, agentId: string, turnId: string): string {
  return `${serverId}\0${agentId}\0${turnId}`;
}

function forgetMessage(entry: Entry): void {
  if (entry.messageKey !== undefined) messages.delete(entry.messageKey);
  entry.messageKey = undefined;
}

function forgetTurn(entry: Entry): void {
  if (entry.replyKey !== undefined) replyTurns.delete(entry.replyKey);
  entry.replyKey = undefined;
}

function bindMessage(entry: Entry, messageKey: string): void {
  entry.messageKey = messageKey;
  messages.set(messageKey, entry);
}

function getRecord(timing: SendTiming | undefined): Entry | undefined {
  if (!enabled || timing === undefined) return undefined;
  const entry = records.get(timing);
  return entry?.action.generation === generation ? entry : undefined;
}

function elapsed(entry: Entry): number {
  return performance.now() - entry.action.time;
}

export function captureSendActionTime(): SendActionTime | undefined {
  if (!enabled) return undefined;
  return { time: performance.now(), generation };
}

export function beginSendTiming(
  action: SendActionTime | undefined,
  kind: SendKind,
): SendTiming | undefined {
  if (!enabled || action?.generation !== generation) return undefined;
  if (records.size === MAX_SAMPLES) {
    const oldest = records.values().next().value!;
    forgetMessage(oldest);
    forgetTurn(oldest);
    records.delete(oldest.sample.id);
  }
  const id = ++nextId;
  records.set(id, { action, sample: { id, kind, actionMs: 0 } });
  return id;
}

export function recordSendQueued(action: SendActionTime | undefined, queueId: string): void {
  const entry = getRecord(beginSendTiming(action, "queued"));
  if (entry) bindMessage(entry, queueId);
}

export function takeQueuedSendTiming(queueId: string): SendTiming | undefined {
  if (!enabled) return undefined;
  const entry = messages.get(queueId);
  if (entry?.sample.kind !== "queued" || entry.sample.dequeuedMs !== undefined) return undefined;
  forgetMessage(entry);
  entry.sample.dequeuedMs = elapsed(entry);
  return entry.sample.id;
}

export function bindSendTiming(
  timing: SendTiming | undefined,
  clientMessageId: string,
  serverId: string,
  agentId?: string,
  previousTurnId?: string,
): void {
  const entry = getRecord(timing);
  if (!entry) return;
  bindMessage(entry, clientMessageId);
  entry.serverId = serverId;
  entry.agentId = agentId;
  entry.previousTurnId = previousTurnId;
}

export function getSendDispatchObserver(timing: SendTiming | undefined): (() => void) | undefined {
  if (!getRecord(timing)) return undefined;
  return () => {
    const entry = getRecord(timing);
    if (entry) entry.sample.dispatchedMs ??= elapsed(entry);
  };
}

export function recordSendAck(timing: SendTiming | undefined): void {
  const entry = getRecord(timing);
  if (entry) entry.sample.ackMs ??= elapsed(entry);
}

export function recordSendFailure(timing: SendTiming | undefined): void {
  const entry = getRecord(timing);
  if (entry && entry.sample.ackMs === undefined) entry.sample.failedMs ??= elapsed(entry);
}

export function recordSendBubbleCommit(clientMessageId: string | undefined): void {
  if (!enabled || clientMessageId === undefined) return;
  const entry = messages.get(clientMessageId);
  if (entry?.serverId !== undefined) entry.sample.bubbleMs ??= elapsed(entry);
}

function followsCanonical(
  entry: Entry,
  seq: number | undefined,
  epoch: string | undefined,
): boolean {
  if (epoch !== undefined && entry.canonicalEpoch !== epoch) return false;
  return seq === undefined || entry.canonicalSeq === undefined || seq > entry.canonicalSeq;
}

function observeCanonicalUser(
  serverId: string,
  agentId: string,
  messageId: string | undefined,
  turnId: string | undefined,
  seq: number | undefined,
  epoch: string | undefined,
): void {
  const entry = messageId === undefined ? undefined : messages.get(messageId);
  const key = turnId ? turnKey(serverId, agentId, turnId) : undefined;
  const previous = key === undefined ? undefined : replyTurns.get(key);
  // A newer input sharing a turn (steer) makes the original attribution ambiguous.
  if (previous && previous !== entry && followsCanonical(previous, seq, epoch)) {
    forgetTurn(previous);
  }
  if (
    !entry ||
    entry.serverId !== serverId ||
    (entry.agentId !== undefined && entry.agentId !== agentId) ||
    entry.sample.dispatchedMs === undefined
  ) {
    return;
  }
  const firstCanonical = entry.sample.canonicalAckMs === undefined;
  entry.sample.canonicalAckMs ??= elapsed(entry);
  // Same-turn steers don't have a separate reply identity. Never guess their first reply.
  if (!firstCanonical || !key || previous || turnId === entry.previousTurnId) return;
  entry.canonicalSeq = seq;
  entry.canonicalEpoch = epoch;
  entry.replyKey = key;
  replyTurns.set(key, entry);
}

export function observeSendStreamEvent(
  serverId: string,
  agentId: string,
  event: AgentStreamEvent,
  seq?: number,
  epoch?: string,
): void {
  if (!enabled || messages.size === 0) return;
  if (event.type === "timeline" && event.item.type === "user_message") {
    observeCanonicalUser(
      serverId,
      agentId,
      event.item.clientMessageId ?? event.item.messageId,
      event.turnId,
      seq,
      epoch,
    );
    return;
  }

  if (replyTurns.size === 0) return;
  const isReply =
    event.type === "timeline" &&
    event.item.type === "assistant_message" &&
    event.item.customMessage === undefined &&
    event.item.text.length > 0;
  const isTerminal =
    event.type === "turn_completed" ||
    event.type === "turn_canceled" ||
    event.type === "turn_failed";
  if ((!isReply && !isTerminal) || !("turnId" in event) || !event.turnId) return;
  const entry = replyTurns.get(turnKey(serverId, agentId, event.turnId));
  if (!entry || !followsCanonical(entry, isReply ? seq : undefined, epoch)) return;
  if (isReply) entry.sample.firstReplyMs = elapsed(entry);
  forgetTurn(entry);
}

const controls = Object.freeze({
  enable() {
    enabled = true;
  },
  disable() {
    enabled = false;
    generation++;
    messages.clear();
    replyTurns.clear();
    for (const entry of records.values()) {
      entry.messageKey = undefined;
      entry.replyKey = undefined;
      entry.serverId = undefined;
      entry.agentId = undefined;
      entry.previousTurnId = undefined;
      entry.canonicalEpoch = undefined;
    }
  },
  clear() {
    generation++;
    records.clear();
    messages.clear();
    replyTurns.clear();
  },
  snapshot(): SendTimingSample[] {
    return Array.from(records.values(), ({ sample }) => ({ ...sample }));
  },
});

// An in-memory DevTools opt-in; no console logging, performance marks or persisted data.
declare global {
  var ompSendTiming: typeof controls;
}

globalThis.ompSendTiming = controls;
