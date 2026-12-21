import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import invariant from "tiny-invariant";
import {
  CheckCircle2,
  Circle,
  Copy,
  ExternalLink,
  FileDiff,
  Play,
  Square,
  XCircle,
  Zap,
} from "lucide-react-native";
import {
  isActionFile,
  isActiveRunState,
  type ActionEvent,
  type ActionFile,
  type ActionRun,
  type RunStep,
  type RunSummary,
} from "@omp-desktop/protocol/quick-actions";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useToast } from "@/contexts/toast-context";
import { useAppVisible } from "@/hooks/use-app-visible";
import { usePaneContext } from "@/panels/pane-context";
import type { PanelRegistration } from "@/panels/panel-registry";
import {
  formatQuickActionClockElapsed,
  formatQuickActionElapsed,
  getQuickActionRunStatusLabel,
  getQuickActionRunTone,
  getQuickActionStatusBucket,
} from "@/quick-actions/status-labels";
import { useQuickActionLauncher } from "@/quick-actions/use-quick-action-launcher";
import {
  useQuickActionRunDetail,
  useQuickActionRuns,
} from "@/quick-actions/use-quick-action-runs";
import { useQuickActions } from "@/quick-actions/use-quick-actions";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";

type DetailTab = "output" | "activity" | "result";

function extractRunIdFromTabState(state: unknown): string | null {
  if (typeof state !== "object" || state === null || Array.isArray(state)) {
    return null;
  }
  if (!("runId" in state)) {
    return null;
  }
  return typeof state.runId === "string" && state.runId.length > 0 ? state.runId : null;
}

function RunStatusDot({ state }: { state: RunSummary["state"] }) {
  const tone = getQuickActionRunTone(state);
  const dotStyle =
    tone === "running"
      ? styles.dotRunning
      : tone === "success"
        ? styles.dotSuccess
        : tone === "error"
          ? styles.dotError
          : tone === "warning"
            ? styles.dotWarning
            : styles.dotMuted;
  return <View style={[styles.statusDot, dotStyle]} />;
}

function StepStatusIcon({ state }: { state: RunStep["state"] }) {
  if (state === "succeeded") {
    return <CheckCircle2 size={13} color={styles.successColor.color} />;
  }
  if (state === "failed") {
    return <XCircle size={13} color={styles.errorColor.color} />;
  }
  if (state === "running") {
    return <LoadingSpinner size="small" color={styles.runningColor.color} />;
  }
  return <Circle size={12} color={styles.mutedColor.color} />;
}

