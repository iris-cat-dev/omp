import {
  agent,
  PROTOCOL_VERSION,
  type LoadSessionRequest,
  type NewSessionRequest,
  type SessionConfigOption,
  type SessionNotification,
} from "@agentclientprotocol/sdk";
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createDaemonTestContext } from "../test-utils/daemon-test-context.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { ensureAgentLoaded } from "./agent-loading.js";
import { AgentManager } from "./agent-manager.js";
import { buildStoredAgentPayload } from "./agent-projections.js";
import { AgentStorage } from "./agent-storage.js";
import type { AgentStreamEvent, ComposerPredictionGenerator } from "./agent-sdk-types.js";
import {
  listAgyModels,
  openAcpProcess,
  resolveAgyExecutable,
} from "./providers/antigravity/acp-process.js";
import { AntigravityAgentClient } from "./providers/antigravity/agent.js";
import { ProviderSnapshotManager } from "./provider-snapshot-manager.js";

vi.mock("./providers/antigravity/acp-process.js", () => ({
  listAgyModels: vi.fn(),
  openAcpProcess: vi.fn(),
  resolveAgyExecutable: vi.fn(),
}));

const AGENT_ID = "00000000-0000-4000-8000-000000000311";
const NATIVE_SESSION_ID = "antigravity-native-session";
const DEFAULT_OPTIONS: SessionConfigOption[] = [
  {
    id: "model",
    name: "Model",
    type: "select",
    currentValue: "gemini-4-neon",
    options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
  },
];
const WORKSPACE = { workspaceId: "workspace-antigravity" };
const MCP_REJECTION = new Error(
  "Configure MCP servers in the Antigravity CLI on this host for Antigravity sessions.",
);
const logger = createTestLogger();
const requests: Array<["session/new", NewSessionRequest] | ["session/load", LoadSessionRequest]> =
  [];
const processSignals: AbortSignal[] = [];

let root: string;
let agentManager: AgentManager;
let agentStorage: AgentStorage;

function openManager() {
  agentStorage = new AgentStorage(join(root, "agents"), logger);
  agentManager = new AgentManager({
    clients: { antigravity: new AntigravityAgentClient() },
    registry: agentStorage,
    logger,
    mcpBaseUrl: "http://127.0.0.1:6767/mcp/agents",
    paseoToolsEnabled: true,
  });
}

async function closeAgentAndFlush() {
  if (agentManager.getAgent(AGENT_ID)?.session) await agentManager.closeAgent(AGENT_ID);
  await agentManager.flush();
  await agentStorage.flush();
}

function openAntigravityDaemon({ preserveState = false } = {}) {
  return createDaemonTestContext({
    ...(preserveState
      ? { paseoHomeRoot: join(root, "daemon"), staticDir: join(root, "static"), cleanup: false }
      : {}),
    agentClients: { antigravity: new AntigravityAgentClient() },
    mcpEnabled: false,
    // These providers are not exercised and do not need a built OMP SDK.
    providerOverrides: {
      omp: { ompBackend: "cli", enabled: false },
      pi: { ompBackend: "cli", enabled: false },
      codex: { ompBackend: "cli", enabled: false },
    },
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  requests.length = 0;
  processSignals.length = 0;
  root = await mkdtemp(join(tmpdir(), "agent-manager-antigravity-"));
  openManager();
  vi.mocked(resolveAgyExecutable).mockResolvedValue(join(root, "unused-agy-executable"));
  vi.mocked(listAgyModels).mockResolvedValue({
    stdout: [
      "gemini-4-neon-high\tGemini 4 Neon (High)",
      "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
      "gemini-4-neon-low\tGemini 4 Neon (Low)",
      "claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)",
    ].join("\n"),
    stderr: "Fetching available models...\n",
    exitCode: 0,
  });
  vi.mocked(openAcpProcess).mockImplementation(async ({ app }) => {
    const peer = agent()
      .onRequest("initialize", () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
      }))
      .onRequest("session/new", ({ params }) => {
        requests.push(["session/new", params]);
        return { sessionId: NATIVE_SESSION_ID, configOptions: DEFAULT_OPTIONS };
      })
      .onRequest("session/load", async ({ params, client }) => {
        requests.push(["session/load", params]);
        await client.notify("session/update", {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "user_message_chunk",
            content: { type: "text", text: "Saved Antigravity message" },
          },
        });
        return { configOptions: DEFAULT_OPTIONS };
      })
      .onRequest("session/prompt", async ({ params, client }) => {
        await client.notify("session/update", {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Continued the original conversation" },
          },
        });
        return { stopReason: "end_turn" };
      });
    const connection = app.connect(peer);
    processSignals.push(connection.signal);
    // Keep protocol negotiation and requests real while replacing only the CLI process boundary.
    const initialization = await connection.agent.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
    });
    return { connection, initialization, close: async () => connection.close() };
  });
});

