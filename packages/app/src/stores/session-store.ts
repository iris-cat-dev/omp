import type { ProxyPolicy } from "@omp-desktop/protocol/provider-config";
import type { AgentSandbox } from "@omp-desktop/protocol/agent-sandbox";
import type { AgentRuntimeRetention } from "@omp-desktop/protocol/runtime-resources";
import equal from "fast-deep-equal";
import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type { ViewedTimelineUiBridge } from "@/timeline/viewed-timeline-sync";
import type { AgentDirectoryEntry } from "@/types/agent-directory";
import type { WorkspaceRecoveryAttempt } from "@/workspace-recovery/model";
import {
  appendSubmittedUserMessage,
  handoffCreatedAgentUserMessageToStream,
  removeSubmittedUserMessage,
  type StreamItem,
  type TodoEntry,
  type UserMessageItem,
} from "@/types/stream";
import {
  acceptMessageSubmission,
  beginMessageSubmission,
  getActiveMessageSubmissions,
  observeMessageSubmissionCanonical,
  rejectMessageSubmission,
  type MessageSubmissionRecord,
  type MessageSubmissionRejectionOutcome,
} from "@/composer/submission/model";
import type { PendingPermission } from "@/types/shared";
import {
  EMPTY_QUESTION_FORM_DRAFT,
  type QuestionFormDraft,
} from "@/components/question-form-card-core";
import type { QueuedComposerMessage } from "@/composer/actions";
import type { AgentLifecycleStatus } from "@omp-desktop/protocol/agent-lifecycle";
import type {
  AgentPermissionRequest,
  AgentFeature,
  AgentProvider,
  AgentMode,
  AgentCapabilityFlags,
  AgentUsage,
  AgentPersistenceHandle,
} from "@omp-desktop/protocol/agent-types";
import type {
  ServerInfoStatusPayload,
  ProjectPlacementPayload,
  AgentHistoryUnavailable,
  AgentInitializationProgressStatusPayload,
  WorkspaceDescriptorPayload,
  WorkspaceProjectDescriptorPayload,
} from "@omp-desktop/protocol/messages";
import {
  normalizeWorkspaceOpaqueId,
  normalizeWorkspacePath,
  resolveWorkspaceMapKeyByIdentity,
} from "@/utils/workspace-identity";
import { buildWorkspaceExplorerStateKey } from "@/file-explorer/state-key";
import {
  createAgentLastActivityCoalescer,
  type AgentLastActivityCommitter,
} from "@/runtime/activity";
import {
  buildWorkspaceAgentActivityIndex,
  type WorkspaceAgentActivity,
} from "@/utils/workspace-agent-activity";
import {
  applyTurnLivenessTransition,
  resolveTurnPresentation,
  TURN_LIVENESS_IDLE,
  type ActiveTurnIdentity,
  type TurnCancellationKind,
  type TurnLiveness,
  type TurnPresentation,
  type TurnLivenessTransition,
} from "@/timeline/turn-liveness";
import {
  estimateResidentJsBytes,
  isNonReloadableStreamItem,
  retainTimelineByteWindow,
  TIMELINE_RESIDENCY_BUDGET,
} from "@/timeline/timeline-residency";
import {
  persistTimelineImageAssets,
  retainTimelineImageAssets,
} from "@/assistant-image/timeline-assets";

export interface AgentRuntimeInfo {
  provider: AgentProvider;
  sessionId: string | null;
  model?: string | null;
  modeId?: string | null;
  thinkingOptionId?: string | null;
  extra?: Record<string, unknown>;
}

export interface Agent {
  serverId: string;
  id: string;
  provider: AgentProvider;
  status: AgentLifecycleStatus;
  activeTurn: ActiveTurnIdentity | null;
  createdAt: Date;
  updatedAt: Date;
  lastUserMessageAt: Date | null;
  lastActivityAt: Date;
  capabilities: AgentCapabilityFlags;
  currentModeId: string | null;
  availableModes: AgentMode[];
  pendingPermissions: AgentPermissionRequest[];
  persistence: AgentPersistenceHandle | null;
  runtimeInfo?: AgentRuntimeInfo;
  lastUsage?: AgentUsage;
  lastUsageRetained?: true;
  lastError?: string | null;
  runtimeRetention?: AgentRuntimeRetention;
  title: string | null;
  cwd: string;
  workspaceId?: string;
  model: string | null;
  features?: AgentFeature[];
  thinkingOptionId?: string | null;
  proxyPolicy?: ProxyPolicy;
  sandbox?: AgentSandbox;
  requiresAttention?: boolean;
  attentionReason?: "finished" | "error" | "permission" | null;
  attentionTimestamp?: Date | null;
  archivedAt?: Date | null;
  parentAgentId: string | null;
  labels: Record<string, string>;
  projectPlacement?: ProjectPlacementPayload | null;
}

export interface WorkspaceDescriptor {
  id: string;
  projectId: string;
  projectDisplayName: string;
  projectCustomName?: string | null;
  projectCustomIconRevision?: string | null;
  projectRootPath: string;
  workspaceDirectory: string;
  worktreeSlug?: WorkspaceDescriptorPayload["worktreeSlug"];
  projectKind: WorkspaceDescriptorPayload["projectKind"];
  workspaceKind: WorkspaceDescriptorPayload["workspaceKind"];
  name: string;
  title?: string | null;
  pinnedAt?: string | null;
  labels?: string[];
  status: WorkspaceDescriptorPayload["status"];
  statusEnteredAt: Date | null;
  archivingAt: string | null;
  hasOnlyArchivedAgents?: boolean;
  diffStat: { additions: number; deletions: number } | null;
  scripts: WorkspaceDescriptorPayload["scripts"];
  gitRuntime?: WorkspaceDescriptorPayload["gitRuntime"];
  githubRuntime?: WorkspaceDescriptorPayload["githubRuntime"];
  forge?: WorkspaceDescriptorPayload["forge"];
  project?: ProjectPlacementPayload;
}

export function normalizeWorkspaceDescriptor(
  payload: WorkspaceDescriptorPayload,
): WorkspaceDescriptor {
  const statusEnteredAtRaw = payload.statusEnteredAt;
  const statusEnteredAt: Date | null =
    typeof statusEnteredAtRaw === "string" && statusEnteredAtRaw.length > 0
      ? new Date(statusEnteredAtRaw)
      : null;
  return {
    id: normalizeWorkspaceOpaqueId(payload.id) ?? payload.id,
    projectId: payload.projectId,
    projectDisplayName: payload.projectDisplayName,
    projectCustomName: payload.projectCustomName ?? null,
    projectCustomIconRevision: payload.projectCustomIconRevision ?? null,
    projectRootPath: payload.projectRootPath,
    // Canonicalize the workspace directory once, at the store boundary, so every
    // consumer can read workspace.workspaceDirectory directly. Empty means "no
    // usable directory" (older daemons may omit it; the wire field is optional).
    workspaceDirectory: normalizeWorkspacePath(payload.workspaceDirectory) ?? "",
    worktreeSlug: payload.worktreeSlug,
    projectKind: payload.projectKind,
    workspaceKind: payload.workspaceKind,
    name: payload.name,
    title: payload.title ?? null,
    pinnedAt: payload.pinnedAt ?? null,
    // COMPAT(workspaceLabels): old daemons omit assignments.
    labels: payload.labels ?? [],
    status: payload.status,
    statusEnteredAt,
    archivingAt: payload.archivingAt ?? null,
    hasOnlyArchivedAgents: payload.hasOnlyArchivedAgents ?? false,
    diffStat: payload.diffStat ?? null,
    scripts: (payload.scripts ?? []).map((s) => Object.assign({}, s)),
    gitRuntime: payload.gitRuntime,
    githubRuntime: payload.githubRuntime,
    forge: payload.forge,
    project: payload.project,
  };
}

export interface ProjectDescriptor {
  projectId: string;
  projectKey?: string | null;
  projectDisplayName: string;
  projectCustomName: string | null;
  projectCustomIconRevision?: string | null;
  projectIconRevision?: string;
  projectRootPath: string;
  projectKind: WorkspaceDescriptorPayload["projectKind"];
}

export function normalizeProjectDescriptor(
  payload: WorkspaceProjectDescriptorPayload,
): ProjectDescriptor {
  return {
    projectId: payload.projectId,
    projectKey: payload.projectKey ?? null,
    projectDisplayName: payload.projectDisplayName,
    projectCustomName: payload.projectCustomName ?? null,
    projectCustomIconRevision: payload.projectCustomIconRevision ?? null,
    projectIconRevision: payload.projectIconRevision,
    projectRootPath: payload.projectRootPath,
    projectKind: payload.projectKind,
  };
}

function preserveWorkspaceDescriptorIdentity(
  incoming: WorkspaceDescriptor,
  existing?: WorkspaceDescriptor | null,
): WorkspaceDescriptor {
  if (existing && equal(existing, incoming)) {
    return existing;
  }
  return incoming;
}

function preserveWorkspaceMapIdentity(
  existing: Map<string, WorkspaceDescriptor>,
  incoming: Map<string, WorkspaceDescriptor>,
): Map<string, WorkspaceDescriptor> {
  if (existing === incoming) {
    return existing;
  }

  const next = new Map<string, WorkspaceDescriptor>();
  let changed = existing.size !== incoming.size;
  const existingEntries = existing.entries();

  for (const [key, workspace] of incoming) {
    const existingWorkspace = existing.get(key);
    const nextWorkspace = preserveWorkspaceDescriptorIdentity(workspace, existingWorkspace);
    next.set(key, nextWorkspace);
    const existingEntry = existingEntries.next().value;
    if (!existingEntry || existingEntry[0] !== key || existingEntry[1] !== nextWorkspace) {
      changed = true;
    }
  }

  return changed ? next : existing;
}

function projectMapsEqual(
  left: ReadonlyMap<string, ProjectDescriptor>,
  right: ReadonlyMap<string, ProjectDescriptor>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [projectId, project] of right) {
    if (!equal(left.get(projectId), project)) return false;
  }
  return true;
}

