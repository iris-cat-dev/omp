import {
  planTimelineCatchUpAfter,
  planTimelineResumeFetch,
  type ProjectedTimelineForwardFetchPlan,
} from "./timeline-sync-plan";

interface TimelinePageResult {
  hasNewer: boolean;
  hasMoreRevisions?: boolean;
  revisedEntries?: unknown[];
  endCursor: { epoch: string; seq: number; contentVersion?: number } | null;
}

interface ViewedTimelineSyncPorts {
  initialDeliveryMode: TimelineDeliveryMode;
  setSubscription(agentIds: string[]): Promise<void>;
  readCursor(agentId: string): { epoch: string; endSeq: number; contentVersion?: number } | undefined;
  fetchPage(
    agentId: string,
    request: ProjectedTimelineForwardFetchPlan,
  ): Promise<TimelinePageResult>;
  fetchLatestTail(agentId: string): Promise<TimelinePageResult>;
  reportError(error: unknown): void;
  schedule(task: () => void, delayMs: number): () => void;
}

export type TimelineDeliveryMode = "legacy" | "selective";
export type ViewedTimelineStatus = "ready" | "pending" | "error" | "retrying";

export interface ViewedTimelineUiBridge {
  replaceVisibleAgentIds(sourceId: string, agentIds: string[]): void;
  subscribe(listener: () => void): () => void;
  getAgentTimelineStatus(agentId: string): ViewedTimelineStatus;
  retryVisibleAgentTimeline(agentId: string): void;
}

interface TimelineGapCursor {
  epoch: string;
  endSeq: number;
  contentVersion?: number;
  // Highest live sequence observed beyond the contiguous cursor. Never sent to the server.
  throughSeq?: number;
}

export interface ViewedTimelineSync extends ViewedTimelineUiBridge {
  setActive(active: boolean): void;
  setConnected(connected: boolean): void;
  setDeliveryMode(mode: TimelineDeliveryMode): void;
  recoverGap(agentId: string, cursor: TimelineGapCursor): void;
  dispose(): void;
}

const RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;
const VIEWED_TIMELINE_HOT_AGENT_LIMIT = 5;

type CatchUpStatus = "running" | "complete" | "error";

interface CatchUpState {
  status: CatchUpStatus;
  request: ProjectedTimelineForwardFetchPlan;
  fallbackToLatestTailOnOverflow: boolean;
  cancelRetry?: () => void;
  retryDelayMs?: number;
}

const getNextRetryDelayMs = (previousDelayMs: number | undefined): number => {
  if (previousDelayMs == null) {
    return RETRY_DELAY_MS;
  }
  return Math.min(previousDelayMs * 2, MAX_RETRY_DELAY_MS);
};

function normalizeAgentIds(agentIds: string[]): string[] {
  return [...new Set(agentIds)].filter(Boolean).sort();
}

function sameAgentIds(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((agentId, index) => agentId === right[index]);
}

