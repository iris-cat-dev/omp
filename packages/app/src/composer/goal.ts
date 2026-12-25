import {
  AgentGoalLimitsSchema,
  AgentGoalSnapshotSchema,
  type AgentGoalLimits,
  type AgentGoalSnapshot,
} from "@omp-desktop/protocol/messages";

export interface GoalDraft {
  objective: string;
  limits: AgentGoalLimits;
}

export function readGoalDraft(values?: Record<string, unknown>): GoalDraft | null {
  if (values?.workflow_mode !== "goal") return null;
  return {
    objective: typeof values.goal_objective === "string" ? values.goal_objective.trim() : "",
    limits: AgentGoalLimitsSchema.parse(values.goal_limits ?? {}),
  };
}

export function readGoalSnapshot(metadata?: Record<string, unknown>): AgentGoalSnapshot | null {
  if (!metadata || metadata.goalStatus === "dropped") return null;
  const parsed = AgentGoalSnapshotSchema.safeParse({
    id: metadata.goalId,
    objective: metadata.goalObjective,
    status: metadata.goalStatus,
    iterations: metadata.goalIterations ?? undefined,
    maxIterations: metadata.goalMaxIterations ?? undefined,
    timeUsedSeconds: metadata.goalTimeUsedSeconds ?? undefined,
    timeBudgetSeconds: metadata.goalTimeBudgetSeconds ?? undefined,
    tokensUsed: metadata.goalTokensUsed ?? undefined,
    tokenBudget: metadata.goalTokenBudget ?? undefined,
    acceptanceCommand: metadata.goalAcceptanceCommand ?? undefined,
    updatedAt: metadata.goalUpdatedAt ?? undefined,
    stopReason: metadata.goalStopReason ?? undefined,
  });
  return parsed.success ? parsed.data : null;
}

// A saved replacement does not alter the paused native goal until Start. Never
// combine that goal's progress or budgets with the replacement's settings.
export function resolveLiveGoal(snapshot: AgentGoalSnapshot | null, draft: GoalDraft | null) {
  if (!snapshot || snapshot.status === "dropped" || snapshot.status === "complete") return null;
  if (snapshot.status === "active" || !draft?.objective) return snapshot;
  const { objective, limits } = draft;
  return objective === snapshot.objective &&
    limits.maxIterations === snapshot.maxIterations &&
    limits.timeBudgetSeconds === snapshot.timeBudgetSeconds &&
    limits.tokenBudget === snapshot.tokenBudget &&
    limits.acceptanceCommand === snapshot.acceptanceCommand
    ? snapshot
    : null;
}

export const NUMERIC_GOAL_LIMITS = ["maxIterations", "timeBudgetSeconds", "tokenBudget"] as const;
export type GoalLimitFields = Record<(typeof NUMERIC_GOAL_LIMITS)[number], string>;

export function parseGoalLimits(fields: GoalLimitFields, command: string): AgentGoalLimits | null {
  const limits: AgentGoalLimits = {};
  for (const key of NUMERIC_GOAL_LIMITS) {
    const value = fields[key].trim();
    if (!value) continue;
    if (!/^\d+$/.test(value)) return null;
    limits[key] = Number(value);
  }
  if (command.trim()) limits.acceptanceCommand = command.trim();
  const parsed = AgentGoalLimitsSchema.safeParse(limits);
  return parsed.success ? parsed.data : null;
}
