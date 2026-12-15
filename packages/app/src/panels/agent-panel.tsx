import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import { TEAM_WORKER_LABEL, TeamAgentIdSchema } from "@omp-desktop/protocol/agent-team";
import type { AgentHistoryUnavailable } from "@omp-desktop/protocol/messages";
import type { TFunction } from "i18next";
import equal from "fast-deep-equal";
import { ArrowLeft, SquarePen } from "lucide-react-native";
import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet as RNStyleSheet, Text, View } from "react-native";
import type { LayoutChangeEvent } from "react-native";
import ReanimatedAnimated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import invariant from "tiny-invariant";
import { shallow, useShallow } from "zustand/shallow";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { AgentStreamView, type AgentStreamViewHandle } from "@/agent-stream/view";
import { ArchivedAgentCallout } from "@/components/archived-agent-callout";
import { FileDropZone } from "@/components/file-drop/file-drop-zone";
import { QuotedSelectionContextMenu } from "@/components/quoted-selection-context-menu";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { Composer } from "@/composer";
import type { ComposerSendStatus } from "@/composer/types";
import { GoalBar, findLatestGoalSnapshot } from "@/composer/goal-bar";
import { useWorkspaceHasBranch } from "@/composer/workspace-branch";
import { useWorkspaceHasDiffStat } from "@/composer/workspace-diff-stat";
import {
  resolveComposerTrackControlClearance,
  resolveComposerTrackTailClearance,
} from "@/composer/pill-styles";
import { getActiveMessageSubmissions } from "@/composer/submission/model";
import { RewindComposerRestoreProvider } from "@/components/rewind/composer-restore";
import {
  ToastViewport,
  useToastHost,
  type ToastApi,
  type ToastState,
} from "@/components/toast-host";
import type { WorkspaceComposerAttachment } from "@/attachments/types";
import { useWorkspaceAttachmentScopeKey } from "@/attachments/workspace-attachments-store";
import { generateAttachmentId } from "@/attachments/utils";
import {
  COMPACT_FORM_FACTOR_WIDTH,
  MAX_CONTENT_WIDTH,
  supportsDesktopPaneSplits,
  useIsCompactFormFactor,
} from "@/constants/layout";
import { sanitizePersistentAgentFeatureValues } from "@/create-agent-preferences/preferences";
import { isWeb } from "@/constants/platform";
import { useAgentAttentionClear } from "@/hooks/use-agent-attention-clear";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useAgentInitialization } from "@/hooks/use-agent-initialization";
import { useAgentInputDraft, type AgentInputDraft } from "@/composer/draft/input-draft";
import {
  type AgentScreenAgent,
  type AgentScreenContinuity,
  type AgentScreenMissingState,
  type AgentScreenViewState,
  useAgentScreenStateMachine,
} from "@/hooks/use-agent-screen-state-machine";
import { useArchiveAgent } from "@/hooks/use-archive-agent";
import { useKeyboardShiftStyle } from "@/hooks/use-keyboard-shift-style";
import { useContainerWidthBelow } from "@/hooks/use-container-width";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { buildSelectableProviderSelectorProviders } from "@/provider-selection/provider-selection";
import { reconcileMissingAgentStateWithPresentAgent } from "@/panels/agent-panel-load-state";
import {
  reconcileReconnectToastState,
  type ReconnectToastState,
} from "@/panels/reconnect-toast-state";
import { usePaneContext, usePaneFocus } from "@/panels/pane-context";
import type { PanelRegistration } from "@/panels/panel-registry";
import { RenderProfile } from "@/utils/render-profiler";
import { buildDraftPanelDescriptor } from "@/panels/draft-panel-descriptor";
import { useAgentPanelDescriptor } from "@/panels/agent-panel-descriptor";
import {
  type HostRuntimeConnectionStatus,
  getHostRuntimeConnectionStatusSince,
  getHostRuntimeStore,
  useHostRuntimeAgentDirectoryStatus,
  useHostRuntimeClient,
  useHostRuntimeConnectionStatus,
  useHostRuntimeIsConnected,
  useHostRuntimeLastError,
  useHosts,
} from "@/runtime/host-runtime";
import {
  deriveRouteBottomAnchorIntent,
  deriveRouteBottomAnchorRequest,
} from "@/screens/agent/agent-ready-screen-bottom-anchor";
import { WorkspaceDraftAgentTab } from "@/composer/draft/workspace-tab";
import { AgentTracks, hasAgentTracks } from "@/panels/agent-tracks";
import { useBackgroundProcesses } from "@/background-processes/query";
import { hasVisibleBackgroundProcessState } from "@/background-processes/track";
import { AGENT_TASK_PANEL_MIN_PANE_WIDTH, useAgentTaskPanel } from "@/panels/agent-task-panel";
import { dispatchAgentBtwCommand, openAgentBtwSplitTab } from "@/panels/agent-btw-controller";
import { useHostFeature } from "@/runtime/host-features";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { buildDraftStoreKey, generateDraftId } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import {
  selectAgentTimelineState,
  selectAgentTurnPresentation,
  type Agent,
  type SessionState,
  useSessionStore,
  retainAgentTimelineVisibility,
} from "@/stores/session-store";
import { findPaneContainingTab, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { resolveProjectLayoutKey } from "@/workspace-tabs/project-scope";
import { openSidePanelView } from "@/workspace-tabs/side-panel";
import type { Theme } from "@/styles/theme";
import type { PendingPermission } from "@/types/shared";
import type { StreamItem, TodoEntry } from "@/types/stream";
import { useArchiveFinishedSubagents, useSubagentsForParent } from "@/subagents";
import type { LiveTeamSetup } from "@/team/team-setup-form";
import type { TeamModelSelectionValue } from "@/team/team-model-dropdown";
import { TeamTrack, type TeamMemberPresentation, type TeamTrackProps } from "@/team/team-track";
import {
  TEAM_WORKBENCH_MIN_PANE_WIDTH,
  TeamWorkbench,
  type TeamWorkbenchTab,
} from "@/team/team-workbench";
import { useAgentTeam } from "@/team/use-agent-team";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { getInitDeferred, getInitKey } from "@/utils/agent-initialization";
import { planTimelineTailFetch } from "@/timeline/timeline-sync-plan";
import { derivePendingPermissionKey, normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { applyLegacyDaemonWorkspaceOwnership } from "@/workspace/legacy-daemon-workspaces";
import type { WorkspaceFileOpenRequest } from "@/workspace/file-open";
import { buildDraftAgentSetup, type ClientSlashCommand } from "@/client-slash-commands";

function shouldPollBackgroundProcesses(hasComposer: boolean, workspaceFocused: boolean): boolean {
  return hasComposer && workspaceFocused;
}

interface ChatAgentStateShape {
  serverId: string | null;
  id: string | null;
  provider?: Agent["provider"];
  status: Agent["status"] | null;
  cwd: string | null;
  workspaceId?: string;
  capabilities?: Agent["capabilities"];
  currentModeId?: Agent["currentModeId"];
  model?: Agent["model"];
  thinkingOptionId?: Agent["thinkingOptionId"];
  runtimeInfo?: Agent["runtimeInfo"];
  features?: Agent["features"];
  lastError?: Agent["lastError"] | null;
}

const RECONNECT_TOAST_DELAY_MS = 1_000;

const reconnectToastStateByServerId = new Map<string, ReconnectToastState>();

interface ChatAgentSelectedState extends ChatAgentStateShape {
  archivedAt: Date | null;
  requiresAttention: boolean;
  attentionReason: Agent["attentionReason"] | null;
  parentAgentId?: string | null;
  teamWorkerLeadId?: string;
  isSandbox: boolean;
}

function resolveChatAgentFromSession(
  state: ReturnType<typeof useSessionStore.getState>,
  serverId: string,
  agentId: string | undefined,
): Agent | null {
  if (!agentId) return null;
  const session = state.sessions[serverId];
  return session?.agents?.get(agentId) ?? session?.agentDetails?.get(agentId) ?? null;
}

const NO_TEAM_MEMBERS: ReadonlyMap<string, TeamMemberPresentation> = new Map();

function presentTeamMember(session: SessionState, agent: Agent): TeamMemberPresentation {
  const turn = selectAgentTurnPresentation(session, agent.id);
  return {
    modelId: agent.runtimeInfo?.model ?? agent.model,
    workingIntent: turn.isActive ? (turn.workingIntent ?? null) : null,
    startedAt: turn.isActive ? turn.startedAt : null,
    canOpen: !session.agentHistoryUnavailable.has(agent.id),
    provider: agent.provider === "antigravity" ? "antigravity" : "omp",
    name: agent.title ?? null,
  };
}

const EMPTY_CHAT_AGENT_STATE: ChatAgentSelectedState = {
  serverId: null,
  id: null,
  status: null,
  cwd: null,
  lastError: null,
  archivedAt: null,
  requiresAttention: false,
  attentionReason: null,
  isSandbox: false,
};

function selectChatAgentState(
  state: ReturnType<typeof useSessionStore.getState>,
  serverId: string,
  agentId: string | undefined,
): ChatAgentSelectedState {
  const agent = resolveChatAgentFromSession(state, serverId, agentId);
  if (!agent) return EMPTY_CHAT_AGENT_STATE;
  return {
    serverId: agent.serverId,
    id: agent.id,
    provider: agent.provider,
    status: agent.status,
    cwd: agent.cwd,
    workspaceId: agent.workspaceId,
    capabilities: agent.capabilities,
    currentModeId: agent.currentModeId,
    model: agent.model,
    thinkingOptionId: agent.thinkingOptionId,
    runtimeInfo: agent.runtimeInfo,
    features: agent.features,
    lastError: agent.lastError ?? null,
    archivedAt: agent.archivedAt ?? null,
    requiresAttention: agent.requiresAttention ?? false,
    attentionReason: agent.attentionReason ?? null,
    parentAgentId: agent.parentAgentId,
    teamWorkerLeadId: agent.labels[TEAM_WORKER_LABEL],
    isSandbox: Boolean(agent.sandbox),
  };
}

function buildChatAgentFromState(
  state: ChatAgentStateShape,
  projectPlacement: Agent["projectPlacement"] | null,
): AgentScreenAgent | null {
  if (!state.serverId || !state.id || !state.status || !state.cwd) {
    return null;
  }
  return {
    serverId: state.serverId,
    id: state.id,
    provider: state.provider,
    status: state.status,
    cwd: state.cwd,
    workspaceId: state.workspaceId,
    capabilities: state.capabilities,
    currentModeId: state.currentModeId,
    model: state.model,
    thinkingOptionId: state.thinkingOptionId,
    runtimeInfo: state.runtimeInfo,
    features: state.features,
    lastError: state.lastError ?? null,
    projectPlacement,
  };
}

function AgentLoadErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <View style={styles.container} testID="agent-load-error">
      <View style={styles.errorContainer}>
        <Text style={styles.errorText}>{t("agentPanel.states.failedToLoad")}</Text>
        <Text style={styles.statusText}>{message}</Text>
        <View style={styles.errorAction}>
          <Button size="sm" variant="secondary" onPress={onRetry} testID="agent-load-error-retry">
            {t("common.actions.retry")}
          </Button>
        </View>
      </View>
    </View>
  );
}

const INITIALIZATION_PHASE_MESSAGE_KEYS = {
  verifying: "agentPanel.states.bundledPluginsVerifying",
  preparing: "agentPanel.states.bundledPluginsPreparing",
  installing: "agentPanel.states.bundledPluginsInstalling",
} as const;

function AgentInitializationLoading({
  serverId,
  agentId,
}: {
  serverId: string;
  agentId: string | undefined;
}) {
  const { t } = useTranslation();
  const phase = useSessionStore((state) =>
    agentId
      ? (state.sessions[serverId]?.agentInitializationProgress.get(agentId)?.phase ?? null)
      : null,
  );
  return (
    <>
      <ThemedLoadingSpinner size="large" uniProps={foregroundMutedColorMapping} />
      {phase ? (
        <Text style={styles.statusText} testID="agent-initialization-progress">
          {t(INITIALIZATION_PHASE_MESSAGE_KEYS[phase])}
        </Text>
      ) : null}
    </>
  );
}

