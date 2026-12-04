import React, {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { View, Text, Pressable, Platform, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { MAX_CONTENT_WIDTH, useIsCompactFormFactor } from "@/constants/layout";
import { useMutation } from "@tanstack/react-query";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { Check, ChevronDown, X } from "lucide-react-native";
import { resolveProjectLayoutKey } from "@/workspace-tabs/project-scope";
import { createLocalFilePreviews } from "@/components/file-drop/local-file-preview-store";
import { FOCUSED_PANE_PLACEMENT, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { openSidePanelView } from "@/workspace-tabs/side-panel";
import {
  AssistantMessage,
  AssistantMarkdownImage,
  UserMessage,
  ActivityLog,
  ToolCall,
  TodoListCard,
  CompactionMarker,
  SystemNotice,
  MessageOuterSpacingProvider,
  type InlinePathTarget,
} from "@/components/message";
import { MessageSendStatusDivider } from "@/components/message-divider";
import { PlanCard } from "@/components/plan-card";
import { classifyAuthenticationError } from "@/components/authentication-error";
import { AuthenticationErrorMessage } from "@/components/authentication-error-message";
import { Button } from "@/components/ui/button";
import type { StreamItem } from "@/types/stream";
import type { PendingMessageSubmission } from "@/composer/submission/model";
import type { ComposerSendStatus } from "@/composer/types";
import type { TurnPresentation } from "@/timeline/turn-liveness";
import type { PendingPermission } from "@/types/shared";
import type {
  AgentCapabilityFlags,
  AgentPermissionAction,
  AgentPermissionResponse,
  AgentUsage,
} from "@omp-desktop/protocol/agent-types";
import type { AgentScreenAgent } from "@/hooks/use-agent-screen-state-machine";
import {
  useSessionStore,
  setAgentTimelineReadingPosition,
  setAgentTimelineVisibleItems,
} from "@/stores/session-store";
import { useFileExplorerActions } from "@/hooks/use-file-explorer-actions";
import { useIsLocalDaemon } from "@/hooks/use-is-local-daemon";
import { getDesktopHost } from "@/desktop/host";
import { getCurrentInterfaceLocale } from "@/i18n/i18next";
import { useLoadOlderAgentHistory } from "@/hooks/use-load-older-agent-history";
import { useSettings } from "@/hooks/use-settings";
import type { ToastApi } from "@/components/toast-host";
import type { TFunction } from "i18next";
import { returnToTimelineTail } from "./timeline-tail-navigation";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import { ToolCallDetailsContent } from "@/components/tool-call-details";
import { QuestionFormCard } from "@/components/question-form-card";
import { ToolCallSheetProvider } from "@/components/tool-call-sheet";
import {
  prepareToolCallHistory,
  projectToolCallDetailLevel,
} from "@/tool-calls/detail-level/projection";
import { OverviewToolCallGroupView } from "@/tool-calls/detail-level/overview/view";
import { AgentActivityGroupView } from "./activity-group-view";
import {
  prepareAgentActivityHistory,
  projectAgentActivity,
  type AgentActivityGroup,
} from "./activity-grouping";
import { type AgentStreamRenderModel, buildAgentStreamRenderModel } from "./model";
import { resolveStreamRenderStrategy } from "./strategy-resolver";
import { type StreamSegmentRenderers, type StreamViewportHandle } from "./strategy";
import { ChatOutlineRail } from "@/agent-stream/chat-outline/rail";
import { useChatOutline } from "@/agent-stream/chat-outline/use-chat-outline";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { planTimelineTailFetch } from "@/timeline/timeline-sync-plan";
import { TIMELINE_FETCH_PAGE_SIZE } from "@/timeline/timeline-fetch-policy";
import {
  CompletedTurnFooterRow,
  TurnFooter,
  TURN_FOOTER_BOTTOM_SPACING,
  type AssistantTurnForkHandler,
  type TurnContentStrategy,
} from "./turn-footer";
import type { PluginTurnMetricProps } from "@omp-desktop/plugin";
import { deriveTurnTokenStats, type TurnTokenStats } from "./turn-token-stats";
import { toGitPathspec } from "./turn-file-changes";
import { resolveBottomOverlayTailInset } from "./bottom-overlay-inset";
import { layoutStream, type StreamLayoutItem, type TurnFooterHost } from "./layout";
import {
  type BottomAnchorLocalRequest,
  type BottomAnchorRouteRequest,
} from "./bottom-anchor-controller";
import { createAssistantImageOccurrenceKey } from "@/assistant-image/acquisition-cache";
import { AssistantSelectionCopySurface } from "@/assistant-selection-copy/surface";
import {
  AssistantFileLinkResolverProvider,
  normalizeInlinePathTarget,
} from "@/assistant-file-links";
import {
  createWorkspaceFileTabTarget,
  normalizeWorkspaceFileLocation,
  type OpenFileDisposition,
  type WorkspaceFileOpenRequest,
} from "@/workspace/file-open";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { useStableEvent } from "@/hooks/use-stable-event";
import { toErrorMessage } from "@/utils/error-messages";
import { useForkAgent } from "@/hooks/use-fork-agent";
import { isWeb } from "@/constants/platform";
import { recordRenderProfileReasons } from "@/utils/render-profiler";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useStreamHistoryWindow } from "./use-stream-history-window";
import {
  isNativePlanItem,
  placePlanPermissions,
  type NativePlanItem,
} from "./plan-permission-placement";
import { collectDuplicateToolImagePreviewIds } from "./tool-image-previews";
import { isLaunchCompletionItem } from "./launch-completion";
import { LaunchCompletionView } from "./launch-completion-view";
import { TeamApprovalDetails } from "./team-approval-details";

function renderLiveAuxiliaryNode(input: {
  pendingPermissions: ReactNode;
  turnFooter: ReactNode;
  sendStatus: ComposerSendStatus | null;
  bottomOverlayInset: number;
}): ReactNode {
  if (
    !input.pendingPermissions &&
    !input.turnFooter &&
    !input.sendStatus &&
    input.bottomOverlayInset === 0
  ) {
    return null;
  }
  return (
    <>
      {input.turnFooter}
      {input.pendingPermissions ? (
        <View style={stylesheet.contentWrapper}>
          <View style={stylesheet.listHeaderContent}>{input.pendingPermissions}</View>
        </View>
      ) : null}
      {input.sendStatus ? (
        <View style={stylesheet.contentWrapper}>
          <MessageSendStatusDivider status={input.sendStatus} />
        </View>
      ) : null}
      {input.bottomOverlayInset > 0 ? (
        <BottomOverlayInset height={input.bottomOverlayInset} />
      ) : null}
    </>
  );
}

function BottomOverlayInset({ height }: { height: number }) {
  const style = useMemo(() => ({ height }), [height]);
  return <View style={style} />;
}

function renderPendingPermissionsNode(input: {
  serverId: string;
  pendingPermissions: PendingPermission[];
  client: DaemonClient | null;
  standalonePlanNumbers: ReadonlyMap<string, number>;
  invitedPermissionSources?: ReadonlyMap<string, string>;
}): ReactNode {
  if (input.pendingPermissions.length === 0) {
    return null;
  }
  return (
    <View style={stylesheet.permissionsContainer}>
      {input.pendingPermissions.map((permission) => (
        <PermissionRequestCard
          key={permission.key}
          serverId={input.serverId}
          permission={permission}
          client={input.client}
          planNumber={input.standalonePlanNumbers.get(permission.key)}
          workerName={input.invitedPermissionSources?.get(permission.agentId)}
        />
      ))}
    </View>
  );
}

function renderStreamItemWithTurnFooter(input: {
  content: ReactNode;
  layoutItem: StreamLayoutItem;
  strategy: TurnContentStrategy;
  supportsTimelineCursor: boolean;
  resolveTurnTokenStats?: (host: TurnFooterHost) => TurnTokenStats | null;
  resolveTurnMetricProps?: (host: TurnFooterHost) => PluginTurnMetricProps;
  onForkAssistantTurn?: AssistantTurnForkHandler;
}): ReactNode {
  if (!input.content) {
    return null;
  }

  const footerHost = input.layoutItem.completedFooter;
  const footer = footerHost ? (
    <CompletedTurnFooterRow
      strategy={input.strategy}
      items={footerHost.items}
      timing={footerHost.timing}
      startIndex={footerHost.startIndex}
      supportsTimelineCursor={input.supportsTimelineCursor}
      turnTokenStats={input.resolveTurnTokenStats?.(footerHost) ?? null}
      metricProps={input.resolveTurnMetricProps?.(footerHost)}
      onForkAssistantTurn={input.onForkAssistantTurn}
    />
  ) : null;
  const content = (
    <StreamItemWrapper itemId={input.layoutItem.item.id} gapBelow={input.layoutItem.gapBelow}>
      {input.content}
    </StreamItemWrapper>
  );

  if (input.layoutItem.frameOrder === "footer-then-content") {
    return (
      <>
        {footer}
        {content}
      </>
    );
  }

  return (
    <>
      {content}
      {footer}
    </>
  );
}

function renderListEmptyComponent(input: {
  renderModel: AgentStreamRenderModel;
  emptyStateStyle: StyleProp<ViewStyle>;
  emptyText: string;
}): ReactNode {
  if (
    input.renderModel.boundary.hasVirtualizedHistory ||
    input.renderModel.boundary.hasMountedHistory ||
    input.renderModel.boundary.hasLiveHead ||
    input.renderModel.auxiliary.pendingPermissions ||
    input.renderModel.auxiliary.turnFooter
  ) {
    return null;
  }

  return (
    <View style={input.emptyStateStyle}>
      <Text style={stylesheet.emptyStateText}>{input.emptyText}</Text>
    </View>
  );
}

function renderHistoryStreamItem(input: {
  item: StreamItem;
  layoutItemById: Map<string, StreamLayoutItem>;
  renderStreamItem: (layoutItem: StreamLayoutItem) => ReactNode;
}): ReactNode {
  const layoutItem = input.layoutItemById.get(input.item.id);
  if (!layoutItem) {
    return null;
  }
  return input.renderStreamItem(layoutItem);
}

function renderLiveHeadStreamItem(input: {
  item: StreamItem;
  layoutItemById: Map<string, StreamLayoutItem>;
  renderStreamItem: (layoutItem: StreamLayoutItem) => ReactNode;
}): ReactNode {
  const layoutItem = input.layoutItemById.get(input.item.id);
  if (!layoutItem) {
    return null;
  }
  return input.renderStreamItem(layoutItem);
}

export interface AgentStreamViewHandle {
  scrollToBottom(reason?: BottomAnchorLocalRequest["reason"]): void;
  prepareForViewportChange(): void;
}

export interface AgentStreamViewProps {
  agentId: string;
  serverId?: string;
  context: AgentScreenAgent;
  streamItems: StreamItem[];
  streamHead?: StreamItem[];
  pendingPermissions: Map<string, PendingPermission>;
  invitedPermissionSources?: ReadonlyMap<string, string>;
  pendingMessageSubmissions?: readonly PendingMessageSubmission[];
  sendStatus?: ComposerSendStatus | null;
  turnPresentation: TurnPresentation;
  routeBottomAnchorRequest?: BottomAnchorRouteRequest | null;
  isAuthoritativeHistoryReady?: boolean;
  /** Tail space required by a transparent overlay rendered at the bottom edge. */
  bottomOverlayTailClearance?: number;
  /** Bottom offset required for controls floating above that overlay. */
  bottomOverlayControlClearance?: number;
  toast?: ToastApi | null;
  onOpenWorkspaceFile?: (request: WorkspaceFileOpenRequest) => void;
  readOnly?: boolean;
  emptyText?: string;
  historyPagination?: {
    hasOlder: boolean;
    isLoadingOlder: boolean;
    progressKey: string | null;
    onLoadOlder: () => boolean | Promise<boolean>;
  };
}

const AGENT_CAPABILITY_FLAG_KEYS: (keyof AgentCapabilityFlags)[] = [
  "supportsStreaming",
  "supportsSessionPersistence",
  "supportsDynamicModes",
  "supportsMcpServers",
  "supportsReasoningStream",
  "supportsToolInvocations",
  "supportsRewindConversation",
  "supportsRewindFiles",
  "supportsRewindBoth",
];

const EMPTY_STREAM_HEAD: StreamItem[] = [];

function useRetainedValue<T>(value: T, active: boolean): T {
  const retainedRef = useRef(value);
  if (active) {
    retainedRef.current = value;
  }
  return active ? value : retainedRef.current;
}
const EMPTY_PENDING_MESSAGE_SUBMISSIONS: readonly PendingMessageSubmission[] = [];
const GROUPED_TOOL_CALL_DETAIL_MAX_HEIGHT = 200;

function resolveBottomOverlayControlOffset(clearance: number | undefined): number {
  return Math.max(16, clearance ?? 0);
}

function resolveHistoryPagination(
  override: AgentStreamViewProps["historyPagination"],
  fallback: ReturnType<typeof useLoadOlderAgentHistory>,
) {
  if (!override) {
    return fallback;
  }
  return {
    isLoadingOlder: override.isLoadingOlder,
    hasOlder: override.hasOlder,
    progressKey: override.progressKey,
    loadOlder: override.onLoadOlder,
  };
}

function resolveScrollIndicatorAnimations() {
  // Keep entry/exit animations off on Android due to RN dispatchDraw crashes
  // tracked in react-native-reanimated#8422.
  if (Platform.OS === "android") {
    return { scrollIndicatorFadeIn: undefined, scrollIndicatorFadeOut: undefined };
  }
  return {
    scrollIndicatorFadeIn: FadeIn.duration(200),
    scrollIndicatorFadeOut: FadeOut.duration(200),
  };
}

const AgentStreamViewComponent = forwardRef<AgentStreamViewHandle, AgentStreamViewProps>(
  function AgentStreamView(
    {
      agentId,
      serverId,
      context,
      streamItems,
      streamHead: providedStreamHead,
      pendingPermissions,
      invitedPermissionSources,
      pendingMessageSubmissions = EMPTY_PENDING_MESSAGE_SUBMISSIONS,
      sendStatus = null,
      turnPresentation,
      routeBottomAnchorRequest = null,
      isAuthoritativeHistoryReady = true,
      bottomOverlayTailClearance = 0,
      bottomOverlayControlClearance,
      toast,
      onOpenWorkspaceFile,
      readOnly = false,
      emptyText,
      historyPagination,
    },
    ref,
  ) {
    const { t } = useTranslation();
    const autoExpandReasoning = useSettings((settings) => settings.autoExpandReasoning);
    const toolCallDetailLevel = useSettings((settings) => settings.toolCallDetailLevel);
    const chatOutlineEnabled = useSettings((settings) => settings.chatOutlineEnabled);
    const viewportRef = useRef<StreamViewportHandle | null>(null);
    const pendingClientMessageIds = useMemo(
      () => new Set(pendingMessageSubmissions.map((submission) => submission.clientMessageId)),
      [pendingMessageSubmissions],
    );
    const isMobile = useIsCompactFormFactor();
    const streamRenderStrategy = useMemo(
      () =>
        resolveStreamRenderStrategy({
          platform: Platform.OS,
          isMobileBreakpoint: isMobile,
        }),
      [isMobile],
    );
    const [isNearBottom, setIsNearBottom] = useState(true);
    const [expandedInlineToolCallIds, setExpandedInlineToolCallIds] = useState<Set<string>>(
      new Set(),
    );
    const [expandedToolCallGroupIds, setExpandedToolCallGroupIds] = useState<Set<string>>(
      new Set(),
    );
    const [expandedActivityGroupIds, setExpandedActivityGroupIds] = useState<Set<string>>(
      new Set(),
    );

    // Get serverId (fallback to agent's serverId if not provided)
    const resolvedServerId = serverId ?? context.serverId ?? "";
    const localDaemon = useIsLocalDaemon(resolvedServerId);
    const client = useSessionStore((state) => state.sessions[resolvedServerId]?.client ?? null);
    const agentTurnUsageMap = useSessionStore(
      (state) => state.sessions[resolvedServerId]?.agentTurnUsage?.get(agentId) ?? null,
    );
    const pendingPermissionItems = useMemo(
      () =>
        Array.from(pendingPermissions.values()).filter(
          (permission) =>
            permission.agentId === agentId || invitedPermissionSources?.has(permission.agentId),
        ),
      [pendingPermissions, agentId, invitedPermissionSources],
    );
    const ownPendingPermissionItems = useMemo(
      () =>
        invitedPermissionSources?.size
          ? pendingPermissionItems.filter((permission) => permission.agentId === agentId)
          : pendingPermissionItems,
      [agentId, invitedPermissionSources, pendingPermissionItems],
    );
    const sessionStreamHead = useSessionStore((state) =>
      state.sessions[resolvedServerId]?.agentStreamHead?.get(agentId),
    );
    const streamHead = providedStreamHead ?? sessionStreamHead;
    const forkAgent = useForkAgent({ serverId: resolvedServerId, toast, readOnly });
    const supportsAgentForkContextCursor = useSessionStore(
      (state) =>
        state.sessions[resolvedServerId]?.serverInfo?.features?.agentForkContextCursor === true,
    );
    const supportsChatOutline = useSessionStore(
      (state) =>
        state.sessions[resolvedServerId]?.serverInfo?.features?.agentTimelinePromptIndex === true,
    );
    const timelineEpoch = useSessionStore(
      (state) => state.sessions[resolvedServerId]?.agentTimelineCursor.get(agentId)?.epoch ?? null,
    );
    const isTimelineDetached = useSessionStore(
      (state) => state.sessions[resolvedServerId]?.agentTimelineHasNewer.get(agentId) === true,
    );

    const workspaceRoot = context.cwd?.trim() || "";
    const { requestDirectoryListing } = useFileExplorerActions({
      serverId: resolvedServerId,
      workspaceId: context.workspaceId,
      workspaceRoot,
    });
    const agentHistoryPagination = useLoadOlderAgentHistory({
      serverId: resolvedServerId,
      agentId,
      toast,
    });
    const {
      isLoadingOlder: remoteIsLoadingOlder,
      hasOlder: remoteHasOlder,
      progressKey: remoteProgressKey,
      loadOlder: loadRemoteOlder,
    } = resolveHistoryPagination(historyPagination, agentHistoryPagination);
    const { scrollIndicatorFadeIn, scrollIndicatorFadeOut } = resolveScrollIndicatorAnimations();

    useEffect(() => {
      setIsNearBottom(true);
      setExpandedInlineToolCallIds(new Set());
      setExpandedToolCallGroupIds(new Set());
      setExpandedActivityGroupIds(new Set());
    }, [agentId]);

    const handleInlinePathPress = useStableEvent(
      (target: InlinePathTarget, disposition: OpenFileDisposition) => {
        if (!target.path) {
          return;
        }

        // Windows providers may report drive paths with a leading slash.
        const path = target.path.replace(/^\/(?=[A-Za-z]:[\\/])/, "");
        const normalized = normalizeInlinePathTarget(path, context.cwd);
        if (!normalized) {
          return;
        }

        if (normalized.file && /^[A-Za-z]:\//.test(normalized.file) && localDaemon && context.workspaceId) {
          const externalPath = normalized.file;
          const workspaceId = context.workspaceId;
          const preview = getDesktopHost()?.opener?.previewWindowsChatPath;
          if (preview) {
            const workspaceKey = resolveProjectLayoutKey({ serverId: resolvedServerId, workspaceId });
            if (!workspaceKey) return;
            void preview({ path: externalPath, locale: getCurrentInterfaceLocale() }).then((result) => {
              if (!result) return;
              const name = externalPath.split("/").at(-1) ?? externalPath;
              const [target] = createLocalFilePreviews([
                "error" in result ? { name, error: result.error } : { name, file: new File([result.bytes], name) },
              ]);
              const store = useWorkspaceLayoutStore.getState();
              const tabId = store.openTab({ workspaceKey, target: { ...target, workspaceId }, intent: "new", placement: FOCUSED_PANE_PLACEMENT });
              if (tabId) store.focusTab(workspaceKey, tabId);
            }).catch((error: unknown) => {
              toast?.show(t("common.errors.linkOpenFailed", {
                token: externalPath,
                reason: error instanceof Error ? error.message : String(error),
              }), { variant: "error" });
            });
            return;
          }
        }
        if (normalized.file) {
          const location = normalizeWorkspaceFileLocation({
            path: normalized.file,
            lineStart: target.lineStart,
            lineEnd: target.lineEnd,
          });
          if (!location) {
            return;
          }

          if (onOpenWorkspaceFile) {
            onOpenWorkspaceFile({
              location,
              disposition,
            });
            return;
          }

          if (context.workspaceId) {
            navigateToWorkspace({
              serverId: resolvedServerId,
              workspaceId: context.workspaceId,
              target: createWorkspaceFileTabTarget(location),
            });
          }
          return;
        }

        void requestDirectoryListing(normalized.directory, {
          recordHistory: false,
          setCurrentPath: false,
        });

        openSidePanelView({
          isCompact: isMobile,
          workspaceKey: resolveProjectLayoutKey({
            serverId: resolvedServerId,
            workspaceId: context.workspaceId ?? "",
          }),
          checkout: {
            serverId: resolvedServerId,
            workspaceId: context.workspaceId ?? undefined,
            cwd: context.cwd,
            isGit: context.projectPlacement?.checkout?.isGit ?? true,
          },
          view: "files",
        });
      },
    );

    const handleFilePreviewOpen = useStableEvent((input: string | InlinePathTarget) => {
      const target = typeof input === "string" ? { raw: input, path: input } : input;
      handleInlinePathPress(target, "side");
    });

    // Restores a file the turn deleted: git-discard the deletion via the
    // daemon checkout session (git checkout -- <path>). Availability is gated
    // on the same server feature the diff pane uses.
    const canRestoreDeletedFiles = useSessionStore(
      (state) =>
        state.sessions[resolvedServerId]?.serverInfo?.features?.checkoutDiscardChanges === true,
    );
    const handleRestoreDeletedFile = useStableEvent(async (filePath: string) => {
      if (!client || !canRestoreDeletedFiles) {
        return;
      }
      await restoreDeletedFile({
        client,
        cwd: context.cwd,
        filePath,
        toast,
        t,
      });
    });

    const handleForkAssistantTurn: AssistantTurnForkHandler = useStableEvent(
      async ({ boundary }) => {
        await forkAgent({
          agentId,
          agent: context,
          boundary,
        });
      },
    );

    // Inactive panels retain only lightweight UI state, never a frozen copy of
    // the previous transcript or its derived markdown/tool/image trees.
    const isActive = useRetainedPanelActive();
    const effectiveStreamItems = isActive ? streamItems : EMPTY_STREAM_HEAD;
    const effectiveStreamHead = isActive ? streamHead : EMPTY_STREAM_HEAD;
    const effectiveTurnPresentation = useRetainedValue(turnPresentation, isActive);
    const isTurnActive = effectiveTurnPresentation.isActive;
    // Keep retained history outside the 48ms live-head flush path.
    const preparedToolCallHistory = useMemo(
      () => prepareToolCallHistory(toolCallDetailLevel, effectiveStreamItems),
      [effectiveStreamItems, toolCallDetailLevel],
    );
    const projectedToolCalls = useMemo(
      () =>
        projectToolCallDetailLevel({
          level: toolCallDetailLevel,
          tail: effectiveStreamItems,
          head: effectiveStreamHead ?? EMPTY_STREAM_HEAD,
          preparedHistory: preparedToolCallHistory,
          isTurnActive,
        }),
      [
        effectiveStreamHead,
        effectiveStreamItems,
        isTurnActive,
        preparedToolCallHistory,
        toolCallDetailLevel,
      ],
    );
    const preparedActivityHistory = useMemo(
      () => prepareAgentActivityHistory(projectedToolCalls.tail),
      [projectedToolCalls.tail],
    );
    const projectedActivity = useMemo(
      () =>
        projectAgentActivity({
          history: preparedActivityHistory,
          head: projectedToolCalls.head,
        }),
      [preparedActivityHistory, projectedToolCalls.head],
    );
    const {
      start: historyWindowStart,
      hasLocalHistory,
      revealLoadedHistory,
      loadOlder,
    } = useStreamHistoryWindow({
      agentId,
      items: projectedActivity.tail,
      loadRemoteOlder,
    });
    const isLoadingOlder = remoteIsLoadingOlder;
    const hasOlder = hasLocalHistory || remoteHasOlder;
    const progressKey = `${remoteProgressKey ?? "local"}:${historyWindowStart}`;

    const baseRenderModel = useMemo(() => {
      return buildAgentStreamRenderModel({
        isTurnActive,
        activeTurnStartedAt: effectiveTurnPresentation.startedAt,
        tail: projectedActivity.tail,
        head: projectedActivity.head,
        platform: isWeb ? "web" : "native",
        isMobileBreakpoint: isMobile,
        historyStart: historyWindowStart,
      });
    }, [
      isMobile,
      isTurnActive,
      projectedActivity.head,
      projectedActivity.tail,
      effectiveTurnPresentation.startedAt,
      historyWindowStart,
    ]);
    // Footers need the actual, un-grouped timeline. Overview projection
    // intentionally folds consecutive tools into one host and therefore cannot
    // be the source of truth for the complete changed-file list.
    const rawStreamItems = useMemo(
      () => [...effectiveStreamItems, ...(effectiveStreamHead ?? EMPTY_STREAM_HEAD)],
      [effectiveStreamHead, effectiveStreamItems],
    );
    const workingMessage =
      isTurnActive && !effectiveTurnPresentation.isCancelling && effectiveTurnPresentation.turnId
        ? effectiveTurnPresentation.workingIntent
        : undefined;
    const duplicateToolImagePreviewIds = useMemo(
      () => collectDuplicateToolImagePreviewIds(rawStreamItems),
      [rawStreamItems],
    );
    const streamLayout = useMemo(
      () =>
        layoutStream({
          strategy: streamRenderStrategy,
          isTurnActive,
          history: baseRenderModel.history,
          liveHead: baseRenderModel.segments.liveHead,
          rawItems: rawStreamItems,
          timingByAssistantId: baseRenderModel.turnTiming.byAssistantId,
        }),
      [
        baseRenderModel.history,
        baseRenderModel.segments.liveHead,
        baseRenderModel.turnTiming.byAssistantId,
        isTurnActive,
        rawStreamItems,
        streamRenderStrategy,
      ],
    );
    const handleTimelineHistoryLoadError = useCallback(() => {
      toast?.error(t("agentStream.historyLoadFailed"));
    }, [t, toast]);
    const visibleHistoryItemIds = useMemo(
      () =>
        new Set(
          [...baseRenderModel.history, ...baseRenderModel.segments.liveHead].map((item) => item.id),
        ),
      [baseRenderModel.history, baseRenderModel.segments.liveHead],
    );
    const historyPlanItems = useMemo(
      () => effectiveStreamItems.filter(isNativePlanItem),
      [effectiveStreamItems],
    );
    const livePlanItems = useMemo(
      () =>
        effectiveStreamHead?.some(isNativePlanItem)
          ? effectiveStreamHead.filter(isNativePlanItem)
          : EMPTY_STREAM_HEAD,
      [effectiveStreamHead],
    );
    const renderedPlanItemIds = useMemo(
      () =>
        historyWindowStart > 0
          ? new Set(
              [...baseRenderModel.history.filter(isNativePlanItem), ...livePlanItems].map(
                (item) => item.id,
              ),
            )
          : undefined,
      [baseRenderModel.history, historyWindowStart, livePlanItems],
    );
    const planPermissionPlacement = useMemo(
      () =>
        placePlanPermissions(
          [...historyPlanItems, ...livePlanItems],
          ownPendingPermissionItems,
          renderedPlanItemIds,
        ),
      [historyPlanItems, livePlanItems, ownPendingPermissionItems, renderedPlanItemIds],
    );
    const chatOutline = useChatOutline({
      agentId,
      serverId: resolvedServerId,
      timelineEpoch,
      tail: effectiveStreamItems,
      head: effectiveStreamHead,
      enabled:
        supportsChatOutline && chatOutlineEnabled && isAuthoritativeHistoryReady && !readOnly,
      viewportRef,
      onJumpError: handleTimelineHistoryLoadError,
      visibleItemIds: visibleHistoryItemIds,
      revealLoadedItem: revealLoadedHistory,
    });
    const newerFetchInFlight = useRef(false);
    const previousReadingIndex = useRef(-1);
    const reportReadingPosition = useStableEvent((rowId: string | null) => {
      chatOutline.reportReadingPosition(rowId);
      if (!isActive) return;
      setAgentTimelineReadingPosition(resolvedServerId, agentId, rowId);
      const index = rowId ? effectiveStreamItems.findIndex((item) => item.id === rowId) : -1;
      const movingForward = index > previousReadingIndex.current;
      previousReadingIndex.current = index;
      if (!movingForward || newerFetchInFlight.current || remoteIsLoadingOlder) return;
      const cursor = useSessionStore
        .getState()
        .sessions[resolvedServerId]?.agentTimelineCursor.get(agentId);
      if (!cursor) return;
      const position = effectiveStreamItems[index]?.timelineCursor;
      const island = position
        ? cursor.retainedRanges?.find(
            (range) => position.seq >= range.startSeq && position.seq <= range.endSeq,
          )
        : undefined;
      const islandEnd = island
        ? effectiveStreamItems.findLastIndex(
            (item) =>
              item.timelineCursor?.epoch === cursor.epoch &&
              item.timelineCursor.seq <= island.endSeq,
          )
        : -1;
      const fillingGap = island !== undefined && index >= islandEnd - 8;
      if (!fillingGap && (index < effectiveStreamItems.length - 8 || !isTimelineDetached)) return;
      newerFetchInFlight.current = true;
      void getHostRuntimeStore()
        .fetchAgentTimeline(resolvedServerId, agentId, {
          direction: "after",
          cursor: {
            epoch: cursor.epoch,
            seq: fillingGap ? island!.endSeq : cursor.endSeq,
            contentVersion: cursor.contentVersion,
          },
          limit: TIMELINE_FETCH_PAGE_SIZE,
          projection: "projected",
          ...(fillingGap ? { mergeWindow: true } : {}),
        })
        .catch(handleTimelineHistoryLoadError)
        .finally(() => {
          newerFetchInFlight.current = false;
        });
    });
    const reportVisibleHistoryItems = useStableEvent((rowIds: readonly string[]) => {
      const ids = new Set(rowIds);
      for (const id of rowIds) {
        const tools = projectedToolCalls.groupsByHostId.get(id);
        if (tools) for (const call of tools.run.calls) ids.add(call.id);
        const activities = projectedActivity.groupsByHostId.get(id);
        if (activities) for (const item of activities.items) ids.add(item.id);
      }
      setAgentTimelineVisibleItems(resolvedServerId, agentId, [...ids]);
    });

    useImperativeHandle(
      ref,
      () => ({
        scrollToBottom(reason = "jump-to-bottom") {
          viewportRef.current?.scrollToBottom(reason);
        },
        prepareForViewportChange() {
          viewportRef.current?.prepareForViewportChange();
        },
      }),
      [],
    );

    const scrollToBottom = useCallback(() => {
      if (!isTimelineDetached) {
        viewportRef.current?.scrollToBottom("jump-to-bottom");
        return;
      }
      void returnToTimelineTail({
        fetchTail: () =>
          getHostRuntimeStore().fetchAgentTimeline(resolvedServerId, agentId, {
            ...planTimelineTailFetch(),
          }),
        scrollToBottom: () => viewportRef.current?.scrollToBottom("jump-to-bottom"),
        onError: handleTimelineHistoryLoadError,
      });
    }, [agentId, handleTimelineHistoryLoadError, isTimelineDetached, resolvedServerId]);

    const setInlineDetailsExpanded = useCallback(
      (itemId: string, expanded: boolean) => {
        if (!streamRenderStrategy.shouldDisableParentScrollOnInlineDetailsExpansion()) {
          return;
        }
        setExpandedInlineToolCallIds((previous) => {
          const next = new Set(previous);
          if (expanded) {
            next.add(itemId);
          } else {
            next.delete(itemId);
          }
          return next;
        });
      },
      [streamRenderStrategy],
    );

    const setToolCallGroupExpanded = useCallback((groupId: string, expanded: boolean) => {
      setExpandedToolCallGroupIds((previous) => {
        const next = new Set(previous);
        if (expanded) {
          next.add(groupId);
        } else {
          next.delete(groupId);
        }
        return next;
      });
    }, []);
    const setActivityGroupExpanded = useCallback((groupId: string, expanded: boolean) => {
      setExpandedActivityGroupIds((previous) => {
        const next = new Set(previous);
        if (expanded) {
          next.add(groupId);
        } else {
          next.delete(groupId);
        }
        return next;
      });
    }, []);

    const renderUserMessageItem = useCallback(
      (layoutItem: StreamLayoutItem, item: Extract<StreamItem, { kind: "user_message" }>) => {
        return (
          <UserMessage
            id={item.id}
            clientMessageId={item.clientMessageId}
            rewindStatus={item.rewindStatus}
            serverId={resolvedServerId}
            agentId={agentId}
            messageId={item.messageId}
            message={item.text}
            images={item.images}
            attachments={item.attachments}
            timestamp={item.timestamp.getTime()}
            capabilities={context.capabilities}
            client={client}
            isFirstInGroup={layoutItem.isFirstInUserGroup}
            isLastInGroup={layoutItem.isLastInUserGroup}
            isPending={
              item.clientMessageId !== undefined &&
              pendingClientMessageIds.has(item.clientMessageId)
            }
          />
        );
      },
      [context.capabilities, agentId, client, pendingClientMessageIds, resolvedServerId],
    );

    const renderAssistantMessageItem = useCallback(
      (layoutItem: StreamLayoutItem, item: Extract<StreamItem, { kind: "assistant_message" }>) => {
        if (isLaunchCompletionItem(item)) {
          return (
            <LaunchCompletionView item={item} isLastInSequence={layoutItem.isLastInToolSequence} />
          );
        }
        const authenticationError = classifyAuthenticationError(item.text);
        if (authenticationError) {
          return (
            <AuthenticationErrorMessage
              error={authenticationError}
              spacing={layoutItem.assistantSpacing}
            />
          );
        }
        const isPlan =
          context.provider !== undefined &&
          context.provider !== "omp" &&
          item.presentation === "plan";
        const message = (
          <AssistantMessage
            occurrenceKey={createAssistantImageOccurrenceKey({ agentId, itemId: item.id })}
            message={item.text}
            typographer={item.customMessage === undefined}
            timestamp={item.timestamp.getTime()}
            workspaceRoot={workspaceRoot}
            serverId={resolvedServerId}
            client={client}
            spacing={isPlan ? "compactBoth" : layoutItem.assistantSpacing}
            markdownVariant={isPlan ? "plan" : "conversation"}
            phase={layoutItem.phase}
          />
        );
        const renderedMessage = isPlan ? (
          <PlanCard testID="timeline-plan-card" disableOuterSpacing>
            {message}
          </PlanCard>
        ) : (
          message
        );

        return (
          <AssistantFileLinkResolverProvider
            client={client}
            serverId={resolvedServerId}
            workspaceRoot={workspaceRoot}
            onOpenWorkspaceFile={handleInlinePathPress}
            toast={toast}
          >
            {renderedMessage}
          </AssistantFileLinkResolverProvider>
        );
      },
      [
        agentId,
        client,
        context.provider,
        handleInlinePathPress,
        resolvedServerId,
        toast,
        workspaceRoot,
      ],
    );

    const renderNativePlanItem = useCallback(
      (item: NativePlanItem) => {
        const number = planPermissionPlacement.planNumberByItemId.get(item.id);
        if (number === undefined) {
          throw new Error(`Missing plan number for timeline item ${item.id}`);
        }
        const permission = planPermissionPlacement.permissionByItemId.get(item.id);
        const text = item.payload.data.detail.text;
        if (permission) {
          return (
            <PermissionRequestCard
              key={permission.key}
              serverId={resolvedServerId}
              permission={permission}
              client={client}
              planNumber={number}
              timelinePlanText={text}
            />
          );
        }
        return (
          <PlanCard
            title={t("agentStream.permission.numberedPlan", { number })}
            text={text}
            testID="timeline-plan-card"
            disableOuterSpacing
          />
        );
      },
      [client, planPermissionPlacement, resolvedServerId, t],
    );

    const renderThoughtItem = useCallback(
      (layoutItem: StreamLayoutItem, item: Extract<StreamItem, { kind: "thought" }>) => {
        return (
          <ToolCallSlot
            itemId={item.id}
            onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
            toolName="thinking"
            args={item.text}
            status={item.status === "ready" ? "completed" : "executing"}
            isLastInSequence={layoutItem.isLastInToolSequence}
            defaultExpanded={autoExpandReasoning}
            forceInline={autoExpandReasoning}
          />
        );
      },
      [autoExpandReasoning, setInlineDetailsExpanded],
    );

    const renderSingleToolCallItem = useCallback(
      (
        item: Extract<StreamItem, { kind: "tool_call" }>,
        isLastInSequence: boolean,
        maxDetailHeight?: number,
      ) => {
        const { payload } = item;

        if (payload.source === "agent") {
          const data = payload.data;

          const toolCall = (
            <ToolCallSlot
              itemId={item.id}
              onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
              toolName={data.name}
              error={data.error}
              status={data.status}
              detail={data.detail}
              cwd={context.cwd}
              metadata={data.metadata}
              isLastInSequence={isLastInSequence}
              onOpenFileTarget={handleFilePreviewOpen}
              maxDetailHeight={maxDetailHeight}
            />
          );
          const preview =
            data.status === "completed" && data.detail.type === "plain_text"
              ? data.detail.preview
              : undefined;
          if (!preview || duplicateToolImagePreviewIds.has(item.id)) {
            return toolCall;
          }
          return (
            <>
              {toolCall}
              <AssistantMarkdownImage
                source={preview.source}
                occurrenceKey={createAssistantImageOccurrenceKey({
                  agentId,
                  itemId: `${item.id}:tool-preview`,
                })}
                alt={preview.alt}
                hasLeadingContent
                client={client}
                workspaceRoot={workspaceRoot}
                serverId={resolvedServerId}
              />
            </>
          );
        }

        const data = payload.data;
        return (
          <ToolCallSlot
            itemId={item.id}
            onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
            toolName={data.toolName}
            args={data.arguments}
            result={data.result}
            status={data.status}
            isLastInSequence={isLastInSequence}
            onOpenFileTarget={handleFilePreviewOpen}
            maxDetailHeight={maxDetailHeight}
          />
        );
      },
      [
        agentId,
        client,
        context.cwd,
        duplicateToolImagePreviewIds,
        handleFilePreviewOpen,
        resolvedServerId,
        setInlineDetailsExpanded,
        workspaceRoot,
      ],
    );

    const renderToolCallItem = useCallback(
      (layoutItem: StreamLayoutItem, item: Extract<StreamItem, { kind: "tool_call" }>) => {
        const group = projectedToolCalls.groupsByHostId.get(item.id);
        if (!group) {
          return renderSingleToolCallItem(item, layoutItem.isLastInToolSequence);
        }
        const expanded = expandedToolCallGroupIds.has(group.run.id);
        return (
          <OverviewToolCallGroupView
            group={group}
            expanded={expanded}
            isLastInSequence={layoutItem.isLastInToolSequence}
            onExpandedChange={setToolCallGroupExpanded}
          >
            {expanded
              ? group.run.calls.map((call, index) => (
                  <React.Fragment key={call.id}>
                    {renderSingleToolCallItem(
                      call,
                      index === group.run.calls.length - 1,
                      GROUPED_TOOL_CALL_DETAIL_MAX_HEIGHT,
                    )}
                  </React.Fragment>
                ))
              : null}
          </OverviewToolCallGroupView>
        );
      },
      [
        projectedToolCalls.groupsByHostId,
        expandedToolCallGroupIds,
        renderSingleToolCallItem,
        setToolCallGroupExpanded,
      ],
    );
    const renderActivityGroupItem = useCallback(
      (layoutItem: StreamLayoutItem, group: AgentActivityGroup) => {
        const expanded = expandedActivityGroupIds.has(group.id);
        return (
          <AgentActivityGroupView
            group={group}
            expanded={expanded}
            isLastInSequence={layoutItem.isLastInToolSequence}
            onExpandedChange={setActivityGroupExpanded}
          >
            {expanded
              ? group.items.map((activityItem, index) => {
                  const childLayoutItem = {
                    ...layoutItem,
                    item: activityItem,
                    isLastInToolSequence: index === group.items.length - 1,
                  };
                  return (
                    <React.Fragment key={activityItem.id}>
                      {activityItem.kind === "thought"
                        ? renderThoughtItem(childLayoutItem, activityItem)
                        : activityItem.kind === "tool_call"
                          ? renderToolCallItem(childLayoutItem, activityItem)
                          : renderAssistantMessageItem(childLayoutItem, activityItem)}
                    </React.Fragment>
                  );
                })
              : null}
          </AgentActivityGroupView>
        );
      },
      [
        expandedActivityGroupIds,
        renderThoughtItem,
        renderToolCallItem,
        renderAssistantMessageItem,
        setActivityGroupExpanded,
      ],
    );

    const renderStreamItemContent = useCallback(
      (layoutItem: StreamLayoutItem) => {
        const item = layoutItem.item;
        const activityGroup = projectedActivity.groupsByHostId.get(item.id);
        if (activityGroup) {
          return renderActivityGroupItem(layoutItem, activityGroup);
        }
        switch (item.kind) {
          case "user_message":
            return renderUserMessageItem(layoutItem, item);

          case "assistant_message":
            return renderAssistantMessageItem(layoutItem, item);

          case "thought":
            return renderThoughtItem(layoutItem, item);

          case "tool_call":
            return isNativePlanItem(item)
              ? renderNativePlanItem(item)
              : renderToolCallItem(layoutItem, item);

          case "activity_log":
            return (
              <ActivityLog
                type={item.activityType}
                message={item.message}
                timestamp={item.timestamp.getTime()}
                metadata={item.metadata}
              />
            );

          case "system_notice":
            return (
              <SystemNotice
                notice={item.notice}
                modelId={item.modelId}
                thinkingOptionId={item.thinkingOptionId}
              />
            );

          case "todo_list":
            return <TodoListCard items={item.items} activity={item.activity} />;

          case "compaction":
            return (
              <CompactionMarker
                status={item.status}
                trigger={item.trigger}
                preTokens={item.preTokens}
              />
            );

          default:
            return null;
        }
      },
      [
        projectedActivity.groupsByHostId,
        renderActivityGroupItem,
        renderUserMessageItem,
        renderAssistantMessageItem,
        renderThoughtItem,
        renderNativePlanItem,
        renderToolCallItem,
      ],
    );

    const bottomTurnFooterHost = streamLayout.auxiliaryTurnFooter;

    // Footer usage is tied to this turn or its own replayed native metadata,
    // never the session's aggregate lastUsage.
    const bottomTurnTokenStats = useMemo(
      () =>
        isTurnActive || !bottomTurnFooterHost
          ? null
          : resolveTurnTokenStatsForHost({
              host: bottomTurnFooterHost,
              usageMap: agentTurnUsageMap,
            }),
      [isTurnActive, bottomTurnFooterHost, agentTurnUsageMap],
    );
    const resolveTurnTokenStats = useCallback(
      (host: TurnFooterHost) =>
        resolveTurnTokenStatsForHost({
          host,
          usageMap: agentTurnUsageMap,
        }),
      [agentTurnUsageMap],
    );
    const resolveTurnMetricProps = useCallback(
      (host: TurnFooterHost): PluginTurnMetricProps => {
        const turnId = resolveHostTurnId(host);
        const replayed = host.items[host.startIndex];
        return {
          hostId: resolvedServerId,
          agentId,
          turnId,
          visible: isActive,
          active: false,
          cancelling: false,
          recordedUsage: turnId === null ? null : (agentTurnUsageMap?.get(turnId) ?? null),
          replayedUsage:
            replayed?.kind === "assistant_message" ? (replayed.nativeUsage ?? null) : null,
        };
      },
      [resolvedServerId, agentId, isActive, agentTurnUsageMap],
    );
    const bottomTurnMetricProps = useMemo<PluginTurnMetricProps>(
      () =>
        bottomTurnFooterHost && !isTurnActive
          ? resolveTurnMetricProps(bottomTurnFooterHost)
          : {
              hostId: resolvedServerId,
              agentId,
              turnId: effectiveTurnPresentation.turnId,
              visible: isActive,
              active: isTurnActive,
              cancelling: effectiveTurnPresentation.isCancelling,
              recordedUsage: effectiveTurnPresentation.turnId
                ? (agentTurnUsageMap?.get(effectiveTurnPresentation.turnId) ?? null)
                : null,
              replayedUsage: null,
            },
      [
        bottomTurnFooterHost,
        isTurnActive,
        resolveTurnMetricProps,
        resolvedServerId,
        agentId,
        effectiveTurnPresentation,
        isActive,
        agentTurnUsageMap,
      ],
    );

    const renderStreamItem = useCallback(
      (layoutItem: StreamLayoutItem) => {
        const content = renderStreamItemContent(layoutItem);
        return renderStreamItemWithTurnFooter({
          content,
          layoutItem,
          strategy: streamRenderStrategy,
          supportsTimelineCursor: supportsAgentForkContextCursor,
          resolveTurnTokenStats: resolveTurnTokenStats,
          resolveTurnMetricProps,
          onForkAssistantTurn: readOnly ? undefined : handleForkAssistantTurn,
        });
      },
      [
        handleForkAssistantTurn,
        readOnly,
        renderStreamItemContent,
        resolveTurnTokenStats,
        resolveTurnMetricProps,
        streamRenderStrategy,
        supportsAgentForkContextCursor,
      ],
    );

    const pendingPermissionsNode = useMemo(
      () =>
        renderPendingPermissionsNode({
          serverId: resolvedServerId,
          pendingPermissions: pendingPermissionItems.filter(
            (permission) => !planPermissionPlacement.embeddedPermissionKeys.has(permission.key),
          ),
          client,
          standalonePlanNumbers: planPermissionPlacement.standalonePlanNumberByPermissionKey,
          invitedPermissionSources,
        }),
      [
        client,
        invitedPermissionSources,
        pendingPermissionItems,
        planPermissionPlacement,
        resolvedServerId,
      ],
    );
    const turnFooterNode = useMemo(
      () =>
        isTurnActive || bottomTurnFooterHost ? (
          <TurnFooter
            isRunning={isTurnActive}
            inFlightTurnStartedAt={baseRenderModel.turnTiming.runningStartedAt}
            metricProps={bottomTurnMetricProps}
            workingMessage={workingMessage ?? undefined}
            host={bottomTurnFooterHost}
            strategy={streamRenderStrategy}
            supportsTimelineCursor={supportsAgentForkContextCursor}
            turnTokenStats={bottomTurnTokenStats}
            onOpenFile={handleFilePreviewOpen}
            workspaceRoot={workspaceRoot}
            localDaemon={localDaemon}
            onRestoreFile={readOnly ? undefined : handleRestoreDeletedFile}
            onForkAssistantTurn={readOnly ? undefined : handleForkAssistantTurn}
          />
        ) : null,
      [
        handleForkAssistantTurn,
        handleFilePreviewOpen,
        workspaceRoot,
        localDaemon,
        handleRestoreDeletedFile,
        readOnly,
        isTurnActive,
        baseRenderModel.turnTiming.runningStartedAt,
        bottomTurnMetricProps,
        workingMessage,
        bottomTurnFooterHost,
        bottomTurnTokenStats,
        streamRenderStrategy,
        supportsAgentForkContextCursor,
      ],
    );
    const renderModel = useMemo<AgentStreamRenderModel>(() => {
      return {
        ...baseRenderModel,
        boundary: baseRenderModel.boundary,
        auxiliary: {
          pendingPermissions: pendingPermissionsNode,
          turnFooter: turnFooterNode,
        },
      };
    }, [baseRenderModel, pendingPermissionsNode, turnFooterNode]);

    const emptyStateStyle = useMemo(() => [stylesheet.emptyState, stylesheet.contentWrapper], []);
    const scrollToBottomContainerStyle = useMemo(
      () => [
        stylesheet.scrollToBottomContainer,
        { bottom: resolveBottomOverlayControlOffset(bottomOverlayControlClearance) },
      ],
      [bottomOverlayControlClearance],
    );
    const listEmptyComponent = useMemo(
      () =>
        renderListEmptyComponent({
          renderModel,
          emptyStateStyle,
          emptyText: emptyText ?? t("agentStream.empty"),
        }),
      [emptyText, renderModel, emptyStateStyle, t],
    );

    const { boundary, auxiliary } = renderModel;

    const layoutHistoryItemById = useMemo(() => {
      const itemById = new Map<string, StreamLayoutItem>();
      for (const item of streamLayout.history) {
        itemById.set(item.item.id, item);
      }
      return itemById;
    }, [streamLayout.history]);

    const layoutLiveHeadItemById = useMemo(() => {
      const itemById = new Map<string, StreamLayoutItem>();
      for (const item of streamLayout.liveHead) {
        itemById.set(item.item.id, item);
      }
      return itemById;
    }, [streamLayout.liveHead]);

    const renderHistoryRow = useCallback(
      (item: StreamItem) =>
        renderHistoryStreamItem({
          item,
          layoutItemById: layoutHistoryItemById,
          renderStreamItem,
        }),
      [layoutHistoryItemById, renderStreamItem],
    );

    const renderHistoryVirtualizedRow = useCallback<
      StreamSegmentRenderers["renderHistoryVirtualizedRow"]
    >((item) => renderHistoryRow(item), [renderHistoryRow]);
    const renderHistoryMountedRow = useCallback<StreamSegmentRenderers["renderHistoryMountedRow"]>(
      (item) => renderHistoryRow(item),
      [renderHistoryRow],
    );
    const renderLiveHeadRow = useCallback<StreamSegmentRenderers["renderLiveHeadRow"]>(
      (item: StreamItem) =>
        renderLiveHeadStreamItem({
          item,
          layoutItemById: layoutLiveHeadItemById,
          renderStreamItem,
        }),
      [layoutLiveHeadItemById, renderStreamItem],
    );
    const renderLiveAuxiliary = useCallback<StreamSegmentRenderers["renderLiveAuxiliary"]>(() => {
      const existingTailSpacing =
        auxiliary.turnFooter && !auxiliary.pendingPermissions ? TURN_FOOTER_BOTTOM_SPACING : 0;
      const bottomOverlayInset = resolveBottomOverlayTailInset({
        requiredTailClearance: bottomOverlayTailClearance,
        existingTailSpacing,
      });
      return renderLiveAuxiliaryNode({
        pendingPermissions: auxiliary.pendingPermissions,
        turnFooter: auxiliary.turnFooter,
        sendStatus,
        bottomOverlayInset,
      });
    }, [
      auxiliary.pendingPermissions,
      auxiliary.turnFooter,
      sendStatus,
      bottomOverlayTailClearance,
    ]);

    const renderers = useMemo<StreamSegmentRenderers>(
      () => ({
        renderHistoryVirtualizedRow,
        renderHistoryMountedRow,
        renderLiveHeadRow,
        renderLiveAuxiliary,
      }),
      [
        renderHistoryVirtualizedRow,
        renderHistoryMountedRow,
        renderLiveHeadRow,
        renderLiveAuxiliary,
      ],
    );

    const streamScrollEnabled =
      !streamRenderStrategy.shouldDisableParentScrollOnInlineDetailsExpansion() ||
      expandedInlineToolCallIds.size === 0;
    const historyContentRevisionById = useMemo(
      () => ({
        has: (id: string) =>
          projectedToolCalls.historyGroupUpdatesByHostId.has(id) ||
          projectedActivity.historyGroupUpdatesByHostId.has(id) ||
          // Permission changes also update existing native list rows after the review is resolved.
          planPermissionPlacement.planNumberByItemId.has(id),
      }),
      [
        planPermissionPlacement,
        projectedActivity.historyGroupUpdatesByHostId,
        projectedToolCalls.historyGroupUpdatesByHostId,
      ],
    );
    const historyDisplayState = useMemo(
      () => new Set([...expandedActivityGroupIds, ...expandedToolCallGroupIds]),
      [expandedActivityGroupIds, expandedToolCallGroupIds],
    );
    const liveHeadRowRevision = useMemo(
      () => ({ historyDisplayState, planPermissionPlacement }),
      [historyDisplayState, planPermissionPlacement],
    );
    const historyRowRevision = useMemo(
      () => ({
        contentById: historyContentRevisionById,
        displayStateById: historyDisplayState,
        globalDisplayState: isMobile,
      }),
      [historyContentRevisionById, historyDisplayState, isMobile],
    );

    return (
      <ToolCallSheetProvider>
        <AssistantSelectionCopySurface style={stylesheet.container}>
          <MessageOuterSpacingProvider disableOuterSpacing>
            {streamRenderStrategy.render({
              agentId,
              segments: renderModel.segments,
              historyRowRevision,
              liveHeadRowRevision,
              boundary,
              renderers,
              listEmptyComponent,
              viewportRef,
              routeBottomAnchorRequest,
              isAuthoritativeHistoryReady,
              onNearBottomChange: setIsNearBottom,
              onReadingPositionChange: reportReadingPosition,
              onVisibleHistoryItemsChange: reportVisibleHistoryItems,
              onNearHistoryStart: loadOlder,
              isLoadingOlderHistory: isLoadingOlder,
              hasOlderHistory: hasOlder,
              olderHistoryProgressKey: progressKey,
              scrollEnabled: streamScrollEnabled,
              listStyle: stylesheet.list,
              baseListContentContainerStyle: stylesheet.listContentContainer,
              forwardListContentContainerStyle: stylesheet.forwardListContentContainer,
            })}
          </MessageOuterSpacingProvider>
          <ChatOutlineRail
            prompts={chatOutline.prompts}
            activePrompt={chatOutline.activePrompt}
            onJumpToPrompt={chatOutline.jumpToPrompt}
          />
          {(!isNearBottom || isTimelineDetached) && (
            <View style={scrollToBottomContainerStyle} pointerEvents="box-none">
              <Animated.View entering={scrollIndicatorFadeIn} exiting={scrollIndicatorFadeOut}>
                <Pressable
                  style={stylesheet.scrollToBottomButton}
                  onPress={scrollToBottom}
                  accessibilityRole="button"
                  accessibilityLabel={t("agentStream.scrollToBottom")}
                  testID="scroll-to-bottom-button"
                >
                  <ChevronDown size={24} color={stylesheet.scrollToBottomIcon.color} />
                </Pressable>
              </Animated.View>
            </View>
          )}
        </AssistantSelectionCopySurface>
      </ToolCallSheetProvider>
    );
  },
);

function agentCapabilityFlagsEqual(
  left: AgentCapabilityFlags | undefined,
  right: AgentCapabilityFlags | undefined,
): boolean {
  return AGENT_CAPABILITY_FLAG_KEYS.every((key) => left?.[key] === right?.[key]);
}

function collectAgentProjectPlacementDiffs(
  left: AgentScreenAgent["projectPlacement"],
  right: AgentScreenAgent["projectPlacement"],
): string[] {
  const reasons: string[] = [];
  if (left?.checkout?.cwd !== right?.checkout?.cwd) {
    reasons.push("agent.projectPlacement.checkout.cwd");
  }
  if (left?.checkout?.isGit !== right?.checkout?.isGit) {
    reasons.push("agent.projectPlacement.checkout.isGit");
  }
  if (left?.projectName !== right?.projectName) {
    reasons.push("agent.projectPlacement.projectName");
  }
  if (left?.projectKey !== right?.projectKey) {
    reasons.push("agent.projectPlacement.projectKey");
  }
  return reasons;
}

function collectAgentSetupDiffs(left: AgentScreenAgent, right: AgentScreenAgent): string[] {
  const reasons: string[] = [];
  if (left.provider !== right.provider) reasons.push("agent.provider");
  if (left.currentModeId !== right.currentModeId) reasons.push("agent.currentModeId");
  if (left.model !== right.model) reasons.push("agent.model");
  if (left.thinkingOptionId !== right.thinkingOptionId) {
    reasons.push("agent.thinkingOptionId");
  }
  if (left.runtimeInfo?.modeId !== right.runtimeInfo?.modeId) {
    reasons.push("agent.runtimeInfo.modeId");
  }
  if (left.runtimeInfo?.model !== right.runtimeInfo?.model) {
    reasons.push("agent.runtimeInfo.model");
  }
  if (left.runtimeInfo?.thinkingOptionId !== right.runtimeInfo?.thinkingOptionId) {
    reasons.push("agent.runtimeInfo.thinkingOptionId");
  }
  if (left.features !== right.features) reasons.push("agent.features");
  return reasons;
}

function collectAgentScreenAgentDiffs(left: AgentScreenAgent, right: AgentScreenAgent): string[] {
  const reasons: string[] = [];
  if (left.serverId !== right.serverId) reasons.push("agent.serverId");
  if (left.id !== right.id) reasons.push("agent.id");
  if (left.workspaceId !== right.workspaceId) reasons.push("agent.workspaceId");
  if (left.status !== right.status) reasons.push("agent.status");
  if (left.cwd !== right.cwd) reasons.push("agent.cwd");
  if (!agentCapabilityFlagsEqual(left.capabilities, right.capabilities)) {
    reasons.push("agent.capabilities");
  }
  if (left.lastError !== right.lastError) reasons.push("agent.lastError");
  reasons.push(...collectAgentSetupDiffs(left, right));
  reasons.push(...collectAgentProjectPlacementDiffs(left.projectPlacement, right.projectPlacement));
  return reasons;
}

function bottomAnchorRouteRequestsEqual(
  left: BottomAnchorRouteRequest | null | undefined,
  right: BottomAnchorRouteRequest | null | undefined,
): boolean {
  return (
    left?.agentId === right?.agentId &&
    left?.reason === right?.reason &&
    left?.requestKey === right?.requestKey
  );
}

function historyPaginationPropsEqual(
  left: AgentStreamViewProps["historyPagination"],
  right: AgentStreamViewProps["historyPagination"],
): boolean {
  return (
    left?.hasOlder === right?.hasOlder &&
    left?.isLoadingOlder === right?.isLoadingOlder &&
    left?.progressKey === right?.progressKey &&
    left?.onLoadOlder === right?.onLoadOlder
  );
}

function agentStreamViewPropsEqual(
  left: AgentStreamViewProps,
  right: AgentStreamViewProps,
): boolean {
  const reasons: string[] = [];
  if (left.agentId !== right.agentId) reasons.push("agentId");
  if (left.serverId !== right.serverId) reasons.push("serverId");
  reasons.push(...collectAgentScreenAgentDiffs(left.context, right.context));
  if (left.streamItems !== right.streamItems) reasons.push("streamItems");
  if (left.streamHead !== right.streamHead) reasons.push("streamHead");
  if (left.pendingPermissions !== right.pendingPermissions) reasons.push("pendingPermissions");
  if (left.invitedPermissionSources !== right.invitedPermissionSources) {
    reasons.push("invitedPermissionSources");
  }
  if (left.pendingMessageSubmissions !== right.pendingMessageSubmissions) {
    reasons.push("pendingMessageSubmissions");
  }
  if (left.sendStatus !== right.sendStatus) reasons.push("sendStatus");
  if (left.turnPresentation !== right.turnPresentation) reasons.push("turnPresentation");
  if (
    !bottomAnchorRouteRequestsEqual(left.routeBottomAnchorRequest, right.routeBottomAnchorRequest)
  ) {
    reasons.push("routeBottomAnchorRequest");
  }
  if (left.isAuthoritativeHistoryReady !== right.isAuthoritativeHistoryReady) {
    reasons.push("isAuthoritativeHistoryReady");
  }
  if (left.toast !== right.toast) reasons.push("toast");
  if (left.onOpenWorkspaceFile !== right.onOpenWorkspaceFile) reasons.push("onOpenWorkspaceFile");
  if (left.readOnly !== right.readOnly) reasons.push("readOnly");
  if (left.emptyText !== right.emptyText) reasons.push("emptyText");
  if (!historyPaginationPropsEqual(left.historyPagination, right.historyPagination)) {
    reasons.push("historyPagination");
  }
  recordRenderProfileReasons(`AgentStreamView:${right.agentId}`, reasons);
  return reasons.length === 0;
}

export const AgentStreamView = memo(AgentStreamViewComponent, agentStreamViewPropsEqual);
AgentStreamView.displayName = "AgentStreamView";

interface ToolCallSlotProps extends Omit<
  ComponentProps<typeof ToolCall>,
  "onInlineDetailsExpandedChange"
> {
  itemId: string;
  onInlineDetailsExpandedChangeByItemId: (itemId: string, expanded: boolean) => void;
}

function ToolCallSlot({
  itemId,
  onInlineDetailsExpandedChangeByItemId,
  ...rest
}: ToolCallSlotProps) {
  const handleExpandedChange = useCallback(
    (expanded: boolean) => onInlineDetailsExpandedChangeByItemId(itemId, expanded),
    [onInlineDetailsExpandedChangeByItemId, itemId],
  );
  return <ToolCall {...rest} onInlineDetailsExpandedChange={handleExpandedChange} />;
}

interface PermissionActionButtonProps {
  action: AgentPermissionAction;
  isRespondingAction: boolean;
  isResponding: boolean;
  isPrimary: boolean;
  Icon: typeof Check;
  testID: string;
  onPress: (action: AgentPermissionAction) => void;
}

function PermissionActionButton({
  action,
  isRespondingAction,
  isResponding,
  isPrimary,
  Icon,
  testID,
  onPress,
}: PermissionActionButtonProps) {
  const handlePress = useCallback(() => onPress(action), [onPress, action]);
  let variant: ComponentProps<typeof Button>["variant"] = "outline";
  if (isPrimary) {
    variant = "default";
  } else if (action.variant === "danger") {
    variant = "destructive";
  }
  return (
    <Button
      accessibilityRole="button"
      testID={testID}
      variant={variant}
      size="sm"
      leftIcon={Icon}
      loading={isRespondingAction}
      onPress={handlePress}
      disabled={isResponding}
    >
      {action.label}
    </Button>
  );
}

function PermissionRequestCard({
  serverId,
  permission,
  client,
  planNumber,
  timelinePlanText,
  workerName,
}: {
  serverId: string;
  permission: PendingPermission;
  client: DaemonClient | null;
  planNumber?: number;
  timelinePlanText?: string;
  workerName?: string;
}) {
  const { t } = useTranslation();
  const isMobile = useIsCompactFormFactor();

  const { request } = permission;
  const isPlanRequest = request.kind === "plan";
  const isTeamApproval =
    workerName !== undefined &&
    request.kind === "tool" &&
    request.metadata?.toolApproval === "omp_rpc_ui_tool_approval";
  const title =
    planNumber !== undefined
      ? t("agentStream.permission.numberedPlan", { number: planNumber })
      : isPlanRequest
        ? t("agentStream.permission.plan")
        : (request.title ?? request.name ?? t("agentStream.permission.required"));
  const description = request.description ?? "";
  const resolvedToolCallDetail = useMemo(
    () =>
      isTeamApproval
        ? null
        : (request.detail ?? {
            type: "unknown" as const,
            input: request.input ?? null,
            output: null,
          }),
    [isTeamApproval, request.detail, request.input],
  );
  const resolvedActions = useMemo((): AgentPermissionAction[] => {
    if (request.kind === "question") {
      return [];
    }
    if (Array.isArray(request.actions) && request.actions.length > 0) {
      return request.actions.map((action) => {
        if (isTeamApproval) {
          return {
            ...action,
            label:
              action.behavior === "allow"
                ? t("teamTrack.toolApproval.allowOnce")
                : t("agentStream.permission.deny"),
          };
        }
        if (!isPlanRequest) {
          return action;
        }
        if (action.behavior === "allow") {
          return { ...action, label: t("agentStream.permission.implement") };
        }
        if (action.id === "continue-planning") {
          return { ...action, label: t("agentStream.permission.continuePlanning") };
        }
        return action;
      });
    }
    return [
      {
        id: isTeamApproval ? "deny" : "reject",
        label: t("agentStream.permission.deny"),
        behavior: "deny",
        variant: "danger",
        intent: "dismiss",
      },
      {
        id: isTeamApproval ? "approve" : "accept",
        label: t(
          isPlanRequest
            ? "agentStream.permission.implement"
            : isTeamApproval
              ? "teamTrack.toolApproval.allowOnce"
              : "agentStream.permission.accept",
        ),
        behavior: "allow",
        variant: "primary",
      },
    ];
  }, [isPlanRequest, isTeamApproval, request, t]);

  const planMarkdown = useMemo(() => {
    if (!isPlanRequest) return undefined;
    if (timelinePlanText !== undefined) return timelinePlanText;
    if (planNumber === undefined && typeof request.metadata?.planText === "string") {
      return request.metadata.planText;
    }
    const candidate = request.input?.plan;
    return typeof candidate === "string" ? candidate : undefined;
  }, [isPlanRequest, planNumber, request, timelinePlanText]);

  const permissionMutation = useMutation({
    mutationFn: async (input: {
      agentId: string;
      requestId: string;
      response: AgentPermissionResponse;
    }) => {
      if (!client) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      return client.respondToPermissionAndWait(
        input.agentId,
        input.requestId,
        input.response,
        15000,
      );
    },
  });
  const {
    reset: resetPermissionMutation,
    mutateAsync: respondToPermission,
    isPending: isResponding,
    error: responseError,
  } = permissionMutation;

  const [respondingActionId, setRespondingActionId] = useState<string | null>(null);

  useEffect(() => {
    resetPermissionMutation();
    setRespondingActionId(null);
  }, [permission.request.id, resetPermissionMutation]);
  const handleResponse = useCallback(
    (response: AgentPermissionResponse) =>
      respondToPermission({
        agentId: permission.agentId,
        requestId: permission.request.id,
        response,
      }),
    [permission.agentId, permission.request.id, respondToPermission],
  );
  const handleActionPress = useCallback(
    (action: AgentPermissionAction) => {
      setRespondingActionId(action.id);
      const response: AgentPermissionResponse =
        action.behavior === "allow"
          ? {
              behavior: "allow",
              selectedActionId: action.id,
            }
          : {
              behavior: "deny",
              selectedActionId: action.id,
              message: "Denied by user",
            };
      void handleResponse(response)
        .catch((error) => {
          console.error("[PermissionRequestCard] Failed to respond to permission:", error);
        })
        .finally(() => {
          setRespondingActionId(null);
        });
    },
    [handleResponse],
  );

  const optionsContainerStyle = useMemo(
    () => [
      permissionStyles.optionsContainer,
      !isMobile && permissionStyles.optionsContainerDesktop,
    ],
    [isMobile],
  );

  if (request.kind === "question") {
    const question = (
      <QuestionFormCard
        serverId={serverId}
        permission={permission}
        onRespond={handleResponse}
        isResponding={isResponding}
      />
    );
    return workerName ? (
      <View testID={`team-worker-permission-${permission.agentId}`}>
        <Text style={permissionStyles.worker}>
          {t("teamTrack.approval.card", { name: workerName })}
        </Text>
        {question}
      </View>
    ) : (
      question
    );
  }

  const footer = (
    <>
      {!isPlanRequest && !isTeamApproval ? (
        <Text testID="permission-request-question" style={permissionStyles.question}>
          {t("agentStream.permission.question")}
        </Text>
      ) : null}
      {responseError ? (
        <Text testID="permission-request-error" style={permissionStyles.error}>
          {toErrorMessage(responseError)}
        </Text>
      ) : null}
      <View style={optionsContainerStyle}>
        {resolvedActions.map((action) => {
          const isPrimary = action.variant === "primary";
          const isRespondingAction = respondingActionId === action.id;
          const Icon = action.behavior === "allow" ? Check : X;
          let testID: string;
          if (planNumber !== undefined && action.id === "continue-planning") {
            testID = "permission-request-action-continue-planning";
          } else if (action.behavior === "deny") testID = "permission-request-deny";
          else if (action.id === "accept" || action.id === "implement")
            testID = "permission-request-accept";
          else testID = `permission-request-action-${action.id}`;

          return (
            <PermissionActionButton
              key={action.id}
              action={action}
              isRespondingAction={isRespondingAction}
              isResponding={isResponding}
              isPrimary={isPrimary}
              Icon={Icon}
              testID={testID}
              onPress={handleActionPress}
            />
          );
        })}
      </View>
    </>
  );

  if (isPlanRequest && planMarkdown !== undefined) {
    const status = isResponding ? t("common.states.loading") : t("agentStream.permission.required");
    return (
      <PlanCard
        title={title}
        description={planNumber === undefined ? description : undefined}
        status={planNumber === undefined ? status : undefined}
        text={planMarkdown}
        footer={footer}
        testID={timelinePlanText === undefined ? "permission-plan-card" : "timeline-plan-card"}
        disableOuterSpacing
      />
    );
  }

  if (isTeamApproval) {
    return (
      <View
        style={permissionStyles.container}
        testID={`team-worker-permission-${permission.agentId}`}
      >
        <TeamApprovalDetails key={request.id} request={request} workerName={workerName} />
        {footer}
      </View>
    );
  }

  return (
    <View
      style={permissionStyles.container}
      testID={workerName ? `team-worker-permission-${permission.agentId}` : undefined}
    >
      {workerName ? (
        <Text style={permissionStyles.worker}>
          {t("teamTrack.approval.card", { name: workerName })}
        </Text>
      ) : null}
      <Text style={permissionStyles.title}>{title}</Text>

      {description ? <Text style={permissionStyles.description}>{description}</Text> : null}

      {!isPlanRequest && resolvedToolCallDetail ? (
        <ToolCallDetailsContent detail={resolvedToolCallDetail} maxHeight={200} />
      ) : null}

      {footer}
    </View>
  );
}

// Restores a file the turn deleted via the daemon checkout session. Extracted
// from AgentStreamView to keep its complexity bounded.
async function restoreDeletedFile(input: {
  client: DaemonClient;
  cwd: string;
  filePath: string;
  toast: ToastApi | null | undefined;
  t: TFunction;
}): Promise<void> {
  const fileName =
    input.filePath.replace(/\\/g, "/").split("/").findLast(Boolean) ?? input.filePath;
  const failed = () =>
    input.toast?.error(input.t("agentStream.turnFileChanges.restoreFailed", { name: fileName }));
  try {
    const payload = await input.client.checkoutDiscardChanges(input.cwd, {
      paths: [toGitPathspec(input.filePath, input.cwd)],
    });
    if (payload.success) {
      input.toast?.show(input.t("agentStream.turnFileChanges.restoreSuccess", { name: fileName }), {
        variant: "success",
      });
    } else {
      input.toast?.error(
        payload.error?.message ??
          input.t("agentStream.turnFileChanges.restoreFailed", { name: fileName }),
      );
    }
  } catch {
    failed?.();
  }
}

// Replayed assistant metadata is cumulative for its own prompt slice. It lets a
// restored footer retain native timing without borrowing another turn's usage.
function resolveTurnTokenStatsForHost(input: {
  host: TurnFooterHost;
  usageMap: Map<string, AgentUsage> | null;
}) {
  const turnId = resolveHostTurnId(input.host);
  const recorded = turnId === null ? null : input.usageMap?.get(turnId);
  const replayed = input.host.items[input.host.startIndex];
  return deriveTurnTokenStats(
    recorded,
    replayed?.kind === "assistant_message" ? replayed.nativeUsage : null,
  );
}

// The footer host anchors on the turn's final assistant message, which newer
// daemons stamp with the canonical turnId. Older timelines only carry it on
// the turn's leading user_message, so walk back to the slice's own prompt.
function resolveHostTurnId(host: TurnFooterHost): string | null {
  const anchor = host.items[host.startIndex];
  if (anchor && typeof anchor.turnId === "string") {
    return anchor.turnId;
  }
  for (let index = Math.min(host.startIndex, host.items.length - 1); index >= 0; index -= 1) {
    const item = host.items[index];
    if (item.kind === "user_message" && typeof item.turnId === "string") {
      return item.turnId;
    }
  }
  return null;
}

const stylesheet = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  contentWrapper: {
    width: "100%",
    maxWidth: MAX_CONTENT_WIDTH,
    alignSelf: "center",
    paddingHorizontal: theme.spacing[2],
  },
  listContentContainer: {
    paddingVertical: 0,
    flexGrow: 1,
    paddingHorizontal: {
      xs: theme.spacing[3],
      md: theme.spacing[4],
    },
  },
  forwardListContentContainer: {
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[4],
  },
  list: {
    flex: 1,
  },
  streamItemWrapper: {
    width: "100%",
    maxWidth: MAX_CONTENT_WIDTH,
    alignSelf: "center",
    paddingHorizontal: theme.spacing[2],
  },
  emptyState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: theme.spacing[12],
  },
  permissionsContainer: {
    gap: theme.spacing[2],
  },
  listHeaderContent: {
    gap: theme.spacing[3],
  },
  syncingIndicator: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    paddingLeft: theme.spacing[2],
  },
  syncingIndicatorText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  invertedWrapper: {
    transform: [{ scaleY: -1 }],
    width: "100%",
  },
  emptyStateText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  scrollToBottomContainer: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
  },
  scrollToBottomButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: theme.colors.surface2,
    alignItems: "center",
    justifyContent: "center",
    ...theme.shadow.sm,
  },
  scrollToBottomIcon: {
    color: theme.colors.foreground,
  },
}));

