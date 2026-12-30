import {
  agent as createAcpPeer,
  PROTOCOL_VERSION,
  type LoadSessionRequest,
  type NewSessionRequest,
  type PromptRequest,
  type ResumeSessionRequest,
  type SessionConfigOption,
  type SessionNotification,
} from "@agentclientprotocol/sdk";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import * as QRCode from "qrcode";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { z } from "zod";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { TeamSetup } from "@omp-desktop/protocol/agent-team";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import {
  createPersistedWorkspaceRecord,
  FileBackedWorkspaceRegistry,
} from "../../workspace-registry.js";
import { AgentManager } from "../agent-manager.js";
import { sendPromptToAgent } from "../agent-prompt.js";
import { AgentStorage } from "../agent-storage.js";
import {
  listAgyModels,
  openAcpProcess,
  resolveAgyExecutable,
} from "../providers/antigravity/acp-process.js";
import { AntigravityAgentClient } from "../providers/antigravity/agent.js";
import { createTeamToolCatalog } from "./tools.js";
import { TeamService } from "./service.js";
import { TeamStore } from "./store.js";
import { ScriptedOmp } from "./team.integration.fixture.js";
import { OmpAgentClient } from "../providers/omp/agent.js";
import type { OmpModel } from "../providers/omp/rpc-types.js";
import { ompHistoryRuntimeSettings } from "../providers/omp/test-utils/history-sdk.js";
import { createPaseoToolCatalog } from "../tools/paseo-tools.js";
import { createProviderSnapshotManagerStub } from "../../test-utils/session-stubs.js";
import { createAntigravityBrowserTools } from "../tools/antigravity-browser-tools.js";
import { BrowserRelayService } from "../tools/browser-relay.js";
import { VisualFeedbackService } from "../../visual-feedback-service.js";

vi.mock("../providers/antigravity/acp-process.js", () => ({
  listAgyModels: vi.fn(),
  openAcpProcess: vi.fn(),
  resolveAgyExecutable: vi.fn(),
}));

const WORKSPACE_ID = "ws-agy-lead";
const LEAD_ID = "00000000-0000-4000-8000-000000000401";
const INHERIT_PROFILE_ID = "00000000-0000-4000-8000-000000000411";
const OMP_PROFILE_ID = "00000000-0000-4000-8000-000000000412";
const BROWSER_TOOLS = ["browser_list_tabs", "browser_read_tab", "browser_run_script"];
const logger = createTestLogger();

const OMP_MODEL: OmpModel = {
  provider: "openai-codex",
  id: "gpt-5.4",
  name: "GPT-5.4",
  reasoning: true,
  input: ["text"],
  contextWindow: 200_000,
  maxTokens: 16_384,
};

interface RecordedAcpSession {
  sessionId: string;
  newRequest: NewSessionRequest;
  toolUpdate?: SessionNotification["update"];
  prompts: Array<{
    request: PromptRequest;
    model: string;
    finish: (text: string, update?: SessionNotification["update"]) => void;
    cancel: () => void;
    canceled: boolean;
    replyText?: string;
  }>;
}

