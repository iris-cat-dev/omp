import { describe, expect, it } from "vitest";
import { reduceTurnLiveness, resolveTurnPresentation, TURN_LIVENESS_IDLE } from "./turn-liveness";

describe("turn activity", () => {
  const startedAt = new Date("2026-07-31T10:00:00.000Z");

  it("ignores a terminal event for another turn", () => {
    const open = reduceTurnLiveness(TURN_LIVENESS_IDLE, {
      type: "stream_open",
      turn: { turnId: "turn-2", startedAt },
    });

    expect(
      reduceTurnLiveness(open, { type: "stream_close", turnId: "turn-1", outcome: "failed" }),
    ).toBe(open);
  });

  it("attributes a user cancellation only to a pending manual stop of the same turn", () => {
    const open = reduceTurnLiveness(TURN_LIVENESS_IDLE, {
      type: "stream_open",
      turn: { turnId: "turn-1", startedAt },
    });
    const close = {
      type: "stream_close",
      turnId: "turn-1",
      outcome: "user_stopped",
    } as const;
    const stop = reduceTurnLiveness(open, {
      type: "cancellation_started",
      requestId: 1,
      kind: "manual_stop",
    });
    expect(resolveTurnPresentation(stop).terminal).toBeUndefined();
    const snapshot = reduceTurnLiveness(stop, { type: "snapshot", activeTurn: null });
    const stopped = reduceTurnLiveness(snapshot, close);
    expect(resolveTurnPresentation(stopped)).toMatchObject({
      isActive: false,
      isCancelling: false,
      terminal: { turnId: "turn-1", outcome: "user_stopped" },
    });
    expect(reduceTurnLiveness(stopped, close)).toBe(stopped);
    const replacement = reduceTurnLiveness(open, {
      type: "cancellation_started",
      requestId: 1,
      kind: "team_lead_interrupt",
    });
    const rejected = reduceTurnLiveness(stop, { type: "cancellation_settled", requestId: 1 });
    for (const current of [open, replacement, rejected]) {
      expect(resolveTurnPresentation(reduceTurnLiveness(current, close)).terminal?.outcome).toBe(
        "interrupted",
      );
    }
    const next = reduceTurnLiveness(stop, {
      type: "stream_open",
      turn: { turnId: "turn-2", startedAt },
    });
    expect(
      resolveTurnPresentation(reduceTurnLiveness(next, { ...close, turnId: "turn-2" })).terminal,
    ).toEqual({ turnId: "turn-2", outcome: "interrupted" });
  });

  it.each(["completed", "failed", "interrupted"] as const)(
    "keeps %s across idle snapshots and clears it on the next turn",
    (outcome) => {
      const open = reduceTurnLiveness(TURN_LIVENESS_IDLE, {
        type: "stream_open",
        turn: { turnId: "turn-1", startedAt },
      });
      const stop = reduceTurnLiveness(open, {
        type: "cancellation_started",
        requestId: 1,
        kind: "manual_stop",
      });
      const closed = reduceTurnLiveness(stop, { type: "stream_close", turnId: "turn-1", outcome });
      expect(resolveTurnPresentation(closed).terminal).toEqual({ turnId: "turn-1", outcome });
      expect(reduceTurnLiveness(closed, { type: "snapshot", activeTurn: null })).toBe(closed);
      const next = reduceTurnLiveness(closed, {
        type: "snapshot",
        activeTurn: { turnId: "turn-2", startedAt },
      });
      expect(resolveTurnPresentation(next).terminal).toBeUndefined();
    },
  );

  it("replaces activity from an authoritative snapshot", () => {
    const open = reduceTurnLiveness(TURN_LIVENESS_IDLE, {
      type: "stream_open",
      turn: { turnId: "turn-1", startedAt },
    });

    expect(reduceTurnLiveness(open, { type: "snapshot", activeTurn: null })).toEqual(
      TURN_LIVENESS_IDLE,
    );
  });

  it("opens an autonomous turn from an authoritative snapshot", () => {
    expect(
      reduceTurnLiveness(TURN_LIVENESS_IDLE, {
        type: "snapshot",
        activeTurn: { turnId: "autonomous-turn-1", startedAt },
      }),
    ).toEqual({
      phase: "open",
      turnId: "autonomous-turn-1",
      startedAt,
      cancellationRequestId: null,
    });
  });

  it("does not let an old cancel completion clear the current request", () => {
    const first = reduceTurnLiveness(TURN_LIVENESS_IDLE, {
      type: "cancellation_started",
      requestId: 1,
      kind: "team_lead_interrupt",
    });
    const second = reduceTurnLiveness(first, {
      type: "cancellation_started",
      requestId: 2,
      kind: "manual_stop",
    });
    expect(resolveTurnPresentation(second).cancellationKind).toBe("manual_stop");

    expect(reduceTurnLiveness(second, { type: "cancellation_settled", requestId: 1 })).toBe(second);
  });

  it("keeps cancellation pending across submission-to-turn handoff", () => {
    const canceling = reduceTurnLiveness(TURN_LIVENESS_IDLE, {
      type: "cancellation_started",
      requestId: 1,
      kind: "interrupt",
    });

    expect(
      reduceTurnLiveness(canceling, {
        type: "stream_open",
        turn: { turnId: "turn-1", startedAt },
      }),
    ).toEqual({
      phase: "open",
      turnId: "turn-1",
      startedAt,
      cancellationRequestId: 1,
      cancellationKind: "interrupt",
    });
  });

  it("shows the latest nonempty intent only for the active turn", () => {
    const open = reduceTurnLiveness(TURN_LIVENESS_IDLE, {
      type: "stream_open",
      turn: { turnId: "turn-1", startedAt },
    });
    const first = reduceTurnLiveness(open, {
      type: "working_intent",
      turnId: "turn-1",
      intent: "Reading files",
    });
    const latest = reduceTurnLiveness(first, {
      type: "working_intent",
      turnId: "turn-1",
      intent: "  Updating code  ",
    });
    expect(resolveTurnPresentation(latest).workingIntent).toBe("Updating code");
    expect(
      reduceTurnLiveness(latest, {
        type: "working_intent",
        turnId: "turn-2",
        intent: "Stale work",
      }),
    ).toBe(latest);
    expect(
      reduceTurnLiveness(latest, {
        type: "working_intent",
        turnId: "turn-1",
        intent: " \n ",
      }),
    ).toBe(latest);
  });

  it("retains intent across same-turn updates but clears it on authoritative reset", () => {
    const restored = reduceTurnLiveness(TURN_LIVENESS_IDLE, {
      type: "snapshot",
      activeTurn: { turnId: "turn-1", startedAt, workingIntent: "Reading files" },
    });
    const reopened = reduceTurnLiveness(restored, {
      type: "stream_open",
      turn: { turnId: "turn-1", startedAt },
    });
    expect(resolveTurnPresentation(reopened).workingIntent).toBe("Reading files");
    const reset = reduceTurnLiveness(reopened, {
      type: "snapshot",
      activeTurn: { turnId: "turn-1", startedAt, workingIntent: null },
    });
    expect(resolveTurnPresentation(reset).workingIntent).toBeUndefined();
    const next = reduceTurnLiveness(restored, {
      type: "stream_open",
      turn: { turnId: "turn-2", startedAt },
    });
    expect(resolveTurnPresentation(next).workingIntent).toBeUndefined();
  });

  it("does not revive working intent after cancellation or terminal close", () => {
    const open = reduceTurnLiveness(TURN_LIVENESS_IDLE, {
      type: "stream_open",
      turn: { turnId: "turn-1", startedAt },
    });
    const cancelling = reduceTurnLiveness(open, {
      type: "cancellation_started",
      requestId: 1,
      kind: "interrupt",
    });
    const update = { type: "working_intent" as const, turnId: "turn-1", intent: "Late work" };
    expect(reduceTurnLiveness(cancelling, update)).toBe(cancelling);
    const closed = reduceTurnLiveness(open, {
      type: "stream_close",
      turnId: "turn-1",
      outcome: "completed",
    });
    expect(reduceTurnLiveness(closed, update)).toBe(closed);
    expect(reduceTurnLiveness(TURN_LIVENESS_IDLE, update)).toBe(TURN_LIVENESS_IDLE);
  });
});