const permissionStyles = StyleSheet.create((theme) => ({
  container: {
    marginVertical: theme.spacing[3],
    padding: theme.spacing[3],
    borderRadius: theme.spacing[2],
    borderWidth: 1,
    gap: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
  },
  worker: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  title: {
    fontSize: theme.fontSize.base,
    lineHeight: 22,
    color: theme.colors.foreground,
  },
  description: {
    fontSize: theme.fontSize.base,
    lineHeight: 20,
    color: theme.colors.foregroundMuted,
  },
  section: {
    gap: theme.spacing[2],
  },
  sectionTitle: {
    fontSize: theme.fontSize.sm,
  },
  question: {
    fontSize: theme.fontSize.base,
    marginTop: theme.spacing[1],
    marginBottom: theme.spacing[1],
    color: theme.colors.foregroundMuted,
  },
  error: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  optionsContainer: {
    gap: theme.spacing[2],
  },
  optionsContainerDesktop: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    alignItems: "center",
    width: "100%",
  },
}));

interface StreamItemWrapperProps {
  itemId: string;
  gapBelow: number;
  children: ReactNode;
}

function StreamItemWrapper({ gapBelow, children }: StreamItemWrapperProps) {
  const wrapperStyle = useMemo(
    () => [stylesheet.streamItemWrapper, { marginBottom: gapBelow }],
    [gapBelow],
  );
  return <View style={wrapperStyle}>{children}</View>;
}
