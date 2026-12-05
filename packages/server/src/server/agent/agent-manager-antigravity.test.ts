import {
  agent,
  PROTOCOL_VERSION,
  type LoadSessionRequest,
  type NewSessionRequest,
  type SessionConfigOption,
} from "@agentclientprotocol/sdk";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createDaemonTestContext } from "../test-utils/daemon-test-context.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { ensureAgentLoaded } from "./agent-loading.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import { openAcpProcess, resolveAgyExecutable } from "./providers/antigravity/acp-process.js";
import { AntigravityAgentClient } from "./providers/antigravity/agent.js";

vi.mock("./providers/antigravity/acp-process.js", () => ({
  openAcpProcess: vi.fn(),
  resolveAgyExecutable: vi.fn(),
}));

const AGENT_ID = "00000000-0000-4000-8000-000000000311";
const NATIVE_SESSION_ID = "antigravity-native-session";
const WORKSPACE = { workspaceId: "workspace-antigravity" };
const MCP_REJECTION = new Error(
  "Configure MCP servers in the Antigravity CLI on this host for Antigravity sessions.",
);
const logger = createTestLogger();
const requests: Array<["session/new", NewSessionRequest] | ["session/load", LoadSessionRequest]> =
  [];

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

beforeEach(async () => {
  vi.clearAllMocks();
  requests.length = 0;
  root = await mkdtemp(join(tmpdir(), "agent-manager-antigravity-"));
  openManager();
  vi.mocked(resolveAgyExecutable).mockResolvedValue(join(root, "unused-agy-executable"));
  vi.mocked(openAcpProcess).mockImplementation(async ({ app }) => {
    const peer = agent()
      .onRequest("initialize", () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
      }))
      .onRequest("session/new", ({ params }) => {
        requests.push(["session/new", params]);
        return { sessionId: NATIVE_SESSION_ID };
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
        return {};
      });
    const connection = app.connect(peer);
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
    await rm(root, { recursive: true, force: true });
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

test("opening a cold Antigravity timeline restores and shows the original conversation", async () => {
  await agentManager.createAgent({ provider: "antigravity", cwd: root }, AGENT_ID, WORKSPACE);
  await closeAgentAndFlush();
  const saved = await agentStorage.get(AGENT_ID);
  if (!saved) throw new Error("Expected a saved conversation");

  const ctx = await createDaemonTestContext({
    agentClients: { antigravity: new AntigravityAgentClient() },
    mcpEnabled: false,
  });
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

test("recovers from fast agy unknown-model-key executor failure by restarting ACP and refreshing config options", async () => {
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
                text: "\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found\n",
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
        text: expect.stringContaining("MODEL_PLACEHOLDER_M532"),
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

test("listDraftFeatures returns cached Antigravity model/thinking across workspaces and ignores broken model-less records", async () => {
  const healthyOptions: SessionConfigOption[] = [
    {
      id: "model",
      category: "model",
      name: "Model",
      type: "select",
      currentValue: "gemini-4-neon",
      options: [
        { value: "gemini-4-neon", name: "Gemini 4 Neon" },
        { value: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
      ],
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
  let sessionCount = 0;
  vi.mocked(openAcpProcess).mockImplementation(async ({ app }) => {
    const index = ++sessionCount;
    const peer = agent()
      .onRequest("initialize", () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
      }))
      .onRequest("session/new", () => ({
        sessionId: `${NATIVE_SESSION_ID}-${index}`,
        configOptions: index === 1 ? healthyOptions : [],
      }))
      .onRequest("session/set_config_option", ({ params }) => {
        const updated: SessionConfigOption[] = [];
        for (const opt of healthyOptions) {
          updated.push(
            opt.id === params.configId ? { ...opt, currentValue: String(params.value) } : opt,
          );
        }
        return { configOptions: updated };
      });
    const connection = app.connect(peer);
    const initialization = await connection.agent.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
    });
    return { connection, initialization, close: async () => connection.close() };
  });

  // Session 1 has models and selects a specific model.
  await agentManager.createAgent(
    { provider: "antigravity", cwd: root, model: "claude-sonnet-4-6" },
    AGENT_ID,
    WORKSPACE,
  );
  await closeAgentAndFlush();

  // Session 2 is newer in the same cwd, but failed to load models.
  const brokenId = "00000000-0000-4000-8000-000000000312";
  await agentManager.createAgent({ provider: "antigravity", cwd: root }, brokenId, {
    workspaceId: "workspace-antigravity-2",
  });
  await agentManager.closeAgent(brokenId);
  await agentManager.flush();
  await agentStorage.flush();

  openManager();
  // Draft in a brand-new workspace cwd still gets the cached Antigravity model/thinking catalog.
  const otherCwd = join(root, "other-workspace");
  await mkdir(otherCwd, { recursive: true });
  const draftFeatures = await agentManager.listDraftFeatures({
    provider: "antigravity",
    cwd: otherCwd,
  });
  expect(draftFeatures).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "workflow_mode" }),
      expect.objectContaining({
        id: "model",
        options: expect.arrayContaining([
          expect.objectContaining({ id: "gemini-4-neon" }),
          expect.objectContaining({ id: "claude-sonnet-4-6" }),
        ]),
      }),
      expect.objectContaining({ id: "thinking" }),
    ]),
  );
});
