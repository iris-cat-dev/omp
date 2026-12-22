import { useRef, ReactNode, useCallback, useEffect } from "react";
import { AppState } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { getCurrentInterfaceLocale, i18n } from "@/i18n/i18next";
import { useClientActivity } from "@/hooks/use-client-activity";
import { useAppVisible } from "@/hooks/use-app-visible";
import { startPushNotifications } from "@/push-notifications";
import { assertLocalModelBridgeReady } from "@/runtime/local-model-bridge-runtime";
import {
  createSetAgentInitializing,
  refreshAgentInitializationTimeout,
} from "@/hooks/use-agent-initialization";
import type { StreamItem } from "@/types/stream";
import {
  createSessionAgentStreamReducerQueue,
  deriveAgentStreamTurnLiveness,
  commitTimelineResponseResult,
  processTimelineResponse,
  type AgentStreamReducerSideEffect,
  type ProcessTimelineResponseOutput,
  type TimelineReducerSideEffect,
} from "@/timeline/session-stream-reducers";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import {
  isTimelineResumeSnapshotAuthoritative,
  planTimelineTailFetch,
} from "@/timeline/timeline-sync-plan";
import {
  createViewedTimelineSync,
  type TimelineDeliveryMode,
  type ViewedTimelineSync,
} from "@/timeline/viewed-timeline-sync";
import type {
  AgentAttachment,
  QuickActionListResult,
  SessionOutboundMessage,
} from "@omp-desktop/protocol/messages";
import { parseServerInfoStatusPayload } from "@omp-desktop/protocol/messages";
import {
  isActionFile,
  isTerminalRunState,
  type ActionFile,
} from "@omp-desktop/protocol/quick-actions";
import {
  buildAgentAttentionNotificationPayload,
  type AgentAttentionNotificationPayload,
  type NotificationPermissionRequest,
} from "@omp-desktop/protocol/agent-attention-notification";

import type {
  AgentAttentionRequiredNotification,
  DaemonClient,
} from "@omp-desktop/client/internal/daemon-client";
import type { AgentSessionConfig } from "@omp-desktop/protocol/agent-types";
import type { GitSetupOptions } from "@omp-desktop/protocol/messages";
import type { AgentPermissionResponse } from "@omp-desktop/protocol/agent-types";
import { getHostRuntimeStore, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import {
  selectAgentTimelineState,
  useSessionStore,
  type SessionState,
} from "@/stores/session-store";
import { useWorkspaceSetupStore } from "@/stores/workspace-setup-store";
import { getDesktopHost } from "@/desktop/host";
import { sendOsNotification } from "@/utils/os-notifications";
import { getIsAppActivelyVisible, getIsAppVisible } from "@/utils/app-visibility";
import {
  getInitKey,
  getInitDeferred,
  createInitDeferred,
  resolveInitDeferred,
  rejectInitDeferred,
} from "@/utils/agent-initialization";
import { encodeImages } from "@/utils/encode-images";
import { derivePendingPermissionKey } from "@/utils/agent-snapshots";
import { getSendingClientMessageIds } from "@/composer/submission/model";
import type { AttachmentMetadata } from "@/attachments/types";
import { patchWorkspaceScripts } from "@/contexts/session-workspace-scripts";
import { upsertQuickActionRunSummaryInQueryClient } from "@/quick-actions/quick-action-runs-cache";
import { quickActionsQueryKey } from "@/quick-actions/use-quick-actions";
import { getQuickActionNotificationText } from "@/quick-actions/status-labels";
import { isDefaultFallbackDiagnosis } from "@/quick-actions/model-resolution";
import { useToast } from "@/contexts/toast-context";
import { toErrorMessage } from "@/utils/error-messages";
import { showProviderNoticeToast } from "@/utils/provider-notice-toast";
import { applyCheckoutStatusUpdateFromEvent } from "@/git/checkout-status-cache";
import {
  applyProviderSubagentUpdate,
  bindProviderSubagentRecovery,
} from "@/subagents/provider-store";
import { revalidateSessionAfterResume } from "@/contexts/session-resume-revalidation";
import { refreshOmpAccountQuotaManagement } from "@/hooks/use-omp-account-quota";
import { observeSendStreamEvent } from "@/performance/send-timing";

type TimelineResponsePayload = Extract<
  SessionOutboundMessage,
  { type: "fetch_agent_timeline_response" }
>["payload"];

function consumeForcedTimelineTailReplacement(
  payload: TimelineResponsePayload,
  replacements: Set<string>,
): TimelineResponsePayload {
  if (payload.direction !== "tail") return payload;
  if (!replacements.delete(payload.agentId)) return payload;
  return { ...payload, reset: true };
}

// Re-export types from session-store and draft-store for backward compatibility
export type { DraftInput } from "@/stores/draft-store";
export type {
  Agent,
  ExplorerEntry,
  ExplorerFile,
  ExplorerEntryKind,
  ExplorerFileKind,
  ExplorerEncoding,
  AgentFileExplorerState,
} from "@/stores/session-store";

// COMPAT(selectiveAgentTimeline): added in v0.1.106, remove after 2027-01-12.
function getTimelineDeliveryMode(selectiveAgentTimeline?: boolean): TimelineDeliveryMode {
  return selectiveAgentTimeline ? "selective" : "legacy";
}

const findLatestAssistantMessageText = (items: StreamItem[] | undefined): string | null => {
  if (!items) return null;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind === "assistant_message") {
      return item.text;
    }
  }
  return null;
};

