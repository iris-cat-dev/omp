import React, { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { View as NativeView } from "react-native";
import type * as Reanimated from "react-native-reanimated";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  AgentFeature,
  AgentModelDefinition,
  ProviderSnapshotEntry,
} from "@omp-desktop/protocol/agent-types";
import { i18n } from "@/i18n/i18next";
import { AgentControls, DraftAgentControls } from "./index";
import { buildSelectableProviderSelectorProviders } from "@/provider-selection/provider-selection";
import { useSessionStore } from "@/stores/session-store";
import { useDraftAgentFeatures } from "@/hooks/use-draft-agent-features";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async () => null,
    setItem: async () => undefined,
    removeItem: async () => undefined,
  },
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: async () => "hash",
  randomUUID: () => "test-uuid",
}));
vi.mock("expo-haptics", () => ({}));
vi.mock("expo-localization", () => ({ getLocales: () => [{ languageTag: "en-US" }] }));
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof Reanimated>();
  return {
    ...actual,
    default: {
      ...actual.default,
      View: (props: React.ComponentProps<typeof NativeView>) => createElement(NativeView, props),
    },
    useSharedValue: (initial: number) => ({ value: initial }),
    useAnimatedStyle: (fn: () => Record<string, unknown>) => fn(),
    withTiming: (value: unknown) => value,
  };
});
vi.mock("react-native-gesture-handler", () => {
  const makeChain = (): Record<string, unknown> => {
    const chain: Record<string, unknown> = new Proxy({}, { get: () => () => chain });
    return chain;
  };
  return {
    Gesture: {
      Native: makeChain,
      Tap: makeChain,
      Pan: makeChain,
    },
    GestureDetector: ({ children }: { children: React.ReactNode }) => children,
  };
});
vi.mock("@/team/team-setup-form", () => ({ TeamSetupControl: () => null }));
vi.mock("@/hooks/use-shortcut-keys", () => ({ useShortcutKeys: () => null }));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: vi.fn(), show: vi.fn() }),
}));
vi.mock("@/hooks/use-keyboard-action-handler", () => ({ useKeyboardActionHandler: () => {} }));
const mockState = vi.hoisted(() => ({
  snapshotEntries: [] as ProviderSnapshotEntry[],
  refresh: vi.fn(),
  refetchIfStale: vi.fn(),
  updatePreferences: vi.fn(async () => ({})),
  setAgentModel: vi.fn(async () => undefined),
  setAgentThinkingOption: vi.fn(async () => null),
  setAgentFeature: vi.fn(async () => undefined),
  applyAgentConfig: vi.fn(async () => null),
  listProviderFeatures: vi.fn(),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({ listProviderFeatures: mockState.listProviderFeatures }),
  useHostRuntimeIsConnected: (serverId: string) => serverId === "team-host",
}));

vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: mockState.snapshotEntries,
    isLoading: false,
    isRefreshing: false,
    error: null,
    refresh: mockState.refresh,
    refetchIfStale: mockState.refetchIfStale,
  }),
}));

vi.mock("@/hooks/use-form-preferences", () => ({
  useFormPreferences: () => ({
    preferences: {},
    isLoading: false,
    updatePreferences: mockState.updatePreferences,
  }),
  mergeProviderPreferences: vi.fn(({ preferences, provider, updates }) => ({
    ...preferences,
    provider,
    providerPreferences: {
      ...preferences.providerPreferences,
      [provider]: {
        ...preferences.providerPreferences?.[provider],
        ...updates,
      },
    },
  })),
}));

vi.mock("@/hooks/use-omp-account-quota", () => ({
  useOmpAccountQuota: () => ({ accounts: [], loading: false }),
}));

vi.mock("@/hooks/use-omp-model-context-window", () => ({
  useOmpModelContextWindow: () => ({
    target: null,
    canEdit: false,
    reportedContextWindow: undefined,
    contextWindowOverride: undefined,
    isLoading: false,
    isSaving: false,
    error: null,
    save: vi.fn(),
  }),
}));

vi.mock("@/command-center/agent-control-registration", () => ({
  useAgentControlCommandCenterActions: () => undefined,
}));

vi.mock("@/command-center/provider", () => ({
  useActiveAgentControlRegistration: () => undefined,
}));

