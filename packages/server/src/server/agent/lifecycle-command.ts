import type { Logger } from "pino";
import { TEAM_WORKER_LABEL } from "@omp-desktop/protocol/agent-team";
import { OMP_WORKFLOW_FEATURE_ID } from "./providers/omp/workflow-config.js";

import {
  AgentRunCancellationError,
  type AgentRunCancellationResult,
  type ManagedAgent,
} from "./agent-manager.js";
import type { StoredAgentRecord } from "./agent-storage.js";
import type { AgentProviderNotice } from "./agent-sdk-types.js";

export type LifecycleAgentSnapshot = Pick<ManagedAgent, "id" | "cwd" | "lifecycle">;

export interface LifecycleAgentManager {
  getAgent(agentId: string): LifecycleAgentSnapshot | null;
  hasInFlightRun(agentId: string): boolean;
  cancelAgentRun(agentId: string): Promise<AgentRunCancellationResult>;
  clearAgentAttention(agentId: string): Promise<void>;
  archiveAgent(agentId: string): Promise<{ archivedAt: string }>;
  archiveSnapshot(agentId: string, archivedAt: string): Promise<StoredAgentRecord>;
  unarchiveSnapshot(agentId: string): Promise<boolean>;
  closeAgent(agentId: string, options?: { requireCancellation?: boolean }): Promise<void>;
  recoverAgentRuntime(agentId: string): Promise<void>;
  setLabels(agentId: string, labels: Record<string, string>): Promise<void>;
  detachAgent(agentId: string): Promise<{
    record: StoredAgentRecord;
    live: boolean;
    previousParentAgentId: string | null;
  }>;
  notifyAgentState(agentId: string): void;
  setAgentMode(agentId: string, modeId: string): Promise<AgentProviderNotice | null>;
  updateAgentMetadata(
    agentId: string,
    updates: {
      title?: string;
      labels?: Record<string, string>;
    },
  ): Promise<void>;
}

export interface LifecycleAgentStorage {
  get(agentId: string): Promise<StoredAgentRecord | null>;
  upsert(record: StoredAgentRecord): Promise<void>;
}

export interface AgentLifecycleCommandDependencies {
  agentManager: LifecycleAgentManager;
  agentStorage: LifecycleAgentStorage;
  logger: Logger;
}

export interface CancelAgentRunResult {
  agent: LifecycleAgentSnapshot | null;
  cancelled: boolean;
}

interface RequestedAgentRunCancellation extends CancelAgentRunResult {
  cancellation: AgentRunCancellationResult;
}

async function requestAgentRunCancellation(
  dependencies: AgentLifecycleCommandDependencies,
  agentId: string,
): Promise<RequestedAgentRunCancellation> {
  const { agentManager, agentStorage, logger } = dependencies;
  let agent = agentManager.getAgent(agentId);
  if (!agent) {
    const record = await agentStorage.get(agentId);
    // Another request may have loaded the runtime while storage was being read.
    agent = agentManager.getAgent(agentId);
    if (!agent) {
      if (!record) {
        logger.trace({ agentId }, "cancelAgentRunCommand: agent not found");
        throw new Error(`Agent ${agentId} not found`);
      }
      if (
        record.config?.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team" ||
        record.labels?.[TEAM_WORKER_LABEL]
      ) {
        const cancellation = await agentManager.cancelAgentRun(agentId);
        return { agent: null, cancelled: cancellation.status === "settled", cancellation };
      }
      return { agent: null, cancelled: false, cancellation: { status: "not_running" } };
    }
  }

  const hasInFlightRun = agentManager.hasInFlightRun(agentId);
  logger.debug(
    { agentId, lifecycle: agent.lifecycle, hasInFlightRun },
    "cancelAgentRunCommand: interrupting agent and descendants",
  );
  const startedAt = Date.now();
  const cancellation = await agentManager.cancelAgentRun(agentId);
  logger.debug(
    { agentId, cancellation: cancellation.status, durationMs: Date.now() - startedAt },
    "cancelAgentRunCommand: cancelAgentRun completed",
  );

  return {
    agent,
    cancelled: cancellation.status === "settled",
    cancellation,
  };
}

export async function cancelAgentRunCommand(
  dependencies: AgentLifecycleCommandDependencies,
  agentId: string,
): Promise<CancelAgentRunResult> {
  const result = await requestAgentRunCancellation(dependencies, agentId);
  if (result.cancellation.status === "refused") {
    dependencies.logger.warn(
      { agentId },
      "cancelAgentRunCommand: owned execution did not acknowledge cancellation",
    );
    throw new AgentRunCancellationError(agentId, "stop");
  }

  return { agent: result.agent, cancelled: result.cancelled };
}