function renderChatAgentNonReadyView(args: {
  viewState: AgentScreenViewState;
  effectiveAgent: AgentScreenAgent | null;
  serverId: string;
  agentId: string | undefined;
  t: TFunction;
  onRetryLoad: () => void;
}): React.ReactElement | null {
  const { viewState, effectiveAgent, serverId, agentId, t, onRetryLoad } = args;
  if (viewState.tag === "not_found") {
    return (
      <View style={styles.container} testID="agent-not-found">
        <View style={styles.errorContainer}>
          <Text style={styles.errorText}>{t("agentPanel.states.notFound")}</Text>
        </View>
      </View>
    );
  }
  if (viewState.tag === "error") {
    return <AgentLoadErrorView message={viewState.message} onRetry={onRetryLoad} />;
  }
  if (viewState.tag === "boot" || !effectiveAgent) {
    return (
      <View style={styles.container} testID="agent-loading">
        <View style={styles.errorContainer}>
          <AgentInitializationLoading serverId={serverId} agentId={agentId} />
        </View>
      </View>
    );
  }
  return null;
}

function shouldStoreFetchedAgentInActiveDirectory(agent: Agent): boolean {
  return !agent.archivedAt && Boolean(agent.projectPlacement);
}

type FetchAgentResult = Awaited<ReturnType<DaemonClient["fetchAgent"]>>;

function storeFetchedAgentDetail(input: {
  serverId: string;
  result: NonNullable<FetchAgentResult>;
}): Agent {
  const normalized = normalizeAgentSnapshot(input.result.agent, input.serverId);
  const hydrated: Agent = applyLegacyDaemonWorkspaceOwnership({
    serverId: input.serverId,
    agent: {
      ...normalized,
      projectPlacement: input.result.project,
    },
  });
  const store = useSessionStore.getState();

  if (shouldStoreFetchedAgentInActiveDirectory(hydrated)) {
    store.setAgents(input.serverId, (previous) => {
      const next = new Map(previous);
      next.set(hydrated.id, hydrated);
      return next;
    });
  } else {
    store.setAgentDetails(input.serverId, (previous) => {
      const next = new Map(previous);
      next.set(hydrated.id, hydrated);
      return next;
    });
  }

  store.setPendingPermissions(input.serverId, (previous) => {
    const next = new Map(previous);
    for (const [key, pending] of next.entries()) {
      if (pending.agentId === hydrated.id) {
        next.delete(key);
      }
    }
    for (const request of hydrated.pendingPermissions) {
      const key = derivePendingPermissionKey(hydrated.id, request);
      next.set(key, { key, agentId: hydrated.id, request });
    }
    return next;
  });

  return hydrated;
}

function AgentPanel() {
  const { serverId, workspaceId, target, openFileInWorkspace } = usePaneContext();
  const { isInteractive } = usePaneFocus();
  invariant(target.kind === "agent", "AgentPanel requires agent target");

  return (
    <AgentPanelContent
      serverId={serverId}
      workspaceId={workspaceId}
      agentId={target.agentId}
      isPaneFocused={isInteractive}
      onOpenWorkspaceFile={openFileInWorkspace}
    />
  );
}

function DraftPanel() {
  const {
    serverId,
    workspaceId,
    tabId,
    target,
    openFileInWorkspace,
    openImportSheet,
    retargetCurrentTab,
  } = usePaneContext();
  const { isInteractive } = usePaneFocus();
  invariant(target.kind === "draft", "DraftPanel requires draft target");

  const handleCreated = useCallback(
    (agentSnapshot: Parameters<typeof normalizeAgentSnapshot>[0]) => {
      const normalized = normalizeAgentSnapshot(agentSnapshot, serverId);
      const agent = applyLegacyDaemonWorkspaceOwnership({ serverId, agent: normalized });
      useSessionStore.getState().setAgents(serverId, (prev) => {
        const next = new Map(prev);
        next.set(agentSnapshot.id, agent);
        return next;
      });
      retargetCurrentTab({ kind: "agent", agentId: agentSnapshot.id });
    },
    [retargetCurrentTab, serverId],
  );

  return (
    <WorkspaceDraftAgentTab
      serverId={serverId}
      workspaceId={workspaceId}
      tabId={tabId}
      draftId={target.draftId}
      initialSetup={target.setup}
      isPaneFocused={isInteractive}
      onOpenWorkspaceFile={openFileInWorkspace}
      onCreated={handleCreated}
      onOpenImportSheet={openImportSheet}
    />
  );
}

export function AgentConversationPanel() {
  const { target } = usePaneContext();
  if (target.kind === "draft") {
    return <DraftPanel />;
  }
  if (target.kind === "agent") {
    return <AgentPanel />;
  }
  invariant(false, "AgentConversationPanel requires an agent or draft target");
}

export const agentPanelRegistration: PanelRegistration<"agent"> = {
  kind: "agent",
  resourceKey: (target) => target.agentId,
  component: AgentConversationPanel,
  useDescriptor: useAgentPanelDescriptor,
};

export function useDraftPanelDescriptor(
  target: { kind: "draft"; draftId: string },
  context: { serverId: string },
) {
  const createDescriptorState = useCreateFlowStore(
    useShallow((state) => {
      const pending = state.pendingByDraftId[target.draftId];
      if (pending?.serverId !== context.serverId || pending.lifecycle !== "active") {
        return {
          isCreating: false,
          pendingPrompt: null,
        };
      }
      return {
        isCreating: true,
        pendingPrompt: pending.text,
      };
    }),
  );

  return buildDraftPanelDescriptor({
    ...createDescriptorState,
    icon: SquarePen,
  });
}

const EMPTY_STREAM_ITEMS: StreamItem[] = [];
const EMPTY_MESSAGE_SUBMISSIONS = [] as const;
const EMPTY_PENDING_PERMISSIONS = new Map<string, PendingPermission>();
const EMPTY_PENDING_PERMISSION_LIST: PendingPermission[] = [];

type RouteBottomAnchorRequest = ReturnType<typeof deriveRouteBottomAnchorRequest>;