const getLatestPermissionRequest = (
  session: SessionState | undefined,
  agentId: string,
): NotificationPermissionRequest | null => {
  if (!session) {
    return null;
  }

  let latest: NotificationPermissionRequest | null = null;
  for (const pending of session.pendingPermissions.values()) {
    if (pending.agentId === agentId) {
      latest = pending.request;
    }
  }
  if (latest) {
    return latest;
  }

  const agentPending = session.agents.get(agentId)?.pendingPermissions;
  if (agentPending && agentPending.length > 0) {
    return agentPending[agentPending.length - 1] as NotificationPermissionRequest;
  }

  return null;
};

function resolveAgentAttentionNotification(
  { notification, reason, agentId }: AgentAttentionRequiredNotification,
  serverId: string,
  session: SessionState | undefined,
): AgentAttentionNotificationPayload | null {
  if (notification) {
    return notification.data.workspaceId ? notification : null;
  }
  const workspaceId = session?.agents.get(agentId)?.workspaceId;
  if (!workspaceId) {
    return null;
  }
  const assistantMessage =
    reason === "finished"
      ? (findLatestAssistantMessageText(session?.agentStreamHead.get(agentId)) ??
        findLatestAssistantMessageText(session?.agentStreamTail.get(agentId)))
      : null;
  return buildAgentAttentionNotificationPayload({
    reason,
    serverId,
    workspaceId,
    agentId,
    assistantMessage,
    permissionRequest: reason === "permission" ? getLatestPermissionRequest(session, agentId) : null,
  });
}

type WorkspaceSetupProgressPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace_setup_progress" }
>["payload"];

type SessionStoreActions = ReturnType<typeof useSessionStore.getState>;
type SetInitializingAgents = SessionStoreActions["setInitializingAgents"];

function clearAgentInitializingFlag(
  setInitializingAgents: SetInitializingAgents,
  serverId: string,
  agentId: string,
): void {
  setInitializingAgents(serverId, (prev) => {
    if (prev.get(agentId) !== true) {
      return prev;
    }
    const next = new Map(prev);
    next.set(agentId, false);
    return next;
  });
}

function handleTimelineError(input: {
  result: ProcessTimelineResponseOutput;
  agentId: string;
  initKey: string;
  serverId: string;
  setInitializingAgents: SetInitializingAgents;
}): void {
  const { result, agentId, initKey, serverId, setInitializingAgents } = input;
  if (result.clearInitializing) {
    clearAgentInitializingFlag(setInitializingAgents, serverId, agentId);
  }
  if (result.initResolution === "reject" && result.error) {
    rejectInitDeferred(initKey, new Error(result.error));
  }
}


function executeTimelineSideEffects(input: {
  sideEffects: TimelineReducerSideEffect[];
  agentId: string;
  recoverTimelineGap: (agentId: string, cursor: { epoch: string; endSeq: number }) => void;
}): void {
  const { sideEffects, agentId, recoverTimelineGap } = input;
  for (const effect of sideEffects) {
    if (effect.type === "catch_up") {
      recoverTimelineGap(agentId, effect.cursor);
    }
  }
}

function finalizeTimelineApplication(input: {
  result: ProcessTimelineResponseOutput;
  agentId: string;
  initKey: string;
  serverId: string;
  shouldMarkAuthoritativeHistoryApplied: boolean;
  setInitializingAgents: SetInitializingAgents;
}): void {
  const {
    result,
    agentId,
    initKey,
    serverId,
    shouldMarkAuthoritativeHistoryApplied,
    setInitializingAgents,
  } = input;

  if (result.clearInitializing) {
    clearAgentInitializingFlag(setInitializingAgents, serverId, agentId);
  }
  if (shouldMarkAuthoritativeHistoryApplied) {
    useCreateFlowStore.getState().clearByAgent({ serverId, agentId });
    const session = useSessionStore.getState().sessions[serverId];
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    if (agent && agent.status !== "running") {
      getHostRuntimeStore().drainQueuedAgentMessage(serverId, agentId);
    }
  }
  if (result.initResolution === "resolve") {
    resolveInitDeferred(initKey);
  }
}

interface SessionProviderSharedProps {
  children: ReactNode;
  serverId: string;
}

