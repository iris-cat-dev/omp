import { readFile } from "node:fs/promises";
import type { Logger } from "pino";
import type { ProviderUsage } from "../../server/messages.js";
import { resolveOmpModelsConfigPath } from "../../server/agent/providers/omp/provider-config.js";
import { createProviderUsageFetchers, matchesUsageScope } from "./manifest.js";
import type {
  ProviderApiFetch,
  ProviderUsageFetcher,
  ProviderUsageFetcherFactoryOptions,
} from "./provider.js";
import { CustomQuotaProvider, type CustomQuotaProviderOptions } from "./providers/custom.js";
import { ZhipuQuotaError, ZhipuQuotaProvider, isZhipuProviderBaseUrl } from "./providers/zhipu.js";
import { unavailableUsage } from "./usage.js";

export interface ProviderUsageServiceOptions extends Pick<
  ProviderUsageFetcherFactoryOptions,
  "getProxyPolicy"
> {
  logger: Logger;
  fetchers?: ProviderUsageFetcher[];
  fetch?: ProviderApiFetch;
  fetchForProvider?: (provider: string) => ProviderApiFetch;
  getEnv?: () => NodeJS.ProcessEnv;
  cacheTtlMs?: number;
  now?: () => number;
}

export interface ProviderUsageListResult {
  fetchedAt: string;
  providers: ProviderUsage[];
}

interface CachedUsage {
  fetchedAtMs: number;
  pending: boolean;
  forced: boolean;
  result: Promise<ProviderUsage>;
}

const DEFAULT_PROVIDER_USAGE_CACHE_TTL_MS = 5 * 60 * 1000;

export class ProviderUsageService {
  private readonly logger: Logger;
  private readonly fetchers: ProviderUsageFetcher[] | undefined;
  private readonly fetchApi: ProviderApiFetch | undefined;
  private readonly fetchForProvider?: (provider: string) => ProviderApiFetch;
  private readonly getProxyPolicy: ProviderUsageServiceOptions["getProxyPolicy"];
  private readonly getEnv?: () => NodeJS.ProcessEnv;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, CachedUsage>();

  constructor(options: ProviderUsageServiceOptions) {
    this.logger = options.logger.child({ module: "provider-usage-service" });
    this.fetchers = options.fetchers;
    this.fetchApi = options.fetch;
    this.fetchForProvider = options.fetchForProvider;
    this.getProxyPolicy = options.getProxyPolicy;
    this.getEnv = options.getEnv;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_PROVIDER_USAGE_CACHE_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  invalidateCache(): void {
    this.cache.clear();
  }

  async readProviderConfig(): Promise<string> {
    // Full provider management starts the OMP runtime and probes other providers' quota.
    // Usage only needs the locally configured endpoint and key for the requested provider.
    try {
      return await readFile(resolveOmpModelsConfigPath(this.getEnv?.()), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    }
  }

  async listUsage(options?: {
    providerId?: string;
    forceRefresh?: boolean;
  }): Promise<ProviderUsageListResult> {
    const nowMs = this.now();
    const scope = options?.providerId?.toLowerCase();
    const fetchers =
      this.fetchers ??
      createProviderUsageFetchers(
        {
          logger: this.logger,
          fetch: this.fetchApi,
          fetchForProvider: this.fetchForProvider,
          getProxyPolicy: this.getProxyPolicy,
          env: this.getEnv?.(),
        },
        scope,
      );
    for (const [id, entry] of this.cache) {
      if (!entry.pending && nowMs - entry.fetchedAtMs >= this.cacheTtlMs) this.cache.delete(id);
    }
    const reads: Promise<ProviderUsage>[] = [];
    let fetchedAtMs: number | undefined;
    for (const fetcher of fetchers) {
      if (scope && !matchesUsageScope(fetcher.providerId.toLowerCase(), scope)) continue;
      const cached = this.readUsage(fetcher, nowMs, options?.forceRefresh === true);
      fetchedAtMs = Math.max(fetchedAtMs ?? cached.fetchedAtMs, cached.fetchedAtMs);
      reads.push(cached.result);
    }
    return {
      fetchedAt: new Date(fetchedAtMs ?? nowMs).toISOString(),
      providers: await Promise.all(reads),
    };
  }

  async fetchCustomUsage(
    options: Omit<CustomQuotaProviderOptions, "logger" | "fetch">,
  ): Promise<ProviderUsage> {
    const fetch = this.fetchForProvider?.(options.providerId) ?? this.fetchApi;
    const fetcher = isZhipuProviderBaseUrl(options.baseUrl)
      ? new ZhipuQuotaProvider({ ...options, logger: this.logger, fetch })
      : new CustomQuotaProvider({ ...options, logger: this.logger, fetch });
    try {
      if (new URL(options.baseUrl).origin === "https://api.openai.com") {
        // Model-call keys cannot query official balances. Admin usage/costs
        // endpoints require separate credentials and do not provide a balance.
        return {
          ...unavailableUsage(fetcher),
          unsupportedReason: "openai_balance_credentials",
        };
      }
      return await fetcher.fetchUsage();
    } catch {
      // Do not propagate fetch/parse errors: their messages can contain credentials.
      this.logger.debug({ providerId: fetcher.providerId }, "Provider usage fetch failed");
      return unavailableUsage({
        providerId: fetcher.providerId,
        displayName: fetcher.displayName,
        error: isZhipuProviderBaseUrl(options.baseUrl)
          ? "Zhipu usage request failed"
          : "Custom provider usage request failed",
      });
    }
  }

  private readUsage(
    fetcher: ProviderUsageFetcher,
    nowMs: number,
    forceRefresh: boolean,
  ): CachedUsage {
    const { providerId } = fetcher;
    const cached = this.cache.get(providerId);
    if (cached && (!forceRefresh || (cached.pending && cached.forced))) return cached;

    // Publish the new entry before completion. A force refresh or invalidation can
    // detach it; an old flight still resolves for its callers but cannot replace the entry.
    const entry: CachedUsage = {
      fetchedAtMs: nowMs,
      pending: true,
      forced: forceRefresh,
      result: this.fetchBuiltInUsage(fetcher).finally(() => {
        entry.pending = false;
      }),
    };
    this.cache.set(providerId, entry);
    return entry;
  }

  private async fetchBuiltInUsage(fetcher: ProviderUsageFetcher): Promise<ProviderUsage> {
    try {
      return await fetcher.fetchUsage();
    } catch (error) {
      this.logger.debug({ providerId: fetcher.providerId }, "Provider usage fetch failed");
      return unavailableUsage({
        providerId: fetcher.providerId,
        displayName: fetcher.displayName,
        error: error instanceof ZhipuQuotaError ? error.message : "Provider usage request failed",
      });
    }
  }
}
