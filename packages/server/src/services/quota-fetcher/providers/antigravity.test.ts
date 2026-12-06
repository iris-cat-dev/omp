import type { ProxyPolicy } from "@omp-desktop/protocol/provider-config";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgyCommandTimeoutError,
  queryAgyUsage,
  resolveAgyExecutable,
} from "../../../server/agent/providers/antigravity/acp-process.js";
import type * as AcpProcessModule from "../../../server/agent/providers/antigravity/acp-process.js";
import { ProviderUsageListResponseMessageSchema } from "../../../server/messages.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { ProviderUsageService } from "../service.js";
import { AntigravityQuotaProvider } from "./antigravity.js";

vi.mock("../../../server/agent/providers/antigravity/acp-process.js", async (importOriginal) => ({
  ...(await importOriginal<typeof AcpProcessModule>()),
  queryAgyUsage: vi.fn(),
  resolveAgyExecutable: vi.fn(),
}));

const EXECUTABLE = "/bin/agy";
const SECRET = "credentials-must-not-escape-agy";
const GROUPS = [
  {
    name: "Gemini Models",
    buckets: [
      {
        id: "gemini-weekly",
        name: "Weekly Limit Remaining",
        window: "weekly",
        remaining_fraction: 0.9465,
        reset_time: "2026-12-13T00:56:21Z",
      },
      {
        id: "gemini-5h",
        name: "Five Hour Limit Remaining",
        window: "5h",
        remaining_fraction: 0.823,
        reset_time: "2026-12-06T05:56:21Z",
      },
    ],
  },
  {
    name: "Claude and GPT models",
    buckets: [
      {
        id: "3p-weekly",
        name: "Weekly Limit Remaining",
        window: "weekly",
        remaining_fraction: 0.5,
        reset_time: "2026-12-12T11:57:41Z",
      },
      {
        id: "3p-5h",
        name: "Five Hour Limit Remaining",
        window: "5h",
        remaining_fraction: 1,
        reset_time: "1970-01-01T00:00:00Z",
      },
    ],
  },
];

function usageJson(groups: unknown): string {
  return JSON.stringify({
    status: "SUCCESS",
    response: SECRET,
    command: { name: "usage", data: { description: SECRET, groups } },
  });
}

describe("official Antigravity usage", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(resolveAgyExecutable).mockResolvedValue(EXECUTABLE);
  });

  it("fetches only the official AGY provider, preserving groups, usage and real resets on the wire", async () => {
    const policy: ProxyPolicy = {
      enabled: true,
      antigravity: { mode: "proxy", url: "http://127.0.0.1:7890" },
    };
    const fetchForProvider = vi.fn();
    const service = new ProviderUsageService({
      logger: createTestLogger(),
      getProxyPolicy: () => policy,
      fetchForProvider,
    });
    vi.mocked(queryAgyUsage).mockResolvedValue({
      stdout: usageJson(GROUPS),
      stderr: SECRET,
      exitCode: 0,
    });

    const result = await service.listUsage({ providerId: "antigravity" });
    const response = ProviderUsageListResponseMessageSchema.parse({
      type: "provider.usage.list.response",
      payload: { requestId: "usage", ...result },
    });
    expect(response.payload.providers).toHaveLength(1);
    const usage = response.payload.providers[0]!;
    expect(usage).toMatchObject({
      providerId: "antigravity",
      status: "available",
      planLabel: null,
    });
    expect(usage.windows).toMatchObject([
      {
        id: "gemini-weekly",
        group: "Gemini Models",
        period: "weekly",
        resetsAt: "2026-12-13T00:56:21.000Z",
      },
      {
        id: "gemini-5h",
        group: "Gemini Models",
        period: "five-hour",
        resetsAt: "2026-12-06T05:56:21.000Z",
      },
      {
        id: "3p-weekly",
        group: "Claude and GPT models",
        period: "weekly",
        remainingPct: 50,
        usedPct: 50,
      },
      {
        id: "3p-5h",
        group: "Claude and GPT models",
        period: "five-hour",
        remainingPct: 100,
        usedPct: 0,
        resetsAt: null,
      },
    ]);
    expect(usage.windows[0]?.remainingPct).toBeCloseTo(94.65);
    expect(usage.windows[0]?.usedPct).toBeCloseTo(5.35);
    expect(usage.windows[1]?.remainingPct).toBeCloseTo(82.3);
    expect(usage.windows[1]?.usedPct).toBeCloseTo(17.7);
    expect(JSON.stringify(response)).not.toContain(SECRET);
    expect(queryAgyUsage).toHaveBeenCalledExactlyOnceWith({
      executable: EXECUTABLE,
      proxyPolicy: policy,
    });
    expect(fetchForProvider).not.toHaveBeenCalled();
  });

  it("reports a missing CLI without running a process", async () => {
    vi.mocked(resolveAgyExecutable).mockResolvedValue(null);
    await expect(new AntigravityQuotaProvider().fetchUsage()).resolves.toMatchObject({
      status: "unavailable",
      unavailableReason: "antigravity_cli_missing",
      error: expect.stringContaining("OMP_AGY_PATH"),
      windows: [],
    });
    expect(queryAgyUsage).not.toHaveBeenCalled();
  });

  it.each([
    { stdout: "", stderr: `Please sign in: ${SECRET}`, exitCode: 1 },
    { stdout: `Not logged in: ${SECRET}`, stderr: "", exitCode: 0 },
    { stdout: `{"status":"LOGIN_REQUIRED","response":"${SECRET}"}`, stderr: "", exitCode: 0 },
  ])("maps sign-in diagnostics to fixed login copy", async (output) => {
    vi.mocked(queryAgyUsage).mockResolvedValue(output);
    const usage = await new AntigravityQuotaProvider().fetchUsage();
    expect(usage).toMatchObject({
      status: "unavailable",
      unavailableReason: "antigravity_login_required",
      error: expect.stringContaining("agy acp --login"),
      windows: [],
    });
    expect(JSON.stringify(usage)).not.toContain(SECRET);
  });

  it("reports a timeout distinctly from other command failures", async () => {
    vi.mocked(queryAgyUsage).mockRejectedValue(new AgyCommandTimeoutError("usage"));
    await expect(new AntigravityQuotaProvider().fetchUsage()).resolves.toMatchObject({
      status: "error",
      unavailableReason: "antigravity_usage_timeout",
      error:
        "Timed out loading usage from Antigravity CLI. Check network/proxy settings, then retry.",
      windows: [],
    });
  });

  it.each([
    { stdout: "", stderr: SECRET, exitCode: 7 },
    { stdout: SECRET, stderr: "", exitCode: 0 },
    {
      stdout: usageJson([{ name: "Invalid", buckets: [{ remaining_fraction: 100 }] }]),
      stderr: "",
      exitCode: 0,
    },
  ])("sanitizes process and malformed response failures", async (output) => {
    vi.mocked(queryAgyUsage).mockResolvedValue(output);
    const usage = await new AntigravityQuotaProvider().fetchUsage();
    expect(usage).toMatchObject({
      status: "error",
      unavailableReason: "antigravity_usage_failed",
      error: expect.stringContaining("Could not load usage from Antigravity CLI"),
      windows: [],
    });
    expect(JSON.stringify(usage)).not.toContain(SECRET);
  });
});
