import { execSync } from "child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { promises as fs } from "node:fs";
import { tmpdir } from "os";
import { join } from "path";
import pino from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  assertPullRequestAutoMergeDisableReady,
  assertPullRequestAutoMergeEnableReady,
} from "../services/github-service.js";
import { CLIENT_CAPS } from "@omp-desktop/protocol/client-capabilities";
import type { WorkspaceDescriptorPayload } from "@omp-desktop/protocol/messages";
import {
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  FileTransferOpcode,
  type FileTransferFrame,
} from "@omp-desktop/protocol/binary-frames/index";
import { isSessionRpcAllowed, Session } from "./session.js";
import { DownloadTokenStore } from "./file-download/token-store.js";
import { StructuredAgentFallbackError } from "./agent/agent-response-loop.js";
import { AgentStorage, type StoredAgentRecord } from "./agent/agent-storage.js";
import { AgentManager, type AgentManagerEvent } from "./agent/agent-manager.js";
import type { ProviderSnapshotManager } from "./agent/provider-snapshot-manager.js";
import { OmpAgentClient } from "./agent/providers/omp/agent.js";
import * as workflowImages from "./agent/providers/omp/generate-workflow-image.js";
import { ompHistoryRuntimeSettings } from "./agent/providers/omp/test-utils/history-sdk.js";
import { FakeRewindSession } from "./agent/rewind/test-rewind-session.js";
import type { AgentPersistenceHandle } from "./agent/agent-sdk-types.js";
import { WorkspaceLabelError, type WorkspaceLabelService } from "./workspace-labels/index.js";
import { createPersistedProjectRecord } from "./workspace-registry.js";
import { deriveProjectKey } from "./project-key.js";
import type { SessionOptions } from "./session.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "./messages.js";
import {
  asSessionInternals as asSessionInternalsHelper,
  asAgentManager,
  asAgentStorage,
  asDownloadTokenStore,
  asPushNotifications,
  asScheduleBackend,
  asCheckoutDiffManager,
  asGitHubService,
  asWorkspaceGitService,
  asDaemonConfigStore,
  createProviderSnapshotManagerStub,
} from "./test-utils/session-stubs.js";
import { isPlatform } from "../test-utils/platform.js";
import {
  GitHubAuthenticationError,
  GitHubHostNotConfiguredError,
} from "../services/github-service.js";
import type { GitHubService } from "../services/github-service.js";
import type { CheckDetails, ForgeService } from "../services/forge-service.js";
import type { GitHubPullRequestStatusFacts } from "../services/github-facts.js";

interface SessionHandlerInternals {
  interruptAgentIfRunning(agentId: string): Promise<void>;
  handleCheckoutMergeRequest(params: unknown): Promise<unknown>;
  handleCheckoutMergeFromBaseRequest(params: unknown): Promise<unknown>;
  handleCheckoutCommitRequest(params: unknown): Promise<unknown>;
  handleCheckoutPrCreateRequest(params: unknown): Promise<unknown>;
  handleCheckoutPrMergeRequest(params: unknown): Promise<unknown>;
  handleCheckoutForgeSetAutoMergeRequest(params: unknown): Promise<unknown>;
  handleCheckoutPullRequest(params: unknown): Promise<unknown>;
  handleCheckoutPushRequest(params: unknown): Promise<unknown>;
  handleCheckoutRefreshRequest(params: unknown): Promise<unknown>;
  handleCheckoutStatusRequest(params: unknown): Promise<unknown>;
  describeWorkspaceRecord(...args: unknown[]): Promise<WorkspaceDescriptorPayload>;
  describeWorkspaceRecordWithGitData(...args: unknown[]): Promise<WorkspaceDescriptorPayload>;
  handleValidateBranchRequest(params: unknown): Promise<unknown>;
  handleCheckoutSwitchBranchRequest(params: unknown): Promise<unknown>;
  handleBranchSuggestionsRequest(params: unknown): Promise<unknown>;
  handleStashListRequest(params: unknown): Promise<unknown>;
  handleStashSaveRequest(params: unknown): Promise<unknown>;
  handleStashPopRequest(params: unknown): Promise<unknown>;
  createPaseoWorktree(params: unknown): Promise<unknown>;
  handleStartWorkspaceScriptRequest(params: unknown): Promise<unknown>;
}

function asSessionInternals(session: Session): SessionHandlerInternals {
  return asSessionInternalsHelper<SessionHandlerInternals>(session);
}

function createBinaryMessageHandler(
  binaryMessages: Uint8Array[] | undefined,
): ((frame: Uint8Array) => void) | undefined {
  if (!binaryMessages) {
    return undefined;
  }
  return (frame) => {
    binaryMessages.push(frame);
  };
}

test("interruptAgentIfRunning rejects when graceful cancellation is refused", async () => {
  const agentId = "11111111-1111-4111-8111-111111111111";
  const session = createSessionForTest({
    agentManager: {
      getAgent: vi.fn(() => ({ id: agentId, provider: "codex", lifecycle: "running" })),
      hasInFlightRun: vi.fn(() => true),
      cancelAgentRun: vi.fn(async () => ({ status: "refused" as const })),
    },
  });

  await expect(asSessionInternals(session).interruptAgentIfRunning(agentId)).rejects.toMatchObject({
    code: "agent_cancellation_unacknowledged",
  });
});

test("cancel_agent_request reports refusal only through its response", async () => {
  const agentId = "11111111-1111-4111-8111-111111111111";
  const messages: SessionOutboundMessage[] = [];
  const getAgent = vi
    .fn()
    .mockReturnValueOnce({ id: agentId, provider: "codex", lifecycle: "running" })
    .mockReturnValue(null);
  const session = createSessionForTest({
    messages,
    agentManager: {
      getAgent,
      hasInFlightRun: vi.fn(() => true),
      cancelAgentRun: vi.fn(async () => ({ status: "refused" as const })),
    },
  });

  await session.handleMessage({
    type: "cancel_agent_request",
    agentId,
    requestId: "cancel-refused",
  });

  expect(messages).toEqual([
    {
      type: "cancel_agent_response",
      payload: {
        requestId: "cancel-refused",
        agentId,
        agent: null,
        error: expect.any(String),
        errorCode: "agent_cancellation_unacknowledged",
      },
    },
  ]);
});

test.each(["confirmed", "unconfirmed"] as const)(
  "explicit target-runtime recovery reports only %s termination through the cancel response",
  async (outcome) => {
    const agentId = "11111111-1111-4111-8111-111111111111";
    const messages: SessionOutboundMessage[] = [];
    const termination = Promise.withResolvers<void>();
    const cancelAgentRun = vi.fn(async () => ({ status: "refused" as const }));
    const recoverAgentRuntime = vi.fn(async () => {
      await termination.promise;
    });
    const session = createSessionForTest({
      messages,
      agentManager: {
        getAgent: vi
          .fn()
          .mockReturnValueOnce({ id: agentId, provider: "omp", lifecycle: "running" })
          .mockReturnValue(null),
        cancelAgentRun,
        recoverAgentRuntime,
      },
    });
    const request = session.handleMessage({
      type: "cancel_agent_request",
      agentId,
      requestId: "controlled-recovery",
      force: true,
    });
    await Promise.resolve();
    expect(messages).toEqual([]);
    if (outcome === "confirmed") termination.resolve();
    else termination.reject(new Error("process exit or host work could not be confirmed"));
    await request;
    expect(recoverAgentRuntime).toHaveBeenCalledWith(agentId);
    expect(cancelAgentRun).not.toHaveBeenCalled();
    expect(messages).toEqual([
      {
        type: "cancel_agent_response",
        payload: {
          requestId: "controlled-recovery",
          agentId,
          agent: null,
          error: outcome === "confirmed" ? null : expect.stringContaining("could not be confirmed"),
        },
      },
    ]);
  },
);

test.each(["running", "initializing"] as const)(
  "cancel_agent_request returns a stopped snapshot for an unloaded %s conversation",
  async (lastStatus) => {
    const agentId = "11111111-1111-4111-8111-111111111111";
    const record: StoredAgentRecord = {
      id: agentId,
      provider: "omp",
      cwd: "/workspace/project",
      createdAt: "2026-11-03T01:00:00.000Z",
      updatedAt: "2026-11-03T04:48:54.757Z",
      labels: {},
      lastStatus,
      persistence: { provider: "omp", sessionId: "preserved-session" },
    };
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentManager: { getAgent: () => null },
      agentStorage: { get: async () => record },
    });

    await session.handleMessage({
      type: "cancel_agent_request",
      agentId,
      requestId: "cancel-unloaded",
    });

    expect(messages).toMatchObject([
      {
        type: "cancel_agent_response",
        payload: {
          agentId,
          agent: { status: "closed", activeTurn: null },
          error: null,
        },
      },
    ]);
    expect(record.lastStatus).toBe(lastStatus);
    expect(record.persistence).toEqual({ provider: "omp", sessionId: "preserved-session" });
  },
);

test("cancel_agent_request reports an unknown agent instead of returning success", async () => {
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({
    messages,
    agentManager: { getAgent: () => null },
    agentStorage: { get: async () => null },
  });

  await session.handleMessage({
    type: "cancel_agent_request",
    agentId: "11111111-1111-4111-8111-111111111111",
    requestId: "cancel-unknown",
  });

  expect(messages).toMatchObject([
    {
      type: "cancel_agent_response",
      payload: { agent: null, error: expect.stringMatching(/not found/) },
    },
  ]);
});

test("cancel_provider_subagent_request reports native refusal without stopping its parent", async () => {
  const messages: SessionOutboundMessage[] = [];
  const cancelProviderSubagent = vi.fn(async () => {
    throw new Error("Stopping native OMP subagents requires OMP v18.4.9 or newer");
  });
  const cancelAgentRun = vi.fn();
  const session = createSessionForTest({
    messages,
    agentManager: { cancelProviderSubagent, cancelAgentRun },
  });
  await session.handleMessage({
    type: "cancel_provider_subagent_request",
    parentAgentId: "parent",
    subagentId: "child",
    requestId: "request-1",
  });
  expect(cancelProviderSubagent).toHaveBeenCalledWith("parent", "child");
  expect(cancelAgentRun).not.toHaveBeenCalled();
  expect(messages).toEqual([
    {
      type: "cancel_provider_subagent_response",
      payload: {
        parentAgentId: "parent",
        subagentId: "child",
        requestId: "request-1",
        error: "Stopping native OMP subagents requires OMP v18.4.9 or newer",
      },
    },
  ]);
});

test("legacy cancel_agent_request reports refusal through the activity log", async () => {
  const agentId = "11111111-1111-4111-8111-111111111111";
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({
    messages,
    agentManager: {
      getAgent: vi.fn(() => ({ id: agentId, provider: "codex", lifecycle: "running" })),
      hasInFlightRun: vi.fn(() => true),
      cancelAgentRun: vi.fn(async () => ({ status: "refused" as const })),
    },
  });

  await session.handleMessage({ type: "cancel_agent_request", agentId });

  expect(messages).toEqual([
    {
      type: "activity_log",
      payload: {
        id: expect.any(String),
        timestamp: expect.any(Date),
        type: "error",
        content: expect.stringContaining(
          "Failed to cancel running agent on request: Cannot stop agent 11111111-1111-4111-8111-111111111111 because its active run cancellation was not acknowledged",
        ),
      },
    },
  ]);
});

const checkoutGitMocks = vi.hoisted(() => ({
  checkoutResolvedBranch: vi.fn(),
  commitChanges: vi.fn(),
  createPullRequest: vi.fn(),
  getCachedCheckoutShortstat: vi.fn(),
  getCheckoutStatus: vi.fn(),
  listBranchSuggestions: vi.fn(),
  mergeFromBase: vi.fn(),
  mergeToBase: vi.fn(),
  pullCurrentBranch: vi.fn(),
  pushCurrentBranch: vi.fn(),
  renameCurrentBranch: vi.fn(),
  resolveBranchCheckout: vi.fn(),
  warmCheckoutShortstatInBackground: vi.fn(),
}));

const agentResponseMocks = vi.hoisted(() => ({
  generateStructuredAgentResponseWithFallback: vi.fn(),
}));

const spawnMocks = vi.hoisted(() => ({
  spawnWorkspaceScript: vi.fn(),
}));

const gitCommandMocks = vi.hoisted(() => ({
  runGitCommand: vi.fn(),
}));

const paseoWorktreeServiceMocks = vi.hoisted(() => ({
  createPaseoWorktree: vi.fn(),
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

vi.mock("../utils/checkout-git.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils/checkout-git.js")>();
  return {
    ...actual,
    checkoutResolvedBranch: checkoutGitMocks.checkoutResolvedBranch,
    commitChanges: checkoutGitMocks.commitChanges,
    createPullRequest: checkoutGitMocks.createPullRequest,
    getCachedCheckoutShortstat: checkoutGitMocks.getCachedCheckoutShortstat,
    getCheckoutStatus: checkoutGitMocks.getCheckoutStatus,
    listBranchSuggestions: checkoutGitMocks.listBranchSuggestions,
    mergeFromBase: checkoutGitMocks.mergeFromBase,
    mergeToBase: checkoutGitMocks.mergeToBase,
    pullCurrentBranch: checkoutGitMocks.pullCurrentBranch,
    pushCurrentBranch: checkoutGitMocks.pushCurrentBranch,
    renameCurrentBranch: checkoutGitMocks.renameCurrentBranch,
    resolveBranchCheckout: checkoutGitMocks.resolveBranchCheckout,
    warmCheckoutShortstatInBackground: checkoutGitMocks.warmCheckoutShortstatInBackground,
  };
});

vi.mock("./paseo-worktree-service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./paseo-worktree-service.js")>();
  return {
    ...actual,
    createPaseoWorktree: paseoWorktreeServiceMocks.createPaseoWorktree,
  };
});

vi.mock("../utils/run-git-command.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils/run-git-command.js")>();
  return {
    ...actual,
    runGitCommand: gitCommandMocks.runGitCommand,
  };
});

vi.mock("./agent/agent-response-loop.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./agent/agent-response-loop.js")>();
  return {
    ...actual,
    generateStructuredAgentResponseWithFallback:
      agentResponseMocks.generateStructuredAgentResponseWithFallback,
  };
});

vi.mock("./worktree-bootstrap.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./worktree-bootstrap.js")>();
  return {
    ...actual,
    spawnWorkspaceScript: spawnMocks.spawnWorkspaceScript,
  };
});

vi.mock("./agent/providers/omp/generate-workflow-image.js", async (importOriginal) => ({
  ...(await importOriginal<typeof workflowImages>()),
  generateWorkflowImage: vi.fn(),
}));

interface SessionForTestOptions {
  scopes?: readonly string[];
  serviceOrigin?: boolean;
  agentManager?: { [K in keyof SessionOptions["agentManager"]]?: unknown };
  agentStorage?: { [K in keyof SessionOptions["agentStorage"]]?: unknown };
  github?: Partial<ForgeService & GitHubService>;
  checkoutDiffManager?: { scheduleRefreshForCwd: ReturnType<typeof vi.fn> };
  workspaceGitService?: {
    getCheckout?: ReturnType<typeof vi.fn>;
    getCheckoutDiff?: ReturnType<typeof vi.fn>;
    getSnapshot?: ReturnType<typeof vi.fn>;
    suggestBranchesForCwd?: ReturnType<typeof vi.fn>;
    listStashes?: ReturnType<typeof vi.fn>;
    peekSnapshot?: ReturnType<typeof vi.fn>;
    validateBranchRef?: ReturnType<typeof vi.fn>;
    hasLocalBranch?: ReturnType<typeof vi.fn>;
    resolveRepoRemoteUrl?: ReturnType<typeof vi.fn>;
    resolveRepoRoot?: ReturnType<typeof vi.fn>;
    resolveForge?: ReturnType<typeof vi.fn>;
    getWorkspaceGitMetadata?: ReturnType<typeof vi.fn>;
    getProjectSlug?: ReturnType<typeof vi.fn>;
  };
  workspaceRegistry?: { get: ReturnType<typeof vi.fn> };
  projectRegistry?: Partial<SessionOptions["projectRegistry"]>;
  terminalManager?: SessionOptions["terminalManager"];
  serviceProxy?: SessionOptions["serviceProxy"];
  scriptRuntimeStore?: SessionOptions["scriptRuntimeStore"];
  getDaemonTcpPort?: () => number | null;
  getDaemonTcpHost?: () => string | null;
  providerSnapshotManager?: ProviderSnapshotManager;
  daemonConfigStore?: { [K in keyof SessionOptions["daemonConfigStore"]]?: unknown };
  hubExecutionAgents?: SessionOptions["hubExecutionAgents"];
  paseoHome?: string;
  serverId?: SessionOptions["serverId"];
  daemonVersion?: SessionOptions["daemonVersion"];
  daemonRuntimeConfig?: SessionOptions["daemonRuntimeConfig"];
  downloadTokenStore?: SessionOptions["downloadTokenStore"];
  pushNotifications?: SessionOptions["pushNotifications"];
  messages?: unknown[];
  targetedMessages?: Array<{ source: object; message: SessionOutboundMessage }>;
  binaryMessages?: Uint8Array[];
  pluginRuntime?: SessionOptions["pluginRuntime"];
  orchestrationSkills?: SessionOptions["orchestrationSkills"];
  workspaceLabelService?: WorkspaceLabelService;
}

function createSessionForTest(options: SessionForTestOptions = {}): Session {
  const logger = pino({ level: "silent" });
  let coldHistoryClient: OmpAgentClient | undefined;
  const github = options.github ?? {
    invalidate: vi.fn(),
    searchIssuesAndPrs: vi.fn(),
    createPullRequest: vi.fn(),
    mergePullRequest: vi.fn(),
  };
  const checkoutDiffManager = options.checkoutDiffManager ?? {
    scheduleRefreshForCwd: vi.fn(),
  };
  const workspaceGitService = {
    getCheckout: vi.fn(),
    getCheckoutDiff: vi.fn(),
    getSnapshot: vi.fn(),
    suggestBranchesForCwd: vi.fn(),
    listStashes: vi.fn(),
    peekSnapshot: vi.fn(),
    validateBranchRef: vi.fn(),
    hasLocalBranch: vi.fn(),
    resolveRepoRemoteUrl: vi.fn(),
    resolveRepoRoot: vi.fn(),
    getWorkspaceGitMetadata: vi.fn(),
    resolveForge: vi.fn().mockResolvedValue({ forge: "github", service: github }),
    // Mirror production: invalidateForge resolves the forge and busts the
    // adapter's cache. The resolved forge here is github, so delegate to it.
    invalidateForge: vi.fn((cwd: string) => github.invalidate({ cwd })),
    getProjectSlug: vi.fn(),
    ...options.workspaceGitService,
  };
  const messages = options.messages ?? [];

  const sessionOptions: SessionOptions = {
    clientId: "test-client",
    ...(options.serviceOrigin ? { serviceOrigin: true } : {}),
    onMessage: (message) => messages.push(message),
    ...(options.targetedMessages
      ? {
          onMessageToSource: (source: object, message: SessionOutboundMessage) =>
            options.targetedMessages?.push({ source, message }),
        }
      : {}),
    onBinaryMessage: createBinaryMessageHandler(options.binaryMessages),
    logger,
    downloadTokenStore: options.downloadTokenStore ?? asDownloadTokenStore(),
    pushNotifications: options.pushNotifications ?? asPushNotifications(),
    paseoHome: options.paseoHome ?? "/tmp/paseo-home",
    agentManager: asAgentManager({
      listAgents: vi.fn(() => []),
      listProviderSubagentActivity: vi.fn(() => []),
      supportsOmpTeamWorkflow: () => false,
      supportsOmpBtw: () => false,
      subscribe: vi.fn(() => () => {}),
      getRegisteredClient: vi.fn(
        () =>
          (coldHistoryClient ??= new OmpAgentClient({
            logger,
            runtimeSettings: ompHistoryRuntimeSettings,
          })),
      ),
      ...options.agentManager,
    }),
    agentStorage: asAgentStorage({
      get: vi.fn().mockResolvedValue(undefined),
      list: vi.fn().mockResolvedValue([]),
      ...options.agentStorage,
    }),
    projectRegistry: {
      list: vi.fn().mockResolvedValue([]),
      get: vi.fn(),
      getOrCreateActiveByRoot: vi.fn(),
      upsert: vi.fn(),
      archive: vi.fn(),
      remove: vi.fn(),
      initialize: vi.fn(),
      existsOnDisk: vi.fn(),
      ...options.projectRegistry,
    },
    workspaceRegistry: options.workspaceRegistry ?? {
      get: vi.fn(),
      list: vi.fn().mockResolvedValue([]),
    },
    workspaceLabelService: options.workspaceLabelService,
    scheduleService: asScheduleBackend(),
    checkoutDiffManager: asCheckoutDiffManager(checkoutDiffManager),
    github: asGitHubService(github),
    workspaceGitService: asWorkspaceGitService(workspaceGitService),
    daemonConfigStore:
      options.daemonConfigStore ??
      asDaemonConfigStore({
        get: vi.fn(() => ({
          mcp: { injectIntoAgents: false },
          providers: {},
        })),
        onChange: vi.fn(() => () => {}),
      }),
    pluginRuntime: options.pluginRuntime,
    orchestrationSkills: options.orchestrationSkills,
    terminalManager: options.terminalManager ?? null,
    providerSnapshotManager:
      options.providerSnapshotManager ?? createProviderSnapshotManagerStub().manager,
    hubExecutionAgents: options.hubExecutionAgents,
    serviceProxy: options.serviceProxy,
    scriptRuntimeStore: options.scriptRuntimeStore,
    getDaemonTcpPort: options.getDaemonTcpPort,
    getDaemonTcpHost: options.getDaemonTcpHost,
    serverId: options.serverId,
    daemonVersion: options.daemonVersion,
    daemonRuntimeConfig: options.daemonRuntimeConfig,
    scopes: options.scopes ?? ["*"],
  };
  return new Session(sessionOptions);
}

describe("direct image generation", () => {
  const request: Extract<SessionInboundMessage, { type: "images.generate.request" }> = {
    type: "images.generate.request",
    requestId: "00000000-0000-4000-8000-000000000001",
    input: { prompt: "Draw an island", images: [] },
  };
  const config = {
    enabled: true,
    provider: "openai",
    backend: "openai-api",
    model: "gpt-image-2",
    apiKeyConfigured: true,
    apiKeySource: "config",
    apiKey: "private-test-key",
  } as const;

  test.each(["cancel", "disconnect"])(
    "aborts only the originating socket's image request on %s",
    async (ending) => {
      const image = { data: "aGVsbG8=", mimeType: "image/png" } as const;
      const output = Promise.withResolvers<typeof image>();
      const adapter = vi.mocked(workflowImages.generateWorkflowImage);
      adapter.mockReturnValueOnce(output.promise);
      const source = {};
      const otherSocket = {};
      const messages: SessionOutboundMessage[] = [];
      const targetedMessages: Array<{ source: object; message: SessionOutboundMessage }> = [];
      const session = createSessionForTest({
        messages,
        targetedMessages,
        daemonConfigStore: asDaemonConfigStore({ getImageGenerationRuntimeConfig: () => config }),
      });
      try {
        const run = session.handleMessage(request, source);
        expect(adapter).toHaveBeenLastCalledWith(request.input, config, expect.any(AbortSignal), {
          runtimeSettings: undefined,
        });
        const signal = adapter.mock.calls.at(-1)![2];
        const cancel = { type: "images.generate.cancel", requestId: request.requestId } as const;
        await session.handleMessage(cancel, otherSocket);
        expect(signal.aborted).toBe(false);
        if (ending === "cancel") {
          await session.handleMessage(cancel, source);
        } else {
          session.clearAgentTimelineSubscription(source);
        }
        expect(signal.aborted).toBe(true);
        output.resolve(image);
        await run;
        expect(targetedMessages).toEqual(
          ending === "cancel"
            ? [
                {
                  source,
                  message: {
                    type: "images.generate.response",
                    payload: {
                      requestId: request.requestId,
                      ok: false,
                      error: "Image generation was canceled",
                    },
                  },
                },
              ]
            : [],
        );
        expect(messages).toEqual([]);
      } finally {
        output.resolve(image);
        await session.cleanup();
      }
    },
  );

  test("requires enabled host settings and redacts unexpected upstream failures", async () => {
    let enabled = false;
    const messages: SessionOutboundMessage[] = [];
    const adapter = vi.mocked(workflowImages.generateWorkflowImage);
    const session = createSessionForTest({
      messages,
      daemonConfigStore: asDaemonConfigStore({
        getImageGenerationRuntimeConfig: () => ({ ...config, enabled }),
      }),
    });
    try {
      const initialCalls = adapter.mock.calls.length;
      await session.handleMessage(request);
      expect(adapter).toHaveBeenCalledTimes(initialCalls);
      expect(messages.at(-1)).toMatchObject({
        payload: {
          ok: false,
          error: "Enable and configure image generation on this host first",
        },
      });
      enabled = true;
      adapter.mockRejectedValueOnce(new Error(`Upstream included ${config.apiKey}`));
      await session.handleMessage(request);
      expect(messages.at(-1)).toMatchObject({
        payload: {
          ok: false,
          error: "Image generation failed on this host",
        },
      });
      expect(JSON.stringify(messages)).not.toContain(config.apiKey);
    } finally {
      await session.cleanup();
    }
  });
});

test("focus-entry attention and command reads keep fifteen persisted sessions unloaded", async () => {
  const root = mkdtempSync(join(tmpdir(), "session-passive-ui-"));
  const logger = pino({ level: "silent" });
  const storage = new AgentStorage(join(root, "agents"), logger);
  const manager = new AgentManager({ clients: {}, registry: storage, logger });
  const resume = vi.spyOn(manager, "resumeAgentFromPersistence");
  const messages: SessionOutboundMessage[] = [];
  const commands = [
    {
      name: "custom-plugin",
      description: "Installed plugin command",
      argumentHint: "<input>",
      kind: "command" as const,
    },
    {
      name: "custom-skill",
      description: "Installed skill",
      argumentHint: "arguments",
      kind: "skill" as const,
    },
  ];
  const session = createSessionForTest({
    messages,
    agentManager: {
      getAgent: manager.getAgent.bind(manager),
      clearAgentAttention: manager.clearAgentAttention.bind(manager),
      resumeAgentFromPersistence: manager.resumeAgentFromPersistence.bind(manager),
    },
    agentStorage: {
      get: storage.get.bind(storage),
      list: storage.list.bind(storage),
      clearAttention: storage.clearAttention.bind(storage),
    },
  });
  try {
    for (let index = 0; index < 15; index += 1) {
      const id = `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`;
      const archivedAt = index % 2 === 0 ? null : "2026-11-03T00:00:00.000Z";
      const savedCommands = index % 3 === 0 ? [] : commands;
      await storage.upsert(
        createStoredAgentRecord({
          id,
          provider: "omp",
          cwd: root,
          archivedAt,
          requiresAttention: true,
          attentionReason: "finished",
          attentionTimestamp: "2026-11-03T00:00:00.000Z",
          persistence: { provider: "omp", sessionId: id, metadata: { commands: savedCommands } },
        }),
      );
      await session.handleMessage({
        type: "clear_agent_attention",
        agentId: id,
        requestId: `focus-${index}`,
      });
      await session.handleMessage({
        type: "list_commands_request",
        agentId: id,
        requestId: `commands-${index}`,
        resumeIfNeeded: index % 2 === 0,
      });
      expect(await storage.get(id)).toMatchObject({
        requiresAttention: false,
        attentionReason: null,
        attentionTimestamp: null,
        archivedAt,
        persistence: { metadata: { commands: savedCommands } },
      });
      expect(messages).toContainEqual({
        type: "list_commands_response",
        payload: {
          requestId: `commands-${index}`,
          agentId: id,
          commands: savedCommands,
          error: null,
        },
      });
    }
    expect(resume).not.toHaveBeenCalled();
    expect(manager.listAgents()).toEqual([]);
    expect(
      messages.filter((message) => message.type === "clear_agent_attention_response"),
    ).toHaveLength(15);
    const reopened = new AgentStorage(join(root, "agents"), logger);
    expect((await reopened.list()).every((record) => !record.requiresAttention)).toBe(true);
  } finally {
    session.cleanup();
    await storage.flush();
    rmSync(root, { recursive: true, force: true });
  }
});