interface SessionProviderClientProps extends SessionProviderSharedProps {
  client: DaemonClient;
}

export type SessionProviderProps = SessionProviderClientProps;

function SessionProviderWithClient({ children, serverId, client }: SessionProviderClientProps) {
  return (
    <SessionProviderInternal serverId={serverId} client={client}>
      {children}
    </SessionProviderInternal>
  );
}

// SessionProvider: Daemon client message handler that updates Zustand store
export function SessionProvider(props: SessionProviderProps) {
  return <SessionProviderWithClient {...props} />;
}

function SessionProviderInternal({ children, serverId, client }: SessionProviderClientProps) {
  const queryClient = useQueryClient();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const toast = useToast();

  // Zustand store actions
  const setAgentStreamTail = useSessionStore((state) => state.setAgentStreamTail);
  const setAgentStreamHead = useSessionStore((state) => state.setAgentStreamHead);
  const setAgentStreamState = useSessionStore((state) => state.setAgentStreamState);
  const applyAgentTurnLiveness = useSessionStore((state) => state.applyAgentTurnLiveness);
  const recordAgentTurnUsage = useSessionStore((state) => state.recordAgentTurnUsage);
  const clearAgentTurnLiveness = useSessionStore((state) => state.clearAgentTurnLiveness);
  const clearAgentStreamHead = useSessionStore((state) => state.clearAgentStreamHead);
  const setAgentTimelineCursor = useSessionStore((state) => state.setAgentTimelineCursor);
  const setAgentTimelineHasNewer = useSessionStore((state) => state.setAgentTimelineHasNewer);
  const setInitializingAgents = useSessionStore((state) => state.setInitializingAgents);
  const bumpHistorySyncGeneration = useSessionStore((state) => state.bumpHistorySyncGeneration);
  const markAgentHistorySynchronized = useSessionStore(
    (state) => state.markAgentHistorySynchronized,
  );
  const setAgentHistoryUnavailable = useSessionStore((state) => state.setAgentHistoryUnavailable);
  const applyAgentTimelineResponseState = useSessionStore(
    (state) => state.applyAgentTimelineResponseState,
  );
  const setAgents = useSessionStore((state) => state.setAgents);
  const setWorkspaces = useSessionStore((state) => state.setWorkspaces);
  const flushAgentLastActivity = useSessionStore((state) => state.flushAgentLastActivity);
  const setPendingPermissions = useSessionStore((state) => state.setPendingPermissions);
  const updateSessionServerInfo = useSessionStore((state) => state.updateSessionServerInfo);
  const setViewedTimelineSync = useSessionStore((state) => state.setViewedTimelineSync);
  const upsertWorkspaceSetupProgress = useWorkspaceSetupStore((state) => state.upsertProgress);

  // Track focused agent for heartbeat
  const focusedAgentId = useSessionStore(
    (state) => state.sessions[serverId]?.focusedAgentId ?? null,
  );
  const focusedTerminalId = useSessionStore(
    (state) => state.sessions[serverId]?.focusedTerminalId ?? null,
  );
  const _sessionStateTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attentionNotifiedRef = useRef<Map<string, number>>(new Map());
  const quickActionNotifiedRef = useRef<Set<string>>(new Set());
  const appStateRef = useRef(AppState.currentState);
  const forcedTimelineTailReplacements = useRef(new Set<string>());
  const viewedTimelineSyncRef = useRef<ViewedTimelineSync | null>(null);
  const isAppVisible = useAppVisible();

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      appStateRef.current = nextState;
    });

    return () => {
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    viewedTimelineSyncRef.current?.setActive(isAppVisible);
  }, [isAppVisible]);

  const recoverTimelineGap = useCallback(
    (agentId: string, cursor: AgentStreamReducerSideEffect["cursor"]) => {
      const retained = useSessionStore.getState().sessions[serverId]?.agentTimelineCursor.get(agentId);
      viewedTimelineSyncRef.current?.recoverGap(agentId, {
        ...cursor,
        ...(retained?.epoch === cursor.epoch && retained.contentVersion !== undefined
          ? { contentVersion: retained.contentVersion } : {}),
      });
    },
    [serverId],
  );

  const handleAppResumed = useCallback(
    (awayMs: number) => {
      void revalidateSessionAfterResume({
        awayMs,
        serverId,
        bumpHistorySyncGeneration,
        refreshDirectories: () => getHostRuntimeStore().refreshDirectories(serverId),
      });
    },
    [bumpHistorySyncGeneration, serverId],
  );

  // Client activity tracking (heartbeat, push token registration)
  useClientActivity({
    client,
    focusedAgentId,
    focusedTerminalId,
    onUserActivity: () => getHostRuntimeStore().recordUserActivity(),
    onAppResumed: handleAppResumed,
  });
  useEffect(() => startPushNotifications({ client, serverId }), [client, serverId]);

  const notifyAgentAttention = useCallback(
    (params: AgentAttentionRequiredNotification) => {
      const isWindows = getDesktopHost()?.platform === "win32";
      const windowsNotification = params.notification?.data.windowsNotification;
      const isWindowsChoice = isWindows && windowsNotification === "choice";
      if ((!params.shouldNotify && !isWindowsChoice) || params.reason === "error") {
        return;
      }
      const appState = appStateRef.current;
      const session = useSessionStore.getState().sessions[serverId];
      const attentionFocusedAgentId = session?.focusedAgentId ?? null;
      const isActivelyVisible = getIsAppActivelyVisible(appState);
      const isAwayFromAgent = !isActivelyVisible || attentionFocusedAgentId !== params.agentId;
      if (!isAwayFromAgent) {
        return;
      }

      const timestampMs = new Date(params.timestamp).getTime();
      const notificationKey = isWindows
        ? `${windowsNotification ?? params.reason}:${params.agentId}`
        : params.agentId;
      const lastNotified = attentionNotifiedRef.current.get(notificationKey);
      if (lastNotified && lastNotified >= timestampMs) {
        return;
      }
      attentionNotifiedRef.current.set(notificationKey, timestampMs);

      const notification = resolveAgentAttentionNotification(params, serverId, session);
      if (!notification) {
        return;
      }

      void sendOsNotification({
        title: isWindowsChoice
          ? i18n.t("settings.notifications.choiceNotificationTitle")
          : notification.title,
        body: notification.body,
        data: notification.data,
      });
    },
    [serverId],
  );

  useEffect(() => {
    const serverInfo = client.getLastServerInfoMessage();
    if (!serverInfo) {
      return;
    }

    updateSessionServerInfo(serverId, {
      serverId: serverInfo.serverId,
      hostname: serverInfo.hostname,
      version: serverInfo.version,
      ...(serverInfo.desktopManaged !== undefined
        ? { desktopManaged: serverInfo.desktopManaged }
        : {}),
      ...(serverInfo.features ? { features: serverInfo.features } : {}),
    });
  }, [client, serverId, updateSessionServerInfo]);

  // If the client drops mid-initialization, clear pending flags
  useEffect(() => {
    if (!isConnected) {
      flushAgentLastActivity();
      setInitializingAgents(serverId, new Map());
      const usageByAgent = useSessionStore.getState().sessions[serverId]?.agentTurnUsage;
      for (const [agentId, turns] of usageByAgent ?? []) {
        for (const [turnId, usage] of turns) {
          if (usage.nativeMetrics?.phase !== "generating") continue;
          recordAgentTurnUsage(serverId, agentId, turnId, {
            ...usage,
            nativeMetrics: {
              ...usage.nativeMetrics,
              phase: "idle",
              inFlightStartMs: null,
              recentRequests: [],
            },
          });
        }
      }
    }
  }, [flushAgentLastActivity, serverId, isConnected, setInitializingAgents, recordAgentTurnUsage]);

  useEffect(() => bindProviderSubagentRecovery(client, serverId), [client, serverId]);

  useEffect(
    () =>
      client.subscribeConnectionStatus((connection) => {
        if (connection.status === "connected") return;
        clearAgentTurnLiveness(serverId);
      }),
    [clearAgentTurnLiveness, client, serverId],
  );

  const applyWorkspaceSetupProgress = useCallback(
    (payload: WorkspaceSetupProgressPayload) => {
      upsertWorkspaceSetupProgress({ serverId, payload });
    },
    [serverId, upsertWorkspaceSetupProgress],
  );

  const applyTimelineResponse = useCallback(
    (receivedPayload: TimelineResponsePayload) => {
      const payload = consumeForcedTimelineTailReplacement(
        receivedPayload,
        forcedTimelineTailReplacements.current,
      );
      const agentId = payload.agentId;
      const initKey = getInitKey(serverId, agentId);
      const shouldMarkAuthoritativeHistoryApplied =
        !payload.historyUnavailable &&
        isTimelineResumeSnapshotAuthoritative({
          direction: payload.direction,
          hasNewer: payload.hasNewer,
          error: payload.error,
        });

      // Read current store state
      const session = useSessionStore.getState().sessions[serverId];
      const isInitializing = session?.initializingAgents.get(agentId) === true;
      const activeInitDeferred = getInitDeferred(initKey);
      const hasActiveInitDeferred = Boolean(activeInitDeferred);
      const timeline = selectAgentTimelineState(session, agentId);
      const currentCursor =
        timeline.status === "synced" ? (timeline.range ?? undefined) : undefined;
      const currentTail = timeline.status === "cold" ? [] : timeline.items;
      const currentHead = session?.agentStreamHead.get(agentId) ?? [];
      const sendingClientMessageIds = getSendingClientMessageIds(
        session?.messageSubmissions.get(agentId),
      );

      if (payload.historyUnavailable) {
        setAgentHistoryUnavailable(serverId, agentId, payload.historyUnavailable);
      } else if (!payload.error) {
        setAgentHistoryUnavailable(serverId, agentId, null);
      }
      // Call pure reducer
      const result = processTimelineResponse({
        payload,
        currentTail,
        currentHead,
        currentCursor,
        isInitializing,
        hasActiveInitDeferred,
        initRequestDirection: activeInitDeferred?.requestDirection ?? "tail",
        sendingClientMessageIds,
      });

      if (result.error) {
        handleTimelineError({
          result,
          agentId,
          initKey,
          serverId,
          setInitializingAgents,
        });
        return;
      }

      commitTimelineResponseResult({
        result,
        payload,
        currentNewerAvailable: timeline.status === "synced" && timeline.newer === "available",
        currentCursor,
        shouldMarkAuthoritativeHistoryApplied,
        serverId,
        agentId,
        store: {
          setAgentStreamState,
          setAgentTimelineHasNewer,
          markAgentHistorySynchronized,
          applyAgentTimelineResponseState,
        },
      });

      executeTimelineSideEffects({
        sideEffects: result.sideEffects,
        agentId,
        recoverTimelineGap,
      });

      finalizeTimelineApplication({
        result,
        agentId,
        initKey,
        serverId,
        shouldMarkAuthoritativeHistoryApplied,
        setInitializingAgents,
      });
    },
    [
      applyAgentTimelineResponseState,
      markAgentHistorySynchronized,
      recoverTimelineGap,
      serverId,
      setAgentStreamState,
      setAgentTimelineHasNewer,
      setInitializingAgents,
      setAgentHistoryUnavailable,
    ],
  );

  useEffect(() => {
    const setAgentInitializing = createSetAgentInitializing(serverId, setInitializingAgents);
    const initialDeliveryMode = getTimelineDeliveryMode(
      client.getLastServerInfoMessage()?.features?.selectiveAgentTimeline,
    );
    const sync = createViewedTimelineSync({
      initialDeliveryMode,
      setSubscription: (agentIds) => client.setAgentTimelineSubscription(agentIds),
      readCursor: (agentId) => {
        const timeline = selectAgentTimelineState(
          useSessionStore.getState().sessions[serverId],
          agentId,
        );
        return timeline.status === "synced" && timeline.range
          ? { epoch: timeline.range.epoch, endSeq: timeline.range.endSeq,
              ...(timeline.range.contentVersion !== undefined ? { contentVersion: timeline.range.contentVersion } : {}) }
          : undefined;
      },
      fetchPage: async (agentId, request) => {
        const session = useSessionStore.getState().sessions[serverId];
        const initKey = getInitKey(serverId, agentId);
        const shouldInitialize = selectAgentTimelineState(session, agentId).status !== "synced";
        if (shouldInitialize) {
          if (!getInitDeferred(initKey)) {
            const deferred = createInitDeferred(initKey, request.direction ?? "tail");
            void deferred.promise.catch(() => undefined);
          }
          refreshAgentInitializationTimeout({
            key: initKey,
            agentId,
            setAgentInitializing,
          });
          setAgentInitializing(agentId, true);
        }
        try {
          const page = await getHostRuntimeStore().fetchAgentTimeline(serverId, agentId, request);
          if (shouldInitialize && getInitDeferred(initKey)) {
            refreshAgentInitializationTimeout({ key: initKey, agentId, setAgentInitializing });
          }
          return page;
        } catch (error) {
          if (shouldInitialize) {
            setAgentInitializing(agentId, false);
            rejectInitDeferred(initKey, error instanceof Error ? error : new Error(String(error)));
          }
          throw error;
        }
      },
      fetchLatestTail: async (agentId) => {
        forcedTimelineTailReplacements.current.add(agentId);
        try {
          return await getHostRuntimeStore().fetchAgentTimeline(
            serverId,
            agentId,
            planTimelineTailFetch(),
          );
        } finally {
          forcedTimelineTailReplacements.current.delete(agentId);
        }
      },
      reportError: (error) => {
        console.warn("[Session] viewed timeline synchronization failed", { serverId, error });
      },
      schedule: (task, delayMs) => {
        const timeout = setTimeout(task, delayMs);
        return () => clearTimeout(timeout);
      },
    });
    viewedTimelineSyncRef.current = sync;
    setViewedTimelineSync(serverId, sync);
    sync.setActive(getIsAppVisible(appStateRef.current));

    return () => {
      if (viewedTimelineSyncRef.current === sync) {
        viewedTimelineSyncRef.current = null;
      }
      setViewedTimelineSync(serverId, null);
      sync.dispose();
    };
  }, [client, serverId, setInitializingAgents, setViewedTimelineSync]);

  useEffect(() => {
    viewedTimelineSyncRef.current?.setConnected(isConnected);
  }, [isConnected]);

  // Daemon message handlers - directly update Zustand store
  useEffect(() => {
    const agentStreamReducerQueue = createSessionAgentStreamReducerQueue({
      serverId,
      setAgentStreamState,
      setAgentTimelineCursor,
      recoverTimelineGap,
    });

    const unsubOmpLoginCompleted = client.on("omp.provider.login.completed", () => {
      void refreshOmpAccountQuotaManagement(queryClient, client, serverId, true).catch((error) => {
        toast.error(toErrorMessage(error));
      });
    });

    const unsubAgentStream = client.on("agent_stream", (message) => {
      if (message.type !== "agent_stream") return;
      const { agentId, event, timestamp, seq, epoch } = message.payload;
      observeSendStreamEvent(serverId, agentId, event, seq, epoch);
      const parsedTimestamp = new Date(timestamp);
      const streamEvent = event;
      if (
        event.type === "turn_completed" &&
        event.usage &&
        event.usage.scope !== "session" &&
        event.turnId
      ) {
        recordAgentTurnUsage(serverId, agentId, event.turnId, event.usage);
      }
      // Explicit session counters belong only to quota/context displays.
      if (event.type === "usage_updated" && event.usage.scope !== "session" && event.turnId) {
        recordAgentTurnUsage(serverId, agentId, event.turnId, event.usage);
      }
      const turnLiveness = deriveAgentStreamTurnLiveness([
        { event: streamEvent, seq, epoch, timestamp: parsedTimestamp },
      ]);
      if (turnLiveness.length > 0) {
        applyAgentTurnLiveness(serverId, agentId, turnLiveness);
      }
      agentStreamReducerQueue.enqueue(agentId, {
        event: streamEvent,
        seq,
        epoch,
        timestamp: parsedTimestamp,
      });
      // Extension notifications (e.g. pi-hermes-memory "💾 Memory auto-reviewed")
      // are toast-only: they surface as popups, not timeline rows.
      if (event.type === "timeline" && event.item.type === "extension_notification") {
        const { message: notifyText, level } = event.item;
        toast.show(notifyText, { variant: level });
      }

      // NOTE: We don't update lastActivityAt on every stream event to prevent
      // cascading rerenders. The agent_update handler updates agent.lastActivityAt
      // on status changes, which is sufficient for sorting and display purposes.
    });

    const unsubAgentAttention = client.onAgentAttentionRequired(notifyAgentAttention);

    const unsubAgentTimeline = client.on("fetch_agent_timeline_response", (message) => {
      if (message.type !== "fetch_agent_timeline_response") return;
      agentStreamReducerQueue.flushAgent(message.payload.agentId);
      applyTimelineResponse(message.payload);
    });

    const unsubProviderSubagentUpdate = client.on("agent.provider_subagents.update", (message) => {
      if (message.type !== "agent.provider_subagents.update") return;
      applyProviderSubagentUpdate(client, serverId, message.payload);
    });

    const unsubScriptStatusUpdate = client.on("script_status_update", (message) => {
      if (message.type !== "script_status_update") return;
      setWorkspaces(serverId, (prev) => patchWorkspaceScripts(prev, message.payload));
    });

    const unsubQuickActionRunUpdate = client.on("quick_action.run.update", (message) => {
      if (message.type !== "quick_action.run.update") return;
      const { summary } = message.payload;
      const { accepted, previousSummary } = upsertQuickActionRunSummaryInQueryClient(
        queryClient,
        serverId,
        summary,
      );
      if (!accepted) return;

      const isNotifiable =
        isTerminalRunState(summary.state) || summary.state === "waiting_permission";
      if (!isNotifiable) return;
      if (previousSummary && previousSummary.state === summary.state) {
        return;
      }

      const dedupeKey = `${serverId}:${summary.runId}:${summary.state}`;
      if (quickActionNotifiedRef.current.has(dedupeKey)) {
        return;
      }

      const isForeground = getIsAppActivelyVisible(appStateRef.current);

      // Avoid duplicate notification when the underlying agent already emitted an attention alert.
      if (summary.agentId) {
        const hasAgentAttention =
          attentionNotifiedRef.current.has(summary.agentId) ||
          attentionNotifiedRef.current.has(`permission:${summary.agentId}`) ||
          attentionNotifiedRef.current.has(`finished:${summary.agentId}`) ||
          attentionNotifiedRef.current.has(`choice:${summary.agentId}`);
        if (hasAgentAttention && (summary.state === "waiting_permission" || !isForeground)) {
          quickActionNotifiedRef.current.add(dedupeKey);
          return;
        }
      }

      quickActionNotifiedRef.current.add(dedupeKey);
      if (quickActionNotifiedRef.current.size > 500) {
        const oldest = quickActionNotifiedRef.current.values().next().value;
        if (oldest !== undefined) quickActionNotifiedRef.current.delete(oldest);
      }

      const cachedActions = queryClient.getQueryData<QuickActionListResult>(
        quickActionsQueryKey(serverId, summary.projectId),
      );
      const matchedAction = cachedActions?.files.find(
        (entry): entry is ActionFile => entry.id === summary.actionId && isActionFile(entry),
      );
      const isDefaultDiagnosis = matchedAction
        ? isDefaultFallbackDiagnosis(matchedAction.definition)
        : true;

      const body = getQuickActionNotificationText(summary, i18n.t, { isDefaultDiagnosis });
      if (isForeground) {
        const variant =
          summary.state === "succeeded"
            ? "success"
            : summary.state === "failed"
              ? "error"
              : summary.state === "waiting_permission"
                ? "warning"
                : "info";
        toast.show(body, { variant });
      } else {
        void sendOsNotification({
          title: i18n.t("quickActions.title"),
          body,
          data: {
            serverId,
            workspaceId: summary.workspaceId,
          },
        });
      }
    });

    const unsubCheckoutStatusUpdate = client.on("checkout_status_update", (message) => {
      if (message.type !== "checkout_status_update") return;
      applyCheckoutStatusUpdateFromEvent({ queryClient, serverId, message });
    });

    const unsubWorkspaceSetupProgress = client.on("workspace_setup_progress", (message) => {
      if (message.type !== "workspace_setup_progress") return;
      applyWorkspaceSetupProgress(message.payload);
    });

    const unsubWorkspaceSetupStatusResponse = client.on(
      "workspace_setup_status_response",
      (message) => {
        if (message.type !== "workspace_setup_status_response") return;
        const { workspaceId, snapshot } = message.payload;
        if (snapshot) {
          applyWorkspaceSetupProgress({ workspaceId, ...snapshot });
        }
      },
    );

    const unsubStatus = client.on("status", (message) => {
      if (message.type !== "status") return;
      const serverInfo = parseServerInfoStatusPayload(message.payload);
      if (serverInfo) {
        viewedTimelineSyncRef.current?.setDeliveryMode(
          getTimelineDeliveryMode(serverInfo.features?.selectiveAgentTimeline),
        );
        updateSessionServerInfo(serverId, {
          serverId: serverInfo.serverId,
          hostname: serverInfo.hostname,
          version: serverInfo.version,
          ...(serverInfo.desktopManaged !== undefined
            ? { desktopManaged: serverInfo.desktopManaged }
            : {}),
          ...(serverInfo.features ? { features: serverInfo.features } : {}),
        });
        return;
      }
    });

    const unsubPermissionRequest = client.on("agent_permission_request", (message) => {
      if (message.type !== "agent_permission_request") return;
      const { agentId, request } = message.payload;

      setPendingPermissions(serverId, (prev) => {
        const next = new Map(prev);
        const key = derivePendingPermissionKey(agentId, request);
        next.set(key, { key, agentId, request });
        return next;
      });
    });

    const unsubPermissionResolved = client.on("agent_permission_resolved", (message) => {
      if (message.type !== "agent_permission_resolved") return;
      const { requestId, agentId } = message.payload;

      setPendingPermissions(serverId, (prev) => {
        const next = new Map(prev);
        const derivedKey = `${agentId}:${requestId}`;
        if (!next.delete(derivedKey)) {
          for (const [key, pending] of next.entries()) {
            if (pending.agentId === agentId && pending.request.id === requestId) {
              next.delete(key);
              break;
            }
          }
        }
        return next;
      });
    });

    const unsubTerminalAttention = client.on("terminal_attention_required", (message) => {
      if (message.type !== "terminal_attention_required") {
        return;
      }
      if (!message.payload.shouldNotify) {
        return;
      }
      void sendOsNotification({
        title: message.payload.title,
        body: message.payload.body,
        // serverId + workspaceId + terminalId route a tap to the terminal tab; cwd is
        // carried as a fallback identifier when the daemon resolved no workspace.
        data: {
          serverId: message.payload.serverId ?? serverId,
          terminalId: message.payload.terminalId,
          cwd: message.payload.cwd,
          ...(message.payload.workspaceId ? { workspaceId: message.payload.workspaceId } : {}),
        },
      });
    });

    return () => {
      unsubOmpLoginCompleted();
      unsubAgentStream();
      unsubAgentTimeline();
      unsubProviderSubagentUpdate();
      unsubAgentAttention();
      unsubScriptStatusUpdate();
      unsubQuickActionRunUpdate();
      unsubCheckoutStatusUpdate();
      unsubWorkspaceSetupProgress();
      unsubWorkspaceSetupStatusResponse();
      unsubStatus();
      unsubPermissionRequest();
      unsubPermissionResolved();
      unsubTerminalAttention();
      agentStreamReducerQueue.dispose({ flush: true });
    };
  }, [
    client,
    queryClient,
    serverId,
    setAgentStreamTail,
    setAgentStreamHead,
    setAgentStreamState,
    applyAgentTurnLiveness,
    clearAgentStreamHead,
    setAgentTimelineCursor,
    setInitializingAgents,
    setAgents,
    setWorkspaces,
    setPendingPermissions,
    notifyAgentAttention,
    recoverTimelineGap,
    applyWorkspaceSetupProgress,
    applyTimelineResponse,
    updateSessionServerInfo,
    recordAgentTurnUsage,
    toast,
  ]);

  const _cancelAgentRun = useCallback(
    (agentId: string) => {
      if (!client) {
        console.warn("[Session] cancelAgent skipped: daemon unavailable");
        return;
      }
      void client.cancelAgent(agentId).catch((error) => {
        console.error("[Session] Failed to cancel agent:", error);
      });
    },
    [client],
  );

  const _deleteAgent = useCallback(
    (agentId: string) => {
      if (!client) {
        console.warn("[Session] deleteAgent skipped: daemon unavailable");
        return;
      }
      void client.deleteAgent(agentId).catch((error) => {
        console.error("[Session] Failed to delete agent:", error);
      });
    },
    [client],
  );

  const _archiveAgent = useCallback(
    (agentId: string) => {
      if (!client) {
        console.warn("[Session] archiveAgent skipped: daemon unavailable");
        return;
      }
      void client.archiveAgent(agentId).catch((error) => {
        console.error("[Session] Failed to archive agent:", error);
      });
    },
    [client],
  );

  const _restartServer = useCallback(
    (reason?: string) => {
      if (!client) {
        console.warn("[Session] restartServer skipped: daemon unavailable");
        return;
      }
      void client.restartServer(reason).catch((error) => {
        console.error("[Session] Failed to restart server:", error);
      });
    },
    [client],
  );

  const _createAgent = useCallback(
    async ({
      config,
      initialPrompt,
      images,
      attachments,
      git,
      worktreeName,
      requestId,
    }: {
      config: AgentSessionConfig;
      initialPrompt: string;
      images?: AttachmentMetadata[];
      attachments?: AgentAttachment[];
      git?: GitSetupOptions;
      worktreeName?: string;
      requestId?: string;
    }) => {
      if (!client) {
        console.warn("[Session] createAgent skipped: daemon unavailable");
        return;
      }
      const trimmedPrompt = initialPrompt.trim();
      let imagesData: Array<{ data: string; mimeType: string }> | undefined;
      try {
        imagesData = await encodeImages(images);
      } catch (error) {
        console.error("[Session] Failed to prepare images for agent creation:", error);
      }
      assertLocalModelBridgeReady(client, config.provider);
      await client.createAgent({
        config,
        locale: getCurrentInterfaceLocale(),
        ...(trimmedPrompt ? { initialPrompt: trimmedPrompt } : {}),
        ...(imagesData && imagesData.length > 0 ? { images: imagesData } : {}),
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(git ? { git } : {}),
        ...(worktreeName ? { worktreeName } : {}),
        ...(requestId ? { requestId } : {}),
      });
    },
    [client],
  );

  const _setAgentMode = useCallback(
    (agentId: string, modeId: string) => {
      if (!client) {
        console.warn("[Session] setAgentMode skipped: daemon unavailable");
        return;
      }
      void client
        .setAgentMode(agentId, modeId)
        .then((notice) => showProviderNoticeToast(toast, notice))
        .catch((error) => {
          console.error("[Session] Failed to set agent mode:", error);
          toast.error(toErrorMessage(error));
        });
    },
    [client, toast],
  );

  const _setAgentModel = useCallback(
    (agentId: string, modelId: string | null) => {
      if (!client) {
        console.warn("[Session] setAgentModel skipped: daemon unavailable");
        return;
      }
      void client.setAgentModel(agentId, modelId).catch((error) => {
        console.error("[Session] Failed to set agent model:", error);
        toast.error(toErrorMessage(error));
      });
    },
    [client, toast],
  );

  const _setAgentThinkingOption = useCallback(
    (agentId: string, thinkingOptionId: string | null) => {
      if (!client) {
        console.warn("[Session] setAgentThinkingOption skipped: daemon unavailable");
        return;
      }
      void client
        .setAgentThinkingOption(agentId, thinkingOptionId)
        .then((notice) => showProviderNoticeToast(toast, notice))
        .catch((error) => {
          console.error("[Session] Failed to set agent thinking option:", error);
          toast.error(toErrorMessage(error));
        });
    },
    [client, toast],
  );

  const _respondToPermission = useCallback(
    (agentId: string, requestId: string, response: AgentPermissionResponse) => {
      if (!client) {
        console.warn("[Session] respondToPermission skipped: daemon unavailable");
        return;
      }
      void client.respondToPermission(agentId, requestId, response).catch((error) => {
        console.error("[Session] Failed to respond to permission:", error);
      });
    },
    [client],
  );

  return children;
}
