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
  hostSupportsDraftFeatureScopes: true,
  saved: {} as Record<string, unknown>,
  listProviderFeatures: vi.fn(),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({ listProviderFeatures: state.listProviderFeatures }),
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
  initialFeatureValues?: Record<string, unknown>;
  initialWorkflowMode?: "chat";
  allowTeam?: boolean;
}) {
  result = useDraftAgentFeatures({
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
) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Probe
          modelId={modelId}
          initialFeatureValues={initialFeatureValues}
          initialWorkflowMode={initialWorkflowMode}
          allowTeam={allowTeam}
        />
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() => expect(result.metadataStatus).toBe("ready"));
}
function selectedSpeed() {
  return result.features.find((feature) => feature.id === "fast_mode");
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.saved = {};
  state.hostSupportsTeam = false;
  state.hostSupportsDraftFeatureScopes = true;
  state.listProviderFeatures.mockReset();
  state.listProviderFeatures.mockResolvedValue({ features: [legacy] });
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

it("removes the root-only Team workflow when an open draft becomes a child", async () => {
  state.hostSupportsTeam = true;
  const workflow: AgentFeature = {
    id: "workflow_mode",
    label: "Workflow",
    type: "select",
    value: "standard",
    options: ["standard", "chat", "goal", "team"].map((id) => ({ id, label: id })),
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

describe("draft catalog speed controls", () => {
  it.each([
    [true, "on"],
    [false, "off"],
  ] as const)("normalizes saved legacy %s for the supported selector", async (saved, value) => {
    state.saved = { fast_mode: saved };
    setModels([catalogModel("supported", [speed])]);
    state.listProviderFeatures.mockResolvedValue({ features: [speed] });
    await render("supported");
    expect(selectedSpeed()).toMatchObject({ type: "select", value });
    expect(result.featureValues?.fast_mode).toBe(value);
  });

  it("keeps saved boolean Fast on a legacy two-state model", async () => {
    state.saved = { fast_mode: true };
    setModels([catalogModel("legacy", [legacy])]);
    await render("legacy");
    expect(selectedSpeed()).toMatchObject({ type: "toggle", value: true });
    expect(result.featureValues?.fast_mode).toBe(true);
  });

  it("offers and preserves Ultrafast when switching through unsupported and legacy models", async () => {
    setModels([
      catalogModel("supported", [speed]),
      catalogModel("unsupported", []),
      catalogModel("legacy", [legacy]),
    ]);
    state.listProviderFeatures.mockImplementation(async (config: { model: string }) => {
      if (config.model === "supported") return { features: [speed] };
      if (config.model === "legacy") return { features: [legacy] };
      return { features: [] };
    });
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

  it("does not let an old catalog override native unsupported confirmation", async () => {
    state.saved = { fast_mode: "ultrafast" };
    state.listProviderFeatures.mockResolvedValue({ features: [] });
    setModels([catalogModel("same", [speed])]);
    await render("same");
    expect(selectedSpeed()).toBeUndefined();
    expect(result.featureValues?.fast_mode).toBe("ultrafast");
  });

  it("blocks catalog Ultrafast after native detection fails", async () => {
    state.saved = { fast_mode: "ultrafast" };
    state.listProviderFeatures.mockResolvedValue({
      features: [],
      error: "Native detection failed",
    });
    setModels([catalogModel("same", [speed])]);
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe modelId="same" />
        </QueryClientProvider>,
      );
    });
    await vi.waitFor(() => expect(result.metadataStatus).toBe("error"));
    expect(selectedSpeed()).toBeUndefined();
    expect(result.featureValues?.fast_mode).toBe("ultrafast");
    act(() => result.setFeatureValue("fast_mode", "on"));
    expect(result.featureValues?.fast_mode).toBe("ultrafast");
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

  it("keeps user-selected model and thinking in standard and team Antigravity drafts without persisting to global preferences", async () => {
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
      expect(result.features).toContainEqual(expect.objectContaining({ id: "model" })),
    );
    // Before explicit selection, no stale model/thinking override is sent.
    expect(result.featureValues).toBeUndefined();
    act(() => result.setFeatureValue("model", "claude-sonnet-4-6"));
    act(() => result.setFeatureValue("thinking", "low"));
    expect(result.featureValues).toEqual({
      model: "claude-sonnet-4-6",
      thinking: "low",
    });
    expect(state.saved).toEqual({});

    act(() => result.setFeatureValue("workflow_mode", "team"));
    expect(result.featureValues).toEqual({
      workflow_mode: "team",
      model: "claude-sonnet-4-6",
      thinking: "low",
    });
  });
});

describe("decoupled draft Team workflow and model speed readiness", () => {
  const ompWorkflowWithTeam: AgentFeature = {
    id: "workflow_mode",
    label: "Workflow",
    type: "select",
    value: "standard",
    options: ["standard", "chat", "enhanced", "plan", "goal", "team"].map((id) => ({
      id,
      label: id,
    })),
  };
  const ompWorkflowWithoutTeam: AgentFeature = {
    id: "workflow_mode",
    label: "Workflow",
    type: "select",
    value: "standard",
    options: ["standard", "chat", "enhanced", "plan", "goal"].map((id) => ({ id, label: id })),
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

  it("offers Team immediately on supported GPT drafts while the model speed probe is delayed", async () => {
    state.hostSupportsTeam = true;
    setModels([catalogModel("openai-codex/gpt-6.2-sol", [ompWorkflowWithoutTeam, speed])]);
    const slowProbe = Promise.withResolvers<{ features: AgentFeature[] }>();
    state.listProviderFeatures.mockImplementation(
      async (_config: { provider: string; model?: string }, options?: { scope?: string }) => {
        if (options?.scope === "base") {
          return { features: [ompWorkflowWithTeam] };
        }
        return slowProbe.promise;
      },
    );

    await renderProvider("omp", "openai-codex/gpt-6.2-sol");
    await vi.waitFor(() => expect(workflowOptions()).toContain("team"));
    // Speed remains loading and hidden until the real probe completes.
    expect(result.metadataStatus).toBe("loading");
    expect(selectedSpeed()).toBeUndefined();

    const setup = defaultTeamSetup();
    act(() => {
      result.setFeatureValue("workflow_mode", "team");
      result.setFeatureValue(TEAM_SETUP_FEATURE_ID, setup);
    });
    expect(result.featureValues?.workflow_mode).toBe("team");
    expect(result.featureValues?.[TEAM_SETUP_FEATURE_ID]).toEqual(setup);
    expect(result.features.find((feature) => feature.id === "workflow_mode")?.value).toBe("team");

    // Once the slow probe resolves, Speed appears while Team configuration stays intact.
    await act(async () => {
      slowProbe.resolve({ features: [ompWorkflowWithTeam, speed] });
    });
    await vi.waitFor(() => expect(result.metadataStatus).toBe("ready"));
    expect(selectedSpeed()).toMatchObject({ type: "select", value: "off" });
    expect(result.featureValues?.workflow_mode).toBe("team");
    expect(result.featureValues?.[TEAM_SETUP_FEATURE_ID]).toEqual(setup);
  });

  it("keeps Team selectable and retains Team configuration when the model speed probe fails", async () => {
    state.hostSupportsTeam = true;
    state.saved = { fast_mode: "ultrafast" };
    setModels([catalogModel("openai-codex/gpt-6.2-sol", [ompWorkflowWithoutTeam, speed])]);
    state.listProviderFeatures.mockImplementation(
      async (_config: { provider: string }, options?: { scope?: string }) => {
        if (options?.scope === "base") {
          return { features: [ompWorkflowWithTeam] };
        }
        return { features: [], error: "OMP capability detection timed out" };
      },
    );

    await renderProvider("omp", "openai-codex/gpt-6.2-sol");
    await vi.waitFor(() => expect(result.metadataStatus).toBe("error"));
    expect(workflowOptions()).toContain("team");
    expect(selectedSpeed()).toBeUndefined();

    const setup = defaultTeamSetup();
    act(() => {
      result.setFeatureValue("workflow_mode", "team");
      result.setFeatureValue(TEAM_SETUP_FEATURE_ID, setup);
    });
    expect(result.featureValues?.workflow_mode).toBe("team");
    expect(result.featureValues?.[TEAM_SETUP_FEATURE_ID]).toEqual(setup);
    // Failed speed probe still blocks mutating fast_mode.
    act(() => result.setFeatureValue("fast_mode", "on"));
    expect(result.featureValues?.fast_mode).toBe("ultrafast");
  });

  it("preserves selected Team across OMP model switches while the new model probe is pending or fails", async () => {
    state.hostSupportsTeam = true;
    const secondProbe = Promise.withResolvers<{ features: AgentFeature[]; error?: string }>();
    state.listProviderFeatures.mockImplementation(
      async (config: { model?: string }, options?: { scope?: string }) => {
        if (options?.scope === "base") {
          return { features: [ompWorkflowWithTeam] };
        }
        if (config.model === "openai-codex/gpt-6.2-sol") {
          return { features: [ompWorkflowWithTeam, speed] };
        }
        return secondProbe.promise;
      },
    );

    await renderProvider("omp", "openai-codex/gpt-6.2-sol");
    await vi.waitFor(() => expect(result.metadataStatus).toBe("ready"));
    const setup = defaultTeamSetup();
    act(() => {
      result.setFeatureValue("workflow_mode", "team");
      result.setFeatureValue(TEAM_SETUP_FEATURE_ID, setup);
    });

    await renderProvider("omp", "openai-codex/gpt-next");
    expect(result.metadataStatus).toBe("loading");
    expect(workflowOptions()).toContain("team");
    expect(result.featureValues?.workflow_mode).toBe("team");
    expect(result.featureValues?.[TEAM_SETUP_FEATURE_ID]).toEqual(setup);

    await act(async () => {
      secondProbe.resolve({ features: [], error: "Probe failed" });
    });
    await vi.waitFor(() => expect(result.metadataStatus).toBe("error"));
    expect(workflowOptions()).toContain("team");
    expect(result.featureValues?.workflow_mode).toBe("team");
    expect(result.featureValues?.[TEAM_SETUP_FEATURE_ID]).toEqual(setup);
  });

  it("reflects per-engine Team support when switching between GPT and Antigravity without trusting host ompTeamWorkflow alone", async () => {
    // Host advertises ompTeamWorkflow because Antigravity supports Team, while OMP does not.
    state.hostSupportsTeam = true;
    const hangingOmpProbe = new Promise<{ features: AgentFeature[] }>(() => {});
    state.listProviderFeatures.mockImplementation(
      async (config: { provider: string }, options?: { scope?: string }) => {
        if (config.provider === "antigravity") {
          return { features: [agyWorkflowWithTeam] };
        }
        if (options?.scope === "base") {
          return { features: [ompWorkflowWithoutTeam] };
        }
        return hangingOmpProbe;
      },
    );

    await renderProvider("antigravity", null);
    await vi.waitFor(() => expect(workflowOptions()).toContain("team"));
    const setup = defaultTeamSetup();
    act(() => {
      result.setFeatureValue("workflow_mode", "team");
      result.setFeatureValue(TEAM_SETUP_FEATURE_ID, setup);
    });
    expect(result.featureValues?.workflow_mode).toBe("team");

    // Switching to OMP immediately hides Team and clears stale Team state even while OMP speed probe hangs.
    await renderProvider("omp", "openai-codex/gpt-6.2-sol");
    await vi.waitFor(() =>
      expect(workflowOptions()).toEqual(["standard", "chat", "enhanced", "plan", "goal"]),
    );
    expect(workflowOptions()).not.toContain("team");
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
      async (
        config: { provider: string },
        options?: { scope?: string; allowTeam?: boolean },
      ) => {
        if (config.provider === "antigravity") {
          return { features: [agyWorkflowWithoutTeam] };
        }
        if (options?.scope === "base") {
          return {
            features: [options.allowTeam === false ? ompWorkflowWithoutTeam : ompWorkflowWithTeam],
          };
        }
        return new Promise<{ features: AgentFeature[] }>(() => {});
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
