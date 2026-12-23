import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { getCurrentInterfaceLocale } from "@/i18n/i18next";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Composer } from "@/composer";
import { DraftGoalBar } from "@/composer/goal-bar";
import { assertWorkspaceDirectoryExists } from "@/composer/submit";
import { ProjectIconView } from "@/components/project-icon-view";
import { ICON_SIZE } from "@/styles/theme";
import { useToast } from "@/contexts/toast-context";
import { useAgentInputDraft } from "@/composer/draft/input-draft";
import { useDraftTeamSetup } from "@/composer/draft/use-draft-team-setup";
import { areAttachmentsEqual, resolveDraftTeamCreation } from "@/composer/draft/input-draft-core";
import { resolveAntigravityCreateError } from "@/provider-selection/provider-selection";
import { useDraftStore } from "@/stores/draft-store";
import { useProjectIcon } from "@/projects/icons";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { assertLocalModelBridgeReady } from "@/runtime/local-model-bridge-runtime";
import { normalizeWorkspaceDescriptor, useSessionStore } from "@/stores/session-store";
import { useWorkspaceSetupStore, type PendingWorkspaceSetup } from "@/stores/workspace-setup-store";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { applyLegacyDaemonWorkspaceOwnership } from "@/workspace/legacy-daemon-workspaces";
import { encodeImages } from "@/utils/encode-images";
import { toErrorMessage } from "@/utils/error-messages";
import {
  resolveComposerAttachmentSubmitFormat,
  splitComposerAttachmentsForSubmit,
} from "@/composer/attachments/submit";
import type { CreateAgentRequestOptions } from "@omp-desktop/client/internal/daemon-client";
import { projectIconPlaceholderLabelFromDisplayName } from "@/utils/project-display-name";
import { requireWorkspaceDirectory } from "@/utils/workspace-directory";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import type { MessagePayload } from "@/composer/types";

function toProjectIconDataUri(icon: { mimeType: string; data: string } | null): string | null {
  if (!icon) {
    return null;
  }
  return `data:${icon.mimeType};base64,${icon.data}`;
}

const SNAP_POINTS: string[] = ["82%", "94%"];

function resolveWorkspaceTitle({
  workspace,
  displayName,
  sourceDirectory,
}: {
  workspace: { name?: string | null; projectDisplayName?: string | null } | null;
  displayName: string;
  sourceDirectory: string;
}): string {
  return (
    workspace?.name ||
    workspace?.projectDisplayName ||
    displayName ||
    sourceDirectory.split(/[\\/]/).findLast(Boolean) ||
    sourceDirectory
  );
}

function buildChatDraftComposerArgs({
  serverId,
  isConnected,
  workspaceDirectory,
  sourceDirectory,
  pendingWorkspaceSetup,
}: {
  serverId: string;
  isConnected: boolean;
  workspaceDirectory: string | undefined;
  sourceDirectory: string;
  pendingWorkspaceSetup: PendingWorkspaceSetup | null;
}) {
  return {
    initialServerId: serverId || null,
    initialValues:
      workspaceDirectory || sourceDirectory
        ? { workingDir: workspaceDirectory || sourceDirectory }
        : undefined,
    isVisible: pendingWorkspaceSetup !== null,
    onlineServerIds: isConnected && serverId ? [serverId] : [],
    lockedWorkingDir: workspaceDirectory || sourceDirectory || undefined,
  };
}

function resolveDraftModelAndThinking(composerState: {
  effectiveModelId: string | null;
  effectiveThinkingOptionId: string | null;
}): { model?: string; thinkingOptionId?: string } {
  return {
    ...(composerState.effectiveModelId ? { model: composerState.effectiveModelId } : {}),
    ...(composerState.effectiveThinkingOptionId
      ? { thinkingOptionId: composerState.effectiveThinkingOptionId }
      : {}),
  };
}

