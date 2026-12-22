import React, { memo, useCallback, useMemo, type ReactNode } from "react";
import { Clock3 } from "lucide-react-native";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { MAX_CONTENT_WIDTH } from "@/constants/layout";
import { SPACING, type Theme } from "@/styles/theme";
import type { TurnTiming } from "@/timeline/turn-time";
import { TurnFileChanges } from "./turn-file-changes-bar";
import { TurnStatsSummary } from "./turn-stats-summary";
import type { TurnTokenStats } from "./turn-token-stats";
import { formatTokenCount } from "./turn-token-stats";
import type { PluginTurnMetricProps } from "@omp-desktop/plugin";
import { TurnMetrics } from "@/plugins/turn-metrics";
import type { StreamItem } from "@/types/stream";
import {
  collectAssistantResponseContentForStreamRenderStrategy,
  type StreamStrategy,
} from "./strategy";
import { resolveAssistantTurnForkBoundary, type AssistantTurnForkBoundary } from "./turn-boundary";
import {
  AssistantTurnFooter,
  LiveElapsed,
  ShimmerText,
  STREAM_METADATA_FONT_SIZE,
} from "@/components/message";
import type { TurnFooterHost } from "./layout";
import { SyncedLoader } from "@/components/synced-loader";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useSettings } from "@/hooks/use-settings";
import { useContainerWidthBelow } from "@/hooks/use-container-width";

const ThemedClock = withUnistyles(Clock3);
const mutedIconColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const ThemedSyncedLoader = withUnistyles(SyncedLoader);
const workingIndicatorColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });
export const TURN_FOOTER_BOTTOM_SPACING = SPACING[8];
const COMPACT_COMPLETED_FOOTER_WIDTH = 360;

export type TurnContentStrategy = StreamStrategy;
export type AssistantTurnForkHandler = (input: {
  boundary: AssistantTurnForkBoundary;
}) => Promise<void> | void;

export const TurnFooter = memo(function TurnFooter({
  isRunning,
  inFlightTurnStartedAt,
  metricProps,
  statusMessage,
  host,
  strategy,
  supportsTimelineCursor,
  turnTokenStats,
  onOpenFile,
  workspaceRoot,
  localDaemon,
  onForkAssistantTurn,
}: {
  isRunning: boolean;
  inFlightTurnStartedAt: Date | null;
  metricProps: PluginTurnMetricProps;
  statusMessage?: string;
  host: TurnFooterHost | null;
  strategy: TurnContentStrategy;
  supportsTimelineCursor: boolean;
  turnTokenStats?: TurnTokenStats | null;
  onOpenFile?: (path: string) => void;
  workspaceRoot?: string;
  localDaemon?: boolean;
  onForkAssistantTurn?: AssistantTurnForkHandler;
}) {
  if (isRunning) {
    return (
      <TurnFooterRow>
        <RunningTurnFooter
          inFlightTurnStartedAt={inFlightTurnStartedAt}
          metricProps={metricProps}
          workingMessage={statusMessage}
        />
      </TurnFooterRow>
    );
  }
  const outcome = statusMessage ? (
    <Text testID="turn-outcome" style={stylesheet.workingMessage}>
      {statusMessage}
    </Text>
  ) : null;
  if (!host) {
    // A turn can fail or be stopped before the first assistant message.
    return outcome ? (
      <TurnFooterRow>
        <View style={stylesheet.turnFooterSlot}>{outcome}</View>
      </TurnFooterRow>
    ) : null;
  }
  return (
    <CompletedTurnFooterRow
      outcome={outcome}
      strategy={strategy}
      items={host.items}
      rawItems={host.rawItems}
      timing={host.timing}
      startIndex={host.startIndex}
      supportsTimelineCursor={supportsTimelineCursor}
      turnTokenStats={turnTokenStats}
      metricProps={metricProps}
      onOpenFile={onOpenFile}
      workspaceRoot={workspaceRoot}
      localDaemon={localDaemon}
      onForkAssistantTurn={onForkAssistantTurn}
    />
  );
});