test("cold commands without a snapshot report unavailability without resuming", async () => {
  const resume = vi.fn();
  const messages: SessionOutboundMessage[] = [];
  const record = createStoredAgentRecord({ id: "cold-no-commands", provider: "omp" });
  const session = createSessionForTest({
    messages,
    agentManager: { getAgent: () => null, resumeAgentFromPersistence: resume },
    agentStorage: { get: async () => record },
  });
  await session.handleMessage({
    type: "list_commands_request",
    agentId: record.id,
    requestId: "missing-commands",
  });
  expect(messages).toContainEqual({
    type: "list_commands_response",
    payload: {
      requestId: "missing-commands",
      agentId: record.id,
      commands: [],
      error: expect.any(String),
    },
  });
  expect(resume).not.toHaveBeenCalled();
  session.cleanup();
});

test.each([undefined, [{ name: "incomplete-command" }]])(
  "explicit command completion resumes once when the saved snapshot is %j",
  async (savedCommands) => {
    const root = mkdtempSync(join(tmpdir(), "session-command-resume-"));
    const logger = pino({ level: "silent" });
    const storage = new AgentStorage(join(root, "agents"), logger);
    const commands = [
      {
        name: "plugin-review",
        description: "Review changes",
        argumentHint: "",
        kind: "command" as const,
      },
      {
        name: "project-skill",
        description: "Project skill",
        argumentHint: "<input>",
        kind: "skill" as const,
      },
    ];
    const runtime = new (class extends FakeRewindSession {
      override readonly provider = "omp";
      async listCommands() {
        return commands;
      }
      override describePersistence(): AgentPersistenceHandle {
        return { ...super.describePersistence(), metadata: { commands } };
      }
    })();
    const startTurn = vi.spyOn(runtime, "startTurn");
    const resume = vi.fn(async () => runtime);
    const manager = new AgentManager({
      logger,
      registry: storage,
      clients: {
        omp: {
          provider: "omp",
          capabilities: runtime.capabilities,
          createSession: async () => {
            throw new Error("Command completion must resume the original session");
          },
          resumeSession: resume,
          fetchCatalog: async () => ({ models: [], modes: [] }),
          isAvailable: async () => true,
        },
      },
    });
    const record = createStoredAgentRecord({
      id: "11111111-1111-4111-8111-111111111196",
      provider: "omp",
      cwd: root,
      persistence: {
        provider: "omp",
        sessionId: runtime.id,
        metadata: { commands: savedCommands },
      },
    });
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentManager: {
        getAgent: manager.getAgent.bind(manager),
        waitForAgentClose: manager.waitForAgentClose.bind(manager),
        getRegisteredProviderIds: manager.getRegisteredProviderIds.bind(manager),
        resumeAgentFromPersistence: manager.resumeAgentFromPersistence.bind(manager),
        hydrateTimelineFromProvider: manager.hydrateTimelineFromProvider.bind(manager),
        closeAgent: manager.closeAgent.bind(manager),
      },
      agentStorage: { get: storage.get.bind(storage) },
    });
    try {
      await storage.upsert(record);
      await Promise.all(
        ["commands-first", "commands-concurrent"].map((requestId) =>
          session.handleMessage({
            type: "list_commands_request",
            agentId: record.id,
            requestId,
            resumeIfNeeded: true,
          }),
        ),
      );
      expect(manager.getAgent(record.id)?.session).toBe(runtime);
      expect(manager.fetchTimeline(record.id, { limit: 0 }).rows.map((row) => row.item)).toEqual(
        runtime.history,
      );
      expect(resume).toHaveBeenCalledOnce();
      expect(startTurn).not.toHaveBeenCalled();
      for (const requestId of ["commands-first", "commands-concurrent"]) {
        expect(messages).toContainEqual({
          type: "list_commands_response",
          payload: { agentId: record.id, requestId, commands, error: null },
        });
      }
      await manager.closeAgent(record.id);
      await session.handleMessage({
        type: "list_commands_request",
        agentId: record.id,
        requestId: "commands-after-unload",
        resumeIfNeeded: true,
      });
      expect(messages).toContainEqual({
        type: "list_commands_response",
        payload: { agentId: record.id, requestId: "commands-after-unload", commands, error: null },
      });
      expect(manager.getAgent(record.id)).toBeNull();
      expect(resume).toHaveBeenCalledOnce();
    } finally {
      await session.cleanup();
      if (manager.getAgent(record.id)) await manager.closeAgent(record.id);
      await storage.flush();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("explicit command completion leaves archived history inactive", async () => {
  const record = createStoredAgentRecord({
    id: "11111111-1111-4111-8111-111111111197",
    cwd: "/repo",
    provider: "omp",
    archivedAt: "2026-11-03T00:00:00.000Z",
    persistence: { provider: "omp", sessionId: "archived-commands" },
  });
  const messages: SessionOutboundMessage[] = [];
  const resume = vi.fn();
  const session = createSessionForTest({
    messages,
    agentManager: { getAgent: () => null, resumeAgentFromPersistence: resume },
    agentStorage: { get: async () => record },
  });
  try {
    await session.handleMessage({
      type: "list_commands_request",
      agentId: record.id,
      requestId: "archived-commands",
      resumeIfNeeded: true,
    });
    expect(messages).toContainEqual({
      type: "list_commands_response",
      payload: {
        agentId: record.id,
        requestId: "archived-commands",
        commands: [],
        error: `Agent is archived: ${record.id}`,
      },
    });
    expect(resume).not.toHaveBeenCalled();
    expect(record.archivedAt).toBe("2026-11-03T00:00:00.000Z");
  } finally {
    await session.cleanup();
  }
});

test("cold prompt context reports unavailability without loading the persisted agent", async () => {
  const resume = vi.fn();
  const messages: SessionOutboundMessage[] = [];
  const record = createStoredAgentRecord({ id: "cold-prompt-context", provider: "omp" });
  const session = createSessionForTest({
    messages,
    agentManager: { getAgent: () => null, resumeAgentFromPersistence: resume },
    agentStorage: { get: async () => record },
  });
  try {
    await session.handleMessage({
      type: "agent_prompt_context_request",
      agentId: record.id,
      requestId: "prompt-context-cold",
    });
    expect(messages).toContainEqual({
      type: "agent_prompt_context_response",
      payload: {
        requestId: "prompt-context-cold",
        agentId: record.id,
        context: null,
        error: expect.stringContaining("unloaded"),
      },
    });
    expect(resume).not.toHaveBeenCalled();
  } finally {
    session.cleanup();
  }
});

test("returns persisted metadata without resuming malformed OMP history", async () => {
  const root = mkdtempSync(join(tmpdir(), "paseo-malformed-omp-history-"));
  const sessionFile = join(root, "session.jsonl");
  writeFileSync(
    sessionFile,
    `${JSON.stringify({ type: "custom", customType: "session_exit" })}\n`,
    "utf8",
  );
  const agentId = "11111111-1111-4111-8111-111111111191";
  const resumeAgentFromPersistence = vi.fn();
  const record: StoredAgentRecord = {
    id: agentId,
    provider: "omp",
    cwd: root,
    workspaceId: "workspace-malformed-history",
    createdAt: "2026-09-02T09:36:53.776Z",
    updatedAt: "2026-09-06T01:13:04.526Z",
    lastActivityAt: "2026-09-06T01:13:04.526Z",
    lastUserMessageAt: "2026-09-02T09:36:53.781Z",
    title: "Persisted agent title",
    labels: {},
    lastStatus: "closed",
    config: { model: "openai-codex/gpt-5.6-sol", modeId: "full" },
    persistence: {
      provider: "omp",
      sessionId: "01a0617a-81a4-70ec-b12a-e4f9ba8f8e43",
      nativeHandle: sessionFile,
    },
  };
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({
    messages,
    agentManager: {
      getAgent: vi.fn(() => undefined),
      resumeAgentFromPersistence,
    },
    agentStorage: {
      get: vi.fn().mockResolvedValue(record),
    },
  });
  session.updateClientCapabilities({ [CLIENT_CAPS.degradedAgentHistory]: true });

  try {
    await session.handleMessage({
      type: "fetch_agent_timeline_request",
      agentId,
      requestId: "malformed-history-request",
      direction: "tail",
    });

    expect(resumeAgentFromPersistence).not.toHaveBeenCalled();
    expect(messages).toEqual([
      expect.objectContaining({
        type: "fetch_agent_timeline_response",
        payload: expect.objectContaining({
          requestId: "malformed-history-request",
          agentId,
          agent: expect.objectContaining({
            id: agentId,
            title: "Persisted agent title",
            cwd: root,
          }),
          entries: [],
          historyUnavailable: {
            reason: "malformed",
            message: "The OMP session file is missing a valid session header.",
          },
          error: null,
        }),
      }),
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("returns persisted OMP history when the configured model provider was removed", async () => {
  const root = mkdtempSync(join(tmpdir(), "paseo-removed-model-provider-"));
  const sessionFile = join(root, "session.jsonl");
  writeFileSync(
    sessionFile,
    [
      { type: "session", id: "session-root", parentId: null, cwd: root },
      {
        type: "model_change",
        id: "model-change",
        parentId: "session-root",
        provider: "removed-provider",
        modelId: "old-model",
      },
      {
        type: "message",
        id: "user-history",
        parentId: "model-change",
        timestamp: "2026-09-02T09:36:53.781Z",
        message: { role: "user", content: "keep this question" },
      },
      {
        type: "message",
        id: "assistant-history",
        parentId: "user-history",
        timestamp: "2026-09-02T09:37:00.000Z",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "keep this answer" }],
          responseId: "assistant-history",
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n"),
    "utf8",
  );
  const agentId = "11111111-1111-4111-8111-111111111192";
  const resumeAgentFromPersistence = vi
    .fn()
    .mockRejectedValue(new Error("Unknown provider 'removed-provider'"));
  const record: StoredAgentRecord = {
    id: agentId,
    provider: "omp",
    cwd: root,
    workspaceId: "workspace-removed-provider",
    createdAt: "2026-09-02T09:36:53.776Z",
    updatedAt: "2026-09-06T01:13:04.526Z",
    lastActivityAt: "2026-09-06T01:13:04.526Z",
    lastUserMessageAt: "2026-09-02T09:36:53.781Z",
    title: "Conversation using a removed provider",
    labels: {},
    lastStatus: "closed",
    config: { model: "removed-provider/old-model", modeId: "full" },
    persistence: {
      provider: "omp",
      sessionId: "removed-provider-session",
      nativeHandle: sessionFile,
    },
  };
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({
    messages,
    agentManager: {
      getAgent: vi.fn(() => undefined),
      waitForAgentClose: vi.fn().mockResolvedValue(undefined),
      getRegisteredProviderIds: vi.fn(() => ["omp"]),
      resumeAgentFromPersistence,
    },
    agentStorage: {
      get: vi.fn().mockResolvedValue(record),
    },
  });
  session.updateClientCapabilities({ [CLIENT_CAPS.degradedAgentHistory]: true });

  try {
    await session.handleMessage({
      type: "fetch_agent_timeline_request",
      agentId,
      requestId: "removed-provider-history-request",
      direction: "tail",
    });

    expect(messages).toEqual([
      expect.objectContaining({
        type: "fetch_agent_timeline_response",
        payload: expect.objectContaining({
          requestId: "removed-provider-history-request",
          agentId,
          agent: expect.objectContaining({
            id: agentId,
            title: "Conversation using a removed provider",
          }),
          entries: [
            expect.objectContaining({
              provider: "omp",
              item: expect.objectContaining({
                type: "user_message",
                text: "keep this question",
              }),
            }),
            expect.objectContaining({
              provider: "omp",
              item: expect.objectContaining({
                type: "assistant_message",
                text: "keep this answer",
              }),
            }),
          ],
          error: null,
        }),
      }),
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(["rewind", "sync"] as const)(
  "%s activates a history-only conversation before changing its timeline",
  async (action) => {
    const root = mkdtempSync(join(tmpdir(), "session-history-rewind-"));
    const sessionFile = join(root, "session.jsonl");
    writeFileSync(
      sessionFile,
      [
        { type: "session", id: "session-root", parentId: null, cwd: root },
        {
          type: "message",
          id: "message-1",
          parentId: "session-root",
          message: { role: "user", content: "before" },
        },
        {
          type: "message",
          id: "message-2",
          parentId: "message-1",
          message: { role: "user", content: "after" },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n"),
    );
    const logger = pino({ level: "silent" });
    const storage = new AgentStorage(join(root, "agents"), logger);
    const runtime = new (class extends FakeRewindSession {
      override readonly provider = "omp";
      override async revertConversation(input: { messageId: string }): Promise<void> {
        const index = this.history.findIndex(
          (item) => item.type === "user_message" && item.messageId === input.messageId,
        );
        if (index < 0) throw new Error("Unknown rewind checkpoint");
        this.history = this.history.slice(0, index);
      }
    })();
    runtime.history = [
      { type: "user_message", text: "before", messageId: "message-1" },
      { type: "user_message", text: "after", messageId: "message-2" },
    ];
    const resume = vi.fn(async (_handle: AgentPersistenceHandle) => runtime);
    const manager = new AgentManager({
      logger,
      registry: storage,
      clients: {
        omp: {
          provider: "omp",
          capabilities: runtime.capabilities,
          createSession: async () => {
            throw new Error("Rewind must resume the original session");
          },
          resumeSession: resume,
          fetchCatalog: async () => ({ models: [], modes: [] }),
          isAvailable: async () => true,
        },
      },
    });
    const record = createStoredAgentRecord({
      id: "11111111-1111-4111-8111-111111111194",
      provider: "omp",
      cwd: root,
      persistence: { provider: "omp", sessionId: runtime.id, nativeHandle: sessionFile },
    });
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentManager: {
        getAgent: manager.getAgent.bind(manager),
        waitForAgentClose: manager.waitForAgentClose.bind(manager),
        getRegisteredProviderIds: manager.getRegisteredProviderIds.bind(manager),
        resumeAgentFromPersistence: manager.resumeAgentFromPersistence.bind(manager),
        hydrateTimelineFromProvider: manager.hydrateTimelineFromProvider.bind(manager),
        fetchTimeline: manager.fetchTimeline.bind(manager),
        rewind: manager.rewind.bind(manager),
        syncAgentRewindMessage: manager.syncAgentRewindMessage.bind(manager),
      },
      agentStorage: { get: storage.get.bind(storage) },
    });
    try {
      await storage.upsert(record);
      await session.handleMessage({
        type: "fetch_agent_timeline_request",
        agentId: record.id,
        requestId: "history-before-rewind",
        direction: "tail",
      });
      const history = messages.find((message) => message.type === "fetch_agent_timeline_response");
      expect(history?.payload).toMatchObject({
        error: null,
        entries: [
          { item: { type: "user_message", text: "before" } },
          { item: { type: "user_message", text: "after" } },
        ],
      });
      expect(manager.getAgent(record.id)).toBeNull();
      expect(resume).not.toHaveBeenCalled();

      if (action === "sync") {
        await session.handleMessage({
          type: "agent.rewind.sync.request",
          agentId: record.id,
          messageId: "message-2",
          requestId: "history-sync",
        });
        expect(messages).toContainEqual({
          type: "agent.rewind.sync.response",
          payload: {
            requestId: "history-sync",
            agentId: record.id,
            ok: true,
            rewindStatus: "ready",
            error: null,
          },
        });
        expect(manager.fetchTimeline(record.id, { limit: 0 }).rows.map((row) => row.item)).toEqual(
          runtime.history,
        );
      }
      await session.handleMessage({
        type: "agent.rewind.request",
        agentId: record.id,
        messageId: "message-2",
        mode: "conversation",
        requestId: "history-rewind",
      });
      expect(messages).toContainEqual({
        type: "agent.rewind.response",
        payload: { requestId: "history-rewind", agentId: record.id, ok: true, error: null },
      });
      expect(manager.fetchTimeline(record.id, { limit: 0 }).rows.map((row) => row.item)).toEqual([
        { type: "user_message", text: "before", messageId: "message-1" },
      ]);
      expect(resume).toHaveBeenCalledOnce();
      expect(resume.mock.calls[0]?.[0]).toMatchObject(record.persistence);
    } finally {
      await session.cleanup();
      if (manager.getAgent(record.id)) await manager.closeAgent(record.id);
      await storage.flush();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.each(["agent.rewind.request", "agent.rewind.sync.request"] as const)(
  "%s leaves archived history inactive and unchanged",
  async (type) => {
    const record = createStoredAgentRecord({
      id: "11111111-1111-4111-8111-111111111195",
      provider: "omp",
      archivedAt: "2026-11-03T00:00:00.000Z",
      persistence: { provider: "omp", sessionId: "archived-history" },
    });
    const messages: SessionOutboundMessage[] = [];
    const resume = vi.fn();
    const rewind = vi.fn();
    const sync = vi.fn();
    const session = createSessionForTest({
      messages,
      agentManager: {
        getAgent: () => null,
        resumeAgentFromPersistence: resume,
        rewind,
        syncAgentRewindMessage: sync,
      },
      agentStorage: { get: async () => record },
    });
    try {
      await session.handleMessage({
        type,
        agentId: record.id,
        messageId: "message-1",
        mode: "conversation",
        requestId: "archived-rewind",
      });
      expect(messages).toMatchObject([
        { payload: { ok: false, error: `Agent is archived: ${record.id}` } },
      ]);
      expect(resume).not.toHaveBeenCalled();
      expect(rewind).not.toHaveBeenCalled();
      expect(sync).not.toHaveBeenCalled();
      expect(record.archivedAt).toBe("2026-11-03T00:00:00.000Z");
    } finally {
      await session.cleanup();
    }
  },
);

test("pages cold OMP history and indexes prompts without resuming the provider", async () => {
  const root = mkdtempSync(join(tmpdir(), "paseo-cold-omp-history-"));
  const sessionFile = join(root, "session.jsonl");
  const nativeEntries = [
    { type: "session", id: "root", parentId: null, cwd: root },
    ...Array.from({ length: 6 }, (_, index) => ({
      type: "message",
      id: `message-${index + 1}`,
      parentId: index === 0 ? "root" : `message-${index}`,
      timestamp: new Date(Date.UTC(2026, 8, 2, 9, 36, index)).toISOString(),
      message:
        index % 2 === 0
          ? { role: "user", content: `question ${index / 2 + 1}` }
          : {
              role: "assistant",
              content: [{ type: "text", text: `answer ${(index + 1) / 2}` }],
              responseId: `message-${index + 1}`,
            },
    })),
  ];
  writeFileSync(sessionFile, nativeEntries.map((entry) => JSON.stringify(entry)).join("\n"));
  const agentId = "11111111-1111-4111-8111-111111111193";
  const record: StoredAgentRecord = {
    id: agentId,
    provider: "omp",
    cwd: root,
    createdAt: "2026-09-02T09:36:00.000Z",
    updatedAt: "2026-09-02T09:37:00.000Z",
    labels: {},
    lastStatus: "closed",
    persistence: { provider: "omp", sessionId: "cold-history", nativeHandle: sessionFile },
  };
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({
    messages,
    agentManager: {
      getAgent: vi.fn(() => undefined),
      waitForAgentClose: vi.fn().mockResolvedValue(undefined),
      getRegisteredProviderIds: vi.fn(() => ["omp"]),
      resumeAgentFromPersistence: vi
        .fn()
        .mockRejectedValue(new Error("Runtime must stay unloaded")),
    },
    agentStorage: { get: vi.fn().mockResolvedValue(record) },
  });
  session.updateClientCapabilities({ [CLIENT_CAPS.degradedAgentHistory]: true });
  const fetchPage = async (
    direction: "tail" | "before" | "after",
    cursor?: { epoch: string; seq: number },
  ) => {
    await session.handleMessage({
      type: "fetch_agent_timeline_request",
      agentId,
      requestId: `cold-${messages.length}`,
      direction,
      projection: "canonical",
      limit: 2,
      ...(cursor ? { cursor } : {}),
    });
    const response = messages.at(-1);
    if (response?.type !== "fetch_agent_timeline_response") throw new Error("Missing history page");
    expect(response.payload.error).toBeNull();
    return response.payload;
  };

  try {
    const tail = await fetchPage("tail");
    expect(tail.entries.map((entry) => entry.item)).toEqual([
      expect.objectContaining({ type: "user_message", text: "question 3" }),
      expect.objectContaining({ type: "assistant_message", text: "answer 3" }),
    ]);
    expect(tail.hasOlder).toBe(true);
    expect(tail.hasNewer).toBe(false);
    const older = await fetchPage("before", tail.startCursor!);
    expect(older.epoch).toBe(tail.epoch);
    expect(older.entries.map((entry) => entry.item)).toEqual([
      expect.objectContaining({ type: "user_message", text: "question 2" }),
      expect.objectContaining({ type: "assistant_message", text: "answer 2" }),
    ]);
    await session.handleMessage({
      type: "agent.fork_context.request",
      agentId,
      requestId: "cold-fork",
      boundaryCursor: older.endCursor!,
    });
    const fork = messages.at(-1);
    if (fork?.type !== "agent.fork_context.response") throw new Error("Missing fork context");
    expect(fork.payload.error).toBeNull();
    expect(fork.payload.boundaryCursor).toEqual(older.endCursor);
    expect(fork.payload.attachment?.text).toContain("[User] question 1");
    expect(fork.payload.attachment?.text).toContain("[Assistant] answer 1");
    expect(fork.payload.attachment?.text).toContain("[User] question 2");
    expect(fork.payload.attachment?.text).toContain("[Assistant] answer 2");
    expect(fork.payload.attachment?.text).not.toContain("question 3");
    expect(fork.payload.attachment?.text).not.toContain("answer 3");

    await session.handleMessage({
      type: "agent.fork_context.request",
      agentId,
      requestId: "cold-fork-stale",
      boundaryCursor: { epoch: "previous-history", seq: older.endCursor!.seq },
    });
    const staleFork = messages.at(-1);
    if (staleFork?.type !== "agent.fork_context.response") throw new Error("Missing fork failure");
    expect(staleFork.payload.attachment).toBeNull();
    expect(staleFork.payload.error).toEqual(expect.any(String));

    expect((await fetchPage("after", tail.endCursor!)).entries).toEqual([]);
    await session.handleMessage({
      type: "agent.timeline.list_prompts.request",
      agentId,
      requestId: "cold-index",
    });
    const index = messages.at(-1);
    if (index?.type !== "agent.timeline.list_prompts.response")
      throw new Error("Missing prompt index");
    expect(index.payload).toEqual(
      expect.objectContaining({
        epoch: tail.epoch,
        error: null,
        prompts: [1, 2, 3].map((turn) =>
          expect.objectContaining({ seq: turn * 2 - 1, preview: `question ${turn}` }),
        ),
      }),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reads cold OMP child history across pages without loading its parent runtime", async () => {
  const root = mkdtempSync(join(tmpdir(), "paseo-cold-omp-child-history-"));
  const sessionFile = join(root, "session.jsonl");
  const writeMessages = (file: string, messages: object[]) => {
    const entries = [
      { type: "session", id: "root", cwd: root },
      ...messages.map((message, index) => ({
        type: "message",
        id: `message-${index}`,
        parentId: index === 0 ? "root" : `message-${index - 1}`,
        timestamp: new Date(Date.UTC(2026, 8, 2, 9, 36, index)).toISOString(),
        message,
      })),
    ];
    writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join("\n"));
  };
  const agentId = "11111111-1111-4111-8111-111111111194";
  const record: StoredAgentRecord = {
    id: agentId,
    provider: "omp",
    cwd: root,
    createdAt: "2026-09-02T09:36:00.000Z",
    updatedAt: "2026-09-02T09:37:00.000Z",
    labels: {},
    lastStatus: "closed",
    persistence: { provider: "omp", sessionId: "cold-children", nativeHandle: sessionFile },
  };
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({
    messages,
    agentManager: {
      getAgent: vi.fn(() => undefined),
      waitForAgentClose: vi.fn().mockResolvedValue(undefined),
      resumeAgentFromPersistence: vi
        .fn()
        .mockRejectedValue(new Error("Runtime must stay unloaded")),
    },
    agentStorage: { get: vi.fn().mockResolvedValue(record) },
  });
  try {
    await fs.mkdir(join(root, "session"));
    writeMessages(sessionFile, [
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "spawn",
            name: "task",
            arguments: { tasks: [{ agent: "scout", task: "Inspect" }] },
          },
        ],
      },
      {
        role: "toolResult",
        toolName: "task",
        toolCallId: "spawn",
        content: [{ type: "text", text: "Completed" }],
        details: { results: [{ id: "Worker", agent: "scout", exitCode: 0 }] },
        isError: false,
      },
    ]);
    writeMessages(join(root, "session", "Worker.jsonl"), [
      { role: "user", content: "Inspect first file" },
      { role: "assistant", content: [{ type: "text", text: "First result" }], responseId: "first" },
      { role: "user", content: "Inspect second file" },
      {
        role: "assistant",
        content: [{ type: "text", text: "Second result" }],
        responseId: "second",
      },
    ]);
    await session.handleMessage({
      type: "agent.provider_subagents.list.request",
      parentAgentId: agentId,
      requestId: "cold-children",
    });
    const list = messages.at(-1);
    if (list?.type !== "agent.provider_subagents.list.response")
      throw new Error("Missing child list");
    expect(list.payload.error).toBeNull();
    expect(list.payload.subagents).toEqual([
      expect.objectContaining({
        id: "Worker",
        parentAgentId: agentId,
        status: "completed",
        toolCallId: "spawn",
      }),
    ]);
    const fetchPage = async (
      direction: "tail" | "before",
      cursor?: { epoch: string; seq: number },
    ) => {
      await session.handleMessage({
        type: "agent.provider_subagents.timeline.get.request",
        parentAgentId: agentId,
        subagentId: "Worker",
        requestId: `child-${messages.length}`,
        direction,
        limit: 2,
        ...(cursor ? { cursor } : {}),
      });
      const page = messages.at(-1);
      if (page?.type !== "agent.provider_subagents.timeline.get.response")
        throw new Error("Missing child history");
      expect(page.payload.error).toBeNull();
      return page.payload;
    };
    const tail = await fetchPage("tail");
    expect(tail.rows.map((row) => row.item)).toEqual([
      expect.objectContaining({ type: "user_message", text: "Inspect second file" }),
      expect.objectContaining({ type: "assistant_message", text: "Second result" }),
    ]);
    expect(tail.hasOlder).toBe(true);
    const older = await fetchPage("before", { epoch: tail.epoch, seq: tail.rows[0]!.seq });
    expect(older.reset).toBe(false);
    expect(older.epoch).toBe(tail.epoch);
    expect(older.rows.map((row) => row.item)).toEqual([
      expect.objectContaining({ type: "user_message", text: "Inspect first file" }),
      expect.objectContaining({ type: "assistant_message", text: "First result" }),
    ]);
    expect(older.hasOlder).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("routes host-scoped agent skills requests through the daemon owner", async () => {
  const messages: SessionOutboundMessage[] = [];
  const status = {
    state: "up-to-date" as const,
    ops: [],
    available: ["paseo"],
    installed: ["paseo"],
    selection: { mode: "all" as const },
  };
  const orchestrationSkills: NonNullable<SessionOptions["orchestrationSkills"]> = {
    getStatus: vi.fn(async () => status),
    reconcile: vi.fn(async () => status),
    uninstall: vi.fn(async () => status),
    saveSelection: vi.fn(async () => ({ ...status, confirmationRequired: null })),
    importLegacySelectionIfUnset: vi.fn(async (selection) => ({
      imported: true,
      selection,
    })),
    autoUpdate: vi.fn(async () => status),
  };
  const session = createSessionForTest({ messages, orchestrationSkills });

  await session.handleMessage({
    type: "agent.skills.save_selection.request",
    requestId: "save-skills",
    selection: { mode: "custom", skills: ["paseo"] },
    confirmedRemovals: ["paseo-loop"],
  });

  expect(orchestrationSkills.saveSelection).toHaveBeenCalledWith(
    { mode: "custom", skills: ["paseo"] },
    ["paseo-loop"],
  );
  expect(messages).toContainEqual({
    type: "agent.skills.save_selection.response",
    payload: { requestId: "save-skills", ...status, confirmationRequired: null },
  });
});

describe("workspace label subscriptions", () => {
  type LabelSubscription = Awaited<ReturnType<WorkspaceLabelService["subscribe"]>>;
  type LabelChange = Parameters<Parameters<WorkspaceLabelService["subscribe"]>[0]["onChange"]>[0];

  function labelSubscription(requestId: string): LabelSubscription {
    return {
      snapshot: {
        labels: [],
        sync: {
          mode: "snapshot",
          generation: `generation-${requestId}`,
          headSeq: 0,
          removals: [],
        },
      },
      unsubscribe: vi.fn(),
    };
  }

  function labelListRequest(requestId: string) {
    return {
      type: "workspace.label.list.request" as const,
      requestId,
      subscribe: { subscriptionId: `subscription-${requestId}` },
    };
  }

  test("an overlapping request cannot reactivate its superseded subscription", async () => {
    const first = deferred<LabelSubscription>();
    const callbacks: Array<(change: LabelChange) => void> = [];
    const service = {
      subscribe: async (input: Parameters<WorkspaceLabelService["subscribe"]>[0]) => {
        callbacks.push(input.onChange);
        return callbacks.length === 1 ? first.promise : labelSubscription("b");
      },
    } as unknown as WorkspaceLabelService;
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages, workspaceLabelService: service });

    const requestA = session.handleMessage(labelListRequest("a"));
    await Promise.resolve();
    await session.handleMessage(labelListRequest("b"));
    const firstSubscription = labelSubscription("a");
    first.resolve(firstSubscription);
    await requestA;

    expect(firstSubscription.unsubscribe).toHaveBeenCalledOnce();
    callbacks[0]?.({
      kind: "remove",
      name: "Old",
      generation: "generation-a",
      seq: 1,
    });
    callbacks[1]?.({
      kind: "remove",
      name: "Current",
      generation: "generation-b",
      seq: 1,
    });
    expect(messages.filter((message) => message.type === "workspace.label.update")).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ name: "Current" }) }),
    ]);
  });

  test("a superseded failure cannot clear the current subscription or survive cleanup", async () => {
    const first = deferred<LabelSubscription>();
    const callbacks: Array<(change: LabelChange) => void> = [];
    const current = labelSubscription("b");
    const service = {
      subscribe: async (input: Parameters<WorkspaceLabelService["subscribe"]>[0]) => {
        callbacks.push(input.onChange);
        return callbacks.length === 1 ? first.promise : current;
      },
    } as unknown as WorkspaceLabelService;
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages, workspaceLabelService: service });

    const requestA = session.handleMessage(labelListRequest("a"));
    await Promise.resolve();
    await session.handleMessage(labelListRequest("b"));
    first.reject(new Error("old request failed"));
    await requestA;

    callbacks[1]?.({
      kind: "remove",
      name: "Current",
      generation: "generation-b",
      seq: 1,
    });
    expect(messages.filter((message) => message.type === "workspace.label.update")).toHaveLength(1);
    await session.cleanup();
    expect(current.unsubscribe).toHaveBeenCalledOnce();
    callbacks[1]?.({
      kind: "remove",
      name: "After cleanup",
      generation: "generation-b",
      seq: 2,
    });
    expect(messages.filter((message) => message.type === "workspace.label.update")).toHaveLength(1);
  });
});

describe("workspace label editing", () => {
  test("answers one edit with the label it produced and the assignments it rewrote", async () => {
    const calls: unknown[] = [];
    const service = {
      update: async (input: unknown) => {
        calls.push(input);
        return { label: { name: "Priority", color: "sky" }, affectedWorkspaceCount: 3 };
      },
    } as unknown as WorkspaceLabelService;
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages, workspaceLabelService: service });

    await session.handleMessage({
      type: "workspace.label.update.request",
      requestId: "request-edit",
      name: "Urgent",
      newName: "Priority",
      color: "sky",
    });

    expect(calls).toEqual([
      expect.objectContaining({ name: "Urgent", newName: "Priority", color: "sky" }),
    ]);
    expect(messages).toEqual([
      {
        type: "workspace.label.update.response",
        payload: {
          requestId: "request-edit",
          label: { name: "Priority", color: "sky" },
          affectedWorkspaceCount: 3,
        },
      },
    ]);
  });

  test("reports a name collision as a coded error and emits no response", async () => {
    const service = {
      update: async () => {
        throw new WorkspaceLabelError("label_name_taken", "A label with that name already exists");
      },
    } as unknown as WorkspaceLabelService;
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages, workspaceLabelService: service });

    await session.handleMessage({
      type: "workspace.label.update.request",
      requestId: "request-collision",
      name: "Urgent",
      newName: "Waiting",
      color: "teal",
    });

    expect(messages).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "request-collision",
          requestType: "workspace.label.update.request",
          code: "label_name_taken",
          error: "A label with that name already exists",
        },
      },
    ]);
  });
});

