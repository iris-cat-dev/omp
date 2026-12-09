import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Pressable, Text, View, type GestureResponderEvent } from "react-native";
import { useTranslation } from "react-i18next";
import { Archive, Bot, Square, Unlink } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  ComposerTrackActions,
  ComposerTrackMark,
  ComposerTrackPill,
  ComposerTrackRow,
} from "@/composer/tracks";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative } from "@/constants/platform";
import type { Theme } from "@/styles/theme";
import type { SubagentRow } from "./select";
import type { ArchiveFinishedStatus } from "./use-archive-finished";
import {
  buildSubagentPillPresentation,
  buildSubagentRowPresentationData,
  countFinishedSubagents,
  sortWorkingSubagentsFirst,
} from "./track-presentation";

const ThemedArchive = withUnistyles(Archive);
const ThemedStop = withUnistyles(Square);
const ThemedUnlink = withUnistyles(Unlink);
const ThemedBot = withUnistyles(Bot);

const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const foregroundMutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});

export interface SubagentsTrackProps {
  rows: SubagentRow[];
  onOpenSubagent: (id: string) => void;
  onOpenProviderSubagent: (parentAgentId: string, subagentId: string) => void;
  onStopSubagent: (id: string) => Promise<void>;
  onStopProviderSubagent: (parentAgentId: string, subagentId: string) => Promise<void>;
  onArchiveSubagent: (id: string) => void;
  onArchiveFinished?: () => void;
  archiveFinishedStatus?: ArchiveFinishedStatus;
  onDetachSubagent?: (id: string) => void;
}

const IDLE_ARCHIVE_FINISHED_STATUS: ArchiveFinishedStatus = { kind: "idle" };

const ROW_ICON_SIZE = 14;

export function SubagentsTrack({
  rows,
  onOpenSubagent,
  onOpenProviderSubagent,
  onStopSubagent,
  onStopProviderSubagent,
  onArchiveSubagent,
  onArchiveFinished,
  archiveFinishedStatus = IDLE_ARCHIVE_FINISHED_STATUS,
  onDetachSubagent,
}: SubagentsTrackProps): ReactElement | null {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const icon = useMemo(() => <ThemedBot size={16} uniProps={foregroundMutedColorMapping} />, []);
  const orderedRows = useMemo(() => sortWorkingSubagentsFirst(rows), [rows]);

  const isArchivingFinished = archiveFinishedStatus.kind === "archiving";
  const isArchiveFinishedFailed = archiveFinishedStatus.kind === "failed";
  if (rows.length === 0 && !isArchivingFinished && !isArchiveFinishedFailed) {
    return null;
  }

  const pill = buildSubagentPillPresentation(t, rows);
  const finishedCount = countFinishedSubagents(rows);
  const showArchiveFinished = finishedCount > 0 || isArchivingFinished || isArchiveFinishedFailed;
  const canArchiveFinished = showArchiveFinished && onArchiveFinished;
  const actionSlots = rows.some((row) => row.kind === "paseo") ? (onDetachSubagent ? 3 : 2) : 1;

  return (
    <ComposerTrackPill
      testID="subagents-track-header"
      segments={pill.segments}
      accessibilityLabel={pill.accessibilityLabel}
      panelTitle={t("subagents.title")}
      panelMaxHeight={500}
      icon={icon}
    >
      {!isCompact || canArchiveFinished ? (
        <ComposerTrackActions divided={rows.length > 0}>
          <View style={styles.panelHeader}>
            {!isCompact ? (
              <Text accessibilityRole="header" style={styles.panelTitle} numberOfLines={1}>
                {t("subagents.title")}
              </Text>
            ) : null}
            {canArchiveFinished ? (
              <ArchiveFinishedRow
                status={archiveFinishedStatus}
                disabled={isArchivingFinished}
                onPress={canArchiveFinished}
              />
            ) : null}
          </View>
        </ComposerTrackActions>
      ) : null}
      {orderedRows.map((row) => (
        <SubagentsTrackRow
          key={
            row.kind === "provider" ? `provider:${row.parentAgentId}:${row.id}` : `paseo:${row.id}`
          }
          row={row}
          isCompact={isCompact}
          actionSlots={actionSlots}
          onOpenSubagent={onOpenSubagent}
          onOpenProviderSubagent={onOpenProviderSubagent}
          onStopSubagent={onStopSubagent}
          onStopProviderSubagent={onStopProviderSubagent}
          onArchiveSubagent={onArchiveSubagent}
          onDetachSubagent={onDetachSubagent}
        />
      ))}
    </ComposerTrackPill>
  );
}

