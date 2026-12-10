import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OmpProviderLoginStartResponseMessageSchema,
} from "@omp-desktop/protocol/messages";
import { ProxyPolicySchema } from "@omp-desktop/protocol/provider-config";
import {
  disableStoredOmpCredential,
  disableStoredOmpProviderCredentials,
  OmpAgentClient,
  readStoredOmpCredentialQuarantines,
  type OmpRuntime,
  type OmpRuntimeSession,
} from "./agent.js";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (filePath: string) => {
    exec(sql: string): void;
    prepare(sql: string): { all(...args: unknown[]): Array<Record<string, unknown>>; run(...args: unknown[]): unknown };
    close(): void;
  };
};

function createTestJwt(accountId: string, email: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      "https://api.openai.com/auth": { chatgpt_account_id: accountId },
      "https://api.openai.com/profile": { email },
    }),
  ).toString("base64url");
  return `${header}.${payload}.sig`;
}

function createMockRuntime(): OmpRuntime {
  const session: OmpRuntimeSession = {
    onEvent: () => () => {},
    getState: async () => ({}),
    getAvailableModels: async () => [],
    getLoginProviders: async () => [
      { id: "openai-codex", name: "OpenAI Codex", available: true, authenticated: true },
    ],
    prompt: async () => {},
    steer: async () => {},
    abort: async () => {},
    close: async () => {},
    login: async () => {},
    respondToExtensionUiRequest: () => {},
    setProxyPolicy: async () => {},
  } as unknown as OmpRuntimeSession;
  return {
    supportsDesktopTeamWorkflow: false,
    startSession: async () => session,
    getInstallation: async () => ({
      root: "/mock/omp-sdk",
      version: "18.14.0",
      sdkEntry: "/mock/sdk.mjs",
      rpcEntry: "/mock/rpc.mjs",
    }),
  } as unknown as OmpRuntime;
}

