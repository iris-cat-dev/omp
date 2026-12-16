import type { AgentBtwEvent, AgentBtwRecord } from "@omp-desktop/protocol/agent-btw";
import type {
  AgentModelDefinition,
  ProviderSnapshotEntry,
} from "@omp-desktop/protocol/agent-types";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type * as Reanimated from "react-native-reanimated";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { __resetAgentBtwControllerForTests, dispatchAgentBtwCommand } from "./agent-btw-controller";
import { agentBtwPanelRegistration } from "./agent-btw-panel";
import { PaneProvider } from "./pane-context";

type BtwListener = (event: AgentBtwEvent) => void;

interface MockBtwClient {
  onAgentBtwEvent: ReturnType<typeof vi.fn>;
  getAgentBtwHistory: ReturnType<typeof vi.fn>;
  askAgentBtw: ReturnType<typeof vi.fn>;
  cancelAgentBtw: ReturnType<typeof vi.fn>;
  getProvidersSnapshot: ReturnType<typeof vi.fn>;
  refreshProvidersSnapshot: ReturnType<typeof vi.fn>;
  getDaemonConfig: ReturnType<typeof vi.fn>;
  emit: (event: AgentBtwEvent) => void;
}

const { host } = vi.hoisted(() => ({
  host: { client: null as MockBtwClient | null },
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => {}),
    removeItem: vi.fn(async () => {}),
  },
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn(async () => true) }));
vi.mock("expo-crypto", () => ({
  randomUUID: () => crypto.randomUUID(),
}));
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof Reanimated>();
  // The hoisted factory runs before static imports initialize this platform boundary.
  const { View } = await import("react-native");
  return { ...actual, default: { ...actual.default, View } };
});
vi.mock("@/hooks/use-keyboard-shift-style", () => ({
  useKeyboardShiftStyle: () => ({ style: {} }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => host.client,
  useHostRuntimeIsConnected: () => host.client !== null,
}));

const serverId = "server-a";
const workspaceId = "workspace-1";
const agentId = "agent-1";
const mounted: { root: Root; container: HTMLDivElement; queryClient: QueryClient }[] = [];

const THINKING_OPTIONS = [
  { id: "off", label: "Off" },
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium", isDefault: true },
  { id: "high", label: "High" },
];

const TEST_OMP_MODELS: AgentModelDefinition[] = [
  {
    provider: "omp",
    id: "anthropic/claude-opus-4-6",
    label: "Claude Opus 4.6",
    isDefault: true,
    thinkingOptions: THINKING_OPTIONS,
    defaultThinkingOptionId: "medium",
  },
  {
    provider: "omp",
    id: "openai/gpt-5-mini",
    label: "GPT-5 Mini",
    thinkingOptions: THINKING_OPTIONS,
    defaultThinkingOptionId: "medium",
  },
];

const TEST_PROVIDER_ENTRIES: ProviderSnapshotEntry[] = [
  {
    provider: "omp",
    status: "ready",
    enabled: true,
    label: "OMP",
    models: TEST_OMP_MODELS,
  },
];

function createBtwPaneValue() {
  return {
    serverId,
    workspaceId,
    isSidePanel: false,
    tabId: `agent_btw_${agentId}`,
    target: { kind: "agent_btw", agentId, workspaceId } as const,
    openTab: vi.fn(),
    closeCurrentTab: vi.fn(),
    retargetCurrentTab: vi.fn(),
    setCurrentTabState: vi.fn(),
    openFileInWorkspace: vi.fn(),
    openImportSheet: vi.fn(),
  };
}

function createMockBtwClient(): MockBtwClient {
  const listeners = new Set<BtwListener>();
  return {
    onAgentBtwEvent: vi.fn((_agentId: string, listener: BtwListener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    getAgentBtwHistory: vi.fn(async () => []),
    askAgentBtw: vi.fn(),
    cancelAgentBtw: vi.fn(async () => true),
    getProvidersSnapshot: vi.fn(async () => ({
      entries: TEST_PROVIDER_ENTRIES,
      notModified: false,
    })),
    refreshProvidersSnapshot: vi.fn(async () => ({
      entries: TEST_PROVIDER_ENTRIES,
    })),
    getDaemonConfig: vi.fn(async () => ({
      requestId: "cfg-1",
      config: {
        quickAsk: { providers: [] },
      },
    })),
    emit(event: AgentBtwEvent) {
      for (const listener of listeners) listener(event);
    },
  };
}

function seedActiveAgent(overrides: Partial<Agent> = {}) {
  useSessionStore.getState().setAgents(
    serverId,
    new Map<string, Agent>([
      [
        agentId,
        {
          id: agentId,
          provider: "omp",
          status: "idle",
          cwd: "/repo",
          workspaceId,
          model: "anthropic/claude-opus-4-6",
          thinkingOptionId: "high",
          runtimeInfo: {
            provider: "omp",
            sessionId: "sess-1",
            model: "anthropic/claude-opus-4-6",
            thinkingOptionId: "high",
          },
          labels: {},
          pendingPermissions: [],
          ...overrides,
        } as unknown as Agent,
      ],
    ]),
  );
}

async function renderBtwPanel() {
  const container = document.createElement("div");
  container.style.height = "640px";
  container.style.display = "flex";
  document.body.appendChild(container);
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: 0,
      },
    },
  });
  const root = createRoot(container);
  mounted.push({ root, container, queryClient });
  const Component = agentBtwPanelRegistration.component;
  const paneValue = createBtwPaneValue();
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <PaneProvider value={paneValue}>
          <Component />
        </PaneProvider>
      </QueryClientProvider>,
    );
  });
  return container;
}

