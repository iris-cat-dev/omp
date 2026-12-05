import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Keyboard,
  type LayoutChangeEvent,
  ScrollView,
  StyleSheet as RNStyleSheet,
  Text,
  View,
} from "react-native";
import { useTranslation } from "react-i18next";
import { getCurrentInterfaceLocale, i18n } from "@/i18n/i18next";
import ReanimatedAnimated from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useKeyboardShiftStyle } from "@/hooks/use-keyboard-shift-style";
import { useContainerWidthBelow } from "@/hooks/use-container-width";
import invariant from "tiny-invariant";
import { Composer } from "@/composer";
import { GoalBar, type GoalControlAction } from "@/composer/goal-bar";
import { ComposerImportPill } from "@/composer/draft/import-pill";
import { COMPOSER_PILL_CLEARANCE } from "@/composer/pill-styles";
import { AgentStreamView } from "@/agent-stream/view";
import { composerWorkspaceAttachment } from "@/composer/attachments/workspace";
import { useAgentInputDraft } from "@/composer/draft/input-draft";
import type { CreateAgentInitialValues } from "@/hooks/use-agent-form-state";
import { useDraftAgentCreateFlow, type DraftCreateAttempt } from "@/composer/draft/create-flow";
import { resolveTurnPresentation, TURN_LIVENESS_IDLE } from "@/timeline/turn-liveness";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { assertLocalModelBridgeReady } from "@/runtime/local-model-bridge-runtime";
import { assertWorkspaceDirectoryExists } from "@/composer/submit";
import { buildWorkspaceDraftAgentConfig } from "@/screens/workspace/workspace-draft-agent-config";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { type Agent, useSessionStore } from "@/stores/session-store";
import { useWorkspaceFields } from "@/stores/session-store-hooks";
import { useWorkspaceDraftSubmissionStore } from "@/stores/workspace-draft-submission-store";
import { listActiveWorkspaceRootAgentIds } from "@/subagents/workspace-root-policy";
import { useAgentControlCommandCenterActions } from "@/command-center/agent-control-registration";
import { encodeImages } from "@/utils/encode-images";
import type { WorkspaceFileOpenRequest } from "@/workspace/file-open";
import { shouldAutoFocusWorkspaceDraftComposer } from "@/screens/workspace/workspace-draft-pane-focus";
import {
  shouldAllowEmptyDraftText,
  validateDraftSubmission,
} from "@/composer/draft/workspace-tab-core";
import type { AgentCapabilityFlags } from "@omp-desktop/protocol/agent-types";
import type { AgentSnapshotPayload } from "@omp-desktop/protocol/messages";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import {
  isTeamCodexModel,
  TEAM_SETUP_FEATURE_ID,
  TeamSetupSchema,
  type TeamSetup,
} from "@omp-desktop/protocol/agent-team";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { buildSelectableProviderSelectorProviders } from "@/provider-selection/provider-selection";
import { TEAM_WORKBENCH_MIN_PANE_WIDTH, TeamWorkbench } from "@/team/team-workbench";
import type { TeamModelSelectionValue } from "@/team/team-model-dropdown";
import type { WorkspaceComposerAttachment } from "@/attachments/types";
import {
  useDraftWorkspaceAttachmentScopeKey,
  useWorkspaceAttachmentScopeKey,
  useWorkspaceAttachmentsStore,
} from "@/attachments/workspace-attachments-store";
const NOOP_TEAM_TAB_CHANGE = () => undefined;
import type { UserMessageImageAttachment } from "@/types/stream";
import {
  COMPACT_FORM_FACTOR_WIDTH,
  MAX_CONTENT_WIDTH,
  useIsCompactFormFactor,
} from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import type { WorkspaceDraftTabSetup } from "@/workspace-tabs/model";
import { resolveProjectLayoutKey } from "@/workspace-tabs/project-scope";
import { openSidePanelView } from "@/workspace-tabs/side-panel";

const EMPTY_PENDING_PERMISSIONS = new Map();
const DRAFT_TURN_PRESENTATION = resolveTurnPresentation(TURN_LIVENESS_IDLE);
const EMPTY_ONLINE_SERVER_IDS: string[] = [];
const DRAFT_CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: true,
  supportsSessionPersistence: false,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: false,
};

interface AutoSubmitConfig {
  provider: string;
  modeId: string | null;
  model: string | null;
  thinkingOptionId: string | null;
  featureValues: Record<string, unknown>;
}

function resolveAutoSubmitConfig(
  pending: {
    provider: string;
    modeId?: string | null;
    model?: string | null;
    thinkingOptionId?: string | null;
    featureValues?: Record<string, unknown>;
  } | null,
): AutoSubmitConfig | null {
  if (!pending) return null;
  return {
    provider: pending.provider,
    modeId: pending.modeId ?? null,
    model: pending.model ?? null,
    thinkingOptionId: pending.thinkingOptionId ?? null,
    featureValues: pending.featureValues ?? {},
  };
}

