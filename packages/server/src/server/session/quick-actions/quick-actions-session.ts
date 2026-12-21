import type pino from "pino";
import type { RunSummary } from "@omp-desktop/protocol/quick-actions";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import {
  QuickActionError,
  deleteActionFile,
  listActionFiles,
  readActionSource,
  resolveQuickActionsWatchPath,
  saveActionFile,
} from "../../quick-actions/definitions.js";
import type { QuickActionRuntime } from "../../quick-actions/runtime.js";
import type { ProjectRegistry, WorkspaceRegistry } from "../../workspace-registry.js";

export type QuickActionInboundMessage = Extract<
  SessionInboundMessage,
  {
    type:
      | "quick_action.list.request"
      | "quick_action.read.request"
      | "quick_action.save.request"
      | "quick_action.delete.request"
      | "quick_action.start.request"
      | "quick_action.stop.request"
      | "quick_action.runs.request"
      | "quick_action.inspect.request";
  }
>;

export interface QuickActionsSessionOptions {
  runtime: QuickActionRuntime | null;
  projectRegistry: Pick<ProjectRegistry, "get">;
  workspaceRegistry: Pick<WorkspaceRegistry, "get">;
  serviceOrigin: boolean;
  isRpcAllowed: (rpcName: string) => boolean;
  emit: (msg: SessionOutboundMessage, source?: object) => void;
  logger: pino.Logger;
}

const DEFAULT_SOURCE = {};

export class QuickActionsSession {
  private readonly runtime: QuickActionRuntime | null;
  private readonly projectRegistry: Pick<ProjectRegistry, "get">;
  private readonly workspaceRegistry: Pick<WorkspaceRegistry, "get">;
  private readonly serviceOrigin: boolean;
  private readonly isRpcAllowed: (rpcName: string) => boolean;
  private readonly emit: (msg: SessionOutboundMessage, source?: object) => void;
  private readonly logger: pino.Logger;

  private readonly subscribedWorkspacesBySource = new Map<object, Set<string>>();
  private unsubscribeRuntime: (() => void) | null = null;
  private disposed = false;

  constructor(options: QuickActionsSessionOptions) {
    this.runtime = options.runtime;
    this.projectRegistry = options.projectRegistry;
    this.workspaceRegistry = options.workspaceRegistry;
    this.serviceOrigin = options.serviceOrigin;
    this.isRpcAllowed = options.isRpcAllowed;
    this.emit = options.emit;
    this.logger = options.logger.child({ module: "quick-actions-session" });
  }

  dispatch(msg: SessionInboundMessage, source?: object): Promise<void> | undefined {
    switch (msg.type) {
      case "quick_action.list.request":
        return this.handleList(msg, source);
      case "quick_action.read.request":
        return this.handleRead(msg, source);
      case "quick_action.save.request":
        return this.handleSave(msg, source);
      case "quick_action.delete.request":
        return this.handleDelete(msg, source);
      case "quick_action.start.request":
        return this.handleStart(msg, source);
      case "quick_action.stop.request":
        return this.handleStop(msg, source);
      case "quick_action.runs.request":
        return this.handleRuns(msg, source);
      case "quick_action.inspect.request":
        return this.handleInspect(msg, source);
      default:
        return undefined;
    }
  }