describe("session authorization scopes", () => {
  test("routes named-agent validation through the session source", async () => {
    const messages: SessionOutboundMessage[] = [];
    const providers = createProviderSnapshotManagerStub();
    providers.validateAgentConfiguration.mockResolvedValue([
      { path: ["model"], message: "Model is unavailable" },
    ]);
    const session = createSessionForTest({
      messages,
      providerSnapshotManager: providers.manager,
      hubExecutionAgents: {
        create: vi.fn(),
        control: vi.fn(),
        subscribe: vi.fn(() => () => undefined),
        invalidateAuthority: vi.fn(),
      },
    });

    await session.handleMessage({
      type: "hub.execution.agent.validate.request",
      requestId: "validate-agent",
      provider: "codex",
      model: "missing",
    });

    expect(providers.validateAgentConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "codex", model: "missing" }),
    );
    expect(messages).toContainEqual({
      type: "hub.execution.agent.validate.response",
      payload: {
        requestId: "validate-agent",
        valid: false,
        issues: [{ path: ["model"], message: "Model is unavailable" }],
        error: null,
      },
    });
  });

  test("rejects an RPC outside an exact grant with the generic RPC error", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      scopes: ["hub.execution.agent.create.request"],
      messages,
    });

    await session.handleMessage({ type: "ping", requestId: "restricted-ping", clientSentAt: 42 });

    expect(messages).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "restricted-ping",
          requestType: "ping",
          error: "Session is not authorized for ping",
          code: "access_denied",
        },
      },
    ]);
  });

  test.each([
    ["*", "ping"],
    ["hub.execution.*", "hub.execution.agent.create.request"],
    ["hub.execution.agent.create.request", "hub.execution.agent.create.request"],
  ])("scope %s authorizes %s", (scope, requestType) => {
    expect(isSessionRpcAllowed([scope], requestType)).toBe(true);
  });

  test.each([
    ["hub.execution.*", "hub.management.daemon.get_status.request"],
    ["hub.execution.agent.create.request", "hub.execution.agent.update"],
    ["hub.execution.*", "hub.executions.agent.create.request"],
  ])("scope %s rejects %s", (scope, requestType) => {
    expect(isSessionRpcAllowed([scope], requestType)).toBe(false);
  });

  test("replaces a session's scopes without reconstructing the session", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ scopes: ["hub.execution.*"], messages });

    await session.handleMessage({
      type: "ping",
      requestId: "before-scope-change",
      clientSentAt: 1,
    });
    session.setScopes(["*"]);
    await session.handleMessage({ type: "ping", requestId: "after-scope-change", clientSentAt: 2 });

    expect(messages).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "before-scope-change",
          requestType: "ping",
          error: "Session is not authorized for ping",
          code: "access_denied",
        },
      },
      {
        type: "pong",
        payload: {
          requestId: "after-scope-change",
          clientSentAt: 2,
          serverReceivedAt: expect.any(Number),
          serverSentAt: expect.any(Number),
        },
      },
    ]);
  });

  test("enforces service-origin and child allowTeam restrictions on list_provider_features_request", async () => {
    const listDraftFeatures = vi.fn(async () => []);
    const interactiveMessages: SessionOutboundMessage[] = [];
    const interactive = createSessionForTest({
      agentManager: { listDraftFeatures },
      messages: interactiveMessages,
    });
    await interactive.handleMessage({
      type: "list_provider_features_request",
      requestId: "root-base",
      scope: "base",
      allowTeam: true,
      draftConfig: { provider: "omp", cwd: "/tmp/project" },
    });
    await interactive.handleMessage({
      type: "list_provider_features_request",
      requestId: "child-base",
      scope: "base",
      allowTeam: false,
      draftConfig: { provider: "omp", cwd: "/tmp/project" },
    });

    const serviceMessages: SessionOutboundMessage[] = [];
    const service = createSessionForTest({
      serviceOrigin: true,
      agentManager: { listDraftFeatures },
      messages: serviceMessages,
    });
    await service.handleMessage({
      type: "list_provider_features_request",
      requestId: "service-base",
      scope: "base",
      allowTeam: true,
      draftConfig: { provider: "omp", cwd: "/tmp/project" },
    });

    expect(listDraftFeatures).toHaveBeenNthCalledWith(
      1,
      { provider: "omp", cwd: "/tmp/project" },
      { scope: "base", allowTeam: true },
    );
    expect(listDraftFeatures).toHaveBeenNthCalledWith(
      2,
      { provider: "omp", cwd: "/tmp/project" },
      { scope: "base", allowTeam: false },
    );
    expect(listDraftFeatures).toHaveBeenNthCalledWith(
      3,
      { provider: "omp", cwd: "/tmp/project" },
      { scope: "base", allowTeam: false },
    );
  });
});

describe("project command-center RPCs", () => {
  test("returns normalized repositories from the host GitHub service", async () => {
    const messages: SessionOutboundMessage[] = [];
    const searchRepositories = vi.fn().mockResolvedValue([
      {
        id: "R_paseo",
        name: "paseo",
        nameWithOwner: "getpaseo/paseo",
        description: "Development environment in your pocket",
        visibility: "public",
        updatedAt: "2026-07-15T10:00:00Z",
        cloneUrl: "git@github.com:getpaseo/paseo.git",
      },
    ]);
    const session = createSessionForTest({ messages, github: { searchRepositories } });

    await session.handleMessage({
      type: "workspace.github.search_repositories.request",
      query: "paseo",
      limit: 10,
      requestId: "req-repositories",
    });

    expect(searchRepositories).toHaveBeenCalledWith({
      cwd: expect.any(String),
      query: "paseo",
      limit: 10,
    });
    expect(messages).toEqual([
      {
        type: "workspace.github.search_repositories.response",
        payload: {
          status: "success",
          requestId: "req-repositories",
          repositories: [
            {
              id: "R_paseo",
              name: "paseo",
              nameWithOwner: "getpaseo/paseo",
              description: "Development environment in your pocket",
              visibility: "public",
              updatedAt: "2026-07-15T10:00:00Z",
              cloneUrl: "git@github.com:getpaseo/paseo.git",
            },
          ],
          available: true,
          error: null,
        },
      },
    ]);
  });

  test.each([
    {
      error: new GitHubAuthenticationError("github.com", "Sign in to GitHub"),
      expected: {
        status: "unauthenticated",
        requestId: "req-repositories-error",
        repositories: [],
        available: false,
        error: "Sign in to GitHub",
      },
    },
    {
      error: new GitHubHostNotConfiguredError("github.acme.test"),
      expected: {
        status: "unauthenticated",
        requestId: "req-repositories-error",
        repositories: [],
        available: false,
        error: "GitHub Enterprise host github.acme.test is not configured",
      },
    },
    {
      error: new Error("GitHub API unavailable"),
      expected: {
        status: "error",
        requestId: "req-repositories-error",
        repositories: [],
        available: true,
        error: "GitHub API unavailable",
      },
    },
  ])("maps GitHub runtime failures to $expected.status", async ({ error, expected }) => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      github: { searchRepositories: vi.fn().mockRejectedValue(error) },
    });

    await session.handleMessage({
      type: "workspace.github.search_repositories.request",
      query: "paseo",
      requestId: "req-repositories-error",
    });

    expect(messages).toEqual([
      {
        type: "workspace.github.search_repositories.response",
        payload: expected,
      },
    ]);
  });

  test("runs native GitHub login and logout through correlated forge auth RPCs", async () => {
    const messages: SessionOutboundMessage[] = [];
    const github = {
      beginLogin: vi.fn(async () => ({
        flowId: "flow-1",
        host: "github.com",
        verificationUri: "https://github.com/login/device",
        userCode: "ABCD-EFGH",
        expiresAt: "2026-08-27T00:15:00.000Z",
      })),
      finishLogin: vi.fn(async () => ({
        host: "github.com",
        userId: 42,
        login: "octocat",
        scopes: ["repo"],
      })),
      cancelLogin: vi.fn(),
      logout: vi.fn(async () => "github.com"),
    };
    const session = createSessionForTest({ messages, github });

    await session.handleMessage({
      type: "forge.auth.login.start.request",
      forge: "github",
      cwd: "/repo",
      requestId: "auth-start",
    });
    await session.handleMessage({
      type: "forge.auth.login.finish.request",
      flowId: "flow-1",
      requestId: "auth-finish",
    });
    await session.handleMessage({
      type: "forge.auth.login.cancel.request",
      flowId: "flow-2",
      requestId: "auth-cancel",
    });
    await session.handleMessage({
      type: "forge.auth.logout.request",
      forge: "github",
      host: "github.com",
      requestId: "auth-logout",
    });

    expect(messages).toEqual([
      {
        type: "forge.auth.login.start.response",
        payload: {
          requestId: "auth-start",
          flowId: "flow-1",
          forge: "github",
          host: "github.com",
          verificationUri: "https://github.com/login/device",
          userCode: "ABCD-EFGH",
          expiresAt: "2026-08-27T00:15:00.000Z",
        },
      },
      {
        type: "forge.auth.login.finish.response",
        payload: {
          requestId: "auth-finish",
          forge: "github",
          host: "github.com",
          userId: 42,
          login: "octocat",
          scopes: ["repo"],
        },
      },
      {
        type: "forge.auth.login.cancel.response",
        payload: { requestId: "auth-cancel", cancelled: true },
      },
      {
        type: "forge.auth.logout.response",
        payload: { requestId: "auth-logout", forge: "github", host: "github.com" },
      },
    ]);
  });

  test("creates a directory and returns its normalized Project descriptor", async () => {
    const parentDirectory = realpathSync(mkdtempSync(join(tmpdir(), "paseo-project-session-")));
    const directoryPath = join(parentDirectory, "new-project");
    const messages: SessionOutboundMessage[] = [];
    const projectAllocation = vi.fn(async (input) =>
      createPersistedProjectRecord({
        projectId: "prj_created_directory",
        rootPath: input.rootPath,
        kind: input.kind,
        displayName: input.displayName,
        createdAt: input.timestamp,
        updatedAt: input.timestamp,
      }),
    );
    const session = createSessionForTest({
      messages,
      projectRegistry: {
        getOrCreateActiveByRoot: projectAllocation,
      },
      workspaceGitService: {
        getCheckout: vi.fn(async (cwd: string) => ({
          cwd,
          isGit: false as const,
          currentBranch: null,
          remoteUrl: null,
          worktreeRoot: null,
          isPaseoOwnedWorktree: false as const,
          mainRepoRoot: null,
        })),
      },
    });

    try {
      await session.handleMessage({
        type: "project.create_directory.request",
        parentPath: parentDirectory,
        name: "new-project",
        requestId: "req-create-directory",
      });

      expect(existsSync(directoryPath)).toBe(true);
      expect(projectAllocation).toHaveBeenCalledWith({
        rootPath: directoryPath,
        kind: "non_git",
        displayName: "new-project",
        projectKey: deriveProjectKey({
          rootPath: directoryPath,
          remoteUrl: null,
          worktreeRoot: null,
          mainRepoRoot: null,
        }),
        timestamp: expect.any(String),
      });
      expect(messages).toEqual([
        {
          type: "project.create_directory.response",
          payload: {
            requestId: "req-create-directory",
            directoryPath,
            project: {
              projectId: "prj_created_directory",
              projectDisplayName: "new-project",
              projectCustomName: null,
              projectCustomIconRevision: null,
              projectIconRevision: "automatic:none:v1",
              projectRootPath: directoryPath,
              projectKind: "non_git",
            },
            error: null,
            errorCode: null,
          },
        },
      ]);
    } finally {
      rmSync(parentDirectory, { recursive: true, force: true });
    }
  });

  test("rolls back the directory when Project registration fails", async () => {
    const parentDirectory = realpathSync(mkdtempSync(join(tmpdir(), "paseo-project-session-")));
    const directoryPath = join(parentDirectory, "unregistered");
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      projectRegistry: {
        getOrCreateActiveByRoot: vi.fn().mockRejectedValue(new Error("registry unavailable")),
      },
      workspaceGitService: {
        getCheckout: vi.fn(async (cwd: string) => ({
          cwd,
          isGit: false as const,
          currentBranch: null,
          remoteUrl: null,
          worktreeRoot: null,
          isPaseoOwnedWorktree: false as const,
          mainRepoRoot: null,
        })),
      },
    });

    try {
      await session.handleMessage({
        type: "project.create_directory.request",
        parentPath: parentDirectory,
        name: "unregistered",
        requestId: "req-registration-failure",
      });

      expect(existsSync(directoryPath)).toBe(false);
      expect(messages).toEqual([
        {
          type: "project.create_directory.response",
          payload: {
            requestId: "req-registration-failure",
            directoryPath,
            project: null,
            error: "Failed to register project: registry unavailable",
            errorCode: "registration_failed",
          },
        },
      ]);
    } finally {
      rmSync(parentDirectory, { recursive: true, force: true });
    }
  });
});

describe("file explorer binary responses", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeRoot(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "file-explorer-session-test-")));
    tempDirs.push(root);
    return root;
  }

  test("old clients get legacy JSON file content from a new daemon", async () => {
    const cwd = makeRoot();
    writeFileSync(join(cwd, "logo.png"), "hello");
    const messages: unknown[] = [];
    const binaryMessages: Uint8Array[] = [];
    const session = createSessionForTest({ messages, binaryMessages });

    await session.handleMessage({
      type: "file_explorer_request",
      cwd,
      path: "logo.png",
      mode: "file",
      requestId: "req-old-client",
    });

    expect(binaryMessages).toEqual([]);
    expect(messages).toEqual([
      {
        type: "file_explorer_response",
        payload: expect.objectContaining({
          cwd,
          path: "logo.png",
          mode: "file",
          directory: null,
          error: null,
          requestId: "req-old-client",
          file: expect.objectContaining({
            kind: "image",
            encoding: "base64",
            content: "aGVsbG8=",
            mimeType: "image/png",
            size: 5,
          }),
        }),
      },
    ]);
  });

  test("new clients get binary file frames without legacy JSON content", async () => {
    const cwd = makeRoot();
    writeFileSync(join(cwd, "logo.png"), "hello");
    const messages: unknown[] = [];
    const binaryMessages: Uint8Array[] = [];
    const session = createSessionForTest({ messages, binaryMessages });

    await session.handleMessage({
      type: "file_explorer_request",
      cwd,
      path: "logo.png",
      mode: "file",
      requestId: "req-new-client",
      acceptBinary: true,
    });

    expect(messages).toEqual([]);
    expect(binaryMessages).toHaveLength(3);

    const frames = binaryMessages.map((frame) => decodeFileTransferFrame(frame));
    expect(frames[0]).toEqual({
      opcode: FileTransferOpcode.FileBegin,
      requestId: "req-new-client",
      metadata: {
        mime: "image/png",
        size: 5,
        encoding: "binary",
        modifiedAt: expect.any(String),
        revision: expect.any(String),
      },
      payload: new Uint8Array(),
    });
    expect(frames[1]).toEqual({
      opcode: FileTransferOpcode.FileChunk,
      requestId: "req-new-client",
      payload: new TextEncoder().encode("hello"),
    });
    expect(frames[2]).toEqual({
      opcode: FileTransferOpcode.FileEnd,
      requestId: "req-new-client",
      payload: new Uint8Array(),
    });
  });
});

describe("workspace file access (behavior preservation)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeDir(prefix: string): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    tempDirs.push(dir);
    return dir;
  }

  function uploadFrame(args: Parameters<typeof encodeFileTransferFrame>[0]): FileTransferFrame {
    const frame = decodeFileTransferFrame(encodeFileTransferFrame(args));
    if (!frame) {
      throw new Error("Expected a file transfer frame");
    }
    return frame;
  }

  test("file_explorer list returns directory entries", async () => {
    const cwd = makeDir("file-access-list-");
    writeFileSync(join(cwd, "a.txt"), "alpha");
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages });

    await session.handleMessage({
      type: "file_explorer_request",
      cwd,
      path: ".",
      mode: "list",
      requestId: "req-list",
    });

    expect(messages).toHaveLength(1);
    const message = messages[0];
    if (message.type !== "file_explorer_response") {
      throw new Error(`expected file_explorer_response, got ${message.type}`);
    }
    expect(message.payload.error).toBeNull();
    expect(message.payload.directory).not.toBeNull();
  });

  test("directory existence check distinguishes present and missing project directories", async () => {
    const cwd = makeDir("directory-exists-");
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages });

    await session.handleMessage({
      type: "directory_exists_request",
      cwd,
      requestId: "req-present",
    });
    await session.handleMessage({
      type: "directory_exists_request",
      cwd: join(cwd, "missing"),
      requestId: "req-missing",
    });

    expect(messages).toEqual([
      {
        type: "directory_exists_response",
        payload: {
          cwd,
          exists: true,
          error: null,
          requestId: "req-present",
        },
      },
      {
        type: "directory_exists_response",
        payload: {
          cwd: join(cwd, "missing"),
          exists: false,
          error: null,
          requestId: "req-missing",
        },
      },
    ]);
  });

  test("filesystem_roots_request returns resolved home path and filesystem roots", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages });

    await session.handleMessage({
      type: "filesystem_roots_request",
      requestId: "req-roots",
    });

    expect(messages).toHaveLength(1);
    const response = messages[0];
    expect(response?.type).toBe("filesystem_roots_response");
    if (response?.type === "filesystem_roots_response") {
      expect(response.payload.requestId).toBe("req-roots");
      expect(response.payload.error).toBeNull();
      expect(response.payload.homePath.length).toBeGreaterThan(0);
      expect(response.payload.roots.length).toBeGreaterThan(0);
    }
  });

  test("directory_suggestions_request lists explicit absolute directories outside home", async () => {
    const outsideParent = realpathSync(makeDir("outside-home-parent-"));
    const childDir = join(outsideParent, "alpha-project");
    mkdirSync(childDir, { recursive: true });
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages });

    await session.handleMessage({
      type: "directory_suggestions_request",
      query: `${outsideParent}/`,
      includeDirectories: true,
      includeFiles: false,
      limit: 20,
      requestId: "req-outside-children",
    });
    await session.handleMessage({
      type: "directory_suggestions_request",
      query: join(outsideParent, "alpha"),
      includeDirectories: true,
      includeFiles: false,
      limit: 20,
      requestId: "req-outside-prefix",
    });

    expect(messages).toEqual([
      {
        type: "directory_suggestions_response",
        payload: {
          directories: [childDir],
          entries: [{ path: childDir, kind: "directory" }],
          error: null,
          requestId: "req-outside-children",
        },
      },
      {
        type: "directory_suggestions_response",
        payload: {
          directories: [childDir],
          entries: [{ path: childDir, kind: "directory" }],
          error: null,
          requestId: "req-outside-prefix",
        },
      },
    ]);
  });

  test("file_explorer rejects an empty cwd with an error envelope", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages });

    await session.handleMessage({
      type: "file_explorer_request",
      cwd: "   ",
      path: ".",
      mode: "list",
      requestId: "req-empty",
    });

    expect(messages).toEqual([
      {
        type: "file_explorer_response",
        payload: expect.objectContaining({
          error: "cwd is required",
          directory: null,
          file: null,
          requestId: "req-empty",
        }),
      },
    ]);
  });

  test("file_download_token issues a token for a real file", async () => {
    const cwd = makeDir("file-access-token-");
    writeFileSync(join(cwd, "report.txt"), "hello world");
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      downloadTokenStore: new DownloadTokenStore({ ttlMs: 60_000 }),
    });

    await session.handleMessage({
      type: "file_download_token_request",
      cwd,
      path: "report.txt",
      requestId: "req-token",
    });

    expect(messages).toHaveLength(1);
    const message = messages[0];
    if (message.type !== "file_download_token_response") {
      throw new Error(`expected file_download_token_response, got ${message.type}`);
    }
    expect(message.payload.error).toBeNull();
    expect(typeof message.payload.token).toBe("string");
    expect(message.payload.fileName).toBe("report.txt");
    expect(message.payload.size).toBe(11);
  });

  test("file_download_token rejects an empty cwd with an error envelope", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages });

    await session.handleMessage({
      type: "file_download_token_request",
      cwd: "",
      path: "report.txt",
      requestId: "req-token-empty",
    });

    expect(messages).toEqual([
      {
        type: "file_download_token_response",
        payload: expect.objectContaining({
          token: null,
          error: "cwd is required",
          requestId: "req-token-empty",
        }),
      },
    ]);
  });

  test("project_icon responds for a workspace cwd", async () => {
    const cwd = makeDir("file-access-icon-");
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages });

    await session.handleMessage({
      type: "project_icon_request",
      cwd,
      requestId: "req-icon",
    });

    expect(messages).toHaveLength(1);
    const message = messages[0];
    if (message.type !== "project_icon_response") {
      throw new Error(`expected project_icon_response, got ${message.type}`);
    }
    expect(message.payload.cwd).toBe(cwd);
    expect(message.payload.error).toBeNull();
  });

  test("file upload round-trips bytes through binary frames", async () => {
    const paseoHome = makeDir("file-access-upload-");
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages, paseoHome });

    await session.handleMessage({
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-upload",
    });
    await session.handleBinaryFrame({
      kind: "file_transfer",
      frame: uploadFrame({
        opcode: FileTransferOpcode.FileBegin,
        requestId: "req-upload",
        metadata: {
          mime: "text/plain",
          size: 11,
          encoding: "binary",
          modifiedAt: "2026-05-02T00:00:00.000Z",
          fileName: "notes.txt",
        },
      }),
    });
    await session.handleBinaryFrame({
      kind: "file_transfer",
      frame: uploadFrame({
        opcode: FileTransferOpcode.FileChunk,
        requestId: "req-upload",
        payload: new TextEncoder().encode("hello world"),
      }),
    });
    await session.handleBinaryFrame({
      kind: "file_transfer",
      frame: uploadFrame({
        opcode: FileTransferOpcode.FileEnd,
        requestId: "req-upload",
      }),
    });

    const response = messages.find((message) => message.type === "file.upload.response");
    if (response?.type !== "file.upload.response") {
      throw new Error("expected a file.upload.response message");
    }
    expect(response.payload.error).toBeNull();
    expect(response.payload.file?.fileName).toBe("notes.txt");
    expect(response.payload.file?.size).toBe(11);
  });
});

