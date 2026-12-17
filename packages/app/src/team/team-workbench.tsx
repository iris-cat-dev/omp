import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { Gesture } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import {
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
import {
  shortModelLabel,
  TeamWorkerCard,
  TeamWorkerDetailView,
  type TeamMemberPresentation,
} from "./team-worker-views";
import type { TeamConnection, TeamControl } from "./use-agent-team";

export type { TeamMemberPresentation };
export type TeamWorkbenchTab = "tasks" | "channel" | "setup";

export const TEAM_WORKBENCH_DEFAULT_WIDTH = 420;
export const TEAM_WORKBENCH_MIN_WIDTH = 340;
export const TEAM_WORKBENCH_MAX_WIDTH = 620;
export const TEAM_WORKBENCH_MIN_PANE_WIDTH = 780;
const TEAM_MIN_CHAT_WIDTH = 360;
const NO_WORKERS: readonly TeamWorkerView[] = [];
const EMPTY_PERMISSIONS: readonly PendingPermission[] = [];

const ThemedUsers = withUnistyles(Users);
const ThemedShieldCheck = withUnistyles(ShieldCheck);
const ThemedCircleAlert = withUnistyles(CircleAlert);
const primaryIconProps = (theme: Theme) => ({ color: theme.colors.primary });
const warningIconProps = (theme: Theme) => ({ color: theme.colors.statusWarning });
const mutedIconProps = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export function countTeamWorkers(workers: readonly TeamWorkerView[]) {
  const phases = new Map<TeamWorkerPhase, number>();
  let awaitingUser = 0;
  let awaitingLead = 0;
  for (const worker of workers) {
    phases.set(worker.phase, (phases.get(worker.phase) ?? 0) + 1);
    if (worker.approvalStage === "human") awaitingUser += 1;
    if (worker.approvalStage === "lead") awaitingLead += 1;
  }
  return { phases, awaitingUser, awaitingLead, completed: phases.get("completed") ?? 0 };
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
  return { roots, children };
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
  leadWaiting: boolean;
  liveLeadActive: boolean;
  cyclePhase: TeamPhase;
  t: (key: string) => string;
}): string {
  if (input.cyclePhase === "awaiting_user") return input.t("teamTrack.state.awaiting_user");
  if (input.leadWaiting) return input.t("teamTrack.leadWaiting");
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

function TeamTasksOverview({
  serverId,
  client,
  cycle,
  roots,
  childrenMap,
  pendingApprovals,
  workerNameById,
  lead,
  leadDisplayName,
  liveLead,
  liveLeadActive,
  leadWaiting,
  liveWorkers,
  cyclePhase,
  isHistorical,
  canControl,
  canCollaborate,
  pendingAction,
  hasSetupSource,
  openIsSplit,
  onSelectWorker,
  onOpenTranscript,
  onStopWorker,
  onOpenSetup,
}: {
  serverId: string;
  client: DaemonClient | null;
  cycle: TeamView["cycle"];
  roots: readonly TeamWorkerView[];
  childrenMap: ReadonlyMap<string, TeamWorkerView[]>;
  pendingApprovals: readonly PendingPermission[];
  workerNameById: ReadonlyMap<string, string>;
  lead?: TeamMemberPresentation;
  leadDisplayName: string;
  liveLead: TeamMemberPresentation | null;
  liveLeadActive: boolean;
  leadWaiting: boolean;
  liveWorkers?: ReadonlyMap<string, TeamMemberPresentation>;
  cyclePhase: TeamPhase;
  isHistorical: boolean;
  canControl: boolean;
  canCollaborate: boolean;
  pendingAction: string | null;
  hasSetupSource: boolean;
  openIsSplit: boolean;
  onSelectWorker: (id: string) => void;
  onOpenTranscript?: (id: string) => void;
  onStopWorker?: (id: string) => void;
  onOpenSetup: () => void;
}) {
  const { t } = useTranslation();
  const leadStatusText = resolveLeadStatusLabel({ leadWaiting, liveLeadActive, cyclePhase, t });
  const waitingForReply = !isHistorical && cyclePhase === "awaiting_user";

  return (
    <ScrollView
      style={styles.bodyScroll}
      contentContainerStyle={styles.bodyContent}
      testID="team-workbench-tasks-view"
    >
      {pendingApprovals.length > 0 ? (
        <View style={styles.detailSection} testID="team-workbench-approvals">
          <Text style={styles.approvalSectionTitle}>
            {t("teamTrack.approvals.sectionTitle", { count: pendingApprovals.length })}
          </Text>
          {pendingApprovals.map((permission) => (
            <TeamInlineApprovalCard
              key={permission.request.id}
              serverId={serverId}
              permission={permission}
              workerName={workerNameById.get(permission.agentId) ?? t("teamTrack.role.worker")}
              client={client}
            />
          ))}
        </View>
      ) : null}

      <View style={styles.leadCard} testID="team-workbench-lead">
        <View style={styles.workerHeaderRow}>
          <View style={styles.workerTitleGroup}>
            {liveLeadActive ? (
              <StatusRing backdrop="surface0" />
            ) : (
              <ThemedUsers size={14} uniProps={mutedIconProps} />
            )}
            <Text style={styles.leadCardTitle}>{leadDisplayName}</Text>
            <View
              style={[
                styles.engineBadge,
                lead?.provider === "antigravity" ? styles.engineBadgeAgy : null,
              ]}
            >
              <Text
                style={[
                  styles.engineBadgeText,
                  lead?.provider === "antigravity" ? styles.engineBadgeTextAgy : null,
                ]}
              >
                {lead?.provider === "antigravity"
                  ? t("teamTrack.engineAntigravity")
                  : t("teamTrack.engineOmp")}
              </Text>
            </View>
          </View>
          <Text style={styles.workerPhaseText}>{leadStatusText}</Text>
        </View>
        <Text style={styles.modelLabel} numberOfLines={1}>
          {shortModelLabel(
            lead?.modelId ?? null,
            lead?.provider === "antigravity" ? "agy CLI" : "OMP",
          )}
          {liveLead?.workingIntent ? ` · ${liveLead.workingIntent}` : ""}
        </Text>
        {waitingForReply || canCollaborate ? (
          <Text style={styles.leadHint}>
            {t(waitingForReply ? "teamTrack.awaitingReplyHint" : "teamTrack.leadHint")}
          </Text>
        ) : null}
      </View>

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

      <View style={styles.detailSection}>
        <Text style={styles.detailSectionTitle}>{t("teamTrack.tasks.title")}</Text>
        {roots.length === 0 ? (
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
            {roots.map((root) => (
              <Fragment key={root.id}>
                <TeamWorkerCard
                  worker={root}
                  live={liveWorkers?.get(root.id)}
                  nested={false}
                  canStop={canControl && cyclePhase === "running" && isWorkerStoppable(root.phase)}
                  stopping={pendingAction === `cancel:${root.id}`}
                  pendingBusy={pendingAction !== null}
                  onSelect={onSelectWorker}
                  onOpenTranscript={onOpenTranscript}
                  openIsSplit={openIsSplit}
                  onStop={onStopWorker}
                />
                {(childrenMap.get(root.id) ?? []).map((child) => (
                  <TeamWorkerCard
                    key={child.id}
                    worker={child}
                    live={liveWorkers?.get(child.id)}
                    nested
                    canStop={
                      canControl && cyclePhase === "running" && isWorkerStoppable(child.phase)
                    }
                    stopping={pendingAction === `cancel:${child.id}`}
                    pendingBusy={pendingAction !== null}
                    onSelect={onSelectWorker}
                    onOpenTranscript={onOpenTranscript}
                    openIsSplit={openIsSplit}
                    onStop={onStopWorker}
                  />
                ))}
              </Fragment>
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

function TeamWorkbenchBody({
  effectiveTab,
  setupSource,
  providers,
  leadRunning,
  onOpenModels,
  confirmedSetupView,
  onConfirmedSetup,
  shown,
  cycle,
  workers,
  roots,
  childrenMap,
  online,
  canCollaborate,
  channelPrefill,
  onClearChannelPrefill,
  onReadActivity,
  onSendMessage,
  onSetNote,
  onDeleteNote,
  selectedWorker,
  serverId,
  client,
  pendingApprovals,
  workerNameById,
  lead,
  liveLead,
  liveLeadActive,
  leadWaiting,
  liveWorkers,
  cyclePhase,
  isHistorical,
  canControl,
  pendingAction,
  openIsSplit,
  onSelectWorker,
  onBackFromWorker,
  onOpenTranscript,
  onStopWorker,
  onFeedbackToLead,
  onOpenSetup,
}: {
  effectiveTab: TeamWorkbenchTab;
  setupSource?: TeamSetupSource;
  providers: ProviderSelectorProvider[];
  leadRunning: boolean;
  onOpenModels?: () => void;
  confirmedSetupView: TeamView | null;
  onConfirmedSetup: (next: TeamView) => void;
  shown: TeamView | null;
  cycle: TeamView["cycle"];
  workers: readonly TeamWorkerView[];
  roots: readonly TeamWorkerView[];
  childrenMap: ReadonlyMap<string, TeamWorkerView[]>;
  online: boolean;
  canCollaborate: boolean;
  channelPrefill: string | null;
  onClearChannelPrefill: () => void;
  onReadActivity?: TeamWorkbenchProps["onReadActivity"];
  onSendMessage?: TeamWorkbenchProps["onSendMessage"];
  onSetNote?: TeamWorkbenchProps["onSetNote"];
  onDeleteNote?: TeamWorkbenchProps["onDeleteNote"];
  selectedWorker: TeamWorkerView | null;
  serverId: string;
  client: DaemonClient | null;
  pendingApprovals: readonly PendingPermission[];
  workerNameById: ReadonlyMap<string, string>;
  lead?: TeamMemberPresentation;
  liveLead: TeamMemberPresentation | null;
  liveLeadActive: boolean;
  leadWaiting: boolean;
  liveWorkers?: ReadonlyMap<string, TeamMemberPresentation>;
  cyclePhase: TeamPhase;
  isHistorical: boolean;
  canControl: boolean;
  pendingAction: string | null;
  openIsSplit: boolean;
  onSelectWorker: (id: string) => void;
  onBackFromWorker: () => void;
  onOpenTranscript?: (id: string) => void;
  onStopWorker?: (id: string) => void;
  onFeedbackToLead: (workerName: string) => void;
  onOpenSetup: () => void;
}) {
  const { t } = useTranslation();

  if (effectiveTab === "setup") {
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
        confirmed={confirmedSetupView}
        onConfirmed={onConfirmedSetup}
      />
    );
  }

  if (effectiveTab === "channel") {
    if (!shown?.leadId || !onReadActivity || !onSendMessage || !onSetNote || !onDeleteNote) {
      return (
        <View style={styles.emptyState}>
          <Text style={styles.mutedText}>{t("teamTrack.unavailable")}</Text>
        </View>
      );
    }
    return (
      <TeamChannelPanel
        leadId={shown.leadId}
        leadName={shown.setup.leadName || lead?.name || null}
        cycleNumber={cycle?.number ?? null}
        revision={shown.revision}
        workers={workers}
        online={online}
        canCollaborate={canCollaborate}
        draftPrefill={channelPrefill}
        onDraftPrefillConsumed={onClearChannelPrefill}
        onReadActivity={onReadActivity}
        onSendMessage={onSendMessage}
        onSetNote={onSetNote}
        onDeleteNote={onDeleteNote}
      />
    );
  }

  if (selectedWorker) {
    const workerPermissions = pendingApprovals.filter((item) => item.agentId === selectedWorker.id);
    return (
      <TeamWorkerDetailView
        worker={selectedWorker}
        live={liveWorkers?.get(selectedWorker.id)}
        serverId={serverId}
        client={client}
        permissions={workerPermissions}
        canStop={canControl && cyclePhase === "running" && isWorkerStoppable(selectedWorker.phase)}
        stopping={pendingAction === `cancel:${selectedWorker.id}`}
        pendingBusy={pendingAction !== null}
        canCollaborate={canCollaborate}
        openIsSplit={openIsSplit}
        onBack={onBackFromWorker}
        onOpenTranscript={onOpenTranscript}
        onStop={onStopWorker}
        onFeedbackToLead={onFeedbackToLead}
      />
    );
  }

  return (
    <TeamTasksOverview
      serverId={serverId}
      client={client}
      cycle={cycle}
      roots={roots}
      childrenMap={childrenMap}
      pendingApprovals={pendingApprovals}
      workerNameById={workerNameById}
      lead={lead}
      leadDisplayName={shown?.setup.leadName || lead?.name || t("teamTrack.lead")}
      liveLead={liveLead}
      liveLeadActive={liveLeadActive}
      leadWaiting={leadWaiting}
      liveWorkers={liveWorkers}
      cyclePhase={cyclePhase}
      isHistorical={isHistorical}
      canControl={canControl}
      canCollaborate={canCollaborate}
      pendingAction={pendingAction}
      hasSetupSource={Boolean(setupSource)}
      openIsSplit={openIsSplit}
      onSelectWorker={onSelectWorker}
      onOpenTranscript={onOpenTranscript}
      onStopWorker={onStopWorker}
      onOpenSetup={onOpenSetup}
    />
  );
}

function TeamWorkbenchHeader({
  mode,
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
        <ThemedUsers size={16} uniProps={primaryIconProps} />
        <Text style={styles.headerTitle} numberOfLines={1}>
          {t("teamTrack.workbenchTitle")}
        </Text>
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
          >
            {t("teamTrack.resume")}
          </Button>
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
        <Button
          size="xs"
          variant="ghost"
          leftIcon={PanelRightClose}
          accessibilityLabel={t("teamTrack.closeWorkbench")}
          onPress={onClose}
          testID="team-workbench-close"
        />
      </View>
    </View>
  );
}

function TeamWorkbenchContent(
  props: Omit<
    TeamWorkbenchProps,
    "open" | "presentation" | "containerWidth" | "width" | "onWidthChange"
  >,
) {
  const {
    mode,
    activeTab,
    onTabChange,
    onClose,
    setupSource,
    providers,
    leadRunning = false,
    onOpenModels,
    serverId,
    client = null,
    view = null,
    selected = false,
    runtimeAvailable = true,
    archived = false,
    collaborationSupported = true,
    connection = "ready",
    error = null,
    lead,
    liveWorkers,
    onOpenWorker,
    onOpenWorkerSplit,
    onControl,
    onCancelWorker,
    onReadCycle,
    onReadActivity,
    onSendMessage,
    onSetNote,
    onDeleteNote,
    onLoadTranscripts,
    onRetry,
  } = props;
  const { t } = useTranslation();

  const [historical, setHistorical] = useState<TeamView | null>(null);
  const [showHistoryPicker, setShowHistoryPicker] = useState(false);
  const [selectedWorkerId, setSelectedWorkerId] = useState<string | null>(null);
  const [channelPrefill, setChannelPrefill] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmedSetupView, setConfirmedSetupView] = useState<TeamView | null>(null);
  const inAction = useRef(false);

  const online = connection === "ready";
  const shown = historical ?? view;
  const cycle = shown?.cycle ?? null;
  const workers = cycle?.workers ?? NO_WORKERS;
  const { roots, children: childrenMap } = useMemo(() => groupWorkers(workers), [workers]);
  const { phases, awaitingUser, completed } = useMemo(() => countTeamWorkers(workers), [workers]);
  const cyclePhase = cycle?.phase ?? "ready";
  const gate = cycle?.reviewGate;
  const isHistorical = historical !== null;
  const liveLead = isHistorical || !selected || !runtimeAvailable ? null : (lead ?? null);
  const liveLeadActive = Boolean(liveLead?.startedAt || liveLead?.workingIntent);
  const leadWaiting =
    cyclePhase === "running" &&
    !liveLeadActive &&
    (phases.has("queued") ||
      phases.has("starting") ||
      phases.has("running") ||
      phases.has("waiting_children") ||
      phases.has("interrupted"));

  const waitingWorkerIds = useMemo(() => {
    if (isHistorical || !selected || archived || !online) return null;
    const ids = new Set<string>();
    for (const worker of workers) {
      if (worker.approvalStage === "human") ids.add(worker.id);
    }
    return ids.size > 0 ? ids : null;
  }, [archived, isHistorical, online, selected, workers]);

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

  useEffect(() => {
    if (selectedWorkerId && !workers.some((worker) => worker.id === selectedWorkerId)) {
      setSelectedWorkerId(null);
    }
  }, [selectedWorkerId, workers]);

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

  const selectedWorker = useMemo(
    () =>
      selectedWorkerId ? (workers.find((worker) => worker.id === selectedWorkerId) ?? null) : null,
    [selectedWorkerId, workers],
  );

  const canControl = mode === "live" && online && selected && !archived && !isHistorical;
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
        setSelectedWorkerId(null);
        return;
      }
      void runAction(`cycle:${cycleNumber}`, async () => {
        const loaded = await onReadCycle(cycleNumber);
        setHistorical(loaded);
        setSelectedWorkerId(null);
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
  const handleJumpToApprovals = useCallback(() => {
    setSelectedWorkerId(null);
    onTabChange("tasks");
  }, [onTabChange]);
  const handleTabSelect = useCallback(
    (next: TeamWorkbenchTab) => {
      setSelectedWorkerId(null);
      onTabChange(next);
    },
    [onTabChange],
  );
  const handleOpenSetup = useCallback(() => onTabChange("setup"), [onTabChange]);
  const handleBackFromWorker = useCallback(() => setSelectedWorkerId(null), []);
  const handleClearChannelPrefill = useCallback(() => setChannelPrefill(null), []);
  const handleConfirmedSetup = useCallback((next: TeamView) => {
    setConfirmedSetupView((prev) =>
      !prev || prev.leadId !== next.leadId || next.revision > prev.revision ? next : prev,
    );
  }, []);
  const handleFeedbackForWorker = useCallback(
    (workerName: string) => {
      setChannelPrefill(`@${workerName} `);
      setSelectedWorkerId(null);
      onTabChange("channel");
    },
    [onTabChange],
  );

  const workerNameById = useMemo(
    () => new Map(workers.map((worker) => [worker.id, worker.name])),
    [workers],
  );
  const canCollaborate =
    mode === "live" &&
    collaborationSupported &&
    online &&
    selected &&
    !archived &&
    !isHistorical &&
    cycle !== null &&
    cycle.phase !== "completed" &&
    cycle.phase !== "stopped";

  const setup =
    shown?.setup ?? (setupSource && "setup" in setupSource ? setupSource.setup : undefined);
  const workerProfileCount = setup?.workers.length ?? 1;
  const maxParallelCount = setup?.maxParallel ?? 3;
  const availableCycles = shown?.availableCycles ?? [];
  const effectiveTab: TeamWorkbenchTab = mode === "draft" ? "setup" : activeTab;
  const progressRatio = workers.length > 0 ? Math.min(1, completed / workers.length) : 0;
  const progressFillStyle = useMemo(
    () => ({ width: `${progressRatio * 100}%` as const }),
    [progressRatio],
  );
  const tabOptions = useMemo(
    () => [
      {
        value: "tasks" as const,
        label:
          workers.length > 0
            ? `${t("teamTrack.tabs.tasks")} (${completed}/${workers.length})`
            : t("teamTrack.tabs.tasks"),
        testID: "team-workbench-tab-tasks",
      },
      {
        value: "channel" as const,
        label: t("teamTrack.tabs.channel"),
        testID: "team-workbench-tab-channel",
      },
      {
        value: "setup" as const,
        label: `${t("teamTrack.tabs.setup")} (${workerProfileCount})`,
        testID: "team-workbench-tab-setup",
      },
    ],
    [completed, t, workerProfileCount, workers.length],
  );
  const showStatusStrip =
    mode === "live" && (workers.length > 0 || gate || awaitingUser > 0 || error || actionError);

  return (
    <View style={styles.panel} testID="team-workbench">
      <TeamWorkbenchHeader
        mode={mode}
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

      {showHistoryPicker && availableCycles.length > 1 ? (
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
      ) : null}

      {showStatusStrip ? (
        <View style={styles.statusStrip}>
          {workers.length > 0 ? (
            <View style={styles.progressSection}>
              <View style={styles.progressLabels}>
                <Text style={styles.progressText}>
                  {t("teamTrack.progress", { completed, total: workers.length })}
                </Text>
                <Text style={styles.summaryMetaText}>
                  {t("teamSetup.summaryBar", {
                    workers: workerProfileCount,
                    parallel: maxParallelCount,
                  })}
                </Text>
              </View>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, progressFillStyle]} />
              </View>
            </View>
          ) : null}

          {gate ? (
            <View style={styles.gateRow}>
              <ThemedShieldCheck size={13} uniProps={primaryIconProps} />
              <Text style={styles.gateText}>
                {t("teamTrack.gate.title")}: {t(`teamTrack.gate.state.${gate.state}`)} ·{" "}
                {t("teamTrack.gate.progress", gate)}
              </Text>
            </View>
          ) : null}

          {awaitingUser > 0 && effectiveTab !== "tasks" ? (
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
      ) : null}

      {mode === "live" ? (
        <View style={styles.tabBar}>
          <SegmentedControl
            size="sm"
            value={effectiveTab}
            options={tabOptions}
            onValueChange={handleTabSelect}
            testID="team-workbench-tabs"
          />
        </View>
      ) : null}

      <View style={styles.body}>
        <TeamWorkbenchBody
          effectiveTab={effectiveTab}
          setupSource={setupSource}
          providers={providers}
          leadRunning={leadRunning}
          onOpenModels={onOpenModels}
          confirmedSetupView={confirmedSetupView}
          onConfirmedSetup={handleConfirmedSetup}
          shown={shown}
          cycle={cycle}
          workers={workers}
          roots={roots}
          childrenMap={childrenMap}
          online={online}
          canCollaborate={canCollaborate}
          channelPrefill={channelPrefill}
          onClearChannelPrefill={handleClearChannelPrefill}
          onReadActivity={onReadActivity}
          onSendMessage={onSendMessage}
          onSetNote={onSetNote}
          onDeleteNote={onDeleteNote}
          selectedWorker={selectedWorker}
          serverId={serverId ?? ""}
          client={client}
          pendingApprovals={pendingApprovals}
          workerNameById={workerNameById}
          lead={lead}
          liveLead={liveLead}
          liveLeadActive={liveLeadActive}
          leadWaiting={leadWaiting}
          liveWorkers={liveWorkers}
          cyclePhase={cyclePhase}
          isHistorical={isHistorical}
          canControl={canControl}
          pendingAction={pendingAction}
          openIsSplit={Boolean(onOpenWorkerSplit)}
          onSelectWorker={setSelectedWorkerId}
          onBackFromWorker={handleBackFromWorker}
          onOpenTranscript={onOpenWorkerSplit ?? onOpenWorker}
          onStopWorker={onCancelWorker ? handleStopWorker : undefined}
          onFeedbackToLead={handleFeedbackForWorker}
          onOpenSetup={handleOpenSetup}
        />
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

  if (!open) return null;

  if (presentation === "sheet") {
    return (
      <AdaptiveModalSheet
        header={sheetHeader}
        visible={open}
        onClose={onClose}
        testID="team-workbench-sheet"
      >
        <View style={styles.sheetContainer}>
          <TeamWorkbenchContent {...props} />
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
      <TeamWorkbenchContent {...props} />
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
  sheetContainer: {
    minHeight: 460,
    flex: 1,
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
  historyStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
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
  progressLabels: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  progressText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  summaryMetaText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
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
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  body: {
    flex: 1,
    minHeight: 0,
  },
  bodyScroll: {
    flex: 1,
    minHeight: 0,
  },
  bodyContent: {
    padding: theme.spacing[3],
    gap: theme.spacing[3],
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
    gap: theme.spacing[1],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  leadCardTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  leadHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 17,
    paddingTop: theme.spacing[1],
  },
  workerList: {
    gap: theme.spacing[2],
  },
  workerHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  workerTitleGroup: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  workerPhaseText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    flexShrink: 0,
  },
  engineBadge: {
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 2,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface2,
  },
  engineBadgeAgy: {
    backgroundColor: theme.colors.accent,
  },
  engineBadgeText: {
    color: theme.colors.foreground,
    fontSize: 11,
    fontWeight: theme.fontWeight.semibold,
  },
  engineBadgeTextAgy: {
    color: theme.colors.accentForeground,
  },
  modelLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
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
