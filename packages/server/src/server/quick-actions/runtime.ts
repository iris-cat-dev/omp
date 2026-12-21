import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import type pino from "pino";
import {
  isTerminalRunState,
  normalizeQuickActionSteps,
  resolveExplicitActionModel,
  resolveQuickActionMode,
  toRunSummary,
  type ActionModel,
  type ActionRun,
  type QuickActionStartInput,
  type RunDetail,
  type RunPage,
  type RunState,
  type RunStep,
  type RunSummary,
} from "@omp-desktop/protocol/quick-actions";
import { createStringCommandShellEnv } from "../../utils/string-command-shell.js";
import { runStreamedCommand } from "../../utils/worktree.js";
import type { AgentManagerEvent } from "../agent/agent-manager.js";
import type { CreateAgentCommandDependencies } from "../agent/create-agent/create.js";
import { createExternalProcessEnv } from "../paseo-env.js";
import type { WorkspaceGitService } from "../workspace-git-service.js";
import type { ProjectRegistry, WorkspaceRegistry } from "../workspace-registry.js";
import {
  extractCurrentTodoLabel,
  isDefaultFallbackDiagnosis,
  mapToolCallTimelineToActivity,
  resolveQuickActionAgentConfig,
  runActionAgent,
  type QuickActionProviderValidator,
  type RunActionAgentFn,
} from "./agent.js";
import { QuickActionError, readActionFile } from "./definitions.js";
import {
  StreamingQuickActionRedactor,
  redactQuickActionDefinition,
  redactQuickActionText,
} from "./redaction.js";
import { QuickActionRunStore, isValidQuickActionRunId } from "./run-store.js";

export interface QuickActionRuntimeOptions {
  paseoHome: string;
  workspaceRegistry: Pick<WorkspaceRegistry, "get">;
  projectRegistry: Pick<ProjectRegistry, "get">;
  workspaceGitService: Pick<WorkspaceGitService, "peekSnapshot">;
  agentDeps: CreateAgentCommandDependencies;
  providerSnapshotManager: QuickActionProviderValidator;
  runActionAgent?: RunActionAgentFn;
  logger: pino.Logger;
}

interface ActiveRunContext {
  key: string;
  run: ActionRun;
  rawStepCommands: readonly string[];
  abortController: AbortController;
  canceled: boolean;
  writeFailed: boolean;
  writeFailureMessage: string | null;
  stopError: Error | null;
  finalized: boolean;
  pendingPermissions: Set<string>;
  seenToolCallRevisions: Map<string, string>;
  lastIntent: string | null;
  lastTodo: string | null;
  stateWriteQueue: Promise<void>;
  finishedResolve: () => void;
  finishedPromise: Promise<void>;
}

function makeActiveKey(workspaceId: string, actionId: string): string {
  return `${workspaceId}\0${actionId}`;
}

function selectionsMatch(actual: ActionModel, expected: ActionModel): boolean {
  return (
    actual.provider.trim() === expected.provider.trim() &&
    actual.model.trim() === expected.model.trim() &&
    (actual.thinkingOptionId?.trim() || undefined) ===
      (expected.thinkingOptionId?.trim() || undefined)
  );
}

export class QuickActionRuntime {
  private readonly store: QuickActionRunStore;
  private readonly workspaceRegistry: Pick<WorkspaceRegistry, "get">;
  private readonly projectRegistry: Pick<ProjectRegistry, "get">;
  private readonly workspaceGitService: Pick<WorkspaceGitService, "peekSnapshot">;
  private readonly agentDeps: CreateAgentCommandDependencies;
  private readonly providerSnapshotManager: QuickActionProviderValidator;
  private readonly executeAgent: RunActionAgentFn;
  private readonly logger: pino.Logger;