function createStoredAgentRecord(
  overrides: Pick<StoredAgentRecord, "id" | "cwd"> & Partial<StoredAgentRecord>,
): StoredAgentRecord {
  return {
    id: overrides.id,
    provider: overrides.provider ?? "codex",
    cwd: overrides.cwd,
    workspaceId: overrides.workspaceId,
    createdAt: overrides.createdAt ?? "2026-01-01T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-01-01T00:00:00.000Z",
    lastUserMessageAt: overrides.lastUserMessageAt ?? null,
    title: overrides.title ?? null,
    labels: overrides.labels ?? {},
    lastStatus: overrides.lastStatus ?? "idle",
    lastModeId: overrides.lastModeId ?? null,
    config: overrides.config ?? null,
    runtimeInfo: overrides.runtimeInfo,
    features: overrides.features,
    persistence: overrides.persistence ?? null,
    lastError: overrides.lastError,
    requiresAttention: overrides.requiresAttention,
    attentionReason: overrides.attentionReason,
    attentionTimestamp: overrides.attentionTimestamp,
    internal: overrides.internal,
    archivedAt: overrides.archivedAt ?? null,
  };
}

test("failed deletion keeps history visible; successful deletion removes it from every subscribed client", async () => {
  const root = mkdtempSync(join(tmpdir(), "session-delete-history-"));
  const logger = pino({ level: "silent" });
  const storage = new AgentStorage(join(root, "agents"), logger);
  const manager = new AgentManager({ clients: {}, registry: storage, logger });
  const record = createStoredAgentRecord({
    id: "11111111-1111-4111-8111-111111111193",
    provider: "omp",
    cwd: root,
    workspaceId: "workspace-delete",
    lastStatus: "closed",
  });
  const workspace = {
    workspaceId: record.workspaceId!,
    projectId: "project-delete",
    cwd: root,
    kind: "directory" as const,
    displayName: "Delete workspace",
    title: null,
    branch: null,
    baseBranch: null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    archivedAt: null,
  };
  const project = { ...createProjectRecord(root), projectId: workspace.projectId };
  const providers = createProviderSnapshotManagerStub();
  providers.listRegisteredProviderIds.mockReturnValue(["omp"]);
  const clients = [1, 2].map((index) => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      providerSnapshotManager: providers.manager,
      agentManager: {
        getAgent: manager.getAgent.bind(manager),
        subscribe: manager.subscribe.bind(manager),
        deleteAgent: manager.deleteAgent.bind(manager),
      },
      agentStorage: {
        get: storage.get.bind(storage),
        list: storage.list.bind(storage),
      },
      workspaceRegistry: {
        get: vi.fn().mockResolvedValue(workspace),
        list: vi.fn().mockResolvedValue([workspace]),
      },
      projectRegistry: {
        get: vi.fn().mockResolvedValue(project),
        list: vi.fn().mockResolvedValue([project]),
      },
    });
    return { session, messages, subscriptionId: `delete-sub-${index}` };
  });
  try {
    await storage.upsert(record);
    for (const client of clients) {
      await client.session.handleMessage({
        type: "fetch_agents_request",
        requestId: "subscribe-delete",
        subscribe: { subscriptionId: client.subscriptionId },
      });
      expect(client.messages).toContainEqual({
        type: "fetch_agents_response",
        payload: expect.objectContaining({
          entries: [expect.objectContaining({ agent: expect.objectContaining({ id: record.id }) })],
        }),
      });
      client.messages.splice(0);
    }
    const unlink = vi.spyOn(fs, "unlink").mockRejectedValueOnce(new Error("record is locked"));
    try {
      await clients[0].session.handleMessage({
        type: "delete_agent_request",
        agentId: record.id,
        requestId: "delete-failed",
      });
    } finally {
      unlink.mockRestore();
    }
    expect(clients[0].messages).toContainEqual({
      type: "rpc_error",
      payload: expect.objectContaining({ requestId: "delete-failed", code: "handler_error" }),
    });
    expect(
      clients.flatMap((client) => client.messages).map((message) => message.type),
    ).not.toContain("agent_deleted");
    expect(await storage.get(record.id)).toMatchObject({ id: record.id });

    await manager.deleteAgent(record.id);
    for (const client of clients) {
      await vi.waitFor(() =>
        expect(client.messages).toContainEqual({
          type: "agent_update",
          payload: expect.objectContaining({ kind: "remove", agentId: record.id }),
        }),
      );
    }
    expect(await new AgentStorage(join(root, "agents"), logger).get(record.id)).toBeNull();
  } finally {
    for (const client of clients) await client.session.cleanup();
    rmSync(root, { recursive: true, force: true });
  }
});

test("renaming an unloaded agent publishes its persisted title to the subscribed directory", async () => {
  const root = mkdtempSync(join(tmpdir(), "session-unloaded-rename-"));
  const logger = pino({ level: "silent" });
  const storage = new AgentStorage(join(root, "agents"), logger);
  const manager = new AgentManager({ clients: {}, registry: storage, logger });
  const record = createStoredAgentRecord({
    id: "11111111-1111-4111-8111-111111111192",
    provider: "omp",
    cwd: root,
    workspaceId: "workspace-rename",
    title: "Original conversation",
    lastStatus: "closed",
  });
  const workspace = {
    workspaceId: record.workspaceId!,
    projectId: "project-rename",
    cwd: root,
    kind: "worktree" as const,
    displayName: "Rename workspace",
    title: null,
    branch: "rename",
    baseBranch: null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    archivedAt: null,
  };
  const project = { ...createProjectRecord(root), projectId: workspace.projectId };
  const messages: SessionOutboundMessage[] = [];
  const providers = createProviderSnapshotManagerStub();
  providers.listRegisteredProviderIds.mockReturnValue(["omp"]);
  const session = createSessionForTest({
    messages,
    providerSnapshotManager: providers.manager,
    agentManager: {
      getAgent: manager.getAgent.bind(manager),
      updateAgentMetadata: manager.updateAgentMetadata.bind(manager),
    },
    agentStorage: {
      get: storage.get.bind(storage),
      list: storage.list.bind(storage),
    },
    workspaceRegistry: {
      get: vi.fn().mockResolvedValue(workspace),
      list: vi.fn().mockResolvedValue([workspace]),
    },
    projectRegistry: {
      get: vi.fn().mockResolvedValue(project),
      list: vi.fn().mockResolvedValue([project]),
    },
  });

  try {
    await storage.upsert(record);
    await session.handleMessage({
      type: "fetch_agents_request",
      requestId: "subscribe-rename",
      subscribe: { subscriptionId: "rename-sub" },
    });
    expect(messages).toContainEqual({
      type: "fetch_agents_response",
      payload: expect.objectContaining({
        subscriptionId: "rename-sub",
        entries: [
          expect.objectContaining({
            agent: expect.objectContaining({ id: record.id, title: "Original conversation" }),
          }),
        ],
      }),
    });
    messages.splice(0);

    await session.handleMessage({
      type: "update_agent_request",
      requestId: "rename-unloaded",
      agentId: record.id,
      name: "  Renamed conversation  ",
    });

    expect(messages).toContainEqual({
      type: "agent_update",
      payload: {
        kind: "upsert",
        agent: expect.objectContaining({
          id: record.id,
          title: "Renamed conversation",
          status: "closed",
        }),
        project: expect.objectContaining({ projectKey: workspace.projectId }),
      },
    });
    expect(messages).toContainEqual({
      type: "update_agent_response",
      payload: {
        requestId: "rename-unloaded",
        agentId: record.id,
        accepted: true,
        error: null,
      },
    });
    expect((await storage.get(record.id))?.title).toBe("Renamed conversation");
    expect(manager.getAgent(record.id)).toBeNull();
  } finally {
    await session.cleanup();
    await manager.flush();
    rmSync(root, { recursive: true, force: true });
  }
});

function createProjectRecord(rootPath: string, archivedAt: string | null = null) {
  return {
    projectId: `project:${rootPath}`,
    rootPath,
    kind: "git" as const,
    displayName: "Project",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt,
  };
}

describe("project config RPC authorization", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeRoot(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "project-config-session-test-")));
    tempDirs.push(root);
    return root;
  }

  test("read_project_config_request accepts the same root with a trailing slash", async () => {
    const repoRoot = makeRoot();
    writeFileSync(join(repoRoot, "paseo.json"), JSON.stringify({ worktree: { setup: "npm ci" } }));
    const messages: unknown[] = [];
    const session = createSessionForTest({
      messages,
      projectRegistry: { list: vi.fn().mockResolvedValue([createProjectRecord(repoRoot)]) },
    });

    await session.handleMessage({
      type: "read_project_config_request",
      requestId: "read-trailing-slash-1",
      repoRoot: `${repoRoot}/`,
    });

    expect(messages).toEqual([
      {
        type: "read_project_config_response",
        payload: {
          requestId: "read-trailing-slash-1",
          repoRoot,
          ok: true,
          config: { worktree: { setup: "npm ci" } },
          revision: expect.objectContaining({
            mtimeMs: expect.any(Number),
            size: expect.any(Number),
          }),
        },
      },
    ]);
  });

  // POSIX-only: creates a directory symlink without Windows privileges.
  test.skipIf(isPlatform("win32"))(
    "read_project_config_request accepts a symlink to an active project root",
    async () => {
      const repoRoot = makeRoot();
      writeFileSync(
        join(repoRoot, "paseo.json"),
        JSON.stringify({ worktree: { setup: "npm ci" } }),
      );
      const linkRoot = join(makeRoot(), "link");
      symlinkSync(repoRoot, linkRoot, "dir");
      const messages: unknown[] = [];
      const session = createSessionForTest({
        messages,
        projectRegistry: { list: vi.fn().mockResolvedValue([createProjectRecord(repoRoot)]) },
      });

      await session.handleMessage({
        type: "read_project_config_request",
        requestId: "read-symlink-1",
        repoRoot: linkRoot,
      });

      expect(messages).toEqual([
        {
          type: "read_project_config_response",
          payload: {
            requestId: "read-symlink-1",
            repoRoot,
            ok: true,
            config: { worktree: { setup: "npm ci" } },
            revision: expect.objectContaining({
              mtimeMs: expect.any(Number),
              size: expect.any(Number),
            }),
          },
        },
      ]);
    },
  );

  test("read_project_config_request rejects archived and unknown roots with project_not_found", async () => {
    const archivedRoot = makeRoot();
    const unknownRoot = makeRoot();
    const messages: unknown[] = [];
    const session = createSessionForTest({
      messages,
      projectRegistry: {
        list: vi
          .fn()
          .mockResolvedValue([createProjectRecord(archivedRoot, "2026-01-02T00:00:00.000Z")]),
      },
    });

    await session.handleMessage({
      type: "read_project_config_request",
      requestId: "archived-1",
      repoRoot: archivedRoot,
    });
    await session.handleMessage({
      type: "read_project_config_request",
      requestId: "unknown-1",
      repoRoot: unknownRoot,
    });

    expect(messages).toEqual([
      {
        type: "read_project_config_response",
        payload: {
          requestId: "archived-1",
          repoRoot: archivedRoot,
          ok: false,
          error: { code: "project_not_found" },
        },
      },
      {
        type: "read_project_config_response",
        payload: {
          requestId: "unknown-1",
          repoRoot: unknownRoot,
          ok: false,
          error: { code: "project_not_found" },
        },
      },
    ]);
  });

  test("read_project_config_request emits raw lifecycle forms for a known project root", async () => {
    const repoRoot = makeRoot();
    writeFileSync(
      join(repoRoot, "paseo.json"),
      JSON.stringify({ worktree: { setup: "npm install", teardown: ["npm run clean"] } }),
    );
    const messages: unknown[] = [];
    const session = createSessionForTest({
      messages,
      projectRegistry: { list: vi.fn().mockResolvedValue([createProjectRecord(repoRoot)]) },
    });

    await session.handleMessage({
      type: "read_project_config_request",
      requestId: "read-1",
      repoRoot,
    });

    expect(messages).toEqual([
      {
        type: "read_project_config_response",
        payload: {
          requestId: "read-1",
          repoRoot,
          ok: true,
          config: { worktree: { setup: "npm install", teardown: ["npm run clean"] } },
          revision: expect.objectContaining({
            mtimeMs: expect.any(Number),
            size: expect.any(Number),
          }),
        },
      },
    ]);
  });

  test("write_project_config_request emits stale and write-failed inline domain failures", async () => {
    const staleRoot = makeRoot();
    writeFileSync(join(staleRoot, "paseo.json"), JSON.stringify({ worktree: { setup: "old" } }));
    const writeFailedRoot = join(makeRoot(), "not-a-directory");
    writeFileSync(writeFailedRoot, "file");
    const messages: unknown[] = [];
    const session = createSessionForTest({
      messages,
      projectRegistry: {
        list: vi
          .fn()
          .mockResolvedValue([
            createProjectRecord(staleRoot),
            createProjectRecord(writeFailedRoot),
          ]),
      },
    });

    await session.handleMessage({
      type: "write_project_config_request",
      requestId: "stale-1",
      repoRoot: staleRoot,
      config: { worktree: { setup: "new" } },
      expectedRevision: { mtimeMs: 1, size: 1 },
    });
    await session.handleMessage({
      type: "write_project_config_request",
      requestId: "write-failed-1",
      repoRoot: writeFailedRoot,
      config: { worktree: { setup: "new" } },
      expectedRevision: null,
    });

    expect(messages).toEqual([
      {
        type: "write_project_config_response",
        payload: {
          requestId: "stale-1",
          repoRoot: staleRoot,
          ok: false,
          error: {
            code: "stale_project_config",
            currentRevision: expect.objectContaining({
              mtimeMs: expect.any(Number),
              size: expect.any(Number),
            }),
          },
        },
      },
      {
        type: "write_project_config_response",
        payload: {
          requestId: "write-failed-1",
          repoRoot: writeFailedRoot,
          ok: false,
          error: { code: "write_failed" },
        },
      },
    ]);
  });
});

test("push token registration can be revoked by the connected client", async () => {
  const renewed: string[] = [];
  const revoked: string[] = [];
  const messages: unknown[] = [];
  const session = createSessionForTest({
    messages,
    pushNotifications: asPushNotifications({
      renew: (token: string) => renewed.push(token),
      revoke: (token: string) => revoked.push(token),
    }),
  });

  await session.handleMessage({
    type: "register_push_token",
    token: "ExponentPushToken[test-device]",
  });
  await session.handleMessage({
    type: "push.unregister.request",
    token: "ExponentPushToken[test-device]",
    requestId: "revoke-1",
  });
  await session.handleMessage({
    type: "client_heartbeat",
    deviceType: "mobile",
    focusedAgentId: null,
    lastActivityAt: "2026-08-10T00:00:00.000Z",
    appVisible: false,
  });

  expect(renewed).toEqual(["ExponentPushToken[test-device]"]);
  expect(revoked).toEqual(["ExponentPushToken[test-device]"]);
  expect(messages).toEqual([
    {
      type: "push.unregister.response",
      payload: { requestId: "revoke-1" },
    },
  ]);
});

test("push token revocation only acknowledges durable removal", async () => {
  const renewed: string[] = [];
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({
    messages,
    pushNotifications: asPushNotifications({
      renew: (token: string) => renewed.push(token),
      revoke: () => {
        throw new Error("disk full");
      },
    }),
  });

  await session.handleMessage({
    type: "register_push_token",
    token: "ExponentPushToken[test-device]",
  });
  await session.handleMessage({
    type: "push.unregister.request",
    token: "ExponentPushToken[test-device]",
    requestId: "revoke-failed",
  });
  await session.handleMessage({
    type: "client_heartbeat",
    deviceType: "mobile",
    focusedAgentId: null,
    lastActivityAt: "2026-08-10T00:00:00.000Z",
    appVisible: false,
  });

  expect(renewed).toEqual(["ExponentPushToken[test-device]", "ExponentPushToken[test-device]"]);
  expect(messages.some((message) => message.type === "push.unregister.response")).toBe(false);
  expect(messages).toContainEqual({
    type: "rpc_error",
    payload: {
      requestId: "revoke-failed",
      requestType: "push.unregister.request",
      error: "Request failed: disk full",
      code: "handler_error",
    },
  });
});

describe("daemon status + pairing RPC", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeHome(): string {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "daemon-session-test-")));
    tempDirs.push(home);
    return home;
  }

  test("daemon status normalizes absent provider errors without dropping unavailable providers", async () => {
    const messages: unknown[] = [];
    const session = createSessionForTest({
      messages,
      paseoHome: makeHome(),
      serverId: "srv-test",
      daemonVersion: "9.9.9",
      daemonRuntimeConfig: { listen: "127.0.0.1:6767", getRelayConfig: () => null },
      agentManager: {
        listProviderAvailability: vi.fn().mockResolvedValue([
          { provider: "claude", available: true },
          { provider: "codex", available: false, error: "boom" },
        ]),
      },
    });

    await session.handleMessage({ type: "daemon.get_status.request", requestId: "status-1" });

    expect(messages).toContainEqual({
      type: "daemon.get_status.response",
      payload: expect.objectContaining({
        providers: [
          { provider: "claude", available: true, error: null },
          { provider: "codex", available: false, error: "boom" },
        ],
      }),
    });
  });

  test("daemon.get_status.request falls back to a null/empty status when provider listing fails", async () => {
    const messages: unknown[] = [];
    const session = createSessionForTest({
      messages,
      paseoHome: makeHome(),
      serverId: "srv-test",
      daemonVersion: "9.9.9",
      daemonRuntimeConfig: { listen: "127.0.0.1:6767", getRelayConfig: () => null },
      agentManager: {
        listProviderAvailability: vi.fn().mockRejectedValue(new Error("provider listing failed")),
      },
    });

    await session.handleMessage({
      type: "daemon.get_status.request",
      requestId: "status-fallback-1",
    });

    expect(messages).toContainEqual({
      type: "daemon.get_status.response",
      payload: expect.objectContaining({
        listen: null,
        providers: [],
      }),
    });
  });

  test("daemon.get_pairing_offer.request returns an empty offer when relay is disabled", async () => {
    const messages: unknown[] = [];
    const session = createSessionForTest({
      messages,
      paseoHome: makeHome(),
      daemonRuntimeConfig: {
        listen: "127.0.0.1:6767",
        getRelayConfig: () => ({
          enabled: false,
          endpoint: "relay.paseo.sh:443",
          publicEndpoint: "relay.paseo.sh:443",
          useTls: true,
          publicUseTls: true,
        }),
      },
    });

    await session.handleMessage({
      type: "daemon.get_pairing_offer.request",
      requestId: "pairing-1",
    });

    expect(messages).toEqual([
      {
        type: "daemon.get_pairing_offer.response",
        payload: {
          requestId: "pairing-1",
          url: "",
          qr: null,
          relayEnabled: false,
        },
      },
    ]);
  });
});

function createWorkspaceGitSnapshot(
  cwd: string,
  overrides?: {
    git?: Record<string, unknown>;
    forge?: Record<string, unknown>;
  },
) {
  return {
    cwd,
    git: {
      isGit: true,
      repoRoot: cwd,
      mainRepoRoot: null,
      currentBranch: "feature/service",
      remoteUrl: "https://github.com/getpaseo/paseo.git",
      isPaseoOwnedWorktree: false,
      isDirty: true,
      baseRef: "main",
      aheadBehind: { ahead: 2, behind: 1 },
      aheadOfOrigin: 2,
      behindOfOrigin: 1,
      hasRemote: true,
      diffStat: { additions: 3, deletions: 1 },
      ...overrides?.git,
    },
    forge: {
      featuresEnabled: false,
      pullRequest: null,
      error: null,
      ...overrides?.forge,
    },
  };
}

function createTerminalManagerStub(options?: { setTerminalTitle?: ReturnType<typeof vi.fn> }): {
  setTerminalTitle: ReturnType<typeof vi.fn>;
  subscribeTerminalsChanged: ReturnType<typeof vi.fn>;
  subscribeTerminalWorkspaceContributionChanged: ReturnType<typeof vi.fn>;
} {
  return {
    setTerminalTitle: options?.setTerminalTitle ?? vi.fn(),
    subscribeTerminalsChanged: vi.fn(() => () => {}),
    subscribeTerminalWorkspaceContributionChanged: vi.fn(() => () => {}),
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("session provider catalog reads", () => {
  test("legacy model list request treats disabled snapshot entries as unavailable without warming", async () => {
    const messages: unknown[] = [];
    const { manager: providerSnapshotManager, warmUpSnapshot } =
      createProviderSnapshotManagerStub();
    providerSnapshotManager.getSnapshot = vi.fn(() => [
      {
        provider: "codex",
        status: "loading",
        enabled: false,
      },
    ]);
    const session = createSessionForTest({ messages, providerSnapshotManager });

    await session.handleMessage({
      type: "list_provider_models_request",
      provider: "codex",
      requestId: "models-disabled",
    });

    expect(warmUpSnapshot).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "list_provider_models_response",
      payload: {
        provider: "codex",
        error: "Provider codex is disabled",
        fetchedAt: expect.any(String),
        requestId: "models-disabled",
      },
    });
  });

  test("legacy mode list request treats disabled snapshot entries as unavailable without warming", async () => {
    const messages: unknown[] = [];
    const { manager: providerSnapshotManager, warmUpSnapshot } =
      createProviderSnapshotManagerStub();
    providerSnapshotManager.getSnapshot = vi.fn(() => [
      {
        provider: "codex",
        status: "loading",
        enabled: false,
      },
    ]);
    const session = createSessionForTest({ messages, providerSnapshotManager });

    await session.handleMessage({
      type: "list_provider_modes_request",
      provider: "codex",
      requestId: "modes-disabled",
    });

    expect(warmUpSnapshot).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "list_provider_modes_response",
      payload: {
        provider: "codex",
        error: "Provider codex is disabled",
        fetchedAt: expect.any(String),
        requestId: "modes-disabled",
      },
    });
  });

  test("list_provider_models_request reports pending metadata without warming a runtime", async () => {
    const messages: unknown[] = [];
    const {
      manager: providerSnapshotManager,
      getSnapshot,
      warmUpSnapshot,
    } = createProviderSnapshotManagerStub();
    getSnapshot.mockReturnValue([{ provider: "codex", status: "loading", enabled: true }]);
    const session = createSessionForTest({ messages, providerSnapshotManager });
    await session.handleMessage({
      type: "list_provider_models_request",
      provider: "codex",
      requestId: "models-loading-home",
    });
    expect(warmUpSnapshot).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "list_provider_models_response",
      payload: {
        provider: "codex",
        error: "Provider codex metadata is still loading. Refresh providers explicitly to retry.",
        fetchedAt: expect.any(String),
        requestId: "models-loading-home",
      },
    });
  });
});

