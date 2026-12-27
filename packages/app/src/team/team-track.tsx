import { useCallback, useMemo } from "react";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { ChevronDown, MessageSquare, PanelRight, StickyNote, Users } from "lucide-react-native";
import {
  TEAM_USER_SENDER_ID,
  type TeamMessage,
  type TeamView,
  type TeamWorkerPhase,
  type TeamWorkerView,
} from "@omp-desktop/protocol/agent-team";
import { StatusRing } from "@/components/status-ring";
import { composerPillStyles } from "@/composer/pill-styles";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Theme } from "@/styles/theme";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";
import { countTeamWorkers, type TeamMemberPresentation } from "./team-workbench";
import type { TeamConnection } from "./use-agent-team";
import { teamWorkerDisplayName } from "./worker-name";

export type { TeamMemberPresentation };

export interface TeamTrackProps {
  view: TeamView | null;
  selected: boolean;
  compact: boolean;
  presentation?: "pill" | "overview";
  connection: TeamConnection;
  lead: TeamMemberPresentation;
  unread?: number;
  notesChanged?: boolean;
  latestMessage?: TeamMessage;
  workbenchOpen: boolean;
  onToggleWorkbench: () => void;
}

const NO_WORKERS: readonly TeamWorkerView[] = [];
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedUsers = withUnistyles(Users);
const ThemedMessage = withUnistyles(MessageSquare);
const ThemedNote = withUnistyles(StickyNote);
const ThemedPanelRight = withUnistyles(PanelRight);
const primaryIconProps = (theme: Theme) => ({ color: theme.colors.primary });
const mutedIconProps = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function resolveTeamStatus(input: {
  awaitingUser: number;
  awaitingReply: boolean;
  failed: boolean;
  gateBlocked: boolean;
  connection: TeamConnection;
  phases: ReadonlyMap<TeamWorkerPhase, number>;
  selected: boolean;
  leadStarted: boolean;
  completed: number;
  total: number;
}): SidebarStateBucket | null {
  if (input.awaitingUser > 0 || input.awaitingReply) return "needs_input";
  if (input.failed || input.gateBlocked || input.connection === "error") return "failed";
  if (
    input.connection === "ready" &&
    (input.phases.has("running") ||
      input.phases.has("starting") ||
      (input.selected && input.leadStarted))
  ) {
    return "running";
  }
  if (input.completed > 0 && input.completed === input.total) return "attention";
  return null;
}

function resolveConnectionLabel(
  connection: TeamConnection,
  t: (key: string) => string,
): string | null {
  if (connection === "offline") return t("teamTrack.offline");
  if (connection === "error") return t("teamTrack.error");
  if (connection === "loading") return t("teamTrack.loading");
  return null;
}

function TeamStatusIndicator({ status }: { status: SidebarStateBucket | null }) {
  if (status === "running") {
    return <StatusRing backdrop="surface1" />;
  }
  if (status === "needs_input") {
    return <View style={[styles.statusDot, styles.dotWarning]} />;
  }
  if (status === "failed") {
    return <View style={[styles.statusDot, styles.dotDanger]} />;
  }
  if (status === "attention") {
    return <View style={[styles.statusDot, styles.dotSuccess]} />;
  }
  return null;
}

