import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  isTeamCodexModel,
  TEAM_CYCLE_MESSAGE_LIMIT,
  TEAM_NOTE_LIMIT,
  TeamAccountIdSchema,
  TeamAgentIdSchema,
  TeamCheckpointSchema,
  TeamMessageSchema,
  TeamModelSelectionSchema,
  TeamNoteSchema,
  TeamPhaseSchema,
  TeamNameSchema,
  TeamPresetSchema,
  TeamSetupSchema,
  TeamReviewFocusSchema,
  TeamReviewReportSchema,
  TeamWorkerPhaseSchema,
  TeamWorkerProviderSchema,
  TeamWorkerSpeedSchema,
  type TeamPresetLibrary,
  type TeamSetup,
} from "@omp-desktop/protocol/agent-team";
import { writeFileAtomic } from "../../atomic-file.js";

const revision = z.int().nonnegative();
const keyedCall = z.object({ key: z.string(), payload: z.string() }).strict();
const workerSchema = z
  .object({
    id: TeamAgentIdSchema,
    profileId: z.uuid(),
    profileName: TeamNameSchema.optional(),
    provider: TeamWorkerProviderSchema.optional(),
    modelId: z.string().min(1).nullable(),
    accountId: TeamAccountIdSchema.optional(),
    thinkingOptionId: z.string().min(1).max(80).nullable().optional(),
    requestedSpeed: TeamWorkerSpeedSchema.optional(),
    effectiveSpeed: TeamWorkerSpeedSchema.optional(),
    modelSelection: TeamModelSelectionSchema,
    name: z.string(),
    assignment: z.string(),
    dispatch: keyedCall,
    followups: z.array(keyedCall.extend({ attempt: z.int().positive() })),
    dependsOn: z.array(TeamAgentIdSchema),
    files: z.array(z.string()).max(32),
    readOnly: z.boolean(),
    phase: TeamWorkerPhaseSchema,
    attempt: revision,
    resultRevision: revision,
    summary: z.string().nullable(),
    error: z.string().nullable(),
    role: z.enum(["worker", "reviewer"]).optional(),
    reviewFocus: TeamReviewFocusSchema.optional(),
    reviewRevision: revision.optional(),
    reviewReport: TeamReviewReportSchema.optional(),
    parentWorkerId: TeamAgentIdSchema.optional(),
    childRevision: revision.optional(),
    consumedChildRevision: revision.optional(),
    checkpoint: TeamCheckpointSchema.optional(),
  })
  .strict()
  .refine(({ provider, modelId, accountId }) => !accountId || isTeamCodexModel(provider, modelId), {
    path: ["accountId"],
    message: "A pinned account requires an explicit Codex model",
  });

const approvalAuditSchema = z
  .object({
    requestId: z.string(),
    workerId: TeamAgentIdSchema,
    actor: z.enum(["lead", "user"]),
    tool: z.string(),
    decision: z.enum(["approve", "deny", "escalate"]),
  })
  .strict();

const cycleSchema = z
  .object({
    number: z.int().positive(),
    objective: z.string(),
    // Only the latest direct Antigravity lead submission, never an ACP replay or Team brief.
    predictionUser: z.string().max(2000).optional(),
    phase: TeamPhaseSchema,
    error: z.string().nullable(),
    workers: z.array(workerSchema).max(64),
    messages: z.array(TeamMessageSchema.extend({ key: z.string() })).max(TEAM_CYCLE_MESSAGE_LIMIT),
    notes: z.array(TeamNoteSchema).max(TEAM_NOTE_LIMIT),
    resultRevision: revision,
    reviewedRevision: revision,
    reviewGate: z.literal(true).optional(),
    writeRevision: revision.optional(),
    notifiedUrgentSeq: revision.optional(),
    notifiedFailureRevision: revision.optional(),
    pendingFinish: z.object({ turnToken: z.string(), summary: z.string() }).strict().nullable(),
    pauseIntent: z.enum(["pause", "stop"]).nullable(),
    summary: z.string().nullable(),
    approvalAudit: z.array(approvalAuditSchema),
  })
  .strict();

const stateSchema = z
  .object({
    version: z.literal(1),
    leadId: TeamAgentIdSchema,
    revision,
    setup: TeamSetupSchema,
    cycle: cycleSchema.nullable(),
  })
  .strict();
const presetsSchema = z
  .object({
    version: z.literal(1),
    revision,
    presets: z.array(TeamPresetSchema).max(32),
  })
  .strict();

