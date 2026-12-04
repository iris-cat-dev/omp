import { useCallback } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  Brain,
  CheckCircle2,
  Circle,
  CircleAlert,
  Clock3,
  Columns2,
  ExternalLink,
  FolderCode,
  MessageSquare,
  ShieldCheck,
  Square,
} from "lucide-react-native";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type { TeamWorkerPhase, TeamWorkerView } from "@omp-desktop/protocol/agent-team";
import { StatusRing } from "@/components/status-ring";
import { Button } from "@/components/ui/button";
import type { Theme } from "@/styles/theme";
import type { PendingPermission } from "@/types/shared";
import { TeamInlineApprovalCard } from "./team-approval-inline";

export interface TeamMemberPresentation {
  modelId: string | null;
  workingIntent: string | null;
  startedAt: Date | null;
  canOpen: boolean;
  provider?: "omp" | "antigravity";
  name?: string | null;
}

const ThemedCheckCircle2 = withUnistyles(CheckCircle2);
const ThemedCircleAlert = withUnistyles(CircleAlert);
const ThemedClock3 = withUnistyles(Clock3);
const ThemedCircle = withUnistyles(Circle);
const ThemedShieldCheck = withUnistyles(ShieldCheck);
const ThemedBrain = withUnistyles(Brain);
const ThemedFolderCode = withUnistyles(FolderCode);

const successIconProps = (theme: Theme) => ({ color: theme.colors.statusSuccess });
const dangerIconProps = (theme: Theme) => ({ color: theme.colors.destructive });
const warningIconProps = (theme: Theme) => ({ color: theme.colors.statusWarning });
const primaryIconProps = (theme: Theme) => ({ color: theme.colors.primary });
const mutedIconProps = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export function shortModelLabel(modelId: string | null, fallback: string): string {
  if (!modelId) return fallback;
  const slash = modelId.indexOf("/");
  return slash >= 0 ? modelId.slice(slash + 1) : modelId;
}

function formatStartTime(date: Date | null): string | null {
  if (!date) return null;
  try {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return null;
  }
}

