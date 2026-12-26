import type { ForgeSearchItem } from "@omp-desktop/protocol/messages";
import type { ActiveTurnBehavior } from "@omp-desktop/protocol/messages";
import type {
  AttachmentMetadata,
  ComposerAttachment,
  UserComposerAttachment,
} from "@/attachments/types";
import {
  isWorkspaceAttachment,
  userAttachmentsOnly,
} from "@/attachments/workspace-attachment-utils";
import {
  splitComposerAttachmentsForSubmit,
  type ComposerAttachmentSubmitFormat,
} from "@/composer/attachments/submit";
import { createUserMessage, generateMessageId, type UserMessageItem } from "@/types/stream";
import type { MessageSubmissionRejectionOutcome } from "@/composer/submission/model";
import type { PickedImageAttachmentInput } from "@/hooks/image-attachment-picker";
import { i18n } from "@/i18n/i18next";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import { assertLocalModelBridgeReady } from "@/runtime/local-model-bridge-runtime";
import { getComposerAttachmentImages } from "@/attachments/composer-images";
import {
  bindSendTiming,
  getSendDispatchObserver,
  recordSendAck,
  recordSendFailure,
  recordSendQueued,
  takeQueuedSendTiming,
  type SendActionTime,
  type SendTiming,
} from "@/performance/send-timing";

export interface QueuedComposerMessage {
  id: string;
  text: string;
  attachments: ComposerAttachment[];
  workflowLocale?: string;
  /** A failed interrupt must never be resent by automatic queue dispatch. */
  requiresManualRetry?: boolean;
}

export interface AttachmentPersister {
  persistFromBlob: (input: {
    blob: Blob;
    mimeType: string;
    fileName: string | null;
  }) => Promise<AttachmentMetadata>;
  persistFromFileUri: (input: {
    uri: string;
    mimeType: string;
    fileName: string | null;
  }) => Promise<AttachmentMetadata>;
  persistFromDataUrl: (input: {
    dataUrl: string;
    mimeType: string;
    fileName: string | null;
  }) => Promise<AttachmentMetadata>;
  deleteAttachments: (metadata: AttachmentMetadata[]) => Promise<void> | void;
}

export interface ComposerSendClient {
  sendAgentMessage: (
    agentId: string,
    text: string,
    options: {
      messageId: string;
      onDispatched?: () => void;
      activeTurnBehavior?: ActiveTurnBehavior;
      workflowLocale?: string;
      images: Array<{ data: string; mimeType: string }>;
      attachments: ReturnType<typeof splitComposerAttachmentsForSubmit>["attachments"];
    },
  ) => Promise<void>;
  uploadFile: (input: { fileName: string; mimeType: string; bytes: Uint8Array }) => Promise<{
    requestId: string;
    file: {
      type: "uploaded_file";
      id: string;
      fileName: string;
      mimeType: string;
      size: number;
      path: string;
    } | null;
    error: string | null;
  }>;
}

export interface ComposerCancelClient {
  cancelAgent: (agentId: string) => Promise<void> | void;
}

export interface MessageSubmissionWriter {
  begin: (agentId: string, message: UserMessageItem) => void;
  accept: (agentId: string, clientMessageId: string) => void;
  reject: (agentId: string, clientMessageId: string) => MessageSubmissionRejectionOutcome;
}

export interface QueueWriter {
  read: (agentId: string) => QueuedComposerMessage[];
  write: (
    updater: (prev: Map<string, QueuedComposerMessage[]>) => Map<string, QueuedComposerMessage[]>,
  ) => void;
}

export async function pickAndPersistImages(input: {
  pickImages: () => Promise<PickedImageAttachmentInput[] | null>;
  persister: Pick<
    AttachmentPersister,
    "persistFromBlob" | "persistFromFileUri" | "persistFromDataUrl"
  >;
}): Promise<AttachmentMetadata[]> {
  const result = await input.pickImages();
  if (!result?.length) return [];
  return await Promise.all(
    result.map(async (picked) => {
      const fileName = picked.fileName ?? null;
      const mimeType = picked.mimeType;
      if (picked.source.kind === "blob") {
        return await input.persister.persistFromBlob({
          blob: picked.source.blob,
          mimeType,
          fileName,
        });
      }
      if (picked.source.kind === "data_url") {
        return await input.persister.persistFromDataUrl({
          dataUrl: picked.source.dataUrl,
          mimeType,
          fileName,
        });
      }
      return await input.persister.persistFromFileUri({
        uri: picked.source.uri,
        mimeType,
        fileName,
      });
    }),
  );
}