describe("session checkout merge handling", () => {
  test("uses workspace git service snapshot for merge-to-base preflight", async () => {
    const messages: unknown[] = [];
    const github = { invalidate: vi.fn() };
    const checkoutDiffManager = { scheduleRefreshForCwd: vi.fn() };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue(
        createWorkspaceGitSnapshot("/tmp/request-worktree", {
          git: {
            isGit: true,
            baseRef: "main",
            isDirty: false,
          },
        }),
      ),
    };
    const session = createSessionForTest({
      github,
      checkoutDiffManager,
      workspaceGitService,
      messages,
    });

    checkoutGitMocks.mergeToBase.mockResolvedValue("/tmp/base-worktree");

    await session.handleMessage({
      type: "checkout_merge_request",
      cwd: "/tmp/request-worktree",
      baseRef: "main",
      requestId: "request-1",
    });

    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/request-worktree");
    expect(checkoutGitMocks.getCheckoutStatus).not.toHaveBeenCalled();
    expect(checkoutGitMocks.mergeToBase).toHaveBeenCalledWith(
      "/tmp/request-worktree",
      {
        baseRef: "main",
        mode: "merge",
      },
      { paseoHome: "/tmp/paseo-home" },
    );
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/base-worktree", {
      force: true,
      reason: "merge-to-base",
    });
    expect(github.invalidate).toHaveBeenCalledTimes(1);
    expect(github.invalidate).toHaveBeenCalledWith({ cwd: "/tmp/base-worktree" });
    expect(checkoutDiffManager.scheduleRefreshForCwd).toHaveBeenCalledWith("/tmp/request-worktree");
    expect(messages).toContainEqual({
      type: "checkout_merge_response",
      payload: {
        cwd: "/tmp/request-worktree",
        success: true,
        error: null,
        requestId: "request-1",
      },
    });
  });

  test("uses snapshot dirty state for merge-from-base clean target preflight", async () => {
    const messages: unknown[] = [];
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue(
        createWorkspaceGitSnapshot("/tmp/request-worktree", {
          git: {
            isDirty: true,
          },
        }),
      ),
    };
    const session = createSessionForTest({ workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout_merge_from_base_request",
      cwd: "/tmp/request-worktree",
      baseRef: "main",
      requireCleanTarget: true,
      requestId: "request-merge-from-base",
    });

    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/request-worktree");
    expect(messages).toContainEqual({
      type: "checkout_merge_from_base_response",
      payload: {
        cwd: "/tmp/request-worktree",
        success: false,
        error: {
          code: "UNKNOWN",
          message: "Working directory has uncommitted changes.",
        },
        requestId: "request-merge-from-base",
      },
    });
  });

  test("forces a workspace git snapshot refresh after merge-from-base succeeds", async () => {
    const messages: unknown[] = [];
    const github = { invalidate: vi.fn() };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue(
        createWorkspaceGitSnapshot("/tmp/request-worktree", {
          git: {
            isDirty: false,
          },
        }),
      ),
    };
    const session = createSessionForTest({ github, workspaceGitService, messages });
    checkoutGitMocks.mergeFromBase.mockResolvedValue(undefined);

    await session.handleMessage({
      type: "checkout_merge_from_base_request",
      cwd: "/tmp/request-worktree",
      baseRef: "main",
      requireCleanTarget: true,
      requestId: "request-merge-from-base-success",
    });

    expect(checkoutGitMocks.mergeFromBase).toHaveBeenCalledWith("/tmp/request-worktree", {
      baseRef: "main",
      requireCleanTarget: true,
    });
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/request-worktree", {
      force: true,
      reason: "merge-from-base",
    });
    expect(github.invalidate).toHaveBeenCalledWith({ cwd: "/tmp/request-worktree" });
    expect(messages).toContainEqual({
      type: "checkout_merge_from_base_response",
      payload: {
        cwd: "/tmp/request-worktree",
        success: true,
        error: null,
        requestId: "request-merge-from-base-success",
      },
    });
  });
});

describe("session checkout commit handling", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeRoot(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "commit-metadata-session-test-")));
    tempDirs.push(root);
    return root;
  }

  test("forces a workspace git snapshot refresh after committing", async () => {
    const messages: unknown[] = [];
    const checkoutDiffManager = { scheduleRefreshForCwd: vi.fn() };
    const workspaceGitService = { getSnapshot: vi.fn().mockResolvedValue({}) };
    const session = createSessionForTest({ checkoutDiffManager, workspaceGitService, messages });

    checkoutGitMocks.commitChanges.mockResolvedValue(undefined);

    await session.handleMessage({
      type: "checkout_commit_request",
      cwd: "/tmp/request-worktree",
      message: "Ship it",
      requestId: "request-commit",
    });

    expect(checkoutGitMocks.commitChanges).toHaveBeenCalledWith("/tmp/request-worktree", {
      message: "Ship it",
    });
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledTimes(1);
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/request-worktree", {
      force: true,
      reason: "commit-changes",
    });
    expect(checkoutDiffManager.scheduleRefreshForCwd).toHaveBeenCalledWith("/tmp/request-worktree");
    expect(messages).toContainEqual({
      type: "checkout_commit_response",
      payload: {
        cwd: "/tmp/request-worktree",
        success: true,
        error: null,
        requestId: "request-commit",
      },
    });
  });

  test("generates commit messages from checkout diffs read through the workspace git service", async () => {
    const messages: unknown[] = [];
    const workspaceGitService = {
      getCheckoutDiff: vi.fn().mockResolvedValue({
        diff: "diff --git a/file.txt b/file.txt\n+hello\n",
        structured: [
          {
            path: "file.txt",
            additions: 1,
            deletions: 0,
            isNew: false,
            isDeleted: false,
            hunks: [],
            status: "ok",
          },
        ],
      }),
      getSnapshot: vi.fn().mockResolvedValue({}),
    };
    agentResponseMocks.generateStructuredAgentResponseWithFallback.mockResolvedValue({
      message: "Update file",
    });
    checkoutGitMocks.commitChanges.mockResolvedValue(undefined);
    const session = createSessionForTest({ workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout_commit_request",
      cwd: "/tmp/request-worktree",
      message: "",
      requestId: "request-generated-commit",
    });

    expect(workspaceGitService.getCheckoutDiff).toHaveBeenCalledTimes(1);
    expect(workspaceGitService.getCheckoutDiff).toHaveBeenCalledWith("/tmp/request-worktree", {
      mode: "staged",
      includeStructured: true,
    });
    expect(agentResponseMocks.generateStructuredAgentResponseWithFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        persistSession: false,
        agentConfigOverrides: expect.objectContaining({
          title: "Commit generator",
          internal: true,
        }),
      }),
    );
    expect(checkoutGitMocks.commitChanges).toHaveBeenCalledWith("/tmp/request-worktree", {
      message: "Update file",
    });
    expect(messages).toContainEqual({
      type: "checkout_commit_response",
      payload: {
        cwd: "/tmp/request-worktree",
        success: true,
        error: null,
        requestId: "request-generated-commit",
      },
    });
  });

  test("keeps the commit fallback when structured generation fails", async () => {
    const messages: unknown[] = [];
    const workspaceGitService = {
      getCheckoutDiff: vi.fn().mockResolvedValue({
        diff: "diff --git a/file.txt b/file.txt\n+hello\n",
        structured: [],
      }),
      getSnapshot: vi.fn().mockResolvedValue({}),
      resolveRepoRoot: vi.fn().mockResolvedValue(makeRoot()),
    };
    agentResponseMocks.generateStructuredAgentResponseWithFallback.mockRejectedValue(
      new StructuredAgentFallbackError([]),
    );
    checkoutGitMocks.commitChanges.mockResolvedValue(undefined);
    const session = createSessionForTest({ workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout_commit_request",
      cwd: "/tmp/request-worktree",
      message: "",
      requestId: "request-generated-commit-fallback",
    });

    expect(checkoutGitMocks.commitChanges).toHaveBeenCalledWith("/tmp/request-worktree", {
      message: "Update files",
    });
    expect(messages).toContainEqual({
      type: "checkout_commit_response",
      payload: {
        cwd: "/tmp/request-worktree",
        success: true,
        error: null,
        requestId: "request-generated-commit-fallback",
      },
    });
  });

  test("does not force a workspace git snapshot refresh when commit fails", async () => {
    const messages: unknown[] = [];
    const workspaceGitService = { getSnapshot: vi.fn().mockResolvedValue({}) };
    const session = createSessionForTest({ workspaceGitService, messages });
    checkoutGitMocks.commitChanges.mockRejectedValue(new Error("nothing to commit"));

    await session.handleMessage({
      type: "checkout_commit_request",
      cwd: "/tmp/request-worktree",
      message: "Ship it",
      requestId: "request-commit-failure",
    });

    expect(workspaceGitService.getSnapshot).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "checkout_commit_response",
      payload: {
        cwd: "/tmp/request-worktree",
        success: false,
        error: {
          code: "UNKNOWN",
          message: "nothing to commit",
        },
        requestId: "request-commit-failure",
      },
    });
  });
});

describe("session checkout pull request creation", () => {
  const tempDirs: string[] = [];
  const PRE_CHANGE_PULL_REQUEST_PROMPT = `Write a pull request title and body for the changes below.

Clear, descriptive title; body explaining what changed and why.

Return JSON only with fields 'title' and 'body'.

Files changed:
M\tfile.txt\t(+1 -0)

diff --git a/file.txt b/file.txt
+hello
`;

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeRoot(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "pr-metadata-session-test-")));
    tempDirs.push(root);
    return root;
  }

  function writeConfig(repoRoot: string, config: unknown): void {
    writeFileSync(join(repoRoot, "paseo.json"), `${JSON.stringify(config)}\n`);
  }

  async function generatePullRequestCallWithConfig(config: unknown): Promise<unknown> {
    const repoRoot = makeRoot();
    if (typeof config === "string") {
      writeFileSync(join(repoRoot, "paseo.json"), config);
    } else if (config !== undefined) {
      writeConfig(repoRoot, config);
    }

    const workspaceGitService = {
      getCheckoutDiff: vi.fn().mockResolvedValue({
        diff: "diff --git a/file.txt b/file.txt\n+hello\n",
        structured: [
          {
            path: "file.txt",
            additions: 1,
            deletions: 0,
            isNew: false,
            isDeleted: false,
            hunks: [],
            status: "ok",
          },
        ],
      }),
      resolveRepoRoot: vi.fn().mockResolvedValue(repoRoot),
    };
    agentResponseMocks.generateStructuredAgentResponseWithFallback.mockResolvedValue({
      title: "Update file",
      body: "Updates file.",
    });
    checkoutGitMocks.createPullRequest.mockResolvedValue({
      url: "https://github.com/getpaseo/paseo/pull/1",
      number: 1,
    });
    const session = createSessionForTest({ workspaceGitService });

    await session.handleMessage({
      type: "checkout_pr_create_request",
      cwd: join(repoRoot, "nested"),
      baseRef: "main",
      title: "",
      body: "",
      requestId: "request-generated-pr",
    });

    return agentResponseMocks.generateStructuredAgentResponseWithFallback.mock.calls[0]?.[0];
  }

  async function generatePullRequestPromptWithConfig(config: unknown): Promise<string> {
    const call = await generatePullRequestCallWithConfig(config);
    return String((call as { prompt?: unknown } | undefined)?.prompt);
  }

  test("generates PR text from checkout diffs read through the workspace git service", async () => {
    const messages: unknown[] = [];
    const workspaceGitService = {
      getCheckoutDiff: vi.fn().mockResolvedValue({
        diff: "diff --git a/file.txt b/file.txt\n+hello\n",
        structured: [
          {
            path: "file.txt",
            additions: 1,
            deletions: 0,
            isNew: false,
            isDeleted: false,
            hunks: [],
            status: "ok",
          },
        ],
      }),
    };
    agentResponseMocks.generateStructuredAgentResponseWithFallback.mockResolvedValue({
      title: "Update file",
      body: "Updates file.",
    });
    checkoutGitMocks.createPullRequest.mockResolvedValue({
      url: "https://github.com/getpaseo/paseo/pull/1",
      number: 1,
    });
    const session = createSessionForTest({ workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout_pr_create_request",
      cwd: "/tmp/request-worktree",
      baseRef: "main",
      title: "",
      body: "",
      requestId: "request-generated-pr",
    });

    expect(workspaceGitService.getCheckoutDiff).toHaveBeenCalledTimes(1);
    expect(workspaceGitService.getCheckoutDiff).toHaveBeenCalledWith("/tmp/request-worktree", {
      mode: "base",
      baseRef: "main",
      includeStructured: true,
    });
    expect(agentResponseMocks.generateStructuredAgentResponseWithFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        persistSession: false,
        agentConfigOverrides: expect.objectContaining({
          title: "PR generator",
          internal: true,
        }),
      }),
    );
    expect(checkoutGitMocks.createPullRequest).toHaveBeenCalledWith(
      "/tmp/request-worktree",
      {
        title: "Update file",
        body: "Updates file.",
        base: "main",
      },
      expect.anything(),
    );
    expect(messages).toContainEqual({
      type: "checkout_pr_create_response",
      payload: {
        cwd: "/tmp/request-worktree",
        url: "https://github.com/getpaseo/paseo/pull/1",
        number: 1,
        error: null,
        requestId: "request-generated-pr",
      },
    });
  });

  test.each([
    ["paseo.json missing", undefined],
    ["paseo.json exists but invalid JSON", "{ nope"],
    ["paseo.json valid but missing metadataGeneration", {}],
    ["metadataGeneration is schema-invalid", { metadataGeneration: "not an object" }],
    [
      "metadataGeneration exists but missing pullRequest",
      { metadataGeneration: { commitMessage: { instructions: "Use conventional commits." } } },
    ],
    [
      "pullRequest exists but instructions is undefined",
      { metadataGeneration: { pullRequest: {} } },
    ],
    [
      "pullRequest exists but instructions is empty",
      { metadataGeneration: { pullRequest: { instructions: "" } } },
    ],
    [
      "pullRequest exists but instructions is whitespace-only",
      { metadataGeneration: { pullRequest: { instructions: "   \n\t " } } },
    ],
  ])("renders the default PR style when no override applies (%s)", async (_name, config) => {
    const prompt = await generatePullRequestPromptWithConfig(config);

    expect(prompt).toBe(PRE_CHANGE_PULL_REQUEST_PROMPT);
  });

  test("PR instructions replace the default PR style", async () => {
    const prompt = await generatePullRequestPromptWithConfig({
      metadataGeneration: {
        pullRequest: {
          instructions: "Use a terse title.\nKeep literal <ticket> text.",
        },
      },
    });

    expect(prompt).toContain("Use a terse title.\nKeep literal <ticket> text.");
    expect(prompt).not.toContain("Clear, descriptive title; body explaining what changed and why.");

    const contractIndex = prompt.indexOf("Write a pull request title and body");
    const styleIndex = prompt.indexOf("Use a terse title.");
    const jsonContractIndex = prompt.indexOf("Return JSON only");
    const fileListIndex = prompt.indexOf("Files changed:");
    const patchIndex = prompt.indexOf("diff --git");

    expect(contractIndex).toBeGreaterThanOrEqual(0);
    expect(contractIndex).toBeLessThan(styleIndex);
    expect(styleIndex).toBeLessThan(jsonContractIndex);
    expect(jsonContractIndex).toBeLessThan(fileListIndex);
    expect(fileListIndex).toBeLessThan(patchIndex);
  });

  test("keeps PR generation as one structured call with title and body schema", async () => {
    const call = await generatePullRequestCallWithConfig({
      metadataGeneration: {
        pullRequest: {
          instructions: "Use release-note style.",
        },
      },
    });
    const schema = (call as { schema?: { safeParse?: (value: unknown) => { success: boolean } } })
      .schema;

    expect(agentResponseMocks.generateStructuredAgentResponseWithFallback).toHaveBeenCalledTimes(1);
    expect(call).toMatchObject({
      schemaName: "PullRequest",
      persistSession: false,
      agentConfigOverrides: {
        title: "PR generator",
        internal: true,
      },
    });
    expect(schema?.safeParse?.({ title: "Update file", body: "Updates file." }).success).toBe(true);
    expect(schema?.safeParse?.({ title: "Update file" }).success).toBe(false);
  });

  test("keeps the PR fallback when structured generation fails", async () => {
    const messages: unknown[] = [];
    const workspaceGitService = {
      getCheckoutDiff: vi.fn().mockResolvedValue({
        diff: "diff --git a/file.txt b/file.txt\n+hello\n",
        structured: [],
      }),
      resolveRepoRoot: vi.fn().mockResolvedValue(makeRoot()),
    };
    agentResponseMocks.generateStructuredAgentResponseWithFallback.mockRejectedValue(
      new StructuredAgentFallbackError([]),
    );
    checkoutGitMocks.createPullRequest.mockResolvedValue({
      url: "https://github.com/getpaseo/paseo/pull/9",
      number: 9,
    });
    const session = createSessionForTest({ workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout_pr_create_request",
      cwd: "/tmp/request-worktree",
      baseRef: "main",
      title: "",
      body: "",
      requestId: "request-generated-pr-fallback",
    });

    expect(checkoutGitMocks.createPullRequest).toHaveBeenCalledWith(
      "/tmp/request-worktree",
      {
        title: "Update changes",
        body: "Automated PR generated by Paseo.",
        base: "main",
      },
      expect.anything(),
    );
    expect(messages).toContainEqual({
      type: "checkout_pr_create_response",
      payload: {
        cwd: "/tmp/request-worktree",
        url: "https://github.com/getpaseo/paseo/pull/9",
        number: 9,
        error: null,
        requestId: "request-generated-pr-fallback",
      },
    });
  });

  test("forces workspace git and GitHub refresh after creating a pull request", async () => {
    const messages: unknown[] = [];
    const github = { invalidate: vi.fn() };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue({}),
    };
    checkoutGitMocks.createPullRequest.mockResolvedValue({
      url: "https://github.com/getpaseo/paseo/pull/2",
      number: 2,
    });
    const session = createSessionForTest({ github, workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout_pr_create_request",
      cwd: "/tmp/request-worktree",
      baseRef: "main",
      title: "Update file",
      body: "Updates file.",
      requestId: "request-pr-create",
    });

    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/request-worktree", {
      force: true,
      reason: "create-pr",
    });
    expect(github.invalidate).toHaveBeenCalledWith({ cwd: "/tmp/request-worktree" });
    expect(messages).toContainEqual({
      type: "checkout_pr_create_response",
      payload: {
        cwd: "/tmp/request-worktree",
        url: "https://github.com/getpaseo/paseo/pull/2",
        number: 2,
        error: null,
        requestId: "request-pr-create",
      },
    });
  });
});

describe("session checkout pull request merge", () => {
  test("merges the current pull request and refreshes GitHub state", async () => {
    const messages: unknown[] = [];
    const github = {
      invalidate: vi.fn(),
      mergePullRequest: vi.fn().mockResolvedValue({ success: true }),
    };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue({
        forge: {
          pullRequest: {
            number: 42,
            forgeSpecific: {
              forge: "github",
              mergeStateStatus: "CLEAN",
              autoMergeRequest: null,
              viewerCanEnableAutoMerge: false,
              viewerCanDisableAutoMerge: false,
              viewerCanMergeAsAdmin: false,
              viewerCanUpdateBranch: false,
              repository: {
                autoMergeAllowed: true,
                mergeCommitAllowed: true,
                squashMergeAllowed: true,
                rebaseMergeAllowed: true,
                viewerDefaultMergeMethod: "SQUASH",
              },
              isMergeQueueEnabled: false,
              isInMergeQueue: false,
            },
          },
        },
      }),
    };
    const session = createSessionForTest({ github, workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout_pr_merge_request",
      cwd: "/tmp/request-worktree",
      mergeMethod: "squash",
      requestId: "request-pr-merge",
    });

    expect(github.mergePullRequest).toHaveBeenCalledWith({
      cwd: "/tmp/request-worktree",
      prNumber: 42,
      mergeMethod: "squash",
      status: {
        number: 42,
        forgeSpecific: {
          forge: "github",
          mergeStateStatus: "CLEAN",
          autoMergeRequest: null,
          viewerCanEnableAutoMerge: false,
          viewerCanDisableAutoMerge: false,
          viewerCanMergeAsAdmin: false,
          viewerCanUpdateBranch: false,
          repository: {
            autoMergeAllowed: true,
            mergeCommitAllowed: true,
            squashMergeAllowed: true,
            rebaseMergeAllowed: true,
            viewerDefaultMergeMethod: "SQUASH",
          },
          isMergeQueueEnabled: false,
          isInMergeQueue: false,
        },
      },
    });
    expect(workspaceGitService.getSnapshot).toHaveBeenNthCalledWith(1, "/tmp/request-worktree", {
      force: true,
      includeForge: true,
      reason: "merge-pr-validation",
    });
    expect(workspaceGitService.getSnapshot).toHaveBeenNthCalledWith(2, "/tmp/request-worktree", {
      force: true,
      reason: "merge-pr",
    });
    expect(github.invalidate).toHaveBeenCalledWith({ cwd: "/tmp/request-worktree" });
    expect(messages).toContainEqual({
      type: "checkout_pr_merge_response",
      payload: {
        cwd: "/tmp/request-worktree",
        success: true,
        error: null,
        requestId: "request-pr-merge",
      },
    });
  });

  test("rejects direct merge when fresh GitHub facts block a warm clean snapshot", async () => {
    const messages: unknown[] = [];
    const github = {
      invalidate: vi.fn(),
      mergePullRequest: vi.fn(
        async (input: { status?: { forgeSpecific?: { mergeStateStatus?: string | null } } }) => {
          if (input.status?.forgeSpecific?.mergeStateStatus === "BLOCKED") {
            throw new Error("GitHub does not report this pull request as ready for direct merge");
          }
          return { success: true };
        },
      ),
    };
    const createSnapshot = (mergeStateStatus: "CLEAN" | "BLOCKED") => ({
      forge: {
        pullRequest: {
          number: 42,
          forgeSpecific: {
            forge: "github",
            mergeStateStatus,
            autoMergeRequest: null,
            viewerCanEnableAutoMerge: false,
            viewerCanDisableAutoMerge: false,
            viewerCanMergeAsAdmin: false,
            viewerCanUpdateBranch: false,
            repository: {
              autoMergeAllowed: true,
              mergeCommitAllowed: true,
              squashMergeAllowed: true,
              rebaseMergeAllowed: true,
              viewerDefaultMergeMethod: "SQUASH",
            },
            isMergeQueueEnabled: false,
            isInMergeQueue: false,
          },
        },
      },
    });
    const workspaceGitService = {
      getSnapshot: vi.fn(async (_cwd: string, options?: { force?: boolean }) =>
        createSnapshot(options?.force ? "BLOCKED" : "CLEAN"),
      ),
    };
    const session = createSessionForTest({ github, workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout_pr_merge_request",
      cwd: "/tmp/request-worktree",
      mergeMethod: "squash",
      requestId: "request-pr-merge-fresh-blocked",
    });

    expect(workspaceGitService.getSnapshot).toHaveBeenCalledTimes(1);
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/request-worktree", {
      force: true,
      includeForge: true,
      reason: "merge-pr-validation",
    });
    expect(github.mergePullRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        status: expect.objectContaining({
          forgeSpecific: expect.objectContaining({ mergeStateStatus: "BLOCKED" }),
        }),
      }),
    );
    expect(github.invalidate).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "checkout_pr_merge_response",
      payload: {
        cwd: "/tmp/request-worktree",
        success: false,
        error: {
          code: "UNKNOWN",
          message: "GitHub does not report this pull request as ready for direct merge",
        },
        requestId: "request-pr-merge-fresh-blocked",
      },
    });
  });

  test("delegates direct merge when the current change request lacks GitHub-only merge facts", async () => {
    const messages: unknown[] = [];
    const github = {
      invalidate: vi.fn(),
      mergePullRequest: vi.fn().mockResolvedValue({ success: true }),
    };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue({
        forge: {
          pullRequest: {
            number: 42,
            mergeable: "MERGEABLE",
          },
        },
      }),
    };
    const session = createSessionForTest({ github, workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout_pr_merge_request",
      cwd: "/tmp/request-worktree",
      mergeMethod: "squash",
      requestId: "request-pr-merge-missing-github-facts",
    });

    expect(github.mergePullRequest).toHaveBeenCalledWith({
      cwd: "/tmp/request-worktree",
      prNumber: 42,
      mergeMethod: "squash",
      status: {
        number: 42,
        mergeable: "MERGEABLE",
      },
    });
    expect(github.invalidate).toHaveBeenCalledWith({ cwd: "/tmp/request-worktree" });
    expect(workspaceGitService.getSnapshot).toHaveBeenNthCalledWith(1, "/tmp/request-worktree", {
      force: true,
      includeForge: true,
      reason: "merge-pr-validation",
    });
    expect(workspaceGitService.getSnapshot).toHaveBeenNthCalledWith(2, "/tmp/request-worktree", {
      force: true,
      reason: "merge-pr",
    });
    expect(messages).toContainEqual({
      type: "checkout_pr_merge_response",
      payload: {
        cwd: "/tmp/request-worktree",
        success: true,
        error: null,
        requestId: "request-pr-merge-missing-github-facts",
      },
    });
  });

  test("surfaces merge errors verbatim", async () => {
    const messages: unknown[] = [];
    const github = {
      invalidate: vi.fn(),
      mergePullRequest: vi.fn().mockRejectedValue(new Error("base branch has conflicts")),
    };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue({
        forge: {
          pullRequest: {
            number: 42,
            forgeSpecific: {
              forge: "github",
              mergeStateStatus: "CLEAN",
              autoMergeRequest: null,
              viewerCanEnableAutoMerge: false,
              viewerCanDisableAutoMerge: false,
              viewerCanMergeAsAdmin: false,
              viewerCanUpdateBranch: false,
              repository: {
                autoMergeAllowed: true,
                mergeCommitAllowed: true,
                squashMergeAllowed: true,
                rebaseMergeAllowed: true,
                viewerDefaultMergeMethod: "SQUASH",
              },
              isMergeQueueEnabled: false,
              isInMergeQueue: false,
            },
          },
        },
      }),
    };
    const session = createSessionForTest({ github, workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout_pr_merge_request",
      cwd: "/tmp/request-worktree",
      mergeMethod: "merge",
      requestId: "request-pr-merge-failure",
    });

    expect(messages).toContainEqual({
      type: "checkout_pr_merge_response",
      payload: {
        cwd: "/tmp/request-worktree",
        success: false,
        error: {
          code: "UNKNOWN",
          message: "base branch has conflicts",
        },
        requestId: "request-pr-merge-failure",
      },
    });
  });
});