// Reconcile the form's selected mode against the currently discovered modes.
// The mode picker displays modeOptions[0] when the stored mode isn't in the
// list (e.g. a globally-remembered "plan" that this workspace's OpenCode config
// no longer defines), so the submitted mode must match that display — otherwise
// we'd send a stale mode the provider rejects while the UI showed a valid one.
function reconcileSelectedMode(modeOptionIds: readonly string[], selectedMode: string): string {
  if (modeOptionIds.length === 0) {
    return "";
  }
  return modeOptionIds.includes(selectedMode) ? selectedMode : (modeOptionIds[0] ?? "");
}

function resolveDraftModeIdOverride(input: {
  autoSubmitConfig: AutoSubmitConfig | null;
  modeOptionIds: readonly string[];
  selectedMode: string;
}): { modeId: string } | Record<string, never> {
  const { autoSubmitConfig, modeOptionIds, selectedMode } = input;
  if (autoSubmitConfig?.modeId) {
    return { modeId: autoSubmitConfig.modeId };
  }
  const reconciled = reconcileSelectedMode(modeOptionIds, selectedMode);
  if (reconciled !== "") {
    return { modeId: reconciled };
  }
  return {};
}

function resolveDraftModeId(input: {
  autoSubmitConfig: AutoSubmitConfig | null;
  modeOptionIds: readonly string[];
  selectedMode: string;
}): string | null {
  const { autoSubmitConfig, modeOptionIds, selectedMode } = input;
  if (autoSubmitConfig?.modeId !== undefined) {
    return autoSubmitConfig.modeId;
  }
  const reconciled = reconcileSelectedMode(modeOptionIds, selectedMode);
  if (reconciled !== "") {
    return reconciled;
  }
  return null;
}

async function submitDraftCreateRequest(input: {
  attempt: { clientMessageId: string };
  text: string;
  images?: UserMessageImageAttachment[];
  attachments?: unknown;
  cwd: string;
  client: DaemonClient | null;
  workspaceDirectory: string | null;
  workspaceId: string | null;
  callerAgentId?: string;
  autoSubmitConfig: AutoSubmitConfig | null;
  antigravityLeadOverride?: { modelId: string | null; thinkingOptionId: string | null } | null;
  composerState: {
    selectedProvider: string | null;
    selectedMode: string;
    modeOptions: readonly { id: string }[];
    effectiveModelId: string | null;
    effectiveThinkingOptionId: string | null;
    featureValues: Record<string, unknown> | undefined;
  };
  hostDisconnectedMessage: string;
  selectModelMessage: string;
}): Promise<{ agentId: string | null; result: AgentSnapshotPayload }> {
  const {
    attempt,
    text,
    images,
    attachments,
    cwd,
    client,
    workspaceDirectory,
    workspaceId,
    callerAgentId,
    autoSubmitConfig,
    composerState,
  } = input;

  invariant(workspaceDirectory, "Workspace directory is required");
  invariant(workspaceId, "Workspace id is required");
  if (!client) {
    throw new Error(input.hostDisconnectedMessage);
  }
  await assertWorkspaceDirectoryExists({
    cwd,
    directoryExists: (path) => client.directoryExists(path),
    missingDirectoryMessage: i18n.t("panels.file.directoryMissing"),
  });

  const provider = autoSubmitConfig?.provider ?? composerState.selectedProvider;
  if (!provider) {
    throw new Error(input.selectModelMessage);
  }
  const modeIdOverride = resolveDraftModeIdOverride({
    autoSubmitConfig,
    modeOptionIds: composerState.modeOptions.map((mode) => mode.id),
    selectedMode: composerState.selectedMode,
  });
  let rawFeatureValues = autoSubmitConfig?.featureValues ?? composerState.featureValues;
  const parsedTeamSetup = TeamSetupSchema.safeParse(rawFeatureValues?.[TEAM_SETUP_FEATURE_ID]).data;
  const draftAntigravityModel =
    typeof rawFeatureValues?.model === "string" && rawFeatureValues.model.trim().length > 0
      ? rawFeatureValues.model
      : undefined;
  const draftAntigravityThinking =
    typeof rawFeatureValues?.thinking === "string" && rawFeatureValues.thinking.trim().length > 0
      ? rawFeatureValues.thinking
      : undefined;
  const resolvedModel =
    autoSubmitConfig?.model ??
    (provider === "antigravity"
      ? input.antigravityLeadOverride?.modelId || draftAntigravityModel || undefined
      : composerState.effectiveModelId || undefined);
  if (
    parsedTeamSetup?.leadAccountId &&
    (provider !== "omp" || !isTeamCodexModel(provider, resolvedModel))
  ) {
    delete parsedTeamSetup.leadAccountId;
    rawFeatureValues = { ...rawFeatureValues, [TEAM_SETUP_FEATURE_ID]: parsedTeamSetup };
  }
  const resolvedThinking =
    autoSubmitConfig?.thinkingOptionId ??
    (provider === "antigravity"
      ? input.antigravityLeadOverride?.thinkingOptionId || draftAntigravityThinking || undefined
      : composerState.effectiveThinkingOptionId || undefined);
  const featureValues =
    provider === "antigravity" && rawFeatureValues
      ? {
          ...rawFeatureValues,
          ...(resolvedModel ? { model: resolvedModel } : {}),
          ...(resolvedThinking ? { thinking: resolvedThinking } : {}),
        }
      : rawFeatureValues;
  const config = buildWorkspaceDraftAgentConfig({
    provider,
    cwd,
    ...modeIdOverride,
    model: resolvedModel,
    thinkingOptionId: resolvedThinking,
    title: parsedTeamSetup?.leadName,
    featureValues,
  });
  const imagesData = await encodeImages(images);
  const attachmentsArray = Array.isArray(attachments) ? attachments : undefined;
  assertLocalModelBridgeReady(client, provider);
  const result = await client.createAgent({
    config,
    workspaceId,
    callerAgentId,
    locale: getCurrentInterfaceLocale(),
    ...(text ? { initialPrompt: text } : {}),
    clientMessageId: attempt.clientMessageId,
    ...(imagesData && imagesData.length > 0 ? { images: imagesData } : {}),
    ...(attachmentsArray && attachmentsArray.length > 0 ? { attachments: attachmentsArray } : {}),
  });

  return {
    agentId: result.id,
    result,
  };
}

