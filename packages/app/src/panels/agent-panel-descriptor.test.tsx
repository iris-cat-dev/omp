/* @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { TEAM_WORKER_LABEL } from "@omp-desktop/protocol/agent-team";
import { describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import { buildDraftPanelDescriptor } from "@/panels/draft-panel-descriptor";
import { useAgentPanelDescriptor } from "@/panels/agent-panel-descriptor";
import { useSessionStore, type Agent } from "@/stores/session-store";

function TestIcon() {
  return null;
}

describe("buildDraftPanelDescriptor", () => {
  it("uses the initial prompt title and running loader bucket during create", () => {
    const descriptor = buildDraftPanelDescriptor({
      isCreating: true,
      pendingPrompt: "Build the dashboard",
      icon: TestIcon,
    });

    expect(descriptor).toMatchObject({
      label: "Build the dashboard",
      subtitle: "Creating agent",
      titleState: "ready",
      statusBucket: "running",
    });
  });

  it("falls back to the draft title for empty create prompts", () => {
    const descriptor = buildDraftPanelDescriptor({
      isCreating: true,
      pendingPrompt: "   ",
      icon: TestIcon,
    });

    expect(descriptor.label).toBe("New workspace");
  });

  it("labels a new conversation before an agent exists", () => {
    const descriptor = buildDraftPanelDescriptor({ isCreating: false, icon: TestIcon });

    expect(descriptor).toMatchObject({
      label: "New workspace",
      subtitle: "New workspace",
      titleState: "ready",
      statusBucket: null,
    });
  });

  it("uses the active language for draft descriptor chrome", async () => {
    await i18n.changeLanguage("zh-CN");
    const idleDescriptor = buildDraftPanelDescriptor({
      isCreating: false,
      icon: TestIcon,
    });
    const creatingDescriptor = buildDraftPanelDescriptor({
      isCreating: true,
      pendingPrompt: "   ",
      icon: TestIcon,
    });

    expect(idleDescriptor).toMatchObject({
      label: "新建对话",
      subtitle: "新建对话",
    });
    expect(creatingDescriptor).toMatchObject({
      label: "新建对话",
      subtitle: "正在创建 Agent",
    });
    await i18n.changeLanguage("en");
  });
});

it("shows the Team's running and approval states on its lead tab without changing turn ownership", () => {
  const serverId = "team-tab-test";
  const workspaceId = "team-workspace";
  const now = new Date(0);
  const lead: Agent = {
    id: "lead",
    serverId,
    provider: "omp",
    status: "idle",
    activeTurn: null,
    createdAt: now,
    updatedAt: now,
    lastUserMessageAt: null,
    lastActivityAt: now,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Team lead",
    cwd: "/repo",
    workspaceId,
    model: null,
    parentAgentId: null,
    labels: {},
  };
  const worker: Agent = {
    ...lead,
    id: "worker",
    title: "Team worker",
    status: "running",
    parentAgentId: lead.id,
    labels: { [TEAM_WORKER_LABEL]: lead.id },
  };
  const nestedWorker = { ...worker, id: "nested-worker", parentAgentId: worker.id };
  const permission = { id: "approval", provider: "omp", kind: "tool", name: "bash" } as const;
  const unrelated = { ...lead, id: "unrelated", pendingPermissions: [permission] };
  const store = useSessionStore.getState();
  store.initializeSession(serverId, null);
  store.setAgents(
    serverId,
    new Map([lead, worker, nestedWorker, unrelated].map((agent) => [agent.id, agent])),
  );

  const tab = renderHook(() =>
    useAgentPanelDescriptor(
      { kind: "agent", agentId: lead.id },
      { serverId, workspaceId, tabId: lead.id },
    ),
  );
  const update = (...agents: Agent[]) =>
    act(() =>
      store.setAgents(serverId, (current) => {
        const next = new Map(current);
        for (const agent of agents) next.set(agent.id, agent);
        return next;
      }),
    );

  try {
    expect(tab.result.current.statusBucket).toBe("running");
    update(
      { ...worker, pendingPermissions: [permission] },
      { ...nestedWorker, pendingPermissions: [permission] },
    );
    expect(tab.result.current.statusBucket).toBe("needs_input");
    update({ ...worker, status: "idle" });
    expect(tab.result.current.statusBucket).toBe("needs_input");
    update(nestedWorker);
    expect(tab.result.current.statusBucket).toBe("running");
    update({ ...nestedWorker, status: "idle" });
    expect(tab.result.current.statusBucket).toBe("done");

    act(() =>
      store.applyAgentTurnLiveness(serverId, lead.id, {
        type: "stream_open",
        turn: { turnId: "review", startedAt: now },
      }),
    );
    expect(tab.result.current.statusBucket).toBe("running");
    update({ ...lead, pendingPermissions: [permission] });
    expect(tab.result.current.statusBucket).toBe("needs_input");
  } finally {
    tab.unmount();
    store.clearSession(serverId);
  }
});
