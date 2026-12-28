import type {
  FetchAgentOptions,
  FetchAgentResult,
} from "@omp-desktop/client/internal/daemon-client";
import { TEAM_WORKER_LABEL } from "@omp-desktop/protocol/agent-team";
import type { AgentSnapshotPayload, WorkspaceRecoveryState } from "@omp-desktop/protocol/messages";
import { describe, expect, it, vi } from "vitest";
import { createLegacyAgentUnarchiver } from "./legacy-agent-unarchive";

function archived(id: string, workspaceId = "ws"): AgentSnapshotPayload {
  return {
    id,
    workspaceId,
    labels: {},
    archivedAt: "2026-04-02T00:00:00Z",
    status: "closed",
    provider: "codex",
    cwd: "/repo",
    model: null,
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    lastUserMessageAt: null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: null,
  };
}

function setup(...agents: AgentSnapshotPayload[]) {
  const records = new Map(agents.map((agent) => [agent.id, agent]));
  const client = {
    fetchAgent: vi.fn(
      async (input: FetchAgentOptions | string): Promise<FetchAgentResult | null> => {
        const agent = records.get(typeof input === "string" ? input : input.agentId);
        return agent ? { agent: { ...agent }, project: null } : null;
      },
    ),
    inspectWorkspaceRecovery: vi.fn(
      async (workspaceId: string): Promise<WorkspaceRecoveryState> => ({
        kind: "recoverable",
        workspaceId,
        workspaceName: workspaceId,
        action: "unarchive",
        branch: null,
      }),
    ),
    restoreWorkspace: vi.fn<(workspaceId: string) => Promise<void>>().mockResolvedValue(undefined),
    refreshAgent: vi.fn(async (agentId: string) => {
      records.get(agentId)!.archivedAt = null;
      return { status: "agent_refreshed" as const, agentId, requestId: "refresh" };
    }),
  };
  const unarchive = createLegacyAgentUnarchiver(client, {
    supportsWorkspaceRecovery: true,
    isWorkspaceActive: () => false,
  });
  return { client, records, unarchive };
}

describe("legacy agent unarchive", () => {
  it("leaves an already unarchived run alone despite stale history", async () => {
    const { client, unarchive } = setup({ ...archived("a"), archivedAt: null, status: "running" });
    await unarchive("a");
    expect(client.inspectWorkspaceRecovery).not.toHaveBeenCalled();
    expect(client.refreshAgent).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", null],
    ["different id", archived("other")],
    ["Team Worker", { ...archived("a"), labels: { [TEAM_WORKER_LABEL]: "" } }],
    ["running", { ...archived("a"), status: "running" as const }],
    ["active turn", { ...archived("a"), activeTurn: { turnId: "turn", startedAt: null } }],
  ] as const)("rejects %s before any recovery", async (_, agent) => {
    const { client, unarchive } = setup();
    client.fetchAgent.mockResolvedValue(agent ? { agent, project: null } : null);
    await expect(unarchive("a")).rejects.toThrow();
    expect(client.inspectWorkspaceRecovery).not.toHaveBeenCalled();
    expect(client.restoreWorkspace).not.toHaveBeenCalled();
    expect(client.refreshAgent).not.toHaveBeenCalled();
  });

  it("rechecks ownership before restoring and skips a run started during shared recovery", async () => {
    const a = archived("a", "old");
    const b = archived("b", "current");
    const { client, unarchive } = setup(a, b, archived("c", "current"));
    client.inspectWorkspaceRecovery.mockImplementationOnce(async (workspaceId) => {
      a.workspaceId = "current";
      return {
        kind: "recoverable",
        workspaceId,
        workspaceName: "Old",
        action: "unarchive",
        branch: null,
      };
    });
    client.restoreWorkspace.mockImplementation(async () => {
      b.archivedAt = null;
      b.status = "running";
    });
    await Promise.all([unarchive("a"), unarchive("b")]);
    await unarchive("c");
    expect(client.inspectWorkspaceRecovery.mock.calls).toEqual([["old"], ["current"]]);
    expect(client.restoreWorkspace.mock.calls).toEqual([["current"]]);
    expect(client.refreshAgent.mock.calls).toEqual([["a"], ["c"]]);
  });

  it("inspects the next workspace after the shared tree is rebuilt, without waiting for refresh", async () => {
    const { client, unarchive } = setup(archived("a", "one"), archived("b", "two"));
    let rebuilt = false;
    const release = Promise.withResolvers<void>();
    client.restoreWorkspace.mockImplementation(async () => {
      await Promise.resolve();
      rebuilt = true;
    });
    client.inspectWorkspaceRecovery.mockImplementation(async (workspaceId) =>
      rebuilt
        ? { kind: "unavailable", workspaceId, reason: "workspace_not_archived", message: "Active" }
        : {
            kind: "recoverable",
            workspaceId,
            workspaceName: "Tree",
            action: "recreate",
            branch: null,
          },
    );
    client.refreshAgent.mockImplementation(async (agentId) => {
      if (agentId === "a") await release.promise;
      return { status: "agent_refreshed", agentId, requestId: "refresh" };
    });
    const first = unarchive("a");
    await unarchive("b");
    release.resolve();
    await first;
    expect(client.restoreWorkspace.mock.calls).toEqual([["one"]]);
    expect(client.refreshAgent).toHaveBeenCalledWith("b");
  });

  it("shares a failed recovery only among its workspace's agents", async () => {
    const { client, unarchive } = setup(archived("a"), archived("b"), archived("c", "other"));
    client.restoreWorkspace.mockRejectedValueOnce(new Error("missing branch"));
    const results = await Promise.allSettled([unarchive("a"), unarchive("b"), unarchive("c")]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected", "fulfilled"]);
    expect(client.restoreWorkspace.mock.calls).toEqual([["ws"], ["other"]]);
    expect(client.refreshAgent.mock.calls).toEqual([["c"]]);
  });

  it.each(["unarchived", "archived", "missing", "wrong id", "unreadable"])(
    "reconciles a failed reload against the exact session: %s",
    async (outcome) => {
      const a = archived("a");
      const { client, records } = setup(a);
      const unarchive = createLegacyAgentUnarchiver(client, {
        supportsWorkspaceRecovery: false,
        isWorkspaceActive: () => false,
      });
      const failure = new Error("provider unavailable");
      client.refreshAgent.mockImplementation(async () => {
        if (outcome === "unarchived") a.archivedAt = null;
        if (outcome === "missing") records.delete("a");
        if (outcome === "wrong id") records.set("a", { ...archived("other"), archivedAt: null });
        if (outcome === "unreadable") client.fetchAgent.mockRejectedValue(new Error("offline"));
        throw failure;
      });
      if (outcome === "unarchived") await expect(unarchive("a")).resolves.toBeUndefined();
      else await expect(unarchive("a")).rejects.toBe(failure);
      expect(client.inspectWorkspaceRecovery).not.toHaveBeenCalled();
      expect(client.refreshAgent).toHaveBeenCalledTimes(1);
    },
  );
});
