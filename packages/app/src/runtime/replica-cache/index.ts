import { Buffer } from "buffer";
import { Keyboard } from "react-native";
import { z } from "zod";
import {
  AgentStatusSchema,
  AgentTimelineItemPayloadSchema,
  WorkspaceGitHubRuntimePayloadSchema,
} from "@omp-desktop/protocol/messages";
import { AgentProviderSchema } from "@omp-desktop/protocol/provider-manifest";
import { ProxyPolicySchema } from "@omp-desktop/protocol/provider-config";
import {
  normalizeProjectDescriptor,
  normalizeWorkspaceDescriptor,
  selectAgentTimelineState,
  useSessionStore,
  type Agent,
  type SessionReplica,
  type SessionReplicaTimeline,
  type SessionState,
  type ProjectDescriptor,
  type WorkspaceDescriptor,
} from "@/stores/session-store";
import { isUnreconciledLocalUserMessage, type StreamItem } from "@/types/stream";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { containsTimelineImageAsset } from "@/assistant-image/timeline-assets";

export const REPLICA_CACHE_KEY = "@omp-desktop:replica-cache";
const CACHE_VERSION = 8;
const MAX_TIMELINES_PER_HOST = 8;
const PERSIST_AFTER_USER_INACTIVITY_MS = 5_000;
const MAX_TIMELINE_ITEMS = 50;
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const IsoDateSchema = z.iso.datetime();
const TimelinePositionSchema = z.strictObject({
  epoch: z.string(),
  seq: z.number().int().nonnegative(),
});

const TimelineItemBaseShape = {
  id: z.string(),
  timelineCursor: TimelinePositionSchema.optional(),
  // COMPAT(active-turn-membership): absent on caches written before turn membership.
  turnId: z.string().optional(),
  timestamp: IsoDateSchema,
};

const TodoEntrySchema = z.strictObject({
  text: z.string(),
  completed: z.boolean(),
  id: z.string().optional(),
  status: z.enum(["pending", "in_progress", "completed", "blocked", "abandoned"]).optional(),
  activeForm: z.string().optional(),
  phase: z.strictObject({ name: z.string(), index: z.number().int().nonnegative() }).optional(),
});

const TaskActivitySchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("created"), count: z.number().int().nonnegative() }),
  z.strictObject({
    type: z.enum(["added", "started", "completed", "reopened"]),
    task: z.string(),
  }),
]);

const StoredTimelineItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("user_message"),
    clientMessageId: z.string().optional(),
    messageId: z.string().optional(),
    rewindStatus: z.enum(["pending", "ready", "unavailable"]).optional(),
    text: z.string(),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("assistant_message"),
    messageId: z.string().optional(),
    text: z.string(),
    presentation: z.literal("plan").optional(),
    customMessage: z.object({ customType: z.string(), details: z.unknown().optional() }).optional(),
    blockGroupId: z.string().optional(),
    blockIndex: z.number().int().nonnegative().optional(),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("thought"),
    text: z.string(),
    status: z.enum(["loading", "ready"]),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("todo_list"),
    provider: AgentProviderSchema,
    items: z.array(TodoEntrySchema),
    activity: TaskActivitySchema,
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("activity_log"),
    activityType: z.enum(["system", "info", "success", "error"]),
    message: z.string(),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("system_notice"),
    notice: z.enum([
      "fast_mode_enabled",
      "fast_mode_disabled",
      "ultrafast_mode_enabled",
      "model_changed",
      "thinking_changed",
    ]),
    modelId: z.string().optional(),
    thinkingOptionId: z.string().optional(),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("compaction"),
    status: z.enum(["loading", "completed"]),
    trigger: z.enum(["auto", "manual"]).optional(),
    preTokens: z.number().nonnegative().optional(),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("tool_call"),
    provider: AgentProviderSchema,
    item: AgentTimelineItemPayloadSchema.refine((item) => item.type === "tool_call"),
  }),
]);

const AgentCapabilitiesSchema = z.strictObject({
  supportsStreaming: z.boolean(),
  supportsSessionPersistence: z.boolean(),
  supportsProxyPolicy: z.boolean().optional(),
  supportsSessionListing: z.boolean().optional(),
  supportsDynamicModes: z.boolean(),
  supportsMcpServers: z.boolean(),
  supportsReasoningStream: z.boolean(),
  supportsToolInvocations: z.boolean(),
  supportsRewindConversation: z.boolean().optional(),
  supportsRewindFiles: z.boolean().optional(),
  supportsRewindBoth: z.boolean().optional(),
});