export async function uploadFileAttachments(input: {
  client: ComposerSendClient;
  files: Array<{ fileName: string; mimeType: string; bytes: Uint8Array }>;
}): Promise<Extract<ComposerAttachment, { kind: "file" }>[]> {
  const result: Extract<ComposerAttachment, { kind: "file" }>[] = [];

  for (const file of input.files) {
    const response = await input.client.uploadFile(file);
    if (response.error || !response.file) {
      throw new Error(response.error ?? "Upload failed.");
    }
    result.push({ kind: "file", attachment: response.file });
  }

  return result;
}

export function removeComposerAttachmentAtIndex<T extends ComposerAttachment>(input: {
  attachments: T[];
  index: number;
  deleteAttachments: AttachmentPersister["deleteAttachments"];
}): T[] {
  const removed = input.attachments[input.index];
  const images = removed ? getComposerAttachmentImages(removed) : [];
  if (images.length > 0) {
    void input.deleteAttachments(images);
  }
  return input.attachments.filter((_, i) => i !== input.index);
}

export interface CancelComposerAgentInput {
  client: ComposerCancelClient | null;
  agentId: string;
  isAgentRunning: boolean;
  isCancellingAgent: boolean;
  isConnected: boolean;
}

export function cancelComposerAgent(input: CancelComposerAgentInput): Promise<void> | null {
  if (!input.isAgentRunning || input.isCancellingAgent) return null;
  if (!input.isConnected || !input.client) return null;
  try {
    return Promise.resolve(input.client.cancelAgent(input.agentId));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function isAgentCancellationUnacknowledged(
  error: unknown,
): error is Error & { code: string } {
  return (
    error instanceof Error && "code" in error && error.code === "agent_cancellation_unacknowledged"
  );
}

export function isTeamLeadCancellationUnacknowledged(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "team_lead_cancellation_unacknowledged"
  );
}

export async function withRetainedComposerImages<T>(
  attachments: readonly ComposerAttachment[],
  submit: () => Promise<T>,
): Promise<T> {
  const releases: Array<() => void> = [];
  for (const attachment of attachments) {
    for (const image of getComposerAttachmentImages(attachment)) {
      releases.push(retainAttachmentForGarbageCollection(image.id));
    }
  }

  try {
    return await submit();
  } finally {
    for (const release of releases) {
      release();
    }
  }
}

export interface DispatchComposerAgentMessageInput {
  client: ComposerSendClient;
  agentId: string;
  agentProvider?: string;
  text: string;
  attachments: ComposerAttachment[];
  attachmentSubmitFormat?: ComposerAttachmentSubmitFormat;
  encodeImages: (
    images: AttachmentMetadata[],
  ) => Promise<Array<{ data: string; mimeType: string }> | undefined>;
  submission: MessageSubmissionWriter;
  prepare?: () => Promise<void>;
  activeTurnBehavior?: ActiveTurnBehavior;
  workflowLocale?: string;
  activeTurnId?: string;
  sendTiming?: { timing: SendTiming; serverId: string };
}

export async function dispatchComposerAgentMessage(
  input: DispatchComposerAgentMessageInput,
): Promise<void> {
  assertLocalModelBridgeReady(input.client, input.agentProvider);
  const wirePayload = splitComposerAttachmentsForSubmit(input.attachments, {
    format: input.attachmentSubmitFormat,
  });
  const clientMessageId = generateMessageId();
  const timing = input.sendTiming?.timing;
  if (input.sendTiming) {
    bindSendTiming(
      timing,
      clientMessageId,
      input.sendTiming.serverId,
      input.agentId,
      input.activeTurnId,
    );
  }
  const userMessage = createUserMessage({
    clientMessageId,
    text: input.text,
    timestamp: new Date(),
    images: wirePayload.images,
    attachments: wirePayload.attachments,
    ...(input.activeTurnBehavior === "steer" && input.activeTurnId
      ? { turnId: input.activeTurnId }
      : {}),
  });
  input.submission.begin(input.agentId, userMessage);
  try {
    if (input.prepare) {
      await input.prepare();
    }
    const imagesData = await input.encodeImages(wirePayload.images);
    assertLocalModelBridgeReady(input.client, input.agentProvider);
    const onDispatched = getSendDispatchObserver(timing);
    await input.client.sendAgentMessage(input.agentId, input.text, {
      messageId: clientMessageId,
      ...(onDispatched ? { onDispatched } : {}),
      ...(input.activeTurnBehavior ? { activeTurnBehavior: input.activeTurnBehavior } : {}),
      ...(input.workflowLocale ? { workflowLocale: input.workflowLocale } : {}),
      images: imagesData ?? [],
      attachments: wirePayload.attachments,
    });
    recordSendAck(timing);
    input.submission.accept(input.agentId, clientMessageId);
  } catch (error) {
    input.submission.reject(input.agentId, clientMessageId);
    throw error;
  }
}

export interface QueueComposerMessageInput {
  agentId: string;
  text: string;
  attachments: ComposerAttachment[];
  workflowLocale?: string;
  queue: QueueWriter;
  actionTime?: SendActionTime;
}

export interface QueueComposerMessageResult {
  queued: QueuedComposerMessage | null;
}

export function queueComposerMessage(input: QueueComposerMessageInput): QueueComposerMessageResult {
  const trimmed = input.text.trim();
  if (!trimmed && input.attachments.length === 0) {
    return { queued: null };
  }
  const item: QueuedComposerMessage = {
    id: generateMessageId(),
    text: trimmed,
    attachments: input.attachments,
    ...(input.workflowLocale ? { workflowLocale: input.workflowLocale } : {}),
  };
  recordSendQueued(input.actionTime, item.id);
  input.queue.write((prev) => {
    const next = new Map(prev);
    next.set(input.agentId, [...(prev.get(input.agentId) ?? []), item]);
    return next;
  });
  return { queued: item };
}

export function moveQueuedComposerMessageTo(input: {
  agentId: string;
  messageId: string;
  targetMessageId: string;
  queue: QueueWriter;
}): void {
  input.queue.write((prev) => {
    const messages = prev.get(input.agentId);
    if (!messages || input.messageId === input.targetMessageId) return prev;
    const index = messages.findIndex((message) => message.id === input.messageId);
    const target = messages.findIndex((message) => message.id === input.targetMessageId);
    // A drag may outlive dispatch/removal of either endpoint. Never restore its snapshot.
    if (index < 0 || target < 0) return prev;

    const reordered = [...messages];
    const [message] = reordered.splice(index, 1);
    reordered.splice(target, 0, message!);
    const next = new Map(prev);
    next.set(input.agentId, reordered);
    return next;
  });
}

export interface EditQueuedComposerMessageInput {
  agentId: string;
  messageId: string;
  queue: QueueWriter;
}

export interface EditQueuedComposerMessageResult {
  text: string;
  attachments: UserComposerAttachment[];
}

export function editQueuedComposerMessage(
  input: EditQueuedComposerMessageInput,
): EditQueuedComposerMessageResult | null {
  const item = input.queue.read(input.agentId).find((q) => q.id === input.messageId);
  if (!item) return null;
  input.queue.write((prev) => {
    const next = new Map(prev);
    const remaining = (prev.get(input.agentId) ?? []).filter((q) => q.id !== input.messageId);
    if (remaining.length > 0) {
      next.set(input.agentId, remaining);
    } else {
      next.delete(input.agentId);
    }
    return next;
  });
  return {
    text: item.text,
    attachments: userAttachmentsOnly(item.attachments),
  };
}

export interface SendQueuedComposerMessageNowInput {
  agentId: string;
  messageId: string;
  queue: QueueWriter;
  submitMessage: (
    input: Pick<QueuedComposerMessage, "text" | "attachments" | "workflowLocale">,
    timing?: SendTiming,
  ) => Promise<void>;
  failedToSendMessage?: string;
}

export type SendQueuedComposerMessageNowResult =
  | { status: "missing" }
  | { status: "submitted" }
  | { status: "failed"; error: unknown; errorMessage: string };

export async function sendQueuedComposerMessageNow(
  input: SendQueuedComposerMessageNowInput,
): Promise<SendQueuedComposerMessageNowResult> {
  const item = input.queue.read(input.agentId).find((q) => q.id === input.messageId);
  if (!item) return { status: "missing" };
  const timing = takeQueuedSendTiming(item.id);
  input.queue.write((prev) => {
    const next = new Map(prev);
    next.set(
      input.agentId,
      (prev.get(input.agentId) ?? []).filter((q) => q.id !== input.messageId),
    );
    return next;
  });
  try {
    const submission = {
      text: item.text,
      attachments: item.attachments,
      ...(item.workflowLocale ? { workflowLocale: item.workflowLocale } : {}),
    };
    if (timing === undefined) await input.submitMessage(submission);
    else await input.submitMessage(submission, timing);
    input.queue.write((prev) => {
      if ((prev.get(input.agentId)?.length ?? 0) > 0) return prev;
      const next = new Map(prev);
      next.delete(input.agentId);
      return next;
    });
    return { status: "submitted" };
  } catch (error) {
    recordSendFailure(timing);
    const retainedItem =
      isAgentCancellationUnacknowledged(error) || isTeamLeadCancellationUnacknowledged(error)
        ? { ...item, requiresManualRetry: true }
        : item;
    input.queue.write((prev) => {
      const next = new Map(prev);
      next.set(input.agentId, [retainedItem, ...(prev.get(input.agentId) ?? [])]);
      return next;
    });
    return {
      status: "failed",
      error,
      errorMessage:
        error instanceof Error
          ? error.message
          : (input.failedToSendMessage ?? i18n.t("composer.errors.failedToSend")),
    };
  }
}

export interface OpenComposerAttachmentInput {
  attachment: ComposerAttachment;
  setLightboxMetadata: (metadata: AttachmentMetadata) => void;
  openWorkspaceAttachment: (input: { attachment: ComposerAttachment }) => boolean;
  openExternalUrl: (url: string) => void;
}

export function openComposerAttachment(input: OpenComposerAttachmentInput): void {
  if (input.attachment.kind === "image") {
    input.setLightboxMetadata(input.attachment.metadata);
    return;
  }
  if (input.attachment.kind === "external_text") {
    input.openExternalUrl(input.attachment.externalResource.url);
    return;
  }
  if (
    input.attachment.kind === "file" ||
    input.attachment.kind === "directory" ||
    input.attachment.kind === "workspace_file" ||
    input.attachment.kind === "quoted_content" ||
    input.attachment.kind === "visual_feedback"
  ) {
    return;
  }
  if (isWorkspaceAttachment(input.attachment)) {
    input.openWorkspaceAttachment({ attachment: input.attachment });
    return;
  }
  input.openExternalUrl(input.attachment.item.url);
}

export function buildForgeAttachment(item: ForgeSearchItem): UserComposerAttachment {
  return item.kind === "change_request"
    ? { kind: "forge_change_request", item }
    : { kind: "forge_issue", item };
}

function isForgeAttachment(
  attachment: UserComposerAttachment,
): attachment is Extract<
  UserComposerAttachment,
  { kind: "forge_issue" | "forge_change_request" | "github_issue" | "github_pr" }
> {
  return (
    attachment.kind === "forge_issue" ||
    attachment.kind === "forge_change_request" ||
    // COMPAT(githubAttachmentKinds): added in v0.1.106, remove after 2026-12-28 once daemon floor >= v0.1.106
    attachment.kind === "github_issue" ||
    attachment.kind === "github_pr"
  );
}

export function toggleForgeAttachment(
  current: UserComposerAttachment[],
  item: ForgeSearchItem,
): UserComposerAttachment[] {
  const matches = (attachment: UserComposerAttachment) =>
    isForgeAttachment(attachment) &&
    attachment.item.kind === item.kind &&
    attachment.item.number === item.number;
  if (current.some(matches)) {
    return current.filter((attachment) => !matches(attachment));
  }
  return [...current, buildForgeAttachment(item)];
}

interface ToggleGithubAttachmentFromPickerInput {
  current: UserComposerAttachment[];
  item: ForgeSearchItem;
  markGithubAttachmentRemoved: (attachment: UserComposerAttachment) => void;
}

export function toggleGithubAttachmentFromPicker({
  current,
  item,
  markGithubAttachmentRemoved,
}: ToggleGithubAttachmentFromPickerInput): UserComposerAttachment[] {
  const existingAttachment = current.find(
    (attachment) =>
      isForgeAttachment(attachment) &&
      attachment.item.kind === item.kind &&
      attachment.item.number === item.number,
  );
  if (existingAttachment) {
    markGithubAttachmentRemoved(existingAttachment);
  }
  return toggleForgeAttachment(current, item);
}

export function findGithubItemByOption(
  items: readonly ForgeSearchItem[],
  optionId: string,
): ForgeSearchItem | undefined {
  return items.find((candidate) => `${candidate.kind}:${candidate.number}` === optionId);
}

export function isAttachmentSelectedForGithubItem(
  current: readonly ComposerAttachment[],
  item: ForgeSearchItem,
): boolean {
  return userAttachmentsOnly(current).some(
    (attachment) =>
      isForgeAttachment(attachment) &&
      attachment.item.kind === item.kind &&
      attachment.item.number === item.number,
  );
}

export const toggleGithubAttachment = toggleForgeAttachment;
