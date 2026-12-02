import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import {
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleAlert,
  Clock3,
  Square,
  Users,
} from "lucide-react-native";
import type {
  TeamActivity,
  TeamView,
  TeamWorkerPhase,
  TeamWorkerView,
} from "@omp-desktop/protocol/agent-team";
import { StatusRing } from "@/components/status-ring";
import { MenuItem, MenuSeparator, useMenuContext } from "@/components/ui/menu";
import { ComposerTrackActions, ComposerTrackPill, ComposerTrackRow } from "@/composer/tracks";
import { toErrorMessage } from "@/utils/error-messages";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";
import type { TeamConnection, TeamControl } from "./use-agent-team";

export interface TeamMemberPresentation {
  modelId: string | null;
  workingIntent: string | null;
  startedAt: Date | null;
  canOpen: boolean;
}

export interface TeamTrackProps {
  view: TeamView | null;
  selected: boolean;
  runtimeAvailable?: boolean;
  archived?: boolean;
  compact: boolean;
  connection: TeamConnection;
  error: string | null;
  lead: TeamMemberPresentation;
  liveWorkers: ReadonlyMap<string, TeamMemberPresentation>;
  onOpenWorker: (id: string) => void;
  onControl: (action: TeamControl) => Promise<void>;
  onCancelWorker: (id: string) => Promise<void>;
  onReadCycle: (cycle: number | null) => Promise<TeamView>;
  onReadActivity: (cycle: number, after?: number) => Promise<TeamActivity>;
  onLoadTranscripts?: (
    leadId: string,
    workerIds: readonly string[],
    signal: AbortSignal,
  ) => Promise<void>;
  onRetry: () => void;
}

const NO_WORKERS: readonly TeamWorkerView[] = [];

function countWorkers(workers: readonly TeamWorkerView[]) {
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

export function TeamTrack(props: TeamTrackProps) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const workers = props.view?.cycle?.workers ?? NO_WORKERS;
  const counts = useMemo(() => countWorkers(workers), [workers]);
  const { phases, awaitingUser, awaitingLead, completed } = counts;
  const failed = phases.has("failed") || phases.has("blocked") || Boolean(props.view?.cycle?.error);
  const status: SidebarStateBucket | null =
    awaitingUser > 0
      ? "needs_input"
      : failed || props.connection === "error"
        ? "failed"
        : props.connection === "ready" &&
            (phases.has("running") ||
              phases.has("starting") ||
              (props.selected && props.lead.startedAt !== null))
          ? "running"
          : completed > 0 && completed === workers.length
            ? "attention"
            : null;
  const connectionLabel =
    props.connection === "offline"
      ? t("teamTrack.offline")
      : props.connection === "error"
        ? t("teamTrack.error")
        : props.connection === "loading"
          ? t("teamTrack.loading")
          : null;
  const mainLabel =
    workers.length > 0
      ? t("teamTrack.pillProgress", { completed, total: workers.length })
      : (connectionLabel ?? t("teamTrack.waiting"));
  const label =
    workers.length > 0 && connectionLabel ? `${mainLabel} · ${connectionLabel}` : mainLabel;
  const accessibilityLabel = [
    t("teamTrack.title"),
    workers.length > 0 ? t("teamTrack.progress", { completed, total: workers.length }) : mainLabel,
    status === "failed" && failed ? t("teamTrack.state.failed") : null,
    awaitingUser > 0 ? t("teamTrack.approval.human") : null,
    awaitingLead > 0 ? t("teamTrack.approval.lead") : null,
    workers.length > 0 ? connectionLabel : null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <ComposerTrackPill
      testID="team-track"
      panelTitle={t("teamTrack.panelTitle")}
      panelMaxWidth={400}
      icon={<Users size={16} color={theme.colors.foregroundMuted} />}
      accessibilityLabel={accessibilityLabel}
      tooltip={accessibilityLabel}
      segments={[
        {
          bucket: status,
          text: props.compact ? (workers.length ? `${completed}/${workers.length}` : "0") : label,
        },
      ]}
    >
      <TeamTrackPanel {...props} />
    </ComposerTrackPill>
  );
}