/**
 * Keep the bulk action in the header so selecting it cannot be mistaken for a task row.
 */
function ArchiveFinishedRow({
  status,
  disabled,
  onPress,
}: {
  status: ArchiveFinishedStatus;
  disabled: boolean;
  onPress: () => void;
}): ReactElement {
  const { t } = useTranslation();

  const renderRow = useCallback(
    ({ active }: { active: boolean }) => (
      <>
        <ThemedArchive
          size={ROW_ICON_SIZE}
          uniProps={active ? foregroundColorMapping : foregroundMutedColorMapping}
        />
        <Text style={styles.metadataText} numberOfLines={1}>
          {t("subagents.archiveFinishedAction")}
        </Text>
        {status.kind === "archiving" ? (
          <Text style={styles.rowTrailing} testID="subagents-track-archive-progress">
            {status.completedCount}/{status.totalCount}
          </Text>
        ) : null}
        {status.kind === "failed" ? (
          <Text style={styles.rowTrailing} testID="subagents-track-archive-failed">
            {t("subagents.archiveFinishedRetry", {
              failed: status.failedCount,
              total: status.totalCount,
            })}
          </Text>
        ) : null}
      </>
    ),
    [status, t],
  );

  return (
    <ComposerTrackRow
      accessibilityLabel={t("subagents.archiveFinishedAction")}
      testID="subagents-track-archive-finished"
      disabled={disabled}
      // Progress and the retry count land on this row, so the panel is where the result of
      // pressing it shows up. Dismissing would hide the thing the press produces.
      closeOnSelect={false}
      onPress={onPress}
    >
      {renderRow}
    </ComposerTrackRow>
  );
}

interface SubagentsTrackRowProps {
  row: SubagentRow;
  isCompact: boolean;
  actionSlots: 1 | 2 | 3;
  onOpenSubagent: (id: string) => void;
  onOpenProviderSubagent: (parentAgentId: string, subagentId: string) => void;
  onStopSubagent: (id: string) => Promise<void>;
  onStopProviderSubagent: (parentAgentId: string, subagentId: string) => Promise<void>;
  onArchiveSubagent: (id: string) => void;
  onDetachSubagent?: (id: string) => void;
}

