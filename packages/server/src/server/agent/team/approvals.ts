import type { TeamApprovalStage } from "@omp-desktop/protocol/agent-team";
import type { Logger } from "pino";
import type {
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentPermissionResult,
} from "../agent-sdk-types.js";
import type { TeamService, TeamWorkerTicket } from "./service.js";

type Decision = "approve" | "deny" | "escalate";
export type PermissionOrigin = "user" | "agent" | "service";

type PendingApproval = {
  ticket: TeamWorkerTicket;
  turnId: string;
  request: AgentPermissionRequest;
  stage: TeamApprovalStage;
  isActive: () => boolean;
  showHuman: () => void;
  respond: (response: AgentPermissionResponse) => Promise<AgentPermissionResult | void>;
  timer?: NodeJS.Timeout;
};

const LEAD_TIMEOUT_MS = 90_000;

/** In-flight args and native responders are kept out of the persisted Team document. */
export class TeamApprovals {
  private readonly requests = new Map<string, PendingApproval>();

  constructor(
    private readonly team: TeamService,
    private readonly logger: Logger,
  ) {}

  shutdown(): void {
    for (const entry of this.requests.values()) clearTimeout(entry.timer);
    this.requests.clear();
  }

  private isCurrent(entry: PendingApproval): boolean {
    return (
      this.requests.get(entry.request.id) === entry &&
      entry.isActive() &&
      this.team.hasWorkerTicket(entry.ticket.workerId, entry.ticket)
    );
  }

  async register(entry: PendingApproval): Promise<void> {
    if (!entry.isActive() || !this.team.hasWorkerTicket(entry.ticket.workerId, entry.ticket)) {
      throw new Error("Team Worker turn is no longer active");
    }
    const id = entry.request.id;
    if (this.requests.has(id)) throw new Error("Duplicate Team approval request");
    this.requests.set(id, entry);
    try {
      await this.team.update(entry.ticket.leadId, ({ cycle }) => {
        if (
          cycle?.number !== entry.ticket.cycle ||
          cycle.phase !== "running" ||
          !this.isCurrent(entry)
        ) {
          throw new Error("Team Worker turn is no longer active");
        }
        return true;
      });
      if (!this.isCurrent(entry)) return;
      if (entry.stage === "human") {
        entry.showHuman();
      } else {
        entry.timer = setTimeout(() => {
          void this.escalate(entry).catch((error: unknown) => this.failClosed(entry, error));
        }, LEAD_TIMEOUT_MS);
        entry.timer.unref();
        this.team.requestApprovalReview(entry.ticket.leadId);
      }
    } catch (error) {
      await this.failClosed(entry, error);
    }
  }

  stages(leadId: string, cycle: number): ReadonlyMap<string, TeamApprovalStage> {
    const stages = new Map<string, TeamApprovalStage>();
    for (const entry of this.requests.values()) {
      if (entry.ticket.leadId !== leadId || entry.ticket.cycle !== cycle || !this.isCurrent(entry))
        continue;
      const id = entry.ticket.workerId;
      if (stages.get(id) !== "human") stages.set(id, entry.stage);
    }
    return stages;
  }

  isVisible(workerId: string, requestId: string): boolean {
    const entry = this.requests.get(requestId);
    return entry?.ticket.workerId === workerId && entry.stage === "human" && this.isCurrent(entry);
  }

  needsLead(leadId: string): boolean {
    for (const entry of this.requests.values()) {
      if (entry.stage === "lead" && entry.ticket.leadId === leadId && this.isCurrent(entry))
        return true;
    }
    return false;
  }

  list(leadId: string, cycle: number) {
    return Array.from(this.requests.values()).flatMap((entry) => {
      if (entry.ticket.leadId !== leadId || entry.ticket.cycle !== cycle || !this.isCurrent(entry))
        return [];
      return [
        {
          requestId: entry.request.id,
          workerId: entry.ticket.workerId,
          tool: entry.request.name,
          stage: entry.stage,
          reason:
            typeof entry.request.metadata?.reason === "string"
              ? entry.request.metadata.reason
              : entry.request.name,
          detail: entry.stage === "lead" ? entry.request.metadata?.detail : undefined,
        },
      ];
    });
  }

  async leadDecision(
    leadId: string,
    cycle: number,
    leadToken: string,
    requestId: string,
    decision: Decision,
  ): Promise<void> {
    const entry = this.requests.get(requestId);
    if (
      this.team.getLeadToken(leadId) !== leadToken ||
      entry?.ticket.leadId !== leadId ||
      entry.ticket.cycle !== cycle ||
      entry.stage !== "lead" ||
      !this.isCurrent(entry)
    ) {
      throw new Error("This approval is not awaiting a decision from the Team leader");
    }
    if (decision === "escalate") return this.escalate(entry, leadToken);
    await this.decide(
      entry,
      "lead",
      decision === "approve" ? { behavior: "allow" } : { behavior: "deny" },
      leadToken,
    );
  }

