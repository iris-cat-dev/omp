import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { View, Text, StyleSheet as RNStyleSheet } from "react-native";
import type { TFunction } from "i18next";
import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
  memo,
  type ReactElement,
  type ReactNode,
} from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { getCurrentInterfaceLocale } from "@/i18n/i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useShallow } from "zustand/shallow";
import {
  Square,
  CircleDot,
  FileText,
  Folder,
  GitPullRequest,
  Image as ImageIcon,
  ClipboardPaste,
  Globe2,
  Monitor,
  Paperclip,
  Quote,
  ScanLine,
} from "lucide-react-native";
import * as Clipboard from "expo-clipboard";
import Animated from "react-native-reanimated";
import { FOOTER_HEIGHT, MAX_CONTENT_WIDTH } from "@/constants/layout";
import {
  AgentControls,
  DraftAgentControls,
  type DraftAgentControlsProps,
} from "@/composer/agent-controls";
import type { LiveTeamSetup } from "@/team/team-setup-form";
import { ContextWindowMeter } from "@/components/context-window-meter";
import { QueuedMessageTrack } from "@/composer/queued-message-track";
import { resolveModelBrowserProviderNamespaceId } from "@/composer/agent-controls/model-sheet-flow";
import { resolveTeamQuotaTargets } from "@/provider-usage/team-targets";
import { resolveOmpAccountFeatureSelection } from "@/components/omp-provider-accounts";
import { useImageAttachmentPicker } from "@/hooks/use-image-attachment-picker";
import { selectAgentTurnPresentation, useSessionStore } from "@/stores/session-store";
import {
  hasSelectedTeamWorkflowOption,
  WORKFLOW_LOCALE_FEATURE_ID,
  WORKFLOW_MODE_FEATURE_ID,
} from "@/hooks/feature-preferences";
import { useFilePicker } from "@/hooks/use-file-picker";
import { FileDropZone } from "@/components/file-drop/file-drop-zone";
import { useFileDrop } from "@/components/file-drop/use-file-drop";
import type { DroppedItem, FileDropSink } from "@/components/file-drop/types";
import {
  MessageInput,
  type AttachmentMenuItem,
  type ComposerKeyPressEvent,
  type MessageInputRef,
} from "./input/input";
import type { ComposerSendStatus, ImageAttachment, MessagePayload } from "./types";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import type { DraftCommandConfig } from "@/hooks/use-agent-commands-query";
import { encodeImages } from "@/utils/encode-images";
import { focusWithRetries } from "@/utils/web-focus";
import {
  cancelComposerAgent,
  dispatchComposerAgentMessage,
  editQueuedComposerMessage,
  isAgentCancellationUnacknowledged,
  isTeamLeadCancellationUnacknowledged,
  findGithubItemByOption,
  isAttachmentSelectedForGithubItem,
  openComposerAttachment,
  pickAndPersistImages,
  queueComposerMessage,
  removeComposerAttachmentAtIndex,
  sendQueuedComposerMessageNow,
  toggleGithubAttachmentFromPicker,
  uploadFileAttachments,
  withRetainedComposerImages,
  type AttachmentPersister,
  type QueueWriter,
  type QueuedComposerMessage,
} from "@/composer/actions";
import { useToast } from "@/contexts/toast-context";
import { confirmDialog } from "@/utils/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Shortcut } from "@/components/ui/shortcut";
import { useShortcutKeys } from "@/hooks/use-shortcut-keys";
import { AutocompletePopover } from "@/components/ui/autocomplete-popover";
import type { AutocompleteOption } from "@/components/ui/autocomplete";
import { useAgentAutocomplete } from "@/hooks/use-agent-autocomplete";
import {
  getHostRuntimeStore,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import { hostSupportsFeature, useHostFeature } from "@/runtime/host-features";
import { assertLocalModelBridgeReady } from "@/runtime/local-model-bridge-runtime";
import {
  deleteAttachments,
  persistAttachmentFromBlob,
  persistAttachmentFromDataUrl,
  persistAttachmentFromFileUri,
} from "@/attachments/service";
import { resolveAgentControlsMode } from "@/composer/agent-controls/mode";
import { resolveComposerInputMode, type ComposerInputMode } from "@/composer/input-mode";
import { resolveActiveSendBehavior } from "./input/state";
import { useKeyboardShiftStyle } from "@/hooks/use-keyboard-shift-style";
import { useKeyboardActionHandler } from "@/hooks/use-keyboard-action-handler";
import type { KeyboardActionDefinition } from "@/keyboard/keyboard-action-dispatcher";
import type { MessageInputKeyboardActionKind } from "@/keyboard/actions";
import { assertWorkspaceDirectoryExists, submitAgentInput } from "@/composer/submit";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import {
  beginSendTiming,
  captureSendActionTime,
  recordSendFailure,
  type SendActionTime,
  type SendTiming,
} from "@/performance/send-timing";
import { ComposerKeyboardScopeProvider, useComposerKeyboardScope } from "@/composer/keyboard-scope";
import { useAppSettings } from "@/hooks/use-settings";
import { RenderProfile } from "@/utils/render-profiler";
import { AfterPaintPublication } from "@/composer/after-paint-publication";
import { areAttachmentsEqual } from "@/composer/draft/input-draft-core";
import { isWeb, isNative } from "@/constants/platform";
import { isElectronRuntime } from "@/desktop/host";
import { useIsLocalDaemon } from "@/hooks/use-is-local-daemon";
import { TEAM_WORKER_LABEL } from "@omp-desktop/protocol/agent-team";
import type { AgentUsage } from "@omp-desktop/protocol/agent-types";
import type { ForgeSearchItem } from "@omp-desktop/protocol/messages";
import type {
  AttachmentMetadata,
  ComposerAttachment,
  UserComposerAttachment,
  WorkspaceFileComposerAttachment,
  QuotedContentComposerAttachment,
  WorkspaceComposerAttachment,
  VisualFeedbackComposerAttachment,
} from "@/attachments/types";
import {
  appendDirectoryAttachment,
  createDirectoryComposerAttachment,
  getDirectoryAttachmentKey,
  getDirectoryAttachmentSubtitle,
  getDirectoryName,
} from "@/attachments/directory";
import { pickDirectory } from "@/desktop/pick-directory";
import type { PickedFile } from "@/attachments/picked-file";
import { resolveComposerAttachmentSubmitFormat } from "@/composer/attachments/submit";
import { composerWorkspaceAttachment } from "@/composer/attachments/workspace";
import {
  type ClearedContextAttachments,
  removeSentContextAttachments,
} from "@/composer/attachments/workspace-cleanup";
import { useWorkspaceAttachmentsForScopes } from "@/attachments/workspace-attachments-store";
import { readDroppedFileAttachments } from "@/composer/attachments/drop";
import { getFileTypeLabel, MAX_FILE_ATTACHMENT_SIZE_BYTES } from "@/attachments/file-types";
import { Combobox, ComboboxItem, type ComboboxOption } from "@/components/ui/combobox";
import { AttachmentLabel, AttachmentPill, AttachmentThumbnail } from "@/components/attachment-pill";
import { AttachmentLightbox } from "@/components/attachment-lightbox";
import { openExternalUrl } from "@/utils/open-external-url";
import { useForgeSearchQuery } from "@/git/use-forge-search-query";
import { useCheckoutStatusQuery } from "@/git/use-status-query";
import { useCheckoutPrStatusQuery } from "@/git/use-pr-status-query";
import { getForgePresentation } from "@/git/forge";
import { ForgeBrandIcon } from "@/git/forge-icon";
import { useComposerGithubAutoAttach } from "./github/auto-attach";
import { readClipboardImage } from "./clipboard-image";
import { normalizeNativePastedImages, type NativePastedFile } from "./native-pasted-image";
import { resolveClientSlashCommand, type ClientSlashCommand } from "@/client-slash-commands";
import {
  appendWorkspaceFileAttachment,
  getWorkspaceFileAttachmentKey,
  getWorkspaceFileAttachmentSubtitle,
} from "@/attachments/workspace-file";
import {
  resolveWorkspaceFileDrop,
  type WorkspaceFileDragPayload,
} from "@/attachments/workspace-file-drag";
import { useManualVisualFeedbackStore } from "@/visual-feedback/manual-store";
import { prepareVisualFeedbackAttachment } from "@/visual-feedback/submission";
import { VisualFeedbackSubmitError } from "@/visual-feedback/submit-diagnostics";
import {
  VisualFeedbackAttachmentPill,
  VisualFeedbackAttachmentPreview,
} from "@/visual-feedback/attachment-card";
import { ExternalTextAttachmentPill, usePluginAttachmentPicker } from "@/plugins/attachments";
import { resolveActiveModelSupportsImages } from "@/plugins/attachment-bundle";
import { providersSnapshotQueryKey } from "@/data/providers-snapshot";
import { queryClient as singletonQueryClient } from "@/data/query-client";
import type { ProviderSnapshotEntry } from "@omp-desktop/protocol/agent-types";
import { parseBtwQuestion } from "@/panels/agent-btw-state";

const composerImageAttachmentPersister: Pick<
  AttachmentPersister,
  "persistFromBlob" | "persistFromDataUrl" | "persistFromFileUri"
> = {
  persistFromBlob: persistAttachmentFromBlob,
  persistFromDataUrl: persistAttachmentFromDataUrl,
  persistFromFileUri: persistAttachmentFromFileUri,
};

type QueuedMessage = QueuedComposerMessage;

type AttachmentListUpdater =
  | UserComposerAttachment[]
  | ((prev: UserComposerAttachment[]) => UserComposerAttachment[]);

const EMPTY_ATTACHMENT_SCOPE_KEYS: readonly string[] = [];
const EMPTY_AGENT_USAGE: AgentUsage = {};
const SEND_STATUS_DELAY_MS = 500;

function noop() {}
const noopCallback = () => {};

function resolveComposerButtonIconSize(): number {
  return isWeb ? ICON_SIZE.md : ICON_SIZE.lg;
}

function resolveIsComposerLocked(
  submitBehavior: "clear" | "preserve-and-lock",
  isSubmitLoading: boolean,
): boolean {
  return submitBehavior === "preserve-and-lock" && isSubmitLoading;
}

function resolveKeyboardPriority(isMessageInputFocused: boolean): number {
  return isMessageInputFocused ? 200 : 100;
}

function resolveIsDesktopWebBreakpoint(isMobile: boolean): boolean {
  return isWeb && !isMobile;
}

function resolveCompactLayout(override: boolean | undefined, formFactor: boolean): boolean {
  return override ?? formFactor;
}

function resolveMessagePlaceholder(
  inputMode: ComposerInputMode,
  isDesktopWebBreakpoint: boolean,
  t: TFunction,
  override: string | undefined,
): string {
  // A terminal placeholder names what it launches ("Prompt Codex", "Run a
  // command"), which depends on the selected profile. Only the caller knows
  // that, so it wins when supplied.
  if (override !== undefined) {
    return override;
  }
  if (inputMode === "terminal") {
    return t("composer.placeholders.terminal");
  }
  return isDesktopWebBreakpoint
    ? t("composer.placeholders.desktop")
    : t("composer.placeholders.mobile");
}

function resolveGithubSearchEnabled(
  isGithubPickerOpen: boolean,
  isConnected: boolean,
  cwd: string,
): boolean {
  return isGithubPickerOpen && isConnected && cwd.trim().length > 0;
}

function resolveCheckoutRemoteUrl(
  checkoutStatus: ReturnType<typeof useCheckoutStatusQuery>["status"],
): string | null {
  return checkoutStatus?.remoteUrl ?? null;
}

function buildCancelButtonStyle(isConnected: boolean, isCancellingAgent: boolean): object[] {
  const disabled = !isConnected || isCancellingAgent ? styles.buttonDisabled : undefined;
  return [styles.cancelButton, disabled].filter((value): value is object => Boolean(value));
}

function buildAgentStateSelector(serverId: string, agentId: string) {
  return (state: ReturnType<typeof useSessionStore.getState>) => {
    const session = state.sessions[serverId];
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId) ?? null;
    const usage = agent?.lastUsage ?? EMPTY_AGENT_USAGE;
    const turn = selectAgentTurnPresentation(session, agentId);
    return {
      isAgentRunning: turn.isActive,
      isCancellingAgent: turn.isCancelling,
      cancellationKind: turn.cancellationKind,
      status: agent?.status ?? null,
      usage,
      usageRetained:
        agent?.lastUsageRetained === true || agent?.runtimeRetention?.state === "unloaded",
      model: agent?.model ?? null,
      provider: agent?.provider ?? null,
      teamSelected:
        agent?.features?.some(
          (feature) =>
            feature.id === WORKFLOW_MODE_FEATURE_ID &&
            feature.type === "select" &&
            feature.value === "team",
        ) === true,
      teamQuotaEnabled:
        (agent?.provider === "omp" || agent?.provider === "antigravity") &&
        Boolean(agent.workspaceId && !agent.archivedAt) &&
        !agent.parentAgentId &&
        !agent.labels?.[TEAM_WORKER_LABEL] &&
        agent.features?.some(hasSelectedTeamWorkflowOption) === true,
      hostSupportsTeam: hostSupportsFeature(session?.serverInfo, "ompTeamWorkflow"),
      canPrepareRuntime:
        agent?.provider === "omp" &&
        !agent.archivedAt &&
        agent.runtimeRetention?.state === "unloaded" &&
        agent.runtimeRetention.recoverable,
      accountFeature: agent?.features?.find(
        (feature) => feature.id === "oauth_account_credential" && feature.type === "select",
      ),
    };
  };
}

