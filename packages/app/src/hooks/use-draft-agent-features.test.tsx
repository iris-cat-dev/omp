// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultTeamSetup, TEAM_SETUP_FEATURE_ID } from "@omp-desktop/protocol/agent-team";
import type {
  AgentFeature,
  AgentModelDefinition,
  ProviderSnapshotEntry,
} from "@omp-desktop/protocol/agent-types";
import { useDraftAgentFeatures, type DraftAgentFeaturesResult } from "./use-draft-agent-features";

const state = vi.hoisted(() => ({
  entries: [] as ProviderSnapshotEntry[],
  hostSupportsTeam: false,
  hostSupportsWorkerSpeed: false,
  hostSupportsDraftFeatureScopes: true,
  saved: {} as Record<string, unknown>,
  listProviderFeatures: vi.fn(),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({
    listProviderFeatures: state.listProviderFeatures,
    getLastServerInfoMessage: () => ({
      features: { ompTeamWorkerSpeed: state.hostSupportsWorkerSpeed },
    }),
  }),
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: unknown, feature: string) => {
    if (feature === "ompTeamWorkflow") return state.hostSupportsTeam;
    if (feature === "draftFeatureScopes") return state.hostSupportsDraftFeatureScopes;
    return false;
  },
}));
vi.mock("./use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: state.entries }),
}));
vi.mock("./use-form-preferences", () => ({
  useFormPreferences: () => ({
    preferences: { providerPreferences: { omp: { featureValues: state.saved } } },
    updatePreferences: vi.fn(),
  }),
  mergeProviderPreferences: vi.fn(),
}));

const legacy: AgentFeature = { id: "fast_mode", label: "Fast", type: "toggle", value: false };
const speed: AgentFeature = {
  id: "fast_mode",
  label: "Speed",
  type: "select",
  value: "off",
  options: ["off", "on", "ultrafast"].map((id) => ({ id, label: id })),
};
function catalogModel(id: string, features?: AgentFeature[]): AgentModelDefinition {
  return {
    provider: "omp",
    id,
    label: id,
    ...(features ? { metadata: { draftFeatures: features } } : {}),
  };
}
function setModels(models: AgentModelDefinition[]) {
  state.entries = [{ provider: "omp", status: "ready", enabled: true, models }];
}
let root: Root;
let queryClient: QueryClient;
let result: DraftAgentFeaturesResult;
function Probe(props: {
  modelId: string;
  draftKey?: string;
  initialFeatureValues?: Record<string, unknown>;
  initialWorkflowMode?: "chat";
  allowTeam?: boolean;
}) {
  result = useDraftAgentFeatures({
    draftKey: props.draftKey,
    serverId: "draft-host",
    provider: "omp",
    cwd: "/workspace",
    modeId: "full",
    modelId: props.modelId,
    thinkingOptionId: null,
    persistPreferences: false,
    initialFeatureValues: props.initialFeatureValues,
    initialWorkflowMode: props.initialWorkflowMode,
    allowTeam: props.allowTeam,
  });
  return null;
}
async function render(
  modelId: string,
  initialFeatureValues?: Record<string, unknown>,
  initialWorkflowMode?: "chat",
  allowTeam?: boolean,
  draftKey?: string,
) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Probe
          modelId={modelId}
          draftKey={draftKey}
          initialFeatureValues={initialFeatureValues}
          initialWorkflowMode={initialWorkflowMode}
          allowTeam={allowTeam}
        />
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() => expect(result.isLoading).toBe(false));
}
function selectedSpeed() {
  return result.features.find((feature) => feature.id === "fast_mode");
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.saved = {};
  state.hostSupportsTeam = false;
  state.hostSupportsWorkerSpeed = false;
  state.hostSupportsDraftFeatureScopes = true;
  state.listProviderFeatures.mockReset();
  state.listProviderFeatures.mockResolvedValue({ features: [] });
  state.entries = [];
  root = createRoot(document.createElement("div"));
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  vi.unstubAllGlobals();
});