function findActiveCreateHandoff(input: {
  pendingByDraftId: ReturnType<typeof useCreateFlowStore.getState>["pendingByDraftId"];
  serverId: string;
  agentId?: string;
}): boolean {
  if (!input.agentId) {
    return false;
  }
  return Object.values(input.pendingByDraftId).some(
    (pending) =>
      pending.lifecycle === "sent" &&
      pending.serverId === input.serverId &&
      pending.agentId === input.agentId,
  );
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function isNotFoundErrorMessage(message: string): boolean {
  return /agent not found|not found/i.test(message);
}

type AgentLookupState =
  | { tag: "idle" }
  | { tag: "loading" }
  | { tag: "not_found"; message: string }
  | { tag: "error"; message: string };

function AgentPanelContent({
  serverId,
  workspaceId,
  agentId,
  isPaneFocused,
  onOpenWorkspaceFile,
}: {
  serverId: string;
  workspaceId: string;
  agentId: string;
  isPaneFocused: boolean;
  onOpenWorkspaceFile?: (request: WorkspaceFileOpenRequest) => void;
}) {
  const { t } = useTranslation();
  const resolvedAgentId = agentId.trim() || undefined;
  const resolvedServerId = serverId.trim() || undefined;
  const daemons = useHosts();
  const runtimeServerId = resolvedServerId ?? "";
  const runtimeClient = useHostRuntimeClient(runtimeServerId);
  const runtimeIsConnected = useHostRuntimeIsConnected(runtimeServerId);
  const runtimeConnectionStatus = useHostRuntimeConnectionStatus(runtimeServerId);
  const runtimeLastError = useHostRuntimeLastError(runtimeServerId);
  const hasCachedAgent = useSessionStore((state) => {
    if (!resolvedServerId || !resolvedAgentId) return false;
    const session = state.sessions[resolvedServerId];
    return Boolean(
      session?.agents.has(resolvedAgentId) || session?.agentDetails.has(resolvedAgentId),
    );
  });

  const connectionServerId = resolvedServerId ?? null;
  const daemon = connectionServerId
    ? (daemons.find((entry) => entry.serverId === connectionServerId) ?? null)
    : null;
  const serverLabel =
    daemon?.label ?? connectionServerId ?? t("agentPanel.unavailable.selectedHost");
  const isUnknownDaemon = Boolean(connectionServerId && !daemon);
  const connectionStatus: HostRuntimeConnectionStatus =
    isUnknownDaemon && runtimeConnectionStatus === "connecting"
      ? "offline"
      : runtimeConnectionStatus;
  const lastConnectionError = runtimeLastError;

  if (!resolvedServerId || (!runtimeClient && !hasCachedAgent)) {
    return (
      <AgentSessionUnavailableState
        serverLabel={serverLabel}
        connectionStatus={connectionStatus}
        lastError={lastConnectionError}
        isUnknownDaemon={isUnknownDaemon}
        t={t}
      />
    );
  }

  return (
    <AgentPanelBody
      serverId={resolvedServerId}
      workspaceId={workspaceId}
      agentId={resolvedAgentId}
      isPaneFocused={isPaneFocused}
      client={runtimeClient}
      isConnected={runtimeIsConnected}
      connectionStatus={connectionStatus}
      onOpenWorkspaceFile={onOpenWorkspaceFile}
    />
  );
}

function AgentPanelBody({
  serverId,
  workspaceId,
  agentId,
  isPaneFocused,
  client,
  isConnected,
  connectionStatus,
  onOpenWorkspaceFile,
}: {
  serverId: string;
  workspaceId: string;
  agentId?: string;
  isPaneFocused: boolean;
  client: ReturnType<typeof useHostRuntimeClient>;
  isConnected: boolean;
  connectionStatus: HostRuntimeConnectionStatus;
  onOpenWorkspaceFile?: (request: WorkspaceFileOpenRequest) => void;
}) {
  const { t } = useTranslation();
  const { isArchivingAgent: _isArchivingAgent } = useArchiveAgent();
  const hasSession = useSessionStore((state) => Boolean(state.sessions[serverId]));
  const projectPlacement = useStoreWithEqualityFn(
    useSessionStore,
    (state) => {
      if (!agentId) {
        return null;
      }
      const session = state.sessions[serverId];
      return (
        session?.agents?.get(agentId)?.projectPlacement ??
        session?.agentDetails?.get(agentId)?.projectPlacement ??
        null
      );
    },
    (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b),
  );
  const agentState = useSessionStore(
    useShallow((state) => selectChatAgentState(state, serverId, agentId)),
  );
  const [lookupState, setLookupState] = useState<AgentLookupState>({ tag: "idle" });
  const lookupAttemptTokenRef = useRef(0);
  const retryAgentLookup = useCallback(() => setLookupState({ tag: "idle" }), []);
  const workspaceKey = resolveProjectLayoutKey({ serverId, workspaceId });
  const resolvePendingAgent = useWorkspaceLayoutStore((state) => state.resolvePendingAgent);

  useEffect(() => {
    lookupAttemptTokenRef.current += 1;
    setLookupState({ tag: "idle" });
  }, [agentId, serverId]);

  useEffect(() => {
    if (!agentId) {
      return;
    }
    if (agentState.id) {
      if (workspaceKey) {
        resolvePendingAgent(workspaceKey, agentId);
      }
      if (lookupState.tag !== "idle") {
        setLookupState({ tag: "idle" });
      }
      return;
    }
    if (!client || !isConnected || !hasSession) {
      return;
    }
    if (lookupState.tag === "loading" || lookupState.tag === "not_found") {
      return;
    }

    setLookupState({ tag: "loading" });
    const attemptToken = ++lookupAttemptTokenRef.current;

    client
      .fetchAgent({ agentId })
      .then((result) => {
        if (attemptToken !== lookupAttemptTokenRef.current) {
          return;
        }
        if (!result) {
          if (workspaceKey) {
            resolvePendingAgent(workspaceKey, agentId);
          }
          setLookupState({
            tag: "not_found",
            message: `Agent not found: ${agentId}`,
          });
          return;
        }

        storeFetchedAgentDetail({ serverId, result });
        if (workspaceKey) {
          resolvePendingAgent(workspaceKey, agentId);
        }
        setLookupState({ tag: "idle" });
        return;
      })
      .catch((error) => {
        if (attemptToken !== lookupAttemptTokenRef.current) {
          return;
        }
        const message = toErrorMessage(error);
        if (isNotFoundErrorMessage(message)) {
          if (workspaceKey) {
            resolvePendingAgent(workspaceKey, agentId);
          }
          setLookupState({ tag: "not_found", message });
          return;
        }
        setLookupState({ tag: "error", message });
      });
  }, [
    agentId,
    agentState.id,
    client,
    hasSession,
    isConnected,
    lookupState.tag,
    resolvePendingAgent,
    serverId,
    workspaceKey,
  ]);

  if (lookupState.tag === "not_found") {
    return (
      <View style={styles.container} testID="agent-not-found">
        <View style={styles.errorContainer}>
          <Text style={styles.errorText}>{t("agentPanel.states.notFound")}</Text>
        </View>
      </View>
    );
  }

  if (lookupState.tag === "error") {
    return <AgentLoadErrorView message={lookupState.message} onRetry={retryAgentLookup} />;
  }

  const agent: AgentScreenAgent | null =
    agentState.serverId && agentState.id && agentState.status && agentState.cwd
      ? {
          serverId: agentState.serverId,
          id: agentState.id,
          provider: agentState.provider,
          status: agentState.status,
          cwd: agentState.cwd,
          workspaceId: agentState.workspaceId,
          capabilities: agentState.capabilities,
          currentModeId: agentState.currentModeId,
          model: agentState.model,
          thinkingOptionId: agentState.thinkingOptionId,
          runtimeInfo: agentState.runtimeInfo,
          features: agentState.features,
          lastError: agentState.lastError ?? null,
          projectPlacement,
        }
      : null;

  if (!agent) {
    return (
      <View style={styles.container} testID="agent-loading">
        <View style={styles.errorContainer}>
          <AgentInitializationLoading serverId={serverId} agentId={agentId} />
        </View>
      </View>
    );
  }

  return (
    <ChatAgentContent
      serverId={serverId}
      workspaceId={agent.workspaceId?.trim() || workspaceId}
      agentId={agentId}
      isPaneFocused={isPaneFocused}
      client={client}
      isConnected={isConnected}
      connectionStatus={connectionStatus}
      onOpenWorkspaceFile={onOpenWorkspaceFile}
    />
  );
}

function ChatAgentContent({
  serverId,
  workspaceId,
  agentId,
  isPaneFocused,
  client,
  isConnected,
  connectionStatus,
  onOpenWorkspaceFile,
}: {
  serverId: string;
  workspaceId: string;
  agentId?: string;
  isPaneFocused: boolean;
  client: ReturnType<typeof useHostRuntimeClient>;
  isConnected: boolean;
  connectionStatus: HostRuntimeConnectionStatus;
  onOpenWorkspaceFile?: (request: WorkspaceFileOpenRequest) => void;
}) {
  const { t } = useTranslation();
  const isPaneVisible = useRetainedPanelActive();
  const { api: toastApi, toast: toastState, dismiss: dismissToast } = useToastHost();
  const { isArchivingAgent } = useArchiveAgent();
  const streamViewRef = useRef<AgentStreamViewHandle>(null);
  const clearOnAgentBlurRef = useRef<() => void>(() => {});
  const wasPaneFocusedRef = useRef(isPaneFocused);
  const reconnectToastPresentedRef = useRef(false);
  const initAttemptTokenRef = useRef(0);
  const [isRetryingUnavailableHistory, setIsRetryingUnavailableHistory] = useState(false);
  const routeBottomAnchorRequestRef = useRef<{
    routeKey: string;
    reason: "initial-entry" | "resume";
  } | null>(null);
  const agentState = useSessionStore(
    useShallow((state) => selectChatAgentState(state, serverId, agentId)),
  );
  const agentDirectoryStatus = useHostRuntimeAgentDirectoryStatus(serverId);
  const projectPlacement = useStoreWithEqualityFn(
    useSessionStore,
    (state) => {
      if (!agentId) {
        return null;
      }
      const session = state.sessions[serverId];
      return (
        session?.agents?.get(agentId)?.projectPlacement ??
        session?.agentDetails?.get(agentId)?.projectPlacement ??
        null
      );
    },
    (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b),
  );
  const isInitializingFromMap = useSessionStore((state) =>
    agentId ? (state.sessions[serverId]?.initializingAgents?.get(agentId) ?? false) : false,
  );
  const historyUnavailable = useSessionStore((state) =>
    agentId ? (state.sessions[serverId]?.agentHistoryUnavailable.get(agentId) ?? null) : null,
  );
  const historySyncGeneration = useSessionStore(
    (state) => state.sessions[serverId]?.historySyncGeneration ?? 0,
  );
  const replicaTimelineStatus = useSessionStore((state) =>
    agentId
      ? selectAgentTimelineState(state.sessions[serverId], agentId).status
      : ("cold" as const),
  );
  const hasAppliedAuthoritativeHistory = replicaTimelineStatus === "synced";
  const agentHistorySyncGeneration = useSessionStore((state) =>
    agentId ? (state.sessions[serverId]?.agentHistorySyncGeneration?.get(agentId) ?? -1) : -1,
  );
  const viewedTimelineSync = useSessionStore(
    (state) => state.sessions[serverId]?.viewedTimelineSync ?? null,
  );
  const subscribeToVisibilityCatchUp = useCallback(
    (listener: () => void) => viewedTimelineSync?.subscribe(listener) ?? (() => {}),
    [viewedTimelineSync],
  );
  const readTimelineStatus = useCallback(
    () =>
      !agentId || !viewedTimelineSync
        ? ("ready" as const)
        : viewedTimelineSync.getAgentTimelineStatus(agentId),
    [agentId, viewedTimelineSync],
  );
  const timelineStatus = useSyncExternalStore(
    subscribeToVisibilityCatchUp,
    readTimelineStatus,
    readTimelineStatus,
  );
  const visibilityCatchUpStatus = isPaneVisible ? timelineStatus : "ready";
  const hasActiveCreateHandoff = useCreateFlowStore((state) =>
    findActiveCreateHandoff({ pendingByDraftId: state.pendingByDraftId, serverId, agentId }),
  );
  const hasSession = useSessionStore((state) => Boolean(state.sessions[serverId]));
  const { ensureAgentIsInitialized } = useAgentInitialization({
    serverId,
    client: hasSession ? client : null,
  });
  const [missingAgentState, setMissingAgentState] = useState<AgentScreenMissingState>({
    kind: "idle",
  });

  const hasHydratedHistoryBefore =
    hasAppliedAuthoritativeHistory || replicaTimelineStatus === "painted";

  const handleAttentionClearError = useCallback(
    (error: unknown) => toastApi.error(toErrorMessage(error)),
    [toastApi],
  );
  const attentionController = useAgentAttentionClear({
    serverId,
    agentId,
    client,
    isConnected,
    isAgentReady:
      agentState.id !== null && (agentDirectoryStatus === "ready" || agentState.requiresAttention),
    requiresAttention: agentState.requiresAttention,
    attentionReason: agentState.attentionReason,
    isScreenFocused: isPaneFocused,
    onClearError: handleAttentionClearError,
  });
  useEffect(() => {
    clearOnAgentBlurRef.current = attentionController.clearOnAgentBlur;
  }, [attentionController.clearOnAgentBlur]);

  const { style: animatedKeyboardStyle } = useKeyboardShiftStyle({
    mode: "translate",
  });
  const shouldPresentReconnectToast =
    isPaneVisible && connectionStatus !== "online" && connectionStatus !== "idle";

  useEffect(() => {
    if (connectionStatus === "online" || connectionStatus === "idle") {
      reconnectToastStateByServerId.delete(serverId);
    }

    if (!shouldPresentReconnectToast) {
      if (reconnectToastPresentedRef.current) {
        reconnectToastPresentedRef.current = false;
        dismissToast();
      }
      return;
    }

    const startedAt = getHostRuntimeConnectionStatusSince(serverId) ?? Date.now();
    const previousReconnectToastState = reconnectToastStateByServerId.get(serverId);
    const reconnectToastState = reconcileReconnectToastState(
      previousReconnectToastState,
      startedAt,
    );
    if (reconnectToastState !== previousReconnectToastState) {
      reconnectToastStateByServerId.set(serverId, reconnectToastState);
    }

    if (reconnectToastState.presented) {
      if (!reconnectToastPresentedRef.current) {
        reconnectToastPresentedRef.current = true;
        toastApi.show(t("agentPanel.states.reconnecting"), {
          durationMs: null,
          icon: (
            <View
              accessible={false}
              testID="agent-reconnecting-status-dot"
              style={styles.reconnectingStatusDot}
            />
          ),
          testID: "agent-reconnecting-toast",
        });
      }
      return;
    }

    const delayMs = Math.max(0, startedAt + RECONNECT_TOAST_DELAY_MS - Date.now());
    const timer = setTimeout(() => {
      if (reconnectToastStateByServerId.get(serverId) !== reconnectToastState) {
        return;
      }
      reconnectToastState.presented = true;
      reconnectToastPresentedRef.current = true;
      toastApi.show(t("agentPanel.states.reconnecting"), {
        durationMs: null,
        icon: (
          <View
            accessible={false}
            testID="agent-reconnecting-status-dot"
            style={styles.reconnectingStatusDot}
          />
        ),
        testID: "agent-reconnecting-toast",
      });
    }, delayMs);

    return () => clearTimeout(timer);
  }, [connectionStatus, dismissToast, serverId, shouldPresentReconnectToast, toastApi, t]);

  const isArchivingCurrentAgent = Boolean(agentId && isArchivingAgent({ serverId, agentId }));

  useEffect(() => {
    if (wasPaneFocusedRef.current && !isPaneFocused) {
      clearOnAgentBlurRef.current();
    }
    wasPaneFocusedRef.current = isPaneFocused;
  }, [isPaneFocused]);

  useEffect(() => {
    return () => {
      if (wasPaneFocusedRef.current) {
        clearOnAgentBlurRef.current();
      }
    };
  }, []);

  const isInitializing = agentId ? isInitializingFromMap : false;
  const isHistorySyncing = useMemo(() => {
    if (!agentId || !isInitializing) {
      return false;
    }
    const initKey = getInitKey(serverId, agentId);
    return Boolean(getInitDeferred(initKey));
  }, [agentId, isInitializing, serverId]);
  const needsAuthoritativeSync = useMemo(() => {
    if (!agentId || historyUnavailable) {
      return false;
    }
    return agentHistorySyncGeneration < historySyncGeneration;
  }, [agentHistorySyncGeneration, agentId, historySyncGeneration, historyUnavailable]);

  const agent = useMemo<AgentScreenAgent | null>(
    () => buildChatAgentFromState(agentState, projectPlacement),
    [agentState, projectPlacement],
  );
  const continuity = useMemo<AgentScreenContinuity>(() => {
    if (!hasActiveCreateHandoff || !agentId) {
      return { kind: "none" };
    }
    return {
      kind: "optimistic-create",
      agent: {
        serverId,
        id: agentId,
        status: "running",
        cwd: agent?.cwd ?? ".",
        projectPlacement: agent?.projectPlacement ?? null,
      },
    };
  }, [agent, agentId, hasActiveCreateHandoff, serverId]);

  const viewState = useAgentScreenStateMachine({
    routeKey: `${serverId}:${agentId ?? ""}`,
    input: {
      agent: agent ?? null,
      isArchived: agentState.archivedAt !== null,
      missingAgentState,
      isConnected,
      isArchivingCurrentAgent,
      isHistorySyncing,
      needsAuthoritativeSync,
      visibilityCatchUpStatus,
      continuity,
      hasHydratedHistoryBefore,
    },
  });

  const effectiveAgent = viewState.tag === "ready" ? viewState.agent : null;
  const routeEntryKey = agentId ? `${serverId}:${agentId}` : null;
  routeBottomAnchorRequestRef.current = deriveRouteBottomAnchorIntent({
    cachedIntent: routeBottomAnchorRequestRef.current,
    routeKey: routeEntryKey,
    hasAppliedAuthoritativeHistoryAtEntry: hasAppliedAuthoritativeHistory,
  });
  const routeBottomAnchorRequest = useMemo(
    () =>
      deriveRouteBottomAnchorRequest({
        intent: routeBottomAnchorRequestRef.current,
        effectiveAgentId: effectiveAgent?.id ?? null,
      }),
    [effectiveAgent?.id],
  );

  const handleComposerHeightChange = useCallback(
    (_height: number) => {
      if (!agentId) {
        return;
      }
      streamViewRef.current?.prepareForViewportChange();
    },
    [agentId],
  );

  const handleMessageSent = useCallback(() => {
    if (!agentId) {
      return;
    }
    streamViewRef.current?.scrollToBottom("message-sent");
  }, [agentId]);

  const retryAgentLoad = useCallback(() => setMissingAgentState({ kind: "idle" }), []);

  const retryTimelineSync = useCallback(() => {
    if (!agentId || !viewedTimelineSync) return;
    viewedTimelineSync.retryVisibleAgentTimeline(agentId);
  }, [agentId, viewedTimelineSync]);

  const retryUnavailableHistory = useCallback(() => {
    if (!agentId || isRetryingUnavailableHistory) return;
    setIsRetryingUnavailableHistory(true);
    void getHostRuntimeStore()
      .fetchAgentTimeline(serverId, agentId, planTimelineTailFetch())
      .catch((error) => toastApi.error(toErrorMessage(error)))
      .finally(() => setIsRetryingUnavailableHistory(false));
  }, [agentId, isRetryingUnavailableHistory, serverId, toastApi]);

  useEffect(() => {
    initAttemptTokenRef.current += 1;
    setMissingAgentState({ kind: "idle" });
  }, [agentId, serverId]);

  useEffect(() => {
    if (!agentId) {
      return;
    }
    if (agentState.archivedAt) {
      return;
    }
    if (agentState.id && (hasAppliedAuthoritativeHistory || historyUnavailable)) {
      if (
        missingAgentState.kind === "resolving" ||
        missingAgentState.kind === "not_found" ||
        missingAgentState.kind === "error"
      ) {
        setMissingAgentState(reconcileMissingAgentStateWithPresentAgent);
      }
      return;
    }
    if (!client || !isPaneVisible || !isConnected || !hasSession) {
      return;
    }
    if (
      missingAgentState.kind === "resolving" ||
      missingAgentState.kind === "not_found" ||
      missingAgentState.kind === "error"
    ) {
      return;
    }

    setMissingAgentState({ kind: "resolving" });
    const attemptToken = ++initAttemptTokenRef.current;

    ensureAgentIsInitialized(agentId)
      .then(async () => {
        if (attemptToken !== initAttemptTokenRef.current) {
          return;
        }
        const currentSession = useSessionStore.getState().sessions[serverId];
        const currentAgent =
          currentSession?.agents.get(agentId) ?? currentSession?.agentDetails.get(agentId);
        if (!currentAgent) {
          const result = await client.fetchAgent({ agentId });
          if (attemptToken !== initAttemptTokenRef.current) {
            return;
          }
          if (!result) {
            setMissingAgentState({
              kind: "not_found",
              message: `Agent not found: ${agentId}`,
            });
            return;
          }
          storeFetchedAgentDetail({ serverId, result });
        }
        if (attemptToken !== initAttemptTokenRef.current) {
          return;
        }
        setMissingAgentState({ kind: "idle" });
        return;
      })
      .catch((error) => {
        if (attemptToken !== initAttemptTokenRef.current) {
          return;
        }
        const message = toErrorMessage(error);
        if (isNotFoundErrorMessage(message)) {
          setMissingAgentState({ kind: "not_found", message });
          return;
        }
        setMissingAgentState({ kind: "error", message });
      });
  }, [
    agentState.id,
    agentState.archivedAt,
    hasAppliedAuthoritativeHistory,
    historyUnavailable,
    agentId,
    client,
    ensureAgentIsInitialized,
    hasSession,
    isConnected,
    isPaneVisible,
    missingAgentState.kind,
    serverId,
  ]);

  const animatedContentStyle = useMemo(
    () => [animatedStaticStyles.content, animatedKeyboardStyle],
    [animatedKeyboardStyle],
  );

  const nonReadyView = renderChatAgentNonReadyView({
    viewState,
    effectiveAgent,
    serverId,
    agentId,
    t,
    onRetryLoad: retryAgentLoad,
  });
  if (nonReadyView) return nonReadyView;
  invariant(agentId, "agent id is defined when agent content is ready");
  invariant(effectiveAgent, "effectiveAgent is defined when the non-ready view is absent");
  const agentCwd = agentState.cwd;
  invariant(agentCwd, "agent cwd is defined when agent content is ready");
  const showHistorySyncOverlay =
    viewState.tag === "ready" &&
    viewState.sync.status === "catching_up" &&
    viewState.sync.ui === "overlay";
  const showHistorySyncError = viewState.tag === "ready" && viewState.sync.status === "sync_error";
  const isRetryingHistorySync =
    viewState.tag === "ready" &&
    viewState.sync.status === "sync_error" &&
    viewState.sync.isRetrying;

  return (
    <ChatAgentReadyContent
      serverId={serverId}
      workspaceId={workspaceId}
      agentId={agentId}
      isPaneFocused={isPaneFocused}
      isArchivingCurrentAgent={isArchivingCurrentAgent}
      agentState={agentState}
      effectiveAgent={effectiveAgent}
      routeBottomAnchorRequest={routeBottomAnchorRequest}
      hasAppliedAuthoritativeHistory={hasAppliedAuthoritativeHistory}
      toastApi={toastApi}
      toast={toastState}
      dismiss={dismissToast}
      streamViewRef={streamViewRef}
      animatedContentStyle={animatedContentStyle}
      handleComposerHeightChange={handleComposerHeightChange}
      handleMessageSent={handleMessageSent}
      showHistorySyncOverlay={showHistorySyncOverlay}
      showHistorySyncError={showHistorySyncError}
      isRetryingHistorySync={isRetryingHistorySync}
      cwd={agentCwd}
      retryTimelineSync={retryTimelineSync}
      historyUnavailable={historyUnavailable}
      retryUnavailableHistory={retryUnavailableHistory}
      isRetryingUnavailableHistory={isRetryingUnavailableHistory}
      onAttentionInputFocus={attentionController.clearOnInputFocus}
      onAttentionPromptSend={attentionController.clearOnPromptSend}
      onOpenWorkspaceFile={onOpenWorkspaceFile}
    />
  );
}

const ChatAgentReadyContent = memo(function ChatAgentReadyContent({
  serverId,
  workspaceId,
  agentId,
  isPaneFocused,
  isArchivingCurrentAgent,
  agentState,
  effectiveAgent,
  routeBottomAnchorRequest,
  hasAppliedAuthoritativeHistory,
  toastApi,
  toast,
  dismiss,
  streamViewRef,
  animatedContentStyle,
  handleComposerHeightChange,
  handleMessageSent,
  showHistorySyncOverlay,
  showHistorySyncError,
  isRetryingHistorySync,
  retryTimelineSync,
  historyUnavailable,
  retryUnavailableHistory,
  isRetryingUnavailableHistory,
  cwd,
  onAttentionInputFocus,
  onAttentionPromptSend,
  onOpenWorkspaceFile,
}: {
  serverId: string;
  workspaceId: string;
  agentId: string;
  isPaneFocused: boolean;
  isArchivingCurrentAgent: boolean;
  agentState: ChatAgentSelectedState;
  effectiveAgent: AgentScreenAgent;
  routeBottomAnchorRequest: RouteBottomAnchorRequest;
  hasAppliedAuthoritativeHistory: boolean;
  toastApi: ToastApi;
  toast: ToastState | null;
  dismiss: () => void;
  streamViewRef: React.RefObject<AgentStreamViewHandle | null>;
  animatedContentStyle: object[];
  handleComposerHeightChange: (height: number) => void;
  handleMessageSent: () => void;
  showHistorySyncOverlay: boolean;
  showHistorySyncError: boolean;
  isRetryingHistorySync: boolean;
  retryTimelineSync: () => void;
  historyUnavailable: AgentHistoryUnavailable | null;
  retryUnavailableHistory: () => void;
  isRetryingUnavailableHistory: boolean;
  cwd: string;
  onAttentionInputFocus: () => void;
  onAttentionPromptSend: () => void;
  onOpenWorkspaceFile?: (request: WorkspaceFileOpenRequest) => void;
}) {
  const { t } = useTranslation();
  const [sendStatus, setSendStatus] = useState<ComposerSendStatus | null>(null);
  const [paneWidth, setPaneWidth] = useState(0);
  const { onLayout: onTaskPaneLayout, isBelow: isPaneTooNarrowForTaskPanel } =
    useContainerWidthBelow(AGENT_TASK_PANEL_MIN_PANE_WIDTH);
  const compactFormFactor = useIsCompactFormFactor();
  const { onLayout: onTeamPaneLayout, isBelow: compactTeamTrack } = useContainerWidthBelow(480, {
    initialIsBelow: compactFormFactor,
  });
  const onPaneLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const measuredWidth = event.nativeEvent.layout.width;
      if (measuredWidth > 0) setPaneWidth(measuredWidth);
      onTaskPaneLayout(event);
      onTeamPaneLayout(event);
    },
    [onTaskPaneLayout, onTeamPaneLayout],
  );
  const client = useHostRuntimeClient(serverId);
  const isHostConnected = useHostRuntimeIsConnected(serverId);
  const [
    teamSupported,
    teamHistorySupported,
    teamCollaborationSupported,
    teamExternalWorkersSupported,
  ] = useSessionStore(
    useShallow((state) => {
      const features = state.sessions[serverId]?.serverInfo?.features;
      const workflow = features?.ompTeamWorkflow === true;
      return [
        workflow,
        workflow || features?.ompTeamHistory === true,
        features?.ompTeamCollaboration === true,
        features?.ompTeamExternalWorkers === true,
      ] as const;
    }),
  );
  const teamWorkerLeadId = agentState.teamWorkerLeadId;
  const isTeamWorker = Boolean(teamWorkerLeadId);
  const canBeTeamLead =
    Boolean(agentState.workspaceId) &&
    (agentState.provider === "omp" || agentState.provider === "antigravity") &&
    !agentState.parentAgentId &&
    !isTeamWorker;
  const teamSelected =
    canBeTeamLead &&
    agentState.features?.some(
      (feature) =>
        feature.type === "select" && feature.id === "workflow_mode" && feature.value === "team",
    ) === true;
  const hostSupportsBtw = useHostFeature(serverId, "agentBtw");
  const btwSupported =
    hostSupportsBtw &&
    agentState.provider === "omp" &&
    !agentState.isSandbox &&
    !isTeamWorker &&
    !agentState.features?.some(
      (feature) =>
        feature.type === "select" && feature.id === "workflow_mode" && feature.value === "team",
    ) &&
    !historyUnavailable &&
    !isArchivingCurrentAgent &&
    // Cold snapshots written before capability negotiation do not include this flag.
    agentState.capabilities?.supportsBtw !== false;
  const possibleLeadId = teamHistorySupported
    ? (teamWorkerLeadId ?? (canBeTeamLead ? agentId : null))
    : null;
  const teamLeadId =
    possibleLeadId && TeamAgentIdSchema.safeParse(possibleLeadId).success ? possibleLeadId : null;
  const team = useAgentTeam({ client, serverId, leadId: teamLeadId });
  const teamPhase = team.view?.cycle?.phase;
  const teamReady = team.connection === "ready";
  const teamSendBlocked =
    teamSelected &&
    (!teamSupported ||
      !teamReady ||
      !team.view ||
      (teamPhase !== undefined &&
        teamPhase !== "ready" &&
        teamPhase !== "running" &&
        teamPhase !== "completed" &&
        teamPhase !== "stopped"));
  const showTeamTrack =
    teamHistorySupported && (teamSelected || (canBeTeamLead && Boolean(team.view?.cycle)));
  const canShowDockedTeamColumn = !compactFormFactor && paneWidth >= TEAM_WORKBENCH_MIN_PANE_WIDTH;
  const [teamWorkbenchPreference, setTeamWorkbenchPreference] = useState<boolean | null>(null);
  const [teamWorkbenchTab, setTeamWorkbenchTab] = useState<TeamWorkbenchTab>("tasks");
  const autoOpenTeamWorkbench = showTeamTrack && teamSelected && canShowDockedTeamColumn;
  const teamWorkbenchOpen = showTeamTrack && (teamWorkbenchPreference ?? autoOpenTeamWorkbench);
  const hasTeamCycle = Boolean(team.view?.cycle);
  const prevHasTeamCycleRef = useRef(hasTeamCycle);
  useEffect(() => {
    if (!prevHasTeamCycleRef.current && hasTeamCycle) {
      setTeamWorkbenchTab("tasks");
    } else if (!hasTeamCycle && teamSelected && teamWorkbenchTab === "channel") {
      setTeamWorkbenchTab("setup");
    }
    prevHasTeamCycleRef.current = hasTeamCycle;
  }, [hasTeamCycle, teamSelected, teamWorkbenchTab]);
  const handleToggleTeamWorkbench = useCallback(() => {
    if (!teamWorkbenchOpen) {
      if (!hasTeamCycle) setTeamWorkbenchTab("setup");
      else if (compactFormFactor) setTeamWorkbenchTab("tasks");
    }
    setTeamWorkbenchPreference(!teamWorkbenchOpen);
  }, [compactFormFactor, hasTeamCycle, teamWorkbenchOpen]);
  const handleOpenTeamSetup = useCallback(() => {
    setTeamWorkbenchTab("setup");
    setTeamWorkbenchPreference(true);
  }, []);
  const handleCloseTeamWorkbench = useCallback(() => {
    setTeamWorkbenchPreference(false);
  }, []);
  const { entries: providerSnapshotEntries, refetchIfStale: refetchProviderSnapshot } =
    useProvidersSnapshot(serverId, { enabled: showTeamTrack });
  const teamModelSelectorProviders = useMemo(
    () =>
      buildSelectableProviderSelectorProviders(providerSnapshotEntries, {
        forNewConversation: true,
      }),
    [providerSnapshotEntries],
  );
  const antigravitySnapshotEntry = useMemo(
    () => providerSnapshotEntries?.find((entry) => entry.provider === "antigravity"),
    [providerSnapshotEntries],
  );
  const antigravityAvailable = Boolean(
    antigravitySnapshotEntry?.enabled &&
    antigravitySnapshotEntry.status === "ready" &&
    (antigravitySnapshotEntry.models?.length ?? 0) > 0,
  );
  const teamMembers = useStoreWithEqualityFn(
    useSessionStore,
    (state): [string, TeamMemberPresentation][] | null => {
      if (!showTeamTrack) return null;
      const session = state.sessions[serverId];
      if (!session) return null;
      const members: [string, TeamMemberPresentation][] = [];
      const lead = session.agents.get(agentId) ?? session.agentDetails.get(agentId);
      if (lead) members.push([agentId, presentTeamMember(session, lead)]);
      for (const worker of session.agents.values()) {
        if (worker.labels[TEAM_WORKER_LABEL] === agentId) {
          members.push([worker.id, presentTeamMember(session, worker)]);
        }
      }
      for (const worker of session.agentDetails.values()) {
        if (!session.agents.has(worker.id) && worker.labels[TEAM_WORKER_LABEL] === agentId) {
          members.push([worker.id, presentTeamMember(session, worker)]);
        }
      }
      return members;
    },
    equal,
  );
  const liveWorkers = useMemo(
    () => (teamMembers ? new Map(teamMembers) : NO_TEAM_MEMBERS),
    [teamMembers],
  );
  const leadProvider = effectiveAgent.provider === "antigravity" ? "antigravity" : "omp";
  const leadTitle = liveWorkers.get(agentId)?.name ?? null;
  const leadModelId = effectiveAgent.runtimeInfo?.model ?? effectiveAgent.model ?? null;
  const leadThinkingOptionId =
    effectiveAgent.runtimeInfo?.thinkingOptionId ?? effectiveAgent.thinkingOptionId ?? null;
  const liveAntigravityModelOptions = useMemo(() => {
    const feature =
      leadProvider === "antigravity"
        ? effectiveAgent.features?.find((item) => item.type === "select" && item.id === "model")
        : undefined;
    if (feature?.type === "select" && feature.options.length > 0) {
      return feature.options.map((opt) => ({ id: opt.id, label: opt.label }));
    }
    const models = antigravitySnapshotEntry?.models;
    if (!models?.length) return undefined;
    return models
      .filter((model) => model.isSelectable !== false)
      .map((model) => ({ id: model.id, label: model.label }));
  }, [antigravitySnapshotEntry?.models, effectiveAgent.features, leadProvider]);
  const liveAntigravityThinkingOptions = useMemo(() => {
    const feature =
      leadProvider === "antigravity"
        ? effectiveAgent.features?.find((item) => item.type === "select" && item.id === "thinking")
        : undefined;
    if (feature?.type === "select" && feature.options.length > 0) {
      return feature.options.map((opt) => ({ id: opt.id, label: opt.label }));
    }
    const models = antigravitySnapshotEntry?.models;
    if (!models?.length) return undefined;
    const seen = new Map<string, string>();
    for (const model of models) {
      for (const opt of model.thinkingOptions ?? []) {
        if (!seen.has(opt.id)) seen.set(opt.id, opt.label);
      }
    }
    return seen.size > 0 ? [...seen.entries()].map(([id, label]) => ({ id, label })) : undefined;
  }, [antigravitySnapshotEntry?.models, effectiveAgent.features, leadProvider]);
  const handleSelectLeadModel = useCallback(
    async (selection: TeamModelSelectionValue) => {
      if (!client) return;
      try {
        if (leadProvider === "antigravity") {
          if (selection.modelId && selection.modelId !== leadModelId) {
            await client.setAgentModel(agentId, selection.modelId);
          }
          if (selection.thinkingOptionId && selection.thinkingOptionId !== leadThinkingOptionId) {
            await client.setAgentThinkingOption(agentId, selection.thinkingOptionId);
          }
          return;
        }
        if (selection.modelId) {
          await client.setAgentModel(agentId, selection.modelId);
        }
      } catch (failure) {
        toastApi.error(toErrorMessage(failure));
      }
    },
    [agentId, client, leadModelId, leadProvider, leadThinkingOptionId, toastApi],
  );
  const handleRenameLead = useCallback(
    async (name: string) => {
      if (!client) return;
      const trimmed = name.trim();
      if (!trimmed) return;
      await client.updateAgent(agentId, { name: trimmed });
    },
    [agentId, client],
  );
  const teamSetup = useMemo<LiveTeamSetup | undefined>(
    () =>
      teamSupported && canBeTeamLead
        ? {
            client,
            serverId,
            view: team.view,
            ready: teamReady,
            onRefresh: team.onRetry,
            onOpenWorkbenchSetup: handleOpenTeamSetup,
            leadProvider,
            leadModelId,
            leadThinkingOptionId,
            leadName: leadTitle,
            onSelectLeadModel: handleSelectLeadModel,
            onRenameLead: handleRenameLead,
            liveAntigravityModelOptions,
            liveAntigravityThinkingOptions,
            antigravityAvailable,
            externalWorkersSupported: teamExternalWorkersSupported,
            quotaProviders: teamModelSelectorProviders,
          }
        : undefined,
    [
      antigravityAvailable,
      canBeTeamLead,
      client,
      leadTitle,
      handleOpenTeamSetup,
      handleRenameLead,
      handleSelectLeadModel,
      leadModelId,
      leadProvider,
      leadThinkingOptionId,
      liveAntigravityModelOptions,
      liveAntigravityThinkingOptions,
      serverId,
      team.onRetry,
      team.view,
      teamExternalWorkersSupported,
      teamModelSelectorProviders,
      teamReady,
      teamSupported,
    ],
  );
  const loadWorkerTranscripts = useCallback(
    async (leadId: string, workerIds: readonly string[], signal: AbortSignal) => {
      if (!client?.isConnected) return;
      const socket = client.getConnectionState();
      const session = useSessionStore.getState().sessions[serverId];
      const missingIds = workerIds.filter(
        (id) => !session?.agents.has(id) && !session?.agentDetails.has(id),
      );
      const resolved = new Map<string, Agent>();
      // Old or archived Worker sessions may be absent from the active directory. Fetch just
      // their metadata; loading a model is not part of opening a history row.
      for (let index = 0; index < missingIds.length; index += 8) {
        const results = await Promise.allSettled(
          missingIds.slice(index, index + 8).map((agentId) => client.fetchAgent({ agentId })),
        );
        if (signal.aborted || client.getConnectionState() !== socket) return;
        for (const result of results) {
          if (result.status !== "fulfilled" || !result.value) continue;
          const { agent, project } = result.value;
          if (agent.labels[TEAM_WORKER_LABEL] !== leadId) continue;
          const normalized = normalizeAgentSnapshot(agent, serverId);
          resolved.set(
            agent.id,
            applyLegacyDaemonWorkspaceOwnership({
              serverId,
              agent: { ...normalized, projectPlacement: project },
            }),
          );
        }
      }
      if (resolved.size === 0) return;
      useSessionStore.getState().setAgentDetails(serverId, (previous) => {
        const next = new Map(previous);
        for (const [id, member] of resolved) if (!next.has(id)) next.set(id, member);
        return next;
      });
    },
    [client, serverId],
  );
  const leadPresentation: TeamMemberPresentation = liveWorkers.get(agentId) ?? {
    modelId: effectiveAgent.runtimeInfo?.model ?? effectiveAgent.model ?? null,
    workingIntent: null,
    startedAt: null,
    canOpen: false,
    provider: leadProvider,
    name: leadTitle,
  };
  const teamTrack: TeamTrackProps | null = showTeamTrack
    ? {
        view: team.view,
        selected:
          teamSelected && !agentState.archivedAt && !isArchivingCurrentAgent && !historyUnavailable,
        compact: compactTeamTrack,
        connection: team.connection,
        lead: leadPresentation,
        workbenchOpen: teamWorkbenchOpen,
        onToggleWorkbench: handleToggleTeamWorkbench,
      }
    : null;
  const composerTeamTrack = compactFormFactor ? null : teamTrack;
  const invitedPermissionSources = useMemo(() => {
    if (!teamSupported || !teamSelected || !teamReady || agentState.archivedAt) return undefined;
    const waiting = team.view?.cycle?.workers.filter((worker) => worker.approvalStage === "human");
    return waiting?.length ? new Map(waiting.map((worker) => [worker.id, worker.name])) : undefined;
  }, [agentState.archivedAt, team.view, teamReady, teamSelected, teamSupported]);
  const workerApprovalStage = team.view?.cycle?.workers.find(
    (worker) => worker.id === agentId,
  )?.approvalStage;
  const hasNativeWorkerPermission = useSessionStore((state) => {
    if (!isTeamWorker) return false;
    const permissions = state.sessions[serverId]?.pendingPermissions;
    if (!permissions) return false;
    for (const permission of permissions.values()) if (permission.agentId === agentId) return true;
    return false;
  });
  const approvalStage = workerApprovalStage ?? (hasNativeWorkerPermission ? "human" : null);
  const { tabId, openTab, workspaceId: paneWorkspaceId } = usePaneContext();
  const canSplitTeamWorker = supportsDesktopPaneSplits() && !compactFormFactor;
  const openBtw = useCallback(
    (question = ""): boolean => {
      if (
        !openAgentBtwSplitTab({
          serverId,
          agentId,
          workspaceId,
          paneWorkspaceId,
          sourceTabId: tabId,
          compactFormFactor: !canSplitTeamWorker,
        })
      ) {
        return false;
      }
      return dispatchAgentBtwCommand({
        serverId,
        agentId,
        question,
        connected: isHostConnected,
      });
    },
    [agentId, canSplitTeamWorker, isHostConnected, paneWorkspaceId, serverId, tabId, workspaceId],
  );
  const handleBackToTeamLead = useCallback(() => {
    if (!teamWorkerLeadId) return;
    navigateToAgent({
      serverId,
      agentId: teamWorkerLeadId,
      // Workers and their Lead share ownership, including when the Lead metadata is cold.
      workspaceId: agentState.workspaceId,
      tabHost: { serverId, workspaceId: paneWorkspaceId },
    });
  }, [agentState.workspaceId, paneWorkspaceId, serverId, teamWorkerLeadId]);
  const handleOpenTeamWorker = useCallback(
    (workerId: string) => {
      if (compactFormFactor) {
        handleCloseTeamWorkbench();
        navigateToAgent({
          serverId,
          agentId: workerId,
          workspaceId: agentState.workspaceId,
          tabHost: { serverId, workspaceId: paneWorkspaceId },
        });
        return;
      }
      const session = useSessionStore.getState().sessions[serverId];
      const targetAgent = session?.agents.get(workerId) ?? session?.agentDetails.get(workerId);
      const paneWorkspaceKey = resolveProjectLayoutKey({ serverId, workspaceId: paneWorkspaceId });
      if (!targetAgent?.workspaceId) {
        navigateToAgent({ serverId, agentId: workerId });
        return;
      }
      if (
        canSplitTeamWorker &&
        paneWorkspaceKey &&
        resolveProjectLayoutKey({ serverId, workspaceId: targetAgent.workspaceId }) ===
          paneWorkspaceKey
      ) {
        openTab({ kind: "agent", agentId: workerId, workspaceId: targetAgent.workspaceId });
        return;
      }
      navigateToAgent({
        serverId,
        agentId: workerId,
        tabHost: { serverId, workspaceId: paneWorkspaceId },
      });
    },
    [
      agentState.workspaceId,
      canSplitTeamWorker,
      compactFormFactor,
      handleCloseTeamWorkbench,
      openTab,
      paneWorkspaceId,
      serverId,
    ],
  );
  const handleOpenTeamWorkerSplit = useCallback(
    (workerId: string) => {
      const session = useSessionStore.getState().sessions[serverId];
      const targetAgent = session?.agents.get(workerId) ?? session?.agentDetails.get(workerId);
      const targetWorkspaceId = targetAgent?.workspaceId ?? workspaceId;
      const workspaceKey = resolveProjectLayoutKey({ serverId, workspaceId: paneWorkspaceId });
      const layoutStore = useWorkspaceLayoutStore.getState();
      const layout = workspaceKey ? layoutStore.layoutByWorkspace[workspaceKey] : null;
      const pane = layout ? findPaneContainingTab(layout.root, tabId) : null;
      if (
        !canSplitTeamWorker ||
        !workspaceKey ||
        !pane ||
        resolveProjectLayoutKey({ serverId, workspaceId: targetWorkspaceId }) !== workspaceKey
      ) {
        handleOpenTeamWorker(workerId);
        return;
      }
      const workerTabId = layoutStore.openTab({
        workspaceKey,
        target: { kind: "agent", agentId: workerId, workspaceId: targetWorkspaceId },
        intent: "background",
        placement: { mode: "pane", paneId: pane.id },
      });
      if (!workerTabId) {
        handleOpenTeamWorker(workerId);
        return;
      }
      const didSplit = layoutStore.splitPane(workspaceKey, {
        tabId: workerTabId,
        targetPaneId: pane.id,
        position: "right",
      });
      if (!didSplit) {
        layoutStore.openTab({
          workspaceKey,
          target: { kind: "agent", agentId: workerId, workspaceId: targetWorkspaceId },
          intent: "reveal",
          placement: { mode: "pane", paneId: pane.id },
        });
      }
    },
    [canSplitTeamWorker, handleOpenTeamWorker, paneWorkspaceId, serverId, tabId, workspaceId],
  );
  const { config: daemonConfig } = useDaemonConfig(serverId);
  const quickAskModel = daemonConfig?.quickAsk?.providers?.[0];
  const goalModeEnabled =
    agentState.features?.some(
      (feature) =>
        feature.type === "select" && feature.id === "workflow_mode" && feature.value === "goal",
    ) === true;
  const goal = useStoreWithEqualityFn(
    useSessionStore,
    (state) => {
      const session = state.sessions[serverId];
      return findLatestGoalSnapshot(
        session?.agentStreamTail.get(agentId) ?? EMPTY_STREAM_ITEMS,
        session?.agentStreamHead.get(agentId) ?? EMPTY_STREAM_ITEMS,
      );
    },
    shallow,
  );
  const saveGoalObjective = useCallback(
    async (objective: string) => {
      if (!client) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      try {
        await client.setAgentGoalObjective(agentId, objective);
      } catch (error) {
        toastApi.error(error instanceof Error ? error.message : t("common.errors.unableToSave"));
        throw error;
      }
    },
    [agentId, client, t, toastApi],
  );
  const controlGoal = useCallback(
    async (action: "start" | "pause" | "delete") => {
      if (!client) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      try {
        await client.controlAgentGoal(agentId, action);
      } catch (error) {
        toastApi.error(error instanceof Error ? error.message : t("common.errors.unableToSave"));
        throw error;
      }
    },
    [agentId, client, t, toastApi],
  );
  const subagentRows = useSubagentsForParent({
    serverId,
    parentAgentId: agentId,
    enabled: !isTeamWorker && hasAppliedAuthoritativeHistory && !historyUnavailable,
  });
  const tasks = useSessionStore((state): TodoEntry[] | undefined =>
    state.sessions[serverId]?.agentTasks.get(agentId),
  );
  const { content: taskPanelContent, spacer: taskPanelSpacer } = useAgentTaskPanel(
    tasks,
    !isTeamWorker && !isPaneTooNarrowForTaskPanel,
  );
  const archiveFinishedSubagents = useArchiveFinishedSubagents({
    serverId,
    parentAgentId: agentId,
    rows: subagentRows,
  });
  const hasActiveComposer =
    !isTeamWorker && !agentState.archivedAt && !isArchivingCurrentAgent && !historyUnavailable;
  const { isWorkspaceFocused } = usePaneFocus();
  const backgroundProcesses = useBackgroundProcesses(
    serverId,
    agentId,
    shouldPollBackgroundProcesses(hasActiveComposer, isWorkspaceFocused),
  );
  const hasVisibleBackgroundProcesses = hasVisibleBackgroundProcessState(backgroundProcesses);
  const hasVisibleAgentTracks = hasAgentTracks({
    subagentRows,
    archiveFinishedStatus: archiveFinishedSubagents.status,
    hasTeamTrack: composerTeamTrack !== null,
  });
  const rawAgentInputDraft = useAgentInputDraft({
    draftKey: buildDraftStoreKey({
      serverId,
      agentId,
    }),
  });
  // Stabilize the agentInputDraft object identity so that memo(AgentComposerSection) can bail out
  // when only toast state changes (which does not affect any draft field).
  const {
    text,
    getSnapshot: getInputDraftSnapshot,
    editText,
    replaceText,
    textReplacementKey,
    attachments,
    setAttachments,
    restoreIfEmpty,
    clear,
    isHydrated,
    attachmentFocusRequestId,
    composerState,
  } = rawAgentInputDraft;
  const agentInputDraft = useMemo(
    (): AgentInputDraft => ({
      text,
      getSnapshot: getInputDraftSnapshot,
      editText,
      replaceText,
      textReplacementKey,
      attachments,
      setAttachments,
      restoreIfEmpty,
      clear,
      isHydrated,
      attachmentFocusRequestId,
      composerState,
    }),
    [
      text,
      getInputDraftSnapshot,
      editText,
      replaceText,
      textReplacementKey,
      attachments,
      setAttachments,
      restoreIfEmpty,
      clear,
      isHydrated,
      attachmentFocusRequestId,
      composerState,
    ],
  );
  const composerSection = historyUnavailable ? (
    <View style={styles.historyUnavailableContainer}>
      <Alert
        variant="warning"
        title={t("agentPanel.states.historyUnavailableTitle")}
        description={
          historyUnavailable.reason === "missing"
            ? t("agentPanel.states.historyUnavailableMissing")
            : t("agentPanel.states.historyUnavailableMalformed")
        }
        testID="agent-history-unavailable"
      >
        <Button
          size="sm"
          variant="secondary"
          onPress={retryUnavailableHistory}
          disabled={isRetryingUnavailableHistory}
          testID="agent-history-unavailable-retry"
        >
          {isRetryingUnavailableHistory
            ? t("agentPanel.states.timelineSyncRetrying")
            : t("common.actions.retry")}
        </Button>
      </Alert>
    </View>
  ) : isTeamWorker ? null : (
    <RenderProfile id={`AgentComposerSection:${agentId}`}>
      <AgentComposerSection
        agentId={agentId}
        serverId={serverId}
        isPaneFocused={isPaneFocused}
        isArchivingCurrentAgent={isArchivingCurrentAgent}
        archivedAt={agentState.archivedAt}
        cwd={cwd}
        isSubmitLoading={false}
        agentInputDraft={agentInputDraft}
        onAttentionInputFocus={onAttentionInputFocus}
        onAttentionPromptSend={onAttentionPromptSend}
        onComposerHeightChange={handleComposerHeightChange}
        onMessageSent={handleMessageSent}
        onSendStatusChange={setSendStatus}
        teamSetup={teamSetup}
        teamSendBlocked={teamSendBlocked}
        onBtwCommand={btwSupported ? openBtw : undefined}
      />
    </RenderProfile>
  );
  const streamContent = (
    <ReanimatedAnimated.View style={animatedContentStyle}>
      <RenderProfile id={`AgentStreamSection:${agentId}`}>
        <AgentStreamSection
          streamViewRef={streamViewRef}
          serverId={serverId}
          workspaceId={workspaceId}
          agentId={agentId}
          agent={effectiveAgent}
          routeBottomAnchorRequest={routeBottomAnchorRequest}
          hasAppliedAuthoritativeHistory={hasAppliedAuthoritativeHistory}
          hasActiveComposer={hasActiveComposer}
          sendStatus={hasActiveComposer ? sendStatus : null}
          readOnly={Boolean(historyUnavailable) || isTeamWorker}
          suppressOwnPermissions={isTeamWorker}
          invitedPermissionSources={invitedPermissionSources}
          emptyText={
            historyUnavailable ? t("agentPanel.states.historyUnavailableEmpty") : undefined
          }
          hasVisibleAgentTracks={hasVisibleAgentTracks}
          hasTeamTrack={composerTeamTrack !== null}
          hasVisibleBackgroundProcesses={hasVisibleBackgroundProcesses}
          toast={toastApi}
          onOpenWorkspaceFile={onOpenWorkspaceFile}
        />
      </RenderProfile>
      {hasActiveComposer || composerTeamTrack ? (
        <AgentTracks
          serverId={serverId}
          workspaceId={workspaceId}
          agentId={agentId}
          backgroundProcesses={backgroundProcesses}
          cwd={cwd}
          subagentRows={subagentRows}
          archiveFinishedStatus={archiveFinishedSubagents.status}
          onArchiveFinished={archiveFinishedSubagents.archiveFinished}
          teamTrack={composerTeamTrack}
          teamOnly={!hasActiveComposer}
        />
      ) : null}
    </ReanimatedAnimated.View>
  );
  const handleQuoteSelection = useCallback(
    (quotedText: string) => {
      agentInputDraft.setAttachments([
        ...agentInputDraft.attachments,
        {
          kind: "quoted_content",
          id: generateAttachmentId(),
          text: quotedText,
        },
      ]);
    },
    [agentInputDraft],
  );
  const handleAskSelection = useCallback(
    (selectedText: string) => {
      const source = resolveChatAgentFromSession(useSessionStore.getState(), serverId, agentId);
      const workspaceKey = resolveProjectLayoutKey({ serverId, workspaceId });
      const layoutStore = useWorkspaceLayoutStore.getState();
      const layout = workspaceKey ? layoutStore.layoutByWorkspace[workspaceKey] : null;
      const pane = layout ? findPaneContainingTab(layout.root, tabId) : null;
      if (!source || !workspaceKey || !pane) {
        toastApi.error(t("quickAsk.failed"));
        return;
      }

      const initialSetup = buildDraftAgentSetup(source);
      const sameProvider = !quickAskModel || quickAskModel.provider === initialSetup.provider;
      const draftId = generateDraftId();
      const draftTabId = layoutStore.openTab({
        workspaceKey,
        target: {
          kind: "draft",
          draftId,
          workspaceId,
          setup: {
            ...initialSetup,
            provider: quickAskModel?.provider ?? initialSetup.provider,
            model: quickAskModel ? (quickAskModel.model ?? null) : initialSetup.model,
            modeId: sameProvider ? initialSetup.modeId : null,
            thinkingOptionId:
              sameProvider && (!quickAskModel || quickAskModel.model === initialSetup.model)
                ? initialSetup.thinkingOptionId
                : null,
            workflowMode: "chat",
            callerAgentId: source.id,
            featureValues: sameProvider
              ? sanitizePersistentAgentFeatureValues(initialSetup.featureValues)
              : {},
          },
        },
        intent: "background",
        placement: { mode: "pane", paneId: pane.id },
      });
      if (!draftTabId) {
        toastApi.error(t("quickAsk.failed"));
        return;
      }
      if (
        !layoutStore.splitPane(workspaceKey, {
          tabId: draftTabId,
          targetPaneId: pane.id,
          position: "right",
        })
      ) {
        layoutStore.closeTab(workspaceKey, draftTabId);
        toastApi.error(t("quickAsk.failed"));
        return;
      }
      useDraftStore.getState().saveDraftInput({
        draftKey: buildDraftStoreKey({ serverId, agentId: draftTabId, draftId }),
        draft: {
          text: "",
          attachments: [{ kind: "quoted_content", id: generateAttachmentId(), text: selectedText }],
        },
      });
    },
    [agentId, quickAskModel, serverId, t, tabId, toastApi, workspaceId],
  );
  const streamContainer = (
    <View
      style={styles.contentContainer}
      testID={isTeamWorker ? "team-worker-transcript" : undefined}
    >
      {streamContent}
    </View>
  );
  const contentContainer = hasActiveComposer ? (
    <QuotedSelectionContextMenu onQuote={handleQuoteSelection} onAsk={handleAskSelection}>
      {streamContainer}
    </QuotedSelectionContextMenu>
  ) : (
    streamContainer
  );

  return (
    <RewindComposerRestoreProvider restoreDraftIfEmpty={agentInputDraft.restoreIfEmpty}>
      <View style={styles.root} onLayout={onPaneLayout}>
        <View style={styles.container}>
          {compactFormFactor && (teamTrack || teamWorkerLeadId) ? (
            <View style={styles.teamNavigationRail}>
              {teamTrack ? (
                <TeamTrack {...teamTrack} presentation="overview" />
              ) : (
                <Button
                  variant="secondary"
                  leftIcon={ArrowLeft}
                  onPress={handleBackToTeamLead}
                  testID="team-worker-back-to-lead"
                >
                  {t("teamTrack.backToLead")}
                </Button>
              )}
            </View>
          ) : null}
          <View style={styles.conversationBody}>
            {contentContainer}
            {taskPanelContent}
          </View>

          {showHistorySyncError ? (
            <View style={styles.timelineSyncCalloutRail}>
              <View style={styles.timelineSyncCalloutContent}>
                <View style={styles.timelineSyncCallout} testID="agent-timeline-sync-error">
                  <Text style={styles.timelineSyncCalloutText}>
                    {t("agentPanel.states.timelineSyncFailed")}
                  </Text>
                  <Button
                    size="sm"
                    variant="secondary"
                    onPress={retryTimelineSync}
                    disabled={isRetryingHistorySync}
                    testID="agent-timeline-sync-retry"
                  >
                    {isRetryingHistorySync
                      ? t("agentPanel.states.timelineSyncRetrying")
                      : t("common.actions.retry")}
                  </Button>
                </View>
              </View>
            </View>
          ) : null}

          <View style={styles.composerRail}>
            <View style={styles.composerStack}>
              {goalModeEnabled && !historyUnavailable && !isTeamWorker ? (
                <GoalBar
                  goal={goal}
                  disabled={!client}
                  onSave={saveGoalObjective}
                  onAction={controlGoal}
                />
              ) : null}
              {isTeamWorker && approvalStage ? (
                <View
                  style={styles.historyUnavailableContainer}
                  testID="team-worker-approval-status"
                >
                  <Alert variant="warning" title={t(`teamTrack.approval.${approvalStage}`)} />
                </View>
              ) : null}
              {hasActiveComposer ? (
                composerSection
              ) : (
                <FileDropZone disabled>{composerSection}</FileDropZone>
              )}
            </View>
            {taskPanelSpacer}
          </View>

          {showHistorySyncOverlay ? (
            <View style={styles.historySyncOverlay} testID="agent-history-overlay">
              <AgentInitializationLoading serverId={serverId} agentId={agentId} />
            </View>
          ) : null}

          <ToastViewport toast={toast} onDismiss={dismiss} placement="panel" />
        </View>
        {showTeamTrack ? (
          <TeamWorkbench
            mode="live"
            open={teamWorkbenchOpen}
            presentation={canShowDockedTeamColumn ? "column" : "sheet"}
            containerWidth={paneWidth || TEAM_WORKBENCH_MIN_PANE_WIDTH}
            activeTab={teamWorkbenchTab}
            onTabChange={setTeamWorkbenchTab}
            onClose={handleCloseTeamWorkbench}
            setupSource={teamSetup}
            providers={teamModelSelectorProviders}
            leadRunning={effectiveAgent.status === "running"}
            onOpenModels={refetchProviderSnapshot}
            serverId={serverId}
            client={client}
            view={team.view}
            selected={
              teamSelected &&
              !agentState.archivedAt &&
              !isArchivingCurrentAgent &&
              !historyUnavailable
            }
            runtimeAvailable={teamSupported}
            archived={Boolean(agentState.archivedAt)}
            collaborationSupported={teamCollaborationSupported}
            connection={team.connection}
            error={team.error}
            lead={leadPresentation}
            liveWorkers={liveWorkers}
            onOpenWorker={handleOpenTeamWorker}
            onOpenWorkerSplit={canSplitTeamWorker ? handleOpenTeamWorkerSplit : undefined}
            onControl={team.onControl}
            onCancelWorker={team.onCancelWorker}
            onReadCycle={team.onReadCycle}
            onReadActivity={team.onReadActivity}
            onSendMessage={team.onSendMessage}
            onSetNote={team.onSetNote}
            onDeleteNote={team.onDeleteNote}
            onLoadTranscripts={loadWorkerTranscripts}
            onRetry={team.onRetry}
          />
        ) : null}

        {isArchivingCurrentAgent ? (
          <View style={styles.archivingOverlay} testID="agent-archiving-overlay">
            <ThemedLoadingSpinner size="large" uniProps={foregroundColorMapping} />
            <Text style={styles.archivingTitle}>{t("agentPanel.states.archivingTitle")}</Text>
            <Text style={styles.archivingSubtitle}>{t("agentPanel.states.archivingSubtitle")}</Text>
          </View>
        ) : null}
      </View>
    </RewindComposerRestoreProvider>
  );
});

