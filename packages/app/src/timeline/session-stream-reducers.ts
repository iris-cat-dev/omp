import type {
  AgentHistoryUnavailable,
  AgentStreamEventPayload,
} from "@omp-desktop/protocol/messages";
import { selectAgentTimelineState, useSessionStore } from "@/stores/session-store";
import type { AssistantMessageItem, StreamItem, TodoEntry } from "@/types/stream";
import type { TurnLivenessTransition } from "@/timeline/turn-liveness";
import {
  applyStreamEvent,
  flushHeadToTail,
  hydrateStreamState,
  isAgentToolCallItem,
  mergeAgentToolCallItem,
  reduceStreamUpdate,
  removeSubmittedUserMessage,
  replaceWithCanonicalStream,
  upsertUserMessageAcrossStream,
  type ApplyStreamEventResult,
} from "@/types/stream";

const AGENT_STREAM_REDUCER_FLUSH_DELAY_MS = 16 * 3;
const scheduledAgentStreamFlushes = new Map<number, ReturnType<typeof setTimeout>>();
let nextAgentStreamFlushId = 1;

// ---------------------------------------------------------------------------
// Shared cursor type
// ---------------------------------------------------------------------------

export interface TimelineLoadedRange {
  startSeq: number;
  endSeq: number;
  hasOlder?: boolean;
}

export interface TimelineCursor {
  epoch: string;
  startSeq: number;
  endSeq: number;
  contentVersion?: number;
  retainedRanges?: TimelineLoadedRange[];
}

// ---------------------------------------------------------------------------
// Side-effect discriminated unions
// ---------------------------------------------------------------------------

export type TimelineReducerSideEffect =
  | { type: "catch_up"; cursor: { epoch: string; endSeq: number } }
  | { type: "flush_pending_updates" };

export interface AgentStreamReducerSideEffect {
  type: "catch_up";
  cursor: { epoch: string; endSeq: number; throughSeq?: number };
}

// ---------------------------------------------------------------------------
// processTimelineResponse
// ---------------------------------------------------------------------------

type TimelineDirection = "tail" | "before" | "after";
type InitRequestDirection = "tail" | "after";

type SessionTimelineSeqCursor =
  | {
      epoch: string;
      endSeq: number;
    }
  | null
  | undefined;

type SessionTimelineSeqDecision = "accept" | "drop_stale" | "drop_epoch" | "gap" | "init";

interface TimelineSeqRange {
  startSeq: number;
  endSeq: number;
}

function mergeTimelineCoverage(
  current: TimelineCursor,
  added: TimelineLoadedRange,
): TimelineCursor {
  const ranges = [
    { startSeq: current.startSeq, endSeq: current.endSeq },
    ...(current.retainedRanges ?? []),
    added,
  ].sort((left, right) => left.startSeq - right.startSeq || left.endSeq - right.endSeq);
  const merged: TimelineLoadedRange[] = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (!previous || range.startSeq > previous.endSeq + 1) {
      merged.push({ ...range });
      continue;
    }
    previous.endSeq = Math.max(previous.endSeq, range.endSeq);
  }
  const contiguousIndex = merged.findIndex(
    (range) => range.startSeq <= current.endSeq && range.endSeq >= current.endSeq,
  );
  const contiguous = merged[contiguousIndex];
  if (!contiguous) return current;
  const retainedRanges = merged.filter((_, index) => index !== contiguousIndex);
  return {
    epoch: current.epoch,
    startSeq: contiguous.startSeq,
    endSeq: contiguous.endSeq,
    ...(current.contentVersion !== undefined ? { contentVersion: current.contentVersion } : {}),
    ...(retainedRanges.length > 0 ? { retainedRanges } : {}),
  };
}

function timelineCursorEquals(left: TimelineCursor, right: TimelineCursor): boolean {
  if (
    left.epoch !== right.epoch ||
    left.startSeq !== right.startSeq ||
    left.endSeq !== right.endSeq ||
    left.contentVersion !== right.contentVersion
  ) {
    return false;
  }
  const leftRanges = left.retainedRanges ?? [];
  const rightRanges = right.retainedRanges ?? [];
  return (
    leftRanges.length === rightRanges.length &&
    leftRanges.every(
      (range, index) =>
        range.startSeq === rightRanges[index]?.startSeq &&
        range.endSeq === rightRanges[index]?.endSeq &&
        range.hasOlder === rightRanges[index]?.hasOlder,
    )
  );
}

interface TimelineResponseEntry {
  seqStart: number;
  seqEnd: number;
  sourceSeqRanges?: TimelineSeqRange[];
  collapsed?: string[];
  provider: string;
  turnId?: string;
  item: Record<string, unknown>;
  timestamp: string;
}

export interface ProcessTimelineResponseInput {
  payload: {
    agentId: string;
    direction: TimelineDirection;
    projection: "projected" | "canonical";
    reset: boolean;
    epoch: string;
    window: { minSeq: number; maxSeq: number; nextSeq: number };
    startCursor: { seq: number } | null;
    endCursor: { seq: number } | null;
    entries: TimelineResponseEntry[];
    contentVersion?: number;
    revisedEntries?: TimelineResponseEntry[];
    error: string | null;
    hasNewer: boolean;
    hasOlder: boolean;
    mergeWindow?: boolean;
    historyUnavailable?: AgentHistoryUnavailable;
  };
  currentTail: StreamItem[];
  currentHead: StreamItem[];
  currentCursor: TimelineCursor | undefined;
  isInitializing: boolean;
  hasActiveInitDeferred: boolean;
  initRequestDirection: InitRequestDirection;
  sendingClientMessageIds: readonly string[];
}

export interface ProcessTimelineResponseOutput {
  commit: "apply" | "discard";
  tail: StreamItem[];
  head: StreamItem[];
  cursor: TimelineCursor | null | undefined;
  cursorChanged: boolean;
  older: "available" | "none" | "unchanged";
  initResolution: "resolve" | "reject" | null;
  clearInitializing: boolean;
  error: string | null;
  sideEffects: TimelineReducerSideEffect[];
  acknowledgedClientMessageIds: string[];
}

interface TimelineUnit {
  seq: number;
  seqEnd: number;
  sourceSeqRanges: TimelineSeqRange[];
  event: AgentStreamEventPayload;
  timestamp: Date;
}

interface TimelinePathResult {
  tail: StreamItem[];
  head: StreamItem[];
  cursor: TimelineCursor | null | undefined;
  cursorChanged: boolean;
  older: "available" | "none" | "unchanged";
  sideEffects: TimelineReducerSideEffect[];
  acknowledgedClientMessageIds: string[];
}

function matchesProjectedRow(existing: StreamItem, incoming: StreamItem): boolean {
  if (isAgentToolCallItem(existing) && isAgentToolCallItem(incoming)) {
    return (
      existing.payload.data.callId === incoming.payload.data.callId &&
      (!existing.turnId || !incoming.turnId || existing.turnId === incoming.turnId)
    );
  }
  if (existing.kind === "assistant_message" && incoming.kind === "assistant_message") {
    return (
      existing.messageId === incoming.messageId &&
      existing.text === incoming.text &&
      existing.nativeUsage === incoming.nativeUsage &&
      existing.timestamp.getTime() === incoming.timestamp.getTime()
    );
  }
  return (
    existing.kind === "thought" &&
    incoming.kind === "thought" &&
    existing.text === incoming.text &&
    existing.timestamp.getTime() === incoming.timestamp.getTime()
  );
}

function reconcilePromptWindowItems(input: {
  hydrated: StreamItem[];
  tail: StreamItem[];
  head: StreamItem[];
}): {
  page: StreamItem[];
  tail: StreamItem[];
  head: StreamItem[];
  acknowledgedClientMessageIds: string[];
} {
  let tail = input.tail;
  let head = input.head;
  const page: StreamItem[] = [];
  const acknowledgedClientMessageIds: string[] = [];
  for (const item of input.hydrated) {
    if (item.kind !== "user_message") {
      const tailIndex = tail.findIndex((candidate) => matchesProjectedRow(candidate, item));
      const headIndex =
        tailIndex < 0 ? head.findIndex((candidate) => matchesProjectedRow(candidate, item)) : -1;
      const lane = tailIndex >= 0 ? tail : head;
      const index = tailIndex >= 0 ? tailIndex : headIndex;
      const existing = lane[index];
      if (index >= 0 && existing) {
        const next = [...lane];
        next[index] =
          isAgentToolCallItem(existing) && isAgentToolCallItem(item)
            ? mergeAgentToolCallItem(
                existing,
                item.payload.data,
                item.timestamp,
                item.timelineCursor,
              )
            : { ...item, id: existing.id };
        if (tailIndex >= 0) tail = next;
        else head = next;
        continue;
      }
      page.push(item);
      continue;
    }
    if (item.clientMessageId) acknowledgedClientMessageIds.push(item.clientMessageId);
    const reconciled = upsertUserMessageAcrossStream({
      tail,
      head,
      message: item,
      insert: "none",
      presentation: "existing",
    });
    const location = reconciled.location;
    if (!location?.matched) {
      page.push(item);
      continue;
    }
    page.push(location.message);
    tail = reconciled.tail;
    head = reconciled.head;
    if (location.lane === "tail") {
      tail = [...tail.slice(0, location.index), ...tail.slice(location.index + 1)];
    } else {
      head = [...head.slice(0, location.index), ...head.slice(location.index + 1)];
    }
  }
  return { page, tail, head, acknowledgedClientMessageIds };
}

function classifySessionTimelineSeq({
  cursor,
  epoch,
  seq,
}: {
  cursor: SessionTimelineSeqCursor;
  epoch: string;
  seq: number;
}): SessionTimelineSeqDecision {
  if (!cursor) {
    return "init";
  }
  if (cursor.epoch !== epoch) {
    return "drop_epoch";
  }
  if (seq <= cursor.endSeq) {
    return "drop_stale";
  }
  if (seq === cursor.endSeq + 1) {
    return "accept";
  }
  return "gap";
}

