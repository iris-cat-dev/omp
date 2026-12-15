import type { AgentBtwEvent, AgentBtwRecord } from "@omp-desktop/protocol/agent-btw";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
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
const mounted: { root: Root; container: HTMLDivElement }[] = [];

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
    emit(event: AgentBtwEvent) {
      for (const listener of listeners) listener(event);
    },
  };
}

async function renderBtwPanel() {
  const container = document.createElement("div");
  container.style.height = "640px";
  container.style.display = "flex";
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  const Component = agentBtwPanelRegistration.component;
  const paneValue = createBtwPaneValue();
  await act(async () => {
    root.render(
      <PaneProvider value={paneValue}>
        <Component />
      </PaneProvider>,
    );
  });
  return container;
}

function setTextareaValue(input: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new InputEvent("input", { bubbles: true, data: value }));
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  if (!i18n.isInitialized) await i18n.init();
  await i18n.changeLanguage("en");
  __resetAgentBtwControllerForTests();
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().initializeSession(serverId, null as unknown as DaemonClient);
  host.client = createMockBtwClient();
});

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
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
});