const AGY_MODELS: AgentModelDefinition[] = [
  {
    provider: "antigravity",
    id: "gemini-4-neon",
    label: "Gemini 4 Neon",
    isDefault: true,
    thinkingOptions: [
      { id: "low", label: "Low" },
      { id: "high", label: "High", isDefault: true },
      { id: "xhigh", label: "XHigh" },
    ],
    defaultThinkingOptionId: "high",
  },
  {
    provider: "antigravity",
    id: "claude-sonnet-5-5",
    label: "Claude Sonnet 5.5",
    thinkingOptions: [{ id: "high", label: "High", isDefault: true }],
    defaultThinkingOptionId: "high",
  },
];

const DRAFT_TEAM_SETUP = {
  client: null,
  serverId: "host-1",
  ready: false,
  setup: undefined,
  onApply: vi.fn(),
};

const OMP_WORKFLOW: Extract<AgentFeature, { type: "select" }> = {
  id: "workflow_mode",
  type: "select",
  label: "Workflow",
  value: "standard",
  options: ["standard", "chat", "plan"].map((id) => ({ id, label: id })),
};
const CUSTOM_MODEL: AgentModelDefinition = {
  provider: "omp",
  id: "custom-gateway/sol",
  label: "Gateway Sol",
  metadata: { draftFeatures: [OMP_WORKFLOW] },
};
const noop = () => undefined;

function GatewayDraft({ compact }: { compact: boolean }) {
  const draft = useDraftAgentFeatures({
    serverId: "team-host",
    provider: "omp",
    cwd: "/repo",
    modeId: "full",
    modelId: CUSTOM_MODEL.id,
    thinkingOptionId: null,
    persistPreferences: false,
  });
  return (
    <>
      <DraftAgentControls
        providerDefinitions={[]}
        selectedProvider="omp"
        modeOptions={[]}
        selectedMode="full"
        onSelectMode={noop}
        models={[CUSTOM_MODEL]}
        selectedModel={CUSTOM_MODEL.id}
        onSelectModel={noop}
        isModelLoading={false}
        modelSelectorProviders={buildSelectableProviderSelectorProviders(
          mockState.snapshotEntries,
          {
            forNewConversation: true,
          },
        )}
        isAllModelsLoading={false}
        onSelectProviderAndModel={noop}
        thinkingOptions={[]}
        selectedThinkingOptionId=""
        onSelectThinkingOption={noop}
        features={draft.features}
        teamCapabilityNotice={draft.teamCapabilityNotice}
        onSetFeature={draft.setFeatureValue}
        modelSelectorServerId="team-host"
        isCompactLayout={compact}
        teamSetup={DRAFT_TEAM_SETUP}
      />
      <output data-testid="draft-workflow">{String(draft.featureValues?.workflow_mode)}</output>
    </>
  );
}

