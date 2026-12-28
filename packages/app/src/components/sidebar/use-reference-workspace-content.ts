import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  buildDraftWorkspaceAttachmentScopeKey,
  useWorkspaceAttachmentsStore,
} from "@/attachments/workspace-attachments-store";
import { resolveFocusedChatTarget } from "@/composer/focused-chat-target";
import { useToast } from "@/contexts/toast-context";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { pickWorkspacePrimaryAgentId } from "@/subagents/policies";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { resolveProjectLayoutKey } from "@/workspace-tabs/project-scope";
import { getParentAgentIdFromLabels } from "@omp-desktop/protocol/agent-labels";

export function useReferenceWorkspaceContent(workspace: SidebarWorkspaceEntry) {
  const { t } = useTranslation();
  const toast = useToast();
  const activeWorkspace = useActiveWorkspaceSelection();
  const supportsAgentForkContext = useHostFeature(workspace.serverId, "agentForkContext");
  const activeWorkspaceKey = activeWorkspace ? resolveProjectLayoutKey(activeWorkspace) : null;
  const layout = useWorkspaceLayoutStore((state) =>
    activeWorkspaceKey ? state.layoutByWorkspace[activeWorkspaceKey] : undefined,
  );
  const focusTab = useWorkspaceLayoutStore((state) => state.focusTab);
  const [isPending, setIsPending] = useState(false);
  const focusedChat = useMemo(
    () =>
      activeWorkspace
        ? resolveFocusedChatTarget({ serverId: activeWorkspace.serverId, layout })
        : null,
    [activeWorkspace, layout],
  );
  const canReferenceContent =
    supportsAgentForkContext && activeWorkspace !== null && focusedChat !== null;

  const referenceContent = useCallback(async () => {
    if (!activeWorkspace || !activeWorkspaceKey || !focusedChat || isPending) return;

    setIsPending(true);
    try {
      const client = getHostRuntimeStore().getClient(workspace.serverId);
      if (!client) throw new Error(t("sidebar.workspace.toasts.hostDisconnected"));

      const history = await client.fetchAgentHistory({
        filter: { includeArchived: true, workspaceIds: [workspace.workspaceId] },
        sort: [{ key: "created_at", direction: "asc" }],
        page: { limit: 200 },
      });
      const agentId = pickWorkspacePrimaryAgentId(
        history.entries.map(({ agent }) => ({
          id: agent.id,
          workspaceId: agent.workspaceId,
          parentAgentId: getParentAgentIdFromLabels(agent.labels),
          createdAt: agent.createdAt,
          archivedAt: agent.archivedAt,
        })),
        workspace.workspaceId,
      );
      if (!agentId) throw new Error(t("sidebar.workspace.toasts.referenceContentFailed"));

      const payload = await client.buildAgentForkContext(agentId);
      if (!payload.attachment)
        throw new Error(t("sidebar.workspace.toasts.referenceContentFailed"));

      // A project route can host several workspaces and chats. Bind the snapshot
      // to the selected composer, not to the workspace in the URL.
      const scopeKey =
        focusedChat.kind === "draft"
          ? buildDraftWorkspaceAttachmentScopeKey(focusedChat.draftId)
          : focusedChat.draftKey;

      useWorkspaceAttachmentsStore.getState().addWorkspaceAttachment({
        scopeKey,
        attachment: {
          kind: "chat_history",
          id: `chat_history:${focusedChat.draftKey}:${workspace.serverId}:${agentId}`,
          attachment: {
            ...payload.attachment,
            title: workspace.title ?? workspace.name,
          },
          source: {
            serverId: workspace.serverId,
            agentId,
            boundaryMessageId: payload.boundaryMessageId,
            boundaryCursor: payload.boundaryCursor,
            itemCount: payload.itemCount,
          },
        },
      });
      // Fetching history can outlast a tab switch. Keep the reference in the
      // original draft without taking focus back from a different conversation.
      const current = resolveFocusedChatTarget({
        serverId: activeWorkspace.serverId,
        layout: useWorkspaceLayoutStore.getState().layoutByWorkspace[activeWorkspaceKey],
      });
      if (current?.tabId === focusedChat.tabId && current.draftKey === focusedChat.draftKey) {
        focusTab(activeWorkspaceKey, focusedChat.tabId);
      }
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : t("sidebar.workspace.toasts.referenceContentFailed"),
      );
    } finally {
      setIsPending(false);
    }
  }, [activeWorkspace, activeWorkspaceKey, focusTab, focusedChat, isPending, t, toast, workspace]);

  return { canReferenceContent, isPending, referenceContent };
}
