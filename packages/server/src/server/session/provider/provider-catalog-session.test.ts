import { describe, expect, it, vi } from "vitest";
import pino from "pino";
import {
  ProviderCatalogSession,
  type ProviderCatalogSessionHost,
} from "./provider-catalog-session.js";
import { createStub } from "../../test-utils/class-mocks.js";
import { findByType } from "../../test-utils/session-stubs.js";
import type { SessionOutboundMessage } from "../../messages.js";
import {
  GLOBAL_PROVIDER_SNAPSHOT_KEY,
  ProviderSnapshotManager,
} from "../../agent/provider-snapshot-manager.js";
import {
  OmpProviderLoginInputRequiredError,
  type AgentClient,
  type AgentFeature,
  type ProviderSnapshotEntry,
} from "../../agent/agent-sdk-types.js";
import type { ProviderUsageService } from "../../../services/quota-fetcher/service.js";
import { expandProviderSnapshot } from "@omp-desktop/protocol/provider-snapshot-codec";

type SnapshotChangeHandler = (entries: ProviderSnapshotEntry[], cwd: string) => void;

interface MakeOptions {
  visibleProviders?: Set<string>;
  supportsCustomModeIcons?: boolean;
  supportsCompactProviderSnapshots?: boolean;
  snapshot?: { [K in keyof ProviderSnapshotManager]?: unknown };
  usage?: { [K in keyof ProviderUsageService]?: unknown };
  host?: Partial<ProviderCatalogSessionHost>;
}

// A codex entry whose two modes exercise both downgrade branches (unknown icon →
// "ShieldCheck", known icon → preserved) plus a claude entry the visibility gate drops.
function makeEntries(): ProviderSnapshotEntry[] {
  return [
    {
      provider: "codex",
      status: "ready",
      enabled: true,
      modes: [
        { id: "default", label: "Default", icon: "Sparkles" },
        { id: "safe", label: "Safe", icon: "ShieldCheck" },
      ],
    },
    { provider: "claude", status: "ready", enabled: true, modes: [] },
  ];
}

function makeSubsystem(options: MakeOptions = {}) {
  const emitted: SessionOutboundMessage[] = [];
  const visible = options.visibleProviders ?? new Set(["codex"]);
  let changeHandler: SnapshotChangeHandler | null = null;
  const host: ProviderCatalogSessionHost = {
    emit: (msg) => emitted.push(msg),
    isProviderVisibleToClient: (provider) => visible.has(provider),
    supportsCustomModeIcons: () => options.supportsCustomModeIcons ?? false,
    supportsCompactProviderSnapshots: () => options.supportsCompactProviderSnapshots ?? false,
    listProviderAvailability: async () => [],
    listDraftFeatures: async () => [],
    listActiveOmpAgentIds: () => [],
    stopOmpAgents: async () => {},
    ...options.host,
  };
  const providerSnapshotManager = createStub<ProviderSnapshotManager>({
    on: (_event: string, handler: SnapshotChangeHandler) => {
      changeHandler = handler;
    },
    off: () => {},
    onOmpProviderLoginCompleted: () => () => {},
    ...options.snapshot,
  });
  const subsystem = new ProviderCatalogSession({
    host,
    providerSnapshotManager,
    providerUsageService: createStub<ProviderUsageService>(options.usage ?? {}),
    logger: pino({ level: "silent" }),
  });
  function pushSnapshotChange(
    entries: ProviderSnapshotEntry[],
    cwd = GLOBAL_PROVIDER_SNAPSHOT_KEY,
  ): void {
    if (!changeHandler) throw new Error("start() must run before a snapshot change");
    changeHandler(entries, cwd);
  }
  return { subsystem, emitted, pushSnapshotChange };
}

