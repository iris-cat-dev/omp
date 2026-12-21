import { useCallback, useState, type ReactElement } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  isActionFile,
  type ActionFile,
  type ActionModel,
  type RunSummary,
} from "@omp-desktop/protocol/quick-actions";
import { createAgentPreferencesService } from "@/create-agent-preferences/service";
import { useToast } from "@/contexts/toast-context";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { openProjectSettings } from "@/navigation/settings-navigation";
import {
  buildQuickActionAuthFingerprint,
  quickActionAuthorizationStore,
} from "@/quick-actions/authorization-store";
import {
  isDefaultFallbackDiagnosis,
  resolveQuickActionModel,
  type QuickActionModelResolution,
} from "@/quick-actions/model-resolution";
import { QuickActionConfirmModal } from "@/quick-actions/quick-action-confirm-modal";
import { upsertQuickActionRunSummaryInQueryClient } from "@/quick-actions/quick-action-runs-cache";
import { openQuickActionsTab } from "@/quick-actions/status-labels";
import { invalidateQuickActionsQuery } from "@/quick-actions/use-quick-actions";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";

interface PendingConfirmation {
  serverId: string;
  projectId: string;
  workspaceId: string;
  workspaceName: string;
  cwd: string;
  action: ActionFile;
  resolution: QuickActionModelResolution;
  staleError: string | null;
  submitError: string | null;
}

function getErrorCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    return typeof error.code === "string" ? error.code : null;
  }
  return null;
}

export interface LaunchQuickActionInput {
  serverId: string;
  projectId: string;
  workspaceId: string;
  workspaceName: string;
  cwd: string;
  action: ActionFile;
}

export interface UseQuickActionLauncherResult {
  triggerAction: (input: LaunchQuickActionInput) => Promise<void>;
  confirmModalElement: ReactElement | null;
}

