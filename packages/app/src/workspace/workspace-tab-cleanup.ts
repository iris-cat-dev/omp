import { useSessionStore } from "@/stores/session-store";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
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

export function closeArchivedAgentTabs(serverId: string, agentId: string): void {
  const store = useWorkspaceLayoutStore.getState();
  const prefix = `${serverId}:`;
  for (const [key, pinned] of Object.entries(store.pinnedAgentIdsByWorkspace)) {
    if (key.startsWith(prefix) && pinned.has(agentId)) store.unpinAgent(key, agentId);
  }
  for (const [key, layout] of Object.entries(store.layoutByWorkspace)) {
    if (!key.startsWith(prefix)) continue;
    for (const tab of collectAllTabs(layout.root)) {
      if (tab.target.kind === "agent" && tab.target.agentId === agentId) {
        store.closeTab(key, tab.tabId);
      }
    }
  }
}

export function closeWorkspaceAgentTabs(snapshot: WorkspaceTabCleanupSnapshot): void {
  if (!snapshot.serverId || !snapshot.workspaceId) {
    return;
  }
  ensureProjectLayoutsMigrated(snapshot.serverId);

  const layoutStore = useWorkspaceLayoutStore.getState();
  const workspaceKeyPrefix = `${snapshot.serverId}:`;
  for (const [workspaceKey, layout] of Object.entries(layoutStore.layoutByWorkspace)) {
    if (!workspaceKey.startsWith(workspaceKeyPrefix)) {
      continue;
    }

    for (const tab of collectAllTabs(layout.root)) {
      const target = tab.target;
      let owned = target.workspaceId === snapshot.workspaceId;
      if (!target.workspaceId) {
        if (target.kind === "provider_subagent") {
          owned = snapshot.agentIds.has(target.parentAgentId);
        } else if (
          target.kind === "agent" ||
          target.kind === "agent_btw" ||
          target.kind === "background_process" ||
          target.kind === "prompt_analysis" ||
          (target.kind === "plugin" && target.context === "agent")
        ) {
          owned = snapshot.agentIds.has(target.agentId);
        }
      }
      if (owned) {
        // 会话详情尚未加载时，标签自身仍能确认归属。
        if (target.kind === "agent" && !snapshot.agentIds.has(target.agentId)) {
          layoutStore.unpinAgent(workspaceKey, target.agentId);
        }
        layoutStore.closeTab(workspaceKey, tab.tabId);
      }
    }

    for (const agentId of layoutStore.pinnedAgentIdsByWorkspace[workspaceKey] ?? []) {
      if (snapshot.agentIds.has(agentId)) layoutStore.unpinAgent(workspaceKey, agentId);
    }
  }
}