describe("ProviderCatalogSession", () => {
  it("PUSH gates invisible providers and downgrades unknown mode icons for legacy clients", () => {
    const { subsystem, emitted, pushSnapshotChange } = makeSubsystem({
      visibleProviders: new Set(["codex"]),
      supportsCustomModeIcons: false,
    });

    subsystem.start();
    pushSnapshotChange(makeEntries());

    const push = findByType(emitted, "providers_snapshot_update");
    expect(push?.payload.entries.map((entry) => entry.provider)).toEqual(["codex"]);
    expect(push?.payload.entries[0]?.modes).toEqual([
      { id: "default", label: "Default", icon: "ShieldCheck" },
      { id: "safe", label: "Safe", icon: "ShieldCheck" },
    ]);
  });

  it("PUSH and PULL produce identical visible, downgraded entries for one client", async () => {
    const { subsystem, emitted, pushSnapshotChange } = makeSubsystem({
      visibleProviders: new Set(["codex"]),
      supportsCustomModeIcons: false,
      snapshot: { getSnapshot: () => makeEntries() },
    });

    subsystem.start();
    pushSnapshotChange(makeEntries());
    await subsystem.handleGetProvidersSnapshotRequest({
      type: "get_providers_snapshot_request",
      requestId: "g1",
    });

    const push = findByType(emitted, "providers_snapshot_update");
    const pull = findByType(emitted, "get_providers_snapshot_response");
    expect(pull?.payload.entries).toEqual(push?.payload.entries);
  });

  it("shares configured models across new projects and refreshes the global catalog", async () => {
    let revision = 1;
    const manager = new ProviderSnapshotManager({
      logger: pino({ level: "silent" }),
      providerOverrides: { codex: { enabled: false }, pi: { enabled: false } },
      extraClients: {
        omp: createStub<AgentClient>({
          provider: "omp",
          onCatalogUpdated: undefined,
          isAvailable: async () => true,
          fetchCatalog: async (options: { scope: string }) => ({
            models:
              options.scope === "global"
                ? [{ provider: "omp", id: `shared:${revision}`, label: "Shared" }]
                : [],
            modes: [],
          }),
        }),
      },
    });
    const emitted: SessionOutboundMessage[] = [];
    const subsystem = new ProviderCatalogSession({
      host: createStub<ProviderCatalogSessionHost>({
        emit: (message: SessionOutboundMessage) => emitted.push(message),
        isProviderVisibleToClient: () => true,
        supportsCustomModeIcons: () => true,
        supportsCompactProviderSnapshots: () => false,
      }),
      providerSnapshotManager: manager,
      providerUsageService: createStub<ProviderUsageService>({}),
      logger: pino({ level: "silent" }),
    });
    try {
      subsystem.start();
      await manager.warmUpSnapshot({ providers: ["omp"] });
      for (const cwd of ["/tmp/project-a", "/tmp/project-b"]) {
        emitted.length = 0;
        await subsystem.handleGetProvidersSnapshotRequest({
          type: "get_providers_snapshot_request",
          cwd,
          requestId: cwd,
        });
        const response = findByType(emitted, "get_providers_snapshot_response");
        expect(response?.payload.entries.find((entry) => entry.provider === "omp")).toMatchObject({
          status: "ready",
          models: [{ id: "shared:1" }],
        });
      }
      revision = 2;
      await subsystem.handleRefreshProvidersSnapshotRequest({
        type: "refresh_providers_snapshot_request",
        cwd: "/tmp/project-b",
        providers: ["omp"],
        requestId: "refresh",
      });
      expect(await manager.resolveDefaultModel({ provider: "omp" })).toBe("shared:2");
      const update = emitted.findLast((message) => message.type === "providers_snapshot_update");
      expect(update?.payload.entries.find((entry) => entry.provider === "omp")).toMatchObject({
        status: "ready",
        models: [{ id: "shared:2" }],
      });
    } finally {
      subsystem.dispose();
      manager.destroy();
    }
  });

  it("pushes the compact encoding to capable clients", () => {
    const { subsystem, emitted, pushSnapshotChange } = makeSubsystem({
      supportsCustomModeIcons: true,
      supportsCompactProviderSnapshots: true,
    });

    subsystem.start();
    pushSnapshotChange(makeEntries());

    const push = findByType(emitted, "providers_snapshot_update");
    expect(push?.payload.entries).toEqual([]);
    expect(push?.payload.snapshotHash).toEqual(expect.any(String));
    expect(expandProviderSnapshot(push!.payload.compactSnapshot!)).toEqual([makeEntries()[0]]);
  });

  it("preserves custom mode icons when the client supports them", async () => {
    const { subsystem, emitted } = makeSubsystem({
      supportsCustomModeIcons: true,
      snapshot: { getSnapshot: () => makeEntries() },
    });

    await subsystem.handleGetProvidersSnapshotRequest({
      type: "get_providers_snapshot_request",
      requestId: "g2",
    });

    const pull = findByType(emitted, "get_providers_snapshot_response");
    expect(pull?.payload.entries[0]?.modes?.[0]?.icon).toBe("Sparkles");
  });

  it("sends capable clients a compact snapshot and returns not-modified for its hash", async () => {
    const thinkingOptions = [
      { id: "low", label: "Low" },
      { id: "high", label: "High", isDefault: true },
    ];
    const entries: ProviderSnapshotEntry[] = [
      {
        provider: "codex",
        status: "ready",
        enabled: true,
        models: ["one", "two"].map((id) => ({
          provider: "codex",
          id,
          label: id,
          thinkingOptions,
          defaultThinkingOptionId: "high",
        })),
      },
    ];
    const { subsystem, emitted } = makeSubsystem({
      supportsCompactProviderSnapshots: true,
      snapshot: { getSnapshot: () => entries },
    });

    await subsystem.handleGetProvidersSnapshotRequest({
      type: "get_providers_snapshot_request",
      requestId: "compact-1",
    });

    const first = findByType(emitted, "get_providers_snapshot_response");
    expect(first?.payload.entries).toEqual([]);
    expect(first?.payload.snapshotHash).toEqual(expect.any(String));
    expect(first?.payload.compactSnapshot?.thinkingSets).toHaveLength(1);
    expect(expandProviderSnapshot(first!.payload.compactSnapshot!)).toEqual(entries);

    await subsystem.handleGetProvidersSnapshotRequest({
      type: "get_providers_snapshot_request",
      requestId: "compact-2",
      ifNoneMatch: first?.payload.snapshotHash,
    });

    const responses = emitted.filter(
      (message) => message.type === "get_providers_snapshot_response",
    );
    const second = responses[1];
    expect(second?.payload).toMatchObject({
      entries: [],
      snapshotHash: first?.payload.snapshotHash,
      notModified: true,
      requestId: "compact-2",
    });
    expect(second?.payload.compactSnapshot).toBeUndefined();
  });

  it("reports a disabled provider on list_provider_models without warming the snapshot", async () => {
    // warmUpSnapshot is intentionally unstubbed: disabled providers must not warm.
    const { subsystem, emitted } = makeSubsystem({
      snapshot: { getSnapshot: () => [{ provider: "codex", status: "loading", enabled: false }] },
    });

    await subsystem.handleListProviderModelsRequest({
      type: "list_provider_models_request",
      provider: "codex",
      requestId: "m1",
    });

    const res = findByType(emitted, "list_provider_models_response");
    expect(res?.payload.error).toBe("Provider codex is disabled");
  });

  it("hides compatibility-only entries from list_provider_models", async () => {
    const { subsystem, emitted } = makeSubsystem({
      snapshot: {
        getSnapshot: () => [
          {
            provider: "codex",
            status: "ready",
            enabled: true,
            models: [
              { provider: "codex", id: "gpt-5.4", label: "GPT 5.4" },
              {
                provider: "codex",
                id: "gpt-5.4-legacy",
                label: "GPT 5.4 legacy",
                isSelectable: false,
              },
            ],
          },
        ],
      },
    });

    await subsystem.handleListProviderModelsRequest({
      type: "list_provider_models_request",
      provider: "codex",
      requestId: "m-selectable",
    });

    const response = findByType(emitted, "list_provider_models_response");
    expect(response?.payload.models?.map((model) => model.id)).toEqual(["gpt-5.4"]);
  });

  it("acknowledges provider login cancellation after the runtime flow closes", async () => {
    const cancelOmpProviderLogin = vi.fn(async () => true);
    const { subsystem, emitted } = makeSubsystem({
      snapshot: { cancelOmpProviderLogin },
    });

    await subsystem.handleOmpProviderLoginCancelRequest({
      type: "omp.provider.login.cancel.request",
      flowId: "flow-openai-codex",
      requestId: "cancel-login",
    });

    expect(cancelOmpProviderLogin).toHaveBeenCalledWith("flow-openai-codex");
    expect(findByType(emitted, "omp.provider.login.cancel.response")?.payload).toEqual({
      requestId: "cancel-login",
      flowId: "flow-openai-codex",
      cancelled: true,
    });
  });

  it("distinguishes a pending manual OAuth step from a credential exchange failure", async () => {
    const authorizationCode = "fixture-private-code";
    const { subsystem, emitted } = makeSubsystem({
      snapshot: {
        finishOmpProviderLogin: async (_flowId: string, input?: string) => {
          if (!input) throw new OmpProviderLoginInputRequiredError();
          throw new Error(`Provider rejected code ${input}`);
        },
      },
    });
    const request = {
      type: "omp.provider.login.finish.request" as const,
      flowId: "flow-openai-codex",
    };
    await subsystem.handleOmpProviderLoginFinishRequest({ ...request, requestId: "wait" });
    await subsystem.handleOmpProviderLoginFinishRequest({
      ...request,
      requestId: "paste",
      input: authorizationCode,
    });
    expect(emitted).toMatchObject([
      {
        type: "rpc_error",
        payload: { requestId: "wait", code: "omp_provider_login_input_required" },
      },
      {
        type: "rpc_error",
        payload: { requestId: "paste", code: "omp_provider_login_finish_failed" },
      },
    ]);
    expect(JSON.stringify(emitted)).not.toContain(authorizationCode);
  });

  it("queries the selected custom provider with its models.yml credentials", async () => {
    const fetchCustomUsage = vi.fn(async () => ({
      providerId: "mintcat",
      displayName: "mintcat",
      status: "available" as const,
      planLabel: "Wallet",
      windows: [],
      balances: [
        {
          id: "balance",
          label: "Balance",
          remaining: 12.5,
          unit: "usd" as const,
        },
      ],
    }));
    const getOmpProviderManagement = vi.fn();
    const { subsystem, emitted } = makeSubsystem({
      snapshot: { getOmpProviderManagement },
      usage: {
        readProviderConfig: async () =>
          "providers:\n  mintcat:\n    baseUrl: https://codex.mintcat.work\n    apiKey: secret\n",
        fetchCustomUsage,
      },
    });

    await subsystem.handleProviderUsageListRequest({
      type: "provider.usage.list.request",
      requestId: "custom-usage",
      providerId: "mintcat",
    });

    expect(getOmpProviderManagement).not.toHaveBeenCalled();

    expect(fetchCustomUsage).toHaveBeenCalledWith({
      providerId: "mintcat",
      displayName: "mintcat",
      baseUrl: "https://codex.mintcat.work",
      apiKey: "secret",
    });
    expect(findByType(emitted, "provider.usage.list.response")?.payload.providers).toEqual([
      expect.objectContaining({ providerId: "mintcat", status: "available" }),
    ]);
  });

  it("merges every configured Zhipu provider ID into full usage without altering Cursor cache", async () => {
    const builtIn = {
      fetchedAt: "2026-06-19T00:00:00.000Z",
      providers: [
        {
          providerId: "cursor",
          displayName: "Cursor",
          status: "available" as const,
          windows: [],
          balances: [],
          details: [],
        },
      ],
    };
    const fetchCustomUsage = vi.fn(async (config: { providerId: string }) => ({
      providerId: config.providerId,
      displayName: config.providerId,
      status: "available" as const,
      windows: [{ id: "five-hour", label: "5 hours", usedPct: 20 }],
      balances: [],
      details: [],
    }));
    const { subsystem, emitted } = makeSubsystem({
      usage: {
        readProviderConfig: async () =>
          "providers:\n  glm-cn:\n    baseUrl: https://open.bigmodel.cn/api/anthropic\n    apiKey: key-a\n  team-glm:\n    baseUrl: https://open.bigmodel.cn/api/anthropic\n    apiKey: key-b\n  other:\n    baseUrl: https://other.example\n    apiKey: other-key\n",
        listUsage: async () => builtIn,
        fetchCustomUsage,
      },
    });

    await subsystem.handleProviderUsageListRequest({
      type: "provider.usage.list.request",
      requestId: "all",
    });
    const result = findByType(emitted, "provider.usage.list.response");
    expect(result?.payload.providers.map((provider) => provider.providerId)).toEqual([
      "cursor",
      "glm-cn",
      "team-glm",
    ]);
    expect(fetchCustomUsage).toHaveBeenCalledTimes(2);
    expect(fetchCustomUsage).toHaveBeenCalledWith({
      providerId: "team-glm",
      displayName: "team-glm",
      baseUrl: "https://open.bigmodel.cn/api/anthropic",
      apiKey: "key-b",
    });
    expect(builtIn.providers.map((provider) => provider.providerId)).toEqual(["cursor"]);
  });

  it("isolates Zhipu failures and missing credentials from Cursor and from other configured IDs", async () => {
    const fetchCustomUsage = vi.fn(async (config: { providerId: string }) => {
      if (config.providerId === "bad-glm") throw new Error("secret-in-error");
      return {
        providerId: config.providerId,
        displayName: config.providerId,
        status: "unavailable" as const,
        windows: [],
        balances: [],
        details: [],
      };
    });
    const { subsystem, emitted } = makeSubsystem({
      usage: {
        readProviderConfig: async () =>
          "providers:\n  bad-glm:\n    baseUrl: https://open.bigmodel.cn/api/anthropic\n    apiKey: secret-in-error\n  empty-glm:\n    baseUrl: https://open.bigmodel.cn/api/anthropic\n",
        listUsage: async () => ({
          fetchedAt: "2026-06-19T00:00:00.000Z",
          providers: [
            {
              providerId: "cursor",
              displayName: "Cursor",
              status: "available",
              windows: [],
              balances: [],
              details: [],
            },
          ],
        }),
        fetchCustomUsage,
      },
    });
    await subsystem.handleProviderUsageListRequest({
      type: "provider.usage.list.request",
      requestId: "all",
    });
    const providers = findByType(emitted, "provider.usage.list.response")?.payload.providers;
    expect(providers?.map((provider) => [provider.providerId, provider.status])).toEqual([
      ["cursor", "available"],
      ["bad-glm", "error"],
      ["empty-glm", "unavailable"],
    ]);
    expect(JSON.stringify(emitted)).not.toContain("secret-in-error");
    expect(fetchCustomUsage).toHaveBeenCalledWith({
      providerId: "empty-glm",
      displayName: "empty-glm",
      baseUrl: "https://open.bigmodel.cn/api/anthropic",
      apiKey: "",
    });
    expect(findByType(emitted, "rpc_error")).toBeUndefined();
  });

  it("resolves a selected Zhipu ID without credentials as unavailable instead of falling through to Cursor", async () => {
    const listUsage = vi.fn();
    const fetchCustomUsage = vi.fn(async () => ({
      providerId: "glm-cn",
      displayName: "glm-cn",
      status: "unavailable" as const,
      windows: [],
      balances: [],
      details: [],
    }));
    const { subsystem, emitted } = makeSubsystem({
      usage: {
        readProviderConfig: async () =>
          "providers:\n  glm-cn:\n    baseUrl: https://open.bigmodel.cn/api/anthropic\n",
        listUsage,
        fetchCustomUsage,
      },
    });
    await subsystem.handleProviderUsageListRequest({
      type: "provider.usage.list.request",
      requestId: "selected",
      providerId: "glm-cn",
    });
    expect(listUsage).not.toHaveBeenCalled();
    expect(fetchCustomUsage).toHaveBeenCalledWith({
      providerId: "glm-cn",
      displayName: "glm-cn",
      baseUrl: "https://open.bigmodel.cn/api/anthropic",
      apiKey: "",
    });
    expect(findByType(emitted, "provider.usage.list.response")?.payload.providers[0]?.status).toBe(
      "unavailable",
    );
  });

  it("preserves Cursor usage when models.yml discovery fails and never reflects its contents", async () => {
    const { subsystem, emitted } = makeSubsystem({
      usage: {
        readProviderConfig: async () => "providers:\n  bad-glm: [secret-from-config",
        listUsage: async () => ({
          fetchedAt: "2026-06-19T00:00:00.000Z",
          providers: [
            {
              providerId: "cursor",
              displayName: "Cursor",
              status: "available",
              windows: [],
              balances: [],
              details: [],
            },
          ],
        }),
      },
    });
    await subsystem.handleProviderUsageListRequest({
      type: "provider.usage.list.request",
      requestId: "all",
    });
    expect(
      findByType(emitted, "provider.usage.list.response")?.payload.providers.map(
        (provider) => provider.providerId,
      ),
    ).toEqual(["cursor"]);
    expect(JSON.stringify(emitted)).not.toContain("secret-from-config");
    expect(findByType(emitted, "rpc_error")).toBeUndefined();
  });

  it("passes the Antigravity scope through without opening OMP configuration", async () => {
    const readProviderConfig = vi.fn();
    const fetchCustomUsage = vi.fn();
    const listUsage = vi.fn(async () => ({
      fetchedAt: "2026-12-06T00:00:00.000Z",
      providers: [
        {
          providerId: "antigravity",
          displayName: "Antigravity CLI",
          planLabel: null,
          status: "available" as const,
          windows: [
            { id: "gemini-5h", label: "Five Hour Limit Remaining", group: "Gemini Models" },
          ],
        },
      ],
    }));
    const { subsystem, emitted } = makeSubsystem({
      usage: { listUsage, readProviderConfig, fetchCustomUsage },
    });

    await subsystem.handleProviderUsageListRequest({
      type: "provider.usage.list.request",
      requestId: "agy",
      providerId: "antigravity",
    });

    expect(listUsage).toHaveBeenCalledExactlyOnceWith({ providerId: "antigravity" });
    expect(readProviderConfig).not.toHaveBeenCalled();
    expect(fetchCustomUsage).not.toHaveBeenCalled();
    expect(findByType(emitted, "provider.usage.list.response")?.payload.providers).toMatchObject([
      { providerId: "antigravity", windows: [{ group: "Gemini Models" }] },
    ]);
  });

  it("queries only the requested scope when no configured provider matches", async () => {
    const listUsage = vi.fn(async () => ({
      fetchedAt: "2026-12-06T00:00:00.000Z",
      providers: [],
    }));
    const fetchCustomUsage = vi.fn();
    const { subsystem, emitted } = makeSubsystem({
      usage: {
        listUsage,
        fetchCustomUsage,
        readProviderConfig: async () =>
          "providers:\n  glm-cn:\n    baseUrl: https://open.bigmodel.cn/api/anthropic\n    apiKey: key",
      },
    });
    await subsystem.handleProviderUsageListRequest({
      type: "provider.usage.list.request",
      requestId: "unknown",
      providerId: "unknown-provider",
    });

    expect(listUsage).toHaveBeenCalledExactlyOnceWith({ providerId: "unknown-provider" });
    expect(fetchCustomUsage).not.toHaveBeenCalled();
    expect(findByType(emitted, "provider.usage.list.response")?.payload.providers).toEqual([]);
  });

  it("surfaces a usage-list failure as an rpc_error envelope", async () => {
    const { subsystem, emitted } = makeSubsystem({
      usage: {
        listUsage: async () => {
          throw new Error("quota service down");
        },
      },
    });

    await subsystem.handleProviderUsageListRequest({
      type: "provider.usage.list.request",
      requestId: "u1",
    });

    const err = findByType(emitted, "rpc_error");
    expect(err?.payload.code).toBe("provider_usage_list_failed");
    expect(err?.payload.requestId).toBe("u1");
  });

  it("forwards forceRefresh and invalidates usage cache on logout", async () => {
    const listUsage = vi.fn(async () => ({
      fetchedAt: "2026-06-19T00:00:00.000Z",
      providers: [],
    }));
    const invalidateCache = vi.fn();
    const { subsystem } = makeSubsystem({
      snapshot: {
        logoutOmpProvider: async () => ({
          configPath: "/tmp/models.yml",
          configYaml: "",
          providerModels: [],
          loginProviders: [],
        }),
        refreshSettingsSnapshot: async () => undefined,
      },
      usage: { listUsage, invalidateCache },
    });

    await subsystem.handleProviderUsageListRequest({
      type: "provider.usage.list.request",
      requestId: "u-refresh",
      providerId: "cursor",
      forceRefresh: true,
    });
    expect(listUsage).toHaveBeenCalledWith({ providerId: "cursor", forceRefresh: true });

    await subsystem.handleOmpProviderLogoutRequest({
      type: "omp.provider.logout.request",
      requestId: "logout-1",
      providerId: "cursor",
    });
    expect(invalidateCache).toHaveBeenCalledTimes(1);
  });

  it("surfaces a feature-list failure inline, not as an rpc_error", async () => {
    const { subsystem, emitted } = makeSubsystem({
      host: {
        listDraftFeatures: async () => {
          throw new Error("feature probe failed");
        },
      },
    });

    await subsystem.handleListProviderFeaturesRequest({
      type: "list_provider_features_request",
      requestId: "f1",
      draftConfig: { provider: "codex", cwd: "/tmp/project" },
    });

    expect(findByType(emitted, "rpc_error")).toBeUndefined();
    const res = findByType(emitted, "list_provider_features_response");
    expect(res?.payload.error).toBe("feature probe failed");
    expect(res?.payload.requestId).toBe("f1");
  });

  it("forwards scope, allowTeam, sandbox, and internal when listing provider features", async () => {
    const listDraftFeatures = vi.fn(async () => []);
    const { subsystem, emitted } = makeSubsystem({
      host: { listDraftFeatures },
    });

    await subsystem.handleListProviderFeaturesRequest({
      type: "list_provider_features_request",
      requestId: "f-base",
      scope: "base",
      allowTeam: false,
      draftConfig: {
        provider: "omp",
        cwd: "/tmp/project",
        sandbox: { root: "/tmp/sandbox" },
        internal: true,
      },
    });

    expect(listDraftFeatures).toHaveBeenCalledWith(
      {
        provider: "omp",
        cwd: "/tmp/project",
        sandbox: { root: "/tmp/sandbox" },
        internal: true,
      },
      {
        scope: "base",
        allowTeam: false,
      },
    );
    expect(findByType(emitted, "list_provider_features_response")?.payload).toMatchObject({
      requestId: "f-base",
      provider: "omp",
      features: [],
      error: null,
    });
  });

  it("overlays speed from the current cached OMP model only for full feature requests", async () => {
    const baseFeatures: AgentFeature[] = [
      { id: "workflow_mode", type: "select", label: "Workflow", value: "standard", options: [] },
    ];
    const fast: AgentFeature = {
      id: "fast_mode",
      type: "select",
      label: "Fast mode",
      value: "off",
      options: [
        { id: "off", label: "Standard" },
        { id: "on", label: "Fast" },
        { id: "ultrafast", label: "Ultrafast" },
      ],
    };
    const modelId = "openai-codex/gpt-6.2-sol";
    const entry: ProviderSnapshotEntry = {
      provider: "omp",
      enabled: true,
      status: "ready",
      models: [
        {
          provider: "omp",
          id: modelId,
          label: "GPT Sol",
          metadata: { draftFeatures: [fast] },
        },
        {
          provider: "omp",
          id: "openai-codex/no-fast",
          label: "GPT without Fast",
          metadata: { draftFeatures: [] },
        },
      ],
    };
    const getCachedProvider = vi.fn(() => entry);
    const getSnapshot = vi.fn();
    const { subsystem, emitted } = makeSubsystem({
      host: { listDraftFeatures: async () => baseFeatures },
      snapshot: { getCachedProvider, getSnapshot },
    });
    const config = {
      provider: "omp" as const,
      cwd: "/tmp/project",
      model: modelId,
      featureValues: { fast_mode: "ultrafast" },
    };
    const list = async (model: string, scope?: "all" | "base") => {
      await subsystem.handleListProviderFeaturesRequest({
        type: "list_provider_features_request",
        requestId: "f-catalog",
        scope,
        draftConfig: { ...config, model },
      });
      const response = findByType(emitted.splice(0), "list_provider_features_response");
      expect(response?.payload.error).toBeNull();
      return response?.payload.features;
    };
    expect(await list(modelId, "base")).toEqual(baseFeatures);
    expect(getCachedProvider).not.toHaveBeenCalled();
    expect(await list(modelId)).toEqual([...baseFeatures, { ...fast, value: "ultrafast" }]);
    expect(await list("openai-codex/no-fast", "all")).toEqual(baseFeatures);
    expect(await list("openai-codex/unknown", "all")).toEqual(baseFeatures);
    expect(getCachedProvider).toHaveBeenCalledWith("omp");
    expect(getSnapshot).not.toHaveBeenCalled();
    expect(fast.value).toBe("off");
  });

  it("returns immediately when a Windows OMP Agent is using the executable", async () => {
    const installOmp = vi.fn();
    const getOmpInstallationStatus = vi.fn(async () => ({
      platform: "win32",
      arch: "x64",
      supported: true,
      installed: true,
      version: "omp/18.1.6",
      latestVersion: "18.1.8",
      updateAvailable: true,
      installPath: "C:\\Users\\test\\AppData\\Local\\omp\\omp.exe",
    }));
    const { subsystem, emitted } = makeSubsystem({
      host: { listActiveOmpAgentIds: () => ["agent-1"] },
      snapshot: { getOmpInstallationStatus, installOmp },
    });

    await subsystem.handleOmpInstallRequest({
      type: "omp.install.request",
      requestId: "omp-update",
    });

    expect(installOmp).not.toHaveBeenCalled();
    expect(findByType(emitted, "omp.install.response")?.payload).toMatchObject({
      requestId: "omp-update",
      updatePhase: "waiting-for-agents",
      activeAgentCount: 1,
    });
  });

  it("stops active OMP Agents before applying a Windows update", async () => {
    let activeAgentIds = ["agent-1"];
    const stopOmpAgents = vi.fn(async () => {
      activeAgentIds = [];
    });
    const installOmp = vi.fn(async () => ({
      platform: "win32",
      arch: "x64",
      supported: true,
      installed: true,
      version: "omp/18.1.8",
      installPath: "C:\\Users\\test\\AppData\\Local\\omp\\omp.exe",
      updatePhase: "complete" as const,
    }));
    const refreshSettingsSnapshot = vi.fn(async () => {});
    const { subsystem, emitted } = makeSubsystem({
      host: {
        listActiveOmpAgentIds: () => activeAgentIds,
        stopOmpAgents,
      },
      snapshot: { installOmp, refreshSettingsSnapshot },
    });

    await subsystem.handleOmpInstallRequest({
      type: "omp.install.request",
      strategy: "stop-agents",
      requestId: "omp-stop-update",
    });

    expect(stopOmpAgents).toHaveBeenCalledWith(["agent-1"]);
    expect(installOmp).toHaveBeenCalledWith({ defer: false });
    expect(findByType(emitted, "omp.install.response")?.payload.activeAgentCount).toBe(0);
  });

  it("stages a Windows update without stopping active Agents", async () => {
    const stopOmpAgents = vi.fn();
    const installOmp = vi.fn(async () => ({
      platform: "win32",
      arch: "x64",
      supported: true,
      installed: true,
      version: "omp/18.1.6",
      installPath: "C:\\Users\\test\\AppData\\Local\\omp\\omp.exe",
      updatePhase: "pending-restart" as const,
      pendingUpdate: true,
    }));
    const { subsystem } = makeSubsystem({
      host: {
        listActiveOmpAgentIds: () => ["agent-1"],
        stopOmpAgents,
      },
      snapshot: { installOmp },
    });

    await subsystem.handleOmpInstallRequest({
      type: "omp.install.request",
      strategy: "defer",
      requestId: "omp-deferred-update",
    });

    expect(stopOmpAgents).not.toHaveBeenCalled();
    expect(installOmp).toHaveBeenCalledWith({ defer: true });
  });

  it("forwards cancellation to the active OMP update", async () => {
    const cancelOmpInstall = vi.fn(async () => ({
      platform: "win32",
      arch: "x64",
      supported: true,
      installed: true,
      installPath: "C:\\Users\\test\\AppData\\Local\\omp\\omp.exe",
      updatePhase: "canceled" as const,
    }));
    const { subsystem } = makeSubsystem({
      snapshot: { cancelOmpInstall },
    });

    await subsystem.handleOmpInstallRequest({
      type: "omp.install.request",
      action: "cancel",
      requestId: "omp-cancel-update",
    });

    expect(cancelOmpInstall).toHaveBeenCalledOnce();
  });
});