afterEach(async () => {
  try {
    await closeAgentAndFlush();
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test.each(["standard", "team", "reviewer", "worker"] as const)(
  "filters and shares lazy Antigravity composer predictions: %s",
  async (role) => {
    const session = await new AntigravityAgentClient().createSession(
      {
        provider: "antigravity",
        cwd: root,
        featureValues: { workflow_mode: role === "team" ? "team" : "standard" },
      },
      role === "standard"
        ? undefined
        : {
            desktopTeam: {
              available: true,
              worker: role === "team" ? undefined : { readOnly: role === "reviewer" },
              tools: { tools: new Map(), getTool: vi.fn(), executeTool: vi.fn() },
            },
          },
    );
    const completed: Extract<AgentStreamEvent, { type: "turn_completed" }>[] = [];
    session.subscribe((event) => {
      if (event.type === "turn_completed") completed.push(event);
    });
    const pending = Promise.withResolvers<string>();
    const generate = vi.fn<ComposerPredictionGenerator>(() => pending.promise);
    try {
      await expect(session.predictNextMessage!(undefined, generate)).resolves.toBeNull();
      await session.run("Run checks", { desktopTeamBrief: "Private Team context" });
      const turnId = completed[0]?.turnId;
      if (!turnId) throw new Error("Missing completed turn");
      if (role === "worker" || role === "reviewer") {
        expect(completed[0]?.composerPrediction).toBeUndefined();
        await expect(session.predictNextMessage!(undefined, generate)).resolves.toBeNull();
        expect(generate).not.toHaveBeenCalled();
        return;
      }
      expect(completed[0]?.composerPrediction).toBe(true);
      await expect(session.predictNextMessage!()).resolves.toBeNull();
      await expect(session.predictNextMessage!({ turnId: "other" }, generate)).resolves.toBeNull();
      await expect(
        session.predictNextMessage!({ excludeTurnId: turnId }, generate),
      ).resolves.toBeNull();
      expect(generate).not.toHaveBeenCalled();
      const current = session.predictNextMessage!(undefined, generate);
      const pinned = session.predictNextMessage!({ turnId }, generate);
      expect(generate).toHaveBeenCalledWith({
        user: "Run checks",
        assistant: "Continued the original conversation",
        signal: expect.any(AbortSignal),
      });
      pending.resolve("Explain the result");
      const result = { turnId, text: "Explain the result" };
      await expect(current).resolves.toEqual(result);
      await expect(pinned).resolves.toEqual(result);
      await expect(session.predictNextMessage!(undefined, generate)).resolves.toEqual(result);
      expect(generate).toHaveBeenCalledOnce();
    } finally {
      await session.close();
    }
  },
);

test("never generates a prediction for an Antigravity history reader", async () => {
  const session = await new AntigravityAgentClient().resumeSession(
    { provider: "antigravity", sessionId: NATIVE_SESSION_ID },
    { cwd: root },
    undefined,
    { purpose: "history" },
  );
  const generate = vi.fn<ComposerPredictionGenerator>();
  try {
    await expect(session.predictNextMessage!(undefined, generate)).resolves.toBeNull();
    expect(generate).not.toHaveBeenCalled();
  } finally {
    await session.close();
  }
});

test.each(["turn", "close"])("aborts an Antigravity prediction on %s", async (action) => {
  const session = await new AntigravityAgentClient().createSession({
    provider: "antigravity",
    cwd: root,
  });
  const pending = Promise.withResolvers<string>();
  const generate = vi.fn<ComposerPredictionGenerator>(() => pending.promise);
  try {
    await session.run("Run checks");
    const prediction = session.predictNextMessage!(undefined, generate);
    if (action === "turn") await session.run("  ");
    else await session.close();
    expect(generate.mock.calls[0]?.[0].signal.aborted).toBe(true);
    pending.resolve("Stale suggestion");
    await expect(prediction).resolves.toBeNull();
    await expect(session.predictNextMessage!(undefined, generate)).resolves.toBeNull();
    expect(generate).toHaveBeenCalledOnce();
  } finally {
    await session.close();
  }
});

test("creates and restores the same Antigravity session without the daemon MCP server", async () => {
  const created = await agentManager.createAgent(
    { provider: "antigravity", cwd: root },
    AGENT_ID,
    WORKSPACE,
  );
  const liveSession = {
    id: AGENT_ID,
    lifecycle: "idle",
    runtimeInfo: { sessionId: NATIVE_SESSION_ID },
    persistence: { provider: "antigravity", sessionId: NATIVE_SESSION_ID },
  };
  expect(created).toMatchObject(liveSession);

  await closeAgentAndFlush();
  openManager();
  const saved = await agentStorage.get(AGENT_ID);
  expect(saved).toMatchObject({ lastStatus: "closed", persistence: liveSession.persistence });
  expect(saved?.config?.mcpServers).toBeUndefined();

  const restored = await ensureAgentLoaded(AGENT_ID, { agentManager, agentStorage, logger });
  expect(restored).toMatchObject(liveSession);
  expect(requests).toEqual([
    ["session/new", { cwd: root, mcpServers: [] }],
    ["session/load", { cwd: root, mcpServers: [], sessionId: NATIVE_SESSION_ID }],
  ]);
});

test("retires an idle Antigravity process and sends the next prompt to the same session", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const created = await agentManager.createAgent(
      { provider: "antigravity", cwd: root },
      AGENT_ID,
      WORKSPACE,
    );
    await vi.advanceTimersByTimeAsync(created.updatedAt.getTime() - Date.now() + 5 * 60_000 - 1);
    expect(processSignals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await agentManager.flush();
    expect(processSignals[0]?.aborted).toBe(true);
    expect(agentManager.getAgent(AGENT_ID)).toBeNull();
    expect((await agentStorage.get(AGENT_ID))?.archivedAt).toBeFalsy();

    const restored = await ensureAgentLoaded(AGENT_ID, { agentManager, agentStorage, logger });
    expect(restored.persistence?.sessionId).toBe(NATIVE_SESSION_ID);
    expect(requests.map(([method]) => method)).toEqual(["session/new", "session/load"]);
    expect(processSignals[1]?.aborted).toBe(false);
    const run = agentManager.runAgent(AGENT_ID, "Continue the original conversation");
    await expect(run).resolves.toMatchObject({ finalText: "Continued the original conversation" });
  } finally {
    vi.useRealTimers();
  }
});

test("closes the archived history process and serves additional history reads without reopening", async () => {
  await agentManager.createAgent({ provider: "antigravity", cwd: root }, AGENT_ID, WORKSPACE);
  await agentManager.archiveAgent(AGENT_ID);
  const saved = await agentStorage.get(AGENT_ID);
  if (!saved?.archivedAt) throw new Error("Expected an archived conversation");

  const ctx = await openAntigravityDaemon();
  try {
    const daemon = ctx.daemon.daemon;
    await daemon.agentStorage.upsert(saved);
    const fetchHistory = () => ctx.client.fetchAgentTimeline(AGENT_ID, { direction: "tail" });
    const pages = await Promise.all([fetchHistory(), fetchHistory()]);
    for (const page of pages) {
      expect(page.error).toBeNull();
      expect(page.agent).toMatchObject({ id: AGENT_ID, archivedAt: saved.archivedAt });
      expect(page.entries.map(({ item }) => item)).toEqual([
        expect.objectContaining({ type: "user_message", text: "Saved Antigravity message" }),
      ]);
    }
    expect(processSignals[1]?.aborted).toBe(true);
    expect(daemon.agentManager.getAgent(AGENT_ID)).toBeNull();
    expect((await fetchHistory()).entries).toEqual(pages[0].entries);
    expect(await ctx.client.listAgentTimelinePrompts(AGENT_ID)).toMatchObject({
      error: null,
      prompts: [expect.objectContaining({ preview: "Saved Antigravity message" })],
    });
    expect(requests.map(([method]) => method)).toEqual(["session/new", "session/load"]);

    const resumed = await ctx.client.runAgent(AGENT_ID, "Continue after reading the archive");
    expect(resumed.status).toBe("idle");
    expect((await daemon.agentStorage.get(AGENT_ID))?.archivedAt).toBeNull();
    expect(processSignals[2]?.aborted).toBe(false);
    expect(requests.at(-1)).toEqual([
      "session/load",
      { cwd: root, mcpServers: [], sessionId: NATIVE_SESSION_ID },
    ]);
  } finally {
    await ctx.cleanup();
  }
});

test("opening a cold Antigravity timeline restores and shows the original conversation", async () => {
  await agentManager.createAgent({ provider: "antigravity", cwd: root }, AGENT_ID, WORKSPACE);
  await closeAgentAndFlush();
  const saved = await agentStorage.get(AGENT_ID);
  if (!saved) throw new Error("Expected a saved conversation");

  const ctx = await openAntigravityDaemon();
  try {
    await ctx.daemon.daemon.agentStorage.upsert(saved);
    const pages = await Promise.all([
      ctx.client.fetchAgentTimeline(AGENT_ID, { direction: "tail" }),
      ctx.client.fetchAgentTimeline(AGENT_ID, { direction: "tail" }),
    ]);
    for (const page of pages) {
      expect(page.error).toBeNull();
      expect(page.agent?.id).toBe(AGENT_ID);
      expect(page.entries.map(({ item }) => item)).toEqual([
        expect.objectContaining({ type: "user_message", text: "Saved Antigravity message" }),
      ]);
    }
    expect(requests).toEqual([
      ["session/new", { cwd: root, mcpServers: [] }],
      ["session/load", { cwd: root, mcpServers: [], sessionId: NATIVE_SESSION_ID }],
    ]);
  } finally {
    await ctx.cleanup();
  }
});

const subagentWorkflows = [
  { name: "Standard", initial: "standard" },
  { name: "Team Lead", initial: "team" },
  { name: "Standard → Team", initial: "standard", switchTo: "team" },
  { name: "Team → Standard", initial: "team", switchTo: "standard" },
] as const;

test.each(subagentWorkflows)("$name: live and restored native subagents", async (workflow) => {
  const parentId = "b110db5e-9547-4054-9fbb-349825808717";
  const firstId = "0069a472-200f-4c14-aba7-3f3812db2350";
  const secondId = "33255b37-cf83-46dc-aad1-74c2347e94b0";
  const ignoredId = "e7447067-840a-4c54-89bd-b263af3582c4";
  const unrelatedId = "f567158a-7d89-4b72-9b42-6b21be128ab6";
  const timestamp = "2026-12-02T12:00:00Z";
  async function append(id: string, rows: Record<string, unknown>[]) {
    const folder = join(
      root,
      ".gemini",
      "antigravity-cli",
      "brain",
      id,
      ".system_generated",
      "logs",
    );
    await mkdir(folder, { recursive: true });
    await appendFile(
      join(folder, "transcript.jsonl"),
      rows
        .map((row) => JSON.stringify({ status: "DONE", created_at: timestamp, ...row }) + "\n")
        .join(""),
    );
  }
  const linked = {
    step_index: 0,
    type: "SYSTEM_MESSAGE",
    content: `<SYSTEM_MESSAGE>\n[Message] timestamp=${timestamp} sender=${parentId} priority=MESSAGE_PRIORITY_HIGH content=Start work\n</SYSTEM_MESSAGE>`,
  };
  const creation = (conversationId: string) =>
    `Created the following subagent:\n${JSON.stringify({ conversationId, logAbsoluteUri: "file:///not-used" })}`;
  vi.mocked(openAcpProcess).mockImplementation(async ({ app }) => {
    const peer = agent()
      .onRequest("initialize", () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
      }))
      .onRequest("session/new", () => ({ sessionId: parentId, configOptions: DEFAULT_OPTIONS }))
      .onRequest("session/load", () => ({ configOptions: DEFAULT_OPTIONS }))
      .onRequest("session/prompt", async ({ params, client }) => {
        await append(parentId, [
          {
            step_index: 1,
            type: "PLANNER_RESPONSE",
            tool_calls: [
              { name: "invoke_subagent", args: { Role: '"First"', TypeName: '"research"' } },
              { name: "run_command" },
              { name: "invoke_subagent", args: { Role: '"Second"', TypeName: '"self"' } },
              { name: "invoke_subagent", args: { Role: '"Unrelated"' } },
            ],
          },
          { step_index: 2, type: "GENERIC", content: creation(firstId) },
          { step_index: 3, type: "GENERIC", content: creation(ignoredId) },
          { step_index: 4, type: "GENERIC", content: creation(secondId) },
          { step_index: 5, type: "GENERIC", content: creation(unrelatedId) },
        ]);
        await append(firstId, [linked]);
        await append(secondId, [linked]);
        await append(unrelatedId, [
          { step_index: 0, type: "USER_INPUT", content: "An unrelated conversation" },
          { ...linked, step_index: 1 },
          { step_index: 2, type: "PLANNER_RESPONSE", content: "Do not expose this journal." },
        ]);
        await client.notify("session/update", {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "dispatch-1",
            title: "Run invoke_subagent",
            rawInput: { Role: "First", TypeName: "research" },
          },
        });
        await client.notify("session/update", {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "dispatch-1",
            status: "completed",
            rawOutput: { conversationId: firstId, logAbsoluteUri: "file:///not-used" },
          },
        });
        return { stopReason: "end_turn" };
      });
    const connection = app.connect(peer);
    const initialization = await connection.agent.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
    });
    return { connection, initialization, close: async () => connection.close() };
  });

  vi.stubEnv(process.platform === "win32" ? "USERPROFILE" : "HOME", root);
  try {
    const ctx = await openAntigravityDaemon({ preserveState: true });
    try {
      const manager = ctx.daemon.daemon.agentManager;
      const { workspace, error } = await ctx.client.createWorkspace({
        source: { kind: "directory", path: root },
      });
      if (!workspace) throw new Error(error ?? "Expected an Antigravity workspace");
      await manager.createAgent(
        {
          provider: "antigravity",
          cwd: root,
          featureValues: { workflow_mode: workflow.initial },
        },
        AGENT_ID,
        { workspaceId: workspace.id, sourceKind: "user", persistSession: true },
      );
      const mode = "switchTo" in workflow ? workflow.switchTo : workflow.initial;
      if (mode !== workflow.initial) {
        await manager.trySetOmpWorkflow(AGENT_ID, { workflow_mode: mode }, { allowTeam: true });
      }
      expect(manager.getAgent(AGENT_ID)?.features).toContainEqual(
        expect.objectContaining({ id: "workflow_mode", value: mode }),
      );
      expect(await ctx.client.runAgent(AGENT_ID, "Delegate two tasks")).toMatchObject({
        status: "idle",
      });
      const list = () => ctx.client.listProviderSubagents(AGENT_ID);
      await vi.waitFor(async () => {
        const { subagents } = await list();
        expect(subagents).toHaveLength(2);
        expect(subagents).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: firstId,
              description: "First",
              title: "research",
              status: "running",
            }),
            expect.objectContaining({
              id: secondId,
              description: "Second",
              title: "self",
              status: "running",
            }),
          ]),
        );
      }, 6_000);
      await append(firstId, [
        {
          step_index: 1,
          type: "PLANNER_RESPONSE",
          thinking: "Checking the project",
          content: "Starting checks.",
          tool_calls: [{ name: "run_command", args: { CommandLine: '"npm test"' } }],
        },
        { step_index: 2, type: "GENERIC", content: "The tests passed." },
      ]);
      const fetchFirst = () => ctx.client.fetchProviderSubagentTimeline(AGENT_ID, firstId);
      await vi.waitFor(async () => {
        expect((await fetchFirst()).rows.map(({ item }) => item)).toEqual([
          expect.objectContaining({ type: "reasoning", text: "Checking the project" }),
          expect.objectContaining({ type: "assistant_message", text: "Starting checks." }),
          expect.objectContaining({
            type: "tool_call",
            status: "completed",
            detail: { type: "shell", command: "npm test", output: "The tests passed." },
          }),
        ]);
      }, 6_000);
      expect((await list()).subagents.map((row) => row.status)).toEqual(["running", "running"]);
      await append(firstId, [
        { step_index: 3, type: "PLANNER_RESPONSE", content: "First task finished." },
      ]);
      await append(parentId, [
        {
          step_index: 6,
          type: "SYSTEM_MESSAGE",
          content: `[Message] timestamp=${timestamp} sender=system priority=MESSAGE_PRIORITY_HIGH content=The subagent Second (self) with id "${secondId}" encountered an error and has either stopped or failed to start execution: native failure`,
        },
      ]);
      await vi.waitFor(async () => {
        expect(
          Object.fromEntries((await list()).subagents.map(({ id, status }) => [id, status])),
        ).toEqual({
          [firstId]: "completed",
          [secondId]: "failed",
        });
      }, 6_000);
    } finally {
      await ctx.cleanup();
    }
    const cold = await openAntigravityDaemon({ preserveState: true });
    try {
      const { subagents } = await cold.client.listProviderSubagents(AGENT_ID);
      expect(subagents.map(({ id, status }) => ({ id, status }))).toEqual([
        { id: firstId, status: "completed" },
        { id: secondId, status: "failed" },
      ]);
      const first = await cold.client.fetchProviderSubagentTimeline(AGENT_ID, firstId);
      expect(first.rows.map(({ item }) => item)).toContainEqual(
        expect.objectContaining({ type: "assistant_message", text: "First task finished." }),
      );
      const second = await cold.client.fetchProviderSubagentTimeline(AGENT_ID, secondId);
      expect(second.rows.map(({ item }) => item)).toEqual([
        { type: "error", message: "native failure" },
      ]);
    } finally {
      await cold.cleanup();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

const MISSING_TOOL_RESULT = "Antigravity did not report a tool result.";
test.each([
  { source: "live end_turn", stopReason: "end_turn", unfinished: ["failed", MISSING_TOOL_RESULT] },
  {
    source: "live max_tokens",
    stopReason: "max_tokens",
    unfinished: ["failed", MISSING_TOOL_RESULT],
  },
  { source: "live cancelled", stopReason: "cancelled", unfinished: ["canceled", null] },
  {
    source: "live refusal",
    stopReason: "refusal",
    unfinished: ["failed", "Antigravity refused this request."],
  },
  { source: "cold replay", stopReason: null, unfinished: ["running", null] },
] as const)(
  "settles an Antigravity text question according to the turn outcome in $source",
  async ({ stopReason, unfinished }) => {
    const question = "Which checks should I run?\n[1] Unit tests\n[2] Typecheck";
    const prompt = "Ask me which checks to run";
    const updates: SessionNotification["update"][] = [
      {
        sessionUpdate: "tool_call",
        toolCallId: "question",
        title: "Run ask_question",
        status: "in_progress",
      },
      {
        sessionUpdate: "tool_call",
        toolCallId: "failed-question",
        name: "ask_question",
        title: "Failed question",
      },
      {
        sessionUpdate: "tool_call",
        toolCallId: "read",
        title: "Read file",
      },
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: question },
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "failed-question",
        status: "failed",
      },
      {
        sessionUpdate: "tool_call",
        toolCallId: "question-without-text",
        name: "ask_question",
        title: "Question without text",
      },
    ];
    vi.mocked(openAcpProcess).mockImplementation(async ({ app }) => {
      const peer = agent()
        .onRequest("initialize", () => ({
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: { loadSession: true },
        }))
        .onRequest("session/new", () => ({
          sessionId: NATIVE_SESSION_ID,
          configOptions: DEFAULT_OPTIONS,
        }))
        .onRequest("session/prompt", async ({ params, client }) => {
          for (const update of updates) {
            await client.notify("session/update", { sessionId: params.sessionId, update });
          }
          return { stopReason: stopReason ?? "end_turn" };
        })
        .onRequest("session/load", async ({ params, client }) => {
          for (const update of [
            { sessionUpdate: "user_message_chunk", content: { type: "text", text: prompt } },
            ...updates,
            { sessionUpdate: "user_message_chunk", content: { type: "text", text: "1" } },
            {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "Running tests." },
            },
          ] satisfies SessionNotification["update"][]) {
            await client.notify("session/update", { sessionId: params.sessionId, update });
          }
          return {};
        });
      const connection = app.connect(peer);
      const initialization = await connection.agent.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
      });
      return { connection, initialization, close: async () => connection.close() };
    });

    const config = { provider: "antigravity", cwd: root, modeId: "cli-permissions" } as const;
    const ctx = await openAntigravityDaemon();
    try {
      if (stopReason) {
        await ctx.daemon.daemon.agentManager.createAgent(config, AGENT_ID, WORKSPACE);
        expect(await ctx.client.runAgent(AGENT_ID, prompt)).toMatchObject({
          status: stopReason === "refusal" ? "error" : "idle",
          canceled: stopReason === "cancelled",
        });
      } else {
        await agentManager.createAgent(config, AGENT_ID, WORKSPACE);
        await closeAgentAndFlush();
        const saved = await agentStorage.get(AGENT_ID);
        if (!saved) throw new Error("Expected a saved conversation");
        await ctx.daemon.daemon.agentStorage.upsert(saved);
      }
      const page = await ctx.client.fetchAgentTimeline(AGENT_ID, { direction: "tail" });
      expect(page.error).toBeNull();
      expect(page.entries.map(({ item }) => item)).toContainEqual(
        expect.objectContaining({ type: "assistant_message", text: question }),
      );
      const tools = page.entries.flatMap(({ item }) => (item.type === "tool_call" ? [item] : []));
      expect(tools.map(({ name, status, error }) => [name, status, error])).toEqual([
        [
          "Run ask_question",
          ...(stopReason === "end_turn" || stopReason === null ? ["completed", null] : unfinished),
        ],
        ["Failed question", "failed", "Antigravity reported that the tool failed"],
        ["Read file", ...unfinished],
        ["Question without text", ...unfinished],
      ]);
    } finally {
      await ctx.cleanup();
    }
  },
);

