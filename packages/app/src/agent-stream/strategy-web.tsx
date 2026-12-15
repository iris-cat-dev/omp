import React, {
  type CSSProperties,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { withUnistyles } from "react-native-unistyles";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useStableEvent } from "@/hooks/use-stable-event";
import type { Theme } from "@/styles/theme";
import { WEB_SCROLLBAR_SIZE_PX } from "@/styles/web-scrollbar";
import { DomOverlayScrollbar } from "@/components/ui/overlay-scrollbar/dom-overlay-scrollbar";
import {
  estimateStreamItemHeight,
  shouldAdjustScrollForVirtualRowResize,
} from "./web-virtualization";
import type { StreamRenderInput, StreamStrategy, StreamViewportHandle } from "./strategy";
import { createStreamStrategy } from "./strategy";
import {
  abandonHistoryStartPaginationRequest,
  createHistoryStartPaginationState,
  evaluateHistoryStartPagination,
  isHistoryStartLoadingOperation,
  rearmHistoryStartPagination,
  settleHistoryStartPagination,
  type HistoryStartPaginationInput,
  type HistoryStartPaginationTransition,
} from "./history-start-pagination";
import {
  createHistoryStartSettleScheduler,
  type HistoryStartSettleScheduler,
} from "./history-start-settle-scheduler";
import { useScrollToMessage } from "./use-scroll-to-message.web";

interface CreateWebStreamStrategyInput {
  isMobileBreakpoint: boolean;
}

interface HistoryStartPrependAnchor {
  progressKey: string;
  rowId: string;
  contentOffset: number;
  remeasuringWidth: boolean;
}

type ScrollBehaviorLike = "auto" | "smooth";

const WEB_BOTTOM_SETTLE_TIMEOUT_MS = 200;
const USER_SCROLL_DELTA_EPSILON = 1;
const BOTTOM_OVERSCROLL_TOLERANCE_PX = 2;
const AUTO_SCROLL_BOTTOM_THRESHOLD_PX = 64;
const AUTO_SCROLL_RESUME_THRESHOLD_PX = 1;
const HISTORY_START_SETTLE_FRAMES = 2;
const HISTORY_START_SLOT_HEIGHT_PX = 32;
const CONTENT_PADDING_TOP_PX = 16;
const UPWARD_INPUT_EVIDENCE_TIMEOUT_MS = 100;
const VIRTUALIZER_SCROLL_MARGIN_PX = HISTORY_START_SLOT_HEIGHT_PX + CONTENT_PADDING_TOP_PX;
// A row has to clear this much of the viewport top before the next one takes over as the
// reading position, so a row resting exactly on the edge does not flip back and forth.
const READING_POSITION_OFFSET_PX = 8;

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const foregroundMutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});

function findHistoryRowElement(rows: HTMLElement | null, rowId: string): HTMLElement | null {
  if (!rows) return null;
  for (const child of rows.children) {
    const element = child as HTMLElement;
    if (element.dataset.historyRowId === rowId) return element;
  }
  return null;
}

// Measure row wrappers, not the Markdown subtree, and read each rect once.
function measureReadingPosition(rows: HTMLElement, viewport: DOMRect, visibleIds?: string[]) {
  const readingLine = viewport.top + READING_POSITION_OFFSET_PX;
  let anchorId: string | undefined;
  let anchorOffset = 0;
  let foundReadingRow = false;
  for (const child of rows.children) {
    const element = child as HTMLElement;
    const rowId = element.dataset.historyRowId;
    if (!rowId) continue;
    const rect = element.getBoundingClientRect();
    if (!foundReadingRow) {
      anchorId = rowId;
      anchorOffset = rect.top - viewport.top;
      foundReadingRow = rect.bottom > readingLine;
    }
    if (visibleIds && rect.bottom > viewport.top && rect.top < viewport.bottom) {
      visibleIds.push(rowId);
    }
    if (foundReadingRow && (!visibleIds || rect.top >= viewport.bottom)) break;
  }
  return anchorId ? { rowId: anchorId, offset: anchorOffset } : null;
}

const historyStartSlotStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  height: HISTORY_START_SLOT_HEIGHT_PX,
  flexShrink: 0,
};

const streamRowStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  width: "100%",
};

const streamRowsStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  flexShrink: 0,
  position: "relative",
  width: "100%",
};

const virtualSpaceStyle: CSSProperties = { flexShrink: 0, pointerEvents: "none" };

function renderVirtualRowStyle(start: number, measuredHeight?: number): CSSProperties {
  return {
    ...streamRowStyle,
    position: "absolute",
    top: 0,
    left: 0,
    transform: `translateY(${start - VIRTUALIZER_SCROLL_MARGIN_PX}px)`,
    // Skip layout and paint for large overscan replies without unmounting them.
    // Only use containment after real measurement, not while sizing a new row.
    ...(measuredHeight !== undefined &&
      measuredHeight >= 480 && {
        contentVisibility: "auto",
        containIntrinsicBlockSize: `auto ${measuredHeight}px`,
      }),
  };
}

function isScrollContainerNearBottom(
  scrollContainer: Pick<HTMLElement, "scrollTop" | "clientHeight" | "scrollHeight">,
  thresholdPx = AUTO_SCROLL_BOTTOM_THRESHOLD_PX,
): boolean {
  const threshold = Number.isFinite(thresholdPx)
    ? Math.max(0, thresholdPx)
    : AUTO_SCROLL_BOTTOM_THRESHOLD_PX;
  const { scrollTop, clientHeight, scrollHeight } = scrollContainer;
  if (![scrollTop, clientHeight, scrollHeight].every(Number.isFinite)) {
    return true;
  }
  const distanceFromBottom = scrollHeight - clientHeight - scrollTop;
  return distanceFromBottom <= threshold;
}

function isScrollContainerAtBottom(
  scrollContainer: Pick<HTMLElement, "scrollTop" | "clientHeight" | "scrollHeight">,
): boolean {
  return isScrollContainerNearBottom(scrollContainer, AUTO_SCROLL_RESUME_THRESHOLD_PX);
}

function isScrollContainerMeasurable(
  scrollContainer: Pick<HTMLElement, "clientHeight" | "scrollHeight">,
): boolean {
  return scrollContainer.clientHeight > 0 && scrollContainer.scrollHeight > 0;
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  const editableRoot = target.closest("input, textarea, [contenteditable]");
  if (!editableRoot) {
    return false;
  }
  const tagName = editableRoot.tagName.toLowerCase();
  if (tagName === "input" || tagName === "textarea") {
    return true;
  }
  return editableRoot.getAttribute("contenteditable")?.toLowerCase() !== "false";
}

function isUpwardViewportScrollKey(event: KeyboardEvent): boolean {
  if (isEditableEventTarget(event.target)) {
    return false;
  }
  return (
    event.key === "ArrowUp" ||
    event.key === "PageUp" ||
    event.key === "Home" ||
    (event.key === " " && event.shiftKey)
  );
}