function deriveBootstrapTailTimelinePolicy({
  direction,
  reset,
  epoch,
  endCursor,
  isInitializing,
  hasActiveInitDeferred,
}: {
  direction: TimelineDirection;
  reset: boolean;
  epoch: string;
  endCursor: { seq: number } | null;
  isInitializing: boolean;
  hasActiveInitDeferred: boolean;
}): {
  replace: boolean;
  catchUpCursor: { epoch: string; endSeq: number } | null;
} {
  if (reset) {
    return { replace: true, catchUpCursor: null };
  }

  const isBootstrapTailInit = direction === "tail" && isInitializing && hasActiveInitDeferred;
  if (!isBootstrapTailInit) {
    return { replace: false, catchUpCursor: null };
  }

  return {
    replace: true,
    catchUpCursor: endCursor ? { epoch, endSeq: endCursor.seq } : null,
  };
}

type ResumeTailPolicy =
  | { kind: "not_resume" }
  | { kind: "discard" }
  | { kind: "append" }
  | { kind: "replace"; preserveContinuity: boolean };

function deriveResumeTailPolicy(input: {
  direction: TimelineDirection;
  reset: boolean;
  epoch: string;
  windowMaxSeq: number;
  pageStartSeq: number | null;
  currentCursor: TimelineCursor | undefined;
  bootstrapReplace: boolean;
}): ResumeTailPolicy {
  if (input.direction !== "tail" || input.reset || input.bootstrapReplace || !input.currentCursor) {
    return { kind: "not_resume" };
  }
  if (input.currentCursor.epoch !== input.epoch) {
    return { kind: "replace", preserveContinuity: false };
  }
  if (input.windowMaxSeq === input.currentCursor.endSeq) {
    return { kind: "discard" };
  }
  if (input.windowMaxSeq < input.currentCursor.endSeq) {
    return { kind: "replace", preserveContinuity: false };
  }
  if (input.pageStartSeq !== null && input.pageStartSeq <= input.currentCursor.endSeq + 1) {
    return { kind: "append" };
  }
  return { kind: "replace", preserveContinuity: true };
}

function shouldPreserveReplacementContinuity(input: {
  isResumeReplacement: boolean;
  resumePolicy: ResumeTailPolicy;
  currentEpoch: string | undefined;
  responseEpoch: string;
  reset: boolean;
}): boolean {
  if (input.isResumeReplacement && input.resumePolicy.kind === "replace") {
    return input.resumePolicy.preserveContinuity;
  }
  return input.currentEpoch === input.responseEpoch || !input.reset;
}

function retainOutsideWindow(
  items: StreamItem[],
  epoch: string,
  startSeq: number,
  endSeq: number,
  units: readonly TimelineUnit[],
): StreamItem[] {
  const retained: StreamItem[] = [];
  for (const item of items) {
    const cursor = item.timelineCursor;
    // Tool revisions are reconciled by call ID, not page order.
    if (cursor?.epoch !== epoch || cursor.seq < startSeq || isAgentToolCallItem(item)) {
      retained.push(item);
    } else if (item.kind === "assistant_message" && item.unconfirmed) {
      // A validated page can omit a malformed entry. Its end cursor alone
      // does not prove that it contains the text we have already shown.
      let coveredThrough = startSeq - 1;
      for (const unit of units) {
        if (unit.event.type !== "timeline" || unit.event.item.type !== "assistant_message") continue;
        for (const range of unit.sourceSeqRanges) {
          if (range.startSeq <= cursor.seq) coveredThrough = Math.max(coveredThrough, range.endSeq);
        }
      }
      if (coveredThrough >= cursor.seq) continue;
      // A page captured mid-stream may only confirm a prefix of this reply.
      let length = 0;
      let chunk: AssistantMessageItem["unconfirmed"] = item.unconfirmed;
      while (chunk && chunk.seq > coveredThrough && length < item.text.length) {
        length += chunk.length;
        chunk = chunk.previous;
      }
      if (length === item.text.length && cursor.seq > endSeq) {
        retained.push(item);
      } else {
        retained.push({
          ...item,
          text: item.text.slice(-length),
          unconfirmed: cursor.seq > endSeq ? item.unconfirmed : undefined,
        });
      }
    } else if (cursor.seq > endSeq || item.kind === "user_message") {
      // Prompts are matched by identity in reconcilePromptWindowItems.
      retained.push(item);
    }
  }
  return retained;
}

function mergeTimelineWindow(args: {
  timelineUnits: TimelineUnit[];
  payload: ProcessTimelineResponseInput["payload"];
  currentTail: StreamItem[];
  currentHead: StreamItem[];
  currentCursor: TimelineCursor | undefined;
  toHydratedEvents: (units: TimelineUnit[]) => Array<{
    event: AgentStreamEventPayload;
    timestamp: Date;
    timelineCursor: { epoch: string; seq: number };
  }>;
}): TimelinePathResult {
  const { timelineUnits, payload, currentTail, currentHead, currentCursor, toHydratedEvents } =
    args;
  if (!payload.startCursor || !payload.endCursor || currentCursor?.epoch !== payload.epoch) {
    return {
      tail: currentTail,
      head: currentHead,
      cursor: currentCursor,
      cursorChanged: false,
      older: "unchanged",
      sideEffects: [],
      acknowledgedClientMessageIds: [],
    };
  }

  // An empty page still advances the window cursor; only items covered by the
  // page's entries may be re-hydrated. Filtering retained items out by the
  // cursor window when the page itself carries no entries would silently drop
  // live-painted tool calls (e.g. a completed write) that the empty page never
  // re-provided.
  if (payload.entries.length === 0) {
    return {
      tail: currentTail,
      head: currentHead,
      cursor: mergeTimelineCoverage(currentCursor, {
        startSeq: payload.startCursor.seq,
        endSeq: payload.endCursor.seq,
        hasOlder: payload.hasOlder,
      }),
      cursorChanged: true,
      older: "unchanged",
      sideEffects: [],
      acknowledgedClientMessageIds: [],
    };
  }
  const startSeq = payload.startCursor.seq;
  const endSeq = payload.endCursor.seq;
  const { tail: retainedTail, head: retainedHead, reconciledUnits } =
    reconcileOverlappingProjectedStreamItems({
      tail: retainOutsideWindow(currentTail, payload.epoch, startSeq, endSeq, timelineUnits),
      head: retainOutsideWindow(currentHead, payload.epoch, startSeq, endSeq, timelineUnits),
      units: timelineUnits,
      epoch: payload.epoch,
      currentEndSeq: currentCursor.endSeq,
    });
  const reservedItemIds = new Set(
    [...retainedTail, ...retainedHead].flatMap((item) =>
      item.kind === "assistant_message" && item.blockGroupId
        ? [item.id, item.blockGroupId]
        : [item.id],
    ),
  );
  const hydrated = hydrateStreamState(
    toHydratedEvents(timelineUnits.filter((unit) => !reconciledUnits.has(unit))),
    { source: "canonical", reservedItemIds },
  );
  const reconciled = reconcilePromptWindowItems({
    hydrated,
    tail: retainedTail,
    head: retainedHead,
  });
  const tail = [...reconciled.tail, ...reconciled.page]
    .map((item, order) => ({ item, order }))
    .sort((left, right) => {
      const leftSeq = left.item.timelineCursor?.seq ?? Number.POSITIVE_INFINITY;
      const rightSeq = right.item.timelineCursor?.seq ?? Number.POSITIVE_INFINITY;
      return leftSeq - rightSeq || left.order - right.order;
    })
    .map(({ item }) => item);
  const cursor = mergeTimelineCoverage(currentCursor, {
    startSeq,
    endSeq,
    hasOlder: payload.hasOlder,
  });
  const earliestLoadedSeq = Math.min(
    currentCursor.startSeq,
    ...(currentCursor.retainedRanges ?? []).map((range) => range.startSeq),
  );
  let older: TimelinePathResult["older"] = "unchanged";
  if (startSeq <= earliestLoadedSeq) {
    older = payload.hasOlder ? "available" : "none";
  }

  return {
    tail,
    head: reconciled.head,
    cursor,
    cursorChanged: !timelineCursorEquals(currentCursor, cursor),
    older,
    sideEffects: [],
    acknowledgedClientMessageIds: reconciled.acknowledgedClientMessageIds,
  };
}

function shouldResolveTimelineInit({
  hasActiveInitDeferred,
  hasNewer,
  isInitializing,
  initRequestDirection,
  responseDirection,
  reset,
}: {
  hasActiveInitDeferred: boolean;
  hasNewer: boolean;
  isInitializing: boolean;
  initRequestDirection: InitRequestDirection;
  responseDirection: TimelineDirection;
  reset: boolean;
}): boolean {
  if (!hasActiveInitDeferred || !isInitializing) {
    return false;
  }
  if (reset) {
    return true;
  }
  if (responseDirection === "after" && hasNewer) {
    return false;
  }
  return responseDirection === initRequestDirection;
}

