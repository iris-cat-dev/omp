import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleAlert,
  Clock3,
  Columns2,
  ExternalLink,
  MessageSquare,
  ShieldCheck,
  Square,
} from "lucide-react-native";
import type { TeamWorkerPhase, TeamWorkerView } from "@omp-desktop/protocol/agent-team";
import { StatusRing } from "@/components/status-ring";
import { Button } from "@/components/ui/button";
import { isWeb } from "@/constants/platform";
import type { Theme } from "@/styles/theme";
import { teamWorkerDisplayName } from "./worker-name";

export interface TeamMemberPresentation {
  modelId: string | null;
  thinkingOptionId?: string | null;
  workingIntent: string | null;
  startedAt: Date | null;
  canOpen: boolean;
  provider?: "omp" | "antigravity";
}

const ThemedCheckCircle2 = withUnistyles(CheckCircle2);
const ThemedCircleAlert = withUnistyles(CircleAlert);
const ThemedClock3 = withUnistyles(Clock3);
const ThemedCircle = withUnistyles(Circle);
const ThemedShieldCheck = withUnistyles(ShieldCheck);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronRight = withUnistyles(ChevronRight);

const successIconProps = (theme: Theme) => ({ color: theme.colors.statusSuccess });
const dangerIconProps = (theme: Theme) => ({ color: theme.colors.destructive });
const warningIconProps = (theme: Theme) => ({ color: theme.colors.statusWarning });
const primaryIconProps = (theme: Theme) => ({ color: theme.colors.primary });
const mutedIconProps = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function formatStartTime(date: Date | null): string | null {
  if (!date) return null;
  try {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return null;
  }
}

function WorkerPhaseIcon({ phase }: { phase: TeamWorkerPhase }) {
  if (phase === "running" || phase === "starting") {
    return <StatusRing backdrop="surface0" />;
  }
  if (phase === "completed") {
    return <ThemedCheckCircle2 size={14} uniProps={successIconProps} />;
  }
  if (phase === "failed" || phase === "blocked") {
    return <ThemedCircleAlert size={14} uniProps={dangerIconProps} />;
  }
  if (phase === "queued" || phase === "waiting_children") {
    return <ThemedClock3 size={14} uniProps={warningIconProps} />;
  }
  return <ThemedCircle size={14} uniProps={mutedIconProps} />;
}

function DetailField({
  title,
  value,
  testID,
  error,
}: {
  title: string;
  value?: string | null;
  testID?: string;
  error?: boolean;
}) {
  if (!value) return null;
  return (
    <View style={styles.field} testID={testID}>
      <Text style={styles.fieldLabel}>{title}</Text>
      <Text style={[styles.body, error && styles.error]} selectable>
        {value}
      </Text>
    </View>
  );
}

type MemberModel = Pick<TeamMemberPresentation, "provider" | "modelId" | "thinkingOptionId">;

function workerModel(worker: TeamWorkerView, live?: TeamMemberPresentation): MemberModel {
  return {
    provider: worker.provider ?? live?.provider,
    modelId: live?.modelId ?? worker.modelId,
    thinkingOptionId: live?.thinkingOptionId ?? worker.thinkingOptionId,
  };
}

