import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { Gesture } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronRight,
  Crown,
  CircleAlert,
  History,
  PanelRightClose,
  Pause,
  Play,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Users,
} from "lucide-react-native";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type {
  TeamActivity,
  TeamMessage,
  TeamPhase,
  TeamView,
  TeamWorkerPhase,
  TeamWorkerView,
} from "@omp-desktop/protocol/agent-team";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { SidebarResizeHandle } from "@/components/sidebar-resize-handle";
import {
  SIDEBAR_RESIZE_ACTIVATION_OFFSET,
  SIDEBAR_RESIZE_FAIL_OFFSET,
} from "@/components/sidebar-resize-handle-layout";
import { StatusRing } from "@/components/status-ring";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import type { PendingPermission } from "@/types/shared";
import { toErrorMessage } from "@/utils/error-messages";
import { TeamInlineApprovalCard } from "./team-approval-inline";
import { TeamChannelPanel } from "./team-channel-panel";
import { TeamSetupEditor, type TeamSetupSource } from "./team-setup-form";
import { TeamMemberModel, TeamWorkerCard, type TeamMemberPresentation } from "./team-worker-views";
import { useTeamActivity, type TeamActivityState } from "./use-team-activity";
import type { TeamConnection, TeamControl } from "./use-agent-team";
import { teamWorkerDisplayName } from "./worker-name";

export type { TeamMemberPresentation };
export type TeamWorkbenchTab = "live" | "setup";

export const TEAM_WORKBENCH_DEFAULT_WIDTH = 420;
export const TEAM_WORKBENCH_MIN_WIDTH = 340;
export const TEAM_WORKBENCH_MAX_WIDTH = 620;
export const TEAM_WORKBENCH_MIN_PANE_WIDTH = 780;
const TEAM_MIN_CHAT_WIDTH = 360;
const SHEET_SNAP_POINTS = ["88%"];
const NO_WORKERS: readonly TeamWorkerView[] = [];
const EMPTY_PERMISSIONS: readonly PendingPermission[] = [];

const ThemedUsers = withUnistyles(Users);
const ThemedCrown = withUnistyles(Crown);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronRight = withUnistyles(ChevronRight);
const ThemedShieldCheck = withUnistyles(ShieldCheck);
const ThemedCircleAlert = withUnistyles(CircleAlert);
const primaryIconProps = (theme: Theme) => ({ color: theme.colors.primary });
const warningIconProps = (theme: Theme) => ({ color: theme.colors.statusWarning });
const mutedIconProps = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export interface TeamWorkerProgress {
  running: number;
  completed: number;
  total: number;
  failed: boolean;
  awaitingUser: number;
  awaitingLead: number;
  runningLabel: string | null;
  progressLabel: string;
}

function countTeamWorkers(workers: readonly TeamWorkerView[]) {
  let running = 0;
  let completed = 0;
  let failed = false;
  let awaitingUser = 0;
  let awaitingLead = 0;
  for (const { phase, approvalStage } of workers) {
    if (phase === "completed") completed += 1;
    if (phase === "failed" || phase === "blocked") failed = true;
    // Workers retain their running phase while an approval is pending.
    if (approvalStage === "human") awaitingUser += 1;
    else if (approvalStage === "lead") awaitingLead += 1;
    else if (phase === "running" || phase === "starting") running += 1;
  }
  return { running, completed, failed, awaitingUser, awaitingLead, total: workers.length };
}

export function useTeamProgress(cycle: TeamView["cycle"], live: boolean): TeamWorkerProgress {
  const { t } = useTranslation();
  const workers = cycle?.workers ?? NO_WORKERS;
  const counts = useMemo(() => countTeamWorkers(workers), [workers]);
  const { running, completed, total } = counts;
  const showRunning = live && total > 0 && (running > 0 || cycle?.phase === "running");
  return {
    ...counts,
    runningLabel: showRunning ? t("teamTrack.runningCount", { count: running }) : null,
    progressLabel: t("teamTrack.progress", { completed, total }),
  };
}

function groupWorkers(workers: readonly TeamWorkerView[]) {
  const rootIds = new Set<string>();
  for (const worker of workers) {
    if (!worker.parentWorkerId) rootIds.add(worker.id);
  }
  const roots: TeamWorkerView[] = [];
  const children = new Map<string, TeamWorkerView[]>();
  for (const worker of workers) {
    const parentId = worker.parentWorkerId;
    if (parentId && rootIds.has(parentId)) {
      const siblings = children.get(parentId);
      if (siblings) siblings.push(worker);
      else children.set(parentId, [worker]);
    } else {
      roots.push(worker);
    }
  }
  return roots.flatMap((root) =>
    [root, ...(children.get(root.id) ?? [])].map((worker) => ({
      worker,
      nested: worker !== root,
    })),
  );
}

function clampWorkbenchWidth(requested: number, containerWidth: number): number {
  const maxAllowed = Math.max(
    TEAM_WORKBENCH_MIN_WIDTH,
    Math.min(TEAM_WORKBENCH_MAX_WIDTH, containerWidth - TEAM_MIN_CHAT_WIDTH),
  );
  return Math.max(TEAM_WORKBENCH_MIN_WIDTH, Math.min(maxAllowed, Math.round(requested)));
}

function resolvePhaseTone(phase: TeamPhase) {
  if (phase === "running") return styles.phaseRunning;
  if (phase === "paused" || phase === "interrupted" || phase === "pausing") {
    return styles.phaseWarning;
  }
  if (phase === "completed") return styles.phaseSuccess;
  return styles.phaseMuted;
}

