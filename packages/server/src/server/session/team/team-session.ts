import {
  TEAM_PLUGIN_CAPABILITIES,
  type TeamRequest,
  type TeamResult,
} from "@omp-desktop/protocol/agent-team";
import {
  deleteUserTeamNote,
  getTeamActivity,
  sendUserTeamMessage,
  setUserTeamNote,
} from "../../agent/team/communication.js";
import { TEAM_SDK_REQUIRED, type TeamService } from "../../agent/team/service.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";

type Request = Extract<SessionInboundMessage, { type: "agent.team.request" }>;
type Response = Extract<
  SessionOutboundMessage,
  { type: "agent.team.response" | "agent.team.changed" }
>;
type Leader = { id: string; archived: boolean; selected: boolean };
type Watch = { leadId?: string };

// Team responses are fresh store snapshots. Older clients reject unknown keys
// anywhere in a strict profile, including a single entry in the preset library.
function omitWorkerSpeeds(result: TeamResult): void {
  if (result.kind === "presets") {
    for (const { setup } of result.presets) {
      for (const profile of setup.workers) delete profile.speed;
    }
  } else if (result.kind === "team" && result.team) {
    for (const profile of result.team.setup.workers) delete profile.speed;
    for (const worker of result.team.cycle?.workers ?? []) {
      delete worker.requestedSpeed;
      delete worker.effectiveSpeed;
    }
  }
}

interface TeamSessionOptions {
  getService: () => TeamService | undefined;
  supportsWorkflow: () => boolean;
  resolveLead: (identifier: string) => Promise<Leader>;
  emit: (message: Response, source?: object) => void;
  serviceOrigin: boolean;
  authorizeServiceCapability: ((capability: string) => void) | undefined;
}

export class TeamSession {
  private readonly watches = new Map<object | undefined, Map<string, Watch>>();
  private readonly disconnected = new WeakSet<object>();
  private unsubscribe: (() => void) | undefined;
  private disposed = false;

  constructor(private readonly options: TeamSessionOptions) {}