export type ExplorerEntryKind = "file" | "directory";
export type ExplorerFileKind = "text" | "image" | "binary";
export type ExplorerEncoding = "utf-8" | "base64" | "none";

export interface ExplorerEntry {
  name: string;
  path: string;
  kind: ExplorerEntryKind;
  size: number;
  modifiedAt: string;
}

export interface ExplorerFile {
  path: string;
  kind: ExplorerFileKind;
  encoding: ExplorerEncoding;
  content?: string;
  // TextDecoder removes a leading UTF-8 BOM; retain this bit so file writes can restore it.
  hasBom: boolean;
  mimeType?: string;
  size: number;
  modifiedAt: string;
  revision?: string;
}

export interface ExplorerDirectory {
  path: string;
  entries: ExplorerEntry[];
}

interface ExplorerRequestState {
  path: string;
  mode: "list" | "file";
}

export interface AgentFileExplorerState {
  // Recreated caches get a new identity so delayed replies cannot resurrect retired data.
  requestScope: object;
  directories: Map<string, ExplorerDirectory>;
  files: Map<string, ExplorerFile>;
  refreshRevision: number;
  isLoading: boolean;
  lastError: string | null;
  pendingRequest: ExplorerRequestState | null;
  currentPath: string;
  history: string[];
  lastVisitedPath: string;
  selectedEntryPath: string | null;
}

function pruneWorkspaceFileExplorer(
  fileExplorer: Map<string, AgentFileExplorerState>,
  previous: Map<string, WorkspaceDescriptor>,
  next: Map<string, WorkspaceDescriptor>,
  removedWorkspaceId?: string,
): Map<string, AgentFileExplorerState> {
  if (fileExplorer.size === 0 || (previous === next && !removedWorkspaceId)) {
    return fileExplorer;
  }

  const retainedIdentities = new Set<string>();
  const retainedRoots = new Set<string>();
  const nextById = new Map<string, WorkspaceDescriptor>();
  for (const [key, workspace] of next) {
    const id = normalizeWorkspaceOpaqueId(workspace.id);
    if (id) {
      nextById.set(id, workspace);
      retainedIdentities.add(id);
    }
    const identity = normalizeWorkspaceOpaqueId(key);
    if (identity) retainedIdentities.add(identity);
    const root = normalizeWorkspacePath(workspace.workspaceDirectory);
    if (root) retainedRoots.add(root);
  }

  let result = fileExplorer;
  const remove = (key: string | null) => {
    if (!key || !result.has(key)) return;
    if (result === fileExplorer) result = new Map(fileExplorer);
    result.delete(key);
  };
  const removeIdentity = (
    identity: string | null | undefined,
    invalidate = false,
    rootAlias = false,
  ) => {
    const normalized = normalizeWorkspaceOpaqueId(identity);
    if (!normalized || (!invalidate && retainedIdentities.has(normalized))) return;
    // Legacy workspace keys may be a cwd shared with another workspace.
    const root = normalizeWorkspacePath(normalized);
    if (rootAlias && !invalidate && root && retainedRoots.has(root)) return;
    remove(buildWorkspaceExplorerStateKey({ workspaceId: normalized }));
  };

  for (const [key, workspace] of previous) {
    const id = normalizeWorkspaceOpaqueId(workspace.id);
    const current = id ? nextById.get(id) : undefined;
    const root = normalizeWorkspacePath(workspace.workspaceDirectory);
    if (current && normalizeWorkspacePath(current.workspaceDirectory) === root) continue;

    // The same ID at a different root must not reuse directory/file metadata.
    removeIdentity(id, Boolean(current));
    removeIdentity(key, Boolean(current), key !== id);
    if (!root || retainedRoots.has(root)) continue;
    removeIdentity(workspace.workspaceDirectory, false, true);
    removeIdentity(root, false, true);
    remove(buildWorkspaceExplorerStateKey({ workspaceRoot: workspace.workspaceDirectory }));
    remove(buildWorkspaceExplorerStateKey({ workspaceRoot: root }));
  }

  removeIdentity(removedWorkspaceId, false, true);
  return result;
}

export interface DaemonServerInfo {
  serverId: string;
  hostname: string | null;
  version: string | null;
  desktopManaged?: boolean;
  windowsPty?: ServerInfoStatusPayload["windowsPty"];
  features?: ServerInfoStatusPayload["features"];
}

export interface AgentTimelineCursorState {
  epoch: string;
  startSeq: number;
  endSeq: number;
  contentVersion?: number;
  retainedRanges?: Array<{
    startSeq: number;
    endSeq: number;
    hasOlder?: boolean;
  }>;
}

export interface SessionReplicaTimeline {
  agentId: string;
  items: StreamItem[];
  range: AgentTimelineCursorState | null;
  hasOlder: boolean;
}

export interface SessionReplica {
  agents: Map<string, Agent>;
  workspaces: Map<string, WorkspaceDescriptor>;
  projects: Map<string, ProjectDescriptor>;
  timelines: SessionReplicaTimeline[];
}

export type AgentTimelineState =
  | { status: "cold" }
  | { status: "painted"; items: StreamItem[] }
  | {
      status: "synced";
      items: StreamItem[];
      range: AgentTimelineCursorState | null;
      older: "available" | "none";
      newer: "available" | "none";
    };

export function selectAgentTimelineState(
  session: SessionState | undefined,
  agentId: string,
): AgentTimelineState {
  if (!session) return { status: "cold" };
  const items = session.agentStreamTail.get(agentId) ?? [];
  if (session.agentAuthoritativeHistoryApplied.get(agentId) === true) {
    return {
      status: "synced",
      items,
      range: session.agentTimelineCursor.get(agentId) ?? null,
      older: session.agentTimelineHasOlder.get(agentId) === true ? "available" : "none",
      newer: session.agentTimelineHasNewer.get(agentId) === true ? "available" : "none",
    };
  }
  return items.length > 0 ? { status: "painted", items } : { status: "cold" };
}

export function selectAgentTurnPresentation(
  session: SessionState | undefined,
  agentId: string,
): TurnPresentation {
  return resolveTurnPresentation(session?.agentTurnLiveness.get(agentId) ?? TURN_LIVENESS_IDLE);
}

function latestTasksFromStream(items: readonly StreamItem[]): TodoEntry[] {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item?.kind === "todo_list") return item.items;
  }
  return [];
}

function updateAgentTasks(
  current: Map<string, TodoEntry[]>,
  agentId: string,
  taskSnapshot: TodoEntry[] | undefined,
): Map<string, TodoEntry[]> {
  if (taskSnapshot === undefined || equal(current.get(agentId) ?? [], taskSnapshot)) return current;
  const next = new Map(current);
  if (taskSnapshot.length > 0) next.set(agentId, taskSnapshot);
  else next.delete(agentId);
  return next;
}

// Per-session state
export interface SessionState {
  serverId: string;

  // Daemon client (immutable reference)
  client: DaemonClient | null;
  clientGeneration: number;
  viewedTimelineSync: ViewedTimelineUiBridge | null;

  // Server metadata (from server_info handshake)
  serverInfo: DaemonServerInfo | null;

  // Hydration status
  hasHydratedAgents: boolean;
  hasHydratedWorkspaces: boolean;
  hasWorkspaceDirectorySnapshot: boolean;

  // Focus
  focusedAgentId: string | null;
  focusedTerminalId: string | null;

  // Stream state (head/tail model)
  agentStreamTail: Map<string, StreamItem[]>;
  agentStreamHead: Map<string, StreamItem[]>;
  agentTasks: Map<string, TodoEntry[]>;
  agentTurnLiveness: Map<string, TurnLiveness>;
  // Own per-turn usage/native timing, including the active turn. Session quota
  // counters remain in agent.lastUsage and cannot enter this bounded map.
  agentTurnUsage: Map<string, Map<string, AgentUsage>>;
  messageSubmissions: Map<string, MessageSubmissionRecord[]>;
  agentTimelineCursor: Map<string, AgentTimelineCursorState>;
  agentTimelineHasOlder: Map<string, boolean>;
  agentTimelineHasNewer: Map<string, boolean>;
  agentTimelineOlderFetchInFlight: Map<string, boolean>;
  historySyncGeneration: number;
  agentHistorySyncGeneration: Map<string, number>;
  agentAuthoritativeHistoryApplied: Map<string, boolean>;
  agentHistoryUnavailable: Map<string, AgentHistoryUnavailable>;

  // Initializing agents (used for UI loading state)
  initializingAgents: Map<string, boolean>;
  // Transient bundled-plugin progress; never included in SessionReplica.
  agentInitializationProgress: Map<string, AgentInitializationProgressStatusPayload>;
  agentInitializationProgressScopes: Map<string, object>;

  // Agents
  agents: Map<string, Agent>;
  workspaceAgentActivity: Map<string, WorkspaceAgentActivity>;
  agentDetails: Map<string, Agent>;
  workspaces: Map<string, WorkspaceDescriptor>;
  // All active project descriptors, keyed by host-local projectId.
  projects: Map<string, ProjectDescriptor>;
  // Transient two-stage recovery, keyed by workspaceId and kept across route remounts.
  workspaceRecoveryAttempts: Map<string, WorkspaceRecoveryAttempt>;

  // Permissions
  pendingPermissions: Map<string, PendingPermission>;
  questionFormDrafts: Map<string, QuestionFormDraft>;

  // File explorer
  fileExplorer: Map<string, AgentFileExplorerState>;

  // Pending messages in each conversation's user-selected order.
  queuedMessages: Map<string, QueuedComposerMessage[]>;
}

// Global store state
interface SessionStoreState {
  sessions: Record<string, SessionState>;

  // Agent activity timestamps (top-level, keyed by agentId to prevent cascade rerenders)
  agentLastActivity: Map<string, Date>;
}