export const CompletedTurnFooterRow = memo(function CompletedTurnFooterRow({
  outcome,
  strategy,
  items,
  rawItems,
  timing,
  startIndex,
  supportsTimelineCursor,
  turnTokenStats,
  metricProps,
  onOpenFile,
  workspaceRoot,
  localDaemon,
  onForkAssistantTurn,
}: {
  outcome?: ReactNode;
  strategy: TurnContentStrategy;
  items: StreamItem[];
  rawItems?: StreamItem[] | null;
  timing?: TurnTiming;
  startIndex: number;
  supportsTimelineCursor: boolean;
  turnTokenStats?: TurnTokenStats | null;
  metricProps?: PluginTurnMetricProps;
  onOpenFile?: (path: string) => void;
  workspaceRoot?: string;
  localDaemon?: boolean;
  onForkAssistantTurn?: AssistantTurnForkHandler;
}) {
  const showTurnFileChanges = useSettings((settings) => settings.showTurnFileChanges);
  const { onLayout, isBelow: compact } = useContainerWidthBelow(COMPACT_COMPLETED_FOOTER_WIDTH, {
    initialIsBelow: false,
  });
  const getContent = useCallback(
    () => collectAssistantResponseContentForStreamRenderStrategy({ strategy, items, startIndex }),
    [strategy, items, startIndex],
  );
  const boundary = useMemo(
    () => resolveAssistantTurnForkBoundary({ items, startIndex, supportsTimelineCursor }),
    [items, startIndex, supportsTimelineCursor],
  );
  const handleFork = useCallback(() => {
    if (boundary) return onForkAssistantTurn?.({ boundary });
  }, [boundary, onForkAssistantTurn]);
  const fileChanges = useMemo(
    () =>
      showTurnFileChanges ? (
        <TurnFileChanges
          items={items}
          rawItems={rawItems}
          startIndex={startIndex}
          onOpenFile={onOpenFile}
          workspaceRoot={workspaceRoot}
          localDaemon={localDaemon}
          compact={compact}
        />
      ) : null,
    [
      showTurnFileChanges,
      items,
      rawItems,
      startIndex,
      onOpenFile,
      workspaceRoot,
      localDaemon,
      compact,
    ],
  );
  const statistics = useMemo(
    () => (
      <>
        {outcome}
        <TurnStatsSummary
          durationMs={timing?.durationMs}
          completedAt={timing?.completedAt}
          tokenTotalLabel={turnTokenStats ? formatTokenCount(turnTokenStats.totalTokens) : null}
          metricProps={metricProps}
          compact={compact}
        />
      </>
    ),
    [outcome, timing, turnTokenStats, metricProps, compact],
  );

  return (
    <TurnFooterRow>
      <View
        style={stylesheet.completedTurnFooterSlot}
        onLayout={onLayout}
        testID="completed-turn-footer"
      >
        <AssistantTurnFooter
          getContent={getContent}
          onFork={boundary && onForkAssistantTurn ? handleFork : undefined}
          fileChanges={fileChanges}
          statistics={statistics}
        />
      </View>
    </TurnFooterRow>
  );
});

const WorkingIndicator = memo(function WorkingIndicator({
  inFlightTurnStartedAt = null,
  metricProps,
  workingMessage,
}: {
  inFlightTurnStartedAt?: Date | null;
  metricProps: PluginTurnMetricProps;
  workingMessage?: string;
}) {
  const active = useRetainedPanelActive();
  return (
    <View style={stylesheet.turnFooterContent}>
      <View style={stylesheet.workingLoader}>
        <ThemedSyncedLoader size={14} uniProps={workingIndicatorColorMapping} />
      </View>
      {workingMessage ? (
        <ShimmerText
          label={workingMessage}
          style={stylesheet.workingMessage}
          testID="turn-working-message"
        />
      ) : null}
      {inFlightTurnStartedAt ? (
        <View style={stylesheet.workingMetric}>
          <ThemedClock size={13} uniProps={mutedIconColorMapping} aria-hidden />
          <LiveElapsed
            startedAt={inFlightTurnStartedAt}
            active={active}
            style={stylesheet.workingElapsed}
            testID="turn-working-elapsed"
          />
        </View>
      ) : null}
      <TurnMetrics {...metricProps} />
    </View>
  );
});

function RunningTurnFooter({
  inFlightTurnStartedAt,
  metricProps,
  workingMessage,
}: {
  inFlightTurnStartedAt: Date | null;
  metricProps: PluginTurnMetricProps;
  workingMessage?: string;
}) {
  return (
    <View style={stylesheet.turnFooterSlot} testID="turn-working-indicator">
      <WorkingIndicator
        inFlightTurnStartedAt={inFlightTurnStartedAt}
        metricProps={metricProps}
        workingMessage={workingMessage}
      />
    </View>
  );
}

function TurnFooterRow({ children }: { children: ReactNode }) {
  const rowStyle = useMemo(() => [stylesheet.streamItemWrapper, stylesheet.turnFooterRow], []);
  return <View style={rowStyle}>{children}</View>;
}

const stylesheet = StyleSheet.create((theme) => ({
  streamItemWrapper: {
    width: "100%",
    maxWidth: MAX_CONTENT_WIDTH,
    alignSelf: "center",
    paddingHorizontal: theme.spacing[2],
  },
  turnFooterRow: {
    marginTop: theme.spacing[2] + 5,
  },
  completedTurnFooterSlot: {
    width: "100%",
    minHeight: 24,
    paddingBottom: TURN_FOOTER_BOTTOM_SPACING,
  },
  turnFooterSlot: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    maxWidth: "100%",
    minWidth: 0,
    flexShrink: 1,
    minHeight: 24,
    paddingBottom: TURN_FOOTER_BOTTOM_SPACING,
  },
  turnFooterContent: {
    height: 24,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: theme.spacing[3],
    maxWidth: "100%",
    minWidth: 0,
    flexShrink: 1,
  },
  workingMetric: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    flexShrink: 0,
  },
  workingElapsed: {
    color: theme.colors.foregroundMuted,
    fontSize: STREAM_METADATA_FONT_SIZE,
    fontVariant: ["tabular-nums"],
    flexShrink: 0,
  },
  workingLoader: {
    marginStart: -2,
    flexShrink: 0,
  },
  workingMessage: {
    color: theme.colors.foregroundMuted,
    fontSize: STREAM_METADATA_FONT_SIZE,
    textAlign: "auto",
    minWidth: 0,
    flexShrink: 1,
  },
}));