function applyTimelineReplacePath(args: {
  timelineUnits: TimelineUnit[];
  payload: ProcessTimelineResponseInput["payload"];
  bootstrapPolicy: ReturnType<typeof deriveBootstrapTailTimelinePolicy>;
  currentTail: StreamItem[];
  currentHead: StreamItem[];
  sendingClientMessageIds: readonly string[];
  preserveContinuity: boolean;
  toHydratedEvents: (
    units: TimelineUnit[],
  ) => Array<{ event: AgentStreamEventPayload; timestamp: Date }>;
}): TimelinePathResult {
  const {
    timelineUnits,
    payload,
    bootstrapPolicy,
    currentTail,
    currentHead,
    sendingClientMessageIds,
    preserveContinuity,
    toHydratedEvents,
  } = args;
  const hydratedTail = hydrateStreamState(toHydratedEvents(timelineUnits), { source: "canonical" });
  const { tail, head, acknowledgedClientMessageIds } = replaceWithCanonicalStream({
    canonical: hydratedTail,
    previousTail: currentTail,
    previousHead: currentHead,
    sendingClientMessageIds,
    preserveContinuity,
    canonicalCoverage: {
      epoch: payload.epoch,
      endSeq: payload.endCursor?.seq ?? null,
      hasOlder: payload.hasOlder,
    },
  });
  const cursor: TimelineCursor | null =
    payload.startCursor && payload.endCursor
      ? {
          epoch: payload.epoch,
          startSeq: payload.startCursor.seq,
          endSeq: payload.endCursor.seq,
        }
      : null;
  const sideEffects: TimelineReducerSideEffect[] = [];
  if (bootstrapPolicy.catchUpCursor) {
    sideEffects.push({ type: "catch_up", cursor: bootstrapPolicy.catchUpCursor });
  }
  return {
    tail,
    head,
    cursor,
    cursorChanged: true,
    older: payload.hasOlder ? "available" : "none",
    sideEffects,
    acknowledgedClientMessageIds,
  };
}
interface IncrementalAcceptResult {
  acceptedUnits: TimelineUnit[];
  cursor: TimelineCursor | undefined;
  gapCursor: { epoch: string; endSeq: number } | null;
}

function acceptIncrementalTimelineUnits(args: {
  timelineUnits: TimelineUnit[];
  payload: ProcessTimelineResponseInput["payload"];
  currentCursor: TimelineCursor | undefined;
}): IncrementalAcceptResult {
  const { timelineUnits, payload, currentCursor } = args;
  const firstUnit = timelineUnits[0];
  const lastUnit = timelineUnits[timelineUnits.length - 1];
  const responseStartSeq = payload.startCursor?.seq ?? firstUnit?.seq;
  const responseEndSeq = payload.endCursor?.seq ?? lastUnit?.seqEnd;

  if (responseStartSeq === undefined || responseEndSeq === undefined) {
    return { acceptedUnits: [], cursor: currentCursor, gapCursor: null };
  }

  if (!currentCursor) {
    return {
      acceptedUnits: timelineUnits,
      cursor: { epoch: payload.epoch, startSeq: responseStartSeq, endSeq: responseEndSeq },
      gapCursor: null,
    };
  }

  if (currentCursor.epoch !== payload.epoch) {
    return { acceptedUnits: [], cursor: currentCursor, gapCursor: null };
  }

  if (
    (!payload.startCursor || !payload.endCursor) &&
    responseStartSeq <= currentCursor.endSeq &&
    responseEndSeq > currentCursor.endSeq
  ) {
    return {
      acceptedUnits: [],
      cursor: currentCursor,
      gapCursor: { epoch: currentCursor.epoch, endSeq: currentCursor.endSeq },
    };
  }

  if (responseEndSeq <= currentCursor.endSeq) {
    return { acceptedUnits: [], cursor: currentCursor, gapCursor: null };
  }

  if (responseStartSeq > currentCursor.endSeq + 1) {
    return {
      acceptedUnits: [],
      cursor: currentCursor,
      gapCursor: { epoch: currentCursor.epoch, endSeq: currentCursor.endSeq },
    };
  }

  return {
    acceptedUnits: timelineUnits,
    cursor: { ...currentCursor, endSeq: responseEndSeq },
    gapCursor: null,
  };
}

function acceptOlderTimelineUnits(args: {
  timelineUnits: TimelineUnit[];
  payload: ProcessTimelineResponseInput["payload"];
  currentCursor: TimelineCursor | undefined;
}): IncrementalAcceptResult {
  const { timelineUnits, payload, currentCursor } = args;
  if (!currentCursor || currentCursor.epoch !== payload.epoch) {
    return { acceptedUnits: [], cursor: currentCursor, gapCursor: null };
  }

  const firstUnit = timelineUnits[0];
  const lastUnit = timelineUnits[timelineUnits.length - 1];
  const responseStartSeq = payload.startCursor?.seq ?? firstUnit?.seq;
  const responseEndSeq = payload.endCursor?.seq ?? lastUnit?.seqEnd;
  if (
    responseStartSeq === undefined ||
    responseEndSeq === undefined ||
    responseEndSeq !== currentCursor.startSeq - 1
  ) {
    return { acceptedUnits: [], cursor: currentCursor, gapCursor: null };
  }

  return {
    acceptedUnits: timelineUnits,
    cursor: mergeTimelineCoverage(currentCursor, {
      startSeq: responseStartSeq,
      endSeq: responseEndSeq,
      hasOlder: payload.hasOlder,
    }),
    gapCursor: null,
  };
}

function isModelAssistantMessage(item: StreamItem | undefined): item is AssistantMessageItem {
  return item?.kind === "assistant_message" && item.customMessage === undefined;
}

function mergePrependedCanonicalTail(olderTail: StreamItem[], currentTail: StreamItem[]) {
  if (olderTail.length === 0) {
    return currentTail;
  }
  if (currentTail.length === 0) {
    return olderTail;
  }

  const remainingOlder: StreamItem[] = [];
  let reconciledCurrent = currentTail;
  for (const item of olderTail) {
    if (item.kind !== "user_message") {
      remainingOlder.push(item);
      continue;
    }
    const result = upsertUserMessageAcrossStream({
      tail: reconciledCurrent,
      head: [],
      message: item,
      insert: "prepend-tail",
      presentation: "existing",
    });
    if (result.location?.matched) {
      remainingOlder.push(result.location.message);
      reconciledCurrent = [
        ...result.tail.slice(0, result.location.index),
        ...result.tail.slice(result.location.index + 1),
      ];
    } else {
      remainingOlder.push(item);
    }
  }
  olderTail = remainingOlder;
  currentTail = reconciledCurrent;
  if (olderTail.length === 0) return currentTail;

  const olderLast = olderTail.at(-1);
  const currentFirst = currentTail[0];

  if (
    olderLast &&
    currentFirst &&
    isAgentToolCallItem(olderLast) &&
    isAgentToolCallItem(currentFirst) &&
    olderLast.payload.data.callId === currentFirst.payload.data.callId
  ) {
    return [
      ...olderTail.slice(0, -1),
      mergeAgentToolCallItem(olderLast, currentFirst.payload.data, currentFirst.timestamp),
      ...currentTail.slice(1),
    ];
  }

  if (!isModelAssistantMessage(olderLast) || !isModelAssistantMessage(currentFirst)) {
    return [...olderTail, ...currentTail];
  }

  const mergedAssistant: AssistantMessageItem = {
    ...currentFirst,
    text: `${olderLast.text}${currentFirst.text}`,
  };
  if (mergedAssistant.messageId === undefined && olderLast.messageId !== undefined) {
    mergedAssistant.messageId = olderLast.messageId;
  }

  return [...olderTail.slice(0, -1), mergedAssistant, ...currentTail.slice(1)];
}

function mergeOlderTimelinePage(input: {
  page: StreamItem[];
  currentTail: StreamItem[];
  epoch: string;
  startSeq: number;
  endSeq: number;
}): StreamItem[] {
  const retainedBefore: StreamItem[] = [];
  const currentAtOrAfterPage: StreamItem[] = [];
  for (const item of input.currentTail) {
    const cursor = item.timelineCursor;
    if (cursor?.epoch !== input.epoch) {
      currentAtOrAfterPage.push(item);
    } else if (cursor.seq < input.startSeq) {
      retainedBefore.push(item);
    } else if (cursor.seq > input.endSeq || isAgentToolCallItem(item)) {
      currentAtOrAfterPage.push(item);
    }
  }
  return [...retainedBefore, ...mergePrependedCanonicalTail(input.page, currentAtOrAfterPage)];
}

function replaceLiveAssistantWithProjectedText(params: {
  head: StreamItem[];
  event: AgentStreamEventPayload;
  timestamp: Date;
  timelineCursor: { epoch: string; seq: number };
}): StreamItem[] | null {
  const { head, event, timestamp, timelineCursor } = params;
  if (event.type !== "timeline" || event.item.type !== "assistant_message") {
    return null;
  }
  if (event.item.customMessage) return null;
  const index = head.findLastIndex((item) => item.kind === "assistant_message");
  const current = head[index];
  if (!isModelAssistantMessage(current)) {
    return null;
  }
  if (!event.item.text.startsWith(current.text)) {
    return null;
  }
  const next = [...head];
  next[index] = {
    ...current,
    text: event.item.text,
    ...(event.item.presentation ? { presentation: event.item.presentation } : {}),
    ...(event.item.nativeUsage ? { nativeUsage: event.item.nativeUsage } : {}),
    timestamp,
    timelineCursor,
  };
  return next;
}