it("starts an explicitly configured Chat draft without carrying over the source goal", async () => {
  const workflow: AgentFeature = {
    id: "workflow_mode",
    label: "Workflow",
    type: "select",
    value: "standard",
    options: ["standard", "chat", "goal"].map((id) => ({ id, label: id })),
  };
  state.listProviderFeatures.mockResolvedValue({ features: [workflow] });
  await render("supported", { workflow_mode: "goal", goal_objective: "Source objective" }, "chat");

  expect(result.features.find((feature) => feature.id === "workflow_mode")?.value).toBe("chat");
  expect(result.featureValues?.workflow_mode).toBe("chat");
  expect(result.featureValues?.goal_objective).toBeUndefined();
});

it("does not carry a verification command into a new target of the same composer", async () => {
  const workflow: AgentFeature = {
    id: "workflow_mode",
    label: "Workflow",
    type: "select",
    value: "standard",
    options: ["standard", "goal"].map((id) => ({ id, label: id })),
  };
  state.listProviderFeatures.mockResolvedValue({ features: [workflow] });
  await render("supported", undefined, undefined, true, "first");
  act(() => {
    result.setFeatureValue("workflow_mode", "goal");
    result.setFeatureValue("goal_limits", { acceptanceCommand: "bun test" });
  });
  expect(result.featureValues?.goal_limits).toEqual({ acceptanceCommand: "bun test" });
  await render("supported", undefined, undefined, true, "second");
  expect(result.featureValues?.workflow_mode).toBeUndefined();
  expect(result.featureValues?.goal_limits).toBeUndefined();
});

it("opens an inherited Goal draft as Standard without selecting Persistent", async () => {
  setModels([
    catalogModel("cached", [
      {
        id: "workflow_mode",
        type: "select",
        label: "Workflow",
        value: "goal",
        options: ["standard", "chat", "goal"].map((id) => ({ id, label: id })),
      },
    ]),
  ]);
  await render("cached", {
    workflow_mode: "goal",
    goal_objective: "Old objective",
    goal_limits: { tokenBudget: 1000 },
    goal_status: "active",
  });
  expect(result.features.find((feature) => feature.id === "workflow_mode")?.value).toBe("standard");
  expect(result.featureValues).toMatchObject({ workflow_mode: "standard" });
  expect(result.featureValues).not.toHaveProperty("goal_objective");
  expect(result.featureValues).not.toHaveProperty("goal_limits");
  expect(result.featureValues).not.toHaveProperty("goal_status");
  expect(result.featureValues).not.toHaveProperty("thinking");

  act(() => {
    result.setFeatureValue("workflow_mode", "goal");
    result.setFeatureValue("goal_objective", "New objective");
    result.setFeatureValue("goal_limits", { maxIterations: 4 });
  });
  expect(result.featureValues).toMatchObject({
    workflow_mode: "goal",
    goal_objective: "New objective",
    goal_limits: { maxIterations: 4 },
  });
  expect(result.featureValues).not.toHaveProperty("thinking");
  act(() => {
    result.setFeatureValue("workflow_mode", "standard");
    result.setFeatureValue("workflow_mode", "goal");
  });
  expect(result.featureValues).not.toHaveProperty("goal_objective");
  expect(result.featureValues).not.toHaveProperty("goal_limits");
});

it("opens an inherited OMP draft on Standard when the cached workflow predates the merge", async () => {
  const workflow: AgentFeature = {
    id: "workflow_mode",
    type: "select",
    label: "Workflow",
    value: "enhanced",
    options: ["standard", "chat", "enhanced", "plan", "goal"].map((id) => ({ id, label: id })),
  };
  setModels([catalogModel("cached", [workflow])]);
  await render("cached", { workflow_mode: "enhanced" });

  expect(result.features).toEqual([
    {
      ...workflow,
      value: "standard",
      options: workflow.options.filter(({ id }) => id !== "enhanced"),
    },
  ]);
  expect(result.featureValues?.workflow_mode).toBeUndefined();
  act(() => result.setFeatureValue("workflow_mode", "plan"));
  expect(result.featureValues?.workflow_mode).toBe("plan");
});

it("normalizes a saved legacy OMP workflow even without feature metadata", async () => {
  state.saved = { workflow_mode: "enhanced" };
  state.hostSupportsDraftFeatureScopes = false;
  await render("uncached");
  expect(result.featureValues?.workflow_mode).toBe("standard");
});

