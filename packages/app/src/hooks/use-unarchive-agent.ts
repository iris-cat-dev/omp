import { useCallback } from "react";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { agentHistoryQueryKey, allAgentHistoryQueryRootKey } from "./agent-history-query-key";
import type { AgentHistoryQueryData } from "./use-archive-agent";

export interface UnarchiveAgentInput {
  serverId: string;
  agentId: string;
  workspaceId?: string;
}

type UnarchiveAgentClient = Pick<
  DaemonClient,
  "unarchiveAgent" | "inspectWorkspaceRecovery" | "restoreWorkspace" | "refreshAgent"
>;

const pendingLegacyWorkspaceRestores = new Map<string, Promise<void>>();

export function clearAgentArchivedInHistoryPayload<T extends AgentHistoryQueryData | undefined>(
  payload: T,
  input: Pick<UnarchiveAgentInput, "serverId" | "agentId">,
): T {
  if (!payload || !Array.isArray(payload.pages) || !input.agentId) {
    return payload;
  }

  let changed = false;
  const pages = payload.pages.map((page) => {
    if (!Array.isArray(page.agents)) {
      return page;
    }

    let pageChanged = false;
    const agents = page.agents.map((agent) => {
      if (
        agent.id !== input.agentId ||
        (agent.serverId != null && agent.serverId !== input.serverId) ||
        agent.archivedAt == null
      ) {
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

  return changed ? ({ ...payload, pages } as T) : payload;
}

export function clearAgentArchivedInHistoryCache(
  queryClient: QueryClient,
  input: Pick<UnarchiveAgentInput, "serverId" | "agentId">,
): void {
  queryClient.setQueriesData<AgentHistoryQueryData | undefined>(
    { queryKey: agentHistoryQueryKey(input.serverId) },
    (current) => clearAgentArchivedInHistoryPayload(current, input),
  );
  queryClient.setQueriesData<AgentHistoryQueryData | undefined>(
    { queryKey: allAgentHistoryQueryRootKey() },
    (current) => clearAgentArchivedInHistoryPayload(current, input),
  );
}

function clearArchivedAtInAgentMap(prev: Map<string, Agent>, agentId: string): Map<string, Agent> {
  const existing = prev.get(agentId);
  if (!existing || !existing.archivedAt) {
    return prev;
  }
  const next = new Map(prev);
  next.set(agentId, {
    ...existing,
    archivedAt: null,
  });
  return next;
}

export function clearAgentArchivedInStore(
  input: Pick<UnarchiveAgentInput, "serverId" | "agentId">,
): void {
  const store = useSessionStore.getState();
  store.setAgents(input.serverId, (prev) => clearArchivedAtInAgentMap(prev, input.agentId));
  store.setAgentDetails(input.serverId, (prev) => clearArchivedAtInAgentMap(prev, input.agentId));
}

async function ensureLegacyWorkspaceRestored(input: {
  client: UnarchiveAgentClient;
  serverId: string;
  workspaceId: string;
}): Promise<void> {
  const key = `${input.serverId}:${input.workspaceId}`;
  const existing = pendingLegacyWorkspaceRestores.get(key);
  if (existing) {
    await existing;
    return;
  }

  const operation = (async () => {
    const recovery = await input.client.inspectWorkspaceRecovery(input.workspaceId);
    if (recovery.kind === "recoverable") {
      await input.client.restoreWorkspace(input.workspaceId);
      return;
    }
    if (recovery.reason !== "workspace_not_archived") {
      throw new Error(recovery.message);
    }
  })().finally(() => {
    if (pendingLegacyWorkspaceRestores.get(key) === operation) {
      pendingLegacyWorkspaceRestores.delete(key);
    }
  });

  pendingLegacyWorkspaceRestores.set(key, operation);
  await operation;
}

export async function unarchiveAgentWithFallback(
  client: UnarchiveAgentClient,
  input: UnarchiveAgentInput & {
    supportsAgentUnarchive: boolean;
    supportsWorkspaceRecovery: boolean;
    isWorkspaceActive: boolean;
  },
): Promise<void> {
  if (input.supportsAgentUnarchive) {
    await client.unarchiveAgent(input.agentId);
    return;
  }

  if (input.workspaceId && input.supportsWorkspaceRecovery && !input.isWorkspaceActive) {
    await ensureLegacyWorkspaceRestored({
      client,
      serverId: input.serverId,
      workspaceId: input.workspaceId,
    });
  }

  await client.refreshAgent(input.agentId);
}

export function useUnarchiveAgent() {
  const queryClient = useQueryClient();
  const { t } = useTranslation();

  const unarchiveMutation = useMutation({
    mutationFn: async (input: UnarchiveAgentInput): Promise<UnarchiveAgentInput> => {
      const session = useSessionStore.getState().sessions[input.serverId];
      const client = session?.client ?? null;
      if (!client) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      await unarchiveAgentWithFallback(client, {
        ...input,
        supportsAgentUnarchive: session.serverInfo?.features?.agentUnarchive === true,
        supportsWorkspaceRecovery: session.serverInfo?.features?.workspaceRecovery === true,
        isWorkspaceActive: Boolean(input.workspaceId && session.workspaces.has(input.workspaceId)),
      });
      return input;
    },
    onSuccess: (input) => {
      clearAgentArchivedInStore(input);
      clearAgentArchivedInHistoryCache(queryClient, input);
      void queryClient.invalidateQueries({
        queryKey: ["sidebarAgentsList", input.serverId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["allAgents", input.serverId],
      });
      void queryClient.invalidateQueries({
        queryKey: agentHistoryQueryKey(input.serverId),
      });
      void queryClient.invalidateQueries({
        queryKey: allAgentHistoryQueryRootKey(),
      });
    },
  });

  const unarchiveMutateAsync = unarchiveMutation.mutateAsync;

  const unarchiveAgent = useCallback(
    async (input: UnarchiveAgentInput): Promise<void> => {
      await unarchiveMutateAsync(input);
    },
    [unarchiveMutateAsync],
  );

  return {
    unarchiveAgent,
  };
}