function reconcileOverlappingProjectedAssistant(params: {
  tail: StreamItem[];
  head: StreamItem[];
  unit: TimelineUnit;
  epoch: string;
  currentEndSeq: number;
}): { tail: StreamItem[]; head: StreamItem[]; reconciled: boolean } {
  const { unit } = params;
  if (
    unit.event.type !== "timeline" ||
    unit.event.item.type !== "assistant_message" ||
    unit.event.item.customMessage !== undefined ||
    !unit.sourceSeqRanges.some(
      (range) => range.startSeq <= params.currentEndSeq && range.endSeq > params.currentEndSeq,
    )
  ) {
    return { tail: params.tail, head: params.head, reconciled: false };
  }

  const projectedText = unit.event.item.text;
  const projectedMessageId = unit.event.item.messageId;
  const matches = (item: StreamItem) => {
    if (!isModelAssistantMessage(item) || item.unconfirmed) return false;
    if (projectedMessageId && item.messageId) return item.messageId === projectedMessageId;
    return projectedText.startsWith(item.text);
  };
  const findMatch = (items: StreamItem[]) => {
    const index = items.findLastIndex(matches);
    const current = items[index];
    return current?.kind === "assistant_message" ? { current, index } : null;
  };

  const headMatch = findMatch(params.head);
  const tailMatch = headMatch ? null : findMatch(params.tail);
  const match = headMatch ?? tailMatch;
  if (!match) {
    return { tail: params.tail, head: params.head, reconciled: false };
  }

  const blockGroupId = match.current.blockGroupId;
  const messageId = projectedMessageId ?? match.current.messageId;
  const presentation = unit.event.item.presentation ?? match.current.presentation;
  const replacement: AssistantMessageItem = {
    kind: "assistant_message",
    id: blockGroupId ?? match.current.id,
    ...(messageId !== undefined ? { messageId } : {}),
    ...(presentation ? { presentation } : {}),
    ...((unit.event.item.nativeUsage ?? match.current.nativeUsage)
      ? { nativeUsage: unit.event.item.nativeUsage ?? match.current.nativeUsage }
      : {}),
    text: projectedText,
    timestamp: unit.timestamp,
    timelineCursor: { epoch: params.epoch, seq: unit.seqEnd },
  };
  const belongsToBlockGroup = (item: StreamItem) =>
    blockGroupId !== undefined &&
    item.kind === "assistant_message" &&
    item.blockGroupId === blockGroupId;
  const removeBlockGroup = (items: StreamItem[]) =>
    blockGroupId !== undefined ? items.filter((item) => !belongsToBlockGroup(item)) : items;
  const replaceMatch = (items: StreamItem[], index: number) => {
    if (!blockGroupId) {
      const next = [...items];
      next[index] = replacement;
      return next;
    }
    const next: StreamItem[] = [];
    let inserted = false;
    for (const item of items) {
      if (!belongsToBlockGroup(item)) {
        next.push(item);
      } else if (!inserted) {
        next.push(replacement);
        inserted = true;
      }
    }
    return next;
  };

  if (headMatch) {
    return {
      tail: removeBlockGroup(params.tail),
      head: replaceMatch(params.head, headMatch.index),
      reconciled: true,
    };
  }
  return {
    tail: replaceMatch(params.tail, match.index),
    head: removeBlockGroup(params.head),
    reconciled: true,
  };
}

function reconcileOverlappingProjectedReasoning(params: {
  tail: StreamItem[];
  head: StreamItem[];
  unit: TimelineUnit;
  currentEndSeq: number;
}): { tail: StreamItem[]; head: StreamItem[]; reconciled: boolean } {
  const { unit } = params;
  if (
    unit.event.type !== "timeline" ||
    unit.event.item.type !== "reasoning" ||
    !unit.sourceSeqRanges.some(
      (range) => range.startSeq <= params.currentEndSeq && range.endSeq > params.currentEndSeq,
    )
  ) {
    return { tail: params.tail, head: params.head, reconciled: false };
  }

  const projectedText = unit.event.item.text;
  const replaceIn = (items: StreamItem[]): StreamItem[] | null => {
    const index = items.findLastIndex(
      (item) => item.kind === "thought" && projectedText.startsWith(item.text),
    );
    const current = items[index];
    if (!current || current.kind !== "thought") return null;
    const next = [...items];
    next[index] = {
      ...current,
      text: projectedText,
      timestamp: unit.timestamp,
      status: "loading",
    };
    return next;
  };

  const nextHead = replaceIn(params.head);
  if (nextHead) return { tail: params.tail, head: nextHead, reconciled: true };
  const nextTail = replaceIn(params.tail);
  return nextTail
    ? { tail: nextTail, head: params.head, reconciled: true }
    : { tail: params.tail, head: params.head, reconciled: false };
}

function reconcileOverlappingProjectedStreamItems(params: {
  tail: StreamItem[];
  head: StreamItem[];
  units: TimelineUnit[];
  epoch: string;
  currentEndSeq: number | undefined;
}): { tail: StreamItem[]; head: StreamItem[]; reconciledUnits: Set<TimelineUnit> } {
  let tail = params.tail;
  let head = params.head;
  const reconciledUnits = new Set<TimelineUnit>();
  if (params.currentEndSeq === undefined) return { tail, head, reconciledUnits };

  for (const unit of params.units) {
    if (unit.event.type === "timeline" && unit.event.item.type === "tool_call") {
      const callId = unit.event.item.callId;
      const turnId = unit.event.turnId;
      const matches = (item: StreamItem) =>
        isAgentToolCallItem(item) &&
        item.payload.data.callId === callId &&
        (!turnId || !item.turnId || item.turnId === turnId) &&
        (!item.timelineCursor || item.timelineCursor.epoch === params.epoch);
      if (tail.some(matches) || head.some(matches)) {
        const updated = applyStreamEvent({
          tail,
          head,
          event: unit.event,
          timestamp: unit.timestamp,
          source: "canonical",
          timelineCursor: { epoch: params.epoch, seq: unit.seqEnd },
        });
        tail = updated.tail;
        head = updated.head;
        reconciledUnits.add(unit);
        continue;
      }
    }
    let reconciled = reconcileOverlappingProjectedAssistant({
      tail,
      head,
      unit,
      epoch: params.epoch,
      currentEndSeq: params.currentEndSeq,
    });
    if (!reconciled.reconciled) {
      reconciled = reconcileOverlappingProjectedReasoning({
        tail,
        head,
        unit,
        currentEndSeq: params.currentEndSeq,
      });
    }
    tail = reconciled.tail;
    head = reconciled.head;
    if (reconciled.reconciled) reconciledUnits.add(unit);
  }
  return { tail, head, reconciledUnits };
}

function applyCanonicalForwardUnit(params: {
  tail: StreamItem[];
  head: StreamItem[];
  unit: TimelineUnit;
  epoch: string;
}): { tail: StreamItem[]; head: StreamItem[]; acknowledgedClientMessageIds: string[] } {
  const { event, timestamp, seqEnd } = params.unit;
  const timelineCursor = { epoch: params.epoch, seq: seqEnd };
  if (event.type === "timeline" && event.item.type === "user_message") {
    const applied = applyStreamEvent({
      tail: params.tail,
      head: params.head,
      event,
      timestamp,
      source: "canonical",
      timelineCursor,
    });
    return {
      tail: applied.tail,
      head: applied.head,
      acknowledgedClientMessageIds: applied.acknowledgedClientMessageIds ?? [],
    };
  }
  if (params.head.length === 0) {
    return {
      tail: reduceStreamUpdate(params.tail, event, timestamp, {
        source: "canonical",
        timelineCursor,
      }),
      head: params.head,
      acknowledgedClientMessageIds: [],
    };
  }
  const replacedHead = replaceLiveAssistantWithProjectedText({
    head: params.head,
    event,
    timestamp,
    timelineCursor,
  });
  if (replacedHead) {
    return { tail: params.tail, head: replacedHead, acknowledgedClientMessageIds: [] };
  }

  const activeAssistant = params.head.findLast(
    (item): item is Extract<StreamItem, { kind: "assistant_message" }> =>
      item.kind === "assistant_message",
  );
  if (
    event.type === "timeline" &&
    event.item.type === "assistant_message" &&
    event.item.messageId !== undefined &&
    event.item.messageId !== activeAssistant?.messageId
  ) {
    return {
      tail: flushHeadToTail(params.tail, params.head),
      head: reduceStreamUpdate([], event, timestamp, {
        source: "canonical",
        timelineCursor,
      }),
      acknowledgedClientMessageIds: [],
    };
  }

  const applied = applyStreamEvent({
    tail: params.tail,
    head: params.head,
    event,
    timestamp,
    source: "canonical",
    timelineCursor,
  });
  return {
    tail: applied.tail,
    head: applied.head,
    acknowledgedClientMessageIds: applied.acknowledgedClientMessageIds ?? [],
  };
}

function applyAcceptedForwardTimelineUnits(params: {
  units: TimelineUnit[];
  epoch: string;
  currentTail: StreamItem[];
  currentHead: StreamItem[];
  currentEndSeq: number | undefined;
}): { tail: StreamItem[]; head: StreamItem[]; acknowledgedClientMessageIds: string[] } {
  const reconciled = reconcileOverlappingProjectedStreamItems({
    tail: params.currentTail,
    head: params.currentHead,
    units: params.units,
    epoch: params.epoch,
    currentEndSeq: params.currentEndSeq,
  });
  let tail = reconciled.tail;
  let head = reconciled.head;

  for (const unit of params.units) {
    if (reconciled.reconciledUnits.has(unit)) continue;
    const applied = applyCanonicalForwardUnit({ tail, head, unit, epoch: params.epoch });
    tail = applied.tail;
    head = applied.head;
  }

  return {
    tail,
    head,
    acknowledgedClientMessageIds: deriveCanonicalAcknowledgements({
      units: params.units,
      epoch: params.epoch,
      currentTail: params.currentTail,
      currentHead: params.currentHead,
    }),
  };
}

function deriveCanonicalAcknowledgements(params: {
  units: TimelineUnit[];
  epoch: string;
  currentTail: StreamItem[];
  currentHead: StreamItem[];
}): string[] {
  let tail = params.currentTail;
  let head = params.currentHead;
  const acknowledged = new Set<string>();
  for (const unit of params.units) {
    if (unit.event.type !== "timeline" || unit.event.item.type !== "user_message") continue;
    const applied = applyCanonicalForwardUnit({ tail, head, unit, epoch: params.epoch });
    tail = applied.tail;
    head = applied.head;
    for (const clientMessageId of applied.acknowledgedClientMessageIds) {
      acknowledged.add(clientMessageId);
    }
  }
  return [...acknowledged];
}

function selectEntriesOwnedByTimelinePage(
  payload: ProcessTimelineResponseInput["payload"],
): TimelineResponseEntry[] {
  // COMPAT(projectedBeforePageOwnership): added in v0.2.6, remove after 2027-02-02
  // once the supported daemon floor paginates projected before pages.
  if (
    payload.direction !== "before" ||
    payload.projection !== "projected" ||
    !payload.startCursor ||
    !payload.endCursor
  ) {
    return payload.entries;
  }

  const pageStartSeq = payload.startCursor.seq;
  const pageEndSeq = payload.endCursor.seq;
  return payload.entries.filter(
    (entry) => entry.seqStart >= pageStartSeq && entry.seqStart <= pageEndSeq,
  );
}

