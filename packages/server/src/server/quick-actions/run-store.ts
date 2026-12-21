import { promises as fs } from "node:fs";
import path from "node:path";
import type pino from "pino";
import {
  ActionEventSchema,
  ActionRunSchema,
  QUICK_ACTION_FAILURE_LOG_TAIL_MAX_BYTES,
  isTerminalRunState,
  toRunSummary,
  type ActionEvent,
  type ActionRun,
  type RunDetail,
  type RunPage,
  type RunSummary,
} from "@omp-desktop/protocol/quick-actions";
import { writeFileAtomic } from "../atomic-file.js";
import { QuickActionError } from "./definitions.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RUN_FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const RUNS_PAGE_SIZE = 30;
const MAX_RUN_EVENTS_BYTES = 1024 * 1024; // 1 MiB
const MAX_EVENT_TEXT_BYTES = 16 * 1024; // 16 KiB
const COALESCE_INTERVAL_MS = 100;
const COALESCE_FLUSH_BYTES = 16 * 1024;
const INSPECT_MAX_BYTES = 64 * 1024;

export function encodeQuickActionWorkspaceDir(workspaceId: string): string {
  return Buffer.from(workspaceId, "utf8").toString("base64url");
}

export function isValidQuickActionRunId(runId: string): boolean {
  return typeof runId === "string" && UUID_PATTERN.test(runId);
}

function getErrnoCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    return typeof error.code === "string" ? error.code : undefined;
  }
  return undefined;
}

function splitUtf8Chunks(text: string, maxBytes: number): string[] {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return [text];
  }
  const chunks: string[] = [];
  let start = 0;
  let bytes = 0;
  for (let i = 0; i < text.length; ) {
    const codePoint = text.codePointAt(i)!;
    const charLen = codePoint > 0xffff ? 2 : 1;
    const charBytes = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    if (bytes + charBytes > maxBytes && i > start) {
      chunks.push(text.slice(start, i));
      start = i;
      bytes = 0;
    }
    bytes += charBytes;
    i += charLen;
  }
  if (start < text.length) {
    chunks.push(text.slice(start));
  }
  return chunks;
}

function sliceUtf8Tail(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const totalBytes = Buffer.byteLength(text, "utf8");
  if (totalBytes <= maxBytes) {
    return { text, truncated: false };
  }
  const buf = Buffer.from(text, "utf8");
  let offset = buf.length - maxBytes;
  // Advance past UTF-8 continuation bytes (10xxxxxx) so we never split a multi-byte character.
  while (offset < buf.length && (buf[offset]! & 0xc0) === 0x80) {
    offset += 1;
  }
  return {
    text: buf.subarray(offset).toString("utf8"),
    truncated: true,
  };
}

function compareSummariesDesc(left: RunSummary, right: RunSummary): number {
  if (left.startedAt !== right.startedAt) {
    return right.startedAt.localeCompare(left.startedAt);
  }
  return right.runId.localeCompare(left.runId);
}

interface WorkspaceIndex {
  summaries: Map<string, RunSummary>;
  errors: string[];
}

interface BufferedLogChunk {
  step: number;
  stream: "stdout" | "stderr";
  text: string;
  at: string;
}

interface ActiveRunPersistenceState {
  run: ActionRun;
  runDir: string;
  runJsonPath: string;
  eventsJsonlPath: string;
  nextSeq: number;
  retainedEvents: Array<{ event: ActionEvent; line: string; byteLength: number }>;
  totalEventBytes: number;
  pendingLog: BufferedLogChunk | null;
  pendingLogBytes: number;
  coalesceTimer: ReturnType<typeof setTimeout> | null;
  pendingAppendLines: string[];
  pendingAppendBytes: number;
  needsEventsRewrite: boolean;
  needsRunJsonRewrite: boolean;
  lastBroadcastVersion: number;
  drainPromise: Promise<void> | null;
  writeError: Error | null;
  onWriteError?: (error: Error) => void;
  onBatchPersisted?: (summary: RunSummary) => void;
}

export class QuickActionRunStore {
  private readonly rootDir: string;
  private readonly logger: pino.Logger;
  private readonly workspaceIndices = new Map<string, WorkspaceIndex>();
  private readonly workspaceLoadPromises = new Map<string, Promise<WorkspaceIndex>>();
  private readonly activeStates = new Map<string, ActiveRunPersistenceState>();

