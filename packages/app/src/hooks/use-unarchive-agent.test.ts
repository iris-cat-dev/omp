// @vitest-environment jsdom

import { createElement } from "react";
import { act, renderHook } from "@testing-library/react";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import { agentHistoryQueryKey, allAgentHistoryQueryKey } from "./agent-history-query-key";
import { clearAgentArchivedInHistoryPayload, useUnarchiveAgent } from "./use-unarchive-agent";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    serverId: "server-a",
    id: "agent-1",
    provider: "codex",
    status: "closed",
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
    archivedAt: new Date("2026-04-02T03:00:00.000Z"),
    ...overrides,
    activeTurn: overrides.activeTurn ?? null,
  };
}

describe("useUnarchiveAgent", () => {
  beforeEach(() => {
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  });

  it("clears archivedAt only for the matching agent in history payloads", () => {
    const archivedAt = new Date("2026-04-02T03:00:00.000Z");
    const payload = {
      pages: [
        {
          agents: [
            { id: "agent-1", serverId: "server-a", archivedAt },
            { id: "agent-1", serverId: "server-b", archivedAt },
            { id: "agent-2", serverId: "server-a", archivedAt },
          ],
        },
      ],
    };

    const next = clearAgentArchivedInHistoryPayload(payload, {
      serverId: "server-a",
      agentId: "agent-1",
    });

    expect(next.pages[0]?.agents).toEqual([
      { id: "agent-1", serverId: "server-a", archivedAt: null },
      { id: "agent-1", serverId: "server-b", archivedAt },
      { id: "agent-2", serverId: "server-a", archivedAt },
    ]);
  });

  it("uses client.unarchiveAgent when server advertises agentUnarchive and updates caches", async () => {
    const queryClient = new QueryClient();
    const serverId = "server-a";
    const archivedAt = new Date("2026-04-02T03:00:00.000Z");
    const unarchiveAgent = vi.fn(async () => {});
    const refreshAgent = vi.fn(async () => {});
    const session = useSessionStore.getState();
    session.initializeSession(serverId, {
      unarchiveAgent,
      refreshAgent,
    } as unknown as DaemonClient);
    session.updateSessionServerInfo(serverId, {
      serverId,
      hostname: "Host",
      version: "test",
      features: { agentUnarchive: true },
    });
    session.setAgents(serverId, new Map([["agent-1", makeAgent({ archivedAt })]]));
    session.setAgentDetails(serverId, new Map([["agent-1", makeAgent({ archivedAt })]]));

    queryClient.setQueryData([...agentHistoryQueryKey(serverId), ""], {
      pages: [{ agents: [{ id: "agent-1", serverId, archivedAt }] }],
    });
    queryClient.setQueryData([...agentHistoryQueryKey(serverId), "needle"], {
      pages: [{ agents: [{ id: "agent-1", serverId, archivedAt }] }],
    });
    queryClient.setQueryData([...allAgentHistoryQueryKey([serverId]), ""], {
      pages: [{ agents: [{ id: "agent-1", serverId, archivedAt }] }],
    });

    const hook = renderHook(useUnarchiveAgent, {
      wrapper: ({ children }) =>
        createElement(QueryClientProvider, { client: queryClient }, children),
    });
    try {
      await act(async () => {
        await hook.result.current.unarchiveAgent({
          serverId,
          agentId: "agent-1",
          workspaceId: "ws-1",
        });
      });

      expect(unarchiveAgent).toHaveBeenCalledWith("agent-1");
      expect(refreshAgent).not.toHaveBeenCalled();
      expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent-1")?.archivedAt).toBe(
        null,
      );
      expect(
        useSessionStore.getState().sessions[serverId]?.agentDetails.get("agent-1")?.archivedAt,
      ).toBe(null);
      expect(
        queryClient.getQueryData<{ pages: Array<{ agents: Array<{ archivedAt: Date | null }> }> }>([
          ...agentHistoryQueryKey(serverId),
          "",
        ])?.pages[0]?.agents[0]?.archivedAt,
      ).toBe(null);
      expect(
        queryClient.getQueryData<{ pages: Array<{ agents: Array<{ archivedAt: Date | null }> }> }>([
          ...agentHistoryQueryKey(serverId),
          "needle",
        ])?.pages[0]?.agents[0]?.archivedAt,
      ).toBe(null);
      expect(
        queryClient.getQueryData<{ pages: Array<{ agents: Array<{ archivedAt: Date | null }> }> }>([
          ...allAgentHistoryQueryKey([serverId]),
          "",
        ])?.pages[0]?.agents[0]?.archivedAt,
      ).toBe(null);
    } finally {
      hook.unmount();
      queryClient.clear();
    }
  });

  it("falls back to coalesced workspace recovery and refreshAgent on older daemons", async () => {
    const queryClient = new QueryClient();
    const serverId = "server-legacy";
    const restoreDeferred = Promise.withResolvers<void>();
    const inspectWorkspaceRecovery = vi.fn(async () => ({
      kind: "recoverable" as const,
      workspaceId: "ws-archived",
      workspaceName: "Archived Workspace",
      action: "unarchive" as const,
      branch: null,
    }));
    const restoreWorkspace = vi.fn(async () => {
      await restoreDeferred.promise;
    });
    const refreshAgent = vi.fn(async () => {});
    const unarchiveAgent = vi.fn(async () => {});

    const session = useSessionStore.getState();
    session.initializeSession(serverId, {
      unarchiveAgent,
      inspectWorkspaceRecovery,
      restoreWorkspace,
      refreshAgent,
    } as unknown as DaemonClient);
    session.updateSessionServerInfo(serverId, {
      serverId,
      hostname: "Host",
      version: "test",
      features: { workspaceRecovery: true },
    });

    const hook = renderHook(useUnarchiveAgent, {
      wrapper: ({ children }) =>
        createElement(QueryClientProvider, { client: queryClient }, children),
    });
    try {
      let settled: PromiseSettledResult<void>[] = [];
      await act(async () => {
        const pending = Promise.allSettled([
          hook.result.current.unarchiveAgent({
            serverId,
            agentId: "agent-1",
            workspaceId: "ws-archived",
          }),
          hook.result.current.unarchiveAgent({
            serverId,
            agentId: "agent-2",
            workspaceId: "ws-archived",
          }),
        ]);
        restoreDeferred.resolve();
        settled = await pending;
      });

      expect(settled.every((item) => item.status === "fulfilled")).toBe(true);
      expect(unarchiveAgent).not.toHaveBeenCalled();
      expect(inspectWorkspaceRecovery).toHaveBeenCalledTimes(1);
      expect(restoreWorkspace).toHaveBeenCalledTimes(1);
      expect(refreshAgent).toHaveBeenCalledWith("agent-1");
      expect(refreshAgent).toHaveBeenCalledWith("agent-2");
    } finally {
      hook.unmount();
      queryClient.clear();
    }
  });
});