// Action types
interface SessionStoreActions {
  // Session management
  initializeSession: (
    serverId: string,
    client: DaemonClient | null,
    clientGeneration?: number,
  ) => void;
  restoreSessionReplica: (serverId: string, replica: SessionReplica) => void;
  removeSessionAgents: (serverId: string, agentIds: ReadonlySet<string>) => void;
  clearSession: (serverId: string) => void;
  getSession: (serverId: string) => SessionState | undefined;
  updateSessionClient: (serverId: string, client: DaemonClient, clientGeneration?: number) => void;
  setViewedTimelineSync: (serverId: string, sync: ViewedTimelineUiBridge | null) => void;
  updateSessionServerInfo: (serverId: string, info: DaemonServerInfo) => void;
  beginAgentInitializationProgress: (serverId: string, agentId: string) => object | undefined;
  resetAgentInitializationProgress: (serverId: string, agentId?: string) => void;
  updateAgentInitializationProgress: (
    serverId: string,
    scope: object,
    progress: AgentInitializationProgressStatusPayload,
  ) => void;

  // Focus
  setFocusedAgentId: (serverId: string, agentId: string | null) => void;
  setFocusedTerminalId: (serverId: string, terminalId: string | null) => void;

  // Stream state (head/tail model)
  setAgentStreamTail: (
    serverId: string,
    state:
      | Map<string, StreamItem[]>
      | ((prev: Map<string, StreamItem[]>) => Map<string, StreamItem[]>),
  ) => void;
  setAgentStreamHead: (
    serverId: string,
    state:
      | Map<string, StreamItem[]>
      | ((prev: Map<string, StreamItem[]>) => Map<string, StreamItem[]>),
  ) => void;
  setAgentStreamState: (
    serverId: string,
    agentId: string,
    state: {
      tail?: StreamItem[];
      head?: StreamItem[];
      acknowledgedClientMessageIds?: readonly string[];
      taskSnapshot?: TodoEntry[];
    },
  ) => void;
  applyAgentTurnLiveness: (
    serverId: string,
    agentId: string,
    transition: TurnLivenessTransition | readonly TurnLivenessTransition[],
  ) => void;
  recordAgentTurnUsage: (
    serverId: string,
    agentId: string,
    turnId: string,
    usage: AgentUsage,
  ) => void;
  beginAgentCancellation: (serverId: string, agentId: string, kind: TurnCancellationKind) => number;
  settleAgentCancellation: (serverId: string, agentId: string, requestId: number) => void;
  clearAgentTurnLiveness: (serverId: string) => void;
  beginAgentMessageSubmission: (
    serverId: string,
    agentId: string,
    message: UserMessageItem,
  ) => void;
  acceptAgentMessageSubmission: (
    serverId: string,
    agentId: string,
    clientMessageId: string,
  ) => void;
  rejectAgentMessageSubmission: (
    serverId: string,
    agentId: string,
    clientMessageId: string,
  ) => MessageSubmissionRejectionOutcome;
  handoffCreatedAgentUserMessage: (
    serverId: string,
    agentId: string,
    message: UserMessageItem,
  ) => boolean;
  clearAgentStreamHead: (serverId: string, agentId: string) => void;
  setAgentTimelineCursor: (
    serverId: string,
    state:
      | Map<string, AgentTimelineCursorState>
      | ((prev: Map<string, AgentTimelineCursorState>) => Map<string, AgentTimelineCursorState>),
  ) => void;
  setAgentTimelineHasOlder: (
    serverId: string,
    state: Map<string, boolean> | ((prev: Map<string, boolean>) => Map<string, boolean>),
  ) => void;
  setAgentTimelineHasNewer: (
    serverId: string,
    state: Map<string, boolean> | ((prev: Map<string, boolean>) => Map<string, boolean>),
  ) => void;
  setAgentTimelineOlderFetchInFlight: (
    serverId: string,
    state: Map<string, boolean> | ((prev: Map<string, boolean>) => Map<string, boolean>),
  ) => void;
  bumpHistorySyncGeneration: (serverId: string) => void;
  markAgentHistorySynchronized: (serverId: string, agentId: string) => void;
  setAgentAuthoritativeHistoryApplied: (
    serverId: string,
    agentId: string,
    applied: boolean,
  ) => void;
  setAgentHistoryUnavailable: (
    serverId: string,
    agentId: string,
    unavailable: AgentHistoryUnavailable | null,
  ) => void;
  applyAgentTimelineResponseState: (
    serverId: string,
    agentId: string,
    state: {
      items: StreamItem[];
      head: StreamItem[];
      range: AgentTimelineCursorState | null;
      older: "available" | "none" | "unchanged";
      newer: boolean;
      synchronized: boolean;
      acknowledgedClientMessageIds: string[];
    },
  ) => void;

  // Initializing agents
  setInitializingAgents: (
    serverId: string,
    state: Map<string, boolean> | ((prev: Map<string, boolean>) => Map<string, boolean>),
  ) => void;

  // Agents
  setAgents: (
    serverId: string,
    agents: Map<string, Agent> | ((prev: Map<string, Agent>) => Map<string, Agent>),
  ) => void;
  setAgentDetails: (
    serverId: string,
    agents: Map<string, Agent> | ((prev: Map<string, Agent>) => Map<string, Agent>),
  ) => void;
  setWorkspaces: (
    serverId: string,
    workspaces:
      | Map<string, WorkspaceDescriptor>
      | ((prev: Map<string, WorkspaceDescriptor>) => Map<string, WorkspaceDescriptor>),
  ) => void;
  mergeWorkspaces: (serverId: string, workspaces: Iterable<WorkspaceDescriptor>) => void;
  removeWorkspace: (serverId: string, workspaceId: string) => void;
  setProjects: (serverId: string, projects: Iterable<ProjectDescriptor>) => void;
  upsertProject: (serverId: string, project: ProjectDescriptor) => void;
  removeProject: (serverId: string, projectId: string) => void;
  setWorkspaceRecoveryAttempt: (
    serverId: string,
    workspaceId: string,
    attempt: WorkspaceRecoveryAttempt | null,
  ) => void;

  // Agent activity timestamps
  setAgentLastActivity: (agentId: string, timestamp: Date) => void;
  setAgentLastActivityBatch: (
    updates: Map<string, Date> | ((prev: Map<string, Date>) => Map<string, Date>),
  ) => void;
  flushAgentLastActivity: () => void;

  // Permissions
  setPendingPermissions: (
    serverId: string,
    perms:
      | Map<string, PendingPermission>
      | ((prev: Map<string, PendingPermission>) => Map<string, PendingPermission>),
  ) => void;
  updateQuestionFormDraft: (
    serverId: string,
    permissionKey: string,
    update: (draft: QuestionFormDraft) => QuestionFormDraft,
  ) => void;

  // File explorer
  setFileExplorer: (
    serverId: string,
    state:
      | Map<string, AgentFileExplorerState>
      | ((prev: Map<string, AgentFileExplorerState>) => Map<string, AgentFileExplorerState>),
  ) => void;
  requestFileExplorerRefresh: (serverId: string, workspaceStateKey: string) => void;

  // Queued messages
  setQueuedMessages: (
    serverId: string,
    value:
      | Map<string, QueuedComposerMessage[]>
      | ((prev: Map<string, QueuedComposerMessage[]>) => Map<string, QueuedComposerMessage[]>),
  ) => void;

  // Hydration
  setHasHydratedAgents: (serverId: string, hydrated: boolean) => void;
  setHasHydratedWorkspaces: (serverId: string, hydrated: boolean) => void;

  // Agent directory (derived from agents)
  getAgentDirectory: (serverId: string) => AgentDirectoryEntry[] | undefined;
}

type SessionStore = SessionStoreState & SessionStoreActions;

const agentLastActivityCoalescer = createAgentLastActivityCoalescer();

// Helper to create initial session state
function createInitialSessionState(
  serverId: string,
  client: DaemonClient | null,
  clientGeneration = 0,
): SessionState {
  return {
    serverId,
    client,
    clientGeneration,
    viewedTimelineSync: null,
    serverInfo: null,
    hasHydratedAgents: false,
    hasHydratedWorkspaces: false,
    hasWorkspaceDirectorySnapshot: false,
    focusedAgentId: null,
    focusedTerminalId: null,
    agentStreamTail: new Map(),
    agentStreamHead: new Map(),
    agentTasks: new Map(),
    agentTurnLiveness: new Map(),
    agentTurnUsage: new Map(),
    messageSubmissions: new Map(),
    agentTimelineCursor: new Map(),
    agentTimelineHasOlder: new Map(),
    agentTimelineHasNewer: new Map(),
    agentTimelineOlderFetchInFlight: new Map(),
    historySyncGeneration: 0,
    agentHistorySyncGeneration: new Map(),
    agentAuthoritativeHistoryApplied: new Map(),
    agentHistoryUnavailable: new Map(),
    initializingAgents: new Map(),
    agentInitializationProgress: new Map(),
    agentInitializationProgressScopes: new Map(),
    agents: new Map(),
    workspaceAgentActivity: new Map(),
    agentDetails: new Map(),
    workspaces: new Map(),
    projects: new Map(),
    workspaceRecoveryAttempts: new Map(),
    pendingPermissions: new Map(),
    questionFormDrafts: new Map(),
    fileExplorer: new Map(),
    queuedMessages: new Map(),
  };
}

function areServerInfoFeaturesEqual(
  current: ServerInfoStatusPayload["features"] | undefined,
  next: ServerInfoStatusPayload["features"] | undefined,
): boolean {
  return JSON.stringify(current ?? null) === JSON.stringify(next ?? null);
}

function areWindowsPtyOptionsEqual(
  current: ServerInfoStatusPayload["windowsPty"],
  next: ServerInfoStatusPayload["windowsPty"],
): boolean {
  return current?.backend === next?.backend && current?.buildNumber === next?.buildNumber;
}

