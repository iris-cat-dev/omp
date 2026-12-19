import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetAgentBtwControllerForTests,
  consumePendingAgentBtwCommand,
  dispatchAgentBtwCommand,
  openAgentBtwSplitTab,
  peekPendingAgentBtwCommand,
  registerAgentBtwPanelHandler,
  type PendingAgentBtwCommand,
} from "./agent-btw-controller";
import {
  collectAllPanes,
  collectAllTabs,
  findPaneContainingTab,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { buildDeterministicWorkspaceTabId } from "@/workspace-tabs/identity";
import { resolveProjectLayoutKey } from "@/workspace-tabs/project-scope";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => {}),
    removeItem: vi.fn(async () => {}),
  },
}));

describe("openAgentBtwSplitTab", () => {
  const serverId = "server-a";
  const workspaceId = "workspace-1";
  const agentId = "agent-1";

  beforeEach(() => {
    __resetAgentBtwControllerForTests();
    useWorkspaceLayoutStore.setState(useWorkspaceLayoutStore.getInitialState(), true);
    useSessionStore.setState(useSessionStore.getInitialState(), true);
  });

  function openSourceAgent() {
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(serverId, null as unknown as DaemonClient);
    sessionStore.setWorkspaces(
      serverId,
      new Map<string, WorkspaceDescriptor>([
        [
          workspaceId,
          {
            id: workspaceId,
            name: "main",
            workspaceDirectory: "/repo",
            projectId: "project-1",
            projectRootPath: "/repo",
          } as WorkspaceDescriptor,
        ],
      ]),
    );
    const workspaceKey = resolveProjectLayoutKey({ serverId, workspaceId })!;
    const sourceTabId = useWorkspaceLayoutStore.getState().openTab({
      workspaceKey,
      target: { kind: "agent", agentId, workspaceId },
      intent: "reveal",
    })!;
    return { workspaceKey, sourceTabId };
  }

  it("opens /btw in a right split pane beside the conversation and reuses it on repeat invocations", () => {
    const { workspaceKey, sourceTabId } = openSourceAgent();

    expect(
      openAgentBtwSplitTab({
        serverId,
        agentId,
        workspaceId,
        paneWorkspaceId: workspaceId,
        sourceTabId,
        compactFormFactor: false,
      }),
    ).toBe(true);

    const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey]!;
    const panes = collectAllPanes(layout.root);
    expect(panes).toHaveLength(2);
    const leftPane = findPaneContainingTab(layout.root, sourceTabId)!;
    const btwTabId = buildDeterministicWorkspaceTabId({
      kind: "agent_btw",
      agentId,
      workspaceId,
    });
    const rightPane = findPaneContainingTab(layout.root, btwTabId)!;
    expect(rightPane.id).not.toBe(leftPane.id);
    expect(leftPane.focusedTabId).toBe(sourceTabId);
    expect(rightPane.focusedTabId).toBe(btwTabId);
    expect(layout.focusedPaneId).toBe(rightPane.id);

    // Focus back on the left pane, then invoke /btw again: it should reuse the existing right pane.
    useWorkspaceLayoutStore.getState().focusPane(workspaceKey, leftPane.id);
    expect(
      openAgentBtwSplitTab({
        serverId,
        agentId,
        workspaceId,
        paneWorkspaceId: workspaceId,
        sourceTabId,
        compactFormFactor: false,
      }),
    ).toBe(true);

    const secondLayout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey]!;
    expect(collectAllPanes(secondLayout.root)).toHaveLength(2);
    expect(secondLayout.focusedPaneId).toBe(rightPane.id);
  });

  it("splits an existing same-pane /btw tab out to the right on desktop", () => {
    const { workspaceKey, sourceTabId } = openSourceAgent();
    const layoutStore = useWorkspaceLayoutStore.getState();
    const sourcePane = findPaneContainingTab(
      layoutStore.layoutByWorkspace[workspaceKey]!.root,
      sourceTabId,
    )!;
    const btwTabId = layoutStore.openTab({
      workspaceKey,
      target: { kind: "agent_btw", agentId, workspaceId },
      intent: "background",
      placement: { mode: "pane", paneId: sourcePane.id },
    })!;

    expect(
      openAgentBtwSplitTab({
        serverId,
        agentId,
        workspaceId,
        paneWorkspaceId: workspaceId,
        sourceTabId,
        compactFormFactor: false,
      }),
    ).toBe(true);

    const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey]!;
    expect(collectAllPanes(layout.root)).toHaveLength(2);
    expect(findPaneContainingTab(layout.root, btwTabId)?.id).not.toBe(sourcePane.id);
  });

  it("reveals /btw in the same pane without splitting on compact layouts", () => {
    const { workspaceKey, sourceTabId } = openSourceAgent();

    expect(
      openAgentBtwSplitTab({
        serverId,
        agentId,
        workspaceId,
        paneWorkspaceId: workspaceId,
        sourceTabId,
        compactFormFactor: true,
      }),
    ).toBe(true);

    const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey]!;
    expect(collectAllPanes(layout.root)).toHaveLength(1);
    const btwTabId = buildDeterministicWorkspaceTabId({
      kind: "agent_btw",
      agentId,
      workspaceId,
    });
    expect(
      collectAllTabs(layout.root)
        .filter((tab) => tab.target.kind !== "new_tab")
        .map((tab) => tab.target.kind),
    ).toEqual(["agent", "agent_btw"]);
    expect(findPaneContainingTab(layout.root, btwTabId)?.focusedTabId).toBe(btwTabId);
  });
});