function TeamTrackPanel({
  view,
  selected,
  runtimeAvailable = true,
  archived = false,
  connection,
  error,
  lead,
  liveWorkers,
  onOpenWorker,
  onControl,
  onCancelWorker,
  onReadCycle,
  onReadActivity,
  onLoadTranscripts,
  onRetry,
}: TeamTrackProps) {
  const { t } = useTranslation();
  const { presentation } = useMenuContext("TeamTrack");
  const [historical, setHistorical] = useState<TeamView | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const inAction = useRef(false);
  const online = connection === "ready";
  const shown = historical ?? view;
  const cycle = shown?.cycle ?? null;
  const workers = cycle?.workers ?? NO_WORKERS;
  const { phases, awaitingUser, awaitingLead, completed } = useMemo(
    () => countWorkers(workers),
    [workers],
  );
  const cyclePhase = cycle?.phase ?? "ready";
  const liveLead = historical || !selected || !runtimeAvailable ? null : lead;
  const liveLeadActive = Boolean(liveLead?.startedAt || liveLead?.workingIntent);
  const leadStatus = liveLeadActive
    ? t("teamTrack.state.running")
    : cyclePhase === "running"
      ? t("agentList.status.idle")
      : t(`teamTrack.state.${cyclePhase}`);
  const canControl = online && selected && !historical && Boolean(cycle);
  const canPause =
    canControl && (cyclePhase === "running" || (cyclePhase === "pausing" && Boolean(cycle?.error)));
  const resumable = cyclePhase === "paused" || cyclePhase === "interrupted";
  const canResume = canControl && runtimeAvailable && resumable;
  const canStop = canPause || (canControl && resumable);
  const countLabels = [...phases]
    .filter(([phase]) => phase !== "completed")
    .map(([phase, count]) =>
      t("teamTrack.count", { count, status: t(`teamTrack.state.${phase}`) }),
    );
  if (awaitingUser)
    countLabels.push(
      t("teamTrack.count", { count: awaitingUser, status: t("teamTrack.approval.human") }),
    );
  if (awaitingLead)
    countLabels.push(
      t("teamTrack.count", { count: awaitingLead, status: t("teamTrack.approval.lead") }),
    );

  const leadId = shown?.leadId;
  const transcriptIds =
    online && (historical || archived) ? workers.map(({ id }) => id).join(",") : "";
  useEffect(() => {
    if (!leadId || !transcriptIds || !onLoadTranscripts) return;
    const controller = new AbortController();
    void onLoadTranscripts(leadId, transcriptIds.split(","), controller.signal);
    return () => controller.abort();
  }, [leadId, onLoadTranscripts, transcriptIds]);

  const perform = async (key: string, action: () => Promise<void>) => {
    if (inAction.current) return;
    inAction.current = true;
    setPending(key);
    setActionError(null);
    try {
      await action();
    } catch (error) {
      setActionError(toErrorMessage(error));
    } finally {
      inAction.current = false;
      setPending(null);
    }
  };
  const readCycle = (number: number | null) => {
    void perform(number === null ? "current" : `cycle-${number}`, async () => {
      const next = await onReadCycle(number);
      setHistorical(number === null ? null : next);
    });
  };
  const actions = [
    ...(canPause ? ["pause" as const] : []),
    ...(canResume ? ["resume" as const] : []),
    ...(canStop ? ["stop" as const] : []),
  ];
  const historicalCycles = (view?.availableCycles ?? shown?.availableCycles ?? []).filter(
    (number) => number !== view?.cycle?.number,
  );
  const progress = t("teamTrack.progress", { completed, total: workers.length });
  const progressWidth =
    `${workers.length === 0 ? 0 : (completed / workers.length) * 100}%` as const;

  return (
    <View style={styles.panel}>
      <View style={styles.overview} testID="team-track-overview">
        {presentation === "popover" ? (
          <Text style={styles.title}>{t("teamTrack.panelTitle")}</Text>
        ) : null}
        {connection !== "ready" ? (
          <Text
            style={connection === "error" ? styles.errorText : styles.muted}
            testID="team-track-connection"
          >
            {connection === "offline"
              ? t("teamTrack.offline")
              : connection === "loading"
                ? t("teamTrack.loading")
                : t("teamTrack.error")}
          </Text>
        ) : null}
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        {cycle ? (
          <>
            <View style={styles.overviewTitle}>
              <Text style={styles.name} numberOfLines={1}>
                {t(`teamTrack.state.${cycle.phase}`)} ·{" "}
                {t("teamTrack.cycle", { cycle: cycle.number })}
              </Text>
              <Text style={styles.muted}>{progress}</Text>
            </View>
            {workers.length > 0 ? (
              <View
                style={styles.progress}
                accessibilityRole="progressbar"
                accessibilityValue={{ min: 0, max: workers.length, now: completed, text: progress }}
                testID="team-track-progress"
              >
                <View style={[styles.progressFill, { width: progressWidth }]} />
              </View>
            ) : null}
            {countLabels.length > 0 ? (
              <Text style={styles.muted}>{countLabels.join(" · ")}</Text>
            ) : null}
            {cycle.objective ? (
              <Text style={styles.muted} numberOfLines={2}>
                {cycle.objective}
              </Text>
            ) : null}
            {cycle.summary ? (
              <Text style={styles.muted} numberOfLines={3}>
                {cycle.summary}
              </Text>
            ) : null}
            {cycle.error ? <Text style={styles.errorText}>{cycle.error}</Text> : null}
          </>
        ) : connection === "ready" ? (
          <Text style={styles.muted}>{t("teamTrack.waiting")}</Text>
        ) : null}
      </View>
      {connection === "error" ? (
        <MenuItem onSelect={onRetry} closeOnSelect={false} testID="team-track-retry">
          {t("common.actions.retry")}
        </MenuItem>
      ) : null}
      {shown || selected ? (
        <>
          <MenuSeparator />
          <TeamMemberRow
            id="lead"
            name={t("teamTrack.lead")}
            status={leadStatus}
            visual={
              liveLeadActive && online
                ? "running"
                : cyclePhase === "completed"
                  ? "success"
                  : "neutral"
            }
            detail={liveLead?.workingIntent ?? cycle?.error ?? null}
            startedAt={liveLead?.startedAt ?? null}
            metadata={historical ? null : lead.modelId}
          />
          {workers.map((worker) => {
            const member = liveWorkers.get(worker.id);
            const active =
              !historical &&
              selected &&
              runtimeAvailable &&
              (worker.phase === "running" || worker.phase === "starting");
            const status = worker.approvalStage
              ? t(`teamTrack.approval.${worker.approvalStage}`)
              : t(`teamTrack.state.${worker.phase}`);
            const visual =
              worker.approvalStage === "human" ||
              worker.approvalStage === "lead" ||
              worker.phase === "blocked"
                ? "warning"
                : worker.phase === "failed"
                  ? "failure"
                  : worker.phase === "completed"
                    ? "success"
                    : active && online
                      ? "running"
                      : worker.phase === "queued" || worker.phase === "interrupted"
                        ? "waiting"
                        : "neutral";
            const score = typeof worker.modelSelection === "object" ? worker.modelSelection : null;
            const metadata = [
              (!historical && member?.modelId) || worker.modelId,
              score ? t(`teamTrack.difficulty.${score.difficulty}`) : null,
            ]
              .filter(Boolean)
              .join(" · ");
            const canCancel =
              canControl &&
              cyclePhase === "running" &&
              (worker.phase === "starting" ||
                worker.phase === "running" ||
                worker.phase === "queued");
            return (
              <TeamMemberRow
                key={worker.id}
                id={worker.id}
                name={worker.name}
                status={status}
                visual={visual}
                detail={
                  worker.waitingReason ??
                  (active ? member?.workingIntent : null) ??
                  worker.error ??
                  worker.summary ??
                  null
                }
                metadata={metadata}
                score={score ? Math.round(score.score) : null}
                startedAt={active ? (member?.startedAt ?? null) : null}
                onOpen={member?.canOpen ? () => onOpenWorker(worker.id) : undefined}
                onStop={
                  canCancel
                    ? () => void perform(worker.id, () => onCancelWorker(worker.id))
                    : undefined
                }
                stopDisabled={pending !== null}
              />
            );
          })}
        </>
      ) : null}
      {cycle && shown ? (
        <>
          <MenuSeparator />
          <TeamActivityDetails
            key={cycle.number}
            cycle={cycle.number}
            revision={historical ? historical.revision : (view?.revision ?? 0)}
            leadId={shown.leadId}
            workers={workers}
            online={online}
            onReadActivity={onReadActivity}
          />
        </>
      ) : null}
      {historicalCycles.length > 0 ? (
        <>
          <TeamDisclosure
            expanded={showHistory}
            onToggle={() => setShowHistory(!showHistory)}
            testID="team-track-history"
            label={t("teamTrack.history")}
          />
          {showHistory ? (
            <View style={styles.detailList}>
              <MenuItem
                selected={!historical}
                disabled={!online || pending !== null || !historical}
                onSelect={() => readCycle(null)}
                closeOnSelect={false}
                testID="team-track-current"
              >
                {t("teamTrack.current")}
              </MenuItem>
              {historicalCycles.map((number) => (
                <MenuItem
                  key={number}
                  selected={historical?.cycle?.number === number}
                  disabled={!online || pending !== null || historical?.cycle?.number === number}
                  onSelect={() => readCycle(number)}
                  closeOnSelect={false}
                  testID={`team-track-cycle-${number}`}
                >
                  {t("teamTrack.cycle", { cycle: number })}
                </MenuItem>
              ))}
            </View>
          ) : null}
        </>
      ) : null}
      {actionError ? (
        <Text style={[styles.insetText, styles.errorText]} testID="team-track-action-error">
          {actionError}
        </Text>
      ) : null}
      {actions.length > 0 ? (
        <>
          <MenuSeparator />
          <ComposerTrackActions divided={false}>
            {canResume ? (
              <Text style={[styles.insetText, styles.muted]}>{t("teamTrack.resumeWarning")}</Text>
            ) : null}
            {actions.map((action) => (
              <MenuItem
                key={action}
                disabled={pending !== null}
                status={pending === action ? "pending" : undefined}
                destructive={action === "stop"}
                onSelect={() => void perform(action, () => onControl(action))}
                closeOnSelect={false}
                testID={`team-track-${action}`}
              >
                {t(`teamTrack.${action}`)}
              </MenuItem>
            ))}
          </ComposerTrackActions>
        </>
      ) : null}
    </View>
  );
}