function canNestedScrollerConsumeUpwardInput(
  target: EventTarget | null,
  scrollContainer: HTMLElement,
): boolean {
  let element = target instanceof Element ? target : null;
  while (element && element !== scrollContainer) {
    if (element instanceof HTMLElement) {
      const overflowY = window.getComputedStyle(element).overflowY;
      const canScroll = overflowY === "auto" || overflowY === "scroll";
      if (canScroll && element.scrollHeight > element.clientHeight && element.scrollTop > 0) {
        return true;
      }
    }
    element = element.parentElement;
  }
  return false;
}

function isVerticalScrollbarGutterPress(
  event: PointerEvent,
  scrollContainer: HTMLElement,
): boolean {
  if (event.target !== scrollContainer) {
    return false;
  }
  if (scrollContainer.scrollHeight <= scrollContainer.clientHeight) {
    return false;
  }
  const scrollbarWidth = Math.max(
    scrollContainer.offsetWidth - scrollContainer.clientWidth,
    WEB_SCROLLBAR_SIZE_PX,
  );
  const bounds = scrollContainer.getBoundingClientRect();
  return window.getComputedStyle(scrollContainer).direction === "rtl"
    ? event.clientX <= bounds.left + scrollbarWidth
    : event.clientX >= bounds.right - scrollbarWidth;
}

function scrollElementToBottom(
  scrollContainer: HTMLElement,
  behavior: ScrollBehaviorLike = "auto",
): void {
  scrollContainer.scrollTo({
    top: scrollContainer.scrollHeight,
    behavior,
  });
}

function syncNearBottom(
  scrollContainer: HTMLElement | null,
  onNearBottomChange: (value: boolean) => void,
): boolean {
  if (!scrollContainer) {
    onNearBottomChange(true);
    return true;
  }
  const nextValue = isScrollContainerNearBottom(scrollContainer);
  onNearBottomChange(nextValue);
  return nextValue;
}

interface ActiveFollowOutputLayout {
  scrollContainer: HTMLElement | null;
  viewportWidth: number;
  viewportHeight: number;
  activationKey: string;
  isActivationReady: boolean;
  renderLiveAuxiliary: StreamRenderInput["renderers"]["renderLiveAuxiliary"];
  renderHistoryMountedRow: StreamRenderInput["renderers"]["renderHistoryMountedRow"];
  renderLiveHeadRow: StreamRenderInput["renderers"]["renderLiveHeadRow"];
  liveHeadRowRevision: StreamRenderInput["liveHeadRowRevision"];
  historyMounted: StreamRenderInput["segments"]["historyMounted"];
  historyVirtualized: StreamRenderInput["segments"]["historyVirtualized"];
  liveHead: StreamRenderInput["segments"]["liveHead"];
  virtualTotalSize: number;
}

function activeFollowOutputLayoutsEqual(
  previous: ActiveFollowOutputLayout,
  next: ActiveFollowOutputLayout,
): boolean {
  return (
    previous.scrollContainer === next.scrollContainer &&
    previous.viewportWidth === next.viewportWidth &&
    previous.viewportHeight === next.viewportHeight &&
    previous.activationKey === next.activationKey &&
    previous.isActivationReady === next.isActivationReady &&
    previous.renderLiveAuxiliary === next.renderLiveAuxiliary &&
    previous.renderHistoryMountedRow === next.renderHistoryMountedRow &&
    previous.renderLiveHeadRow === next.renderLiveHeadRow &&
    previous.liveHeadRowRevision === next.liveHeadRowRevision &&
    previous.historyMounted === next.historyMounted &&
    previous.historyVirtualized === next.historyVirtualized &&
    previous.liveHead === next.liveHead &&
    previous.virtualTotalSize === next.virtualTotalSize
  );
}

interface ObservedViewportGeometry {
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
}

function getObservedViewportGeometry(scrollContainer: HTMLElement): ObservedViewportGeometry {
  return {
    clientWidth: scrollContainer.clientWidth,
    clientHeight: scrollContainer.clientHeight,
    scrollWidth: scrollContainer.scrollWidth,
    scrollHeight: scrollContainer.scrollHeight,
  };
}

function observedViewportGeometriesEqual(
  previous: ObservedViewportGeometry,
  next: ObservedViewportGeometry,
): boolean {
  return (
    previous.clientWidth === next.clientWidth &&
    previous.clientHeight === next.clientHeight &&
    previous.scrollWidth === next.scrollWidth &&
    previous.scrollHeight === next.scrollHeight
  );
}

function getScrollContainerDistanceFromBottom(
  scrollContainer: Pick<HTMLElement, "scrollTop" | "clientHeight" | "scrollHeight">,
): number {
  return scrollContainer.scrollHeight - scrollContainer.clientHeight - scrollContainer.scrollTop;
}

function isScrollContainerOverscrolledPastBottom(
  scrollContainer: Pick<HTMLElement, "scrollTop" | "clientHeight" | "scrollHeight">,
): boolean {
  return getScrollContainerDistanceFromBottom(scrollContainer) < -BOTTOM_OVERSCROLL_TOLERANCE_PX;
}

// Keep row content out of virtualizer scroll updates; only its position changes.
const StreamRowContent = memo(function StreamRowContent({
  item,
  index,
  items,
  renderRow,
}: {
  item: StreamRenderInput["segments"]["historyVirtualized"][number];
  index: number;
  items: StreamRenderInput["segments"]["historyVirtualized"];
  renderRow: StreamRenderInput["renderers"]["renderHistoryVirtualizedRow"];
  revision?: unknown;
}) {
  return <>{renderRow(item, index, items)}</>;
});