export function createViewedTimelineSync(ports: ViewedTimelineSyncPorts): ViewedTimelineSync {
  const sources = new Map<string, string[]>();
  const catchUps = new Map<string, CatchUpState>();
  // Keep live gaps until a page covers their high-water mark, even across retries.
  // Requests without a target (e.g. bootstrap) are consumed when their fetch starts.
  const pendingGaps = new Map<string, TimelineGapCursor>();
  const visibilityCatchUpPending = new Set<string>();
  const visibilityCatchUpErrors = new Set<string>();
  // User-initiated retries only. Background retries stay silent; a retry the user asked for
  // owes them a pending state until it settles.
  const manualRetries = new Set<string>();
  const listeners = new Set<() => void>();
  let active = true;
  let connected = false;
  let deliveryMode = ports.initialDeliveryMode;
  let disposed = false;
  let desired: string[] = [];
  let acknowledged: string[] = [];
  let membershipGeneration = 0;
  let reconciling = false;
  let reconcileRequested = false;
  let membershipNeedsRetry = false;
  let membershipRetryDelayMs: number | undefined;
  let cancelMembershipRetry: (() => void) | null = null;
  let recentlyViewedAgentIds: string[] = [];

  const visibleAgentIds = () => normalizeAgentIds([...sources.values()].flat());

  const selectHotAgentIds = (visible: string[]) => {
    const visibleSet = new Set(visible);
    recentlyViewedAgentIds = [
      ...visible,
      ...recentlyViewedAgentIds.filter((agentId) => !visibleSet.has(agentId)),
    ];
    const hiddenBudget = Math.max(0, VIEWED_TIMELINE_HOT_AGENT_LIMIT - visible.length);
    const desiredAgentIds = normalizeAgentIds([
      ...visible,
      ...recentlyViewedAgentIds
        .filter((agentId) => !visibleSet.has(agentId))
        .slice(0, hiddenBudget),
    ]);
    const desiredSet = new Set(desiredAgentIds);
    recentlyViewedAgentIds = recentlyViewedAgentIds.filter((agentId) => desiredSet.has(agentId));
    return desiredAgentIds;
  };

  const isAcknowledged = (agentId: string) => acknowledged.includes(agentId);
  const isDesired = (agentId: string) => desired.includes(agentId);
  const ownsCatchUp = (agentId: string, catchUp: CatchUpState) =>
    !disposed &&
    connected &&
    isDesired(agentId) &&
    isAcknowledged(agentId) &&
    catchUps.get(agentId) === catchUp;

  const notifyListeners = () => {
    for (const listener of listeners) listener();
  };

  const setVisibilityCatchUpReady = (agentId: string) => {
    const wasPending = visibilityCatchUpPending.delete(agentId);
    const hadError = visibilityCatchUpErrors.delete(agentId);
    const wasRetrying = manualRetries.delete(agentId);
    if (wasPending || hadError || wasRetrying) notifyListeners();
  };

  const setVisibilityCatchUpError = (agentIds: string[]) => {
    let changed = false;
    for (const agentId of agentIds) {
      if (manualRetries.delete(agentId)) changed = true;
      visibilityCatchUpPending.delete(agentId);
      if (visibilityCatchUpErrors.has(agentId)) continue;
      visibilityCatchUpErrors.add(agentId);
      changed = true;
    }
    if (changed) notifyListeners();
  };

  const cancelCatchUp = (agentId: string) => {
    catchUps.get(agentId)?.cancelRetry?.();
    catchUps.delete(agentId);
    pendingGaps.delete(agentId);
  };

  const planNextPage = (
    agentId: string,
    request: ProjectedTimelineForwardFetchPlan,
    page: TimelinePageResult,
  ) => {
    const { endCursor } = page;
    const from = request.direction === "after" ? request.cursor : undefined;
    let gap = pendingGaps.get(agentId);
    if (
      gap?.throughSeq !== undefined &&
      endCursor &&
      (endCursor.epoch === gap.epoch
        ? endCursor.seq >= gap.throughSeq
        : from?.epoch === gap.epoch)
    ) {
      // A page covered the live rows or an authoritative reset replaced their epoch.
      pendingGaps.delete(agentId);
      gap = undefined;
    }
    if (page.hasNewer) {
      if (!endCursor) {
        throw new Error(`Timeline page for ${agentId} hasNewer without an end cursor`);
      }
      if (
        from?.epoch === endCursor.epoch &&
        endCursor.seq <= from.seq &&
        (endCursor.contentVersion ?? 0) <= (from.contentVersion ?? 0)
      ) {
        throw new Error(`Timeline page for ${agentId} did not advance its cursor`);
      }
      return planTimelineCatchUpAfter(endCursor);
    }
    if (!gap) return;
    if (gap.throughSeq === undefined) {
      pendingGaps.delete(agentId);
      return planTimelineResumeFetch(gap);
    }

    // The live stream can fill a hole before the older page snapshot arrives.
    const retained = ports.readCursor(agentId);
    let next = gap;
    if (endCursor?.epoch === gap.epoch && endCursor.seq > next.endSeq) {
      next = { epoch: gap.epoch, endSeq: endCursor.seq, contentVersion: endCursor.contentVersion };
    }
    if (retained?.epoch === gap.epoch && retained.endSeq > next.endSeq) next = retained;
    if (next.endSeq >= gap.throughSeq) {
      pendingGaps.delete(agentId);
      return;
    }
    if (from?.epoch === gap.epoch && next.endSeq <= from.seq) {
      throw new Error(`Timeline for ${agentId} did not advance toward live seq ${gap.throughSeq}`);
    }
    return planTimelineResumeFetch(next);
  };

  const fetchUntilCurrent = async (agentId: string, catchUp: CatchUpState): Promise<void> => {
    try {
      while (ownsCatchUp(agentId, catchUp)) {
        const { request } = catchUp;
        let page = await ports.fetchPage(agentId, request);
        if (!ownsCatchUp(agentId, catchUp)) return;
        if (
          page.hasNewer &&
          page.endCursor &&
          catchUp.fallbackToLatestTailOnOverflow &&
          !pendingGaps.has(agentId) &&
          !page.hasMoreRevisions &&
          !page.revisedEntries?.length
        ) {
          page = await ports.fetchLatestTail(agentId);
          if (!ownsCatchUp(agentId, catchUp)) return;
        }
        const next = planNextPage(agentId, request, page);
        if (!next) {
          catchUp.status = "complete";
          setVisibilityCatchUpReady(agentId);
          return;
        }
        catchUp.request = next;
        catchUp.fallbackToLatestTailOnOverflow = false;
      }
    } catch (error) {
      if (!ownsCatchUp(agentId, catchUp)) return;
      catchUp.status = "error";
      catchUp.retryDelayMs = getNextRetryDelayMs(catchUp.retryDelayMs);
      catchUp.cancelRetry = ports.schedule(() => {
        if (ownsCatchUp(agentId, catchUp)) startCatchUp(agentId, catchUp);
      }, catchUp.retryDelayMs);
      setVisibilityCatchUpError([agentId]);
      ports.reportError(error);
    }
  };

  const startCatchUp = (agentId: string, retry?: CatchUpState) => {
    if (!connected || !isDesired(agentId) || !isAcknowledged(agentId)) return;
    const gap = pendingGaps.get(agentId);
    const request = retry?.request ?? planTimelineResumeFetch(gap ?? ports.readCursor(agentId));
    const catchUp: CatchUpState = {
      status: "running",
      request,
      fallbackToLatestTailOnOverflow:
        retry?.fallbackToLatestTailOnOverflow ?? (!gap && request.direction === "after"),
      retryDelayMs: retry?.retryDelayMs,
    };
    catchUps.get(agentId)?.cancelRetry?.();
    catchUps.set(agentId, catchUp);
    if (!retry && gap && gap.throughSeq === undefined) pendingGaps.delete(agentId);
    void fetchUntilCurrent(agentId, catchUp);
  };

  const startAcknowledgedCatchUps = () => {
    for (const agentId of acknowledged) {
      if (!catchUps.has(agentId)) startCatchUp(agentId);
    }
  };

  const reconcileLatestMembership = async (): Promise<void> => {
    if (disposed || !connected || deliveryMode !== "selective") return;
    const generation = membershipGeneration;
    const requested = desired;
    if (!membershipNeedsRetry && sameAgentIds(requested, acknowledged)) return;
    membershipNeedsRetry = false;
    try {
      await ports.setSubscription(requested);
    } catch (error) {
      membershipNeedsRetry = true;
      setVisibilityCatchUpError(requested.filter((id) => isDesired(id) && !isAcknowledged(id)));
      cancelMembershipRetry?.();
      const nextRetryDelayMs = getNextRetryDelayMs(membershipRetryDelayMs);
      cancelMembershipRetry = ports.schedule(() => {
        cancelMembershipRetry = null;
        if (
          disposed ||
          !connected ||
          membershipGeneration !== generation ||
          !sameAgentIds(desired, requested)
        ) {
          return;
        }
        void reconcileMembership();
      }, nextRetryDelayMs);
      membershipRetryDelayMs = nextRetryDelayMs;
      ports.reportError(error);
      return;
    }
    cancelMembershipRetry?.();
    cancelMembershipRetry = null;
    membershipRetryDelayMs = undefined;
    if (disposed || !connected || deliveryMode !== "selective") return;
    acknowledged = requested;
    if (generation !== membershipGeneration) {
      await reconcileLatestMembership();
      return;
    }
    startAcknowledgedCatchUps();
    if (!sameAgentIds(desired, acknowledged)) await reconcileLatestMembership();
  };

  const reconcileMembership = async () => {
    if (reconciling) {
      reconcileRequested = true;
      return;
    }
    if (disposed || !connected) return;
    reconciling = true;
    try {
      await reconcileLatestMembership();
    } finally {
      reconciling = false;
      if (reconcileRequested && !disposed && connected && deliveryMode === "selective") {
        reconcileRequested = false;
        void reconcileMembership();
      } else if (
        !disposed &&
        connected &&
        deliveryMode === "selective" &&
        !membershipNeedsRetry &&
        !sameAgentIds(desired, acknowledged)
      ) {
        void reconcileMembership();
      }
    }
  };

  const retryVisibleAgentTimeline = (agentId: string) => {
    if (!isDesired(agentId) || manualRetries.has(agentId)) return;
    const catchUp = catchUps.get(agentId);
    const membershipRetryable = deliveryMode === "selective" && membershipNeedsRetry && connected;
    const joiningRetry = catchUp?.status === "running" && visibilityCatchUpErrors.has(agentId);
    if (catchUp?.status !== "error" && !joiningRetry && !membershipRetryable) return;
    manualRetries.add(agentId);
    notifyListeners();
    if (joiningRetry) return;
    if (catchUp?.status === "error") {
      startCatchUp(agentId, catchUp);
      return;
    }
    cancelMembershipRetry?.();
    cancelMembershipRetry = null;
    membershipRetryDelayMs = undefined;
    membershipNeedsRetry = false;
    void reconcileMembership();
  };

  const commitDesiredMembership = (
    nextDesired: string[],
    options: { resetCatchUpStatus?: boolean } = {},
  ) => {
    let statusChanged = false;
    if (options.resetCatchUpStatus) {
      for (const agentId of nextDesired) {
        if (!visibilityCatchUpPending.has(agentId)) {
          visibilityCatchUpPending.add(agentId);
          statusChanged = true;
        }
        if (visibilityCatchUpErrors.delete(agentId)) statusChanged = true;
        if (manualRetries.delete(agentId)) statusChanged = true;
      }
    }
    if (sameAgentIds(nextDesired, desired)) {
      if (statusChanged) notifyListeners();
      return;
    }

    for (const agentId of desired) {
      if (!nextDesired.includes(agentId)) {
        cancelCatchUp(agentId);
        visibilityCatchUpPending.delete(agentId);
        visibilityCatchUpErrors.delete(agentId);
        manualRetries.delete(agentId);
      }
    }
    for (const agentId of nextDesired) {
      if (!desired.includes(agentId)) {
        visibilityCatchUpPending.add(agentId);
        visibilityCatchUpErrors.delete(agentId);
        manualRetries.delete(agentId);
      }
    }
    cancelMembershipRetry?.();
    cancelMembershipRetry = null;
    desired = nextDesired;
    membershipGeneration += 1;
    notifyListeners();
    if (deliveryMode === "legacy") {
      acknowledged = connected ? desired : [];
      if (connected) startAcknowledgedCatchUps();
      return;
    }
    void reconcileMembership();
  };

  const publishVisibleMembership = () => {
    const visible = visibleAgentIds();
    if (!connected || deliveryMode !== "selective") {
      const activeVisible = active ? visible : [];
      recentlyViewedAgentIds = activeVisible;
      commitDesiredMembership(activeVisible);
      return;
    }
    if (!active) return;
    commitDesiredMembership(selectHotAgentIds(visible));
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getAgentTimelineStatus(agentId) {
      if (manualRetries.has(agentId)) return "retrying";
      if (visibilityCatchUpErrors.has(agentId)) return "error";
      if (!isDesired(agentId) || visibilityCatchUpPending.has(agentId)) return "pending";
      return "ready";
    },
    replaceVisibleAgentIds(sourceId, agentIds) {
      const normalized = normalizeAgentIds(agentIds);
      if (normalized.length === 0) sources.delete(sourceId);
      else sources.set(sourceId, normalized);
      publishVisibleMembership();
    },
    setActive(nextActive) {
      if (active === nextActive) return;
      active = nextActive;
      publishVisibleMembership();
    },
    setConnected(nextConnected) {
      if (connected === nextConnected) return;
      connected = nextConnected;
      if (!connected) {
        const visible = active ? visibleAgentIds() : [];
        recentlyViewedAgentIds = visible;
        commitDesiredMembership(visible, { resetCatchUpStatus: true });
        cancelMembershipRetry?.();
        cancelMembershipRetry = null;
        membershipRetryDelayMs = undefined;
        acknowledged = [];
        membershipGeneration += 1;
        for (const agentId of desired) cancelCatchUp(agentId);
        return;
      }
      membershipGeneration += 1;
      if (deliveryMode === "legacy") {
        acknowledged = desired;
        startAcknowledgedCatchUps();
      } else {
        void reconcileMembership();
      }
    },
    setDeliveryMode(nextMode) {
      if (deliveryMode === nextMode) return;
      deliveryMode = nextMode;
      cancelMembershipRetry?.();
      cancelMembershipRetry = null;
      membershipRetryDelayMs = undefined;
      membershipNeedsRetry = false;
      membershipGeneration += 1;
      for (const agentId of desired) cancelCatchUp(agentId);
      const visible = active ? visibleAgentIds() : [];
      recentlyViewedAgentIds = visible;
      desired = visible;
      visibilityCatchUpPending.clear();
      visibilityCatchUpErrors.clear();
      manualRetries.clear();
      for (const agentId of desired) visibilityCatchUpPending.add(agentId);
      acknowledged = deliveryMode === "legacy" && connected ? desired : [];
      notifyListeners();
      if (deliveryMode === "selective" && connected) void reconcileMembership();
      else if (connected) startAcknowledgedCatchUps();
    },
    recoverGap(agentId, cursor) {
      if (!isDesired(agentId)) return;
      const current = catchUps.get(agentId);
      const activeRequest = current?.status === "complete" ? undefined : current?.request;
      if (
        cursor.throughSeq === undefined &&
        activeRequest?.direction === "after" &&
        activeRequest.cursor.epoch === cursor.epoch &&
        activeRequest.cursor.seq >= cursor.endSeq &&
        (activeRequest.cursor.contentVersion ?? 0) >= (cursor.contentVersion ?? 0)
      ) {
        return;
      }

      const pending = pendingGaps.get(agentId);
      if (
        pending?.epoch === cursor.epoch &&
        pending.throughSeq !== undefined &&
        (cursor.throughSeq === undefined || pending.throughSeq >= cursor.throughSeq)
      ) {
        return;
      }
      pendingGaps.set(agentId, cursor);
      // Running pages and scheduled retries both own the next opportunity to
      // cover this gap. Only a new epoch can supersede an active forward fetch.
      if (activeRequest?.direction === "tail" || activeRequest?.cursor.epoch === cursor.epoch) return;
      startCatchUp(agentId);
    },
    dispose() {
      disposed = true;
      cancelMembershipRetry?.();
      cancelMembershipRetry = null;
      membershipNeedsRetry = false;
      membershipRetryDelayMs = undefined;
      sources.clear();
      membershipGeneration += 1;
      for (const agentId of desired) cancelCatchUp(agentId);
      desired = [];
      acknowledged = [];
      recentlyViewedAgentIds = [];
      visibilityCatchUpPending.clear();
      visibilityCatchUpErrors.clear();
      manualRetries.clear();
      notifyListeners();
      listeners.clear();
    },
    retryVisibleAgentTimeline,
  };
}