const AgentStreamSection = memo(function AgentStreamSection({
  streamViewRef,
  serverId,
  workspaceId,
  agentId,
  agent,
  routeBottomAnchorRequest,
  hasAppliedAuthoritativeHistory,
  hasActiveComposer,
  sendStatus,
  hasVisibleAgentTracks,
  hasTeamTrack,
  hasVisibleBackgroundProcesses,
  toast,
  onOpenWorkspaceFile,
  readOnly,
  emptyText,
  suppressOwnPermissions,
  invitedPermissionSources,
}: {
  streamViewRef: React.RefObject<AgentStreamViewHandle | null>;
  serverId: string;
  workspaceId: string;
  agentId?: string;
  agent: AgentScreenAgent;
  routeBottomAnchorRequest: RouteBottomAnchorRequest;
  hasAppliedAuthoritativeHistory: boolean;
  hasActiveComposer: boolean;
  sendStatus: ComposerSendStatus | null;
  hasVisibleAgentTracks: boolean;
  hasTeamTrack: boolean;
  hasVisibleBackgroundProcesses: boolean;
  toast: ReturnType<typeof useToastHost>["api"];
  readOnly: boolean;
  emptyText?: string;
  suppressOwnPermissions: boolean;
  invitedPermissionSources?: ReadonlyMap<string, string>;
  onOpenWorkspaceFile?: (request: WorkspaceFileOpenRequest) => void;
}) {
  const isCompactFormFactor = useIsCompactFormFactor();
  const isTimelineVisible = useRetainedPanelActive();
  useEffect(() => {
    if (!agentId || !isTimelineVisible) return;
    return retainAgentTimelineVisibility(serverId, agentId);
  }, [serverId, agentId, isTimelineVisible]);
  const hasWorkspaceDiffStat = useWorkspaceHasDiffStat(serverId, workspaceId);
  const hasWorkspaceBranch = useWorkspaceHasBranch(serverId, workspaceId);
  const hasVisibleComposerTracks =
    hasTeamTrack ||
    (hasActiveComposer &&
      (hasVisibleAgentTracks ||
        hasVisibleBackgroundProcesses ||
        hasWorkspaceDiffStat ||
        hasWorkspaceBranch));
  const bottomOverlayTailClearance = hasVisibleComposerTracks
    ? resolveComposerTrackTailClearance(isCompactFormFactor)
    : 0;
  const bottomOverlayControlClearance = hasVisibleComposerTracks
    ? resolveComposerTrackControlClearance(isCompactFormFactor)
    : 0;
  const streamItemsRaw = useSessionStore((state) =>
    agentId ? state.sessions[serverId]?.agentStreamTail?.get(agentId) : undefined,
  );
  const pendingMessageSubmissions = useSessionStore(
    useShallow((state) =>
      agentId
        ? getActiveMessageSubmissions(state.sessions[serverId]?.messageSubmissions.get(agentId))
        : EMPTY_MESSAGE_SUBMISSIONS,
    ),
  );
  const turnPresentation = useSessionStore(
    useShallow((state) =>
      agentId
        ? selectAgentTurnPresentation(state.sessions[serverId], agentId)
        : { isActive: false, isCancelling: false, startedAt: null, turnId: null },
    ),
  );
  const streamItems = streamItemsRaw ?? EMPTY_STREAM_ITEMS;
  const pendingPermissionList = useStoreWithEqualityFn(
    useSessionStore,
    (state) => {
      if (!agentId) {
        return EMPTY_PENDING_PERMISSION_LIST;
      }
      const allPendingPermissions = state.sessions[serverId]?.pendingPermissions;
      if (!allPendingPermissions) {
        return EMPTY_PENDING_PERMISSION_LIST;
      }
      const filtered: PendingPermission[] = [];
      for (const permission of allPendingPermissions.values()) {
        if (
          (!suppressOwnPermissions && permission.agentId === agentId) ||
          invitedPermissionSources?.has(permission.agentId)
        ) {
          filtered.push(permission);
        }
      }
      return filtered.length > 0 ? filtered : EMPTY_PENDING_PERMISSION_LIST;
    },
    shallow,
  );
  const pendingPermissions = useMemo(() => {
    if (pendingPermissionList.length === 0) {
      return EMPTY_PENDING_PERMISSIONS;
    }
    return new Map(pendingPermissionList.map((permission) => [permission.key, permission]));
  }, [pendingPermissionList]);

  return (
    <AgentStreamView
      ref={streamViewRef}
      agentId={agent.id}
      serverId={serverId}
      context={agent}
      streamItems={streamItems}
      pendingPermissions={pendingPermissions}
      invitedPermissionSources={invitedPermissionSources}
      routeBottomAnchorRequest={routeBottomAnchorRequest}
      isAuthoritativeHistoryReady={hasAppliedAuthoritativeHistory || emptyText !== undefined}
      readOnly={readOnly}
      emptyText={emptyText}
      bottomOverlayTailClearance={bottomOverlayTailClearance}
      bottomOverlayControlClearance={bottomOverlayControlClearance}
      toast={toast}
      pendingMessageSubmissions={pendingMessageSubmissions}
      sendStatus={sendStatus}
      turnPresentation={turnPresentation}
      onOpenWorkspaceFile={onOpenWorkspaceFile}
    />
  );
});