function WebStreamViewport(props: StreamRenderInput & { isMobileBreakpoint: boolean }) {
  const {
    segments,
    liveHeadRowRevision,
    boundary,
    renderers,
    listEmptyComponent,
    viewportRef,
    routeBottomAnchorRequest,
    isAuthoritativeHistoryReady,
    onNearBottomChange,
    onReadingPositionChange,
    onVisibleHistoryItemsChange,
    onNearHistoryStart,
    isLoadingOlderHistory,
    hasOlderHistory,
    olderHistoryProgressKey,
    scrollEnabled,
    isMobileBreakpoint,
  } = props;
  const isActive = useRetainedPanelActive();
  const isActiveRef = useRef(isActive);
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const streamRowsRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLElement | null>(null);
  const handleScrollContainerRef = useCallback((node: HTMLElement | null) => {
    scrollContainerRef.current = node;
  }, []);
  const handleContentRef = useCallback((node: HTMLElement | null) => {
    contentRef.current = node;
  }, []);
  const [followOutput, setFollowOutputr] = useState(true);
  const followOutputRef = useRef(followOutput);
  const setFollowOutput = (value: boolean) => {
    followOutputRef.current = value;
    setFollowOutputr(value);
    return value;
  };
  const lastKnownScrollTopRef = useRef(0);
  const readingAnchorRef = useRef<{ rowId: string; offset: number } | null>(null);
  const adjustingResidencyAnchorRef = useRef(false);
  const pendingReadingAnchorFrameRef = useRef<number | null>(null);
  const previousFirstHistoryIdRef = useRef<string | undefined>(undefined);
  const mouseScrollGestureRef = useRef<
    | { kind: "scrollbar"; pointerId: number }
    | {
        kind: "autoscroll";
        pointerId: number;
        lastClientY: number;
        hasUpwardEvidence: boolean;
        evidenceExpiryFrame: number | null;
      }
    | null
  >(null);
  const upwardInputEvidenceUntilRef = useRef(0);
  const lastTouchClientYRef = useRef<number | null>(null);
  const pendingAutoScrollFrameRef = useRef<number | null>(null);
  const pendingAutoScrollTimeoutRef = useRef<number | null>(null);
  const virtualRowObserverRef = useRef<ResizeObserver | null>(null);
  const pendingVirtualRowMeasureFramesRef = useRef(new Map<HTMLDivElement, number>());
  const historyStartReadyRef = useRef(false);
  const [historyStartPaginationState, setHistoryStartPaginationState] = useState(
    createHistoryStartPaginationState,
  );
  const historyStartPaginationStateRef = useRef(historyStartPaginationState);
  const historyStartPrependAnchorRef = useRef<HistoryStartPrependAnchor | null>(null);
  const historyStartPrependAnchorActiveRef = useRef(false);
  const historyStartSettleSchedulerRef = useRef<HistoryStartSettleScheduler | null>(null);
  const lastActiveFollowOutputLayoutRef = useRef<ActiveFollowOutputLayout | null>(null);
  const lastObservedViewportGeometryRef = useRef<ObservedViewportGeometry | null>(null);
  const wasFollowOutputLayoutActiveRef = useRef(false);
  const resumedUnchangedLayoutRef = useRef(false);
  const pendingResumeGeometryCheckRef = useRef(false);
  const shouldUseVirtualizer = segments.historyVirtualized.length > 0;
  const {
    renderHistoryVirtualizedRow,
    renderHistoryMountedRow,
    renderLiveHeadRow,
    renderLiveAuxiliary,
  } = renderers;

  isActiveRef.current = isActive;
  followOutputRef.current = followOutput;

  const hasRouteBottomAnchorRequest = routeBottomAnchorRequest !== null;
  const activationKey = routeBottomAnchorRequest?.requestKey ?? props.agentId;
  const isActivationReady = !hasRouteBottomAnchorRequest || isAuthoritativeHistoryReady;
  const getVirtualItemKey = useCallback(
    (index: number) => segments.historyVirtualized[index]?.id ?? index,
    [segments.historyVirtualized],
  );

  const rowVirtualizer = useVirtualizer({
    count: segments.historyVirtualized.length,
    enabled: shouldUseVirtualizer,
    getScrollElement: () => scrollContainerRef.current,
    getItemKey: getVirtualItemKey,
    estimateSize: (index: number) => {
      const row = segments.historyVirtualized[index];
      return row ? estimateStreamItemHeight(row) : 120;
    },
    scrollMargin: VIRTUALIZER_SCROLL_MARGIN_PX,
    overscan: 8,
  });
  useEffect(() => {
    rowVirtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
      const viewportHeight = instance.scrollRect?.height ?? 0;
      const scrollOffset = instance.scrollOffset ?? 0;
      const remainingDistance = instance.getTotalSize() - (scrollOffset + viewportHeight);
      return shouldAdjustScrollForVirtualRowResize({
        isHistoryStartPrependActive: historyStartPrependAnchorActiveRef.current,
        rowStart: item.start,
        scrollOffset,
        remainingDistanceFromBottom: remainingDistance,
        bottomThreshold: AUTO_SCROLL_BOTTOM_THRESHOLD_PX,
      });
    };
    return () => {
      rowVirtualizer.shouldAdjustScrollPositionOnItemSizeChange = undefined;
    };
  }, [rowVirtualizer]);
  const virtualRows = rowVirtualizer.getVirtualItems();
  const virtualTotalSize = rowVirtualizer.getTotalSize();
  const firstHistoryId = segments.historyVirtualized[0]?.id ?? segments.historyMounted[0]?.id;
  const cancelReadingAnchorRestore = useCallback(() => {
    if (pendingReadingAnchorFrameRef.current !== null) {
      window.cancelAnimationFrame(pendingReadingAnchorFrameRef.current);
      pendingReadingAnchorFrameRef.current = null;
    }
    adjustingResidencyAnchorRef.current = false;
  }, []);
  const restoreReadingAnchor = useStableEvent(() => {
    const anchor = readingAnchorRef.current;
    const scrollContainer = scrollContainerRef.current;
    const content = contentRef.current;
    if (
      !isActiveRef.current ||
      !anchor ||
      !scrollContainer ||
      !content ||
      followOutputRef.current ||
      historyStartPrependAnchorActiveRef.current
    )
      return;
    cancelReadingAnchorRestore();
    const virtualIndex = segments.historyVirtualized.findIndex((item) => item.id === anchor.rowId);
    if (virtualIndex < 0 && !findHistoryRowElement(streamRowsRef.current, anchor.rowId)) return;
    adjustingResidencyAnchorRef.current = true;
    if (virtualIndex >= 0) {
      // measure() invalidates lazily. Refresh the offsets before resolving this
      // row, and target its saved reading offset from the outset: scrollToIndex
      // would leave a competing row-start target for deferred reconciliation.
      rowVirtualizer.getTotalSize();
      const offset = rowVirtualizer.getOffsetForIndex(virtualIndex, "start");
      if (offset) rowVirtualizer.scrollToOffset(offset[0] - anchor.offset);
    }
    pendingReadingAnchorFrameRef.current = window.requestAnimationFrame(() => {
      pendingReadingAnchorFrameRef.current = null;
      const element = findHistoryRowElement(streamRowsRef.current, anchor.rowId);
      if (
        isActiveRef.current &&
        !followOutputRef.current &&
        !historyStartPrependAnchorActiveRef.current &&
        element
      ) {
        // Correct against committed DOM geometry after the target row mounts.
        rowVirtualizer.scrollToOffset(
          scrollContainer.scrollTop +
            element.getBoundingClientRect().top -
            scrollContainer.getBoundingClientRect().top -
            anchor.offset,
        );
        lastKnownScrollTopRef.current = scrollContainer.scrollTop;
      }
      adjustingResidencyAnchorRef.current = false;
    });
  });
  useEffect(() => cancelReadingAnchorRestore, [cancelReadingAnchorRestore]);
  useLayoutEffect(() => {
    const previous = previousFirstHistoryIdRef.current;
    previousFirstHistoryIdRef.current = firstHistoryId;
    const anchor = readingAnchorRef.current;
    const scrollContainer = scrollContainerRef.current;
    const content = contentRef.current;
    if (
      !isActive ||
      !anchor ||
      !scrollContainer ||
      !content ||
      !previous ||
      previous === firstHistoryId ||
      followOutputRef.current ||
      historyStartPrependAnchorRef.current
    )
      return;
    restoreReadingAnchor();
    return cancelReadingAnchorRestore;
  }, [cancelReadingAnchorRestore, firstHistoryId, isActive, restoreReadingAnchor]);
  const getHistoryStartPaginationInput = useStableEvent((): HistoryStartPaginationInput | null => {
    const scrollContainer = scrollContainerRef.current;
    if (!isActiveRef.current || !scrollContainer || !isScrollContainerMeasurable(scrollContainer)) {
      return null;
    }
    const bottomAnchorSettled =
      !followOutputRef.current || isScrollContainerNearBottom(scrollContainer);
    return {
      distanceFromHistoryStart: scrollContainer.scrollTop,
      hasOlderHistory,
      isLoadingOlderHistory,
      isReady: historyStartReadyRef.current && bottomAnchorSettled,
      progressKey: olderHistoryProgressKey,
    };
  });
  const applyHistoryStartPaginationTransition = useStableEvent(
    (transition: HistoryStartPaginationTransition) => {
      const previousState = historyStartPaginationStateRef.current;
      historyStartPaginationStateRef.current = transition.state;
      if (transition.state !== previousState) {
        setHistoryStartPaginationState(transition.state);
      }
      if (!isHistoryStartLoadingOperation(transition.state)) {
        historyStartPrependAnchorRef.current = null;
        historyStartPrependAnchorActiveRef.current = false;
      }
      if (!transition.shouldLoad || olderHistoryProgressKey === null) {
        return;
      }
      const scrollContainer = scrollContainerRef.current;
      const anchorRow = segments.historyMounted.at(-1) ?? segments.historyVirtualized.at(-1);
      const anchorElement = anchorRow
        ? findHistoryRowElement(streamRowsRef.current, anchorRow.id)
        : null;
      if (scrollContainer && anchorRow && anchorElement) {
        historyStartPrependAnchorRef.current = {
          progressKey: olderHistoryProgressKey,
          rowId: anchorRow.id,
          remeasuringWidth: false,
          contentOffset:
            anchorElement.getBoundingClientRect().top -
            scrollContainer.getBoundingClientRect().top +
            scrollContainer.scrollTop,
        };
      } else {
        historyStartPrependAnchorRef.current = null;
      }
      historyStartPrependAnchorActiveRef.current = false;
      const requestedProgressKey = olderHistoryProgressKey;
      void (async () => {
        const started = await onNearHistoryStart();
        if (started === true) {
          return;
        }
        applyHistoryStartPaginationTransition({
          state: abandonHistoryStartPaginationRequest(
            historyStartPaginationStateRef.current,
            requestedProgressKey,
          ),
          shouldLoad: false,
        });
      })();
    },
  );
  const evaluateHistoryStart = useStableEvent(() => {
    const input = getHistoryStartPaginationInput();
    if (!input) {
      return;
    }
    const transition = evaluateHistoryStartPagination(
      historyStartPaginationStateRef.current,
      input,
    );
    applyHistoryStartPaginationTransition(transition);
  });
  const rearmHistoryStartFromUserIntent = useStableEvent(() => {
    const rearmed = rearmHistoryStartPagination(historyStartPaginationStateRef.current);
    if (rearmed === historyStartPaginationStateRef.current) {
      return;
    }
    historyStartPaginationStateRef.current = rearmed;
    setHistoryStartPaginationState(rearmed);
    evaluateHistoryStart();
  });
  const applyHistoryStartPrependAnchor = useStableEvent(() => {
    const scrollContainer = scrollContainerRef.current;
    const rows = streamRowsRef.current;
    const anchor = historyStartPrependAnchorRef.current;
    if (!scrollContainer || !rows || !anchor || !historyStartPrependAnchorActiveRef.current) {
      return;
    }
    const anchorElement = findHistoryRowElement(rows, anchor.rowId);
    if (!anchorElement) {
      return;
    }
    const contentOffset =
      anchorElement.getBoundingClientRect().top -
      scrollContainer.getBoundingClientRect().top +
      scrollContainer.scrollTop;
    const delta = contentOffset - anchor.contentOffset;
    if (delta === 0) {
      return;
    }
    // Compensate only for inserted content, never movement made by the reader
    // while the request or its settling frames were in flight.
    anchor.contentOffset = contentOffset;
    scrollContainer.scrollTop += delta;
    lastKnownScrollTopRef.current = scrollContainer.scrollTop;
  });

  useLayoutEffect(() => {
    const anchor = historyStartPrependAnchorRef.current;
    const scrollContainer = scrollContainerRef.current;
    const rows = streamRowsRef.current;
    if (
      !isActive ||
      !anchor?.remeasuringWidth ||
      !scrollContainer ||
      !rows ||
      historyStartPrependAnchorActiveRef.current ||
      anchor.progressKey !== olderHistoryProgressKey
    )
      return;
    const element = findHistoryRowElement(rows, anchor.rowId);
    if (element) {
      // Row measurement updates the virtualizer before React commits its spacer
      // height. Rebase after every committed width reflow, not from a rAF that
      // can still see the intermediate estimated geometry. Once history arrives,
      // its changed progress key leaves the last pre-insertion baseline intact.
      anchor.contentOffset =
        element.getBoundingClientRect().top -
        scrollContainer.getBoundingClientRect().top +
        scrollContainer.scrollTop;
    }
  }, [
    isActive,
    olderHistoryProgressKey,
    segments.historyMounted,
    segments.historyVirtualized,
    virtualTotalSize,
  ]);
  const scheduleHistoryStartPrependSettle = useStableEvent(() => {
    let scheduler = historyStartSettleSchedulerRef.current;
    if (!scheduler) {
      scheduler = createHistoryStartSettleScheduler({
        settleFrames: HISTORY_START_SETTLE_FRAMES,
        requestFrame: (callback) => window.requestAnimationFrame(callback),
        cancelFrame: (frame) => window.cancelAnimationFrame(frame),
        isSettling: () => historyStartPaginationStateRef.current.status === "settling",
        isLoading: () => {
          const input = getHistoryStartPaginationInput();
          return (
            !input ||
            input.isLoadingOlderHistory ||
            pendingVirtualRowMeasureFramesRef.current.size > 0
          );
        },
        onFrame: applyHistoryStartPrependAnchor,
        onSettle: () => {
          const input = getHistoryStartPaginationInput();
          if (!input) {
            return;
          }
          historyStartPrependAnchorActiveRef.current = false;
          const transition = settleHistoryStartPagination(
            historyStartPaginationStateRef.current,
            input,
          );
          historyStartPrependAnchorRef.current = null;
          applyHistoryStartPaginationTransition(transition);
        },
      });
      historyStartSettleSchedulerRef.current = scheduler;
    }
    scheduler.schedule();
  });

  useLayoutEffect(() => {
    if (!isActiveRef.current) {
      return;
    }
    const anchor = historyStartPrependAnchorRef.current;
    if (!anchor || anchor.progressKey === olderHistoryProgressKey) {
      return;
    }
    historyStartPrependAnchorActiveRef.current = true;
    evaluateHistoryStart();
    applyHistoryStartPrependAnchor();
    scheduleHistoryStartPrependSettle();
  }, [
    applyHistoryStartPrependAnchor,
    evaluateHistoryStart,
    olderHistoryProgressKey,
    scheduleHistoryStartPrependSettle,
    segments.historyMounted,
    segments.historyVirtualized,
    virtualTotalSize,
  ]);

  const scheduleVirtualRowMeasure = useCallback(
    (node: HTMLDivElement) => {
      const pending = pendingVirtualRowMeasureFramesRef.current;
      if (pending.has(node)) return;
      pending.set(
        node,
        window.requestAnimationFrame(() => {
          pending.delete(node);
          if (!isActiveRef.current || !node.isConnected || node.dataset.index === undefined) return;
          const index = Number(node.dataset.index);
          if (rowVirtualizer.options.getItemKey(index) === node.dataset.historyRowId) {
            // Read live geometry: this may be a width invalidation or a deferred observer entry.
            rowVirtualizer.resizeItem(index, node.offsetHeight);
          }
        }),
      );
    },
    [rowVirtualizer],
  );

  const observeVirtualRow = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      // TanStack's ref only unobserves disconnected elements. Rows that move
      // back into flow stay connected, so the viewport owns registration.
      if (!virtualRowObserverRef.current && typeof ResizeObserver !== "undefined") {
        virtualRowObserverRef.current = new ResizeObserver((entries) => {
          for (const entry of entries) scheduleVirtualRowMeasure(entry.target as HTMLDivElement);
        });
      }
      const observer = virtualRowObserverRef.current;
      observer?.observe(node, { box: "border-box" });
      scheduleVirtualRowMeasure(node);
      return () => {
        observer?.unobserve(node);
        const pending = pendingVirtualRowMeasureFramesRef.current;
        const frame = pending.get(node);
        if (frame !== undefined) window.cancelAnimationFrame(frame);
        pending.delete(node);
      };
    },
    [scheduleVirtualRowMeasure],
  );

  const cancelPendingStickToBottom = useCallback(() => {
    const pendingFrame = pendingAutoScrollFrameRef.current;
    if (pendingFrame !== null) {
      pendingAutoScrollFrameRef.current = null;
      window.cancelAnimationFrame(pendingFrame);
    }
    const pendingTimeout = pendingAutoScrollTimeoutRef.current;
    if (pendingTimeout !== null) {
      pendingAutoScrollTimeoutRef.current = null;
      window.clearTimeout(pendingTimeout);
    }
  }, []);

  const clearMouseScrollGesture = useCallback(() => {
    const gesture = mouseScrollGestureRef.current;
    const evidenceExpiryFrame = gesture?.kind === "autoscroll" ? gesture.evidenceExpiryFrame : null;
    if (evidenceExpiryFrame !== null && evidenceExpiryFrame !== undefined) {
      window.cancelAnimationFrame(evidenceExpiryFrame);
    }
    mouseScrollGestureRef.current = null;
  }, []);

  const clearUpwardInputEvidence = useCallback(() => {
    upwardInputEvidenceUntilRef.current = 0;
  }, []);

  const markUpwardInputEvidence = useCallback(() => {
    upwardInputEvidenceUntilRef.current =
      window.performance.now() + UPWARD_INPUT_EVIDENCE_TIMEOUT_MS;
  }, []);

  useLayoutEffect(() => {
    if (isActive) {
      return;
    }
    cancelPendingStickToBottom();
    cancelReadingAnchorRestore();
    historyStartSettleSchedulerRef.current?.cancel();
    for (const frame of pendingVirtualRowMeasureFramesRef.current.values()) {
      window.cancelAnimationFrame(frame);
    }
    pendingVirtualRowMeasureFramesRef.current.clear();
    clearMouseScrollGesture();
    clearUpwardInputEvidence();
    lastTouchClientYRef.current = null;
  }, [
    cancelPendingStickToBottom,
    cancelReadingAnchorRestore,
    clearMouseScrollGesture,
    clearUpwardInputEvidence,
    isActive,
  ]);

  const scrollMessagesToBottom = useCallback(
    (behavior: ScrollBehaviorLike = "auto") => {
      const scrollContainer = scrollContainerRef.current;
      if (
        !isActiveRef.current ||
        !scrollContainer ||
        !isScrollContainerMeasurable(scrollContainer)
      ) {
        return;
      }
      if (isScrollContainerOverscrolledPastBottom(scrollContainer)) {
        return;
      }
      scrollElementToBottom(scrollContainer, behavior);
      lastKnownScrollTopRef.current = scrollContainer.scrollTop;
      syncNearBottom(scrollContainer, onNearBottomChange);
      evaluateHistoryStart();
    },
    [evaluateHistoryStart, onNearBottomChange],
  );

  const scheduleStickToBottom = useCallback(() => {
    if (!isActiveRef.current) {
      return;
    }
    const scrollContainer = scrollContainerRef.current;
    if (scrollContainer && isScrollContainerOverscrolledPastBottom(scrollContainer)) {
      return;
    }
    if (pendingAutoScrollFrameRef.current !== null) {
      return;
    }
    pendingAutoScrollFrameRef.current = window.requestAnimationFrame(() => {
      pendingAutoScrollFrameRef.current = null;
      if (!isActiveRef.current || !followOutputRef.current) {
        return;
      }
      scrollMessagesToBottom("auto");
    });
  }, [scrollMessagesToBottom]);

  const forceStickToBottom = useCallback(() => {
    cancelPendingStickToBottom();
    scrollMessagesToBottom("auto");
    scheduleStickToBottom();
  }, [cancelPendingStickToBottom, scheduleStickToBottom, scrollMessagesToBottom]);

  // Rows are laid out in DOM order, virtualized block first, so the first row whose bottom
  // clears the reading line is the one the reader is looking at.
  const reportReadingPosition = useStableEvent(() => {
    if (!isActiveRef.current || adjustingResidencyAnchorRef.current) {
      return;
    }
    const scrollContainer = scrollContainerRef.current;
    const rows = streamRowsRef.current;
    if (!scrollContainer || !rows) {
      onReadingPositionChange?.(null);
      return;
    }
    const visibleIds: string[] | undefined = onVisibleHistoryItemsChange ? [] : undefined;
    const anchor = measureReadingPosition(
      rows,
      scrollContainer.getBoundingClientRect(),
      visibleIds,
    );
    if (anchor) readingAnchorRef.current = anchor;
    onReadingPositionChange?.(anchor?.rowId ?? null);
    if (visibleIds) onVisibleHistoryItemsChange?.(visibleIds);
  });

  const updateScrollMetrics = useCallback(() => {
    if (!isActiveRef.current) {
      return;
    }
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) {
      onNearBottomChange(true);
      return;
    }
    syncNearBottom(scrollContainer, onNearBottomChange);
    reportReadingPosition();
  }, [onNearBottomChange, reportReadingPosition]);

  const { isJumpSettling, scrollToMessage } = useScrollToMessage({
    active: isActive,
    scrollContainerRef,
    rowVirtualizer,
    historyVirtualized: segments.historyVirtualized,
    cancelPendingStickToBottom,
    setFollowOutput,
    onNearBottomChange,
  });

  const stopFollowingOutputFromUserIntent = useStableEvent(() => {
    cancelPendingStickToBottom();
    if (followOutputRef.current) {
      setFollowOutput(false);
    }
    rearmHistoryStartFromUserIntent();
  });

  const handleDomScroll = useCallback(() => {
    const scrollContainer = scrollContainerRef.current;
    if (!isActiveRef.current || !scrollContainer || !isScrollContainerMeasurable(scrollContainer)) {
      return;
    }

    const currentScrollTop = scrollContainer.scrollTop;
    const isAtBottom = isScrollContainerAtBottom(scrollContainer);
    const scrolledUp = currentScrollTop < lastKnownScrollTopRef.current - USER_SCROLL_DELTA_EPSILON;
    const scrolledDown =
      currentScrollTop > lastKnownScrollTopRef.current + USER_SCROLL_DELTA_EPSILON;
    const mouseGesture = mouseScrollGestureRef.current;
    const hasUpwardInputEvidence =
      mouseGesture?.kind === "scrollbar" ||
      (mouseGesture?.kind === "autoscroll" && mouseGesture.hasUpwardEvidence) ||
      window.performance.now() < upwardInputEvidenceUntilRef.current;

    if (!followOutputRef.current && isAtBottom && scrolledDown && !isJumpSettling()) {
      setFollowOutput(true);
    } else if (followOutputRef.current && scrolledUp && hasUpwardInputEvidence) {
      stopFollowingOutputFromUserIntent();
    }

    lastKnownScrollTopRef.current = currentScrollTop;
    updateScrollMetrics();
    evaluateHistoryStart();
  }, [
    evaluateHistoryStart,
    isJumpSettling,
    stopFollowingOutputFromUserIntent,
    updateScrollMetrics,
  ]);

  useEffect(() => {
    const initialHistoryStartState = createHistoryStartPaginationState();
    historyStartPaginationStateRef.current = initialHistoryStartState;
    setHistoryStartPaginationState(initialHistoryStartState);
    historyStartPrependAnchorRef.current = null;
    historyStartPrependAnchorActiveRef.current = false;
    const frame = window.requestAnimationFrame(() => {
      historyStartReadyRef.current = true;
      evaluateHistoryStart();
    });
    return () => {
      window.cancelAnimationFrame(frame);
      historyStartReadyRef.current = false;
      historyStartSettleSchedulerRef.current?.cancel();
      historyStartSettleSchedulerRef.current = null;
    };
  }, [evaluateHistoryStart, props.agentId]);

  useLayoutEffect(() => {
    if (!isActiveRef.current || !isActivationReady) {
      return;
    }
    if (hasRouteBottomAnchorRequest && !followOutputRef.current) {
      return;
    }
    setFollowOutput(true);
    forceStickToBottom();
    const timeout = window.setTimeout(() => {
      if (!followOutputRef.current) {
        return;
      }
      const scrollContainer = scrollContainerRef.current;
      if (!scrollContainer) {
        return;
      }
      if (isScrollContainerNearBottom(scrollContainer)) {
        return;
      }
      scheduleStickToBottom();
    }, WEB_BOTTOM_SETTLE_TIMEOUT_MS);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [
    activationKey,
    forceStickToBottom,
    hasRouteBottomAnchorRequest,
    isActivationReady,
    scheduleStickToBottom,
  ]);

  // Following output is a layout invariant: rows, footer, and bottom offset must
  // reach the browser in the same paint.
  useLayoutEffect(() => {
    const layout: ActiveFollowOutputLayout = {
      scrollContainer: scrollContainerRef.current,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      activationKey,
      isActivationReady,
      renderLiveAuxiliary,
      renderHistoryMountedRow,
      renderLiveHeadRow,
      liveHeadRowRevision,
      historyMounted: segments.historyMounted,
      historyVirtualized: segments.historyVirtualized,
      liveHead: segments.liveHead,
      virtualTotalSize,
    };
    const resumedUnchangedLayout = Boolean(
      isActive &&
      !wasFollowOutputLayoutActiveRef.current &&
      lastActiveFollowOutputLayoutRef.current &&
      activeFollowOutputLayoutsEqual(lastActiveFollowOutputLayoutRef.current, layout),
    );
    resumedUnchangedLayoutRef.current = resumedUnchangedLayout;
    pendingResumeGeometryCheckRef.current = resumedUnchangedLayout;
    wasFollowOutputLayoutActiveRef.current = isActive;
    if (!isActive) {
      lastActiveFollowOutputLayoutRef.current = null;
      readingAnchorRef.current = null;
      return;
    }
    lastActiveFollowOutputLayoutRef.current = layout;
    if (!followOutputRef.current || resumedUnchangedLayout) return;
    cancelPendingStickToBottom();
    scrollMessagesToBottom("auto");
  }, [
    activationKey,
    cancelPendingStickToBottom,
    isActive,
    isActivationReady,
    liveHeadRowRevision,
    renderHistoryMountedRow,
    renderLiveHeadRow,
    renderLiveAuxiliary,
    scrollMessagesToBottom,
    segments.historyMounted,
    segments.historyVirtualized,
    segments.liveHead,
    virtualTotalSize,
  ]);

  useEffect(() => {
    if (!isActive) {
      return;
    }
    const resumedUnchangedLayout = resumedUnchangedLayoutRef.current;
    resumedUnchangedLayoutRef.current = false;
    if (!resumedUnchangedLayout) {
      updateScrollMetrics();
    }
    evaluateHistoryStart();
    if (historyStartPaginationStateRef.current.status === "settling") {
      scheduleHistoryStartPrependSettle();
    }
  }, [
    evaluateHistoryStart,
    hasOlderHistory,
    isActive,
    isLoadingOlderHistory,
    olderHistoryProgressKey,
    scheduleHistoryStartPrependSettle,
    segments.historyMounted.length,
    segments.historyVirtualized.length,
    segments.liveHead.length,
    updateScrollMetrics,
    virtualTotalSize,
  ]);

  useLayoutEffect(() => {
    if (!isActive) {
      return;
    }
    const scrollContainer = scrollContainerRef.current;
    const contentNode = contentRef.current;
    if (!scrollContainer || typeof ResizeObserver === "undefined") {
      return;
    }

    // Seed from the actual pane, not window.innerWidth or the first observer
    // delivery. Retained panels keep their last active width until reactivation.
    const initialGeometry = getObservedViewportGeometry(scrollContainer);
    const invalidateWidthMeasurements = (nextGeometry: ObservedViewportGeometry) => {
      const previous = lastObservedViewportGeometryRef.current;
      if (
        !isActiveRef.current ||
        nextGeometry.clientWidth <= 0 ||
        !previous ||
        previous.clientWidth <= 0 ||
        previous.clientWidth === nextGeometry.clientWidth
      )
        return;
      const prependAnchor = historyStartPrependAnchorRef.current;
      if (prependAnchor && !historyStartPrependAnchorActiveRef.current) {
        prependAnchor.remeasuringWidth = true;
      }
      for (const frame of pendingVirtualRowMeasureFramesRef.current.values()) {
        window.cancelAnimationFrame(frame);
      }
      pendingVirtualRowMeasureFramesRef.current.clear();
      // Stable item ids retain offscreen heights. measure() invalidates them as
      // well as mounted rows, whose ResizeObservers alone cannot fix this cache.
      rowVirtualizer.measure();
      for (const child of streamRowsRef.current?.children ?? []) {
        const element = child as HTMLDivElement;
        if (element.dataset.index !== undefined) scheduleVirtualRowMeasure(element);
      }
      restoreReadingAnchor();
    };
    invalidateWidthMeasurements(initialGeometry);
    if (!pendingResumeGeometryCheckRef.current) {
      lastObservedViewportGeometryRef.current = initialGeometry;
    }
    if (!pendingResumeGeometryCheckRef.current) {
      updateScrollMetrics();
      evaluateHistoryStart();
    }
    const observer = new ResizeObserver(() => {
      const nextGeometry = getObservedViewportGeometry(scrollContainer);
      if (!isActiveRef.current) return;
      invalidateWidthMeasurements(nextGeometry);
      if (pendingResumeGeometryCheckRef.current) {
        pendingResumeGeometryCheckRef.current = false;
        reportReadingPosition();
        const previousGeometry = lastObservedViewportGeometryRef.current;
        lastObservedViewportGeometryRef.current = nextGeometry;
        if (previousGeometry && observedViewportGeometriesEqual(previousGeometry, nextGeometry)) {
          return;
        }
      } else {
        lastObservedViewportGeometryRef.current = nextGeometry;
      }
      if (historyStartPrependAnchorActiveRef.current) {
        applyHistoryStartPrependAnchor();
      }
      if (historyStartPaginationStateRef.current.status === "settling") {
        scheduleHistoryStartPrependSettle();
      }
      updateScrollMetrics();
      evaluateHistoryStart();
      if (!followOutputRef.current) {
        return;
      }
      scheduleStickToBottom();
    });
    observer.observe(scrollContainer);
    if (contentNode) {
      observer.observe(contentNode);
    }
    return () => {
      observer.disconnect();
    };
  }, [
    applyHistoryStartPrependAnchor,
    evaluateHistoryStart,
    isActive,
    scheduleVirtualRowMeasure,
    restoreReadingAnchor,
    rowVirtualizer,
    reportReadingPosition,
    scheduleHistoryStartPrependSettle,
    scheduleStickToBottom,
    updateScrollMetrics,
  ]);

  useLayoutEffect(() => {
    if (!isActive) {
      return;
    }
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) {
      return;
    }

    const markUpwardViewportInput = () => {
      markUpwardInputEvidence();
      if (scrollContainer.scrollTop <= USER_SCROLL_DELTA_EPSILON) {
        rearmHistoryStartFromUserIntent();
      }
    };
    const handleWheel = (event: WheelEvent) => {
      if (
        !event.ctrlKey &&
        event.deltaY < 0 &&
        !canNestedScrollerConsumeUpwardInput(event.target, scrollContainer)
      ) {
        markUpwardViewportInput();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isUpwardViewportScrollKey(event)) {
        return;
      }
      if (canNestedScrollerConsumeUpwardInput(event.target, scrollContainer)) {
        return;
      }
      markUpwardViewportInput();
    };
    const handlePointerDown = (event: PointerEvent) => {
      clearMouseScrollGesture();
      if (
        event.pointerType !== "mouse" ||
        !event.isPrimary ||
        (event.button !== 0 && event.button !== 1) ||
        isEditableEventTarget(event.target)
      ) {
        return;
      }
      if (event.button === 0) {
        if (isVerticalScrollbarGutterPress(event, scrollContainer)) {
          mouseScrollGestureRef.current = { kind: "scrollbar", pointerId: event.pointerId };
        }
        return;
      }
      mouseScrollGestureRef.current = {
        kind: "autoscroll",
        pointerId: event.pointerId,
        lastClientY: event.clientY,
        hasUpwardEvidence: false,
        evidenceExpiryFrame: null,
      };
    };
    const handlePointerMove = (event: PointerEvent) => {
      const gesture = mouseScrollGestureRef.current;
      if (!gesture || gesture.kind !== "autoscroll" || gesture.pointerId !== event.pointerId) {
        return;
      }
      if (event.clientY < gesture.lastClientY - USER_SCROLL_DELTA_EPSILON) {
        gesture.hasUpwardEvidence = true;
        if (gesture.evidenceExpiryFrame !== null) {
          window.cancelAnimationFrame(gesture.evidenceExpiryFrame);
        }
        gesture.evidenceExpiryFrame = window.requestAnimationFrame(() => {
          if (mouseScrollGestureRef.current === gesture) {
            mouseScrollGestureRef.current = null;
          }
        });
      }
      gesture.lastClientY = event.clientY;
    };
    const handlePointerEnd = (event: PointerEvent) => {
      const gesture = mouseScrollGestureRef.current;
      if (gesture?.pointerId === event.pointerId && gesture.kind === "scrollbar") {
        clearMouseScrollGesture();
      }
    };
    const handlePointerCancel = (event: PointerEvent) => {
      if (mouseScrollGestureRef.current?.pointerId === event.pointerId) {
        clearMouseScrollGesture();
      }
    };
    const handleTouchStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touch) {
        return;
      }
      lastTouchClientYRef.current = touch.clientY;
    };
    const handleTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touch) {
        return;
      }
      const previousTouchY = lastTouchClientYRef.current;
      if (
        previousTouchY !== null &&
        touch.clientY > previousTouchY + 1 &&
        !canNestedScrollerConsumeUpwardInput(event.target, scrollContainer)
      ) {
        markUpwardViewportInput();
      }
      lastTouchClientYRef.current = touch.clientY;
    };
    const handleTouchEnd = () => {
      lastTouchClientYRef.current = null;
    };

    scrollContainer.addEventListener("scroll", handleDomScroll, { passive: true });
    scrollContainer.addEventListener("wheel", handleWheel, { passive: true });
    scrollContainer.addEventListener("keydown", handleKeyDown, { passive: true });
    scrollContainer.addEventListener("pointerdown", handlePointerDown, { passive: true });
    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerup", handlePointerEnd, { passive: true });
    window.addEventListener("pointercancel", handlePointerCancel, { passive: true });
    window.addEventListener("blur", clearMouseScrollGesture);
    scrollContainer.addEventListener("touchstart", handleTouchStart, { passive: true });
    scrollContainer.addEventListener("touchmove", handleTouchMove, { passive: true });
    scrollContainer.addEventListener("touchend", handleTouchEnd, { passive: true });
    scrollContainer.addEventListener("touchcancel", handleTouchEnd, { passive: true });

    return () => {
      scrollContainer.removeEventListener("scroll", handleDomScroll);
      scrollContainer.removeEventListener("wheel", handleWheel);
      scrollContainer.removeEventListener("keydown", handleKeyDown);
      scrollContainer.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerEnd);
      window.removeEventListener("pointercancel", handlePointerCancel);
      window.removeEventListener("blur", clearMouseScrollGesture);
      scrollContainer.removeEventListener("touchstart", handleTouchStart);
      scrollContainer.removeEventListener("touchmove", handleTouchMove);
      scrollContainer.removeEventListener("touchend", handleTouchEnd);
      scrollContainer.removeEventListener("touchcancel", handleTouchEnd);
      clearUpwardInputEvidence();
    };
  }, [
    clearMouseScrollGesture,
    clearUpwardInputEvidence,
    handleDomScroll,
    isActive,
    markUpwardInputEvidence,
    rearmHistoryStartFromUserIntent,
  ]);

  useEffect(() => {
    const handle: StreamViewportHandle = {
      scrollToBottom: (reason) => {
        setFollowOutput(true);
        if (reason === "message-sent") {
          scheduleStickToBottom();
        } else {
          forceStickToBottom();
        }
      },
      prepareForViewportChange: () => {
        if (!followOutputRef.current) {
          return;
        }
        scheduleStickToBottom();
      },
      scrollToMessage,
    };
    viewportRef.current = handle;
    return () => {
      if (viewportRef.current === handle) {
        viewportRef.current = null;
      }
      cancelPendingStickToBottom();
    };
  }, [
    cancelPendingStickToBottom,
    forceStickToBottom,
    scheduleStickToBottom,
    scrollToMessage,
    viewportRef,
  ]);

  const contentContainerStyle = useMemo((): CSSProperties => {
    return {
      display: "flex",
      flexDirection: "column",
      minHeight: "100%",
      paddingTop: CONTENT_PADDING_TOP_PX,
      paddingBottom: 16,
      paddingLeft: isMobileBreakpoint ? 8 : 16,
      paddingRight: isMobileBreakpoint ? 8 : 16,
      boxSizing: "border-box",
    };
  }, [isMobileBreakpoint]);
  const scrollContainerStyle = useMemo((): CSSProperties => {
    const overlayScrollbarEnabled = scrollEnabled && !isMobileBreakpoint;
    return {
      width: "100%",
      height: "100%",
      overflowX: "hidden",
      overflowY: scrollEnabled ? "auto" : "hidden",
      overscrollBehaviorY: "contain",
      // The history/virtualizer controllers own scroll compensation.
      overflowAnchor: "none",
      scrollbarWidth: overlayScrollbarEnabled ? "none" : undefined,
    };
  }, [isMobileBreakpoint, scrollEnabled]);
  const viewportStyle = useMemo(
    (): CSSProperties => ({
      position: "relative",
      flex: 1,
      minWidth: 0,
      minHeight: 0,
    }),
    [],
  );
  const virtualSpace = useMemo(
    () => ({ ...virtualSpaceStyle, height: shouldUseVirtualizer ? virtualTotalSize : 0 }),
    [shouldUseVirtualizer, virtualTotalSize],
  );
  const rows = useMemo(() => {
    // One keyed sibling list. A row changing lanes updates its geometry, not
    // its identity, even when a live row is confirmed or history first splits.
    const result = [];
    for (const { index, start } of virtualRows) {
      const item = segments.historyVirtualized[index];
      if (!item) continue;
      const measuredHeight =
        item.kind === "assistant_message" ? rowVirtualizer.itemSizeCache.get(item.id) : undefined;
      result.push(
        <div
          key={item.id}
          data-index={index}
          data-history-row-id={item.id}
          ref={observeVirtualRow}
          style={renderVirtualRowStyle(start, measuredHeight)}
        >
          <StreamRowContent
            item={item}
            index={index}
            items={segments.historyVirtualized}
            renderRow={renderHistoryVirtualizedRow}
          />
        </div>,
      );
    }
    const append = (
      items: StreamRenderInput["segments"]["historyMounted"],
      renderRow: StreamRenderInput["renderers"]["renderHistoryMountedRow"],
      revision?: unknown,
    ) => {
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        result.push(
          <div key={item.id} data-history-row-id={item.id} style={streamRowStyle}>
            <StreamRowContent
              item={item}
              index={index}
              items={items}
              renderRow={renderRow}
              revision={revision}
            />
          </div>,
        );
      }
    };
    append(segments.historyMounted, renderHistoryMountedRow);
    append(segments.liveHead, renderLiveHeadRow, liveHeadRowRevision);
    return result;
  }, [
    liveHeadRowRevision,
    observeVirtualRow,
    renderHistoryMountedRow,
    renderHistoryVirtualizedRow,
    renderLiveHeadRow,
    rowVirtualizer,
    segments.historyMounted,
    segments.historyVirtualized,
    segments.liveHead,
    virtualRows,
  ]);
  const liveAuxiliary = useMemo(() => {
    return renderLiveAuxiliary();
  }, [renderLiveAuxiliary]);
  const historyStartSlot = useMemo(() => {
    const isLoadingOperation = isHistoryStartLoadingOperation(historyStartPaginationState);
    return (
      <div style={historyStartSlotStyle} data-testid="older-history-slot">
        {isLoadingOperation ? (
          <div data-testid="load-older-history-spinner">
            <ThemedLoadingSpinner size="small" uniProps={foregroundMutedColorMapping} />
          </div>
        ) : null}
      </div>
    );
  }, [historyStartPaginationState]);
  const shouldRenderEmpty =
    !boundary.hasMountedHistory &&
    !boundary.hasVirtualizedHistory &&
    !boundary.hasLiveHead &&
    !liveAuxiliary;

  return (
    <div style={viewportStyle}>
      <div
        ref={handleScrollContainerRef}
        data-testid="agent-chat-scroll"
        data-overlay-scrollbar={scrollEnabled && !isMobileBreakpoint ? "true" : undefined}
        id={`agent-chat-scroll-${shouldUseVirtualizer ? "web-dom-virtualized" : "web-dom-scroll"}`}
        style={scrollContainerStyle}
      >
        <div ref={handleContentRef} style={contentContainerStyle}>
          {historyStartSlot}
          <div ref={streamRowsRef} style={streamRowsStyle}>
            <div aria-hidden="true" data-testid="virtual-history-space" style={virtualSpace} />
            {rows}
          </div>
          {liveAuxiliary}
          {shouldRenderEmpty ? listEmptyComponent : null}
        </div>
      </div>
      {scrollEnabled && !isMobileBreakpoint ? (
        <DomOverlayScrollbar
          scrollContainerRef={scrollContainerRef}
          onUserScrollUp={stopFollowingOutputFromUserIntent}
        />
      ) : null}
    </div>
  );
}