test.each([true, false])(
  "keeps the selected effort (options in reply: %s)",
  async (returnsOptions) => {
    const options = (currentValue: string): SessionConfigOption[] => [
      {
        id: "thought_level",
        category: "thought_level",
        name: "Thinking",
        type: "select",
        currentValue,
        options: [
          { value: "high", name: "High" },
          { value: "low", name: "Low" },
        ],
      },
    ];
    vi.mocked(openAcpProcess).mockImplementationOnce(async ({ app }) => {
      const peer = agent()
        .onRequest("initialize", () => ({ protocolVersion: PROTOCOL_VERSION }))
        .onRequest("session/new", async ({ client }) => {
          await client.notify("session/update", {
            sessionId: NATIVE_SESSION_ID,
            update: { sessionUpdate: "config_option_update", configOptions: options("high") },
          });
          return {
            sessionId: NATIVE_SESSION_ID,
            ...(returnsOptions ? { configOptions: options("high") } : {}),
          };
        })
        .onRequest("session/set_config_option", ({ params }) => ({
          configOptions: options(String(params.value)),
        }));
      const connection = app.connect(peer);
      const initialization = await connection.agent.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
      });
      return { connection, initialization, close: async () => connection.close() };
    });

    const session = await new AntigravityAgentClient().createSession({
      provider: "antigravity",
      cwd: root,
      thinkingOptionId: "low",
    });
    try {
      expect(session.features).toContainEqual(
        expect.objectContaining({ id: "thinking", value: "low" }),
      );
    } finally {
      await session.close();
    }
  },
);