describe("dispatchAgentBtwCommand", () => {
  beforeEach(() => {
    __resetAgentBtwControllerForTests();
  });

  it("queues a question for a freshly opened tab and refuses non-empty questions while offline", () => {
    expect(
      dispatchAgentBtwCommand({
        serverId: "server-a",
        agentId: "agent-1",
        question: "Why?",
        connected: false,
      }),
    ).toBe(false);
    expect(peekPendingAgentBtwCommand("server-a", "agent-1")).toBeUndefined();

    expect(
      dispatchAgentBtwCommand({
        serverId: "server-a",
        agentId: "agent-1",
        question: "",
        connected: false,
      }),
    ).toBe(true);
    expect(consumePendingAgentBtwCommand("server-a", "agent-1")).toEqual({ question: "" });

    expect(
      dispatchAgentBtwCommand({
        serverId: "server-a",
        agentId: "agent-1",
        question: "Why?",
        connected: true,
      }),
    ).toBe(true);
    expect(consumePendingAgentBtwCommand("server-a", "agent-1")).toEqual({ question: "Why?" });
    expect(consumePendingAgentBtwCommand("server-a", "agent-1")).toBeUndefined();
  });

  it("queues and merges quoted selections before mount", () => {
    expect(
      dispatchAgentBtwCommand({
        serverId: "server-a",
        agentId: "agent-1",
        question: "",
        quotedText: "First selection",
        connected: false,
      }),
    ).toBe(true);
    expect(
      dispatchAgentBtwCommand({
        serverId: "server-a",
        agentId: "agent-1",
        question: "",
        quotedText: "Second selection",
        connected: false,
      }),
    ).toBe(true);
    expect(
      dispatchAgentBtwCommand({
        serverId: "server-a",
        agentId: "agent-1",
        question: "",
        quotedText: "   ",
        connected: false,
      }),
    ).toBe(true);
    expect(consumePendingAgentBtwCommand("server-a", "agent-1")).toEqual({
      question: "",
    });

    expect(
      dispatchAgentBtwCommand({
        serverId: "server-a",
        agentId: "agent-1",
        question: "",
        quotedText: "Alpha",
        connected: true,
      }),
    ).toBe(true);
    expect(
      dispatchAgentBtwCommand({
        serverId: "server-a",
        agentId: "agent-1",
        question: "",
        quotedText: "Beta",
        connected: true,
      }),
    ).toBe(true);
    expect(consumePendingAgentBtwCommand("server-a", "agent-1")).toEqual({
      question: "",
      quotedTexts: ["Alpha", "Beta"],
    });
  });

  it("forwards directly to a mounted panel handler and preserves its busy/error return value", () => {
    const handler = vi.fn((command: PendingAgentBtwCommand) => command.question !== "Busy");
    const unregister = registerAgentBtwPanelHandler("server-a", "agent-1", handler);

    expect(
      dispatchAgentBtwCommand({
        serverId: "server-a",
        agentId: "agent-1",
        question: "Hello?",
        connected: true,
      }),
    ).toBe(true);
    expect(
      dispatchAgentBtwCommand({
        serverId: "server-a",
        agentId: "agent-1",
        question: "",
        quotedText: "Quoted line",
        connected: true,
      }),
    ).toBe(true);
    expect(
      dispatchAgentBtwCommand({
        serverId: "server-a",
        agentId: "agent-1",
        question: "Busy",
        connected: true,
      }),
    ).toBe(false);
    expect(handler).toHaveBeenNthCalledWith(1, { question: "Hello?" });
    expect(handler).toHaveBeenNthCalledWith(2, {
      question: "",
      quotedTexts: ["Quoted line"],
    });
    expect(handler).toHaveBeenNthCalledWith(3, { question: "Busy" });
    expect(peekPendingAgentBtwCommand("server-a", "agent-1")).toBeUndefined();

    unregister();
  });
});
