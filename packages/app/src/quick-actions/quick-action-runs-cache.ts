import type { QueryClient } from "@tanstack/react-query";
import {
  isActiveRunState,
  type ActionEvent,
  type RunPage,
  type RunSummary,
} from "@omp-desktop/protocol/quick-actions";

export interface QuickActionRunsCache {
  active: RunSummary[];
  history: RunSummary[];
  nextBefore: string | null;
  errors: string[];
  versionByRunId: Record<string, number>;
}

export const EMPTY_QUICK_ACTION_RUNS_CACHE: QuickActionRunsCache = {
  active: [],
  history: [],
  nextBefore: null,
  errors: [],
  versionByRunId: {},
};

export function quickActionRunsQueryKey(serverId: string, workspaceId: string) {
  return ["quick-action-runs", serverId, workspaceId] as const;
}

function compareRunsDesc(a: RunSummary, b: RunSummary): number {
  if (a.startedAt !== b.startedAt) {
    return a.startedAt < b.startedAt ? 1 : -1;
  }
  if (a.runId !== b.runId) {
    return a.runId < b.runId ? 1 : -1;
  }
  return 0;
}

function buildCacheFromMap(
  byRunId: Map<string, RunSummary>,
  nextBefore: string | null,
  errors: string[],
): QuickActionRunsCache {
  const active: RunSummary[] = [];
  const history: RunSummary[] = [];
  const versionByRunId: Record<string, number> = {};

  for (const run of byRunId.values()) {
    versionByRunId[run.runId] = run.version;
    if (isActiveRunState(run.state)) {
      active.push(run);
    } else {
      history.push(run);
    }
  }

  active.sort(compareRunsDesc);
  history.sort(compareRunsDesc);

  return {
    active,
    history,
    nextBefore,
    errors,
    versionByRunId,
  };
}

function indexCacheRuns(cache: QuickActionRunsCache | undefined): Map<string, RunSummary> {
  const map = new Map<string, RunSummary>();
  if (!cache) return map;
  for (const run of cache.active) {
    map.set(run.runId, run);
  }
  for (const run of cache.history) {
    map.set(run.runId, run);
  }
  return map;
}

function shouldAcceptIncomingRun(
  existing: RunSummary | null,
  incoming: RunSummary,
  options?: { allowEqualVersion?: boolean },
): boolean {
  if (!existing) return true;
  const existingActive = isActiveRunState(existing.state);
  const incomingActive = isActiveRunState(incoming.state);

  // Terminal states (including post-restart "interrupted") are strictly one-way and always
  // supersede cached active states even if the recovered run.json had a lower version.
  if (existingActive && !incomingActive) {
    return true;
  }
  if (!existingActive && incomingActive) {
    return false;
  }

  return options?.allowEqualVersion
    ? incoming.version >= existing.version
    : incoming.version > existing.version;
}

export function mergeRunSummaryIntoCache(
  previous: QuickActionRunsCache | undefined,
  summary: RunSummary,
): { cache: QuickActionRunsCache; accepted: boolean; previousSummary: RunSummary | null } {
  const byRunId = indexCacheRuns(previous);
  const existing = byRunId.get(summary.runId) ?? null;

  if (!shouldAcceptIncomingRun(existing, summary, { allowEqualVersion: false })) {
    return {
      cache: previous ?? EMPTY_QUICK_ACTION_RUNS_CACHE,
      accepted: false,
      previousSummary: existing,
    };
  }

  byRunId.set(summary.runId, summary);
  const next = buildCacheFromMap(
    byRunId,
    previous?.nextBefore ?? null,
    previous?.errors ?? [],
  );
  return {
    cache: next,
    accepted: true,
    previousSummary: existing,
  };
}

export function mergeRunPageIntoCache(
  previous: QuickActionRunsCache | undefined,
  page: RunPage,
  mode: "initial" | "append",
): QuickActionRunsCache {
  const byRunId = mode === "append" ? indexCacheRuns(previous) : new Map<string, RunSummary>();

  // On initial load/reconnect, preserve any run already cached with a strictly higher version
  // within the same lifecycle class (e.g. an interleaved push event while the snapshot RPC was
  // in flight), while always allowing terminal states (such as post-restart "interrupted") to
  // supersede stale active cache entries.
  if (mode === "initial" && previous) {
    for (const run of [...previous.active, ...previous.history]) {
      const incoming = page.runs.find((candidate) => candidate.runId === run.runId);
      if (incoming && !shouldAcceptIncomingRun(run, incoming, { allowEqualVersion: true })) {
        byRunId.set(run.runId, run);
      }
    }
  }

  for (const run of page.runs) {
    const existing = byRunId.get(run.runId) ?? null;
    if (shouldAcceptIncomingRun(existing, run, { allowEqualVersion: true })) {
      byRunId.set(run.runId, run);
    }
  }

  const nextBefore =
    mode === "append" ? page.nextBefore : page.nextBefore;
  const errors =
    mode === "append"
      ? Array.from(new Set([...(previous?.errors ?? []), ...page.errors]))
      : page.errors;

  return buildCacheFromMap(byRunId, nextBefore, errors);
}

export function upsertQuickActionRunSummaryInQueryClient(
  queryClient: QueryClient,
  serverId: string,
  summary: RunSummary,
): { accepted: boolean; previousSummary: RunSummary | null } {
  const key = quickActionRunsQueryKey(serverId, summary.workspaceId);
  const previous = queryClient.getQueryData<QuickActionRunsCache>(key);
  const result = mergeRunSummaryIntoCache(previous, summary);
  if (result.accepted) {
    queryClient.setQueryData<QuickActionRunsCache>(key, result.cache);
  }
  return {
    accepted: result.accepted,
    previousSummary: result.previousSummary,
  };
}

const MAX_CLIENT_RETAINED_EVENT_BYTES = 1024 * 1024; // 1 MiB, matching server retention cap

function estimateEventBytes(event: ActionEvent): number {
  return JSON.stringify(event).length + 1;
}

export function mergeEventsBySeq(
  existing: ActionEvent[],
  incoming: ActionEvent[],
  reset: boolean,
): ActionEvent[] {
  let merged: ActionEvent[];
  if (reset) {
    merged = [...incoming].sort((a, b) => a.seq - b.seq);
  } else {
    if (incoming.length === 0) return existing;
    const map = new Map<number, ActionEvent>();
    for (const event of existing) {
      map.set(event.seq, event);
    }
    for (const event of incoming) {
      map.set(event.seq, event);
    }
    merged = Array.from(map.values()).sort((a, b) => a.seq - b.seq);
  }

  // Bound retained client events to 1 MiB so long-running streaming logs cannot grow unbounded
  // even when incremental cursors never trigger a server-side reset.
  let totalBytes = 0;
  let startIndex = merged.length;
  for (let i = merged.length - 1; i >= 0; i -= 1) {
    const size = estimateEventBytes(merged[i]!);
    if (startIndex < merged.length && totalBytes + size > MAX_CLIENT_RETAINED_EVENT_BYTES) {
      break;
    }
    totalBytes += size;
    startIndex = i;
  }

  return startIndex > 0 ? merged.slice(startIndex) : merged;
}