function isSessionServerInfoUnchanged(input: {
  currentServerInfo: SessionState["serverInfo"] | undefined;
  nextHostname: string | null;
  nextVersion: string | null;
  nextDesktopManaged: boolean | undefined;
  nextWindowsPty: ServerInfoStatusPayload["windowsPty"];
  nextFeatures: ServerInfoStatusPayload["features"] | undefined;
  nextServerId: string;
}): boolean {
  const {
    currentServerInfo,
    nextHostname,
    nextVersion,
    nextDesktopManaged,
    nextWindowsPty,
    nextFeatures,
  } = input;
  const prevHostname = currentServerInfo?.hostname?.trim() || null;
  const prevVersion = currentServerInfo?.version?.trim() || null;
  return (
    currentServerInfo?.serverId === input.nextServerId &&
    prevHostname === nextHostname &&
    prevVersion === nextVersion &&
    currentServerInfo?.desktopManaged === nextDesktopManaged &&
    areWindowsPtyOptionsEqual(currentServerInfo?.windowsPty, nextWindowsPty) &&
    areServerInfoFeaturesEqual(currentServerInfo?.features, nextFeatures)
  );
}

// Delete responses and directory removals can arrive in either order. Drop whole
// streams by key, without publishing a half-removed timeline to subscribers.
function withoutSessionAgents(session: SessionState, ids: ReadonlySet<string>): SessionState {
  let changed = false;
  function withoutAgents<T>(map: Map<string, T>): Map<string, T> {
    if (!map.size) return map;
    let next = map;
    for (const id of ids) {
      if (!map.has(id)) continue;
      if (next === map) next = new Map(map);
      next.delete(id);
      changed = true;
    }
    return next;
  }

  let pendingPermissions = session.pendingPermissions;
  for (const [key, permission] of session.pendingPermissions) {
    if (!ids.has(permission.agentId)) continue;
    if (pendingPermissions === session.pendingPermissions) {
      pendingPermissions = new Map(pendingPermissions);
    }
    pendingPermissions.delete(key);
    changed = true;
  }

  const agents = withoutAgents(session.agents);
  const next = {
    ...session,
    agents,
    workspaceAgentActivity:
      agents === session.agents
        ? session.workspaceAgentActivity
        : buildWorkspaceAgentActivityIndex(agents, session.workspaceAgentActivity),
    agentDetails: withoutAgents(session.agentDetails),
    agentStreamTail: withoutAgents(session.agentStreamTail),
    agentStreamHead: withoutAgents(session.agentStreamHead),
    agentTasks: withoutAgents(session.agentTasks),
    agentTurnLiveness: withoutAgents(session.agentTurnLiveness),
    agentTurnUsage: withoutAgents(session.agentTurnUsage),
    messageSubmissions: withoutAgents(session.messageSubmissions),
    agentTimelineCursor: withoutAgents(session.agentTimelineCursor),
    agentTimelineHasOlder: withoutAgents(session.agentTimelineHasOlder),
    agentTimelineHasNewer: withoutAgents(session.agentTimelineHasNewer),
    agentTimelineOlderFetchInFlight: withoutAgents(session.agentTimelineOlderFetchInFlight),
    agentHistorySyncGeneration: withoutAgents(session.agentHistorySyncGeneration),
    agentAuthoritativeHistoryApplied: withoutAgents(session.agentAuthoritativeHistoryApplied),
    agentHistoryUnavailable: withoutAgents(session.agentHistoryUnavailable),
    initializingAgents: withoutAgents(session.initializingAgents),
    agentInitializationProgress: withoutAgents(session.agentInitializationProgress),
    agentInitializationProgressScopes: withoutAgents(session.agentInitializationProgressScopes),
    queuedMessages: withoutAgents(session.queuedMessages),
    pendingPermissions,
  };
  return changed ? next : session;
}

