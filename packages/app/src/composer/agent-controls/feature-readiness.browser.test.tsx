import React, { act, createElement } from "react";
import { View as NativeView } from "react-native";
import type * as Reanimated from "react-native-reanimated";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, skipToken, useQuery } from "@tanstack/react-query";
import { createInstance, type i18n as I18n } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentFeature,
  AgentModelDefinition,
  ProviderSnapshotEntry,
} from "@omp-desktop/protocol/agent-types";
import type { FormPreferences } from "@/create-agent-preferences/preferences";
import { mergeProviderPreferences } from "@/create-agent-preferences/preferences";
import {
  useDraftAgentFeatures,
  type DraftAgentFeaturesResult,
} from "@/hooks/use-draft-agent-features";
import { en } from "@/i18n/resources/en";
import { ModelSettingsPanel } from "./model-settings-panel";
import { partitionModelFeatures } from "./utils";
import { providersSnapshotQueryKey } from "@/data/providers-snapshot";
import { invalidateServerDataQueriesAfterReconnect } from "@/data/push-router";

vi.mock("expo-clipboard", () => ({}));
vi.mock("@/hooks/use-providers-snapshot", () => {
  return {
    useProvidersSnapshot: (serverId: string) => {
      const snapshot = useQuery<{ entries: ProviderSnapshotEntry[] }>({
        queryKey: providersSnapshotQueryKey(serverId),
        enabled: false,
        queryFn: skipToken,
        staleTime: Infinity,
      });
      return { entries: snapshot.data?.entries ?? [] };
    },
  };
});
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof Reanimated>();
  return {
    ...actual,
    default: {
      ...actual.default,
      View: (props: React.ComponentProps<typeof NativeView>) => createElement(NativeView, props),
    },
    Easing: { ease: "ease", inOut: (value: unknown) => value },
    interpolateColor: (value: number, _input: number[], output: string[]) =>
      value >= 1 ? output[1] : output[0],
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useDerivedValue: (factory: () => unknown) => ({ value: factory() }),
    withTiming: (value: unknown) => value,
  };
});
interface FeaturePayload {
  features: AgentFeature[];
  error?: string;
}
interface PendingRequest {
  config: { provider: string; cwd: string; model?: string };
  options: { scope?: "all" | "base"; allowTeam?: boolean } | undefined;
  resolve: (payload: FeaturePayload) => void;
}
const runtime = vi.hoisted(() => ({
  connected: true,
  hostFeatures: {} as Record<string, boolean>,
  requests: [] as PendingRequest[],
  preferences: {} as FormPreferences,
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: unknown, feature: string) => runtime.hostFeatures[feature] === true,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => runtime.connected,
  useHostRuntimeClient: () => ({
    listProviderFeatures: (
      config: PendingRequest["config"],
      options?: { scope?: "all" | "base"; allowTeam?: boolean },
    ) => {
      const pending = Promise.withResolvers<FeaturePayload>();
      runtime.requests.push({
        config,
        options,
        resolve: pending.resolve,
      });
      return pending.promise;
    },
  }),
}));
vi.mock("@/hooks/use-form-preferences", () => ({
  mergeProviderPreferences: (input: Parameters<typeof mergeProviderPreferences>[0]) =>
    mergeProviderPreferences(input),
  useFormPreferences: () => ({
    preferences: runtime.preferences,
    updatePreferences: async (update: (current: FormPreferences) => FormPreferences) => {
      runtime.preferences = update(runtime.preferences);
      return runtime.preferences;
    },
  }),
}));
const tierFeature: Extract<AgentFeature, { type: "select" }> = {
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
const liveTierFeature: Extract<AgentFeature, { type: "select" }> = { ...tierFeature, value: "on" };
const accountFeature: AgentFeature = {
  id: "oauth_account_credential",
  label: "Account",
  type: "select",
  value: "automatic",
  options: [
    { id: "automatic", label: "Automatic" },
    { id: "41", label: "One" },
    { id: "42", label: "Two" },
  ],
};
let query: QueryClient;
let i18n: I18n;
let draft: DraftAgentFeaturesResult;

function catalog(models: AgentModelDefinition[], fetchedAt?: string) {
  query.setQueryData(providersSnapshotQueryKey("isolated-host"), {
    entries: [{ provider: "omp", status: "ready", enabled: true, models, fetchedAt }],
  });
}
function catalogModel(features: AgentFeature[] = [tierFeature]): AgentModelDefinition {
  return {
    provider: "omp",
    id: "openai-codex/sol",
    label: "Sol",
    metadata: { draftFeatures: features },
  };
}

interface DraftContext {
  model: string;
  cwd?: string;
  modeId?: string;
  thinkingOptionId?: string;
}

function DraftConsumer({
  model,
  cwd = "/isolated",
  modeId = "ask",
  thinkingOptionId = "high",
}: DraftContext) {
  draft = useDraftAgentFeatures({
    serverId: "isolated-host",
    provider: "omp",
    cwd,
    modeId,
    modelId: model,
    thinkingOptionId,
    persistPreferences: false,
  });
  return (
    <>
      <output data-testid="saved-speed">{String(draft.featureValues?.fast_mode)}</output>
      <button type="button" onClick={draft.ensureMetadata}>
        Open model settings
      </button>
      <ModelSettingsPanel
        thinkingOptions={[]}
        fastMode={partitionModelFeatures(draft.features).fastMode}
        featureMetadataStatus={draft.metadataStatus}
        onSetFeature={draft.setFeatureValue}
      />
    </>
  );
}
function Page({ live, ...context }: DraftContext & { live?: boolean }) {
  return (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={query}>
        {live ? (
          <ModelSettingsPanel
            thinkingOptions={[]}
            fastMode={liveTierFeature}
            featureMetadataStatus="ready"
          />
        ) : (
          <DraftConsumer {...context} />
        )}
      </QueryClientProvider>
    </I18nextProvider>
  );
}
beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  runtime.connected = true;
  runtime.hostFeatures = { draftFeatureScopes: true };
  runtime.requests = [];
  runtime.preferences = {
    providerPreferences: { omp: { featureValues: { fast_mode: "ultrafast" } } },
  };
  query = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnMount: false,
        refetchOnReconnect: false,
        refetchOnWindowFocus: false,
      },
    },
  });
  catalog([catalogModel()]);
  i18n = createInstance();
  await i18n.init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
});
afterEach(() => {
  cleanup();
  query.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("offers Persistent only when the selected model advertises it and never selects it automatically", async () => {
  const ordinaryOptions = [
    { id: "medium", label: "Medium" },
    { id: "high", label: "High" },
  ];
  const onSelect = vi.fn();
  const renderSettings = (options: AgentModelDefinition["thinkingOptions"]) => (
    <I18nextProvider i18n={i18n}>
      <ModelSettingsPanel
        thinkingOptions={options ?? []}
        selectedThinkingOptionId="high"
        onSelectThinkingOption={onSelect}
        fastMode={null}
      />
    </I18nextProvider>
  );
  const view = render(renderSettings(ordinaryOptions));
  fireEvent.click(screen.getByTestId("model-settings-thinking"));
  await screen.findByText("Medium");
  expect(screen.queryByText("Persistent")).toBeNull();

  view.rerender(renderSettings([...ordinaryOptions, { id: "persistent", label: "persistent" }]));
  expect(screen.getByTestId("model-settings-thinking").textContent).toContain("High");
  const persistent = await screen.findByRole("button", { name: "Persistent" });
  expect(screen.getByText(en.agentControls.thinking.options.persistentDescription)).toBeTruthy();
  expect(onSelect).not.toHaveBeenCalled();

  fireEvent.click(persistent);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("persistent");
});

describe("production draft Speed readiness", () => {
  it("keeps catalog Speed interactive while scoped metadata is pending or fails", async () => {
    catalog([{ ...catalogModel(), aliases: ["sol"] }]);
    const view = render(<Page model="sol" />);
    const selector = screen.getByTestId("model-settings-fast-mode");
    expect(selector.textContent).toContain("Ultrafast");
    await waitFor(() => expect(runtime.requests).toHaveLength(1));
    expect(runtime.requests[0]!.config).toEqual({
      provider: "omp",
      cwd: "/isolated",
      model: "openai-codex/sol",
    });
    expect(runtime.requests[0]!.options).toEqual({ scope: "base", allowTeam: true });
    expect(draft.isLoading).toBe(true);
    fireEvent.click(selector);
    fireEvent.click(await screen.findByText("Standard"));
    expect(screen.getByTestId("saved-speed").textContent).toBe("off");

    act(() => runtime.requests[0]!.resolve({ features: [accountFeature] }));
    await waitFor(() => expect(draft.features).toContainEqual(accountFeature));
    act(() => draft.setFeatureValue("oauth_account_credential", "42"));
    expect(draft.featureValues?.oauth_account_credential).toBe("42");
    view.rerender(<Page model="sol" modeId="full" thinkingOptionId="low" />);
    fireEvent.click(screen.getByText("Open model settings"));
    expect(screen.getByTestId("model-settings-fast-mode").textContent).toContain("Standard");
    expect(runtime.requests).toHaveLength(1);

    view.rerender(<Page model="sol" cwd="/other" />);
    await waitFor(() => expect(runtime.requests).toHaveLength(2));
    expect(screen.getByTestId("model-settings-fast-mode").textContent).toContain("Standard");
    expect(runtime.requests[1]!.config).toEqual({
      provider: "omp",
      cwd: "/other",
      model: "openai-codex/sol",
    });
    expect(runtime.requests[1]!.options?.scope).toBe("base");
    act(() =>
      runtime.requests[1]!.resolve({ features: [], error: "Account metadata unavailable" }),
    );
    await waitFor(() => expect(draft.isLoading).toBe(false));
    expect(screen.getByTestId("model-settings-fast-mode").textContent).toContain("Standard");
    expect(screen.queryByText("Account metadata unavailable")).toBeNull();
  });

  it("restores local Ultrafast after unsupported and legacy models without a new request", async () => {
    runtime.preferences = {};
    const unsupported = { ...catalogModel([]), id: "openai-codex/unsupported" };
    const legacy = { ...catalogModel(), id: "openai-codex/legacy", metadata: undefined };
    catalog([catalogModel(), unsupported, legacy]);
    const view = render(<Page model="openai-codex/sol" />);
    await waitFor(() => expect(runtime.requests).toHaveLength(1));
    fireEvent.click(screen.getByTestId("model-settings-fast-mode"));
    fireEvent.click(await screen.findByText("Ultrafast"));
    expect(screen.getByTestId("saved-speed").textContent).toBe("ultrafast");

    for (const model of [unsupported, legacy]) {
      view.rerender(<Page model={model.id} />);
      expect(screen.getByTestId("model-settings-fast-mode-unsupported")).toBeDefined();
      expect(screen.queryByTestId("model-settings-fast-mode")).toBeNull();
      act(() => draft.setFeatureValue("fast_mode", "on"));
      expect(screen.getByTestId("saved-speed").textContent).toBe("ultrafast");
    }
    view.rerender(<Page model="openai-codex/sol" />);
    expect(screen.getByTestId("model-settings-fast-mode").textContent).toContain("Ultrafast");
    expect(runtime.requests).toHaveLength(1);
  });

  it("updates Speed from the selected catalog entry, not the latest base response", async () => {
    render(<Page model="openai-codex/sol" />);
    await waitFor(() => expect(runtime.requests).toHaveLength(1));
    act(() => catalog([catalogModel([])]));
    await screen.findByTestId("model-settings-fast-mode-unsupported");
    act(() => runtime.requests[0]!.resolve({ features: [liveTierFeature, accountFeature] }));
    await waitFor(() => expect(draft.features).toContainEqual(accountFeature));
    expect(screen.queryByTestId("model-settings-fast-mode")).toBeNull();
    expect(screen.getByTestId("saved-speed").textContent).toBe("ultrafast");
    act(() => catalog([catalogModel()]));
    expect((await screen.findByTestId("model-settings-fast-mode")).textContent).toContain(
      "Ultrafast",
    );
    expect(runtime.requests).toHaveLength(1);
  });

  it("does not probe unscoped hosts even when opening settings while disconnected", () => {
    runtime.hostFeatures = {};
    const view = render(<Page model="openai-codex/sol" />);
    fireEvent.click(screen.getByText("Open model settings"));
    expect(screen.getByTestId("model-settings-fast-mode").textContent).toContain("Ultrafast");
    runtime.connected = false;
    view.rerender(<Page model="openai-codex/sol" />);
    fireEvent.click(screen.getByText("Open model settings"));
    expect(screen.getByTestId("model-settings-fast-mode").textContent).toContain("Ultrafast");
    expect(runtime.requests).toHaveLength(0);
  });

  it("refreshes base metadata without rechecking Speed after snapshot refresh and reconnect", async () => {
    const models = [catalogModel()];
    const view = render(<Page model="openai-codex/sol" />);
    await waitFor(() => expect(runtime.requests).toHaveLength(1));
    act(() => runtime.requests[0]!.resolve({ features: [] }));
    await waitFor(() => expect(draft.isLoading).toBe(false));

    act(() => catalog(models, "2026-12-06T01:00:00Z"));
    await waitFor(() => expect(runtime.requests).toHaveLength(2));
    expect(screen.getByTestId("model-settings-fast-mode").textContent).toContain("Ultrafast");
    act(() => runtime.requests[1]!.resolve({ features: [accountFeature] }));
    await waitFor(() => expect(draft.features).toContainEqual(accountFeature));

    runtime.connected = false;
    view.rerender(<Page model="openai-codex/sol" />);
    expect(screen.getByTestId("model-settings-fast-mode").textContent).toContain("Ultrafast");
    act(() =>
      invalidateServerDataQueriesAfterReconnect({ queryClient: query, serverId: "isolated-host" }),
    );
    runtime.connected = true;
    view.rerender(<Page model="openai-codex/sol" />);
    await waitFor(() => expect(runtime.requests).toHaveLength(3));
    expect(screen.getByTestId("model-settings-fast-mode").textContent).toContain("Ultrafast");
    expect(runtime.requests.every((request) => request.options?.scope === "base")).toBe(true);
  });

  it("does not overwrite the live session's Speed with catalog or a late base response", async () => {
    const view = render(<Page model="openai-codex/sol" />);
    await waitFor(() => expect(runtime.requests).toHaveLength(1));
    view.rerender(<Page model="openai-codex/sol" live />);
    act(() => runtime.requests[0]!.resolve({ features: [] }));
    expect(screen.getByTestId("model-settings-fast-mode").textContent).toContain("Fast");
    expect(screen.queryByTestId("model-settings-fast-mode-unsupported")).toBeNull();
  });

  it("makes the visible billing warning the Speed control's accessible description", () => {
    render(<Page model="openai-codex/gpt-6.2-sol" live />);
    const warning = screen.getByTestId("model-settings-fast-mode-notice");
    expect(screen.getByRole("button", { description: warning.textContent ?? "" })).toBe(
      screen.getByTestId("model-settings-fast-mode"),
    );
  });

  it("keeps Team workflow selectable when a background base refresh fails", async () => {
    const workflowWithTeam: Extract<AgentFeature, { type: "select" }> = {
      id: "workflow_mode",
      label: "Workflow",
      type: "select",
      value: "standard",
      options: [
        { id: "standard", label: "Standard" },
        { id: "chat", label: "Chat" },
        { id: "goal", label: "Goal" },
        { id: "team", label: "Team" },
      ],
    };
    runtime.hostFeatures = { ompTeamWorkflow: true, draftFeatureScopes: true };
    catalog([catalogModel([workflowWithTeam, tierFeature])]);
    render(<Page model="openai-codex/sol" />);
    await waitFor(() => expect(runtime.requests).toHaveLength(1));
    expect(screen.getByTestId("model-settings-fast-mode").textContent).toContain("Ultrafast");
    act(() => runtime.requests[0]!.resolve({ features: [workflowWithTeam] }));
    await waitFor(() =>
      expect(draft.features).toContainEqual(
        expect.objectContaining({
          id: "workflow_mode",
          options: expect.arrayContaining([expect.objectContaining({ id: "team" })]),
        }),
      ),
    );
    const workflow = draft.features.find((feature) => feature.id === "workflow_mode");
    expect(workflow?.type === "select" && workflow.options.map(({ id }) => id)).toEqual([
      "standard",
      "chat",
      "team",
    ]);
    act(() => draft.setFeatureValue("workflow_mode", "team"));
    expect(draft.featureValues?.workflow_mode).toBe("team");
    act(() => {
      void query.invalidateQueries({ queryKey: ["providerFeatures"] });
    });
    await waitFor(() => expect(runtime.requests).toHaveLength(2));
    act(() => runtime.requests[1]!.resolve({ features: [], error: "Base metadata unavailable" }));
    await waitFor(() => expect(query.isFetching()).toBe(0));
    expect(screen.getByTestId("model-settings-fast-mode").textContent).toContain("Ultrafast");
    expect(draft.featureValues?.workflow_mode).toBe("team");
  });
});