function QuickActionsPanel() {
  const { t } = useTranslation();
  const toast = useToast();
  const { serverId, target, state, openTab, setCurrentTabState } = usePaneContext();
  invariant(target.kind === "quick_actions", "QuickActionsPanel requires quick_actions target");

  // Always scope strictly to this tab's workspaceId; never follow other panes' focus.
  const panelWorkspaceId = target.workspaceId;
  const workspace = useSessionStore(
    (s) => s.sessions[serverId]?.workspaces.get(panelWorkspaceId) ?? null,
  );
  const isRetainedActive = useRetainedPanelActive();
  const isAppVisible = useAppVisible();
  const isVisible = isRetainedActive && isAppVisible;
  const isConnected = useHostRuntimeIsConnected(serverId);
  const client = useHostRuntimeClient(serverId);

  const {
    active,
    history,
    nextBefore,
    isLoading: isLoadingRuns,
    isLoadingMore,
    loadMore,
    upsertSummary,
  } = useQuickActionRuns(serverId, panelWorkspaceId);

  const { files: currentActionFiles } = useQuickActions({
    serverId,
    projectId: workspace?.projectId,
    projectRootPath: workspace?.projectRootPath,
    visible: isVisible,
  });

  const { triggerAction, confirmModalElement } = useQuickActionLauncher(serverId);

  const allRuns = useMemo(() => [...active, ...history], [active, history]);
  const tabStateRunId = extractRunIdFromTabState(state);

  const selectedRunId = useMemo(() => {
    if (tabStateRunId && (isLoadingRuns || allRuns.some((r) => r.runId === tabStateRunId))) {
      return tabStateRunId;
    }
    return active[0]?.runId ?? history[0]?.runId ?? null;
  }, [active, allRuns, history, isLoadingRuns, tabStateRunId]);

  const selectedSummary = useMemo(
    () => (selectedRunId ? (allRuns.find((r) => r.runId === selectedRunId) ?? null) : null),
    [allRuns, selectedRunId],
  );

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!isVisible || active.length === 0) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [active.length, isVisible]);

  const {
    run,
    events,
    isLoading: isLoadingDetail,
    error: detailError,
  } = useQuickActionRunDetail({
    serverId,
    workspaceId: panelWorkspaceId,
    runId: selectedRunId,
    active: isVisible,
    summaryVersion: selectedSummary?.version ?? null,
  });

  const [selectedStepNumber, setSelectedStepNumber] = useState<number | null>(null);
  const [userDetailTab, setUserDetailTab] = useState<DetailTab | null>(null);
  const [followTail, setFollowTail] = useState(true);
  const [isStopping, setIsStopping] = useState(false);
  const outputScrollRef = useRef<ScrollView | null>(null);

  // Reset per-run view filters when selecting another run.
  useEffect(() => {
    setSelectedStepNumber(null);
    setUserDetailTab(null);
    setFollowTail(true);
    setIsStopping(false);
  }, [selectedRunId]);

  const logEvents = useMemo(
    () => events.filter((e): e is Extract<ActionEvent, { kind: "log" }> => e.kind === "log"),
    [events],
  );

  const activityEvents = useMemo(() => {
    const raw = events.filter(
      (e): e is Extract<ActionEvent, { kind: "activity" }> => e.kind === "activity",
    );
    const deduped: Array<Extract<ActionEvent, { kind: "activity" }>> = [];
    for (const item of raw) {
      const prev = deduped.at(-1);
      if (
        prev &&
        prev.text === item.text &&
        prev.status === item.status &&
        prev.filePath === item.filePath
      ) {
        continue;
      }
      deduped.push(item);
    }
    return deduped;
  }, [events]);

  const hasAiParticipation = Boolean(
    run &&
      (run.mode === "agent" ||
        run.agentId ||
        run.aiOutcome ||
        run.finalText ||
        run.changedFiles.length > 0 ||
        activityEvents.length > 0),
  );

  const effectiveDetailTab: DetailTab = useMemo(() => {
    if (userDetailTab) {
      if (!hasAiParticipation && userDetailTab !== "output") {
        return "output";
      }
      return userDetailTab;
    }
    if (run && run.mode === "agent" && run.steps.length === 0) {
      if (run.finalText) return "result";
      return "activity";
    }
    return "output";
  }, [hasAiParticipation, run, userDetailTab]);

  const filteredLogEvents = useMemo(() => {
    if (selectedStepNumber === null) return logEvents;
    return logEvents.filter((event) => event.step === selectedStepNumber);
  }, [logEvents, selectedStepNumber]);

  useEffect(() => {
    if (!followTail || effectiveDetailTab !== "output") return;
    outputScrollRef.current?.scrollToEnd({ animated: false });
  }, [effectiveDetailTab, filteredLogEvents.length, followTail]);

  const handleOutputScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
      const distanceFromBottom =
        contentSize.height - (contentOffset.y + layoutMeasurement.height);
      if (distanceFromBottom > 32 && followTail) {
        setFollowTail(false);
      } else if (distanceFromBottom <= 8 && !followTail) {
        setFollowTail(true);
      }
    },
    [followTail],
  );

  const handleSelectRun = useCallback(
    (runId: string) => {
      setCurrentTabState({ runId });
    },
    [setCurrentTabState],
  );

  const handleToggleFollowTail = useCallback(() => {
    setFollowTail((prev) => {
      const next = !prev;
      if (next) {
        outputScrollRef.current?.scrollToEnd({ animated: true });
      }
      return next;
    });
  }, []);

  const handleCopyOutput = useCallback(async () => {
    const text = filteredLogEvents.map((e) => e.text).join("");
    if (!text) return;
    await Clipboard.setStringAsync(text);
    toast.copied(t("quickActions.panel.copied"));
  }, [filteredLogEvents, t, toast]);

  const handleStopRun = useCallback(async () => {
    if (!client || !run || !isActiveRunState(run.state) || isStopping) return;
    setIsStopping(true);
    try {
      const updated = await client.stopQuickAction({
        workspaceId: panelWorkspaceId,
        runId: run.runId,
      });
      upsertSummary(updated);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to stop quick action.");
      setIsStopping(false);
    }
  }, [client, isStopping, panelWorkspaceId, run, toast, upsertSummary]);

  const currentActionForRerun: ActionFile | null = useMemo(() => {
    if (!run) return null;
    return (
      currentActionFiles.find(
        (entry): entry is ActionFile => isActionFile(entry) && entry.id === run.actionId,
      ) ?? null
    );
  }, [currentActionFiles, run]);

  const handleRerun = useCallback(() => {
    if (!run || !currentActionForRerun) return;
    void triggerAction({
      serverId,
      projectId: workspace?.projectId ?? run.projectId,
      workspaceId: panelWorkspaceId,
      workspaceName: workspace?.name ?? panelWorkspaceId,
      cwd: workspace?.workspaceDirectory ?? run.cwd,
      action: currentActionForRerun,
    });
  }, [currentActionForRerun, panelWorkspaceId, run, serverId, triggerAction, workspace]);

  const agentExists = useSessionStore((s) =>
    Boolean(run?.agentId && s.sessions[serverId]?.agents.has(run.agentId)),
  );

  const handleOpenConversation = useCallback(() => {
    if (!run?.agentId || !agentExists) return;
    openTab({
      kind: "agent",
      agentId: run.agentId,
      workspaceId: panelWorkspaceId,
    });
  }, [agentExists, openTab, panelWorkspaceId, run?.agentId]);

  const handleOpenChangedFileDiff = useCallback(
    (filePath: string) => {
      openTab({
        kind: "working_diff",
        focusPath: filePath,
        workspaceId: panelWorkspaceId,
      });
    },
    [openTab, panelWorkspaceId],
  );

  const detailTabOptions = useMemo(() => {
    const options: Array<{ value: DetailTab; label: string }> = [
      { value: "output", label: t("quickActions.panel.tabs.output") },
    ];
    if (hasAiParticipation) {
      options.push(
        { value: "activity", label: t("quickActions.panel.tabs.activity") },
        { value: "result", label: t("quickActions.panel.tabs.result") },
      );
    }
    return options;
  }, [hasAiParticipation, t]);

  const latestActivityText =
    run?.state === "waiting_permission"
      ? (run.activity ?? selectedSummary?.activity ?? activityEvents.at(-1)?.text ?? null)
      : (activityEvents.at(-1)?.text ?? selectedSummary?.activity ?? run?.activity ?? null);

  return (
    <View style={styles.root} testID="quick-actions-panel">
      {/* Left sidebar: active + historical runs */}
      <View style={styles.sidebar} testID="quick-actions-run-list">
        <ScrollView contentContainerStyle={styles.sidebarContent}>
          {active.length > 0 ? (
            <View style={styles.listSection}>
              <Text style={styles.listSectionTitle}>{t("quickActions.panel.activeSection")}</Text>
              {active.map((item) => {
                const isSelected = item.runId === selectedRunId;
                return (
                  <Pressable
                    key={item.runId}
                    testID={`quick-actions-run-row-${item.runId}`}
                    onPress={() => handleSelectRun(item.runId)}
                    style={[styles.runRow, isSelected && styles.runRowSelected]}
                  >
                    <RunStatusDot state={item.state} />
                    <Text style={styles.runRowName} numberOfLines={1}>
                      {item.name}
                    </Text>
                    <Text style={styles.runRowElapsed}>
                      {formatQuickActionClockElapsed(item.startedAt, undefined, nowMs)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {history.length > 0 ? (
            <View style={styles.listSection}>
              <Text style={styles.listSectionTitle}>{t("quickActions.panel.historySection")}</Text>
              {history.map((item) => {
                const isSelected = item.runId === selectedRunId;
                return (
                  <Pressable
                    key={item.runId}
                    testID={`quick-actions-run-row-${item.runId}`}
                    onPress={() => handleSelectRun(item.runId)}
                    style={[styles.runRow, isSelected && styles.runRowSelected]}
                  >
                    <RunStatusDot state={item.state} />
                    <View style={styles.runRowBody}>
                      <Text style={styles.runRowName} numberOfLines={1}>
                        {item.name}
                      </Text>
                      <Text style={styles.runRowStatus} numberOfLines={1}>
                        {getQuickActionRunStatusLabel(item, t)}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
              {nextBefore ? (
                <Button
                  testID="quick-actions-load-more"
                  variant="ghost"
                  size="xs"
                  loading={isLoadingMore}
                  disabled={isLoadingMore}
                  onPress={() => void loadMore()}
                >
                  {isLoadingMore
                    ? t("quickActions.panel.loading")
                    : t("quickActions.panel.loadMore")}
                </Button>
              ) : null}
            </View>
          ) : null}

          {!isLoadingRuns && active.length === 0 && history.length === 0 ? (
            <View style={styles.emptySidebar} testID="quick-actions-empty-runs">
              <Text style={styles.emptyTitle}>{t("quickActions.panel.noRuns")}</Text>
              <Text style={styles.emptyHint}>{t("quickActions.panel.noRunsHint")}</Text>
            </View>
          ) : null}
        </ScrollView>
      </View>

      {/* Right detail pane */}
      <View style={styles.detailPane} testID="quick-actions-run-detail">
        {!isConnected ? (
          <View style={styles.bannerWrap}>
            <Alert
              testID="quick-actions-disconnected-banner"
              variant="warning"
              description={t("quickActions.panel.disconnectedBanner")}
            />
          </View>
        ) : null}

        {!selectedRunId ? (
          <View style={styles.emptyDetail}>
            <Text style={styles.emptyHint}>{t("quickActions.panel.selectRun")}</Text>
          </View>
        ) : isLoadingDetail && !run ? (
          <View style={styles.emptyDetail}>
            <LoadingSpinner size="small" color={styles.mutedColor.color} />
          </View>
        ) : detailError && !run ? (
          <View style={styles.bannerWrap}>
            <Alert variant="error" description={detailError} />
          </View>
        ) : run ? (
          <RunDetailContent
            run={run}
            nowMs={nowMs}
            isStopping={isStopping}
            canRerun={currentActionForRerun !== null}
            agentExists={agentExists}
            latestActivityText={latestActivityText}
            hasAiParticipation={hasAiParticipation}
            selectedStepNumber={selectedStepNumber}
            onSelectStepNumber={(stepNumber) => {
              setSelectedStepNumber(stepNumber);
              setUserDetailTab("output");
            }}
            detailTabOptions={detailTabOptions}
            effectiveDetailTab={effectiveDetailTab}
            onSelectDetailTab={setUserDetailTab}
            filteredLogEvents={filteredLogEvents}
            activityEvents={activityEvents}
            followTail={followTail}
            outputScrollRef={outputScrollRef}
            onOutputScroll={handleOutputScroll}
            onToggleFollowTail={handleToggleFollowTail}
            onCopyOutput={() => void handleCopyOutput()}
            onStop={() => void handleStopRun()}
            onRerun={handleRerun}
            onOpenConversation={handleOpenConversation}
            onOpenChangedFileDiff={handleOpenChangedFileDiff}
          />
        ) : null}
      </View>

      {confirmModalElement}
    </View>
  );
}

interface RunDetailContentProps {
  run: ActionRun;
  nowMs: number;
  isStopping: boolean;
  canRerun: boolean;
  agentExists: boolean;
  latestActivityText: string | null;
  hasAiParticipation: boolean;
  selectedStepNumber: number | null;
  onSelectStepNumber: (stepNumber: number | null) => void;
  detailTabOptions: Array<{ value: DetailTab; label: string }>;
  effectiveDetailTab: DetailTab;
  onSelectDetailTab: (tab: DetailTab) => void;
  filteredLogEvents: Array<Extract<ActionEvent, { kind: "log" }>>;
  activityEvents: Array<Extract<ActionEvent, { kind: "activity" }>>;
  followTail: boolean;
  outputScrollRef: React.RefObject<ScrollView | null>;
  onOutputScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onToggleFollowTail: () => void;
  onCopyOutput: () => void;
  onStop: () => void;
  onRerun: () => void;
  onOpenConversation: () => void;
  onOpenChangedFileDiff: (filePath: string) => void;
}

function RunDetailContent({
  run,
  nowMs,
  isStopping,
  canRerun,
  agentExists,
  latestActivityText,
  hasAiParticipation,
  selectedStepNumber,
  onSelectStepNumber,
  detailTabOptions,
  effectiveDetailTab,
  onSelectDetailTab,
  filteredLogEvents,
  activityEvents,
  followTail,
  outputScrollRef,
  onOutputScroll,
  onToggleFollowTail,
  onCopyOutput,
  onStop,
  onRerun,
  onOpenConversation,
  onOpenChangedFileDiff,
}: RunDetailContentProps) {
  const { t } = useTranslation();
  const isActive = isActiveRunState(run.state);
  const statusLabel = getQuickActionRunStatusLabel(run, t);
  const elapsedLabel = formatQuickActionElapsed(run.startedAt, run.endedAt, nowMs);

  return (
    <View style={styles.detailInner}>
      {/* Header */}
      <View style={styles.detailHeader}>
        <View style={styles.detailTitleBlock}>
          <View style={styles.detailTitleRow}>
            <RunStatusDot state={run.state} />
            <Text style={styles.detailTitle} numberOfLines={1}>
              {run.name}
            </Text>
            <Text style={styles.detailStatus} numberOfLines={1} testID="quick-actions-run-status">
              {statusLabel}
            </Text>
            <Text style={styles.detailElapsed}>{elapsedLabel}</Text>
          </View>
        </View>
        <View style={styles.detailActions}>
          {isActive ? (
            <Button
              testID="quick-actions-stop-button"
              variant="destructive"
              size="xs"
              leftIcon={Square}
              disabled={isStopping || run.state === "stopping"}
              loading={isStopping || run.state === "stopping"}
              onPress={onStop}
            >
              {isStopping || run.state === "stopping"
                ? t("quickActions.panel.stopping")
                : t("quickActions.panel.stop")}
            </Button>
          ) : canRerun ? (
            <Button
              testID="quick-actions-rerun-button"
              variant="secondary"
              size="xs"
              leftIcon={Play}
              onPress={onRerun}
            >
              {t("quickActions.panel.rerun")}
            </Button>
          ) : (
            <Text style={styles.deletedNote} testID="quick-actions-rerun-deleted">
              {t("quickActions.panel.rerunDeleted")}
            </Text>
          )}
        </View>
      </View>

      {/* Banners */}
      {run.truncated ? (
        <View style={styles.bannerWrap}>
          <Alert
            testID="quick-actions-truncated-banner"
            variant="info"
            description={t("quickActions.panel.truncatedBanner")}
          />
        </View>
      ) : null}
      {run.unsaved ? (
        <View style={styles.bannerWrap}>
          <Alert
            testID="quick-actions-unsaved-banner"
            variant="warning"
            description={t("quickActions.panel.unsavedBanner")}
          />
        </View>
      ) : null}
      {run.error ? (
        <View style={styles.bannerWrap}>
          <Alert
            testID="quick-actions-error-banner"
            variant="error"
            description={t("quickActions.panel.errorPrefix", { error: run.error })}
          />
        </View>
      ) : null}

      {/* Ordered steps */}
      {run.steps.length > 0 ? (
        <View style={styles.stepsContainer} testID="quick-actions-steps">
          {run.steps.map((step, index) => {
            const stepNumber = index + 1;
            const isStepSelected = selectedStepNumber === stepNumber;
            const stepElapsed = step.startedAt
              ? formatQuickActionElapsed(step.startedAt, step.endedAt, nowMs)
              : "";
            return (
              <Pressable
                key={`${stepNumber}-${step.name}`}
                testID={`quick-actions-step-${stepNumber}`}
                onPress={() => onSelectStepNumber(isStepSelected ? null : stepNumber)}
                style={[styles.stepRow, isStepSelected && styles.stepRowSelected]}
              >
                <StepStatusIcon state={step.state} />
                <Text style={styles.stepIndex}>{stepNumber}</Text>
                <Text style={styles.stepName} numberOfLines={1}>
                  {step.name}
                </Text>
                <Text style={styles.stepStatus}>
                  {t(`quickActions.panel.stepStatus.${step.state}`)}
                </Text>
                {stepElapsed ? <Text style={styles.stepMeta}>{stepElapsed}</Text> : null}
                {step.exitCode !== null ? (
                  <Text
                    style={[
                      styles.stepMeta,
                      step.exitCode !== 0 && styles.stepMetaError,
                    ]}
                  >
                    {t("quickActions.panel.exitCode", { code: step.exitCode })}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {/* Live AI status / conversation link bar (only when AI participated) */}
      {hasAiParticipation ? (
        <View style={styles.aiBar} testID="quick-actions-ai-bar">
          <Text style={styles.aiActivityPreview} numberOfLines={1}>
            {latestActivityText ?? statusLabel}
          </Text>
          {run.agentId ? (
            agentExists ? (
              <Button
                testID="quick-actions-open-conversation"
                variant="outline"
                size="xs"
                leftIcon={ExternalLink}
                onPress={onOpenConversation}
              >
                {t("quickActions.panel.openConversation")}
              </Button>
            ) : (
              <Text style={styles.removedNote} testID="quick-actions-conversation-removed">
                {t("quickActions.panel.conversationRemoved")}
              </Text>
            )
          ) : null}
        </View>
      ) : null}

      {/* Sub-tabs bar */}
      <View style={styles.subTabBar}>
        {detailTabOptions.length > 1 ? (
          <SegmentedControl
            testID="quick-actions-detail-tabs"
            options={detailTabOptions}
            value={effectiveDetailTab}
            onValueChange={onSelectDetailTab}
            size="xs"
          />
        ) : (
          <Text style={styles.singleTabLabel}>{t("quickActions.panel.tabs.output")}</Text>
        )}

        {effectiveDetailTab === "output" ? (
          <View style={styles.outputControls}>
            {selectedStepNumber !== null ? (
              <Button
                testID="quick-actions-clear-step-filter"
                variant="ghost"
                size="xs"
                onPress={() => onSelectStepNumber(null)}
              >
                {t("quickActions.panel.allSteps")}
              </Button>
            ) : null}
            <Button
              testID="quick-actions-follow-tail"
              variant={followTail ? "secondary" : "ghost"}
              size="xs"
              onPress={onToggleFollowTail}
            >
              {followTail
                ? t("quickActions.panel.followingTail")
                : t("quickActions.panel.followTail")}
            </Button>
            <Button
              testID="quick-actions-copy-output"
              variant="ghost"
              size="xs"
              leftIcon={Copy}
              disabled={filteredLogEvents.length === 0}
              onPress={onCopyOutput}
            >
              {t("quickActions.panel.copyOutput")}
            </Button>
          </View>
        ) : null}
      </View>

      {/* Active tab body */}
      <View style={styles.tabBody}>
        {effectiveDetailTab === "output" ? (
          <ScrollView
            ref={outputScrollRef}
            style={styles.scrollBody}
            contentContainerStyle={styles.outputContent}
            onScroll={onOutputScroll}
            scrollEventThrottle={100}
            testID="quick-actions-output-scroll"
          >
            {filteredLogEvents.length === 0 ? (
              <Text style={styles.emptyHint}>{t("quickActions.panel.noOutput")}</Text>
            ) : (
              filteredLogEvents.map((event) => (
                <Text
                  key={event.seq}
                  selectable
                  style={event.stream === "stderr" ? styles.logStderr : styles.logStdout}
                >
                  {event.text}
                </Text>
              ))
            )}
          </ScrollView>
        ) : effectiveDetailTab === "activity" ? (
          <ScrollView
            style={styles.scrollBody}
            contentContainerStyle={styles.activityContent}
            testID="quick-actions-activity-scroll"
          >
            {activityEvents.length === 0 ? (
              <Text style={styles.emptyHint}>{t("quickActions.panel.noActivity")}</Text>
            ) : (
              activityEvents.map((event) => (
                <View key={event.seq} style={styles.activityRow}>
                  <Text style={styles.activityText}>{event.text}</Text>
                  {event.filePath ? (
                    <Text style={styles.activityPath} numberOfLines={1}>
                      {event.filePath}
                    </Text>
                  ) : null}
                </View>
              ))
            )}
          </ScrollView>
        ) : (
          <ScrollView
            style={styles.scrollBody}
            contentContainerStyle={styles.resultContent}
            testID="quick-actions-result-scroll"
          >
            {run.finalText ? (
              <Text selectable style={styles.resultText} testID="quick-actions-final-text">
                {run.finalText}
              </Text>
            ) : (
              <Text style={styles.emptyHint}>{t("quickActions.panel.noResult")}</Text>
            )}

            {run.changedFiles.length > 0 ? (
              <View style={styles.changedFilesBox} testID="quick-actions-changed-files">
                <Text style={styles.changedFilesTitle}>
                  {t("quickActions.panel.changedFilesTitle")}
                </Text>
                <Text style={styles.changedFilesHint}>
                  {t("quickActions.panel.changedFilesHint")}
                </Text>
                {run.changedFiles.map((filePath) => (
                  <Pressable
                    key={filePath}
                    testID={`quick-actions-changed-file-${filePath}`}
                    onPress={() => onOpenChangedFileDiff(filePath)}
                    style={styles.changedFileRow}
                  >
                    <FileDiff size={13} color={styles.mutedColor.color} />
                    <Text style={styles.changedFilePath} numberOfLines={1}>
                      {filePath}
                    </Text>
                    <Text style={styles.openDiffLabel}>{t("quickActions.panel.openDiff")}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </ScrollView>
        )}
      </View>
    </View>
  );
}

export const quickActionsPanelRegistration: PanelRegistration<"quick_actions"> = {
  kind: "quick_actions",
  resourceKey: (target) => `quick_actions:${target.workspaceId}`,
  component: QuickActionsPanel,
  useDescriptor(target, context) {
    const { t } = useTranslation();
    const { active } = useQuickActionRuns(context.serverId, target.workspaceId);
    const label = t("quickActions.panel.title");
    return {
      label,
      subtitle: t("quickActions.panel.subtitle"),
      tooltip: label,
      titleState: "ready",
      icon: Zap,
      statusBucket: getQuickActionStatusBucket(active),
    };
  },
};

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    minHeight: 0,
    flexDirection: "row",
    backgroundColor: theme.colors.background,
  },
  sidebar: {
    width: 210,
    borderRightWidth: 1,
    borderRightColor: theme.colors.border,
    minHeight: 0,
  },
  sidebarContent: {
    padding: theme.spacing[2],
    gap: theme.spacing[3],
  },
  listSection: {
    gap: theme.spacing[1],
  },
  listSectionTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
    paddingHorizontal: theme.spacing[1.5],
    paddingBottom: 2,
  },
  runRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  runRowSelected: {
    backgroundColor: theme.colors.surface2,
  },
  runRowBody: {
    flex: 1,
    minWidth: 0,
  },
  runRowName: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
  runRowStatus: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  runRowElapsed: {
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foregroundMuted,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    flexShrink: 0,
  },
  dotRunning: {
    backgroundColor: theme.colors.palette.blue[500],
  },
  dotSuccess: {
    backgroundColor: theme.colors.statusSuccess,
  },
  dotError: {
    backgroundColor: theme.colors.destructive,
  },
  dotWarning: {
    backgroundColor: theme.colors.palette.amber[500],
  },
  dotMuted: {
    backgroundColor: theme.colors.foregroundMuted,
  },
  emptySidebar: {
    padding: theme.spacing[2],
    gap: theme.spacing[1],
  },
  emptyTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  emptyHint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    lineHeight: 18,
  },
  detailPane: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  detailInner: {
    flex: 1,
    minHeight: 0,
  },
  emptyDetail: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[4],
  },
  detailHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  detailTitleBlock: {
    flex: 1,
    minWidth: 0,
  },
  detailTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  detailTitle: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  detailStatus: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  detailElapsed: {
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foregroundMuted,
  },
  detailActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexShrink: 0,
  },
  deletedNote: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  bannerWrap: {
    paddingHorizontal: theme.spacing[3],
    paddingTop: theme.spacing[2],
  },
  stepsContainer: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1.5],
    gap: 2,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  stepRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 4,
    borderRadius: theme.borderRadius.sm,
  },
  stepRowSelected: {
    backgroundColor: theme.colors.surface2,
  },
  stepIndex: {
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foregroundMuted,
    width: 14,
  },
  stepName: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  stepStatus: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  stepMeta: {
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foregroundMuted,
  },
  stepMetaError: {
    color: theme.colors.destructive,
  },
  aiBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1.5],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  aiActivityPreview: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  removedNote: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  subTabBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1.5],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  singleTabLabel: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  outputControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  tabBody: {
    flex: 1,
    minHeight: 0,
  },
  scrollBody: {
    flex: 1,
    minHeight: 0,
  },
  outputContent: {
    padding: theme.spacing[3],
    gap: 2,
  },
  logStdout: {
    fontSize: theme.fontSize.sm,
    lineHeight: 17,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foreground,
  },
  logStderr: {
    fontSize: theme.fontSize.sm,
    lineHeight: 17,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.palette.red[300],
  },
  activityContent: {
    padding: theme.spacing[3],
    gap: theme.spacing[2],
  },
  activityRow: {
    gap: 2,
    paddingBottom: theme.spacing[1.5],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  activityText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  activityPath: {
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foregroundMuted,
  },
  resultContent: {
    padding: theme.spacing[3],
    gap: theme.spacing[3],
  },
  resultText: {
    fontSize: theme.fontSize.base,
    lineHeight: 20,
    color: theme.colors.foreground,
  },
  changedFilesBox: {
    gap: theme.spacing[1.5],
    paddingTop: theme.spacing[2],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  changedFilesTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  changedFilesHint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  changedFileRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  changedFilePath: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foreground,
  },
  openDiffLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.palette.blue[300],
  },
  successColor: {
    color: theme.colors.statusSuccess,
  },
  errorColor: {
    color: theme.colors.destructive,
  },
  runningColor: {
    color: theme.colors.palette.blue[500],
  },
  mutedColor: {
    color: theme.colors.foregroundMuted,
  },
}));