export const useSessionStore = create<SessionStore>()(
  subscribeWithSelector((set, get) => {
    let nextCancellationRequestId = 0;
    const commitActivityUpdates: AgentLastActivityCommitter = (updates) => {
      set((prev) => {
        let nextActivity: Map<string, Date> | null = null;
        for (const [agentId, timestamp] of updates.entries()) {
          const current = prev.agentLastActivity.get(agentId);
          if (current && current.getTime() >= timestamp.getTime()) {
            continue;
          }
          if (!nextActivity) {
            nextActivity = new Map(prev.agentLastActivity);
          }
          nextActivity.set(agentId, timestamp);
        }
        if (!nextActivity) {
          return prev;
        }
        return {
          ...prev,
          agentLastActivity: nextActivity,
        };
      });
    };
    agentLastActivityCoalescer.setCommitter(commitActivityUpdates);

    return {
      sessions: {},
      agentLastActivity: new Map(),

      // Session management
      initializeSession: (serverId, client, clientGeneration) => {
        set((prev) => {
          if (prev.sessions[serverId]) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: createInitialSessionState(serverId, client, clientGeneration),
            },
          };
        });
      },

      restoreSessionReplica: (serverId, replica) => {
        set((prev) => {
          if (prev.sessions[serverId]) {
            return prev;
          }
          const session = createInitialSessionState(serverId, null);
          const agentStreamTail = new Map<string, StreamItem[]>();
          const agentTasks = new Map<string, TodoEntry[]>();
          const agentTimelineCursor = new Map<string, AgentTimelineCursorState>();
          const agentTimelineHasOlder = new Map<string, boolean>();
          const agentTimelineHasNewer = new Map<string, boolean>();
          const agentAuthoritativeHistoryApplied = new Map<string, boolean>();
          for (const timeline of replica.timelines) {
            agentStreamTail.set(timeline.agentId, timeline.items);
            const tasks = latestTasksFromStream(timeline.items);
            if (tasks.length > 0) agentTasks.set(timeline.agentId, tasks);
            if (!timeline.range) continue;
            agentTimelineCursor.set(timeline.agentId, timeline.range);
            agentTimelineHasOlder.set(timeline.agentId, timeline.hasOlder);
            agentTimelineHasNewer.set(timeline.agentId, false);
            agentAuthoritativeHistoryApplied.set(timeline.agentId, true);
          }
          const agentLastActivity = new Map(prev.agentLastActivity);
          for (const agent of replica.agents.values()) {
            agentLastActivity.set(agent.id, agent.lastActivityAt);
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                agents: replica.agents,
                workspaceAgentActivity: buildWorkspaceAgentActivityIndex(replica.agents),
                workspaces: replica.workspaces,
                projects: replica.projects,
                hasWorkspaceDirectorySnapshot: true,
                agentStreamTail,
                agentTasks,
                agentTimelineCursor,
                agentTimelineHasOlder,
                agentTimelineHasNewer,
                agentAuthoritativeHistoryApplied,
              },
            },
            agentLastActivity,
          };
        });
      },

      clearSession: (serverId) => {
        agentLastActivityCoalescer.flushNow();
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }
          const nextSessions = { ...prev.sessions };
          delete nextSessions[serverId];
          let nextActivity = prev.agentLastActivity;
          if (session.agents.size > 0 || session.agentDetails.size > 0) {
            const candidate = new Map(prev.agentLastActivity);
            let changed = false;
            for (const agentId of new Set([
              ...session.agents.keys(),
              ...session.agentDetails.keys(),
            ])) {
              if (candidate.delete(agentId)) {
                changed = true;
              }
              agentLastActivityCoalescer.deletePending(agentId);
            }
            if (changed) {
              nextActivity = candidate;
            }
          }
          return {
            ...prev,
            sessions: nextSessions,
            agentLastActivity: nextActivity,
          };
        });
      },

      updateSessionClient: (serverId, client, clientGeneration = 0) => {
        set((prev) => {
          const session = prev.sessions[serverId];

          if (!session) {
            return prev;
          }

          if (session.client === client && session.clientGeneration === clientGeneration) {
            return prev;
          }

          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                client,
                clientGeneration,
                agentInitializationProgress: new Map(),
                agentInitializationProgressScopes: new Map(),
              },
            },
          };
        });
      },

      beginAgentInitializationProgress: (serverId, agentId) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session || session.agentInitializationProgressScopes.has(agentId)) return prev;
          const scopes = new Map(session.agentInitializationProgressScopes);
          scopes.set(agentId, {});
          return {
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, agentInitializationProgressScopes: scopes },
            },
          };
        });
        return get().sessions[serverId]?.agentInitializationProgressScopes.get(agentId);
      },

      resetAgentInitializationProgress: (serverId, agentId) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) return prev;
          if (
            agentId !== undefined &&
            !session.agentInitializationProgressScopes.has(agentId) &&
            !session.agentInitializationProgress.has(agentId)
          ) {
            return prev;
          }
          const progress = new Map(session.agentInitializationProgress);
          const scopes = new Map(session.agentInitializationProgressScopes);
          if (agentId === undefined) {
            progress.clear();
            scopes.clear();
          } else {
            progress.delete(agentId);
            scopes.delete(agentId);
          }
          return {
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                agentInitializationProgress: progress,
                agentInitializationProgressScopes: scopes,
              },
            },
          };
        });
      },

      updateAgentInitializationProgress: (serverId, scope, progress) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (
            !session ||
            session.agentInitializationProgressScopes.get(progress.agentId) !== scope
          ) {
            return prev;
          }
          const current = session.agentInitializationProgress.get(progress.agentId);
          if (progress.phase === null && current?.requestId !== progress.requestId) return prev;
          if (current?.requestId === progress.requestId && current.phase === progress.phase) {
            return prev;
          }
          const next = new Map(session.agentInitializationProgress);
          if (progress.phase === null) next.delete(progress.agentId);
          else next.set(progress.agentId, progress);
          return {
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, agentInitializationProgress: next },
            },
          };
        });
      },

      setViewedTimelineSync: (serverId, viewedTimelineSync) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session || session.viewedTimelineSync === viewedTimelineSync) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, viewedTimelineSync },
            },
          };
        });
      },

      updateSessionServerInfo: (serverId, info) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }

          const nextHostname = info.hostname?.trim() || null;
          const nextVersion = info.version?.trim() || null;
          const nextDesktopManaged = info.desktopManaged;
          const nextWindowsPty = info.windowsPty;
          const nextFeatures = info.features;

          if (
            isSessionServerInfoUnchanged({
              currentServerInfo: session.serverInfo,
              nextHostname,
              nextVersion,
              nextDesktopManaged,
              nextWindowsPty,
              nextFeatures,
              nextServerId: info.serverId,
            })
          ) {
            return prev;
          }

          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                serverInfo: {
                  serverId: info.serverId,
                  hostname: nextHostname,
                  version: nextVersion,
                  ...(nextDesktopManaged !== undefined
                    ? { desktopManaged: nextDesktopManaged }
                    : {}),
                  ...(nextWindowsPty ? { windowsPty: nextWindowsPty } : {}),
                  ...(nextFeatures ? { features: nextFeatures } : {}),
                },
              },
            },
          };
        });
      },

      getSession: (serverId) => {
        return get().sessions[serverId];
      },

      // Focus
      setFocusedAgentId: (serverId, agentId) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session || session.focusedAgentId === agentId) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                focusedAgentId: agentId,
              },
            },
          };
        });
      },

      setFocusedTerminalId: (serverId, terminalId) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session || session.focusedTerminalId === terminalId) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                focusedTerminalId: terminalId,
              },
            },
          };
        });
      },

      // Stream state (head/tail model)
      setAgentStreamTail: (serverId, state) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }
          const nextState = typeof state === "function" ? state(session.agentStreamTail) : state;
          if (session.agentStreamTail === nextState) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, agentStreamTail: nextState },
            },
          };
        });
      },

      setAgentStreamHead: (serverId, state) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }
          const nextState = typeof state === "function" ? state(session.agentStreamHead) : state;
          if (session.agentStreamHead === nextState) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, agentStreamHead: nextState },
            },
          };
        });
      },

      setAgentStreamState: (serverId, agentId, state) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }

          let nextTail = session.agentStreamTail;
          let nextHead = session.agentStreamHead;
          let changedTail = false;
          let changedHead = false;

          if (state.tail !== undefined) {
            const existingTail = session.agentStreamTail.get(agentId);
            if (existingTail !== state.tail) {
              nextTail = new Map(session.agentStreamTail);
              nextTail.set(agentId, state.tail);
              changedTail = true;
            }
          }

          if (state.head !== undefined) {
            const existingHead = session.agentStreamHead.get(agentId);
            const shouldDeleteHead = state.head.length === 0;
            if (shouldDeleteHead) {
              if (session.agentStreamHead.has(agentId)) {
                nextHead = new Map(session.agentStreamHead);
                nextHead.delete(agentId);
                changedHead = true;
              }
            } else if (existingHead !== state.head) {
              nextHead = new Map(session.agentStreamHead);
              nextHead.set(agentId, state.head);
              changedHead = true;
            }
          }

          const currentSubmissions = session.messageSubmissions.get(agentId) ?? [];
          const observedSubmissions = observeMessageSubmissionCanonical(
            currentSubmissions,
            state.acknowledgedClientMessageIds ?? [],
          );
          const changedSubmissions = observedSubmissions !== currentSubmissions;
          const agentTasks = updateAgentTasks(session.agentTasks, agentId, state.taskSnapshot);
          const changedTasks = agentTasks !== session.agentTasks;

          if (!changedTail && !changedHead && !changedSubmissions && !changedTasks) {
            return prev;
          }

          let messageSubmissions = session.messageSubmissions;
          if (changedSubmissions) {
            messageSubmissions = new Map(session.messageSubmissions);
            if (observedSubmissions.length > 0) {
              messageSubmissions.set(agentId, observedSubmissions);
            } else {
              messageSubmissions.delete(agentId);
            }
          }

          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                agentStreamTail: nextTail,
                agentStreamHead: nextHead,
                agentTasks,
                messageSubmissions,
              },
            },
          };
        });
      },

      applyAgentTurnLiveness: (serverId, agentId, transition) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) return prev;
          const agentTurnLiveness = applyTurnLivenessTransition(
            session.agentTurnLiveness,
            agentId,
            transition,
          );
          if (agentTurnLiveness === session.agentTurnLiveness) return prev;
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, agentTurnLiveness },
            },
          };
        });
      },

      recordAgentTurnUsage: (serverId, agentId, turnId, usage) => {
        if (!turnId || usage.scope === "session") return;
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) return prev;
          const perAgent = session.agentTurnUsage.get(agentId) ?? new Map<string, AgentUsage>();
          const previous = perAgent.get(turnId)?.nativeMetrics;
          if (
            previous &&
            usage.nativeMetrics &&
            usage.nativeMetrics.generation < previous.generation
          ) {
            return prev;
          }
          if (perAgent.get(turnId) === usage) return prev;
          const nextPerAgent = new Map(perAgent);
          nextPerAgent.set(turnId, usage);
          // Bound memory: keep only the most recent turns per agent.
          while (nextPerAgent.size > 50) {
            const oldest = nextPerAgent.keys().next().value;
            if (oldest === undefined) break;
            nextPerAgent.delete(oldest);
          }
          const agentTurnUsage = new Map(session.agentTurnUsage);
          agentTurnUsage.set(agentId, nextPerAgent);
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, agentTurnUsage },
            },
          };
        });
      },

      beginAgentCancellation: (serverId, agentId, kind) => {
        nextCancellationRequestId += 1;
        const requestId = nextCancellationRequestId;
        get().applyAgentTurnLiveness(serverId, agentId, {
          type: "cancellation_started",
          requestId,
          kind,
        });
        return requestId;
      },

      settleAgentCancellation: (serverId, agentId, requestId) => {
        get().applyAgentTurnLiveness(serverId, agentId, {
          type: "cancellation_settled",
          requestId,
        });
      },

      clearAgentTurnLiveness: (serverId) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session || session.agentTurnLiveness.size === 0) return prev;
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, agentTurnLiveness: new Map() },
            },
          };
        });
      },

      beginAgentMessageSubmission: (serverId, agentId, message) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) return prev;
          if (!message.clientMessageId) {
            throw new Error("Beginning a message submission requires client identity");
          }
          const currentTail = session.agentStreamTail.get(agentId) ?? [];
          const currentHead = session.agentStreamHead.get(agentId) ?? [];
          const stream = appendSubmittedUserMessage({
            tail: currentTail,
            head: currentHead,
            message,
          });
          const submissions = beginMessageSubmission(
            session.messageSubmissions.get(agentId) ?? [],
            { clientMessageId: message.clientMessageId },
          );
          const messageSubmissions = new Map(session.messageSubmissions);
          messageSubmissions.set(agentId, submissions);
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                agentStreamTail:
                  stream.tail === currentTail
                    ? session.agentStreamTail
                    : new Map(session.agentStreamTail).set(agentId, stream.tail),
                agentStreamHead:
                  stream.head === currentHead
                    ? session.agentStreamHead
                    : new Map(session.agentStreamHead).set(agentId, stream.head),
                messageSubmissions,
              },
            },
          };
        });
      },

      acceptAgentMessageSubmission: (serverId, agentId, clientMessageId) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) return prev;
          const currentSubmissions = session.messageSubmissions.get(agentId) ?? [];
          const submissions = acceptMessageSubmission(currentSubmissions, clientMessageId);
          if (submissions === currentSubmissions) return prev;
          const messageSubmissions = new Map(session.messageSubmissions);
          if (submissions.length > 0) {
            messageSubmissions.set(agentId, submissions);
          } else {
            messageSubmissions.delete(agentId);
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, messageSubmissions },
            },
          };
        });
      },

      rejectAgentMessageSubmission: (serverId, agentId, clientMessageId) => {
        let outcome: MessageSubmissionRejectionOutcome = "unknown";
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) return prev;
          const currentTail = session.agentStreamTail.get(agentId) ?? [];
          const currentHead = session.agentStreamHead.get(agentId) ?? [];
          const currentSubmissions = session.messageSubmissions.get(agentId) ?? [];
          const result = rejectMessageSubmission(currentSubmissions, clientMessageId);
          outcome = result.outcome;
          if (outcome === "unknown") return prev;
          const stream =
            outcome === "rejected"
              ? removeSubmittedUserMessage({
                  tail: currentTail,
                  head: currentHead,
                  clientMessageId,
                })
              : { tail: currentTail, head: currentHead };
          const messageSubmissions = new Map(session.messageSubmissions);
          if (result.submissions.length > 0) {
            messageSubmissions.set(agentId, result.submissions);
          } else {
            messageSubmissions.delete(agentId);
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                agentStreamTail:
                  stream.tail === currentTail
                    ? session.agentStreamTail
                    : new Map(session.agentStreamTail).set(agentId, stream.tail),
                agentStreamHead:
                  stream.head === currentHead
                    ? session.agentStreamHead
                    : new Map(session.agentStreamHead).set(agentId, stream.head),
                messageSubmissions,
              },
            },
          };
        });
        return outcome;
      },

      handoffCreatedAgentUserMessage: (serverId, agentId, message) => {
        let didHandoff = false;
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }

          const currentTail = session.agentStreamTail.get(agentId) ?? [];
          const currentHead = session.agentStreamHead.get(agentId) ?? [];
          const result = handoffCreatedAgentUserMessageToStream({
            tail: currentTail,
            head: currentHead,
            message,
            hasOlderHistory: session.agentTimelineHasOlder.get(agentId) === true,
          });
          if (!result.changedTail && !result.changedHead) {
            return prev;
          }

          const nextTail = result.changedTail
            ? new Map(session.agentStreamTail).set(agentId, result.tail)
            : session.agentStreamTail;
          const nextHead = result.changedHead
            ? new Map(session.agentStreamHead).set(agentId, result.head)
            : session.agentStreamHead;
          didHandoff = true;

          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                agentStreamTail: nextTail,
                agentStreamHead: nextHead,
              },
            },
          };
        });
        return didHandoff;
      },

      clearAgentStreamHead: (serverId, agentId) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }
          if (!session.agentStreamHead.has(agentId)) {
            return prev;
          }
          const nextHead = new Map(session.agentStreamHead);
          nextHead.delete(agentId);
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, agentStreamHead: nextHead },
            },
          };
        });
      },

      setAgentTimelineCursor: (serverId, state) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }
          const nextState =
            typeof state === "function" ? state(session.agentTimelineCursor) : state;
          if (session.agentTimelineCursor === nextState) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, agentTimelineCursor: nextState },
            },
          };
        });
      },

      setAgentTimelineHasOlder: (serverId, state) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }
          const nextState =
            typeof state === "function" ? state(session.agentTimelineHasOlder) : state;
          if (session.agentTimelineHasOlder === nextState) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, agentTimelineHasOlder: nextState },
            },
          };
        });
      },

      setAgentTimelineHasNewer: (serverId, state) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) return prev;
          const nextState =
            typeof state === "function" ? state(session.agentTimelineHasNewer) : state;
          if (session.agentTimelineHasNewer === nextState) return prev;
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, agentTimelineHasNewer: nextState },
            },
          };
        });
      },

      setAgentTimelineOlderFetchInFlight: (serverId, state) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }
          const nextState =
            typeof state === "function" ? state(session.agentTimelineOlderFetchInFlight) : state;
          if (session.agentTimelineOlderFetchInFlight === nextState) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, agentTimelineOlderFetchInFlight: nextState },
            },
          };
        });
      },

      bumpHistorySyncGeneration: (serverId) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }
          const nextGeneration = session.historySyncGeneration + 1;
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                historySyncGeneration: nextGeneration,
              },
            },
          };
        });
      },

      markAgentHistorySynchronized: (serverId, agentId) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }
          const currentGeneration = session.historySyncGeneration;
          const previousGeneration = session.agentHistorySyncGeneration.get(agentId);
          if (previousGeneration === currentGeneration) {
            return prev;
          }
          const nextMap = new Map(session.agentHistorySyncGeneration);
          nextMap.set(agentId, currentGeneration);
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                agentHistorySyncGeneration: nextMap,
              },
            },
          };
        });
      },

      setAgentHistoryUnavailable: (serverId, agentId, unavailable) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (
            !session ||
            equal(session.agentHistoryUnavailable.get(agentId) ?? null, unavailable)
          ) {
            return prev;
          }
          const nextUnavailable = new Map(session.agentHistoryUnavailable);
          if (unavailable) {
            nextUnavailable.set(agentId, unavailable);
          } else {
            nextUnavailable.delete(agentId);
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                agentHistoryUnavailable: nextUnavailable,
              },
            },
          };
        });
      },

      setAgentAuthoritativeHistoryApplied: (serverId, agentId, applied) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }

          const previousApplied = session.agentAuthoritativeHistoryApplied.get(agentId) ?? false;
          if (previousApplied === applied) {
            return prev;
          }

          const nextApplied = new Map(session.agentAuthoritativeHistoryApplied);
          if (applied) {
            nextApplied.set(agentId, true);
          } else {
            nextApplied.delete(agentId);
          }

          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                agentAuthoritativeHistoryApplied: nextApplied,
              },
            },
          };
        });
      },

      applyAgentTimelineResponseState: (serverId, agentId, state) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) return prev;

          const nextTail = new Map(session.agentStreamTail);
          nextTail.set(agentId, state.items);
          const nextHead = new Map(session.agentStreamHead);
          if (state.head.length > 0) nextHead.set(agentId, state.head);
          else nextHead.delete(agentId);
          const nextCursor = new Map(session.agentTimelineCursor);
          if (state.range) nextCursor.set(agentId, state.range);
          else nextCursor.delete(agentId);
          const nextHasOlder = new Map(session.agentTimelineHasOlder);
          if (state.older !== "unchanged") {
            nextHasOlder.set(agentId, state.older === "available");
          }
          const nextHasNewer = new Map(session.agentTimelineHasNewer);
          nextHasNewer.set(agentId, state.newer);
          const nextAuthoritative = new Map(session.agentAuthoritativeHistoryApplied);
          const nextSyncGeneration = new Map(session.agentHistorySyncGeneration);
          const currentSubmissions = session.messageSubmissions.get(agentId) ?? [];
          const observedSubmissions = observeMessageSubmissionCanonical(
            currentSubmissions,
            state.acknowledgedClientMessageIds,
          );
          let messageSubmissions = session.messageSubmissions;
          if (observedSubmissions !== currentSubmissions) {
            messageSubmissions = new Map(session.messageSubmissions);
            if (observedSubmissions.length > 0) {
              messageSubmissions.set(agentId, observedSubmissions);
            } else {
              messageSubmissions.delete(agentId);
            }
          }
          if (state.synchronized) {
            nextAuthoritative.set(agentId, true);
            nextSyncGeneration.set(agentId, session.historySyncGeneration);
          }
          const tasks = latestTasksFromStream([...state.items, ...state.head]);
          const agentTasks = new Map(session.agentTasks);
          if (tasks.length > 0) agentTasks.set(agentId, tasks);
          else agentTasks.delete(agentId);

          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                agentStreamTail: nextTail,
                agentStreamHead: nextHead,
                agentTasks,
                agentTimelineCursor: nextCursor,
                agentTimelineHasOlder: nextHasOlder,
                agentTimelineHasNewer: nextHasNewer,
                agentAuthoritativeHistoryApplied: nextAuthoritative,
                agentHistorySyncGeneration: nextSyncGeneration,
                messageSubmissions,
              },
            },
          };
        });
      },

      // Initializing agents
      setInitializingAgents: (serverId, state) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }
          const nextState = typeof state === "function" ? state(session.initializingAgents) : state;
          if (session.initializingAgents === nextState) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, initializingAgents: nextState },
            },
          };
        });
      },

      // Agents
      removeSessionAgents: (serverId, agentIds) => {
        if (!agentIds.size) return;
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) return prev;
          const next = withoutSessionAgents(session, agentIds);
          if (next === session) return prev;
          return { sessions: { ...prev.sessions, [serverId]: next } };
        });
      },

      setAgents: (serverId, agents) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }
          const nextAgents = typeof agents === "function" ? agents(session.agents) : agents;
          if (session.agents === nextAgents) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                agents: nextAgents,
                workspaceAgentActivity: buildWorkspaceAgentActivityIndex(
                  nextAgents,
                  session.workspaceAgentActivity,
                ),
              },
            },
          };
        });
      },

      setAgentDetails: (serverId, agents) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }
          const nextAgents = typeof agents === "function" ? agents(session.agentDetails) : agents;
          if (session.agentDetails === nextAgents) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, agentDetails: nextAgents },
            },
          };
        });
      },

      setWorkspaces: (serverId, workspaces) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }
          const nextWorkspaces =
            typeof workspaces === "function" ? workspaces(session.workspaces) : workspaces;
          const preservedWorkspaces = preserveWorkspaceMapIdentity(
            session.workspaces,
            nextWorkspaces,
          );
          if (session.workspaces === preservedWorkspaces) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                workspaces: preservedWorkspaces,
                fileExplorer: pruneWorkspaceFileExplorer(
                  session.fileExplorer,
                  session.workspaces,
                  preservedWorkspaces,
                ),
              },
            },
          };
        });
      },

      setProjects: (serverId, projects) => {
        const next = new Map<string, ProjectDescriptor>();
        for (const project of projects) next.set(project.projectId, project);
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session || projectMapsEqual(session.projects, next)) return prev;
          return {
            ...prev,
            sessions: { ...prev.sessions, [serverId]: { ...session, projects: next } },
          };
        });
      },

      upsertProject: (serverId, project) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session || equal(session.projects.get(project.projectId), project)) return prev;
          const projects = new Map(session.projects);
          projects.set(project.projectId, project);
          return {
            ...prev,
            sessions: { ...prev.sessions, [serverId]: { ...session, projects } },
          };
        });
      },

      removeProject: (serverId, projectId) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session?.projects.has(projectId)) return prev;
          const projects = new Map(session.projects);
          projects.delete(projectId);
          return {
            ...prev,
            sessions: { ...prev.sessions, [serverId]: { ...session, projects } },
          };
        });
      },

      setWorkspaceRecoveryAttempt: (serverId, workspaceId, attempt) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (
            !session ||
            (session.workspaceRecoveryAttempts.get(workspaceId) ?? null) === attempt
          ) {
            return prev;
          }
          const workspaceRecoveryAttempts = new Map(session.workspaceRecoveryAttempts);
          if (attempt === null) workspaceRecoveryAttempts.delete(workspaceId);
          else workspaceRecoveryAttempts.set(workspaceId, attempt);
          return {
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, workspaceRecoveryAttempts },
            },
          };
        });
      },

      mergeWorkspaces: (serverId, workspaces) => {
        const nextEntries = Array.from(workspaces);
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session || nextEntries.length === 0) {
            return prev;
          }
          const next = new Map(session.workspaces);
          let changed = false;
          for (const workspace of nextEntries) {
            const existing = next.get(workspace.id);
            const nextWorkspace = preserveWorkspaceDescriptorIdentity(workspace, existing);
            if (existing === nextWorkspace) {
              continue;
            }
            next.set(workspace.id, nextWorkspace);
            changed = true;
          }
          if (!changed) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: {
                ...session,
                workspaces: next,
                fileExplorer: pruneWorkspaceFileExplorer(
                  session.fileExplorer,
                  session.workspaces,
                  next,
                ),
              },
            },
          };
        });
      },

      removeWorkspace: (serverId, workspaceId) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          const workspaceKey = resolveWorkspaceMapKeyByIdentity({
            workspaces: session?.workspaces,
            workspaceId,
          });
          if (!session) return prev;
          const next = workspaceKey ? new Map(session.workspaces) : session.workspaces;
          if (workspaceKey) next.delete(workspaceKey);
          const fileExplorer = pruneWorkspaceFileExplorer(
            session.fileExplorer,
            session.workspaces,
            next,
            workspaceId,
          );
          if (next === session.workspaces && fileExplorer === session.fileExplorer) return prev;
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, workspaces: next, fileExplorer },
            },
          };
        });
      },

      // Agent activity timestamps (top-level, does NOT mutate session object)
      setAgentLastActivity: (agentId, timestamp) => {
        agentLastActivityCoalescer.enqueue(agentId, timestamp);
      },

      setAgentLastActivityBatch: (updates) => {
        set((prev) => {
          const nextActivity =
            typeof updates === "function" ? updates(prev.agentLastActivity) : updates;
          if (nextActivity === prev.agentLastActivity) {
            return prev;
          }
          if (nextActivity.size === 0) {
            if (prev.agentLastActivity.size === 0) {
              return prev;
            }
            return {
              ...prev,
              agentLastActivity: new Map(),
            };
          }
          let changed = false;
          for (const [agentId, timestamp] of nextActivity.entries()) {
            const currentTimestamp = prev.agentLastActivity.get(agentId);
            if (!currentTimestamp || currentTimestamp.getTime() !== timestamp.getTime()) {
              changed = true;
              break;
            }
          }
          if (!changed && nextActivity.size === prev.agentLastActivity.size) {
            return prev;
          }
          return {
            ...prev,
            agentLastActivity: new Map(nextActivity),
          };
        });
      },

      flushAgentLastActivity: () => {
        agentLastActivityCoalescer.flushNow();
      },

      // Permissions
      setPendingPermissions: (serverId, perms) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }
          const nextPerms = typeof perms === "function" ? perms(session.pendingPermissions) : perms;
          if (session.pendingPermissions === nextPerms) {
            return prev;
          }
          let questionFormDrafts = session.questionFormDrafts;
          for (const key of session.questionFormDrafts.keys()) {
            if (nextPerms.get(key)?.request.kind === "question") continue;
            if (questionFormDrafts === session.questionFormDrafts) {
              questionFormDrafts = new Map(questionFormDrafts);
            }
            questionFormDrafts.delete(key);
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, pendingPermissions: nextPerms, questionFormDrafts },
            },
          };
        });
      },
      updateQuestionFormDraft: (serverId, permissionKey, update) => {
        set((state) => {
          const session = state.sessions[serverId];
          if (session?.pendingPermissions.get(permissionKey)?.request.kind !== "question") {
            return state;
          }
          const current =
            session.questionFormDrafts.get(permissionKey) ?? EMPTY_QUESTION_FORM_DRAFT;
          const draft = update(current);
          if (draft === current) return state;
          const questionFormDrafts = new Map(session.questionFormDrafts).set(permissionKey, draft);
          return {
            sessions: { ...state.sessions, [serverId]: { ...session, questionFormDrafts } },
          };
        });
      },

      // File explorer
      setFileExplorer: (serverId, state) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }
          const nextState = typeof state === "function" ? state(session.fileExplorer) : state;
          if (session.fileExplorer === nextState) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, fileExplorer: nextState },
            },
          };
        });
      },
      requestFileExplorerRefresh: (serverId, workspaceStateKey) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          const explorerState = session?.fileExplorer.get(workspaceStateKey);
          if (!session || !explorerState) return prev;

          const fileExplorer = new Map(session.fileExplorer);
          fileExplorer.set(workspaceStateKey, {
            ...explorerState,
            refreshRevision: explorerState.refreshRevision + 1,
          });
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, fileExplorer },
            },
          };
        });
      },

      // Queued messages
      setQueuedMessages: (serverId, value) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session) {
            return prev;
          }
          const nextValue = typeof value === "function" ? value(session.queuedMessages) : value;
          if (session.queuedMessages === nextValue) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, queuedMessages: nextValue },
            },
          };
        });
      },

      // Hydration
      setHasHydratedAgents: (serverId, hydrated) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session || session.hasHydratedAgents === hydrated) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, hasHydratedAgents: hydrated },
            },
          };
        });
      },

      setHasHydratedWorkspaces: (serverId, hydrated) => {
        set((prev) => {
          const session = prev.sessions[serverId];
          if (!session || session.hasHydratedWorkspaces === hydrated) {
            return prev;
          }
          return {
            ...prev,
            sessions: {
              ...prev.sessions,
              [serverId]: { ...session, hasHydratedWorkspaces: hydrated },
            },
          };
        });
      },

      // Agent directory - derived from agents (computed on-demand)
      getAgentDirectory: (serverId) => {
        const state = get();
        const session = state.sessions[serverId];
        if (!session) {
          return undefined;
        }

        const entries: AgentDirectoryEntry[] = [];
        for (const agent of session.agents.values()) {
          // Get lastActivityAt from top-level slice, fallback to agent.lastActivityAt
          const lastActivityAt = state.agentLastActivity.get(agent.id) ?? agent.lastActivityAt;
          entries.push({
            id: agent.id,
            serverId,
            title: agent.title ?? null,
            status: agent.status,
            lastActivityAt,
            cwd: agent.cwd,
            provider: agent.provider,
            pendingPermissionCount: agent.pendingPermissions.length,
            requiresAttention: agent.requiresAttention ?? false,
            attentionReason: agent.attentionReason ?? null,
            attentionTimestamp: agent.attentionTimestamp ?? null,
            createdAt: agent.createdAt,
            labels: agent.labels,
          });
        }
        return entries;
      },
    };
  }),
);