describe("Antigravity CLI (agy) as Team Leader via real stdio MCP bridge", () => {
  let root: string;
  let agentStorage: AgentStorage;
  let agentManager: AgentManager;
  let teamService: TeamService;
  let ompRuntime: ScriptedOmp;
  let agyClient: AntigravityAgentClient;
  let acpSessions: RecordedAcpSession[];
  let reopened: LoadSessionRequest[];
  let resumed: ResumeSessionRequest[];
  let acpDefaultModel: string;
  let sessionSeq = 0;

  async function setUpTeam() {
    vi.clearAllMocks();
    acpSessions = [];
    reopened = [];
    resumed = [];
    acpDefaultModel = "gemini-4-neon";
    sessionSeq = 0;
    root = await mkdtemp(join(tmpdir(), "agy-team-lead-"));
    vi.mocked(resolveAgyExecutable).mockResolvedValue(join(root, "fake-agy"));
    vi.mocked(listAgyModels).mockResolvedValue({
      stdout:
        "gemini-4-carbon-high\tGemini 4 Carbon (High)\ngemini-4-neon-high\tGemini 4 Neon (High)",
      stderr: "",
      exitCode: 0,
    });

    vi.mocked(openAcpProcess).mockImplementation(async ({ app }) => {
      let model = acpDefaultModel;
      let thinking = "medium";
      let memberSession = false;
      function configOptions(): SessionConfigOption[] {
        return [
          {
            id: "model",
            category: "model",
            name: "Model",
            type: "select",
            currentValue: model,
            options: [
              { value: "gemini-4-neon", name: "Gemini 4 Neon" },
              { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
              ...(memberSession ? [{ value: "member-only", name: "Member-only model" }] : []),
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
              { value: "medium", name: "Medium" },
              { value: "high", name: "High" },
            ],
          },
        ];
      }
      const findAcpSession = (sessionId: string) =>
        acpSessions.find((item) => item.sessionId === sessionId);
      const peer = createAcpPeer()
        .onRequest("initialize", () => ({
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { resume: {} },
            _meta: { antigravity: { systemPrompt: { append: true } } },
          },
        }))
        .onRequest("session/new", ({ params }) => {
          const sessionId = `agy-session-${++sessionSeq}`;
          memberSession = sessionSeq > 1;
          acpSessions.push({ sessionId, newRequest: params, prompts: [] });
          return { sessionId, configOptions: configOptions() };
        })
        .onRequest("session/set_config_option", ({ params }) => {
          if (params.configId === "model") model = String(params.value);
          if (params.configId === "thought_level") thinking = String(params.value);
          return { configOptions: configOptions() };
        })
        .onRequest("session/load", async ({ params, client }) => {
          reopened.push(params);
          const update = findAcpSession(params.sessionId)?.toolUpdate;
          if (update)
            await client.notify("session/update", { sessionId: params.sessionId, update });
          return { configOptions: configOptions() };
        })
        .onRequest("session/resume", ({ params }) => {
          resumed.push(params);
          return { configOptions: configOptions() };
        })
        .onNotification("session/cancel", ({ params }) => {
          findAcpSession(params.sessionId)?.prompts.at(-1)?.cancel();
        })
        .onRequest("session/prompt", async ({ params, client }) => {
          const rec = findAcpSession(params.sessionId);
          if (!rec) throw new Error(`Unknown ACP session: ${params.sessionId}`);
          const done = Promise.withResolvers<
            | { kind: "reply"; text: string; update?: SessionNotification["update"] }
            | { kind: "canceled" }
          >();
          const entry = {
            request: params,
            model,
            canceled: false,
            finish: (text: string, update?: SessionNotification["update"]) =>
              done.resolve({ kind: "reply", text, update }),
            cancel: () => {
              entry.canceled = true;
              done.resolve({ kind: "canceled" });
            },
          };
          rec.prompts.push(entry);
          const outcome = await done.promise;
          if (outcome.kind === "canceled") {
            return { stopReason: "cancelled" as const };
          }
          if (outcome.update) {
            rec.toolUpdate = outcome.update;
            await client.notify("session/update", {
              sessionId: params.sessionId,
              update: outcome.update,
            });
          }
          await client.notify("session/update", {
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: outcome.text },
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

    const nativeDir = join(root, "native");
    await mkdir(nativeDir, { recursive: true });
    agentStorage = new AgentStorage(join(root, "agents"), logger);
    ompRuntime = new ScriptedOmp(nativeDir, [OMP_MODEL]);
    ompRuntime.supportsDesktopTeamWorkflow = true;
    const ompClient = new OmpAgentClient({
      logger,
      runtime: ompRuntime,
      runtimeSettings: {
        ...ompHistoryRuntimeSettings,
        ompBackend: "cli",
        command: { mode: "replace", argv: [process.execPath] },
        env: { PI_CODING_AGENT_DIR: nativeDir },
      },
      oauthAccounts: [],
    });
    agyClient = new AntigravityAgentClient();

    const teamStore = new TeamStore(join(root, "teams"), logger);
    teamService = new TeamService(
      teamStore,
      async () => (await ompClient.fetchCatalog({ scope: "global" })).models,
      logger,
    );

    const browser = new BrowserRelayService({
      getRuntimeSettings: () => ({ browserAccess: true }),
    });
    const visualFeedback = new VisualFeedbackService();
    agentManager = new AgentManager({
      clients: { omp: ompClient, antigravity: agyClient },
      registry: agentStorage,
      logger,
      paseoToolsEnabled: true,
      paseoToolCatalogFactory: async () => createTeamToolCatalog(teamService, LEAD_ID, LEAD_ID),
      createAntigravityBrowserTools: (agentId) =>
        createAntigravityBrowserTools({ agentId, browser, visualFeedback }),
    });
    agentManager.bindTeamService(teamService);
  }

  beforeEach(setUpTeam);

  afterEach(async () => {
    teamService?.shutdown();
    vi.unstubAllEnvs();
    if (agentManager) {
      for (const agent of agentManager.listAgents({ includeInternal: true })) {
        await agentManager.closeAgent(agent.id).catch(() => {});
      }
      await agentManager.flush();
    }
    await agentStorage?.flush();
    await rm(root, { recursive: true, force: true });
  });

  test("replaces the scoped stdio catalog on workflow switches without exposing it to history", async () => {
    vi.stubEnv("OMP_PROFILE", "default");
    vi.stubEnv("PI_CODING_AGENT_DIR", root);
    const toolCapabilities = { terminals: false, optional: true };
    const { manager: providerSnapshotManager } = createProviderSnapshotManagerStub();
    const workspaceRegistry = new FileBackedWorkspaceRegistry(
      join(root, "workspaces.json"),
      logger,
    );
    const now = new Date().toISOString();
    await workspaceRegistry.upsert(
      createPersistedWorkspaceRecord({
        workspaceId: WORKSPACE_ID,
        projectId: "prj-lead",
        cwd: root,
        kind: "local_checkout",
        displayName: "main",
        createdAt: now,
        updatedAt: now,
      }),
    );
    agentManager.setPaseoToolCatalogFactory(({ callerAgentId }) =>
      createPaseoToolCatalog({
        agentManager,
        agentStorage,
        workspaceRegistry,
        emitWorkspaceUpdatesForWorkspaceIds: vi.fn(),
        providerSnapshotManager,
        callerAgentId,
        daemonConfigStore: {
          get: () => ({
            mcp: { enabled: true, injectIntoAgents: true, toolCapabilities },
            providers: {},
            metadataGeneration: { providers: [] },
            autoArchiveAfterMerge: false,
            enableTerminalAgentHooks: false,
            appendSystemPrompt: "",
          }),
        },
        logger,
      }),
    );
    await agentManager.createAgent({ provider: "antigravity", cwd: root }, LEAD_ID, {
      workspaceId: WORKSPACE_ID,
      persistSession: true,
      sourceKind: "user",
    });
    async function connectBridge(
      { mcpServers }: NewSessionRequest | ResumeSessionRequest,
      bridgeName: string,
    ) {
      expect(mcpServers.map((spec) => spec.name)).toEqual([bridgeName]);
      const [spec] = mcpServers;
      if (!spec || !("command" in spec)) throw new Error("Expected stdio MCP server");
      const mcp = new McpClient({ name: "workflow-host-test", version: "1.0.0" });
      await mcp.connect(
        new StdioClientTransport({
          command: spec.command,
          args: spec.args,
          env: Object.fromEntries(spec.env.map(({ name, value }) => [name, value])),
        }),
      );
      return mcp;
    }
    async function replyAfterReopen(prompt: string, count: number) {
      const turn = agentManager.runAgent(LEAD_ID, prompt, { sourceKind: "user" });
      const prompts = acpSessions[0]!.prompts;
      await Promise.race([turn, vi.waitFor(() => expect(prompts).toHaveLength(count))]);
      return (update?: SessionNotification["update"]) => {
        prompts[count - 1]!.finish("Done.", update);
        return turn;
      };
    }
    expect(acpSessions[0]!.newRequest._meta).toMatchObject({
      antigravity: { systemPrompt: { append: expect.stringContaining("present_image") } },
    });
    const filePath = join(root, "login.png");
    const image = { path: "login.png", alt: "Login QR code" };
    const published = { status: "published", filePath, mimeType: "image/png", alt: image.alt };
    const imageRow = expect.objectContaining({
      name: "present_image",
      detail: expect.objectContaining({
        preview: {
          type: "image",
          source: expect.stringContaining(join(root, "blobs", "generated-images")),
          mimeType: "image/png",
          alt: image.alt,
        },
      }),
    });
    const mcp = await connectBridge(acpSessions[0]!.newRequest, "omp_desktop");
    try {
      const listed = (await mcp.listTools()).tools;
      const tools = listed.map(({ name }) => name);
      expect(tools).toEqual(
        expect.arrayContaining(["create_agent", "send_agent_prompt", ...BROWSER_TOOLS]),
      );
      expect(
        listed.find(({ name }) => name === "create_agent")!.inputSchema.required,
      ).not.toContain("provider");
      expect(tools).not.toContain("create_terminal");
      expect(tools).not.toContain("team_dispatch");
      const list = await mcp.callTool({ name: "list_agents", arguments: {} });
      expect(list.structuredContent).toMatchObject({
        agents: [expect.objectContaining({ id: LEAD_ID })],
      });

      await agentManager.trySetOmpWorkflow(LEAD_ID, { workflow_mode: "team" }, { allowTeam: true });
      await expect(
        mcp.callTool({ name: "list_agents", arguments: {} }, undefined, { timeout: 1_000 }),
      ).rejects.toThrow();
      const finishTeam = await replyAfterReopen("Use Team coordination.", 1);
      const team = await connectBridge(resumed.at(-1)!, "omp_team");
      try {
        const teamTools = (await team.listTools()).tools.map(({ name }) => name);
        expect(teamTools).toEqual(
          expect.arrayContaining(["team_dispatch", "present_image", ...BROWSER_TOOLS]),
        );
        expect(teamTools).not.toContain("create_agent");
        expect(teamTools).not.toContain("send_agent_prompt");
        expect(teamTools).not.toContain("archive_workspace");
        const redirected = await team.callTool({
          name: "rename_workspace",
          arguments: { workspaceId: WORKSPACE_ID, title: "指定工作区" },
        });
        expect(redirected.isError).toBe(true);
        const renamed = await team.callTool({
          name: "rename_workspace",
          arguments: { title: "核对工作区标题" },
        });
        expect(renamed.isError).not.toBe(true);
        expect(await workspaceRegistry.get(WORKSPACE_ID)).toMatchObject({
          title: "核对工作区标题",
          titleSource: "user",
        });
        await QRCode.toFile(filePath, "test:login");
        const present = () => team.callTool({ name: "present_image", arguments: image });
        const result = CallToolResultSchema.parse(await present());
        expect(result.structuredContent).toEqual(published);
        expect(result.content).toMatchObject([{ type: "text" }, { type: "text" }]);
        const json = result.content[1]!;
        if (json.type !== "text") throw new Error("Missing text-only publication result");
        expect(JSON.parse(json.text)).toEqual(published);
        const live = await finishTeam({
          sessionUpdate: "tool_call",
          toolCallId: "qr",
          title: "MCP Tool present_image",
          status: "completed",
          content: result.content.flatMap((content) =>
            content.type === "text" ? [{ type: "content" as const, content }] : [],
          ),
        });
        expect(live.timeline).toContainEqual(imageRow);
        await rm(filePath);
        agentManager.setPaseoToolsEnabled(false);
        expect(await present()).toMatchObject({
          isError: true,
          content: [{ text: expect.stringMatching(/injection is disabled/i) }],
        });
        agentManager.setPaseoToolsEnabled(true);
        toolCapabilities.optional = false;
        expect(await present()).toMatchObject({
          isError: true,
          content: [{ text: expect.stringMatching(/disabled: optional/i) }],
        });
        await agentManager.trySetOmpWorkflow(
          LEAD_ID,
          { workflow_mode: "standard" },
          { allowTeam: true },
        );
        await expect(team.listTools(undefined, { timeout: 1_000 })).rejects.toThrow();
      } finally {
        await team.close();
      }
      const finishStandard = await replyAfterReopen("Continue without Team coordination.", 2);
      const standard = await connectBridge(resumed.at(-1)!, "omp_desktop");
      try {
        const standardTools = (await standard.listTools()).tools.map(({ name }) => name);
        expect(standardTools).toEqual(
          expect.arrayContaining(["create_agent", "send_agent_prompt", ...BROWSER_TOOLS]),
        );
        expect(standardTools).not.toContain("team_dispatch");
        expect(standardTools).not.toContain("present_image");
        expect(resumed.at(-1)?._meta).toBeUndefined();
        await finishStandard();
      } finally {
        await standard.close();
      }
      await agentManager.trySetOmpWorkflow(LEAD_ID, { workflow_mode: "team" }, { allowTeam: true });
      const finishDisabled = await replyAfterReopen("Continue with optional tools disabled.", 3);
      const disabled = await connectBridge(resumed.at(-1)!, "omp_team");
      try {
        const names = (await disabled.listTools()).tools.map(({ name }) => name);
        expect(names).toContain("team_dispatch");
        expect(names).not.toContain("present_image");
        await finishDisabled();
      } finally {
        await disabled.close();
      }
    } finally {
      await mcp.close();
    }

    const handle = { provider: "antigravity", sessionId: acpSessions[0]!.sessionId };
    const history = await agyClient.resumeSession(handle, { cwd: root }, undefined, {
      purpose: "history",
    });
    try {
      expect(reopened.at(-1)?.mcpServers).toEqual([]);
      expect(reopened.at(-1)?._meta).toBeUndefined();
      expect(await Array.fromAsync(history.streamHistory())).toContainEqual(
        expect.objectContaining({ type: "timeline", item: imageRow }),
      );
    } finally {
      await history.close();
    }
    agentManager.setPaseoToolsEnabled(false);
    await agentManager.createAgent({ provider: "antigravity", cwd: root }, undefined, {});
    expect(acpSessions.at(-1)?.newRequest.mcpServers).toEqual([]);
  });

  test("a reloaded lead predicts from the latest user text, not ACP history or the review prompt", async () => {
    const setup: TeamSetup = {
      workers: [{ id: INHERIT_PROFILE_ID, name: "Reader", provider: "antigravity", modelId: null }],
      modelRouting: "manual",
    };
    await agentManager.createAgent(
      {
        provider: "antigravity",
        cwd: root,
        featureValues: { workflow_mode: "team", team_setup: setup },
      },
      LEAD_ID,
      { workspaceId: WORKSPACE_ID, persistSession: true, sourceKind: "user" },
    );
    const lead = acpSessions[0]!;
    const initial = agentManager.runAgent(LEAD_ID, "Read everything.", { sourceKind: "user" });
    await vi.waitFor(() => expect(lead.prompts).toHaveLength(1));
    await teamService.dispatch(LEAD_ID, [
      {
        key: "read",
        name: "Reader",
        assignment: "Read the notes.",
        dependsOn: [],
        files: [],
        readOnly: true,
      },
    ]);
    lead.prompts[0]!.finish("Dispatched.");
    await initial;
    await vi.waitFor(() => expect(acpSessions[1]?.prompts).toHaveLength(1));
    const update = agentManager.runAgent(LEAD_ID, "Only report blockers.", { sourceKind: "user" });
    await vi.waitFor(() => expect(lead.prompts).toHaveLength(2));
    lead.prompts[1]!.finish("Understood.");
    await update;
    await agentManager.closeAgent(LEAD_ID, { teamCleanup: true });
    acpSessions[1]!.prompts[0]!.finish("Private worker report.");
    await vi.waitFor(() => expect(lead.prompts).toHaveLength(3));
    expect(reopened.some((request) => request.sessionId === lead.sessionId)).toBe(true);
    await teamService.finish(LEAD_ID, "Review complete.");
    lead.prompts[2]!.finish("No blockers.");
    const generate = vi.fn(async () => "Show the checks.");
    await vi.waitFor(async () => {
      const session = agentManager.getAgent(LEAD_ID)?.session;
      expect(await session?.predictNextMessage?.(undefined, generate)).toMatchObject({
        text: "Show the checks.",
      });
    });
    expect(generate).toHaveBeenCalledWith({
      user: "Only report blockers.",
      assistant: "No blockers.",
      signal: expect.any(AbortSignal),
    });
  });

  async function startWorkerAndUnload(modelId: string | null) {
    const setup: TeamSetup = {
      workers: [{ id: INHERIT_PROFILE_ID, name: "Reader", provider: "antigravity", modelId }],
      modelRouting: "manual",
    };
    await agentManager.createAgent(
      {
        provider: "antigravity",
        cwd: root,
        model: "gemini-4-neon",
        featureValues: { workflow_mode: "team", team_setup: setup },
      },
      LEAD_ID,
      { workspaceId: WORKSPACE_ID, persistSession: true, sourceKind: "user" },
    );
    await teamService.admitLead(LEAD_ID, "lead-turn", "Check the notes.", { sourceKind: "user" });
    const [{ workerId }] = await teamService.dispatch(LEAD_ID, [
      {
        key: "read",
        name: "Reader",
        assignment: "Read the notes.",
        dependsOn: [],
        files: [],
        readOnly: true,
      },
    ]);
    await vi.waitFor(() => expect(acpSessions[1]?.prompts).toHaveLength(1));
    const session = acpSessions[1]!;
    session.prompts[0]!.finish("Read the notes.");
    await vi.waitFor(async () => {
      expect((await teamService.workerRole(LEAD_ID, workerId))?.phase).toBe("completed");
    });
    await agentManager.closeAgent(workerId, { teamCleanup: true });
    return { workerId, session };
  }

  async function verifyFollowup(workerId: string, session: RecordedAcpSession, model: string) {
    await teamService.followup(LEAD_ID, workerId, "verify", "Verify the notes.");
    await vi.waitFor(() => expect(session.prompts).toHaveLength(2));
    expect(reopened[0]?.sessionId).toBe(session.sessionId);
    expect(session.prompts[1]!.model).toBe(model);
    session.prompts[1]!.finish("Verified.");
    await vi.waitFor(async () => {
      expect(await teamService.workerRole(LEAD_ID, workerId)).toMatchObject({
        phase: "completed",
        modelId: model,
      });
    });
    expect((await teamService.get(LEAD_ID))?.setup.workers[0]?.modelId).toBeNull();
  }

  test.each([
    { reason: "unavailable", exitCode: 1, stdout: "" },
    { reason: "stale", exitCode: 0, stdout: "retired-model\tRetired" },
  ])("pins the ACP Worker model when the CLI catalog is $reason", async ({ exitCode, stdout }) => {
    vi.mocked(listAgyModels).mockResolvedValue({ exitCode, stdout, stderr: "" });
    const { workerId, session } = await startWorkerAndUnload(null);
    expect(session.prompts[0]!.model).toBe("gemini-4-neon");
    expect((await teamService.workerRole(LEAD_ID, workerId))?.modelId).toBe("gemini-4-neon");
    acpDefaultModel = "gemini-4-carbon";
    await verifyFollowup(workerId, session, "gemini-4-neon");
  });

  test("backfills a legacy default Worker from its last ACP model, not its stale config", async () => {
    const { workerId, session } = await startWorkerAndUnload(null);
    expect(session.prompts[0]!.model).toBe("gemini-4-carbon");
    await teamService.store.update(LEAD_ID, ({ cycle }) => {
      cycle!.workers[0]!.modelId = null;
      return true;
    });
    await agentStorage.updateRecord(workerId, (record) => ({
      ...record,
      config: { ...record.config, model: "retired-model" },
    }));
    await verifyFollowup(workerId, session, "gemini-4-carbon");
  });

  test("rejects a conflicting saved model before reopening an explicit Worker", async () => {
    const { workerId } = await startWorkerAndUnload("gemini-4-neon");
    await agentStorage.updateRecord(workerId, (record) => ({
      ...record,
      config: { ...record.config, model: "gemini-4-carbon" },
    }));
    await teamService.followup(LEAD_ID, workerId, "verify", "Verify the notes.");
    await vi.waitFor(async () => {
      expect(await teamService.workerRole(LEAD_ID, workerId)).toMatchObject({
        phase: "failed",
        error: expect.stringContaining("Worker persistence does not match"),
      });
    });
    expect(reopened).toHaveLength(0);
  });

  test("dispatches mixed Workers over the Antigravity Lead MCP bridge and completes the cycle", async () => {
    const draftFeatures = await agentManager.listDraftFeatures(
      { provider: "antigravity", cwd: root },
      { allowTeam: true },
    );
    expect(draftFeatures).toContainEqual(
      expect.objectContaining({
        id: "workflow_mode",
        options: expect.arrayContaining([expect.objectContaining({ id: "team" })]),
      }),
    );

    const setup: TeamSetup = {
      leadName: "Architect",
      workers: [
        { id: INHERIT_PROFILE_ID, name: "Agy Inherit Worker", modelId: null },
        {
          id: OMP_PROFILE_ID,
          name: "GPT Worker",
          provider: "omp",
          modelId: "openai-codex/gpt-5.4",
        },
      ],
      modelRouting: "manual",
    };

    const lead = await agentManager.createAgent(
      {
        provider: "antigravity",
        cwd: root,
        title: "Architect",
        featureValues: { workflow_mode: "team", team_setup: setup },
      },
      LEAD_ID,
      {
        workspaceId: WORKSPACE_ID,
        persistSession: true,
        sourceKind: "user",
      },
    );
    expect(lead.provider).toBe("antigravity");
    expect(lead.features).toContainEqual(
      expect.objectContaining({ id: "workflow_mode", value: "team" }),
    );
    expect((await agentStorage.get(LEAD_ID))?.title).toBe("Architect");
    const leadCatalog = await agyClient.fetchCatalog();

    // Verify ACP session/new received our real stdio MCP bridge AND systemPrompt.append.
    expect(acpSessions).toHaveLength(1);
    const leadSession = acpSessions[0]!;
    expect(leadSession.newRequest._meta).toEqual({
      antigravity: {
        systemPrompt: {
          append: expect.stringContaining("omp_team"),
        },
      },
    });
    expect(leadSession.newRequest.mcpServers).toHaveLength(1);
    const acpMcp = leadSession.newRequest.mcpServers[0]!;
    expect("command" in acpMcp).toBe(true);
    if (!("command" in acpMcp)) throw new Error("Expected stdio MCP server");
    expect(acpMcp.name).toBe("omp_team");

    // Start Team cycle #1 on the Antigravity Lead.
    const turn1Promise = agentManager.runAgent(LEAD_ID, "Coordinate both workers.", {
      sourceKind: "user",
    });
    await vi.waitFor(() => expect(leadSession.prompts).toHaveLength(1));
    const prompt1Text = leadSession.prompts[0]!.request.prompt.map((block) =>
      block.type === "text" ? block.text : "",
    ).join("");
    expect(prompt1Text).toContain("<desktop_team_brief>");
    expect(prompt1Text).toContain('"leadName":"Architect"');
    expect(prompt1Text).toContain("Coordinate both workers.");

    // Connect a REAL MCP stdio client using the EXACT command/args/env passed to agy acp!
    const mcpEnv: Record<string, string> = {};
    for (const [key, val] of Object.entries(process.env)) {
      if (val !== undefined) mcpEnv[key] = val;
    }
    for (const entry of acpMcp.env) {
      mcpEnv[entry.name] = entry.value;
    }
    const mcpClient = new McpClient({ name: "fake-agy-mcp-host", version: "1.0.0" });
    const mcpTransport = new StdioClientTransport({
      command: acpMcp.command,
      args: acpMcp.args,
      env: mcpEnv,
    });
    await mcpClient.connect(mcpTransport);
    try {
      const listed = await mcpClient.listTools();

      const dispatchTool = listed.tools.find(({ name }) => name === "team_dispatch")!;
      const itemSchema = dispatchTool.inputSchema.properties?.assignments;
      expect(itemSchema).toMatchObject({
        items: {
          type: "object",
          properties: { files: { description: expect.stringContaining("src/index.ts") } },
        },
      });
      expect(itemSchema).not.toHaveProperty("items.anyOf");

      async function getDispatchIssues(assignment: unknown): Promise<unknown> {
        const { isError, content } = await mcpClient.callTool({
          name: "team_dispatch",
          arguments: { assignments: [assignment] },
        });
        expect(isError).toBe(true);
        const error = Array.isArray(content) ? content[0] : undefined;
        if (error?.type !== "text") throw new Error("Expected a text validation error");
        return JSON.parse(error.text.slice(error.text.indexOf("[")));
      }
      expect(await getDispatchIssues("Review the API")).toEqual([
        expect.objectContaining({
          code: "invalid_type",
          expected: "object",
          path: ["assignments", 0],
        }),
      ]);

      const invalidFiles = [
        "C:\\repo\\api.ts",
        "\\\\host\\share\\api.ts",
        "/api.ts",
        "../api.ts",
        "./api.ts",
        "src/",
      ];
      const scopedAssignment = {
        key: "gpt-impl",
        name: "GPT Worker",
        assignment: "Implement core API via OMP GPT-5.4.",
        dependsOn: [],
        readOnly: false,
        profileId: "auto",
        difficulty: "routine",
      };
      expect(await getDispatchIssues({ ...scopedAssignment, files: invalidFiles })).toEqual(
        invalidFiles.map((_, index) =>
          expect.objectContaining({
            path: ["assignments", 0, "files", index],
            message: expect.stringContaining("checkout-relative path"),
          }),
        ),
      );
      const files = ["src/api.ts"];
      expect(await getDispatchIssues({ ...scopedAssignment, files, difficulty: null })).toEqual([
        expect.objectContaining({
          path: ["assignments", 0, "difficulty"],
          message: expect.stringContaining('required with profileId "auto"'),
        }),
      ]);
      expect(
        await getDispatchIssues({ ...scopedAssignment, files, profileId: OMP_PROFILE_ID }),
      ).toEqual([
        expect.objectContaining({
          path: ["assignments", 0, "difficulty"],
          message: expect.stringContaining('only allowed with profileId "auto"'),
        }),
      ]);

      // Dispatch 1 inherited Worker (inherits antigravity from Lead!) + 1 OMP GPT Worker over real MCP!
      const dispatchRes = await mcpClient.callTool({
        name: "team_dispatch",
        arguments: {
          assignments: [
            {
              key: "agy-inherit",
              profileId: INHERIT_PROFILE_ID,
              name: "Agy Inherit Worker",
              assignment: "Draft design via inherited agy CLI.",
              dependsOn: [],
              files: ["docs/design.md"],
              readOnly: false,
            },
            {
              key: "gpt-impl",
              profileId: OMP_PROFILE_ID,
              difficulty: null,
              name: "GPT Worker",
              assignment: "Implement core API via OMP GPT-5.4.",
              dependsOn: [],
              files: ["src/api.ts"],
              readOnly: false,
            },
          ],
        },
      });
      expect(dispatchRes.isError, JSON.stringify(dispatchRes.content)).not.toBe(true);
      const dispatched = z
        .object({
          assignments: z.array(
            z.object({
              workerId: z.string(),
              provider: z.string(),
              modelId: z.string().nullable(),
            }),
          ),
        })
        .parse(dispatchRes.structuredContent).assignments;
      expect(dispatched).toEqual([
        expect.objectContaining({ provider: "antigravity", modelId: "gemini-4-carbon" }),
        expect.objectContaining({ provider: "omp", modelId: "openai-codex/gpt-5.4" }),
      ]);

      // Finish lead turn 1 while Workers run.
      leadSession.prompts[0]!.finish("Dispatched both Workers.");
      await turn1Promise;

      // Both Workers launch: 2nd ACP session is the inherited Antigravity Worker (with NO MCP servers!).
      await vi.waitFor(() => expect(acpSessions).toHaveLength(2));
      const agyWorkerSession = acpSessions[1]!;
      expect(agyWorkerSession.newRequest.mcpServers).toEqual([]);
      await vi.waitFor(() => expect(agyWorkerSession.prompts).toHaveLength(1));

      const ompWorkerId = dispatched[1]!.workerId;
      const ompWorkerTurn = await ompRuntime.turn(ompWorkerId);

      // Complete both Workers -> TeamService wakes the Antigravity Lead for review turn 2!
      agyWorkerSession.prompts[0]!.finish("Design doc written.");
      await ompWorkerTurn.finish("API implemented.");

      await vi.waitFor(() => expect(leadSession.prompts).toHaveLength(2));
      const reviewPromptText = leadSession.prompts[1]!.request.prompt.map((block) =>
        block.type === "text" ? block.text : "",
      ).join("");
      expect(reviewPromptText).toContain("Design doc written.");
      expect(reviewPromptText).toContain("API implemented.");

      // Antigravity Lead calls team_finish over MCP and ends its review turn.
      const finishRes = await mcpClient.callTool({
        name: "team_finish",
        arguments: { summary: "Both Agy and GPT workers succeeded under Antigravity Lead." },
      });
      expect(finishRes.isError).not.toBe(true);
      leadSession.prompts[1]!.finish("All done!");

      await vi.waitFor(async () => {
        const view = await teamService.get(LEAD_ID);
        expect(view?.cycle?.phase).toBe("completed");
      });
      const finalView = await teamService.get(LEAD_ID);
      expect(finalView?.setup.leadName).toBe("Architect");
      expect(finalView?.cycle?.summary).toBe(
        "Both Agy and GPT workers succeeded under Antigravity Lead.",
      );
      const session = agentManager.getAgent(LEAD_ID)?.session;
      const generate = vi.fn(async () => "Run the checks.");
      await vi.waitFor(async () => {
        expect(await session?.predictNextMessage?.(undefined, generate)).toMatchObject({
          text: "Run the checks.",
        });
      });
      expect(generate).toHaveBeenCalledWith({
        user: "Coordinate both workers.",
        assistant: "All done!",
        signal: expect.any(AbortSignal),
      });
      expect(await agyClient.fetchCatalog()).toEqual(leadCatalog);
    } finally {
      await mcpClient.close();
    }

    // Switching Antigravity Lead back to Standard succeeds cleanly once cycle completed.
    await expect(
      agentManager.trySetOmpWorkflow(LEAD_ID, { workflow_mode: "standard" }, { allowTeam: true }),
    ).resolves.toBe(true);
    expect(agentManager.getAgent(LEAD_ID)?.features).toContainEqual(
      expect.objectContaining({ id: "workflow_mode", value: "standard" }),
    );
  });

  test("waits for draft confirmation in the same Team cycle before independent Antigravity reviews", async () => {
    const setup: TeamSetup = {
      leadName: "Architect",
      reviewerName: "Security Guard",
      reviewerProvider: "antigravity",
      reviewerModelId: "gemini-4-neon",
      reviewerThinkingOptionId: "high",
      reviewGate: true,
      workers: [
        {
          id: OMP_PROFILE_ID,
          name: "Draft Worker",
          provider: "omp",
          modelId: "openai-codex/gpt-5.4",
        },
      ],
      modelRouting: "manual",
    };

    await agentManager.createAgent(
      {
        provider: "antigravity",
        cwd: root,
        title: "Architect",
        featureValues: { workflow_mode: "team", team_setup: setup },
      },
      LEAD_ID,
      {
        workspaceId: WORKSPACE_ID,
        persistSession: true,
        sourceKind: "user",
      },
    );
    const leadCatalog = await agyClient.fetchCatalog();

    const leadSession = acpSessions[0]!;
    const leadMcpSpec = leadSession.newRequest.mcpServers[0]!;
    if (!("command" in leadMcpSpec)) throw new Error("Expected lead stdio MCP server");

    const turn1 = agentManager.runAgent(
      LEAD_ID,
      "Collect references and show me a draft. Ask before proceeding, then audit the release.",
      { sourceKind: "user" },
    );
    await vi.waitFor(() => expect(leadSession.prompts).toHaveLength(1));

    const makeEnv = (entries: Array<{ name: string; value: string }>) => {
      const env: Record<string, string> = {};
      for (const [key, val] of Object.entries(process.env)) {
        if (val !== undefined) env[key] = val;
      }
      for (const entry of entries) env[entry.name] = entry.value;
      return env;
    };

    const leadMcp = new McpClient({ name: "lead-mcp-client", version: "1.0.0" });
    await leadMcp.connect(
      new StdioClientTransport({
        command: leadMcpSpec.command,
        args: leadMcpSpec.args,
        env: makeEnv(leadMcpSpec.env),
      }),
    );

    const revClients: McpClient[] = [];
    try {
      const draftDispatch = await leadMcp.callTool({
        name: "team_dispatch",
        arguments: {
          assignments: [
            {
              key: "draft",
              name: "Draft Worker",
              assignment: "Collect references. Save temporary files outside the checkout only.",
              dependsOn: [],
              files: [],
              readOnly: false,
            },
          ],
        },
      });
      expect(draftDispatch.isError, JSON.stringify(draftDispatch.content)).not.toBe(true);
      const draft = z
        .object({ assignments: z.array(z.object({ workerId: z.string() })) })
        .parse(draftDispatch.structuredContent).assignments[0]!;
      leadSession.prompts[0]!.finish("Collecting references.");
      await turn1;
      const draftSummary = "References collected; the draft is ready.";
      await (await ompRuntime.turn(draft.workerId)).finish(draftSummary);
      await vi.waitFor(() => expect(leadSession.prompts).toHaveLength(2));
      expect(leadSession.prompts[1]!.request.prompt).toContainEqual(
        expect.objectContaining({ type: "text", text: expect.stringContaining(draftSummary) }),
      );

      const wait = await leadMcp.callTool({ name: "team_wait_for_user", arguments: {} });
      expect(wait.isError, JSON.stringify(wait.content)).not.toBe(true);
      leadSession.prompts[1]!.finish("Here is the draft. May I proceed?");
      await vi.waitFor(async () => {
        expect((await teamService.get(LEAD_ID))?.cycle).toMatchObject({
          number: 1,
          phase: "awaiting_user",
          error: null,
          reviewGate: { required: 2, passed: 0, state: "waiting" },
        });
      });

      const replyText = "Yes, proceed with the draft.";
      const reply = agentManager.runAgent(LEAD_ID, replyText, { sourceKind: "user" });
      await vi.waitFor(() => expect(leadSession.prompts).toHaveLength(3));
      expect(leadSession.prompts[2]!.request.prompt).toContainEqual(
        expect.objectContaining({ type: "text", text: expect.stringContaining(replyText) }),
      );
      const prematureFinish = await leadMcp.callTool({
        name: "team_finish",
        arguments: { summary: "User approved the draft." },
      });
      expect(prematureFinish).toMatchObject({
        isError: true,
        content: [
          expect.objectContaining({ text: expect.stringMatching(/2 distinct passing.*0 passed/i) }),
        ],
      });

      const dispatchRes = await leadMcp.callTool({
        name: "team_dispatch",
        arguments: {
          assignments: [
            {
              key: "rev-sec",
              name: "Auth Audit",
              assignment: "Review authentication boundaries.",
              dependsOn: [],
              files: [],
              readOnly: true,
              role: "reviewer",
              reviewFocus: "security",
            },
            {
              key: "rev-perf",
              name: "Perf Audit",
              assignment: "Review hot path allocations.",
              dependsOn: [],
              files: [],
              readOnly: true,
              role: "reviewer",
              reviewFocus: "performance",
            },
          ],
        },
      });
      expect(dispatchRes.isError, JSON.stringify(dispatchRes.content)).not.toBe(true);
      const dispatched = z
        .object({
          assignments: z.array(
            z.object({
              workerId: z.string(),
              provider: z.string(),
              modelId: z.string().nullable(),
            }),
          ),
        })
        .parse(dispatchRes.structuredContent).assignments;
      expect(dispatched).toEqual([
        expect.objectContaining({ provider: "antigravity", modelId: "gemini-4-neon" }),
        expect.objectContaining({ provider: "antigravity", modelId: "gemini-4-neon" }),
      ]);

      leadSession.prompts[2]!.finish("Dispatched both Antigravity reviewers.");
      await reply;

      // Wait for both Antigravity Reviewer ACP sessions to open with omp_team MCP servers.
      await vi.waitFor(() => expect(acpSessions).toHaveLength(3));
      const reviewerSessions = [acpSessions[1]!, acpSessions[2]!];
      for (const revSession of reviewerSessions) {
        await vi.waitFor(() => expect(revSession.prompts).toHaveLength(1));
        expect(revSession.newRequest.mcpServers).toHaveLength(1);
        expect(revSession.newRequest._meta).toEqual({
          antigravity: {
            systemPrompt: { append: expect.stringContaining("team_submit_review") },
          },
        });
        const revMcpSpec = revSession.newRequest.mcpServers[0]!;
        if (!("command" in revMcpSpec)) throw new Error("Expected reviewer stdio MCP server");
        const revClient = new McpClient({ name: "reviewer-mcp-client", version: "1.0.0" });
        revClients.push(revClient);
        await revClient.connect(
          new StdioClientTransport({
            command: revMcpSpec.command,
            args: revMcpSpec.args,
            env: makeEnv(revMcpSpec.env),
          }),
        );
        // Reviewer MCP exposes ONLY the 6 reviewer tools (no team_dispatch, no team_finish!).
        const tools = await revClient.listTools();
        expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
          "team_checkpoint",
          "team_list",
          "team_notes",
          "team_read_mailbox",
          "team_send_message",
          "team_submit_review",
        ]);
        const submitRes = await revClient.callTool({
          name: "team_submit_review",
          arguments: {
            verdict: "pass",
            evidence: "Checked all paths cleanly via Antigravity CLI.",
          },
        });
        expect(submitRes.isError, JSON.stringify(submitRes.content)).not.toBe(true);
        revSession.prompts[0]!.finish("Passed independent review.");
      }

      // Review gate passes (2/2), Lead wakes up and finishes cycle!
      await vi.waitFor(() => expect(leadSession.prompts).toHaveLength(4));
      const finishRes = await leadMcp.callTool({
        name: "team_finish",
        arguments: { summary: "Antigravity reviewers verified security and performance." },
      });
      expect(finishRes.isError, JSON.stringify(finishRes.content)).not.toBe(true);
      leadSession.prompts[3]!.finish("Cycle complete.");

      await vi.waitFor(async () => {
        const view = await teamService.get(LEAD_ID);
        expect(view?.cycle).toMatchObject({ number: 1, phase: "completed" });
      });
      const finalView = await teamService.get(LEAD_ID);
      expect(finalView?.cycle?.reviewGate).toEqual({ required: 2, passed: 2, state: "passed" });
      expect(finalView?.cycle?.workers.map((w) => w.name).sort()).toEqual([
        "Draft Worker",
        "Security Guard · Auth Audit",
        "Security Guard · Perf Audit",
      ]);
      expect.soft(await agyClient.fetchCatalog()).toEqual(leadCatalog);
      const fresh = await agentManager.createAgent(
        { provider: "antigravity", cwd: root, model: "default" },
        undefined,
        {},
      );
      expect(fresh.runtimeInfo?.model).toBe("gemini-4-carbon");
    } finally {
      for (const client of revClients) await client.close();
      await leadMcp.close();
    }
  });

  test("replaces only the running Antigravity Lead turn on mid-cycle user message without interrupting active Workers", async () => {
    const setup: TeamSetup = {
      leadName: "Architect",
      workers: [
        {
          id: OMP_PROFILE_ID,
          name: "GPT Worker",
          provider: "omp",
          modelId: "openai-codex/gpt-5.4",
        },
      ],
      modelRouting: "manual",
    };

    await agentManager.createAgent(
      {
        provider: "antigravity",
        cwd: root,
        title: "Architect",
        featureValues: { workflow_mode: "team", team_setup: setup },
      },
      LEAD_ID,
      {
        workspaceId: WORKSPACE_ID,
        persistSession: true,
        sourceKind: "user",
      },
    );

    const leadSession = acpSessions[0]!;
    const acpMcp = leadSession.newRequest.mcpServers[0]!;
    if (!("command" in acpMcp)) throw new Error("Expected stdio MCP server");

    const turn1Promise = agentManager.runAgent(LEAD_ID, "Start implementing the API.", {
      sourceKind: "user",
    });
    await vi.waitFor(() => expect(leadSession.prompts).toHaveLength(1));

    const mcpEnv: Record<string, string> = {};
    for (const [key, val] of Object.entries(process.env)) {
      if (val !== undefined) mcpEnv[key] = val;
    }
    for (const entry of acpMcp.env) {
      mcpEnv[entry.name] = entry.value;
    }
    const mcpClient = new McpClient({ name: "lead-interrupt-test", version: "1.0.0" });
    await mcpClient.connect(
      new StdioClientTransport({
        command: acpMcp.command,
        args: acpMcp.args,
        env: mcpEnv,
      }),
    );

    try {
      const dispatchRes = await mcpClient.callTool({
        name: "team_dispatch",
        arguments: {
          assignments: [
            {
              key: "gpt-impl",
              profileId: OMP_PROFILE_ID,
              name: "GPT Worker",
              assignment: "Implement core API.",
              dependsOn: [],
              files: ["src/api.ts"],
              readOnly: false,
            },
          ],
        },
      });
      expect(dispatchRes.isError, JSON.stringify(dispatchRes.content)).not.toBe(true);
      const workerId = z
        .object({ assignments: z.array(z.object({ workerId: z.string() })) })
        .parse(dispatchRes.structuredContent).assignments[0]!.workerId;

      const workerTurn = await ompRuntime.turn(workerId);
      await vi.waitFor(async () => {
        const view = await teamService.get(LEAD_ID);
        expect(view?.cycle?.workers[0]?.phase).toBe("running");
      });

      // While BOTH Antigravity Lead Turn 1 and GPT Worker are actively running,
      // user sends a mid-turn message. It must cancel only the Lead's turn and
      // keep the cycle and Worker running.
      const sendResult = await sendPromptToAgent({
        agentManager,
        agentStorage,
        agentId: LEAD_ID,
        prompt: "Also make sure we keep backward compatibility.",
        sourceKind: "user",
        activeTurnBehavior: "steer",
        replaceOnSteerUnavailable: true,
        clearPendingPermissions: true,
        logger,
      });
      expect(sendResult).toEqual({ disposition: "turn_started" });

      await expect(turn1Promise).resolves.toMatchObject({ canceled: true });
      expect(leadSession.prompts[0]!.canceled).toBe(true);
      await vi.waitFor(() => expect(leadSession.prompts).toHaveLength(2));

      const prompt2Text = leadSession.prompts[1]!.request.prompt.map((block) =>
        block.type === "text" ? block.text : "",
      ).join("");
      expect(prompt2Text).toContain("<desktop_team_brief>");
      expect(prompt2Text).toContain("Also make sure we keep backward compatibility.");
      expect(prompt2Text).toContain(workerId);

      // Cycle stayed running without error and the active Worker was NOT interrupted.
      const midView = await teamService.get(LEAD_ID);
      expect(midView?.cycle).toMatchObject({
        number: 1,
        phase: "running",
        error: null,
      });
      expect(midView?.cycle?.workers[0]).toMatchObject({
        id: workerId,
        phase: "running",
      });
      expect(workerTurn.session.abortRequested).toBe(false);

      leadSession.prompts[1]!.finish("Noted; keeping the running Worker going.");
      await workerTurn.finish("API implemented with compatibility preserved.");

      // Lead wakes up for results review turn 3 and finishes the cycle cleanly.
      await vi.waitFor(() => expect(leadSession.prompts).toHaveLength(3));
      const finishRes = await mcpClient.callTool({
        name: "team_finish",
        arguments: { summary: "Done after redirecting the Lead mid-turn." },
      });
      expect(finishRes.isError, JSON.stringify(finishRes.content)).not.toBe(true);
      leadSession.prompts[2]!.finish("Cycle complete.");

      await vi.waitFor(async () => {
        expect((await teamService.get(LEAD_ID))?.cycle).toMatchObject({
          number: 1,
          phase: "completed",
          summary: "Done after redirecting the Lead mid-turn.",
        });
      });
    } finally {
      await mcpClient.close();
    }
  });

  test("replaces an active Antigravity Lead turn before any Worker is dispatched without creating a new cycle", async () => {
    const setup: TeamSetup = {
      leadName: "Architect",
      workers: [
        {
          id: OMP_PROFILE_ID,
          name: "GPT Worker",
          provider: "omp",
          modelId: "openai-codex/gpt-5.4",
        },
      ],
      modelRouting: "manual",
    };

    await agentManager.createAgent(
      {
        provider: "antigravity",
        cwd: root,
        title: "Architect",
        featureValues: { workflow_mode: "team", team_setup: setup },
      },
      LEAD_ID,
      {
        workspaceId: WORKSPACE_ID,
        persistSession: true,
        sourceKind: "user",
      },
    );

    const leadSession = acpSessions[0]!;
    const turn1Promise = agentManager.runAgent(LEAD_ID, "Wrong initial direction.", {
      sourceKind: "user",
    });
    await vi.waitFor(() => expect(leadSession.prompts).toHaveLength(1));

    const sendResult = await sendPromptToAgent({
      agentManager,
      agentStorage,
      agentId: LEAD_ID,
      prompt: "Actually just answer directly without dispatching.",
      sourceKind: "user",
      activeTurnBehavior: "steer",
      replaceOnSteerUnavailable: true,
      clearPendingPermissions: true,
      logger,
    });
    expect(sendResult).toEqual({ disposition: "turn_started" });
    await expect(turn1Promise).resolves.toMatchObject({ canceled: true });
    await vi.waitFor(() => expect(leadSession.prompts).toHaveLength(2));

    expect((await teamService.get(LEAD_ID))?.cycle).toMatchObject({
      number: 1,
      phase: "running",
      error: null,
      workers: [],
    });

    leadSession.prompts[1]!.finish("Answered directly.");
    await vi.waitFor(async () => {
      expect((await teamService.get(LEAD_ID))?.cycle).toMatchObject({
        number: 1,
        phase: "ready",
        error: null,
      });
    });
  });
});