function seedAgentDb(dbPath: string): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE auth_credentials (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider TEXT NOT NULL,
        credential_type TEXT NOT NULL,
        data TEXT NOT NULL,
        disabled_cause TEXT DEFAULT NULL,
        identity_key TEXT DEFAULT NULL,
        created_at INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE auth_credential_profiles (
        credential_id INTEGER PRIMARY KEY,
        installation_id TEXT NOT NULL,
        identity_seed TEXT NOT NULL,
        attestation_policy TEXT NOT NULL DEFAULT 'disabled',
        proxy_route_json TEXT DEFAULT NULL,
        quarantined_reason TEXT DEFAULT NULL,
        quarantined_until_ms INTEGER DEFAULT NULL,
        created_at INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE auth_credential_blocks (
        credential_id INTEGER NOT NULL,
        provider_key TEXT NOT NULL,
        block_scope TEXT NOT NULL DEFAULT '',
        blocked_until_ms INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (credential_id, provider_key, block_scope)
      );
    `);

    const insertCred = db.prepare(
      `INSERT INTO auth_credentials (id, provider, credential_type, data, identity_key) VALUES (?, 'openai-codex', 'oauth', ?, ?)`,
    );
    const insertProfile = db.prepare(
      `INSERT INTO auth_credential_profiles (credential_id, installation_id, identity_seed) VALUES (?, ?, ?)`,
    );
    const insertBlock = db.prepare(
      `INSERT INTO auth_credential_blocks (credential_id, provider_key, block_scope, blocked_until_ms, updated_at) VALUES (?, 'openai-codex:oauth', 'chat', 9999999999999, 1)`,
    );

    for (const [id, acct, email] of [
      [1, "acct_1", "a@example.test"],
      [2, "acct_2", "b@example.test"],
      [3, "acct_3", "c@example.test"],
      [4, "acct_4", "d@example.test"],
    ] as const) {
      insertCred.run(
        id,
        JSON.stringify({
          access: createTestJwt(acct, email),
          refresh: `refresh_${id}`,
          expires: Date.now() + 3_600_000,
          accountId: acct,
          email,
        }),
        `email:${email}|org:${acct}`,
      );
      insertProfile.run(id, `install-uuid-${id}`, `seed-uuid-${id}`);
      insertBlock.run(id);
    }
  } finally {
    db.close();
  }
}

function seedQuarantine(dbPath: string, id: number, reason: string, untilMs: number | null): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare(
      "UPDATE auth_credential_profiles SET quarantined_reason = ?, quarantined_until_ms = ? WHERE credential_id = ?",
    ).run(reason, untilMs, id);
  } finally {
    db.close();
  }
}

describe("Codex multi-account isolation (server + protocol)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempAgentDir(): { agentDir: string; agentDb: string } {
    const dir = mkdtempSync(path.join(os.tmpdir(), "omp-codex-isolation-"));
    tempDirs.push(dir);
    return { agentDir: dir, agentDb: path.join(dir, "agent.db") };
  }

  it("accepts HTTP/HTTPS strictMode and per-account routes in ProxyPolicySchema while rejecting SOCKS5", () => {
    const valid = ProxyPolicySchema.parse({
      enabled: true,
      strictMode: true,
      default: { mode: "proxy", url: "http://user:pass@isp.example:8080/" },
      accounts: {
        "openai-codex:cred:1": { mode: "proxy", url: "https://isp2.example:8443/" },
      },
    });
    expect(valid.strictMode).toBe(true);
    expect(valid.accounts?.["openai-codex:cred:1"]).toEqual({
      mode: "proxy",
      url: "https://isp2.example:8443/",
    });

    const socks5 = ProxyPolicySchema.safeParse({
      enabled: true,
      default: { mode: "proxy", url: "socks5://127.0.0.1:1080/" },
    });
    expect(socks5.success).toBe(false);
  });

  it("accepts proxyUrl and strictProxy on OmpProviderLoginStartResponseMessageSchema", () => {
    const parsed = OmpProviderLoginStartResponseMessageSchema.parse({
      type: "omp.provider.login.start.response",
      payload: {
        requestId: "req-1",
        flowId: "flow-1",
        providerId: "openai-codex",
        url: "https://auth.openai.com/oauth/authorize",
        proxyUrl: "http://user:pass@isp.example:8080/",
        strictProxy: true,
      },
    });
    expect(parsed.payload.proxyUrl).toBe("http://user:pass@isp.example:8080/");
    expect(parsed.payload.strictProxy).toBe(true);
  });

  it("reads active quarantines and purges profiles and blocks on logout", () => {
    const { agentDb } = makeTempAgentDir();
    seedAgentDb(agentDb);

    seedQuarantine(agentDb, 2, "team_deactivated", null);
    seedQuarantine(agentDb, 3, "auth_forbidden", Date.now() + 60_000);
    seedQuarantine(agentDb, 4, "auth_forbidden", Date.now() - 1_000);

    const active = readStoredOmpCredentialQuarantines(agentDb, Date.now());
    expect(active.get(2)).toEqual({ reason: "team_deactivated", untilMs: null });
    expect(active.get(3)?.reason).toBe("auth_forbidden");
    expect(active.has(4)).toBe(false);

    expect(disableStoredOmpCredential(agentDb, "openai-codex", 2)).toBe(1);
    const db = new DatabaseSync(agentDb);
    try {
      expect(
        db.prepare("SELECT credential_id FROM auth_credential_profiles WHERE credential_id = 2").all(),
      ).toHaveLength(0);
      expect(
        db.prepare("SELECT credential_id FROM auth_credential_blocks WHERE credential_id = 2").all(),
      ).toHaveLength(0);
    } finally {
      db.close();
    }

    expect(disableStoredOmpProviderCredentials(agentDb, "openai-codex")).toBe(3);
    const dbAfterAll = new DatabaseSync(agentDb);
    try {
      expect(dbAfterAll.prepare("SELECT credential_id FROM auth_credential_profiles").all()).toHaveLength(0);
      expect(dbAfterAll.prepare("SELECT credential_id FROM auth_credential_blocks").all()).toHaveLength(0);
    } finally {
      dbAfterAll.close();
    }
  });

  it("staggers Codex quota refreshes and only quarantines confirmed deactivations", async () => {
    const { agentDir, agentDb } = makeTempAgentDir();
    seedAgentDb(agentDb);
    seedQuarantine(agentDb, 2, "team_deactivated", null);

    let inFlightUsage = 0;
    let maxConcurrentUsage = 0;
    const requestedAccounts: string[] = [];
    const jitterCalls: number[] = [];

    const quotaFetch: typeof fetch = vi.fn(async (url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const accountId = headers["ChatGPT-Account-Id"] ?? "";
      expect(headers["User-Agent"]).toMatch(/^omp\//);

      if (String(url).includes("/wham/usage")) {
        requestedAccounts.push(accountId);
        inFlightUsage += 1;
        maxConcurrentUsage = Math.max(maxConcurrentUsage, inFlightUsage);
        await new Promise((resolve) => setTimeout(resolve, 25));
        inFlightUsage -= 1;

        if (accountId === "acct_4") {
          return new Response("Temporary gateway refusal", { status: 403 });
        }
        if (accountId === "acct_3") {
          return new Response(JSON.stringify({ error: { code: "account_deactivated" } }), {
            status: 403,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({
            plan_type: "plus",
            rate_limit: {
              primary_window: { used_percent: 10, reset_at: 1_900_000_000 },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(JSON.stringify({ available_count: 0, credits: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const client = new OmpAgentClient({
      logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as never,
      runtime: createMockRuntime(),
      runtimeSettings: {
        ompBackend: "sdk",
        env: { PI_CODING_AGENT_DIR: agentDir },
      },
      quotaFetch,
      quotaNow: () => 1_780_000_000_000,
      codexQuotaMaxConcurrency: 2,
      codexQuotaJitterMs: () => {
        jitterCalls.push(15);
        return 15;
      },
    });

    const management = await client.getOmpProviderManagement();
    const codex = management.loginProviders.find((p) => p.id === "openai-codex");
    expect(codex?.accounts).toHaveLength(4);

    // Account 2 was pre-quarantined -> never fetched!
    expect(requestedAccounts).not.toContain("acct_2");
    expect(requestedAccounts.sort()).toEqual(["acct_1", "acct_3", "acct_4"]);
    expect(maxConcurrentUsage).toBeLessThanOrEqual(2);
    expect(jitterCalls.length).toBeGreaterThanOrEqual(2);

    const acct2 = codex?.accounts?.find((a) => a.credentialId === 2);
    expect(acct2?.quota?.status).toBe("unavailable");
    expect(acct2?.quota?.error).toContain("team_deactivated");

    const afterQuarantines = readStoredOmpCredentialQuarantines(agentDb, 1_780_000_000_000);
    expect(afterQuarantines.get(3)?.reason).toBe("account_deactivated");
    expect(afterQuarantines.has(4)).toBe(false);
    expect(codex?.accounts?.find((account) => account.credentialId === 4)?.quota).toMatchObject({
      status: "error",
      queryError: { kind: "http", httpStatus: 403 },
    });

    requestedAccounts.length = 0;
    await client.getOmpProviderManagement();
    expect(requestedAccounts.sort()).toEqual(["acct_1", "acct_4"]);
  });

  it.each(["logout", "replacement"])("ignores confirmed deactivation after credential %s", async (change) => {
    const { agentDir, agentDb } = makeTempAgentDir();
    seedAgentDb(agentDb);
    const { promise: requested, resolve: markRequested } = Promise.withResolvers<void>();
    const { promise: pendingResponse, resolve: reply } = Promise.withResolvers<Response>();
    const client = new OmpAgentClient({
      logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as never,
      runtime: createMockRuntime(),
      runtimeSettings: { ompBackend: "sdk", env: { PI_CODING_AGENT_DIR: agentDir } },
      quotaFetch: async (url, init) => {
        if (String(url).endsWith("/wham/usage") &&
            new Headers(init?.headers).get("ChatGPT-Account-Id") === "acct_1") {
          markRequested();
          return pendingResponse;
        }
        return Response.json({ available_count: 0, credits: [] });
      },
    });
    const management = client.getOmpProviderManagement();
    await requested;
    if (change === "logout") {
      disableStoredOmpCredential(agentDb, "openai-codex", 1);
    } else {
      const db = new DatabaseSync(agentDb);
      try {
        db.prepare("UPDATE auth_credentials SET data = json_set(data, '$.access', ?) WHERE id = 1")
          .run("replacement-token");
      } finally {
        db.close();
      }
    }
    reply(Response.json({ detail: { code: "account_deactivated" } }, { status: 403 }));
    await management;

    const db = new DatabaseSync(agentDb);
    try {
      const profiles = db.prepare(
        "SELECT quarantined_reason FROM auth_credential_profiles WHERE credential_id = 1",
      ).all();
      expect(profiles).toEqual(change === "logout" ? [] : [{ quarantined_reason: null }]);
    } finally {
      db.close();
    }
  });
});