describe("Antigravity unified draft and live controls", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage("en");
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockState.snapshotEntries = [
      {
        provider: "antigravity",
        label: "Antigravity CLI",
        enabled: true,
        status: "ready",
        models: AGY_MODELS,
        modes: [],
      },
    ];
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    useSessionStore.setState({ sessions: {} });
    await page.viewport(1024, 768);
  });

  it("renders real Antigravity models and thinking in DraftAgentControls without any default placeholder", async () => {
    const onSelectModel = vi.fn();
    const onSelectProviderAndModel = vi.fn();
    const onSelectThinkingOption = vi.fn();
    const providers = buildSelectableProviderSelectorProviders(mockState.snapshotEntries, {
      forNewConversation: true,
    });

    await act(async () => {
      root.render(
        <DraftAgentControls
          providerDefinitions={[
            {
              id: "antigravity",
              label: "Antigravity CLI",
              description: "",
              enabledByDefault: true,
              defaultModeId: null,
              modes: [],
            },
          ]}
          selectedProvider="antigravity"
          modeOptions={[]}
          selectedMode=""
          onSelectMode={vi.fn()}
          models={AGY_MODELS}
          selectedModel="gemini-4-neon"
          onSelectModel={onSelectModel}
          isModelLoading={false}
          modelSelectorProviders={providers}
          isAllModelsLoading={false}
          onSelectProviderAndModel={onSelectProviderAndModel}
          thinkingOptions={AGY_MODELS[0]!.thinkingOptions!}
          selectedThinkingOptionId="high"
          onSelectThinkingOption={onSelectThinkingOption}
          features={[
            {
              type: "select",
              id: "workflow_mode",
              label: "Workflow",
              value: "standard",
              options: [{ id: "standard", label: "Standard" }],
            },
          ]}
          modelSelectorServerId="host-1"
          isCompactLayout={false}
        />,
      );
    });

    await expect
      .element(page.getByTestId("combined-model-selector"))
      .toHaveTextContent("Gemini 4 Neon");
    expect(container.textContent).not.toContain("Antigravity CLI default");
    expect(container.querySelector('[data-testid="agent-feature-model"]')).toBeNull();
    expect(container.querySelector('[data-testid="agent-feature-thinking"]')).toBeNull();

    await page.getByTestId("combined-model-selector").click();
    await expect.element(page.getByTestId("model-settings-thinking")).toBeVisible();
    await expect.element(page.getByText("Claude Sonnet 5.5")).toBeVisible();
  });

  it("opens Team workflow directly from the compact toolbar without opening the model picker", async () => {
    await page.viewport(390, 844);
    useSessionStore.getState().initializeSession("host-1", null);
    useSessionStore.setState(({ sessions }) => ({
      sessions: {
        ...sessions,
        "host-1": {
          ...sessions["host-1"]!,
          serverInfo: { features: { ompTeamWorkflow: true } } as never,
        },
      },
    }));
    const onSetFeature = vi.fn();
    await act(async () => {
      root.render(
        <DraftAgentControls
          providerDefinitions={[]}
          selectedProvider="antigravity"
          modeOptions={[]}
          selectedMode=""
          onSelectMode={vi.fn()}
          models={AGY_MODELS}
          selectedModel="gemini-4-neon"
          onSelectModel={vi.fn()}
          isModelLoading={false}
          modelSelectorProviders={buildSelectableProviderSelectorProviders(
            mockState.snapshotEntries,
            { forNewConversation: true },
          )}
          isAllModelsLoading={false}
          onSelectProviderAndModel={vi.fn()}
          thinkingOptions={[]}
          selectedThinkingOptionId=""
          onSelectThinkingOption={vi.fn()}
          features={[
            {
              type: "select",
              id: "workflow_mode",
              label: "Workflow",
              value: "standard",
              options: [
                { id: "standard", label: "Standard" },
                { id: "team", label: "Team" },
              ],
            },
          ]}
          onSetFeature={onSetFeature}
          modelSelectorServerId="host-1"
          isCompactLayout
          teamSetup={DRAFT_TEAM_SETUP}
        />,
      );
    });

    await page.getByTestId("agent-feature-workflow_mode").click();
    await page.getByTestId("agent-workflow-team").click();
    expect(onSetFeature).toHaveBeenCalledWith("workflow_mode", "team");
    await expect
      .element(page.getByTestId("agent-controls-combined-sheet-controls"))
      .not.toBeInTheDocument();
  });

  it.each([false, true])(
    "explains and retries the first Team check (compact: %s)",
    async (compact) => {
      await page.viewport(compact ? 390 : 1024, 768);
      useSessionStore.getState().initializeSession("team-host", null);
      useSessionStore.setState(({ sessions }) => ({
        sessions: {
          ...sessions,
          "team-host": {
            ...sessions["team-host"]!,
            serverInfo: { features: { ompTeamWorkflow: true, draftFeatureScopes: true } } as never,
          },
        },
      }));
      mockState.snapshotEntries = [
        {
          provider: "omp",
          label: "Oh My Pi",
          enabled: true,
          status: "ready",
          models: [{ ...CUSTOM_MODEL, metadata: compact ? undefined : CUSTOM_MODEL.metadata }],
        },
      ];
      const first = Promise.withResolvers<{ error: string }>();
      const second = Promise.withResolvers<{ features: AgentFeature[] }>();
      mockState.listProviderFeatures
        .mockReset()
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);
      const query = new QueryClient();
      await act(async () => {
        root.render(
          <QueryClientProvider client={query}>
            <GatewayDraft compact={compact} />
          </QueryClientProvider>,
        );
      });
      try {
        await page.getByTestId("agent-feature-workflow_mode").click();
        const notice = page.getByTestId("team-capability-notice");
        await expect.element(notice).toHaveTextContent("Checking Team availability…");
        await act(async () => first.resolve({ error: "Working directory does not exist" }));
        await expect.element(notice).toHaveTextContent("Working directory does not exist");
        await expect.element(page.getByTestId("agent-workflow-team")).not.toBeInTheDocument();
        await page.getByTestId("team-capability-retry").click();
        await expect.element(notice).toHaveTextContent("Checking Team availability…");
        await act(async () =>
          second.resolve({
            features: [
              {
                ...OMP_WORKFLOW,
                options: [...OMP_WORKFLOW.options, { id: "team", label: "Team" }],
              },
            ],
          }),
        );
        await expect.element(notice).not.toBeInTheDocument();
        await page.getByTestId("agent-workflow-team").click();
        await expect.element(page.getByTestId("draft-workflow")).toHaveTextContent("team");
      } finally {
        query.clear();
      }
    },
  );

  it("uses the same unified model selector and settings panel for live Antigravity sessions instead of standalone feature buttons", async () => {
    useSessionStore.getState().initializeSession("host-1", null);
    const baseSession = useSessionStore.getState().sessions["host-1"]!;
    useSessionStore.setState({
      sessions: {
        "host-1": {
          ...baseSession,
          client: {
            setAgentModel: mockState.setAgentModel,
            setAgentThinkingOption: mockState.setAgentThinkingOption,
            setAgentFeature: mockState.setAgentFeature,
            applyAgentConfig: mockState.applyAgentConfig,
          } as never,
          serverInfo: { features: { agentConfigApply: true, ompTeamWorkflow: false } } as never,
          agents: new Map([
            [
              "agy-agent-1",
              {
                id: "agy-agent-1",
                provider: "antigravity",
                cwd: "/repo",
                workspaceId: "ws-1",
                status: "idle",
                model: "gemini-4-neon",
                thinkingOptionId: "high",
                runtimeInfo: {
                  provider: "antigravity",
                  sessionId: "native-1",
                  model: "gemini-4-neon",
                  thinkingOptionId: "high",
                  modeId: null,
                },
                features: [
                  {
                    type: "select",
                    id: "model",
                    label: "Model",
                    value: "gemini-4-neon",
                    options: [
                      { id: "gemini-4-neon", label: "Gemini 4 Neon" },
                      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
                    ],
                  },
                  {
                    type: "select",
                    id: "thinking",
                    label: "Thinking",
                    value: "high",
                    options: [
                      { id: "low", label: "Low" },
                      { id: "high", label: "High" },
                      { id: "xhigh", label: "XHigh" },
                    ],
                  },
                ],
                labels: {},
              } as never,
            ],
          ]),
          agentDetails: new Map(),
        },
      },
    });

    await act(async () => {
      root.render(
        <AgentControls agentId="agy-agent-1" serverId="host-1" isCompactLayout={false} />,
      );
    });

    // Live session renders the unified CombinedModelSelector, not split toolbar feature buttons.
    await expect
      .element(page.getByTestId("combined-model-selector"))
      .toHaveTextContent("Gemini 4 Neon");
    expect(container.querySelector('[data-testid="agent-feature-model"]')).toBeNull();
    expect(container.querySelector('[data-testid="agent-feature-thinking"]')).toBeNull();

    // Open the unified picker and switch model to Claude Sonnet 5.5.
    await page.getByTestId("combined-model-selector").click();
    await expect.element(page.getByTestId("model-settings-thinking")).toBeVisible();
    await page.getByText("Claude Sonnet 5.5").click();

    await vi.waitFor(() => {
      expect(mockState.setAgentModel).toHaveBeenCalledWith("agy-agent-1", "claude-sonnet-5-5");
      expect(mockState.updatePreferences).toHaveBeenCalled();
    });
  });

  it("surfaces a clear agy acp --login error state in the model picker when agy is installed but not signed in", async () => {
    const signInError =
      "Sign in to Antigravity on this host by running `agy acp --login` in its terminal, then retry.";
    mockState.snapshotEntries = [
      {
        provider: "antigravity",
        label: "Antigravity CLI",
        enabled: true,
        status: "error",
        error: signInError,
        models: [],
        modes: [],
      },
    ];
    const providers = buildSelectableProviderSelectorProviders(mockState.snapshotEntries, {
      forNewConversation: true,
    });

    await act(async () => {
      root.render(
        <DraftAgentControls
          providerDefinitions={[
            {
              id: "antigravity",
              label: "Antigravity CLI",
              description: "",
              enabledByDefault: true,
              defaultModeId: null,
              modes: [],
            },
          ]}
          selectedProvider="antigravity"
          modeOptions={[]}
          selectedMode=""
          onSelectMode={vi.fn()}
          models={[]}
          selectedModel=""
          onSelectModel={vi.fn()}
          isModelLoading={false}
          modelSelectorProviders={providers}
          isAllModelsLoading={false}
          onSelectProviderAndModel={vi.fn()}
          thinkingOptions={[]}
          selectedThinkingOptionId=""
          onSelectThinkingOption={vi.fn()}
          onRetryModelProvider={mockState.refresh}
          modelSelectorServerId="host-1"
          isCompactLayout={false}
        />,
      );
    });

    await page.getByTestId("combined-model-selector").click();
    await expect.element(page.getByText(signInError)).toBeVisible();
    expect(container.textContent).not.toContain("Antigravity CLI default");
  });
});