const StoredProjectCheckoutSchema = z.union([
  z.strictObject({
    cwd: z.string(),
    isGit: z.literal(false),
    currentBranch: z.null(),
    remoteUrl: z.null(),
    worktreeRoot: z.null(),
    isPaseoOwnedWorktree: z.literal(false),
    mainRepoRoot: z.null(),
  }),
  z.strictObject({
    cwd: z.string(),
    isGit: z.literal(true),
    currentBranch: z.string().nullable(),
    remoteUrl: z.string().nullable(),
    worktreeRoot: z.string(),
    isPaseoOwnedWorktree: z.literal(false),
    mainRepoRoot: z.string().nullable(),
  }),
  z.strictObject({
    cwd: z.string(),
    isGit: z.literal(true),
    currentBranch: z.string().nullable(),
    remoteUrl: z.string().nullable(),
    worktreeRoot: z.string(),
    isPaseoOwnedWorktree: z.literal(true),
    mainRepoRoot: z.string(),
  }),
]);

const StoredProjectPlacementSchema = z.strictObject({
  projectKey: z.string(),
  projectName: z.string(),
  workspaceName: z.string().nullable().optional(),
  checkout: StoredProjectCheckoutSchema,
});

const StoredAgentSnapshotSchema = z.strictObject({
  id: z.string(),
  provider: AgentProviderSchema,
  cwd: z.string(),
  workspaceId: z.string().optional(),
  model: z.string().nullable(),
  thinkingOptionId: z.string().nullable().optional(),
  proxyPolicy: ProxyPolicySchema.optional(),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
  lastUserMessageAt: IsoDateSchema.nullable(),
  status: AgentStatusSchema,
  activeTurn: z
    .strictObject({
      turnId: z.string(),
      startedAt: IsoDateSchema.nullable(),
    })
    .nullable()
    .optional(),
  capabilities: AgentCapabilitiesSchema,
  currentModeId: z.string().nullable(),
  availableModes: z.array(z.never()).max(0),
  pendingPermissions: z.array(z.never()).max(0),
  persistence: z.null(),
  lastError: z.string().optional(),
  title: z.string().nullable(),
  labels: z.record(z.string(), z.string()),
  requiresAttention: z.boolean().optional(),
  attentionReason: z.enum(["finished", "error", "permission"]).nullable().optional(),
  attentionTimestamp: IsoDateSchema.nullable().optional(),
  archivedAt: IsoDateSchema.nullable().optional(),
});

const StoredAgentSchema = z.strictObject({
  snapshot: StoredAgentSnapshotSchema,
  projectPlacement: StoredProjectPlacementSchema.nullable(),
  lastActivityAt: IsoDateSchema,
});

const WorkspaceScriptSchema = z.strictObject({
  scriptName: z.string(),
  type: z.enum(["script", "service"]),
  hostname: z.string(),
  port: z.number().int().positive().nullable(),
  localProxyUrl: z.string().nullable().optional(),
  publicProxyUrl: z.string().nullable().optional(),
  proxyUrl: z.string().nullable(),
  lifecycle: z.enum(["running", "stopped"]),
  health: z.enum(["healthy", "unhealthy"]).nullable(),
  exitCode: z.number().nullable(),
  terminalId: z.string().nullable(),
});

const WorkspaceGitRuntimeSchema = z
  .strictObject({
    currentBranch: z.string().nullable().optional(),
    remoteUrl: z.string().nullable().optional(),
    isPaseoOwnedWorktree: z.boolean().optional(),
    isDirty: z.boolean().nullable().optional(),
    aheadBehind: z.strictObject({ ahead: z.number(), behind: z.number() }).nullable().optional(),
    aheadOfOrigin: z.number().nullable().optional(),
    behindOfOrigin: z.number().nullable().optional(),
  })
  .nullable()
  .optional();

const StoredWorkspaceSchema = z.strictObject({
  id: z.string(),
  projectId: z.string(),
  projectDisplayName: z.string(),
  projectCustomName: z.string().nullable(),
  projectCustomIconRevision: z.string().nullable(),
  projectRootPath: z.string(),
  workspaceDirectory: z.string(),
  worktreeSlug: z.string().optional(),
  projectKind: z.enum(["git", "non_git", "directory"]),
  workspaceKind: z.enum(["directory", "local_checkout", "checkout", "worktree"]),
  name: z.string(),
  title: z.string().nullable(),
  pinnedAt: z.string().nullable(),
  // Optional because entries written before labels existed have none. A cached workspace that
  // dropped them painted its row without its chips and stayed that way: the directory cursor is
  // current on reconnect, so the daemon has nothing newer to send back.
  labels: z.array(z.string()).optional(),
  status: z.enum(["needs_input", "failed", "running", "attention", "done"]),
  statusEnteredAt: IsoDateSchema.nullable(),
  activityAt: z.null(),
  archivingAt: z.string().nullable(),
  hasOnlyArchivedAgents: z.boolean().optional(),
  diffStat: z.strictObject({ additions: z.number(), deletions: z.number() }).nullable(),
  scripts: z.array(WorkspaceScriptSchema),
  gitRuntime: WorkspaceGitRuntimeSchema,
  githubRuntime: WorkspaceGitHubRuntimePayloadSchema,
  forge: z.string().optional(),
});