interface RenderLeftContentArgs {
  agentControls: DraftAgentControlsProps | undefined;
  teamSetup?: LiveTeamSetup;
  agentId: string;
  serverId: string;
  focusInput: () => void;
  isCompactLayout: boolean;
  showAgentControls: boolean;
}

function renderLeftContent(args: RenderLeftContentArgs): ReactElement | null {
  const { agentControls, teamSetup, agentId, serverId, focusInput, isCompactLayout } = args;
  if (!args.showAgentControls) return null;
  if (resolveAgentControlsMode(agentControls) === "draft" && agentControls) {
    return <DraftAgentControls {...agentControls} isCompactLayout={isCompactLayout} />;
  }
  return (
    <AgentControls
      agentId={agentId}
      serverId={serverId}
      onDropdownClose={focusInput}
      isCompactLayout={isCompactLayout}
      teamSetup={teamSetup}
    />
  );
}

interface RenderAttachmentTrayArgs {
  selectedAttachments: ComposerAttachment[];
  isComposerLocked: boolean;
  handleOpenAttachment: (attachment: ComposerAttachment) => void;
  handleRemoveAttachment: (index: number) => void;
  labels: {
    openImage: string;
    removeImage: string;
    removeFile: string;
    directory: string;
    removeDirectory: string;
    openGithub: (kind: string, numberLabel: string) => string;
    removeGithub: (kind: string, numberLabel: string) => string;
  };
}

function renderAttachmentTray(args: RenderAttachmentTrayArgs): ReactElement | null {
  const {
    selectedAttachments,
    isComposerLocked,
    handleOpenAttachment,
    handleRemoveAttachment,
    labels,
  } = args;
  if (selectedAttachments.length === 0) return null;
  return (
    <View style={styles.attachmentTray} testID="composer-attachment-tray">
      {selectedAttachments.map((attachment, index) =>
        renderComposerAttachmentPill({
          attachment,
          index,
          disabled: isComposerLocked,
          onOpen: handleOpenAttachment,
          onRemove: handleRemoveAttachment,
          labels,
        }),
      )}
    </View>
  );
}

interface RenderComposerAttachmentPillArgs {
  attachment: ComposerAttachment;
  index: number;
  disabled: boolean;
  onOpen: (attachment: ComposerAttachment) => void;
  onRemove: (index: number) => void;
  labels: RenderAttachmentTrayArgs["labels"];
}

function renderComposerAttachmentPill(args: RenderComposerAttachmentPillArgs): ReactElement {
  const { attachment, index, disabled, onOpen, onRemove, labels } = args;
  if (attachment.kind === "external_text")
    return (
      <ExternalTextAttachmentPill
        key={attachment.id}
        attachment={attachment}
        index={index}
        disabled={disabled}
        onRemove={onRemove}
      />
    );
  if (attachment.kind === "visual_feedback") {
    return (
      <VisualFeedbackAttachmentPill
        key={attachment.id}
        attachment={attachment}
        index={index}
        disabled={disabled}
        onOpen={onOpen}
        onRemove={onRemove}
      />
    );
  }
  if (attachment.kind === "image") {
    return (
      <ImageAttachmentPill
        key={attachment.metadata.id}
        attachment={attachment}
        index={index}
        disabled={disabled}
        onOpen={onOpen}
        onRemove={onRemove}
        openLabel={labels.openImage}
        removeLabel={labels.removeImage}
      />
    );
  }
  if (attachment.kind === "file") {
    return (
      <FileAttachmentPill
        key={attachment.attachment.id}
        attachment={attachment}
        index={index}
        disabled={disabled}
        onRemove={onRemove}
        removeLabel={labels.removeFile}
      />
    );
  }
  if (attachment.kind === "directory") {
    return (
      <DirectoryAttachmentPill
        key={`directory:${getDirectoryAttachmentKey(attachment)}`}
        attachment={attachment}
        index={index}
        disabled={disabled}
        onRemove={onRemove}
        directoryLabel={labels.directory}
        removeLabel={labels.removeDirectory}
      />
    );
  }
  if (attachment.kind === "workspace_file") {
    return (
      <WorkspaceFileAttachmentPill
        key={`workspace-file:${getWorkspaceFileAttachmentKey(attachment)}`}
        attachment={attachment}
        index={index}
        disabled={disabled}
        onRemove={onRemove}
        removeLabel={labels.removeFile}
      />
    );
  }
  if (attachment.kind === "quoted_content") {
    return (
      <QuotedContentAttachmentPill
        key={attachment.id}
        attachment={attachment}
        index={index}
        disabled={disabled}
        onRemove={onRemove}
      />
    );
  }

  if (composerWorkspaceAttachment.is(attachment)) {
    return composerWorkspaceAttachment.renderPill({
      attachment,
      index,
      disabled,
      onOpen,
      onRemove,
    });
  }
  return (
    <GithubAttachmentPill
      key={`${attachment.item.kind}:${attachment.item.number}`}
      attachment={attachment}
      index={index}
      disabled={disabled}
      onOpen={onOpen}
      onRemove={onRemove}
      openLabel={labels.openGithub}
      removeLabel={labels.removeGithub}
    />
  );
}

function resolveErrorMessage(error: unknown): string | null {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return null;
}

function focusMessageInputWithPlatformStrategy(messageInputRef: {
  current: MessageInputRef | null;
}): void {
  if (isNative) {
    messageInputRef.current?.focus();
    return;
  }
  focusWithRetries({
    focus: () => messageInputRef.current?.focus(),
    isFocused: () => {
      const el = messageInputRef.current?.getNativeElement?.() ?? null;
      const active = typeof document !== "undefined" ? document.activeElement : null;
      return Boolean(el) && active === el;
    },
  });
}

interface DispatchComposerKeyboardActionArgs {
  action: KeyboardActionDefinition;
  isPaneFocused: boolean;
  messageInputRef: { current: MessageInputRef | null };
  isAgentRunning: boolean;
  isCancellingAgent: boolean;
  isConnected: boolean;
  handleCancelAgent: () => void;
  focusMessageInputForKeyboardAction: () => void;
}

function dispatchComposerKeyboardAction(args: DispatchComposerKeyboardActionArgs): boolean {
  const {
    action,
    isPaneFocused,
    messageInputRef,
    isAgentRunning,
    isCancellingAgent,
    isConnected,
    handleCancelAgent,
    focusMessageInputForKeyboardAction,
  } = args;
  if (!isPaneFocused) return false;

  if (action.id === "agent.interrupt") {
    if (!isAgentRunning || isCancellingAgent || !isConnected) return false;
    handleCancelAgent();
    return true;
  }

  if (action.id === "message-input.focus") {
    focusMessageInputForKeyboardAction();
    return true;
  }

  const passthroughAction = resolveMessageInputPassthroughAction(action.id);
  if (!passthroughAction) return false;
  const result = messageInputRef.current?.runKeyboardAction(passthroughAction);
  return result ?? false;
}

function ComposerKeyboardRegistration({
  messageInputRef,
  isAgentRunning,
  isCancellingAgent,
  isConnected,
  handleCancelAgent,
  focusMessageInputForKeyboardAction,
  isMessageInputFocused,
  handlerId,
}: Omit<DispatchComposerKeyboardActionArgs, "action" | "isPaneFocused"> & {
  isMessageInputFocused: boolean;
  handlerId: string;
}) {
  const { isActiveComposer } = useComposerKeyboardScope();
  const handleKeyboardAction = useCallback(
    (action: KeyboardActionDefinition): boolean =>
      dispatchComposerKeyboardAction({
        action,
        isPaneFocused: isActiveComposer,
        messageInputRef,
        isAgentRunning,
        isCancellingAgent,
        isConnected,
        handleCancelAgent,
        focusMessageInputForKeyboardAction,
      }),
    [
      focusMessageInputForKeyboardAction,
      handleCancelAgent,
      isActiveComposer,
      isAgentRunning,
      isCancellingAgent,
      isConnected,
      messageInputRef,
    ],
  );

  useKeyboardActionHandler({
    handlerId,
    actions: ["agent.interrupt", "message-input.focus", "message-input.send"],
    enabled: isActiveComposer,
    priority: resolveKeyboardPriority(isMessageInputFocused),
    isActive: () => isActiveComposer,
    handle: handleKeyboardAction,
  });
  return null;
}

function ComposerAutocomplete(props: React.ComponentProps<typeof AutocompletePopover>) {
  const { isActiveComposer } = useComposerKeyboardScope();
  return <AutocompletePopover {...props} visible={isActiveComposer && props.visible} />;
}

function resolveMessageInputPassthroughAction(
  actionId: string,
): MessageInputKeyboardActionKind | null {
  if (actionId === "message-input.send") {
    return "send";
  }
  return null;
}

interface ImageAttachmentPillProps {
  attachment: Extract<ComposerAttachment, { kind: "image" }>;
  index: number;
  disabled: boolean;
  onOpen: (attachment: ComposerAttachment) => void;
  onRemove: (index: number) => void;
  openLabel: string;
  removeLabel: string;
}

function ImageAttachmentPill({
  attachment,
  index,
  disabled,
  onOpen,
  onRemove,
  openLabel,
  removeLabel,
}: ImageAttachmentPillProps) {
  const handleOpen = useCallback(() => {
    onOpen(attachment);
  }, [onOpen, attachment]);
  const handleRemove = useCallback(() => {
    onRemove(index);
  }, [onRemove, index]);
  return (
    <AttachmentPill
      testID="composer-image-attachment-pill"
      onOpen={handleOpen}
      onRemove={handleRemove}
      openAccessibilityLabel={openLabel}
      removeAccessibilityLabel={removeLabel}
      disabled={disabled}
    >
      <AttachmentThumbnail metadata={attachment.metadata} />
    </AttachmentPill>
  );
}

interface GithubAttachmentPillProps {
  attachment: Extract<
    ComposerAttachment,
    { kind: "forge_change_request" | "forge_issue" | "github_pr" | "github_issue" }
  >;
  index: number;
  disabled: boolean;
  onOpen: (attachment: ComposerAttachment) => void;
  onRemove: (index: number) => void;
  openLabel: (kind: string, numberLabel: string) => string;
  removeLabel: (kind: string, numberLabel: string) => string;
}

function GithubAttachmentPill({
  attachment,
  index,
  disabled,
  onOpen,
  onRemove,
  openLabel,
  removeLabel,
}: GithubAttachmentPillProps) {
  const item = attachment.item;
  const presentation = getForgePresentation(item.forge ?? "github");
  const isChangeRequest = item.kind === "change_request";
  const kindLabel = isChangeRequest ? presentation.changeRequestAbbrev : "issue";
  const subtitleKind = isChangeRequest ? presentation.changeRequestAbbrev : "Issue";
  const numberPrefix = isChangeRequest ? presentation.numberPrefix : presentation.issueNumberPrefix;
  const handleOpen = useCallback(() => {
    onOpen(attachment);
  }, [onOpen, attachment]);
  const handleRemove = useCallback(() => {
    onRemove(index);
  }, [onRemove, index]);
  return (
    <AttachmentPill
      testID="composer-github-attachment-pill"
      onOpen={handleOpen}
      onRemove={handleRemove}
      openAccessibilityLabel={openLabel(kindLabel, `${numberPrefix}${item.number}`)}
      removeAccessibilityLabel={removeLabel(kindLabel, `${numberPrefix}${item.number}`)}
      disabled={disabled}
    >
      <AttachmentLabel
        icon={isChangeRequest ? githubPrPillIcon : githubIssuePillIcon}
        title={item.title}
        subtitle={`${subtitleKind} ${numberPrefix}${item.number}`}
      />
    </AttachmentPill>
  );
}

interface FileAttachmentPillProps {
  attachment: Extract<ComposerAttachment, { kind: "file" }>;
  index: number;
  disabled: boolean;
  onRemove: (index: number) => void;
  removeLabel: string;
}