const AgentComposerSection = memo(function AgentComposerSection({
  agentId,
  serverId,
  isPaneFocused,
  isArchivingCurrentAgent,
  archivedAt,
  cwd,
  isSubmitLoading,
  agentInputDraft,
  onAttentionInputFocus,
  onAttentionPromptSend,
  onComposerHeightChange,
  onMessageSent,
  onSendStatusChange,
  teamSetup,
  teamSendBlocked,
  onBtwCommand,
}: {
  agentId?: string;
  serverId: string;
  isPaneFocused: boolean;
  isArchivingCurrentAgent: boolean;
  archivedAt: Date | null;
  cwd: string;
  isSubmitLoading: boolean;
  agentInputDraft: AgentInputDraft;
  onAttentionInputFocus: () => void;
  onAttentionPromptSend: () => void;
  onComposerHeightChange: (height: number) => void;
  onMessageSent: () => void;
  onSendStatusChange: (status: ComposerSendStatus | null) => void;
  teamSetup?: LiveTeamSetup;
  teamSendBlocked: boolean;
  onBtwCommand?: (question?: string) => boolean;
}) {
  const openBtwHistory = useCallback(() => {
    onBtwCommand?.();
  }, [onBtwCommand]);
  if (!agentId) {
    return null;
  }
  if (archivedAt) {
    return (
      <ArchivedAgentCallout
        serverId={serverId}
        agentId={agentId}
        onOpenBtw={onBtwCommand ? openBtwHistory : undefined}
      />
    );
  }
  if (isArchivingCurrentAgent) {
    return null;
  }

  return (
    <ActiveAgentComposer
      agentId={agentId}
      serverId={serverId}
      isPaneFocused={isPaneFocused}
      cwd={cwd}
      isSubmitLoading={isSubmitLoading}
      agentInputDraft={agentInputDraft}
      onAttentionInputFocus={onAttentionInputFocus}
      onAttentionPromptSend={onAttentionPromptSend}
      onComposerHeightChange={onComposerHeightChange}
      onMessageSent={onMessageSent}
      onSendStatusChange={onSendStatusChange}
      teamSetup={teamSetup}
      teamSendBlocked={teamSendBlocked}
      onBtwCommand={onBtwCommand}
    />
  );
});