function buildDraftAgentSnapshot(input: {
  attempt: { timestamp: Date };
  serverId: string;
  tabId: string;
  workspaceDirectory: string | null;
  autoSubmitConfig: AutoSubmitConfig | null;
  composerState: {
    effectiveModelId: string | null;
    effectiveThinkingOptionId: string | null;
    modeOptions: readonly { id: string }[];
    selectedMode: string;
    selectedProvider: string | null;
    agentControls: { features?: Agent["features"] };
  };
  selectModelMessage: string;
}): Agent {
  const { attempt, serverId, tabId, workspaceDirectory, autoSubmitConfig, composerState } = input;
  invariant(workspaceDirectory, "Workspace directory is required");
  const now = attempt.timestamp;
  const model = autoSubmitConfig?.model ?? (composerState.effectiveModelId || null);
  const thinkingOptionId =
    autoSubmitConfig?.thinkingOptionId ?? (composerState.effectiveThinkingOptionId || null);
  const modeId = resolveDraftModeId({
    autoSubmitConfig,
    modeOptionIds: composerState.modeOptions.map((mode) => mode.id),
    selectedMode: composerState.selectedMode,
  });
  const provider = autoSubmitConfig?.provider ?? composerState.selectedProvider;
  if (!provider) {
    throw new Error(input.selectModelMessage);
  }
  return {
    serverId,
    id: tabId,
    provider,
    status: "running",
    activeTurn: null,
    createdAt: now,
    updatedAt: now,
    lastUserMessageAt: now,
    lastActivityAt: now,
    capabilities: DRAFT_CAPABILITIES,
    currentModeId: modeId,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    runtimeInfo: { provider, sessionId: null, model, modeId },
    title: "Agent",
    cwd: workspaceDirectory,
    model,
    features: composerState.agentControls.features,
    thinkingOptionId,
    parentAgentId: null,
    labels: {},
  };
}

function buildDraftInitialValues(input: {
  workingDir: string | null;
  initialSetup: WorkspaceDraftTabSetup | null;
}): CreateAgentInitialValues | undefined {
  if (!input.workingDir) {
    return undefined;
  }
  if (!input.initialSetup) {
    return { workingDir: input.workingDir };
  }
  return {
    workingDir: input.workingDir,
    provider: input.initialSetup.provider,
    modeId: input.initialSetup.modeId,
    model: input.initialSetup.model,
    thinkingOptionId: input.initialSetup.thinkingOptionId,
  };
}

function resolveDraftWorkingDirectory(input: {
  workspaceDirectory: string | null;
  initialSetup: WorkspaceDraftTabSetup | null;
}): string | null {
  if (input.initialSetup) {
    return input.initialSetup.cwd;
  }
  return input.workspaceDirectory;
}

function resolveOnlineServerIds(input: { isConnected: boolean; serverId: string }): string[] {
  if (!input.isConnected) {
    return EMPTY_ONLINE_SERVER_IDS;
  }
  return [input.serverId];
}

interface WorkspaceDraftAgentTabProps {
  serverId: string;
  workspaceId: string;
  tabId: string;
  draftId: string;
  initialSetup?: WorkspaceDraftTabSetup;
  isPaneFocused: boolean;
  onCreated: (snapshot: AgentSnapshotPayload) => void;
  onOpenWorkspaceFile: (request: WorkspaceFileOpenRequest) => void;
  onOpenImportSheet?: () => void;
}

function resolveImportPillPress(
  onOpenImportSheet: (() => void) | undefined,
  isSubmitting: boolean,
): (() => void) | null {
  if (isSubmitting) {
    return null;
  }
  return onOpenImportSheet ?? null;
}

