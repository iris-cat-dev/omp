import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceDescriptorPayload } from "@omp-desktop/protocol/messages";
import { AgentStreamMessageSchema } from "@omp-desktop/protocol/messages";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import {
  normalizeProjectDescriptor,
  normalizeWorkspaceDescriptor,
  selectAgentTimelineState,
  useSessionStore,
} from "@/stores/session-store";
import { createUserMessage, reduceStreamUpdate, type StreamItem } from "@/types/stream";
import { processTimelineResponse } from "@/timeline/session-stream-reducers";
import { ReplicaCache, type ReplicaCacheStorage } from ".";

const SERVER_ID = "cached-host";
const LRU_SERVER_IDS = ["host-a", "host-b", "host-c"] as const;

class MemoryStorage implements ReplicaCacheStorage {
  readonly values = new Map<string, string>();
  writes = 0;

  async getItem(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async setItem(key: string, value: string): Promise<void> {
    this.writes += 1;
    this.values.set(key, value);
  }

  async removeItem(key: string): Promise<void> {
    this.values.delete(key);
  }
}

function workspace(
  id = "workspace-1",
  projectId = "project-1",
  workspaceDirectory = "/repo/paseo",
): WorkspaceDescriptorPayload {
  return {
    id,
    projectId,
    projectDisplayName: "Paseo",
    projectRootPath: workspaceDirectory,
    workspaceDirectory,
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: "main",
    status: "running",
    statusEnteredAt: "2026-07-18T08:00:00.000Z",
    activityAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

function agent(id: string, workspaceId = "workspace-1", cwd = "/repo/paseo") {
  return {
    ...normalizeAgentSnapshot(
      {
        id,
        provider: "codex",
        cwd,
        workspaceId,
        model: null,
        createdAt: "2026-07-18T08:00:00.000Z",
        updatedAt: "2026-07-18T08:01:00.000Z",
        lastUserMessageAt: "2026-07-18T08:01:00.000Z",
        status: "idle",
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
        title: `Agent ${id}`,
        labels: {},
      },
      SERVER_ID,
    ),
    projectPlacement: {
      projectKey: cwd,
      projectName: cwd.split("/").at(-1) ?? cwd,
      workspaceName: workspaceId,
      checkout: {
        cwd,
        isGit: false as const,
        currentBranch: null,
        remoteUrl: null,
        worktreeRoot: null,
        isPaseoOwnedWorktree: false as const,
        mainRepoRoot: null,
      },
    },
  };
}

function message(id: string, text: string): StreamItem {
  return {
    kind: "assistant_message",
    id,
    text,
    timestamp: new Date("2026-07-18T08:02:00.000Z"),
    timelineCursor: { epoch: "epoch-1", seq: 12 },
  };
}

function toolCall(): StreamItem {
  return {
    kind: "tool_call",
    id: "tool-1",
    timelineCursor: { epoch: "epoch-1", seq: 12 },
    timestamp: new Date("2026-07-18T08:02:00.000Z"),
    payload: {
      source: "agent",
      data: {
        provider: "codex",
        callId: "call-1",
        name: "shell",
        status: "completed",
        error: null,
        detail: {
          type: "shell",
          command: "npm test",
          output: "passed",
          exitCode: 0,
        },
      },
    },
  };
}

function seedSession(): void {
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, null);
  store.setAgents(SERVER_ID, new Map([["agent-1", agent("agent-1")]]));
  store.setWorkspaces(
    SERVER_ID,
    new Map([
      [
        "workspace-1",
        normalizeWorkspaceDescriptor({
          ...workspace(),
          workspaceKind: "worktree",
          worktreeSlug: "owned-worktree",
          labels: ["backend"],
        }),
      ],
    ]),
  );
  store.setProjects(SERVER_ID, [
    normalizeProjectDescriptor({
      projectId: "project-1",
      projectKey: "remote:github.com/getpaseo/paseo",
      projectDisplayName: "Paseo",
      projectRootPath: "/repo/paseo",
      projectKind: "git",
    }),
    normalizeProjectDescriptor({
      projectId: "empty-project",
      projectDisplayName: "Empty project",
      projectRootPath: "/repo/empty",
      projectKind: "directory",
    }),
  ]);
  store.setFocusedAgentId(SERVER_ID, "agent-1");
  store.setAgentStreamTail(SERVER_ID, new Map([["agent-1", [message("message-1", "Cached")]]]));
  store.setAgentTimelineCursor(
    SERVER_ID,
    new Map([["agent-1", { epoch: "epoch-1", startSeq: 1, endSeq: 12 }]]),
  );
  store.setAgentTimelineHasOlder(SERVER_ID, new Map([["agent-1", true]]));
  store.setAgentAuthoritativeHistoryApplied(SERVER_ID, "agent-1", true);
}

function seedTimeline(serverId: string, text: string): void {
  const agentId = `agent-${serverId}`;
  const workspaceId = `workspace-${serverId}`;
  const workspaceDirectory = `/repo/${serverId}`;
  const store = useSessionStore.getState();
  store.initializeSession(serverId, null);
  store.setAgents(serverId, new Map([[agentId, agent(agentId, workspaceId, workspaceDirectory)]]));
  store.setWorkspaces(
    serverId,
    new Map([
      [
        workspaceId,
        normalizeWorkspaceDescriptor(
          workspace(workspaceId, `project-${serverId}`, workspaceDirectory),
        ),
      ],
    ]),
  );
  store.setFocusedAgentId(serverId, agentId);
  store.setAgentStreamTail(serverId, new Map([[agentId, [message(`message-${serverId}`, text)]]]));
}

afterEach(() => {
  vi.useRealTimers();
  const store = useSessionStore.getState();
  store.clearSession(SERVER_ID);
  for (const serverId of LRU_SERVER_IDS) store.clearSession(serverId);
});

describe("ReplicaCache", () => {
  it("round-trips todo phase identity, blocked/abandoned statuses, and legacy unphased tasks", async () => {
    const storage = new MemoryStorage();
    const writer = new ReplicaCache(storage);
    writer.setHosts([SERVER_ID]);
    seedSession();
    const original: StreamItem = {
      kind: "todo_list",
      id: "todo-phases",
      timestamp: new Date("2026-11-01T00:00:00Z"),
      provider: "omp",
      items: [
        { text: "Shared", completed: false, status: "blocked", phase: { name: "Tasks", index: 0 } },
        {
          text: "Shared",
          completed: false,
          status: "abandoned",
          phase: { name: "Tasks", index: 1 },
        },
        { text: "Legacy", completed: true },
      ],
      activity: { type: "created", count: 3 },
    };
    useSessionStore.getState().setAgentStreamTail(SERVER_ID, new Map([["agent-1", [original]]]));
    await writer.flush();
    useSessionStore.getState().clearSession(SERVER_ID);
    const reader = new ReplicaCache(storage);
    reader.setHosts([SERVER_ID]);
    await reader.restore();
    expect(useSessionStore.getState().sessions[SERVER_ID]?.agentStreamTail.get("agent-1")).toEqual([
      original,
    ]);
  });

  it("round-trips complete native custom originals, identity, and metadata without truncation", async () => {
    const storage = new MemoryStorage();
    const writer = new ReplicaCache(storage);
    writer.setHosts([SERVER_ID]);
    seedSession();
    const original: StreamItem = {
      kind: "assistant_message",
      id: "custom-original",
      messageId: "native-entry",
      turnId: "origin-turn",
      timestamp: new Date("2026-10-19T00:00:00Z"),
      timelineCursor: { epoch: "epoch-1", seq: 12 },
      text: `\n${"完整原文🙂\n".repeat(40_000)}\n`,
      customMessage: {
        customType: "omp-bridge-chatpro",
        details: {
          schemaVersion: 1,
          event: "result",
          deliveryId: "delivery",
          requestId: "request",
          sessionId: "session",
          runtimeId: "runtime",
          agentId: "main",
          origin: { turnId: "origin-turn" },
        },
      },
    };
    useSessionStore.getState().setAgentStreamTail(SERVER_ID, new Map([["agent-1", [original]]]));
    await writer.flush();
    useSessionStore.getState().clearSession(SERVER_ID);
    const reader = new ReplicaCache(storage);
    reader.setHosts([SERVER_ID]);
    await reader.restore();
    expect(useSessionStore.getState().sessions[SERVER_ID]?.agentStreamTail.get("agent-1")).toEqual([
      original,
    ]);
  });

  it("persists after user inactivity even while replica changes continue", async () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage();
    const cache = new ReplicaCache(storage);
    cache.setHosts([SERVER_ID]);
    seedSession();
    await cache.flush();
    cache.start();
    const writesBeforeChange = storage.writes;

    useSessionStore
      .getState()
      .setAgentStreamTail(SERVER_ID, new Map([["agent-1", [message("first", "First")]]]));
    await vi.advanceTimersByTimeAsync(4_000);
    cache.recordUserActivity();
    await vi.advanceTimersByTimeAsync(1_000);
    useSessionStore
      .getState()
      .setAgentStreamTail(SERVER_ID, new Map([["agent-1", [message("second", "Second")]]]));
    await vi.advanceTimersByTimeAsync(3_999);

    expect(storage.writes).toBe(writesBeforeChange);

    await vi.advanceTimersByTimeAsync(1);

    expect(storage.writes).toBe(writesBeforeChange + 1);
    cache.setHosts([]);
  });

  it("persists focused replica changes without writing transient stream head updates", async () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage();
    const cache = new ReplicaCache(storage);
    cache.setHosts([SERVER_ID]);
    seedSession();
    await cache.flush();
    cache.start();
    const writesBeforeStream = storage.writes;

    useSessionStore
      .getState()
      .setAgentStreamHead(SERVER_ID, new Map([["agent-1", [message("live", "Streaming")]]]));
    await vi.advanceTimersByTimeAsync(5_000);

    expect(storage.writes).toBe(writesBeforeStream);

    useSessionStore
      .getState()
      .setAgentStreamTail(SERVER_ID, new Map([["agent-1", [message("saved", "Committed")]]]));
    await vi.advanceTimersByTimeAsync(5_000);

    expect(storage.writes).toBe(writesBeforeStream + 1);
    cache.setHosts([]);
  });

  it("restores the exact persisted canonical timeline window", async () => {
    const storage = new MemoryStorage();
    const writer = new ReplicaCache(storage);
    writer.setHosts([SERVER_ID]);
    seedSession();
    await writer.flush();

    useSessionStore.getState().clearSession(SERVER_ID);

    const reader = new ReplicaCache(storage);
    reader.setHosts([SERVER_ID]);
    await reader.restore();

    const session = useSessionStore.getState().sessions[SERVER_ID];
    expect(session).toBeDefined();
    if (!session) throw new Error("Expected restored session");
    expect(session.client).toBeNull();
    expect(session.hasHydratedAgents).toBe(false);
    expect(session.hasHydratedWorkspaces).toBe(false);
    expect(session.hasWorkspaceDirectorySnapshot).toBe(true);
    expect(Array.from(session.agents.keys())).toEqual(["agent-1"]);
    expect(Array.from(session.workspaces.keys())).toEqual(["workspace-1"]);
    expect(Array.from(session.projects.keys())).toEqual(["project-1", "empty-project"]);
    expect(session.agents.get("agent-1")?.updatedAt).toBeInstanceOf(Date);
    expect(session.agents.get("agent-1")?.projectPlacement?.checkout.cwd).toBe("/repo/paseo");
    expect(session.workspaces.get("workspace-1")?.statusEnteredAt).toBeInstanceOf(Date);
    expect(session.workspaces.get("workspace-1")?.worktreeSlug).toBe("owned-worktree");
    // A restored row draws its label chips. The reconnect cursor is current, so nothing re-sends
    // them and a cache that dropped them would leave the sidebar unlabelled until the next edit.
    expect(session.workspaces.get("workspace-1")?.labels).toEqual(["backend"]);
    expect(session.agentStreamTail.get("agent-1")).toEqual([message("message-1", "Cached")]);
    expect(session.agentAuthoritativeHistoryApplied).toEqual(new Map([["agent-1", true]]));
    expect(session.agentTimelineCursor).toEqual(
      new Map([["agent-1", { epoch: "epoch-1", startSeq: 1, endSeq: 12 }]]),
    );
    expect(session.agentTimelineHasOlder).toEqual(new Map([["agent-1", true]]));
    expect(session.agentTimelineHasNewer).toEqual(new Map([["agent-1", false]]));
    expect(session.agentHistorySyncGeneration).toEqual(new Map());
    expect(selectAgentTimelineState(session, "agent-1")).toEqual({
      status: "synced",
      items: [message("message-1", "Cached")],
      range: { epoch: "epoch-1", startSeq: 1, endSeq: 12 },
      older: "available",
      newer: "none",
    });
  });

  it.each([
    { type: "system_notice", notice: "model_changed", modelId: "openai/gpt-6" },
    { type: "system_notice", notice: "thinking_changed", thinkingOptionId: "high" },
    { type: "system_notice", notice: "ultrafast_mode_enabled" },
  ])("restores the selected setting from a $notice wire timeline notice", async (item) => {
    const storage = new MemoryStorage();
    const writer = new ReplicaCache(storage);
    writer.setHosts([SERVER_ID]);
    seedSession();

    const parsed = AgentStreamMessageSchema.parse({
      type: "agent_stream",
      payload: {
        agentId: "agent-1",
        timestamp: "2026-07-18T08:03:00.000Z",
        event: {
          type: "timeline",
          provider: "codex",
          item,
        },
      },
    });
    const notice = reduceStreamUpdate(
      [],
      parsed.payload.event,
      new Date(parsed.payload.timestamp),
    )[0];
    if (!notice) throw new Error("Expected setting change notice");
    const storedNotice = { ...notice, timelineCursor: { epoch: "epoch-1", seq: 13 } };
    useSessionStore
      .getState()
      .setAgentStreamTail(
        SERVER_ID,
        new Map([["agent-1", [message("message-1", "Cached"), storedNotice]]]),
      );
    useSessionStore
      .getState()
      .setAgentTimelineCursor(
        SERVER_ID,
        new Map([["agent-1", { epoch: "epoch-1", startSeq: 1, endSeq: 13 }]]),
      );
    await writer.flush();
    useSessionStore.getState().clearSession(SERVER_ID);

    const reader = new ReplicaCache(storage);
    reader.setHosts([SERVER_ID]);
    await reader.restore();

    const restored = useSessionStore.getState().sessions[SERVER_ID];
    expect(restored?.agentStreamTail.get("agent-1")).toEqual([
      message("message-1", "Cached"),
      storedNotice,
    ]);
    expect(restored && selectAgentTimelineState(restored, "agent-1").status).toBe("synced");
  });

  it("restores canonical turn membership without downgrading tagged rows", async () => {
    const storage = new MemoryStorage();
    const writer = new ReplicaCache(storage);
    writer.setHosts([SERVER_ID]);
    seedSession();
    const initial: StreamItem = {
      kind: "user_message",
      id: "initial",
      text: "initial",
      timestamp: new Date(1),
      turnId: "turn-1",
    };
    const hello: StreamItem = {
      kind: "user_message",
      id: "hello",
      text: "hello",
      timestamp: new Date(2),
      turnId: "turn-1",
      clientMessageId: "hello-client",
      messageId: "hello-client",
    };
    useSessionStore
      .getState()
      .setAgentStreamTail(
        SERVER_ID,
        new Map([["agent-1", [initial, message("assistant", "done"), hello]]]),
      );
    await writer.flush();
    useSessionStore.getState().clearSession(SERVER_ID);
    const reader = new ReplicaCache(storage);
    reader.setHosts([SERVER_ID]);
    await reader.restore();
    const tail =
      useSessionStore.getState().sessions[SERVER_ID]?.agentStreamTail.get("agent-1") ?? [];
    expect(tail.find((item) => item.id === "hello")?.turnId).toBe("turn-1");
  });

  it.each(["pending", "unavailable", "ready"] as const)(
    "keeps canonical rewind status %s across cache restoration",
    async (rewindStatus) => {
      const storage = new MemoryStorage();
      const writer = new ReplicaCache(storage);
      writer.setHosts([SERVER_ID]);
      seedSession();
      const prompt = createUserMessage({
        clientMessageId: "client-prompt",
        text: "prompt",
        rewindStatus,
        timestamp: new Date(1000),
        timelineCursor: { epoch: "epoch-1", seq: 12 },
      });
      useSessionStore.getState().setAgentStreamTail(SERVER_ID, new Map([["agent-1", [prompt]]]));
      await writer.flush();
      useSessionStore.getState().clearSession(SERVER_ID);
      const reader = new ReplicaCache(storage);
      reader.setHosts([SERVER_ID]);
      await reader.restore();
      expect(
        useSessionStore.getState().sessions[SERVER_ID]?.agentStreamTail.get("agent-1"),
      ).toEqual([prompt]);
    },
  );

  it("restores tool calls inside an authoritative cached window", async () => {
    const storage = new MemoryStorage();
    const writer = new ReplicaCache(storage);
    writer.setHosts([SERVER_ID]);
    seedSession();
    useSessionStore.getState().setAgentStreamTail(SERVER_ID, new Map([["agent-1", [toolCall()]]]));
    await writer.flush();

    useSessionStore.getState().clearSession(SERVER_ID);
    const reader = new ReplicaCache(storage);
    reader.setHosts([SERVER_ID]);
    await reader.restore();

    const session = useSessionStore.getState().sessions[SERVER_ID];
    expect(session?.agentStreamTail.get("agent-1")).toEqual([toolCall()]);
    expect(session?.agentTimelineCursor.get("agent-1")).toEqual({
      epoch: "epoch-1",
      startSeq: 1,
      endSeq: 12,
    });
  });

  it("restores display-only when retained items do not reach the stored range end", async () => {
    const storage = new MemoryStorage();
    const writer = new ReplicaCache(storage);
    writer.setHosts([SERVER_ID]);
    seedSession();
    useSessionStore
      .getState()
      .setAgentTimelineCursor(
        SERVER_ID,
        new Map([["agent-1", { epoch: "epoch-1", startSeq: 1, endSeq: 13 }]]),
      );
    await writer.flush();

    useSessionStore.getState().clearSession(SERVER_ID);
    const reader = new ReplicaCache(storage);
    reader.setHosts([SERVER_ID]);
    await reader.restore();

    const session = useSessionStore.getState().sessions[SERVER_ID];
    expect(session?.agentStreamTail.get("agent-1")).toEqual([message("message-1", "Cached")]);
    expect(session?.agentTimelineCursor).toEqual(new Map());
    expect(selectAgentTimelineState(session, "agent-1")).toEqual({
      status: "painted",
      items: [message("message-1", "Cached")],
    });
  });

  it("retains the latest serializable rows when newer presentations cannot be cached", async () => {
    const storage = new MemoryStorage();
    const cache = new ReplicaCache(storage);
    cache.setHosts([SERVER_ID]);
    seedSession();
    const history = Array.from({ length: 60 }, (_, index) => ({
      ...message(`message-${index}`, `History ${index}`),
      timelineCursor: { epoch: "epoch-1", seq: index + 1 },
    }));
    const transient: StreamItem[] = Array.from({ length: 40 }, (_, index) =>
      index % 2 === 0
        ? createUserMessage({
            clientMessageId: `pending-${index}`,
            text: "Pending",
            timestamp: new Date("2026-07-18T08:02:00.000Z"),
          })
        : {
            kind: "tool_call",
            id: `orchestrator-${index}`,
            timestamp: new Date("2026-07-18T08:02:00.000Z"),
            payload: {
              source: "orchestrator",
              data: {
                toolCallId: `call-${index}`,
                toolName: "task",
                arguments: {},
                status: "completed",
              },
            },
          },
    );
    const store = useSessionStore.getState();
    store.setAgentStreamTail(SERVER_ID, new Map([["agent-1", [...history, ...transient]]]));
    await cache.flush();
    store.clearSession(SERVER_ID);
    await cache.restore();

    const session = useSessionStore.getState().sessions[SERVER_ID];
    expect(session?.agentStreamTail.get("agent-1")).toEqual(history.slice(-50));
    expect(selectAgentTimelineState(session, "agent-1").status).toBe("painted");
  });

  it.each([
    { rows: 50, extraTool: false, authoritative: true },
    { rows: 51, extraTool: false, authoritative: false },
    { rows: 50, extraTool: true, authoritative: false },
  ])(
    "preserves coverage at the cache boundary: $rows rows, extra tool=$extraTool",
    async ({ rows, extraTool, authoritative }) => {
      const storage = new MemoryStorage();
      const cache = new ReplicaCache(storage);
      cache.setHosts([SERVER_ID]);
      seedSession();
      const pending = createUserMessage({
        clientMessageId: "pending",
        text: "Pending",
        timestamp: new Date("2026-07-18T08:02:00.000Z"),
      });
      const omitted: StreamItem = {
        kind: "tool_call",
        id: "orchestrator",
        timestamp: pending.timestamp,
        payload: {
          source: "orchestrator",
          data: { toolCallId: "call", toolName: "task", arguments: {}, status: "completed" },
        },
      };
      const history = Array.from({ length: rows }, (_, index) => ({
        ...message(`message-${index}`, `History ${index}`),
        timelineCursor: { epoch: "epoch-1", seq: index + 1 },
      }));
      const store = useSessionStore.getState();
      store.setAgentStreamTail(
        SERVER_ID,
        new Map([["agent-1", [pending, ...(extraTool ? [omitted] : []), ...history, pending]]]),
      );
      store.setAgentTimelineCursor(
        SERVER_ID,
        new Map([["agent-1", { epoch: "epoch-1", startSeq: 1, endSeq: rows }]]),
      );
      await cache.flush();
      store.clearSession(SERVER_ID);
      await cache.restore();

      const session = useSessionStore.getState().sessions[SERVER_ID];
      expect(session?.agentTimelineCursor.get("agent-1")).toEqual(
        authoritative ? { epoch: "epoch-1", startSeq: 1, endSeq: rows } : undefined,
      );
      expect(selectAgentTimelineState(session, "agent-1").status).toBe(
        authoritative ? "synced" : "painted",
      );
    },
  );

  it("restores readable messages without cursor coverage when a cached row is incompatible", async () => {
    const storage = new MemoryStorage();
    const cache = new ReplicaCache(storage);
    cache.setHosts([SERVER_ID]);
    seedSession();
    await cache.flush();
    useSessionStore.getState().clearSession(SERVER_ID);

    const key = "@omp-desktop:replica-cache";
    const stored = JSON.parse(storage.values.get(key)!);
    stored.hosts[0].timelines[0].items.unshift({ kind: "obsolete_tool" });
    storage.values.set(key, JSON.stringify(stored));

    const reader = new ReplicaCache(storage);
    reader.setHosts([SERVER_ID]);
    await reader.restore();
    const session = useSessionStore.getState().sessions[SERVER_ID];
    expect(session?.agents.get("agent-1")?.title).toBe("Agent agent-1");
    expect(selectAgentTimelineState(session, "agent-1")).toEqual({
      status: "painted",
      items: [message("message-1", "Cached")],
    });
  });

  it("restores both conversations when focus changes before the first idle write", async () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage();
    const cache = new ReplicaCache(storage);
    cache.setHosts([SERVER_ID]);
    seedSession();

    cache.start();
    const store = useSessionStore.getState();
    store.setAgents(SERVER_ID, (agents) =>
      new Map(agents).set("agent-2", agent("agent-2", "workspace-2", "/repo/other")),
    );
    store.setWorkspaces(SERVER_ID, (workspaces) =>
      new Map(workspaces).set(
        "workspace-2",
        normalizeWorkspaceDescriptor(workspace("workspace-2", "project-2", "/repo/other")),
      ),
    );
    const secondTimeline = Array.from({ length: 60 }, (_, index) => ({
      ...message(`message-${index}`, `Second ${index}`),
      timelineCursor: { epoch: "epoch-2", seq: index + 1 },
    }));
    store.setAgentStreamTail(
      SERVER_ID,
      new Map([
        ["agent-1", [message("message-1", "First")]],
        ["agent-2", secondTimeline],
      ]),
    );
    store.setAgentTimelineCursor(
      SERVER_ID,
      new Map([["agent-2", { epoch: "epoch-2", startSeq: 1, endSeq: 60 }]]),
    );
    store.setAgentTimelineHasOlder(SERVER_ID, new Map([["agent-2", true]]));
    store.setAgentAuthoritativeHistoryApplied(SERVER_ID, "agent-2", true);
    store.setFocusedAgentId(SERVER_ID, "agent-2");
    await cache.flush();
    cache.setHosts([]);

    store.clearSession(SERVER_ID);
    const reader = new ReplicaCache(storage);
    reader.setHosts([SERVER_ID]);
    await reader.restore();

    const session = useSessionStore.getState().sessions[SERVER_ID];
    const timelines = session?.agentStreamTail;
    expect(Array.from(session?.agents.keys() ?? [])).toEqual(["agent-1", "agent-2"]);
    expect(Array.from(session?.workspaces.keys() ?? [])).toEqual(["workspace-1", "workspace-2"]);
    expect(Array.from(session?.projects.keys() ?? [])).toEqual([
      "project-1",
      "project-2",
      "empty-project",
    ]);
    expect(timelines?.get("agent-1")).toEqual([message("message-1", "First")]);
    expect(timelines?.get("agent-2")).toEqual(secondTimeline.slice(-50));
    expect(session?.agentTimelineCursor.has("agent-2")).toBe(false);
    expect(selectAgentTimelineState(session, "agent-2")).toEqual({
      status: "painted",
      items: secondTimeline.slice(-50),
    });
  });

