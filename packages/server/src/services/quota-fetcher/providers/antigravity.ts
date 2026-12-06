import type { ProxyPolicy } from "@omp-desktop/protocol/provider-config";
import { z } from "zod";
import {
  AgyCommandTimeoutError,
  queryAgyUsage,
  resolveAgyExecutable,
} from "../../../server/agent/providers/antigravity/acp-process.js";
import {
  ANTIGRAVITY_MISSING_CLI_MESSAGE,
  ANTIGRAVITY_SIGN_IN_MESSAGE,
  isAgyAuthRequired,
} from "../../../server/agent/providers/antigravity/catalog.js";
import type { ProviderUsage, ProviderUsageWindow } from "../../../server/messages.js";
import type { ProviderUsageFetcher } from "../provider.js";
import { toIsoStringOrNull, unavailableUsage } from "../usage.js";

export const ANTIGRAVITY_USAGE_PROVIDER_ID = "antigravity";

const UsageOutputSchema = z.object({
  status: z.literal("SUCCESS"),
  command: z.object({
    name: z.literal("usage"),
    data: z.object({
      groups: z.array(
        z.object({
          name: z.string().trim().min(1),
          buckets: z.array(
            z.object({
              id: z.string().trim().min(1),
              name: z.string().trim().min(1),
              window: z.string(),
              remaining_fraction: z.number().min(0).max(1),
              reset_time: z.string().nullish(),
            }),
          ),
        }),
      ),
    }),
  }),
});

const USAGE_ERRORS = {
  antigravity_cli_missing: ANTIGRAVITY_MISSING_CLI_MESSAGE,
  antigravity_login_required: ANTIGRAVITY_SIGN_IN_MESSAGE,
  antigravity_usage_timeout:
    "Timed out loading usage from Antigravity CLI. Check network/proxy settings, then retry.",
  antigravity_usage_failed:
    "Could not load usage from Antigravity CLI. Check network/proxy settings or sign in with `agy acp --login`, then retry.",
} satisfies Record<NonNullable<ProviderUsage["unavailableReason"]>, string>;

type UsageError = keyof typeof USAGE_ERRORS;

function parseUsageWindows(stdout: string): ProviderUsageWindow[] {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    return [];
  }
  const parsed = UsageOutputSchema.safeParse(data);
  if (!parsed.success) return [];
  return parsed.data.command.data.groups.flatMap(({ name, buckets }) =>
    buckets.map((bucket) => {
      let period: ProviderUsageWindow["period"];
      if (bucket.window === "5h") period = "five-hour";
      if (bucket.window === "weekly") period = "weekly";
      const remainingPct = bucket.remaining_fraction * 100;
      const resetMs = bucket.reset_time ? Date.parse(bucket.reset_time) : Number.NaN;
      return {
        id: bucket.id,
        label: bucket.name,
        group: name,
        ...(period ? { period } : {}),
        remainingPct,
        usedPct: 100 - remainingPct,
        resetsAt: resetMs > 0 ? toIsoStringOrNull(resetMs) : null,
      };
    }),
  );
}

export class AntigravityQuotaProvider implements ProviderUsageFetcher {
  readonly providerId = ANTIGRAVITY_USAGE_PROVIDER_ID;
  readonly displayName = "Antigravity CLI";

  constructor(private readonly getProxyPolicy?: () => ProxyPolicy | undefined) {}

  async fetchUsage(): Promise<ProviderUsage> {
    try {
      const executable = await resolveAgyExecutable();
      if (!executable) return this.failure("antigravity_cli_missing");

      const result = await queryAgyUsage({ executable, proxyPolicy: this.getProxyPolicy?.() });
      // Neither the raw CLI output nor parsing errors may leave the quota adapter.
      if (result.exitCode === 0) {
        const windows = parseUsageWindows(result.stdout);
        if (windows.length) {
          return {
            providerId: this.providerId,
            displayName: this.displayName,
            status: "available",
            planLabel: null,
            fetchedAt: new Date().toISOString(),
            windows,
          };
        }
      }
      return this.failure(
        isAgyAuthRequired(result.stderr) || isAgyAuthRequired(result.stdout)
          ? "antigravity_login_required"
          : "antigravity_usage_failed",
      );
    } catch (error) {
      return this.failure(
        error instanceof AgyCommandTimeoutError
          ? "antigravity_usage_timeout"
          : "antigravity_usage_failed",
      );
    }
  }

  private failure(unavailableReason: UsageError): ProviderUsage {
    const needsSetup =
      unavailableReason === "antigravity_cli_missing" ||
      unavailableReason === "antigravity_login_required";
    return {
      ...unavailableUsage(this),
      status: needsSetup ? "unavailable" : "error",
      unavailableReason,
      error: USAGE_ERRORS[unavailableReason],
    };
  }
}
