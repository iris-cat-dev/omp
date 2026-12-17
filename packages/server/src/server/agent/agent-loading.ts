import type { Logger } from "pino";

import type { AgentProvider } from "./agent-sdk-types.js";
import type { AgentManager, ManagedAgent } from "./agent-manager.js";
import type { AgentStorage } from "./agent-storage.js";
import {
  buildConfigOverrides,
  buildSessionConfig,
  extractTimestamps,
  isStoredAgentProviderAvailable,
  toAgentPersistenceHandle,
} from "../persistence-hooks.js";

interface PendingAgentInitialization {
  promise: Promise<ManagedAgent | null>;
  options: { broadcastTimeline: boolean };
  modelId?: string | null;
}

const pendingAgentInitializations = new Map<string, PendingAgentInitialization>();
const pendingOmpWorkflowChanges = new Map<string, Promise<void>>();

export async function trySetOmpWorkflow(
  agentId: string,
  values: Record<string, unknown>,
  manager: Pick<AgentManager, "trySetOmpWorkflow">,
): Promise<boolean> {
  const previous = pendingOmpWorkflowChanges.get(agentId);
  const change = Promise.resolve(previous).then(async () => {
    // Restore already in progress owns the runtime; apply to it once registered.
    await pendingAgentInitializations.get(agentId)?.promise.catch(() => undefined);
    return manager.trySetOmpWorkflow(agentId, values);
  });
  const tail = change.then(
    () => undefined,
    () => undefined,
  );
  pendingOmpWorkflowChanges.set(agentId, tail);
  try {
    return await change;
  } finally {
    if (pendingOmpWorkflowChanges.get(agentId) === tail) pendingOmpWorkflowChanges.delete(agentId);
  }
}

export type AgentLoaderManager = Pick<
  AgentManager,
  | "closeAgent"
  | "createAgent"
  | "getAgent"
  | "getRegisteredProviderIds"
  | "hasRetainedAntigravityTimeline"
  | "hydrateTimelineFromProvider"
  | "resumeAgentFromPersistence"
> &
  Partial<Pick<AgentManager, "waitForAgentClose">>;

export interface EnsureAgentLoadedDeps {
  agentManager: AgentLoaderManager;
  agentStorage: AgentStorage;
  validProviders?: Iterable<AgentProvider>;
  broadcastTimeline?: boolean;
  /** Explicit model selection used when restoring an unloaded conversation. */
  modelId?: string | null;
  logger: Logger;
}

export async function ensureUnarchivedAgentLoaded(
  agentId: string,
  deps: EnsureAgentLoadedDeps,
): Promise<ManagedAgent> {
  const record = await deps.agentStorage.get(agentId);
  if (record?.archivedAt) {
    throw new Error(`Agent is archived: ${agentId}`);
  }

  const agent = await ensureAgentLoaded(agentId, deps);
  const latestRecord = await deps.agentStorage.get(agentId);
  if (latestRecord?.archivedAt) {
    await deps.agentManager.closeAgent(agentId).catch((error: unknown) => {
      deps.logger.warn({ err: error, agentId }, "Failed to close concurrently archived agent");
    });
    throw new Error(`Agent is archived: ${agentId}`);
  }

  return agent;
}

async function awaitPendingInitialization(
  agentId: string,
  deps: EnsureAgentLoadedDeps,
  pending: PendingAgentInitialization,
  preferRetainedHistory: boolean,
): Promise<ManagedAgent | null> {
  pending.options.broadcastTimeline ||= deps.broadcastTimeline === true;
  try {
    return await pending.promise;
  } catch (error) {
    if (deps.modelId === undefined || deps.modelId === pending.modelId) throw error;
    // A history request may already be restoring the removed model. Its failed
    // launch must not discard a subsequent explicit model selection.
    if (pendingAgentInitializations.get(agentId) === pending) {
      pendingAgentInitializations.delete(agentId);
    }
    return ensureAgentLoadedInternal(agentId, deps, preferRetainedHistory);
  }
}

export async function ensureAgentLoaded(
  agentId: string,
  deps: EnsureAgentLoadedDeps,
): Promise<ManagedAgent> {
  for (;;) {
    const agent = await ensureAgentLoadedInternal(agentId, deps, false);
    if (agent) return agent;
    // A prompt or refresh can unarchive while a history-only load is in flight.
    // Wait for that load to close before opening the interactive session.
    if ((await deps.agentStorage.get(agentId))?.archivedAt) {
      throw new Error(`Agent is archived: ${agentId}`);
    }
  }
}

export async function ensureAgentHistoryLoaded(
  agentId: string,
  deps: EnsureAgentLoadedDeps,
): Promise<ManagedAgent | null> {
  return ensureAgentLoadedInternal(agentId, deps, true);
}

/** Join an existing restore without starting a runtime just to cancel work. */
export async function getAgentAfterPendingInitialization(
  agentId: string,
  manager: Pick<AgentLoaderManager, "getAgent">,
): Promise<ManagedAgent | null> {
  await pendingAgentInitializations.get(agentId)?.promise;
  return manager.getAgent(agentId);
}