function resolveOlderTimelineAvailability(input: {
  payload: ProcessTimelineResponseInput["payload"];
  cursor: TimelineCursor | null | undefined;
  currentCursor: TimelineCursor | undefined;
}): TimelinePathResult["older"] {
  const { payload, cursor, currentCursor } = input;
  if (
    payload.direction !== "before" ||
    !cursor ||
    !currentCursor ||
    cursor.startSeq === currentCursor.startSeq
  ) {
    return "unchanged";
  }
  const connectedRetainedRange = currentCursor.retainedRanges?.find(
    (range) => range.startSeq === cursor.startSeq,
  );
  return (connectedRetainedRange?.hasOlder ?? payload.hasOlder) ? "available" : "none";
}

function applyAcceptedTimelinePage(input: {
  acceptedUnits: TimelineUnit[];
  payload: ProcessTimelineResponseInput["payload"];
  currentTail: StreamItem[];
  currentHead: StreamItem[];
  currentCursor: TimelineCursor | undefined;
}): {
  tail: StreamItem[];
  head: StreamItem[];
  acknowledgedClientMessageIds: string[];
} {
  const { acceptedUnits, payload, currentTail, currentHead, currentCursor } = input;
  if (acceptedUnits.length === 0) {
    return { tail: currentTail, head: currentHead, acknowledgedClientMessageIds: [] };
  }
  if (payload.direction !== "before") {
    return applyAcceptedForwardTimelineUnits({
      units: acceptedUnits,
      epoch: payload.epoch,
      currentTail,
      currentHead,
      currentEndSeq: currentCursor?.endSeq,
    });
  }
  const projected = reconcileOverlappingProjectedStreamItems({
    tail: currentTail,
    head: currentHead,
    units: acceptedUnits,
    epoch: payload.epoch,
    currentEndSeq: currentCursor?.endSeq,
  });
  const olderTail = hydrateStreamState(
    acceptedUnits
      .filter((unit) => !projected.reconciledUnits.has(unit))
      .map(({ event, timestamp, seqEnd }) => ({
        event,
        timestamp,
        timelineCursor: { epoch: payload.epoch, seq: seqEnd },
      })),
    {
      source: "canonical",
      reservedItemIds: new Set(
        currentTail.flatMap((item) =>
          item.kind === "assistant_message" && item.blockGroupId
            ? [item.id, item.blockGroupId]
            : [item.id],
        ),
      ),
    },
  );
  return {
    tail: mergeOlderTimelinePage({
      page: olderTail,
      currentTail: projected.tail,
      epoch: payload.epoch,
      startSeq: payload.startCursor?.seq ?? acceptedUnits[0]?.seq ?? 0,
      endSeq: payload.endCursor?.seq ?? acceptedUnits.at(-1)?.seqEnd ?? 0,
    }),
    head: projected.head,
    acknowledgedClientMessageIds: collectExplicitUserMessageAcknowledgements(acceptedUnits),
  };
}

function applyTimelineIncrementalPath(args: {
  timelineUnits: TimelineUnit[];
  payload: ProcessTimelineResponseInput["payload"];
  currentTail: StreamItem[];
  currentHead: StreamItem[];
  currentCursor: TimelineCursor | undefined;
}): TimelinePathResult {
  const { timelineUnits, payload, currentTail, currentHead, currentCursor } = args;
  let nextCursor: TimelineCursor | null | undefined = currentCursor;
  let cursorChanged = false;
  const sideEffects: TimelineReducerSideEffect[] = [];

  if (timelineUnits.length === 0 && payload.direction !== "before") {
    return {
      tail: currentTail,
      head: currentHead,
      cursor: nextCursor,
      cursorChanged,
      older: "unchanged",
      sideEffects,
      acknowledgedClientMessageIds: [],
    };
  }

  const { acceptedUnits, cursor, gapCursor } =
    payload.direction === "before"
      ? acceptOlderTimelineUnits({
          timelineUnits,
          payload,
          currentCursor,
        })
      : acceptIncrementalTimelineUnits({
          timelineUnits,
          payload,
          currentCursor,
        });

  const applied = applyAcceptedTimelinePage({
    acceptedUnits,
    payload,
    currentTail,
    currentHead,
    currentCursor,
  });

  if (cursor && (!currentCursor || !timelineCursorEquals(currentCursor, cursor))) {
    nextCursor = cursor;
    cursorChanged = true;
  }

  if (gapCursor) {
    sideEffects.push({ type: "catch_up", cursor: gapCursor });
  }

  return {
    tail: applied.tail,
    head: applied.head,
    cursor: nextCursor,
    cursorChanged,
    older: resolveOlderTimelineAvailability({ payload, cursor, currentCursor }),
    sideEffects,
    acknowledgedClientMessageIds: applied.acknowledgedClientMessageIds,
  };
}

function getTerminalTimelineResponse(
  input: ProcessTimelineResponseInput,
): ProcessTimelineResponseOutput | null {
  const {
    payload,
    currentTail,
    currentHead,
    currentCursor,
    isInitializing,
    hasActiveInitDeferred,
  } = input;
  // Error path: reject init and leave stream state unchanged.
  if (payload.error) {
    return {
      commit: "apply",
      tail: currentTail,
      head: currentHead,
      cursor: currentCursor,
      cursorChanged: false,
      older: "unchanged",
      initResolution: hasActiveInitDeferred ? "reject" : null,
      clearInitializing: isInitializing,
      error: payload.error,
      sideEffects: [],
      acknowledgedClientMessageIds: [],
    };
  }
  // A missing provider transcript is a terminal, readable state rather than a
  // transport failure. Preserve any painted replica while resolving bootstrap.
  if (payload.historyUnavailable) {
    return {
      commit: "discard",
      tail: currentTail,
      head: currentHead,
      cursor: currentCursor,
      cursorChanged: false,
      older: "unchanged",
      initResolution: hasActiveInitDeferred ? "resolve" : null,
      clearInitializing: isInitializing,
      error: null,
      sideEffects: [],
      acknowledgedClientMessageIds: [],
    };
  }
  return null;
}

function reconcileUserMessageRevision(input: {
  tail: StreamItem[];
  head: StreamItem[];
  event: Extract<AgentStreamEventPayload, { type: "timeline" }>;
  timestamp: Date;
  cursor: TimelineCursor;
  seq: number;
}): ApplyStreamEventResult {
  const { tail, head, event, timestamp, cursor, seq } = input;
  const isUnloadedOlderPrompt =
    seq < cursor.startSeq &&
    !cursor.retainedRanges?.some((range) => range.startSeq <= seq && seq <= range.endSeq);
  if (isUnloadedOlderPrompt && event.item.type === "user_message") {
    // A revision can confirm a submission without loading its history page.
    // Retire the temporary row instead of giving it a historical position at the bottom.
    const clientMessageId = event.item.clientMessageId;
    const next = clientMessageId
      ? removeSubmittedUserMessage({ tail, head, clientMessageId })
      : { tail, head };
    return {
      ...next,
      changedTail: next.tail !== tail,
      changedHead: next.head !== head,
      acknowledgedClientMessageIds: clientMessageId ? [clientMessageId] : [],
    };
  }
  return applyStreamEvent({
    tail,
    head,
    event,
    timestamp,
    timelineCursor: { epoch: cursor.epoch, seq },
    unmatchedUserMessageInsert: "none",
  });
}

function reconcileMaterializedTimelineMetadata(
  timelineResult: TimelinePathResult,
  timelineUnits: TimelineUnit[],
  epoch: string,
): void {
  const cursor = timelineResult.cursor;
  if (cursor?.epoch !== epoch) return;
  // Identity/status and materialized tools can change without advancing the seq.
  // Reconcile retained rows even when this response's window is already known.
  for (const unit of timelineUnits) {
    if (
      unit.event.type === "timeline" &&
      unit.event.item.type === "user_message" &&
      unit.event.item.rewindStatus !== undefined
    ) {
      const revised = reconcileUserMessageRevision({
        tail: timelineResult.tail,
        head: timelineResult.head,
        event: unit.event,
        timestamp: unit.timestamp,
        cursor,
        seq: unit.seqEnd,
      });
      timelineResult.tail = revised.tail;
      timelineResult.head = revised.head;
      const clientMessageId = unit.event.item.clientMessageId;
      if (
        clientMessageId &&
        !timelineResult.acknowledgedClientMessageIds.includes(clientMessageId)
      ) {
        timelineResult.acknowledgedClientMessageIds.push(clientMessageId);
      }
      continue;
    }
    if (
      unit.event.type !== "timeline" ||
      unit.event.item.type !== "tool_call" ||
      unit.event.item.revision === undefined
    )
      continue;
    const callId = unit.event.item.callId;
    const turnId = unit.event.turnId;
    const containsCall = (item: StreamItem) =>
      isAgentToolCallItem(item) &&
      item.payload.data.callId === callId &&
      (!turnId || !item.turnId || item.turnId === turnId) &&
      (!item.timelineCursor || item.timelineCursor.epoch === epoch);
    if (!timelineResult.tail.some(containsCall) && !timelineResult.head.some(containsCall))
      continue;
    const revised = applyStreamEvent({
      tail: timelineResult.tail,
      head: timelineResult.head,
      event: unit.event,
      timestamp: unit.timestamp,
      source: "canonical",
      timelineCursor: { epoch, seq: unit.seqEnd },
    });
    timelineResult.tail = revised.tail;
    timelineResult.head = revised.head;
  }
}

