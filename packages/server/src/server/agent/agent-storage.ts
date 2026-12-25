import { promises as fs, type Dirent } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { TEAM_WORKER_LABEL } from "@omp-desktop/protocol/agent-team";
import { ProxyPolicySchema } from "@omp-desktop/protocol/provider-config";
import type { Logger } from "pino";

import { writeJsonFileAtomic } from "../atomic-file.js";
import {
  AgentFeatureSchema,
  AgentSandboxSchema,
  AgentSnapshotPayloadSchema,
  AgentStatusSchema,
} from "../messages.js";
import { toStoredAgentRecord } from "./agent-projections.js";
import type { ManagedAgent } from "./agent-manager.js";
import type { AgentSessionConfig } from "./agent-sdk-types.js";
import { AgentOwnerSchema, daemonExecutionKey, type DaemonAgentOwner } from "./agent-owner.js";
import {
  isRetiredOmpWorkflow,
  migrateOmpWorkflowValues,
  OMP_WORKFLOW_FEATURE_ID,
} from "./providers/omp/workflow-config.js";

const SERIALIZABLE_CONFIG_SCHEMA = z
  .object({
    title: z.string().nullable().optional(),
    modeId: z.string().nullable().optional(),
    model: z.string().nullable().optional(),
    thinkingOptionId: z.string().nullable().optional(),
    featureValues: z.record(z.string(), z.unknown()).nullable().optional(),
    providerOptions: z.record(z.string(), z.json()).nullable().optional(),
    toolPolicy: z
      .object({
        preapproved: z.array(
          z.object({ kind: z.literal("mcp"), server: z.string(), tool: z.string() }).strict(),
        ),
      })
      .strict()
      .nullable()
      .optional(),
    systemPrompt: z.string().nullable().optional(),
    mcpServers: z.record(z.string(), z.any()).nullable().optional(),
    proxyPolicy: ProxyPolicySchema.optional(),
    sandbox: AgentSandboxSchema.optional(),
  })
  .nullable()
  .optional();

const PERSISTENCE_HANDLE_SCHEMA = z
  .object({
    provider: z.string(),
    sessionId: z.string(),
    nativeHandle: z.any().optional(),
    metadata: z.record(z.string(), z.any()).optional(),
  })
  .nullable()
  .optional();