type RowVisual = "running" | "warning" | "failure" | "success" | "waiting" | "neutral";

function TeamMemberRow({
  id,
  name,
  status,
  visual,
  detail,
  metadata,
  score = null,
  startedAt,
  onOpen,
  onStop,
  stopDisabled,
}: {
  id: string;
  name: string;
  status: string;
  visual: RowVisual;
  detail: string | null;
  metadata: string | null;
  score?: number | null;
  startedAt: Date | null;
  onOpen?: () => void;
  onStop?: () => void;
  stopDisabled?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { theme } = useUnistyles();
  const time =
    startedAt &&
    t("teamTrack.started", {
      time: startedAt.toLocaleTimeString(i18n.language, { hour: "numeric", minute: "2-digit" }),
    });
  const context = [detail, time].filter(Boolean).join(" · ");
  const scoreLabel = score === null ? null : t("modelSelector.intelligenceScore", { score });
  const accessibilityLabel = [name, status, context, metadata, scoreLabel]
    .filter(Boolean)
    .join(", ");
  const color =
    visual === "warning"
      ? theme.colors.statusWarning
      : visual === "failure"
        ? theme.colors.statusDanger
        : visual === "success"
          ? theme.colors.statusSuccess
          : theme.colors.foregroundMuted;
  const Glyph =
    visual === "warning" || visual === "failure"
      ? CircleAlert
      : visual === "success"
        ? CheckCircle2
        : visual === "waiting"
          ? Clock3
          : Circle;
  return (
    <View style={styles.memberRow}>
      <View style={styles.memberMain}>
        <ComposerTrackRow
          testID={`team-track-row-${id}`}
          onPress={onOpen}
          accessibilityLabel={accessibilityLabel}
        >
          <View style={styles.memberGlyph}>
            {visual === "running" ? <StatusRing /> : <Glyph color={color} size={14} />}
          </View>
          <View style={styles.memberText}>
            <View style={styles.memberLine}>
              <Text style={styles.name} numberOfLines={1}>
                {name}
              </Text>
              <Text style={[styles.memberStatus, { color }]} numberOfLines={1}>
                {status}
              </Text>
              {onOpen ? <ChevronRight color={theme.colors.foregroundMuted} size={14} /> : null}
            </View>
            {context || metadata ? (
              <View style={styles.memberLine}>
                {context ? (
                  <Text style={[styles.metadata, styles.detail]} numberOfLines={1}>
                    {context}
                  </Text>
                ) : null}
                {metadata ? (
                  <Text
                    style={[styles.metadata, context ? styles.trailingMetadata : styles.detail]}
                    numberOfLines={1}
                  >
                    {metadata}
                  </Text>
                ) : null}
                {scoreLabel ? (
                  <View
                    style={styles.score}
                    accessibilityLabel={scoreLabel}
                    testID={`team-track-score-${id}`}
                  >
                    <Brain size={12} color={theme.colors.foregroundMuted} />
                    <Text style={styles.metadata}>{score}</Text>
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        </ComposerTrackRow>
      </View>
      {onStop ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("teamTrack.stopWorker", { name })}
          disabled={stopDisabled}
          onPress={onStop}
          style={({ pressed }) => [styles.stopButton, pressed && styles.stopPressed]}
          testID={`team-track-stop-${id}`}
        >
          <Square size={14} color={theme.colors.statusDanger} />
        </Pressable>
      ) : null}
    </View>
  );
}

function TeamDisclosure({
  expanded,
  onToggle,
  label,
  testID,
}: {
  expanded: boolean;
  onToggle: () => void;
  label: string;
  testID: string;
}) {
  const { theme } = useUnistyles();
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <MenuItem
      trailing={<Chevron color={theme.colors.foregroundMuted} size={14} />}
      closeOnSelect={false}
      onSelect={onToggle}
      testID={testID}
    >
      {label}
    </MenuItem>
  );
}

function TeamActivityDetails({
  cycle,
  revision,
  leadId,
  workers,
  online,
  onReadActivity,
}: {
  cycle: number;
  revision: number;
  leadId: string;
  workers: readonly TeamWorkerView[];
  online: boolean;
  onReadActivity: TeamTrackProps["onReadActivity"];
}) {
  const { t } = useTranslation();
  const [showMessages, setShowMessages] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [activity, setActivity] = useState<TeamActivity | null>(null);
  const [after, setAfter] = useState<number>();
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const expanded = showMessages || showNotes;
  useEffect(() => {
    if (!expanded || !online) return;
    let ignore = false;
    setLoading(true);
    setError(null);
    void onReadActivity(cycle, after)
      .then((page) => {
        if (ignore) return;
        setActivity((previous) => {
          if (!previous || after === undefined) return page;
          // Earlier pages are immutable; refresh only the visible tail page when the team changes.
          return {
            ...page,
            messages: [...previous.messages.filter(({ seq }) => seq <= after), ...page.messages],
          };
        });
      })
      .catch((error) => {
        if (!ignore) setError(toErrorMessage(error));
      })
      .finally(() => {
        if (!ignore) setLoading(false);
      });
    return () => {
      ignore = true;
    };
  }, [after, cycle, expanded, onReadActivity, online, retry, revision]);

  const names = new Map(workers.map((worker) => [worker.id, worker.name]));
  const memberName = (id: string) =>
    id === "lead" || id === leadId
      ? t("teamTrack.lead")
      : id === "all"
        ? t("teamTrack.all")
        : (names.get(id) ?? id);
  return (
    <>
      <TeamDisclosure
        expanded={showMessages}
        onToggle={() => setShowMessages(!showMessages)}
        label={t("teamTrack.messages")}
        testID="team-track-messages"
      />
      {showMessages && activity ? (
        <View style={styles.detailList} testID="team-track-message-list">
          {activity.messages.length === 0 ? (
            <Text style={[styles.muted, styles.insetText]}>{t("teamTrack.noMessages")}</Text>
          ) : null}
          {activity.messages.map((message) => (
            <View key={message.seq} style={styles.entry}>
              <Text style={styles.entryHeading}>
                {t("teamTrack.messageRoute", {
                  sender: memberName(message.senderId),
                  recipient: memberName(message.to),
                })}
              </Text>
              <Text style={styles.entryBody} selectable>
                {message.text}
              </Text>
            </View>
          ))}
          {activity.hasMore && activity.nextCursor !== null ? (
            <MenuItem
              disabled={!online || loading}
              closeOnSelect={false}
              onSelect={() => setAfter(activity.nextCursor ?? undefined)}
              testID="team-track-more-messages"
            >
              {t("sessions.actions.loadMore")}
            </MenuItem>
          ) : null}
        </View>
      ) : null}
      <TeamDisclosure
        expanded={showNotes}
        onToggle={() => setShowNotes(!showNotes)}
        label={t("teamTrack.notes")}
        testID="team-track-notes"
      />
      {showNotes && activity ? (
        <View style={styles.detailList} testID="team-track-note-list">
          {activity.notes.length === 0 ? (
            <Text style={[styles.muted, styles.insetText]}>{t("teamTrack.noNotes")}</Text>
          ) : null}
          {activity.notes.map((note) => (
            <View key={note.key} style={styles.entry}>
              <Text style={styles.entryHeading}>{note.key}</Text>
              <Text style={styles.entryBody} selectable>
                {note.value}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {expanded && online && loading && !activity ? (
        <Text style={[styles.insetText, styles.muted]}>{t("common.states.loading")}</Text>
      ) : null}
      {expanded && error ? (
        <>
          <Text style={[styles.insetText, styles.errorText]}>{error}</Text>
          <MenuItem disabled={!online} closeOnSelect={false} onSelect={() => setRetry(retry + 1)}>
            {t("common.actions.retry")}
          </MenuItem>
        </>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  panel: { width: 400, maxWidth: "100%", minWidth: 0, paddingVertical: theme.spacing[1] },
  overview: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    gap: theme.spacing[1],
  },
  overviewTitle: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[1],
  },
  title: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  progress: {
    height: 3,
    borderRadius: theme.borderRadius.full,
    overflow: "hidden",
    backgroundColor: theme.colors.borderAccent,
  },
  progressFill: { height: 3, backgroundColor: theme.colors.statusSuccess },
  muted: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
  errorText: { fontSize: theme.fontSize.sm, color: theme.colors.statusDanger },
  memberRow: { flexDirection: "row", alignItems: "center", minWidth: 0 },
  memberMain: { flex: 1, minWidth: 0 },
  memberGlyph: { width: 20, alignItems: "center", justifyContent: "center" },
  memberText: {
    flex: 1,
    minWidth: 0,
    minHeight: 36,
    justifyContent: "center",
    gap: theme.spacing[0.5],
  },
  memberLine: { flexDirection: "row", alignItems: "center", minWidth: 0, gap: theme.spacing[1] },
  name: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  memberStatus: { maxWidth: "57%", flexShrink: 1, fontSize: theme.fontSize.sm },
  metadata: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm, minWidth: 0 },
  detail: { flex: 1 },
  trailingMetadata: { maxWidth: "60%", flexShrink: 1 },
  score: { flexDirection: "row", alignItems: "center", gap: theme.spacing[0.5] },
  stopButton: {
    width: 40,
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    marginRight: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  stopPressed: { backgroundColor: theme.colors.surface2 },
  insetText: { paddingHorizontal: theme.spacing[3], paddingVertical: theme.spacing[1] },
  detailList: {
    paddingHorizontal: theme.spacing[2],
    paddingBottom: theme.spacing[1],
    gap: theme.spacing[1],
  },
  entry: {
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
    padding: theme.spacing[2],
    gap: theme.spacing[1],
  },
  entryHeading: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  entryBody: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
}));
