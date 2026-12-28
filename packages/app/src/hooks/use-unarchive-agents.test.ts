// @vitest-environment jsdom

import { createElement } from "react";
import { act, renderHook } from "@testing-library/react";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import { agentHistoryQueryKey, allAgentHistoryQueryKey } from "./agent-history-query-key";
import type { AgentHistoryQueryData } from "./use-archive-agent";
import { useUnarchiveAgents } from "./use-unarchive-agents";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));

function makeAgent(overrides: Partial<Agent> = {}): Agent & { serverLabel: string } {
  return {
    serverId: "server-a",
    serverLabel: "Host",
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

describe("useUnarchiveAgents", () => {
  beforeEach(() => {
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  });

  it("patches only successful rows and refetches each mounted history once per batch", async () => {
    const queryClient = new QueryClient();
    const store = useSessionStore.getState();
    const first = makeAgent();
    const second = makeAgent({ id: "agent-2" });
    const otherHost = makeAgent({ serverId: "server-b" });
    const failed = makeAgent({ serverId: "server-b", id: second.id });
    for (const [serverId, rows] of [
      [first.serverId, [first, second]],
      [otherHost.serverId, [otherHost, failed]],
    ] as const) {
      store.initializeSession(serverId, {
        unarchiveAgent: async (id: string) => {
          if (id === failed.id && serverId === failed.serverId)
            throw new Error("Missing directory");
        },
      } as DaemonClient);
      store.updateSessionServerInfo(serverId, {
        serverId,
        hostname: "Host",
        version: "test",
        features: { agentUnarchive: true },
      });
      store.setAgents(serverId, new Map(rows.map((row) => [row.id, row])));
      store.setAgentDetails(serverId, new Map(rows.map((row) => [row.id, row])));
    }

    const allKey = [...allAgentHistoryQueryKey([first.serverId, otherHost.serverId]), ""];
    const hostKey = [...agentHistoryQueryKey(first.serverId), ""];
    const searchKey = [...agentHistoryQueryKey(first.serverId), "needle"];
    const page = (agents: Agent[]) => ({ pages: [{ agents }] });
    const allRows = [first, second, otherHost, failed];
    queryClient.setQueryData(allKey, page(allRows));
    queryClient.setQueryData(hostKey, page([first, second]));
    queryClient.setQueryData(searchKey, page([second]));

    // Keep refetches in flight so that the cached rows must reflect the mutation itself.
    const pending = Promise.withResolvers<AgentHistoryQueryData>();
    const fetchAll = vi.fn(() => pending.promise);
    const fetchHost = vi.fn(() => pending.promise);
    const stopAll = new QueryObserver(queryClient, {
      queryKey: allKey,
      queryFn: fetchAll,
      staleTime: Infinity,
    }).subscribe(() => {});
    const stopHost = new QueryObserver(queryClient, {
      queryKey: hostKey,
      queryFn: fetchHost,
      staleTime: Infinity,
    }).subscribe(() => {});
    const hook = renderHook(useUnarchiveAgents, {
      wrapper: ({ children }) =>
        createElement(QueryClientProvider, { client: queryClient }, children),
    });
    try {
      await act(async () => {
        expect(await hook.result.current(allRows)).toEqual([failed]);
      });
      expect(fetchAll).toHaveBeenCalledTimes(1);
      expect(fetchHost).toHaveBeenCalledTimes(1);
      const restored = (agent: Agent) => ({ ...agent, archivedAt: null });
      expect(queryClient.getQueryData(allKey)).toEqual(
        page([restored(first), restored(second), restored(otherHost), failed]),
      );
      expect(queryClient.getQueryData(hostKey)).toEqual(page([restored(first), restored(second)]));
      expect(queryClient.getQueryData(searchKey)).toEqual(page([restored(second)]));
      for (const row of allRows) {
        const session = useSessionStore.getState().sessions[row.serverId];
        const expected = row === failed ? failed.archivedAt : null;
        expect(session.agents.get(row.id)?.archivedAt).toEqual(expected);
        expect(session.agentDetails.get(row.id)?.archivedAt).toEqual(expected);
      }
    } finally {
      stopAll();
      stopHost();
      pending.resolve(page([]));
      hook.unmount();
      queryClient.clear();
    }
  });
});