  constructor(options: { paseoHome: string; logger: pino.Logger }) {
    this.rootDir = path.join(options.paseoHome, "quick-actions");
    this.logger = options.logger.child({ component: "quick-action-run-store" });
  }

  private getWorkspaceDir(workspaceId: string): string {
    return path.join(this.rootDir, encodeQuickActionWorkspaceDir(workspaceId));
  }

  private getRunDir(workspaceId: string, runId: string): string {
    if (!isValidQuickActionRunId(runId)) {
      throw new QuickActionError("run_not_found", "Invalid quick action run ID.");
    }
    return path.join(this.getWorkspaceDir(workspaceId), runId);
  }

  async createActiveRun(
    run: ActionRun,
    callbacks: {
      onWriteError?: (error: Error) => void;
      onBatchPersisted?: (summary: RunSummary) => void;
    } = {},
  ): Promise<void> {
    if (!isValidQuickActionRunId(run.runId)) {
      throw new QuickActionError("action_failed", "Generated run ID is not a valid UUID.");
    }
    const runDir = this.getRunDir(run.workspaceId, run.runId);
    const runJsonPath = path.join(runDir, "run.json");
    const eventsJsonlPath = path.join(runDir, "events.jsonl");

    await fs.mkdir(runDir, { recursive: true, mode: DIR_MODE });
    await writeFileAtomic(runJsonPath, `${JSON.stringify(run, null, 2)}\n`, RUN_FILE_MODE);
    await writeFileAtomic(eventsJsonlPath, "", RUN_FILE_MODE);

    const state: ActiveRunPersistenceState = {
      run: structuredClone(run),
      runDir,
      runJsonPath,
      eventsJsonlPath,
      nextSeq: 1,
      retainedEvents: [],
      totalEventBytes: 0,
      pendingLog: null,
      pendingLogBytes: 0,
      coalesceTimer: null,
      pendingAppendLines: [],
      pendingAppendBytes: 0,
      needsEventsRewrite: false,
      needsRunJsonRewrite: false,
      lastBroadcastVersion: run.version,
      drainPromise: null,
      writeError: null,
      onWriteError: callbacks.onWriteError,
      onBatchPersisted: callbacks.onBatchPersisted,
    };
    this.activeStates.set(run.runId, state);

    const index = this.workspaceIndices.get(run.workspaceId);
    if (index) {
      index.summaries.set(run.runId, toRunSummary(state.run));
    }
  }

  async discardActiveRun(runId: string): Promise<void> {
    const state = this.activeStates.get(runId);
    if (!state) return;
    if (state.coalesceTimer) {
      clearTimeout(state.coalesceTimer);
      state.coalesceTimer = null;
    }
    state.pendingLog = null;
    state.pendingLogBytes = 0;
    state.pendingAppendLines = [];
    state.pendingAppendBytes = 0;
    state.needsEventsRewrite = false;
    state.needsRunJsonRewrite = false;
    this.activeStates.delete(runId);
    this.workspaceIndices.get(state.run.workspaceId)?.summaries.delete(runId);
    if (state.drainPromise) {
      await state.drainPromise.catch(() => undefined);
    }
    await fs.rm(state.runDir, { recursive: true, force: true }).catch(() => undefined);
  }

  getActiveRun(runId: string): ActionRun | null {
    const state = this.activeStates.get(runId);
    return state ? structuredClone(state.run) : null;
  }

  hasWriteError(runId: string): Error | null {
    return this.activeStates.get(runId)?.writeError ?? null;
  }