export function WorkerPhaseIcon({ phase }: { phase: TeamWorkerPhase }) {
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

function WorkerScopeChips({ worker, compact }: { worker: TeamWorkerView; compact: boolean }) {
  const { t } = useTranslation();
  if (worker.readOnly || worker.role === "reviewer") {
    return (
      <View style={styles.scopeChip}>
        <Text style={styles.scopeChipText}>{t("teamTrack.readOnlyScope")}</Text>
      </View>
    );
  }
  const files = worker.files ?? [];
  if (files.length === 0) {
    return (
      <View style={styles.scopeChip}>
        <ThemedFolderCode size={11} uniProps={mutedIconProps} />
        <Text style={styles.scopeChipText}>{t("teamTrack.wholeWorkspace")}</Text>
      </View>
    );
  }
  const visible = compact ? files.slice(0, 2) : files;
  const overflow = compact ? files.length - visible.length : 0;
  return (
    <>
      {visible.map((file) => (
        <View key={file} style={styles.scopeChip}>
          <ThemedFolderCode size={11} uniProps={mutedIconProps} />
          <Text style={styles.scopeChipText} numberOfLines={1}>
            {file}
          </Text>
        </View>
      ))}
      {overflow > 0 ? (
        <View style={styles.scopeChip}>
          <Text style={styles.scopeChipText}>+{overflow}</Text>
        </View>
      ) : null}
    </>
  );
}

export function TeamWorkerCard({
  worker,
  live,
  nested,
  canStop,
  stopping,
  pendingBusy,
  onSelect,
  onOpenTranscript,
  openIsSplit,
  onStop,
}: {
  worker: TeamWorkerView;
  live?: TeamMemberPresentation;
  nested: boolean;
  canStop: boolean;
  stopping: boolean;
  pendingBusy: boolean;
  onSelect: (id: string) => void;
  onOpenTranscript?: (id: string) => void;
  openIsSplit: boolean;
  onStop?: (id: string) => void;
}) {
  const { t } = useTranslation();
  const provider = worker.provider ?? "omp";
  const isAgy = provider === "antigravity";
  const resolvedModelId = live?.modelId ?? worker.modelId;
  const modelText = isAgy
    ? shortModelLabel(resolvedModelId, t("teamTrack.antigravityDefaultModel"))
    : shortModelLabel(resolvedModelId, "OMP");
  const startedTime = formatStartTime(live?.startedAt ?? null);
  const previewText =
    live?.workingIntent ??
    worker.error ??
    worker.waitingReason ??
    worker.summary ??
    worker.assignment ??
    null;

  const handleSelect = useCallback(() => onSelect(worker.id), [onSelect, worker.id]);
  const handleOpen = useCallback(() => onOpenTranscript?.(worker.id), [onOpenTranscript, worker.id]);
  const handleStop = useCallback(() => onStop?.(worker.id), [onStop, worker.id]);

  return (
    <View
      style={[styles.workerCard, nested ? styles.workerCardNested : null]}
      testID={`team-worker-card-${worker.id}`}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${worker.name}, ${t(`teamTrack.state.${worker.phase}`)}`}
        onPress={handleSelect}
        style={styles.workerCardMain}
        testID={`team-worker-select-${worker.id}`}
      >
        <View style={styles.workerHeaderRow}>
          <View style={styles.workerTitleGroup}>
            <WorkerPhaseIcon phase={worker.phase} />
            <Text style={styles.workerName} numberOfLines={1}>
              {worker.name}
            </Text>
            {worker.role === "reviewer" ? (
              <View style={styles.reviewerBadge}>
                <ThemedShieldCheck size={11} uniProps={primaryIconProps} />
                <Text style={styles.reviewerBadgeText}>{t("teamTrack.role.reviewer")}</Text>
              </View>
            ) : null}
          </View>
          <Text style={styles.workerPhaseText}>{t(`teamTrack.state.${worker.phase}`)}</Text>
        </View>

        <View style={styles.metaChipRow}>
          <View style={[styles.engineBadge, isAgy ? styles.engineBadgeAgy : null]}>
            <Text style={[styles.engineBadgeText, isAgy ? styles.engineBadgeTextAgy : null]}>
              {isAgy ? t("teamTrack.engineAntigravity") : t("teamTrack.engineOmp")}
            </Text>
          </View>
          <Text style={styles.modelLabel} numberOfLines={1}>
            {modelText}
          </Text>
          {worker.thinkingOptionId ? (
            <View style={styles.subtleChip}>
              <ThemedBrain size={11} uniProps={mutedIconProps} />
              <Text style={styles.subtleChipText}>{worker.thinkingOptionId}</Text>
            </View>
          ) : null}
          {typeof worker.modelSelection === "object" ? (
            <View style={styles.subtleChip}>
              <Text style={styles.subtleChipText}>
                {t(`teamTrack.difficulty.${worker.modelSelection.difficulty}`)} ·{" "}
                {worker.modelSelection.score}
              </Text>
            </View>
          ) : null}
          {startedTime && (worker.phase === "running" || worker.phase === "starting") ? (
            <Text style={styles.startedLabel}>{t("teamTrack.started", { time: startedTime })}</Text>
          ) : null}
        </View>

        <View style={styles.scopeRow}>
          <WorkerScopeChips worker={worker} compact />
        </View>

        {previewText ? (
          <Text
            style={[
              styles.workerPreview,
              worker.phase === "failed" || worker.phase === "blocked" ? styles.errorText : null,
            ]}
            numberOfLines={2}
          >
            {previewText}
          </Text>
        ) : null}

        {worker.approvalStage === "human" ? (
          <View style={styles.approvalPill}>
            <ThemedCircleAlert size={12} uniProps={warningIconProps} />
            <Text style={styles.approvalPillText}>{t("teamTrack.approval.human")}</Text>
          </View>
        ) : null}

        {worker.reviewReport ? (
          <View style={styles.reviewPill}>
            <Text
              style={[
                styles.reviewPillText,
                worker.reviewReport.verdict === "block" ? styles.errorText : styles.successText,
              ]}
            >
              {t(`teamTrack.reviewVerdict.${worker.reviewReport.verdict}`)}
              {worker.reviewFocus ? ` · ${worker.reviewFocus}` : ""}
            </Text>
          </View>
        ) : null}
      </Pressable>

      <View style={styles.workerCardActions}>
        <Button
          size="xs"
          variant="ghost"
          onPress={handleSelect}
          testID={`team-worker-inspect-${worker.id}`}
        >
          {t("teamTrack.inspectDetails")}
        </Button>
        {live?.canOpen && onOpenTranscript ? (
          <Button
            size="xs"
            variant="ghost"
            leftIcon={openIsSplit ? Columns2 : ExternalLink}
            onPress={handleOpen}
            testID={`team-worker-open-${worker.id}`}
          >
            {openIsSplit ? t("teamTrack.openTranscriptSplit") : t("teamTrack.openTranscript")}
          </Button>
        ) : null}
        {canStop && onStop ? (
          <Button
            size="xs"
            variant="ghost"
            leftIcon={Square}
            disabled={pendingBusy}
            loading={stopping}
            accessibilityLabel={t("teamTrack.stopWorker", { name: worker.name })}
            onPress={handleStop}
            testID={`team-worker-stop-${worker.id}`}
          >
            {t("teamTrack.stopAction")}
          </Button>
        ) : null}
      </View>
    </View>
  );
}

export function TeamWorkerDetailView({
  worker,
  live,
  serverId,
  client,
  permissions,
  canStop,
  stopping,
  pendingBusy,
  canCollaborate,
  openIsSplit,
  onBack,
  onOpenTranscript,
  onStop,
  onFeedbackToLead,
}: {
  worker: TeamWorkerView;
  live?: TeamMemberPresentation;
  serverId: string;
  client: DaemonClient | null;
  permissions: readonly PendingPermission[];
  canStop: boolean;
  stopping: boolean;
  pendingBusy: boolean;
  canCollaborate: boolean;
  openIsSplit: boolean;
  onBack: () => void;
  onOpenTranscript?: (id: string) => void;
  onStop?: (id: string) => void;
  onFeedbackToLead: (workerName: string) => void;
}) {
  const { t } = useTranslation();
  const provider = worker.provider ?? "omp";
  const isAgy = provider === "antigravity";
  const resolvedModelId = live?.modelId ?? worker.modelId;
  const modelText = isAgy
    ? (resolvedModelId ?? t("teamTrack.antigravityDefaultModel"))
    : (resolvedModelId ?? "OMP");

  const handleOpen = useCallback(() => onOpenTranscript?.(worker.id), [onOpenTranscript, worker.id]);
  const handleStop = useCallback(() => onStop?.(worker.id), [onStop, worker.id]);
  const handleFeedback = useCallback(
    () => onFeedbackToLead(worker.name),
    [onFeedbackToLead, worker.name],
  );

  return (
    <ScrollView
      style={styles.bodyScroll}
      contentContainerStyle={styles.bodyContent}
      testID={`team-worker-detail-${worker.id}`}
    >
      <View style={styles.detailBackBar}>
        <Button
          size="xs"
          variant="ghost"
          leftIcon={ArrowLeft}
          onPress={onBack}
          testID="team-worker-detail-back"
        >
          {t("teamTrack.backToList")}
        </Button>
        <View style={styles.detailHeaderActions}>
          {live?.canOpen && onOpenTranscript ? (
            <Button
              size="xs"
              variant="secondary"
              leftIcon={openIsSplit ? Columns2 : ExternalLink}
              onPress={handleOpen}
              testID="team-worker-detail-open"
            >
              {openIsSplit ? t("teamTrack.openTranscriptSplit") : t("teamTrack.openTranscript")}
            </Button>
          ) : null}
          {canStop && onStop ? (
            <Button
              size="xs"
              variant="destructive"
              leftIcon={Square}
              disabled={pendingBusy}
              loading={stopping}
              onPress={handleStop}
            >
              {t("teamTrack.stopAction")}
            </Button>
          ) : null}
        </View>
      </View>

      <View style={styles.detailSummaryCard}>
        <View style={styles.workerHeaderRow}>
          <View style={styles.workerTitleGroup}>
            <WorkerPhaseIcon phase={worker.phase} />
            <Text style={styles.detailWorkerName} selectable>
              {worker.name}
            </Text>
          </View>
          <Text style={styles.workerPhaseText}>{t(`teamTrack.state.${worker.phase}`)}</Text>
        </View>

        <View style={styles.metaChipRow}>
          <View style={[styles.engineBadge, isAgy ? styles.engineBadgeAgy : null]}>
            <Text style={[styles.engineBadgeText, isAgy ? styles.engineBadgeTextAgy : null]}>
              {isAgy ? t("teamTrack.engineAntigravity") : t("teamTrack.engineOmp")}
            </Text>
          </View>
          <Text style={styles.detailModelId} selectable>
            {modelText}
          </Text>
          {worker.thinkingOptionId ? (
            <View style={styles.subtleChip}>
              <ThemedBrain size={11} uniProps={mutedIconProps} />
              <Text style={styles.subtleChipText}>{worker.thinkingOptionId}</Text>
            </View>
          ) : null}
        </View>

        <View style={styles.detailField}>
          <Text style={styles.detailFieldLabel}>{t("teamTrack.writeScope")}</Text>
          <View style={styles.scopeRow}>
            <WorkerScopeChips worker={worker} compact={false} />
          </View>
        </View>

        {live?.workingIntent ? (
          <View style={styles.detailField}>
            <Text style={styles.detailFieldValue}>{live.workingIntent}</Text>
          </View>
        ) : null}
      </View>

      {permissions.length > 0 ? (
        <View style={styles.detailSection}>
          <Text style={styles.detailSectionTitle}>
            {t("teamTrack.approvals.sectionTitle", { count: permissions.length })}
          </Text>
          {permissions.map((permission) => (
            <TeamInlineApprovalCard
              key={permission.request.id}
              serverId={serverId}
              permission={permission}
              workerName={worker.name}
              client={client}
            />
          ))}
        </View>
      ) : null}

      {worker.assignment ? (
        <View style={styles.detailSection} testID="team-worker-detail-assignment">
          <Text style={styles.detailSectionTitle}>{t("teamTrack.assignmentTitle")}</Text>
          <View style={styles.detailTextBox}>
            <Text style={styles.detailTextBody} selectable>
              {worker.assignment}
            </Text>
          </View>
        </View>
      ) : null}

      {worker.summary ? (
        <View style={styles.detailSection} testID="team-worker-detail-summary">
          <Text style={styles.detailSectionTitle}>{t("teamTrack.outcomeTitle")}</Text>
          <View style={styles.detailTextBox}>
            <Text style={styles.detailTextBody} selectable>
              {worker.summary}
            </Text>
          </View>
        </View>
      ) : null}

      {worker.error ? (
        <View style={styles.detailSection} testID="team-worker-detail-error">
          <Text style={styles.detailSectionTitle}>{t("teamTrack.errorTitle")}</Text>
          <View style={[styles.detailTextBox, styles.detailErrorBox]}>
            <Text style={styles.errorText} selectable>
              {worker.error}
            </Text>
          </View>
        </View>
      ) : null}

      {worker.checkpoint ? (
        <View style={styles.detailSection} testID="team-worker-detail-checkpoint">
          <Text style={styles.detailSectionTitle}>{t("teamTrack.checkpoint.title")}</Text>
          <View style={styles.detailTextBox}>
            <Text style={styles.detailTextBody} selectable>
              {worker.checkpoint.summary}
            </Text>
            {worker.checkpoint.nextSteps ? (
              <View style={styles.detailField}>
                <Text style={styles.detailFieldLabel}>{t("teamTrack.checkpoint.nextSteps")}</Text>
                <Text style={styles.detailTextBody} selectable>
                  {worker.checkpoint.nextSteps}
                </Text>
              </View>
            ) : null}
            {worker.checkpoint.blocker ? (
              <View style={styles.detailField}>
                <Text style={styles.detailFieldLabel}>{t("teamTrack.checkpoint.blocker")}</Text>
                <Text style={styles.errorText} selectable>
                  {worker.checkpoint.blocker}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
      ) : null}

      {worker.reviewReport ? (
        <View style={styles.detailSection} testID="team-worker-detail-review">
          <Text style={styles.detailSectionTitle}>
            {t(`teamTrack.reviewVerdict.${worker.reviewReport.verdict}`)}
            {worker.reviewFocus ? ` · ${worker.reviewFocus}` : ""}
          </Text>
          <View style={styles.detailTextBox}>
            <Text style={styles.detailFieldLabel}>{t("teamTrack.reviewEvidence")}</Text>
            <Text style={styles.detailTextBody} selectable>
              {worker.reviewReport.evidence}
            </Text>
          </View>
        </View>
      ) : null}

      {canCollaborate ? (
        <Button
          size="sm"
          variant="secondary"
          leftIcon={MessageSquare}
          onPress={handleFeedback}
          testID="team-worker-detail-feedback"
        >
          {t("teamTrack.feedbackToLead")}
        </Button>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  bodyScroll: {
    flex: 1,
    minHeight: 0,
  },
  bodyContent: {
    padding: theme.spacing[3],
    gap: theme.spacing[3],
  },
  workerCard: {
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
    overflow: "hidden",
  },
  workerCardNested: {
    marginLeft: theme.spacing[4],
    borderLeftWidth: 2,
    borderLeftColor: theme.colors.borderAccent,
  },
  workerCardMain: {
    padding: theme.spacing[3],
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
  workerName: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    flexShrink: 1,
  },
  workerPhaseText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    flexShrink: 0,
  },
  reviewerBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: theme.spacing[1],
    paddingVertical: 1,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface2,
  },
  reviewerBadgeText: {
    color: theme.colors.primary,
    fontSize: 11,
    fontWeight: theme.fontWeight.medium,
  },
  metaChipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1],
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
  subtleChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: theme.spacing[1],
    paddingVertical: 1,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface2,
  },
  subtleChipText: {
    color: theme.colors.foregroundMuted,
    fontSize: 11,
  },
  startedLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  scopeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[1],
  },
  scopeChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    maxWidth: "100%",
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 2,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface1,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  scopeChipText: {
    color: theme.colors.foregroundMuted,
    fontSize: 11,
    flexShrink: 1,
  },
  workerPreview: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  approvalPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  approvalPillText: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  reviewPill: {
    flexDirection: "row",
    alignItems: "center",
  },
  reviewPillText: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  workerCardActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  detailBackBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  detailHeaderActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  detailSummaryCard: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  detailWorkerName: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    flexShrink: 1,
  },
  detailModelId: {
    color: theme.colors.foreground,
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
  detailField: {
    gap: theme.spacing[1],
  },
  detailFieldLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  detailFieldValue: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  errorText: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  successText: {
    color: theme.colors.statusSuccess,
  },
}));