export function processTimelineResponse(
  input: ProcessTimelineResponseInput,
): ProcessTimelineResponseOutput {
  const {
    payload,
    currentTail,
    currentHead,
    currentCursor,
    isInitializing,
    hasActiveInitDeferred,
    initRequestDirection,
    sendingClientMessageIds,
  } = input;

  const terminalResponse = getTerminalTimelineResponse(input);
  if (terminalResponse) {
    return terminalResponse;
  }

  // ------------------------------------------------------------------
  // Convert entries to timeline units
  // ------------------------------------------------------------------
  const toTimelineUnit = (entry: TimelineResponseEntry): TimelineUnit => ({
    seq: entry.seqStart,
    seqEnd: entry.seqEnd,
    sourceSeqRanges:
      entry.sourceSeqRanges && entry.sourceSeqRanges.length > 0
        ? entry.sourceSeqRanges
        : [{ startSeq: entry.seqStart, endSeq: entry.seqEnd }],
    event: {
      type: "timeline",
      provider: entry.provider,
      item: entry.item,
      ...(entry.turnId ? { turnId: entry.turnId } : {}),
    } as AgentStreamEventPayload,
    timestamp: new Date(entry.timestamp),
  });
  const timelineUnits = selectEntriesOwnedByTimelinePage(payload).map(toTimelineUnit);
  const revisedUnits = (payload.revisedEntries ?? []).map(toTimelineUnit);

  const toHydratedEvents = (
    units: TimelineUnit[],
  ): Array<{
    event: AgentStreamEventPayload;
    timestamp: Date;
    timelineCursor: { epoch: string; seq: number };
  }> =>
    units.map(({ event, timestamp, seqEnd }) => ({
      event,
      timestamp,
      timelineCursor: { epoch: payload.epoch, seq: seqEnd },
    }));

  // ------------------------------------------------------------------
  // Derive bootstrap policy (replace vs incremental)
  // ------------------------------------------------------------------
  const bootstrapPolicy = deriveBootstrapTailTimelinePolicy({
    direction: payload.direction,
    reset: payload.reset,
    epoch: payload.epoch,
    endCursor: payload.endCursor,
    isInitializing,
    hasActiveInitDeferred,
  });
  const replace = bootstrapPolicy.replace;
  const sideEffects: TimelineReducerSideEffect[] = [];
  const resumeTailPolicy = deriveResumeTailPolicy({
    direction: payload.direction,
    reset: payload.reset,
    epoch: payload.epoch,
    windowMaxSeq: payload.window.maxSeq,
    pageStartSeq: payload.startCursor?.seq ?? null,
    currentCursor,
    bootstrapReplace: replace,
  });
  const discard = resumeTailPolicy.kind === "discard";
  // When the live stream has painted past a gap, append-only reconciliation
  // would put the missing rows *after* the reply. Merge by sequence instead.
  const isAhead = (item: StreamItem) =>
    item.timelineCursor?.epoch === payload.epoch &&
    item.timelineCursor.seq > (currentCursor?.endSeq ?? 0);
  const repairsGap =
    currentCursor?.epoch === payload.epoch &&
    payload.direction !== "before" &&
    !replace &&
    resumeTailPolicy.kind !== "replace" &&
    payload.startCursor &&
    payload.startCursor.seq <= currentCursor.endSeq + 1 &&
    payload.endCursor &&
    payload.endCursor.seq > currentCursor.endSeq &&
    (currentHead.some(isAhead) || currentTail.some(isAhead));
  let timelineResult: TimelinePathResult;
  if (discard) {
    timelineResult = {
      tail: currentTail,
      head: currentHead,
      cursor: currentCursor,
      cursorChanged: false,
      older: "unchanged",
      sideEffects: [],
      acknowledgedClientMessageIds: deriveCanonicalAcknowledgements({
        units: timelineUnits,
        epoch: payload.epoch,
        currentTail,
        currentHead,
      }).filter((clientMessageId) => sendingClientMessageIds.includes(clientMessageId)),
    };
  } else if ((payload.mergeWindow === true || repairsGap) && !payload.reset) {
    timelineResult = mergeTimelineWindow({
      timelineUnits,
      payload,
      currentTail,
      currentHead,
      currentCursor,
      toHydratedEvents,
    });
  } else if (replace || resumeTailPolicy.kind === "replace") {
    const isResumeReplacement = resumeTailPolicy.kind === "replace";
    timelineResult = applyTimelineReplacePath({
      timelineUnits,
      payload,
      bootstrapPolicy: isResumeReplacement
        ? { replace: true, catchUpCursor: null }
        : bootstrapPolicy,
      currentTail,
      currentHead,
      sendingClientMessageIds,
      preserveContinuity: shouldPreserveReplacementContinuity({
        isResumeReplacement,
        resumePolicy: resumeTailPolicy,
        currentEpoch: currentCursor?.epoch,
        responseEpoch: payload.epoch,
        reset: payload.reset,
      }),
      toHydratedEvents,
    });
  } else {
    const incrementalUnits =
      resumeTailPolicy.kind === "append" && currentCursor
        ? timelineUnits.filter((unit) => unit.seqEnd > currentCursor.endSeq)
        : timelineUnits;
    timelineResult = applyTimelineIncrementalPath({
      timelineUnits: incrementalUnits,
      payload,
      currentTail,
      currentHead,
      currentCursor,
    });
  }

  reconcileMaterializedTimelineMetadata(
    timelineResult,
    [...timelineUnits, ...revisedUnits],
    payload.epoch,
  );
  if (
    timelineResult.cursor?.epoch === payload.epoch &&
    payload.contentVersion !== undefined &&
    (payload.reset ||
      (payload.direction === "after" && payload.mergeWindow !== true) ||
      !currentCursor)
  ) {
    const contentVersion = payload.reset
      ? payload.contentVersion
      : Math.max(timelineResult.cursor.contentVersion ?? 0, payload.contentVersion);
    if (contentVersion !== timelineResult.cursor.contentVersion) {
      timelineResult.cursor = { ...timelineResult.cursor, contentVersion };
      timelineResult.cursorChanged = true;
    }
  }

  const nextTail = timelineResult.tail;
  const nextHead = timelineResult.head;
  const nextCursor = timelineResult.cursor;
  const cursorChanged = timelineResult.cursorChanged;
  sideEffects.push(...timelineResult.sideEffects);

  // ------------------------------------------------------------------
  // Flush pending agent updates side effect
  // ------------------------------------------------------------------
  sideEffects.push({ type: "flush_pending_updates" });

  // ------------------------------------------------------------------
  // Init resolution
  // ------------------------------------------------------------------
  const shouldResolveDeferredInit = shouldResolveTimelineInit({
    hasActiveInitDeferred,
    hasNewer: payload.hasNewer,
    isInitializing,
    initRequestDirection,
    responseDirection: payload.direction,
    reset: payload.reset,
  });
  const timelineResponseComplete = payload.direction !== "after" || !payload.hasNewer;
  const clearInitializing =
    (shouldResolveDeferredInit || (isInitializing && !hasActiveInitDeferred)) &&
    timelineResponseComplete;

  const initResolution: "resolve" | "reject" | null = shouldResolveDeferredInit ? "resolve" : null;
  const commit =
    currentCursor &&
    nextTail === currentTail &&
    nextHead === currentHead &&
    !cursorChanged &&
    timelineResult.older === "unchanged"
      ? "discard"
      : "apply";

  return {
    commit,
    tail: nextTail,
    head: nextHead,
    cursor: nextCursor,
    cursorChanged,
    older: timelineResult.older,
    initResolution,
    clearInitializing,
    error: null,
    sideEffects,
    acknowledgedClientMessageIds: timelineResult.acknowledgedClientMessageIds,
  };
}
type CommitTimelineStoreActions = Pick<
  ReturnType<typeof useSessionStore.getState>,
  | "setAgentStreamState"
  | "setAgentTimelineHasNewer"
  | "markAgentHistorySynchronized"
  | "applyAgentTimelineResponseState"
>;

// Applies the reducer output's commit decision to the store: a discarded
// page only acknowledges client messages and refreshes has-newer, an applied
// page writes the new timeline slice. Extracted from applyTimelineResponse to
// keep its complexity bounded.
export function commitTimelineResponseResult(input: {
  result: ProcessTimelineResponseOutput;
  payload: Pick<ProcessTimelineResponseInput["payload"], "direction" | "hasNewer" | "mergeWindow">;
  currentNewerAvailable: boolean;
  currentCursor: TimelineCursor | undefined;
  shouldMarkAuthoritativeHistoryApplied: boolean;
  serverId: string;
  agentId: string;
  store: CommitTimelineStoreActions;
}): void {
  const { result, payload } = input;
  const store = input.store;
  // More pages during automatic catch-up do not mean the reader jumped back
  // in history. Detaching here would suppress live events if the next page fails.
  const newer = payload.direction === "before"
    ? input.currentNewerAvailable
    : payload.hasNewer &&
      (payload.direction === "tail" || payload.mergeWindow === true || input.currentNewerAvailable);
  if (result.commit === "discard") {
    if (result.acknowledgedClientMessageIds.length > 0) {
      store.setAgentStreamState(input.serverId, input.agentId, {
        acknowledgedClientMessageIds: result.acknowledgedClientMessageIds,
      });
    }
    if (payload.direction !== "before") {
      store.setAgentTimelineHasNewer(input.serverId, (current) => {
        const next = new Map(current);
        next.set(input.agentId, newer);
        return next;
      });
    }
    store.markAgentHistorySynchronized(input.serverId, input.agentId);
    return;
  }
  store.applyAgentTimelineResponseState(input.serverId, input.agentId, {
    items: result.tail,
    head: result.head,
    range: result.cursorChanged ? (result.cursor ?? null) : (input.currentCursor ?? null),
    older: result.older,
    newer,
    synchronized: input.shouldMarkAuthoritativeHistoryApplied,
    acknowledgedClientMessageIds: result.acknowledgedClientMessageIds,
  });
}

// ---------------------------------------------------------------------------
// processAgentStreamEvent
// ---------------------------------------------------------------------------