const StoredProjectSchema = z.strictObject({
  projectId: z.string(),
  projectKey: z.string().optional(),
  projectDisplayName: z.string(),
  projectCustomName: z.string().nullable(),
  projectCustomIconRevision: z.string().nullable(),
  projectIconRevision: z.string().optional(),
  projectRootPath: z.string(),
  projectKind: z.enum(["git", "non_git", "directory"]),
});

const StoredTimelineSchema = z.strictObject({
  agentId: z.string(),
  items: z.array(StoredTimelineItemSchema),
  range: z
    .strictObject({
      epoch: z.string(),
      startSeq: z.number().int().nonnegative(),
      endSeq: z.number().int().nonnegative(),
      contentVersion: z.number().int().nonnegative().optional(),
    })
    .nullable(),
  hasOlder: z.boolean(),
});

const StoredHostSchema = z.strictObject({
  serverId: z.string(),
  agents: z.array(StoredAgentSchema),
  workspaces: z.array(StoredWorkspaceSchema),
  projects: z.array(StoredProjectSchema),
  emptyProjects: z.array(StoredProjectSchema),
  timelines: z.array(StoredTimelineSchema),
  directorySync: z.unknown().optional(),
});

const StoredCacheSchema = z.strictObject({
  version: z.literal(CACHE_VERSION),
  hosts: z.array(StoredHostSchema),
});

// A row from another build must not invalidate the directory or the rest of
// the transcript. A partial replica can paint, but cannot resume from its cursor.
const RestoredTimelineSchema = StoredTimelineSchema.extend({
  items: z.array(StoredTimelineItemSchema.nullable().catch(null)),
}).transform((timeline) => {
  const items = timeline.items.filter((item) => item !== null);
  return {
    ...timeline,
    items,
    range: items.length === timeline.items.length ? timeline.range : null,
  };
});
const RestoredTimeline = RestoredTimelineSchema.nullable().catch(null);
// Version 7 had one tail per host. Earlier versions lost attachment coverage.
const RestoredCacheSchema = z.discriminatedUnion("version", [
  StoredCacheSchema.extend({
    hosts: z.array(
      StoredHostSchema.extend({
        timelines: z
          .array(RestoredTimeline)
          .transform((rows) => rows.filter((row) => row !== null).slice(0, MAX_TIMELINES_PER_HOST)),
      }),
    ),
  }),
  z.strictObject({
    version: z.literal(7),
    hosts: z.array(
      StoredHostSchema.omit({ timelines: true })
        .extend({ timeline: RestoredTimeline })
        .transform(({ timeline, ...host }) => ({
          ...host,
          timelines: timeline ? [timeline] : [],
        })),
    ),
  }),
]);

type StoredAgent = z.infer<typeof StoredAgentSchema>;
type StoredHost = z.infer<typeof StoredHostSchema>;
type StoredTimelineItem = z.infer<typeof StoredTimelineItemSchema>;
type StoredWorkspace = z.infer<typeof StoredWorkspaceSchema>;
type StoredProject = z.infer<typeof StoredProjectSchema>;

interface ReplicaInput {
  agents: ReadonlyMap<string, Agent>;
  workspaces: ReadonlyMap<string, WorkspaceDescriptor>;
  projects: ReadonlyMap<string, ProjectDescriptor>;
  timelines: SessionReplicaTimeline[];
}

export interface ReplicaCacheStorage {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
}

interface ReplicaCacheOptions {
  maxBytes?: number;
}

function deserializeTimeline(stored: StoredHost["timelines"][number]): SessionReplicaTimeline {
  return {
    agentId: stored.agentId,
    items: stored.items.map(deserializeTimelineItem),
    range: stored.range,
    hasOlder: stored.hasOlder,
  };
}

function timelineBase(item: StreamItem) {
  return {
    id: item.id,
    ...(item.timelineCursor ? { timelineCursor: item.timelineCursor } : {}),
    ...(item.turnId ? { turnId: item.turnId } : {}),
    timestamp: item.timestamp.toISOString(),
  };
}

function storedModelNoticeId(modelId?: string): { modelId?: string } {
  return modelId === undefined ? {} : { modelId };
}