function ActiveAgentComposer({
  agentId,
  serverId,
  isPaneFocused,
  cwd,
  isSubmitLoading,
  agentInputDraft,
  onAttentionInputFocus,
  onAttentionPromptSend,
  onComposerHeightChange,
  onMessageSent,
  onSendStatusChange,
  teamSetup,
  teamSendBlocked,
  onBtwCommand,
}: {
  agentId: string;
  serverId: string;
  isPaneFocused: boolean;
  cwd: string;
  isSubmitLoading: boolean;
  agentInputDraft: AgentInputDraft;
  onAttentionInputFocus: () => void;
  onAttentionPromptSend: () => void;
  onComposerHeightChange: (height: number) => void;
  onMessageSent: () => void;
  onSendStatusChange: (status: ComposerSendStatus | null) => void;
  teamSetup?: LiveTeamSetup;
  teamSendBlocked: boolean;
  onBtwCommand?: (question: string) => boolean;
}) {
  const insets = useSafeAreaInsets();
  const isCompactFormFactor = useIsCompactFormFactor();
  const { onLayout: onInputAreaLayout, isBelow: isCompactComposerLayout } = useContainerWidthBelow(
    COMPACT_FORM_FACTOR_WIDTH,
    { initialIsBelow: isCompactFormFactor },
  );
  const paneContext = usePaneContext();
  const { workspaceId, tabId, retargetCurrentTab, openTab } = paneContext;
  const { archiveAgent } = useArchiveAgent();
  const closeWorkspaceTab = useWorkspaceLayoutStore((state) => state.closeTab);
  const hideWorkspaceAgent = useWorkspaceLayoutStore((state) => state.hideAgent);
  const unpinWorkspaceAgent = useWorkspaceLayoutStore((state) => state.unpinAgent);
  const handleOpenPromptAnalysis = useCallback(
    () => openTab({ kind: "prompt_analysis", agentId, workspaceId }),
    [agentId, openTab, workspaceId],
  );
  const workspaceAttachmentScopeKey = useWorkspaceAttachmentScopeKey({
    serverId,
    cwd,
    workspaceId,
  });
  const attachmentScopeKeys = useMemo(
    () => [workspaceAttachmentScopeKey],
    [workspaceAttachmentScopeKey],
  );
  const handleOpenWorkspaceAttachment = useCallback(
    (attachment: WorkspaceComposerAttachment) => {
      if (attachment.kind !== "review") {
        return;
      }
      openSidePanelView({
        isCompact: isCompactFormFactor,
        workspaceKey: resolveProjectLayoutKey({ serverId, workspaceId }),
        checkout: { serverId, workspaceId, cwd: attachment.attachment.cwd, isGit: true },
        view: "changes",
      });
    },
    [isCompactFormFactor, serverId, workspaceId],
  );

  const handleClientSlashCommand = useCallback(
    async (command: ClientSlashCommand) => {
      const agent = resolveChatAgentFromSession(useSessionStore.getState(), serverId, agentId);
      if (!agent) {
        throw new Error("Agent not found");
      }

      const workspaceKey = resolveProjectLayoutKey({ serverId, workspaceId });
      if (workspaceKey) {
        unpinWorkspaceAgent(workspaceKey, agentId);
        hideWorkspaceAgent(workspaceKey, agentId);
      }

      if (command.kind === "replace-agent-with-draft") {
        retargetCurrentTab({
          kind: "draft",
          draftId: generateDraftId(),
          workspaceId,
          setup: buildDraftAgentSetup(agent),
        });
      } else if (workspaceKey) {
        closeWorkspaceTab(workspaceKey, tabId);
      }

      await archiveAgent({ serverId, agentId });
    },
    [
      agentId,
      archiveAgent,
      closeWorkspaceTab,
      hideWorkspaceAgent,
      retargetCurrentTab,
      serverId,
      tabId,
      unpinWorkspaceAgent,
      workspaceId,
    ],
  );

  const { style: composerKeyboardStyle } = useKeyboardShiftStyle({
    mode: "translate",
  });

  const inputAreaStyle = useMemo(
    () => [
      animatedStaticStyles.inputAreaWrapper,
      { paddingBottom: insets.bottom },
      composerKeyboardStyle,
    ],
    [insets.bottom, composerKeyboardStyle],
  );

  return (
    <ReanimatedAnimated.View style={inputAreaStyle} onLayout={onInputAreaLayout}>
      <Composer
        agentId={agentId}
        serverId={serverId}
        workspaceId={workspaceId}
        externalKeyboardShift
        isPaneFocused={isPaneFocused}
        value={agentInputDraft.text}
        onChangeText={agentInputDraft.editText}
        textReplacementKey={agentInputDraft.textReplacementKey}
        attachments={agentInputDraft.attachments}
        attachmentScopeKeys={attachmentScopeKeys}
        onOpenWorkspaceAttachment={handleOpenWorkspaceAttachment}
        onChangeAttachments={agentInputDraft.setAttachments}
        cwd={cwd}
        clearDraft={agentInputDraft.clear}
        autoFocus
        autoFocusKey={String(agentInputDraft.attachmentFocusRequestId)}
        isSubmitLoading={isSubmitLoading}
        onAttentionInputFocus={onAttentionInputFocus}
        onAttentionPromptSend={onAttentionPromptSend}
        onComposerHeightChange={onComposerHeightChange}
        onOpenPromptAnalysis={handleOpenPromptAnalysis}
        onMessageSent={onMessageSent}
        onSendStatusChange={onSendStatusChange}
        onClientSlashCommand={handleClientSlashCommand}
        onBtwCommand={onBtwCommand}
        teamSetup={teamSetup}
        teamSendBlocked={teamSendBlocked}
        isCompactLayout={isCompactComposerLayout}
      />
    </ReanimatedAnimated.View>
  );
}