export interface ProcessAgentStreamEventInput {
  event: AgentStreamEventPayload;
  seq: number | undefined;
  epoch: string | undefined;
  currentTail: StreamItem[];
  currentHead: StreamItem[];
  currentCursor: TimelineCursor | undefined;
  hasAuthoritativeBaseline?: boolean;
  timestamp: Date;
}

export interface ProcessAgentStreamEventOutput {
  tail: StreamItem[];
  head: StreamItem[];
  changedTail: boolean;
  changedHead: boolean;
  cursor: TimelineCursor | null;
  cursorChanged: boolean;
  acknowledgedClientMessageIds: string[];
  taskSnapshot?: TodoEntry[];
  sideEffects: AgentStreamReducerSideEffect[];
}

export interface AgentStreamReducerEvent {
  event: AgentStreamEventPayload;
  seq: number | undefined;
  epoch: string | undefined;
  timestamp: Date;
}

interface TimelineSequencingGateResult {
  shouldApplyStreamEvent: boolean;
  nextTimelineCursor: TimelineCursor | null;
  cursorChanged: boolean;
  resetLiveTimeline: boolean;
  sideEffects: AgentStreamReducerSideEffect[];
}

export interface ProcessAgentStreamEventsInput {
  events: AgentStreamReducerEvent[];
  currentTail: StreamItem[];
  currentHead: StreamItem[];
  currentCursor: TimelineCursor | undefined;
  hasAuthoritativeBaseline?: boolean;
  isDetached?: boolean;
}

export type AgentStreamReducerSnapshot = Omit<ProcessAgentStreamEventsInput, "events">;

export interface AgentStreamReducerQueue {
  enqueue: (agentId: string, event: AgentStreamReducerEvent) => void;
  flush: () => void;
  flushAgent: (agentId: string) => void;
  dispose: (options?: { flush?: boolean }) => void;
}

export interface CreateAgentStreamReducerQueueInput {
  getSnapshot: (agentId: string) => AgentStreamReducerSnapshot;
  commit: (
    agentId: string,
    result: ProcessAgentStreamEventOutput,
    events: AgentStreamReducerEvent[],
  ) => void;
  handleSideEffects: (agentId: string, sideEffects: AgentStreamReducerSideEffect[]) => void;
  scheduleFlush: (callback: () => void) => number;
  cancelFlush: (id: number) => void;
}

function processTimelineSequencingGate(input: {
  event: AgentStreamEventPayload;
  seq: number | undefined;
  epoch: string | undefined;
  currentCursor: TimelineCursor | undefined;
  hasAuthoritativeBaseline: boolean;
}): TimelineSequencingGateResult {
  const { event, seq, epoch, currentCursor, hasAuthoritativeBaseline } = input;
  const base: TimelineSequencingGateResult = {
    shouldApplyStreamEvent: true,
    nextTimelineCursor: null,
    cursorChanged: false,
    resetLiveTimeline: false,
    sideEffects: [],
  };
  if (event.type !== "timeline" || typeof seq !== "number" || typeof epoch !== "string") {
    return base;
  }
  if (!hasAuthoritativeBaseline) {
    return base;
  }

  const decision = classifySessionTimelineSeq({
    cursor: currentCursor ? { epoch: currentCursor.epoch, endSeq: currentCursor.endSeq } : null,
    epoch,
    seq,
  });

  if (
    decision === "drop_stale" &&
    event.item.type === "tool_call" &&
    event.item.revision !== undefined
  ) {
    // seq identifies a tool row; revision orders updates to that same row.
    return base;
  }

  if (decision === "init") {
    return {
      ...base,
      nextTimelineCursor: { epoch, startSeq: seq, endSeq: seq },
      cursorChanged: true,
    };
  }
  if (decision === "accept") {
    return {
      ...base,
      nextTimelineCursor: {
        ...(currentCursor ?? { epoch, startSeq: seq, endSeq: seq }),
        epoch,
        endSeq: seq,
      },
      cursorChanged: true,
    };
  }
  if (decision === "gap") {
    // Keep the contiguous cursor pinned until history confirms the missing rows.
    // Text is painted separately so a missing tool/prompt cannot join two replies.
    return {
      ...base,
      shouldApplyStreamEvent:
        event.item.type === "tool_call" ||
        event.item.type === "user_message" ||
        event.item.type === "assistant_message",
      sideEffects: currentCursor
        ? [
            {
              type: "catch_up",
              cursor: { epoch: currentCursor.epoch, endSeq: currentCursor.endSeq, throughSeq: seq },
            },
          ]
        : [],
    };
  }
  if (decision === "drop_epoch" && seq === 1) {
    return {
      ...base,
      nextTimelineCursor: { epoch, startSeq: seq, endSeq: seq },
      cursorChanged: true,
      resetLiveTimeline: true,
    };
  }
  if (decision === "drop_epoch" && currentCursor) {
    // Cold history has its own epoch; runtime hydration is not broadcast, so
    // the first live row can start above seq 1. Fetch the authoritative window
    // before accepting rows from the new epoch.
    return {
      ...base,
      shouldApplyStreamEvent: false,
      sideEffects: [
        {
          type: "catch_up",
          cursor: { epoch: currentCursor.epoch, endSeq: currentCursor.endSeq },
        },
      ],
    };
  }
  return {
    ...base,
    shouldApplyStreamEvent: false,
  };
}

function paintUnconfirmedReply(
  tail: StreamItem[],
  head: StreamItem[],
  event: AgentStreamEventPayload,
  timestamp: Date,
  position: { epoch: string; seq: number },
): ApplyStreamEventResult {
  const last = head.at(-1);
  const active = last?.kind === "assistant_message" ? last.unconfirmed : undefined;
  const latest =
    active ??
    tail.findLast(
      (item) =>
        item.kind === "assistant_message" &&
        item.unconfirmed !== undefined &&
        item.timelineCursor?.epoch === position.epoch,
    )?.timelineCursor;
  if (latest && position.seq <= latest.seq) {
    return { tail, head, changedTail: false, changedHead: false };
  }

  // Never resume a confirmed message across an unknown boundary. Contiguous
  // chunks can still stream into a single row without promoting partial blocks.
  const continuing = active && active.seq + 1 === position.seq;
  const nextTail = continuing ? tail : flushHeadToTail(tail, head);
  const base = continuing ? head : [];
  const updated = reduceStreamUpdate(base, event, timestamp, {
    source: "live",
    timelineCursor: position,
    reservedItemIds: continuing ? undefined : new Set(nextTail.map((item) => item.id)),
  });
  const reply = updated.at(-1);
  if (reply?.kind !== "assistant_message" || reply.timelineCursor?.seq !== position.seq) {
    return { tail, head, changedTail: false, changedHead: false };
  }
  const appended = continuing && updated.length === head.length && last?.kind === "assistant_message";
  const unconfirmed = {
    seq: position.seq,
    length: reply.text.length - (appended ? last.text.length : 0),
    previous: appended ? active : undefined,
  };
  return {
    tail: nextTail,
    head: [...updated.slice(0, -1), { ...reply, unconfirmed }],
    changedTail: nextTail !== tail,
    changedHead: true,
  };
}

export function processAgentStreamEvent(
  input: ProcessAgentStreamEventInput,
): ProcessAgentStreamEventOutput {
  const {
    event,
    seq,
    epoch,
    currentTail,
    currentHead,
    currentCursor,
    timestamp,
    hasAuthoritativeBaseline = true,
  } = input;

  const sequencing = processTimelineSequencingGate({
    event,
    seq,
    epoch,
    currentCursor,
    hasAuthoritativeBaseline,
  });
  const timelineCursor =
    event.type === "timeline" && seq !== undefined && epoch !== undefined
      ? { epoch, seq }
      : undefined;

  // ------------------------------------------------------------------
  // Apply stream event to tail/head
  // ------------------------------------------------------------------
  let streamResult: ApplyStreamEventResult;
  if (
    !sequencing.shouldApplyStreamEvent &&
    event.type === "timeline" &&
    event.item.type === "user_message" &&
    currentCursor !== undefined &&
    epoch === currentCursor.epoch &&
    seq !== undefined &&
    seq <= currentCursor.endSeq
  ) {
    // Native identity can arrive after the prompt's seq was already committed.
    // Update only a retained prompt; never append history or flush the live head.
    streamResult = reconcileUserMessageRevision({
      tail: currentTail,
      head: currentHead,
      event,
      timestamp,
      cursor: currentCursor,
      seq,
    });
  } else if (!sequencing.shouldApplyStreamEvent) {
    streamResult = {
      tail: currentTail,
      head: currentHead,
      changedTail: false,
      changedHead: false,
    };
  } else if (!hasAuthoritativeBaseline) {
    if (event.type === "timeline" && event.item.type === "user_message") {
      streamResult = applyStreamEvent({
        tail: currentTail,
        head: currentHead,
        event,
        timestamp,
        source: "live",
        timelineCursor,
        unmatchedUserMessageInsert: "head",
      });
    } else {
      const overlay = applyStreamEvent({
        tail: currentHead,
        head: [],
        event,
        timestamp,
        source: "live",
        timelineCursor,
      });
      streamResult = {
        tail: currentTail,
        head: [...overlay.tail, ...overlay.head],
        changedTail: false,
        changedHead: overlay.changedTail || overlay.changedHead,
      };
    }
  } else if (
    event.type === "timeline" &&
    event.item.type === "assistant_message" &&
    timelineCursor &&
    currentCursor?.epoch === timelineCursor.epoch &&
    timelineCursor.seq > currentCursor.endSeq + 1
  ) {
    streamResult = paintUnconfirmedReply(currentTail, currentHead, event, timestamp, timelineCursor);
  } else {
    streamResult = applyStreamEvent({
      tail: sequencing.resetLiveTimeline ? [] : currentTail,
      head: sequencing.resetLiveTimeline ? [] : currentHead,
      event,
      timestamp,
      source: "live",
      timelineCursor,
    });
  }
  const { tail, head, changedTail, changedHead } = streamResult;

  return {
    tail,
    head,
    changedTail,
    changedHead,
    cursor: sequencing.nextTimelineCursor,
    cursorChanged: sequencing.cursorChanged,
    acknowledgedClientMessageIds: streamResult.acknowledgedClientMessageIds ?? [],
    ...(sequencing.shouldApplyStreamEvent && event.type === "timeline" && event.item.type === "todo"
      ? { taskSnapshot: event.item.items }
      : {}),
    sideEffects: sequencing.sideEffects,
  };
}