// The explicit timeline variants keep cached records compatible with their wire shapes.
// eslint-disable-next-line complexity
function serializeTimelineItem(item: StreamItem): StoredTimelineItem | null {
  const base = timelineBase(item);
  switch (item.kind) {
    case "user_message":
      return {
        ...base,
        kind: item.kind,
        ...(item.clientMessageId ? { clientMessageId: item.clientMessageId } : {}),
        ...(item.messageId ? { messageId: item.messageId } : {}),
        ...(item.rewindStatus ? { rewindStatus: item.rewindStatus } : {}),
        text: item.text,
      };
    case "assistant_message":
      return {
        ...base,
        kind: item.kind,
        ...(item.messageId ? { messageId: item.messageId } : {}),
        text: item.text,
        ...(item.presentation ? { presentation: item.presentation } : {}),
        ...(item.customMessage ? { customMessage: item.customMessage } : {}),
        ...(item.blockGroupId ? { blockGroupId: item.blockGroupId } : {}),
        ...(item.blockIndex !== undefined ? { blockIndex: item.blockIndex } : {}),
      };
    case "thought":
      return { ...base, kind: item.kind, text: item.text, status: item.status };
    case "todo_list":
      return {
        ...base,
        kind: item.kind,
        provider: item.provider,
        items: item.items,
        activity: item.activity,
      };
    case "activity_log":
      return {
        ...base,
        kind: item.kind,
        activityType: item.activityType,
        message: item.message,
      };
    case "system_notice":
      return {
        ...base,
        kind: item.kind,
        notice: item.notice,
        ...storedModelNoticeId(item.modelId),
        ...(item.thinkingOptionId === undefined ? {} : { thinkingOptionId: item.thinkingOptionId }),
      };
    case "compaction":
      return {
        ...base,
        kind: item.kind,
        status: item.status,
        ...(item.trigger ? { trigger: item.trigger } : {}),
        ...(item.preTokens !== undefined ? { preTokens: item.preTokens } : {}),
      };
    case "tool_call":
      if (item.payload.source !== "agent") return null;
      const storedTool = AgentTimelineItemPayloadSchema.safeParse({
        type: "tool_call",
        callId: item.payload.data.callId,
        name: item.payload.data.name,
        status: item.payload.data.status,
        error: item.payload.data.error,
        detail: item.payload.data.detail,
        ...(item.payload.data.metadata ? { metadata: item.payload.data.metadata } : {}),
      });
      if (!storedTool.success || storedTool.data.type !== "tool_call") return null;
      return {
        ...base,
        kind: item.kind,
        provider: item.payload.data.provider,
        item: storedTool.data,
      };
  }
}

// The explicit timeline variants keep cached records compatible with their wire shapes.
// eslint-disable-next-line complexity
function deserializeTimelineItem(item: StoredTimelineItem): StreamItem {
  const base = {
    id: item.id,
    ...(item.timelineCursor ? { timelineCursor: item.timelineCursor } : {}),
    ...(item.turnId ? { turnId: item.turnId } : {}),
    timestamp: new Date(item.timestamp),
  };
  switch (item.kind) {
    case "user_message":
      return {
        ...base,
        kind: item.kind,
        ...(item.clientMessageId ? { clientMessageId: item.clientMessageId } : {}),
        ...(item.messageId ? { messageId: item.messageId } : {}),
        ...(item.rewindStatus ? { rewindStatus: item.rewindStatus } : {}),
        text: item.text,
      };
    case "assistant_message":
      return {
        ...base,
        kind: item.kind,
        ...(item.messageId ? { messageId: item.messageId } : {}),
        text: item.text,
        ...(item.presentation ? { presentation: item.presentation } : {}),
        ...(item.customMessage ? { customMessage: item.customMessage } : {}),
        ...(item.blockGroupId ? { blockGroupId: item.blockGroupId } : {}),
        ...(item.blockIndex !== undefined ? { blockIndex: item.blockIndex } : {}),
      };
    case "thought":
      return { ...base, kind: item.kind, text: item.text, status: item.status };
    case "todo_list":
      return {
        ...base,
        kind: item.kind,
        provider: item.provider,
        items: item.items,
        activity: item.activity,
      };
    case "activity_log":
      return {
        ...base,
        kind: item.kind,
        activityType: item.activityType,
        message: item.message,
      };
    case "system_notice":
      return {
        ...base,
        kind: item.kind,
        notice: item.notice,
        ...storedModelNoticeId(item.modelId),
        ...(item.thinkingOptionId === undefined ? {} : { thinkingOptionId: item.thinkingOptionId }),
      };
    case "compaction":
      return {
        ...base,
        kind: item.kind,
        status: item.status,
        ...(item.trigger ? { trigger: item.trigger } : {}),
        ...(item.preTokens !== undefined ? { preTokens: item.preTokens } : {}),
      };
    case "tool_call": {
      const tool = item.item;
      if (tool.type !== "tool_call") {
        throw new Error("Stored tool call contains a non-tool timeline item");
      }
      return {
        ...base,
        kind: item.kind,
        payload: {
          source: "agent",
          data: {
            provider: item.provider,
            callId: tool.callId,
            name: tool.name,
            status: tool.status,
            error: tool.error,
            detail: tool.detail,
            ...(tool.metadata ? { metadata: tool.metadata } : {}),
          },
        },
      };
    }
  }
}

function serializeProjectPlacement(agent: Agent): StoredAgent["projectPlacement"] {
  return agent.projectPlacement ?? null;
}

