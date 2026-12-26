import type { AgentProvider } from "@omp-desktop/protocol/agent-types";
import type { JsonValue } from "@omp-desktop/protocol/agent-types";
import type { WorkspaceFileTabTarget } from "@/workspace/file-open";

export interface WorkspaceDraftTabSetup {
  provider: AgentProvider;
  cwd: string;
  modeId: string | null;
  /** Explicit for this draft; never inherited from the source conversation. */
  workflowMode?: "chat";
  /** The source agent when the draft is a non-primary conversation. */
  callerAgentId?: string;
  model: string | null;
  thinkingOptionId: string | null;
  featureValues: Record<string, unknown>;
}

export interface WorkspaceWorkingDiffTabTarget {
  kind: "working_diff";
  focusPath?: string;
  focusRequestId?: number;
}

export type PluginWorkspaceTabTarget =
  | {
      kind: "plugin";
      pluginId: string;
      panelId: string;
      owner?: "desktop" | "daemon";
      context: "workspace";
    }
  | {
      kind: "plugin";
      pluginId: string;
      panelId: string;
      owner?: "desktop" | "daemon";
      context: "agent";
      agentId: string;
    };

export type WorkspaceTabTarget = (
  | { kind: "new_tab" }
  | {
      kind: "draft";
      draftId: string;
      setup?: WorkspaceDraftTabSetup;
    }
  | { kind: "agent"; agentId: string }
  | { kind: "agent_btw"; agentId: string }
  | { kind: "prompt_analysis"; agentId: string }
  | { kind: "provider_subagent"; parentAgentId: string; subagentId: string }
  | { kind: "terminal"; terminalId: string }
  | { kind: "background_process"; agentId: string; processId: string }
  | { kind: "files" }
  | { kind: "pull_request" }
  | WorkspaceFileTabTarget
  | { kind: "local_file"; previewId: string; name: string }
  | WorkspaceWorkingDiffTabTarget
  | PluginWorkspaceTabTarget
  | { kind: "setup"; workspaceId: string }
  | { kind: "workspace_overview"; workspaceId: string }
  | { kind: "quick_actions"; workspaceId: string }
  | { kind: "commit_diff"; sha: string }
) & { workspaceId?: string };

export interface WorkspaceTab {
  tabId: string;
  target: WorkspaceTabTarget;
  createdAt: number;
  state?: JsonValue;
}

export function buildWorkspaceTabPersistenceKey(input: {
  serverId: string;
  workspaceId: string;
}): string | null {
  const serverId = input.serverId.trim();
  const workspaceId = input.workspaceId.trim();
  if (!serverId || !workspaceId) {
    return null;
  }
  return `${serverId}:${workspaceId}`;
}

/** A project owns one pane tree irrespective of the number of its workspaces. */
export function buildProjectLayoutKey(input: {
  serverId: string;
  projectId: string;
}): string | null {
  const serverId = input.serverId.trim();
  const projectId = input.projectId.trim();
  return serverId && projectId ? `${serverId}:project:${encodeURIComponent(projectId)}` : null;
}

export function layoutKeyScopeForServer(
  key: string,
  serverId: string,
  workspaces?: ReadonlyMap<string, unknown>,
): "project" | "legacy" | null {
  if (!key.startsWith(`${serverId}:`)) return null;
  // Project IDs are encoded; server IDs may themselves contain colons.
  const marker = key.lastIndexOf(":project:");
  if (marker >= 0) return marker === serverId.length ? "project" : null;
  // Legacy workspace IDs were not encoded. Require a known owner for ambiguous keys.
  return key.lastIndexOf(":") === serverId.length || workspaces?.has(key.slice(serverId.length + 1))
    ? "legacy"
    : null;
}
