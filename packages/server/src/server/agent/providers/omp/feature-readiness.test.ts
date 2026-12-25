import { access, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentManager } from "../../agent-manager.js";
import type { AgentSessionConfig, AgentStreamEvent } from "../../agent-sdk-types.js";
import { AgentStorage } from "../../agent-storage.js";
import { OmpAgentClient, type StoredOmpOAuthAccount } from "./agent.js";
import type { OmpStartSessionInput } from "./runtime.js";
import { FakeOmp } from "./test-utils/fake-omp.js";
import { createToolCatalog } from "./test-utils/omp-harness.js";

let directory: string;
let binary: string;
let clients: OmpAgentClient[];
const ultraModel = {
  provider: "openai-codex",
  id: "gpt-6.1-sol",
  api: "openai-codex-responses",
  serviceTiers: ["priority", "ultrafast"],
};

beforeEach(async () => {
  vi.stubEnv("OMP_PROFILE", "default");
  directory = await mkdtemp(join(tmpdir(), "omp-draft-metadata-"));
  binary = join(directory, "runtime.exe");
  await writeFile(binary, "runtime installation", { mode: 0o755 });
  clients = [];
});
afterEach(async () => {
  await Promise.all(clients.map((client) => client.shutdown()));
  await rm(directory, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function setup(runtime = new FakeOmp(), oauthAccounts?: readonly StoredOmpOAuthAccount[]) {
  const client = new OmpAgentClient({
    logger: pino({ level: "silent" }),
    runtime,
    oauthAccounts,
    runtimeSettings: {
      ompBackend: "cli",
      ompSdkPath: process.env.OMP_DESKTOP_TEST_SDK_ROOT,
      command: { mode: "replace", argv: [binary] },
      env: {
        PI_CODING_AGENT_DIR: join(directory, "profile"),
        PI_CONFIG_DIR: relative(homedir(), join(directory, "config")),
      },
    },
  });
  clients.push(client);
  const config: AgentSessionConfig = {
    provider: "omp",
    cwd: directory,
    model: "openai-codex/gpt-6.1-sol",
    featureValues: { fast_mode: "ultrafast" },
  };
  return { client, runtime, config };
}

function probeOverlay(runtime: FakeOmp, launchIndex = 0): string {
  const { argv } = runtime.recordedLaunches[launchIndex]!;
  return argv[argv.indexOf("--config") + 1]!;
}

async function expectRetiredProbes(runtime: FakeOmp, sessions = [runtime.latestSession()]) {
  for (const session of sessions) {
    expect(session.closed).toBe(true);
    expect(session.prompts).toEqual([]);
    expect(session.setModelRequests).toEqual([]);
    expect(session.setFastModeRequests).toEqual([]);
    expect(session.setFastModeTierRequests).toEqual([]);
  }
  for (const index of runtime.recordedLaunches.keys()) {
    await expect(access(probeOverlay(runtime, index))).rejects.toMatchObject({ code: "ENOENT" });
  }
}

describe("OMP draft features", () => {
  it("lists workflow in both scopes without starting a runtime or changing the speed preference", async () => {
    const { client, runtime, config } = setup();
    const features = client.listBaseFeatures(config);
    expect(features).toEqual([
      expect.objectContaining({
        id: "workflow_mode",
        type: "select",
        value: "standard",
        options: expect.arrayContaining([
          expect.objectContaining({ id: "standard" }),
          expect.objectContaining({ id: "chat" }),
          expect.objectContaining({ id: "goal" }),
        ]),
      }),
    ]);
    await expect(client.listFeatures(config)).resolves.toEqual(features);
    expect(runtime.recordedLaunches).toEqual([]);
    expect(config.featureValues?.fast_mode).toBe("ultrafast");
  });

  it("reads current stored OAuth accounts only for a selected Codex model", async () => {
    const { client, runtime, config } = setup();
    const profile = join(directory, "profile");
    await mkdir(profile);
    const require = createRequire(import.meta.url);
    const { DatabaseSync } = require("node:sqlite") as {
      DatabaseSync: new (file: string) => { exec(sql: string): void; close(): void };
    };
    const database = new DatabaseSync(join(profile, "agent.db"));
    try {
      database.exec(`
        CREATE TABLE auth_credentials (
          id INTEGER PRIMARY KEY, provider TEXT, credential_type TEXT,
          disabled_cause TEXT, identity_key TEXT
        );
        INSERT INTO auth_credentials VALUES
          (41, 'openai-codex', 'oauth', NULL, 'first@example.com'),
          (42, 'openai-codex', 'oauth', NULL, 'second@example.com'),
          (43, 'openai-codex', 'oauth', 'disabled', 'disabled@example.com'),
          (44, 'anthropic', 'oauth', NULL, 'other@example.com');
      `);
      for (const model of [undefined, "gpt-6.1-sol", "anthropic/claude-opus-5-5"]) {
        expect(client.listBaseFeatures({ ...config, model }).map((feature) => feature.id)).toEqual([
          "workflow_mode",
        ]);
      }
      const selected = { ...config, featureValues: { oauth_account_credential: "42" } };
      const features = client.listBaseFeatures(selected);
      expect(features.find((feature) => feature.id === "oauth_account_credential")).toMatchObject({
        value: "42",
        effectiveValue: null,
        options: [{ id: "automatic" }, { id: "41" }, { id: "42" }],
      });
      await expect(client.listFeatures(selected)).resolves.toEqual(features);
      database.exec("DELETE FROM auth_credentials WHERE id = 41");
      expect(client.listBaseFeatures(selected).map((feature) => feature.id)).toEqual([
        "workflow_mode",
      ]);
      expect(runtime.recordedLaunches).toEqual([]);
    } finally {
      database.close();
    }
  });
});

describe("OMP session startup speed", () => {
  it.each([false, true])(
    "warns and rereads native state when receipt of a tier update fails (applied=%s)",
    async (applied) => {
      class FailedTierRuntime extends FakeOmp {
        override async startSession(input: OmpStartSessionInput) {
          const session = await super.startSession(input);
          const setTier = session.setFastModeTier.bind(session);
          session.setFastModeTier = async (...args) => {
            if (applied) await setTier(...args);
            throw new Error("Lost native tier response");
          };
          return session;
        }
      }
      const { client, runtime, config } = setup(new FailedTierRuntime());
      runtime.setInitialModel(ultraModel);
      runtime.setUltrafastSupported(true);
      const session = await client.createSession(config);
      try {
        const events: AgentStreamEvent[] = [];
        session.subscribe((event) => events.push(event));
        expect(session.features?.find((feature) => feature.id === "fast_mode")).toMatchObject({
          type: "select",
          value: applied ? "ultrafast" : "off",
        });
        expect(events.flatMap((event) => (event.type === "timeline" ? [event.item] : []))).toEqual([
          {
            type: "extension_notification",
            level: "warning",
            message:
              "OMP Ultrafast could not be confirmed for this session. Your speed preference has been kept.",
          },
        ]);
        expect(config.featureValues?.fast_mode).toBe("ultrafast");
        expect(runtime.latestSession().setFastModeRequests).toEqual([]);
      } finally {
        await session.close();
      }
    },
  );

  it("checks native speed availability after pinning a configured OAuth account", async () => {
    class AccountTierRuntime extends FakeOmp {
      override async startSession(input: OmpStartSessionInput) {
        const session = await super.startSession(input);
        session.state.ultrafastSupported = false;
        const prompt = session.prompt.bind(session);
        session.prompt = async (...args) => {
          if (args[0] === "/session pin OAuth credential #42") {
            session.state.activeCredential = { provider: "openai-codex", credentialId: 42 };
            session.state.ultrafastSupported = true;
          }
          return prompt(...args);
        };
        return session;
      }
    }
    const { client, runtime, config } = setup(new AccountTierRuntime(), [
      { provider: "openai-codex", credentialId: 41 },
      { provider: "openai-codex", credentialId: 42 },
    ]);
    runtime.setInitialModel(ultraModel);
    runtime.setUltrafastSupported(true);
    const session = await client.createSession({
      ...config,
      featureValues: { ...config.featureValues, oauth_account_credential: "42" },
    });
    try {
      expect(runtime.latestSession().setFastModeTierRequests).toEqual(["ultrafast"]);
      expect(session.features?.find((feature) => feature.id === "fast_mode")).toMatchObject({
        type: "select",
        value: "ultrafast",
      });
    } finally {
      await session.close();
    }
  });

  it("persists the preference separately from the effective tier and applies it on a compatible model", async () => {
    const { client, runtime, config } = setup();
    const standardAndFast = { ...ultraModel, id: "older-codex", serviceTiers: ["priority"] };
    runtime.setInitialModel(standardAndFast);
    runtime.setUltrafastSupported(true);
    const logger = pino({ level: "silent" });
    const registry = new AgentStorage(join(config.cwd, "agents"), logger);
    const manager = new AgentManager({ clients: { omp: client }, registry, logger });
    const agent = await manager.createAgent(
      { ...config, model: `${standardAndFast.provider}/${standardAndFast.id}` },
      undefined,
      { workspaceId: undefined },
    );
    try {
      expect(agent.features?.find((feature) => feature.id === "fast_mode")).toMatchObject({
        type: "toggle",
        value: false,
      });
      await registry.flush();
      expect((await registry.get(agent.id))?.config?.featureValues?.fast_mode).toBe("ultrafast");
      runtime.latestSession().setModelResult = ultraModel;
      await manager.setAgentModel(agent.id, config.model!);
      expect(
        manager.getAgent(agent.id)?.features?.find((feature) => feature.id === "fast_mode"),
      ).toMatchObject({ type: "select", value: "ultrafast" });
      expect(runtime.latestSession().setFastModeTierRequests).toEqual(["ultrafast"]);
      expect(runtime.latestSession().setFastModeRequests).toEqual([]);
    } finally {
      await manager.closeAgent(agent.id);
      await registry.flush();
    }
  });
});

describe("OMP Team Worker startup speed", () => {
  function setupWorker(runtime = new FakeOmp()) {
    runtime.supportsDesktopTeamWorkflow = true;
    runtime.setInitialModel(ultraModel);
    runtime.setUltrafastSupported(true);
    const { client, config } = setup(runtime);
    config.modeId = "full";
    const launch = {
      desktopTeam: {
        available: true,
        worker: { readOnly: true },
        tools: createToolCatalog("team_list"),
      },
    };
    return { client, runtime, config, launch };
  }

  it.each([
    { failure: "lost write response", reported: undefined },
    {
      failure: "lost response writing an already Standard tier",
      reported: undefined,
      standard: true,
    },
    { failure: "inactive tier", reported: { fastModeActive: false } },
    { failure: "missing enabled state", reported: { fastModeEnabled: undefined } },
    { failure: "missing native tier", reported: { fastModeTier: undefined } },
    { failure: "priority instead of Ultra", reported: { fastModeTier: "priority" } },
    { failure: "changed model", reported: { model: { ...ultraModel, id: "fallback" } } },
  ])("rejects activation before the first prompt on $failure", async ({ reported, standard }) => {
    class FailedWorkerRuntime extends FakeOmp {
      override async startSession(input: OmpStartSessionInput) {
        const session = await super.startSession(input);
        const apply = session.setFastModeTier.bind(session);
        session.setFastModeTier = async (...args) => {
          const receipt = await apply(...args);
          if (!reported) throw new Error("Lost native tier response");
          Object.assign(session.state, reported);
          return receipt;
        };
        return session;
      }
    }
    const { client, runtime, config, launch } = setupWorker(new FailedWorkerRuntime());
    if (standard) {
      config.featureValues = { fast_mode: "off" };
      runtime.setInitialFastModeTier(null);
    }
    await expect(client.createSession(config, launch)).rejects.toThrow(/Worker|Lost native tier/);
    expect(runtime.latestSession().closed).toBe(true);
    expect(runtime.latestSession().prompts).toEqual([]);
  });

  it.each(["auto", "default", "priority", "ultrafast", "flex", "scale"])(
    "checks the native %s tier after disabling Fast on a priority-only Worker",
    async (tier) => {
      class NativeTierRuntime extends FakeOmp {
        override async startSession(input: OmpStartSessionInput) {
          const session = await super.startSession(input);
          const setFastMode = session.setFastMode.bind(session);
          session.setFastMode = async (enabled) => {
            const result = await setFastMode(enabled);
            // The native toggle can leave an inherited service tier intact.
            session.state.fastModeTier = tier;
            return { ...result, tier };
          };
          return session;
        }
      }
      const { client, runtime, config, launch } = setupWorker(new NativeTierRuntime());
      runtime.setInitialModel({ ...ultraModel, serviceTiers: ["priority"] });
      runtime.setUltrafastSupported(false);
      config.featureValues = { fast_mode: "off" };
      const opening = client.createSession(config, launch);
      if (tier === "auto" || tier === "default") {
        const session = await opening;
        try {
          expect(runtime.latestSession().state).toMatchObject({
            fastModeEnabled: false,
            fastModeActive: false,
            fastModeTier: tier,
          });
          runtime.latestSession().state.fastModeActive = true;
          await expect(session.verifyTeamWorkerSpeed!(config.model!, "off")).rejects.toThrow(
            /Worker speed/,
          );
        } finally {
          await session.close();
        }
      } else {
        await expect(opening).rejects.toThrow(/Worker speed/);
        expect(runtime.latestSession().prompts).toEqual([]);
      }
      expect(runtime.latestSession().setFastModeRequests).toEqual([false]);
    },
  );

  it("refuses Fast when a Worker model offers only Standard and Ultrafast", async () => {
    const { client, runtime, config, launch } = setupWorker();
    runtime.setInitialModel({ ...ultraModel, serviceTiers: ["ultrafast"] });
    config.featureValues = { fast_mode: "on" };
    await expect(client.createSession(config, launch)).rejects.toThrow(/unavailable/);
    expect(runtime.latestSession().setFastModeTierRequests).toEqual([]);
    expect(runtime.latestSession().setFastModeRequests).toEqual([]);
    expect(runtime.latestSession().prompts).toEqual([]);
  });

  it.each([
    { selection: "on", tier: "priority" },
    { selection: "off", tier: null },
  ] as const)(
    "restores $selection over a saved Ultra without changing history reads",
    async ({ selection, tier }) => {
      const { client, runtime, config, launch } = setupWorker();
      runtime.setInitialFastModeTier("ultrafast");
      config.featureValues = { fast_mode: selection };
      const nativeHandle = join(directory, "session.jsonl");
      const handle = { provider: "omp", sessionId: "omp-session-1", nativeHandle } as const;
      await writeFile(
        nativeHandle,
        JSON.stringify({ type: "session", id: handle.sessionId, cwd: directory }) + "\n",
      );
      const history = await client.resumeSession(handle, config, launch, { purpose: "history" });
      expect(runtime.latestSession().state.fastModeTier).toBe("ultrafast");
      expect(runtime.latestSession().setFastModeTierRequests).toEqual([]);
      await history.close();

      const session = await client.resumeSession(handle, config, launch);
      try {
        const worker = runtime.latestSession();
        expect(worker.state.fastModeTier).toBe(tier);
        await session.verifyTeamWorkerSpeed!(config.model!, selection);
        worker.state.fastModeTier = "ultrafast";
        await expect(session.verifyTeamWorkerSpeed!(config.model!, selection)).rejects.toThrow(
          /Worker speed/,
        );
        expect(worker.state.fastModeTier).toBe("ultrafast");
        expect(worker.prompts).toEqual([]);
      } finally {
        await session.close();
      }
    },
  );
});

describe("OMP draft commands", () => {
  it("lists commands for a fresh draft without creating a managed conversation", async () => {
    const { client, runtime, config } = setup();
    runtime.queueCommands([
      {
        name: "review",
        description: "Review project changes",
        source: "extension",
        input: { hint: "[files]" },
      },
      { name: "skill:project-guide", description: "Project guide", source: "skill" },
    ]);
    const manager = new AgentManager({
      clients: { omp: client },
      logger: pino({ level: "silent" }),
    });
    const commands = await manager.listDraftCommands(config);
    expect(commands).toEqual(
      expect.arrayContaining([
        {
          name: "compact",
          description: "Manually compact the session context",
          argumentHint: "[instructions]",
          kind: "command",
        },
        {
          name: "review",
          description: "Review project changes",
          argumentHint: "[files]",
          kind: "command",
        },
        {
          name: "skill:project-guide",
          description: "Project guide",
          argumentHint: "",
          kind: "skill",
        },
      ]),
    );
    expect(manager.listAgents({ includeInternal: true })).toEqual([]);
    expect(runtime.recordedLaunches).toHaveLength(1);
    expect(runtime.recordedLaunches[0]!.noSession).toBe(true);
    await expectRetiredProbes(runtime);
  });

  it("does not reuse another project's skill menu", async () => {
    const { client, runtime, config } = setup();
    const otherDirectory = join(directory, "other-project");
    await mkdir(otherDirectory);
    runtime.queueCommands([{ name: "skill:first-project", source: "skill" }]);
    runtime.queueCommands([{ name: "skill:other-project", source: "skill" }]);
    const first = await client.listCommands(config);
    const firstSession = runtime.latestSession();
    const second = await client.listCommands({ ...config, cwd: otherDirectory });
    expect(
      first.filter((command) => command.kind === "skill").map((command) => command.name),
    ).toEqual(["skill:first-project"]);
    expect(
      second.filter((command) => command.kind === "skill").map((command) => command.name),
    ).toEqual(["skill:other-project"]);
    await expectRetiredProbes(runtime, [firstSession, runtime.latestSession()]);
  });

  it("retires a failed command read and does not cache an incomplete menu", async () => {
    let failCommands = true;
    class FailingCommandsRuntime extends FakeOmp {
      override async startSession(input: OmpStartSessionInput) {
        const session = await super.startSession(input);
        const getCommands = session.getCommands.bind(session);
        session.getCommands = async () => {
          if (failCommands) throw new Error("native command read failed");
          return getCommands();
        };
        return session;
      }
    }
    const { client, runtime, config } = setup(new FailingCommandsRuntime());
    await expect(client.listCommands(config)).rejects.toThrow("native command read failed");
    await expectRetiredProbes(runtime);
    failCommands = false;
    runtime.queueCommands([{ name: "skill:recovered-project", source: "skill" }]);
    const commands = await client.listCommands(config);
    expect(commands).toContainEqual(expect.objectContaining({ name: "skill:recovered-project" }));
    await expectRetiredProbes(runtime);
  });

  it("lists commands independently of native model capability state", async () => {
    class UnavailableStateRuntime extends FakeOmp {
      override async startSession(input: OmpStartSessionInput) {
        const session = await super.startSession(input);
        session.getState = async () => {
          throw new Error("native capability state unavailable");
        };
        return session;
      }
    }
    const { client, runtime, config } = setup(new UnavailableStateRuntime());
    runtime.queueCommands([{ name: "skill:project-guide", source: "skill" }]);
    const commands = await client.listCommands(config);
    expect(commands).toContainEqual(expect.objectContaining({ name: "skill:project-guide" }));
    await expectRetiredProbes(runtime);
  });

  it.each([false, true])(
    "retains unconfirmed command process retirement (failed startup: %s)",
    async (startupFails) => {
      let closes = 0;
      class UnconfirmedRuntime extends FakeOmp {
        override async startSession(input: OmpStartSessionInput) {
          const session = await super.startSession(input);
          const close = session.close.bind(session);
          session.close = async () => {
            if (++closes <= 2) throw new Error("exit not confirmed");
            await close();
          };
          if (startupFails && this.recordedLaunches.length === 1) {
            input.onRetirementCreated?.(session);
            throw new Error("protocol negotiation failed");
          }
          return session;
        }
      }
      const { client, runtime, config } = setup(new UnconfirmedRuntime());
      await expect(client.listCommands(config)).rejects.toThrow();
      const firstSession = runtime.latestSession();
      await access(probeOverlay(runtime));
      await expect(client.listCommands(config)).rejects.toThrow();
      expect(runtime.recordedLaunches).toHaveLength(1);
      await expect(client.listCommands(config)).resolves.toEqual(expect.any(Array));
      expect(runtime.recordedLaunches).toHaveLength(2);
      await expectRetiredProbes(runtime, [firstSession, runtime.latestSession()]);
    },
  );

  it("closes an independent OAuth runtime even when command probe retirement still fails", async () => {
    let failRetirement = true;
    class FailedRetirementRuntime extends FakeOmp {
      override async startSession(input: OmpStartSessionInput) {
        const session = await super.startSession(input);
        const close = session.close.bind(session);
        if (input.noSession && input.protocolMode === "rpc") {
          session.close = async () => {
            if (failRetirement) throw new Error("unconfirmed command probe exit");
            await close();
          };
        }
        return session;
      }
    }
    const { client, runtime, config } = setup(new FailedRetirementRuntime());
    runtime.queueLoginFlow({ url: "https://example.test/oauth" });
    await client.startOmpProviderLogin("openai-codex");
    const loginSession = runtime.latestSession();
    try {
      await expect(client.listCommands(config)).rejects.toThrow();
      await expect(client.shutdown()).rejects.toBeInstanceOf(AggregateError);
      expect(loginSession.closed).toBe(true);
    } finally {
      failRetirement = false;
    }
  });

  it("aborts a stalled command startup at its deadline and allows a retry", async () => {
    const starting = Promise.withResolvers<void>();
    let stall = true;
    class StalledRuntime extends FakeOmp {
      override async startSession(input: OmpStartSessionInput) {
        const session = await super.startSession(input);
        if (!stall) return session;
        stall = false;
        input.onRetirementCreated?.(session);
        const signal = input.signal!;
        signal.throwIfAborted();
        const blocked = Promise.withResolvers<never>();
        signal.addEventListener("abort", () => blocked.reject(signal.reason), { once: true });
        starting.resolve();
        await blocked.promise;
        return session;
      }
    }
    vi.useFakeTimers();
    const { client, runtime, config } = setup(new StalledRuntime());
    try {
      const detected = client.listCommands(config).catch((error: unknown) => error);
      await starting.promise;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await detected).toMatchObject({ message: "OMP capability detection timed out" });
      await expectRetiredProbes(runtime);
      await expect(client.listCommands(config)).resolves.toEqual(expect.any(Array));
      expect(runtime.recordedLaunches).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not block feature reads and waits for command retirement on shutdown", async () => {
    const reading = Promise.withResolvers<void>();
    const blocked = Promise.withResolvers<never>();
    const retiring = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    class HeldRuntime extends FakeOmp {
      override async startSession(input: OmpStartSessionInput) {
        const session = await super.startSession(input);
        session.getCommands = async () => {
          reading.resolve();
          return blocked.promise;
        };
        const close = session.close.bind(session);
        session.close = async () => {
          retiring.resolve();
          blocked.reject(new Error("probe closed"));
          await released.promise;
          await close();
        };
        return session;
      }
    }
    const { client, runtime, config } = setup(new HeldRuntime());
    const detected = client.listCommands(config).catch((error: unknown) => error);
    await reading.promise;
    try {
      await expect(client.listFeatures(config)).resolves.toMatchObject([{ id: "workflow_mode" }]);
      expect(runtime.recordedLaunches).toHaveLength(1);
      let shutdownFinished = false;
      const shutdown = client.shutdown().finally(() => {
        shutdownFinished = true;
      });
      await retiring.promise;
      expect(shutdownFinished).toBe(false);
      expect(runtime.latestSession().closed).toBe(false);
      await access(probeOverlay(runtime));
      released.resolve();
      await shutdown;
      expect(await detected).toMatchObject({ message: "probe closed" });
      await expectRetiredProbes(runtime);
      await expect(client.listCommands(config)).rejects.toThrow("shutting down");
    } finally {
      released.resolve();
    }
  });
});