function serializeAgent(agent: Agent): StoredAgent {
  const snapshot = {
    id: agent.id,
    provider: agent.provider,
    cwd: agent.cwd,
    ...(agent.workspaceId ? { workspaceId: agent.workspaceId } : {}),
    model: agent.model,
    thinkingOptionId: agent.thinkingOptionId ?? null,
    proxyPolicy: agent.proxyPolicy,
    createdAt: agent.createdAt.toISOString(),
    updatedAt: agent.updatedAt.toISOString(),
    lastUserMessageAt: agent.lastUserMessageAt?.toISOString() ?? null,
    status: agent.status,
    ...(agent.activeTurn?.turnId
      ? {
          activeTurn: {
            turnId: agent.activeTurn.turnId,
            startedAt: agent.activeTurn.startedAt?.toISOString() ?? null,
          },
        }
      : {}),
    capabilities: {
      supportsStreaming: agent.capabilities.supportsStreaming,
      supportsSessionPersistence: agent.capabilities.supportsSessionPersistence,
      supportsProxyPolicy: agent.capabilities.supportsProxyPolicy,
      ...(agent.capabilities.supportsSessionListing !== undefined
        ? { supportsSessionListing: agent.capabilities.supportsSessionListing }
        : {}),
      supportsDynamicModes: agent.capabilities.supportsDynamicModes,
      supportsMcpServers: agent.capabilities.supportsMcpServers,
      supportsReasoningStream: agent.capabilities.supportsReasoningStream,
      supportsToolInvocations: agent.capabilities.supportsToolInvocations,
      ...(agent.capabilities.supportsRewindConversation !== undefined
        ? { supportsRewindConversation: agent.capabilities.supportsRewindConversation }
        : {}),
      ...(agent.capabilities.supportsRewindFiles !== undefined
        ? { supportsRewindFiles: agent.capabilities.supportsRewindFiles }
        : {}),
      ...(agent.capabilities.supportsRewindBoth !== undefined
        ? { supportsRewindBoth: agent.capabilities.supportsRewindBoth }
        : {}),
    },
    currentModeId: agent.currentModeId,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    ...(agent.lastError ? { lastError: agent.lastError } : {}),
    title: agent.title,
    labels: agent.labels,
    requiresAttention: agent.requiresAttention ?? false,
    attentionReason: agent.attentionReason ?? null,
    attentionTimestamp: agent.attentionTimestamp?.toISOString() ?? null,
    archivedAt: agent.archivedAt?.toISOString() ?? null,
  };
  return {
    snapshot,
    projectPlacement: serializeProjectPlacement(agent),
    lastActivityAt: agent.lastActivityAt.toISOString(),
  };
}

function deserializeAgent(serverId: string, stored: StoredAgent): Agent {
  return {
    ...normalizeAgentSnapshot(stored.snapshot, serverId),
    lastActivityAt: new Date(stored.lastActivityAt),
    projectPlacement: stored.projectPlacement,
  };
}

function serializeWorkspace(workspace: WorkspaceDescriptor): StoredWorkspace {
  return {
    id: workspace.id,
    projectId: workspace.projectId,
    projectDisplayName: workspace.projectDisplayName,
    projectCustomName: workspace.projectCustomName ?? null,
    projectCustomIconRevision: workspace.projectCustomIconRevision ?? null,
    projectRootPath: workspace.projectRootPath,
    workspaceDirectory: workspace.workspaceDirectory,
    worktreeSlug: workspace.worktreeSlug,
    projectKind: workspace.projectKind,
    workspaceKind: workspace.workspaceKind,
    name: workspace.name,
    title: workspace.title ?? null,
    pinnedAt: workspace.pinnedAt ?? null,
    labels: workspace.labels,
    status: workspace.status,
    statusEnteredAt: workspace.statusEnteredAt?.toISOString() ?? null,
    activityAt: null,
    archivingAt: workspace.archivingAt,
    hasOnlyArchivedAgents: workspace.hasOnlyArchivedAgents ?? false,
    diffStat: workspace.diffStat,
    scripts: workspace.scripts.map((script) => ({
      scriptName: script.scriptName,
      type: script.type,
      hostname: script.hostname,
      port: script.port,
      ...(script.localProxyUrl !== undefined ? { localProxyUrl: script.localProxyUrl } : {}),
      ...(script.publicProxyUrl !== undefined ? { publicProxyUrl: script.publicProxyUrl } : {}),
      proxyUrl: script.proxyUrl,
      lifecycle: script.lifecycle,
      health: script.health,
      exitCode: script.exitCode,
      terminalId: script.terminalId,
    })),
    gitRuntime: workspace.gitRuntime,
    githubRuntime: workspace.githubRuntime,
    forge: workspace.forge,
  };
}

function serializeProject(project: ProjectDescriptor): StoredProject {
  return {
    projectId: project.projectId,
    ...(project.projectKey ? { projectKey: project.projectKey } : {}),
    projectDisplayName: project.projectDisplayName,
    projectCustomName: project.projectCustomName,
    projectCustomIconRevision: project.projectCustomIconRevision ?? null,
    projectIconRevision: project.projectIconRevision,
    projectRootPath: project.projectRootPath,
    projectKind: project.projectKind,
  };
}