describe("session checkout pull request auto-merge", () => {
  const autoMergeGithubFacts = (
    overrides: Partial<GitHubPullRequestStatusFacts> = {},
  ): GitHubPullRequestStatusFacts & { forge: "github" } => ({
    forge: "github",
    mergeStateStatus: "BLOCKED",
    autoMergeRequest: null,
    viewerCanEnableAutoMerge: true,
    viewerCanDisableAutoMerge: false,
    viewerCanMergeAsAdmin: false,
    viewerCanUpdateBranch: false,
    repository: {
      autoMergeAllowed: true,
      mergeCommitAllowed: true,
      squashMergeAllowed: true,
      rebaseMergeAllowed: true,
      viewerDefaultMergeMethod: "SQUASH",
    },
    isMergeQueueEnabled: false,
    isInMergeQueue: false,
    ...overrides,
  });

  test("enables auto-merge for the current pull request and refreshes GitHub state", async () => {
    const messages: unknown[] = [];
    const github = {
      invalidate: vi.fn(),
      enablePullRequestAutoMerge: vi.fn(async (input) => {
        assertPullRequestAutoMergeEnableReady(input);
        return { success: true };
      }),
    };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue({
        forge: {
          pullRequest: {
            number: 42,
            mergeable: "MERGEABLE",
            forgeSpecific: autoMergeGithubFacts(),
          },
        },
      }),
    };
    const session = createSessionForTest({ github, workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout.forge.set_auto_merge.request",
      cwd: "/tmp/request-worktree",
      enabled: true,
      mergeMethod: "squash",
      requestId: "request-pr-auto-merge-enable",
    });

    expect(github.enablePullRequestAutoMerge).toHaveBeenCalledWith({
      cwd: "/tmp/request-worktree",
      prNumber: 42,
      mergeMethod: "squash",
      status: {
        number: 42,
        mergeable: "MERGEABLE",
        forgeSpecific: autoMergeGithubFacts(),
      },
    });
    expect(workspaceGitService.getSnapshot).toHaveBeenNthCalledWith(1, "/tmp/request-worktree", {
      force: true,
      includeForge: true,
      reason: "auto-merge-validation",
    });
    expect(workspaceGitService.getSnapshot).toHaveBeenNthCalledWith(2, "/tmp/request-worktree", {
      force: true,
      reason: "enable-pr-auto-merge",
    });
    expect(github.invalidate).toHaveBeenCalledWith({ cwd: "/tmp/request-worktree" });
    expect(messages).toContainEqual({
      type: "checkout.forge.set_auto_merge.response",
      payload: {
        cwd: "/tmp/request-worktree",
        enabled: true,
        success: true,
        error: null,
        requestId: "request-pr-auto-merge-enable",
      },
    });
  });

  test("disables auto-merge for the current pull request and refreshes GitHub state", async () => {
    const messages: unknown[] = [];
    const github = {
      invalidate: vi.fn(),
      disablePullRequestAutoMerge: vi.fn(async (input) => {
        assertPullRequestAutoMergeDisableReady(input);
        return { success: true };
      }),
    };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue({
        forge: {
          pullRequest: {
            number: 42,
            forgeSpecific: autoMergeGithubFacts({
              autoMergeRequest: {
                enabledAt: "2026-05-13T17:00:00Z",
                mergeMethod: "SQUASH",
                enabledBy: "moboudra",
              },
              viewerCanEnableAutoMerge: false,
              viewerCanDisableAutoMerge: true,
            }),
          },
        },
      }),
    };
    const session = createSessionForTest({ github, workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout.forge.set_auto_merge.request",
      cwd: "/tmp/request-worktree",
      enabled: false,
      requestId: "request-pr-auto-merge-disable",
    });

    expect(github.disablePullRequestAutoMerge).toHaveBeenCalledWith({
      cwd: "/tmp/request-worktree",
      prNumber: 42,
      status: {
        number: 42,
        forgeSpecific: autoMergeGithubFacts({
          autoMergeRequest: {
            enabledAt: "2026-05-13T17:00:00Z",
            mergeMethod: "SQUASH",
            enabledBy: "moboudra",
          },
          viewerCanEnableAutoMerge: false,
          viewerCanDisableAutoMerge: true,
        }),
      },
    });
    expect(workspaceGitService.getSnapshot).toHaveBeenNthCalledWith(1, "/tmp/request-worktree", {
      force: true,
      includeForge: true,
      reason: "auto-merge-validation",
    });
    expect(workspaceGitService.getSnapshot).toHaveBeenNthCalledWith(2, "/tmp/request-worktree", {
      force: true,
      reason: "disable-pr-auto-merge",
    });
    expect(github.invalidate).toHaveBeenCalledWith({ cwd: "/tmp/request-worktree" });
    expect(messages).toContainEqual({
      type: "checkout.forge.set_auto_merge.response",
      payload: {
        cwd: "/tmp/request-worktree",
        enabled: false,
        success: true,
        error: null,
        requestId: "request-pr-auto-merge-disable",
      },
    });
  });

  test("surfaces auto-merge errors verbatim", async () => {
    const messages: unknown[] = [];
    const github = {
      invalidate: vi.fn(),
      enablePullRequestAutoMerge: vi.fn().mockRejectedValue(new Error("auto-merge is disabled")),
    };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue({
        forge: {
          pullRequest: {
            number: 42,
            forgeSpecific: autoMergeGithubFacts(),
          },
        },
      }),
    };
    const session = createSessionForTest({ github, workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout.forge.set_auto_merge.request",
      cwd: "/tmp/request-worktree",
      enabled: true,
      mergeMethod: "merge",
      requestId: "request-pr-auto-merge-failure",
    });

    expect(messages).toContainEqual({
      type: "checkout.forge.set_auto_merge.response",
      payload: {
        cwd: "/tmp/request-worktree",
        enabled: true,
        success: false,
        error: {
          code: "UNKNOWN",
          message: "auto-merge is disabled",
        },
        requestId: "request-pr-auto-merge-failure",
      },
    });
  });

  test("rejects auto-merge enable when the requested method is disabled", async () => {
    const messages: unknown[] = [];
    const github = {
      invalidate: vi.fn(),
      enablePullRequestAutoMerge: vi.fn(async (input) => {
        assertPullRequestAutoMergeEnableReady(input);
        return { success: true };
      }),
    };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue({
        forge: {
          pullRequest: {
            number: 42,
            forgeSpecific: autoMergeGithubFacts({
              repository: {
                autoMergeAllowed: true,
                mergeCommitAllowed: true,
                squashMergeAllowed: false,
                rebaseMergeAllowed: true,
                viewerDefaultMergeMethod: "MERGE",
              },
            }),
          },
        },
      }),
    };
    const session = createSessionForTest({ github, workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout.forge.set_auto_merge.request",
      cwd: "/tmp/request-worktree",
      enabled: true,
      mergeMethod: "squash",
      requestId: "request-pr-auto-merge-method-disabled",
    });

    // The adapter owns the readiness precondition and rejects before any side
    // effect, so it is invoked but the mutation never completes (no invalidate).
    expect(github.enablePullRequestAutoMerge).toHaveBeenCalled();
    expect(github.invalidate).not.toHaveBeenCalled();
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/request-worktree", {
      force: true,
      includeForge: true,
      reason: "auto-merge-validation",
    });
    expect(messages).toContainEqual({
      type: "checkout.forge.set_auto_merge.response",
      payload: {
        cwd: "/tmp/request-worktree",
        enabled: true,
        success: false,
        error: {
          code: "UNKNOWN",
          message: "Auto-merge is not available because squash is disabled",
        },
        requestId: "request-pr-auto-merge-method-disabled",
      },
    });
  });

  test("rejects auto-merge disable when the viewer cannot disable it", async () => {
    const messages: unknown[] = [];
    const github = {
      invalidate: vi.fn(),
      disablePullRequestAutoMerge: vi.fn(async (input) => {
        assertPullRequestAutoMergeDisableReady(input);
        return { success: true };
      }),
    };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue({
        forge: {
          pullRequest: {
            number: 42,
            forgeSpecific: autoMergeGithubFacts({
              autoMergeRequest: {
                enabledAt: "2026-05-13T17:00:00Z",
                mergeMethod: "SQUASH",
                enabledBy: "someone-else",
              },
              viewerCanEnableAutoMerge: false,
              viewerCanDisableAutoMerge: false,
            }),
          },
        },
      }),
    };
    const session = createSessionForTest({ github, workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout.forge.set_auto_merge.request",
      cwd: "/tmp/request-worktree",
      enabled: false,
      requestId: "request-pr-auto-merge-disable-forbidden",
    });

    // The adapter owns the readiness precondition and rejects before any side
    // effect, so it is invoked but the mutation never completes (no invalidate).
    expect(github.disablePullRequestAutoMerge).toHaveBeenCalled();
    expect(github.invalidate).not.toHaveBeenCalled();
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/request-worktree", {
      force: true,
      includeForge: true,
      reason: "auto-merge-validation",
    });
    expect(messages).toContainEqual({
      type: "checkout.forge.set_auto_merge.response",
      payload: {
        cwd: "/tmp/request-worktree",
        enabled: false,
        success: false,
        error: {
          code: "UNKNOWN",
          message: "GitHub does not allow this viewer to disable auto-merge",
        },
        requestId: "request-pr-auto-merge-disable-forbidden",
      },
    });
  });

  test("rejects auto-merge disable requests that include a merge method", async () => {
    const messages: unknown[] = [];
    const github = {
      invalidate: vi.fn(),
      disablePullRequestAutoMerge: vi.fn(async (input) => {
        assertPullRequestAutoMergeDisableReady(input);
        return { success: true };
      }),
    };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue({
        forge: {
          pullRequest: {
            number: 42,
            forgeSpecific: autoMergeGithubFacts({
              autoMergeRequest: {
                enabledAt: "2026-05-13T17:00:00Z",
                mergeMethod: "SQUASH",
                enabledBy: "moboudra",
              },
              viewerCanEnableAutoMerge: false,
              viewerCanDisableAutoMerge: true,
            }),
          },
        },
      }),
    };
    const session = createSessionForTest({ github, workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout.forge.set_auto_merge.request",
      cwd: "/tmp/request-worktree",
      enabled: false,
      mergeMethod: "squash",
      requestId: "request-pr-auto-merge-disable-with-method",
    });

    expect(github.disablePullRequestAutoMerge).not.toHaveBeenCalled();
    expect(github.invalidate).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "checkout.forge.set_auto_merge.response",
      payload: {
        cwd: "/tmp/request-worktree",
        enabled: false,
        success: false,
        error: {
          code: "UNKNOWN",
          message: "mergeMethod is not allowed when disabling auto-merge",
        },
        requestId: "request-pr-auto-merge-disable-with-method",
      },
    });
  });
});

describe("session checkout pull and push handling", () => {
  test("forces workspace git and GitHub refresh after pulling", async () => {
    const messages: unknown[] = [];
    const github = { invalidate: vi.fn() };
    const workspaceGitService = { getSnapshot: vi.fn().mockResolvedValue({}) };
    const session = createSessionForTest({ github, workspaceGitService, messages });
    checkoutGitMocks.pullCurrentBranch.mockResolvedValue(undefined);

    await session.handleMessage({
      type: "checkout_pull_request",
      cwd: "/tmp/request-worktree",
      requestId: "request-pull",
    });

    expect(checkoutGitMocks.pullCurrentBranch).toHaveBeenCalledWith("/tmp/request-worktree");
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/request-worktree", {
      force: true,
      reason: "pull",
    });
    expect(github.invalidate).toHaveBeenCalledWith({ cwd: "/tmp/request-worktree" });
    expect(messages).toContainEqual({
      type: "checkout_pull_response",
      payload: {
        cwd: "/tmp/request-worktree",
        success: true,
        error: null,
        requestId: "request-pull",
      },
    });
  });

  test("forces workspace git and GitHub refresh after pushing", async () => {
    const messages: unknown[] = [];
    const github = { invalidate: vi.fn() };
    const workspaceGitService = { getSnapshot: vi.fn().mockResolvedValue({}) };
    const session = createSessionForTest({ github, workspaceGitService, messages });
    checkoutGitMocks.pushCurrentBranch.mockResolvedValue(undefined);

    await session.handleMessage({
      type: "checkout_push_request",
      cwd: "/tmp/request-worktree",
      requestId: "request-push",
    });

    expect(checkoutGitMocks.pushCurrentBranch).toHaveBeenCalledWith("/tmp/request-worktree");
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/request-worktree", {
      force: true,
      reason: "push",
    });
    expect(github.invalidate).toHaveBeenCalledWith({ cwd: "/tmp/request-worktree" });
    expect(messages).toContainEqual({
      type: "checkout_push_response",
      payload: {
        cwd: "/tmp/request-worktree",
        success: true,
        error: null,
        requestId: "request-push",
      },
    });
  });
});

describe("session checkout refresh handling", () => {
  test("forces a git, GitHub, and diff refresh on demand", async () => {
    const messages: unknown[] = [];
    const github = { invalidate: vi.fn() };
    const workspaceGitService = { getSnapshot: vi.fn().mockResolvedValue({}) };
    const checkoutDiffManager = { scheduleRefreshForCwd: vi.fn() };
    const session = createSessionForTest({
      github,
      workspaceGitService,
      checkoutDiffManager,
      messages,
    });

    await session.handleMessage({
      type: "checkout.refresh.request",
      cwd: "/tmp/request-worktree",
      requestId: "request-refresh",
    });

    expect(github.invalidate).toHaveBeenCalledWith({ cwd: "/tmp/request-worktree" });
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/request-worktree", {
      force: true,
      includeForge: true,
      reason: "manual-refresh",
    });
    expect(checkoutDiffManager.scheduleRefreshForCwd).toHaveBeenCalledWith("/tmp/request-worktree");
    expect(messages).toContainEqual({
      type: "checkout.refresh.response",
      payload: {
        cwd: "/tmp/request-worktree",
        success: true,
        error: null,
        requestId: "request-refresh",
      },
    });
  });

  test("reports an error when the snapshot refresh fails", async () => {
    const messages: unknown[] = [];
    const github = { invalidate: vi.fn() };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockRejectedValue(new Error("not a git repository")),
    };
    const checkoutDiffManager = { scheduleRefreshForCwd: vi.fn() };
    const session = createSessionForTest({
      github,
      workspaceGitService,
      checkoutDiffManager,
      messages,
    });

    await session.handleMessage({
      type: "checkout.refresh.request",
      cwd: "/tmp/request-worktree",
      requestId: "request-refresh-error",
    });

    expect(checkoutDiffManager.scheduleRefreshForCwd).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "checkout.refresh.response",
      payload: {
        cwd: "/tmp/request-worktree",
        success: false,
        error: { code: "UNKNOWN", message: "not a git repository" },
        requestId: "request-refresh-error",
      },
    });
  });
});

describe("session checkout status handling", () => {
  test("returns checkout status from the workspace git service snapshot", async () => {
    const messages: unknown[] = [];
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue(createWorkspaceGitSnapshot("/tmp/service-worktree")),
      peekSnapshot: vi.fn(),
    };
    const session = createSessionForTest({ workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout_status_request",
      cwd: "/tmp/service-worktree",
      requestId: "request-status",
    });

    expect(workspaceGitService.getSnapshot).toHaveBeenCalledTimes(1);
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/service-worktree");
    expect(checkoutGitMocks.getCheckoutStatus).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "checkout_status_response",
      payload: {
        cwd: "/tmp/service-worktree",
        isGit: true,
        repoRoot: "/tmp/service-worktree",
        mainRepoRoot: null,
        currentBranch: "feature/service",
        isDirty: true,
        baseRef: "main",
        aheadBehind: { ahead: 2, behind: 1 },
        aheadOfOrigin: 2,
        behindOfOrigin: 1,
        upstreamRef: null,
        hasRemote: true,
        remoteUrl: "https://github.com/getpaseo/paseo.git",
        isPaseoOwnedWorktree: false,
        error: null,
        requestId: "request-status",
      },
    });
  });

  test("returns fresh service data on the first checkout status read for a cwd", async () => {
    const messages: unknown[] = [];
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue(
        createWorkspaceGitSnapshot("/tmp/cold-worktree", {
          git: {
            currentBranch: "fresh-branch",
            isDirty: false,
            aheadBehind: { ahead: 4, behind: 0 },
            aheadOfOrigin: 4,
            behindOfOrigin: 0,
          },
        }),
      ),
      peekSnapshot: vi.fn(() => null),
    };
    const session = createSessionForTest({ workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout_status_request",
      cwd: "/tmp/cold-worktree",
      requestId: "request-cold-status",
    });

    expect(workspaceGitService.peekSnapshot).not.toHaveBeenCalled();
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledTimes(1);
    expect(messages).toContainEqual({
      type: "checkout_status_response",
      payload: expect.objectContaining({
        cwd: "/tmp/cold-worktree",
        isGit: true,
        currentBranch: "fresh-branch",
        isDirty: false,
        aheadBehind: { ahead: 4, behind: 0 },
        error: null,
        requestId: "request-cold-status",
      }),
    });
  });
});

describe("session workspace descriptors", () => {
  test("fetch_workspaces_request includes project placement for a GitHub-backed workspace", async () => {
    const messages: unknown[] = [];
    const workspace = {
      workspaceId: "ws-gh",
      projectId: "prj_app",
      cwd: "/repo/app",
      kind: "local_checkout" as const,
      displayName: "app",
      branch: "app",
      archivedAt: null,
    };
    const project = {
      projectId: "prj_app",
      projectKey: "remote:github.com/acme/app",
      rootPath: "/repo/app",
      kind: "git" as const,
      displayName: "acme/app",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      archivedAt: null,
    };
    const session = createSessionForTest({
      messages,
      workspaceRegistry: { get: vi.fn(), list: vi.fn().mockResolvedValue([workspace]) },
      projectRegistry: {
        list: vi.fn().mockResolvedValue([project]),
        get: vi.fn().mockResolvedValue(project),
      },
      workspaceGitService: {
        getSnapshot: vi.fn(),
        peekSnapshot: vi.fn(() =>
          createWorkspaceGitSnapshot("/repo/app", {
            git: {
              remoteUrl: "https://github.com/acme/app.git",
              currentBranch: "main",
              isPaseoOwnedWorktree: false,
              mainRepoRoot: null,
            },
          }),
        ),
        registerWorkspace: vi.fn(() => () => {}),
      },
    });

    await session.handleMessage({
      type: "fetch_workspaces_request",
      requestId: "fetch-workspaces-gh",
    });

    expect(messages).toContainEqual({
      type: "fetch_workspaces_response",
      payload: expect.objectContaining({
        requestId: "fetch-workspaces-gh",
        entries: [
          expect.objectContaining({
            id: "ws-gh",
            projectId: "prj_app",
            project: expect.objectContaining({
              projectKey: "prj_app",
              projectName: "acme/app",
              workspaceName: "app",
              checkout: expect.objectContaining({
                cwd: "/repo/app",
                isGit: true,
                currentBranch: "app",
                remoteUrl: null,
                worktreeRoot: "/repo/app",
                isPaseoOwnedWorktree: false,
                mainRepoRoot: null,
              }),
            }),
          }),
        ],
      }),
    });
  });

  test("fetch_workspaces_request includes repo-root fallback placement for a workspace without remote", async () => {
    const messages: unknown[] = [];
    const workspace = {
      workspaceId: "ws-local",
      projectId: "/repo/local",
      cwd: "/repo/local",
      kind: "local_checkout" as const,
      displayName: "local",
      branch: "local",
      archivedAt: null,
    };
    const project = {
      projectId: "/repo/local",
      rootPath: "/repo/local",
      kind: "git" as const,
      displayName: "local",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      archivedAt: null,
    };
    const session = createSessionForTest({
      messages,
      workspaceRegistry: { get: vi.fn(), list: vi.fn().mockResolvedValue([workspace]) },
      projectRegistry: { list: vi.fn().mockResolvedValue([project]), get: vi.fn() },
      workspaceGitService: {
        getSnapshot: vi.fn(),
        peekSnapshot: vi.fn(() =>
          createWorkspaceGitSnapshot("/repo/local", {
            git: {
              remoteUrl: null,
              currentBranch: "main",
              isPaseoOwnedWorktree: false,
              mainRepoRoot: null,
            },
          }),
        ),
        registerWorkspace: vi.fn(() => () => {}),
      },
    });

    await session.handleMessage({
      type: "fetch_workspaces_request",
      requestId: "fetch-workspaces-local",
    });

    expect(messages).toContainEqual({
      type: "fetch_workspaces_response",
      payload: expect.objectContaining({
        requestId: "fetch-workspaces-local",
        entries: [
          expect.objectContaining({
            id: "ws-local",
            project: expect.objectContaining({
              projectKey: "/repo/local",
              projectName: "local",
              workspaceName: "local",
              checkout: expect.objectContaining({
                cwd: "/repo/local",
                isGit: true,
                currentBranch: "local",
                remoteUrl: null,
                worktreeRoot: "/repo/local",
                isPaseoOwnedWorktree: false,
                mainRepoRoot: null,
              }),
            }),
          }),
        ],
      }),
    });
  });

  test("reads descriptor diff stat from the workspace git service snapshot", async () => {
    const workspaceGitService = {
      getSnapshot: vi.fn(),
      peekSnapshot: vi.fn(() =>
        createWorkspaceGitSnapshot("/tmp/workspace", {
          git: { diffStat: { additions: 7, deletions: 2 } },
        }),
      ),
    };
    const session = createSessionForTest({ workspaceGitService });
    checkoutGitMocks.getCachedCheckoutShortstat.mockReturnValue({
      additions: 99,
      deletions: 88,
    });

    const descriptor = await asSessionInternals(session).describeWorkspaceRecord(
      {
        workspaceId: "workspace-1",
        projectId: "project-1",
        cwd: "/tmp/workspace",
        kind: "checkout",
        displayName: "Workspace",
      },
      {
        projectId: "project-1",
        rootPath: "/tmp/workspace",
        displayName: "Project",
        kind: "git",
      },
    );

    expect(workspaceGitService.peekSnapshot).toHaveBeenCalledWith("/tmp/workspace");
    expect(workspaceGitService.getSnapshot).not.toHaveBeenCalled();
    expect(checkoutGitMocks.getCachedCheckoutShortstat).not.toHaveBeenCalled();
    expect(checkoutGitMocks.warmCheckoutShortstatInBackground).not.toHaveBeenCalled();
    expect(descriptor.diffStat).toEqual({ additions: 7, deletions: 2 });
  });

  test("does not cold-load git data while describing a workspace", async () => {
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue(createWorkspaceGitSnapshot("/tmp/workspace")),
      peekSnapshot: vi.fn(() => null),
    };
    const session = createSessionForTest({ workspaceGitService });

    const descriptor = await asSessionInternals(session).describeWorkspaceRecordWithGitData(
      {
        workspaceId: "workspace-1",
        projectId: "project-1",
        cwd: "/tmp/workspace",
        kind: "checkout",
        displayName: "Workspace",
      },
      {
        projectId: "project-1",
        rootPath: "/tmp/workspace",
        displayName: "Project",
        kind: "git",
      },
    );

    expect(workspaceGitService.peekSnapshot).toHaveBeenCalledWith("/tmp/workspace");
    expect(workspaceGitService.getSnapshot).not.toHaveBeenCalled();
    expect(descriptor.diffStat).toBeNull();
    expect(descriptor.gitRuntime).toBeUndefined();
  });
});

describe("session branch validation", () => {
  test("validates branches through the workspace git service", async () => {
    const messages: unknown[] = [];
    const workspaceGitService = {
      getSnapshot: vi.fn(),
      peekSnapshot: vi.fn(),
      validateBranchRef: vi
        .fn()
        .mockResolvedValue({ kind: "remote-only", name: "feature", remoteRef: "origin/feature" }),
    };
    const session = createSessionForTest({ workspaceGitService, messages });

    await session.handleMessage({
      type: "validate_branch_request",
      cwd: "/tmp/repo",
      branchName: "feature",
      requestId: "request-validate-service",
    });

    expect(workspaceGitService.validateBranchRef).toHaveBeenCalledTimes(1);
    expect(workspaceGitService.validateBranchRef).toHaveBeenCalledWith("/tmp/repo", "feature");
    expect(checkoutGitMocks.resolveBranchCheckout).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "validate_branch_response",
      payload: {
        exists: true,
        resolvedRef: "origin/feature",
        isRemote: true,
        error: null,
        requestId: "request-validate-service",
      },
    });
  });

  test("does not validate tags as branches", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "paseo-session-branch-validation-"));
    const repoDir = join(tempDir, "repo");

    try {
      execSync(`git init -b main ${repoDir}`);
      execSync("git config user.email 'test@test.com'", { cwd: repoDir });
      execSync("git config user.name 'Test'", { cwd: repoDir });
      writeFileSync(join(repoDir, "README.md"), "hello\n");
      execSync("git add README.md", { cwd: repoDir });
      execSync("git -c commit.gpgsign=false commit -m init", { cwd: repoDir });
      execSync("git tag v1", { cwd: repoDir });

      const messages: unknown[] = [];
      const workspaceGitService = {
        getSnapshot: vi.fn(),
        peekSnapshot: vi.fn(),
        validateBranchRef: vi.fn().mockResolvedValue({ kind: "not-found" }),
      };
      const session = createSessionForTest({ workspaceGitService, messages });

      await session.handleMessage({
        type: "validate_branch_request",
        cwd: repoDir,
        branchName: "v1",
        requestId: "request-validate-tag",
      });

      expect(messages).toContainEqual({
        type: "validate_branch_response",
        payload: {
          exists: false,
          resolvedRef: null,
          isRemote: false,
          error: null,
          requestId: "request-validate-tag",
        },
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("session checkout switch branch handling", () => {
  test("forces a workspace git snapshot refresh after switching branches", async () => {
    const messages: unknown[] = [];
    const github = { invalidate: vi.fn() };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue(
        createWorkspaceGitSnapshot("/tmp/repo", {
          git: {
            isDirty: false,
          },
        }),
      ),
      validateBranchRef: vi.fn().mockResolvedValue({ kind: "local", name: "release" }),
    };
    const session = createSessionForTest({ github, workspaceGitService, messages });
    checkoutGitMocks.checkoutResolvedBranch.mockResolvedValue({ source: "local" });

    await session.handleMessage({
      type: "checkout_switch_branch_request",
      cwd: "/tmp/repo",
      branch: "release",
      requestId: "request-switch",
    });

    expect(checkoutGitMocks.checkoutResolvedBranch).toHaveBeenCalledWith({
      cwd: "/tmp/repo",
      resolution: { kind: "local", name: "release" },
    });
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/repo", {
      force: true,
      reason: "switch-branch",
    });
    expect(github.invalidate).toHaveBeenCalledWith({ cwd: "/tmp/repo" });
    expect(messages).toContainEqual({
      type: "checkout_switch_branch_response",
      payload: {
        cwd: "/tmp/repo",
        success: true,
        branch: "release",
        source: "local",
        error: null,
        requestId: "request-switch",
      },
    });
  });
});

