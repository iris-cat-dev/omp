import type { TFunction } from "i18next";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import {
  buildWorktreeArchiveRiskReasons,
  toWorktreeArchiveRisk,
} from "@/git/worktree-archive-warning";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import type { ConfirmDialogInput } from "@/utils/confirm-dialog";
import {
  captureWorkspaceTabCleanup,
  closeWorkspaceAgentTabs,
  type WorkspaceTabCleanupSnapshot,
} from "@/workspace/workspace-tab-cleanup";

export interface DeleteWorkspaceInput {
  serverId: string;
  workspaceId: string;
}

export interface WorkspaceDeleteConfirmationTarget {
  name: string;
  title?: string | null;
  workspaceKind: WorkspaceDescriptor["workspaceKind"];
  worktreeSlug?: string;
  isManagedWorktree?: boolean;
  currentBranch?: string | null;
  workspaceDirectoryLabel?: string;
  archiveHasUncommittedChanges?: boolean | null;
  archiveUnpushedCommitCount?: number | null;
  diffStat?: { additions: number; deletions: number } | null;
}

export function isManagedWorktreeWorkspace(
  workspace: Pick<
    WorkspaceDeleteConfirmationTarget,
    "workspaceKind" | "worktreeSlug" | "isManagedWorktree"
  >,
): boolean {
  if (workspace.workspaceKind !== "worktree") {
    return false;
  }
  return workspace.isManagedWorktree ?? Boolean(workspace.worktreeSlug);
}

export function buildWorkspaceDeleteConfirmation(
  workspace: WorkspaceDeleteConfirmationTarget,
  t: TFunction,
): ConfirmDialogInput {
  const displayName = workspace.title?.trim() || workspace.name;
  const managedWorktree = isManagedWorktreeWorkspace(workspace);
  const worktreeMeta = managedWorktree
    ? workspace.currentBranch?.trim() || workspace.worktreeSlug || workspace.workspaceDirectoryLabel
    : undefined;
  const subjectMeta = worktreeMeta && worktreeMeta !== displayName ? worktreeMeta : undefined;
  const details = managedWorktree
    ? buildWorktreeArchiveRiskReasons(toWorktreeArchiveRisk(workspace), {
        title: (workspaceName) =>
          t("workspace.git.actions.archiveWarning.title", { workspaceName }),
        confirm: t("workspace.git.actions.archiveWarning.confirm"),
        cancel: t("workspace.git.actions.archiveWarning.cancel"),
        uncommittedChanges: t("workspace.git.actions.archiveWarning.uncommittedChanges"),
        uncommittedChangesWithDiff: (diffStat) =>
          t("workspace.git.actions.archiveWarning.uncommittedChangesWithDiff", { diffStat }),
        addedLine: (count) =>
          count === 1
            ? t("workspace.git.actions.archiveWarning.addedLine", { count })
            : t("workspace.git.actions.archiveWarning.addedLines", { count }),
        deletedLine: (count) =>
          count === 1
            ? t("workspace.git.actions.archiveWarning.deletedLine", { count })
            : t("workspace.git.actions.archiveWarning.deletedLines", { count }),
        unpushedCommit: (count) =>
          count === 1
            ? t("workspace.git.actions.archiveWarning.unpushedCommit", { count })
            : t("workspace.git.actions.archiveWarning.unpushedCommits", { count }),
      })
    : [];

  return {
    title: t(
      managedWorktree
        ? "sidebar.workspace.confirmations.deleteWorktreeTitle"
        : "sidebar.workspace.confirmations.deleteTitle",
    ),
    subject: displayName,
    ...(subjectMeta ? { subjectMeta } : {}),
    message: t(
      managedWorktree
        ? "sidebar.workspace.confirmations.deleteWorktreeMessage"
        : "sidebar.workspace.confirmations.deleteMessage",
    ),
    ...(details.length > 0 ? { details } : {}),
    confirmLabel: t("sidebar.workspace.actions.delete"),
    cancelLabel: t("sidebar.workspace.confirmations.cancel"),
    destructive: true,
  };
}

type DeleteWorkspaceClient = Pick<DaemonClient, "deleteWorkspace">;

function removeAgentIds<T>(current: Map<string, T>, agentIds: ReadonlySet<string>): Map<string, T> {
  let next: Map<string, T> | null = null;
  for (const agentId of agentIds) {
    if (!current.has(agentId)) {
      continue;
    }
    next ??= new Map(current);
    next.delete(agentId);
  }
  return next ?? current;
}

function removeDeletedWorkspaceAgents(snapshot: WorkspaceTabCleanupSnapshot): void {
  const store = useSessionStore.getState();
  store.setAgents(snapshot.serverId, (current) => removeAgentIds(current, snapshot.agentIds));
  store.setAgentDetails(snapshot.serverId, (current) => removeAgentIds(current, snapshot.agentIds));
}

export async function deleteWorkspaceWithCleanup(
  client: DeleteWorkspaceClient,
  input: DeleteWorkspaceInput,
): Promise<void> {
  const tabCleanup = captureWorkspaceTabCleanup(input);
  const result = await client.deleteWorkspace(input.workspaceId);
  if (result.error) {
    throw new Error(result.error);
  }

  closeWorkspaceAgentTabs(tabCleanup);
  removeDeletedWorkspaceAgents(tabCleanup);
}