it("removes the root-only Team workflow when an open draft becomes a child", async () => {
  state.hostSupportsTeam = true;
  const workflow: AgentFeature = {
    id: "workflow_mode",
    label: "Workflow",
    type: "select",
    value: "standard",
    options: ["standard", "chat", "team"].map((id) => ({ id, label: id })),
  };
  state.listProviderFeatures.mockResolvedValue({ features: [workflow] });
  await render("supported");
  act(() => result.setFeatureValue("workflow_mode", "team"));
  expect(result.featureValues?.workflow_mode).toBe("team");

  await render("supported", undefined, undefined, false);
  expect(result.features.find((feature) => feature.id === "workflow_mode")).toMatchObject({
    value: "standard",
    options: workflow.options.filter(({ id }) => id !== "team"),
  });
  expect(result.featureValues?.workflow_mode).toBeUndefined();
});

it("drops only the draft Lead's account pin when its model leaves Codex", async () => {
  state.hostSupportsTeam = true;
  const workflow: AgentFeature = {
    id: "workflow_mode",
    label: "Workflow",
    type: "select",
    value: "standard",
    options: ["standard", "team"].map((id) => ({ id, label: id })),
  };
  state.listProviderFeatures.mockResolvedValue({ features: [workflow] });
  const codex = "openai-codex/gpt-5.4";
  const setup = defaultTeamSetup();
  setup.workers[0] = { ...setup.workers[0]!, modelId: codex, accountId: "22" };

  await render(codex);
  act(() => {
    result.setFeatureValue("workflow_mode", "team");
    result.setFeatureValue(TEAM_SETUP_FEATURE_ID, { ...setup, leadAccountId: "11" });
  });
  expect(result.featureValues?.[TEAM_SETUP_FEATURE_ID]).toHaveProperty("leadAccountId", "11");

  await render("anthropic/claude-opus-4-6");
  await render(codex);
  expect(result.featureValues?.[TEAM_SETUP_FEATURE_ID]).toEqual(setup);
});

it("filters inherited speeds when a draft changes lead model and all speeds on a legacy host", async () => {
  state.hostSupportsTeam = true;
  state.hostSupportsWorkerSpeed = true;
  const workflow: AgentFeature = {
    id: "workflow_mode",
    label: "Workflow",
    type: "select",
    value: "standard",
    options: ["standard", "team"].map((id) => ({ id, label: id })),
  };
  state.listProviderFeatures.mockResolvedValue({ features: [workflow] });
  setModels([catalogModel("priority", [speed]), catalogModel("limited", [legacy])]);
  const setup = defaultTeamSetup();
  setup.workers[0]!.speed = "ultrafast";
  setup.workers.push({
    id: crypto.randomUUID(),
    name: "Pinned",
    modelId: "priority",
    speed: "fast",
  });
  await render("priority");
  act(() => {
    result.setFeatureValue("workflow_mode", "team");
    result.setFeatureValue(TEAM_SETUP_FEATURE_ID, setup);
  });
  expect(result.featureValues?.[TEAM_SETUP_FEATURE_ID]).toEqual(setup);
  const ready = state.entries;
  for (const status of ["loading", "error"] as const) {
    state.entries = [{ provider: "omp", status, enabled: true }];
    await render("priority");
    expect(result.featureValues?.[TEAM_SETUP_FEATURE_ID]).toEqual(setup);
  }
  state.entries = ready;
  await render("limited");
  expect(result.featureValues?.[TEAM_SETUP_FEATURE_ID]).not.toHaveProperty("workers.0.speed");
  expect(result.featureValues?.[TEAM_SETUP_FEATURE_ID]).toHaveProperty("workers.1.speed", "fast");
  state.hostSupportsWorkerSpeed = false;
  await render("limited");
  expect(result.featureValues?.[TEAM_SETUP_FEATURE_ID]).toHaveProperty(
    "workers.1.modelId",
    "priority",
  );
  expect(result.featureValues?.[TEAM_SETUP_FEATURE_ID]).not.toHaveProperty("workers.1.speed");
});

