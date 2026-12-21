import { useCallback, useEffect, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ActionFileEntry } from "@omp-desktop/protocol/quick-actions";
import type { QuickActionListResult } from "@omp-desktop/protocol/messages";
import { useFetchQuery } from "@/data/query";
import { useExplorerDirectoryWatch } from "@/file-explorer/use-directory-watch";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

export const QUICK_ACTIONS_STALE_TIME_MS = 5_000;

export function quickActionsQueryKey(serverId: string, projectId: string) {
  return ["quick-actions", serverId, projectId] as const;
}

export function invalidateQuickActionsQuery(
  queryClient: ReturnType<typeof useQueryClient>,
  serverId: string,
  projectId: string,
): Promise<void> {
  return queryClient.invalidateQueries({
    queryKey: quickActionsQueryKey(serverId, projectId),
  });
}

export interface UseQuickActionsInput {
  serverId: string;
  projectId: string | null | undefined;
  projectRootPath?: string | null;
  /** Whether the surface showing quick actions is currently visible/open. */
  visible?: boolean;
  /** Pause directory watch refreshes while editing a draft. */
  editing?: boolean;
}

export interface UseQuickActionsResult {
  supported: boolean;
  files: ActionFileEntry[];
  watchPath: string;
  isLoading: boolean;
  isFetching: boolean;
  error: Error | null;
  refetch: () => Promise<unknown>;
}

const EMPTY_FILES: ActionFileEntry[] = [];

export function useQuickActions({
  serverId,
  projectId,
  projectRootPath,
  visible = false,
  editing = false,
}: UseQuickActionsInput): UseQuickActionsResult {
  const normalizedServerId = serverId.trim();
  const normalizedProjectId = projectId?.trim() ?? "";
  const supported = useHostFeature(normalizedServerId, "quickActions");
  const client = useHostRuntimeClient(normalizedServerId);
  const isConnected = useHostRuntimeIsConnected(normalizedServerId);
  const enabled =
    supported && Boolean(client) && normalizedProjectId.length > 0 && isConnected;

  const query = useFetchQuery<QuickActionListResult, Error>({
    queryKey: quickActionsQueryKey(normalizedServerId, normalizedProjectId),
    queryFn: async () => {
      if (!client || !normalizedProjectId) {
        return { files: [], watchPath: "." };
      }
      return client.listQuickActions({ projectId: normalizedProjectId });
    },
    enabled,
    dataShape: "list",
    staleTimeMs: QUICK_ACTIONS_STALE_TIME_MS,
    refetchOnMount: "always",
    retry: false,
  });

  const refetch = query.refetch;
  const prevConnectedRef = useRef(isConnected);
  useEffect(() => {
    const wasConnected = prevConnectedRef.current;
    prevConnectedRef.current = isConnected;
    if (!wasConnected && isConnected && enabled) {
      void refetch();
    }
  }, [enabled, isConnected, refetch]);

  // When becoming visible, refresh so hosts without fsDirectoryWatch always see latest files.
  const prevVisibleRef = useRef(visible);
  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = visible;
    if (!wasVisible && visible && enabled) {
      void refetch();
    }
  }, [enabled, refetch, visible]);

  const watchPath = query.data?.watchPath ?? ".";
  const watchPaths = useMemo(() => new Set<string>([watchPath]), [watchPath]);
  const handleDirectoryChanged = useCallback(async () => {
    if (!enabled) return;
    await refetch();
  }, [enabled, refetch]);

  const normalizedRoot = projectRootPath?.trim() ?? "";
  const watchStateKey = normalizedProjectId
    ? `${normalizedServerId}:quick-actions:${normalizedProjectId}`
    : null;

  useExplorerDirectoryWatch({
    serverId: normalizedServerId,
    workspaceStateKey: watchStateKey,
    cwd: normalizedRoot,
    active: enabled && visible && normalizedRoot.length > 0,
    editing,
    paths: watchPaths,
    listDirectory: handleDirectoryChanged,
  });

  return {
    supported,
    files: query.data?.files ?? EMPTY_FILES,
    watchPath,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error ?? null,
    refetch,
  };
}