interface TimelineVisibility {
  consumers: number;
  anchorId: string | null;
  visibleIds: Set<string>;
  touched: number;
}

const timelineVisibility = new Map<string, TimelineVisibility>();
let residencyTimer: ReturnType<typeof setTimeout> | null = null;
let unloadedTimelineCount = 0;
let evictedJsBytes = 0;
const imageAssetRetentions = new Map<StreamItem, () => void>();
const pendingImageAssets = new WeakSet<StreamItem>();

export function retainAgentTimelineVisibility(serverId: string, agentId: string): () => void {
  const key = `${serverId}:${agentId}`;
  const current = timelineVisibility.get(key) ?? {
    consumers: 0,
    anchorId: null,
    visibleIds: new Set<string>(),
    touched: 0,
  };
  current.consumers += 1;
  current.touched = Date.now();
  timelineVisibility.set(key, current);
  scheduleTimelineResidency();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    current.consumers = Math.max(0, current.consumers - 1);
    if (current.consumers === 0) current.visibleIds.clear();
    scheduleTimelineResidency();
  };
}

export function setAgentTimelineReadingPosition(
  serverId: string,
  agentId: string,
  anchorId: string | null,
): void {
  const current = timelineVisibility.get(`${serverId}:${agentId}`);
  if (!current || current.anchorId === anchorId) return;
  current.anchorId = anchorId;
  current.touched = Date.now();
  scheduleTimelineResidency();
}