function collectExplicitUserMessageAcknowledgements(
  entries: readonly { event: AgentStreamEventPayload }[],
): string[] {
  const clientMessageIds = new Set<string>();
  for (const { event } of entries) {
    if (
      event.type === "timeline" &&
      event.item.type === "user_message" &&
      event.item.clientMessageId
    ) {
      clientMessageIds.add(event.item.clientMessageId);
    }
  }
  return [...clientMessageIds];
}

export function processAgentStreamEvents(
  input: ProcessAgentStreamEventsInput,
): ProcessAgentStreamEventOutput {
  if (input.isDetached) {
    return {
      tail: input.currentTail,
      head: input.currentHead,
      changedTail: false,
      changedHead: false,
      cursor: input.currentCursor ?? null,
      cursorChanged: false,
      acknowledgedClientMessageIds: collectExplicitUserMessageAcknowledgements(input.events),
      sideEffects: [],
    };
  }
  let tail = input.currentTail;
  let head = input.currentHead;
  let cursor = input.currentCursor;
  let changedTail = false;
  let changedHead = false;
  let cursorChanged = false;
  let taskSnapshot: TodoEntry[] | undefined;
  const acknowledgedClientMessageIds = new Set<string>();
  const sideEffects: AgentStreamReducerSideEffect[] = [];

  for (const reducerEvent of input.events) {
    const result = processAgentStreamEvent({
      event: reducerEvent.event,
      seq: reducerEvent.seq,
      epoch: reducerEvent.epoch,
      currentTail: tail,
      currentHead: head,
      currentCursor: cursor,
      hasAuthoritativeBaseline: input.hasAuthoritativeBaseline,
      timestamp: reducerEvent.timestamp,
    });

    tail = result.tail;
    head = result.head;
    changedTail = changedTail || result.changedTail;
    changedHead = changedHead || result.changedHead;
    sideEffects.push(...result.sideEffects);
    for (const clientMessageId of result.acknowledgedClientMessageIds) {
      acknowledgedClientMessageIds.add(clientMessageId);
    }
    if (result.taskSnapshot !== undefined) {
      taskSnapshot = result.taskSnapshot;
    }

    if (result.cursorChanged) {
      cursor = result.cursor ?? undefined;
      cursorChanged = true;
    }
  }

  return {
    tail,
    head,
    changedTail,
    changedHead,
    cursor: cursor ?? null,
    cursorChanged,
    acknowledgedClientMessageIds: [...acknowledgedClientMessageIds],
    ...(taskSnapshot !== undefined ? { taskSnapshot } : {}),
    sideEffects,
  };
}

export function createAgentStreamReducerQueue(
  input: CreateAgentStreamReducerQueueInput,
): AgentStreamReducerQueue {
  const pendingByAgentId = new Map<string, AgentStreamReducerEvent[]>();
  let scheduledFlushId: number | null = null;

  const cancelScheduledFlush = () => {
    if (scheduledFlushId === null) {
      return;
    }
    input.cancelFlush(scheduledFlushId);
    scheduledFlushId = null;
  };

  const flushAgent = (agentId: string) => {
    const events = pendingByAgentId.get(agentId);
    if (!events || events.length === 0) {
      return;
    }
    pendingByAgentId.delete(agentId);
    if (pendingByAgentId.size === 0) {
      cancelScheduledFlush();
    }

    const result = processAgentStreamEvents({
      events,
      ...input.getSnapshot(agentId),
    });

    input.commit(agentId, result, events);
    if (result.sideEffects.length > 0) {
      input.handleSideEffects(agentId, result.sideEffects);
    }
  };

  const flush = () => {
    const agentIds = Array.from(pendingByAgentId.keys());
    for (const agentId of agentIds) {
      flushAgent(agentId);
    }
  };

  const scheduleFlush = () => {
    if (scheduledFlushId !== null) {
      return;
    }
    scheduledFlushId = input.scheduleFlush(() => {
      scheduledFlushId = null;
      flush();
    });
  };

  return {
    enqueue(agentId, event) {
      const pending = pendingByAgentId.get(agentId);
      if (pending) {
        pending.push(event);
      } else {
        pendingByAgentId.set(agentId, [event]);
      }
      scheduleFlush();
    },
    flush,
    flushAgent,
    dispose(options) {
      cancelScheduledFlush();
      if (options?.flush) {
        flush();
      } else {
        pendingByAgentId.clear();
      }
    },
  };
}

interface StreamStatePatch {
  tail?: StreamItem[];
  head?: StreamItem[];
  acknowledgedClientMessageIds?: readonly string[];
  taskSnapshot?: TodoEntry[];
}

export function deriveAgentStreamTurnLiveness(
  events: readonly AgentStreamReducerEvent[],
): TurnLivenessTransition[] {
  const transitions: TurnLivenessTransition[] = [];
  for (const { event, timestamp } of events) {
    if (event.type === "turn_started") {
      transitions.push({
        type: "stream_open",
        turn: { turnId: event.turnId ?? null, startedAt: timestamp },
      });
    } else if (event.type === "working_intent") {
      transitions.push({ type: "working_intent", turnId: event.turnId, intent: event.intent });
    } else if (
      event.type === "turn_completed" ||
      event.type === "turn_failed" ||
      event.type === "turn_canceled"
    ) {
      const outcome =
        event.type === "turn_completed" ? "completed" :
        event.type === "turn_failed" ? "failed" :
        event.reason === "user" ? "user_stopped" : "interrupted";
      transitions.push({ type: "stream_close", turnId: event.turnId ?? null, outcome });
    }
  }
  return transitions;
}

export interface CreateSessionAgentStreamReducerQueueInput {
  serverId: string;
  setAgentStreamState: (serverId: string, agentId: string, state: StreamStatePatch) => void;
  setAgentTimelineCursor: (
    serverId: string,
    state: (prev: Map<string, TimelineCursor>) => Map<string, TimelineCursor>,
  ) => void;
  recoverTimelineGap: (agentId: string, cursor: AgentStreamReducerSideEffect["cursor"]) => void;
}

export function scheduleAgentStreamReducerFlush(callback: () => void): number {
  const id = nextAgentStreamFlushId;
  nextAgentStreamFlushId += 1;
  const run = () => {
    scheduledAgentStreamFlushes.delete(id);
    callback();
  };
  scheduledAgentStreamFlushes.set(id, setTimeout(run, AGENT_STREAM_REDUCER_FLUSH_DELAY_MS));
  return id;
}

export function cancelAgentStreamReducerFlush(id: number) {
  const timeout = scheduledAgentStreamFlushes.get(id);
  if (timeout === undefined) return;
  clearTimeout(timeout);
  scheduledAgentStreamFlushes.delete(id);
}

export function createSessionAgentStreamReducerQueue(
  input: CreateSessionAgentStreamReducerQueueInput,
): AgentStreamReducerQueue {
  const { serverId, setAgentStreamState, setAgentTimelineCursor, recoverTimelineGap } = input;

  return createAgentStreamReducerQueue({
    getSnapshot: (agentId) => {
      const session = useSessionStore.getState().sessions[serverId];
      const timeline = selectAgentTimelineState(session, agentId);
      return {
        currentTail: timeline.status === "cold" ? [] : timeline.items,
        currentHead: session?.agentStreamHead.get(agentId) ?? [],
        currentCursor: timeline.status === "synced" ? (timeline.range ?? undefined) : undefined,
        hasAuthoritativeBaseline: timeline.status === "synced",
        isDetached: timeline.status === "synced" && timeline.newer === "available",
      };
    },
    commit: (agentId, result, events) => {
      if (
        result.changedTail ||
        result.changedHead ||
        result.acknowledgedClientMessageIds.length > 0 ||
        result.taskSnapshot !== undefined
      ) {
        setAgentStreamState(serverId, agentId, {
          ...(result.changedTail ? { tail: result.tail } : {}),
          ...(result.changedHead ? { head: result.head } : {}),
          ...(result.acknowledgedClientMessageIds.length > 0
            ? { acknowledgedClientMessageIds: result.acknowledgedClientMessageIds }
            : {}),
          ...(result.taskSnapshot !== undefined ? { taskSnapshot: result.taskSnapshot } : {}),
        });
      }
      if (result.cursorChanged && result.cursor) {
        const nextCursor = result.cursor;
        const lastEvent = events.at(-1);
        setAgentTimelineCursor(serverId, (prev) => {
          const current = prev.get(agentId);
          if (
            current &&
            lastEvent &&
            typeof lastEvent.seq === "number" &&
            typeof lastEvent.epoch === "string" &&
            current.epoch === lastEvent.epoch &&
            lastEvent.seq >= current.startSeq &&
            lastEvent.seq <= current.endSeq
          ) {
            return prev;
          }
          if (
            current &&
            current.epoch === nextCursor.epoch &&
            current.startSeq === nextCursor.startSeq &&
            current.endSeq === nextCursor.endSeq
          ) {
            return prev;
          }
          const next = new Map(prev);
          next.set(agentId, nextCursor);
          return next;
        });
      }
    },
    handleSideEffects: (agentId, sideEffects) => {
      for (const effect of sideEffects) {
        if (effect.type === "catch_up") {
          recoverTimelineGap(agentId, effect.cursor);
        }
      }
    },
    scheduleFlush: scheduleAgentStreamReducerFlush,
    cancelFlush: cancelAgentStreamReducerFlush,
  });
}