function FileAttachmentPill({
  attachment,
  index,
  disabled,
  onRemove,
  removeLabel,
}: FileAttachmentPillProps) {
  const { t } = useTranslation();
  const handleRemove = useCallback(() => {
    onRemove(index);
  }, [onRemove, index]);
  const fileName = attachment.attachment.fileName;
  return (
    <AttachmentPill
      testID="composer-file-attachment-pill"
      onOpen={noopCallback}
      onRemove={handleRemove}
      openAccessibilityLabel={fileName}
      removeAccessibilityLabel={removeLabel}
      disabled={disabled}
    >
      <AttachmentLabel
        icon={filePillIcon}
        title={fileName}
        subtitle={getFileTypeLabel(fileName) ?? t("message.attachments.file")}
      />
    </AttachmentPill>
  );
}

interface DirectoryAttachmentPillProps {
  attachment: Extract<ComposerAttachment, { kind: "directory" }>;
  index: number;
  disabled: boolean;
  onRemove: (index: number) => void;
  directoryLabel: string;
  removeLabel: string;
}

function DirectoryAttachmentPill({
  attachment,
  index,
  disabled,
  onRemove,
  directoryLabel,
  removeLabel,
}: DirectoryAttachmentPillProps) {
  const handleRemove = useCallback(() => {
    onRemove(index);
  }, [index, onRemove]);
  const directoryName = getDirectoryName(attachment.path);
  return (
    <AttachmentPill
      testID="composer-directory-attachment-pill"
      onOpen={noopCallback}
      onRemove={handleRemove}
      openAccessibilityLabel={directoryName}
      removeAccessibilityLabel={removeLabel}
      disabled={disabled}
    >
      <AttachmentLabel
        icon={directoryPillIcon}
        title={directoryName}
        subtitle={getDirectoryAttachmentSubtitle(attachment) || directoryLabel}
      />
    </AttachmentPill>
  );
}

interface WorkspaceFileAttachmentPillProps {
  attachment: WorkspaceFileComposerAttachment;
  index: number;
  disabled: boolean;
  onRemove: (index: number) => void;
  removeLabel: string;
}

function WorkspaceFileAttachmentPill({
  attachment,
  index,
  disabled,
  onRemove,
  removeLabel,
}: WorkspaceFileAttachmentPillProps) {
  const handleRemove = useCallback(() => {
    onRemove(index);
  }, [index, onRemove]);
  const fileName = attachment.path.split("/").pop() ?? attachment.path;
  return (
    <AttachmentPill
      testID="composer-workspace-file-attachment-pill"
      onOpen={noopCallback}
      onRemove={handleRemove}
      openAccessibilityLabel={fileName}
      removeAccessibilityLabel={removeLabel}
      disabled={disabled}
    >
      <AttachmentLabel
        icon={filePillIcon}
        title={fileName}
        subtitle={getWorkspaceFileAttachmentSubtitle(attachment)}
      />
    </AttachmentPill>
  );
}

interface QuotedContentAttachmentPillProps {
  attachment: QuotedContentComposerAttachment;
  index: number;
  disabled: boolean;
  onRemove: (index: number) => void;
}

function QuotedContentAttachmentPill({
  attachment,
  index,
  disabled,
  onRemove,
}: QuotedContentAttachmentPillProps) {
  const { t } = useTranslation();
  const handleRemove = useCallback(() => onRemove(index), [index, onRemove]);
  return (
    <AttachmentPill
      testID="composer-quoted-content-attachment-pill"
      onOpen={noopCallback}
      onRemove={handleRemove}
      openAccessibilityLabel={t("composer.attachments.quotedContent")}
      removeAccessibilityLabel={t("composer.attachments.removeQuotedContent")}
      disabled={disabled}
    >
      <AttachmentLabel
        icon={quotedContentPillIcon}
        title={t("composer.attachments.quotedContent")}
        subtitle={attachment.text}
      />
    </AttachmentPill>
  );
}

interface GithubPickerOptionProps {
  label: string;
  testID: string;
  active: boolean;
  selected: boolean;
  item: ForgeSearchItem;
  onToggle: (item: ForgeSearchItem) => void;
}

function GithubPickerOption({
  label,
  testID,
  active,
  selected,
  item,
  onToggle,
}: GithubPickerOptionProps) {
  const handlePress = useCallback(() => {
    onToggle(item);
  }, [onToggle, item]);
  const leadingSlot = useMemo(
    () =>
      item.kind === "change_request" ? (
        <ThemedGitPullRequest size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
      ) : (
        <ThemedCircleDot size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
      ),
    [item.kind],
  );
  return (
    <ComboboxItem
      testID={testID}
      label={label}
      selected={selected}
      active={active}
      onPress={handlePress}
      leadingSlot={leadingSlot}
    />
  );
}

interface ComposerProps {
  agentId: string;
  serverId: string;
  workspaceId?: string | null;
  isPaneFocused: boolean;
  /** Set only by the live conversation panel, never by draft or embedded input surfaces. */
  liveAgentComposer?: boolean;
  onSubmitMessage?: (payload: MessagePayload, actionTime?: SendActionTime) => Promise<void>;
  onClientSlashCommand?: (command: ClientSlashCommand) => Promise<void>;
  onBtwCommand?: (question: string) => boolean;
  /** When true, the submit button is enabled even without text or images (e.g. external attachment selected). */
  hasExternalContent?: boolean;
  /** When true, the composer can submit even with no text or attachments. */
  allowEmptySubmit?: boolean;
  /** Optional accessibility label for the primary submit button. */
  submitButtonAccessibilityLabel?: string;
  /** Optional testID for the primary submit button. */
  submitButtonTestID?: string;
  submitIcon?: "arrow" | "return";
  /** Externally controlled loading state. When true, disables the submit button. */
  isSubmitLoading?: boolean;
  /** When true, waits for pasted GitHub links to resolve before enabling submit. */
  waitForGithubAutoAttachOnSubmit?: boolean;
  submitBehavior?: "clear" | "preserve-and-lock";
  /** When true, blurs the input immediately when submitting. */
  blurOnSubmit?: boolean;
  value: string;
  onChangeText: (text: string) => void;
  textReplacementKey: string;
  attachments: UserComposerAttachment[];
  attachmentScopeKeys?: readonly string[];
  onOpenWorkspaceAttachment?: (attachment: WorkspaceComposerAttachment) => void;
  onChangeAttachments: (updater: AttachmentListUpdater) => void;
  onGithubPrDetected?: () => void;
  onGithubPrAutoAttach?: (item: ForgeSearchItem) => void;
  cwd: string;
  clearDraft: (lifecycle: "sent" | "abandoned") => void;
  /** When true, auto-focuses the text input on web. */
  autoFocus?: boolean;
  /** Changing this value requests focus again while autoFocus remains true. */
  autoFocusKey?: string;
  /** Callback to expose a focus function to parent components (desktop only). */
  onFocusInput?: (focus: () => void) => void;
  /** Optional draft context for listing commands before an agent exists. */
  commandDraftConfig?: DraftCommandConfig;
  /** Called when a message is about to be sent (keyboard or queued). */
  onMessageSent?: () => void;
  onSendStatusChange?: (status: ComposerSendStatus | null) => void;
  onComposerHeightChange?: (height: number) => void;
  onAttentionInputFocus?: () => void;
  onAttentionPromptSend?: () => void;
  onOpenPromptAnalysis?: () => void;
  /** Controlled agent controls rendered in input area (draft flows). */
  agentControls?: DraftAgentControlsProps;
  teamSetup?: LiveTeamSetup;
  /** Team states can preserve the editable draft while rejecting new foreground submissions. */
  teamSendBlocked?: boolean;
  /** Extra styles merged onto the message input wrapper (e.g. elevated background). */
  inputWrapperStyle?: import("react-native").ViewStyle;
  /** When true, a parent wrapper owns the keyboard shift, so the composer skips its own. */
  externalKeyboardShift?: boolean;
  /** Optional panel/container layout breakpoint. Defaults to the screen breakpoint. */
  isCompactLayout?: boolean;
  /**
   * What this composer is for. Terminal drops the chat-agent affordances and
   * uses the terminal font; see `@/composer/input-mode`. Callers set the mode
   * and nothing else — never branch on it at the call site.
   */
  inputMode?: ComposerInputMode;
  /** Renders `value` as static text on the same surface, for content there is nothing to type into. */
  readOnly?: boolean;
  /** Replaces the submit icon with this label, still inside the composer's own toolbar row. */
  submitLabel?: string;
  /** Overrides the mode's default placeholder, for text only the caller can build. */
  placeholder?: string;
}

const OMP_BROWSER_USE_COMMAND = "/browser visible";
const OMP_COMPUTER_USE_COMMAND = "/computer on";
type OmpToolUseCommand = typeof OMP_BROWSER_USE_COMMAND | typeof OMP_COMPUTER_USE_COMMAND;

const EMPTY_ARRAY: QueuedMessage[] = [];
const StableMessageInput = memo(MessageInput);

interface ComposerCancelButtonProps {
  buttonIconSize: number;
  cancelButtonStyle: (object | undefined)[];
  handleCancelAgent: () => void;
  isConnected: boolean;
  isCancellingAgent: boolean;
  agentInterruptKeys: ReturnType<typeof useShortcutKeys>;
  t: TFunction;
}

function ComposerCancelButton({
  buttonIconSize,
  cancelButtonStyle,
  handleCancelAgent,
  isConnected,
  isCancellingAgent,
  agentInterruptKeys,
  t,
}: ComposerCancelButtonProps) {
  const accessibilityLabel = isCancellingAgent
    ? t("composer.cancel.cancelingAgent")
    : t("composer.cancel.stopAgent");
  const icon = isCancellingAgent ? (
    <ThemedLoadingSpinner size="small" uniProps={iconForegroundMapping} />
  ) : (
    <ThemedSquare size={buttonIconSize} uniProps={filledIconForegroundMapping} />
  );
  const shortcutNode = agentInterruptKeys ? <Shortcut chord={agentInterruptKeys} /> : null;
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger
        onPress={handleCancelAgent}
        disabled={!isConnected || isCancellingAgent}
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="button"
        style={cancelButtonStyle}
      >
        {icon}
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <View style={styles.tooltipRow}>
          <Text style={styles.tooltipText}>{t("composer.cancel.interrupt")}</Text>
          {shortcutNode}
        </View>
      </TooltipContent>
    </Tooltip>
  );
}

export function Composer({ isPaneFocused, ...props }: ComposerProps) {
  return (
    <ComposerKeyboardScopeProvider isActiveComposer={isPaneFocused}>
      <RenderProfile id="ComposerContent">
        <ComposerContent {...props} />
      </RenderProfile>
    </ComposerKeyboardScopeProvider>
  );
}

type ComposerContentProps = Omit<ComposerProps, "isPaneFocused">;

const ComposerContent = memo(ComposerContentImpl);

function ComposerFileDropRegistration({ sink }: { sink: FileDropSink }) {
  useFileDrop(sink);
  return null;
}