export interface ArchiveAgentResult {
  agentId: string;
  archivedAt: string;
  record: StoredAgentRecord;
}

export async function archiveAgentCommand(
  dependencies: AgentLifecycleCommandDependencies,
  agentId: string,
): Promise<ArchiveAgentResult> {
  const liveAgent = dependencies.agentManager.getAgent(agentId);
  let record: StoredAgentRecord | null;
  if (liveAgent) {
    await requestAgentRunCancellation(dependencies, agentId);
    await dependencies.agentManager.clearAgentAttention(agentId).catch(() => undefined);
    await dependencies.agentManager.archiveAgent(agentId);
    record = await dependencies.agentStorage.get(agentId);
  } else {
    record = await archiveStoredAgent(dependencies, agentId);
  }

  if (!record) {
    throw new Error(`Agent not found in storage after archive: ${agentId}`);
  }
  if (!record.archivedAt) {
    throw new Error(`Agent missing archivedAt after archive: ${agentId}`);
  }

  return {
    agentId,
    archivedAt: record.archivedAt,
    record,
  };
}

export interface UnarchiveAgentResult {
  agentId: string;
  record: StoredAgentRecord;
  didUnarchive: boolean;
  live: boolean;
}

export async function unarchiveAgentCommand(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager" | "agentStorage">,
  agentId: string,
): Promise<UnarchiveAgentResult> {
  const existing = await dependencies.agentStorage.get(agentId);
  if (!existing) {
    throw new Error(`Agent not found: ${agentId}`);
  }

  const didUnarchive = await dependencies.agentManager.unarchiveSnapshot(agentId);
  const record = (await dependencies.agentStorage.get(agentId)) ?? existing;
  if (record.archivedAt) {
    throw new Error(`Agent still archived after unarchive: ${agentId}`);
  }

  return {
    agentId,
    record,
    didUnarchive,
    live: Boolean(dependencies.agentManager.getAgent(agentId)),
  };
}

export async function closeAgentCommand(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager" | "agentStorage">,
  agentId: string,
  options?: { force?: boolean },
): Promise<void> {
  if (!dependencies.agentManager.getAgent(agentId)) {
    const record = await dependencies.agentStorage.get(agentId);
    if (!dependencies.agentManager.getAgent(agentId)) {
      if (!record) {
        throw new Error(`Agent ${agentId} not found`);
      }
      if (
        !options?.force &&
        (record.config?.featureValues?.[OMP_WORKFLOW_FEATURE_ID] === "team" ||
          record.labels?.[TEAM_WORKER_LABEL])
      ) {
        await dependencies.agentManager.closeAgent(agentId, { requireCancellation: true });
      }
      return;
    }
  }
  if (options?.force) {
    await dependencies.agentManager.recoverAgentRuntime(agentId);
  } else {
    await dependencies.agentManager.closeAgent(agentId, { requireCancellation: true });
  }
}

export interface UpdateAgentResult {
  accepted: boolean;
  error: string | null;
}

export async function updateAgentCommand(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager">,
  input: {
    agentId: string;
    name?: string;
    labels?: Record<string, string>;
  },
): Promise<UpdateAgentResult> {
  const title = input.name?.trim();
  const labels = input.labels && Object.keys(input.labels).length > 0 ? input.labels : undefined;

  if (!title && !labels) {
    return {
      accepted: false,
      error: "Nothing to update (provide name and/or labels)",
    };
  }

  await dependencies.agentManager.updateAgentMetadata(input.agentId, {
    ...(title ? { title } : {}),
    ...(labels ? { labels } : {}),
  });

  return {
    accepted: true,
    error: null,
  };
}

export interface DetachAgentResult {
  agentId: string;
  record: StoredAgentRecord;
  live: boolean;
  previousParentAgentId: string | null;
}

export async function detachAgentCommand(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager">,
  agentId: string,
): Promise<DetachAgentResult> {
  const result = await dependencies.agentManager.detachAgent(agentId);
  return {
    agentId,
    ...result,
  };
}

export async function setAgentModeCommand(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager">,
  input: {
    agentId: string;
    modeId: string;
  },
): Promise<{ modeId: string; notice: AgentProviderNotice | null }> {
  const notice = await dependencies.agentManager.setAgentMode(input.agentId, input.modeId);
  return { modeId: input.modeId, notice };
}

async function archiveStoredAgent(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager" | "agentStorage">,
  agentId: string,
): Promise<StoredAgentRecord> {
  const existing = await dependencies.agentStorage.get(agentId);
  if (!existing) {
    throw new Error(`Agent not found: ${agentId}`);
  }

  if (existing.archivedAt) {
    return existing;
  }

  const archivedAt = new Date().toISOString();
  return dependencies.agentManager.archiveSnapshot(agentId, archivedAt);
}
