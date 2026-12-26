import type { FetchAgentsEntry } from "@omp-desktop/client/internal/daemon-client";
import type { AgentSnapshotPayload } from "@omp-desktop/protocol/messages";
import {
  applyArchivedAgentCloseResults,
  clearArchiveAgentPending,
} from "@/hooks/use-archive-agent";
import { queryClient } from "@/data/query-client";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { normalizeAgentSnapshot, projectAgentSnapshot } from "@/utils/agent-snapshots";
import {
  applyAgentDirectoryDelta,
  type AgentDirectoryDelta,
  removeAgentDirectoryReplica,
  replaceAgentPendingPermissions,
  replaceFetchedAgentDirectory,
  upsertAgentReplica,
} from "@/utils/agent-directory-sync";
import { reconcileAgentDirectory } from "@/utils/agent-directory-reconciliation";
import { applyLegacyDaemonWorkspaceOwnership } from "@/workspace/legacy-daemon-workspaces";

function projectAgentDirectoryEntry(agent: Agent): FetchAgentsEntry | null {
  return agent.projectPlacement
    ? { agent: projectAgentSnapshot(agent), project: agent.projectPlacement }
    : null;
}

export interface AgentLifecycleToken {
  readonly agentId: string;
  readonly version: number;
}

export class AgentDirectoryReplica {
  private readonly lifecycleVersions = new Map<string, number>();
  private readonly members = new Set<string>();

  constructor(
    private readonly serverId: string,
    private readonly onStoppedRunning: (agentId: string) => void,
    private readonly onRunningAgentRemoved: (agent: Agent) => void = () => undefined,
  ) {}

  captureTimeline(agentId: string): AgentLifecycleToken {
    return { agentId, version: this.lifecycleVersions.get(agentId) ?? 0 };
  }

  submitTimelineAgent(token: AgentLifecycleToken, payload: AgentSnapshotPayload): boolean {
    if (
      !this.members.has(token.agentId) ||
      token.version !== (this.lifecycleVersions.get(token.agentId) ?? 0)
    ) {
      return false;
    }
    const existing = useSessionStore.getState().sessions[this.serverId]?.agents.get(token.agentId);
    const timelineAgent = applyLegacyDaemonWorkspaceOwnership({
      serverId: this.serverId,
      agent: normalizeAgentSnapshot(payload, this.serverId),
    });
    const normalized: Agent = {
      ...timelineAgent,
      projectPlacement: timelineAgent.projectPlacement ?? existing?.projectPlacement,
    };
    const accepted = upsertAgentReplica(this.serverId, normalized);
    replaceAgentPendingPermissions(this.serverId, accepted);
    useSessionStore.getState().setAgentLastActivity(accepted.id, accepted.lastActivityAt);
    if (accepted.archivedAt) {
      clearArchiveAgentPending({ queryClient, serverId: this.serverId, agentId: accepted.id });
    }
    // A timeline read can observe completion before the directory subscription.
    // Report the accepted transition now; the later idle upsert then deduplicates naturally.
    if (existing?.status === "running" && accepted.status !== "running") {
      this.onStoppedRunning(accepted.id);
    }
    return true;
  }

  applyDelta(delta: AgentDirectoryDelta): void {
    const agentId = delta.kind === "remove" ? delta.agentId : delta.agent.id;
    const before = this.members.has(agentId);
    const session = useSessionStore.getState().sessions[this.serverId];
    const removedAgent =
      delta.kind === "remove"
        ? (session?.agents.get(agentId) ?? session?.agentDetails.get(agentId))
        : undefined;
    const result = applyAgentDirectoryDelta({ serverId: this.serverId, delta });
    if (delta.kind === "remove") {
      this.members.delete(delta.agentId);
      this.advance(delta.agentId);
      if (delta.archivedAt && !removedAgent?.archivedAt) {
        this.confirmArchive(agentId, delta.archivedAt);
      }
      if (removedAgent?.status === "running") this.onRunningAgentRemoved(removedAgent);
    } else {
      this.members.add(delta.agent.id);
      if (!before) this.advance(delta.agent.id);
    }
    if (result.stoppedRunning) this.onStoppedRunning(result.agentId);
  }