export type TeamState = z.output<typeof stateSchema>;
export type TeamCycle = z.output<typeof cycleSchema>;
export type TeamWorker = z.output<typeof workerSchema>;
export type TeamApprovalAudit = z.output<typeof approvalAuditSchema>;

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function readDocument<T>(file: string, schema: z.ZodType<T>): Promise<T | null> {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
  try {
    return schema.parse(JSON.parse(text));
  } catch (error) {
    throw new Error(`Invalid Team document: ${file}`, { cause: error });
  }
}

function saveDocument(file: string, value: unknown): Promise<void> {
  return writeFileAtomic(file, JSON.stringify(value), 0o600);
}

function checkRevision(expected: number, actual: number): void {
  if (expected !== actual) throw new Error("Team configuration changed; reload before saving");
}

export function newTeamCycle(number: number, objective: string): TeamCycle {
  return {
    number,
    objective,
    phase: "running",
    error: null,
    workers: [],
    messages: [],
    notes: [],
    resultRevision: 0,
    reviewedRevision: 0,
    pendingFinish: null,
    pauseIntent: null,
    summary: null,
    approvalAudit: [],
  };
}

/** Serializes read-modify-write by leader (or preset library). Operations never wait for a runtime here. */
export class TeamStore {
  private readonly root: string;
  private readonly queues = new Map<string, Promise<void>>();

  constructor(paseoHome: string) {
    this.root = path.join(paseoHome, "agent-teams");
  }

  private directory(leadId: string): string {
    return path.join(this.root, TeamAgentIdSchema.parse(leadId));
  }