function resolveTrackLabels(input: {
  t: TFunction;
  completed: number;
  total: number;
  overview: boolean;
  compact: boolean;
  connection: TeamConnection;
  status: SidebarStateBucket | null;
  failed: boolean;
  gate: NonNullable<TeamView["cycle"]>["reviewGate"];
  awaitingUser: number;
  awaitingReply: boolean;
  awaitingLead: number;
}) {
  const {
    t,
    completed,
    total,
    overview,
    compact,
    connection,
    status,
    failed,
    gate,
    awaitingUser,
    awaitingReply,
    awaitingLead,
  } = input;
  const connectionLabel = resolveConnectionLabel(connection, t);
  const countLabel = total > 0 ? `${completed}/${total}` : "0";
  const mainLabel =
    total > 0
      ? t("teamTrack.pillProgress", { completed, total })
      : (connectionLabel ?? t("teamTrack.waiting"));
  const fullLabel = total > 0 && connectionLabel ? `${mainLabel} · ${connectionLabel}` : mainLabel;
  const title = t(overview ? "teamTrack.overview" : "teamTrack.workbenchTitle");
  const pillLabel = compact ? countLabel : fullLabel;
  const approvalLabel = overview
    ? t("teamTrack.approvals.sectionTitle", { count: awaitingUser })
    : t("teamTrack.approval.human");
  const accessibilityLabel = [
    title,
    total > 0 ? t("teamTrack.progress", { completed, total }) : mainLabel,
    status === "failed" && failed ? t("teamTrack.state.failed") : null,
    gate
      ? `${t("teamTrack.gate.title")}: ${t(`teamTrack.gate.state.${gate.state}`)} · ${t("teamTrack.gate.progress", gate)}`
      : null,
    awaitingReply ? t("teamTrack.state.awaiting_user") : null,
    awaitingUser > 0 ? approvalLabel : null,
    awaitingLead > 0 ? t("teamTrack.approval.lead") : null,
    total > 0 ? connectionLabel : null,
  ]
    .filter(Boolean)
    .join(", ");
  return {
    label: overview ? title : pillLabel,
    overviewStatus: total > 0 ? countLabel : mainLabel,
    accessibilityLabel,
  };
}

function activitySummary(t: TFunction, props: TeamTrackProps) {
  const { latestMessage, view, workbenchOpen, unread, notesChanged } = props;
  const sender = latestMessage?.senderId;
  let senderLabel;
  if (sender === TEAM_USER_SENDER_ID) senderLabel = t("teamTrack.you");
  else if (sender === view?.leadId) senderLabel = view?.setup.leadName || t("teamTrack.lead");
  else {
    const worker = view?.cycle?.workers.find((member) => member.id === sender);
    if (worker) senderLabel = teamWorkerDisplayName(worker);
  }
  const preview =
    !workbenchOpen && latestMessage
      ? `${senderLabel ? `${senderLabel}: ` : ""}${latestMessage.text.replace(/\s+/g, " ").slice(0, 80)}`
      : null;
  const description = [
    unread ? t("teamTrack.unread", { count: unread }) : null,
    notesChanged ? t("teamTrack.notesChanged") : null,
    preview,
  ]
    .filter(Boolean)
    .join(", ");
  return { preview, description };
}

function ActivityBadge({
  preview,
  compact,
  unread = 0,
  notesChanged,
}: {
  preview: string | null;
  compact: boolean;
  unread?: number;
  notesChanged?: boolean;
}) {
  return (
    <>
      {unread > 0 || preview ? (
        <View style={styles.activity} testID="team-track-activity">
          <ThemedMessage size={13} uniProps={unread ? primaryIconProps : mutedIconProps} />
          {unread > 0 ? <Text style={styles.unread}>{unread}</Text> : null}
          {preview ? (
            <Text numberOfLines={1} style={[styles.preview, compact && styles.compactPreview]}>
              {preview}
            </Text>
          ) : null}
        </View>
      ) : null}
      {notesChanged ? <ThemedNote size={14} uniProps={primaryIconProps} /> : null}
    </>
  );
}

function useTrackStatus({
  view,
  selected,
  compact,
  presentation,
  connection,
  lead,
}: TeamTrackProps) {
  const { t } = useTranslation();
  const cycle = view?.cycle;
  const workers = cycle?.workers ?? NO_WORKERS;
  const { phases, awaitingUser, awaitingLead, completed } = useMemo(
    () => countTeamWorkers(workers),
    [workers],
  );
  const failed = phases.has("failed") || phases.has("blocked") || Boolean(cycle?.error);
  const gate = cycle?.reviewGate;
  const awaitingReply = cycle?.phase === "awaiting_user";
  const status = resolveTeamStatus({
    awaitingUser,
    awaitingReply,
    failed,
    gateBlocked: gate?.state === "blocked",
    connection,
    phases,
    selected,
    leadStarted: lead.startedAt !== null,
    completed,
    total: workers.length,
  });
  const overview = presentation === "overview";
  const { label, overviewStatus, accessibilityLabel } = resolveTrackLabels({
    t,
    completed,
    total: workers.length,
    overview,
    compact,
    connection,
    status,
    failed,
    gate,
    awaitingUser,
    awaitingReply,
    awaitingLead,
  });
  return { label, overviewStatus, accessibilityLabel, status, awaitingUser, overview };
}

