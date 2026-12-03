import {
  agent,
  PROTOCOL_VERSION,
  type LoadSessionRequest,
  type NewSessionRequest,
  type SessionConfigOption,
} from "@agentclientprotocol/sdk";
import { mkdtemp, rm } from "node:fs/promises";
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
const requests: Array<["session/new", NewSessionRequest] | ["session/load", LoadSessionRequest]> = [];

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

test.each([true, false])("keeps the selected effort (options in reply: %s)", async (returnsOptions) => {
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
  await expect(
    ensureAgentLoaded(AGENT_ID, { agentManager, agentStorage, logger }),
  ).rejects.toThrow(MCP_REJECTION);
  expect(openAcpProcess).not.toHaveBeenCalled();
});