test("retains model controls while unloaded and restores the saved selection on load and reconnect", async () => {
  const carbon = "gemini-4-carbon";
  const neon = "gemini-4-neon";
  const configOptions = (model: string, thinking: string): SessionConfigOption[] => [
    {
      id: "model",
      category: "model",
      name: "Model",
      type: "select",
      currentValue: model,
      options: [
        { value: neon, name: "Gemini 4 Neon" },
        { value: carbon, name: "Gemini 4 Carbon" },
      ],
    },
    {
      id: "thought_level",
      category: "thought_level",
      name: "Thinking",
      type: "select",
      currentValue: thinking,
      options: [
        { value: "high", name: "High" },
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
      ],
    },
  ];
  const loader = vi.fn();
  const promptSelection = vi.fn();
  vi.mocked(openAcpProcess).mockImplementation(async ({ app }) => {
    let model = neon;
    let thinking = "high";
    const peer = agent()
      .onRequest("initialize", () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
      }))
      .onRequest("session/new", () => ({
        sessionId: NATIVE_SESSION_ID,
        configOptions: configOptions(model, thinking),
      }))
      .onRequest("session/load", () => {
        loader("load");
        return { configOptions: configOptions(model, thinking) };
      })
      .onRequest("session/resume", async ({ params, client }) => {
        loader("resume");
        await client.notify("session/update", {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "config_option_update",
            configOptions: configOptions(model, thinking),
          },
        });
        return {};
      })
      .onRequest("session/set_config_option", ({ params }) => {
        if (params.configId === "model") model = String(params.value);
        if (params.configId === "thought_level") thinking = String(params.value);
        return { configOptions: configOptions(model, thinking) };
      })
      .onRequest("session/prompt", () => {
        promptSelection({ model, thinking });
        return { stopReason: "end_turn" };
      });
    const connection = app.connect(peer);
    const initialization = await connection.agent.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
    });
    return { connection, initialization, close: async () => connection.close() };
  });

  const ctx = await openAntigravityDaemon();
  try {
    await ctx.daemon.daemon.agentManager.createAgent(
      { provider: "antigravity", cwd: root, model: neon, thinkingOptionId: "high" },
      AGENT_ID,
      {},
    );
    await ctx.client.setAgentFeature(AGENT_ID, "model", carbon);
    await ctx.client.setAgentFeature(AGENT_ID, "thinking", "low");
    await ctx.client.unloadAgentRuntime(AGENT_ID);
    const stored = await ctx.daemon.daemon.agentStorage.get(AGENT_ID);
    if (!stored) throw new Error("Expected a saved conversation after unload");
    const coldControls = {
      model: carbon,
      effectiveThinkingOptionId: "low",
      runtimeRetention: { state: "unloaded" },
      features: expect.arrayContaining([
        expect.objectContaining({
          id: "model",
          value: carbon,
          options: expect.arrayContaining([
            expect.objectContaining({ id: carbon, label: "Gemini 4 Carbon" }),
          ]),
        }),
        expect.objectContaining({ id: "thinking", value: "low" }),
      ]),
    };
    expect.soft(buildStoredAgentPayload(stored, ["antigravity"])).toMatchObject(coldControls);
    const cold = await ctx.client.fetchAgent(AGENT_ID);
    expect(cold?.agent).toMatchObject(coldControls);

    await ctx.client.runAgent(AGENT_ID, "Restore the unloaded conversation");
    const loaded = await ctx.client.fetchAgent(AGENT_ID);
    expect(loaded?.agent.runtimeInfo).toMatchObject({ model: carbon, thinkingOptionId: "low" });

    // Exercise a live selection newer than the config used to open this session.
    await ctx.client.setAgentModel(AGENT_ID, neon);
    await ctx.client.setAgentThinkingOption(AGENT_ID, "medium");
    await ctx.client.setAgentMode(AGENT_ID, "auto-approval");
    await ctx.client.runAgent(AGENT_ID, "Continue");
    expect(loader.mock.calls).toEqual([["load"], ["resume"]]);
    expect(promptSelection.mock.calls).toEqual([
      [{ model: carbon, thinking: "low" }],
      [{ model: neon, thinking: "medium" }],
    ]);
  } finally {
    await ctx.cleanup();
  }
});