// oxlint-disable-next-line complexity
function ComposerContentImpl({
  agentId,
  serverId,
  workspaceId,
  liveAgentComposer = false,
  onSubmitMessage,
  onClientSlashCommand,
  onBtwCommand,
  hasExternalContent = false,
  allowEmptySubmit = false,
  submitButtonAccessibilityLabel,
  submitButtonTestID,
  submitIcon = "arrow",
  isSubmitLoading = false,
  waitForGithubAutoAttachOnSubmit = false,
  submitBehavior = "clear",
  blurOnSubmit = false,
  value,
  onChangeText,
  textReplacementKey,
  attachments,
  attachmentScopeKeys = EMPTY_ATTACHMENT_SCOPE_KEYS,
  onOpenWorkspaceAttachment,
  onChangeAttachments,
  onGithubPrDetected,
  onGithubPrAutoAttach,
  cwd,
  clearDraft,
  autoFocus = false,
  autoFocusKey,
  onFocusInput,
  commandDraftConfig,
  onMessageSent,
  onSendStatusChange,
  onComposerHeightChange,
  onAttentionInputFocus,
  onAttentionPromptSend,
  onOpenPromptAnalysis,
  agentControls,
  teamSetup,
  teamSendBlocked = false,
  inputWrapperStyle,
  externalKeyboardShift,
  isCompactLayout: isCompactLayoutOverride,
  inputMode = "chat",
  readOnly = false,
  submitLabel,
  placeholder,
}: ComposerContentProps) {
  const mode = resolveComposerInputMode(inputMode);
  const { t } = useTranslation();
  const buttonIconSize = resolveComposerButtonIconSize();
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const isLocalDaemon = useIsLocalDaemon(serverId);
  const toast = useToast();
  const toastErrorRef = useRef(toast.error);
  toastErrorRef.current = toast.error;
  const agentInterruptKeys = useShortcutKeys("agent-interrupt");

  const { settings: appSettings } = useAppSettings();

  const agentState = useSessionStore(useShallow(buildAgentStateSelector(serverId, agentId)));
  const { teamSelected, isAgentRunning, isCancellingAgent } = agentState;
  const supportsRuntimePreparation = useHostFeature(serverId, "agentRuntimePreparation");

  const queuedMessagesRaw = useSessionStore((state) =>
    state.sessions[serverId]?.queuedMessages?.get(agentId),
  );
  const queuedMessages = queuedMessagesRaw ?? EMPTY_ARRAY;

  const setQueuedMessages = useSessionStore((state) => state.setQueuedMessages);

  const isCompactFormFactor = useIsCompactFormFactor();
  const isCompactLayout = resolveCompactLayout(isCompactLayoutOverride, isCompactFormFactor);
  const isDesktopWebBreakpoint = resolveIsDesktopWebBreakpoint(isCompactFormFactor);
  const isDesktopLayout = resolveIsDesktopWebBreakpoint(isCompactLayout);
  const messagePlaceholder = resolveMessagePlaceholder(inputMode, isDesktopLayout, t, placeholder);
  const userInput = value;
  const setUserInput = onChangeText;
  const workspaceAttachments = useWorkspaceAttachmentsForScopes(attachmentScopeKeys);
  const {
    selectedAttachments,
    buildOutgoingAttachments,
    removeAttachment,
    openAttachment,
    clearSentReviews,
    completeSubmit,
    resetSuppression,
  } = composerWorkspaceAttachment.useBinding({
    normalAttachments: attachments,
    workspaceAttachments,
    onOpenWorkspaceAttachment,
  });
  const setSelectedAttachments = onChangeAttachments;
  const checkoutStatusQuery = useCheckoutStatusQuery({ serverId, cwd });
  const supportsForgeSearch = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.forgeSearch === true,
  );
  const githubAutoAttach = useComposerGithubAutoAttach({
    text: userInput,
    remoteUrl: resolveCheckoutRemoteUrl(checkoutStatusQuery.status),
    attachments,
    client,
    isConnected,
    serverId,
    cwd,
    supportsForgeSearch,
    setAttachments: setSelectedAttachments,
    onPullRequestDetected: onGithubPrDetected,
    onPullRequestAdded: onGithubPrAutoAttach,
  });
  const [cursorIndex, setCursorIndex] = useState(0);
  const cursorPublication = useMemo(() => new AfterPaintPublication<number>(setCursorIndex), []);
  const composerTarget = useMemo(() => ({ agentId, serverId }), [agentId, serverId]);
  const currentTargetRef = useRef<typeof composerTarget | null>(composerTarget);
  currentTargetRef.current = composerTarget;
  useEffect(() => {
    currentTargetRef.current = composerTarget;
    return () => {
      if (currentTargetRef.current === composerTarget) currentTargetRef.current = null;
    };
  }, [composerTarget]);
  const processingTargetRef = useRef<typeof composerTarget | null>(null);
  const [processingTarget, setProcessingTarget] = useState<typeof composerTarget | null>(null);
  const isProcessing = processingTarget === composerTarget;
  const setIsProcessing = useCallback(
    (processing: boolean) => {
      if (currentTargetRef.current !== composerTarget) return;
      if (processing) {
        processingTargetRef.current = composerTarget;
        setProcessingTarget(composerTarget);
      } else if (processingTargetRef.current === composerTarget) {
        processingTargetRef.current = null;
        setProcessingTarget(null);
      }
    },
    [composerTarget],
  );
  interface RuntimePreparation {
    target: typeof composerTarget;
    client: NonNullable<typeof client>;
  }
  const attemptedRuntimePreparation = useRef<RuntimePreparation | null>(null);
  const [preparingRuntime, setPreparingRuntime] = useState<RuntimePreparation | null>(null);
  useEffect(() => {
    if (!agentState.canPrepareRuntime) attemptedRuntimePreparation.current = null;
  }, [agentState.canPrepareRuntime]);
  const handleUserInputChange = useCallback(
    (text: string) => {
      setUserInput(text);
      if (
        !client ||
        !isConnected ||
        !supportsRuntimePreparation ||
        !agentState.canPrepareRuntime ||
        onSubmitMessage ||
        readOnly ||
        teamSelected ||
        inputMode !== "chat" ||
        parseBtwQuestion(text) !== null ||
        processingTargetRef.current === composerTarget ||
        !text.trim()
      ) {
        return;
      }
      const attempted = attemptedRuntimePreparation.current;
      if (attempted?.target === composerTarget && attempted.client === client) return;
      try {
        assertLocalModelBridgeReady(client);
      } catch {
        // Draft editing remains available while the model bridge is starting.
        return;
      }
      const preparation = { target: composerTarget, client };
      attemptedRuntimePreparation.current = preparation;
      setPreparingRuntime(preparation);
      void client
        .prepareAgentRuntime(agentId)
        .catch((error: unknown) => {
          // Preparation is speculative; the normal send path surfaces actual failures.
          console.debug("[Composer] Could not prepare conversation runtime", error);
        })
        .finally(() => {
          setPreparingRuntime((current) => (current === preparation ? null : current));
        });
    },
    [
      agentId,
      agentState.canPrepareRuntime,
      client,
      composerTarget,
      inputMode,
      isConnected,
      onSubmitMessage,
      readOnly,
      setUserInput,
      supportsRuntimePreparation,
      teamSelected,
    ],
  );
  const [isUploadingFile, setIsUploadingFile] = useState(false);
  const [pendingNativeImagePastes, setPendingNativeImagePastes] = useState(0);
  const [sendFailure, setSendFailure] = useState<{
    target: typeof composerTarget;
    error: unknown;
    source: "send" | "stop";
  } | null>(null);
  const [recoveredTarget, setRecoveredTarget] = useState<typeof composerTarget | null>(null);
  const sendError = sendFailure?.target === composerTarget ? sendFailure.error : null;
  const setSendError = useCallback(
    (error: unknown | null, source: "send" | "stop" = "send") => {
      if (currentTargetRef.current !== composerTarget) return;
      setRecoveredTarget(null);
      setSendFailure(error === null ? null : { target: composerTarget, error, source });
    },
    [composerTarget],
  );
  const draftContentRef = useRef({ text: userInput, attachments });
  draftContentRef.current = { text: userInput, attachments };
  const [isMessageInputFocused, setIsMessageInputFocused] = useState(false);
  const [isGithubPickerOpen, setIsGithubPickerOpen] = useState(false);
  const [githubSearchQuery, setGithubSearchQuery] = useState("");
  const [lightboxMetadata, setLightboxMetadata] = useState<AttachmentMetadata | null>(null);
  const [visualFeedbackPreview, setVisualFeedbackPreview] =
    useState<VisualFeedbackComposerAttachment | null>(null);
  const attachButtonRef = useRef<View | null>(null);
  const messageInputRef = useRef<MessageInputRef>(null);
  const isComposerLocked = resolveIsComposerLocked(submitBehavior, isSubmitLoading);
  const keyboardHandlerIdRef = useRef(
    `message-input:${serverId}:${agentId}:${Math.random().toString(36).slice(2)}`,
  );

  const replaceUserInput = useCallback(
    (text: string, selection?: { start: number; end: number }) => {
      if (messageInputRef.current) {
        messageInputRef.current.replaceText(text, selection);
        return;
      }
      onChangeText(text);
    },
    [onChangeText],
  );
  const handleBtwSubmit = useCallback(
    (text: string): boolean => {
      if (inputMode !== "chat") return false;
      const question = parseBtwQuestion(text);
      if (question === null) return false;
      if (!onBtwCommand) {
        setSendError(t("agentBtw.unsupported"));
      } else if (
        draftContentRef.current.attachments.length > 0 ||
        hasExternalContent ||
        isUploadingFile ||
        pendingNativeImagePastes > 0
      ) {
        setSendError(t("agentBtw.textOnly"));
      } else {
        setSendError(null);
        if (onBtwCommand(question)) replaceUserInput("");
      }
      return true;
    },
    [
      hasExternalContent,
      inputMode,
      isUploadingFile,
      onBtwCommand,
      pendingNativeImagePastes,
      replaceUserInput,
      setSendError,
      t,
    ],
  );

  const runClientSlashCommand = useCallback(
    (command: ClientSlashCommand): boolean => {
      if (teamSelected || processingTargetRef.current === composerTarget) return false;
      if (command.execution !== "immediate" || !onClientSlashCommand) {
        return false;
      }

      if (blurOnSubmit) {
        messageInputRef.current?.blur();
      }
      clearDraft("sent");
      replaceUserInput("");
      setSelectedAttachments([]);
      resetSuppression();
      setSendError(null);
      setIsProcessing(true);
      void onClientSlashCommand(command)
        .catch((error) => {
          console.error("[Composer] Failed to run client slash command:", error);
          setSendError(error);
        })
        .finally(() => {
          setIsProcessing(false);
        });
      return true;
    },
    [
      blurOnSubmit,
      clearDraft,
      composerTarget,
      onClientSlashCommand,
      resetSuppression,
      setSelectedAttachments,
      replaceUserInput,
      setSendError,
      setIsProcessing,
      teamSelected,
    ],
  );

  const autocomplete = useAgentAutocomplete({
    userInput,
    cursorIndex,
    setUserInput: replaceUserInput,
    serverId,
    agentId,
    draftConfig: commandDraftConfig,
    btwSupported: Boolean(onBtwCommand),
    canExecuteClientSlashCommand:
      !teamSelected && buildOutgoingAttachments(attachments).length === 0,
    onClientSlashCommand: runClientSlashCommand,
    onAutocompleteApplied: () => {
      messageInputRef.current?.focus();
    },
  });
  const autocompleteOnKeyPressRef = useRef(autocomplete.onKeyPress);
  autocompleteOnKeyPressRef.current = autocomplete.onKeyPress;
  const selectAutocompleteOption = autocomplete.onSelectOption;
  const handleAutocompleteSelect = useCallback(
    (option: AutocompleteOption) =>
      selectAutocompleteOption(option, messageInputRef.current?.getInputSnapshot()),
    [selectAutocompleteOption],
  );

  useEffect(() => {
    setCursorIndex((current) => Math.min(current, userInput.length));
  }, [userInput.length]);

  useEffect(() => () => cursorPublication.cancel(), [cursorPublication]);

  const { pickImages } = useImageAttachmentPicker();
  const { pickFiles } = useFilePicker();

  const addImages = useCallback(
    (images: ImageAttachment[]) => {
      setSelectedAttachments((prev) => [
        ...prev,
        ...images.map((metadata) => ({ kind: "image" as const, metadata })),
      ]);
    },
    [setSelectedAttachments],
  );

  const addFiles = useCallback(
    (files: UserComposerAttachment[]) => {
      setSelectedAttachments((prev) => [...prev, ...files]);
    },
    [setSelectedAttachments],
  );
  const addDirectory = useCallback(
    (path: string) => {
      const attachment = createDirectoryComposerAttachment(path);
      setSelectedAttachments((prev) => appendDirectoryAttachment(prev, attachment));
    },
    [setSelectedAttachments],
  );

  const focusInput = useCallback(() => {
    if (isNative) return;
    focusWithRetries({
      focus: () => messageInputRef.current?.focus(),
      isFocused: () => {
        const el = messageInputRef.current?.getNativeElement?.() ?? null;
        return el != null && document.activeElement === el;
      },
    });
  }, []);

  const handleWorkspaceFileDropped = useCallback(
    (payload: WorkspaceFileDragPayload) => {
      if (!workspaceId) {
        return;
      }
      const attachment = resolveWorkspaceFileDrop({ payload, serverId, workspaceId });
      if (!attachment) {
        return;
      }
      setSelectedAttachments((current) =>
        attachment.kind === "directory"
          ? appendDirectoryAttachment(current, attachment)
          : appendWorkspaceFileAttachment(current, attachment),
      );
      focusInput();
    },
    [focusInput, serverId, setSelectedAttachments, workspaceId],
  );

  useEffect(() => {
    onFocusInput?.(focusInput);
  }, [focusInput, onFocusInput]);

  const sendAgentMessage = useCallback(
    async (
      targetAgentId: string,
      text: string,
      sendAttachments: ComposerAttachment[],
      activeTurnBehavior: "interrupt" | "steer",
      queuedWorkflowLocale?: string,
      timing?: SendTiming,
    ) => {
      if (!client) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const session = useSessionStore.getState().sessions[serverId];
      const targetAgent =
        session?.agents.get(targetAgentId) ?? session?.agentDetails.get(targetAgentId);
      const workflowLocale =
        targetAgent?.provider === "omp"
          ? (queuedWorkflowLocale ?? getCurrentInterfaceLocale())
          : undefined;
      const sendIncludesWorkflowLocale =
        session?.serverInfo?.features?.sendAgentMessageWorkflowLocale === true;
      await dispatchComposerAgentMessage({
        client,
        agentId: targetAgentId,
        agentProvider: targetAgent?.provider,
        text,
        attachments: sendAttachments,
        attachmentSubmitFormat: resolveComposerAttachmentSubmitFormat({
          supportsForgeAttachments: supportsForgeSearch,
        }),
        encodeImages,
        submission: createMessageSubmissionWriter(serverId),
        workflowLocale: sendIncludesWorkflowLocale ? workflowLocale : undefined,
        prepare: async () => {
          await assertWorkspaceDirectoryExists({
            cwd,
            directoryExists: (path) => client.directoryExists(path),
            missingDirectoryMessage: t("panels.file.directoryMissing"),
          });
          if (workflowLocale && !sendIncludesWorkflowLocale) {
            await client.setAgentFeature(targetAgentId, WORKFLOW_LOCALE_FEATURE_ID, workflowLocale);
          }
        },
        activeTurnBehavior,
        activeTurnId:
          activeTurnBehavior === "steer"
            ? (useSessionStore.getState().sessions[serverId]?.agents.get(targetAgentId)?.activeTurn
                ?.turnId ?? undefined)
            : undefined,
        sendTiming: timing === undefined ? undefined : { timing, serverId },
      });
      if (currentTargetRef.current === composerTarget) onAttentionPromptSend?.();
    },
    [client, composerTarget, cwd, onAttentionPromptSend, serverId, supportsForgeSearch, t],
  );

  const leadSendBehavior = agentState.provider === "antigravity" ? "interrupt" : "steer";
  const teamSendBehavior = teamSelected ? leadSendBehavior : undefined;
  const activeTurnBehavior =
    teamSendBehavior ?? (appSettings.sendBehavior === "steer" ? "steer" : "interrupt");

  const submitMessage = useCallback(
    async (
      text: string,
      submitAttachments: ComposerAttachment[],
      queuedWorkflowLocale?: string,
      actionTime?: SendActionTime,
      queuedTiming?: SendTiming,
    ) => {
      onMessageSent?.();
      if (onSubmitMessage) {
        const payload = { text, attachments: submitAttachments, cwd };
        if (actionTime) await onSubmitMessage(payload, actionTime);
        else await onSubmitMessage(payload);
        return;
      }
      const timing = queuedTiming ?? beginSendTiming(actionTime, "send");
      const store = useSessionStore.getState();
      const cancellationRequestId =
        activeTurnBehavior === "interrupt" &&
        selectAgentTurnPresentation(store.sessions[serverId], agentId).isActive
          ? store.beginAgentCancellation(
              serverId,
              agentId,
              teamSendBehavior === "interrupt" ? "team_lead_interrupt" : "interrupt",
            )
          : null;
      try {
        await sendAgentMessage(
          agentId,
          text,
          submitAttachments,
          activeTurnBehavior,
          queuedWorkflowLocale,
          timing,
        );
      } catch (error) {
        recordSendFailure(timing);
        throw error;
      } finally {
        if (cancellationRequestId !== null) {
          store.settleAgentCancellation(serverId, agentId, cancellationRequestId);
        }
      }
    },
    [
      activeTurnBehavior,
      agentId,
      cwd,
      onMessageSent,
      onSubmitMessage,
      sendAgentMessage,
      serverId,
      teamSendBehavior,
    ],
  );

  const beginAgentCancellation = useSessionStore((state) => state.beginAgentCancellation);
  const settleAgentCancellation = useSessionStore((state) => state.settleAgentCancellation);
  const hasUnconfirmedMessage = useSessionStore(
    (state) =>
      state.sessions[serverId]?.messageSubmissions
        .get(agentId)
        ?.some((submission) => !submission.providerAcknowledged) ?? false,
  );
  const isRestoringForSend =
    isProcessing &&
    !onSubmitMessage &&
    (agentState.canPrepareRuntime ||
      (preparingRuntime?.target === composerTarget && preparingRuntime.client === client));
  let sendStatus: ComposerSendStatus | null = null;
  if (!isAgentRunning && !isCancellingAgent) {
    if (isRestoringForSend) sendStatus = "restoring";
    else if (hasUnconfirmedMessage) sendStatus = "confirming";
  }
  const hasSendStatus = sendStatus !== null;
  const latestSendStatus = useRef(sendStatus);
  const sendStatusVisible = useRef(false);
  useLayoutEffect(() => {
    latestSendStatus.current = sendStatus;
    if (sendStatusVisible.current) onSendStatusChange?.(sendStatus);
  }, [onSendStatusChange, sendStatus]);
  useLayoutEffect(() => {
    if (!onSendStatusChange || !hasSendStatus) return;
    // One timer for this wait, even if restoration changes to confirmation.
    const timer = setTimeout(() => {
      sendStatusVisible.current = true;
      onSendStatusChange(latestSendStatus.current);
    }, SEND_STATUS_DELAY_MS);
    return () => {
      clearTimeout(timer);
      if (sendStatusVisible.current) {
        sendStatusVisible.current = false;
        onSendStatusChange(null);
      }
    };
  }, [composerTarget, hasSendStatus, onSendStatusChange]);
  // Queueing behind a permission prompt would strand the message: the turn is
  // parked until the request is answered.
  const hasPendingPermission = useSessionStore((state) => {
    const pendingPermissions = state.sessions[serverId]?.pendingPermissions;
    if (!pendingPermissions) return false;
    for (const permission of pendingPermissions.values()) {
      if (permission.agentId === agentId) return true;
    }
    return false;
  });
  const activeSendBehavior =
    teamSendBehavior ?? resolveActiveSendBehavior(appSettings.sendBehavior, hasPendingPermission);
  const hasAgent = agentState.status !== null;

  const supportsOmpToolCommands =
    !teamSelected &&
    inputMode === "chat" &&
    (agentState.provider ?? commandDraftConfig?.provider ?? null) === "omp";
  const canRunOmpToolCommand =
    supportsOmpToolCommands &&
    isConnected &&
    !isProcessing &&
    !isSubmitLoading &&
    !isAgentRunning &&
    !isComposerLocked &&
    (hasAgent || (userInput.trim().length === 0 && selectedAttachments.length === 0));
  const runOmpToolCommand = useCallback(
    (command: OmpToolUseCommand) => {
      if (!canRunOmpToolCommand || processingTargetRef.current === composerTarget) return;

      setSendError(null);
      setIsProcessing(true);
      void submitMessage(command, [], undefined, captureSendActionTime())
        .catch((error) => {
          console.error("[Composer] Failed to run OMP tool command:", error);
          setSendError(error);
        })
        .finally(() => {
          setIsProcessing(false);
          getHostRuntimeStore().reevaluateQueuedAgentMessages(serverId);
          if (currentTargetRef.current === composerTarget) focusInput();
        });
    },
    [
      canRunOmpToolCommand,
      composerTarget,
      focusInput,
      serverId,
      setIsProcessing,
      setSendError,
      submitMessage,
    ],
  );

  const queueWriter = useMemo<QueueWriter>(
    () => ({
      read: (id) => useSessionStore.getState().sessions[serverId]?.queuedMessages?.get(id) ?? [],
      write: (updater) => setQueuedMessages(serverId, updater),
    }),
    [serverId, setQueuedMessages],
  );

  const queueMessage = useCallback(
    (
      queuedMessage: string,
      queuedAttachments: ComposerAttachment[],
      actionTime: SendActionTime | undefined,
    ) => {
      const result = queueComposerMessage({
        agentId,
        text: queuedMessage,
        attachments: queuedAttachments,
        workflowLocale: agentState.provider === "omp" ? getCurrentInterfaceLocale() : undefined,
        queue: queueWriter,
        actionTime,
      });
      if (!result.queued) return;

      replaceUserInput("");
      setSelectedAttachments([]);
      resetSuppression();
      clearSentReviews(queuedAttachments);
      removeSentContextAttachments(queuedAttachments, attachmentScopeKeys);
    },
    [
      agentId,
      agentState.provider,
      attachmentScopeKeys,
      clearSentReviews,
      queueWriter,
      resetSuppression,
      setSelectedAttachments,
      replaceUserInput,
    ],
  );

  const sendMessageWithContent = useCallback(
    async (
      outgoingMessage: string,
      outgoingAttachments: ComposerAttachment[],
      forceSend: boolean | undefined,
      actionTime: SendActionTime | undefined,
    ) => {
      if (teamSendBlocked || processingTargetRef.current === composerTarget || isCancellingAgent)
        return "noop";
      const submittedDraftText =
        messageInputRef.current?.getInputSnapshot().text ?? draftContentRef.current.text;
      const expectedDraftText = submitBehavior === "preserve-and-lock" ? submittedDraftText : "";
      const expectedDraftAttachments = submitBehavior === "preserve-and-lock" ? attachments : [];
      let clearedContext: ClearedContextAttachments | undefined;
      const result = await withRetainedComposerImages(outgoingAttachments, () =>
        submitAgentInput({
          message: outgoingMessage,
          attachments: outgoingAttachments,
          hasExternalContent,
          allowEmptySubmit,
          forceSend: teamSelected || forceSend,
          snapshot: {
            isCurrentTarget: () => currentTargetRef.current === composerTarget,
            isInputUnchanged: () =>
              (clearedContext?.isUnchanged() ?? true) &&
              (messageInputRef.current?.getInputSnapshot().text ?? draftContentRef.current.text) ===
                expectedDraftText &&
              areAttachmentsEqual({
                left: draftContentRef.current.attachments,
                right: expectedDraftAttachments,
              }),
          },
          submitBehavior,
          isAgentRunning,
          // Parent-managed submits are still valid submit paths even when the
          // transport is disconnected, because the parent decides the failure mode.
          canSubmit: Boolean(client || onSubmitMessage),
          queueMessage: ({ message: queuedText, attachments: queuedAttachments }) => {
            queueMessage(queuedText, queuedAttachments, actionTime);
          },
          submitMessage: ({ message: submitText, attachments: submitAttachments }) =>
            submitMessage(submitText, submitAttachments, undefined, actionTime),
          clearDraft: (lifecycle) => {
            clearDraft(lifecycle);
            clearedContext = removeSentContextAttachments(outgoingAttachments, attachmentScopeKeys);
          },
          setUserInput: replaceUserInput,
          setAttachments: (nextAttachments) => {
            // Only a guarded rejection restores the submitted attachment list.
            if (nextAttachments.length > 0) clearedContext?.restore();
            const userAttachments =
              composerWorkspaceAttachment.userAttachmentsOnly(nextAttachments);
            draftContentRef.current = { ...draftContentRef.current, attachments: userAttachments };
            setSelectedAttachments(userAttachments);
          },
          setSendError,
          setIsProcessing,
          onSubmitError: (error) => {
            console.error("[AgentInput] Failed to send message:", error);
          },
          failedToSendMessage: t("composer.errors.failedToSend"),
        }),
      );
      if (currentTargetRef.current === composerTarget) {
        completeSubmit({ result, outgoingAttachments });
      }
      if (result === "submitted" || result === "failed") {
        getHostRuntimeStore().reevaluateQueuedAgentMessages(serverId);
      }
      return result;
    },
    [
      allowEmptySubmit,
      attachments,
      attachmentScopeKeys,
      client,
      composerTarget,
      clearDraft,
      completeSubmit,
      hasExternalContent,
      isAgentRunning,
      isCancellingAgent,
      onSubmitMessage,
      queueMessage,
      serverId,
      setSelectedAttachments,
      setSendError,
      setIsProcessing,
      replaceUserInput,
      submitBehavior,
      submitMessage,
      teamSelected,
      teamSendBlocked,
      t,
    ],
  );

  const handleSubmit = useCallback(
    (payload: MessagePayload) => {
      if (
        teamSendBlocked ||
        processingTargetRef.current === composerTarget ||
        isCancellingAgent ||
        isSubmitLoading
      )
        return;
      const actionTime = captureSendActionTime();
      const outgoingAttachments = buildOutgoingAttachments(attachments);
      const clientSlashCommand = resolveClientSlashCommand({
        text: payload.text,
        hasAttachments: outgoingAttachments.length > 0,
      });
      if (clientSlashCommand && runClientSlashCommand(clientSlashCommand)) {
        return;
      }

      if (blurOnSubmit) {
        messageInputRef.current?.blur();
      }
      void sendMessageWithContent(payload.text, outgoingAttachments, payload.forceSend, actionTime);
    },
    [
      attachments,
      blurOnSubmit,
      composerTarget,
      isCancellingAgent,
      isSubmitLoading,
      buildOutgoingAttachments,
      runClientSlashCommand,
      sendMessageWithContent,
      teamSendBlocked,
    ],
  );

  const handlePickImage = useCallback(async () => {
    const newImages = await pickAndPersistImages({
      pickImages,
      persister: composerImageAttachmentPersister,
    });
    if (newImages.length === 0) return;
    addImages(newImages);
  }, [addImages, pickImages]);

  const handlePasteImage = useCallback(async () => {
    try {
      const newImages = await pickAndPersistImages({
        pickImages: async () => {
          const image = await readClipboardImage(Clipboard);
          return image ? [image] : null;
        },
        persister: composerImageAttachmentPersister,
      });
      if (newImages.length === 0) {
        toastErrorRef.current(t("composer.errors.noClipboardImage"));
        return;
      }
      addImages(newImages);
    } catch (error) {
      console.error("[Composer] Failed to paste clipboard image:", error);
      toastErrorRef.current(t("composer.errors.pasteImageFailed"));
    }
  }, [addImages, t]);

  const handleNativePasteImages = useCallback(
    (files: readonly NativePastedFile[]) => {
      setPendingNativeImagePastes((pending) => pending + 1);
      void pickAndPersistImages({
        pickImages: async () => normalizeNativePastedImages(files),
        persister: composerImageAttachmentPersister,
      })
        .then((newImages) => {
          if (newImages.length > 0) {
            addImages(newImages);
          }
          return undefined;
        })
        .catch((error) => {
          console.error("[Composer] Failed to persist pasted image:", error);
          toastErrorRef.current(t("composer.errors.pasteImageFailed"));
        })
        .finally(() => {
          setPendingNativeImagePastes((pending) => Math.max(0, pending - 1));
        });
    },
    [addImages, t],
  );

  const uploadPickedFiles = useCallback(
    async (files: PickedFile[]) => {
      if (files.length === 0) return;
      if (!client) {
        toastErrorRef.current(t("composer.errors.daemonClientDisconnected"));
        return;
      }

      const oversized = files.find((f) => f.bytes.byteLength > MAX_FILE_ATTACHMENT_SIZE_BYTES);
      if (oversized) {
        toastErrorRef.current(
          t("composer.errors.fileTooLarge", { size: "50MB", fileName: oversized.fileName }),
        );
        return;
      }

      setIsUploadingFile(true);
      try {
        const uploaded = await uploadFileAttachments({ client, files });
        addFiles(uploaded);
      } catch (error) {
        console.error("[Composer] Failed to upload file:", error);
        toastErrorRef.current(
          error instanceof Error ? error.message : t("composer.errors.uploadFailed"),
        );
      } finally {
        setIsUploadingFile(false);
      }
    },
    [addFiles, client, t],
  );

  const handlePickFile = useCallback(async () => {
    if (!client) {
      toastErrorRef.current(t("composer.errors.daemonClientDisconnected"));
      return;
    }
    try {
      const files = await pickFiles();
      if (!files) return;
      await uploadPickedFiles(files);
    } catch (error) {
      console.error("[Composer] Failed to upload file:", error);
      toastErrorRef.current(
        error instanceof Error ? error.message : t("composer.errors.uploadFailed"),
      );
    }
  }, [client, pickFiles, t, uploadPickedFiles]);
  const canPickDirectory = isElectronRuntime() && isLocalDaemon;
  const handlePickDirectory = useCallback(async () => {
    if (!canPickDirectory) {
      return;
    }
    try {
      const path = await pickDirectory();
      if (!path) {
        return;
      }
      addDirectory(path);
      focusInput();
    } catch (error) {
      console.error("[Composer] Failed to pick directory:", error);
      toastErrorRef.current(
        error instanceof Error ? error.message : t("composer.errors.directoryPickFailed"),
      );
    }
  }, [addDirectory, canPickDirectory, focusInput, t]);

  const handleGenericFileItems = useCallback(
    async (items: DroppedItem[]) => {
      try {
        const filePaths: string[] = [];
        let droppedDirectory = false;
        for (const item of items) {
          if (item.kind === "file-path") {
            filePaths.push(item.path);
          } else if (item.kind === "directory-path") {
            droppedDirectory = true;
            if (canPickDirectory) addDirectory(item.path);
          }
        }
        if (droppedDirectory && !canPickDirectory) {
          toastErrorRef.current(t("composer.errors.directoryRequiresLocalDaemon"));
        }
        if (filePaths.length > 0) {
          const text = messageInputRef.current?.getText() ?? draftContentRef.current.text;
          const separator = text && !text.endsWith("\n") ? "\n" : "";
          replaceUserInput(`${text}${separator}${filePaths.join("\n")}`);
        }

        const { files, oversizedFileName } = await readDroppedFileAttachments(items);
        if (oversizedFileName !== undefined) {
          toastErrorRef.current(
            t("composer.errors.fileTooLarge", { size: "50MB", fileName: oversizedFileName }),
          );
        }
        if (files.length === 0) return;
        if (!client || !isConnected) {
          toastErrorRef.current(t("composer.errors.daemonClientDisconnected"));
          return;
        }
        await uploadPickedFiles(files);
      } catch (error) {
        console.error("[Composer] Failed to process file attachments:", error);
        toastErrorRef.current(
          error instanceof Error ? error.message : t("composer.errors.uploadFailed"),
        );
      }
    },
    [addDirectory, canPickDirectory, client, isConnected, replaceUserInput, t, uploadPickedFiles],
  );
  const handleFilesPasted = useCallback(
    (files: readonly File[]) => {
      void handleGenericFileItems(files.map((file) => ({ kind: "web-file" as const, file })));
    },
    [handleGenericFileItems],
  );

  const handleRemoveAttachment = useCallback(
    (index: number) => {
      githubAutoAttach.markGithubAttachmentRemoved(selectedAttachments[index]);
      const didRemoveWorkspaceAttachment = removeAttachment({
        selectedAttachments,
        index,
      });
      if (didRemoveWorkspaceAttachment) {
        return;
      }
      setSelectedAttachments((prev) =>
        removeComposerAttachmentAtIndex({ attachments: prev, index, deleteAttachments }),
      );
    },
    [githubAutoAttach, removeAttachment, selectedAttachments, setSelectedAttachments],
  );

  const handleOpenAttachment = useCallback(
    (attachment: ComposerAttachment) => {
      if (attachment.kind === "visual_feedback") {
        setVisualFeedbackPreview(attachment);
        return;
      }
      openComposerAttachment({
        attachment,
        setLightboxMetadata,
        openWorkspaceAttachment: openAttachment,
        openExternalUrl: (url) => {
          void openExternalUrl(url);
        },
      });
    },
    [openAttachment],
  );

  const handleCancelAgent = useCallback(() => {
    if (processingTargetRef.current === composerTarget || isCancellingAgent) return;
    setIsProcessing(true);
    const cancellation = cancelComposerAgent({
      client,
      agentId,
      isAgentRunning,
      isCancellingAgent,
      isConnected,
    });
    if (!cancellation) {
      setIsProcessing(false);
      return;
    }
    setSendError(null);
    const requestId = beginAgentCancellation(serverId, agentId, "manual_stop");
    void cancellation
      .catch((error) => {
        console.error("[Composer] Failed to stop agent:", error);
        setSendError(error, "stop");
      })
      .finally(() => {
        settleAgentCancellation(serverId, agentId, requestId);
        getHostRuntimeStore().reevaluateQueuedAgentMessages(serverId);
        setIsProcessing(false);
      });
    messageInputRef.current?.focus();
  }, [
    agentId,
    beginAgentCancellation,
    client,
    composerTarget,
    isAgentRunning,
    isCancellingAgent,
    isConnected,
    serverId,
    setIsProcessing,
    setSendError,
    settleAgentCancellation,
  ]);

  const handleRecoverRuntime = useCallback(async () => {
    if (
      !client ||
      !isConnected ||
      !isAgentCancellationUnacknowledged(sendError) ||
      processingTargetRef.current === composerTarget ||
      isCancellingAgent
    )
      return;
    setIsProcessing(true);
    const requestId = beginAgentCancellation(serverId, agentId, "recovery");
    try {
      const confirmed = await confirmDialog({
        title: t("composer.cancel.recoverTitle"),
        message: t("composer.cancel.recoverMessage"),
        confirmLabel: t("composer.cancel.recoverRuntime"),
        cancelLabel: t("common.actions.cancel"),
        destructive: true,
      });
      if (!confirmed || currentTargetRef.current !== composerTarget) return;
      await client.cancelAgent(agentId, { force: true });
      if (currentTargetRef.current === composerTarget) {
        setSendError(null);
        setRecoveredTarget(composerTarget);
      }
    } catch (error) {
      console.error("[Composer] Failed to recover runtime:", error);
      setSendError(error, sendFailure?.source ?? "stop");
    } finally {
      settleAgentCancellation(serverId, agentId, requestId);
      getHostRuntimeStore().reevaluateQueuedAgentMessages(serverId);
      setIsProcessing(false);
    }
  }, [
    agentId,
    beginAgentCancellation,
    client,
    composerTarget,
    isCancellingAgent,
    isConnected,
    sendError,
    sendFailure?.source,
    serverId,
    setIsProcessing,
    setSendError,
    settleAgentCancellation,
    t,
  ]);

  const focusMessageInputForKeyboardAction = useCallback(() => {
    focusMessageInputWithPlatformStrategy(messageInputRef);
  }, []);

  const { style: keyboardAnimatedStyle } = useKeyboardShiftStyle({
    mode: "translate",
    enabled: !externalKeyboardShift,
  });

  const handleEditQueuedMessage = useCallback(
    (id: string) => {
      const result = editQueuedComposerMessage({
        agentId,
        messageId: id,
        queue: queueWriter,
      });
      if (!result) return;
      replaceUserInput(result.text);
      setSelectedAttachments(result.attachments);
      getHostRuntimeStore().reevaluateQueuedAgentMessages(serverId);
    },
    [agentId, queueWriter, replaceUserInput, serverId, setSelectedAttachments],
  );

  const handleSendQueuedNow = useCallback(
    async (id: string) => {
      if (
        teamSendBlocked ||
        processingTargetRef.current === composerTarget ||
        isCancellingAgent ||
        isSubmitLoading ||
        (!client && !onSubmitMessage)
      )
        return;
      const actionTime = captureSendActionTime();
      setIsProcessing(true);
      setSendError(null);
      try {
        const result = await sendQueuedComposerMessageNow({
          agentId,
          messageId: id,
          queue: queueWriter,
          submitMessage: ({ text, attachments: queuedAttachments, workflowLocale }, timing) =>
            withRetainedComposerImages(queuedAttachments, () =>
              submitMessage(text, queuedAttachments, workflowLocale, actionTime, timing),
            ),
          failedToSendMessage: t("composer.errors.failedToSend"),
        });
        if (result.status === "failed") setSendError(result.error ?? result.errorMessage);
        getHostRuntimeStore().reevaluateQueuedAgentMessages(serverId);
      } finally {
        setIsProcessing(false);
      }
    },
    [
      agentId,
      client,
      composerTarget,
      isCancellingAgent,
      isSubmitLoading,
      onSubmitMessage,
      queueWriter,
      serverId,
      setIsProcessing,
      setSendError,
      submitMessage,
      teamSendBlocked,
      t,
    ],
  );

  const handleQueue = useCallback(
    (payload: MessagePayload) => {
      if (
        teamSelected ||
        processingTargetRef.current === composerTarget ||
        isCancellingAgent ||
        isSubmitLoading
      )
        return;
      const actionTime = captureSendActionTime();
      const outgoingAttachments = buildOutgoingAttachments(attachments);
      const clientSlashCommand = resolveClientSlashCommand({
        text: payload.text,
        hasAttachments: outgoingAttachments.length > 0,
      });
      if (clientSlashCommand && runClientSlashCommand(clientSlashCommand)) {
        return;
      }
      queueMessage(payload.text, outgoingAttachments, actionTime);
    },
    [
      attachments,
      buildOutgoingAttachments,
      composerTarget,
      isCancellingAgent,
      isSubmitLoading,
      queueMessage,
      runClientSlashCommand,
      teamSelected,
    ],
  );

  // Handle keyboard navigation for command autocomplete.
  const handleCommandKeyPress = useCallback(
    (event: ComposerKeyPressEvent) => {
      if (
        inputMode === "chat" &&
        event.key === "Enter" &&
        parseBtwQuestion(event.input.text) !== null
      ) {
        return false;
      }
      return autocompleteOnKeyPressRef.current(event);
    },
    [inputMode],
  );

  const cancelButtonStyle = useMemo(
    () => buildCancelButtonStyle(isConnected, isCancellingAgent || isProcessing),
    [isConnected, isCancellingAgent, isProcessing],
  );

  const activeActionContent = useMemo(
    () => (
      <ComposerCancelButton
        buttonIconSize={buttonIconSize}
        cancelButtonStyle={cancelButtonStyle}
        handleCancelAgent={handleCancelAgent}
        isConnected={isConnected}
        isCancellingAgent={isCancellingAgent || isProcessing}
        agentInterruptKeys={agentInterruptKeys}
        t={t}
      />
    ),
    [
      agentInterruptKeys,
      buttonIconSize,
      cancelButtonStyle,
      handleCancelAgent,
      isCancellingAgent,
      isProcessing,
      isConnected,
      t,
    ],
  );

  const contextWindowPending = agentState.status === "initializing" || isAgentRunning;
  const contextWindowMeterGlyphSize = isCompactLayout ? ICON_SIZE.md : buttonIconSize;
  const isDraft = agentControls !== undefined;
  const draftProvider = agentControls?.selectedProvider;
  const activeTeamSetup =
    !isDraft && agentState.hostSupportsTeam && agentState.teamQuotaEnabled ? teamSetup : undefined;
  const liveTeamQuotaTargets = useMemo(
    () => (activeTeamSetup ? resolveTeamQuotaTargets(activeTeamSetup) : undefined),
    [activeTeamSetup],
  );
  const teamQuotaTargets = isDraft ? agentControls.teamQuotaTargets : liveTeamQuotaTargets;

  const rightLeadingContent = useMemo(() => {
    const liveProvider = agentState.provider
      ? resolveModelBrowserProviderNamespaceId(agentState.provider, agentState.model ?? undefined)
      : null;
    const provider = draftProvider === "antigravity" ? draftProvider : liveProvider;
    if (!hasAgent && !teamQuotaTargets && provider !== "antigravity") return null;
    const account = agentState.accountFeature;
    const hasQuotaEntry =
      teamQuotaTargets !== undefined || provider === "anthropic" || provider === "antigravity";
    return (
      <View style={[styles.contextWindowMeterSlot, hasQuotaEntry && styles.quotaEntrySlot]}>
        <ContextWindowMeter
          usage={agentState.usage}
          retained={agentState.usageRetained}
          showPercentage
          serverId={serverId}
          provider={provider}
          teamQuotaTargets={teamQuotaTargets}
          accountCredentialId={
            account?.type === "select"
              ? resolveOmpAccountFeatureSelection(account).effectiveValue
              : null
          }
          accountCredentialIds={
            account?.type === "select" ? account.options.map((option) => option.id) : undefined
          }
          pending={contextWindowPending}
          glyphSize={contextWindowMeterGlyphSize}
          onOpenPromptAnalysis={onOpenPromptAnalysis}
        />
      </View>
    );
  }, [
    hasAgent,
    draftProvider,
    teamQuotaTargets,
    agentState.usage,
    agentState.usageRetained,
    agentState.provider,
    agentState.model,
    agentState.accountFeature,
    serverId,
    contextWindowPending,
    contextWindowMeterGlyphSize,
    onOpenPromptAnalysis,
  ]);

  const hasGithubAttachment = useMemo(
    () =>
      selectedAttachments.some(
        (attachment) =>
          attachment.kind === "forge_change_request" ||
          attachment.kind === "forge_issue" ||
          attachment.kind === "github_pr" ||
          attachment.kind === "github_issue",
      ),
    [selectedAttachments],
  );
  // Composer stays mounted for each focused agent, so avoid a forge CLI call
  // until the forge-specific picker or attachment presentation is visible.
  const { forge } = useCheckoutPrStatusQuery({
    serverId,
    cwd,
    enabled: isConnected && cwd.trim().length > 0 && (isGithubPickerOpen || hasGithubAttachment),
  });
  const forgePresentation = useMemo(() => getForgePresentation(forge), [forge]);

  const githubSearchQueryTrimmed = githubSearchQuery.trim();
  const githubSearchResultsQuery = useForgeSearchQuery({
    client,
    serverId,
    cwd,
    query: githubSearchQueryTrimmed,
    supportsForgeSearch,
    enabled: resolveGithubSearchEnabled(isGithubPickerOpen, isConnected, cwd),
  });

  const githubSearchItemsRaw = githubSearchResultsQuery.data?.items;
  const githubSearchItems = useMemo(() => githubSearchItemsRaw ?? [], [githubSearchItemsRaw]);
  const githubSearchOptions: ComboboxOption[] = useMemo(
    () =>
      githubSearchItems.map((item) => {
        const presentation = getForgePresentation(item.forge ?? "github");
        const numberPrefix =
          item.kind === "change_request"
            ? presentation.numberPrefix
            : presentation.issueNumberPrefix;
        return {
          id: `${item.kind}:${item.number}`,
          label: `${numberPrefix}${item.number} ${item.title}`,
          description: githubSearchQueryTrimmed,
        };
      }),
    [githubSearchItems, githubSearchQueryTrimmed],
  );

  const openVisualFeedback = useCallback(() => {
    useManualVisualFeedbackStore.getState().open({
      request: {
        id: `manual-feedback:${serverId}:${agentId}:${Date.now()}`,
        agentId,
        title: t("visualFeedback.title"),
        instructions: "",
        text: "",
      },
      onSubmit: async (submission) => {
        const attachment = await prepareVisualFeedbackAttachment(submission);
        try {
          addFiles([attachment]);
          focusInput();
        } catch (error) {
          throw new VisualFeedbackSubmitError("stage-draft", error);
        }
      },
    });
  }, [addFiles, agentId, focusInput, serverId, t]);

  const activeQueryClient = useContext(QueryClientContext) ?? singletonQueryClient;
  const providerSnapshotEntries = useSyncExternalStore(
    useCallback(
      (onStoreChange) =>
        activeQueryClient.getQueryCache().subscribe(() => {
          onStoreChange();
        }),
      [activeQueryClient],
    ),
    useCallback(
      () =>
        activeQueryClient.getQueryData<{ entries?: ProviderSnapshotEntry[] }>(
          providersSnapshotQueryKey(serverId),
        )?.entries,
      [activeQueryClient, serverId],
    ),
    () => undefined,
  );
  const activeModelSupportsImages = useMemo(() => {
    if (agentControls) {
      return resolveActiveModelSupportsImages({
        modelId: agentControls.selectedModel,
        models: agentControls.models,
      });
    }
    const providerEntry = providerSnapshotEntries?.find(
      (entry) => entry.provider === agentState.provider,
    );
    return resolveActiveModelSupportsImages({
      modelId: agentState.model,
      models: providerEntry?.models,
    });
  }, [agentControls, agentState.model, agentState.provider, providerSnapshotEntries]);
  const attachPluginFile = useCallback(
    async (file: PickedFile, signal: AbortSignal) => {
      if (!client) throw new Error(t("composer.errors.daemonClientDisconnected"));
      signal.throwIfAborted();
      const uploaded = await uploadFileAttachments({ client, files: [file] });
      signal.throwIfAborted();
      addFiles(uploaded);
    },
    [client, addFiles, t],
  );
  const pluginAttachments = usePluginAttachmentPicker({
    hostId: serverId,
    draftId: agentId,
    disabled: isComposerLocked || isProcessing || isSubmitLoading || !isConnected,
    modelSupportsImages: activeModelSupportsImages,
    onAttach: (attachment) => addFiles([attachment]),
    onAttachBatch: addFiles,
    onAttachFile: attachPluginFile,
  });
  const attachmentMenuItems = useMemo<AttachmentMenuItem[]>(() => {
    const items: AttachmentMenuItem[] = [
      {
        id: "image",
        label: t("composer.attachments.addImage"),
        icon: <ThemedImageIcon size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
        onSelect: () => {
          void handlePickImage();
        },
      },
      {
        id: "visual-feedback",
        label: t("visualFeedback.menuLabel"),
        icon: <ThemedScanLine size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
        disabled: !isWeb || !isConnected || isComposerLocked || isProcessing || isSubmitLoading,
        onSelect: openVisualFeedback,
      },
    ];
    if (isNative) {
      items.push({
        id: "paste-image",
        label: t("composer.attachments.pasteImage"),
        icon: <ThemedClipboardPaste size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
        onSelect: () => {
          void handlePasteImage();
        },
      });
    }
    items.push({
      id: "github",
      label: t("composer.attachments.addIssueOrPr", {
        context: forgePresentation.changeRequestContext,
      }),
      icon: renderForgeAttachmentIcon(forgePresentation.icon),
      onSelect: () => {
        setIsGithubPickerOpen(true);
      },
    });
    if (supportsOmpToolCommands) {
      items.push(
        {
          id: "browser-use",
          label: t("composer.attachments.browserUse"),
          icon: <ThemedGlobe2 size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
          disabled: !canRunOmpToolCommand,
          onSelect: () => {
            runOmpToolCommand(OMP_BROWSER_USE_COMMAND);
          },
        },
        {
          id: "computer-use",
          label: t("composer.attachments.computerUse"),
          icon: <ThemedMonitor size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
          disabled: !canRunOmpToolCommand,
          onSelect: () => {
            runOmpToolCommand(OMP_COMPUTER_USE_COMMAND);
          },
        },
      );
    }
    items.push({
      id: "file",
      label: t("composer.attachments.addFile"),
      icon: <ThemedPaperclip size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
      onSelect: () => {
        void handlePickFile();
      },
    });
    if (canPickDirectory) {
      items.push({
        id: "directory",
        label: t("composer.attachments.addDirectory"),
        icon: <ThemedFolder size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
        onSelect: () => {
          void handlePickDirectory();
        },
      });
    }
    return [...items, ...pluginAttachments.menuItems];
  }, [
    canPickDirectory,
    isComposerLocked,
    isConnected,
    isProcessing,
    isSubmitLoading,
    openVisualFeedback,
    canRunOmpToolCommand,
    forgePresentation,
    handlePasteImage,
    handlePickDirectory,
    handlePickFile,
    handlePickImage,
    runOmpToolCommand,
    supportsOmpToolCommands,
    pluginAttachments.menuItems,
    t,
  ]);

  const handleToggleGithubItem = useCallback(
    (item: ForgeSearchItem) => {
      const nextAttachments = toggleGithubAttachmentFromPicker({
        current: attachments,
        item,
        markGithubAttachmentRemoved: githubAutoAttach.markGithubAttachmentRemoved,
      });
      setSelectedAttachments(nextAttachments);
      setIsGithubPickerOpen(false);
      setGithubSearchQuery("");
    },
    [
      attachments,
      githubAutoAttach,
      setSelectedAttachments,
      setGithubSearchQuery,
      setIsGithubPickerOpen,
    ],
  );

  const leftContent = useMemo(
    () =>
      renderLeftContent({
        agentControls,
        teamSetup,
        agentId,
        serverId,
        focusInput,
        isCompactLayout,
        showAgentControls: mode.showAgentControls,
      }),
    [
      agentControls,
      teamSetup,
      agentId,
      focusInput,
      isCompactLayout,
      mode.showAgentControls,
      serverId,
    ],
  );

  const handleAttachButtonRef = useCallback((node: View | null) => {
    attachButtonRef.current = node;
  }, []);

  const handleSelectionChange = useCallback(
    (selection: { start: number; end: number }) => {
      if (isWeb) {
        cursorPublication.stage(selection.start);
      } else {
        setCursorIndex(selection.start);
      }
    },
    [cursorPublication],
  );

  const handleFocusChange = useCallback(
    (focused: boolean) => {
      setIsMessageInputFocused(focused);
      if (focused) {
        onAttentionInputFocus?.();
      }
    },
    [onAttentionInputFocus],
  );

  const handleLightboxClose = useCallback(() => {
    setLightboxMetadata(null);
  }, []);
  const handleVisualFeedbackPreviewClose = useCallback(() => {
    setVisualFeedbackPreview(null);
  }, []);

  const handleGithubPickerOpenChange = useCallback(
    (open: boolean) => {
      setIsGithubPickerOpen(open);
      if (!open) {
        setGithubSearchQuery("");
      }
    },
    [setGithubSearchQuery],
  );

  const renderGithubPickerOption = useCallback(
    ({ option, active }: { option: ComboboxOption; selected: boolean; active: boolean }) => {
      const item = findGithubItemByOption(githubSearchItems, option.id);
      if (!item) {
        return <View key={option.id} />;
      }
      const selected = isAttachmentSelectedForGithubItem(selectedAttachments, item);
      return (
        <GithubPickerOption
          key={option.id}
          testID={`composer-github-option-${option.id}`}
          label={option.label}
          selected={selected}
          active={active}
          item={item}
          onToggle={handleToggleGithubItem}
        />
      );
    },
    [githubSearchItems, selectedAttachments, handleToggleGithubItem],
  );

  const composerContainerStyle = useMemo(
    () => [animatedStaticStyles.container, keyboardAnimatedStyle],
    [keyboardAnimatedStyle],
  );
  const inputAreaContainerStyle = useMemo(
    () => [styles.inputAreaContainer, isComposerLocked && styles.inputAreaLocked],
    [isComposerLocked],
  );

  const attachmentTray = useMemo(
    () =>
      renderAttachmentTray({
        selectedAttachments,
        isComposerLocked,
        handleOpenAttachment,
        handleRemoveAttachment,
        labels: {
          openImage: t("composer.attachments.openImage"),
          removeImage: t("composer.attachments.removeImage"),
          removeFile: t("composer.attachments.removeFile"),
          directory: t("message.attachments.directory"),
          removeDirectory: t("composer.attachments.removeDirectory"),
          openGithub: (kind: string, numberLabel: string) =>
            t("composer.attachments.openGithub", { kind, number: numberLabel }),
          removeGithub: (kind: string, numberLabel: string) =>
            t("composer.attachments.removeGithub", { kind, number: numberLabel }),
        },
      }),
    [handleOpenAttachment, handleRemoveAttachment, isComposerLocked, selectedAttachments, t],
  );

  const messageInputContainerRef = useRef<View>(null);

  const isBusy =
    isProcessing || isCancellingAgent || isUploadingFile || pendingNativeImagePastes > 0;
  const isSubmitLoadingVisible = isSubmitLoading || isBusy;
  // In a live chat the initial history sync blocks sending, not editing the draft.
  const inputDisabled = isSubmitLoading && !liveAgentComposer;
  const attachmentsDisabled = inputDisabled || isBusy || readOnly || !mode.showAttachments;
  const isSubmitDisabled =
    teamSendBlocked ||
    isSubmitLoadingVisible ||
    (waitForGithubAutoAttachOnSubmit && githubAutoAttach.isResolving);
  const isBtwInput =
    !isSubmitLoading && inputMode === "chat" && parseBtwQuestion(userInput) !== null;

  const messageInputAutoFocus = autoFocus && isDesktopWebBreakpoint;
  const submitLoadingPressHandler =
    isAgentRunning && !isProcessing && !isCancellingAgent ? handleCancelAgent : undefined;
  let queuedSendKey = "composer.input.sendMessage";
  if (isAgentRunning) {
    queuedSendKey =
      activeTurnBehavior === "steer"
        ? "composer.input.sendAndSteer"
        : "composer.input.sendAndInterrupt";
  }
  const cancellationUnacknowledged = isAgentCancellationUnacknowledged(sendError);
  let cancellationMessage: string | undefined;
  if (cancellationUnacknowledged) {
    cancellationMessage = t(
      sendFailure?.source === "stop"
        ? "composer.cancel.taskNotStopped"
        : "composer.cancel.messageRetained",
    );
  } else if (sendFailure?.source === "send" && isTeamLeadCancellationUnacknowledged(sendError)) {
    cancellationMessage = t("composer.cancel.teamLeadMessageRetained");
  }
  const sendErrorNode = sendError ? (
    <View style={styles.sendFeedback}>
      <Text accessibilityRole="alert" style={styles.sendErrorText}>
        {cancellationMessage ?? resolveErrorMessage(sendError) ?? String(sendError)}
      </Text>
      {cancellationUnacknowledged ? (
        <Button
          size="xs"
          variant="secondary"
          onPress={handleRecoverRuntime}
          disabled={!isConnected || isProcessing || isCancellingAgent}
        >
          {t("composer.cancel.recoverRuntime")}
        </Button>
      ) : null}
    </View>
  ) : null;
  const githubEmptyText = githubSearchResultsQuery.isFetching
    ? t("composer.github.searching")
    : t("composer.github.noResults");
  const autocompleteVisible = autocomplete.isVisible && mode.showAutocomplete;
  const fileDropSink = useMemo<FileDropSink>(
    () => ({
      onExternalDrop: isDesktopWebBreakpoint ? focusInput : undefined,
      onFiles: addImages,
      onGenericFiles: handleGenericFileItems,
      onWorkspaceFile: handleWorkspaceFileDropped,
    }),
    [
      addImages,
      focusInput,
      handleGenericFileItems,
      handleWorkspaceFileDropped,
      isDesktopWebBreakpoint,
    ],
  );

  return (
    <>
      {pluginAttachments.picker}
      <ComposerKeyboardRegistration
        handlerId={keyboardHandlerIdRef.current}
        messageInputRef={messageInputRef}
        isAgentRunning={isAgentRunning}
        isCancellingAgent={isCancellingAgent}
        isConnected={isConnected}
        handleCancelAgent={handleCancelAgent}
        focusMessageInputForKeyboardAction={focusMessageInputForKeyboardAction}
        isMessageInputFocused={isMessageInputFocused}
      />
      <Animated.View style={composerContainerStyle}>
        <AttachmentLightbox metadata={lightboxMetadata} onClose={handleLightboxClose} />
        <VisualFeedbackAttachmentPreview
          attachment={visualFeedbackPreview}
          onClose={handleVisualFeedbackPreviewClose}
        />
        {/* Input area */}
        <FileDropZone style={inputAreaContainerStyle} disabled={attachmentsDisabled}>
          <ComposerFileDropRegistration sink={fileDropSink} />
          <View style={styles.inputAreaContent}>
            <QueuedMessageTrack
              agentId={agentId}
              messages={queuedMessages}
              queue={queueWriter}
              onEdit={handleEditQueuedMessage}
              onSendNow={handleSendQueuedNow}
              sendDisabled={isSubmitDisabled || (!onSubmitMessage && !isConnected) || readOnly}
              sendLabel={t(queuedSendKey)}
            />
            {sendErrorNode}
            {isCancellingAgent ? (
              <Text role="status" accessibilityLiveRegion="polite" style={styles.sendStatusText}>
                {t(
                  agentState.cancellationKind === "team_lead_interrupt"
                    ? "composer.cancel.interruptingTeamLead"
                    : "composer.cancel.waitingForCleanup",
                )}
              </Text>
            ) : null}
            {!isCancellingAgent && recoveredTarget === composerTarget ? (
              <Text role="status" accessibilityLiveRegion="polite" style={styles.sendStatusText}>
                {t("composer.cancel.runtimeRecovered")}
              </Text>
            ) : null}

            <View ref={messageInputContainerRef} style={styles.messageInputContainer}>
              <ComposerAutocomplete
                visible={autocompleteVisible}
                anchorRef={messageInputContainerRef}
                options={autocomplete.options}
                selectedIndex={autocomplete.selectedIndex}
                onSelect={handleAutocompleteSelect}
                isLoading={autocomplete.isLoading}
                errorMessage={autocomplete.errorMessage}
                loadingText={autocomplete.loadingText}
                emptyText={autocomplete.emptyText}
              />

              {/* MessageInput handles text, attachments, and actions. */}
              <RenderProfile id="MessageInput">
                <StableMessageInput
                  key={
                    liveAgentComposer && isElectronRuntime() ? `${serverId}:${agentId}` : undefined
                  }
                  ref={messageInputRef}
                  value={userInput}
                  onChangeText={handleUserInputChange}
                  onSubmit={handleSubmit}
                  onSubmitOverride={isSubmitLoading ? undefined : handleBtwSubmit}
                  hasExternalContent={hasExternalContent}
                  allowEmptySubmit={allowEmptySubmit}
                  submitButtonAccessibilityLabel={
                    isBtwInput ? t("agentBtw.submitCommand") : submitButtonAccessibilityLabel
                  }
                  submitButtonTestID={submitButtonTestID}
                  submitIcon={submitIcon}
                  isSubmitDisabled={!isBtwInput && isSubmitDisabled}
                  isSubmitLoading={!isBtwInput && isSubmitLoadingVisible}
                  preserveHeightOnSubmit={submitBehavior === "preserve-and-lock"}
                  attachments={selectedAttachments}
                  cwd={cwd}
                  attachmentMenuItems={attachmentMenuItems}
                  onAttachButtonRef={handleAttachButtonRef}
                  onAddImages={addImages}
                  onPasteFiles={handleFilesPasted}
                  isAttachmentPasteDisabled={attachmentsDisabled}
                  onPasteImages={handleNativePasteImages}
                  client={client}
                  liveOmpAgentId={
                    liveAgentComposer &&
                    inputMode === "chat" &&
                    agentState.provider === "omp" &&
                    isElectronRuntime()
                      ? agentId
                      : undefined
                  }
                  liveOmpModel={agentState.model}
                  composerPredictionEnabled={appSettings.composerPrediction}
                  composerPredictionBlocked={
                    autocompleteVisible || isUploadingFile || pendingNativeImagePastes > 0
                  }
                  placeholder={messagePlaceholder}
                  autoFocus={messageInputAutoFocus}
                  autoFocusKey={`${serverId}:${agentId}:${autoFocusKey ?? ""}`}
                  disabled={inputDisabled}
                  leftContent={leftContent}
                  rightLeadingContent={rightLeadingContent}
                  activeActionContent={activeActionContent}
                  isAgentRunning={isAgentRunning}
                  defaultSendBehavior={activeSendBehavior}
                  onQueue={teamSelected ? undefined : handleQueue}
                  onSubmitLoadingPress={
                    isBtwInput || isSubmitLoading ? undefined : submitLoadingPressHandler
                  }
                  onKeyPress={handleCommandKeyPress}
                  onSelectionChange={handleSelectionChange}
                  onFocusChange={handleFocusChange}
                  onHeightChange={onComposerHeightChange}
                  inputWrapperStyle={inputWrapperStyle ?? styles.inputWrapper}
                  attachmentSlot={attachmentTray}
                  inputMode={inputMode}
                  readOnly={readOnly}
                  textReplacementKey={textReplacementKey}
                  submitLabel={submitLabel}
                />
              </RenderProfile>
              <Combobox
                options={githubSearchOptions}
                value=""
                onSelect={noop}
                keepOpenOnSelect
                searchable
                searchPlaceholder={t("composer.github.searchPlaceholder", {
                  context: forgePresentation.changeRequestContext,
                })}
                title={t("composer.github.title", {
                  context: forgePresentation.changeRequestContext,
                })}
                open={isGithubPickerOpen}
                onOpenChange={handleGithubPickerOpenChange}
                onSearchQueryChange={setGithubSearchQuery}
                desktopPlacement="top-start"
                anchorRef={attachButtonRef}
                emptyText={githubEmptyText}
                renderOption={renderGithubPickerOption}
              />
            </View>
          </View>
        </FileDropZone>
      </Animated.View>
    </>
  );
}

