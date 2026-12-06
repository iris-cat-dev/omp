import {
  ANTIGRAVITY_USAGE_PROVIDER_ID,
  AntigravityQuotaProvider,
} from "./providers/antigravity.js";
import { createStoredCursorQuotaProviders } from "./providers/cursor.js";
import { createStoredZhipuQuotaProviders } from "./providers/zhipu.js";
import type { ProviderUsageFetcher, ProviderUsageFetcherFactoryOptions } from "./provider.js";

function isUsageFamily(id: string, family: string): boolean {
  return id === family || id.startsWith(`${family}:`);
}

export function matchesUsageScope(id: string, scope: string): boolean {
  return scope === "cursor" || scope === "zhipu-coding-plan"
    ? isUsageFamily(id, scope)
    : id === scope;
}

export function isStandaloneUsageScope(scope: string): boolean {
  return scope === ANTIGRAVITY_USAGE_PROVIDER_ID || isUsageFamily(scope, "cursor");
}

export function createProviderUsageFetchers(
  options: ProviderUsageFetcherFactoryOptions,
  scope?: string,
): ProviderUsageFetcher[] {
  const fetchers: ProviderUsageFetcher[] = [];
  if (!scope || isUsageFamily(scope, "cursor")) {
    fetchers.push(
      ...createStoredCursorQuotaProviders({
        ...options,
        fetch: options.fetchForProvider?.("cursor") ?? options.fetch,
      }),
    );
  }
  if (!scope || isUsageFamily(scope, "zhipu-coding-plan")) {
    fetchers.push(...createStoredZhipuQuotaProviders(options));
  }
  if (!scope || scope === ANTIGRAVITY_USAGE_PROVIDER_ID) {
    fetchers.push(new AntigravityQuotaProvider(options.getProxyPolicy));
  }
  return fetchers;
}
