import type { ProxyPolicy } from "@omp-desktop/protocol/provider-config";
import type { Logger } from "pino";
import type { ProviderUsage } from "../../server/messages.js";

export type ProviderApiFetch = typeof fetch;

export interface ProviderUsageFetcher {
  readonly providerId: string;
  readonly displayName: string;
  fetchUsage(): Promise<ProviderUsage>;
}

export interface ProviderUsageFetcherFactoryOptions {
  logger: Logger;
  fetch?: ProviderApiFetch;
  fetchForProvider?: (provider: string) => ProviderApiFetch;
  getProxyPolicy?: () => ProxyPolicy | undefined;
  env?: NodeJS.ProcessEnv;
}