export function setAgentTimelineVisibleItems(
  serverId: string,
  agentId: string,
  ids: readonly string[],
): void {
  const current = timelineVisibility.get(`${serverId}:${agentId}`);
  if (
    !current ||
    (current.visibleIds.size === ids.length && ids.every((id) => current.visibleIds.has(id)))
  )
    return;
  current.visibleIds = new Set(ids);
  scheduleTimelineResidency();
}

interface RendererTimelineResidencyStats {
  budgets: typeof TIMELINE_RESIDENCY_BUDGET;
  jsBytes: number;
  pinnedJsBytes: number;
  evictedJsBytes: number;
  encodedImageBytes: number;
  residentItems: number;
  residentTimelines: number;
  visibleTimelines: number;
  unloadedTimelineCount: number;
}

function hasAgentPendingPermission(session: SessionState, agentId: string): boolean {
  for (const permission of session.pendingPermissions.values()) {
    if (permission.agentId === agentId) return true;
  }
  return false;
}

function getInlineTimelineImageBytes(item: StreamItem): number {
  if (item.kind !== "user_message") return 0;
  const images = item.images;
  if (!images) return 0;
  let bytes = 0;
  for (const image of images) {
    if (image.storageType === "inline-data") bytes += Math.floor((image.storageKey.length * 3) / 4);
  }
  return bytes;
}

function addSessionTimelineResidencyStats(
  stats: RendererTimelineResidencyStats,
  session: SessionState,
): void {
  for (const [agentId, items] of session.agentStreamTail) {
    if (items.length === 0) continue;
    const visibility = timelineVisibility.get(`${session.serverId}:${agentId}`);
    stats.residentTimelines += 1;
    if ((visibility?.consumers ?? 0) > 0) stats.visibleTimelines += 1;
    stats.jsBytes += estimateResidentJsBytes(items);
    stats.residentItems += items.length;
    const turn = selectAgentTurnPresentation(session, agentId);
    const sessionPinned =
      getActiveMessageSubmissions(session.messageSubmissions.get(agentId)).length > 0 ||
      hasAgentPendingPermission(session, agentId);
    for (const item of items) {
      if (
        sessionPinned ||
        visibility?.visibleIds.has(item.id) ||
        isNonReloadableStreamItem(item) ||
        (turn.isActive && turn.turnId && "turnId" in item && item.turnId === turn.turnId)
      )
        stats.pinnedJsBytes += estimateResidentJsBytes(item);
      stats.encodedImageBytes += getInlineTimelineImageBytes(item);
    }
  }
  for (const items of session.agentStreamHead.values()) {
    const bytes = estimateResidentJsBytes(items);
    stats.jsBytes += bytes;
    stats.pinnedJsBytes += bytes;
    stats.residentItems += items.length;
  }
}