  appendLog(runId: string, step: number, stream: "stdout" | "stderr", text: string): void {
    const state = this.activeStates.get(runId);
    if (!state || !text || state.writeError) return;

    const now = new Date().toISOString();
    if (
      state.pendingLog &&
      state.pendingLog.step === step &&
      state.pendingLog.stream === stream &&
      state.pendingLogBytes + Buffer.byteLength(text, "utf8") <= COALESCE_FLUSH_BYTES
    ) {
      state.pendingLog.text += text;
      state.pendingLogBytes += Buffer.byteLength(text, "utf8");
    } else {
      if (state.pendingLog) {
        this.flushPendingLogToQueue(state);
      }
      state.pendingLog = { step, stream, text, at: now };
      state.pendingLogBytes = Buffer.byteLength(text, "utf8");
    }

    if (state.pendingLogBytes >= COALESCE_FLUSH_BYTES) {
      this.flushPendingLogToQueue(state);
    } else if (!state.coalesceTimer) {
      state.coalesceTimer = setTimeout(() => {
        state.coalesceTimer = null;
        this.flushPendingLogToQueue(state);
      }, COALESCE_INTERVAL_MS);
    }
  }

  appendActivity(
    runId: string,
    activity: { text: string; callId?: string; status?: string; filePath?: string },
  ): void {
    const state = this.activeStates.get(runId);
    if (!state || state.writeError) return;

    if (state.pendingLog) {
      this.flushPendingLogToQueue(state);
    }

    const chunks = splitUtf8Chunks(activity.text, MAX_EVENT_TEXT_BYTES);
    const now = new Date().toISOString();
    const events: ActionEvent[] = chunks.map((chunk, idx) => ({
      seq: state.nextSeq++,
      at: now,
      kind: "activity",
      text: chunk,
      ...(idx === 0 && activity.callId !== undefined ? { callId: activity.callId } : {}),
      ...(idx === 0 && activity.status !== undefined ? { status: activity.status } : {}),
      ...(idx === 0 && activity.filePath !== undefined ? { filePath: activity.filePath } : {}),
    }));

    // Keep live run summary/detail activity in sync without rewriting run.json on every activity event.
    state.run.activity = activity.text;
    this.enqueueEventsWrite(state, events);
  }

  async persistRunState(run: ActionRun): Promise<ActionRun> {
    const state = this.activeStates.get(run.runId);
    if (!state) return run;

    // Flush any coalesced log events immediately before recording a state transition.
    this.flushPendingLogToQueue(state);
    const nextVersion = Math.max(state.run.version, run.version) + 1;
    state.run = {
      ...structuredClone(run),
      version: nextVersion,
      truncated: state.run.truncated || run.truncated,
    };
    state.lastBroadcastVersion = Math.max(state.lastBroadcastVersion, nextVersion);
    this.updateIndexSummary(state.run);

    if (state.writeError) {
      state.run.unsaved = true;
      return structuredClone(state.run);
    }

    state.needsRunJsonRewrite = true;
    this.scheduleDrain(state);
    await this.waitForDrain(state);
    return structuredClone(state.run);
  }

  async flushRun(runId: string): Promise<void> {
    const state = this.activeStates.get(runId);
    if (!state) return;
    this.flushPendingLogToQueue(state);
    await this.waitForDrain(state);
  }

  async finalizeActiveRun(run: ActionRun): Promise<ActionRun> {
    const state = this.activeStates.get(run.runId);
    if (!state) return run;

    this.flushPendingLogToQueue(state);
    const nextVersion = Math.max(state.run.version, run.version) + 1;
    const finalRun: ActionRun = {
      ...structuredClone(run),
      version: nextVersion,
      truncated: state.run.truncated || run.truncated,
      ...(state.writeError ? { unsaved: true } : {}),
    };
    state.run = finalRun;
    state.lastBroadcastVersion = Math.max(state.lastBroadcastVersion, nextVersion);
    this.updateIndexSummary(finalRun);

    if (!state.writeError) {
      state.needsRunJsonRewrite = true;
      this.scheduleDrain(state);
      await this.waitForDrain(state);
    }

    if (state.coalesceTimer) {
      clearTimeout(state.coalesceTimer);
      state.coalesceTimer = null;
    }

    // Keep state in memory if unsaved so the user can inspect the failure & unsaved notice;
    // otherwise release active persistence state since disk is now authoritative.
    if (!state.writeError) {
      this.activeStates.delete(run.runId);
    } else {
      state.run.unsaved = true;
      finalRun.unsaved = true;
    }

    return structuredClone(state.run);
  }