export function WorkspaceDraftAgentTab({
  serverId,
  workspaceId,
  tabId,
  draftId,
  initialSetup,
  isPaneFocused,
  onCreated,
  onOpenWorkspaceFile,
  onOpenImportSheet,
}: WorkspaceDraftAgentTabProps) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const workspaceFields = useWorkspaceFields(serverId, workspaceId, (w) => ({
    workspaceDirectory: w.workspaceDirectory,
    id: w.id,
  }));
  const workspaceDirectory = workspaceFields?.workspaceDirectory || null;
  const draftSetup = initialSetup ?? null;
  const sessionAgents = useSessionStore((state) => state.sessions[serverId]?.agents);
  // Resolve from the live workspace, not when the tab opens: another draft may
  // have become the primary conversation while this draft was still empty.
  const callerAgentId = useMemo(
    () =>
      draftSetup?.callerAgentId ??
      (sessionAgents
        ? listActiveWorkspaceRootAgentIds([...sessionAgents.values()], workspaceId)[0]
        : undefined),
    [draftSetup?.callerAgentId, sessionAgents, workspaceId],
  );
  const draftWorkingDirectory = resolveDraftWorkingDirectory({
    workspaceDirectory,
    initialSetup: draftSetup,
  });
  const draftInitialValues = buildDraftInitialValues({
    workingDir: draftWorkingDirectory,
    initialSetup: draftSetup,
  });
  const onlineServerIds = resolveOnlineServerIds({ isConnected, serverId });
  const draftStoreKey = useMemo(
    () =>
      buildDraftStoreKey({
        serverId,
        agentId: tabId,
        draftId,
      }),
    [draftId, serverId, tabId],
  );
  const draftInput = useAgentInputDraft({
    draftKey: draftStoreKey,
    composer: {
      initialServerId: serverId,
      initialValues: draftInitialValues,
      initialFeatureValues: draftSetup?.featureValues,
      initialWorkflowMode: draftSetup?.workflowMode,
      allowTeam: callerAgentId === undefined,
      isVisible: true,
      onlineServerIds,
      lockedWorkingDir: draftWorkingDirectory ?? undefined,
    },
  });
  const composerState = draftInput.composerState;
  if (!composerState) {
    throw new Error("Workspace draft composer state is required");
  }

  const draftProvider = composerState.selectedProvider;
  const draftProviderDefinitions = composerState.providerDefinitions;
  const draftThinkingOptions = composerState.availableThinkingOptions;
  const draftSelectedThinkingId = composerState.selectedThinkingOptionId;
  const draftSetThinkingOption = composerState.setThinkingOptionFromUser;
  const draftModeOptions = composerState.modeOptions;
  const draftSelectedMode = composerState.selectedMode;
  const draftSetMode = composerState.setModeFromUser;
  const draftFeatures = composerState.agentControls.features;
  const draftOnSetFeature = composerState.agentControls.onSetFeature;

  const clearDraftInput = draftInput.clear;
  const replaceDraftText = draftInput.replaceText;
  const setDraftAttachments = draftInput.setAttachments;
  const pendingAutoSubmit = useWorkspaceDraftSubmissionStore((state) => {
    const pending = state.pendingByDraftId[draftId] ?? null;
    return pending?.serverId === serverId && pending.workspaceId === workspaceId ? pending : null;
  });
  const pendingCreateAttempt = useCreateFlowStore((state) => {
    const pending = state.pendingByDraftId[draftId] ?? null;
    return pending?.serverId === serverId && pending.lifecycle === "active" ? pending : null;
  });
  const consumePendingAutoSubmit = useWorkspaceDraftSubmissionStore(
    (state) => state.consumePending,
  );
  const autoSubmitConfig = resolveAutoSubmitConfig(pendingAutoSubmit);
  const initialCreateAttempt = useMemo<DraftCreateAttempt | null>(() => {
    if (!pendingAutoSubmit || !pendingCreateAttempt) {
      return null;
    }
    if (pendingAutoSubmit.clientMessageId !== pendingCreateAttempt.clientMessageId) {
      return null;
    }
    return {
      clientMessageId: pendingCreateAttempt.clientMessageId,
      text: pendingCreateAttempt.text,
      timestamp: new Date(pendingCreateAttempt.timestamp),
      ...(pendingCreateAttempt.images && pendingCreateAttempt.images.length > 0
        ? { images: pendingCreateAttempt.images }
        : {}),
      ...(pendingCreateAttempt.attachments && pendingCreateAttempt.attachments.length > 0
        ? { attachments: pendingCreateAttempt.attachments }
        : {}),
    };
  }, [pendingAutoSubmit, pendingCreateAttempt]);
  const allowsEmptyAutoSubmit = pendingAutoSubmit?.allowEmptyText === true;
  const isCompactFormFactor = useIsCompactFormFactor();
  const { onLayout: onInputAreaLayout, isBelow: isCompactComposerLayout } = useContainerWidthBelow(
    COMPACT_FORM_FACTOR_WIDTH,
    { initialIsBelow: isCompactFormFactor },
  );
  const workspaceAttachmentScopeKey = useWorkspaceAttachmentScopeKey({
    serverId,
    cwd: composerState.workingDir,
    workspaceId,
  });
  const draftAttachmentScopeKey = useDraftWorkspaceAttachmentScopeKey(draftId);
  const attachmentScopeKeys = useMemo(
    () => [draftAttachmentScopeKey, workspaceAttachmentScopeKey].filter(Boolean),
    [draftAttachmentScopeKey, workspaceAttachmentScopeKey],
  );
  const clearWorkspaceAttachments = useWorkspaceAttachmentsStore(
    (state) => state.clearWorkspaceAttachments,
  );
  const handleOpenWorkspaceAttachment = useCallback(
    (attachment: WorkspaceComposerAttachment) => {
      if (attachment.kind !== "review") {
        return;
      }
      openSidePanelView({
        isCompact: isCompactFormFactor,
        workspaceKey: resolveProjectLayoutKey({ serverId, workspaceId: workspaceId ?? "" }),
        checkout: {
          serverId,
          workspaceId: workspaceId ?? undefined,
          cwd: attachment.attachment.cwd,
          isGit: true,
        },
        view: "changes",
      });
    },
    [isCompactFormFactor, serverId, workspaceId],
  );
  const [draftAgyLeadOverride, setDraftAgyLeadOverride] = useState<{
    modelId: string | null;
    thinkingOptionId: string | null;
  }>({ modelId: null, thinkingOptionId: null });
  const draftAgyLeadOverrideRef = useRef(draftAgyLeadOverride);
  draftAgyLeadOverrideRef.current = draftAgyLeadOverride;

  const {
    formErrorMessage,
    isSubmitting,
    submittedStreamItems,
    pendingMessageSubmissions,
    draftAgent,
    handleCreateFromInput,
    continueCreateFromAttempt,
  } = useDraftAgentCreateFlow<Agent, AgentSnapshotPayload>({
    draftId,
    getPendingServerId: () => serverId,
    initialAttempt: initialCreateAttempt,
    allowEmptyText: allowsEmptyAutoSubmit,
    validateBeforeSubmit: ({ text, attachments }) => {
      const allowsEmptyDraftText = shouldAllowEmptyDraftText({
        allowsEmptyAutoSubmit,
        attachments,
      });
      return validateDraftSubmission({
        text,
        allowsEmptyAutoSubmit: allowsEmptyDraftText,
        composerState,
        autoSubmitConfig,
        workspaceDirectory: draftWorkingDirectory,
        hasClient: Boolean(client),
      });
    },
    onBeforeSubmit: () => {
      // The request already contains the selected configuration; preferences are for later drafts.
      void composerState.persistFormPreferences().catch((error: unknown) => {
        console.warn("[WorkspaceDraft] Failed to save composer preferences", error);
      });
      if (isWeb) {
        (document.activeElement as HTMLElement | null)?.blur?.();
      }
      Keyboard.dismiss();
    },
    buildDraftAgent: (attempt) =>
      buildDraftAgentSnapshot({
        attempt,
        serverId,
        tabId,
        workspaceDirectory: draftWorkingDirectory,
        autoSubmitConfig,
        composerState,
        selectModelMessage: t("workspaceSetup.errors.selectModel"),
      }),
    createRequest: async ({ attempt, text, images, attachments, cwd }) =>
      submitDraftCreateRequest({
        attempt,
        text,
        images,
        attachments,
        cwd,
        client,
        workspaceDirectory: draftWorkingDirectory,
        workspaceId: workspaceFields?.id ?? null,
        callerAgentId,
        autoSubmitConfig,
        antigravityLeadOverride: draftAgyLeadOverrideRef.current,
        composerState,
        hostDisconnectedMessage: t("workspace.terminal.hostDisconnected"),
        selectModelMessage: t("workspaceSetup.errors.selectModel"),
      }),
    onCreateSuccess: ({ result }) => {
      clearDraftInput("sent");
      clearWorkspaceAttachments({ scopeKey: draftAttachmentScopeKey });
      onCreated(result);
    },
  });
  useAgentControlCommandCenterActions({
    sourceId: `draft:${serverId}:${tabId}`,
    enabled: isPaneFocused && !isSubmitting,
    controls: {
      serverId,
      ownerKey: tabId,
      provider: draftProvider,
      providerDefinitions: draftProviderDefinitions,
      models: {
        providers: composerState.modelSelectorProviders,
        selectedProvider: draftProvider,
        selectedModelId: composerState.effectiveModelId,
        select: composerState.setProviderAndModelFromUser,
      },
      thinking: {
        options: draftThinkingOptions,
        selectedId: draftSelectedThinkingId,
        select: draftSetThinkingOption,
      },
      modes: {
        options: draftModeOptions,
        selectedId: draftSelectedMode,
        select: draftSetMode,
      },
      features: {
        list: draftFeatures,
        set: draftOnSetFeature,
      },
    },
  });
  const isReadyForPendingAutoSubmit = Boolean(
    pendingAutoSubmit &&
    draftInput.isHydrated &&
    draftWorkingDirectory &&
    client &&
    !composerState.isModelLoading,
  );
  const autoSubmitKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isReadyForPendingAutoSubmit) {
      return;
    }
    const submitKey = `${serverId}:${workspaceId}:${draftId}`;
    if (autoSubmitKeyRef.current === submitKey) {
      return;
    }
    const submission = consumePendingAutoSubmit({ serverId, workspaceId, draftId });
    if (!submission) {
      return;
    }
    autoSubmitKeyRef.current = submitKey;
    replaceDraftText("");
    setDraftAttachments([]);
    const preparedAttempt =
      initialCreateAttempt?.clientMessageId === submission.clientMessageId
        ? initialCreateAttempt
        : null;
    const createPromise = preparedAttempt
      ? continueCreateFromAttempt({
          attempt: preparedAttempt,
          cwd: submission.cwd,
        })
      : handleCreateFromInput({
          text: submission.text,
          attachments: submission.attachments,
          cwd: submission.cwd,
        });
    void createPromise.catch(() => {
      replaceDraftText(submission.text);
      setDraftAttachments(composerWorkspaceAttachment.userAttachmentsOnly(submission.attachments));
      autoSubmitKeyRef.current = null;
    });
  }, [
    continueCreateFromAttempt,
    consumePendingAutoSubmit,
    draftId,
    handleCreateFromInput,
    initialCreateAttempt,
    isReadyForPendingAutoSubmit,
    serverId,
    setDraftAttachments,
    replaceDraftText,
    workspaceId,
  ]);

  const focusInputRef = useRef<(() => void) | null>(null);

  const handleFocusInputCallback = useCallback((focus: () => void) => {
    focusInputRef.current = focus;
  }, []);

  const { style: composerKeyboardStyle } = useKeyboardShiftStyle({
    mode: "translate",
  });

  const inputAreaWrapperStyle = useMemo(
    () => [
      animatedStaticStyles.inputAreaWrapper,
      { paddingBottom: insets.bottom },
      composerKeyboardStyle,
    ],
    [insets.bottom, composerKeyboardStyle],
  );

  const handleDropdownCloseFocus = useCallback(() => {
    focusInputRef.current?.();
  }, []);
  const importPillPress = resolveImportPillPress(onOpenImportSheet, isSubmitting);
  const draftTeamSetup = useMemo(
    () => TeamSetupSchema.safeParse(composerState.featureValues?.[TEAM_SETUP_FEATURE_ID]).data,
    [composerState.featureValues],
  );
  const applyDraftTeamSetup = useCallback(
    (setup: TeamSetup) => draftOnSetFeature?.(TEAM_SETUP_FEATURE_ID, setup),
    [draftOnSetFeature],
  );
  const draftTeamEnabled =
    composerState.featureValues?.workflow_mode === "team" &&
    Boolean(workspaceDirectory && draftOnSetFeature);
  const [draftPaneWidth, setDraftPaneWidth] = useState(0);
  const [draftWorkbenchPreference, setDraftWorkbenchPreference] = useState<boolean | null>(null);
  const handleDraftRootLayout = useCallback((event: LayoutChangeEvent) => {
    const measuredWidth = event.nativeEvent.layout.width;
    if (measuredWidth > 0) setDraftPaneWidth(measuredWidth);
  }, []);
  const canShowDockedDraftWorkbench =
    !isCompactFormFactor && draftPaneWidth >= TEAM_WORKBENCH_MIN_PANE_WIDTH;
  const draftWorkbenchOpen =
    draftTeamEnabled && (draftWorkbenchPreference ?? canShowDockedDraftWorkbench);
  const handleOpenDraftTeamSetup = useCallback(() => {
    setDraftWorkbenchPreference(true);
  }, []);
  const handleCloseDraftTeamSetup = useCallback(() => {
    setDraftWorkbenchPreference(false);
  }, []);
  const { entries: draftProviderEntries, refetchIfStale: refetchDraftProviders } =
    useProvidersSnapshot(serverId, { enabled: draftTeamEnabled });
  const draftTeamProviders = useMemo(
    () =>
      buildSelectableProviderSelectorProviders(draftProviderEntries, {
        forNewConversation: true,
      }),
    [draftProviderEntries],
  );
  const draftAntigravityAvailable = useMemo(
    () =>
      draftProviderEntries?.some(
        (entry) => entry.provider === "antigravity" && entry.enabled && entry.status === "ready",
      ) === true,
    [draftProviderEntries],
  );
  const draftExternalWorkersSupported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.ompTeamExternalWorkers === true,
  );
  const draftLeadProvider: "omp" | "antigravity" =
    draftProvider === "antigravity" ? "antigravity" : "omp";
  const draftAntigravityModelFeature = useMemo(
    () => draftFeatures?.find((feature) => feature.type === "select" && feature.id === "model"),
    [draftFeatures],
  );
  const draftAntigravityThinkingFeature = useMemo(
    () => draftFeatures?.find((feature) => feature.type === "select" && feature.id === "thinking"),
    [draftFeatures],
  );
  const draftAntigravityModelOptions = useMemo(
    () =>
      draftAntigravityModelFeature?.type === "select"
        ? draftAntigravityModelFeature.options.map((option) => ({
            id: option.id,
            label: option.label,
          }))
        : undefined,
    [draftAntigravityModelFeature],
  );
  const draftAntigravityThinkingOptions = useMemo(
    () =>
      draftAntigravityThinkingFeature?.type === "select"
        ? draftAntigravityThinkingFeature.options.map((option) => ({
            id: option.id,
            label: option.label,
          }))
        : undefined,
    [draftAntigravityThinkingFeature],
  );
  const draftFeatureModelId =
    typeof composerState.featureValues?.model === "string"
      ? composerState.featureValues.model
      : null;
  const draftFeatureThinkingId =
    typeof composerState.featureValues?.thinking === "string"
      ? composerState.featureValues.thinking
      : null;
  const draftLeadModelId =
    draftLeadProvider === "antigravity"
      ? (draftAgyLeadOverride.modelId ?? draftFeatureModelId)
      : composerState.effectiveModelId || null;
  const draftLeadThinkingOptionId =
    draftLeadProvider === "antigravity"
      ? (draftAgyLeadOverride.thinkingOptionId ?? draftFeatureThinkingId)
      : composerState.effectiveThinkingOptionId || null;
  const draftSetProviderAndModel = composerState.setProviderAndModelFromUser;
  const handleSelectDraftLeadModel = useCallback(
    (selection: TeamModelSelectionValue) => {
      if (selection.provider === "antigravity") {
        setDraftAgyLeadOverride({
          modelId: selection.modelId,
          thinkingOptionId: selection.thinkingOptionId ?? null,
        });
        if (selection.modelId) draftOnSetFeature?.("model", selection.modelId);
        if (selection.thinkingOptionId) draftOnSetFeature?.("thinking", selection.thinkingOptionId);
        draftSetProviderAndModel("antigravity", "");
        return;
      }
      setDraftAgyLeadOverride({ modelId: null, thinkingOptionId: null });
      draftSetProviderAndModel("omp", selection.modelId ?? "");
    },
    [draftOnSetFeature, draftSetProviderAndModel],
  );
  const draftTeamSetupSource = useMemo(
    () =>
      workspaceDirectory && draftOnSetFeature
        ? {
            client,
            serverId,
            ready: isConnected,
            setup: draftTeamSetup,
            onApply: applyDraftTeamSetup,
            onOpenWorkbenchSetup: handleOpenDraftTeamSetup,
            leadProvider: draftLeadProvider,
            leadModelId: draftLeadModelId,
            leadThinkingOptionId: draftLeadThinkingOptionId,
            leadName: draftTeamSetup?.leadName ?? null,
            onSelectLeadModel: handleSelectDraftLeadModel,
            antigravityModelOptions: draftAntigravityModelOptions,
            antigravityThinkingOptions: draftAntigravityThinkingOptions,
            antigravityAvailable: draftAntigravityAvailable,
            externalWorkersSupported: draftExternalWorkersSupported,
          }
        : undefined,
    [
      applyDraftTeamSetup,
      client,
      draftAntigravityAvailable,
      draftAntigravityModelOptions,
      draftAntigravityThinkingOptions,
      draftExternalWorkersSupported,
      draftLeadModelId,
      draftLeadProvider,
      draftLeadThinkingOptionId,
      draftOnSetFeature,
      draftTeamSetup,
      handleOpenDraftTeamSetup,
      handleSelectDraftLeadModel,
      serverId,
      isConnected,
      workspaceDirectory,
    ],
  );
  const composerAgentControls = useMemo(
    () => ({
      ...composerState.agentControls,
      onDropdownClose: handleDropdownCloseFocus,
      disabled: isSubmitting,
      teamSetup: draftTeamSetupSource,
    }),
    [composerState.agentControls, draftTeamSetupSource, handleDropdownCloseFocus, isSubmitting],
  );
  let draftGoalEnabled = false;
  let draftGoalObjective = "";
  if (composerState.featureValues) {
    draftGoalEnabled = composerState.featureValues.workflow_mode === "goal";
    const objective = composerState.featureValues.goal_objective;
    if (typeof objective === "string") draftGoalObjective = objective;
  }
  const saveDraftGoal = useCallback(
    async (objective: string) => {
      draftOnSetFeature?.("goal_objective", objective);
    },
    [draftOnSetFeature],
  );
  const controlDraftGoal = useCallback(
    async (action: GoalControlAction) => {
      if (action === "delete") {
        draftOnSetFeature?.("goal_objective", "");
        draftOnSetFeature?.("goal_status", "paused");
        draftOnSetFeature?.("workflow_mode", "standard");
        return;
      }
      draftOnSetFeature?.("goal_status", action === "start" ? "active" : "paused");
    },
    [draftOnSetFeature],
  );
  return (
    <View style={styles.root} onLayout={handleDraftRootLayout}>
      <View style={styles.container}>
        <View style={styles.contentContainer}>
          {isSubmitting && draftAgent ? (
            <View style={styles.streamContainer}>
              <AgentStreamView
                agentId={tabId}
                serverId={serverId}
                context={draftAgent}
                streamItems={submittedStreamItems}
                pendingMessageSubmissions={pendingMessageSubmissions}
                turnPresentation={DRAFT_TURN_PRESENTATION}
                pendingPermissions={EMPTY_PENDING_PERMISSIONS}
                onOpenWorkspaceFile={onOpenWorkspaceFile}
              />
            </View>
          ) : (
            <ScrollView
              style={styles.scrollView}
              contentContainerStyle={styles.configScrollContent}
            >
              <View style={styles.configSection}>
                {formErrorMessage ? (
                  <View style={styles.errorContainer}>
                    <Text style={styles.errorText}>{formErrorMessage}</Text>
                  </View>
                ) : null}
              </View>
            </ScrollView>
          )}
        </View>

        <ReanimatedAnimated.View style={inputAreaWrapperStyle} onLayout={onInputAreaLayout}>
          {importPillPress ? (
            <View style={styles.importPillRow}>
              <View style={styles.importPillContent}>
                <ComposerImportPill onPress={importPillPress} />
              </View>
            </View>
          ) : null}
          {draftGoalEnabled ? (
            <GoalBar
              goal={null}
              initialObjective={draftGoalObjective}
              disabled={isSubmitting}
              onSave={saveDraftGoal}
              onAction={controlDraftGoal}
            />
          ) : null}
          <Composer
            agentId={tabId}
            serverId={serverId}
            workspaceId={workspaceId}
            externalKeyboardShift
            isPaneFocused={isPaneFocused}
            onSubmitMessage={handleCreateFromInput}
            isSubmitLoading={isSubmitting}
            blurOnSubmit={true}
            value={draftInput.text}
            onChangeText={draftInput.editText}
            textReplacementKey={draftInput.textReplacementKey}
            attachments={draftInput.attachments}
            attachmentScopeKeys={attachmentScopeKeys}
            onOpenWorkspaceAttachment={handleOpenWorkspaceAttachment}
            onChangeAttachments={draftInput.setAttachments}
            cwd={composerState.workingDir}
            clearDraft={draftInput.clear}
            autoFocus={shouldAutoFocusWorkspaceDraftComposer({ isPaneFocused, isSubmitting })}
            autoFocusKey={String(draftInput.attachmentFocusRequestId)}
            onFocusInput={handleFocusInputCallback}
            commandDraftConfig={composerState.commandDraftConfig}
            agentControls={composerAgentControls}
            isCompactLayout={isCompactComposerLayout}
          />
        </ReanimatedAnimated.View>
      </View>
      {draftTeamEnabled ? (
        <TeamWorkbench
          mode="draft"
          open={draftWorkbenchOpen}
          presentation={canShowDockedDraftWorkbench ? "column" : "sheet"}
          containerWidth={draftPaneWidth || TEAM_WORKBENCH_MIN_PANE_WIDTH}
          activeTab="setup"
          onTabChange={NOOP_TEAM_TAB_CHANGE}
          onClose={handleCloseDraftTeamSetup}
          setupSource={draftTeamSetupSource}
          providers={draftTeamProviders}
          onOpenModels={refetchDraftProviders}
        />
      ) : null}
    </View>
  );
}

const animatedStaticStyles = RNStyleSheet.create({
  inputAreaWrapper: {
    width: "100%",
  },
});

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    flexDirection: "row",
    minWidth: 0,
    backgroundColor: theme.colors.surface0,
  },
  container: {
    flex: 1,
    minWidth: 0,
    backgroundColor: theme.colors.surface0,
  },
  contentContainer: {
    flex: 1,
  },
  streamContainer: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  configScrollContent: {
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[6],
  },
  configSection: {
    gap: theme.spacing[3],
  },
  importPillRow: {
    width: "100%",
    paddingHorizontal: theme.spacing[4],
    paddingTop: {
      xs: COMPOSER_PILL_CLEARANCE.compact,
      md: COMPOSER_PILL_CLEARANCE.wide,
    },
    paddingBottom: {
      xs: COMPOSER_PILL_CLEARANCE.compact,
      md: COMPOSER_PILL_CLEARANCE.wide,
    },
    alignItems: "center",
  },
  importPillContent: {
    width: "100%",
    maxWidth: MAX_CONTENT_WIDTH,
    flexDirection: "row",
  },
  errorContainer: {
    marginTop: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.destructive,
  },
  errorText: {
    color: theme.colors.destructive,
  },
}));