  commitSnapshot(
    entries: FetchAgentsEntry[],
    deltas: readonly AgentDirectoryDelta[],
    reportOmittedRunning = true,
  ): Map<string, Agent> {
    const session = useSessionStore.getState().sessions[this.serverId];
    const previous = session?.agents ?? new Map<string, Agent>();
    const reconciled = reconcileAgentDirectory({ previous, snapshot: entries, deltas });
    const nextIds = new Set(reconciled.entries.map((entry) => entry.agent.id));
    for (const agentId of this.members) {
      if (!nextIds.has(agentId)) this.advance(agentId);
    }
    for (const agentId of nextIds) {
      if (!this.members.has(agentId)) this.advance(agentId);
    }
    // A reconnect can skip the final idle event and return an active snapshot that
    // omits the now-archived agent. Preserve its old workspace through replacement.
    const removedRunningAgents: Agent[] = [];
    for (const [agentId, agent] of previous) {
      if (nextIds.has(agentId)) continue;
      if (reportOmittedRunning && agent.status === "running") removedRunningAgents.push(agent);
      removeAgentDirectoryReplica(this.serverId, agentId);
    }
    this.members.clear();
    for (const agentId of nextIds) this.members.add(agentId);
    const { agents } = replaceFetchedAgentDirectory({
      serverId: this.serverId,
      entries: reconciled.entries,
    });
    this.confirmBufferedArchives(deltas, nextIds, previous, session?.agentDetails);
    for (const agentId of reconciled.stoppedRunningAgentIds) this.onStoppedRunning(agentId);
    for (const agent of removedRunningAgents) this.onRunningAgentRemoved(agent);
    return agents;
  }

  private confirmBufferedArchives(
    deltas: readonly AgentDirectoryDelta[],
    nextIds: ReadonlySet<string>,
    previous: ReadonlyMap<string, Agent>,
    details?: ReadonlyMap<string, Agent>,
  ): void {
    // Buffered updates bypass applyDelta. An omission alone is not an archive,
    // and an upsert that restores the agent supersedes the removal.
    for (const delta of deltas) {
      if (delta.kind !== "remove" || !delta.archivedAt || nextIds.has(delta.agentId)) continue;
      const removed = previous.get(delta.agentId) ?? details?.get(delta.agentId);
      if (!removed?.archivedAt) this.confirmArchive(delta.agentId, delta.archivedAt);
    }
  }

  commitChanges(
    entries: FetchAgentsEntry[],
    removals: readonly { id: string }[],
    deltas: readonly AgentDirectoryDelta[],
    reportOmittedRunning = true,
  ): Map<string, Agent> {
    const previous = useSessionStore.getState().sessions[this.serverId]?.agents ?? new Map();
    const merged = new Map<string, FetchAgentsEntry>();
    for (const agent of previous.values()) {
      const entry = projectAgentDirectoryEntry(agent);
      if (entry) merged.set(agent.id, entry);
    }
    for (const entry of entries) merged.set(entry.agent.id, entry);
    const removalsAsDeltas: AgentDirectoryDelta[] = removals.map(({ id }) => ({
      kind: "remove",
      agentId: id,
    }));
    return this.commitSnapshot(
      Array.from(merged.values()),
      [...removalsAsDeltas, ...deltas],
      reportOmittedRunning,
    );
  }

  archive(agentId: string, archivedAt: string): void {
    this.advance(agentId);
    this.confirmArchive(agentId, archivedAt);
  }

  private confirmArchive(agentId: string, archivedAt: string): void {
    applyArchivedAgentCloseResults({
      queryClient,
      serverId: this.serverId,
      results: [{ agentId, archivedAt }],
      invalidateQueries: false,
    });
    clearArchiveAgentPending({ queryClient, serverId: this.serverId, agentId });
  }

  remove(agentId: string): void {
    const session = useSessionStore.getState().sessions[this.serverId];
    const removedAgent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    this.members.delete(agentId);
    this.advance(agentId);
    removeAgentDirectoryReplica(this.serverId, agentId);
    if (removedAgent?.status === "running") this.onRunningAgentRemoved(removedAgent);
  }

  private advance(agentId: string): void {
    this.lifecycleVersions.set(agentId, (this.lifecycleVersions.get(agentId) ?? 0) + 1);
  }
}