export function TeamMemberModel({
  member,
  expanded,
  children,
}: {
  member: MemberModel;
  expanded?: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const isAgy = member.provider === "antigravity";
  const model = member.modelId ?? (isAgy ? t("teamTrack.antigravityDefaultModel") : null);
  const thinking = member.thinkingOptionId;
  if (expanded) {
    return (
      <Text style={styles.metadata} selectable>
        <Text style={styles.engine}>
          {t(isAgy ? "teamTrack.engineAntigravity" : "teamTrack.engineOmp")}
        </Text>
        {model ? ` · ${model}` : null}
        {thinking ? ` · ${thinking}` : null}
        {children}
      </Text>
    );
  }
  if (!model && !thinking) return null;
  return (
    <View style={styles.modelRow}>
      {model ? (
        <Text style={styles.modelName} numberOfLines={1}>
          {model.slice(model.lastIndexOf("/") + 1) || model}
        </Text>
      ) : null}
      {thinking ? (
        <Text style={styles.thinking} numberOfLines={1}>
          {model ? ` · ${thinking}` : thinking}
        </Text>
      ) : null}
    </View>
  );
}

function WorkerMetadata({
  worker,
  live,
}: {
  worker: TeamWorkerView;
  live?: TeamMemberPresentation;
}) {
  const { t } = useTranslation();
  const selection = worker.modelSelection;
  const started = formatStartTime(live?.startedAt ?? null);
  let scope = t("teamTrack.wholeWorkspace");
  if (worker.readOnly || worker.role === "reviewer") scope = t("teamTrack.readOnlyScope");
  else if (worker.files?.length) scope = worker.files.join("\n");

  return (
    <>
      <TeamMemberModel member={workerModel(worker, live)} expanded>
        {worker.effectiveSpeed
          ? ` · ${t("teamSetup.speed.label")}: ${t(`teamSetup.speed.${worker.effectiveSpeed}`)}`
          : null}
        {typeof selection === "object"
          ? ` · ${t(`teamTrack.difficulty.${selection.difficulty}`)} · ${selection.score}`
          : null}
        {started ? ` · ${t("teamTrack.started", { time: started })}` : null}
      </TeamMemberModel>
      <DetailField title={t("teamTrack.writeScope")} value={scope} />
    </>
  );
}

interface WorkerCardProps {
  worker: TeamWorkerView;
  live?: TeamMemberPresentation;
  nested: boolean;
  canStop: boolean;
  stopping: boolean;
  pendingBusy: boolean;
  canCollaborate: boolean;
  onOpenTranscript?: (id: string) => void;
  openIsSplit: boolean;
  onStop?: (id: string) => void;
  onFeedbackToLead: (workerName: string) => void;
}

function workerLabels(
  t: TFunction,
  worker: TeamWorkerView,
  expanded: boolean,
  live?: TeamMemberPresentation,
) {
  const phase = t(`teamTrack.state.${worker.phase}`);
  const reviewer = worker.role === "reviewer" ? t("teamTrack.role.reviewer") : null;
  const verdict =
    worker.reviewReport && t(`teamTrack.reviewVerdict.${worker.reviewReport.verdict}`);
  const approval = worker.approvalStage && t(`teamTrack.approval.${worker.approvalStage}`);
  const preview =
    worker.error ||
    worker.waitingReason ||
    live?.workingIntent ||
    worker.summary ||
    worker.assignment;
  const subtitle = expanded
    ? [phase, approval].filter(Boolean).join(" · ")
    : [approval, worker.reviewFocus, preview].filter(Boolean).join(" · ");
  const status = expanded ? reviewer : verdict || reviewer || (subtitle && phase);
  return { phase, reviewer, verdict, approval, subtitle, status };
}

function WorkerToggle({
  worker,
  live,
  expanded,
  toggle,
}: Pick<WorkerCardProps, "worker" | "live"> & {
  expanded: boolean;
  toggle: () => void;
}) {
  const { t } = useTranslation();
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);
  const displayName = teamWorkerDisplayName(worker);
  const model = workerModel(worker, live);
  const { phase, reviewer, verdict, approval, subtitle, status } = workerLabels(
    t,
    worker,
    expanded,
    live,
  );
  const reportTone = worker.reviewReport?.verdict === "block" ? styles.error : styles.success;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        displayName,
        phase,
        reviewer,
        verdict,
        approval,
        model.modelId,
        model.thinkingOptionId,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityState={accessibilityState}
      onPress={toggle}
      style={styles.toggle}
      testID={`team-worker-select-${worker.id}`}
    >
      <WorkerPhaseIcon phase={worker.phase} />
      <View style={styles.content}>
        <View style={styles.titleRow}>
          <Text style={styles.name} numberOfLines={expanded ? undefined : 1}>
            {displayName}
          </Text>
          {reviewer ? <ThemedShieldCheck size={13} uniProps={primaryIconProps} /> : null}
          {status ? (
            <Text
              style={[styles.status, !expanded && Boolean(verdict) && reportTone]}
              numberOfLines={expanded ? undefined : 1}
            >
              {status}
            </Text>
          ) : null}
        </View>
        {!expanded ? <TeamMemberModel member={model} /> : null}
        <Text
          style={[
            styles.secondary,
            !expanded && !!worker.error && styles.error,
            !!approval && styles.warning,
          ]}
          numberOfLines={expanded ? undefined : 1}
        >
          {subtitle || phase}
        </Text>
      </View>
      {expanded ? (
        <ThemedChevronDown size={14} uniProps={mutedIconProps} />
      ) : (
        <ThemedChevronRight size={14} uniProps={mutedIconProps} />
      )}
    </Pressable>
  );
}