  it("reads the single conversation saved by version 7 without losing its cursor", async () => {
    const storage = new MemoryStorage();
    const cache = new ReplicaCache(storage);
    cache.setHosts([SERVER_ID]);
    seedSession();
    await cache.flush();
    const key = "@omp-desktop:replica-cache";
    const { timelines, ...host } = JSON.parse(storage.values.get(key)!).hosts[0];
    storage.values.set(
      key,
      JSON.stringify({ version: 7, hosts: [{ ...host, timeline: timelines[0] }] }),
    );
    useSessionStore.getState().clearSession(SERVER_ID);
    const reader = new ReplicaCache(storage);
    reader.setHosts([SERVER_ID]);
    await reader.restore();
    expect(
      selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], "agent-1"),
    ).toMatchObject({
      status: "synced",
      items: [message("message-1", "Cached")],
      range: { epoch: "epoch-1", startSeq: 1, endSeq: 12 },
    });
  });

  it("keeps revisited conversations recent and forgets removed agents", async () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage();
    const cache = new ReplicaCache(storage);
    cache.setHosts([SERVER_ID]);
    seedSession();
    const store = useSessionStore.getState();
    const ids = Array.from({ length: 9 }, (_, index) => `agent-${index + 1}`);
    store.setAgents(SERVER_ID, new Map(ids.map((id) => [id, agent(id)])));
    store.setAgentStreamTail(SERVER_ID, new Map(ids.map((id) => [id, [message(id, id)]])));
    cache.start();
    for (const id of [...ids.slice(1, 8), "agent-1", "agent-9"]) {
      store.setFocusedAgentId(SERVER_ID, id);
    }
    await cache.flush();
    store.removeSessionAgents(SERVER_ID, new Set(["agent-3"]));
    await cache.flush();
    cache.setHosts([]);
    store.clearSession(SERVER_ID);
    const reader = new ReplicaCache(storage);
    reader.setHosts([SERVER_ID]);
    await reader.restore();
    const tails = useSessionStore.getState().sessions[SERVER_ID]?.agentStreamTail;
    expect(tails?.get("agent-1")).toEqual([message("agent-1", "agent-1")]);
    expect(tails?.get("agent-9")).toEqual([message("agent-9", "agent-9")]);
    expect(tails?.has("agent-2")).toBe(false);
    expect(tails?.has("agent-3")).toBe(false);
  });

  it("drops older conversations before evicting the host and its newest conversation", async () => {
    const storage = new MemoryStorage();
    const cache = new ReplicaCache(storage, { maxBytes: 10_000 });
    cache.setHosts([SERVER_ID]);
    seedSession();
    const store = useSessionStore.getState();
    store.setAgents(SERVER_ID, (agents) => new Map(agents).set("agent-2", agent("agent-2")));
    const newest = message("new", "最".repeat(1_500));
    store.setAgentStreamTail(
      SERVER_ID,
      new Map([
        ["agent-1", [message("old", "旧".repeat(1_500))]],
        ["agent-2", [newest]],
      ]),
    );
    await cache.flush();
    store.setFocusedAgentId(SERVER_ID, "agent-2");
    await cache.flush();
    store.clearSession(SERVER_ID);
    const reader = new ReplicaCache(storage);
    reader.setHosts([SERVER_ID]);
    await reader.restore();
    const restored = useSessionStore.getState().sessions[SERVER_ID];
    expect(restored?.agents.has("agent-1")).toBe(true);
    expect(restored?.agentStreamTail.get("agent-2")).toEqual([newest]);
    expect(restored?.agentStreamTail.has("agent-1")).toBe(false);
  });

  it("persists reconciled rows without caching unreconciled local presentations", async () => {
    const storage = new MemoryStorage();
    const cache = new ReplicaCache(storage);
    cache.setHosts([SERVER_ID]);
    seedSession();
    const unreconciled = createUserMessage({
      clientMessageId: "client-pending",
      text: "Pending",
      timestamp: new Date("2026-07-18T08:01:00.000Z"),
    });
    const reconciled = createUserMessage({
      clientMessageId: "client-sent",
      messageId: "provider-sent",
      timelineCursor: { epoch: "epoch-1", seq: 11 },
      text: "Sent",
      timestamp: new Date("2026-07-18T08:01:30.000Z"),
    });
    useSessionStore
      .getState()
      .setAgentStreamTail(SERVER_ID, new Map([["agent-1", [unreconciled, reconciled]]]));

    await cache.flush();
    useSessionStore.getState().clearSession(SERVER_ID);
    await cache.restore();

    expect(useSessionStore.getState().sessions[SERVER_ID]?.agentStreamTail.get("agent-1")).toEqual([
      reconciled,
    ]);
  });

  it("persists monotonic directory cursors with the complete host replica", async () => {
    const storage = new MemoryStorage();
    const cache = new ReplicaCache(storage);
    cache.setHosts([SERVER_ID]);
    seedSession();
    await cache.flush();

    cache.writeDirectoryCheckpoint(SERVER_ID, {
      agents: { generation: "daemon-generation", afterSeq: 7 },
    });
    useSessionStore.getState().setAgents(SERVER_ID, (agents) => {
      const current = agents.get("agent-1");
      if (!current) throw new Error("Expected seeded agent");
      return new Map(agents).set("agent-1", { ...current, title: "Updated agent" });
    });
    await cache.flush();

    const reader = new ReplicaCache(storage);
    reader.setHosts([SERVER_ID]);
    await reader.restore();
    expect(reader.readDirectoryCheckpoint(SERVER_ID)).toEqual({
      agents: { generation: "daemon-generation", afterSeq: 7 },
    });
  });

  it("restores workspace change request checks beside the directory cursor", async () => {
    const githubRuntime = {
      featuresEnabled: true,
      pullRequest: {
        number: 824,
        url: "https://github.com/blank-dot-page/editor/pull/824",
        title: "Cut realistic editor typing latency by two thirds",
        state: "OPEN",
        baseRefName: "main",
        headRefName: "perf-editor-typing-latency",
        isMerged: false,
        checksStatus: "success" as const,
        checks: [
          {
            name: "Check",
            status: "success" as const,
            url: "https://github.com/blank-dot-page/editor/actions/runs/824",
          },
        ],
      },
      error: null,
    };
    const storage = new MemoryStorage();
    const writer = new ReplicaCache(storage);
    writer.setHosts([SERVER_ID]);
    seedSession();
    useSessionStore.getState().setWorkspaces(
      SERVER_ID,
      new Map([
        [
          "workspace-1",
          normalizeWorkspaceDescriptor({
            ...workspace(),
            forge: "github",
            githubRuntime,
          }),
        ],
      ]),
    );
    writer.writeDirectoryCheckpoint(SERVER_ID, {
      workspaces: { generation: "daemon-generation", afterSeq: 9 },
    });
    await writer.flush();

    useSessionStore.getState().clearSession(SERVER_ID);
    const reader = new ReplicaCache(storage);
    reader.setHosts([SERVER_ID]);
    await reader.restore();

    expect(
      useSessionStore.getState().sessions[SERVER_ID]?.workspaces.get("workspace-1")?.githubRuntime,
    ).toEqual(githubRuntime);
    expect(reader.readDirectoryCheckpoint(SERVER_ID)).toEqual({
      workspaces: { generation: "daemon-generation", afterSeq: 9 },
    });
  });

  it("restores every registered host directory before any host reconnects", async () => {
    const storage = new MemoryStorage();
    const writer = new ReplicaCache(storage);
    writer.setHosts(LRU_SERVER_IDS);
    for (const serverId of LRU_SERVER_IDS) seedTimeline(serverId, `cached-${serverId}`);
    await writer.flush();
    for (const serverId of LRU_SERVER_IDS) useSessionStore.getState().clearSession(serverId);

    const reader = new ReplicaCache(storage);
    reader.setHosts(LRU_SERVER_IDS);
    await reader.restore();

    for (const serverId of LRU_SERVER_IDS) {
      const session = useSessionStore.getState().sessions[serverId];
      expect(Array.from(session?.agents.keys() ?? [])).toEqual([`agent-${serverId}`]);
      expect(Array.from(session?.workspaces.keys() ?? [])).toEqual([`workspace-${serverId}`]);
      expect(session?.hasHydratedAgents).toBe(false);
      expect(session?.hasHydratedWorkspaces).toBe(false);
      expect(session?.hasWorkspaceDirectorySnapshot).toBe(true);
    }
  });

  it("evicts the least recently written host when the cache exceeds its byte budget", async () => {
    const storage = new MemoryStorage();
    const cache = new ReplicaCache(storage, { maxBytes: 7_000 });
    cache.setHosts(LRU_SERVER_IDS.slice(0, 2));
    seedTimeline("host-a", "A".repeat(1_200));
    seedTimeline("host-b", "B".repeat(1_200));
    await cache.flush();

    seedTimeline("host-a", "A".repeat(1_201));
    await cache.flush();

    cache.setHosts(LRU_SERVER_IDS);
    seedTimeline("host-c", "C".repeat(1_200));
    await cache.flush();

    for (const serverId of LRU_SERVER_IDS) {
      useSessionStore.getState().clearSession(serverId);
    }
    const reader = new ReplicaCache(storage, { maxBytes: 7_000 });
    reader.setHosts(LRU_SERVER_IDS);
    await reader.restore();

    expect(Object.keys(useSessionStore.getState().sessions).sort()).toEqual(["host-a", "host-c"]);
  });

  it.each([5, 6])("rejects and clears version %s coverage before overwriting it on flush", async (version) => {
    const storage = new MemoryStorage();
    storage.values.set(
      "@omp-desktop:replica-cache",
      JSON.stringify({
        version,
        hosts: [
          {
            serverId: SERVER_ID,
            agents: [],
            workspaces: [],
            projects: [],
            emptyProjects: [],
            timeline: {
              agentId: "agent-1",
              items: [{
                id: "local-snapshot",
                kind: "user_message",
                clientMessageId: "local-snapshot",
                rewindStatus: "unavailable",
                text: "/ui-attachment-save durable-ui-snapshot",
                timestamp: "2026-11-10T11:00:00.000Z",
                timelineCursor: { epoch: "persisted-omp:agent-1", seq: 1 },
              }],
              range: { epoch: "persisted-omp:agent-1", startSeq: 1, endSeq: 1, contentVersion: 0 },
              hasOlder: false,
            },
          },
        ],
      }),
    );
    const cache = new ReplicaCache(storage);
    cache.setHosts([SERVER_ID]);

    await cache.restore();
    expect(storage.values.has("@omp-desktop:replica-cache")).toBe(false);
    await cache.flush();

    expect(useSessionStore.getState().sessions[SERVER_ID]).toBeUndefined();
    expect(JSON.parse(storage.values.get("@omp-desktop:replica-cache") ?? "null").hosts).toEqual([]);

    // Rejection removes the stale authoritative range, so the normal canonical
    // consumer must apply the complete native row instead of discarding it.
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const session = useSessionStore.getState().sessions[SERVER_ID];
    const attachment = {
      type: "text" as const,
      mimeType: "text/plain" as const,
      title: "Persistent external text",
      text: "Full external resource snapshot\nSecond line survives source removal.\nSearch: durable-query-20261110",
      externalResource: {
        provider: "ui-smoke/external",
        providerLabel: "External snapshot demo",
        resourceType: "document",
        id: "resource",
        identifier: "DEMO-42",
        title: "Persistent external text",
        url: "https://example.com/resource/42",
      },
    };
    const hydrated = processTimelineResponse({
      payload: {
        agentId: "agent-1",
        direction: "tail",
        projection: "projected",
        reset: false,
        epoch: "persisted-omp:agent-1",
        window: { minSeq: 1, maxSeq: 1, nextSeq: 2 },
        startCursor: { seq: 1 },
        endCursor: { seq: 1 },
        contentVersion: 0,
        entries: [{
          provider: "omp",
          item: {
            type: "user_message",
            clientMessageId: "local-snapshot",
            rewindStatus: "unavailable",
            text: "/ui-attachment-save durable-ui-snapshot",
            attachments: [attachment],
          },
          timestamp: "2026-11-10T11:00:00.000Z",
          seqStart: 1,
          seqEnd: 1,
          sourceSeqRanges: [{ startSeq: 1, endSeq: 1 }],
          collapsed: [],
        }],
        hasOlder: false,
        hasNewer: false,
        error: null,
      },
      currentTail: session?.agentStreamTail.get("agent-1") ?? [],
      currentHead: session?.agentStreamHead.get("agent-1") ?? [],
      currentCursor: session?.agentTimelineCursor.get("agent-1"),
      isInitializing: true,
      hasActiveInitDeferred: true,
      initRequestDirection: "tail",
      sendingClientMessageIds: [],
    });
    expect(hydrated.commit).toBe("apply");
    expect(hydrated.tail).toHaveLength(1);
    expect(hydrated.tail[0]).toMatchObject({
      kind: "user_message",
      text: "/ui-attachment-save durable-ui-snapshot",
      attachments: [attachment],
    });
  });
});