function SubagentsTrackRow({
  row,
  isCompact,
  actionSlots,
  onOpenSubagent,
  onOpenProviderSubagent,
  onStopSubagent,
  onStopProviderSubagent,
  onArchiveSubagent,
  onDetachSubagent,
}: SubagentsTrackRowProps): ReactElement {
  const { t } = useTranslation();
  const {
    label: displayLabel,
    status,
    statusBucket,
    role,
    model,
  } = useMemo(() => buildSubagentRowPresentationData(t, row), [row, t]);
  const mark = row.status === "canceled" || row.status === "closed" ? null : statusBucket;
  const handlePress = useCallback(() => {
    if (row.kind === "provider") {
      onOpenProviderSubagent(row.parentAgentId, row.id);
    } else {
      onOpenSubagent(row.id);
    }
  }, [onOpenProviderSubagent, onOpenSubagent, row]);
  const handleArchivePress = useCallback(() => {
    onArchiveSubagent(row.id);
  }, [onArchiveSubagent, row.id]);
  const handleDetachPress = useCallback(() => {
    onDetachSubagent?.(row.id);
  }, [onDetachSubagent, row.id]);
  const [isStopping, setIsStopping] = useState(false);
  const stoppingRef = useRef(false);
  const stopGeneration = useRef(0);
  const runVersion = row.kind === "provider" ? row.runVersion : undefined;
  useEffect(() => {
    stopGeneration.current += 1;
    stoppingRef.current = false;
    setIsStopping(false);
  }, [row.status, runVersion]);
  const canStop =
    row.status === "running" && (row.kind === "paseo" || row.provider !== "antigravity");
  const handleStopPress = useCallback(() => {
    if (!canStop || stoppingRef.current) return;
    stoppingRef.current = true;
    setIsStopping(true);
    const generation = stopGeneration.current;
    let request: Promise<void>;
    try {
      request =
        row.kind === "provider"
          ? onStopProviderSubagent(row.parentAgentId, row.id)
          : onStopSubagent(row.id);
    } catch {
      stoppingRef.current = false;
      setIsStopping(false);
      return;
    }
    void request
      .catch(() => undefined)
      .finally(() => {
        if (generation !== stopGeneration.current) return;
        stoppingRef.current = false;
        setIsStopping(false);
      });
  }, [canStop, onStopProviderSubagent, onStopSubagent, row]);
  const actionsAlwaysVisible = isNative || isCompact;

  const renderRow = useCallback(
    ({ active }: { active: boolean }) => {
      const details = (
        <View style={isCompact ? styles.detailsCompact : styles.detailsDesktop}>
          {role ? (
            <View style={isCompact ? styles.roleChipCompact : styles.roleChip}>
              <Text style={styles.roleLabel} numberOfLines={1}>
                {role}
              </Text>
            </View>
          ) : null}
          <Text style={styles.modelLabel} numberOfLines={1}>
            {model}
          </Text>
        </View>
      );
      return (
        <>
          <View style={styles.rowContent}>
            <View style={styles.rowCopy}>
              <Text style={styles.rowTask} numberOfLines={2}>
                {displayLabel}
              </Text>
              <View style={styles.rowSecondary}>
                <View style={styles.rowStatus}>
                  <ComposerTrackMark bucket={mark} />
                  <Text style={styles.metadataText} numberOfLines={1}>
                    {status}
                  </Text>
                </View>
                {isCompact ? details : null}
              </View>
            </View>
            {isCompact ? null : details}
          </View>
          <SubagentRowActions
            rowId={row.id}
            displayLabel={displayLabel}
            visible={actionsAlwaysVisible || active}
            actionSlots={isCompact ? undefined : actionSlots}
            onStopPress={canStop ? handleStopPress : undefined}
            isStopping={isStopping}
            onDetachPress={row.kind === "paseo" && onDetachSubagent ? handleDetachPress : undefined}
            onArchivePress={row.kind === "paseo" ? handleArchivePress : undefined}
          />
        </>
      );
    },
    [
      actionSlots,
      actionsAlwaysVisible,
      canStop,
      displayLabel,
      handleArchivePress,
      handleStopPress,
      isCompact,
      mark,
      isStopping,
      handleDetachPress,
      model,
      onDetachSubagent,
      role,
      row.kind,
      row.id,
      status,
    ],
  );

  return (
    <ComposerTrackRow
      accessibilityLabel={
        role
          ? `${displayLabel}, ${status}, ${role}, ${model}`
          : `${displayLabel}, ${status}, ${model}`
      }
      testID={`subagents-track-row-${row.id}`}
      onPress={handlePress}
    >
      {renderRow}
    </ComposerTrackRow>
  );
}

function SubagentRowActions({
  rowId,
  displayLabel,
  visible,
  actionSlots,
  onStopPress,
  isStopping,
  onDetachPress,
  onArchivePress,
}: {
  rowId: string;
  displayLabel: string;
  visible: boolean;
  actionSlots?: 1 | 2 | 3;
  onDetachPress?: () => void;
  onStopPress?: () => void;
  isStopping: boolean;
  onArchivePress?: () => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <View
      style={[
        styles.actionCluster,
        actionSlots === 3
          ? styles.threeActions
          : actionSlots === 2
            ? styles.twoActions
            : actionSlots === 1
              ? styles.oneAction
              : undefined,
      ]}
      pointerEvents={visible ? "auto" : "none"}
    >
      {onStopPress ? (
        <SubagentActionButton
          accessibilityLabel={t(isStopping ? "subagents.stoppingAction" : "subagents.stopAction", {
            label: displayLabel,
          })}
          testID={`subagents-track-stop-${rowId}`}
          tooltipLabel={t(isStopping ? "subagents.stoppingTooltip" : "subagents.stopTooltip")}
          icon="stop"
          visible={visible}
          onPress={onStopPress}
        />
      ) : null}
      {onDetachPress ? (
        <SubagentActionButton
          accessibilityLabel={t("subagents.detachAction", { label: displayLabel })}
          testID={`subagents-track-detach-${rowId}`}
          tooltipLabel={t("subagents.detachTooltip")}
          icon="detach"
          visible={visible}
          onPress={onDetachPress}
        />
      ) : null}
      {onArchivePress ? (
        <SubagentActionButton
          accessibilityLabel={t("subagents.archiveAction", { label: displayLabel })}
          testID={`subagents-track-archive-${rowId}`}
          tooltipLabel={t("subagents.archiveTooltip")}
          icon="archive"
          visible={visible}
          onPress={onArchivePress}
        />
      ) : null}
    </View>
  );
}

