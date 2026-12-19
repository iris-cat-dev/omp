import type { ComposerAttachment, WorkspaceComposerAttachment } from "@/attachments/types";
import { useWorkspaceAttachmentsStore } from "@/attachments/workspace-attachments-store";
import { isPullRequestContextAttachment } from "@/attachments/workspace-attachment-utils";

export function getAttachmentKey(attachment: WorkspaceComposerAttachment): string {
  if (attachment.kind === "browser_element") {
    return JSON.stringify({
      type: "browser_element",
      url: attachment.attachment.url,
      selector: attachment.attachment.selector,
      tag: attachment.attachment.tag,
      text: attachment.attachment.text,
      html: attachment.attachment.outerHTML,
      comment: attachment.attachment.comment ?? null,
    });
  }
  if (isPullRequestContextAttachment(attachment)) {
    return JSON.stringify({
      kind: attachment.kind,
      id: attachment.id,
    });
  }
  if (attachment.kind === "chat_history") {
    return JSON.stringify({
      kind: attachment.kind,
      id: attachment.id,
    });
  }
  return JSON.stringify({
    type: "review",
    cwd: attachment.attachment.cwd,
    mode: attachment.attachment.mode,
    baseRef: attachment.attachment.baseRef ?? null,
    reviewDraftKey: attachment.reviewDraftKey,
    comments: attachment.attachment.comments.map((comment) => ({
      filePath: comment.filePath,
      side: comment.side,
      lineNumber: comment.lineNumber,
      body: comment.body,
    })),
  });
}

export function removeWorkspaceAttachmentsMatching(selectedKey: string): void {
  const { attachmentsByScope, setWorkspaceAttachments } = useWorkspaceAttachmentsStore.getState();
  for (const [scopeKey, attachments] of Object.entries(attachmentsByScope)) {
    const nextAttachments = attachments.filter(
      (attachment) => getAttachmentKey(attachment) !== selectedKey,
    );
    if (nextAttachments.length !== attachments.length) {
      setWorkspaceAttachments({ scopeKey, attachments: nextAttachments });
    }
  }
}

function isSentContextAttachment(
  attachment: ComposerAttachment,
): attachment is WorkspaceComposerAttachment {
  return (
    attachment.kind === "browser_element" ||
    attachment.kind === "chat_history" ||
    isPullRequestContextAttachment(attachment)
  );
}

export interface ClearedContextAttachments {
  isUnchanged(): boolean;
  restore(): void;
}

export function removeSentContextAttachments(
  attachments: readonly ComposerAttachment[],
  scopeKeys: readonly string[],
): ClearedContextAttachments | undefined {
  if (!attachments.some(isSentContextAttachment)) return;

  // The composer submits the store's objects. A new reference to the same
  // conversation (even with the same id) belongs to a different draft.
  const { setWorkspaceAttachments } = useWorkspaceAttachmentsStore.getState();
  const scopes = scopeKeys.map((key) => {
    const scopeKey = key.trim();
    const original = useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeKey];
    const remaining = original?.filter(
      (attachment) => !isSentContextAttachment(attachment) || !attachments.includes(attachment),
    );
    if (remaining && remaining.length !== original?.length) {
      setWorkspaceAttachments({ scopeKey, attachments: remaining });
    }
    const cleared = useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeKey];
    return { scopeKey, original, cleared };
  });
  return {
    isUnchanged() {
      const current = useWorkspaceAttachmentsStore.getState().attachmentsByScope;
      return scopes.every(({ scopeKey, cleared }) => current[scopeKey] === cleared);
    },
    restore() {
      for (const { scopeKey, original, cleared } of scopes) {
        if (original && original !== cleared) {
          setWorkspaceAttachments({ scopeKey, attachments: original });
        }
      }
    },
  };
}