export function TeamTrack(props: TeamTrackProps) {
  const { compact, unread, notesChanged, workbenchOpen, onToggleWorkbench } = props;
  const { t } = useTranslation();
  const { label, overviewStatus, accessibilityLabel, status, awaitingUser, overview } =
    useTrackStatus(props);
  const EndIcon = overview ? ThemedChevronDown : ThemedPanelRight;
  const { preview, description } = activitySummary(t, props);
  const accessibleSummary = [accessibilityLabel, description].filter(Boolean).join(", ");

  const accessibilityState = useMemo(() => ({ expanded: workbenchOpen }), [workbenchOpen]);
  const resolvePillStyle = useCallback(
    ({ pressed }: PressableStateCallbackType) => [
      composerPillStyles.body,
      overview ? styles.overviewButton : null,
      workbenchOpen || pressed ? composerPillStyles.bodyActive : null,
      workbenchOpen ? styles.pillOpen : null,
      awaitingUser > 0 ? styles.pillNeedsAttention : null,
    ],
    [awaitingUser, overview, workbenchOpen],
  );
  const iconUniProps = workbenchOpen ? primaryIconProps : mutedIconProps;

  return (
    <Tooltip delayDuration={200} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accessibleSummary}
          accessibilityState={accessibilityState}
          onPress={onToggleWorkbench}
          style={resolvePillStyle}
          testID={overview ? "team-overview" : "team-track"}
        >
          <ThemedUsers size={15} uniProps={iconUniProps} />
          <TeamStatusIndicator status={status} />
          <Text
            style={[
              composerPillStyles.label,
              workbenchOpen ? composerPillStyles.labelActive : null,
              overview ? styles.overviewTitle : null,
            ]}
            numberOfLines={1}
          >
            {label}
          </Text>
          {overview ? (
            <Text style={styles.overviewStatus} numberOfLines={1}>
              {overviewStatus}
            </Text>
          ) : null}
          <ActivityBadge
            preview={preview}
            compact={compact}
            unread={unread}
            notesChanged={notesChanged}
          />
          {awaitingUser > 0 ? (
            <View style={styles.attentionBadge} testID="team-track-approval-badge">
              <Text style={styles.attentionBadgeText}>{awaitingUser}</Text>
            </View>
          ) : null}
          {overview || awaitingUser === 0 ? (
            <EndIcon size={overview ? 15 : 13} uniProps={iconUniProps} />
          ) : null}
        </Pressable>
      </TooltipTrigger>
      <TooltipContent side="top" align="start" offset={8}>
        <Text style={styles.tooltipText}>
          {workbenchOpen ? t("teamTrack.closeWorkbench") : t("teamTrack.openWorkbench")}
        </Text>
      </TooltipContent>
    </Tooltip>
  );
}

const styles = StyleSheet.create((theme) => ({
  overviewButton: {
    minHeight: 44,
    maxWidth: "100%",
  },
  overviewTitle: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.semibold,
  },
  overviewStatus: {
    flexShrink: 1,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  pillOpen: {
    borderColor: theme.colors.primary,
  },
  pillNeedsAttention: {
    borderColor: theme.colors.statusWarning,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: theme.borderRadius.full,
  },
  dotWarning: {
    backgroundColor: theme.colors.statusWarning,
  },
  dotDanger: {
    backgroundColor: theme.colors.destructive,
  },
  dotSuccess: {
    backgroundColor: theme.colors.statusSuccess,
  },
  activity: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  unread: {
    color: theme.colors.primary,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  preview: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    flexShrink: 1,
    maxWidth: 160,
  },
  compactPreview: {
    maxWidth: 92,
  },
  attentionBadge: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.statusWarning,
    alignItems: "center",
    justifyContent: "center",
  },
  attentionBadgeText: {
    color: theme.colors.primaryForeground,
    fontSize: 11,
    fontWeight: theme.fontWeight.bold,
  },
  tooltipText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
}));