  async handle(
    {
      requestId,
      input,
      supportsAwaitingUser,
      supportsWorkerSpeed,
      supportsWorkerProfileName,
    }: Request,
    source?: object,
  ): Promise<void> {
    if (!this.isAttached(source)) return;
    let result: TeamResult | null = null;
    let error: string | null = null;
    try {
      result = await this.request(input, source, supportsWorkerSpeed === true);
      if (!supportsWorkerSpeed) omitWorkerSpeeds(result);
      if (!supportsWorkerProfileName && result.kind === "team" && result.team?.cycle) {
        for (const worker of result.team.cycle.workers) delete worker.profileName;
      }
      if (
        !supportsAwaitingUser &&
        result.kind === "team" &&
        result.team?.cycle?.phase === "awaiting_user"
      ) {
        // Legacy clients only know "running", which still lets the user reply.
        result.team.cycle.phase = "running";
      }
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
    if (this.isAttached(source)) {
      this.options.emit(
        { type: "agent.team.response", payload: { requestId, result, error } },
        source,
      );
    }
  }

  disconnect(source: object): void {
    this.disconnected.add(source);
    this.watches.delete(source);
    this.releaseUnusedSubscription();
  }

  dispose(): void {
    this.disposed = true;
    this.watches.clear();
    this.releaseUnusedSubscription();
  }

  private isAttached(source: object | undefined): boolean {
    return !this.disposed && (source === undefined || !this.disconnected.has(source));
  }

  private releaseUnusedSubscription(): void {
    if (this.watches.size !== 0) return;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  private authorizeRequest(op: TeamRequest["op"]): void {
    const { serviceOrigin, authorizeServiceCapability } = this.options;
    if (!serviceOrigin || op === "presets") return;
    if (op === "setup" || op === "savePreset" || op === "deletePreset") {
      throw new Error("This Team operation requires an interactive session");
    }
    const capability = TEAM_PLUGIN_CAPABILITIES[op];
    if (!authorizeServiceCapability) {
      throw new Error(`Plugin capability is not granted: ${capability}`);
    }
    authorizeServiceCapability(capability);
  }

  private async request(
    input: TeamRequest,
    source: object | undefined,
    supportsWorkerSpeed: boolean,
  ): Promise<TeamResult> {
    const { op } = input;
    this.authorizeRequest(op);
    if (op === "unwatch") {
      const watches = this.watches.get(source);
      if (watches) {
        for (const [identifier, watch] of watches) {
          if (identifier === input.leadId || watch.leadId === input.leadId)
            watches.delete(identifier);
        }
        if (watches.size === 0) this.watches.delete(source);
        this.releaseUnusedSubscription();
      }
      return { kind: "team", team: null };
    }
    const service = this.options.getService();
    if (!service) throw new Error("Team workflow is unavailable on this daemon");
    switch (op) {
      case "presets":
        return service.store.presets();
      case "savePreset":
        return service.store.savePreset(input, (setup, prior) =>
          service.validateSetup(setup, prior, undefined, supportsWorkerSpeed),
        );
      case "deletePreset":
        return service.store.deletePreset(input.id, input.expectedRevision);
      case "watch":
        return this.watch(service, input, source);
    }

    const lead = await this.options.resolveLead(input.leadId);
    switch (op) {
      case "get":
        return {
          kind: "team",
          team: await service.get(lead.id, input.cycle, input.includeAssignments),
        };
      case "activity":
        return {
          kind: "activity",
          activity: await getTeamActivity(service, lead.id, input.cycle, input),
        };
    }
    return this.mutate(service, lead, input, supportsWorkerSpeed);
  }

  private async mutate(
    service: TeamService,
    lead: Leader,
    input: Exclude<
      TeamRequest,
      { op: "get" | "watch" | "unwatch" | "activity" | "presets" | "savePreset" | "deletePreset" }
    >,
    supportsWorkerSpeed: boolean,
  ): Promise<TeamResult> {
    const { op } = input;
    if (lead.archived) throw new Error("An archived Team leader cannot be changed");
    if (!lead.selected) throw new Error("This session is not using the Team workflow");
    if ((op === "setup" || op === "resume") && !this.options.supportsWorkflow()) {
      throw new Error(TEAM_SDK_REQUIRED);
    }
    let cycle: number | undefined;
    switch (op) {
      case "setup":
        return {
          kind: "team",
          team: await service.setSetup(
            lead.id,
            input.setup,
            input.expectedRevision,
            input.includeAssignments,
            supportsWorkerSpeed,
          ),
        };
      case "sendMessage":
        cycle = await sendUserTeamMessage(service, lead.id, input);
        break;
      case "setNote":
        cycle = await setUserTeamNote(service, lead.id, input);
        break;
      case "deleteNote":
        cycle = await deleteUserTeamNote(service, lead.id, input.key);
        break;
      case "cancelWorker":
        await service.cancelWorker(lead.id, input.workerId);
        break;
      case "pause":
      case "resume":
      case "stop":
        await service.control(lead.id, op);
        break;
    }
    if (this.options.serviceOrigin) return { kind: "ack" };
    if (cycle !== undefined) {
      return { kind: "activity", activity: await getTeamActivity(service, lead.id, cycle, {}) };
    }
    const includeAssignments = "includeAssignments" in input ? input.includeAssignments : undefined;
    return { kind: "team", team: await service.get(lead.id, undefined, includeAssignments) };
  }

  private async watch(
    service: TeamService,
    { leadId: identifier, includeAssignments }: Extract<TeamRequest, { op: "watch" }>,
    source: object | undefined,
  ): Promise<TeamResult> {
    let watches = this.watches.get(source);
    if (!watches) this.watches.set(source, (watches = new Map()));
    // Register a placeholder before resolving the identifier so an in-flight watch cannot outlive unwatch.
    const watch: Watch = { leadId: watches.get(identifier)?.leadId };
    watches.set(identifier, watch);
    try {
      const lead = await this.options.resolveLead(identifier);
      if (this.watches.get(source)?.get(identifier) === watch) {
        watch.leadId = lead.id;
        this.unsubscribe ??= service.subscribe((leadId, revision) => {
          for (const [target, current] of this.watches) {
            for (const watched of current.values()) {
              if (watched.leadId !== leadId) continue;
              this.options.emit(
                { type: "agent.team.changed", payload: { leadId, revision } },
                target,
              );
              break;
            }
          }
        });
      }
      return { kind: "team", team: await service.get(lead.id, undefined, includeAssignments) };
    } catch (error) {
      if (this.watches.get(source)?.get(identifier) === watch) {
        watches.delete(identifier);
        if (watches.size === 0) this.watches.delete(source);
        this.releaseUnusedSubscription();
      }
      throw error;
    }
  }
}