test.each([
  { name: "external", url: "https://external.example/mcp" },
  { name: "paseo", url: "http://external.example/mcp/agents" },
  { name: "paseo", url: "https://external.example/mcp/agents?callerAgentId=external" },
])("rejects the explicit $name MCP server on creation and recovery", async ({ name, url }) => {
  const config = { provider: "antigravity", cwd: root } as const;
  const mcpServers = { [name]: { type: "http", url } } as const;
  await expect(
    agentManager.createAgent({ ...config, mcpServers }, AGENT_ID, WORKSPACE),
  ).rejects.toThrow(MCP_REJECTION);
  expect(openAcpProcess).not.toHaveBeenCalled();

  await agentManager.createAgent(config, AGENT_ID, WORKSPACE);
  await closeAgentAndFlush();
  await agentStorage.updateRecord(AGENT_ID, (saved) => ({
    ...saved,
    config: { ...saved.config, mcpServers },
  }));

  openManager();
  vi.mocked(openAcpProcess).mockClear();
  await expect(ensureAgentLoaded(AGENT_ID, { agentManager, agentStorage, logger })).rejects.toThrow(
    MCP_REJECTION,
  );
  expect(openAcpProcess).not.toHaveBeenCalled();
});

test.each([
  "unknown model key MODEL_PLACEHOLDER_M532: model not found",
  "plan model not specified; you must specify a valid model",
])("restarts ACP after a fast executor failure: %s", async (detail) => {
  const healthyOptions: SessionConfigOption[] = [
    {
      id: "model",
      category: "model",
      name: "Model",
      type: "select",
      currentValue: "gemini-4-neon",
      options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
    },
    {
      id: "thought_level",
      category: "thought_level",
      name: "Thinking",
      type: "select",
      currentValue: "high",
      options: [{ value: "high", name: "High" }],
    },
  ];
  let spawns = 0;
  let closedFirst = false;
  vi.mocked(openAcpProcess).mockImplementation(async ({ app }) => {
    const spawnIndex = ++spawns;
    const peer = agent()
      .onRequest("initialize", () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
      }))
      .onRequest("session/new", () => ({
        sessionId: NATIVE_SESSION_ID,
        configOptions: [],
      }))
      .onRequest("session/resume", () => ({
        configOptions: healthyOptions,
      }))
      .onRequest("session/prompt", async ({ params, client }) => {
        if (spawnIndex === 1) {
          await client.notify("session/update", {
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: {
                type: "text",
                text: `\n⚠ failed to construct executor: ${detail}\n`,
              },
            },
          });
          return { stopReason: "end_turn" as const };
        }
        await client.notify("session/update", {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Recovered answer" },
          },
        });
        return { stopReason: "end_turn" as const };
      });
    const connection = app.connect(peer);
    const initialization = await connection.agent.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
    });
    return {
      connection,
      initialization,
      close: async () => {
        if (spawnIndex === 1) closedFirst = true;
        connection.close();
      },
    };
  });

  const session = await new AntigravityAgentClient().createSession({
    provider: "antigravity",
    cwd: root,
  });
  try {
    expect(session.features).toEqual([]);
    const result = await session.run("继续");
    expect(spawns).toBe(2);
    expect(closedFirst).toBe(true);
    expect(result.finalText).toBe("Recovered answer");
    expect(result.timeline).not.toContainEqual(
      expect.objectContaining({
        type: "assistant_message",
        text: expect.stringContaining(detail),
      }),
    );
    expect(session.features).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "model", value: "gemini-4-neon" }),
        expect.objectContaining({ id: "thinking", value: "high" }),
      ]),
    );
  } finally {
    await session.close();
  }
});