  private async serial<T>(key: string, work: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(key) ?? Promise.resolve()).then(work);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(key, settled);
    try {
      return await next;
    } finally {
      if (this.queues.get(key) === settled) this.queues.delete(key);
    }
  }

  read(leadId: string): Promise<TeamState | null> {
    // Windows cannot replace state.json while a concurrent Team snapshot holds it open.
    return this.serial(leadId, () => this.readState(leadId));
  }

  private async readState(leadId: string): Promise<TeamState | null> {
    const state = await readDocument(path.join(this.directory(leadId), "state.json"), stateSchema);
    if (state && state.leadId !== leadId)
      throw new Error("Team document belongs to another leader");
    return state;
  }

  async create(leadId: string, setup: TeamSetup): Promise<TeamState> {
    return this.serial(leadId, async () => {
      const prior = await this.readState(leadId);
      if (prior) return prior;
      const state: TeamState = {
        version: 1,
        leadId,
        revision: 1,
        setup: TeamSetupSchema.parse(setup),
        cycle: null,
      };
      await saveDocument(path.join(this.directory(leadId), "state.json"), state);
      return state;
    });
  }

  /** A false result is a read-only transaction. A save failure never publishes the draft. */
  async update(
    leadId: string,
    update: (state: TeamState) => boolean,
  ): Promise<{ state: TeamState; changed: boolean }> {
    return this.serial(leadId, async () => {
      const state = await this.readState(leadId);
      if (!state) throw new Error("Team is not configured");
      const previous = state.cycle;
      const previousNumber = previous?.number ?? 0;
      if (!update(state)) return { state, changed: false };
      const cycle = state.cycle;
      if (cycle && ["ready", "stopped", "completed"].includes(cycle.phase)) {
        delete cycle.predictionUser;
      }
      const dir = this.directory(leadId);
      if (state.cycle?.number !== previous?.number) {
        if (state.cycle?.number !== previousNumber + 1)
          throw new Error("Invalid Team cycle transition");
        if (previous)
          await saveDocument(path.join(dir, "cycles", `${previousNumber}.json`), previous);
      }
      state.revision += 1;
      await saveDocument(path.join(dir, "state.json"), state);
      return { state, changed: true };
    });
  }

  async cycles(state: TeamState): Promise<number[]> {
    if (!state.cycle) return [];
    const current = state.cycle.number;
    const files = await fs
      .readdir(path.join(this.directory(state.leadId), "cycles"))
      .catch((error: unknown) => {
        if (missing(error)) return [];
        throw error;
      });
    const cycles = files.flatMap((name) => {
      if (!/^[1-9]\d*\.json$/.test(name)) return [];
      const number = Number(name.slice(0, -5));
      return number < current ? [number] : [];
    });
    return [current, ...cycles.sort((a, b) => b - a)];
  }

  async readCycle(state: TeamState, number: number): Promise<TeamCycle> {
    if (
      !Number.isSafeInteger(number) ||
      number < 1 ||
      !state.cycle ||
      number > state.cycle.number
    ) {
      throw new Error("Unknown Team cycle");
    }
    if (state.cycle.number === number) return state.cycle;
    const cycle = await readDocument(
      path.join(this.directory(state.leadId), "cycles", `${number}.json`),
      cycleSchema,
    );
    if (!cycle || cycle.number !== number) throw new Error("Unknown Team cycle");
    return cycle;
  }

  async recover(
    knownLeaders: ReadonlySet<string>,
    onError: (leadId: string, error: unknown) => void,
  ): Promise<void> {
    const entries = await fs.readdir(this.root, { withFileTypes: true }).catch((error: unknown) => {
      if (missing(error)) return [];
      throw error;
    });
    for (const entry of entries) {
      if (!entry.isDirectory() || !TeamAgentIdSchema.safeParse(entry.name).success) continue;
      const leadId = entry.name;
      try {
        if (!knownLeaders.has(leadId)) {
          await this.remove(leadId);
          continue;
        }
        const state = await this.read(leadId);
        if (!state) continue;
        await this.update(leadId, (draft) => {
          const cycle = draft.cycle;
          if (!cycle) return false;
          // Older daemons paused failed leader turns even when nothing was dispatched.
          if (
            cycle.error !== null &&
            cycle.workers.length === 0 &&
            (cycle.phase === "paused" || cycle.phase === "pausing" || cycle.phase === "interrupted")
          ) {
            cycle.phase = "ready";
            cycle.pauseIntent = null;
            cycle.pendingFinish = null;
            return true;
          }
          if (cycle.phase !== "running" && cycle.phase !== "pausing") return false;
          cycle.phase = "interrupted";
          cycle.pauseIntent = null;
          cycle.pendingFinish = null;
          for (const worker of cycle.workers) {
            if (worker.phase === "starting" || worker.phase === "running")
              worker.phase = "interrupted";
          }
          return true;
        });
      } catch (error) {
        onError(leadId, error);
      }
    }
  }

  remove(leadId: string): Promise<void> {
    return this.serial(leadId, () =>
      fs.rm(this.directory(leadId), { recursive: true, force: true }),
    );
  }

  private get presetsPath(): string {
    return path.join(this.root, "presets.json");
  }

  presets(): Promise<TeamPresetLibrary> {
    return this.serial("presets", () => this.readPresets());
  }

  private async readPresets(): Promise<TeamPresetLibrary> {
    const document = await readDocument(this.presetsPath, presetsSchema);
    return { kind: "presets", revision: document?.revision ?? 0, presets: document?.presets ?? [] };
  }

  savePreset(
    input: { id?: string; name: string; setup: TeamSetup; expectedRevision: number },
    validate: (setup: TeamSetup, prior?: TeamSetup) => Promise<void>,
  ): Promise<TeamPresetLibrary> {
    return this.serial("presets", async () => {
      const library = await this.readPresets();
      checkRevision(input.expectedRevision, library.revision);
      const name = TeamNameSchema.parse(input.name);
      const setup = TeamSetupSchema.parse(input.setup);
      const index = library.presets.findIndex((item) => item.id === input.id);
      if (input.id && index < 0) throw new Error("Unknown Team preset");
      if (!input.id && library.presets.length >= 32) throw new Error("Team preset limit reached");
      if (
        library.presets.some(
          (item, i) => i !== index && item.name.toLowerCase() === name.toLowerCase(),
        )
      ) {
        throw new Error("A Team preset with this name already exists");
      }
      await validate(setup, library.presets[index]?.setup);
      const preset = { id: input.id ?? randomUUID(), name, setup };
      if (index < 0) library.presets.push(preset);
      else library.presets[index] = preset;
      return this.savePresets(library);
    });
  }

  deletePreset(id: string, expectedRevision: number): Promise<TeamPresetLibrary> {
    return this.serial("presets", async () => {
      const library = await this.readPresets();
      checkRevision(expectedRevision, library.revision);
      const index = library.presets.findIndex((preset) => preset.id === id);
      if (index < 0) return library;
      library.presets.splice(index, 1);
      return this.savePresets(library);
    });
  }

  private async savePresets(library: TeamPresetLibrary): Promise<TeamPresetLibrary> {
    library.revision += 1;
    await saveDocument(this.presetsPath, {
      version: 1,
      revision: library.revision,
      presets: library.presets,
    });
    return library;
  }
}