const animatedStaticStyles = RNStyleSheet.create({
  container: {
    flexDirection: "column",
    position: "relative",
  },
});

const styles = StyleSheet.create((theme: Theme) => ({
  inputWrapper: {
    backgroundColor: theme.colors.surfaceComposer,
  },
  borderSeparator: {
    height: theme.borderWidth[1],
    backgroundColor: theme.colors.border,
  },
  inputAreaContainer: {
    position: "relative",
    minHeight: FOOTER_HEIGHT,
    marginHorizontal: "auto",
    alignItems: "center",
    width: "100%",
    overflow: "visible",
    paddingHorizontal: theme.spacing[4],
    paddingBottom: theme.spacing[4],
  },
  inputAreaLocked: {
    opacity: 0.6,
  },
  inputAreaContent: {
    width: "100%",
    maxWidth: MAX_CONTENT_WIDTH,
    gap: theme.spacing[3],
  },
  messageInputContainer: {
    position: "relative",
    width: "100%",
    gap: theme.spacing[3],
  },
  cancelButton: {
    width: 28,
    height: 28,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface4,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: theme.spacing[3],
  },
  rightControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  contextWindowMeterSlot: {
    width: 28,
    height: 28,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  quotaEntrySlot: {
    width: "auto",
  },
  iconButtonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  attachmentTray: {
    flexDirection: "row",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  tooltipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  tooltipText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.popoverForeground,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  sendErrorText: {
    color: theme.colors.palette.red[500],
    fontSize: theme.fontSize.base,
  },
  sendFeedback: {
    gap: theme.spacing[2],
    alignItems: "flex-start",
  },
  sendStatusText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
})) as unknown as Record<string, object>;

const ThemedSquare = withUnistyles(Square);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const ThemedGitPullRequest = withUnistyles(GitPullRequest);
const ThemedCircleDot = withUnistyles(CircleDot);
const ThemedPaperclip = withUnistyles(Paperclip);
const ThemedImageIcon = withUnistyles(ImageIcon);
const ThemedClipboardPaste = withUnistyles(ClipboardPaste);
const ThemedGlobe2 = withUnistyles(Globe2);
const ThemedMonitor = withUnistyles(Monitor);
const ThemedFileText = withUnistyles(FileText);
const ThemedFolder = withUnistyles(Folder);
const ThemedQuote = withUnistyles(Quote);
const ThemedScanLine = withUnistyles(ScanLine);
const iconForegroundMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const iconForegroundMutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const filledIconForegroundMapping = (theme: Theme) => ({
  color: theme.colors.foreground,
  fill: theme.colors.foreground,
});

function renderForgeAttachmentIcon(icon: string): ReactElement {
  return (
    <ForgeBrandIcon iconKind={icon} size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />
  );
}

const githubPrPillIcon = (
  <ThemedGitPullRequest size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
);
const githubIssuePillIcon = (
  <ThemedCircleDot size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
);
const filePillIcon = <ThemedFileText size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />;
const quotedContentPillIcon = (
  <ThemedQuote size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
);
const directoryPillIcon = (
  <ThemedFolder size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
);