test.each(["late update", "reconnect", "still missing"])(
  "guards the first prompt when agy starts without the requested model: %s",
  async (recovery) => {
    const selections: string[] = [];
    let publishOptions!: () => Promise<void>;
    const neon = "gemini-4-neon-high";
    const carbon = "gemini-4-carbon-high";
    vi.mocked(openAcpProcess).mockImplementation(async ({ app }) => {
      let model = neon;
      const options = (): SessionConfigOption[] => [
        {
          type: "select",
          id: "model",
          name: "Model",
          currentValue: model,
          options: [neon, carbon, "gemini-4-carbon-low"].map((value) => ({ value, name: value })),
        },
      ];
      const peer = agent()
        .onRequest("initialize", () => ({
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: { loadSession: true },
        }))
        .onRequest("session/new", ({ client }) => {
          publishOptions = () =>
            client.notify("session/update", {
              sessionId: NATIVE_SESSION_ID,
              update: { sessionUpdate: "config_option_update", configOptions: options() },
            });
          return { sessionId: NATIVE_SESSION_ID };
        })
        .onRequest("session/load", ({ params }) => {
          expect(params.sessionId).toBe(NATIVE_SESSION_ID);
          return { configOptions: recovery === "reconnect" ? options() : [] };
        })
        .onRequest("session/set_config_option", ({ params }) => {
          model = String(params.value);
          return { configOptions: options() };
        })
        .onRequest("session/prompt", () => {
          selections.push(model);
          return { stopReason: "end_turn" };
        });
      const connection = app.connect(peer);
      const initialization = await connection.agent.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
      });
      return { connection, initialization, close: async () => connection.close() };
    });

    const session = await new AntigravityAgentClient().createSession({
      provider: "antigravity",
      cwd: root,
      model: "gemini-4-carbon",
      thinkingOptionId: "high",
    });
    try {
      if (recovery === "late update") await publishOptions();
      if (recovery === "still missing") {
        await expect(session.run("first")).rejects.toThrow(/network\/proxy/);
        expect(selections).toEqual([]);
        expect(openAcpProcess).toHaveBeenCalledTimes(2);
        return;
      }
      await session.run("first");
      await session.run("continue");
      // Neither successful prompt returned any assistant text.
      const generate = vi.fn<ComposerPredictionGenerator>();
      await expect(session.predictNextMessage!(undefined, generate)).resolves.toBeNull();
      expect(generate).not.toHaveBeenCalled();
      expect(selections).toEqual([carbon, carbon]);
      expect(openAcpProcess).toHaveBeenCalledTimes(recovery === "late update" ? 1 : 2);
    } finally {
      await session.close();
    }
  },
);

test("fails cleanly and drops poisoned process when unknown-model-key persists across retry", async () => {
  let spawns = 0;
  let closes = 0;
  vi.mocked(openAcpProcess).mockImplementation(async ({ app }) => {
    ++spawns;
    const peer = agent()
      .onRequest("initialize", () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
      }))
      .onRequest("session/new", () => ({ sessionId: NATIVE_SESSION_ID, configOptions: [] }))
      .onRequest("session/resume", () => ({ configOptions: [] }))
      .onRequest("session/prompt", async ({ params, client }) => {
        await client.notify("session/update", {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: "\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found\n",
            },
          },
        });
        return { stopReason: "end_turn" as const };
      });
    const connection = app.connect(peer);
    const initialization = await connection.agent.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
    });
    return {
      connection,
      initialization,
      close: async () => {
        closes += 1;
        connection.close();
      },
    };
  });

  const session = await new AntigravityAgentClient().createSession({
    provider: "antigravity",
    cwd: root,
  });
  try {
    await expect(session.run("继续")).rejects.toThrow(
      /failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found/,
    );
    expect(spawns).toBe(2);
    expect(closes).toBe(2);
  } finally {
    await session.close();
  }
});

test("does not replay mid-turn tool calls on unknown-model-key error, but resets process for the next turn", async () => {
  let spawns = 0;
  let toolCalls = 0;
  vi.mocked(openAcpProcess).mockImplementation(async ({ app }) => {
    const spawnIndex = ++spawns;
    const peer = agent()
      .onRequest("initialize", () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
      }))
      .onRequest("session/new", () => ({ sessionId: NATIVE_SESSION_ID }))
      .onRequest("session/resume", () => ({}))
      .onRequest("session/prompt", async ({ params, client }) => {
        if (spawnIndex === 1) {
          toolCalls += 1;
          await client.notify("session/update", {
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "tc-1",
              title: "Read file",
              kind: "read",
              status: "completed",
            },
          });
          await client.notify("session/update", {
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: {
                type: "text",
                text: "\n⚠ agent executor error: generating and executing: unknown model key MODEL_PLACEHOLDER_M533: model not found\n",
              },
            },
          });
          return { stopReason: "end_turn" as const };
        }
        await client.notify("session/update", {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Continued cleanly" },
          },
        });
        return { stopReason: "end_turn" as const };
      });
    const connection = app.connect(peer);
    const initialization = await connection.agent.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
    });
    return { connection, initialization, close: async () => connection.close() };
  });

  const session = await new AntigravityAgentClient().createSession({
    provider: "antigravity",
    cwd: root,
  });
  try {
    const first = await session.run("Run once");
    expect(toolCalls).toBe(1);
    expect(spawns).toBe(1);
    expect(first.finalText).toContain("MODEL_PLACEHOLDER_M533");
    const generate = vi.fn<ComposerPredictionGenerator>();
    await expect(session.predictNextMessage!(undefined, generate)).resolves.toBeNull();
    expect(generate).not.toHaveBeenCalled();

    const second = await session.run("继续");
    expect(spawns).toBe(2);
    expect(second.finalText).toBe("Continued cleanly");
  } finally {
    await session.close();
  }
});