  humanDecision(
    workerId: string,
    requestId: string,
    response: AgentPermissionResponse,
    origin: PermissionOrigin,
  ): Promise<AgentPermissionResult | void> {
    const entry = this.requests.get(requestId);
    if (
      origin !== "user" ||
      entry?.ticket.workerId !== workerId ||
      entry.stage !== "human" ||
      !this.isCurrent(entry)
    ) {
      throw new Error("This approval is not awaiting a decision from the user");
    }
    if (entry.request.kind === "question") return this.decide(entry, "user", response);
    if (
      response.behavior === "allow" &&
      (response.updatedInput ||
        response.updatedPermissions ||
        (response.selectedActionId !== undefined && response.selectedActionId !== "approve"))
    ) {
      throw new Error("Team approval is limited to this call and does not accept changes");
    }
    return this.decide(
      entry,
      "user",
      response.behavior === "allow" ? { behavior: "allow" } : { behavior: "deny" },
    );
  }

  async escalateUnanswered(leadId: string): Promise<void> {
    for (const entry of this.requests.values()) {
      if (entry.stage === "lead" && entry.ticket.leadId === leadId) {
        await this.escalate(entry).catch((error: unknown) => this.failClosed(entry, error));
      }
    }
  }

  private async escalate(entry: PendingApproval, leadToken?: string): Promise<void> {
    if (!this.isCurrent(entry) || entry.stage !== "lead") return;
    const { leadId, cycle, workerId } = entry.ticket;
    let changed = false;
    await this.team.update(leadId, (state) => {
      if (
        state.cycle?.number !== cycle ||
        state.cycle.phase !== "running" ||
        !this.isCurrent(entry) ||
        entry.stage !== "lead"
      )
        return false;
      if (leadToken !== undefined && this.team.getLeadToken(leadId) !== leadToken)
        throw new Error("Team approval turn expired");
      entry.stage = "human";
      changed = true;
      clearTimeout(entry.timer);
      if (leadToken !== undefined)
        state.cycle.approvalAudit.push({
          requestId: entry.request.id,
          workerId,
          actor: "lead",
          tool: entry.request.name,
          decision: "escalate",
        });
      return true;
    });
    if (changed && this.isCurrent(entry)) entry.showHuman();
  }

  private async decide(
    entry: PendingApproval,
    actor: "lead" | "user",
    response: AgentPermissionResponse,
    leadToken?: string,
  ): Promise<AgentPermissionResult | void> {
    const { leadId, cycle, workerId } = entry.ticket;
    let authorized = false;
    try {
      await this.team.update(leadId, (state) => {
        if (
          state.cycle?.number !== cycle ||
          state.cycle.phase !== "running" ||
          !this.isCurrent(entry) ||
          entry.stage !== (actor === "user" ? "human" : "lead")
        )
          return false;
        if (leadToken !== undefined && this.team.getLeadToken(leadId) !== leadToken) return false;
        clearTimeout(entry.timer);
        this.requests.delete(entry.request.id);
        authorized = true;
        state.cycle.approvalAudit.push({
          requestId: entry.request.id,
          workerId,
          actor,
          tool: entry.request.name,
          decision: response.behavior === "allow" ? "approve" : "deny",
        });
        return true;
      });
      if (
        !authorized ||
        !entry.isActive() ||
        !this.team.hasWorkerTicket(workerId, entry.ticket) ||
        (leadToken !== undefined && this.team.getLeadToken(leadId) !== leadToken)
      ) {
        throw new Error("Team approval expired before the decision could be delivered");
      }
      return await entry.respond(response);
    } catch (error) {
      if (authorized && entry.isActive())
        await entry.respond({ behavior: "deny" }).catch(() => undefined);
      throw error;
    }
  }

  async remove(workerId: string, requestId?: string, ticket?: TeamWorkerTicket): Promise<void> {
    const leads = new Set<string>();
    for (const entry of this.requests.values()) {
      if (
        entry.ticket.workerId !== workerId ||
        (requestId !== undefined && requestId !== entry.request.id) ||
        (ticket !== undefined && entry.ticket !== ticket)
      )
        continue;
      this.requests.delete(entry.request.id);
      clearTimeout(entry.timer);
      leads.add(entry.ticket.leadId);
    }
    for (const leadId of leads) await this.team.update(leadId, () => true);
  }

  async revokeTeam(leadId: string): Promise<void> {
    let changed = false;
    for (const entry of this.requests.values()) {
      if (entry.ticket.leadId !== leadId) continue;
      clearTimeout(entry.timer);
      this.requests.delete(entry.request.id);
      changed = true;
    }
    if (changed) await this.team.update(leadId, () => true);
  }

  private async failClosed(entry: PendingApproval, error: unknown): Promise<void> {
    this.logger.warn(
      { error, requestId: entry.request.id, leadId: entry.ticket.leadId },
      "Team approval could not be processed",
    );
    clearTimeout(entry.timer);
    if (this.requests.get(entry.request.id) !== entry) return;
    this.requests.delete(entry.request.id);
    if (entry.isActive()) await entry.respond({ behavior: "deny" }).catch(() => undefined);
  }
}