function buildCreateAgentOptions({
  composerState,
  text,
  attachments,
  encodedImages,
  workspaceDirectory,
  workspaceId,
  provider,
}: {
  composerState: {
    modeOptions: { id: string }[];
    selectedMode: string;
    effectiveModelId: string | null;
    effectiveThinkingOptionId: string | null;
    featureValues?: Record<string, unknown>;
  };
  text: string;
  attachments: NonNullable<CreateAgentRequestOptions["attachments"]>;
  encodedImages: NonNullable<CreateAgentRequestOptions["images"]> | null;
  workspaceDirectory: string;
  workspaceId: string;
  provider: NonNullable<CreateAgentRequestOptions["provider"]>;
}): CreateAgentRequestOptions {
  // Reconcile the selected mode against the discovered modes. The mode picker
  // shows modeOptions[0] when the stored mode isn't in the list (e.g. a stale
  // globally-remembered mode this workspace's provider config no longer
  // defines), so the submitted mode must match that display rather than send a
  // stale mode the provider would reject.
  const modeOptionIds = composerState.modeOptions.map((mode) => mode.id);
  const reconciledMode = modeOptionIds.includes(composerState.selectedMode)
    ? composerState.selectedMode
    : (modeOptionIds[0] ?? "");
  const { model: resolvedModel, thinkingOptionId: resolvedThinking } =
    resolveDraftModelAndThinking(composerState);
  const { featureValues, title } = resolveDraftTeamCreation(
    composerState.featureValues,
    provider,
    resolvedModel,
  );
  return {
    provider,
    cwd: workspaceDirectory,
    workspaceId,
    locale: getCurrentInterfaceLocale(),
    ...(reconciledMode !== "" ? { modeId: reconciledMode } : {}),
    ...(resolvedModel ? { model: resolvedModel } : {}),
    ...(resolvedThinking ? { thinkingOptionId: resolvedThinking } : {}),
    ...(title ? { title } : {}),
    ...(featureValues && Object.keys(featureValues).length > 0 ? { featureValues } : {}),
    ...(text.trim() ? { initialPrompt: text.trim() } : {}),
    ...(encodedImages && encodedImages.length > 0 ? { images: encodedImages } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
  };
}

export function WorkspaceSetupDialog() {
  const { t } = useTranslation();
  const toast = useToast();
  const pendingWorkspaceSetup = useWorkspaceSetupStore((state) => state.pendingWorkspaceSetup);
  const clearWorkspaceSetup = useWorkspaceSetupStore((state) => state.clearWorkspaceSetup);
  const mergeWorkspaces = useSessionStore((state) => state.mergeWorkspaces);
  const setHasHydratedWorkspaces = useSessionStore((state) => state.setHasHydratedWorkspaces);
  const setAgents = useSessionStore((state) => state.setAgents);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [createdWorkspace, setCreatedWorkspace] = useState<ReturnType<
    typeof normalizeWorkspaceDescriptor
  > | null>(null);
  const [pendingAction, setPendingAction] = useState<"chat" | null>(null);

  const serverId = pendingWorkspaceSetup?.serverId ?? "";
  const supportsForgeSearch = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.forgeSearch === true,
  );
  const sourceDirectory = pendingWorkspaceSetup?.sourceDirectory ?? "";
  const displayName = pendingWorkspaceSetup?.displayName?.trim() ?? "";
  const workspace = createdWorkspace;
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const draftKey = `workspace-setup:${serverId}:${sourceDirectory}`;
  const chatDraft = useAgentInputDraft({
    draftKey,
    composer: buildChatDraftComposerArgs({
      serverId,
      isConnected,
      workspaceDirectory: workspace?.workspaceDirectory,
      sourceDirectory,
      pendingWorkspaceSetup,
    }),
  });
  const composerState = chatDraft.composerState;
  const { source: teamSetup, quotaTargets: teamQuotaTargets } = useDraftTeamSetup({
    composer: composerState,
    client,
    serverId,
    ready: isConnected,
    eligible: Boolean(sourceDirectory),
  });
  if (!composerState && pendingWorkspaceSetup) {
    throw new Error(t("workspaceSetup.errors.composerStateRequired"));
  }

  const { icon: projectIcon } = useProjectIcon({
    serverId,
    cwd: sourceDirectory,
  });
  const iconDataUri = toProjectIconDataUri(projectIcon);

  useEffect(() => {
    setErrorMessage(null);
    setCreatedWorkspace(null);
    setPendingAction(null);
  }, [serverId, sourceDirectory]);
  const lastFallbackToastKeyRef = useRef<string | null>(null);
  const modelFallbackNotice = composerState?.modelFallbackNotice ?? null;
  useEffect(() => {
    if (!modelFallbackNotice) {
      lastFallbackToastKeyRef.current = null;
      return;
    }
    const key = `${modelFallbackNotice.provider}:${modelFallbackNotice.missingModelId}->${modelFallbackNotice.fallbackModelId}`;
    if (lastFallbackToastKeyRef.current === key) return;
    lastFallbackToastKeyRef.current = key;
    toast.show(
      t("agentControls.antigravity.modelFallback", {
        missing: modelFallbackNotice.missingModelId,
        fallback: modelFallbackNotice.fallbackModelLabel,
      }),
      { variant: "info" },
    );
  }, [modelFallbackNotice, t, toast]);

  const handleClose = useCallback(() => {
    clearWorkspaceSetup();
  }, [clearWorkspaceSetup]);

  const navigateAfterCreation = useCallback(
    (
      workspaceId: string,
      target: { kind: "agent"; agentId: string } | { kind: "terminal"; terminalId: string },
    ) => {
      if (!pendingWorkspaceSetup) {
        return;
      }

      clearWorkspaceSetup();
      if (target.kind === "agent") {
        navigateToAgent({
          serverId: pendingWorkspaceSetup.serverId,
          agentId: target.agentId,
        });
        return;
      }

      navigateToWorkspace({
        serverId: pendingWorkspaceSetup.serverId,
        workspaceId,
        target,
      });
    },
    [clearWorkspaceSetup, pendingWorkspaceSetup],
  );

  const withConnectedClient = useCallback(() => {
    if (!client || !isConnected) {
      throw new Error(t("workspaceSetup.errors.hostDisconnected"));
    }
    return client;
  }, [client, isConnected, t]);

  const ensureWorkspace = useCallback(
    async (input: { cwd: string; attachments: MessagePayload["attachments"] }) => {
      if (!pendingWorkspaceSetup) {
        throw new Error(t("workspaceSetup.errors.pendingRequired"));
      }

      if (createdWorkspace) {
        return createdWorkspace;
      }

      const connectedClient = withConnectedClient();
      const payload = await connectedClient.createWorkspace({
        source: { kind: "directory", path: input.cwd },
      });

      if (payload.error || !payload.workspace) {
        throw new Error(payload.error ?? t("workspaceSetup.errors.failedOpenProject"));
      }

      const normalizedWorkspace = normalizeWorkspaceDescriptor(payload.workspace);
      mergeWorkspaces(pendingWorkspaceSetup.serverId, [normalizedWorkspace]);
      setHasHydratedWorkspaces(pendingWorkspaceSetup.serverId, true);
      setCreatedWorkspace(normalizedWorkspace);
      return normalizedWorkspace;
    },
    [
      createdWorkspace,
      mergeWorkspaces,
      pendingWorkspaceSetup,
      setHasHydratedWorkspaces,
      t,
      withConnectedClient,
    ],
  );

  const getIsStillActive = useCallback(() => {
    // Reopening the same directory creates a replacement setup, not the old request's target.
    return useWorkspaceSetupStore.getState().pendingWorkspaceSetup === pendingWorkspaceSetup;
  }, [pendingWorkspaceSetup]);

  const clearChatDraftInput = chatDraft.clear;
  const getChatDraftSnapshot = chatDraft.getSnapshot;

  const clearChatDraft = useCallback(
    (lifecycle: "sent" | "abandoned") => {
      // The parent's accepted snapshot owns cleanup once it closes the dialog.
      // A later Composer continuation must not clear a replacement or inactive draft.
      if (lifecycle === "sent" && !getIsStillActive()) return;
      clearChatDraftInput(lifecycle);
    },
    [clearChatDraftInput, getIsStillActive],
  );

  const handleCreateChatAgent = useCallback(
    async ({ text, attachments, cwd }: MessagePayload) => {
      const submittedDraftRecord = useDraftStore.getState().drafts[draftKey];
      const submittedDraft = getChatDraftSnapshot();
      try {
        setPendingAction("chat");
        setErrorMessage(null);
        const connectedClient = withConnectedClient();
        if (composerState?.selectedProvider === "antigravity") {
          const error = resolveAntigravityCreateError(
            composerState.allProviderEntries?.find((entry) => entry.provider === "antigravity"),
          );
          if (error) throw new Error(error);
        }
        await assertWorkspaceDirectoryExists({
          cwd,
          directoryExists: (path) => connectedClient.directoryExists(path),
          missingDirectoryMessage: t("panels.file.directoryMissing"),
        });
        const ensuredWorkspace = await ensureWorkspace({ cwd, attachments });
        if (!composerState) {
          throw new Error(t("workspaceSetup.errors.composerStateRequired"));
        }
        if (!composerState.selectedProvider) {
          throw new Error(t("workspaceSetup.errors.selectModel"));
        }

        const wirePayload = splitComposerAttachmentsForSubmit(attachments, {
          format: resolveComposerAttachmentSubmitFormat({
            supportsForgeAttachments: supportsForgeSearch,
          }),
        });
        const encodedImages = await encodeImages(wirePayload.images);
        const workspaceDirectory = requireWorkspaceDirectory({
          workspaceId: ensuredWorkspace.id,
          workspaceDirectory: ensuredWorkspace.workspaceDirectory,
        });
        assertLocalModelBridgeReady(connectedClient, composerState.selectedProvider);
        const agent = await connectedClient.createAgent(
          buildCreateAgentOptions({
            composerState,
            text,
            attachments: wirePayload.attachments,
            encodedImages: encodedImages ?? null,
            workspaceDirectory,
            workspaceId: ensuredWorkspace.id,
            provider: composerState.selectedProvider,
          }),
        );

        if (!getIsStillActive()) {
          return;
        }

        setAgents(serverId, (previous) => {
          const next = new Map(previous);
          next.set(
            agent.id,
            applyLegacyDaemonWorkspaceOwnership({
              serverId,
              agent: normalizeAgentSnapshot(agent, serverId),
            }),
          );
          return next;
        });
        const draftStore = useDraftStore.getState();
        const currentDraft = draftStore.getDraftInput(draftKey);
        // Closing changes Composer's target before its acceptance continuation.
        // Own the sent snapshot here, cancelling unpublished text before navigation,
        // but never clear a replacement draft written while creation was pending.
        if (
          draftStore.drafts[draftKey] === submittedDraftRecord ||
          (submittedDraft &&
            currentDraft?.text === submittedDraft.text &&
            areAttachmentsEqual({
              left: currentDraft.attachments,
              right: submittedDraft.attachments,
            }))
        ) {
          clearChatDraft("sent");
        }
        navigateAfterCreation(ensuredWorkspace.id, { kind: "agent", agentId: agent.id });
      } catch (error) {
        const message = toErrorMessage(error);
        setErrorMessage(message);
        toast.error(message);
        throw error;
      } finally {
        if (getIsStillActive()) {
          setPendingAction(null);
        }
      }
    },
    [
      clearChatDraft,
      draftKey,
      composerState,
      getIsStillActive,
      getChatDraftSnapshot,
      navigateAfterCreation,
      serverId,
      setAgents,
      ensureWorkspace,
      t,
      toast,
      withConnectedClient,
      supportsForgeSearch,
    ],
  );

  const workspaceTitle = resolveWorkspaceTitle({ workspace, displayName, sourceDirectory });

  const placeholderLabel = projectIconPlaceholderLabelFromDisplayName(workspaceTitle);
  const placeholderInitial = placeholderLabel.charAt(0).toUpperCase();

  const agentControlsWithDisabled = useMemo(
    () =>
      composerState
        ? {
            ...composerState.agentControls,
            disabled: pendingAction !== null,
            teamSetup,
            teamQuotaTargets,
          }
        : undefined,
    [composerState, pendingAction, teamQuotaTargets, teamSetup],
  );

  const subtitleContent = useMemo(
    () => (
      <View style={styles.subtitleRow}>
        <ProjectIconView
          iconDataUri={iconDataUri}
          initial={placeholderInitial}
          projectViewKey={sourceDirectory}
          size={ICON_SIZE.md}
          textStyle={styles.projectIconFallbackText}
        />
        <Text style={styles.projectTitle} numberOfLines={1}>
          {workspaceTitle}
        </Text>
      </View>
    ),
    [iconDataUri, placeholderInitial, sourceDirectory, workspaceTitle],
  );

  const sheetHeader = useMemo<SheetHeader>(
    () => ({ title: t("workspaceSetup.title"), subtitle: subtitleContent }),
    [subtitleContent, t],
  );

  if (!pendingWorkspaceSetup || !sourceDirectory) {
    return null;
  }

  return (
    <AdaptiveModalSheet
      header={sheetHeader}
      visible={true}
      onClose={handleClose}
      snapPoints={SNAP_POINTS}
      testID="workspace-setup-dialog"
      desktopMaxWidth={640}
    >
      <View style={styles.section}>
        <DraftGoalBar
          key={draftKey}
          featureValues={composerState?.featureValues}
          onSetFeature={composerState?.agentControls.onSetFeature}
          disabled={pendingAction !== null}
        />
        <Composer
          agentId={`workspace-setup:${serverId}:${sourceDirectory}`}
          serverId={serverId}
          isPaneFocused={true}
          onSubmitMessage={handleCreateChatAgent}
          submitBehavior="preserve-and-lock"
          isSubmitLoading={pendingAction === "chat"}
          blurOnSubmit={true}
          value={chatDraft.text}
          onChangeText={chatDraft.editText}
          textReplacementKey={chatDraft.textReplacementKey}
          attachments={chatDraft.attachments}
          onChangeAttachments={chatDraft.setAttachments}
          cwd={sourceDirectory}
          clearDraft={clearChatDraft}
          autoFocus
          commandDraftConfig={composerState?.commandDraftConfig}
          agentControls={agentControlsWithDisabled}
          inputWrapperStyle={styles.composerInputWrapper}
        />
      </View>

      {errorMessage ? <Text style={styles.errorText}>{errorMessage}</Text> : null}
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  subtitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  projectIconFallbackText: {
    fontSize: 9,
  },
  projectTitle: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
  },
  section: {
    gap: theme.spacing[3],
    marginHorizontal: -theme.spacing[6],
    marginVertical: -theme.spacing[2],
  },
  errorText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.destructive,
    lineHeight: 20,
  },
  composerInputWrapper: {
    backgroundColor: theme.colors.surface2,
  },
}));