export function useQuickActionLauncher(serverId: string): UseQuickActionLauncherResult {
  const client = useHostRuntimeClient(serverId);
  const queryClient = useQueryClient();
  const toast = useToast();
  const providerSnapshot = useProvidersSnapshot(serverId);
  const [pending, setPending] = useState<PendingConfirmation | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const resolveForLaunch = useCallback(
    async (input: LaunchQuickActionInput): Promise<QuickActionModelResolution> => {
      const preferences = await createAgentPreferencesService.load().catch(() => null);
      const session = useSessionStore.getState().sessions[input.serverId];
      const agents = session ? Array.from(session.agents.values()) : [];
      const focusedAgent =
        session?.focusedAgentId ? (session.agents.get(session.focusedAgentId) ?? null) : null;
      return resolveQuickActionModel({
        definition: input.action.definition,
        entries: providerSnapshot.entries,
        workspaceId: input.workspaceId,
        focusedAgent,
        workspaceAgents: agents,
        preferences,
      });
    },
    [providerSnapshot.entries],
  );

  const executeStart = useCallback(
    async (input: {
      launch: LaunchQuickActionInput;
      selection: ActionModel;
      rememberAuth: boolean;
    }): Promise<RunSummary | null> => {
      if (!client) {
        toast.error("Host client is not connected.");
        return null;
      }
      const { launch, selection, rememberAuth } = input;
      const summary = await client.startQuickAction({
        workspaceId: launch.workspaceId,
        projectId: launch.projectId,
        id: launch.action.id,
        expectedRevision: launch.action.revision,
        selection,
      });
      if (rememberAuth) {
        const fingerprint = buildQuickActionAuthFingerprint({
          serverId: launch.serverId,
          projectId: launch.projectId,
          workspaceId: launch.workspaceId,
          cwd: launch.cwd,
          id: launch.action.id,
          revision: launch.action.revision,
          selection,
          isDefaultDiagnosis: isDefaultFallbackDiagnosis(launch.action.definition),
        });
        await quickActionAuthorizationStore.remember(fingerprint).catch(() => undefined);
      }
      upsertQuickActionRunSummaryInQueryClient(queryClient, launch.serverId, summary);
      openQuickActionsTab({
        serverId: launch.serverId,
        workspaceId: launch.workspaceId,
        runId: summary.runId,
      });
      return summary;
    },
    [client, queryClient, toast],
  );

  const handleStaleAction = useCallback(
    async (launch: LaunchQuickActionInput, message: string) => {
      if (!client) return;
      try {
        await invalidateQuickActionsQuery(queryClient, launch.serverId, launch.projectId);
        const latest = await client.listQuickActions({ projectId: launch.projectId });
        const refreshed = latest.files.find(
          (entry): entry is ActionFile => entry.id === launch.action.id && isActionFile(entry),
        );
        if (!refreshed) {
          toast.error("This quick action is no longer valid or has been deleted.");
          setPending(null);
          return;
        }
        const nextLaunch: LaunchQuickActionInput = { ...launch, action: refreshed };
        const nextResolution = await resolveForLaunch(nextLaunch);
        setPending({
          ...nextLaunch,
          resolution: nextResolution,
          staleError: message,
          submitError: null,
        });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : message);
      }
    },
    [client, queryClient, resolveForLaunch, toast],
  );

  const triggerAction = useCallback(
    async (input: LaunchQuickActionInput) => {
      const resolution = await resolveForLaunch(input);
      if (resolution.status === "resolved") {
        const fingerprint = buildQuickActionAuthFingerprint({
          serverId: input.serverId,
          projectId: input.projectId,
          workspaceId: input.workspaceId,
          cwd: input.cwd,
          id: input.action.id,
          revision: input.action.revision,
          selection: resolution.selection,
          isDefaultDiagnosis: isDefaultFallbackDiagnosis(input.action.definition),
        });
        const authorized = await quickActionAuthorizationStore
          .isAuthorized(fingerprint)
          .catch(() => false);
        if (authorized) {
          try {
            await executeStart({
              launch: input,
              selection: resolution.selection,
              rememberAuth: false,
            });
            return;
          } catch (error) {
            if (getErrorCode(error) === "action_stale") {
              await handleStaleAction(
                input,
                error instanceof Error ? error.message : "Action file changed on disk.",
              );
              return;
            }
            toast.error(error instanceof Error ? error.message : "Failed to start quick action.");
            return;
          }
        }
      }

      setPending({
        ...input,
        resolution,
        staleError: null,
        submitError: null,
      });
    },
    [executeStart, handleStaleAction, resolveForLaunch, toast],
  );

  const handleConfirm = useCallback(
    async (selection: ActionModel) => {
      if (!pending) return;
      setIsSubmitting(true);
      try {
        await executeStart({
          launch: pending,
          selection,
          rememberAuth: true,
        });
        setPending(null);
      } catch (error) {
        const code = getErrorCode(error);
        const message = error instanceof Error ? error.message : "Failed to start quick action.";
        if (code === "action_stale") {
          await handleStaleAction(pending, message);
        } else {
          setPending((current) => (current ? { ...current, submitError: message } : null));
        }
      } finally {
        setIsSubmitting(false);
      }
    },
    [executeStart, handleStaleAction, pending],
  );

  const handleCancel = useCallback(() => {
    if (isSubmitting) return;
    setPending(null);
  }, [isSubmitting]);

  const handleEditInSettings = useCallback(() => {
    if (!pending) return;
    const { serverId: sid, projectId: pid } = pending;
    setPending(null);
    openProjectSettings(sid, pid);
  }, [pending]);

  const confirmModalElement = pending ? (
    <QuickActionConfirmModal
      visible
      action={pending.action}
      workspaceName={pending.workspaceName}
      cwd={pending.cwd}
      resolution={pending.resolution}
      providerEntries={providerSnapshot.entries}
      isLoadingProviders={providerSnapshot.isLoading}
      isRetryingProvider={providerSnapshot.isRefreshing}
      onRefreshProvider={(provider) => void providerSnapshot.refresh([provider])}
      onOpenModelSelector={() => providerSnapshot.refetchIfStale()}
      isSubmitting={isSubmitting}
      staleError={pending.staleError}
      submitError={pending.submitError}
      onEditInSettings={handleEditInSettings}
      onCancel={handleCancel}
      onConfirm={(selection) => void handleConfirm(selection)}
    />
  ) : null;

  return {
    triggerAction,
    confirmModalElement,
  };
}
