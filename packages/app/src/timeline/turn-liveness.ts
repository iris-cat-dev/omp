export interface ActiveTurnIdentity {
  turnId: string | null;
  startedAt: Date | null;
  workingIntent?: string | null;
}

interface TurnTerminal {
  turnId: string | null;
  outcome: "completed" | "failed" | "user_stopped" | "interrupted";
}

export type TurnCancellationKind = "manual_stop" | "team_lead_interrupt" | "interrupt" | "recovery";

export type TurnLiveness = {
  cancellationRequestId: number | null;
  cancellationKind?: TurnCancellationKind;
  manualStopTurnId?: string;
} & (
  | { phase: "idle"; terminal?: TurnTerminal }
  | {
      phase: "open";
      turnId: string | null;
      startedAt: Date | null;
      workingIntent?: string;
    }
);

export type TurnLivenessTransition =
  | { type: "snapshot"; activeTurn: ActiveTurnIdentity | null }
  | { type: "stream_open"; turn: ActiveTurnIdentity }
  | ({ type: "stream_close" } & TurnTerminal)
  | { type: "working_intent"; turnId: string; intent: string }
  | { type: "cancellation_started"; requestId: number; kind: TurnCancellationKind }
  | { type: "cancellation_settled"; requestId: number };

export const TURN_LIVENESS_IDLE: TurnLiveness = {
  phase: "idle",
  cancellationRequestId: null,
};

export function readTurnLiveness(
  turns: ReadonlyMap<string, TurnLiveness>,
  agentId: string,
): TurnLiveness {
  return turns.get(agentId) ?? TURN_LIVENESS_IDLE;
}

export function applyTurnLivenessTransition(
  turns: ReadonlyMap<string, TurnLiveness>,
  agentId: string,
  transition: TurnLivenessTransition | readonly TurnLivenessTransition[],
): Map<string, TurnLiveness> {
  const current = readTurnLiveness(turns, agentId);
  const transitions = Array.isArray(transition) ? transition : [transition];
  const next = transitions.reduce(reduceTurnLiveness, current);
  if (next === current) return turns as Map<string, TurnLiveness>;
  const updated = new Map(turns);
  if (next.phase === "idle" && !next.terminal && next.cancellationRequestId === null) {
    updated.delete(agentId);
  } else {
    updated.set(agentId, next);
  }
  return updated;
}

export interface TurnPresentation {
  isActive: boolean;
  isCancelling: boolean;
  cancellationKind?: TurnCancellationKind;
  startedAt: Date | null;
  turnId: string | null;
  workingIntent?: string;
  terminal?: TurnTerminal;
}

export function resolveTurnPresentation(liveness: TurnLiveness): TurnPresentation {
  if (liveness.phase === "open") {
    return {
      isActive: true,
      isCancelling: liveness.cancellationRequestId !== null,
      cancellationKind: liveness.cancellationKind,
      startedAt: liveness.startedAt,
      turnId: liveness.turnId,
      ...(liveness.workingIntent ? { workingIntent: liveness.workingIntent } : {}),
    };
  }
  return {
    isActive: false,
    isCancelling: liveness.cancellationRequestId !== null,
    cancellationKind: liveness.cancellationKind,
    startedAt: null,
    turnId: null,
    ...(liveness.terminal ? { terminal: liveness.terminal } : {}),
  };
}

function closeTurn(current: TurnLiveness, { turnId, outcome }: TurnTerminal): TurnLiveness {
  // COMPAT(agentTurnIdentity): added in v0.2.6, remove after 2027-01-31 once daemon floor >= v0.2.6.
  const targetsDifferentIdentifiedTurn =
    current.phase === "open" &&
    turnId !== null &&
    current.turnId !== null &&
    turnId !== current.turnId;
  if (targetsDifferentIdentifiedTurn) return current;
  if (turnId && current.phase === "idle" && current.terminal?.turnId === turnId) return current;
  // Reload and replacement can also interrupt a provider. A cancellation RPC
  // alone, or a provider's "user" reason alone, is not proof of a manual stop.
  const id = turnId ?? (current.phase === "open" ? current.turnId : null);
  return {
    phase: "idle",
    cancellationRequestId: null,
    terminal: {
      turnId: id,
      outcome:
        outcome === "user_stopped" && current.manualStopTurnId !== id ? "interrupted" : outcome,
    },
  };
}

function openTurn(current: TurnLiveness, activeTurn: ActiveTurnIdentity): TurnLiveness {
  // COMPAT(agentTurnIdentity): added in v0.2.6, remove after 2027-01-31 once daemon floor >= v0.2.6.
  const sameTurn =
    current.phase === "open" &&
    ((activeTurn.turnId !== null && current.turnId === activeTurn.turnId) ||
      (activeTurn.turnId === null && current.turnId === null));
  const workingIntent =
    activeTurn.workingIntent === undefined
      ? sameTurn && current.phase === "open"
        ? current.workingIntent
        : undefined
      : activeTurn.workingIntent || undefined;
  const keepCancellation = sameTurn || current.phase === "idle";
  return {
    phase: "open",
    turnId: activeTurn.turnId,
    startedAt: sameTurn ? (current.startedAt ?? activeTurn.startedAt) : activeTurn.startedAt,
    ...(workingIntent ? { workingIntent } : {}),
    ...(current.manualStopTurnId === activeTurn.turnId
      ? { manualStopTurnId: current.manualStopTurnId }
      : {}),
    cancellationRequestId: keepCancellation ? current.cancellationRequestId : null,
    cancellationKind: keepCancellation ? current.cancellationKind : undefined,
  };
}

export function reduceTurnLiveness(
  current: TurnLiveness,
  transition: TurnLivenessTransition,
): TurnLiveness {
  if (transition.type === "cancellation_started") {
    if (current.cancellationRequestId === transition.requestId) return current;
    return {
      ...current,
      cancellationRequestId: transition.requestId,
      cancellationKind: transition.kind,
      manualStopTurnId:
        transition.kind === "manual_stop" && current.phase === "open"
          ? (current.turnId ?? undefined)
          : undefined,
    };
  }

  if (transition.type === "cancellation_settled") {
    if (current.cancellationRequestId !== transition.requestId) return current;
    return {
      ...current,
      cancellationRequestId: null,
      cancellationKind: undefined,
      manualStopTurnId: undefined,
    };
  }

  if (transition.type === "working_intent") {
    if (
      current.phase !== "open" ||
      current.turnId !== transition.turnId ||
      current.cancellationRequestId !== null
    ) {
      return current;
    }
    const intent = transition.intent.trim();
    return !intent || current.workingIntent === intent
      ? current
      : { ...current, workingIntent: intent };
  }

  if (transition.type === "stream_close") {
    return closeTurn(current, transition);
  }

  const activeTurn = transition.type === "snapshot" ? transition.activeTurn : transition.turn;
  if (!activeTurn) {
    if (current.phase === "idle") {
      return current.terminal || current.manualStopTurnId ? current : TURN_LIVENESS_IDLE;
    }
    // A directory update may arrive before the corresponding terminal event.
    if (current.manualStopTurnId) {
      return {
        phase: "idle",
        cancellationRequestId: current.cancellationRequestId,
        cancellationKind: current.cancellationKind,
        manualStopTurnId: current.manualStopTurnId,
      };
    }
    return TURN_LIVENESS_IDLE;
  }
  return openTurn(current, activeTurn);
}
