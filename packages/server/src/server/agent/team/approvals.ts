import type {
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentPermissionResult,
} from "../agent-sdk-types.js";
import type { TeamService, TeamWorkerTicket } from "./service.js";

export type PermissionOrigin = "user" | "agent" | "service";

type PendingApproval = {
  ticket: TeamWorkerTicket;
  request: AgentPermissionRequest;
  isActive: () => boolean;
  showHuman: () => void;
  respond: (response: AgentPermissionResponse) => Promise<AgentPermissionResult | void>;
  responding?: boolean;
};

/** In-flight args and native responders are kept out of the persisted Team document. */
export class TeamApprovals {
  private readonly requests = new Map<string, PendingApproval>();

  constructor(private readonly team: TeamService) {}

  shutdown(): void {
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
      if (this.isCurrent(entry)) entry.showHuman();
    } catch (error) {
      if (this.requests.get(id) === entry) this.requests.delete(id);
      throw error;
    }
  }

  waitingWorkers(leadId: string, cycle: number): ReadonlySet<string> {
    const waiting = new Set<string>();
    for (const entry of this.requests.values()) {
      if (entry.ticket.leadId === leadId && entry.ticket.cycle === cycle && this.isCurrent(entry))
        waiting.add(entry.ticket.workerId);
    }
    return waiting;
  }

  isVisible(workerId: string, requestId: string): boolean {
    const entry = this.requests.get(requestId);
    return entry?.ticket.workerId === workerId && this.isCurrent(entry);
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
      entry.responding ||
      !this.isCurrent(entry)
    ) {
      throw new Error("This approval is not awaiting a decision from the user");
    }
    if (entry.request.kind === "question") return this.decide(entry, response);
    if (entry.request.provider === "antigravity") {
      if (response.behavior === "allow" && (response.updatedInput || response.updatedPermissions)) {
        throw new Error("Team approval does not accept input or permission changes");
      }
      return this.decide(entry, {
        behavior: response.behavior,
        ...(response.selectedActionId !== undefined
          ? { selectedActionId: response.selectedActionId }
          : {}),
      });
    }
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
      response.behavior === "allow" ? { behavior: "allow" } : { behavior: "deny" },
    );
  }

  private async decide(
    entry: PendingApproval,
    response: AgentPermissionResponse,
  ): Promise<AgentPermissionResult | void> {
    const { leadId, cycle, workerId } = entry.ticket;
    let authorized = false;
    await this.team.update(leadId, ({ cycle: current }) => {
      if (
        current?.number !== cycle ||
        current.phase !== "running" ||
        !this.isCurrent(entry) ||
        entry.responding
      )
        return false;
      // Reserve only; a malformed native answer must leave the prompt available for correction.
      entry.responding = true;
      authorized = true;
      return false;
    });
    if (!authorized) throw new Error("This approval is not awaiting a decision from the user");
    try {
      if (!this.isCurrent(entry))
        throw new Error("Team approval expired before the decision could be delivered");
      const result = await entry.respond(response);
      await this.team.update(leadId, ({ cycle: current }) => {
        const requestId = entry.request.id;
        const removed = this.requests.get(requestId) === entry && this.requests.delete(requestId);
        if (current?.number !== cycle) return removed;
        current.approvalAudit.push({
          requestId,
          workerId,
          actor: "user",
          tool: entry.request.name,
          decision: response.behavior === "allow" ? "approve" : "deny",
        });
        return true;
      });
      return result;
    } finally {
      entry.responding = false;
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
      leads.add(entry.ticket.leadId);
    }
    for (const leadId of leads) await this.team.update(leadId, () => true);
  }

  async revokeTeam(leadId: string): Promise<void> {
    let changed = false;
    for (const entry of this.requests.values()) {
      if (entry.ticket.leadId !== leadId) continue;
      this.requests.delete(entry.request.id);
      changed = true;
    }
    if (changed) await this.team.update(leadId, () => true);
  }
}