  private readonly admissionTails = new Map<string, Promise<unknown>>();
  private readonly inFlightAdmissionsByWorkspace = new Map<string, Set<Promise<unknown>>>();
  private readonly activeById = new Map<string, ActiveRunContext>();
  private readonly activeIdByKey = new Map<string, string>();
  private readonly listeners = new Set<(summary: RunSummary) => void>();
  private readonly archivingWorkspaces = new Set<string>();
  private readonly stoppingWorkspaces = new Map<string, number>();
  private shuttingDown = false;

  constructor(options: QuickActionRuntimeOptions) {
    this.logger = options.logger.child({ component: "quick-action-runtime" });
    this.store = new QuickActionRunStore({
      paseoHome: options.paseoHome,
      logger: this.logger,
    });
    this.workspaceRegistry = options.workspaceRegistry;
    this.projectRegistry = options.projectRegistry;
    this.workspaceGitService = options.workspaceGitService;
    this.agentDeps = options.agentDeps;
    this.providerSnapshotManager = options.providerSnapshotManager;
    this.executeAgent = options.runActionAgent ?? runActionAgent;
  }

  subscribe(listener: (summary: RunSummary) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  isRunning(workspaceId: string): boolean {
    const inFlight = this.inFlightAdmissionsByWorkspace.get(workspaceId);
    if (inFlight && inFlight.size > 0) {
      return true;
    }
    for (const ctx of this.activeById.values()) {
      if (ctx.run.workspaceId === workspaceId && !ctx.finalized) {
        return true;
      }
    }
    return false;
  }

  private isWorkspaceBlocked(workspaceId: string): boolean {
    return (
      this.shuttingDown ||
      this.archivingWorkspaces.has(workspaceId) ||
      (this.stoppingWorkspaces.get(workspaceId) ?? 0) > 0
    );
  }

  private assertWorkspaceNotBlocked(workspaceId: string): void {
    if (this.shuttingDown) {
      throw new QuickActionError("action_denied", "Host is shutting down.");
    }
    if (this.archivingWorkspaces.has(workspaceId) || (this.stoppingWorkspaces.get(workspaceId) ?? 0) > 0) {
      throw new QuickActionError("action_denied", "Workspace is currently being archived.");
    }
  }

  setArchiving(ids: readonly string[] | ReadonlySet<string>, value: boolean): void {
    for (const id of ids) {
      if (value) {
        this.archivingWorkspaces.add(id);
      } else {
        this.archivingWorkspaces.delete(id);
      }
    }
  }

  async list(workspaceId: string, before?: string): Promise<RunPage> {
    return this.store.list(workspaceId, before);
  }

  async inspect(workspaceId: string, runId: string, afterSeq?: number): Promise<RunDetail> {
    return this.store.inspect(workspaceId, runId, afterSeq);
  }

  async start(input: QuickActionStartInput): Promise<RunSummary> {
    this.assertWorkspaceNotBlocked(input.workspaceId);
    const key = makeActiveKey(input.workspaceId, input.id);
    const promise = this.serializeAdmission(key, () => this.startSerialized(key, input));

    let inFlight = this.inFlightAdmissionsByWorkspace.get(input.workspaceId);
    if (!inFlight) {
      inFlight = new Set<Promise<unknown>>();
      this.inFlightAdmissionsByWorkspace.set(input.workspaceId, inFlight);
    }
    const tracked = promise.then(
      () => undefined,
      () => undefined,
    );
    inFlight.add(tracked);
    void tracked.finally(() => {
      const current = this.inFlightAdmissionsByWorkspace.get(input.workspaceId);
      if (!current) return;
      current.delete(tracked);
      if (current.size === 0) {
        this.inFlightAdmissionsByWorkspace.delete(input.workspaceId);
      }
    });

    return promise;
  }

  private async startSerialized(
    key: string,
    input: QuickActionStartInput,
  ): Promise<RunSummary> {
    this.assertWorkspaceNotBlocked(input.workspaceId);

    const existingRunId = this.activeIdByKey.get(key);
    if (existingRunId) {
      const existing = this.activeById.get(existingRunId);
      if (existing && !existing.finalized && !isTerminalRunState(existing.run.state)) {
        return toRunSummary(existing.run);
      }
    }

    const workspace = await this.workspaceRegistry.get(input.workspaceId);
    if (!workspace || workspace.archivedAt !== null) {
      throw new QuickActionError("action_not_found", "Workspace not found or archived.");
    }
    if (!workspace.projectId || workspace.projectId !== input.projectId) {
      throw new QuickActionError(
        "action_denied",
        "Workspace is not bound to the specified project.",
      );
    }

    const project = await this.projectRegistry.get(input.projectId);
    if (!project || project.archivedAt !== null) {
      throw new QuickActionError("action_not_found", "Project not found or archived.");
    }

    try {
      const cwdStat = await fs.stat(workspace.cwd);
      if (!cwdStat.isDirectory()) {
        throw new QuickActionError("action_denied", "Workspace directory is unavailable.");
      }
    } catch (error) {
      if (error instanceof QuickActionError) throw error;
      throw new QuickActionError("action_not_found", "Workspace directory does not exist.");
    }

    const actionFile = await readActionFile(project.rootPath, input.id);
    if (actionFile.revision !== input.expectedRevision) {
      throw new QuickActionError(
        "action_stale",
        "Quick action definition changed since confirmation. Review and confirm again.",
        { currentRevision: actionFile.revision },
      );
    }

    const explicitModel = resolveExplicitActionModel(actionFile.definition);
    if (explicitModel && !selectionsMatch(input.selection, explicitModel)) {
      throw new QuickActionError(
        "action_stale",
        "Selected model does not match the quick action definition.",
      );
    }

    const normalizedSelection: ActionModel = {
      provider: input.selection.provider.trim(),
      model: input.selection.model.trim(),
      ...(input.selection.thinkingOptionId?.trim()
        ? { thinkingOptionId: input.selection.thinkingOptionId.trim() }
        : {}),
    };

    const mode = resolveQuickActionMode(actionFile.definition);
    const isDefaultDiag =
      mode === "fallback" &&
      (!actionFile.definition.prompt || actionFile.definition.prompt.trim().length === 0);

    await resolveQuickActionAgentConfig({
      selection: normalizedSelection,
      isDefaultDiagnosis: isDefaultDiag,
      providerSnapshotManager: this.providerSnapshotManager,
    });

    // Re-check archiving/stopping/shutdown right before creating persisted record.
    this.assertWorkspaceNotBlocked(input.workspaceId);

    const gitSnapshot = this.workspaceGitService.peekSnapshot(workspace.cwd);
    const branch = gitSnapshot?.git.currentBranch ?? workspace.branch ?? null;
    const rawStepCommands = normalizeQuickActionSteps(actionFile.definition).map(
      (step) => step.command,
    );
    const redactedDefinition = redactQuickActionDefinition(actionFile.definition);
    const normalizedSteps = normalizeQuickActionSteps(redactedDefinition);
    const steps: RunStep[] = normalizedSteps.map((step) => ({
      name: step.name,
      command: step.command,
      state: "pending",
      exitCode: null,
    }));

    const runId = randomUUID();
    const startedAt = new Date().toISOString();
    const initialRun: ActionRun = {
      runId,
      workspaceId: workspace.workspaceId,
      projectId: project.projectId,
      actionId: actionFile.id,
      name: redactedDefinition.name,
      mode,
      version: 1,
      state: mode === "agent" ? "ai_running" : "running",
      startedAt,
      ...(mode === "fallback" && steps.length > 0 ? { currentStep: 1 } : {}),
      totalSteps: steps.length,
      revision: actionFile.revision,
      definition: redactedDefinition,
      cwd: workspace.cwd,
      branch,
      selection: normalizedSelection,
      steps,
      changedFiles: [],
      truncated: false,
    };

    const { promise: finishedPromise, resolve: finishedResolve } = Promise.withResolvers<void>();

    const ctx: ActiveRunContext = {
      key,
      run: initialRun,
      rawStepCommands,
      abortController: new AbortController(),
      canceled: false,
      writeFailed: false,
      writeFailureMessage: null,
      stopError: null,
      finalized: false,
      pendingPermissions: new Set(),
      seenToolCallRevisions: new Map(),
      lastIntent: null,
      lastTodo: null,
      stateWriteQueue: Promise.resolve(),
      finishedResolve,
      finishedPromise,
    };

    try {
      await this.store.createActiveRun(initialRun, {
        onWriteError: (error) => {
          this.handleMidRunWriteError(ctx, error);
        },
        onBatchPersisted: (summary) => {
          if (!ctx.finalized && summary.version > ctx.run.version) {
            ctx.run.version = summary.version;
            if (summary.activity !== undefined) {
              ctx.run.activity = summary.activity;
            }
            if (this.store.getActiveRun(ctx.run.runId)?.truncated) {
              ctx.run.truncated = true;
            }
          }
          this.emitSummary(summary);
        },
      });
    } catch (error) {
      throw new QuickActionError(
        "action_failed",
        error instanceof Error
          ? `Failed to initialize run storage: ${error.message}`
          : "Failed to initialize run storage.",
      );
    }

    // Re-check after async createActiveRun: if workspace archiving, stopWorkspace, or daemon
    // shutdown began while run storage was being initialized, discard the record and never execute.
    if (this.isWorkspaceBlocked(input.workspaceId)) {
      await this.store.discardActiveRun(runId);
      this.assertWorkspaceNotBlocked(input.workspaceId);
    }

    this.activeById.set(runId, ctx);
    this.activeIdByKey.set(key, runId);

    const initialSummary = toRunSummary(ctx.run);
    this.emitSummary(initialSummary);

    void this.executeRun(ctx);

    return initialSummary;
  }

  async stop(workspaceId: string, runId: string): Promise<RunSummary> {
    if (!isValidQuickActionRunId(runId)) {
      throw new QuickActionError("run_not_found", "Quick action run not found.");
    }

    const ctx = this.activeById.get(runId);
    if (!ctx) {
      const detail = await this.store.inspect(workspaceId, runId);
      return toRunSummary(detail.run);
    }
    if (ctx.run.workspaceId !== workspaceId) {
      throw new QuickActionError("run_not_found", "Quick action run not found in this workspace.");
    }
    if (ctx.finalized || isTerminalRunState(ctx.run.state)) {
      return toRunSummary(ctx.run);
    }

    if (!ctx.canceled) {
      ctx.canceled = true;
      ctx.run.state = "stopping";
      await this.persistAndEmit(ctx);
      ctx.abortController.abort();
    }

    await ctx.finishedPromise;

    if (ctx.stopError) {
      throw new QuickActionError("action_failed", ctx.stopError.message);
    }

    return toRunSummary(ctx.run);
  }

  async stopWorkspace(workspaceId: string): Promise<void> {
    this.stoppingWorkspaces.set(workspaceId, (this.stoppingWorkspaces.get(workspaceId) ?? 0) + 1);
    try {
      let firstError: Error | null = null;
      while (true) {
        const matching = [...this.activeById.values()].filter(
          (ctx) => ctx.run.workspaceId === workspaceId && !ctx.finalized,
        );
        const inFlight = [...(this.inFlightAdmissionsByWorkspace.get(workspaceId) ?? [])];
        if (matching.length === 0 && inFlight.length === 0) {
          break;
        }

        if (matching.length > 0) {
          const results = await Promise.allSettled(
            matching.map((ctx) => this.stop(workspaceId, ctx.run.runId)),
          );
          const failed = results.find((res) => res.status === "rejected");
          if (failed && failed.status === "rejected" && !firstError) {
            firstError =
              failed.reason instanceof Error
                ? failed.reason
                : new Error("Failed to stop active quick action before workspace archive.");
          }
        }

        if (inFlight.length > 0) {
          await Promise.allSettled(inFlight);
        }
      }

      if (firstError) {
        throw firstError;
      }
    } finally {
      const nextCount = (this.stoppingWorkspaces.get(workspaceId) ?? 1) - 1;
      if (nextCount <= 0) {
        this.stoppingWorkspaces.delete(workspaceId);
      } else {
        this.stoppingWorkspaces.set(workspaceId, nextCount);
      }
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    while (true) {
      const active = [...this.activeById.values()].filter((ctx) => !ctx.finalized);
      const inFlight: Promise<unknown>[] = [];
      for (const set of this.inFlightAdmissionsByWorkspace.values()) {
        for (const pending of set) {
          inFlight.push(pending);
        }
      }
      if (active.length === 0 && inFlight.length === 0) {
        break;
      }

      if (active.length > 0) {
        await Promise.allSettled(
          active.map((ctx) => this.stop(ctx.run.workspaceId, ctx.run.runId)),
        );
      }
      if (inFlight.length > 0) {
        await Promise.allSettled(inFlight);
      }
    }
    await this.store.flushAll();
  }

  private handleMidRunWriteError(ctx: ActiveRunContext, error: Error): void {
    if (ctx.writeFailed || ctx.finalized) return;
    ctx.writeFailed = true;
    ctx.writeFailureMessage = error.message;
    ctx.run.unsaved = true;
    ctx.run.error = `Run storage failed (${error.message}); execution stopped and latest state was not saved.`;
    ctx.abortController.abort();
  }

  private async executeRun(ctx: ActiveRunContext): Promise<void> {
    try {
      if (ctx.run.mode === "agent") {
        await this.executeAgentOnlyRun(ctx);
      } else {
        await this.executeFallbackRun(ctx);
      }
    } catch (error) {
      this.logger.error({ err: error, runId: ctx.run.runId }, "Unhandled quick action execution error");
      ctx.run.error =
        ctx.run.error ??
        (error instanceof Error ? error.message : "Quick action failed unexpectedly.");
      await this.finalizeRun(ctx, ctx.canceled ? "canceled" : "failed");
    }
  }

  private async executeAgentOnlyRun(ctx: ActiveRunContext): Promise<void> {
    if (ctx.canceled) {
      await this.finalizeRun(ctx, "canceled");
      return;
    }
    if (ctx.writeFailed) {
      await this.finalizeRun(ctx, "failed");
      return;
    }

    ctx.run.activity = "Starting AI...";
    await this.persistAndEmit(ctx);

    const result = await this.runAiStage(ctx, {});

    if (ctx.writeFailed) {
      await this.finalizeRun(ctx, "failed");
      return;
    }

    if (ctx.canceled) {
      if (result.outcome === "failed" && result.error) {
        ctx.stopError = new Error(result.error);
        ctx.run.error = result.error;
        ctx.run.aiOutcome = "failed";
        await this.finalizeRun(ctx, "failed");
        return;
      }
      ctx.run.aiOutcome = "canceled";
      if (result.finalText) ctx.run.finalText = result.finalText;
      await this.finalizeRun(ctx, "canceled");
      return;
    }

    ctx.run.aiOutcome = result.outcome;
    if (result.finalText) ctx.run.finalText = result.finalText;
    if (result.error) ctx.run.error = result.error;

    if (result.outcome === "completed") {
      await this.finalizeRun(ctx, "succeeded");
    } else if (result.outcome === "canceled") {
      await this.finalizeRun(ctx, "canceled");
    } else {
      await this.finalizeRun(ctx, "failed");
    }
  }

  private async executeFallbackRun(ctx: ActiveRunContext): Promise<void> {
    const commandEnv = createStringCommandShellEnv(createExternalProcessEnv(process.env));
    const totalSteps = ctx.run.steps.length;

    for (let i = 0; i < totalSteps; i += 1) {
      if (ctx.canceled) {
        await this.finalizeRun(ctx, "canceled");
        return;
      }
      if (ctx.writeFailed) {
        await this.finalizeRun(ctx, "failed");
        return;
      }

      const stepNumber = i + 1;
      const step = ctx.run.steps[i]!;
      step.state = "running";
      step.startedAt = new Date().toISOString();
      ctx.run.currentStep = stepNumber;
      ctx.run.activity = step.name;
      await this.persistAndEmit(ctx);

      if (ctx.canceled) {
        step.state = "canceled";
        step.endedAt = new Date().toISOString();
        await this.finalizeRun(ctx, "canceled");
        return;
      }
      if (ctx.writeFailed) {
        step.state = "failed";
        step.endedAt = new Date().toISOString();
        await this.finalizeRun(ctx, "failed");
        return;
      }

      const stdoutRedactor = new StreamingQuickActionRedactor();
      const stderrRedactor = new StreamingQuickActionRedactor();

      const commandResult = await runStreamedCommand({
        command: ctx.rawStepCommands[i] ?? step.command,
        cwd: ctx.run.cwd,
        env: commandEnv,
        index: stepNumber,
        total: totalSteps,
        signal: ctx.abortController.signal,
        captureOutput: false,
        onEvent: (event) => {
          if (event.type !== "output" || ctx.writeFailed) return;
          const redactor = event.stream === "stdout" ? stdoutRedactor : stderrRedactor;
          const sanitized = redactor.push(event.chunk);
          if (sanitized) {
            this.store.appendLog(ctx.run.runId, stepNumber, event.stream, sanitized);
          }
        },
      });

      const remainingStdout = stdoutRedactor.flush();
      if (remainingStdout && !ctx.writeFailed) {
        this.store.appendLog(ctx.run.runId, stepNumber, "stdout", remainingStdout);
      }
      const remainingStderr = stderrRedactor.flush();
      if (remainingStderr && !ctx.writeFailed) {
        this.store.appendLog(ctx.run.runId, stepNumber, "stderr", remainingStderr);
      }

      step.endedAt = new Date().toISOString();
      step.exitCode = commandResult.exitCode;

      if (ctx.writeFailed) {
        step.state = "failed";
        await this.finalizeRun(ctx, "failed");
        return;
      }

      if (ctx.canceled) {
        step.state = "canceled";
        await this.finalizeRun(ctx, "canceled");
        return;
      }

      if (commandResult.exitCode === 0) {
        step.state = "succeeded";
        await this.persistAndEmit(ctx);
        continue;
      }

      // Non-zero or abnormal exit: fail this step and skip all remaining steps.
      step.state = "failed";
      for (let j = i + 1; j < totalSteps; j += 1) {
        ctx.run.steps[j]!.state = "skipped";
      }

      if (commandResult.exitCode === null) {
        ctx.run.error = `Step "${step.name}" terminated without an exit code (spawn error or signal).`;
        await this.finalizeRun(ctx, "failed");
        return;
      }

      await this.persistAndEmit(ctx);

      if (ctx.canceled) {
        await this.finalizeRun(ctx, "canceled");
        return;
      }
      if (ctx.writeFailed) {
        await this.finalizeRun(ctx, "failed");
        return;
      }

      const logTail = await this.store.getStepLogTail(
        ctx.run.workspaceId,
        ctx.run.runId,
        stepNumber,
      );

      if (ctx.canceled) {
        await this.finalizeRun(ctx, "canceled");
        return;
      }
      if (ctx.writeFailed) {
        await this.finalizeRun(ctx, "failed");
        return;
      }

      ctx.run.state = "ai_running";
      ctx.run.activity = isDefaultFallbackDiagnosis(ctx.run)
        ? "Starting AI diagnosis..."
        : "Starting AI fallback...";
      await this.persistAndEmit(ctx);

      if (ctx.canceled) {
        await this.finalizeRun(ctx, "canceled");
        return;
      }
      if (ctx.writeFailed) {
        await this.finalizeRun(ctx, "failed");
        return;
      }

      const aiResult = await this.runAiStage(ctx, {
        failedStep: step,
        failedStepNumber: stepNumber,
        logTail,
      });

      if (ctx.writeFailed) {
        await this.finalizeRun(ctx, "failed");
        return;
      }

      if (ctx.canceled) {
        if (aiResult.outcome === "failed" && aiResult.error) {
          ctx.stopError = new Error(aiResult.error);
          ctx.run.aiOutcome = "failed";
          ctx.run.error = aiResult.error;
          await this.finalizeRun(ctx, "failed");
          return;
        }
        ctx.run.aiOutcome = "canceled";
        if (aiResult.finalText) ctx.run.finalText = aiResult.finalText;
        await this.finalizeRun(ctx, "canceled");
        return;
      }

      ctx.run.aiOutcome = aiResult.outcome;
      if (aiResult.finalText) ctx.run.finalText = aiResult.finalText;
      if (aiResult.outcome === "failed" && aiResult.error) {
        ctx.run.error = aiResult.error;
      }

      // Script failed with non-zero exit code; AI completion never turns script failure into success.
      await this.finalizeRun(ctx, "failed");
      return;
    }

    if (ctx.canceled) {
      await this.finalizeRun(ctx, "canceled");
      return;
    }
    if (ctx.writeFailed) {
      await this.finalizeRun(ctx, "failed");
      return;
    }
    await this.finalizeRun(ctx, "succeeded");
  }

  private async runAiStage(
    ctx: ActiveRunContext,
    stage: { failedStep?: RunStep; failedStepNumber?: number; logTail?: string },
  ) {
    return this.executeAgent({
      run: structuredClone(ctx.run),
      ...(stage.failedStep ? { failedStep: structuredClone(stage.failedStep) } : {}),
      ...(stage.failedStepNumber !== undefined ? { failedStepNumber: stage.failedStepNumber } : {}),
      ...(stage.logTail !== undefined ? { logTail: stage.logTail } : {}),
      signal: ctx.abortController.signal,
      deps: this.agentDeps,
      providerSnapshotManager: this.providerSnapshotManager,
      logger: this.logger,
      onAgent: (agentId) => {
        if (ctx.finalized) return;
        ctx.run.agentId = agentId;
        void this.queueStatePersist(ctx);
      },
      onEvent: (event) => {
        this.handleAgentEvent(ctx, event);
      },
    });
  }

  private handleAgentEvent(ctx: ActiveRunContext, event: AgentManagerEvent): void {
    if (ctx.finalized || ctx.writeFailed || event.type !== "agent_stream") {
      return;
    }
    const stream = event.event;

    if (stream.type === "turn_started") {
      if (stream.turnId && !ctx.run.turnId) {
        ctx.run.turnId = stream.turnId;
        void this.queueStatePersist(ctx);
      }
      return;
    }

    if (stream.type === "working_intent") {
      const text = redactQuickActionText(stream.intent.trim()).slice(0, 200);
      if (!text || text === ctx.lastIntent) return;
      ctx.lastIntent = text;
      ctx.run.activity = text;
      this.store.appendActivity(ctx.run.runId, { text });
      return;
    }

    if (stream.type === "permission_requested") {
      ctx.pendingPermissions.add(stream.request.id);
      if (!ctx.canceled && ctx.run.state !== "stopping") {
        ctx.run.state = "waiting_permission";
        ctx.run.activity = `Waiting for permission: ${redactQuickActionText(stream.request.title || stream.request.kind).slice(0, 120)}`;
        void this.queueStatePersist(ctx);
      }
      return;
    }

    if (stream.type === "permission_resolved") {
      ctx.pendingPermissions.delete(stream.requestId);
      if (
        ctx.pendingPermissions.size === 0 &&
        !ctx.canceled &&
        ctx.run.state === "waiting_permission"
      ) {
        ctx.run.state = "ai_running";
        void this.queueStatePersist(ctx);
      }
      return;
    }

    if (stream.type === "timeline") {
      if (stream.item.type === "todo") {
        const todoLabel = extractCurrentTodoLabel(stream);
        if (!todoLabel || todoLabel === ctx.lastTodo) return;
        ctx.lastTodo = todoLabel;
        ctx.run.activity = todoLabel;
        this.store.appendActivity(ctx.run.runId, { text: todoLabel });
        return;
      }

      if (stream.item.type === "tool_call") {
        const revKey = `${stream.item.revision ?? "none"}:${stream.item.status}`;
        if (ctx.seenToolCallRevisions.get(stream.item.callId) === revKey) {
          return;
        }
        ctx.seenToolCallRevisions.set(stream.item.callId, revKey);

        const mapped = mapToolCallTimelineToActivity(stream.item);
        ctx.run.activity = mapped.text;
        this.store.appendActivity(ctx.run.runId, {
          text: mapped.text,
          callId: mapped.callId,
          status: mapped.status,
          filePath: mapped.filePath,
        });

        if (mapped.changedFile && !ctx.run.changedFiles.includes(mapped.changedFile)) {
          ctx.run.changedFiles.push(mapped.changedFile);
          void this.queueStatePersist(ctx);
        }
      }
    }
  }

  private queueStatePersist(ctx: ActiveRunContext): Promise<void> {
    const next = ctx.stateWriteQueue.then(async () => {
      if (ctx.finalized) return;
      await this.persistAndEmit(ctx);
    });
    ctx.stateWriteQueue = next.catch(() => undefined);
    return next;
  }

  private async persistAndEmit(ctx: ActiveRunContext): Promise<void> {
    const persisted = await this.store.persistRunState(ctx.run);
    ctx.run.version = persisted.version;
    ctx.run.truncated = persisted.truncated;
    if (persisted.unsaved) ctx.run.unsaved = true;
    this.emitSummary(toRunSummary(ctx.run));
  }

  private async finalizeRun(ctx: ActiveRunContext, terminalState: RunState): Promise<void> {
    if (ctx.finalized) return;
    ctx.finalized = true;

    await ctx.stateWriteQueue.catch(() => undefined);

    const now = new Date().toISOString();
    ctx.run.state = terminalState;
    ctx.run.endedAt = ctx.run.endedAt ?? now;
    ctx.run.activity = undefined;

    for (const step of ctx.run.steps) {
      if (step.state === "pending") {
        step.state = "skipped";
      } else if (step.state === "running") {
        step.state = terminalState === "canceled" ? "canceled" : "failed";
        step.endedAt = step.endedAt ?? now;
      }
    }

    if (ctx.writeFailed) {
      ctx.run.unsaved = true;
    }
    if (ctx.run.finalText) {
      ctx.run.finalText = redactQuickActionText(ctx.run.finalText);
    }
    if (ctx.run.error) {
      ctx.run.error = redactQuickActionText(ctx.run.error);
    }

    const finalRun = await this.store.finalizeActiveRun(ctx.run);
    ctx.run = finalRun;

    if (this.activeIdByKey.get(ctx.key) === ctx.run.runId) {
      this.activeIdByKey.delete(ctx.key);
    }
    this.activeById.delete(ctx.run.runId);

    this.emitSummary(toRunSummary(ctx.run));
    ctx.finishedResolve();
  }

  private emitSummary(summary: RunSummary): void {
    for (const listener of this.listeners) {
      try {
        listener(summary);
      } catch (error) {
        this.logger.warn({ err: error }, "Quick action summary listener failed");
      }
    }
  }

  private async serializeAdmission<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.admissionTails.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.admissionTails.set(key, tail);
    try {
      return await next;
    } finally {
      if (this.admissionTails.get(key) === tail) {
        this.admissionTails.delete(key);
      }
    }
  }
}