test("preserves normal assistant responses starting with a warning symbol and keeps non-empty early config options", async () => {
  const options: SessionConfigOption[] = [
    {
      id: "model",
      category: "model",
      name: "Model",
      type: "select",
      currentValue: "gemini-4-neon",
      options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
    },
  ];
  vi.mocked(openAcpProcess).mockImplementationOnce(async ({ app }) => {
    const peer = agent()
      .onRequest("initialize", () => ({ protocolVersion: PROTOCOL_VERSION }))
      .onRequest("session/new", async ({ client }) => {
        await client.notify("session/update", {
          sessionId: NATIVE_SESSION_ID,
          update: { sessionUpdate: "config_option_update", configOptions: options },
        });
        return { sessionId: NATIVE_SESSION_ID, configOptions: [] };
      })
      .onRequest("session/prompt", async ({ params, client }) => {
        await client.notify("session/update", {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "⚠ Watch out for stale caches." },
          },
        });
        return { stopReason: "end_turn" as const };
      });
    const connection = app.connect(peer);
    const initialization = await connection.agent.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
    });
    return { connection, initialization, close: async () => connection.close() };
  });

  const session = await new AntigravityAgentClient().createSession({
    provider: "antigravity",
    cwd: root,
  });
  try {
    expect(session.features).toContainEqual(
      expect.objectContaining({ id: "model", value: "gemini-4-neon" }),
    );
    const result = await session.run("Check");
    expect(result.finalText).toBe("⚠ Watch out for stale caches.");
  } finally {
    await session.close();
  }
});

test("does not let mode-only configOptions hide model/thinking updates on session/new or session/load", async () => {
  const modeOnly: SessionConfigOption[] = [
    {
      id: "mode",
      category: "mode",
      name: "Mode",
      type: "select",
      currentValue: "default",
      options: [{ value: "default", name: "Default" }],
    },
  ];
  const withModel: SessionConfigOption[] = [
    {
      id: "model",
      category: "model",
      name: "Model",
      type: "select",
      currentValue: "gemini-4-neon",
      options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
    },
    ...modeOnly,
  ];
  vi.mocked(openAcpProcess).mockImplementation(async ({ app }) => {
    const peer = agent()
      .onRequest("initialize", () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
      }))
      .onRequest("session/new", async ({ client }) => {
        await client.notify("session/update", {
          sessionId: NATIVE_SESSION_ID,
          update: { sessionUpdate: "config_option_update", configOptions: withModel },
        });
        return { sessionId: NATIVE_SESSION_ID, configOptions: modeOnly };
      })
      .onRequest("session/load", async ({ params, client }) => {
        await client.notify("session/update", {
          sessionId: params.sessionId,
          update: { sessionUpdate: "config_option_update", configOptions: withModel },
        });
        return { configOptions: modeOnly };
      });
    const connection = app.connect(peer);
    const initialization = await connection.agent.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
    });
    return { connection, initialization, close: async () => connection.close() };
  });

  const client = new AntigravityAgentClient();
  const created = await client.createSession({ provider: "antigravity", cwd: root });
  try {
    expect(created.features).toContainEqual(
      expect.objectContaining({ id: "model", value: "gemini-4-neon" }),
    );
  } finally {
    await created.close();
  }

  const resumed = await client.resumeSession({
    provider: "antigravity",
    sessionId: NATIVE_SESSION_ID,
    metadata: { cwd: root },
  });
  try {
    expect(resumed.features).toContainEqual(
      expect.objectContaining({ id: "model", value: "gemini-4-neon" }),
    );
  } finally {
    await resumed.close();
  }
});

test("falls back to legacy ACP models field and session/set_model when configOptions omits model", async () => {
  const setModelCalls: Array<{ sessionId: string; modelId: string }> = [];
  vi.mocked(openAcpProcess).mockImplementationOnce(async ({ app }) => {
    const peer = agent()
      .onRequest("initialize", () => ({ protocolVersion: PROTOCOL_VERSION }))
      .onRequest("session/new", () => ({
        sessionId: NATIVE_SESSION_ID,
        configOptions: [
          {
            id: "mode",
            category: "mode",
            name: "Mode",
            type: "select",
            currentValue: "default",
            options: [{ value: "default", name: "Default" }],
          },
        ],
        models: {
          currentModelId: "gemini-3-pro",
          availableModels: [
            { modelId: "gemini-3-pro", name: "Gemini 3 Pro" },
            { modelId: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
          ],
        },
      }))
      .onRequest(
        "session/set_model",
        (raw) => raw as { sessionId: string; modelId: string },
        ({ params }) => {
          setModelCalls.push(params);
          return {};
        },
      );
    const connection = app.connect(peer);
    const initialization = await connection.agent.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
    });
    return { connection, initialization, close: async () => connection.close() };
  });

  const session = await new AntigravityAgentClient().createSession({
    provider: "antigravity",
    cwd: root,
  });
  try {
    expect(session.features).toContainEqual(
      expect.objectContaining({
        id: "model",
        value: "gemini-3-pro",
        options: [
          { id: "gemini-3-pro", label: "Gemini 3 Pro", description: undefined },
          { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", description: undefined },
        ],
      }),
    );
    await session.setFeature?.("model", "claude-sonnet-4-6");
    expect(setModelCalls).toEqual([{ sessionId: NATIVE_SESSION_ID, modelId: "claude-sonnet-4-6" }]);
    expect(session.features).toContainEqual(
      expect.objectContaining({ id: "model", value: "claude-sonnet-4-6" }),
    );
  } finally {
    await session.close();
  }
});

test("reloads idle Antigravity sessions missing models when host proxy policy changes", async () => {
  let spawns = 0;
  const seenPolicies: Array<unknown> = [];
  vi.mocked(openAcpProcess).mockImplementation(async ({ app, proxyPolicy }) => {
    const spawnIndex = ++spawns;
    seenPolicies.push(proxyPolicy);
    const peer = agent()
      .onRequest("initialize", () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
      }))
      .onRequest("session/new", () => ({
        sessionId: NATIVE_SESSION_ID,
        configOptions: [],
      }))
      .onRequest("session/resume", () => ({
        configOptions:
          spawnIndex >= 2
            ? [
                {
                  id: "model",
                  category: "model",
                  name: "Model",
                  type: "select",
                  currentValue: "gemini-4-neon",
                  options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
                },
              ]
            : [],
      }));
    const connection = app.connect(peer);
    const initialization = await connection.agent.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
    });
    return { connection, initialization, close: async () => connection.close() };
  });

  const client = new AntigravityAgentClient({ enabled: false });
  const session = await client.createSession({ provider: "antigravity", cwd: root });
  const featureEvents: string[] = [];
  session.subscribe((event) => {
    if (event.type === "features_changed") featureEvents.push(event.type);
  });
  try {
    expect(session.features).toEqual([]);
    await client.setDefaultProxyPolicy({
      enabled: true,
      default: { mode: "proxy", url: "http://127.0.0.1:7890" },
    });
    expect(spawns).toBe(2);
    expect(seenPolicies[1]).toEqual({
      enabled: true,
      default: { mode: "proxy", url: "http://127.0.0.1:7890" },
    });
    expect(session.features).toContainEqual(
      expect.objectContaining({ id: "model", value: "gemini-4-neon" }),
    );
    expect(featureEvents.length).toBeGreaterThan(0);
  } finally {
    await session.close();
  }
});

