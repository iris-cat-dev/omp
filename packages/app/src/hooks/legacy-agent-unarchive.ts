import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import { TEAM_WORKER_LABEL } from "@omp-desktop/protocol/agent-team";
import type { WorkspaceRecoveryState } from "@omp-desktop/protocol/messages";

type LegacyClient = Pick<
  DaemonClient,
  "fetchAgent" | "inspectWorkspaceRecovery" | "restoreWorkspace" | "refreshAgent"
>;

export function createLegacyAgentUnarchiver(
  client: LegacyClient,
  options: {
    supportsWorkspaceRecovery: boolean;
    isWorkspaceActive: (workspaceId: string) => boolean;
  },
): (agentId: string) => Promise<void> {
  const inspections = new Map<string, Promise<WorkspaceRecoveryState>>();
  const restores = new Map<string, Promise<void>>();
  let recoveryQueue = Promise.resolve();

  async function readArchivedAgent(agentId: string) {
    const agent = (await client.fetchAgent({ agentId }))?.agent;
    if (!agent || agent.id !== agentId) {
      throw new Error(`Agent not found: ${agentId}`);
    }
    if (Object.hasOwn(agent.labels, TEAM_WORKER_LABEL)) {
      throw new Error("Team Worker sessions can only be resumed by their team");
    }
    if (agent.archivedAt == null) return null;
    if (agent.status === "running" || agent.activeTurn) {
      throw new Error(`Cannot refresh a running agent: ${agentId}`);
    }
    return agent;
  }

  // Distinct workspace IDs can rebuild the same worktree. Inspect in queue order,
  // but share only workspace results: one stale agent must not block its siblings.
  async function recoverWorkspace(agentId: string, workspaceId: string): Promise<void> {
    if (options.isWorkspaceActive(workspaceId)) return;
    const existing = restores.get(workspaceId);
    if (existing) return existing;

    let inspection = inspections.get(workspaceId);
    if (!inspection) {
      inspection = client.inspectWorkspaceRecovery(workspaceId);
      inspections.set(workspaceId, inspection);
    }
    const recovery = await inspection;
    if (recovery.kind === "unavailable") {
      if (recovery.reason === "workspace_not_archived") return;
      throw new Error(recovery.message);
    }

    const current = await readArchivedAgent(agentId);
    if (current?.workspaceId !== workspaceId || options.isWorkspaceActive(workspaceId)) return;
    const restore = client.restoreWorkspace(workspaceId);
    restores.set(workspaceId, restore);
    await restore;
  }

  return async (agentId) => {
    let agent = await readArchivedAgent(agentId);
    while (
      agent?.workspaceId &&
      options.supportsWorkspaceRecovery &&
      !options.isWorkspaceActive(agent.workspaceId)
    ) {
      const workspaceId = agent.workspaceId;
      const recovery = recoveryQueue.then(() => recoverWorkspace(agentId, workspaceId));
      recoveryQueue = recovery.catch(() => undefined);
      await recovery;
      // Legacy refresh interrupts live runs, including ones started during recovery.
      agent = await readArchivedAgent(agentId);
      if (agent?.workspaceId === workspaceId) break;
    }
    if (!agent) return;

    try {
      await client.refreshAgent(agentId);
    } catch (error) {
      // Legacy hosts may commit the unarchive before provider reload fails.
      const latest = await readArchivedAgent(agentId).catch(() => undefined);
      if (latest !== null) throw error;
    }
  };
}