describe("session checkout rename branch handling", () => {
  test("rejects invalid branch slugs without renaming", async () => {
    const messages: unknown[] = [];
    const workspaceGitService = {
      getSnapshot: vi.fn(),
      peekSnapshot: vi.fn(),
    };
    const session = createSessionForTest({ workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout.rename_branch.request",
      cwd: "/tmp/repo",
      branch: "Feature Name",
      requestId: "request-rename-invalid",
    });

    expect(checkoutGitMocks.renameCurrentBranch).not.toHaveBeenCalled();
    expect(workspaceGitService.getSnapshot).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "checkout.rename_branch.response",
      payload: {
        cwd: "/tmp/repo",
        success: false,
        currentBranch: null,
        error: {
          code: "UNKNOWN",
          message:
            "Branch name must contain only lowercase letters, numbers, hyphens, and forward slashes",
        },
        requestId: "request-rename-invalid",
      },
    });
  });

  test("reports null current branch when branch rename fails", async () => {
    const messages: unknown[] = [];
    const workspaceGitService = {
      getSnapshot: vi.fn(),
      peekSnapshot: vi.fn(),
    };
    const session = createSessionForTest({ workspaceGitService, messages });
    checkoutGitMocks.renameCurrentBranch.mockRejectedValue(new Error("branch already exists"));

    await session.handleMessage({
      type: "checkout.rename_branch.request",
      cwd: "/tmp/repo",
      branch: "feature/new-name",
      requestId: "request-rename-failure",
    });

    expect(checkoutGitMocks.renameCurrentBranch).toHaveBeenCalledWith(
      "/tmp/repo",
      "feature/new-name",
    );
    expect(workspaceGitService.peekSnapshot).not.toHaveBeenCalled();
    expect(workspaceGitService.getSnapshot).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "checkout.rename_branch.response",
      payload: {
        cwd: "/tmp/repo",
        success: false,
        currentBranch: null,
        error: {
          code: "UNKNOWN",
          message: "branch already exists",
        },
        requestId: "request-rename-failure",
      },
    });
  });

  test("forces workspace git refresh after renaming the current branch", async () => {
    const messages: unknown[] = [];
    const github = { invalidate: vi.fn() };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue(
        createWorkspaceGitSnapshot("/tmp/repo", {
          git: {
            currentBranch: "feature/new-name",
            isDirty: false,
          },
        }),
      ),
      peekSnapshot: vi.fn(() =>
        createWorkspaceGitSnapshot("/tmp/repo", {
          git: { currentBranch: "feature/old-name" },
        }),
      ),
    };
    const session = createSessionForTest({ github, workspaceGitService, messages });
    checkoutGitMocks.renameCurrentBranch.mockResolvedValue({
      previousBranch: "feature/old-name",
      currentBranch: "feature/new-name",
    });

    await session.handleMessage({
      type: "checkout.rename_branch.request",
      cwd: "/tmp/repo",
      branch: "feature/new-name",
      requestId: "request-rename-success",
    });

    expect(checkoutGitMocks.renameCurrentBranch).toHaveBeenCalledWith(
      "/tmp/repo",
      "feature/new-name",
    );
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/repo", {
      force: true,
      reason: "rename-branch",
    });
    expect(github.invalidate).toHaveBeenCalledWith({ cwd: "/tmp/repo" });
    expect(messages).toContainEqual({
      type: "checkout.rename_branch.response",
      payload: {
        cwd: "/tmp/repo",
        success: true,
        currentBranch: "feature/new-name",
        error: null,
        requestId: "request-rename-success",
      },
    });
  });
});

describe("session terminal rename handling", () => {
  test("rejects an empty terminal title without calling the terminal manager", async () => {
    const messages: unknown[] = [];
    const terminalManager = createTerminalManagerStub();
    const session = createSessionForTest({ terminalManager, messages });

    await session.handleMessage({
      type: "terminal.rename.request",
      terminalId: "terminal-1",
      title: "   ",
      requestId: "request-empty-title",
    });

    expect(terminalManager.setTerminalTitle).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "terminal.rename.response",
      payload: {
        requestId: "request-empty-title",
        success: false,
        error: "Title is required",
      },
    });
  });

  test("reports when the terminal manager cannot find the terminal", async () => {
    const messages: unknown[] = [];
    const terminalManager = createTerminalManagerStub({
      setTerminalTitle: vi.fn(() => false),
    });
    const session = createSessionForTest({ terminalManager, messages });

    await session.handleMessage({
      type: "terminal.rename.request",
      terminalId: "missing-terminal",
      title: "Renamed terminal",
      requestId: "request-missing-terminal",
    });

    expect(terminalManager.setTerminalTitle).toHaveBeenCalledWith(
      "missing-terminal",
      "Renamed terminal",
    );
    expect(messages).toContainEqual({
      type: "terminal.rename.response",
      payload: {
        requestId: "request-missing-terminal",
        success: false,
        error: "Terminal not found",
      },
    });
  });

  test("trims and sets a valid terminal title", async () => {
    const messages: unknown[] = [];
    const terminalManager = createTerminalManagerStub({
      setTerminalTitle: vi.fn(() => true),
    });
    const session = createSessionForTest({ terminalManager, messages });

    await session.handleMessage({
      type: "terminal.rename.request",
      terminalId: "terminal-1",
      title: "  Renamed terminal  ",
      requestId: "request-title-success",
    });

    expect(terminalManager.setTerminalTitle).toHaveBeenCalledWith("terminal-1", "Renamed terminal");
    expect(messages).toContainEqual({
      type: "terminal.rename.response",
      payload: {
        requestId: "request-title-success",
        success: true,
        error: null,
      },
    });
  });
});

describe("session branch suggestions handling", () => {
  test("lists branch suggestions through the workspace git service", async () => {
    const messages: unknown[] = [];
    const branchDetails = [
      { name: "feature/service", committerDate: 10, hasLocal: true, hasRemote: false },
    ];
    const workspaceGitService = {
      getSnapshot: vi.fn(),
      suggestBranchesForCwd: vi.fn().mockResolvedValue(branchDetails),
      peekSnapshot: vi.fn(),
    };
    const session = createSessionForTest({ workspaceGitService, messages });

    await session.handleMessage({
      type: "branch_suggestions_request",
      cwd: "/tmp/repo",
      query: "service",
      limit: 5,
      requestId: "request-branches",
    });

    expect(workspaceGitService.suggestBranchesForCwd).toHaveBeenCalledTimes(1);
    expect(workspaceGitService.suggestBranchesForCwd).toHaveBeenCalledWith("/tmp/repo", {
      query: "service",
      limit: 5,
    });
    expect(checkoutGitMocks.listBranchSuggestions).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "branch_suggestions_response",
      payload: {
        branches: ["feature/service"],
        branchDetails,
        error: null,
        requestId: "request-branches",
      },
    });
  });
});

describe("session stash list handling", () => {
  test("lists stashes through the workspace git service", async () => {
    const messages: unknown[] = [];
    const entries = [
      {
        index: 0,
        message: "paseo-auto-stash: feature",
        branch: "feature",
        isPaseo: true,
      },
    ];
    const workspaceGitService = {
      getSnapshot: vi.fn(),
      listStashes: vi.fn().mockResolvedValue(entries),
      peekSnapshot: vi.fn(),
    };
    const session = createSessionForTest({ workspaceGitService, messages });

    await session.handleMessage({
      type: "stash_list_request",
      cwd: "/tmp/repo",
      paseoOnly: true,
      requestId: "request-stashes",
    });

    expect(workspaceGitService.listStashes).toHaveBeenCalledTimes(1);
    expect(workspaceGitService.listStashes).toHaveBeenCalledWith("/tmp/repo", {
      paseoOnly: true,
    });
    expect(messages).toContainEqual({
      type: "stash_list_response",
      payload: { cwd: "/tmp/repo", entries, error: null, requestId: "request-stashes" },
    });
  });
});

describe("session stash mutation handling", () => {
  test("forces a workspace git snapshot refresh after pushing a stash", async () => {
    const messages: unknown[] = [];
    const workspaceGitService = { getSnapshot: vi.fn().mockResolvedValue({}) };
    const session = createSessionForTest({ workspaceGitService, messages });
    gitCommandMocks.runGitCommand.mockResolvedValue({
      stdout: "",
      stderr: "",
      exitCode: 0,
      signal: null,
      truncated: false,
    });

    await session.handleMessage({
      type: "stash_save_request",
      cwd: "/tmp/repo",
      branch: "feature",
      requestId: "request-stash-push",
    });

    expect(gitCommandMocks.runGitCommand).toHaveBeenCalledWith(
      ["stash", "push", "--include-untracked", "-m", "paseo-auto-stash: feature"],
      { cwd: "/tmp/repo", timeout: 120_000 },
    );
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/repo", {
      force: true,
      reason: "stash-push",
    });
    expect(messages).toContainEqual({
      type: "stash_save_response",
      payload: {
        cwd: "/tmp/repo",
        success: true,
        error: null,
        requestId: "request-stash-push",
      },
    });
  });

  test("forces a workspace git snapshot refresh after popping a stash", async () => {
    const messages: unknown[] = [];
    const workspaceGitService = { getSnapshot: vi.fn().mockResolvedValue({}) };
    const session = createSessionForTest({ workspaceGitService, messages });
    gitCommandMocks.runGitCommand.mockResolvedValue({
      stdout: "",
      stderr: "",
      exitCode: 0,
      signal: null,
      truncated: false,
    });

    await session.handleMessage({
      type: "stash_pop_request",
      cwd: "/tmp/repo",
      stashIndex: 0,
      requestId: "request-stash-pop",
    });

    expect(gitCommandMocks.runGitCommand).toHaveBeenCalledWith(["stash", "pop", "stash@{0}"], {
      cwd: "/tmp/repo",
      timeout: 120_000,
    });
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/repo", {
      force: true,
      reason: "stash-pop",
    });
    expect(messages).toContainEqual({
      type: "stash_pop_response",
      payload: {
        cwd: "/tmp/repo",
        success: true,
        error: null,
        requestId: "request-stash-pop",
      },
    });
  });
});

describe("session paseo worktree creation handling", () => {
  test("forces workspace git refreshes for the source repo and created worktree", async () => {
    const workspaceGitService = { getSnapshot: vi.fn().mockResolvedValue({}) };
    const session = createSessionForTest({ workspaceGitService });
    paseoWorktreeServiceMocks.createPaseoWorktree.mockResolvedValue({
      repoRoot: "/tmp/repo",
      worktree: {
        branchName: "feature/new-worktree",
        worktreePath: "/tmp/paseo/worktrees/new-worktree",
      },
      workspace: {
        workspaceId: "workspace-new-worktree",
        projectId: "project-repo",
        cwd: "/tmp/paseo/worktrees/new-worktree",
        kind: "worktree",
        displayName: "feature/new-worktree",
      },
      created: true,
      projectCreated: false,
    });

    await asSessionInternals(session).createPaseoWorktree({
      cwd: "/tmp/repo",
      worktreeSlug: "new-worktree",
      runSetup: false,
    });

    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/repo", {
      force: true,
      reason: "create-worktree",
    });
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith(
      "/tmp/paseo/worktrees/new-worktree",
      {
        force: true,
        reason: "create-worktree",
      },
    );
  });
});

describe("session workspace script handling", () => {
  test("passes the project slug and cached branch into workspace script spawning", async () => {
    const messages: unknown[] = [];
    const snapshot = createWorkspaceGitSnapshot("/tmp/repo", {
      git: {
        currentBranch: "feature/service-scripts",
        remoteUrl: "https://github.com/getpaseo/paseo.git",
      },
    });
    const workspaceGitService = {
      peekSnapshot: vi.fn(() => snapshot),
      getProjectSlug: vi.fn().mockResolvedValue("paseo"),
    };
    const workspaceRegistry = {
      get: vi.fn().mockResolvedValue({
        workspaceId: "workspace-1",
        cwd: "/tmp/repo",
      }),
    };
    spawnMocks.spawnWorkspaceScript.mockResolvedValue({
      scriptName: "api",
      terminalId: "terminal-1",
    });
    const session = createSessionForTest({
      workspaceGitService,
      workspaceRegistry,
      terminalManager: {
        subscribeTerminalsChanged: vi.fn(() => () => {}),
        subscribeTerminalWorkspaceContributionChanged: vi.fn(() => () => {}),
      },
      serviceProxy: { listRoutesForWorkspace: vi.fn(() => []) },
      scriptRuntimeStore: { listForWorkspace: vi.fn(() => []) },
      getDaemonTcpPort: () => 6767,
      getDaemonTcpHost: () => "127.0.0.1",
      messages,
    });

    await asSessionInternals(session).handleStartWorkspaceScriptRequest({
      type: "start_workspace_script_request",
      workspaceId: "workspace-1",
      scriptName: "api",
      requestId: "request-script",
    });

    expect(spawnMocks.spawnWorkspaceScript).toHaveBeenCalledWith(
      expect.objectContaining({
        repoRoot: "/tmp/repo",
        workspaceId: "workspace-1",
        projectSlug: "paseo",
        branchName: "feature/service-scripts",
        scriptName: "api",
        daemonPort: 6767,
        daemonListenHost: "127.0.0.1",
      }),
    );
    expect(messages).toContainEqual({
      type: "start_workspace_script_response",
      payload: {
        requestId: "request-script",
        workspaceId: "workspace-1",
        scriptName: "api",
        terminalId: "terminal-1",
        error: null,
      },
    });
  });
});

describe("session pull request timeline handling", () => {
  test("routes GitHub search requests through ForgeService", async () => {
    const messages: unknown[] = [];
    const github = {
      invalidate: vi.fn(),
      searchIssuesAndPrs: vi.fn().mockResolvedValue({
        githubFeaturesEnabled: true,
        items: [
          {
            kind: "change_request",
            forge: "github",
            number: 42,
            title: "Ship search",
            url: "https://github.com/getpaseo/paseo/pull/42",
            state: "OPEN",
            body: null,
            labels: [],
            baseRefName: "main",
            headRefName: "feature",
            updatedAt: "2026-04-18T13:00:00Z",
          },
        ],
      }),
    };
    const gitlab = {
      searchIssuesAndPrs: vi.fn().mockResolvedValue({
        featuresEnabled: true,
        authState: "authenticated",
        items: [],
      }),
    };
    const workspaceGitService = {
      resolveForge: vi.fn().mockResolvedValue({ forge: "gitlab", service: gitlab }),
    };
    const session = createSessionForTest({ github, workspaceGitService, messages });

    await session.handleMessage({
      type: "github_search_request",
      cwd: "/tmp/repo",
      query: "search",
      limit: 5,
      kinds: ["github-pr"],
      requestId: "request-search",
    });

    expect(github.searchIssuesAndPrs).toHaveBeenCalledWith({
      cwd: "/tmp/repo",
      query: "search",
      limit: 5,
      kinds: ["github-pr"],
    });
    expect(gitlab.searchIssuesAndPrs).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "github_search_response",
      payload: {
        items: [
          {
            kind: "pr",
            forge: "github",
            number: 42,
            title: "Ship search",
            url: "https://github.com/getpaseo/paseo/pull/42",
            state: "OPEN",
            body: null,
            labels: [],
            baseRefName: "main",
            headRefName: "feature",
            updatedAt: "2026-04-18T13:00:00Z",
          },
        ],
        featuresEnabled: true,
        authState: "authenticated",
        githubFeaturesEnabled: true,
        error: null,
        requestId: "request-search",
      },
    });
  });

  test("reports no remote when forge search has no resolved forge", async () => {
    const messages: unknown[] = [];
    const github = {
      invalidate: vi.fn(),
      searchIssuesAndPrs: vi.fn(),
    };
    const workspaceGitService = {
      resolveForge: vi.fn().mockResolvedValue(null),
    };
    const session = createSessionForTest({ github, workspaceGitService, messages });

    await session.handleMessage({
      type: "forge.search.request",
      cwd: "/tmp/repo",
      query: "search",
      limit: 5,
      kinds: ["change_request"],
      requestId: "request-search",
    });

    expect(github.searchIssuesAndPrs).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "forge.search.response",
      payload: {
        items: [],
        authState: "no_remote",
        error: null,
        requestId: "request-search",
      },
    });
  });

  test("passes request identity to ForgeService and emits timeline items", async () => {
    const messages: unknown[] = [];
    const github = {
      invalidate: vi.fn(),
      isAuthenticated: vi.fn().mockResolvedValue(true),
      getPullRequestTimeline: vi.fn().mockResolvedValue({
        prNumber: 42,
        repoOwner: "getpaseo",
        repoName: "paseo",
        items: [
          {
            id: "review-1",
            kind: "review",
            author: "octocat",
            authorUrl: "https://github.com/octocat",
            avatarUrl: "https://avatars.githubusercontent.com/u/1?v=4",
            body: "Looks good",
            createdAt: 1710000000000,
            url: "https://github.com/getpaseo/paseo/pull/42#pullrequestreview-1",
            reviewState: "approved",
          },
        ],
        truncated: false,
        error: null,
      }),
    };
    const session = createSessionForTest({ github, messages });

    await session.handleMessage({
      type: "pull_request_timeline_request",
      cwd: "/tmp/repo",
      prNumber: 42,
      repoOwner: "getpaseo",
      repoName: "paseo",
      requestId: "request-1",
    });

    expect(github.getPullRequestTimeline).toHaveBeenCalledWith({
      cwd: "/tmp/repo",
      prNumber: 42,
      repoOwner: "getpaseo",
      repoName: "paseo",
    });
    expect(messages).toContainEqual({
      type: "pull_request_timeline_response",
      payload: {
        cwd: "/tmp/repo",
        prNumber: 42,
        items: [
          {
            id: "review-1",
            kind: "review",
            author: "octocat",
            authorUrl: "https://github.com/octocat",
            avatarUrl: "https://avatars.githubusercontent.com/u/1?v=4",
            body: "Looks good",
            createdAt: 1710000000000,
            url: "https://github.com/getpaseo/paseo/pull/42#pullrequestreview-1",
            reviewState: "approved",
          },
        ],
        truncated: false,
        error: null,
        requestId: "request-1",
        githubFeaturesEnabled: true,
      },
    });
  });

  test.each([
    { prNumber: 0, repoOwner: "getpaseo", repoName: "paseo" },
    { prNumber: -1, repoOwner: "getpaseo", repoName: "paseo" },
    { prNumber: 42, repoOwner: "get paseo", repoName: "paseo" },
    { prNumber: 42, repoOwner: "getpaseo/cli", repoName: "paseo" },
    { prNumber: 42, repoOwner: "get$paseo", repoName: "paseo" },
    { prNumber: 42, repoOwner: "getpaseo", repoName: "pa seo" },
    { prNumber: 42, repoOwner: "getpaseo", repoName: "paseo/app" },
    { prNumber: 42, repoOwner: "getpaseo", repoName: "paseo!" },
  ])("returns an unknown error when request identity is invalid: %j", async (identity) => {
    const messages: unknown[] = [];
    const github = {
      invalidate: vi.fn(),
      isAuthenticated: vi.fn().mockResolvedValue(true),
      getPullRequestTimeline: vi.fn(),
    };
    const session = createSessionForTest({ github, messages });

    await session.handleMessage({
      type: "pull_request_timeline_request",
      cwd: "/tmp/repo",
      ...identity,
      requestId: "request-invalid",
    });

    expect(github.isAuthenticated).not.toHaveBeenCalled();
    expect(github.getPullRequestTimeline).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "pull_request_timeline_response",
      payload: {
        cwd: "/tmp/repo",
        prNumber: identity.prNumber,
        items: [],
        truncated: false,
        error: {
          kind: "unknown",
          message: "Pull request timeline request has invalid PR identity",
        },
        requestId: "request-invalid",
        githubFeaturesEnabled: true,
      },
    });
  });

  test("disables GitHub features when native authentication is unavailable", async () => {
    const messages: unknown[] = [];
    const github = {
      invalidate: vi.fn(),
      isAuthenticated: vi.fn().mockResolvedValue(false),
      getPullRequestTimeline: vi.fn(),
    };
    const session = createSessionForTest({ github, messages });

    await session.handleMessage({
      type: "pull_request_timeline_request",
      cwd: "/tmp/repo",
      prNumber: 42,
      repoOwner: "getpaseo",
      repoName: "paseo",
      requestId: "request-3",
    });

    expect(github.getPullRequestTimeline).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "pull_request_timeline_response",
      payload: {
        cwd: "/tmp/repo",
        prNumber: 42,
        items: [],
        truncated: false,
        error: {
          kind: "unknown",
          message: "GitHub is unavailable or not authenticated",
        },
        requestId: "request-3",
        githubFeaturesEnabled: false,
      },
    });
  });

  test("emits GitHub check details responses", async () => {
    const messages: unknown[] = [];
    const checkDetailRequests: Array<{
      cwd: string;
      repoOwner: string;
      repoName: string;
      checkRunId: number;
      workflowRunId?: number;
    }> = [];
    const checkDetails: CheckDetails = {
      checkRunId: 12345,
      workflowRunId: 456,
      name: "server-tests",
      status: "completed",
      conclusion: "failure",
      url: "https://github.com/getpaseo/paseo/actions/runs/456/job/789",
      detailsUrl: "https://github.com/getpaseo/paseo/actions/runs/456/job/789",
      output: { title: "Tests failed", summary: "1 failure", text: "Assertion failed" },
      annotations: [],
      failedJobs: [],
      truncated: false,
    };
    const github: Partial<ForgeService> = {
      invalidate() {},
      async isAuthenticated() {
        return true;
      },
      async getCheckDetails(request) {
        checkDetailRequests.push({
          cwd: request.cwd,
          repoOwner: request.repoOwner,
          repoName: request.repoName,
          checkRunId: request.checkRunId,
          workflowRunId: request.workflowRunId,
        });
        return checkDetails;
      },
    };
    const session = createSessionForTest({ github, messages });

    await session.handleMessage({
      type: "checkout.forge.get_check_details.request",
      cwd: "/tmp/repo",
      repoOwner: "getpaseo",
      repoName: "paseo",
      checkRunId: 12345,
      workflowRunId: 456,
      requestId: "request-check-details",
    });

    expect(checkDetailRequests).toEqual([
      {
        cwd: "/tmp/repo",
        repoOwner: "getpaseo",
        repoName: "paseo",
        checkRunId: 12345,
        workflowRunId: 456,
      },
    ]);

    expect(messages).toContainEqual({
      type: "checkout.forge.get_check_details.response",
      payload: {
        cwd: "/tmp/repo",
        success: true,
        details: {
          checkRunId: 12345,
          workflowRunId: 456,
          name: "server-tests",
          status: "completed",
          conclusion: "failure",
          url: "https://github.com/getpaseo/paseo/actions/runs/456/job/789",
          detailsUrl: "https://github.com/getpaseo/paseo/actions/runs/456/job/789",
          output: { title: "Tests failed", summary: "1 failure", text: "Assertion failed" },
          annotations: [],
          failedJobs: [],
          truncated: false,
        },
        error: null,
        requestId: "request-check-details",
      },
    });
  });
});

describe("schedule dispatch routing", () => {
  // Each schedule/* type must reach its domain handler. The injected service stub
  // is unstubbed, so every handler's own try/catch emits its domain rpc_error code.
  // handleMessage receives already-parsed messages, so these fixtures only need to
  // satisfy the TS union here — zod parsing happens upstream at the transport.
  const routingCases: Array<{ msg: SessionInboundMessage; code: string }> = [
    {
      msg: {
        type: "schedule/create",
        requestId: "rt-sched-create",
        prompt: "p",
        cadence: { type: "every", everyMs: 1000 },
        target: { type: "agent", agentId: "00000000-0000-0000-0000-000000000000" },
      },
      code: "schedule_request_failed",
    },
    { msg: { type: "schedule/list", requestId: "rt-sched-list" }, code: "schedule_request_failed" },
    {
      msg: { type: "schedule/inspect", requestId: "rt-sched-inspect", scheduleId: "s1" },
      code: "schedule_request_failed",
    },
    {
      msg: { type: "schedule/logs", requestId: "rt-sched-logs", scheduleId: "s1" },
      code: "schedule_request_failed",
    },
    {
      msg: { type: "schedule/pause", requestId: "rt-sched-pause", scheduleId: "s1" },
      code: "schedule_request_failed",
    },
    {
      msg: { type: "schedule/resume", requestId: "rt-sched-resume", scheduleId: "s1" },
      code: "schedule_request_failed",
    },
    {
      msg: { type: "schedule/delete", requestId: "rt-sched-delete", scheduleId: "s1" },
      code: "schedule_request_failed",
    },
    {
      msg: { type: "schedule/run-once", requestId: "rt-sched-run-once", scheduleId: "s1" },
      code: "schedule_request_failed",
    },
    {
      msg: { type: "schedule/update", requestId: "rt-sched-update", scheduleId: "s1", name: "new" },
      code: "schedule_request_failed",
    },
  ];

  test.each(routingCases)("routes $msg.type to its domain handler", async ({ msg, code }) => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages });

    await session.handleMessage(msg);

    const routed = messages
      .filter(
        (m): m is Extract<SessionOutboundMessage, { type: "rpc_error" }> => m.type === "rpc_error",
      )
      .find((m) => m.payload.requestId === msg.requestId);
    expect(routed, `${msg.type} did not route to a handler (silent no-op)`).toBeDefined();
    expect(routed?.payload.code).toBe(code);
  });
});

test("replaces a capable session's complete viewed timeline set", async () => {
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({ messages });
  session.updateClientCapabilities({ selective_agent_timeline: true });

  await session.handleMessage({
    type: "agent.timeline.set_subscription.request",
    agentIds: ["agent-b", "agent-a", "agent-a"],
    requestId: "timeline-subscription-1",
  });

  expect(messages).toEqual([
    {
      type: "agent.timeline.set_subscription.response",
      payload: {
        agentIds: ["agent-a", "agent-b"],
        requestId: "timeline-subscription-1",
      },
    },
  ]);
});

test("acknowledges a timeline subscription only to its socket source", async () => {
  const messages: SessionOutboundMessage[] = [];
  const targetedMessages: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const session = createSessionForTest({ messages, targetedMessages });
  const capableSocket = {};
  session.updateClientCapabilities({ selective_agent_timeline: true }, capableSocket);

  await session.handleMessage(
    {
      type: "agent.timeline.set_subscription.request",
      agentIds: ["agent-a"],
      requestId: "timeline-subscription-targeted",
    },
    capableSocket,
  );

  expect(messages).toEqual([]);
  expect(targetedMessages).toEqual([
    {
      source: capableSocket,
      message: {
        type: "agent.timeline.set_subscription.response",
        payload: {
          agentIds: ["agent-a"],
          requestId: "timeline-subscription-targeted",
        },
      },
    },
  ]);
});