function AgentSessionUnavailableState({
  serverLabel,
  connectionStatus,
  lastError,
  isUnknownDaemon = false,
  t,
}: {
  serverLabel: string;
  connectionStatus: HostRuntimeConnectionStatus;
  lastError: string | null;
  isUnknownDaemon?: boolean;
  t: TFunction;
}) {
  if (isUnknownDaemon) {
    return (
      <View style={styles.container}>
        <View style={styles.centerState}>
          <Text style={styles.errorText}>
            {t("agentPanel.unavailable.unknownHost", { serverLabel })}
          </Text>
          <Text style={styles.statusText}>{t("agentPanel.unavailable.addHost")}</Text>
        </View>
      </View>
    );
  }

  const isConnecting = connectionStatus === "connecting";
  const isPreparingSession = connectionStatus === "online";

  return (
    <View style={styles.container}>
      <View style={styles.centerState}>
        {isConnecting || isPreparingSession ? (
          <>
            <ThemedLoadingSpinner size="large" uniProps={foregroundMutedColorMapping} />
            <Text style={styles.loadingText}>
              {isPreparingSession
                ? t("agentPanel.unavailable.preparingSession", { serverLabel })
                : t("agentPanel.unavailable.connecting", { serverLabel })}
            </Text>
            <Text style={styles.statusText}>
              {isPreparingSession
                ? t("agentPanel.unavailable.showSoon")
                : t("agentPanel.unavailable.showWhenOnline")}
            </Text>
          </>
        ) : (
          <>
            <Text style={styles.offlineTitle}>
              {t("agentPanel.unavailable.reconnectingTo", { serverLabel })}
            </Text>
            <Text style={styles.offlineDescription}>
              {t("agentPanel.unavailable.showAgainWhenReachable")}
            </Text>
            {lastError ? <Text style={styles.offlineDetails}>{lastError}</Text> : null}
          </>
        )}
      </View>
    </View>
  );
}

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);

const foregroundMutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});
const foregroundColorMapping = (theme: Theme) => ({
  color: theme.colors.foreground,
});

const animatedStaticStyles = RNStyleSheet.create({
  content: {
    flex: 1,
  },
  inputAreaWrapper: {
    flex: 1,
    minWidth: 0,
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
  teamNavigationRail: {
    alignItems: "flex-start",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
  },
  conversationBody: {
    flex: 1,
    flexDirection: "row",
    overflow: "hidden",
    position: "relative",
  },
  contentContainer: {
    flex: 1,
    overflow: "hidden",
    ...(isWeb ? { userSelect: "none" as const } : {}),
  },
  composerRail: {
    width: "100%",
    flexDirection: "row",
  },
  composerStack: {
    flex: 1,
    minWidth: 0,
  },
  timelineSyncCalloutRail: {
    width: "100%",
    alignItems: "center",
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[2],
  },
  timelineSyncCalloutContent: {
    width: "100%",
    maxWidth: MAX_CONTENT_WIDTH,
  },
  historyUnavailableContainer: {
    width: "100%",
    maxWidth: MAX_CONTENT_WIDTH,
    alignSelf: "center",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
  },
  timelineSyncCallout: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[3],
    backgroundColor: theme.colors.surface1,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.statusDanger,
    borderRadius: theme.borderRadius["2xl"],
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[4],
  },
  timelineSyncCalloutText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  historySyncOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: theme.colors.surface0,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 40,
  },
  archivingOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(8, 10, 14, 0.86)",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: theme.spacing[8],
    gap: theme.spacing[3],
    zIndex: 50,
  },
  archivingTitle: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
    textAlign: "center",
  },
  archivingSubtitle: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
    textAlign: "center",
  },
  loadingText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
  },
  reconnectingStatusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: theme.colors.palette.amber[500],
  },
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: theme.spacing[6],
    gap: theme.spacing[3],
  },
  errorContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  errorText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
    textAlign: "center",
  },
  errorAction: {
    marginTop: theme.spacing[4],
  },
  statusText: {
    marginTop: theme.spacing[2],
    textAlign: "center",
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
  },
  offlineTitle: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
    textAlign: "center",
  },
  offlineDescription: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
    textAlign: "center",
  },
  offlineDetails: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    textAlign: "center",
  },
}));
