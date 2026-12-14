import { useCallback, useMemo } from "react";
import { useFetchQuery } from "@/data/query";
import { i18n } from "@/i18n/i18next";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore, type SessionState } from "@/stores/session-store";
import { toErrorMessage } from "@/utils/error-messages";
import {
  resolveWorkspaceRecoveryModel,
  type WorkspaceRecoveryController,
  type WorkspaceRecoveryAttempt,
} from "./model";

export type { WorkspaceRecoveryController, WorkspaceRecoveryModel } from "./model";

const MIN_RECOVERY_LOADING_MS = 350;
const RECOVERY_DIRECTORY_TIMEOUT_MS = 30_000;

function waitForAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

async function waitForRecoveryLoadingPresentation(): Promise<void> {
  // The first callback runs before paint. Waiting for the following frame gives
  // React a paint opportunity before a fast daemon response adds the workspace.
  await waitForAnimationFrame();
  await waitForAnimationFrame();
}

function waitForMinimumRecoveryLoadingTime(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, MIN_RECOVERY_LOADING_MS));
}

function isWorkspaceAgentRecoveryPending(session: SessionState | undefined, agentId: string) {
  if (!session) return false;
  const workspaceId = (session.agents.get(agentId) ?? session.agentDetails.get(agentId))
    ?.workspaceId;
  const attempt = workspaceId ? session.workspaceRecoveryAttempts.get(workspaceId) : undefined;
  return attempt?.agentId === agentId && attempt.error === null;
}

export function useWorkspaceAgentRecoveryPending(serverId: string, agentId: string) {
  const pending = useSessionStore((state) =>
    isWorkspaceAgentRecoveryPending(state.sessions[serverId], agentId),
  );
  const isStillPending = useCallback(
    () => isWorkspaceAgentRecoveryPending(useSessionStore.getState().sessions[serverId], agentId),
    [serverId, agentId],
  );
  return { pending, isStillPending };
}

function waitForRestoredAgent(
  serverId: string,
  workspaceId: string,
  agentId: string,
): Promise<void> {
  const isReady = (session: SessionState | undefined) => {
    if (!session?.workspaces.has(workspaceId)) return false;
    const agent = session.agents.get(agentId) ?? session.agentDetails.get(agentId);
    return agent !== undefined && !agent.archivedAt;
  };
  if (isReady(useSessionStore.getState().sessions[serverId])) return Promise.resolve();
  // The RPC acknowledges the refresh; the directory snapshot drives the composer.
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const timeout = setTimeout(() => {
    unsubscribe();
    reject(new Error(i18n.t("workspace.route.recovery.agentSyncTimeout")));
  }, RECOVERY_DIRECTORY_TIMEOUT_MS);
  const unsubscribe = useSessionStore.subscribe(
    (state) => isReady(state.sessions[serverId]),
    (ready) => {
      if (!ready) return;
      unsubscribe();
      clearTimeout(timeout);
      resolve();
    },
  );
  return promise;
}

export function useWorkspaceRecovery(input: {
  serverId: string;
  workspaceId: string;
  agentId?: string | null;
  enabled: boolean;
}): WorkspaceRecoveryController {
  const client = useHostRuntimeClient(input.serverId);
  const isConnected = useHostRuntimeIsConnected(input.serverId);
  const serverInfo = useSessionStore((store) => store.sessions[input.serverId]?.serverInfo ?? null);
  const supportsRecovery = serverInfo?.features?.workspaceRecovery === true;

  const inspection = useFetchQuery({
    queryKey: ["workspaceRecovery", input.serverId, input.workspaceId],
    dataShape: "value",
    staleTimeMs: 5_000,
    enabled: Boolean(input.enabled && client && isConnected && supportsRecovery),
    queryFn: async () => {
      if (!client) {
        throw new Error("The host client is unavailable.");
      }
      return client.inspectWorkspaceRecovery(input.workspaceId);
    },
    retry: false,
  });

  // Keep the selected agent and the current step even when consuming `open`
  // remounts the workspace screen or stops the inspection query.
  const attempt = useSessionStore(
    (store) =>
      store.sessions[input.serverId]?.workspaceRecoveryAttempts.get(input.workspaceId) ?? null,
  );

  const state = useMemo(
    () =>
      resolveWorkspaceRecoveryModel({
        enabled: input.enabled,
        connected: isConnected,
        hasClient: client !== null,
        hasServerInfo: serverInfo !== null,
        supportsRecovery,
        inspection: {
          pending: inspection.isPending,
          error: inspection.isError ? toErrorMessage(inspection.error) : null,
          data: inspection.data,
        },
        attempt,
      }),
    [
      attempt,
      client,
      input.enabled,
      inspection.data,
      inspection.error,
      inspection.isError,
      inspection.isPending,
      isConnected,
      serverInfo,
      supportsRecovery,
    ],
  );

  const restore = async () => {
    if (!client || !isConnected) return;
    const store = useSessionStore.getState();
    const session = store.sessions[input.serverId];
    if (!session) return;
    const current = session.workspaceRecoveryAttempts.get(input.workspaceId);
    if (current?.error === null) return;

    let next: WorkspaceRecoveryAttempt;
    if (current?.stage === "agent") {
      next = { ...current, error: null };
    } else {
      if (!input.enabled || state.kind !== "recoverable") return;
      if (session.workspaces.has(input.workspaceId)) return;
      next = {
        stage: "workspace",
        recovery: state.recovery,
        agentId: input.agentId ?? null,
        error: null,
      };
    }

    const write = (value: WorkspaceRecoveryAttempt | null) =>
      store.setWorkspaceRecoveryAttempt(input.serverId, input.workspaceId, value);
    write(next);
    try {
      if (next.stage === "workspace") {
        await waitForRecoveryLoadingPresentation();
        await waitForMinimumRecoveryLoadingTime();
        await client.restoreWorkspace(input.workspaceId);
        if (next.agentId !== null) {
          next = { stage: "agent", agentId: next.agentId, error: null };
          write(next);
        }
      }
      if (next.stage === "agent") {
        await client.refreshAgent(next.agentId);
        await waitForRestoredAgent(input.serverId, input.workspaceId, next.agentId);
      }
      write(null);
    } catch (error) {
      write({ ...next, error: toErrorMessage(error) });
    }
  };
  const retryInspection = useCallback(() => {
    void inspection.refetch();
  }, [inspection]);

  return { state, restore, retryInspection };
}
