import type { AgentTimelineItem } from "@omp-desktop/protocol/agent-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  beginSendTiming,
  bindSendTiming,
  captureSendActionTime,
  getSendDispatchObserver,
  observeSendStreamEvent,
  recordSendAck,
  recordSendBubbleCommit,
  recordSendFailure,
  recordSendQueued,
  takeQueuedSendTiming,
} from "./send-timing";

const timing = globalThis.ompSendTiming;
let now = 0;

function timeline(
  item: AgentTimelineItem,
  turnId: string,
  seq: number,
  agentId = "private-agent",
  epoch = "private-epoch",
): void {
  observeSendStreamEvent(
    "private-server",
    agentId,
    { type: "timeline", provider: "codex", item, turnId },
    seq,
    epoch,
  );
}

function acceptSend(clientMessageId: string, turnId: string, seq: number): void {
  timeline({ type: "user_message", text: "private prompt", clientMessageId }, turnId, seq);
}

function startSend(messageId: string, previousTurnId?: string) {
  const id = beginSendTiming(captureSendActionTime(), "send");
  bindSendTiming(id, messageId, "private-server", "private-agent", previousTurnId);
  return id;
}

beforeEach(() => {
  timing.disable();
  timing.clear();
  now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
});

afterEach(() => {
  timing.disable();
  timing.clear();
  vi.restoreAllMocks();
});

describe("send timings", () => {
  it("does not capture while disabled and returns detached elapsed stages when enabled", () => {
    expect(startSend("private-client")).toBeUndefined();
    expect(timing.snapshot()).toEqual([]);
    timing.enable();
    const id = startSend("private-client");
    now = 5;
    recordSendBubbleCommit("private-client");
    now = 15;
    getSendDispatchObserver(id)?.();
    now = 25;
    acceptSend("private-client", "private-turn", 1);
    now = 30;
    recordSendAck(id);
    now = 40;
    timeline({ type: "assistant_message", text: "private reply" }, "private-turn", 2);
    now = 50;
    recordSendBubbleCommit("private-client");
    timeline({ type: "assistant_message", text: "private continuation" }, "private-turn", 3);
    const expected = {
      id,
      kind: "send",
      actionMs: 0,
      bubbleMs: 5,
      dispatchedMs: 15,
      canonicalAckMs: 25,
      ackMs: 30,
      firstReplyMs: 40,
    };
    const snapshot = timing.snapshot();
    expect(snapshot).toEqual([expected]);
    snapshot[0]!.bubbleMs = 123;
    expect(timing.snapshot()).toEqual([expected]);
  });

  it("does not cross-attribute overlapping sends, stale epochs or background output", () => {
    timing.enable();
    const first = startSend("first-client");
    const second = startSend("second-client");
    getSendDispatchObserver(first)?.();
    getSendDispatchObserver(second)?.();
    acceptSend("first-client", "first-turn", 8);
    acceptSend("second-client", "second-turn", 9);
    now = 10;
    const reply = { type: "assistant_message", text: "private reply" } as const;
    timeline(reply, "first-turn", 10, "child-agent");
    timeline(reply, "first-turn", 10, "private-agent", "stale-epoch");
    timeline(reply, "first-turn", 7);
    timeline({ ...reply, customMessage: { customType: "background" } }, "first-turn", 11);
    expect(timing.snapshot().map((entry) => entry.firstReplyMs)).toEqual([undefined, undefined]);
    now = 20;
    timeline(reply, "second-turn", 12);
    now = 30;
    timeline(reply, "first-turn", 13);
    expect(timing.snapshot().map((entry) => entry.firstReplyMs)).toEqual([30, 20]);
  });

  it("leaves same-turn steers unattributed", () => {
    timing.enable();
    const first = startSend("first-client");
    getSendDispatchObserver(first)?.();
    acceptSend("first-client", "shared-turn", 1);
    const second = startSend("steer-client", "shared-turn");
    getSendDispatchObserver(second)?.();
    acceptSend("steer-client", "shared-turn", 2);
    timeline({ type: "assistant_message", text: "ambiguous reply" }, "shared-turn", 3);
    expect(timing.snapshot().map((entry) => entry.firstReplyMs)).toEqual([undefined, undefined]);
  });

  it("preserves queue wait but doesn't give a failed attempt's timings to a retry", () => {
    timing.enable();
    recordSendQueued(captureSendActionTime(), "queue-id");
    now = 20;
    const first = takeQueuedSendTiming("queue-id");
    expect(first).toBeDefined();
    bindSendTiming(first, "failed-client", "private-server", "private-agent");
    now = 25;
    recordSendFailure(first);
    expect(takeQueuedSendTiming("queue-id")).toBeUndefined();
    const retry = startSend("retry-client");
    now = 30;
    getSendDispatchObserver(retry)?.();
    now = 35;
    recordSendAck(retry);
    expect(timing.snapshot()).toEqual([
      { id: first, kind: "queued", actionMs: 0, dequeuedMs: 20, failedMs: 25 },
      { id: retry, kind: "send", actionMs: 0, dispatchedMs: 5, ackMs: 10 },
    ]);
  });

  it("evicts older samples and invalidates inflight callbacks on disable and clear", () => {
    timing.enable();
    const first = startSend("evicted-client");
    const staleDispatch = getSendDispatchObserver(first);
    for (let i = 0; i < 100; i++) startSend(`client-${i}`);
    staleDispatch?.();
    recordSendBubbleCommit("evicted-client");
    expect(timing.snapshot()).toHaveLength(100);
    expect(timing.snapshot().some((entry) => entry.id === first)).toBe(false);
    const last = startSend("disabled-client");
    const disabledDispatch = getSendDispatchObserver(last);
    timing.disable();
    timing.enable();
    disabledDispatch?.();
    expect(timing.snapshot().at(-1)).toEqual({ id: last, kind: "send", actionMs: 0 });
    const staleAction = captureSendActionTime();
    timing.clear();
    expect(beginSendTiming(staleAction, "send")).toBeUndefined();
    expect(timing.snapshot()).toEqual([]);
  });
});
