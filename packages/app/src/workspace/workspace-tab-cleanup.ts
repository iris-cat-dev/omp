import { useSessionStore } from "@/stores/session-store";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { layoutKeyScopeForServer, type WorkspaceTabTarget } from "@/workspace-tabs/model";
import { ARCHIVE_LAUNCHER_STATE } from "@/workspace-tabs/new-tab";
import { ensureProjectLayoutsMigrated } from "@/workspace-tabs/project-scope";
import { normalizeWorkspaceOpaqueId } from "@/utils/workspace-identity";

export interface WorkspaceTabCleanupSnapshot {
  serverId: string;
  workspaceId: string;
  agentIds: ReadonlySet<string>;
}

export function captureWorkspaceTabCleanup(input: {
  serverId: string;
  workspaceId: string;
}): WorkspaceTabCleanupSnapshot {
  const serverId = input.serverId.trim();
  const workspaceId = normalizeWorkspaceOpaqueId(input.workspaceId);
  const agentIds = new Set<string>();

  if (serverId && workspaceId) {
    const session = useSessionStore.getState().sessions[serverId];
    for (const agents of [session?.agentDetails.values(), session?.agents.values()]) {
      if (!agents) {
        continue;
      }
      for (const agent of agents) {
        if (normalizeWorkspaceOpaqueId(agent.workspaceId) === workspaceId) {
          agentIds.add(agent.id);
        }
      }
    }
  }

  return { serverId, workspaceId: workspaceId ?? "", agentIds };
}

function closeArchivedTab(key: string, tabId: string): void {
  const store = useWorkspaceLayoutStore.getState();
  if (!store.closeTab(key, tabId)) return;
  const remaining = store.getWorkspaceTabs(key);
  if (remaining.length && remaining.every((tab) => tab.target.kind === "new_tab")) {
    store.setTabState(key, remaining[0].tabId, ARCHIVE_LAUNCHER_STATE);
  }
}

export function closeArchivedAgentTabs(serverId: string, agentId: string): void {
  const store = useWorkspaceLayoutStore.getState();
  const workspaces = useSessionStore.getState().sessions[serverId]?.workspaces;
  for (const [key, pinned] of Object.entries(store.pinnedAgentIdsByWorkspace)) {
    if (pinned.has(agentId) && layoutKeyScopeForServer(key, serverId, workspaces)) {
      store.unpinAgent(key, agentId);
    }
  }
  for (const [key, layout] of Object.entries(store.layoutByWorkspace)) {
    if (!layoutKeyScopeForServer(key, serverId, workspaces)) continue;
    for (const tab of collectAllTabs(layout.root)) {
      if (tab.target.kind === "agent" && tab.target.agentId === agentId) {
        closeArchivedTab(key, tab.tabId);
      }
    }
  }
}

function belongsToWorkspace(
  target: WorkspaceTabTarget,
  snapshot: WorkspaceTabCleanupSnapshot,
): boolean {
  if (target.workspaceId) return target.workspaceId === snapshot.workspaceId;
  if (target.kind === "provider_subagent") return snapshot.agentIds.has(target.parentAgentId);
  return (
    (target.kind === "agent" ||
      target.kind === "agent_btw" ||
      target.kind === "background_process" ||
      target.kind === "prompt_analysis" ||
      (target.kind === "plugin" && target.context === "agent")) &&
    snapshot.agentIds.has(target.agentId)
  );
}

export function closeWorkspaceAgentTabs(snapshot: WorkspaceTabCleanupSnapshot): void {
  if (!snapshot.serverId || !snapshot.workspaceId) {
    return;
  }
  ensureProjectLayoutsMigrated(snapshot.serverId);

  const layoutStore = useWorkspaceLayoutStore.getState();
  const workspaces = useSessionStore.getState().sessions[snapshot.serverId]?.workspaces;
  for (const [workspaceKey, layout] of Object.entries(layoutStore.layoutByWorkspace)) {
    if (!layoutKeyScopeForServer(workspaceKey, snapshot.serverId, workspaces)) {
      continue;
    }

    for (const tab of collectAllTabs(layout.root)) {
      const target = tab.target;
      if (!belongsToWorkspace(target, snapshot)) continue;
      // A cold conversation can be identified by its tab before the directory loads.
      if (target.kind === "agent" && !snapshot.agentIds.has(target.agentId)) {
        layoutStore.unpinAgent(workspaceKey, target.agentId);
      }
      closeArchivedTab(workspaceKey, tab.tabId);
    }

    for (const agentId of layoutStore.pinnedAgentIdsByWorkspace[workspaceKey] ?? []) {
      if (snapshot.agentIds.has(agentId)) layoutStore.unpinAgent(workspaceKey, agentId);
    }
  }
}