  async getStepLogTail(
    workspaceId: string,
    runId: string,
    stepNumber: number,
    maxBytes = QUICK_ACTION_FAILURE_LOG_TAIL_MAX_BYTES,
  ): Promise<string> {
    await this.flushRun(runId);
    const state = this.activeStates.get(runId);
    let events: ActionEvent[];
    if (state && state.run.workspaceId === workspaceId) {
      events = state.retainedEvents.map((entry) => entry.event);
    } else {
      const loaded = await this.readEventsFromDisk(workspaceId, runId);
      events = loaded.events;
    }

    const parts: string[] = [];
    for (const event of events) {
      if (event.kind !== "log" || event.step !== stepNumber) continue;
      parts.push(`[${event.stream}] ${event.text}`);
    }
    const combined = parts.join("");
    if (!combined) return "";

    const { text, truncated } = sliceUtf8Tail(combined, maxBytes);
    if (truncated) {
      return `[truncated: showing last ${Math.round(maxBytes / 1024)} KiB of step ${stepNumber} output]\n${text}`;
    }
    return text;
  }

  async list(workspaceId: string, before?: string): Promise<RunPage> {
    const index = await this.ensureWorkspaceIndex(workspaceId);

    const active: RunSummary[] = [];
    const ended: RunSummary[] = [];

    for (const summary of index.summaries.values()) {
      const activeState = this.activeStates.get(summary.runId);
      const effective = activeState ? toRunSummary(activeState.run) : summary;
      if (!isTerminalRunState(effective.state)) {
        active.push(effective);
      } else {
        ended.push(effective);
      }
    }

    active.sort(compareSummariesDesc);
    ended.sort(compareSummariesDesc);

    let startIndex = 0;
    if (before !== undefined) {
      const cursorIndex = ended.findIndex((item) => item.runId === before);
      if (cursorIndex === -1) {
        return {
          runs: [],
          nextBefore: null,
          errors: [...index.errors],
        };
      }
      startIndex = cursorIndex + 1;
    }

    const pageEnded = ended.slice(startIndex, startIndex + RUNS_PAGE_SIZE);
    const hasMore = startIndex + RUNS_PAGE_SIZE < ended.length;
    const nextBefore = hasMore && pageEnded.length > 0 ? pageEnded[pageEnded.length - 1]!.runId : null;

    return {
      runs: before !== undefined ? pageEnded : [...active, ...pageEnded],
      nextBefore,
      errors: [...index.errors],
    };
  }

  async inspect(workspaceId: string, runId: string, afterSeq?: number): Promise<RunDetail> {
    if (!isValidQuickActionRunId(runId)) {
      throw new QuickActionError("run_not_found", "Quick action run not found.");
    }
    await this.ensureWorkspaceIndex(workspaceId);

    const activeState = this.activeStates.get(runId);
    if (activeState) {
      if (activeState.run.workspaceId !== workspaceId) {
        throw new QuickActionError("run_not_found", "Quick action run not found in this workspace.");
      }
      this.flushPendingLogToQueue(activeState);
      await this.waitForDrain(activeState);
      const run = structuredClone(activeState.run);
      const retained = activeState.retainedEvents.map((entry) => entry.event);
      return buildRunDetail(run, retained, afterSeq);
    }

    const runDir = this.getRunDir(workspaceId, runId);
    const runJsonPath = path.join(runDir, "run.json");
    let rawRun: string;
    try {
      rawRun = await fs.readFile(runJsonPath, "utf8");
    } catch (error) {
      if (getErrnoCode(error) === "ENOENT") {
        throw new QuickActionError("run_not_found", "Quick action run not found.");
      }
      throw new QuickActionError("action_failed", "Failed to read quick action run record.");
    }

    let parsedRun: ActionRun;
    try {
      parsedRun = ActionRunSchema.parse(JSON.parse(rawRun));
    } catch {
      throw new QuickActionError("action_invalid", "Quick action run record is corrupted.");
    }

    if (parsedRun.workspaceId !== workspaceId) {
      throw new QuickActionError("run_not_found", "Quick action run not found in this workspace.");
    }

    const { events } = await this.readEventsFromDisk(workspaceId, runId);
    return buildRunDetail(parsedRun, events, afterSeq);
  }

  async flushAll(): Promise<void> {
    const flushes: Promise<void>[] = [];
    for (const state of this.activeStates.values()) {
      this.flushPendingLogToQueue(state);
      flushes.push(this.waitForDrain(state));
    }
    await Promise.all(flushes);
  }