async function ensureAgentLoadedInternal(
  agentId: string,
  deps: EnsureAgentLoadedDeps,
  preferRetainedHistory: boolean,
): Promise<ManagedAgent | null> {
  await deps.agentManager.waitForAgentClose?.(agentId);
  // A prompt following a workflow click must read the new config, not start
  // a runtime that can overwrite a still-pending cold write on registration.
  while (pendingOmpWorkflowChanges.has(agentId)) {
    await pendingOmpWorkflowChanges.get(agentId);
  }

  const inflight = pendingAgentInitializations.get(agentId);
  if (inflight) {
    return awaitPendingInitialization(agentId, deps, inflight, preferRetainedHistory);
  }

  const existing = deps.agentManager.getAgent(agentId);
  if (existing) {
    return existing;
  }

  // A close may have started after the first barrier observed no in-flight
  // work. Once the live lookup is empty, this second barrier closes that gap
  // before storage-backed resume begins.
  await deps.agentManager.waitForAgentClose?.(agentId);
  while (pendingOmpWorkflowChanges.has(agentId)) {
    await pendingOmpWorkflowChanges.get(agentId);
  }

  const laterInflight = pendingAgentInitializations.get(agentId);
  if (laterInflight) {
    return awaitPendingInitialization(agentId, deps, laterInflight, preferRetainedHistory);
  }
  const laterExisting = deps.agentManager.getAgent(agentId);
  if (laterExisting) return laterExisting;
  if (preferRetainedHistory && deps.agentManager.hasRetainedAntigravityTimeline(agentId))
    return null;

  const pendingOptions = {
    broadcastTimeline: deps.broadcastTimeline === true,
  };
  const initPromise = (async () => {
    const record = await deps.agentStorage.get(agentId);
    if (!record) {
      throw new Error(`Agent not found: ${agentId}`);
    }

    const validProviders = deps.validProviders ?? deps.agentManager.getRegisteredProviderIds();
    if (!isStoredAgentProviderAvailable(record, validProviders)) {
      throw new Error(`Agent ${agentId} references unavailable provider '${record.provider}'`);
    }

    const handle = toAgentPersistenceHandle(validProviders, record.persistence);
    const closeAfterHydration = Boolean(record.archivedAt && handle?.provider === "antigravity");

    const resumeStartedAt = performance.now();
    let snapshot: ManagedAgent;
    if (handle) {
      snapshot = await deps.agentManager.resumeAgentFromPersistence(
        handle,
        {
          ...buildConfigOverrides(record),
          ...(deps.modelId !== undefined ? { model: deps.modelId ?? undefined } : {}),
          ...(handle.provider === "omp" &&
          deps.modelId !== undefined &&
          deps.modelId !== (record.config?.model ?? record.runtimeInfo?.model) &&
          (record.config?.thinkingOptionId ?? handle.metadata?.thinkingOptionId) === "persistent"
            ? { thinkingOptionId: undefined }
            : {}),
        },
        agentId,
        extractTimestamps(record),
        record.archivedAt ? { purpose: "history" } : undefined,
      );
      deps.logger.info({ agentId, provider: record.provider }, "Agent resumed from persistence");
    } else {
      const config = buildSessionConfig(record, {
        validProviders,
      });
      if (!config) {
        throw new Error(`Agent ${agentId} references unavailable provider '${record.provider}'`);
      }
      if (deps.modelId !== undefined) config.model = deps.modelId ?? undefined;
      snapshot = await deps.agentManager.createAgent(config, agentId, {
        labels: record.labels,
        workspaceId: record.workspaceId,
        owner: record.owner,
      });
      deps.logger.info({ agentId, provider: record.provider }, "Agent created from stored config");
    }

    const historyStartedAt = performance.now();
    try {
      await deps.agentManager.hydrateTimelineFromProvider(agentId, {
        broadcast: () => pendingOptions.broadcastTimeline,
      });
    } finally {
      if (closeAfterHydration) {
        await deps.agentManager.closeAgent(agentId, { teamCleanup: true });
      }
    }
    deps.logger.debug(
      {
        agentId,
        provider: record.provider,
        resumeMs: historyStartedAt - resumeStartedAt,
        historyMs: performance.now() - historyStartedAt,
      },
      "agent.runtime.loaded",
    );
    return closeAfterHydration ? null : (deps.agentManager.getAgent(agentId) ?? snapshot);
  })();

  const pending: PendingAgentInitialization = {
    promise: initPromise,
    options: pendingOptions,
    modelId: deps.modelId,
  };
  pendingAgentInitializations.set(agentId, pending);

  try {
    return await initPromise;
  } finally {
    const current = pendingAgentInitializations.get(agentId);
    if (current === pending) {
      pendingAgentInitializations.delete(agentId);
    }
  }
}