describe("draft catalog speed controls", () => {
  it.each([
    [true, "on"],
    [false, "off"],
  ] as const)("normalizes saved legacy %s for the supported selector", async (saved, value) => {
    state.saved = { fast_mode: saved };
    setModels([catalogModel("supported", [speed])]);
    state.listProviderFeatures.mockResolvedValue({ features: [legacy] });
    await render("supported");
    expect(selectedSpeed()).toMatchObject({ type: "select", value });
    expect(result.featureValues?.fast_mode).toBe(value);
  });

  it("keeps saved boolean Fast on a legacy two-state model", async () => {
    state.saved = { fast_mode: true };
    setModels([catalogModel("openai-codex/legacy")]);
    await render("openai-codex/legacy");
    expect(selectedSpeed()).toMatchObject({ type: "toggle", value: true });
    expect(result.featureValues?.fast_mode).toBe(true);
  });

  it("offers and preserves Ultrafast when switching through unsupported and legacy models", async () => {
    setModels([
      catalogModel("supported", [speed]),
      catalogModel("unsupported", []),
      catalogModel("legacy", [legacy]),
    ]);
    await render("supported", { fast_mode: "ultrafast" });
    expect(selectedSpeed()).toMatchObject({ type: "select", value: "ultrafast" });
    await render("unsupported");
    expect(selectedSpeed()).toBeUndefined();
    expect(result.featureValues?.fast_mode).toBe("ultrafast");
    await render("legacy");
    expect(selectedSpeed()).toBeUndefined();
    expect(result.featureValues?.fast_mode).toBe("ultrafast");
    await render("supported");
    expect(selectedSpeed()).toMatchObject({ type: "select", value: "ultrafast" });
    expect(result.featureValues?.fast_mode).toBe("ultrafast");
  });

  it("treats a valid catalog declaration that omits Speed as authoritative", async () => {
    const workflow: AgentFeature = {
      id: "workflow_mode",
      label: "Workflow",
      type: "select",
      value: "standard",
      options: [{ id: "standard", label: "Standard" }],
    };
    state.saved = { fast_mode: "ultrafast" };
    state.listProviderFeatures.mockResolvedValue({ features: [speed] });
    const id = "openai-codex/same";
    setModels([catalogModel(id, [workflow])]);
    await render(id);
    expect(result.features).toEqual([workflow]);
    expect(result.featureValues?.fast_mode).toBe("ultrafast");
  });

  it("keeps catalog Speed usable when the scoped base request fails", async () => {
    state.saved = { fast_mode: "ultrafast" };
    state.listProviderFeatures.mockResolvedValue({ features: [], error: "Base request failed" });
    setModels([catalogModel("same", [speed])]);
    await render("same");
    expect(result.metadataStatus).toBe("ready");
    expect(selectedSpeed()).toMatchObject({ type: "select", value: "ultrafast" });
    act(() => result.setFeatureValue("fast_mode", "on"));
    expect(result.featureValues?.fast_mode).toBe("on");
  });
});

describe("antigravity draft session model and thinking features", () => {
  const agyWorkflow: AgentFeature = {
    type: "select",
    id: "workflow_mode",
    label: "Workflow",
    value: "standard",
    options: [
      { id: "standard", label: "Standard" },
      { id: "team", label: "Team" },
    ],
  };
  const agyModel: AgentFeature = {
    type: "select",
    id: "model",
    label: "Model",
    value: "gemini-4-neon",
    options: [
      { id: "gemini-4-neon", label: "Gemini 4 Neon" },
      { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
    ],
  };
  const agyThinking: AgentFeature = {
    type: "select",
    id: "thinking",
    label: "Thinking",
    value: "high",
    options: [
      { id: "low", label: "Low" },
      { id: "high", label: "High" },
    ],
  };

  function AgyProbe() {
    result = useDraftAgentFeatures({
      serverId: "server-1",
      provider: "antigravity",
      cwd: "/repo",
      modeId: null,
      modelId: null,
      thinkingOptionId: null,
    });
    return null;
  }

  it("keeps Team workflow selection in Antigravity drafts without duplicating model or thinking into featureValues", async () => {
    state.hostSupportsTeam = true;
    state.listProviderFeatures.mockResolvedValue({
      features: [agyWorkflow, agyModel, agyThinking],
    });
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <AgyProbe />
        </QueryClientProvider>,
      );
    });
    await vi.waitFor(() =>
      expect(result.features).toContainEqual(expect.objectContaining({ id: "workflow_mode" })),
    );
    expect(result.featureValues).toBeUndefined();
    act(() => result.setFeatureValue("model", "claude-sonnet-4-6"));
    act(() => result.setFeatureValue("thinking", "low"));
    expect(result.featureValues).toBeUndefined();
    expect(state.saved).toEqual({});

    act(() => result.setFeatureValue("workflow_mode", "team"));
    expect(result.featureValues).toEqual({
      workflow_mode: "team",
    });
  });
});