function setTextareaValue(input: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new InputEvent("input", { bubbles: true, data: value }));
}

function findOptionByText(label: string): HTMLElement | undefined {
  for (const node of document.querySelectorAll(
    '[data-testid="combobox-desktop-container"] [role="button"]',
  )) {
    if (node instanceof HTMLElement && node.textContent?.trim() === label) {
      return node;
    }
  }
  return undefined;
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  if (!i18n.isInitialized) await i18n.init();
  await i18n.changeLanguage("en");
  __resetAgentBtwControllerForTests();
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().initializeSession(serverId, null as unknown as DaemonClient);
  useSessionStore.getState().updateSessionServerInfo(serverId, {
    serverId,
    hostname: null,
    version: null,
    features: { providersSnapshot: true },
  });
  host.client = createMockBtwClient();
});

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.queryClient.clear();
    entry.container.remove();
  }
  __resetAgentBtwControllerForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AgentBtwPanel split-pane tab", () => {
  it("consumes a pending /btw question on mount, streams deltas, and supports Enter follow-ups", async () => {
    const started: AgentBtwRecord = {
      id: "topic-1",
      leafId: null,
      question: "Why is this locked?",
      answer: "",
      status: "running",
      createdAt: 1,
      updatedAt: 1,
    };
    const completed: AgentBtwRecord = {
      ...started,
      answer: "Two workers share the lock.",
      status: "complete",
      updatedAt: 2,
    };
    const followUpRecord: AgentBtwRecord = {
      ...completed,
      updatedAt: 3,
      followUps: [
        {
          question: "Can we simplify it?",
          answer: "Yes, use a queue.",
          status: "complete",
          createdAt: 3,
          updatedAt: 4,
        },
      ],
    };

    host
      .client!.askAgentBtw.mockImplementationOnce(async () => {
        host.client!.emit({ type: "record", record: started });
        return started;
      })
      .mockResolvedValueOnce(followUpRecord);

    expect(
      dispatchAgentBtwCommand({
        serverId,
        agentId,
        question: "Why is this locked?",
        connected: true,
      }),
    ).toBe(true);

    const container = await renderBtwPanel();

    await vi.waitFor(() => {
      expect(host.client!.askAgentBtw).toHaveBeenCalledWith(
        agentId,
        "Why is this locked?",
        undefined,
      );
    });

    await act(async () => {
      host.client!.emit({
        type: "delta",
        recordId: "topic-1",
        turnIndex: 0,
        offset: 0,
        delta: "Two workers ",
      });
    });
    expect(container.textContent).toContain("Two workers");
    expect(container.querySelector('[data-testid="agent-btw-cancel"]')).not.toBeNull();

    await act(async () => {
      host.client!.emit({ type: "record", record: completed });
    });
    expect(container.textContent).toContain("Two workers share the lock.");
    expect(container.querySelector('[data-testid="agent-btw-cancel"]')).toBeNull();

    const input = container.querySelector('[data-testid="agent-btw-input"]') as HTMLTextAreaElement;
    expect(input).not.toBeNull();

    // Shift+Enter must not submit.
    await act(async () => {
      setTextareaValue(input, "Can we simplify it?");
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(host.client!.askAgentBtw).toHaveBeenCalledTimes(1);

    // Plain Enter submits a follow-up to the selected topic.
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    await vi.waitFor(() => {
      expect(host.client!.askAgentBtw).toHaveBeenLastCalledWith(
        agentId,
        "Can we simplify it?",
        "topic-1",
      );
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain("Yes, use a queue.");
    });
  });

  it("handles mounted /btw dispatch as a new topic, rejects busy overlap, and cancels via Stop", async () => {
    const first: AgentBtwRecord = {
      id: "topic-1",
      leafId: null,
      question: "First topic?",
      answer: "First answer.",
      status: "complete",
      createdAt: 1,
      updatedAt: 2,
    };
    const secondRunning: AgentBtwRecord = {
      id: "topic-2",
      leafId: null,
      question: "Second topic?",
      answer: "Partial",
      status: "running",
      createdAt: 3,
      updatedAt: 3,
    };
    host.client!.getAgentBtwHistory.mockResolvedValueOnce([first]);
    host.client!.askAgentBtw.mockImplementationOnce(async () => {
      host.client!.emit({ type: "record", record: secondRunning });
      return secondRunning;
    });

    const container = await renderBtwPanel();
    await vi.waitFor(() => {
      expect(container.textContent).toContain("First answer.");
    });

    // Bare /btw focuses the input without sending a request.
    await act(async () => {
      expect(
        dispatchAgentBtwCommand({
          serverId,
          agentId,
          question: "",
          connected: true,
        }),
      ).toBe(true);
    });
    expect(host.client!.askAgentBtw).not.toHaveBeenCalled();

    // Mounted /btw <question> starts a fresh independent topic (recordId undefined).
    await act(async () => {
      expect(
        dispatchAgentBtwCommand({
          serverId,
          agentId,
          question: "Second topic?",
          connected: true,
        }),
      ).toBe(true);
    });
    await vi.waitFor(() => {
      expect(host.client!.askAgentBtw).toHaveBeenCalledExactlyOnceWith(
        agentId,
        "Second topic?",
        undefined,
      );
    });

    // Another /btw while running is rejected without interrupting.
    await act(async () => {
      expect(
        dispatchAgentBtwCommand({
          serverId,
          agentId,
          question: "Third topic?",
          connected: true,
        }),
      ).toBe(false);
    });
    expect(container.textContent).toContain(i18n.t("agentBtw.busy"));

    // Clicking Stop cancels the active side question.
    const cancelButton = container.querySelector('[data-testid="agent-btw-cancel"]') as HTMLElement;
    expect(cancelButton).not.toBeNull();
    await act(async () => {
      cancelButton.click();
    });
    await vi.waitFor(() => {
      expect(host.client!.cancelAgentBtw).toHaveBeenCalledExactlyOnceWith(agentId, "topic-2");
    });
  });

  it("hides the composer for archived conversations", async () => {
    useSessionStore.getState().setAgents(
      serverId,
      new Map<string, Agent>([
        [
          agentId,
          {
            id: agentId,
            provider: "omp",
            status: "closed",
            cwd: "/repo",
            workspaceId,
            archivedAt: new Date(),
            labels: {},
            pendingPermissions: [],
          } as unknown as Agent,
        ],
      ]),
    );

    const container = await renderBtwPanel();
    await vi.waitFor(() => {
      expect(container.textContent).toContain(i18n.t("agentBtw.readOnly"));
    });
    expect(container.querySelector('[data-testid="agent-btw-input"]')).toBeNull();
  });

  it("attaches right-click Ask selections as removable quote pills and submits formatted blockquotes", async () => {
    seedActiveAgent();
    const record: AgentBtwRecord = {
      id: "topic-quote",
      leafId: null,
      question: "> Second line A\n> Second line B\n\nExplain this part",
      answer: "It retries the request.",
      status: "complete",
      createdAt: 10,
      updatedAt: 11,
    };
    host.client!.askAgentBtw.mockResolvedValueOnce(record);

    expect(
      dispatchAgentBtwCommand({
        serverId,
        agentId,
        question: "",
        quotedText: "First selection",
        connected: true,
      }),
    ).toBe(true);

    const container = await renderBtwPanel();

    await vi.waitFor(() => {
      expect(
        container.querySelectorAll('[data-testid="agent-btw-quoted-attachment-pill"]'),
      ).toHaveLength(1);
    });
    expect(host.client!.askAgentBtw).not.toHaveBeenCalled();

    // Appending a second quoted selection while mounted keeps both pills.
    await act(async () => {
      expect(
        dispatchAgentBtwCommand({
          serverId,
          agentId,
          question: "",
          quotedText: "Second line A\nSecond line B",
          connected: true,
        }),
      ).toBe(true);
    });
    expect(
      container.querySelectorAll('[data-testid="agent-btw-quoted-attachment-pill"]'),
    ).toHaveLength(2);

    // Removing the first quote pill leaves only the second quote.
    const removeButtons = container.querySelectorAll(
      `[aria-label="${i18n.t("composer.attachments.removeQuotedContent")}"]`,
    );
    expect(removeButtons).toHaveLength(2);
    await act(async () => {
      (removeButtons[0] as HTMLElement).click();
    });
    expect(
      container.querySelectorAll('[data-testid="agent-btw-quoted-attachment-pill"]'),
    ).toHaveLength(1);

    const input = container.querySelector('[data-testid="agent-btw-input"]') as HTMLTextAreaElement;
    await act(async () => {
      setTextareaValue(input, "Explain this part");
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });

    await vi.waitFor(() => {
      expect(host.client!.askAgentBtw).toHaveBeenCalledExactlyOnceWith(
        agentId,
        "> Second line A\n> Second line B\n\nExplain this part",
        undefined,
      );
    });
    await vi.waitFor(() => {
      expect(
        container.querySelectorAll('[data-testid="agent-btw-quoted-attachment-pill"]'),
      ).toHaveLength(0);
    });
  });

  it("displays the main conversation model and thinking level, switches independently, and resets to follow conversation", async () => {
    seedActiveAgent();
    const firstRecord: AgentBtwRecord = {
      id: "topic-1",
      leafId: null,
      question: "Default question",
      answer: "Default answer",
      status: "complete",
      createdAt: 1,
      updatedAt: 2,
    };
    const overrideRecord: AgentBtwRecord = {
      id: "topic-2",
      leafId: null,
      question: "Switched question",
      answer: "Switched answer",
      status: "complete",
      createdAt: 3,
      updatedAt: 4,
    };
    const resetRecord: AgentBtwRecord = {
      id: "topic-3",
      leafId: null,
      question: "Back to main",
      answer: "Main answer",
      status: "complete",
      createdAt: 5,
      updatedAt: 6,
    };
    host
      .client!.askAgentBtw.mockResolvedValueOnce(firstRecord)
      .mockResolvedValueOnce(overrideRecord)
      .mockResolvedValueOnce(resetRecord);

    const container = await renderBtwPanel();

    // Default state mirrors the main conversation (Claude Opus 4.6 + High) without override args.
    await vi.waitFor(() => {
      const trigger = container.querySelector('[data-testid="combined-model-selector"]');
      expect(trigger?.textContent).toContain("Claude Opus 4.6");
      expect(container.querySelector('[data-testid="agent-btw-thinking-label"]')?.textContent).toBe(
        "High",
      );
    });

    const input = container.querySelector('[data-testid="agent-btw-input"]') as HTMLTextAreaElement;
    await act(async () => {
      setTextareaValue(input, "Default question");
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    await vi.waitFor(() => {
      expect(host.client!.askAgentBtw).toHaveBeenNthCalledWith(
        1,
        agentId,
        "Default question",
        undefined,
      );
    });

    // Open the /btw model selector, switch model to GPT-5 Mini, and pick thinking Low.
    const modelTrigger = container.querySelector(
      '[data-testid="combined-model-selector"]',
    ) as HTMLElement;
    await act(async () => {
      modelTrigger.click();
    });
    await vi.waitFor(() => {
      expect(
        document.querySelector('[data-testid="model-row-omp-openai/gpt-5-mini"]'),
      ).not.toBeNull();
    });
    await act(async () => {
      (
        document.querySelector('[data-testid="model-row-omp-openai/gpt-5-mini"]') as HTMLElement
      ).click();
    });
    await vi.waitFor(() => {
      expect(modelTrigger.textContent).toContain("GPT-5 Mini");
      expect(container.querySelector('[data-testid="agent-btw-thinking-label"]')?.textContent).toBe(
        "Medium",
      );
      expect(
        document.querySelector('[data-testid="agent-btw-follow-conversation"]'),
      ).not.toBeNull();
    });

    // Open thinking selector inside the footer and select Low.
    await act(async () => {
      (document.querySelector('[data-testid="model-settings-thinking"]') as HTMLElement).click();
    });
    await vi.waitFor(() => {
      expect(findOptionByText("Low")).toBeDefined();
    });
    await act(async () => {
      findOptionByText("Low")?.click();
    });
    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="agent-btw-thinking-label"]')?.textContent).toBe(
        "Low",
      );
    });

    // Start a fresh topic and verify the request carries the independent model & thinking overrides.
    await act(async () => {
      (container.querySelector('[data-testid="agent-btw-new"]') as HTMLElement).click();
    });
    await act(async () => {
      setTextareaValue(input, "Switched question");
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    await vi.waitFor(() => {
      expect(host.client!.askAgentBtw).toHaveBeenNthCalledWith(
        2,
        agentId,
        "Switched question",
        undefined,
        {
          modelId: "openai/gpt-5-mini",
          thinkingOptionId: "low",
        },
      );
    });

    // Reset back to Follow conversation model and verify overrides are omitted again.
    if (!document.querySelector('[data-testid="agent-btw-follow-conversation"]')) {
      await act(async () => {
        modelTrigger.click();
      });
    }
    await vi.waitFor(() => {
      expect(
        document.querySelector('[data-testid="agent-btw-follow-conversation"]'),
      ).not.toBeNull();
    });
    await act(async () => {
      (
        document.querySelector('[data-testid="agent-btw-follow-conversation"]') as HTMLElement
      ).click();
    });
    await vi.waitFor(() => {
      expect(modelTrigger.textContent).toContain("Claude Opus 4.6");
      expect(container.querySelector('[data-testid="agent-btw-thinking-label"]')?.textContent).toBe(
        "High",
      );
    });

    await act(async () => {
      (container.querySelector('[data-testid="agent-btw-new"]') as HTMLElement).click();
    });
    await act(async () => {
      setTextareaValue(input, "Back to main");
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    await vi.waitFor(() => {
      expect(host.client!.askAgentBtw).toHaveBeenNthCalledWith(
        3,
        agentId,
        "Back to main",
        undefined,
      );
    });
  });

  it("uses the configured Quick Ask OMP model as the default /btw model", async () => {
    seedActiveAgent();
    host.client!.getDaemonConfig.mockResolvedValue({
      requestId: "cfg-quick-ask",
      config: {
        quickAsk: {
          providers: [{ provider: "omp", model: "openai/gpt-5-mini" }],
        },
      },
    });
    host.client!.askAgentBtw.mockResolvedValueOnce({
      id: "topic-cfg",
      leafId: null,
      question: "Configured default?",
      answer: "Yes.",
      status: "complete",
      createdAt: 1,
      updatedAt: 2,
    });

    const container = await renderBtwPanel();

    await vi.waitFor(() => {
      expect(
        container.querySelector('[data-testid="combined-model-selector"]')?.textContent,
      ).toContain("GPT-5 Mini");
      expect(container.querySelector('[data-testid="agent-btw-thinking-label"]')?.textContent).toBe(
        "Medium",
      );
    });

    const input = container.querySelector('[data-testid="agent-btw-input"]') as HTMLTextAreaElement;
    await act(async () => {
      setTextareaValue(input, "Configured default?");
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    await vi.waitFor(() => {
      expect(host.client!.askAgentBtw).toHaveBeenCalledExactlyOnceWith(
        agentId,
        "Configured default?",
        undefined,
        {
          modelId: "openai/gpt-5-mini",
          thinkingOptionId: "medium",
        },
      );
    });
  });
});