test("routes side questions only to interested capable sockets and keeps RPCs isolated", async () => {
  const messages: SessionOutboundMessage[] = [];
  const targetedMessages: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const listeners: Array<(event: AgentManagerEvent) => void> = [];
  const detailSocket = {};
  const unrelatedSocket = {};
  const legacySocket = {};
  const record = {
    id: "topic",
    leafId: null,
    question: "What changed?",
    answer: "",
    status: "running" as const,
    createdAt: 1,
    updatedAt: 1,
  };
  const ask = vi.fn(async () => {
    for (const listener of listeners) {
      listener({ type: "agent_btw", agentId: "agent-a", event: { type: "record", record } });
    }
    return record;
  });
  const cancel = vi.fn(async () => true);
  const history = vi.fn(async () => [record]);
  const session = createSessionForTest({
    messages,
    targetedMessages,
    agentManager: {
      waitForAgentClose: async () => {},
      getAgent: (id: string) =>
        id === "agent-a"
          ? { provider: "omp", session: { btw: { ask, cancel, history } } }
          : { provider: "codex" },
      subscribe: (listener: (event: AgentManagerEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
    },
  });
  session.updateClientCapabilities({ [CLIENT_CAPS.agentBtw]: true }, detailSocket);
  session.updateClientCapabilities({ [CLIENT_CAPS.agentBtw]: true }, unrelatedSocket);
  session.updateClientCapabilities({ [CLIENT_CAPS.selectiveAgentTimeline]: true }, legacySocket);
  for (const socket of [detailSocket, legacySocket]) {
    await session.handleMessage(
      { type: "agent.timeline.set_subscription.request", agentIds: ["agent-a"], requestId: "view" },
      socket,
    );
  }
  targetedMessages.length = 0;
  await session.handleMessage(
    {
      type: "agent_btw_request",
      agentId: "agent-a",
      requestId: "ask",
      action: {
        type: "ask",
        question: record.question,
        modelId: "openai/gpt-5-mini",
        thinkingOptionId: "low",
      },
    },
    detailSocket,
  );
  expect(ask).toHaveBeenCalledWith(record.question, undefined, {
    modelId: "openai/gpt-5-mini",
    thinkingOptionId: "low",
  });
  await session.handleMessage(
    {
      type: "agent_btw_request",
      agentId: "agent-a",
      requestId: "cancel",
      action: { type: "cancel", recordId: record.id },
    },
    detailSocket,
  );
  await session.handleMessage(
    {
      type: "agent_btw_request",
      agentId: "agent-a",
      requestId: "history",
      action: { type: "history" },
    },
    detailSocket,
  );
  await session.handleMessage(
    {
      type: "agent_btw_request",
      agentId: "agent-b",
      requestId: "unsupported",
      action: { type: "history" },
    },
    unrelatedSocket,
  );
  expect(messages).toEqual([]);
  expect(targetedMessages).toEqual([
    {
      source: detailSocket,
      message: {
        type: "agent_btw_event",
        payload: { agentId: "agent-a", event: { type: "record", record } },
      },
    },
    ...[
      ["ask", { type: "ask", record }],
      ["cancel", { type: "cancel", cancelled: true }],
      ["history", { type: "history", records: [record] }],
    ].map(([requestId, result]) => ({
      source: detailSocket,
      message: { type: "agent_btw_response", payload: { agentId: "agent-a", requestId, result } },
    })),
    {
      source: unrelatedSocket,
      message: {
        type: "agent_btw_response",
        payload: {
          agentId: "agent-b",
          requestId: "unsupported",
          result: { type: "error", message: "/btw is unavailable for this conversation" },
        },
      },
    },
  ]);
  session.clearAgentTimelineSubscription(detailSocket);
  for (const listener of listeners) {
    listener({ type: "agent_btw", agentId: "agent-a", event: { type: "notice", message: "done" } });
  }
  expect(targetedMessages).toHaveLength(5);
});

test("reads archived side question history through the native session without unarchiving", async () => {
  const messages: SessionOutboundMessage[] = [];
  const archivedAt = "2026-01-01T00:00:00.000Z";
  const archived = {
    id: "agent-archived",
    provider: "omp",
    persistence: { provider: "omp", sessionId: "omp-session" },
    cwd: "/tmp",
    archivedAt,
    createdAt: archivedAt,
    updatedAt: archivedAt,
  };
  const topic = {
    id: "earlier-topic",
    leafId: null,
    question: "What shipped?",
    answer: "A previous reply.",
    status: "complete" as const,
    createdAt: 1,
    updatedAt: 2,
  };
  const resumeAgentFromPersistence = vi.fn(async () => ({
    provider: "omp",
    session: { btw: { history: async () => [topic] } },
  }));
  const hydrateTimelineFromProvider = vi.fn(async () => {});
  const unarchiveSnapshot = vi.fn();
  const session = createSessionForTest({
    messages,
    agentStorage: { get: vi.fn(async () => archived) },
    agentManager: {
      waitForAgentClose: async () => {},
      getAgent: () => null,
      getRegisteredProviderIds: () => ["omp"],
      supportsOmpBtw: () => true,
      hasRetainedAntigravityTimeline: () => false,
      resumeAgentFromPersistence,
      hydrateTimelineFromProvider,
      unarchiveSnapshot,
    },
  });
  await session.handleMessage({
    type: "agent_btw_request",
    agentId: archived.id,
    requestId: "history",
    action: { type: "history" },
  });
  await session.handleMessage({
    type: "agent_btw_request",
    agentId: archived.id,
    requestId: "ask",
    action: { type: "ask", question: "Will this unarchive?" },
  });
  expect(unarchiveSnapshot).not.toHaveBeenCalled();
  expect(messages).toEqual([
    {
      type: "agent_btw_response",
      payload: {
        agentId: archived.id,
        requestId: "history",
        result: { type: "history", records: [topic] },
      },
    },
    {
      type: "agent_btw_response",
      payload: {
        agentId: archived.id,
        requestId: "ask",
        result: { type: "error", message: `Agent is archived: ${archived.id}` },
      },
    },
  ]);
});

test("scopes provider child streams per socket and stops delivery after unsubscribe", async () => {
  const messages: SessionOutboundMessage[] = [];
  const targetedMessages: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const listeners: Array<(event: AgentManagerEvent) => void> = [];
  const session = createSessionForTest({
    messages,
    targetedMessages,
    agentManager: {
      getAgent: () => null,
      subscribe: (listener: (event: AgentManagerEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
    },
  });
  const detailSocket = {};
  const listSocket = {};
  const unrelatedSocket = {};
  for (const source of [detailSocket, listSocket, unrelatedSocket]) {
    session.updateClientCapabilities({ [CLIENT_CAPS.providerSubagents]: true }, source);
  }
  await session.handleMessage(
    {
      type: "agent.provider_subagents.set_subscription.request",
      parentAgentIds: [],
      timelines: [{ parentAgentId: "parent", subagentId: "child" }],
      requestId: "child-detail",
    },
    detailSocket,
  );
  await session.handleMessage(
    {
      type: "agent.provider_subagents.set_subscription.request",
      parentAgentIds: ["parent"],
      timelines: [],
      requestId: "child-list",
    },
    listSocket,
  );
  const forward = (event: AgentManagerEvent) => {
    for (const listener of listeners) listener(event);
  };
  const descriptor = {
    id: "child",
    parentAgentId: "parent",
    provider: "omp" as const,
    title: "Research",
    description: null,
    model: null,
    status: "running" as const,
    createdAt: "2026-11-13T00:00:00Z",
    updatedAt: "2026-11-13T00:00:00Z",
    toolCallId: null,
    cwd: null,
    subtitle: null,
  };
  const delta = (subagentId: string, text: string): AgentManagerEvent => ({
    type: "provider_subagent",
    event: {
      type: "timeline",
      parentAgentId: "parent",
      subagentId,
      provider: "omp",
      row: { seq: 1, timestamp: descriptor.updatedAt, item: { type: "assistant_message", text } },
      epoch: "live",
    },
  });
  const visible = (source: object) =>
    targetedMessages
      .filter((entry) => entry.source === source)
      .flatMap(({ message }) => {
        if (message.type !== "agent.provider_subagents.update") return [];
        const payload = message.payload;
        if (payload.kind === "timeline") {
          return [
            payload.item.type === "assistant_message" ? payload.item.text : payload.item.type,
          ];
        }
        return [payload.kind === "upsert" ? payload.subagent.title : payload.kind];
      });
  forward({ type: "provider_subagent", event: { type: "upsert", subagent: descriptor } });
  forward(delta("child", "visible text"));
  forward(delta("unopened-child", "must not arrive"));
  forward({ type: "provider_subagents_reset", parentAgentId: "parent" });
  forward({ type: "provider_subagents_reset", parentAgentId: "other-parent" });
  expect(visible(detailSocket)).toEqual(["Research", "visible text", "invalidate"]);
  expect(visible(listSocket)).toEqual(["Research", "invalidate"]);
  expect(visible(unrelatedSocket)).toEqual([]);
  expect(messages).toEqual([]);

  await session.handleMessage(
    {
      type: "agent.provider_subagents.set_subscription.request",
      parentAgentIds: [],
      timelines: [],
      requestId: "close-detail",
    },
    detailSocket,
  );
  forward(delta("child", "closed detail must stay unchanged"));
  forward({
    type: "provider_subagent",
    event: { type: "upsert", subagent: { ...descriptor, title: "Finished" } },
  });
  expect(visible(detailSocket)).toEqual(["Research", "visible text", "invalidate"]);
  expect(visible(listSocket)).toEqual(["Research", "invalidate", "Finished"]);
  session.clearAgentTimelineSubscription(listSocket);
  forward({
    type: "provider_subagent",
    event: { type: "remove", parentAgentId: "parent", subagentId: "child" },
  });
  expect(visible(listSocket)).toEqual(["Research", "invalidate", "Finished"]);
});

test("unions viewed timelines across socket sources and removes detached sources", async () => {
  const messages: SessionOutboundMessage[] = [];
  const agentEventListeners: Array<(event: AgentManagerEvent) => void> = [];
  const session = createSessionForTest({
    messages,
    agentManager: {
      subscribe: vi.fn((listener: (event: AgentManagerEvent) => void) => {
        agentEventListeners.push(listener);
        return () => {};
      }),
    },
  });
  session.updateClientCapabilities({ selective_agent_timeline: true });
  const firstSocket = {};
  const secondSocket = {};
  session.updateClientCapabilities({ selective_agent_timeline: true }, firstSocket);
  session.updateClientCapabilities({ selective_agent_timeline: true }, secondSocket);

  await session.handleMessage(
    {
      type: "agent.timeline.set_subscription.request",
      agentIds: ["agent-a"],
      requestId: "timeline-subscription-a",
    },
    firstSocket,
  );
  await session.handleMessage(
    {
      type: "agent.timeline.set_subscription.request",
      agentIds: ["agent-b"],
      requestId: "timeline-subscription-b",
    },
    secondSocket,
  );
  messages.length = 0;

  if (agentEventListeners.length === 0) throw new Error("Agent event listener was not installed");
  const forward = (event: AgentManagerEvent) => {
    for (const listener of agentEventListeners) listener(event);
  };
  forward({
    type: "agent_stream",
    agentId: "agent-a",
    event: {
      type: "timeline",
      provider: "mock",
      item: { type: "assistant_message", messageId: "message-a", text: "A" },
    },
  });
  forward({
    type: "agent_stream",
    agentId: "agent-b",
    event: {
      type: "timeline",
      provider: "mock",
      item: { type: "assistant_message", messageId: "message-b", text: "B" },
    },
  });
  expect(messages.filter((message) => message.type === "agent_stream")).toHaveLength(2);

  const legacySocket = {};
  session.updateClientCapabilities(null, legacySocket);
  expect(session.supportsForSource(CLIENT_CAPS.selectiveAgentTimeline, legacySocket)).toBe(false);
  expect(session.supportsForSource(CLIENT_CAPS.selectiveAgentTimeline, firstSocket)).toBe(true);
  messages.length = 0;
  forward({
    type: "agent_stream",
    agentId: "agent-not-viewed",
    event: {
      type: "timeline",
      provider: "mock",
      item: { type: "assistant_message", messageId: "message-legacy", text: "legacy" },
    },
  });
  expect(messages.some((message) => message.type === "agent_stream")).toBe(true);

  session.clearAgentTimelineSubscription(legacySocket);

  session.clearAgentTimelineSubscription(firstSocket);
  messages.length = 0;
  forward({
    type: "agent_stream",
    agentId: "agent-a",
    event: {
      type: "timeline",
      provider: "mock",
      item: { type: "assistant_message", messageId: "message-a-2", text: "detached A" },
    },
  });
  forward({
    type: "agent_stream",
    agentId: "agent-b",
    event: {
      type: "timeline",
      provider: "mock",
      item: { type: "assistant_message", messageId: "message-b-2", text: "retained B" },
    },
  });
  expect(
    messages.flatMap((message) =>
      message.type === "agent_stream" ? [message.payload.agentId] : [],
    ),
  ).toEqual(["agent-b"]);
});

test("keeps selective delivery scoped per socket when a retained session also has a legacy socket", async () => {
  const messages: SessionOutboundMessage[] = [];
  const targetedMessages: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const agentEventListeners: Array<(event: AgentManagerEvent) => void> = [];
  const session = createSessionForTest({
    messages,
    targetedMessages,
    agentManager: {
      subscribe: vi.fn((listener: (event: AgentManagerEvent) => void) => {
        agentEventListeners.push(listener);
        return () => {};
      }),
    },
  });
  const legacySocket = {};
  const selectiveSocket = {};
  session.updateClientCapabilities(null, legacySocket);
  session.updateClientCapabilities({ selective_agent_timeline: true }, selectiveSocket);
  await session.handleMessage(
    {
      type: "agent.timeline.set_subscription.request",
      agentIds: ["viewed-agent"],
      requestId: "timeline-subscription-selective",
    },
    selectiveSocket,
  );
  targetedMessages.length = 0;

  const listener = agentEventListeners[0];
  if (!listener) throw new Error("Agent event listener was not installed");
  listener({
    type: "agent_stream",
    agentId: "not-viewed-agent",
    event: {
      type: "timeline",
      provider: "mock",
      item: { type: "assistant_message", messageId: "message-global", text: "global" },
    },
  });

  expect(messages).toEqual([]);
  expect(targetedMessages).toEqual([
    {
      source: legacySocket,
      message: expect.objectContaining({
        type: "agent_stream",
        payload: expect.objectContaining({ agentId: "not-viewed-agent" }),
      }),
    },
  ]);
});

test("sends project updates only to capable sockets in a retained session", async () => {
  const messages: SessionOutboundMessage[] = [];
  const targetedMessages: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const session = createSessionForTest({ messages, targetedMessages });
  const legacySocket = {};
  const capableSocket = {};
  session.updateClientCapabilities(null, legacySocket);
  session.updateClientCapabilities({ [CLIENT_CAPS.projectUpdates]: true }, capableSocket);

  await session.emitProjectUpdate({
    kind: "upsert",
    project: createPersistedProjectRecord({
      projectId: "project-capable-socket",
      rootPath: "/tmp/project-capable-socket",
      kind: "git",
      displayName: "project-capable-socket",
      createdAt: "2026-07-17T00:00:00.000Z",
      updatedAt: "2026-07-17T00:00:00.000Z",
    }),
  });

  expect(messages).toEqual([]);
  expect(targetedMessages).toEqual([
    {
      source: capableSocket,
      message: expect.objectContaining({
        type: "project.update",
        payload: expect.objectContaining({ kind: "upsert" }),
      }),
    },
  ]);
});

test("project.list returns every active project descriptor", async () => {
  const messages: SessionOutboundMessage[] = [];
  const active = createPersistedProjectRecord({
    projectId: "project-active",
    projectKey: "remote:github.com/acme/app",
    rootPath: "/tmp/project-active",
    kind: "git",
    displayName: "acme/app",
    createdAt: "2026-07-17T00:00:00.000Z",
    updatedAt: "2026-07-17T00:00:00.000Z",
  });
  const archived = createPersistedProjectRecord({
    projectId: "project-archived",
    rootPath: "/tmp/project-archived",
    kind: "non_git",
    displayName: "archived",
    createdAt: "2026-07-17T00:00:00.000Z",
    updatedAt: "2026-07-17T00:00:00.000Z",
    archivedAt: "2026-07-18T00:00:00.000Z",
  });
  const session = createSessionForTest({
    messages,
    projectRegistry: { list: vi.fn().mockResolvedValue([active, archived]) },
  });

  await session.handleMessage({ type: "project.list.request", requestId: "projects-1" });

  expect(messages).toEqual([
    {
      type: "project.list.response",
      payload: {
        requestId: "projects-1",
        projects: [
          {
            projectId: "project-active",
            projectKey: "remote:github.com/acme/app",
            projectDisplayName: "acme/app",
            projectCustomName: null,
            projectCustomIconRevision: null,
            projectIconRevision: "automatic:none:v1",
            projectRootPath: "/tmp/project-active",
            projectKind: "git",
          },
        ],
      },
    },
  ]);
});

describe("agent config setters", () => {
  function liveAgentManager(overrides: { [K in keyof SessionOptions["agentManager"]]?: unknown }): {
    [K in keyof SessionOptions["agentManager"]]?: unknown;
  } {
    return {
      waitForAgentClose: vi.fn().mockResolvedValue(undefined),
      getAgent: vi.fn(() => ({ id: "agent-1" })),
      ...overrides,
    };
  }

  test("set_agent_mode_request: success emits accepted response carrying the notice", async () => {
    const messages: SessionOutboundMessage[] = [];
    const notice = { type: "info", message: "Switched to plan mode" } as const;
    const session = createSessionForTest({
      messages,
      agentManager: liveAgentManager({ setAgentMode: vi.fn().mockResolvedValue(notice) }),
    });

    await session.handleMessage({
      type: "set_agent_mode_request",
      agentId: "agent-1",
      modeId: "plan",
      requestId: "req-mode-ok",
    });

    expect(messages).toEqual([
      {
        type: "set_agent_mode_response",
        payload: {
          requestId: "req-mode-ok",
          agentId: "agent-1",
          accepted: true,
          error: null,
          notice,
        },
      },
    ]);
  });

  test("set_agent_mode_request: failure emits the activity_log error frame before the rejected response", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentManager: liveAgentManager({
        setAgentMode: vi.fn().mockRejectedValue(new Error("mode boom")),
      }),
    });

    await session.handleMessage({
      type: "set_agent_mode_request",
      agentId: "agent-1",
      modeId: "plan",
      requestId: "req-mode-err",
    });

    expect(messages.map((m) => m.type)).toEqual(["activity_log", "set_agent_mode_response"]);
    expect(messages[0]).toEqual({
      type: "activity_log",
      payload: {
        id: expect.any(String),
        timestamp: expect.any(Date),
        type: "error",
        content: "Failed to set agent mode: mode boom",
      },
    });
    expect(messages[1]).toEqual({
      type: "set_agent_mode_response",
      payload: {
        requestId: "req-mode-err",
        agentId: "agent-1",
        accepted: false,
        error: "mode boom",
      },
    });
  });

  test("set_agent_model_request: success emits accepted response with no notice", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentManager: liveAgentManager({ setAgentModel: vi.fn().mockResolvedValue(undefined) }),
    });

    await session.handleMessage({
      type: "set_agent_model_request",
      agentId: "agent-1",
      modelId: "claude-opus-4-8",
      requestId: "req-model-ok",
    });

    expect(messages).toEqual([
      {
        type: "set_agent_model_response",
        payload: { requestId: "req-model-ok", agentId: "agent-1", accepted: true, error: null },
      },
    ]);
  });

  test("set_agent_model_request: failure emits the activity_log error frame before the rejected response", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentManager: liveAgentManager({
        setAgentModel: vi.fn().mockRejectedValue(new Error("model boom")),
      }),
    });

    await session.handleMessage({
      type: "set_agent_model_request",
      agentId: "agent-1",
      modelId: "claude-opus-4-8",
      requestId: "req-model-err",
    });

    expect(messages.map((m) => m.type)).toEqual(["activity_log", "set_agent_model_response"]);
    expect(messages[0]).toEqual({
      type: "activity_log",
      payload: {
        id: expect.any(String),
        timestamp: expect.any(Date),
        type: "error",
        content: "Failed to set agent model: model boom",
      },
    });
    expect(messages[1]).toEqual({
      type: "set_agent_model_response",
      payload: {
        requestId: "req-model-err",
        agentId: "agent-1",
        accepted: false,
        error: "model boom",
      },
    });
  });

  test("set_agent_feature_request: success emits accepted response with no notice", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentManager: liveAgentManager({ setAgentFeature: vi.fn().mockResolvedValue(undefined) }),
    });

    await session.handleMessage({
      type: "set_agent_feature_request",
      agentId: "agent-1",
      featureId: "web_search",
      value: true,
      requestId: "req-feature-ok",
    });

    expect(messages).toEqual([
      {
        type: "set_agent_feature_response",
        payload: { requestId: "req-feature-ok", agentId: "agent-1", accepted: true, error: null },
      },
    ]);
  });

  test("set_agent_feature_request: failure emits the activity_log error frame before the rejected response", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentManager: liveAgentManager({
        setAgentFeature: vi.fn().mockRejectedValue(new Error("feature boom")),
      }),
    });

    await session.handleMessage({
      type: "set_agent_feature_request",
      agentId: "agent-1",
      featureId: "web_search",
      value: true,
      requestId: "req-feature-err",
    });

    expect(messages.map((m) => m.type)).toEqual(["activity_log", "set_agent_feature_response"]);
    expect(messages[0]).toEqual({
      type: "activity_log",
      payload: {
        id: expect.any(String),
        timestamp: expect.any(Date),
        type: "error",
        content: "Failed to set agent feature: feature boom",
      },
    });
    expect(messages[1]).toEqual({
      type: "set_agent_feature_response",
      payload: {
        requestId: "req-feature-err",
        agentId: "agent-1",
        accepted: false,
        error: "feature boom",
      },
    });
  });

  test("set_agent_thinking_request: success emits accepted response carrying the notice", async () => {
    const messages: SessionOutboundMessage[] = [];
    const notice = { type: "warning", message: "Thinking budget reduced" } as const;
    const session = createSessionForTest({
      messages,
      agentManager: liveAgentManager({
        setAgentThinkingOption: vi.fn().mockResolvedValue(notice),
      }),
    });

    await session.handleMessage({
      type: "set_agent_thinking_request",
      agentId: "agent-1",
      thinkingOptionId: "high",
      requestId: "req-thinking-ok",
    });

    expect(messages).toEqual([
      {
        type: "set_agent_thinking_response",
        payload: {
          requestId: "req-thinking-ok",
          agentId: "agent-1",
          accepted: true,
          error: null,
          notice,
        },
      },
    ]);
  });

  test("set_agent_thinking_request: failure emits the activity_log error frame before the rejected response", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentManager: liveAgentManager({
        setAgentThinkingOption: vi.fn().mockRejectedValue(new Error("thinking boom")),
      }),
    });

    await session.handleMessage({
      type: "set_agent_thinking_request",
      agentId: "agent-1",
      thinkingOptionId: "high",
      requestId: "req-thinking-err",
    });

    expect(messages.map((m) => m.type)).toEqual(["activity_log", "set_agent_thinking_response"]);
    expect(messages[0]).toEqual({
      type: "activity_log",
      payload: {
        id: expect.any(String),
        timestamp: expect.any(Date),
        type: "error",
        content: "Failed to set agent thinking option: thinking boom",
      },
    });
    expect(messages[1]).toEqual({
      type: "set_agent_thinking_response",
      payload: {
        requestId: "req-thinking-err",
        agentId: "agent-1",
        accepted: false,
        error: "thinking boom",
      },
    });
  });
});

describe("Quick Ask model selection", () => {
  test("uses its configured model instead of the source conversation model", async () => {
    const messages: unknown[] = [];
    const createAgent = vi.fn(async () => ({ id: "quick-ask-agent" }));
    const runAgent = vi.fn(async () => ({ finalText: "Configured answer", timeline: [] }));
    const closeAgent = vi.fn(async () => {});
    const flush = vi.fn(async () => {});
    const deleteAgentState = vi.fn(async () => {});
    const remove = vi.fn(async () => {});
    const snapshots = createProviderSnapshotManagerStub();
    snapshots.listProviders.mockResolvedValue([
      {
        provider: "configured",
        status: "ready",
        enabled: true,
        models: [{ provider: "configured", id: "quick-model", label: "Quick model" }],
      },
    ]);
    const session = createSessionForTest({
      messages,
      providerSnapshotManager: snapshots.manager,
      daemonConfigStore: {
        get: vi.fn(() => ({
          metadataGeneration: { providers: [] },
          quickAsk: {
            providers: [{ provider: "configured", model: "quick-model" }],
          },
        })),
        onChange: vi.fn(() => () => {}),
      },
      agentManager: {
        createAgent,
        runAgent,
        closeAgent,
        flush,
        deleteAgentState,
      },
      agentStorage: { remove },
    });

    await session.handleMessage({
      type: "quick_ask_request",
      requestId: "quick-ask-model",
      config: {
        provider: "conversation",
        cwd: "/repo",
        modeId: "plan",
        model: "conversation-model",
        thinkingOptionId: "medium",
      },
      selectedText: "const answer = 42;",
      question: "What does this do?",
    });

    expect(createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "configured",
        cwd: "/repo",
        model: "quick-model",
        title: "Quick ask",
        internal: true,
      }),
      undefined,
      { persistSession: false, workspaceId: undefined },
    );
    expect(createAgent.mock.calls[0]?.[0]).not.toHaveProperty("modeId");
    expect(messages).toContainEqual({
      type: "quick_ask_response",
      payload: {
        requestId: "quick-ask-model",
        answer: "Configured answer",
        error: null,
      },
    });
    expect(closeAgent).toHaveBeenCalledWith("quick-ask-agent");
    expect(remove).toHaveBeenCalledWith("quick-ask-agent");
    expect(deleteAgentState).toHaveBeenCalledWith("quick-ask-agent");
  });
});

test("a failed persisted attention read responds immediately and can be retried", async () => {
  const root = mkdtempSync(join(tmpdir(), "session-attention-read-failure-"));
  const logger = pino({ level: "silent" });
  const storage = new AgentStorage(join(root, "agents"), logger);
  const manager = new AgentManager({ clients: {}, registry: storage, logger });
  const messages: SessionOutboundMessage[] = [];
  const providers = createProviderSnapshotManagerStub();
  providers.listRegisteredProviderIds.mockReturnValue(["codex"]);
  providers.hasProvider.mockImplementation((provider) => provider === "codex");
  const session = createSessionForTest({
    messages,
    providerSnapshotManager: providers.manager,
    agentManager: {
      getAgent: manager.getAgent.bind(manager),
      clearAgentAttention: manager.clearAgentAttention.bind(manager),
    },
    agentStorage: { get: storage.get.bind(storage), list: storage.list.bind(storage) },
  });
  const record = createStoredAgentRecord({
    id: "11111111-1111-4111-8111-111111111195",
    cwd: root,
    requiresAttention: true,
    attentionReason: "finished",
    attentionTimestamp: "2026-11-01T00:00:00.000Z",
  });
  try {
    await storage.upsert(record);
    const rename = vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("disk unavailable"));
    try {
      await session.handleMessage({
        type: "clear_agent_attention",
        agentId: record.id,
        requestId: "read-failed",
      });
    } finally {
      rename.mockRestore();
    }
    expect(messages).toContainEqual({
      type: "clear_agent_attention_response",
      payload: {
        requestId: "read-failed",
        agentId: record.id,
        agents: [],
        error: "disk unavailable",
      },
    });
    expect((await storage.get(record.id))?.requiresAttention).toBe(true);
    await session.handleMessage({
      type: "clear_agent_attention",
      agentId: record.id,
      requestId: "read-retried",
    });
    expect(messages).toContainEqual({
      type: "clear_agent_attention_response",
      payload: {
        requestId: "read-retried",
        agentId: record.id,
        agents: [expect.objectContaining({ id: record.id, requiresAttention: false })],
      },
    });
    expect(await new AgentStorage(join(root, "agents"), logger).get(record.id)).toMatchObject({
      requiresAttention: false,
    });
  } finally {
    await session.cleanup();
    await manager.flush();
    rmSync(root, { recursive: true, force: true });
  }
});