describe("native OMP statistics requests", () => {
  it("passes the requested range to the host-owned provider and returns a validated result", async () => {
    const stats = {
      status: "unavailable" as const,
      reason: "missing" as const,
      range: "30d" as const,
      source: "omp_stats_db" as const,
      fetchedAt: "2026-10-18T12:00:00.000Z",
      scope: { kind: "host_profile" as const, profile: "work" },
    };
    const read = vi.fn(async () => stats);
    const { subsystem, emitted } = makeSubsystem({ snapshot: { getOmpStats: read } });
    await subsystem.handleOmpStatsGetRequest({
      type: "omp.stats.get.request",
      requestId: "stats",
      range: "30d",
    });
    expect(read).toHaveBeenCalledWith("30d");
    expect(findByType(emitted, "omp.stats.get.response")?.payload).toEqual({
      requestId: "stats",
      stats,
    });
  });

  it("sanitizes source errors and rejects invalid provider payloads", async () => {
    for (const read of [
      async () => {
        throw new Error("/private/path/stats.db: private contents");
      },
      async () => ({ status: "available", overall: { totalRequests: "untrusted" } }),
    ]) {
      const { subsystem, emitted } = makeSubsystem({ snapshot: { getOmpStats: read } });
      await subsystem.handleOmpStatsGetRequest({
        type: "omp.stats.get.request",
        requestId: "stats",
        range: "24h",
      });
      expect(findByType(emitted, "rpc_error")?.payload).toEqual({
        requestId: "stats",
        requestType: "omp.stats.get.request",
        code: "omp_stats_read_failed",
        error: "Failed to read OMP statistics",
      });
      expect(JSON.stringify(emitted)).not.toContain("private");
      expect(findByType(emitted, "omp.stats.get.response")).toBeUndefined();
    }
  });
});
