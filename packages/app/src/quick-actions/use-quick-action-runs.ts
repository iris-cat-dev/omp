import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  isActiveRunState,
  type ActionEvent,
  type ActionRun,
  type RunSummary,
} from "@omp-desktop/protocol/quick-actions";
import { useReplicaQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import {
  EMPTY_QUICK_ACTION_RUNS_CACHE,
  mergeEventsBySeq,
  mergeRunPageIntoCache,
  quickActionRunsQueryKey,
  upsertQuickActionRunSummaryInQueryClient,
  type QuickActionRunsCache,
} from "@/quick-actions/quick-action-runs-cache";

export interface UseQuickActionRunsResult {
  supported: boolean;
  active: RunSummary[];
  history: RunSummary[];
  nextBefore: string | null;
  errors: string[];
  isLoading: boolean;
  isLoadingMore: boolean;
  error: Error | null;
  loadMore: () => Promise<void>;
  refetch: () => Promise<unknown>;
  upsertSummary: (summary: RunSummary) => void;
}

export function useQuickActionRuns(
  serverId: string,
  workspaceId: string | null | undefined,
): UseQuickActionRunsResult {
  const normalizedServerId = serverId.trim();
  const normalizedWorkspaceId = workspaceId?.trim() ?? "";
  const supported = useHostFeature(normalizedServerId, "quickActions");
  const client = useHostRuntimeClient(normalizedServerId);
  const isConnected = useHostRuntimeIsConnected(normalizedServerId);
  const queryClient = useQueryClient();
  const enabled =
    supported && Boolean(client) && normalizedWorkspaceId.length > 0 && isConnected;
  const queryKey = quickActionRunsQueryKey(normalizedServerId, normalizedWorkspaceId);
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  const query = useReplicaQuery<QuickActionRunsCache, Error>({
    queryKey,
    pushEvent: "quick_action.run.update",
    enabled,
    queryFn: async () => {
      if (!client || !normalizedWorkspaceId) {
        return EMPTY_QUICK_ACTION_RUNS_CACHE;
      }
      const page = await client.listQuickActionRuns({ workspaceId: normalizedWorkspaceId });
      const prev = queryClient.getQueryData<QuickActionRunsCache>(queryKey);
      return mergeRunPageIntoCache(prev, page, "initial");
    },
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

  const loadMore = useCallback(async () => {
    const current = queryClient.getQueryData<QuickActionRunsCache>(queryKey);
    const before = current?.nextBefore;
    if (!client || !normalizedWorkspaceId || !before || isLoadingMore) {
      return;
    }
    setIsLoadingMore(true);
    try {
      const page = await client.listQuickActionRuns({
        workspaceId: normalizedWorkspaceId,
        before,
      });
      queryClient.setQueryData<QuickActionRunsCache>(queryKey, (prev) =>
        mergeRunPageIntoCache(prev, page, "append"),
      );
    } finally {
      setIsLoadingMore(false);
    }
  }, [client, isLoadingMore, normalizedWorkspaceId, queryClient, queryKey]);

  const upsertSummary = useCallback(
    (summary: RunSummary) => {
      upsertQuickActionRunSummaryInQueryClient(queryClient, normalizedServerId, summary);
    },
    [normalizedServerId, queryClient],
  );

  const data = query.data ?? EMPTY_QUICK_ACTION_RUNS_CACHE;

  return {
    supported,
    active: data.active,
    history: data.history,
    nextBefore: data.nextBefore,
    errors: data.errors,
    isLoading: query.isLoading,
    isLoadingMore,
    error: query.error ?? null,
    loadMore,
    refetch,
    upsertSummary,
  };
}

export interface UseQuickActionRunDetailInput {
  serverId: string;
  workspaceId: string;
  runId: string | null;
  /** Whether the detail panel is currently visible/active. */
  active: boolean;
  /** Monotonic version from live RunSummary updates to trigger incremental pulls. */
  summaryVersion: number | null;
}

export interface UseQuickActionRunDetailResult {
  run: ActionRun | null;
  events: ActionEvent[];
  isLoading: boolean;
  error: string | null;
  refresh: () => void;
}

export function useQuickActionRunDetail({
  serverId,
  workspaceId,
  runId,
  active,
  summaryVersion,
}: UseQuickActionRunDetailInput): UseQuickActionRunDetailResult {
  const normalizedServerId = serverId.trim();
  const supported = useHostFeature(normalizedServerId, "quickActions");
  const client = useHostRuntimeClient(normalizedServerId);
  const isConnected = useHostRuntimeIsConnected(normalizedServerId);

  const [run, setRun] = useState<ActionRun | null>(null);
  const [events, setEvents] = useState<ActionEvent[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectionTokenRef = useRef(0);
  const inFlightRef = useRef(false);
  const pendingRefetchRef = useRef(false);
  const lastSeqRef = useRef<number | undefined>(undefined);
  const activeRunIdRef = useRef<string | null>(null);

  const runInspect = useCallback(async () => {
    if (!supported || !client || !isConnected || !active || !workspaceId || !runId) {
      return;
    }
    if (inFlightRef.current) {
      pendingRefetchRef.current = true;
      return;
    }

    const token = selectionTokenRef.current;
    inFlightRef.current = true;
    if (lastSeqRef.current === undefined) {
      setIsLoading(true);
    }

    try {
      let keepFetching = true;
      while (keepFetching) {
        keepFetching = false;
        const detail = await client.inspectQuickActionRun({
          workspaceId,
          runId,
          ...(lastSeqRef.current !== undefined ? { afterSeq: lastSeqRef.current } : {}),
        });
        // Ignore stale response if user switched runs or unmounted.
        if (token !== selectionTokenRef.current) {
          return;
        }
        setRun((prev) => {
          if (!prev) return detail.run;
          const prevActive = isActiveRunState(prev.state);
          const nextActive = isActiveRunState(detail.run.state);
          if (prevActive && !nextActive) return detail.run;
          if (!prevActive && nextActive) return prev;
          return detail.run.version >= prev.version ? detail.run : prev;
        });
        setEvents((prev) => mergeEventsBySeq(prev, detail.events, detail.reset));
        lastSeqRef.current = detail.lastSeq;
        setError(null);
        setIsLoading(false);

        if (detail.hasMore && active) {
          keepFetching = true;
        }
      }
    } catch (err) {
      if (token !== selectionTokenRef.current) {
        return;
      }
      setIsLoading(false);
      setError(err instanceof Error ? err.message : "Failed to inspect quick action run.");
    } finally {
      if (token === selectionTokenRef.current) {
        inFlightRef.current = false;
        if (pendingRefetchRef.current) {
          pendingRefetchRef.current = false;
          void runInspect();
        }
      }
    }
  }, [active, client, isConnected, runId, supported, workspaceId]);

  // Reset state cleanly ONLY when run identity changes; preserve last snapshot on disconnect.
  useEffect(() => {
    selectionTokenRef.current += 1;
    inFlightRef.current = false;
    pendingRefetchRef.current = false;
    lastSeqRef.current = undefined;
    activeRunIdRef.current = runId;
    setRun(null);
    setEvents([]);
    setError(null);
    setIsLoading(Boolean(runId));
  }, [runId, serverId, workspaceId]);

  // Trigger initial/resumed inspect whenever panel is active and connected.
  useEffect(() => {
    if (runId && active && supported && isConnected) {
      void runInspect();
    }
  }, [active, isConnected, runId, runInspect, supported]);

  // Trigger incremental inspect when a newer summary version arrives for the selected run.
  const prevVersionRef = useRef<number | null>(null);
  useEffect(() => {
    if (!runId || !active || !supported || !isConnected) return;
    if (summaryVersion === null) return;
    if (prevVersionRef.current !== summaryVersion) {
      prevVersionRef.current = summaryVersion;
      if (activeRunIdRef.current === runId) {
        void runInspect();
      }
    }
  }, [active, isConnected, runId, runInspect, summaryVersion, supported]);

  // On reconnect, keep last state while disconnected and pull missing events upon reconnect.
  const prevConnectedRef = useRef(isConnected);
  useEffect(() => {
    const wasConnected = prevConnectedRef.current;
    prevConnectedRef.current = isConnected;
    if (!wasConnected && isConnected && runId && active && supported) {
      void runInspect();
    }
  }, [active, isConnected, runId, runInspect, supported]);

  const refresh = useCallback(() => {
    void runInspect();
  }, [runInspect]);

  return {
    run,
    events,
    isLoading,
    error,
    refresh,
  };
}