const STORED_AGENT_SCHEMA = z.object({
  id: z.string(),
  provider: z.string(),
  cwd: z.string(),
  workspaceId: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastActivityAt: z.string().optional(),
  lastUserMessageAt: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  labels: z.record(z.string(), z.string()).default({}),
  lastStatus: AgentStatusSchema.default("closed"),
  lastModeId: z.string().nullable().optional(),
  config: SERIALIZABLE_CONFIG_SCHEMA,
  runtimeInfo: z
    .object({
      provider: z.string(),
      sessionId: z.string().nullable(),
      model: z.string().nullable().optional(),
      thinkingOptionId: z.string().nullable().optional(),
      modeId: z.string().nullable().optional(),
      extra: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  features: z.array(AgentFeatureSchema).optional(),
  capabilities: AgentSnapshotPayloadSchema.shape.capabilities.optional(),
  availableModes: AgentSnapshotPayloadSchema.shape.availableModes.optional(),
  persistence: PERSISTENCE_HANDLE_SCHEMA,
  lastUsage: AgentSnapshotPayloadSchema.shape.lastUsage,
  lastError: z.string().nullable().optional(),
  requiresAttention: z.boolean().optional(),
  attentionReason: z.enum(["finished", "error", "permission"]).nullable().optional(),
  attentionTimestamp: z.string().nullable().optional(),
  internal: z.boolean().optional(),
  archivedAt: z.string().nullable().optional(),
  owner: AgentOwnerSchema.optional(),
  /** Provider user-message ID to sending agent, independent of prompt text and native history. */
  promptSources: z.record(z.string(), z.string().min(1)).optional(),
});

export type SerializableAgentConfig = Pick<
  AgentSessionConfig,
  | "title"
  | "modeId"
  | "model"
  | "thinkingOptionId"
  | "featureValues"
  | "providerOptions"
  | "toolPolicy"
  | "systemPrompt"
  | "mcpServers"
  | "proxyPolicy"
  | "sandbox"
>;

export type StoredAgentRecord = z.infer<typeof STORED_AGENT_SCHEMA>;

export interface AgentAttentionClearResult {
  record: StoredAgentRecord;
  clearedAttention: Pick<StoredAgentRecord, "attentionReason" | "attentionTimestamp"> | null;
}

function migrateStoredOmpWorkflow(record: StoredAgentRecord) {
  if (record.config?.featureValues) {
    record.config.featureValues = migrateOmpWorkflowValues(record.config.featureValues);
  }
  const workflow = record.features?.find(({ id }) => id === OMP_WORKFLOW_FEATURE_ID);
  if (workflow?.type === "select") {
    if (isRetiredOmpWorkflow(workflow.value)) workflow.value = "standard";
    if (isRetiredOmpWorkflow(workflow.effectiveValue)) workflow.effectiveValue = "standard";
    workflow.options = workflow.options.filter(({ id }) => !isRetiredOmpWorkflow(id));
    // Before Goal returned, saved catalogs omitted it even for normal SDK conversations.
    if (
      !record.internal &&
      !record.config?.sandbox &&
      !record.labels?.[TEAM_WORKER_LABEL] &&
      !workflow.options.some(({ id }) => id === "goal")
    ) {
      const teamIndex = workflow.options.findIndex(({ id }) => id === "team");
      workflow.options.splice(teamIndex < 0 ? workflow.options.length : teamIndex, 0, {
        id: "goal",
        label: "Goal",
      });
    }
  }
}

export function parseStoredAgentRecord(value: unknown): StoredAgentRecord {
  const record = STORED_AGENT_SCHEMA.parse(value);
  if (record.provider === "omp") migrateStoredOmpWorkflow(record);
  if (record.provider === "omp" || record.persistence?.provider === "omp") {
    if (record.lastModeId === "write") record.lastModeId = "ask";
    if (record.config?.modeId === "write") record.config.modeId = "ask";
    if (record.runtimeInfo?.modeId === "write") record.runtimeInfo.modeId = "ask";
    if (record.persistence?.metadata?.modeId === "write") {
      record.persistence.metadata.modeId = "ask";
    }
  }
  return record;
}

export class AgentStorage {
  private cache: Map<string, StoredAgentRecord> = new Map();
  private pathById: Map<string, string> = new Map();
  private pathsById: Map<string, Set<string>> = new Map();
  private pendingWrites: Map<string, Promise<void>> = new Map();
  private deleting: Set<string> = new Set();
  private daemonAgentIdsByExecution: Map<string, string> = new Map();
  private daemonExecutionKeysByAgentId: Map<string, string> = new Map();
  private loaded = false;
  private baseDir: string;
  private loadPromise: Promise<StoredAgentRecord[]> | null = null;
  private logger: Logger;

  constructor(baseDir: string, logger: Logger) {
    this.baseDir = baseDir;
    this.logger = logger.child({ module: "agent", component: "agent-storage" });
  }

  async initialize(): Promise<void> {
    await this.load();
  }

  async list(): Promise<StoredAgentRecord[]> {
    await this.load();
    return Array.from(this.cache.values());
  }

  async get(agentId: string): Promise<StoredAgentRecord | null> {
    await this.load();
    return this.cache.get(agentId) ?? null;
  }

  async listByProviderSession(
    provider: string,
    providerHandleId: string,
  ): Promise<StoredAgentRecord[]> {
    await this.load();
    return Array.from(this.cache.values()).filter(
      (record) =>
        record.persistence?.provider === provider &&
        (record.persistence.sessionId === providerHandleId ||
          record.persistence.nativeHandle === providerHandleId),
    );
  }

  async listByWorkspace(workspaceId: string): Promise<StoredAgentRecord[]> {
    await this.load();
    return Array.from(this.cache.values()).filter((record) => record.workspaceId === workspaceId);
  }

  hasWorkspaceHistory(workspaceId: string): boolean {
    // Fail closed before initialization and while persistence is in flight.
    if (!this.loaded || this.pendingWrites.size > 0) return true;
    for (const record of this.cache.values()) {
      if (record.workspaceId === workspaceId) return true;
    }
    return false;
  }

  async findByDaemonExecution(owner: DaemonAgentOwner): Promise<StoredAgentRecord | null> {
    await this.load();
    const agentId = this.daemonAgentIdsByExecution.get(daemonExecutionKey(owner));
    return agentId ? (this.cache.get(agentId) ?? null) : null;
  }

  async upsert(record: StoredAgentRecord): Promise<void> {
    await this.load();
    await this.queueRecordWrite(record);
  }

  async updateRecord(
    agentId: string,
    mutate: (existing: StoredAgentRecord) => StoredAgentRecord,
  ): Promise<StoredAgentRecord> {
    await this.load();
    let updated: StoredAgentRecord | undefined;
    await this.queueRecordMutation(agentId, (existing) => {
      if (!existing) throw new Error(`Agent ${agentId} not found`);
      updated = mutate(existing);
      return updated;
    });
    if (!updated) throw new Error(`Agent ${agentId} is being deleted`);
    return updated;
  }

  private queueRecordWrite(record: StoredAgentRecord): Promise<void> {
    return this.queueRecordMutation(record.id, () => record);
  }

  private queueRecordMutation(
    agentId: string,
    mutate: (existing: StoredAgentRecord | null) => StoredAgentRecord,
  ): Promise<void> {
    const prev = this.pendingWrites.get(agentId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(async () => {
        if (this.deleting.has(agentId)) {
          return undefined;
        }

        const record = mutate(this.cache.get(agentId) ?? null);
        await this.writeRecord(record);
        return undefined;
      });

    const tracked = next.finally(() => {
      if (this.pendingWrites.get(agentId) === tracked) {
        this.pendingWrites.delete(agentId);
      }
    });

    this.pendingWrites.set(agentId, tracked);
    return tracked;
  }

  private async writeRecord(record: StoredAgentRecord): Promise<void> {
    const agentId = record.id;
    const nextPath = this.buildRecordPath(record);
    const previousPath = this.pathById.get(agentId);

    await writeJsonFileAtomic(nextPath, record);
    this.addIndexedPath(agentId, nextPath);

    if (previousPath && previousPath !== nextPath) {
      try {
        await fs.unlink(previousPath);
      } catch {
        // ignore cleanup errors
      }
      this.removeIndexedPath(agentId, previousPath);
    }

    this.cache.set(agentId, record);
    this.indexOwner(record);
    this.pathById.set(agentId, nextPath);
  }

  beginDelete(agentId: string): void {
    this.deleting.add(agentId);
  }

  cancelDelete(agentId: string): void {
    this.deleting.delete(agentId);
  }

  async remove(agentId: string): Promise<void> {
    await this.load();
    this.beginDelete(agentId);
    try {
      await (this.pendingWrites.get(agentId) ?? Promise.resolve());
      for (const filePath of this.pathsById.get(agentId) ?? []) {
        try {
          await fs.unlink(filePath);
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
            throw error;
          }
        }
      }
    } catch (error) {
      this.cancelDelete(agentId);
      throw error;
    }

    this.cache.delete(agentId);
    this.removeOwnerIndex(agentId);
    this.pathById.delete(agentId);
    this.pathsById.delete(agentId);
  }

  async applySnapshot(
    agent: ManagedAgent,
    options?: { title?: string | null; initialTitle?: string | null; internal?: boolean },
  ): Promise<void> {
    await this.load();
    const hasTitleOverride =
      options !== undefined && Object.prototype.hasOwnProperty.call(options, "title");
    const hasInternalOverride =
      options !== undefined && Object.prototype.hasOwnProperty.call(options, "internal");
    await this.queueRecordMutation(agent.id, (existing) => {
      // Resolve the initial title inside the write queue, not before provider
      // initialization, so loading a session cannot undo a concurrent rename.
      let title: string | null;
      if (hasTitleOverride) {
        title = options?.title ?? null;
      } else if (existing) {
        title = existing.title ?? null;
      } else {
        title = options?.initialTitle ?? null;
      }
      const record = toStoredAgentRecord(agent, {
        title,
        createdAt: existing?.createdAt,
        internal: hasInternalOverride ? options?.internal : (agent.internal ?? existing?.internal),
      });

      // Preserve soft-delete/archive status across snapshot flushes. The
      // projection runs inside the per-agent write queue so it cannot commit a
      // stale pre-archive record after the archive mutation.
      if (existing && existing.archivedAt !== undefined) {
        record.archivedAt = existing.archivedAt;
      }
      if (existing?.promptSources) {
        record.promptSources = existing.promptSources;
      }
      return record;
    });
  }

  async clearAttention(agentId: string): Promise<AgentAttentionClearResult> {
    await this.load();
    const observed = this.cache.get(agentId);
    let clearedAttention: AgentAttentionClearResult["clearedAttention"] = null;
    const record = await this.updateRecord(agentId, (existing) => {
      // Only acknowledge the observed notification, never a newer completion or
      // permission request that reached the write queue first.
      if (
        existing.attentionReason === "permission" ||
        !existing.requiresAttention ||
        existing.attentionReason !== observed?.attentionReason ||
        existing.attentionTimestamp !== observed?.attentionTimestamp
      ) {
        return existing;
      }
      clearedAttention = {
        attentionReason: existing.attentionReason,
        attentionTimestamp: existing.attentionTimestamp,
      };
      return {
        ...existing,
        updatedAt: new Date(Math.max(Date.now(), Date.parse(existing.updatedAt) + 1)).toISOString(),
        requiresAttention: false,
        attentionReason: null,
        attentionTimestamp: null,
      };
    });
    return { record, clearedAttention };
  }

  async getPromptSources(agentId: string): Promise<Readonly<Record<string, string>> | undefined> {
    await this.load();
    await this.waitForPendingWrite(agentId);
    return this.cache.get(agentId)?.promptSources;
  }

  async setPromptSource(agentId: string, messageId: string, sourceAgentId: string): Promise<void> {
    await this.load();
    await this.queueRecordMutation(agentId, (existing) => {
      if (!existing) throw new Error(`Agent ${agentId} not found`);
      return {
        ...existing,
        promptSources: { ...existing.promptSources, [messageId]: sourceAgentId },
      };
    });
  }

  async setTitle(agentId: string, title: string): Promise<void> {
    await this.updateRecord(agentId, (record) => ({ ...record, title }));
  }

  async flush(): Promise<void> {
    await this.load().catch(() => undefined);
    const writes = Array.from(this.pendingWrites.values());
    await Promise.allSettled(writes);
  }

  private async load(): Promise<StoredAgentRecord[]> {
    if (this.loaded) {
      return Array.from(this.cache.values());
    }

    if (!this.loadPromise) {
      this.loadPromise = this.doLoad();
    }

    return this.loadPromise;
  }

  private async doLoad(): Promise<StoredAgentRecord[]> {
    this.cache.clear();
    this.pathById.clear();
    this.pathsById.clear();
    this.daemonAgentIdsByExecution.clear();
    this.daemonExecutionKeysByAgentId.clear();

    try {
      const records = await this.scanDisk();
      this.loaded = true;
      return records;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.loaded = true;
        return [];
      }
      this.logger.error({ err: error }, "Failed to load agents");
      this.loaded = true;
      return [];
    }
  }

  private async scanDisk(): Promise<StoredAgentRecord[]> {
    const records: StoredAgentRecord[] = [];
    let entries: Dirent[] = [];
    try {
      entries = await fs.readdir(this.baseDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw error;
    }

    const rootRecordPaths = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => path.join(this.baseDir, entry.name));

    const projectDirs = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(this.baseDir, entry.name));

    const projectFileLists = await Promise.all(
      projectDirs.map(async (projectDir) => {
        try {
          const files = await fs.readdir(projectDir, { withFileTypes: true });
          return files
            .filter((file) => file.isFile() && file.name.endsWith(".json"))
            .map((file) => path.join(projectDir, file.name));
        } catch {
          return [];
        }
      }),
    );

    const allFilePaths = [...rootRecordPaths, ...projectFileLists.flat()];
    const loaded = await Promise.all(
      allFilePaths.map(async (filePath) => {
        const record = await this.readRecordFile(filePath);
        return record ? { record, filePath } : null;
      }),
    );

    for (const item of loaded) {
      if (!item) continue;
      const { record, filePath } = item;
      records.push(record);
      this.cache.set(record.id, record);
      this.indexOwner(record);
      this.pathById.set(record.id, filePath);
      this.addIndexedPath(record.id, filePath);
    }

    return records;
  }

  private async readRecordFile(filePath: string): Promise<StoredAgentRecord | null> {
    try {
      const content = await fs.readFile(filePath, "utf8");
      const parsed = JSON.parse(content);
      return parseStoredAgentRecord(parsed);
    } catch (error) {
      this.logger.error({ err: error, filePath }, "Skipping invalid agent record");
      return null;
    }
  }

  private buildRecordPath(record: StoredAgentRecord): string {
    const projectDir = projectDirNameFromCwd(record.cwd);
    return path.join(this.baseDir, projectDir, `${record.id}.json`);
  }

  private addIndexedPath(agentId: string, filePath: string): void {
    const paths = this.pathsById.get(agentId) ?? new Set<string>();
    paths.add(filePath);
    this.pathsById.set(agentId, paths);
  }

  private removeIndexedPath(agentId: string, filePath: string): void {
    const paths = this.pathsById.get(agentId);
    if (!paths) {
      return;
    }
    paths.delete(filePath);
    if (paths.size === 0) {
      this.pathsById.delete(agentId);
    }
  }

  private indexOwner(record: StoredAgentRecord): void {
    this.removeOwnerIndex(record.id);
    if (record.owner?.kind === "daemon") {
      const key = daemonExecutionKey(record.owner);
      const previousAgentId = this.daemonAgentIdsByExecution.get(key);
      if (previousAgentId && previousAgentId !== record.id) {
        this.daemonExecutionKeysByAgentId.delete(previousAgentId);
      }
      this.daemonAgentIdsByExecution.set(key, record.id);
      this.daemonExecutionKeysByAgentId.set(record.id, key);
    }
  }

  private removeOwnerIndex(agentId: string): void {
    const key = this.daemonExecutionKeysByAgentId.get(agentId);
    if (!key) return;
    if (this.daemonAgentIdsByExecution.get(key) === agentId) {
      this.daemonAgentIdsByExecution.delete(key);
    }
    this.daemonExecutionKeysByAgentId.delete(agentId);
  }

  private async waitForPendingWrite(agentId: string): Promise<void> {
    await (this.pendingWrites.get(agentId) ?? Promise.resolve()).catch(() => undefined);
  }
}

function projectDirNameFromCwd(cwd: string): string {
  // path.win32.parse handles drive letters, UNC roots, and Unix roots on all platforms
  const { root } = path.win32.parse(cwd);
  const withoutRoot = cwd.slice(root.length).replace(/[\\/]+$/, "");
  // Sanitize root: strip colons and separators, keep letters (e.g. "C:\" → "C", "\\server\share\" → "server-share")
  const sanitizedRoot = root.replace(/[:\\/]+/g, "-").replace(/^-+|-+$/g, "");
  const prefix = sanitizedRoot ? sanitizedRoot + "-" : "";
  if (!withoutRoot) {
    return sanitizedRoot || "root";
  }
  return prefix + withoutRoot.replace(/[\\/]+/g, "-");
}