export function getRendererTimelineResidencyStats(): RendererTimelineResidencyStats {
  const stats: RendererTimelineResidencyStats = {
    budgets: TIMELINE_RESIDENCY_BUDGET,
    jsBytes: 0,
    pinnedJsBytes: 0,
    evictedJsBytes,
    encodedImageBytes: 0,
    residentItems: 0,
    residentTimelines: 0,
    visibleTimelines: 0,
    unloadedTimelineCount,
  };
  for (const session of Object.values(useSessionStore.getState().sessions)) {
    addSessionTimelineResidencyStats(stats, session);
  }
  return stats;
}

function scheduleTimelineResidency(): void {
  if (residencyTimer !== null) return;
  residencyTimer = setTimeout(() => {
    residencyTimer = null;
    enforceTimelineResidency();
  }, 80);
}

interface BackgroundTimeline {
  serverId: string;
  agentId: string;
  bytes: number;
  touched: number;
}

interface BackgroundTimelineResidency {
  timelines: BackgroundTimeline[];
  bytes: number;
}

function isAgentTimelinePinned(session: SessionState, agentId: string): boolean {
  return (
    hasAgentPendingPermission(session, agentId) ||
    getActiveMessageSubmissions(session.messageSubmissions.get(agentId)).length > 0 ||
    session.agentTimelineOlderFetchInFlight.get(agentId) === true
  );
}

function copySessionTimelineWindows(session: SessionState): SessionState {
  return {
    ...session,
    agentStreamTail: new Map(session.agentStreamTail),
    agentTimelineCursor: new Map(session.agentTimelineCursor),
    agentTimelineHasOlder: new Map(session.agentTimelineHasOlder),
    agentTimelineHasNewer: new Map(session.agentTimelineHasNewer),
  };
}

function isBackgroundTimelineUnloadable(
  session: SessionState,
  agentId: string,
  items: StreamItem[],
  visible: boolean,
  canEvict: boolean,
  turnActive: boolean,
): boolean {
  return (
    canEvict &&
    !visible &&
    !turnActive &&
    !session.agentStreamHead.get(agentId)?.length &&
    !items.some(isNonReloadableStreamItem)
  );
}

function retainSessionTimelineWindows(
  serverId: string,
  session: SessionState,
  background: BackgroundTimelineResidency,
): SessionState {
  let next: SessionState | undefined;
  for (const [agentId, items] of session.agentStreamTail) {
    const visibility = timelineVisibility.get(`${serverId}:${agentId}`);
    const turn = selectAgentTurnPresentation(session, agentId);
    const cursor = session.agentTimelineCursor.get(agentId);
    const canEvict =
      session.agentAuthoritativeHistoryApplied.get(agentId) === true &&
      cursor !== undefined &&
      !isAgentTimelinePinned(session, agentId);
    const visibleTimeline = visibility && visibility.consumers > 0 ? visibility : undefined;
    const visible = visibleTimeline !== undefined;
    let retainedItems = items;
    if (cursor && canEvict) {
      const retained = retainTimelineByteWindow({
        items,
        cursor,
        anchorId: visibleTimeline?.anchorId ?? null,
        budget: TIMELINE_RESIDENCY_BUDGET.visibleJsBytes,
        pinnedTurnId: turn.isActive ? turn.turnId : null,
        pinnedIds: visibleTimeline?.visibleIds,
      });
      retainedItems = retained.items;
      if (retained.items !== items) {
        evictedJsBytes += Math.max(
          0,
          estimateResidentJsBytes(items) - estimateResidentJsBytes(retained.items),
        );
        // Copy each affected map once, before mutating this unpublished session.
        next ??= copySessionTimelineWindows(session);
        next.agentStreamTail.set(agentId, retained.items);
        next.agentTimelineCursor.set(agentId, retained.cursor);
        if (retained.droppedOlder) next.agentTimelineHasOlder.set(agentId, true);
        if (retained.droppedNewer) next.agentTimelineHasNewer.set(agentId, true);
      }
    }
    if (
      isBackgroundTimelineUnloadable(
        session,
        agentId,
        retainedItems,
        visible,
        canEvict,
        turn.isActive,
      )
    ) {
      const bytes = estimateResidentJsBytes(retainedItems);
      background.bytes += bytes;
      background.timelines.push({ serverId, agentId, bytes, touched: visibility?.touched ?? 0 });
    }
  }
  return next ?? session;
}

function copySessionForTimelineUnload(session: SessionState): SessionState {
  return {
    ...session,
    agentStreamTail: new Map(session.agentStreamTail),
    agentTimelineCursor: new Map(session.agentTimelineCursor),
    agentTimelineHasOlder: new Map(session.agentTimelineHasOlder),
    agentTimelineHasNewer: new Map(session.agentTimelineHasNewer),
    agentAuthoritativeHistoryApplied: new Map(session.agentAuthoritativeHistoryApplied),
    agentHistorySyncGeneration: new Map(session.agentHistorySyncGeneration),
  };
}

function unloadBackgroundTimelines(
  sessions: SessionStoreState["sessions"],
  background: BackgroundTimelineResidency,
  publishedSessions: SessionStoreState["sessions"],
): boolean {
  if (background.bytes <= TIMELINE_RESIDENCY_BUDGET.backgroundJsBytes) return false;
  background.timelines.sort((a, b) => a.touched - b.touched);
  const copiedServers = new Set<string>();
  for (const entry of background.timelines) {
    if (background.bytes <= TIMELINE_RESIDENCY_BUDGET.backgroundJsBytes) break;
    if (!copiedServers.has(entry.serverId)) {
      const session = sessions[entry.serverId]!;
      if (session === publishedSessions[entry.serverId]) {
        sessions[entry.serverId] = copySessionForTimelineUnload(session);
      } else {
        session.agentAuthoritativeHistoryApplied = new Map(
          session.agentAuthoritativeHistoryApplied,
        );
        session.agentHistorySyncGeneration = new Map(session.agentHistorySyncGeneration);
      }
      copiedServers.add(entry.serverId);
    }
    const next = sessions[entry.serverId]!;
    next.agentStreamTail.delete(entry.agentId);
    next.agentTimelineCursor.delete(entry.agentId);
    next.agentAuthoritativeHistoryApplied.delete(entry.agentId);
    next.agentHistorySyncGeneration.delete(entry.agentId);
    next.agentTimelineHasOlder.delete(entry.agentId);
    next.agentTimelineHasNewer.delete(entry.agentId);
    background.bytes -= entry.bytes;
    unloadedTimelineCount += 1;
    evictedJsBytes += entry.bytes;
  }
  return true;
}

function retainTimelineItemImageAssets(item: StreamItem): void {
  if (!imageAssetRetentions.has(item))
    imageAssetRetentions.set(item, retainTimelineImageAssets(item));
}

function replacePersistedTimelineItem(
  serverId: string,
  agentId: string,
  key: "agentStreamTail" | "agentStreamHead",
  item: StreamItem,
  next: StreamItem,
): void {
  useSessionStore.setState((current) => {
    const latest = current.sessions[serverId];
    if (!latest) return current;
    const rows = latest[key].get(agentId);
    if (!rows?.includes(item)) return current;
    retainTimelineItemImageAssets(next);
    const map = new Map(latest[key]);
    map.set(
      agentId,
      rows.map((row) => (row === item ? next : row)),
    );
    return { sessions: { ...current.sessions, [serverId]: { ...latest, [key]: map } } };
  });
}

async function persistResidentTimelineItemImages(
  serverId: string,
  agentId: string,
  key: "agentStreamTail" | "agentStreamHead",
  item: StreamItem,
): Promise<void> {
  try {
    const next = await persistTimelineImageAssets(
      item,
      () =>
        imageAssetRetentions.has(item) &&
        useSessionStore.getState().sessions[serverId]?.[key].has(agentId) === true,
    );
    if (next !== item) replacePersistedTimelineItem(serverId, agentId, key, item, next);
  } catch (error) {
    pendingImageAssets.delete(item);
    console.warn("[Timeline] Image persistence failed; canonical image remains reloadable", error);
  }
}

function retainTimelineStreamImages(
  serverId: string,
  key: "agentStreamTail" | "agentStreamHead",
  streams: Map<string, StreamItem[]>,
  liveItems: Set<StreamItem>,
): void {
  for (const [agentId, items] of streams) {
    for (const item of items) {
      liveItems.add(item);
      retainTimelineItemImageAssets(item);
      if (pendingImageAssets.has(item)) continue;
      pendingImageAssets.add(item);
      void persistResidentTimelineItemImages(serverId, agentId, key, item);
    }
  }
}

function releaseUnloadedTimelineImageAssets(liveItems: Set<StreamItem>): void {
  for (const [item, release] of imageAssetRetentions) {
    if (!liveItems.has(item)) {
      release();
      imageAssetRetentions.delete(item);
      pendingImageAssets.delete(item);
    }
  }
}

function enforceTimelineResidency(): void {
  const state = useSessionStore.getState();
  const sessions = { ...state.sessions };
  const background: BackgroundTimelineResidency = { timelines: [], bytes: 0 };
  let changed = false;
  for (const [serverId, original] of Object.entries(sessions)) {
    const session = retainSessionTimelineWindows(serverId, original, background);
    if (session !== original) {
      sessions[serverId] = session;
      changed = true;
    }
  }
  const unloaded = unloadBackgroundTimelines(sessions, background, state.sessions);
  if (changed || unloaded) useSessionStore.setState({ sessions });

  const liveItems = new Set<StreamItem>();
  const activeSessions = Object.values(sessions);
  for (const session of activeSessions) {
    for (const streams of [session.agentStreamTail, session.agentStreamHead]) {
      const key = streams === session.agentStreamTail ? "agentStreamTail" : "agentStreamHead";
      retainTimelineStreamImages(session.serverId, key, streams, liveItems);
    }
  }
  releaseUnloadedTimelineImageAssets(liveItems);
  for (const key of timelineVisibility.keys()) {
    if (!activeSessions.some((session) => key.startsWith(`${session.serverId}:`)))
      timelineVisibility.delete(key);
  }
}

useSessionStore.subscribe((state, previous) => {
  if (state.sessions !== previous.sessions) scheduleTimelineResidency();
});
