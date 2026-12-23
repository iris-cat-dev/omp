import { describe, expect, it } from "vitest";
import { parseGoalLimits, readGoalDraft, readGoalSnapshot, resolveLiveGoal } from "./goal";

const limits = {
  maxIterations: 5,
  timeBudgetSeconds: 600,
  tokenBudget: 10_000,
  acceptanceCommand: "bun test",
};
const draft = { objective: "Fix the failing tests", limits };
const paused = {
  id: "g1",
  objective: draft.objective,
  status: "paused" as const,
  ...limits,
  iterations: 2,
  timeUsedSeconds: 17,
  tokensUsed: 123,
  updatedAt: "2026-10-01T12:34:56.000Z",
  stopReason: "no-progress",
};

describe("Goal editor", () => {
  const empty = { maxIterations: "", timeBudgetSeconds: "", tokenBudget: "" };
  it("clears removed settings and allows limits on a first-message goal", () => {
    expect(parseGoalLimits(empty, " ")).toEqual({});
    const parsed = parseGoalLimits(
      { maxIterations: "5", timeBudgetSeconds: "600", tokenBudget: "10000" },
      "  bun test  ",
    );
    expect(parsed).toEqual(limits);
    expect(readGoalDraft({ workflow_mode: "goal", goal_limits: parsed })).toEqual({
      objective: "",
      limits,
    });
    expect(readGoalDraft({ workflow_mode: "standard", goal_limits: limits })).toBeNull();
  });

  it.each(["0", "-3", "3.5", "1e3", "9007199254740992", "ten"])(
    "rejects %s rather than silently removing a limit",
    (value) => expect(parseGoalLimits({ ...empty, maxIterations: value }, "")).toBeNull(),
  );
});

describe("Goal telemetry", () => {
  it("projects all native progress, ignores cleared reasons, and never reactivates a terminal goal", () => {
    const metadata = {
      goalId: paused.id,
      goalObjective: paused.objective,
      goalStatus: paused.status,
      goalIterations: paused.iterations,
      goalMaxIterations: paused.maxIterations,
      goalTimeUsedSeconds: paused.timeUsedSeconds,
      goalTimeBudgetSeconds: paused.timeBudgetSeconds,
      goalTokenBudget: paused.tokenBudget,
      goalTokensUsed: paused.tokensUsed,
      goalUpdatedAt: paused.updatedAt,
      goalAcceptanceCommand: paused.acceptanceCommand,
      goalStopReason: paused.stopReason,
    };
    expect(readGoalSnapshot(metadata)).toEqual(paused);
    expect(readGoalSnapshot({ ...metadata, goalStopReason: null })?.stopReason).toBeUndefined();
    expect(readGoalSnapshot({ ...metadata, goalStatus: "dropped" })).toBeNull();
    expect(readGoalSnapshot({ source: "omp_goal_updated" })).toBeNull();
    const complete = readGoalSnapshot({ ...metadata, goalStatus: "complete" });
    expect(complete?.tokensUsed).toBe(paused.tokensUsed);
    expect(resolveLiveGoal(complete, null)).toBeNull();
  });

  it("prefers saved edits over a paused run but never masks an active run", () => {
    expect(resolveLiveGoal(paused, draft)).toBe(paused);
    expect(resolveLiveGoal(paused, { ...draft, objective: "New goal" })).toBeNull();
    expect(resolveLiveGoal(paused, { ...draft, limits: {} })).toBeNull();
    const replacement = { ...draft, limits: { ...limits, acceptanceCommand: "bun run lint" } };
    expect(resolveLiveGoal({ ...paused, status: "budget-limited" }, replacement)).toBeNull();
    const active = { ...paused, status: "active" as const };
    expect(resolveLiveGoal(active, replacement)).toBe(active);
  });
});
