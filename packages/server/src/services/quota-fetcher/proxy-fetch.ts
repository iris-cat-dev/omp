import type { Agent, Dispatcher, ProxyAgent } from "undici";
import type { ProxyPolicy, ProxyRoute } from "@omp-desktop/protocol/provider-config";

const MAX_DISPATCHERS = 64;

export class ServerProxyStrictError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ServerProxyStrictError";
  }
}

interface UndiciAgentConstructors {
  Agent: typeof Agent;
  ProxyAgent: typeof ProxyAgent;
}

let undiciAgentsPromise: Promise<UndiciAgentConstructors> | null = null;
function loadUndiciModule(): Promise<UndiciAgentConstructors> {
  // Cold-start deferral: keep undici Agent/ProxyAgent off daemon boot until an outbound proxied request runs.
  if (!undiciAgentsPromise) {
    undiciAgentsPromise = import("undici").then((mod) => ({
      Agent: mod.Agent,
      ProxyAgent: mod.ProxyAgent,
    }));
  }
  return undiciAgentsPromise;
}

interface ProxyFetchOptions {
  getProxyPolicy(): ProxyPolicy | undefined;
  fetch?: typeof fetch;
}

interface ProxyFetchScope {
  provider?: string;
  accountKey?: string;
}

export interface ManagedProxyFetch {
  forRoute(provider?: string, accountKey?: string): typeof fetch;
  evict(scope?: ProxyFetchScope): void;
}

function closeDispatcherQuietly(dispatcher: Dispatcher): void {
  try {
    void dispatcher.close().catch(() => undefined);
  } catch {
    // Ignore close errors during teardown.
  }
}

export function resolveProxyRouteForPolicy(
  policy: ProxyPolicy | undefined,
  provider?: string,
  accountKey?: string,
): ProxyRoute | undefined {
  if (!policy?.enabled) return undefined;
  if (accountKey && policy.accounts) {
    if (Object.hasOwn(policy.accounts, accountKey)) {
      return policy.accounts[accountKey];
    }
    if (provider) {
      const qualified = `${provider}:${accountKey}`;
      if (Object.hasOwn(policy.accounts, qualified)) {
        return policy.accounts[qualified];
      }
    }
  }
  return (
    (provider && policy.providers && Object.hasOwn(policy.providers, provider)
      ? policy.providers[provider]
      : undefined) ?? policy.default
  );
}

export function resolveProxyUrlForPolicy(
  policy: ProxyPolicy | undefined,
  provider?: string,
  accountKey?: string,
): string | undefined {
  const route = resolveProxyRouteForPolicy(policy, provider, accountKey);
  return route?.mode === "proxy" ? route.url : undefined;
}

/** Create a proxy-aware fetch with isolated per-account undici dispatchers and strict fail-closed handling. */
export function createManagedProxyFetch(options: ProxyFetchOptions): ManagedProxyFetch {
  const fetchApi = options.fetch ?? fetch;
  const dispatchers = new Map<string, ProxyFetchScope & { dispatcher: Dispatcher }>();

  const evict = (scope: ProxyFetchScope = {}): void => {
    for (const [key, entry] of dispatchers) {
      if (
        (scope.provider === undefined || entry.provider === scope.provider) &&
        (scope.accountKey === undefined || entry.accountKey === scope.accountKey)
      ) {
        dispatchers.delete(key);
        closeDispatcherQuietly(entry.dispatcher);
      }
    }
  };

  const forRoute: ManagedProxyFetch["forRoute"] = (provider, accountKey) => async (input, init) => {
    const { Agent, ProxyAgent } = await loadUndiciModule();
    const policy = options.getProxyPolicy();
    const strict = Boolean(policy?.enabled && policy.strictMode !== false);
    const route = resolveProxyRouteForPolicy(policy, provider, accountKey);
    let url: URL;
    try {
      url = new URL(input instanceof Request ? input.url : input.toString());
    } catch (error) {
      if (strict && route?.mode === "proxy") {
        throw new ServerProxyStrictError(
          `Strict proxy mode refused request with invalid target URL: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      throw error;
    }
    const bypass = isLocalHost(url.hostname) || matchesNoProxy(url, policy?.noProxy ?? []);
    const proxyUrl = policy?.enabled && route?.mode === "proxy" && !bypass ? route.url : "";
    const cacheKey = `${provider ?? ""}\0${accountKey ?? ""}\0${proxyUrl}`;
    let entry = dispatchers.get(cacheKey);
    if (entry) {
      dispatchers.delete(cacheKey);
      dispatchers.set(cacheKey, entry);
    } else {
      let dispatcher: Dispatcher;
      try {
        if (proxyUrl) {
          dispatcher = accountKey
            ? new ProxyAgent({
                uri: proxyUrl,
                requestTls: { maxCachedSessions: 0 },
                proxyTls: { maxCachedSessions: 0 },
              })
            : new ProxyAgent(proxyUrl);
        } else {
          dispatcher = accountKey
            ? new Agent({ connect: { maxCachedSessions: 0 } })
            : new Agent();
        }
      } catch (error) {
        if (strict && proxyUrl) {
          throw new ServerProxyStrictError(
            `Strict proxy mode failed to create proxy dispatcher: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          );
        }
        throw error;
      }
      entry = { dispatcher, provider, accountKey };
      dispatchers.set(cacheKey, entry);
      while (dispatchers.size > MAX_DISPATCHERS) {
        const oldestKey = dispatchers.keys().next().value;
        if (oldestKey === undefined) break;
        const oldest = dispatchers.get(oldestKey);
        dispatchers.delete(oldestKey);
        if (oldest) closeDispatcherQuietly(oldest.dispatcher);
      }
    }
    return fetchApi(input, { ...init, dispatcher: entry.dispatcher } as RequestInit);
  };

  return { forRoute, evict };
}

/** Every request resolves the current policy; direct routing never inherits proxy environment variables. */
export function createProxyFetch(options: ProxyFetchOptions & ProxyFetchScope): typeof fetch {
  return createManagedProxyFetch(options).forRoute(options.provider, options.accountKey);
}

function isLocalHost(host: string): boolean {
  const ip = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (ip === "localhost" || ip.endsWith(".localhost") || ip === "metadata.google.internal") return true;
  if (ip === "::" || ip === "::1" || /^fe[89ab][0-9a-f]:|^f[cd][0-9a-f]{2}:/u.test(ip)) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/u.exec(ip);
  if (!ipv4) return false;
  const a = Number(ipv4[1]);
  const b = Number(ipv4[2]);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
    (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

function matchesNoProxy(url: URL, rules: readonly string[]): boolean {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return rules.some((rule) => {
    const value = rule.trim().toLowerCase();
    if (value === "*") return true;
    const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/u.exec(value);
    if (!match || (match[2] && match[2] !== port)) return false;
    const target = match[1].replace(/^\[|\]$/g, "").replace(/^\./u, "");
    return host === target || host.endsWith(`.${target}`);
  });
}