describe("decoupled draft Team workflow and model speed readiness", () => {
  const ompWorkflowWithTeam: AgentFeature = {
    id: "workflow_mode",
    label: "Workflow",
    type: "select",
    value: "standard",
    options: ["standard", "chat", "plan", "goal", "team"].map((id) => ({
      id,
      label: id,
    })),
  };
  const ompWorkflowWithoutTeam: AgentFeature = {
    id: "workflow_mode",
    label: "Workflow",
    type: "select",
    value: "standard",
    options: ["standard", "chat", "plan", "goal"].map((id) => ({ id, label: id })),
  };
  const agyWorkflowWithTeam: AgentFeature = {
    id: "workflow_mode",
    label: "Workflow",
    type: "select",
    value: "standard",
    options: [
      { id: "standard", label: "Standard" },
      { id: "team", label: "Team" },
    ],
  };
  const agyWorkflowWithoutTeam: AgentFeature = {
    id: "workflow_mode",
    label: "Workflow",
    type: "select",
    value: "standard",
    options: [{ id: "standard", label: "Standard" }],
  };

  function MultiProviderProbe(props: {
    provider: string;
    modelId: string | null;
    allowTeam?: boolean;
  }) {
    result = useDraftAgentFeatures({
      serverId: "draft-host",
      provider: props.provider,
      cwd: "/workspace",
      modeId: "full",
      modelId: props.modelId,
      thinkingOptionId: null,
      persistPreferences: false,
      allowTeam: props.allowTeam,
    });
    return null;
  }

  async function renderProvider(provider: string, modelId: string | null, allowTeam?: boolean) {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MultiProviderProbe provider={provider} modelId={modelId} allowTeam={allowTeam} />
        </QueryClientProvider>,
      );
    });
  }

  function workflowOptions(): string[] {
    const feature = result.features.find((candidate) => candidate.id === "workflow_mode");
    return feature?.type === "select" ? feature.options.map((option) => option.id) : [];
  }

  it("uses catalog workflow and Speed while resolving Team in the scoped request", async () => {
    state.hostSupportsTeam = true;
    const model = "custom-gateway/gpt-6.2-sol";
    setModels([catalogModel(model, [ompWorkflowWithoutTeam, speed])]);
    const pendingBase = Promise.withResolvers<{ features: AgentFeature[] }>();
    state.listProviderFeatures.mockReturnValue(pendingBase.promise);

    await renderProvider("omp", model);
    expect(workflowOptions()).toEqual(["standard", "chat", "plan", "goal"]);
    expect(selectedSpeed()).toMatchObject({ type: "select", value: "off" });
    expect(result.metadataStatus).toBe("ready");
    expect(result.isLoading).toBe(true);

    await act(async () => pendingBase.resolve({ features: [ompWorkflowWithTeam] }));
    await vi.waitFor(() => expect(workflowOptions()).toContain("team"));
    expect(selectedSpeed()).toMatchObject({ type: "select", value: "off" });
  });

  it("keeps Team selectable when switching from Codex to a custom gateway even if accounts fail", async () => {
    state.hostSupportsTeam = true;
    const firstModel = "openai-codex/gpt-6.2-sol";
    const secondModel = "custom-gateway/gpt-next";
    setModels([
      catalogModel(firstModel, [ompWorkflowWithoutTeam, speed]),
      catalogModel(secondModel, [ompWorkflowWithoutTeam]),
    ]);
    state.listProviderFeatures
      .mockResolvedValueOnce({ features: [ompWorkflowWithTeam] })
      .mockResolvedValue({ error: "Account request failed" });

    await renderProvider("omp", firstModel);
    await vi.waitFor(() => expect(workflowOptions()).toContain("team"));
    const setup = defaultTeamSetup();
    act(() => {
      result.setFeatureValue("workflow_mode", "team");
      result.setFeatureValue(TEAM_SETUP_FEATURE_ID, setup);
    });

    await renderProvider("omp", secondModel);
    expect(result.metadataStatus).toBe("ready");
    expect(workflowOptions()).toContain("team");
    expect(result.featureValues?.workflow_mode).toBe("team");
    expect(result.featureValues?.[TEAM_SETUP_FEATURE_ID]).toEqual(setup);
  });

  it("recovers from a transient transport error without reopening the draft", async () => {
    state.hostSupportsTeam = true;
    state.listProviderFeatures
      .mockRejectedValueOnce(new Error("Host connection reset"))
      .mockResolvedValueOnce({ features: [ompWorkflowWithTeam] });

    await renderProvider("omp", "custom-gateway/gpt-6.2-sol");
    await vi.waitFor(() => expect(workflowOptions()).toContain("team"), { timeout: 2500 });
    expect(result.teamCapabilityNotice).toBeUndefined();
  });

  it("reflects per-engine Team support when switching between GPT and Antigravity without trusting host ompTeamWorkflow alone", async () => {
    // Host advertises ompTeamWorkflow because Antigravity supports Team, while OMP does not.
    state.hostSupportsTeam = true;
    state.listProviderFeatures.mockImplementation(async (config: { provider: string }) => {
      if (config.provider === "antigravity") return { features: [agyWorkflowWithTeam] };
      return { features: config.provider === "omp" ? [ompWorkflowWithoutTeam] : [] };
    });

    await renderProvider("antigravity", null);
    await vi.waitFor(() => expect(workflowOptions()).toContain("team"));
    const setup = defaultTeamSetup();
    act(() => {
      result.setFeatureValue("workflow_mode", "team");
      result.setFeatureValue(TEAM_SETUP_FEATURE_ID, setup);
    });
    expect(result.featureValues?.workflow_mode).toBe("team");

    // A host-wide Team flag alone is not enough to enable Team for OMP.
    await renderProvider("omp", "openai-codex/gpt-6.2-sol");
    await vi.waitFor(() => expect(workflowOptions()).toEqual(["standard", "chat", "plan", "goal"]));
    expect(result.featureValues?.workflow_mode).toBeUndefined();
    expect(result.featureValues?.[TEAM_SETUP_FEATURE_ID]).toBeUndefined();

    // Switching back to Antigravity offers Team again; switching to unsupported provider hides Team.
    await renderProvider("antigravity", null);
    await vi.waitFor(() => expect(workflowOptions()).toContain("team"));

    await renderProvider("codex", "gpt-5.4");
    expect(workflowOptions()).toEqual([]);
    expect(result.featureValues?.workflow_mode).toBeUndefined();
  });

  it("hides Team for Antigravity when only OMP supports Team and for child drafts", async () => {
    state.hostSupportsTeam = true;
    state.listProviderFeatures.mockImplementation(
      async (config: { provider: string }, options?: { scope?: string; allowTeam?: boolean }) => {
        if (config.provider === "antigravity") {
          return { features: [agyWorkflowWithoutTeam] };
        }
        if (options?.scope === "base") {
          return {
            features: [options.allowTeam === false ? ompWorkflowWithoutTeam : ompWorkflowWithTeam],
          };
        }
        return { features: [] };
      },
    );

    await renderProvider("omp", "openai-codex/gpt-6.2-sol", true);
    await vi.waitFor(() => expect(workflowOptions()).toContain("team"));

    await renderProvider("antigravity", null, true);
    await vi.waitFor(() => expect(workflowOptions()).toEqual(["standard"]));
    expect(workflowOptions()).not.toContain("team");

    await renderProvider("omp", "openai-codex/gpt-6.2-sol", false);
    await vi.waitFor(() => expect(workflowOptions()).not.toContain("team"));
    act(() => result.setFeatureValue("workflow_mode", "team"));
    expect(result.featureValues?.workflow_mode).toBeUndefined();
  });
});