  private flushPendingLogToQueue(state: ActiveRunPersistenceState): void {
    if (state.coalesceTimer) {
      clearTimeout(state.coalesceTimer);
      state.coalesceTimer = null;
    }
    if (!state.pendingLog) return;

    const batch = state.pendingLog;
    state.pendingLog = null;
    state.pendingLogBytes = 0;

    if (state.writeError) return;

    const chunks = splitUtf8Chunks(batch.text, MAX_EVENT_TEXT_BYTES);
    const events: ActionEvent[] = chunks.map((chunk) => ({
      seq: state.nextSeq++,
      at: batch.at,
      kind: "log",
      step: batch.step,
      stream: batch.stream,
      text: chunk,
    }));

    this.enqueueEventsWrite(state, events);
  }

  private enqueueEventsWrite(state: ActiveRunPersistenceState, events: ActionEvent[]): void {
    if (events.length === 0 || state.writeError) return;

    const newLines: string[] = [];
    let newBytes = 0;
    for (const event of events) {
      const line = `${JSON.stringify(event)}\n`;
      const byteLength = Buffer.byteLength(line, "utf8");
      state.retainedEvents.push({ event, line, byteLength });
      state.totalEventBytes += byteLength;
      newLines.push(line);
      newBytes += byteLength;
    }

    let evicted = false;
    while (state.totalEventBytes > MAX_RUN_EVENTS_BYTES && state.retainedEvents.length > 1) {
      const removed = state.retainedEvents.shift()!;
      state.totalEventBytes -= removed.byteLength;
      evicted = true;
    }

    if (evicted) {
      // Coalesce compaction into a single rewrite pass instead of queuing 1 MiB snapshots per batch.
      state.needsEventsRewrite = true;
      state.pendingAppendLines = [];
      state.pendingAppendBytes = 0;
      if (!state.run.truncated) {
        state.run.truncated = true;
        state.needsRunJsonRewrite = true;
      }
    } else if (!state.needsEventsRewrite) {
      for (const line of newLines) {
        state.pendingAppendLines.push(line);
      }
      state.pendingAppendBytes += newBytes;
      if (state.pendingAppendBytes > MAX_RUN_EVENTS_BYTES) {
        state.needsEventsRewrite = true;
        state.pendingAppendLines = [];
        state.pendingAppendBytes = 0;
      }
    }

    state.run.version += 1;
    this.updateIndexSummary(state.run);
    this.scheduleDrain(state);
  }

  private scheduleDrain(state: ActiveRunPersistenceState): void {
    if (state.writeError || state.drainPromise) return;
    state.drainPromise = this.runDrainLoop(state).finally(() => {
      state.drainPromise = null;
    });
  }

  private async waitForDrain(state: ActiveRunPersistenceState): Promise<void> {
    if (
      !state.writeError &&
      !state.drainPromise &&
      (state.needsRunJsonRewrite || state.needsEventsRewrite || state.pendingAppendLines.length > 0)
    ) {
      this.scheduleDrain(state);
    }
    while (state.drainPromise) {
      await state.drainPromise.catch(() => undefined);
      if (
        !state.writeError &&
        !state.drainPromise &&
        (state.needsRunJsonRewrite ||
          state.needsEventsRewrite ||
          state.pendingAppendLines.length > 0)
      ) {
        this.scheduleDrain(state);
      }
    }
  }

