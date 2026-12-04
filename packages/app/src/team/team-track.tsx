import { useCallback, useMemo } from "react";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { PanelRight, Users } from "lucide-react-native";
import type { TeamView, TeamWorkerPhase, TeamWorkerView } from "@omp-desktop/protocol/agent-team";
import { StatusRing } from "@/components/status-ring";
import { composerPillStyles } from "@/composer/pill-styles";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Theme } from "@/styles/theme";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";
import { countTeamWorkers, type TeamMemberPresentation } from "./team-workbench";
import type { TeamConnection } from "./use-agent-team";

export type { TeamMemberPresentation };

export interface TeamTrackProps {
  view: TeamView | null;
  selected: boolean;
  compact: boolean;
  connection: TeamConnection;
  lead: TeamMemberPresentation;
  workbenchOpen: boolean;
  onToggleWorkbench: () => void;
}

const NO_WORKERS: readonly TeamWorkerView[] = [];
const ThemedUsers = withUnistyles(Users);
const ThemedPanelRight = withUnistyles(PanelRight);
const primaryIconProps = (theme: Theme) => ({ color: theme.colors.primary });
const mutedIconProps = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function resolveTeamStatus(input: {
  awaitingUser: number;
  failed: boolean;
  gateBlocked: boolean;
  connection: TeamConnection;
  phases: ReadonlyMap<TeamWorkerPhase, number>;
  selected: boolean;
  leadStarted: boolean;
  completed: number;
  total: number;
}): SidebarStateBucket | null {
  if (input.awaitingUser > 0) return "needs_input";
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

export function TeamTrack({
  view,
  selected,
  compact,
  connection,
  lead,
  workbenchOpen,
  onToggleWorkbench,
}: TeamTrackProps) {
  const { t } = useTranslation();
  const workers = view?.cycle?.workers ?? NO_WORKERS;
  const { phases, awaitingUser, awaitingLead, completed } = useMemo(
    () => countTeamWorkers(workers),
    [workers],
  );
  const failed = phases.has("failed") || phases.has("blocked") || Boolean(view?.cycle?.error);
  const gate = view?.cycle?.reviewGate;
  const status = resolveTeamStatus({
    awaitingUser,
    failed,
    gateBlocked: gate?.state === "blocked",
    connection,
    phases,
    selected,
    leadStarted: lead.startedAt !== null,
    completed,
    total: workers.length,
  });
  const connectionLabel = resolveConnectionLabel(connection, t);
  const mainLabel =
    workers.length > 0
      ? t("teamTrack.pillProgress", { completed, total: workers.length })
      : (connectionLabel ?? t("teamTrack.waiting"));
  const fullLabel =
    workers.length > 0 && connectionLabel ? `${mainLabel} · ${connectionLabel}` : mainLabel;
  const compactLabel = workers.length > 0 ? `${completed}/${workers.length}` : "0";
  const displayLabel = compact ? compactLabel : fullLabel;

  const accessibilityLabel = [
    t("teamTrack.workbenchTitle"),
    workers.length > 0 ? t("teamTrack.progress", { completed, total: workers.length }) : mainLabel,
    status === "failed" && failed ? t("teamTrack.state.failed") : null,
    gate
      ? `${t("teamTrack.gate.title")}: ${t(`teamTrack.gate.state.${gate.state}`)} · ${t("teamTrack.gate.progress", gate)}`
      : null,
    awaitingUser > 0 ? t("teamTrack.approval.human") : null,
    awaitingLead > 0 ? t("teamTrack.approval.lead") : null,
    workers.length > 0 ? connectionLabel : null,
  ]
    .filter(Boolean)
    .join(", ");

  const accessibilityState = useMemo(() => ({ expanded: workbenchOpen }), [workbenchOpen]);
  const resolvePillStyle = useCallback(
    ({ pressed }: PressableStateCallbackType) => [
      composerPillStyles.body,
      workbenchOpen || pressed ? composerPillStyles.bodyActive : null,
      workbenchOpen ? styles.pillOpen : null,
      awaitingUser > 0 ? styles.pillNeedsAttention : null,
    ],
    [awaitingUser, workbenchOpen],
  );
  const iconUniProps = workbenchOpen ? primaryIconProps : mutedIconProps;

  return (
    <Tooltip delayDuration={200} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
          accessibilityState={accessibilityState}
          onPress={onToggleWorkbench}
          style={resolvePillStyle}
          testID="team-track"
        >
          <ThemedUsers size={15} uniProps={iconUniProps} />
          <TeamStatusIndicator status={status} />
          <Text
            style={[composerPillStyles.label, workbenchOpen ? composerPillStyles.labelActive : null]}
            numberOfLines={1}
          >
            {displayLabel}
          </Text>
          {awaitingUser > 0 ? (
            <View style={styles.attentionBadge} testID="team-track-approval-badge">
              <Text style={styles.attentionBadgeText}>{awaitingUser}</Text>
            </View>
          ) : (
            <ThemedPanelRight size={13} uniProps={iconUniProps} />
          )}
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
