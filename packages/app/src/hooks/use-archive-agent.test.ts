// @vitest-environment jsdom

import { createElement } from "react";
import { act, renderHook } from "@testing-library/react";
import { deriveWorkspaceAgentVisibility } from "@/workspace-tabs/agent-visibility";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { findPaneById, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { AgentDirectoryReplica } from "@/runtime/directory-sync/agent-replica";
import type { Agent } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import { agentHistoryQueryKey, allAgentHistoryQueryKey } from "./agent-history-query-key";
import {
  applyArchivedAgentCloseResults,
  isAgentArchiving,
  removeAgentFromListPayload,
  selectPendingArchiveAgentIds,
  setAgentArchiving,
  useArchiveAgent,
} from "./use-archive-agent";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    serverId: "server-a",
    id: "agent-1",
    provider: "codex",
    status: "running",
    createdAt: new Date("2026-04-01T03:00:00.000Z"),
    updatedAt: new Date("2026-04-01T03:00:00.000Z"),
    lastUserMessageAt: null,
    lastActivityAt: new Date("2026-04-01T03:00:00.000Z"),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Agent 1",
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
    archivedAt: null,
    ...overrides,
    activeTurn: overrides.activeTurn ?? null,
  };
}

describe("useArchiveAgent", () => {
  beforeEach(() => {
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
    useWorkspaceLayoutStore.setState(useWorkspaceLayoutStore.getInitialState(), true);
  });

  it("归档请求失败时，布局同步不会提前关闭未固定的会话", async () => {
    const client = new QueryClient();
    const serverId = "server-a";
    const workspaceKey = "server-a:project:p";
    const workspaceId = "owner";
    const agent = makeAgent({ workspaceId });
    const layouts = useWorkspaceLayoutStore.getState();
    const tabId = layouts.openTab({
      workspaceKey,
      target: { kind: "agent", agentId: agent.id, workspaceId },
      intent: "reveal",
    });
    const session = useSessionStore.getState();
    session.initializeSession(serverId, {
      archiveAgent: async () => {
        layouts.reconcileTabs(workspaceKey, {
          workspaceId,
          agentsHydrated: true,
          terminalsHydrated: true,
          ...deriveWorkspaceAgentVisibility({
            workspaceId,
            sessionAgents: useSessionStore.getState().sessions[serverId]?.agents,
          }),
          standaloneTerminalIds: [],
        });
        throw new Error("offline");
      },
    } as unknown as DaemonClient);
    session.setAgents(serverId, new Map([[agent.id, agent]]));
    const hook = renderHook(useArchiveAgent, {
      wrapper: ({ children }) => createElement(QueryClientProvider, { client }, children),
    });
    try {
      await act(async () => {
        await expect(
          hook.result.current.archiveAgent({ serverId, agentId: agent.id }),
        ).rejects.toThrow("offline");
      });
      expect(layouts.getWorkspaceTabs(workspaceKey).some((tab) => tab.tabId === tabId)).toBe(true);
    } finally {
      hook.unmount();
      client.clear();
    }
  });

  it.each([true, false])("归档跨工作区固定标签后保留其他会话，当前标签归档：%s", (focused) => {
    const key = "server-a:project:p";
    const other = "server-a:dev:project:p";
    const store = useWorkspaceLayoutStore.getState();
    const open = (workspaceKey: string, agentId: string) => {
      store.pinAgent(workspaceKey, agentId);
      return store.openTab({
        workspaceKey,
        target: { kind: "agent", agentId, workspaceId: `owner-${agentId}` },
        intent: "reveal",
      })!;
    };
    const survivor = open(key, "a");
    const archived = open(key, "b");
    open(other, "b");
    if (!focused) store.focusTab(key, survivor);
    useSessionStore.getState().initializeSession("server-a", {} as DaemonClient);
    const archivedAt = "2026-04-01T04:00:00.000Z";
    if (focused) {
      new AgentDirectoryReplica("server-a", vi.fn()).archive("b", archivedAt);
    } else {
      applyArchivedAgentCloseResults({
        queryClient: new QueryClient(),
        serverId: "server-a",
        results: [{ agentId: "b", archivedAt }],
      });
    }
    const snapshot = {
      workspaceId: "owner-a",
      agentsHydrated: true,
      terminalsHydrated: true,
      activeAgentIds: ["a"],
      autoOpenAgentIds: ["a"],
      knownAgentIds: ["a", "b"],
      standaloneTerminalIds: [],
    };
    store.reconcileTabs(key, snapshot);
    const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[key]!;
    expect(findPaneById(layout.root, layout.focusedPaneId)?.focusedTabId).toBe(survivor);
    expect(store.getWorkspaceTabs(key).some((tab) => tab.tabId === archived)).toBe(false);
    expect(store.getWorkspaceTabs(other).some((tab) => tab.tabId === archived)).toBe(true);
    expect(useWorkspaceLayoutStore.getState().pinnedAgentIdsByWorkspace[other]?.has("b")).toBe(
      true,
    );
    expect(useWorkspaceLayoutStore.getState().pendingAgentIdsByWorkspace[key]?.has("b")).toBe(
      false,
    );

    open(key, "b");
    store.reconcileTabs(key, snapshot);
    expect(store.getWorkspaceTabs(key).some((tab) => tab.tabId === archived)).toBe(true);
  });

  it.each(["live", "buffered"])(
    "closes the last pinned tab only on confirmed remote archive, without seeding a draft (%s)",
    (delivery) => {
      const serverId = "server-a";
      const workspaceId = "owner";
      const key = "server-a:project:p";
      const agent = makeAgent({ workspaceId });
      const session = useSessionStore.getState();
      session.initializeSession(serverId, {} as DaemonClient);
      const replica = new AgentDirectoryReplica(serverId, vi.fn());
      const layouts = useWorkspaceLayoutStore.getState();
      layouts.pinAgent(key, agent.id);
      const tabId = layouts.openTab({
        workspaceKey: key,
        target: { kind: "agent", agentId: agent.id, workspaceId },
        intent: "reveal",
      });
      const remove = { kind: "remove" as const, agentId: agent.id };
      session.setAgents(serverId, new Map([[agent.id, agent]]));
      replica.applyDelta(remove);
      expect(layouts.getWorkspaceTabs(key).some((tab) => tab.tabId === tabId)).toBe(true);

      session.setAgents(serverId, new Map([[agent.id, agent]]));
      const archive = { ...remove, archivedAt: "2026-04-01T04:00:00.000Z" };
      if (delivery === "live") replica.applyDelta(archive);
      else replica.commitSnapshot([], [archive]);
      const snapshot = {
        workspaceId,
        agentsHydrated: true,
        terminalsHydrated: true,
        standaloneTerminalIds: [],
        ...deriveWorkspaceAgentVisibility({
          workspaceId,
          sessionAgents: useSessionStore.getState().sessions[serverId]?.agents,
        }),
      };
      layouts.reconcileTabs(key, snapshot);
      layouts.reconcileTabs(key, snapshot);
      expect(layouts.getWorkspaceTabs(key).filter((tab) => tab.target.kind !== "new_tab")).toEqual(
        [],
      );
      expect(
        useWorkspaceLayoutStore.getState().pinnedAgentIdsByWorkspace[key]?.has(agent.id),
      ).not.toBe(true);
    },
  );

  it("tracks pending archive state in shared react-query cache", () => {
    const queryClient = new QueryClient();

    expect(
      isAgentArchiving({
        queryClient,
        serverId: "server-a",
        agentId: "agent-1",
      }),
    ).toBe(false);

    setAgentArchiving({
      queryClient,
      serverId: "server-a",
      agentId: "agent-1",
      isArchiving: true,
    });

    expect(
      isAgentArchiving({
        queryClient,
        serverId: "server-a",
        agentId: "agent-1",
      }),
    ).toBe(true);
    expect(
      isAgentArchiving({
        queryClient,
        serverId: "server-a",
        agentId: "agent-2",
      }),
    ).toBe(false);

    setAgentArchiving({
      queryClient,
      serverId: "server-a",
      agentId: "agent-1",
      isArchiving: false,
    });

    expect(
      isAgentArchiving({
        queryClient,
        serverId: "server-a",
        agentId: "agent-1",
      }),
    ).toBe(false);
  });

  it("does not confuse a colon in the server ID with part of an agent ID", () => {
    const queryClient = new QueryClient();
    setAgentArchiving({ queryClient, serverId: "host:dev", agentId: "a", isArchiving: true });
    expect(isAgentArchiving({ queryClient, serverId: "host", agentId: "dev:a" })).toBe(false);
    queryClient.clear();
  });

  it("selects pending archive ids for a single server", () => {
    const pendingIds = selectPendingArchiveAgentIds(
      {
        "server-a:agent-1": true,
        "server-a:agent-2": true,
        "server-b:agent-3": true,
      },
      "server-a",
    );

    expect(Array.from(pendingIds)).toEqual(["agent-1", "agent-2"]);
  });

  it("removes an archived agent from cached list payloads", () => {
    const payload = {
      entries: [{ agent: { id: "agent-1" } }, { agent: { id: "agent-2" } }],
      pageInfo: { hasMore: false },
    };

    const next = removeAgentFromListPayload(payload, "agent-1");

    expect(next.entries).toEqual([{ agent: { id: "agent-2" } }]);
    expect(next.pageInfo).toEqual({ hasMore: false });
  });

  it("applies archived agent close results to session state and cached lists", async () => {
    const queryClient = new QueryClient();
    useSessionStore.getState().initializeSession("server-a", {} as DaemonClient);
    useSessionStore.getState().setAgents("server-a", new Map([["agent-1", makeAgent()]]));
    queryClient.setQueryData(["sidebarAgentsList", "server-a"], {
      entries: [{ agent: { id: "agent-1" } }, { agent: { id: "agent-2" } }],
    });
    queryClient.setQueryData(["allAgents", "server-a"], {
      entries: [{ agent: { id: "agent-1" } }, { agent: { id: "agent-2" } }],
    });
    queryClient.setQueryData(agentHistoryQueryKey("server-a"), {
      pages: [
        {
          agents: [
            { id: "agent-1", archivedAt: null },
            { id: "agent-2", archivedAt: null },
          ],
        },
      ],
      pageParams: [null],
    });
    queryClient.setQueryData(allAgentHistoryQueryKey(["server-a", "server-b"]), {
      pages: [
        {
          agents: [
            { id: "agent-1", serverId: "server-a", archivedAt: null },
            { id: "agent-1", serverId: "server-b", archivedAt: null },
          ],
        },
      ],
      pageParams: [null],
    });

    applyArchivedAgentCloseResults({
      queryClient,
      serverId: "server-a",
      results: [{ agentId: "agent-1", archivedAt: "2026-04-01T04:00:00.000Z" }],
    });

    expect(
      useSessionStore
        .getState()
        .sessions["server-a"]?.agents.get("agent-1")
        ?.archivedAt?.toISOString(),
    ).toBe("2026-04-01T04:00:00.000Z");
    expect(queryClient.getQueryData(["sidebarAgentsList", "server-a"])).toEqual({
      entries: [{ agent: { id: "agent-2" } }],
    });
    expect(queryClient.getQueryData(["allAgents", "server-a"])).toEqual({
      entries: [{ agent: { id: "agent-2" } }],
    });
    expect(queryClient.getQueryData(agentHistoryQueryKey("server-a"))).toEqual({
      pages: [
        {
          agents: [
            { id: "agent-1", archivedAt: new Date("2026-04-01T04:00:00.000Z") },
            { id: "agent-2", archivedAt: null },
          ],
        },
      ],
      pageParams: [null],
    });
    expect(
      queryClient.getQueryState(allAgentHistoryQueryKey(["server-a", "server-b"]))?.isInvalidated,
    ).toBe(true);
    expect(queryClient.getQueryData(allAgentHistoryQueryKey(["server-a", "server-b"]))).toEqual({
      pages: [
        {
          agents: [
            {
              id: "agent-1",
              serverId: "server-a",
              archivedAt: new Date("2026-04-01T04:00:00.000Z"),
            },
            { id: "agent-1", serverId: "server-b", archivedAt: null },
          ],
        },
      ],
      pageParams: [null],
    });
  });

  it("can apply archived agent close results without invalidating cached lists", () => {
    const queryClient = new QueryClient();
    useSessionStore.getState().initializeSession("server-a", {} as DaemonClient);
    useSessionStore.getState().setAgents("server-a", new Map([["agent-1", makeAgent()]]));
    queryClient.setQueryData(["sidebarAgentsList", "server-a"], {
      entries: [{ agent: { id: "agent-1" } }, { agent: { id: "agent-2" } }],
    });
    queryClient.setQueryData(["allAgents", "server-a"], {
      entries: [{ agent: { id: "agent-1" } }, { agent: { id: "agent-2" } }],
    });
    queryClient.setQueryData(agentHistoryQueryKey("server-a"), {
      pages: [
        {
          agents: [{ id: "agent-1", archivedAt: null }],
        },
      ],
      pageParams: [null],
    });
    queryClient.setQueryData(allAgentHistoryQueryKey(["server-a"]), {
      pages: [{ agents: [{ id: "agent-1", serverId: "server-a", archivedAt: null }] }],
      pageParams: [null],
    });

    applyArchivedAgentCloseResults({
      queryClient,
      serverId: "server-a",
      results: [{ agentId: "agent-1", archivedAt: "2026-04-01T04:00:00.000Z" }],
      invalidateQueries: false,
    });

    expect(queryClient.getQueryState(["sidebarAgentsList", "server-a"])?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(["allAgents", "server-a"])?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(agentHistoryQueryKey("server-a"))?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(allAgentHistoryQueryKey(["server-a"]))?.isInvalidated).toBe(
      false,
    );
    expect(queryClient.getQueryData(agentHistoryQueryKey("server-a"))).toEqual({
      pages: [
        {
          agents: [{ id: "agent-1", archivedAt: new Date("2026-04-01T04:00:00.000Z") }],
        },
      ],
      pageParams: [null],
    });
    expect(queryClient.getQueryData(allAgentHistoryQueryKey(["server-a"]))).toEqual({
      pages: [
        {
          agents: [
            {
              id: "agent-1",
              serverId: "server-a",
              archivedAt: new Date("2026-04-01T04:00:00.000Z"),
            },
          ],
        },
      ],
      pageParams: [null],
    });
  });
});
