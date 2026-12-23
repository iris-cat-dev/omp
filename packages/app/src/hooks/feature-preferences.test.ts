import { describe, expect, it } from "vitest";
import type { AgentFeature } from "@omp-desktop/protocol/agent-types";
import { defaultTeamSetup } from "@omp-desktop/protocol/agent-team";

import {
  applyFeatureValues,
  pruneFeatureValues,
  resolveFeatureValues,
  resolveWorkflowFeatures,
  retainDraftWorkflowValues,
} from "./feature-preferences";

describe("feature-preferences", () => {
  const features = [
    {
      type: "toggle" as const,
      id: "fast_mode",
      label: "Fast",
      value: false,
    },
    {
      type: "toggle" as const,
      id: "plan_mode",
      label: "Plan",
      value: false,
    },
  ];
  const speedFeature: AgentFeature = {
    id: "fast_mode",
    label: "Speed",
    type: "select",
    value: "off",
    options: [
      { id: "off", label: "Standard" },
      { id: "on", label: "Fast" },
      { id: "ultrafast", label: "Ultrafast" },
    ],
  };

  it("restores persisted values for available features", () => {
    expect(
      resolveFeatureValues({
        features,
        persistedFeatureValues: {
          fast_mode: true,
          unknown_feature: true,
        },
        localFeatureValues: {},
      }),
    ).toEqual({
      fast_mode: true,
    });
  });

  it("prefers local values over persisted values", () => {
    expect(
      resolveFeatureValues({
        features,
        persistedFeatureValues: {
          fast_mode: true,
          plan_mode: false,
        },
        localFeatureValues: {
          fast_mode: false,
        },
      }),
    ).toEqual({
      fast_mode: false,
      plan_mode: false,
    });
  });

  it.each([
    [false, "off"],
    [true, "on"],
  ])("normalizes saved boolean %s for the speed select", (storedValue, expectedValue) => {
    const values = { fast_mode: storedValue };
    expect(
      resolveFeatureValues({
        features: [speedFeature],
        persistedFeatureValues: values,
        localFeatureValues: {},
      }),
    ).toEqual({ fast_mode: expectedValue });
    expect(pruneFeatureValues(values, [speedFeature])).toEqual({
      fast_mode: expectedValue,
    });
    expect(applyFeatureValues([speedFeature], values)[0]).toMatchObject({
      type: "select",
      value: expectedValue,
    });
  });

  it.each(["off", "on", "ultrafast"])("retains the selected %s id without coercion", (value) => {
    const resolved = resolveFeatureValues({
      features: [speedFeature],
      persistedFeatureValues: {},
      localFeatureValues: { fast_mode: value },
    });
    expect(resolved).toEqual({ fast_mode: value });
    expect(applyFeatureValues([speedFeature], resolved)[0]).toMatchObject({ value });
  });

  it("preserves unavailable Ultrafast without applying it or falling back to saved Fast", () => {
    const values = { fast_mode: "ultrafast" };
    for (const availableFeatures of [[], [features[0]]]) {
      const retained = pruneFeatureValues(values, availableFeatures);
      const resolved = resolveFeatureValues({
        features: availableFeatures,
        persistedFeatureValues: { fast_mode: true },
        localFeatureValues: retained,
      });
      expect(retained).toBe(values);
      expect(resolved).toEqual({ fast_mode: "ultrafast" });
      expect(applyFeatureValues(availableFeatures, retained)).toEqual([]);
    }
    const restored = resolveFeatureValues({
      features: [speedFeature],
      persistedFeatureValues: {},
      localFeatureValues: values,
    });
    expect(restored).toEqual({ fast_mode: "ultrafast" });
    expect(applyFeatureValues([speedFeature], restored)[0]).toMatchObject({
      value: "ultrafast",
    });
  });

  it("does not enable a speed tier without an explicit preference", () => {
    const resolved = resolveFeatureValues({
      features: [speedFeature],
      persistedFeatureValues: {},
      localFeatureValues: {},
    });
    expect(resolved).toEqual({});
    expect(applyFeatureValues([speedFeature], resolved)[0]).toBe(speedFeature);
  });

  it.each([
    ["off", false],
    ["on", true],
  ])("adapts the %s standard/Fast id to existing boolean providers", (value, expectedValue) => {
    expect(
      resolveFeatureValues({
        features,
        persistedFeatureValues: { fast_mode: value },
        localFeatureValues: {},
      }),
    ).toEqual({ fast_mode: expectedValue });
    expect(applyFeatureValues(features, { fast_mode: value })[0].value).toBe(expectedValue);
  });

  it("clears a stale effective selection when a draft select value changes", () => {
    const accountFeature = {
      type: "select" as const,
      id: "oauth_account_credential",
      label: "OAuth account",
      value: "automatic",
      effectiveValue: "1",
      options: [
        { id: "automatic", label: "Automatic" },
        { id: "1", label: "Account 1" },
        { id: "2", label: "Account 2" },
      ],
    };

    expect(
      applyFeatureValues([accountFeature], {
        oauth_account_credential: "2",
      }),
    ).toEqual([
      {
        ...accountFeature,
        value: "2",
        effectiveValue: null,
      },
    ]);
    expect(
      applyFeatureValues([accountFeature], {
        oauth_account_credential: "automatic",
      }),
    ).toEqual([accountFeature]);
  });

  it("keeps Goal settings only in the local Goal draft and never restores a run state", () => {
    const values = {
      workflow_mode: "goal",
      goal_objective: "Ship the goal bar",
      goal_limits: { maxIterations: 3, acceptanceCommand: "bun test" },
      goal_status: "active",
      unknown_feature: true,
    };
    const workflowFeatures = [
      {
        type: "select" as const,
        id: "workflow_mode",
        label: "Workflow",
        value: "standard",
        options: ["standard", "goal"].map((id) => ({ id, label: id })),
      },
    ];

    const expected = {
      workflow_mode: "goal",
      goal_objective: values.goal_objective,
      goal_limits: values.goal_limits,
    };
    expect(pruneFeatureValues(values, workflowFeatures)).toEqual(expected);
    expect(
      resolveFeatureValues({
        features: workflowFeatures,
        persistedFeatureValues: {},
        localFeatureValues: values,
      }),
    ).toEqual(expected);
    expect(pruneFeatureValues({ ...values, workflow_mode: "standard" }, workflowFeatures)).toEqual({
      workflow_mode: "standard",
    });
    expect(retainDraftWorkflowValues(values, true, false)).toEqual({});
  });

  it("retains the active draft's limits and objective while the provider settles", () => {
    expect(
      retainDraftWorkflowValues({
        workflow_mode: "goal",
        goal_objective: "Ship the goal bar",
        goal_limits: { timeBudgetSeconds: 120 },
        workflow_locale: "zh-CN",
        fast_mode: true,
      }),
    ).toEqual({
      workflow_mode: "goal",
      goal_objective: "Ship the goal bar",
      goal_limits: { timeBudgetSeconds: 120 },
      workflow_locale: "zh-CN",
    });
  });

  it("normalizes stale OMP session selections without changing another provider's workflow", () => {
    const workflow: AgentFeature = {
      type: "select",
      id: "workflow_mode",
      label: "Workflow",
      value: "enhanced",
      effectiveValue: "enhanced",
      options: ["standard", "enhanced", "team"].map((id) => ({ id, label: id })),
    };
    const workflowFeatures = [workflow];
    expect(resolveWorkflowFeatures(workflowFeatures, "omp", true)).toEqual([
      {
        ...workflow,
        value: "standard",
        effectiveValue: "standard",
        options: [workflow.options[0], workflow.options[2]],
      },
    ]);
    expect(resolveWorkflowFeatures(workflowFeatures, "custom", true)).toBe(workflowFeatures);
  });

  it("keeps Goal in the OMP workflow, without separate status or thinking controls", () => {
    const workflow: AgentFeature = {
      type: "select",
      id: "workflow_mode",
      label: "Workflow",
      value: "goal",
      effectiveValue: "goal",
      options: ["standard", "chat", "plan", "goal", "team"].map((id) => ({ id, label: id })),
    };
    expect(
      resolveWorkflowFeatures(
        [workflow, { type: "toggle", id: "goal_status", label: "Goal status", value: true }],
        "omp",
        true,
      ),
    ).toEqual([workflow]);
    expect(resolveWorkflowFeatures([workflow], "antigravity", true)).toEqual([
      {
        ...workflow,
        value: "standard",
        effectiveValue: "standard",
        options: workflow.options.filter(({ id }) => id !== "goal"),
      },
    ]);
  });

  it("keeps a Team setup only for an explicitly selected and advertised Team workflow", () => {
    const workflow: AgentFeature = {
      id: "workflow_mode",
      label: "Workflow",
      type: "select",
      value: "standard",
      options: [
        { id: "standard", label: "Standard" },
        { id: "team", label: "Team" },
      ],
    };
    const team = { workflow_mode: "team", team_setup: defaultTeamSetup() };
    expect(pruneFeatureValues(team, [workflow])).toBe(team);
    expect(retainDraftWorkflowValues(team, false)).toEqual({});
    expect(
      pruneFeatureValues(team, [{ ...workflow, options: workflow.options.slice(0, 1) }]),
    ).toEqual({});
    expect(
      resolveFeatureValues({
        features: [workflow],
        persistedFeatureValues: { team_setup: team.team_setup },
        localFeatureValues: { ...team, workflow_mode: "standard" },
      }),
    ).toEqual({ workflow_mode: "standard" });
  });
});