test("fetchCatalog runs official agy models, caches results, invalidates on proxy change, and surfaces sign-in errors", async () => {
  const client = new AntigravityAgentClient({ enabled: false });

  const first = await client.fetchCatalog({ scope: "global", force: false });
  expect(listAgyModels).toHaveBeenCalledTimes(1);
  expect(first.models.map((model) => model.id)).toEqual(["gemini-4-neon", "claude-sonnet-5-5"]);
  expect(first.models[0]?.thinkingOptions?.map((option) => option.id)).toEqual([
    "low",
    "high",
    "xhigh",
  ]);

  // Second non-forced read hits in-memory cache.
  await client.fetchCatalog({ scope: "global", force: false });
  expect(listAgyModels).toHaveBeenCalledTimes(1);

  // Proxy policy change invalidates the cached catalog.
  await client.setDefaultProxyPolicy({
    enabled: true,
    default: { mode: "proxy", url: "http://127.0.0.1:7890" },
  });
  await client.fetchCatalog({ scope: "global", force: false });
  expect(listAgyModels).toHaveBeenCalledTimes(2);
  expect(vi.mocked(listAgyModels).mock.calls[1]?.[0].proxyPolicy).toEqual({
    enabled: true,
    default: { mode: "proxy", url: "http://127.0.0.1:7890" },
  });

  // Unauthenticated CLI surfaces a clear agy acp --login instruction without raw stderr leakage.
  vi.mocked(listAgyModels).mockResolvedValueOnce({
    stdout: "",
    stderr:
      "Fetching available models...\nError: Please sign in to view available models. Launch the CLI without arguments to sign in.\n",
    exitCode: 1,
  });
  await expect(client.fetchCatalog({ scope: "global", force: true })).rejects.toThrow(
    /agy acp --login/,
  );
});

test("applies draft model and thinking on session/new, syncs authoritative configOptions into ProviderSnapshotManager, and falls back gracefully when cached model is retired", async () => {
  const setConfigCalls: Array<{ configId: string; value: string }> = [];
  const liveOptions = (model: string, thinking: string): SessionConfigOption[] => [
    {
      id: "model",
      category: "model",
      name: "Model",
      type: "select",
      currentValue: model,
      options: [
        { value: "gemini-4-neon", name: "Gemini 4 Neon" },
        { value: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
      ],
    },
    {
      id: "thought_level",
      category: "thought_level",
      name: "Thinking",
      type: "select",
      currentValue: thinking,
      options: [
        { value: "low", name: "Low" },
        { value: "high", name: "High" },
        { value: "xhigh", name: "XHigh" },
      ],
    },
  ];
  vi.mocked(openAcpProcess).mockImplementation(async ({ app }) => {
    let currentModel = "gemini-4-neon";
    let currentThinking = "high";
    const peer = agent()
      .onRequest("initialize", () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
      }))
      .onRequest("session/new", () => ({
        sessionId: NATIVE_SESSION_ID,
        configOptions: liveOptions(currentModel, currentThinking),
      }))
      .onRequest("session/set_config_option", ({ params }) => {
        setConfigCalls.push({ configId: String(params.configId), value: String(params.value) });
        if (params.configId === "model") currentModel = String(params.value);
        if (params.configId === "thought_level") currentThinking = String(params.value);
        return { configOptions: liveOptions(currentModel, currentThinking) };
      })
      .onRequest("session/prompt", async ({ params, client }) => {
        await client.notify("session/update", {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "ok" },
          },
        });
        return { stopReason: "end_turn" as const };
      });
    const connection = app.connect(peer);
    const initialization = await connection.agent.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
    });
    return { connection, initialization, close: async () => connection.close() };
  });

  const agyClient = new AntigravityAgentClient();
  const snapshotManager = new ProviderSnapshotManager({
    logger,
    runtimeSettings: {
      omp: { ompBackend: "cli" },
      pi: { ompBackend: "cli" },
      codex: { ompBackend: "cli" },
    },
    providerOverrides: {
      omp: { enabled: false },
      pi: { enabled: false },
      codex: { enabled: false },
    },
    extraClients: { antigravity: agyClient },
  });
  try {
    await snapshotManager.getProvider({ provider: "antigravity", wait: true });
    // Selected draft model and thinking level are applied immediately on session/new.
    const session = await agyClient.createSession({
      provider: "antigravity",
      cwd: root,
      model: "claude-sonnet-5-5",
      thinkingOptionId: "xhigh",
    });
    try {
      expect(setConfigCalls).toEqual([
        { configId: "model", value: "claude-sonnet-5-5" },
        { configId: "thought_level", value: "xhigh" },
      ]);
      expect(await session.getRuntimeInfo()).toMatchObject({
        model: "claude-sonnet-5-5",
        thinkingOptionId: "xhigh",
      });
      // Snapshot manager received the authoritative catalog pushed from the live session.
      const entry = await snapshotManager.getProvider({ provider: "antigravity", wait: false });
      expect(entry.status).toBe("ready");
      expect(entry.models?.map((model) => model.id)).toEqual([
        "gemini-4-neon",
        "claude-sonnet-5-5",
      ]);
      expect(entry.models?.find((model) => model.isDefault)?.id).toBe("gemini-4-neon");
      expect(entry.models?.find((model) => model.id === "claude-sonnet-5-5")).toMatchObject({
        defaultThinkingOptionId: "high",
        thinkingOptions: expect.arrayContaining([expect.objectContaining({ id: "xhigh" })]),
      });
    } finally {
      await session.close();
    }

    // Stale/retired cached model falls back gracefully to ACP default and emits a warning notification.
    const fallbackSession = await agyClient.createSession({
      provider: "antigravity",
      cwd: root,
      model: "retired-gemini-1",
      thinkingOptionId: "xhigh",
    });
    const notifications: Array<{ type: string; level?: string; message?: string }> = [];
    fallbackSession.subscribe((event) => {
      if (event.type === "timeline" && event.item.type === "extension_notification") {
        notifications.push(event.item);
      }
    });
    try {
      expect(await fallbackSession.getRuntimeInfo()).toMatchObject({
        model: "gemini-4-neon",
        thinkingOptionId: "high",
      });
      await fallbackSession.run("hello");
      expect(notifications).toEqual([
        expect.objectContaining({
          type: "extension_notification",
          level: "warning",
          message: expect.stringContaining("retired-gemini-1"),
        }),
      ]);

      const pending = Promise.withResolvers<string>();
      const generate = vi.fn<ComposerPredictionGenerator>(() => pending.promise);
      const prediction = fallbackSession.predictNextMessage!(undefined, generate);
      await fallbackSession.setModel!("claude-sonnet-5-5");
      expect(generate.mock.calls[0]?.[0].signal.aborted).toBe(true);
      pending.resolve("Stale suggestion");
      await expect(prediction).resolves.toBeNull();
      await expect(fallbackSession.predictNextMessage!(undefined, generate)).resolves.toBeNull();
      expect(generate).toHaveBeenCalledOnce();
    } finally {
      await fallbackSession.close();
    }
  } finally {
    snapshotManager.destroy();
  }
});
