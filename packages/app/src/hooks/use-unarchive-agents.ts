import { useCallback } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { agentHistoryQueryKey, allAgentHistoryQueryRootKey } from "./agent-history-query-key";
import { createLegacyAgentUnarchiver } from "./legacy-agent-unarchive";
import type { AggregatedAgent } from "./use-aggregated-agents";
import type { AgentHistoryQueryData } from "./use-archive-agent";

type RestoredAgents = Map<string, Set<string>>;

function clearArchivedInHistory(
  payload: AgentHistoryQueryData | undefined,
  restored: RestoredAgents,
  scopedServerId?: string,
): AgentHistoryQueryData | undefined {
  if (!payload?.pages) {
    return payload;
  }

  let changed = false;
  const pages = payload.pages.map((page) => {
    if (!page.agents) {
      return page;
    }

    let pageChanged = false;
    const agents = page.agents.map((agent) => {
      const serverId = agent.serverId ?? scopedServerId;
      if (!agent.archivedAt || !agent.id || !serverId || !restored.get(serverId)?.has(agent.id)) {
        return agent;
      }
      pageChanged = true;
      changed = true;
      return {
        ...agent,
        archivedAt: null,
      };
    });

    return pageChanged ? { ...page, agents } : page;
  });

  return changed ? { ...payload, pages } : payload;
}

function clearArchivedInStore(prev: Map<string, Agent>, ids: Set<string>): Map<string, Agent> {
  let next = prev;
  for (const id of ids) {
    const agent = prev.get(id);
    if (!agent?.archivedAt) continue;
    if (next === prev) next = new Map(prev);
    next.set(id, { ...agent, archivedAt: null });
  }
  return next;
}

function applyRestoredAgents(queryClient: QueryClient, restored: RestoredAgents): void {
  if (!restored.size) return;

  const store = useSessionStore.getState();
  for (const [serverId, ids] of restored) {
    store.setAgents(serverId, (prev) => clearArchivedInStore(prev, ids));
    store.setAgentDetails(serverId, (prev) => clearArchivedInStore(prev, ids));
    const history = { queryKey: agentHistoryQueryKey(serverId) };
    queryClient.setQueriesData<AgentHistoryQueryData>(history, (data) =>
      clearArchivedInHistory(data, restored, serverId),
    );
    void queryClient.invalidateQueries({ queryKey: ["sidebarAgentsList", serverId] });
    void queryClient.invalidateQueries({ queryKey: ["allAgents", serverId] });
    void queryClient.invalidateQueries(history);
  }

  // Refetch the combined history only once, even when multiple hosts changed.
  const allHistory = { queryKey: allAgentHistoryQueryRootKey() };
  queryClient.setQueriesData<AgentHistoryQueryData>(allHistory, (data) =>
    clearArchivedInHistory(data, restored),
  );
  void queryClient.invalidateQueries(allHistory);
}

export function useUnarchiveAgents() {
  const queryClient = useQueryClient();

  return useCallback(
    async (agents: readonly AggregatedAgent[]): Promise<AggregatedAgent[]> => {
      const legacyByServer = new Map<string, (agentId: string) => Promise<void>>();
      const results = await Promise.allSettled(
        agents.map(async ({ serverId, id }) => {
          const session = useSessionStore.getState().sessions[serverId];
          const client = session?.client;
          if (!client) throw new Error("The host client is unavailable.");
          if (session.serverInfo?.features?.agentUnarchive) {
            return client.unarchiveAgent(id);
          }

          let restore = legacyByServer.get(serverId);
          if (!restore) {
            restore = createLegacyAgentUnarchiver(client, {
              supportsWorkspaceRecovery: session.serverInfo?.features?.workspaceRecovery === true,
              isWorkspaceActive: (workspaceId) =>
                useSessionStore.getState().sessions[serverId]?.workspaces.has(workspaceId) === true,
            });
            legacyByServer.set(serverId, restore);
          }
          return restore(id);
        }),
      );

      const restored: RestoredAgents = new Map();
      const failed: AggregatedAgent[] = [];
      agents.forEach((agent, index) => {
        if (results[index]?.status !== "fulfilled") {
          failed.push(agent);
          return;
        }
        let ids = restored.get(agent.serverId);
        if (!ids) {
          ids = new Set();
          restored.set(agent.serverId, ids);
        }
        ids.add(agent.id);
      });
      applyRestoredAgents(queryClient, restored);
      return failed;
    },
    [queryClient],
  );
}