export function createWebStreamStrategy(input: CreateWebStreamStrategyInput): StreamStrategy {
  return createStreamStrategy({
    render: (renderInput) => (
      <WebStreamViewport
        key={renderInput.agentId}
        {...renderInput}
        isMobileBreakpoint={input.isMobileBreakpoint}
      />
    ),
    orderTailReverse: false,
    orderHeadReverse: false,
    assistantTurnTraversalStep: -1,
    edgeSlot: "footer",
    historyLiveBoundaryEdge: "last",
    liveHeadHistoryBoundaryEdge: "first",
    frameChildOrder: "content-then-footer",
    flatListInverted: false,
    overlayScrollbarInverted: false,
    maintainVisibleContentPosition: undefined,
    bottomAnchorTransportBehavior: {
      verificationDelayFrames: 0,
      verificationRetryMode: "rescroll",
    },
    disableParentScrollOnInlineDetailsExpansion: false,
    anchorBottomOnContentSizeChange: true,
    animateManualScrollToBottom: false,
    useVirtualizedList: false,
    isNearBottom: (inputMetrics) => {
      const distanceFromBottom = Math.max(
        0,
        inputMetrics.contentHeight - (inputMetrics.offsetY + inputMetrics.viewportHeight),
      );
      return distanceFromBottom <= inputMetrics.threshold;
    },
    getBottomOffset: (metrics) => Math.max(0, metrics.contentHeight - metrics.viewportHeight),
  });
}