function resolveLeadStatusLabel(input: {
  cycle: TeamView["cycle"];
  liveLeadActive: boolean;
  cyclePhase: TeamPhase;
  t: (key: string) => string;
}): string {
  if (input.cyclePhase === "awaiting_user") return input.t("teamTrack.state.awaiting_user");
  if (
    input.cyclePhase === "running" &&
    !input.liveLeadActive &&
    input.cycle?.workers.some(({ phase }) => isWorkerStoppable(phase) || phase === "interrupted")
  ) {
    return input.t("teamTrack.leadWaiting");
  }
  if (input.liveLeadActive) return input.t("teamTrack.state.running");
  return input.t(`teamTrack.state.${input.cyclePhase}`);
}

function isWorkerStoppable(phase: TeamWorkerPhase): boolean {
  return (
    phase === "queued" ||
    phase === "starting" ||
    phase === "running" ||
    phase === "waiting_children"
  );
}

function HistoryCycleChip({
  number,
  active,
  isCurrent,
  onSelect,
}: {
  number: number;
  active: boolean;
  isCurrent: boolean;
  onSelect: (cycle: number | null) => void;
}) {
  const { t } = useTranslation();
  const accessibilityState = useMemo(() => ({ selected: active }), [active]);
  const handlePress = useCallback(
    () => onSelect(isCurrent ? null : number),
    [isCurrent, number, onSelect],
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      onPress={handlePress}
      style={[styles.historyChip, active ? styles.historyChipActive : null]}
      testID={`team-history-cycle-${number}`}
    >
      <Text style={[styles.historyChipText, active ? styles.historyChipTextActive : null]}>
        {isCurrent ? t("teamTrack.current") : t("teamTrack.cycle", { cycle: number })}
      </Text>
    </Pressable>
  );
}

function TeamLeadRow({
  cycle,
  lead,
  leadDisplayName,
  liveLead,
  isHistorical,
}: {
  cycle: TeamView["cycle"];
  lead?: TeamMemberPresentation;
  leadDisplayName: string;
  liveLead?: TeamMemberPresentation;
  isHistorical: boolean;
}) {
  const { t } = useTranslation();
  const liveLeadActive = Boolean(liveLead?.startedAt || liveLead?.workingIntent);
  const cyclePhase = cycle?.phase ?? "ready";
  const leadStatusText = resolveLeadStatusLabel({ cycle, liveLeadActive, cyclePhase, t });
  const waitingForReply = !isHistorical && cyclePhase === "awaiting_user";
  const canExpand = Boolean(lead) && !isHistorical;
  const [expanded, setExpanded] = useState(false);
  const toggleLead = useCallback(() => setExpanded((open) => !open), []);
  const Chevron = expanded ? ThemedChevronDown : ThemedChevronRight;
  const disclosureState = useMemo(() => ({ expanded }), [expanded]);
  return (
    <>
      <Pressable
        accessibilityRole={canExpand ? "button" : undefined}
        accessibilityState={canExpand ? disclosureState : undefined}
        disabled={!canExpand}
        onPress={toggleLead}
        style={styles.leadCard}
        testID="team-workbench-lead"
      >
        <View style={styles.workerHeaderRow}>
          <ThemedCrown size={15} uniProps={primaryIconProps} />
          <Text style={styles.leadCardTitle} numberOfLines={1}>
            {leadDisplayName}
          </Text>
          {leadDisplayName !== t("teamTrack.lead") ? (
            <Text style={styles.mutedText}>{t("teamTrack.lead")}</Text>
          ) : null}
          {liveLeadActive ? <StatusRing backdrop="surface0" /> : null}
          <Text style={styles.workerPhaseText} numberOfLines={1}>
            {leadStatusText}
          </Text>
          {canExpand ? <Chevron size={14} uniProps={mutedIconProps} /> : null}
        </View>
        {lead && canExpand ? (
          <View style={styles.leadModel}>
            <TeamMemberModel member={lead} expanded={expanded} />
          </View>
        ) : null}
        {liveLead?.workingIntent ? (
          <Text style={styles.leadHint} numberOfLines={expanded ? undefined : 1}>
            {liveLead.workingIntent}
          </Text>
        ) : null}
      </Pressable>
      {waitingForReply ? (
        <Text style={styles.leadHint}>{t("teamTrack.awaitingReplyHint")}</Text>
      ) : null}
    </>
  );
}

