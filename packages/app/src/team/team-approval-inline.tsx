import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type {
  AgentPermissionAction,
  AgentPermissionRequest,
  AgentPermissionResponse,
} from "@omp-desktop/protocol/agent-types";
import { TeamApprovalDetails } from "@/agent-stream/team-approval-details";
import { QuestionFormCard } from "@/components/question-form-card";
import { Button } from "@/components/ui/button";
import type { PendingPermission } from "@/types/shared";
import { toErrorMessage } from "@/utils/error-messages";

function resolveApprovalActions(
  request: AgentPermissionRequest,
  isOmpToolApproval: boolean,
  allowOnceLabel: string,
  denyLabel: string,
): AgentPermissionAction[] {
  if (request.kind === "question") return [];
  if (Array.isArray(request.actions) && request.actions.length > 0) {
    if (!isOmpToolApproval) return request.actions;
    return request.actions.map((action) => ({
      ...action,
      label: action.behavior === "allow" ? allowOnceLabel : denyLabel,
    }));
  }
  return [
    { id: "deny", label: denyLabel, behavior: "deny", variant: "danger" },
    { id: "approve", label: allowOnceLabel, behavior: "allow", variant: "primary" },
  ];
}

function ApprovalActionButton({
  action,
  disabled,
  loading,
  includeSelectedActionId,
  onSubmit,
}: {
  action: AgentPermissionAction;
  disabled: boolean;
  loading: boolean;
  includeSelectedActionId: boolean;
  onSubmit: (key: string, response: AgentPermissionResponse) => void;
}) {
  const handlePress = useCallback(() => {
    onSubmit(action.id, {
      behavior: action.behavior,
      ...(includeSelectedActionId ? { selectedActionId: action.id } : {}),
    });
  }, [action.behavior, action.id, includeSelectedActionId, onSubmit]);

  return (
    <Button
      size="sm"
      variant={action.behavior === "allow" ? "default" : "secondary"}
      disabled={disabled}
      loading={loading}
      testID={`team-inline-approval-action-${action.id}`}
      onPress={handlePress}
    >
      {action.label}
    </Button>
  );
}

export function TeamInlineApprovalCard({
  serverId,
  permission,
  workerName,
  client,
}: {
  serverId: string;
  permission: PendingPermission;
  workerName: string;
  client: DaemonClient | null;
}) {
  const { t } = useTranslation();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { request } = permission;
  const isOmpToolApproval =
    request.kind === "tool" && request.metadata?.toolApproval === "omp_rpc_ui_tool_approval";

  const allowOnceLabel = t("teamTrack.toolApproval.allowOnce");
  const denyLabel = t("teamTrack.approvals.deny");
  const actions = useMemo(
    () => resolveApprovalActions(request, isOmpToolApproval, allowOnceLabel, denyLabel),
    [allowOnceLabel, denyLabel, isOmpToolApproval, request],
  );

  const submit = useCallback(
    async (key: string, response: AgentPermissionResponse) => {
      if (!client || busyId !== null) return;
      setBusyId(key);
      setError(null);
      try {
        await client.respondToPermissionAndWait(permission.agentId, request.id, response, 15_000);
      } catch (failure) {
        setError(toErrorMessage(failure));
      } finally {
        setBusyId(null);
      }
    },
    [busyId, client, permission.agentId, request.id],
  );

  const handleQuestionRespond = useCallback(
    (response: AgentPermissionResponse) => submit("question", response),
    [submit],
  );
  const handleActionSubmit = useCallback(
    (key: string, response: AgentPermissionResponse) => {
      void submit(key, response);
    },
    [submit],
  );

  if (request.kind === "question") {
    return (
      <View style={styles.card} testID={`team-inline-approval-${request.id}`}>
        <Text style={styles.workerLabel}>
          {t("teamTrack.approval.card", { name: workerName })}
        </Text>
        <QuestionFormCard
          serverId={serverId}
          permission={permission}
          onRespond={handleQuestionRespond}
          isResponding={busyId !== null}
        />
        {error ? (
          <Text style={styles.error} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
      </View>
    );
  }

  return (
    <View style={styles.card} testID={`team-inline-approval-${request.id}`}>
      <TeamApprovalDetails request={request} workerName={workerName} />
      <View style={styles.actions}>
        {actions.map((action) => (
          <ApprovalActionButton
            key={action.id}
            action={action}
            disabled={!client || busyId !== null}
            loading={busyId === action.id}
            includeSelectedActionId={request.provider === "antigravity" || isOmpToolApproval}
            onSubmit={handleActionSubmit}
          />
        ))}
      </View>
      {error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.statusWarning,
    backgroundColor: theme.colors.surface0,
  },
  workerLabel: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingTop: theme.spacing[1],
  },
  error: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
}));