  disconnect(source: object): void {
    if (!this.subscribedWorkspacesBySource.delete(source)) {
      return;
    }
    if (this.subscribedWorkspacesBySource.size === 0) {
      this.detachRuntimeListener();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.subscribedWorkspacesBySource.clear();
    this.detachRuntimeListener();
  }

  private assertAuthorized(
    requestType: QuickActionInboundMessage["type"],
    responseType: SessionOutboundMessage["type"],
    options?: { requireExecutionScopes?: boolean },
  ): QuickActionRuntime {
    if (!this.runtime) {
      throw new QuickActionError("action_denied", "Quick actions are not enabled on this host.");
    }
    if (this.serviceOrigin) {
      throw new QuickActionError(
        "action_denied",
        "Quick actions require an interactive user session.",
      );
    }
    if (!this.isRpcAllowed(requestType) || !this.isRpcAllowed(responseType)) {
      throw new QuickActionError(
        "action_denied",
        `Session is not authorized for ${requestType}.`,
      );
    }
    if (
      options?.requireExecutionScopes &&
      (!this.isRpcAllowed("create_agent_request") || !this.isRpcAllowed("create_terminal_request"))
    ) {
      throw new QuickActionError(
        "action_denied",
        "Session is not authorized to execute commands or create agents for quick actions.",
      );
    }
    return this.runtime;
  }

  private async resolveActiveProjectRoot(projectId: string): Promise<string> {
    const project = await this.projectRegistry.get(projectId);
    if (!project || project.archivedAt !== null) {
      throw new QuickActionError("action_not_found", "Project not found.");
    }
    return project.rootPath;
  }

  private async assertKnownWorkspace(workspaceId: string): Promise<void> {
    const workspace = await this.workspaceRegistry.get(workspaceId);
    if (!workspace) {
      throw new QuickActionError("action_not_found", "Workspace not found.");
    }
  }

  private subscribeWorkspace(source: object | undefined, workspaceId: string): boolean {
    if (this.disposed || !this.runtime) {
      return false;
    }
    const key = source ?? DEFAULT_SOURCE;
    let workspaces = this.subscribedWorkspacesBySource.get(key);
    if (!workspaces) {
      workspaces = new Set<string>();
      this.subscribedWorkspacesBySource.set(key, workspaces);
    }
    const alreadySubscribed = workspaces.has(workspaceId);
    workspaces.add(workspaceId);
    this.ensureRuntimeListener();
    return alreadySubscribed;
  }

  private unsubscribeWorkspace(source: object | undefined, workspaceId: string): void {
    const key = source ?? DEFAULT_SOURCE;
    const workspaces = this.subscribedWorkspacesBySource.get(key);
    if (!workspaces) return;
    workspaces.delete(workspaceId);
    if (workspaces.size === 0) {
      this.subscribedWorkspacesBySource.delete(key);
    }
    if (this.subscribedWorkspacesBySource.size === 0) {
      this.detachRuntimeListener();
    }
  }

  private ensureRuntimeListener(): void {
    if (this.unsubscribeRuntime || !this.runtime || this.disposed) {
      return;
    }
    this.unsubscribeRuntime = this.runtime.subscribe((summary) => {
      this.forwardRunUpdate(summary);
    });
  }

  private detachRuntimeListener(): void {
    if (!this.unsubscribeRuntime) return;
    const stop = this.unsubscribeRuntime;
    this.unsubscribeRuntime = null;
    stop();
  }

  private forwardRunUpdate(summary: RunSummary): void {
    if (this.disposed || this.serviceOrigin) return;
    if (!this.isRpcAllowed("quick_action.run.update")) return;

    const message: SessionOutboundMessage = {
      type: "quick_action.run.update",
      payload: { summary },
    };

    for (const [subSource, workspaces] of this.subscribedWorkspacesBySource) {
      if (!workspaces.has(summary.workspaceId)) continue;
      try {
        this.emit(message, subSource === DEFAULT_SOURCE ? undefined : subSource);
      } catch (error) {
        this.logger.warn({ err: error, runId: summary.runId }, "Failed to emit quick action update");
      }
    }
  }

  private async handleList(
    msg: Extract<SessionInboundMessage, { type: "quick_action.list.request" }>,
    source?: object,
  ): Promise<void> {
    this.assertAuthorized("quick_action.list.request", "quick_action.list.response");
    const rootPath = await this.resolveActiveProjectRoot(msg.projectId);
    const [files, watchPath] = await Promise.all([
      listActionFiles(rootPath),
      resolveQuickActionsWatchPath(rootPath),
    ]);
    this.emit(
      {
        type: "quick_action.list.response",
        payload: {
          requestId: msg.requestId,
          result: { files, watchPath },
        },
      },
      source,
    );
  }

  private async handleRead(
    msg: Extract<SessionInboundMessage, { type: "quick_action.read.request" }>,
    source?: object,
  ): Promise<void> {
    this.assertAuthorized("quick_action.read.request", "quick_action.read.response");
    const rootPath = await this.resolveActiveProjectRoot(msg.projectId);
    const result = await readActionSource(rootPath, msg.id);
    this.emit(
      {
        type: "quick_action.read.response",
        payload: {
          requestId: msg.requestId,
          result,
        },
      },
      source,
    );
  }

  private async handleSave(
    msg: Extract<SessionInboundMessage, { type: "quick_action.save.request" }>,
    source?: object,
  ): Promise<void> {
    this.assertAuthorized("quick_action.save.request", "quick_action.save.response");
    const rootPath = await this.resolveActiveProjectRoot(msg.projectId);
    const input =
      msg.definition !== undefined
        ? { definition: msg.definition }
        : { yaml: msg.yaml ?? "" };
    const result = await saveActionFile(rootPath, msg.id, input, msg.expectedRevision);
    this.emit(
      {
        type: "quick_action.save.response",
        payload: {
          requestId: msg.requestId,
          result,
        },
      },
      source,
    );
  }

  private async handleDelete(
    msg: Extract<SessionInboundMessage, { type: "quick_action.delete.request" }>,
    source?: object,
  ): Promise<void> {
    this.assertAuthorized("quick_action.delete.request", "quick_action.delete.response");
    const rootPath = await this.resolveActiveProjectRoot(msg.projectId);
    await deleteActionFile(rootPath, msg.id, msg.expectedRevision);
    this.emit(
      {
        type: "quick_action.delete.response",
        payload: {
          requestId: msg.requestId,
          result: { id: msg.id },
        },
      },
      source,
    );
  }

  private async handleStart(
    msg: Extract<SessionInboundMessage, { type: "quick_action.start.request" }>,
    source?: object,
  ): Promise<void> {
    const runtime = this.assertAuthorized(
      "quick_action.start.request",
      "quick_action.start.response",
      { requireExecutionScopes: true },
    );

    const alreadySubscribed = this.subscribeWorkspace(source, msg.workspaceId);
    let result: RunSummary;
    try {
      result = await runtime.start({
        workspaceId: msg.workspaceId,
        projectId: msg.projectId,
        id: msg.id,
        expectedRevision: msg.expectedRevision,
        selection: msg.selection,
      });
    } catch (error) {
      if (!alreadySubscribed) {
        this.unsubscribeWorkspace(source, msg.workspaceId);
      }
      throw error;
    }

    this.emit(
      {
        type: "quick_action.start.response",
        payload: {
          requestId: msg.requestId,
          result,
        },
      },
      source,
    );
  }

  private async handleStop(
    msg: Extract<SessionInboundMessage, { type: "quick_action.stop.request" }>,
    source?: object,
  ): Promise<void> {
    const runtime = this.assertAuthorized(
      "quick_action.stop.request",
      "quick_action.stop.response",
    );
    await this.assertKnownWorkspace(msg.workspaceId);
    const result = await runtime.stop(msg.workspaceId, msg.runId);
    this.emit(
      {
        type: "quick_action.stop.response",
        payload: {
          requestId: msg.requestId,
          result,
        },
      },
      source,
    );
  }

  private async handleRuns(
    msg: Extract<SessionInboundMessage, { type: "quick_action.runs.request" }>,
    source?: object,
  ): Promise<void> {
    const runtime = this.assertAuthorized(
      "quick_action.runs.request",
      "quick_action.runs.response",
    );
    await this.assertKnownWorkspace(msg.workspaceId);
    // Register subscription before snapshotting so concurrent state transitions are not missed.
    this.subscribeWorkspace(source, msg.workspaceId);
    const result = await runtime.list(msg.workspaceId, msg.before);
    this.emit(
      {
        type: "quick_action.runs.response",
        payload: {
          requestId: msg.requestId,
          result,
        },
      },
      source,
    );
  }

  private async handleInspect(
    msg: Extract<SessionInboundMessage, { type: "quick_action.inspect.request" }>,
    source?: object,
  ): Promise<void> {
    const runtime = this.assertAuthorized(
      "quick_action.inspect.request",
      "quick_action.inspect.response",
    );
    await this.assertKnownWorkspace(msg.workspaceId);
    const result = await runtime.inspect(msg.workspaceId, msg.runId, msg.afterSeq);
    this.emit(
      {
        type: "quick_action.inspect.response",
        payload: {
          requestId: msg.requestId,
          result,
        },
      },
      source,
    );
  }
}