type SubagentActionIcon = "archive" | "detach" | "stop";

function renderSubagentActionIcon(icon: SubagentActionIcon, isActive: boolean): ReactElement {
  const uniProps = isActive ? foregroundColorMapping : foregroundMutedColorMapping;
  if (icon === "detach") {
    return <ThemedUnlink size={ROW_ICON_SIZE} uniProps={uniProps} />;
  }
  if (icon === "stop") {
    return <ThemedStop size={ROW_ICON_SIZE} uniProps={uniProps} />;
  }
  return <ThemedArchive size={ROW_ICON_SIZE} uniProps={uniProps} />;
}

function SubagentActionButton({
  accessibilityLabel,
  testID,
  tooltipLabel,
  icon,
  visible,
  onPress,
}: {
  accessibilityLabel: string;
  testID: string;
  tooltipLabel: string;
  icon: SubagentActionIcon;
  visible: boolean;
  onPress: () => void;
}): ReactElement {
  const [focused, setFocused] = useState(false);
  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      onPress();
    },
    [onPress],
  );
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
          testID={testID}
          onPress={handlePress}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={[styles.actionButton, !visible && !focused && styles.actionHidden]}
          hitSlop={8}
        >
          {({ hovered, pressed }) => renderSubagentActionIcon(icon, hovered || pressed || focused)}
        </Pressable>
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <Text style={styles.tooltipText}>{tooltipLabel}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

const styles = StyleSheet.create((theme) => ({
  panelHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingStart: theme.spacing[4],
    paddingEnd: theme.spacing[1],
    minHeight: 36,
  },
  panelTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  rowContent: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[4],
    paddingStart: theme.spacing[1],
    paddingVertical: theme.spacing[1],
  },
  rowCopy: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  rowTask: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  rowSecondary: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minWidth: 0,
  },
  rowStatus: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    gap: theme.spacing[1.5],
  },
  metadataText: {
    fontSize: theme.fontSize.sm,
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
  },
  detailsDesktop: {
    alignItems: "flex-end",
    gap: theme.spacing[0.5],
    maxWidth: "38%",
  },
  detailsCompact: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  roleChip: {
    maxWidth: "100%",
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.full,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[0.5],
  },
  roleChipCompact: {
    maxWidth: "60%",
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.full,
    paddingHorizontal: theme.spacing[1.5],
  },
  roleLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  modelLabel: {
    flexShrink: 1,
    minWidth: 0,
    maxWidth: "100%",
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  rowTrailing: {
    flexShrink: 0,
    maxWidth: "50%",
    minWidth: 0,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  actionCluster: {
    flexShrink: 0,
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  oneAction: { minWidth: ROW_ICON_SIZE + theme.spacing[1] * 2 },
  twoActions: { minWidth: ROW_ICON_SIZE * 2 + theme.spacing[1] * 5 },
  threeActions: { minWidth: ROW_ICON_SIZE * 3 + theme.spacing[1] * 8 },
  // Opacity reserves the action slot and keeps it reachable by keyboard.
  actionHidden: {
    opacity: 0,
  },
  actionButton: {
    padding: theme.spacing[1],
    alignItems: "center",
    justifyContent: "center",
  },
  tooltipText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
}));
