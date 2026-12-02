import { useState } from "react";
import { Text, View } from "react-native";
import { ChevronDown, ChevronUp } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { AgentPermissionRequest } from "@omp-desktop/protocol/agent-types";
import { Button } from "@/components/ui/button";
import { isWeb } from "@/constants/platform";

function readText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function TeamApprovalDetails({
  request,
  workerName,
}: {
  request: AgentPermissionRequest;
  workerName: string;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [focused, setFocused] = useState(false);
  const detail = request.detail;
  const command = detail?.type === "shell" ? readText(detail.command) : undefined;
  const target =
    detail?.type === "edit" || detail?.type === "write" ? readText(detail.filePath) : undefined;
  const original = readText(request.metadata?.approvalPrompt) ?? readText(request.description);
  const heading = t(
    request.name === "bash" ? "teamTrack.toolApproval.shell" : "teamTrack.toolApproval.file",
  );

  return (
    <View style={styles.content} testID="team-tool-approval-details">
      <View style={styles.heading}>
        <Text style={styles.worker}>{t("teamTrack.approval.card", { name: workerName })}</Text>
        <Text accessibilityRole="header" style={styles.title}>
          {heading}
        </Text>
      </View>

      {!command && !target && !original ? (
        <Text style={styles.warning}>{t("teamTrack.toolApproval.missingDetails")}</Text>
      ) : null}
      {!expanded && (command || target || original) ? (
        <View style={styles.request}>
          {command ? (
            <ApprovalDatum
              label={t("teamTrack.toolApproval.command")}
              value={command}
              summary
              testID="team-tool-approval-command"
            />
          ) : target ? (
            <ApprovalDatum label={t("teamTrack.toolApproval.path")} value={target} summary />
          ) : original ? (
            <ApprovalDatum label={t("teamTrack.toolApproval.original")} value={original} summary />
          ) : null}
        </View>
      ) : null}

      {original ? (
        <Button
          variant="ghost"
          size="xs"
          leftIcon={expanded ? ChevronUp : ChevronDown}
          accessibilityState={{ expanded }}
          aria-expanded={expanded}
          onPress={() => setExpanded((current) => !current)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={focused ? [styles.disclosure, styles.disclosureFocused] : styles.disclosure}
          testID="team-tool-approval-details-toggle"
        >
          {t(
            expanded ? "teamTrack.toolApproval.hideDetails" : "teamTrack.toolApproval.showDetails",
          )}
        </Button>
      ) : null}

      {expanded && original ? (
        <View style={styles.request}>
          <ApprovalDatum
            label={t("teamTrack.toolApproval.original")}
            value={original}
            testID="team-tool-approval-original"
          />
        </View>
      ) : null}
    </View>
  );
}

function ApprovalDatum({
  label,
  value,
  summary,
  testID,
}: {
  label: string;
  value: string;
  summary?: boolean;
  testID?: string;
}) {
  return (
    <View style={styles.datum}>
      <Text style={styles.label}>{label}</Text>
      <Text
        selectable={!summary}
        numberOfLines={summary ? 4 : undefined}
        style={styles.value}
        testID={testID}
      >
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: {
    gap: theme.spacing[2],
    minWidth: 0,
  },
  heading: {
    gap: theme.spacing[1],
  },
  worker: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    ...(isWeb ? { overflowWrap: "anywhere" as const } : {}),
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  warning: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
  },
  request: {
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.spacing[2],
    padding: theme.spacing[2],
    gap: theme.spacing[2],
  },
  datum: {
    gap: theme.spacing[1],
  },
  label: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  value: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
    lineHeight: 18,
    writingDirection: "ltr",
    ...(isWeb
      ? {
          direction: "ltr" as const,
          whiteSpace: "pre-wrap" as const,
          overflowWrap: "anywhere" as const,
        }
      : {}),
  },
  disclosure: {
    alignSelf: "flex-start",
    minHeight: 30,
  },
  disclosureFocused: {
    borderColor: theme.colors.borderAccent,
  },
}));