function isTimelineItemStoredLosslessly(item: StreamItem): boolean {
  // A renderer-local preview may have been GC'd while its timeline was cold.
  // Never let a replica's coverage suppress canonical image rehydration.
  if (containsTimelineImageAsset(item)) return false;
  switch (item.kind) {
    case "user_message":
      return (item.images?.length ?? 0) === 0 && (item.attachments?.length ?? 0) === 0;
    case "activity_log":
      return item.metadata === undefined;
    case "tool_call":
      return item.payload.source === "agent";
    default:
      return true;
  }
}

function replicaInputsEqual(left: ReplicaInput, right: ReplicaInput): boolean {
  return (
    left.agents === right.agents &&
    left.workspaces === right.workspaces &&
    left.projects === right.projects &&
    left.timelines.length === right.timelines.length &&
    left.timelines.every((timeline, index) => timeline === right.timelines[index])
  );
}

function selectReplicaInput(
  session: SessionState,
  recentIds: readonly string[],
  previous?: ReplicaInput,
): ReplicaInput {
  const timelines: SessionReplicaTimeline[] = [];
  for (const agentId of recentIds) {
    if (!session.agents.has(agentId)) continue;
    const timeline = selectAgentTimelineState(session, agentId);
    if (timeline.status === "cold") continue;
    const prior = previous?.timelines.find((entry) => entry.agentId === agentId);
    const streaming = (session.agentStreamHead.get(agentId)?.length ?? 0) > 0;
    const range = !streaming && timeline.status === "synced" ? timeline.range : null;
    const hasOlder = !streaming && timeline.status === "synced" && timeline.older === "available";
    // Never advance the cached cursor past a still-streaming head.
    if (
      prior &&
      prior.items === timeline.items &&
      (streaming || (prior.range === range && prior.hasOlder === hasOlder))
    ) {
      timelines.push(prior);
    } else {
      timelines.push({ agentId, items: timeline.items, range, hasOlder });
    }
  }
  return {
    agents: session.agents,
    workspaces: session.workspaces,
    projects: session.projects,
    timelines,
  };
}

function serializeTimeline(input: SessionReplicaTimeline): StoredHost["timelines"][number] {
  const timeline = input.items;
  const items: StoredTimelineItem[] = [];
  const range = input.range;
  let canPersistCoverage = range !== null && range.retainedRanges === undefined;
  let canonicalCount = 0;
  let reachesRangeEnd = false;

  // Select the last serializable rows, not just the last source rows.
  for (let index = timeline.length - 1; index >= 0; index--) {
    const item = timeline[index];
    if (item.kind === "user_message" && isUnreconciledLocalUserMessage(item)) continue;
    canonicalCount += 1;
    if (items.length < MAX_TIMELINE_ITEMS) {
      const stored = serializeTimelineItem(item);
      if (stored) items.push(stored);
      else canPersistCoverage = false;
    }
    if (canPersistCoverage && range !== null) {
      canPersistCoverage =
        canonicalCount <= MAX_TIMELINE_ITEMS &&
        isTimelineItemStoredLosslessly(item) &&
        item.timelineCursor?.epoch === range.epoch &&
        item.timelineCursor.seq >= range.startSeq &&
        item.timelineCursor.seq <= range.endSeq;
      reachesRangeEnd ||= item.timelineCursor?.seq === range.endSeq;
    }
    // Earlier rows cannot affect a full tail once coverage is already lost.
    if (items.length === MAX_TIMELINE_ITEMS && !canPersistCoverage) break;
  }
  items.reverse();
  canPersistCoverage &&= reachesRangeEnd;
  return {
    agentId: input.agentId,
    items,
    range:
      canPersistCoverage && range !== null
        ? {
            epoch: range.epoch,
            startSeq: range.startSeq,
            endSeq: range.endSeq,
            contentVersion: range.contentVersion,
          }
        : null,
    hasOlder: canPersistCoverage && input.hasOlder,
  };
}

function serializeHost(serverId: string, input: ReplicaInput, directorySync?: unknown): StoredHost {
  return {
    serverId,
    agents: Array.from(input.agents.values(), serializeAgent),
    workspaces: Array.from(input.workspaces.values(), serializeWorkspace),
    projects: Array.from(input.projects.values(), serializeProject),
    emptyProjects: [],
    timelines: input.timelines.map(serializeTimeline),
    ...(directorySync ? { directorySync } : {}),
  };
}

function deserializeHost(stored: StoredHost): SessionReplica {
  const agents = stored.agents.map((entry) => deserializeAgent(stored.serverId, entry));
  const workspaces = stored.workspaces.map(normalizeWorkspaceDescriptor);
  const listedProjects = stored.projects.map(normalizeProjectDescriptor);
  const legacyProjects = [
    ...stored.emptyProjects.map(normalizeProjectDescriptor),
    ...workspaces.map(legacyProjectDescriptorFromWorkspace),
  ];
  const projects = new Map(
    [...legacyProjects, ...listedProjects].map((project) => [project.projectId, project]),
  );
  return {
    agents: new Map(agents.map((agent) => [agent.id, agent])),
    workspaces: new Map(workspaces.map((workspace) => [workspace.id, workspace])),
    projects,
    timelines: stored.timelines.map(deserializeTimeline),
  };
}