function TeamRoster({
  cycle,
  lead,
  leadDisplayName,
  liveLead,
  liveWorkers,
  isHistorical,
  canControl,
  canCollaborate,
  pendingAction,
  hasSetupSource,
  openIsSplit,
  onOpenTranscript,
  onStopWorker,
  onOpenSetup,
  onFeedbackToLead,
  hasFeed,
  hasApprovals,
}: {
  cycle: TeamView["cycle"];
  lead?: TeamMemberPresentation;
  leadDisplayName: string;
  liveLead?: TeamMemberPresentation;
  liveWorkers?: ReadonlyMap<string, TeamMemberPresentation>;
  isHistorical: boolean;
  canControl: boolean;
  canCollaborate: boolean;
  pendingAction: string | null;
  hasSetupSource: boolean;
  openIsSplit: boolean;
  onOpenTranscript?: (id: string) => void;
  onStopWorker?: (id: string) => void;
  onOpenSetup: () => void;
  onFeedbackToLead: (name: string) => void;
  hasFeed: boolean;
  hasApprovals: boolean;
}) {
  const { t } = useTranslation();
  const workers = cycle?.workers ?? NO_WORKERS;
  const rows = useMemo(() => groupWorkers(workers), [workers]);
  const cyclePhase = cycle?.phase ?? "ready";

  return (
    <ScrollView
      style={hasFeed ? [styles.roster, hasApprovals && styles.shortRoster] : styles.body}
      keyboardShouldPersistTaps="handled"
      testID="team-workbench-roster"
    >
      <View style={styles.rosterContent}>
        <TeamLeadRow
          cycle={cycle}
          lead={lead}
          leadDisplayName={leadDisplayName}
          liveLead={liveLead}
          isHistorical={isHistorical}
        />
        {isHistorical && cycle?.objective ? (
          <View style={styles.detailTextBox}>
            <Text style={styles.detailTextBody} selectable>
              {cycle.objective}
            </Text>
          </View>
        ) : null}

        {cycle?.summary ? (
          <View style={styles.detailSection}>
            <Text style={styles.detailSectionTitle}>{t("teamTrack.outcomeTitle")}</Text>
            <View style={styles.detailTextBox}>
              <Text style={styles.detailTextBody} selectable>
                {cycle.summary}
              </Text>
            </View>
          </View>
        ) : null}

        {cycle?.error ? (
          <View style={[styles.detailTextBox, styles.detailErrorBox]}>
            <Text style={styles.errorText} selectable>
              {cycle.error}
            </Text>
          </View>
        ) : null}

        {rows.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.mutedText}>{t("teamTrack.tasks.empty")}</Text>
            {hasSetupSource && !isHistorical ? (
              <Button
                size="xs"
                variant="secondary"
                leftIcon={SlidersHorizontal}
                onPress={onOpenSetup}
              >
                {t("teamSetup.title")}
              </Button>
            ) : null}
          </View>
        ) : (
          <View style={styles.workerList}>
            {rows.map(({ worker, nested }) => (
              <TeamWorkerCard
                key={worker.id}
                worker={worker}
                live={liveWorkers?.get(worker.id)}
                nested={nested}
                canStop={canControl && cyclePhase === "running" && isWorkerStoppable(worker.phase)}
                stopping={pendingAction === `cancel:${worker.id}`}
                pendingBusy={pendingAction !== null}
                canCollaborate={canCollaborate}
                onFeedbackToLead={onFeedbackToLead}
                onOpenTranscript={onOpenTranscript}
                openIsSplit={openIsSplit}
                onStop={onStopWorker}
              />
            ))}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

export interface TeamWorkbenchProps {
  mode: "live" | "draft";
  open: boolean;
  presentation: "column" | "sheet";
  containerWidth: number;
  width?: number;
  onWidthChange?: (width: number) => void;
  activeTab: TeamWorkbenchTab;
  onTabChange: (tab: TeamWorkbenchTab) => void;
  onClose: () => void;

  setupSource?: TeamSetupSource;
  providers: ProviderSelectorProvider[];
  leadRunning?: boolean;
  onOpenModels?: () => void;

  serverId?: string;
  client?: DaemonClient | null;
  view?: TeamView | null;
  selected?: boolean;
  runtimeAvailable?: boolean;
  archived?: boolean;
  collaborationSupported?: boolean;
  connection?: TeamConnection;
  error?: string | null;
  lead?: TeamMemberPresentation;
  liveWorkers?: ReadonlyMap<string, TeamMemberPresentation>;
  onOpenWorker?: (id: string) => void;
  onOpenWorkerSplit?: (id: string) => void;
  onControl?: (action: TeamControl) => Promise<void>;
  onCancelWorker?: (id: string) => Promise<void>;
  onReadCycle?: (cycle: number | null) => Promise<TeamView>;
  liveActivity?: TeamActivityState;
  onReadActivity?: (cycle: number, after?: number) => Promise<TeamActivity>;
  onSendMessage?: (input: {
    to: TeamMessage["to"];
    text: string;
    urgent?: boolean;
  }) => Promise<TeamActivity>;
  onSetNote?: (input: { key: string; value: string }) => Promise<TeamActivity>;
  onDeleteNote?: (key: string) => Promise<TeamActivity>;
  onLoadTranscripts?: (
    leadId: string,
    workerIds: readonly string[],
    signal: AbortSignal,
  ) => Promise<void>;
  onRetry?: () => void;
}

function TeamWorkbenchHeader({
  mode,
  inSheet,
  compact,
  cycle,
  cyclePhase,
  availableCycles,
  showHistoryPicker,
  canPause,
  canResume,
  canStop,
  pendingAction,
  hasReadCycle,
  hasControl,
  onToggleHistory,
  onPause,
  onResume,
  onStop,
  onClose,
}: {
  mode: "live" | "draft";
  inSheet: boolean;
  compact: boolean;
  cycle: TeamView["cycle"];
  cyclePhase: TeamPhase;
  availableCycles: readonly number[];
  showHistoryPicker: boolean;
  canPause: boolean;
  canResume: boolean;
  canStop: boolean;
  pendingAction: string | null;
  hasReadCycle: boolean;
  hasControl: boolean;
  onToggleHistory: () => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const phaseTone = resolvePhaseTone(cyclePhase);

  return (
    <View style={styles.header}>
      <View style={styles.headerTitleRow}>
        {!inSheet ? (
          <>
            <ThemedUsers size={16} uniProps={primaryIconProps} />
            {!compact || mode === "draft" ? (
              <Text style={styles.headerTitle} numberOfLines={1}>
                {t("teamTrack.workbenchTitle")}
              </Text>
            ) : null}
          </>
        ) : null}
        {mode === "live" && cycle ? (
          <View style={[styles.phaseBadge, phaseTone]}>
            <Text style={styles.phaseBadgeText}>{t(`teamTrack.state.${cyclePhase}`)}</Text>
          </View>
        ) : null}
      </View>

      <View style={styles.headerActions}>
        {mode === "live" && availableCycles.length > 1 && hasReadCycle ? (
          <Button
            size="xs"
            variant={showHistoryPicker ? "secondary" : "ghost"}
            leftIcon={History}
            onPress={onToggleHistory}
            accessibilityLabel={t("teamTrack.history")}
            testID="team-workbench-history-toggle"
          >
            {cycle ? t("teamTrack.cycle", { cycle: cycle.number }) : t("teamTrack.history")}
          </Button>
        ) : null}
        {canPause && hasControl ? (
          <Button
            size="xs"
            variant="ghost"
            leftIcon={Pause}
            disabled={pendingAction !== null}
            loading={pendingAction === "pause"}
            accessibilityLabel={t("teamTrack.pause")}
            onPress={onPause}
            testID="team-workbench-pause"
          />
        ) : null}
        {canResume && hasControl ? (
          <Button
            size="xs"
            variant="secondary"
            leftIcon={Play}
            disabled={pendingAction !== null}
            loading={pendingAction === "resume"}
            accessibilityLabel={t("teamTrack.resume")}
            onPress={onResume}
            testID="team-workbench-resume"
          />
        ) : null}
        {canStop && hasControl ? (
          <Button
            size="xs"
            variant="ghost"
            leftIcon={Square}
            disabled={pendingAction !== null}
            loading={pendingAction === "stop"}
            accessibilityLabel={t("teamTrack.stop")}
            onPress={onStop}
            testID="team-workbench-stop"
          />
        ) : null}
        {!inSheet ? (
          <Button
            size="xs"
            variant="ghost"
            leftIcon={PanelRightClose}
            accessibilityLabel={t("teamTrack.closeWorkbench")}
            onPress={onClose}
            testID="team-workbench-close"
          />
        ) : null}
      </View>
    </View>
  );
}

type WorkbenchContentProps = Omit<
  TeamWorkbenchProps,
  "open" | "containerWidth" | "width" | "onWidthChange"
> & { compact: boolean };

function usePendingApprovals(
  workers: readonly TeamWorkerView[],
  enabled: boolean,
  serverId?: string,
) {
  const waitingWorkerIds = useMemo(() => {
    if (!enabled) return null;
    const ids = new Set<string>();
    for (const worker of workers) {
      if (worker.approvalStage === "human") ids.add(worker.id);
    }
    return ids.size > 0 ? ids : null;
  }, [enabled, workers]);

  const sessionPendingPermissions = useSessionStore((state) =>
    serverId && waitingWorkerIds ? state.sessions[serverId]?.pendingPermissions : undefined,
  );
  const pendingApprovals = useMemo((): readonly PendingPermission[] => {
    if (!waitingWorkerIds || !sessionPendingPermissions?.size) return EMPTY_PERMISSIONS;
    const matched: PendingPermission[] = [];
    for (const permission of sessionPendingPermissions.values()) {
      if (waitingWorkerIds.has(permission.agentId)) matched.push(permission);
    }
    return matched.length > 0 ? matched : EMPTY_PERMISSIONS;
  }, [sessionPendingPermissions, waitingWorkerIds]);
  return pendingApprovals;
}

function ReviewGateProgress({ gate }: { gate: NonNullable<TeamView["cycle"]>["reviewGate"] }) {
  const { t } = useTranslation();
  if (!gate) return null;
  return (
    <View style={styles.gateRow}>
      <ThemedShieldCheck
        size={13}
        uniProps={gate.state === "blocked" ? warningIconProps : primaryIconProps}
      />
      <Text style={[styles.gateText, gate.state === "blocked" && styles.resumeWarning]}>
        {t("teamTrack.gate.title")}: {t(`teamTrack.gate.state.${gate.state}`)} ·{" "}
        {t("teamTrack.gate.progress", gate)}
      </Text>
    </View>
  );
}

function TeamProgress({
  cycle,
  live,
  canResume,
  error,
  actionError,
  onRetry,
  effectiveTab,
  onTabChange,
}: {
  cycle: TeamView["cycle"];
  live: boolean;
  canResume: boolean;
  error?: string | null;
  actionError: string | null;
  onRetry?: () => void;
  effectiveTab: TeamWorkbenchTab;
  onTabChange: TeamWorkbenchProps["onTabChange"];
}) {
  const { t } = useTranslation();
  const { awaitingUser, completed, total, runningLabel, progressLabel } = useTeamProgress(
    cycle,
    live,
  );
  const gate = cycle?.reviewGate;
  const handleJumpToApprovals = useCallback(() => {
    onTabChange("live");
  }, [onTabChange]);
  const progressRatio = total > 0 ? completed / total : 0;
  const progressFillStyle = useMemo(
    () => ({ width: `${progressRatio * 100}%` as const }),
    [progressRatio],
  );
  if (!total && !gate && !canResume && !error && !actionError) return null;
  return (
    <View style={styles.statusStrip}>
      {total > 0 ? (
        <View style={styles.progressSection}>
          <Text style={styles.progressText}>
            {runningLabel ? `${runningLabel} · ${progressLabel}` : progressLabel}
          </Text>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, progressFillStyle]} />
          </View>
        </View>
      ) : null}

      <ReviewGateProgress gate={gate} />

      {awaitingUser > 0 && effectiveTab !== "live" ? (
        <Pressable
          accessibilityRole="button"
          onPress={handleJumpToApprovals}
          style={styles.approvalJumpBanner}
        >
          <ThemedCircleAlert size={14} uniProps={warningIconProps} />
          <Text style={styles.approvalJumpText}>
            {t("teamTrack.approvals.sectionTitle", { count: awaitingUser })}
          </Text>
        </Pressable>
      ) : null}

      {canResume ? <Text style={styles.resumeWarning}>{t("teamTrack.resumeWarning")}</Text> : null}

      {error || actionError ? (
        <View style={styles.errorRow}>
          <Text style={styles.errorText} accessibilityRole="alert">
            {actionError ?? error}
          </Text>
          {error && onRetry ? (
            <Button size="xs" variant="ghost" onPress={onRetry}>
              {t("common.actions.retry")}
            </Button>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function TeamWorkbenchTabs({
  setupSource,
  liveActivity,
  view,
  activeTab,
  onTabChange,
}: WorkbenchContentProps) {
  const { t } = useTranslation();
  const setup =
    view?.setup ?? (setupSource && "setup" in setupSource ? setupSource.setup : undefined);
  const workerProfileCount = setup?.workers.length ?? 1;
  const unread = liveActivity?.unread ?? 0;
  const notesChanged = liveActivity?.notesChanged;
  const tabOptions = useMemo(
    () => [
      {
        value: "live" as const,
        label: `${t("teamTrack.tabs.live")}${unread ? ` (${unread})` : ""}${notesChanged ? " •" : ""}`,
        testID: "team-workbench-tab-live",
      },
      {
        value: "setup" as const,
        label: `${t("teamTrack.tabs.setup")} (${workerProfileCount})`,
        testID: "team-workbench-tab-setup",
      },
    ],
    [notesChanged, t, unread, workerProfileCount],
  );
  return (
    <ScrollView horizontal style={styles.tabBar} showsHorizontalScrollIndicator={false}>
      <SegmentedControl
        size="sm"
        value={activeTab}
        options={tabOptions}
        onValueChange={onTabChange}
        testID="team-workbench-tabs"
      />
    </ScrollView>
  );
}

function useCollaboration(
  workbench: WorkbenchContentProps,
  shown: TeamView | null,
  isHistorical: boolean,
  canControl: boolean,
) {
  const { onReadActivity, liveActivity, onSendMessage, onSetNote, onDeleteNote } = workbench;
  const online = !workbench.connection || workbench.connection === "ready";
  const collaborationSupported = workbench.collaborationSupported !== false;
  const cycle = shown?.cycle;
  const pastActivity = useTeamActivity(
    isHistorical && collaborationSupported ? shown : null,
    online,
    onReadActivity,
  );
  const activity = isHistorical ? pastActivity : liveActivity;
  const showFeed = Boolean(cycle && collaborationSupported && activity && onReadActivity);
  const canCollaborate =
    canControl &&
    showFeed &&
    Boolean(onSendMessage && onSetNote && onDeleteNote) &&
    cycle?.phase !== "completed" &&
    cycle?.phase !== "stopped";
  return { activity: showFeed ? activity : null, online, canCollaborate };
}

function TeamLiveView({
  workbench,
  shown,
  isHistorical,
  canControl,
  pendingAction,
  onStopWorker,
}: {
  workbench: WorkbenchContentProps;
  shown: TeamView | null;
  isHistorical: boolean;
  canControl: boolean;
  pendingAction: string | null;
  onStopWorker: (workerId: string) => void;
}) {
  const {
    serverId,
    client = null,
    lead,
    onSendMessage,
    onSetNote,
    onDeleteNote,
    onCancelWorker,
    onOpenWorkerSplit,
    onOpenWorker,
    onTabChange,
    setupSource,
  } = workbench;
  const { t } = useTranslation();
  const { activity, online, canCollaborate } = useCollaboration(
    workbench,
    shown,
    isHistorical,
    canControl,
  );
  const cycle = shown?.cycle ?? null;
  const workers = cycle?.workers ?? NO_WORKERS;
  const liveLead =
    !isHistorical && workbench.selected && workbench.runtimeAvailable !== false ? lead : undefined;
  const liveWorkers = isHistorical ? undefined : workbench.liveWorkers;
  const pendingApprovals = usePendingApprovals(workers, canControl, serverId);
  const [channelPrefill, setChannelPrefill] = useState<string | null>(null);
  const handleOpenSetup = useCallback(() => onTabChange("setup"), [onTabChange]);
  const handleClearChannelPrefill = useCallback(() => setChannelPrefill(null), []);
  const handleFeedbackForWorker = useCallback((workerName: string) => {
    setChannelPrefill(`@${workerName} `);
  }, []);

  const workerNameById = useMemo(
    () => new Map(workers.map((worker) => [worker.id, teamWorkerDisplayName(worker)])),
    [workers],
  );
  const leadDisplayName = shown?.setup.leadName || t("teamTrack.lead");
  return (
    <>
      {pendingApprovals.length > 0 ? (
        <ScrollView
          style={styles.approvals}
          keyboardShouldPersistTaps="handled"
          testID="team-workbench-approvals"
        >
          <View style={styles.approvalContent}>
            <Text style={styles.approvalSectionTitle}>
              {t("teamTrack.approvals.sectionTitle", { count: pendingApprovals.length })}
            </Text>
            {pendingApprovals.map((permission) => (
              <TeamInlineApprovalCard
                key={permission.request.id}
                serverId={serverId ?? ""}
                permission={permission}
                workerName={workerNameById.get(permission.agentId) ?? t("teamTrack.role.worker")}
                client={client}
              />
            ))}
          </View>
        </ScrollView>
      ) : null}
      <TeamRoster
        cycle={cycle}
        lead={lead}
        leadDisplayName={leadDisplayName}
        liveLead={liveLead}
        liveWorkers={workbench.liveWorkers}
        isHistorical={isHistorical}
        canControl={canControl}
        canCollaborate={canCollaborate}
        pendingAction={pendingAction}
        hasSetupSource={Boolean(setupSource)}
        openIsSplit={Boolean(onOpenWorkerSplit)}
        onOpenTranscript={onOpenWorkerSplit ?? onOpenWorker}
        onStopWorker={onCancelWorker ? onStopWorker : undefined}
        onFeedbackToLead={handleFeedbackForWorker}
        onOpenSetup={handleOpenSetup}
        hasFeed={Boolean(activity)}
        hasApprovals={pendingApprovals.length > 0}
      />
      {shown && activity ? (
        <TeamChannelPanel
          leadId={shown.leadId}
          leadName={leadDisplayName}
          workers={workers}
          liveWorkers={liveWorkers}
          leadIntent={liveLead?.workingIntent}
          activity={activity}
          online={online}
          canCollaborate={canCollaborate}
          draftPrefill={channelPrefill}
          onDraftPrefillConsumed={handleClearChannelPrefill}
          onSendMessage={onSendMessage}
          onSetNote={onSetNote}
          onDeleteNote={onDeleteNote}
        />
      ) : null}
    </>
  );
}

function resolveControls(
  { mode, selected, archived, runtimeAvailable = true }: WorkbenchContentProps,
  cyclePhase: TeamPhase,
  online: boolean,
  isHistorical: boolean,
) {
  const canControl = mode === "live" && online && Boolean(selected) && !archived && !isHistorical;
  const canPause = canControl && cyclePhase === "running";
  const canResume =
    canControl && runtimeAvailable && (cyclePhase === "paused" || cyclePhase === "interrupted");
  const canStop =
    canControl &&
    (cyclePhase === "running" ||
      cyclePhase === "awaiting_user" ||
      cyclePhase === "pausing" ||
      cyclePhase === "paused" ||
      cyclePhase === "interrupted");
  return { canControl, canPause, canResume, canStop };
}

function useWorkbenchCycle(props: WorkbenchContentProps, historical: TeamView | null) {
  const { view = null, connection = "ready", onLoadTranscripts } = props;
  const online = connection === "ready";
  const shown = historical ?? view;
  const cycle = shown?.cycle ?? null;
  const workers = cycle?.workers ?? NO_WORKERS;
  const cyclePhase = cycle?.phase ?? "ready";
  const isHistorical = historical !== null;

  useEffect(() => {
    if (!onLoadTranscripts || !shown?.leadId || workers.length === 0 || !online) return undefined;
    const controller = new AbortController();
    void onLoadTranscripts(
      shown.leadId,
      workers.map((worker) => worker.id),
      controller.signal,
    ).catch(() => undefined);
    return () => controller.abort();
  }, [onLoadTranscripts, online, shown?.leadId, workers]);
  const controls = resolveControls(props, cyclePhase, online, isHistorical);
  return {
    ...controls,
    cycle,
    cyclePhase,
    isHistorical,
    live: online && !isHistorical,
    shown,
    availableCycles: shown?.availableCycles ?? [],
  };
}

function TeamSetupPane({
  workbench,
  confirmed,
  onConfirmed,
}: {
  workbench: WorkbenchContentProps;
  confirmed: TeamView | null;
  onConfirmed: (view: TeamView) => void;
}) {
  const { t } = useTranslation();
  const { setupSource, providers, leadRunning = false, onOpenModels } = workbench;
  if (!setupSource) {
    return (
      <View style={styles.emptyState}>
        <Text style={styles.mutedText}>{t("teamSetup.unavailable")}</Text>
      </View>
    );
  }
  return (
    <TeamSetupEditor
      source={setupSource}
      providers={providers}
      running={leadRunning}
      onOpenModels={onOpenModels}
      embedded
      visible
      confirmed={confirmed}
      onConfirmed={onConfirmed}
    />
  );
}

function TeamWorkbenchContent(props: WorkbenchContentProps) {
  const {
    mode,
    presentation,
    activeTab,
    onTabChange,
    onClose,
    setupSource,
    view,
    error,
    onControl,
    onCancelWorker,
    onReadCycle,
    onRetry,
  } = props;

  const [historical, setHistorical] = useState<TeamView | null>(null);
  const {
    cycle,
    cyclePhase,
    shown,
    availableCycles,
    isHistorical,
    live,
    canControl,
    canPause,
    canResume,
    canStop,
  } = useWorkbenchCycle(props, historical);
  const [showHistoryPicker, setShowHistoryPicker] = useState(false);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmedSetupView, setConfirmedSetupView] = useState<TeamView | null>(null);
  const inAction = useRef(false);

  const runAction = useCallback(async (id: string, action: () => Promise<void>) => {
    if (inAction.current) return;
    inAction.current = true;
    setPendingAction(id);
    setActionError(null);
    try {
      await action();
    } catch (failure) {
      setActionError(toErrorMessage(failure));
    } finally {
      inAction.current = false;
      setPendingAction(null);
    }
  }, []);

  const selectHistoryCycle = useCallback(
    (cycleNumber: number | null) => {
      if (!onReadCycle) return;
      setShowHistoryPicker(false);
      if (cycleNumber === null || cycleNumber === view?.cycle?.number) {
        setHistorical(null);
        return;
      }
      void runAction(`cycle:${cycleNumber}`, async () => {
        const loaded = await onReadCycle(cycleNumber);
        setHistorical(loaded);
      });
    },
    [onReadCycle, runAction, view?.cycle?.number],
  );

  const handleToggleHistory = useCallback(() => setShowHistoryPicker((open) => !open), []);
  const handlePause = useCallback(() => {
    if (onControl) void runAction("pause", () => onControl("pause"));
  }, [onControl, runAction]);
  const handleResume = useCallback(() => {
    if (onControl) void runAction("resume", () => onControl("resume"));
  }, [onControl, runAction]);
  const handleStop = useCallback(() => {
    if (onControl) void runAction("stop", () => onControl("stop"));
  }, [onControl, runAction]);
  const handleStopWorker = useCallback(
    (workerId: string) => {
      if (onCancelWorker) void runAction(`cancel:${workerId}`, () => onCancelWorker(workerId));
    },
    [onCancelWorker, runAction],
  );
  const handleConfirmedSetup = useCallback((next: TeamView) => {
    setConfirmedSetupView((prev) =>
      !prev || prev.leadId !== next.leadId || next.revision > prev.revision ? next : prev,
    );
  }, []);
  const effectiveTab: TeamWorkbenchTab = mode === "draft" ? "setup" : activeTab;
  const inSheet = presentation === "sheet";

  return (
    <View style={styles.panel} testID="team-workbench">
      {!(inSheet && mode === "draft") ? (
        <TeamWorkbenchHeader
          mode={mode}
          inSheet={inSheet}
          compact={props.compact}
          cycle={cycle}
          cyclePhase={cyclePhase}
          availableCycles={availableCycles}
          showHistoryPicker={showHistoryPicker}
          canPause={canPause}
          canResume={canResume}
          canStop={canStop}
          pendingAction={pendingAction}
          hasReadCycle={Boolean(onReadCycle)}
          hasControl={Boolean(onControl)}
          onToggleHistory={handleToggleHistory}
          onPause={handlePause}
          onResume={handleResume}
          onStop={handleStop}
          onClose={onClose}
        />
      ) : null}

      {showHistoryPicker && availableCycles.length > 1 ? (
        <ScrollView horizontal style={styles.historyScroll} showsHorizontalScrollIndicator={false}>
          <View style={styles.historyStrip} testID="team-workbench-history-strip">
            {availableCycles.map((number) => (
              <HistoryCycleChip
                key={number}
                number={number}
                active={cycle?.number === number}
                isCurrent={view?.cycle?.number === number}
                onSelect={selectHistoryCycle}
              />
            ))}
          </View>
        </ScrollView>
      ) : null}

      {mode === "live" && setupSource ? <TeamWorkbenchTabs {...props} /> : null}
      {mode === "live" ? (
        <TeamProgress
          cycle={cycle}
          live={live}
          canResume={canResume}
          error={error}
          actionError={actionError}
          onRetry={onRetry}
          effectiveTab={effectiveTab}
          onTabChange={onTabChange}
        />
      ) : null}

      <View style={styles.body}>
        {effectiveTab === "setup" ? (
          <TeamSetupPane
            workbench={props}
            confirmed={confirmedSetupView}
            onConfirmed={handleConfirmedSetup}
          />
        ) : (
          <TeamLiveView
            key={`${shown?.leadId}:${cycle?.number}`}
            workbench={props}
            shown={shown}
            isHistorical={isHistorical}
            canControl={canControl}
            pendingAction={pendingAction}
            onStopWorker={handleStopWorker}
          />
        )}
      </View>
    </View>
  );
}

export function TeamWorkbench(props: TeamWorkbenchProps) {
  const { open, presentation, containerWidth, width, onWidthChange, onClose } = props;
  const { t } = useTranslation();
  const [localWidth, setLocalWidth] = useState(width ?? TEAM_WORKBENCH_DEFAULT_WIDTH);
  const requestedWidth = width ?? localWidth;
  const visibleWidth = clampWorkbenchWidth(requestedWidth, containerWidth);
  const startWidthRef = useRef(visibleWidth);
  const resizeWidth = useSharedValue(visibleWidth);
  const [resizePressed, setResizePressed] = useState(false);

  const showResizeGrip = useCallback(() => setResizePressed(true), []);
  const hideResizeGrip = useCallback(() => setResizePressed(false), []);
  const commitWidth = useCallback(
    (next: number) => {
      setLocalWidth(next);
      onWidthChange?.(next);
    },
    [onWidthChange],
  );

  useEffect(() => {
    resizeWidth.value = visibleWidth;
  }, [resizeWidth, visibleWidth]);

  const resizeGesture = useMemo(
    () =>
      Gesture.Pan()
        .hitSlop({ left: 8, right: 8, top: 0, bottom: 0 })
        .onBegin(() => scheduleOnRN(showResizeGrip))
        .activeOffsetX([-SIDEBAR_RESIZE_ACTIVATION_OFFSET, SIDEBAR_RESIZE_ACTIVATION_OFFSET])
        .failOffsetY([-SIDEBAR_RESIZE_FAIL_OFFSET, SIDEBAR_RESIZE_FAIL_OFFSET])
        .onStart((event) => {
          startWidthRef.current = visibleWidth + event.translationX;
          resizeWidth.value = visibleWidth;
        })
        .onUpdate((event) => {
          resizeWidth.value = clampWorkbenchWidth(
            startWidthRef.current - event.translationX,
            containerWidth,
          );
        })
        .onEnd(() => runOnJS(commitWidth)(resizeWidth.value))
        .onFinalize(() => scheduleOnRN(hideResizeGrip)),
    [commitWidth, containerWidth, hideResizeGrip, resizeWidth, showResizeGrip, visibleWidth],
  );

  const animatedColumnStyle = useAnimatedStyle(() => ({ width: resizeWidth.value }));
  const sheetHeader = useMemo(() => ({ title: t("teamTrack.workbenchTitle") }), [t]);
  const { height } = useWindowDimensions();
  const sheetSize = useMemo(() => ({ height: Math.min(780, height * 0.72) }), [height]);

  if (!open) return null;

  if (presentation === "sheet") {
    return (
      <AdaptiveModalSheet
        header={sheetHeader}
        visible={open}
        onClose={onClose}
        scrollable={false}
        density="compact"
        snapPoints={SHEET_SNAP_POINTS}
        contentStyle={styles.sheetContent}
        testID="team-workbench-sheet"
      >
        <View style={[styles.sheetContainer, sheetSize]}>
          <TeamWorkbenchContent {...props} compact />
        </View>
      </AdaptiveModalSheet>
    );
  }

  return (
    <Animated.View style={[styles.column, animatedColumnStyle]} testID="team-workbench-column">
      <SidebarResizeHandle
        edge="left"
        gesture={resizeGesture}
        pressed={resizePressed}
        testID="team-workbench-resize-handle"
      />
      <TeamWorkbenchContent {...props} compact={visibleWidth < 400} />
    </Animated.View>
  );
}

const styles = StyleSheet.create((theme) => ({
  column: {
    position: "relative",
    flexShrink: 0,
    minHeight: 0,
    borderLeftWidth: theme.borderWidth[1],
    borderLeftColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  sheetContent: {
    padding: 0,
    minHeight: 0,
  },
  sheetContainer: {
    minHeight: 0,
    flexGrow: 1,
    flexShrink: 1,
  },
  panel: {
    flex: 1,
    minHeight: 0,
    backgroundColor: theme.colors.surface1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  headerTitleRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  headerTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    flexShrink: 1,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    flexShrink: 0,
  },
  phaseBadge: {
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 2,
    borderRadius: theme.borderRadius.full,
    borderWidth: theme.borderWidth[1],
  },
  phaseRunning: {
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.surface2,
  },
  phaseWarning: {
    borderColor: theme.colors.statusWarning,
    backgroundColor: theme.colors.surface2,
  },
  phaseSuccess: {
    borderColor: theme.colors.statusSuccess,
    backgroundColor: theme.colors.surface2,
  },
  phaseMuted: {
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  phaseBadgeText: {
    color: theme.colors.foreground,
    fontSize: 11,
    fontWeight: theme.fontWeight.medium,
  },
  historyScroll: {
    flexGrow: 0,
    flexShrink: 0,
    backgroundColor: theme.colors.surface0,
  },
  historyStrip: {
    flexDirection: "row",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  historyChip: {
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 3,
    borderRadius: theme.borderRadius.full,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  historyChipActive: {
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.surface2,
  },
  historyChipText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  historyChipTextActive: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.semibold,
  },
  statusStrip: {
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  progressSection: {
    gap: theme.spacing[1],
  },
  progressText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  progressTrack: {
    height: 4,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
  },
  gateRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  gateText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    flexShrink: 1,
  },
  approvalJumpBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.statusWarning,
    backgroundColor: theme.colors.surface1,
  },
  approvalJumpText: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  resumeWarning: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
    lineHeight: 17,
  },
  errorRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  tabBar: {
    flexGrow: 0,
    flexShrink: 0,
    backgroundColor: theme.colors.surface0,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  body: {
    flex: 1,
    minHeight: 0,
  },
  approvals: {
    maxHeight: "30%",
    flexGrow: 0,
  },
  approvalContent: {
    padding: theme.spacing[2],
    gap: theme.spacing[1],
  },
  roster: {
    flexGrow: 0,
    maxHeight: "48%",
    minHeight: 0,
    backgroundColor: theme.colors.surface0,
  },
  shortRoster: {
    maxHeight: "24%",
  },
  rosterContent: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1.5],
    gap: theme.spacing[1],
  },
  emptyState: {
    flex: 1,
    padding: theme.spacing[4],
    justifyContent: "center",
    alignItems: "center",
  },
  emptyCard: {
    gap: theme.spacing[2],
    padding: theme.spacing[4],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
    alignItems: "flex-start",
  },
  leadCard: {
    gap: 2,
    paddingVertical: theme.spacing[1],
  },
  leadCardTitle: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  leadModel: { paddingStart: 23 },
  leadHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 17,
    paddingStart: 23,
  },
  workerList: {
    marginStart: 7,
    paddingStart: theme.spacing[2],
    borderStartWidth: theme.borderWidth[1],
    borderStartColor: theme.colors.borderAccent,
  },
  workerHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  workerPhaseText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    maxWidth: "45%",
    flexShrink: 1,
  },
  detailSection: {
    gap: theme.spacing[2],
  },
  detailSectionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  approvalSectionTitle: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  detailTextBox: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  detailErrorBox: {
    borderColor: theme.colors.destructive,
  },
  detailTextBody: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: 20,
  },
  mutedText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  errorText: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
}));