function WorkerDetails({
  worker,
  live,
  canStop,
  stopping,
  pendingBusy,
  canCollaborate,
  onStop,
  onFeedbackToLead,
}: WorkerCardProps) {
  const { t } = useTranslation();
  const stopWorker = canStop ? onStop : undefined;
  const stop = useCallback(() => stopWorker?.(worker.id), [stopWorker, worker.id]);
  const displayName = teamWorkerDisplayName(worker);
  const feedback = useCallback(
    () => onFeedbackToLead(displayName),
    [onFeedbackToLead, displayName],
  );
  const verdict =
    worker.reviewReport && t(`teamTrack.reviewVerdict.${worker.reviewReport.verdict}`);
  return (
    <View style={styles.details} testID={`team-worker-detail-${worker.id}`}>
      {canCollaborate || stopWorker ? (
        <View style={styles.actions}>
          {canCollaborate ? (
            <Button
              size="xs"
              variant="secondary"
              leftIcon={MessageSquare}
              onPress={feedback}
              testID="team-worker-detail-feedback"
            >
              {t("teamTrack.feedbackToLead")}
            </Button>
          ) : null}
          {stopWorker ? (
            <Button
              size="xs"
              variant="destructive"
              leftIcon={Square}
              disabled={pendingBusy}
              loading={stopping}
              accessibilityLabel={t("teamTrack.stopWorker", { name: displayName })}
              onPress={stop}
              testID={`team-worker-stop-${worker.id}`}
            >
              {t("teamTrack.stopAction")}
            </Button>
          ) : null}
        </View>
      ) : null}
      <WorkerMetadata worker={worker} live={live} />
      {live?.workingIntent ? (
        <Text style={styles.body} selectable>
          {live.workingIntent}
        </Text>
      ) : null}
      <DetailField
        title={t("teamTrack.assignmentTitle")}
        value={worker.assignment}
        testID="team-worker-detail-assignment"
      />
      <DetailField
        title={t("teamTrack.outcomeTitle")}
        value={worker.summary}
        testID="team-worker-detail-summary"
      />
      {worker.waitingReason ? (
        <Text style={styles.body} selectable testID="team-worker-detail-waiting">
          {worker.waitingReason}
        </Text>
      ) : null}
      <DetailField
        title={t("teamTrack.errorTitle")}
        value={worker.error}
        error
        testID="team-worker-detail-error"
      />
      {worker.checkpoint ? (
        <View style={styles.section} testID="team-worker-detail-checkpoint">
          <DetailField title={t("teamTrack.checkpoint.title")} value={worker.checkpoint.summary} />
          <DetailField
            title={t("teamTrack.checkpoint.nextSteps")}
            value={worker.checkpoint.nextSteps}
          />
          <DetailField
            title={t("teamTrack.checkpoint.blocker")}
            value={worker.checkpoint.blocker}
            error
          />
        </View>
      ) : null}
      {worker.reviewFocus || worker.reviewReport ? (
        <View style={styles.section} testID="team-worker-detail-review">
          {verdict ? (
            <Text style={worker.reviewReport?.verdict === "block" ? styles.error : styles.success}>
              {verdict}
            </Text>
          ) : null}
          <DetailField title={t("teamTrack.reviewFocus")} value={worker.reviewFocus} />
          <DetailField
            title={t("teamTrack.reviewEvidence")}
            value={worker.reviewReport?.evidence}
          />
        </View>
      ) : null}
    </View>
  );
}

export function TeamWorkerCard(props: WorkerCardProps) {
  const { worker, live, nested, onOpenTranscript, openIsSplit } = props;
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const toggle = useCallback(() => setExpanded((open) => !open), []);
  const open = useCallback(() => onOpenTranscript?.(worker.id), [onOpenTranscript, worker.id]);
  return (
    <View style={[styles.worker, nested && styles.nested]} testID={`team-worker-card-${worker.id}`}>
      {nested ? <View style={styles.connector} /> : null}
      <View style={styles.row}>
        <WorkerToggle worker={worker} live={live} expanded={expanded} toggle={toggle} />
        {live?.canOpen && onOpenTranscript ? (
          <Button
            size="sm"
            variant="ghost"
            style={styles.openButton}
            leftIcon={openIsSplit ? Columns2 : ExternalLink}
            accessibilityLabel={
              openIsSplit ? t("teamTrack.openTranscriptSplit") : t("teamTrack.openTranscript")
            }
            onPress={open}
            testID={`team-worker-open-${worker.id}`}
          />
        ) : null}
      </View>
      {expanded ? <WorkerDetails {...props} /> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  worker: { minWidth: 0 },
  nested: { paddingStart: theme.spacing[4] },
  connector: {
    position: "absolute",
    start: theme.spacing[1.5],
    top: 0,
    height: theme.spacing[6],
    width: theme.spacing[2],
    borderStartWidth: theme.borderWidth[1],
    borderBottomWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
  },
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  toggle: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingVertical: theme.spacing[1],
  },
  content: { flex: 1, minWidth: 0 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  name: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    lineHeight: 18,
    ...(isWeb ? { overflowWrap: "anywhere" as const } : {}),
  },
  status: {
    maxWidth: "50%",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  secondary: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm, lineHeight: 18 },
  modelRow: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  modelName: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
  },
  thinking: {
    flexShrink: 0,
    maxWidth: "50%",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    lineHeight: 16,
  },
  openButton: { width: 36, minHeight: 36, paddingHorizontal: 0 },
  details: {
    paddingStart: theme.spacing[4] + theme.spacing[1],
    paddingEnd: theme.spacing[1],
    paddingBottom: theme.spacing[3],
    gap: theme.spacing[2],
  },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[1] },
  metadata: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
    ...(isWeb ? { overflowWrap: "anywhere" as const } : {}),
  },
  engine: { fontWeight: theme.fontWeight.semibold },
  section: { gap: theme.spacing[2] },
  field: { gap: theme.spacing[0.5] },
  fieldLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  body: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    lineHeight: 19,
    ...(isWeb ? { overflowWrap: "anywhere" as const } : {}),
  },
  error: { color: theme.colors.destructive },
  warning: { color: theme.colors.statusWarning },
  success: { color: theme.colors.statusSuccess },
}));