function legacyProjectDescriptorFromWorkspace(workspace: WorkspaceDescriptor): ProjectDescriptor {
  return {
    projectId: workspace.projectId,
    projectKey: null,
    projectDisplayName: workspace.projectDisplayName,
    projectCustomName: workspace.projectCustomName ?? null,
    projectRootPath: workspace.projectRootPath,
    projectKind: workspace.projectKind,
  };
}

export class ReplicaCache {
  private readonly activeServerIds = new Set<string>();
  private readonly storedHosts = new Map<string, StoredHost>();
  private readonly recentAgentIds = new Map<string, string[]>();
  private readonly capturedInputs = new Map<string, ReplicaInput>();
  private readonly maxBytes: number;
  private needsPersist = false;
  private unsubscribe: (() => void) | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly storage: ReplicaCacheStorage,
    options: ReplicaCacheOptions = {},
  ) {
    const emptyPayloadBytes = Buffer.byteLength(
      JSON.stringify({ version: CACHE_VERSION, hosts: [] }),
      "utf8",
    );
    this.maxBytes = Math.max(options.maxBytes ?? MAX_CACHE_BYTES, emptyPayloadBytes);
  }

  setHosts(serverIds: Iterable<string>): void {
    const next = new Set(serverIds);
    this.activeServerIds.clear();
    for (const serverId of next) this.activeServerIds.add(serverId);
    let removedStoredHost = false;
    for (const serverId of this.storedHosts.keys()) {
      if (!next.has(serverId)) {
        this.storedHosts.delete(serverId);
        removedStoredHost = true;
      }
    }
    for (const serverId of this.recentAgentIds.keys()) {
      if (!next.has(serverId)) this.recentAgentIds.delete(serverId);
    }
    for (const serverId of this.capturedInputs.keys()) {
      if (!next.has(serverId)) this.capturedInputs.delete(serverId);
    }
    if (removedStoredHost) this.needsPersist = true;
    if (this.unsubscribe && this.needsPersist) this.schedulePersist();
  }

  async restore(): Promise<void> {
    let raw: string | null;
    try {
      raw = await this.storage.getItem(REPLICA_CACHE_KEY);
    } catch {
      return;
    }
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      await this.clearInvalidCache();
      return;
    }
    const cache = RestoredCacheSchema.safeParse(parsed);
    if (!cache.success) {
      await this.clearInvalidCache();
      return;
    }
    for (const host of cache.data.hosts) {
      if (!this.activeServerIds.has(host.serverId)) {
        this.needsPersist = true;
        continue;
      }
      this.storedHosts.set(host.serverId, host);
    }
    const bounded = this.buildBoundedPayload();
    if (!bounded) {
      await this.clearInvalidCache();
      this.storedHosts.clear();
      return;
    }
    if (bounded.evicted) this.needsPersist = true;
    for (const host of this.storedHosts.values()) {
      const recentIds = host.timelines.map((timeline) => timeline.agentId);
      this.recentAgentIds.set(host.serverId, recentIds);
      useSessionStore.getState().restoreSessionReplica(host.serverId, deserializeHost(host));
      const session = useSessionStore.getState().sessions[host.serverId];
      if (session) {
        this.capturedInputs.set(host.serverId, selectReplicaInput(session, recentIds));
      }
    }
  }

  recordUserActivity(): void {
    if (!this.persistTimer) return;
    clearTimeout(this.persistTimer);
    this.persistTimer = null;
    this.schedulePersist();
  }

  start(): void {
    if (this.unsubscribe) return;
    const changedBeforeSubscription = this.captureSessions();
    this.unsubscribe = useSessionStore.subscribe((state, previous) => {
      if (this.activeServerIds.size === 0) return;
      // A user may switch several times before the delayed write.
      for (const serverId of this.activeServerIds) {
        const agentId = state.sessions[serverId]?.focusedAgentId;
        if (agentId && agentId !== previous.sessions[serverId]?.focusedAgentId) {
          this.rememberFocus(serverId, agentId);
        }
      }
      this.schedulePersist();
    });
    if (changedBeforeSubscription || this.needsPersist) this.schedulePersist();
  }

  reconcileServerId(oldServerId: string, newServerId: string): void {
    const stored = this.storedHosts.get(oldServerId);
    if (stored) {
      this.storedHosts.delete(oldServerId);
      this.storedHosts.set(newServerId, { ...stored, serverId: newServerId });
    }
    const recentIds = this.recentAgentIds.get(oldServerId);
    if (recentIds) {
      this.recentAgentIds.delete(oldServerId);
      this.recentAgentIds.set(newServerId, recentIds);
    }
    const capturedInput = this.capturedInputs.get(oldServerId);
    if (capturedInput) {
      this.capturedInputs.delete(oldServerId);
      this.capturedInputs.set(newServerId, capturedInput);
    }
    if (this.activeServerIds.delete(oldServerId)) this.activeServerIds.add(newServerId);
    this.needsPersist = true;
    this.schedulePersist();
  }

  readDirectoryCheckpoint(serverId: string): unknown {
    return this.storedHosts.get(serverId)?.directorySync;
  }

  writeDirectoryCheckpoint(serverId: string, checkpoint: unknown): void {
    let stored = this.storedHosts.get(serverId);
    if (!stored) {
      const session = useSessionStore.getState().sessions[serverId];
      if (!session) return;
      const input = selectReplicaInput(session, this.recentAgentIds.get(serverId) ?? []);
      this.capturedInputs.set(serverId, input);
      stored = serializeHost(serverId, input);
    }
    this.storedHosts.delete(serverId);
    this.storedHosts.set(serverId, { ...stored, directorySync: checkpoint });
    this.needsPersist = true;
    this.schedulePersist();
  }

  async flush(): Promise<void> {
    await this.persist(false);
  }

  private async flushPending(): Promise<void> {
    if (Keyboard.isVisible()) {
      this.schedulePersist();
      return;
    }
    await this.persist(true);
  }

  private async persist(skipUnchanged: boolean): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    const changed = this.captureSessions();
    if (skipUnchanged && !changed && !this.needsPersist) return;
    const bounded = this.buildBoundedPayload();
    this.needsPersist = false;
    if (!bounded) {
      await this.clearInvalidCache();
      return;
    }
    const write = this.writeQueue
      .catch(() => undefined)
      .then(() => this.storage.setItem(REPLICA_CACHE_KEY, bounded.payload));
    this.writeQueue = write;
    await write.catch(() => undefined);
  }

  private captureSessions(): boolean {
    const sessions = useSessionStore.getState().sessions;
    let changed = false;
    for (const serverId of this.activeServerIds) {
      const session = sessions[serverId];
      if (!session) continue;
      if (this.captureHost(serverId, session)) changed = true;
    }
    return changed;
  }

  private rememberFocus(serverId: string, agentId: string): void {
    const ids = this.recentAgentIds.get(serverId) ?? [];
    if (ids[0] === agentId) return;
    const index = ids.indexOf(agentId);
    if (index !== -1) ids.splice(index, 1);
    ids.unshift(agentId);
    if (ids.length > MAX_TIMELINES_PER_HOST) ids.pop();
    this.recentAgentIds.set(serverId, ids);
  }

  private captureHost(serverId: string, session: SessionState): boolean {
    if (session.focusedAgentId) this.rememberFocus(serverId, session.focusedAgentId);
    const previous = this.capturedInputs.get(serverId);
    const input = selectReplicaInput(session, this.recentAgentIds.get(serverId) ?? [], previous);
    if (previous && replicaInputsEqual(previous, input)) return false;

    this.capturedInputs.set(serverId, input);
    const directorySync = this.storedHosts.get(serverId)?.directorySync;
    this.storedHosts.delete(serverId);
    this.storedHosts.set(serverId, serializeHost(serverId, input, directorySync));
    return true;
  }

  private buildBoundedPayload(): { payload: string; evicted: boolean } | null {
    let evicted = false;
    let payload = this.serialize();
    if (payload === null) return null;
    let excess = Buffer.byteLength(payload, "utf8") - this.maxBytes;
    if (excess <= 0) return { payload, evicted };
    // Shed older tails before sacrificing an entire host and its directory.
    for (const host of this.storedHosts.values()) {
      while (host.timelines.length > 1 && excess > 0) {
        const removed = host.timelines.pop();
        excess -= Buffer.byteLength(JSON.stringify(removed), "utf8") + 1;
        evicted = true;
      }
      if (excess <= 0) break;
    }
    if (evicted) {
      payload = this.serialize();
      if (payload === null) return null;
    }
    while (Buffer.byteLength(payload, "utf8") > this.maxBytes && this.storedHosts.size > 0) {
      const oldestServerId = this.storedHosts.keys().next().value;
      if (oldestServerId === undefined) break;
      this.storedHosts.delete(oldestServerId);
      evicted = true;
      payload = this.serialize();
      if (payload === null) return null;
    }
    return { payload, evicted };
  }

  private serialize(): string | null {
    const cache = StoredCacheSchema.safeParse({
      version: CACHE_VERSION,
      hosts: Array.from(this.storedHosts.values()),
    });
    return cache.success ? JSON.stringify(cache.data) : null;
  }

  private async clearInvalidCache(): Promise<void> {
    try {
      await this.storage.removeItem(REPLICA_CACHE_KEY);
    } catch {
      // A storage failure must not turn invalid cached data into application state.
    }
  }

  private schedulePersist(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.flushPending();
    }, PERSIST_AFTER_USER_INACTIVITY_MS);
  }
}