  private async runDrainLoop(state: ActiveRunPersistenceState): Promise<void> {
    while (!state.writeError) {
      const shouldWriteRunJson = state.needsRunJsonRewrite;
      const shouldRewriteEvents = state.needsEventsRewrite;
      const appendChunk =
        !shouldRewriteEvents && state.pendingAppendLines.length > 0
          ? state.pendingAppendLines.join("")
          : null;

      if (!shouldWriteRunJson && !shouldRewriteEvents && appendChunk === null) {
        break;
      }

      // Clear dirty flags before awaiting I/O so mutations arriving during disk writes
      // coalesce into one follow-up pass without retaining per-batch snapshot closures.
      state.needsRunJsonRewrite = false;
      if (shouldRewriteEvents) {
        state.needsEventsRewrite = false;
        state.pendingAppendLines = [];
        state.pendingAppendBytes = 0;
      } else if (appendChunk !== null) {
        state.pendingAppendLines = [];
        state.pendingAppendBytes = 0;
      }

      const eventsContent = shouldRewriteEvents
        ? state.retainedEvents.map((entry) => entry.line).join("")
        : null;
      const runSnapshot = shouldWriteRunJson ? structuredClone(state.run) : null;
      const notifySummary = toRunSummary(state.run);

      try {
        if (eventsContent !== null) {
          await writeFileAtomic(state.eventsJsonlPath, eventsContent, RUN_FILE_MODE);
        } else if (appendChunk !== null) {
          await fs.appendFile(state.eventsJsonlPath, appendChunk, {
            encoding: "utf8",
            mode: RUN_FILE_MODE,
          });
        }
        if (runSnapshot !== null) {
          await writeFileAtomic(
            state.runJsonPath,
            `${JSON.stringify(runSnapshot, null, 2)}\n`,
            RUN_FILE_MODE,
          );
        }
        if (notifySummary.version > state.lastBroadcastVersion) {
          state.lastBroadcastVersion = notifySummary.version;
          state.onBatchPersisted?.(notifySummary);
        }
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        state.writeError = err;
        state.run.unsaved = true;
        state.pendingAppendLines = [];
        state.pendingAppendBytes = 0;
        state.needsEventsRewrite = false;
        state.needsRunJsonRewrite = false;
        this.logger.error({ err, runId: state.run.runId }, "Quick action run persistence failed");
        state.onWriteError?.(err);
        break;
      }
    }
  }

  private updateIndexSummary(run: ActionRun): void {
    const index = this.workspaceIndices.get(run.workspaceId);
    if (index) {
      index.summaries.set(run.runId, toRunSummary(run));
    }
  }

  private async ensureWorkspaceIndex(workspaceId: string): Promise<WorkspaceIndex> {
    const cached = this.workspaceIndices.get(workspaceId);
    if (cached) return cached;

    const existingLoad = this.workspaceLoadPromises.get(workspaceId);
    if (existingLoad) return existingLoad;

    const loadPromise = this.loadWorkspaceIndex(workspaceId)
      .then((index) => {
        this.workspaceIndices.set(workspaceId, index);
        return index;
      })
      .finally(() => {
        this.workspaceLoadPromises.delete(workspaceId);
      });
    this.workspaceLoadPromises.set(workspaceId, loadPromise);
    return loadPromise;
  }

  private async loadWorkspaceIndex(workspaceId: string): Promise<WorkspaceIndex> {
    const index: WorkspaceIndex = {
      summaries: new Map(),
      errors: [],
    };

    const wsDir = this.getWorkspaceDir(workspaceId);
    let entries;
    try {
      entries = await fs.readdir(wsDir, { withFileTypes: true });
    } catch (error) {
      if (getErrnoCode(error) === "ENOENT") {
        // Still merge any in-process active runs for this workspace.
        for (const state of this.activeStates.values()) {
          if (state.run.workspaceId === workspaceId) {
            index.summaries.set(state.run.runId, toRunSummary(state.run));
          }
        }
        return index;
      }
      index.errors.push("Failed to read quick action run history directory.");
      return index;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || !isValidQuickActionRunId(entry.name)) {
        continue;
      }
      const runId = entry.name;
      const activeState = this.activeStates.get(runId);
      if (activeState && activeState.run.workspaceId === workspaceId) {
        index.summaries.set(runId, toRunSummary(activeState.run));
        continue;
      }

      const runJsonPath = path.join(wsDir, runId, "run.json");
      let raw: string;
      try {
        raw = await fs.readFile(runJsonPath, "utf8");
      } catch (error) {
        if (getErrnoCode(error) === "ENOENT") {
          continue;
        }
        index.errors.push(`Run ${runId}: failed to read metadata.`);
        continue;
      }

      let parsed: ActionRun;
      try {
        parsed = ActionRunSchema.parse(JSON.parse(raw));
      } catch {
        index.errors.push(`Run ${runId}: corrupted metadata record.`);
        continue;
      }

      if (parsed.workspaceId !== workspaceId) {
        index.errors.push(`Run ${runId}: workspace mismatch.`);
        continue;
      }

      // Orphaned non-terminal record from a previous daemon lifetime -> mark interrupted.
      // Account for events appended after the last run.json write so recovered version remains
      // strictly higher than any pre-restart in-memory stream summary sent to clients.
      if (!isTerminalRunState(parsed.state)) {
        const now = new Date().toISOString();
        let maxEventSeq = 0;
        try {
          const { events } = await this.readEventsFromDisk(workspaceId, runId);
          maxEventSeq = events.length > 0 ? events[events.length - 1]!.seq : 0;
        } catch {
          maxEventSeq = 0;
        }
        const recovered: ActionRun = {
          ...parsed,
          state: "interrupted",
          endedAt: parsed.endedAt ?? now,
          version: parsed.version + maxEventSeq + 1,
          error: parsed.error ?? "Host restarted while quick action was running.",
          steps: parsed.steps.map((step) =>
            step.state === "running"
              ? { ...step, state: "interrupted", endedAt: step.endedAt ?? now }
              : step.state === "pending"
                ? { ...step, state: "skipped" }
                : step,
          ),
        };
        try {
          await writeFileAtomic(
            runJsonPath,
            `${JSON.stringify(recovered, null, 2)}\n`,
            RUN_FILE_MODE,
          );
          parsed = recovered;
        } catch (error) {
          this.logger.warn({ err: error, runId }, "Failed to persist interrupted run recovery");
          parsed = recovered;
        }
      }

      index.summaries.set(runId, toRunSummary(parsed));
    }

    // Ensure any in-process active runs added while scanning are present.
    for (const state of this.activeStates.values()) {
      if (state.run.workspaceId === workspaceId) {
        index.summaries.set(state.run.runId, toRunSummary(state.run));
      }
    }

    return index;
  }

  private async readEventsFromDisk(
    workspaceId: string,
    runId: string,
  ): Promise<{ events: ActionEvent[] }> {
    const eventsPath = path.join(this.getRunDir(workspaceId, runId), "events.jsonl");
    let raw: string;
    try {
      raw = await fs.readFile(eventsPath, "utf8");
    } catch (error) {
      if (getErrnoCode(error) === "ENOENT") {
        return { events: [] };
      }
      throw new QuickActionError("action_failed", "Failed to read quick action events.");
    }

    const events: ActionEvent[] = [];
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = ActionEventSchema.safeParse(JSON.parse(trimmed));
        if (parsed.success) {
          events.push(parsed.data);
        }
      } catch {
        // Skip corrupted line without breaking remaining history.
      }
    }
    return { events };
  }
}

function buildRunDetail(
  run: ActionRun,
  retainedEvents: readonly ActionEvent[],
  afterSeq?: number,
): RunDetail {
  const firstSeq = retainedEvents.length > 0 ? retainedEvents[0]!.seq : 0;
  const maxRetainedSeq =
    retainedEvents.length > 0 ? retainedEvents[retainedEvents.length - 1]!.seq : 0;

  let reset = false;
  let startSeq = afterSeq ?? 0;

  if (afterSeq !== undefined && afterSeq > 0) {
    if (
      (run.truncated && firstSeq > 0 && afterSeq < firstSeq - 1) ||
      afterSeq > maxRetainedSeq
    ) {
      reset = true;
      startSeq = 0;
    }
  }

  const filtered = retainedEvents.filter((event) => event.seq > startSeq);
  const batch: ActionEvent[] = [];
  let bytes = 0;
  let hasMore = false;

  for (let i = 0; i < filtered.length; i += 1) {
    const event = filtered[i]!;
    const eventBytes = Buffer.byteLength(JSON.stringify(event), "utf8");
    if (batch.length > 0 && bytes + eventBytes > INSPECT_MAX_BYTES) {
      hasMore = true;
      break;
    }
    batch.push(event);
    bytes += eventBytes;
  }

  const lastSeq =
    batch.length > 0 ? batch[batch.length - 1]!.seq : reset ? 0 : (afterSeq ?? maxRetainedSeq);

  return {
    run,
    events: batch,
    lastSeq,
    hasMore,
    reset,
  };
}
