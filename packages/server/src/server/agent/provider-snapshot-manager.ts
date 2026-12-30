import { EventEmitter } from "node:events";
import equal from "fast-deep-equal";

import type { Logger } from "pino";
import type {
  OmpMemorySettingsPatch,
  OmpProviderLoginCompletedMessage,
} from "@omp-desktop/protocol/messages";
import type { OmpStatsRange, OmpStatsResult } from "@omp-desktop/protocol/omp-stats";

import { withTimeout } from "../../utils/promise-timeout.js";
import {
  filterSelectableAgentModels,
  type AgentClient,
  type AgentCreateConfigParent,
  type AgentMode,
  type AgentModelDefinition,
  type AgentProvider,
  type OmpProviderManagement,
  type ProviderSnapshotEntry,
} from "./agent-sdk-types.js";
import {
  raceProviderRefreshAbort,
  runProviderRefreshWithDeadline,
} from "./provider-refresh-deadline.js";
import type { ManagedAgent } from "./agent-manager.js";
import type { WorkspaceGitService } from "../workspace-git-service.js";
import type { ManagedProcessRegistry } from "../managed-processes/managed-processes.js";
import {
  mergeRuntimeSettings,
  toRuntimeSettings,
  type AgentProviderRuntimeSettingsMap,
  type ProviderOverride,
} from "./provider-launch-config.js";
import {
  buildProviderRegistry,
  shutdownAgentClients,
  type ProviderDefinition,
} from "./provider-registry.js";
import { BUILTIN_PROVIDER_IDS } from "@omp-desktop/protocol/provider-manifest";
import { applyMutableProviderConfigToOverrides } from "../daemon-config-store.js";
import {
  formatProviderDiagnostic,
  formatProviderDiagnosticError,
} from "./providers/diagnostic-utils.js";
import type { MutableDaemonConfig } from "../daemon-config-store.js";
import type { LocalModelBridge } from "../local-model-bridge.js";
import type {
  OmpLocalModelGateway,
  OmpLocalModelGatewayOptions,
} from "./providers/omp/local-model-gateway.js";
import type {
  HubExecutionAgentValidationIssue,
  OmpCustomProviderInput,
} from "@omp-desktop/protocol/messages";
import {
  type AgentConfigurationValidationInput,
  validateAgentConfigurationAgainstProvider,
} from "./agent-configuration-validator.js";

const DEFAULT_REFRESH_TIMEOUT_MS = 120_000;
const MAX_REFRESH_TIMEOUT_MS = 2_147_483_647;
const DEFAULT_DIAGNOSTIC_TIMEOUT_MS = 120_000;
const REFRESH_TIMEOUT_ENV_VAR = "PASEO_PROVIDER_REFRESH_TIMEOUT_MS";
export const GLOBAL_PROVIDER_SNAPSHOT_KEY = "omp-desktop:global";

// OMP model discovery can be slow on a cold start. Operators can raise the
// ceiling through the environment without rebuilding.
function resolveRefreshTimeoutMs(option: number | undefined): number {
  if (
    typeof option === "number" &&
    Number.isSafeInteger(option) &&
    option > 0 &&
    option <= MAX_REFRESH_TIMEOUT_MS
  ) {
    return option;
  }
  const fromEnv = process.env[REFRESH_TIMEOUT_ENV_VAR];
  if (fromEnv) {
    // Number() handles scientific notation (e.g. "6e4") which parseInt would silently truncate.
    const parsed = Number(fromEnv);
    if (Number.isSafeInteger(parsed) && parsed > 0 && parsed <= MAX_REFRESH_TIMEOUT_MS) {
      return parsed;
    }
  }
  return DEFAULT_REFRESH_TIMEOUT_MS;
}

function resolveDiagnosticTimeoutMs(option: number | undefined, refreshTimeoutMs: number): number {
  if (typeof option === "number" && Number.isFinite(option) && option > 0) {
    return option;
  }
  return Math.max(refreshTimeoutMs, DEFAULT_DIAGNOSTIC_TIMEOUT_MS);
}

function omitProviderOverrides(
  overrides: Record<string, ProviderOverride> | undefined,
  providers: readonly string[],
): Record<string, ProviderOverride> | undefined {
  if (!overrides || providers.length === 0) return overrides;
  const nextOverrides = { ...overrides };
  for (const provider of providers) delete nextOverrides[provider];
  return Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined;
}

type ProviderSnapshotChangeListener = (entries: ProviderSnapshotEntry[], cwd: string) => void;

export interface ProviderSnapshotManagerOptions {
  logger: Logger;
  runtimeSettings?: AgentProviderRuntimeSettingsMap;
  providerOverrides?: Record<string, ProviderOverride>;
  workspaceGitService?: Pick<WorkspaceGitService, "resolveRepoRoot">;
  managedProcesses?: ManagedProcessRegistry;
  isDev?: boolean;
  desktopConfigDir?: string;
  localModelBridge?: LocalModelBridge;
  extraClients?: Partial<Record<AgentProvider, AgentClient>>;
  refreshTimeoutMs?: number;
  diagnosticTimeoutMs?: number;
}

interface ProviderSnapshotRefreshOptions {
  providers?: AgentProvider[];
}

interface ProviderSnapshotWarmUpOptions {
  providers?: AgentProvider[];
}

interface ProviderSnapshotReadOptions {
  providers?: AgentProvider[];
  wait?: boolean;
}

interface ApplyMutableProviderConfigOptions {
  removeProviders?: readonly string[];
  replace?: boolean;
}

export interface StagedMutableProviderConfig {
  agentManagerState: AgentManagerProviderState;
  publish(): void;
  rollback(): void;
}

interface ProviderSnapshotProviderOptions {
  provider: AgentProvider;
  wait?: boolean;
}

export interface ResolveProviderCreateConfigOptions {
  provider: AgentProvider;
  requestedMode: string | undefined;
  featureValues: Record<string, unknown> | undefined;
  parent: ManagedAgent | null;
  unattended: boolean;
}

export interface ResolvedProviderCreateConfig {
  modeId: string | undefined;
  featureValues: Record<string, unknown> | undefined;
}

interface ResolveDefaultModelOptions {
  provider: AgentProvider;
  requestedModel?: string | null;
}

export interface ProviderDiagnosticResult {
  provider: AgentProvider;
  diagnostic: string;
}

export interface AgentManagerProviderState {
  providerDefinitions: Partial<
    Record<
      AgentProvider,
      Pick<
        ProviderDefinition,
        "enabled" | "derivedFromProviderId" | "validateOptions" | "applyOptions" | "applyToolPolicy"
      >
    >
  >;
  clients: Partial<Record<AgentProvider, AgentClient>>;
}

interface ProviderLoadOptions {
  snapshotCwd: string;
  providers: AgentProvider[];
  catalogScope: ProviderCatalogScope;
  force: boolean;
}
interface ProviderLoad {
  promise: Promise<void>;
}

interface MutableProviderState {
  baseProviderOverrides: Record<string, ProviderOverride> | undefined;
  runtimeSettings: AgentProviderRuntimeSettingsMap | undefined;
  providerOverrides: Record<string, ProviderOverride> | undefined;
  providerRegistry: Record<AgentProvider, ProviderDefinition>;
  providerClients: Record<AgentProvider, AgentClient>;
  snapshots: Map<string, Map<AgentProvider, ProviderSnapshotEntry>>;
  providerLoads: Map<string, Map<AgentProvider, ProviderLoad>>;
}

interface ProviderCatalogScope {
  scope: "global";
}

interface ProviderSnapshotTarget {
  snapshotCwd: string;
  catalogScope: ProviderCatalogScope;
}

export class ProviderSnapshotManager {
  private readonly snapshots = new Map<string, Map<AgentProvider, ProviderSnapshotEntry>>();
  private readonly providerLoads = new Map<string, Map<AgentProvider, ProviderLoad>>();
  private readonly events = new EventEmitter();
  private destroyed = false;
  private refreshTimeoutMs: number;
  private diagnosticTimeoutMs: number;
  private readonly logger: Logger;
  private readonly workspaceGitService?: Pick<WorkspaceGitService, "resolveRepoRoot">;
  private readonly managedProcesses?: ManagedProcessRegistry;
  private readonly isDev: boolean;
  private readonly desktopConfigDir?: string;
  private readonly localModelBridge?: LocalModelBridge;
  private readonly extraClients: Partial<Record<AgentProvider, AgentClient>>;
  private runtimeSettings: AgentProviderRuntimeSettingsMap | undefined;
  private providerOverrides: Record<string, ProviderOverride> | undefined;
  private baseProviderOverrides: Record<string, ProviderOverride> | undefined;
  private providerRegistry: Record<AgentProvider, ProviderDefinition>;
  private providerClients: Record<AgentProvider, AgentClient>;
  private readonly ownedClients = new Set<AgentClient>();
  private readonly catalogUnsubscribers = new Map<AgentClient, () => void>();
  private ompProviderManagementRead: Promise<OmpProviderManagement> | null = null;
  private proxyPolicyUpdates: Promise<void> = Promise.resolve();

  constructor(options: ProviderSnapshotManagerOptions) {
    this.logger = options.logger;
    this.workspaceGitService = options.workspaceGitService;
    this.managedProcesses = options.managedProcesses;
    this.isDev = options.isDev === true;
    this.desktopConfigDir = options.desktopConfigDir;
    this.localModelBridge = options.localModelBridge;
    this.extraClients = options.extraClients ?? {};
    this.runtimeSettings = options.runtimeSettings;
    this.providerOverrides = options.providerOverrides;
    this.baseProviderOverrides = options.providerOverrides;
    this.refreshTimeoutMs = resolveRefreshTimeoutMs(options.refreshTimeoutMs);
    this.diagnosticTimeoutMs = resolveDiagnosticTimeoutMs(
      options.diagnosticTimeoutMs,
      this.refreshTimeoutMs,
    );
    this.providerRegistry = this.buildRegistry();
    this.providerClients = { ...this.extraClients } as Record<AgentProvider, AgentClient>;
    for (const [provider, client] of Object.entries(this.providerClients)) {
      this.ownedClients.add(client);
      this.subscribeClientCatalogUpdates(provider, client);
    }
  }

  getSnapshot(): ProviderSnapshotEntry[] {
    const target = createGlobalSnapshotTarget();
    return this.getSnapshotForTarget(target);
  }

  /** Read the current global entry without initializing or warming the catalog. */
  getCachedProvider(provider: AgentProvider): ProviderSnapshotEntry | undefined {
    return this.snapshots.get(GLOBAL_PROVIDER_SNAPSHOT_KEY)?.get(provider);
  }

  async refreshSettingsSnapshot(options: ProviderSnapshotRefreshOptions = {}): Promise<void> {
    const target = createGlobalSnapshotTarget();
    const homeCwd = target.snapshotCwd;
    const providers = this.resolveRefreshProviders(options.providers);
    const providersToRefresh = providers ?? this.getProviderIds();

    this.clearCachedProviders(providers);
    this.resetSnapshotToLoading(homeCwd, providers, { preserveExisting: false });
    this.emitChange(homeCwd);
    await this.refreshProviders(target, providersToRefresh);
  }

  async warmUpSnapshot(options: ProviderSnapshotWarmUpOptions = {}): Promise<void> {
    const target = createGlobalSnapshotTarget();
    const snapshotCwd = target.snapshotCwd;
    const providers = this.resolveRefreshProviders(options.providers);
    if (options.providers && providers?.length === 0) {
      return;
    }

    const providersToWarm = this.resolveProvidersToWarm(snapshotCwd, providers);
    if (providersToWarm.length === 0) {
      return;
    }
    await this.warmUp(target, providersToWarm);
  }

  listRegisteredProviderIds(): AgentProvider[] {
    return this.getProviderIds();
  }

  hasProvider(provider: AgentProvider): boolean {
    return Object.prototype.hasOwnProperty.call(this.providerRegistry, provider);
  }

  getProviderLabel(provider: AgentProvider): string {
    return this.providerRegistry[provider]?.label ?? provider;
  }

  getOmpRuntimeSettings() {
    return mergeRuntimeSettings(
      this.runtimeSettings?.omp,
      toRuntimeSettings(this.providerOverrides?.omp),
    );
  }

  getAgentManagerProviderState(): AgentManagerProviderState {
    const providerDefinitions: AgentManagerProviderState["providerDefinitions"] = {};
    const clients: AgentManagerProviderState["clients"] = {};
    for (const [provider, definition] of Object.entries(this.providerRegistry)) {
      providerDefinitions[provider] = {
        enabled: definition.enabled,
        derivedFromProviderId: definition.derivedFromProviderId,
        validateOptions: definition.validateOptions,
        applyOptions: definition.applyOptions,
        applyToolPolicy: definition.applyToolPolicy,
      };
      if (definition.enabled) {
        clients[provider] = this.ensureClient(provider, definition);
      }
    }
    for (const [provider, client] of Object.entries(this.extraClients)) {
      if (client) {
        clients[provider] = client;
      }
    }
    return { providerDefinitions, clients };
  }

  private ensureClient(provider: AgentProvider, definition: ProviderDefinition): AgentClient {
    const existing = this.providerClients[provider];
    if (existing) {
      this.subscribeClientCatalogUpdates(provider, existing);
      return existing;
    }
    const client = definition.createClient(this.logger);
    this.providerClients[provider] = client;
    this.ownedClients.add(client);
    this.subscribeClientCatalogUpdates(provider, client);
    return client;
  }

  private subscribeClientCatalogUpdates(provider: AgentProvider, client: AgentClient): void {
    if (!client.onCatalogUpdated || this.catalogUnsubscribers.has(client)) {
      return;
    }
    const unsubscribe = client.onCatalogUpdated((catalog) => {
      if (this.destroyed || this.providerClients[provider] !== client) {
        return;
      }
      const definition = this.providerRegistry[provider];
      if (!definition?.enabled) {
        return;
      }
      const snapshot = this.getOrCreateSnapshot(GLOBAL_PROVIDER_SNAPSHOT_KEY);
      snapshot.set(provider, {
        provider,
        source: this.getProviderSource(provider),
        label: definition.label,
        description: definition.description,
        defaultModeId:
          catalog.defaultModeId === undefined ? definition.defaultModeId : catalog.defaultModeId,
        status: "ready",
        enabled: true,
        models: catalog.models,
        modes: catalog.modes,
        fetchedAt: new Date().toISOString(),
      });
      this.emitChange(GLOBAL_PROVIDER_SNAPSHOT_KEY);
    });
    this.catalogUnsubscribers.set(client, unsubscribe);
  }

  async listProviders(input: ProviderSnapshotReadOptions = {}): Promise<ProviderSnapshotEntry[]> {
    const target = createGlobalSnapshotTarget();
    if (input.wait) {
      await this.warmUpSnapshot({ providers: input.providers });
    }
    const providerFilter = input.providers ? new Set(input.providers) : null;
    const entries = this.getSnapshotForTarget(target);
    return providerFilter ? entries.filter((entry) => providerFilter.has(entry.provider)) : entries;
  }

  async getProvider(input: ProviderSnapshotProviderOptions): Promise<ProviderSnapshotEntry> {
    const entry = (await this.listProviders({ ...input, providers: [input.provider] })).find(
      (candidate) => candidate.provider === input.provider,
    );
    if (!entry) {
      throw new Error(`Provider ${input.provider} is not configured`);
    }
    return entry;
  }

  async validateAgentConfiguration(
    input: AgentConfigurationValidationInput,
  ): Promise<HubExecutionAgentValidationIssue[]> {
    if (!this.hasProvider(input.provider)) {
      return [
        {
          path: ["provider"],
          message: `Provider '${input.provider}' is not configured`,
        },
      ];
    }

    const provider = await this.getProvider({
      provider: input.provider,
      wait: true,
    });
    if (!provider.enabled) {
      return [{ path: ["provider"], message: `Provider '${input.provider}' is disabled` }];
    }
    if (provider.status !== "ready") {
      return [
        {
          path: ["provider"],
          message:
            provider.status === "error" && provider.error
              ? provider.error
              : `Provider '${input.provider}' is not available`,
        },
      ];
    }

    const definition = this.requireProvider(input.provider);
    return validateAgentConfigurationAgainstProvider({
      input,
      provider,
      validateOptions: definition.validateOptions,
    });
  }

  async listModels(input: ProviderSnapshotProviderOptions): Promise<AgentModelDefinition[]> {
    const entry = await this.getReadyProvider(input);
    return filterSelectableAgentModels(entry.models);
  }

  async listModes(input: ProviderSnapshotProviderOptions): Promise<AgentMode[]> {
    const entry = await this.getReadyProvider(input);
    return entry.modes ?? [];
  }

  async resolveDefaultModel(input: ResolveDefaultModelOptions): Promise<string | undefined> {
    try {
      const trimmed = input.requestedModel?.trim();
      if (trimmed) {
        return trimmed;
      }
      const models = await this.listModels({
        provider: input.provider,
        wait: true,
      });
      const preferred = models.find((model) => model.isDefault) ?? models[0];
      return preferred?.id;
    } catch (error) {
      this.logger.warn({ err: error, provider: input.provider }, "Failed to resolve default model");
      return undefined;
    }
  }

  async resolveCreateConfig(
    input: ResolveProviderCreateConfigOptions,
  ): Promise<ResolvedProviderCreateConfig> {
    const entry = await this.getReadyProvider({
      provider: input.provider,
      wait: true,
    });
    const definition = this.requireProvider(input.provider);
    const parent = input.parent ? this.resolveParent(input.parent) : null;
    return definition.resolveCreateConfig({
      provider: input.provider,
      requestedMode: input.requestedMode,
      featureValues: input.featureValues,
      parent,
      unattended: input.unattended || parent?.isUnattended === true,
      availableModes: entry.modes ?? [],
    });
  }

  async getProviderDiagnostic(provider: AgentProvider): Promise<ProviderDiagnosticResult> {
    const definition = this.providerRegistry[provider];
    if (!definition) {
      return {
        provider,
        diagnostic: formatProviderDiagnostic(provider, [
          { label: "Error", value: `Provider ${provider} is not configured` },
        ]),
      };
    }

    const baseDiagnosticPromise = this.getBaseProviderDiagnostic(provider, definition);
    const snapshotEntryPromise = this.refreshDiagnosticSnapshotEntry(provider, definition);
    const [baseDiagnostic, entry] = await Promise.all([
      baseDiagnosticPromise,
      snapshotEntryPromise,
    ]);

    const modelCount = entry.status === "ready" ? String(entry.models?.length ?? 0) : "—";
    const status = formatProviderStatus(entry);
    const diagnostic = `${baseDiagnostic}\n  Models: ${modelCount}\n  Status: ${status}`;
    return { provider, diagnostic };
  }
  async openLocalModelGateway(
    options?: OmpLocalModelGatewayOptions,
  ): Promise<OmpLocalModelGateway> {
    const definition = this.providerRegistry.omp;
    if (!definition?.enabled) throw new Error("The local OMP provider is disabled");
    const client = this.ensureClient("omp", definition);
    if (!client.openLocalModelGateway)
      throw new Error("Local model forwarding requires an updated daemon");
    return client.openLocalModelGateway(options);
  }

  async getOmpProviderManagement(): Promise<OmpProviderManagement> {
    const definition = this.providerRegistry.omp;
    if (!definition) {
      throw new Error("OMP provider is not configured");
    }
    const client = this.ensureClient("omp", definition);
    if (!client.getOmpProviderManagement) {
      throw new Error("OMP provider management is unavailable");
    }
    if (this.ompProviderManagementRead) {
      return await this.ompProviderManagementRead;
    }
    const read = client.getOmpProviderManagement().then(async (management) => {
      if (!this.destroyed && this.ompProviderManagementRead === read) {
        await this.reconcileOmpModelCatalog(management);
      }
      return management;
    });
    this.ompProviderManagementRead = read;
    try {
      return await read;
    } finally {
      if (this.ompProviderManagementRead === read) {
        this.ompProviderManagementRead = null;
      }
    }
  }

  private async reconcileOmpModelCatalog(management: OmpProviderManagement): Promise<void> {
    const entry = this.snapshots.get(GLOBAL_PROVIDER_SNAPSHOT_KEY)?.get("omp");
    if (
      management.runtimeError ||
      entry?.status !== "ready" ||
      this.localModelBridge?.isEnabled() ||
      (this.providerOverrides?.omp?.models?.length ?? 0) > 0
    ) {
      return;
    }
    // Management can discover models after startup cached a bundled fallback.
    // Reload the full catalog so pickers receive native capabilities, not just names.
    const publishedIds = new Set(entry.models?.map((model) => model.id));
    const hasMissingModels = management.providerModels.some((provider) =>
      provider.models?.some((model) => !publishedIds.has(`${provider.id}/${model.id}`)),
    );
    if (hasMissingModels) {
      await this.refreshProviders(createGlobalSnapshotTarget(), ["omp"]);
    }
  }

  async getOmpStats(range: OmpStatsRange): Promise<OmpStatsResult> {
    const definition = this.providerRegistry.omp;
    if (definition?.enabled) {
      const client = this.ensureClient("omp", definition);
      if (client.getOmpStats) return client.getOmpStats(range);
    }
    return {
      status: "unavailable",
      reason: "provider_unavailable",
      range,
      fetchedAt: new Date().toISOString(),
      source: "omp_stats_db",
      scope: { kind: "host_profile", profile: "default" },
    };
  }

  async consumeOmpCodexResetCredit(
    credentialId: number,
    creditId: string,
    redeemRequestId: string,
  ) {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.consumeOmpCodexResetCredit) {
      throw new Error("Codex reset card consumption is unavailable");
    }
    try {
      return await client.consumeOmpCodexResetCredit(credentialId, creditId, redeemRequestId);
    } finally {
      // A read begun before the mutation cannot satisfy the subsequent refresh,
      // including when the POST outcome is uncertain.
      this.ompProviderManagementRead = null;
    }
  }

  async consumeOmpClaudeLimitReset(credentialId: number, grantId: string, redeemRequestId: string) {
    try {
      const definition = this.providerRegistry.omp;
      if (!definition) throw new Error("OMP provider is not configured");
      const client = this.ensureClient("omp", definition);
      if (!client.consumeOmpClaudeLimitReset) {
        throw new Error("Claude limit reset consumption is unavailable");
      }
      return await client.consumeOmpClaudeLimitReset(credentialId, grantId, redeemRequestId);
    } finally {
      // Even an unconfirmed mutation must detach every read begun before it completed.
      this.ompProviderManagementRead = null;
    }
  }

  async saveOmpProviderConfig(configYaml: string): Promise<OmpProviderManagement> {
    const definition = this.providerRegistry.omp;
    if (!definition) {
      throw new Error("OMP provider is not configured");
    }
    const client = this.ensureClient("omp", definition);
    if (!client.saveOmpProviderConfig) {
      throw new Error("OMP provider configuration is read-only");
    }
    return await client.saveOmpProviderConfig(configYaml);
  }
  async getOmpSubagentSettings() {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.getOmpSubagentSettings) {
      throw new Error("OMP subagent configuration is unavailable");
    }
    return await client.getOmpSubagentSettings();
  }

  async updateOmpSubagentModel(
    agentName: string,
    model: string | null,
    options?: { fastMode?: boolean | "ultrafast" | null },
  ) {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.updateOmpSubagentModel) {
      throw new Error("OMP subagent configuration is read-only");
    }
    return await client.updateOmpSubagentModel(agentName, model, options);
  }
  async updateOmpSubagentSettingsEnabled(enabled: boolean) {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.updateOmpSubagentSettingsEnabled) {
      throw new Error("OMP subagent configuration is read-only");
    }
    return await client.updateOmpSubagentSettingsEnabled(enabled);
  }

  async getOmpCodexResetSettings() {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.getOmpCodexResetSettings) {
      throw new Error("OMP reset-card configuration is unavailable");
    }
    return await client.getOmpCodexResetSettings();
  }

  async updateOmpCodexResetSettings(enabled: boolean) {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.updateOmpCodexResetSettings) {
      throw new Error("OMP reset-card configuration is read-only");
    }
    return await client.updateOmpCodexResetSettings(enabled);
  }

  async getOmpMemorySettings() {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.getOmpMemorySettings) {
      throw new Error("OMP memory configuration is unavailable");
    }
    return await client.getOmpMemorySettings();
  }

  async updateOmpMemorySettings(expectedRevision: string, patch: OmpMemorySettingsPatch) {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.updateOmpMemorySettings) {
      throw new Error("OMP memory configuration is read-only");
    }
    return await client.updateOmpMemorySettings(expectedRevision, patch);
  }

  async updateOmpModelContextWindowOverrides(
    providerId: string,
    overrides: Record<string, number | null>,
  ): Promise<OmpProviderManagement> {
    const definition = this.providerRegistry.omp;
    if (!definition) {
      throw new Error("OMP provider is not configured");
    }
    const client = this.ensureClient("omp", definition);
    if (!client.updateOmpModelContextWindowOverrides) {
      throw new Error("OMP model context-window configuration is read-only");
    }
    return await client.updateOmpModelContextWindowOverrides(providerId, overrides);
  }
  async addOmpProvider(input: OmpCustomProviderInput): Promise<OmpProviderManagement> {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.addOmpProvider) throw new Error("Adding OMP providers is unavailable");
    return await client.addOmpProvider(input);
  }
  async removeOmpProvider(providerId: string): Promise<OmpProviderManagement> {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.removeOmpProvider) throw new Error("Removing OMP providers is unavailable");
    return await client.removeOmpProvider(providerId);
  }

  async getOmpInstallationStatus(options?: { checkForUpdates?: boolean }) {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.getOmpInstallationStatus) throw new Error("OMP installation status is unavailable");
    return await client.getOmpInstallationStatus(options);
  }

  async installOmp(options?: { defer?: boolean }) {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.installOmp) throw new Error("OMP installation is unavailable");
    return await client.installOmp(options);
  }

  async cancelOmpInstall() {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.cancelOmpInstall) throw new Error("Canceling the OMP installation is unavailable");
    return await client.cancelOmpInstall();
  }

  async setOmpProviderApiKey(providerId: string, apiKey: string): Promise<OmpProviderManagement> {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.setOmpProviderApiKey) throw new Error("OMP API key management is unavailable");
    try {
      return await client.setOmpProviderApiKey(providerId, apiKey);
    } finally {
      this.ompProviderManagementRead = null;
    }
  }

  async importOmpCodexRefreshToken(refreshToken: string): Promise<OmpProviderManagement> {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.importOmpCodexRefreshToken) {
      throw new Error("Codex refresh token import is unavailable");
    }
    try {
      return await client.importOmpCodexRefreshToken(refreshToken);
    } finally {
      this.ompProviderManagementRead = null;
    }
  }

  async setOmpCodexAccountPriority(
    credentialId: number,
    priority: number | null,
  ): Promise<OmpProviderManagement> {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.setOmpCodexAccountPriority) {
      throw new Error("Codex account priorities are unavailable");
    }
    try {
      return await client.setOmpCodexAccountPriority(credentialId, priority);
    } finally {
      this.ompProviderManagementRead = null;
    }
  }

  async startOmpProviderLogin(providerId: string) {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.startOmpProviderLogin) throw new Error("OMP login is unavailable");
    return await client.startOmpProviderLogin(providerId, async (flowId) => {
      if (this.destroyed) return;
      this.ompProviderManagementRead = null;
      this.events.emit("ompLoginCompleted", { flowId, providerId });
      await this.refreshSettingsSnapshot({ providers: ["omp"] });
    });
  }

  async finishOmpProviderLogin(flowId: string, input?: string): Promise<OmpProviderManagement> {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.finishOmpProviderLogin) throw new Error("OMP login is unavailable");
    return await client.finishOmpProviderLogin(flowId, input);
  }
  async cancelOmpProviderLogin(flowId: string): Promise<boolean> {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.cancelOmpProviderLogin) throw new Error("Cancelling OMP login is unavailable");
    return await client.cancelOmpProviderLogin(flowId);
  }
  async logoutOmpProvider(
    providerId: string,
    credentialId?: number,
  ): Promise<OmpProviderManagement> {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.logoutOmpProvider) throw new Error("OMP logout is unavailable");
    return await client.logoutOmpProvider(providerId, credentialId);
  }
  async reorderOmpProviderAccounts(
    providerId: string,
    credentialIds: readonly number[],
  ): Promise<OmpProviderManagement> {
    const definition = this.providerRegistry.omp;
    if (!definition) throw new Error("OMP provider is not configured");
    const client = this.ensureClient("omp", definition);
    if (!client.reorderOmpProviderAccounts) {
      throw new Error("OMP account ordering is unavailable");
    }
    return await client.reorderOmpProviderAccounts(providerId, credentialIds);
  }

  async waitForProxyPolicyUpdates(): Promise<void> {
    await this.proxyPolicyUpdates;
  }

  applyMutableProviderConfig(
    mutableProviders: MutableDaemonConfig["providers"] | undefined,
    options: ApplyMutableProviderConfigOptions = {},
  ): AgentManagerProviderState {
    const staged = this.stageMutableProviderConfig(mutableProviders, options);
    try {
      staged.publish();
      return staged.agentManagerState;
    } catch (error) {
      staged.rollback();
      throw error;
    }
  }

  stageMutableProviderConfig(
    mutableProviders: MutableDaemonConfig["providers"] | undefined,
    options: ApplyMutableProviderConfigOptions = {},
  ): StagedMutableProviderConfig {
    const previous = this.captureMutableProviderState();
    const snapshotCwds = Array.from(this.snapshots.keys());
    try {
      if (options.replace) {
        this.baseProviderOverrides = undefined;
        this.runtimeSettings = undefined;
      } else {
        this.baseProviderOverrides = omitProviderOverrides(
          this.baseProviderOverrides,
          options.removeProviders ?? [],
        );
      }
      this.providerOverrides = applyMutableProviderConfigToOverrides(
        this.baseProviderOverrides,
        mutableProviders,
      );
      // The mutable config is the complete provider source after startup. Keeping
      // startup-derived runtime settings here would retain removed command/env fields.
      if (options.replace) this.runtimeSettings = undefined;
      this.providerRegistry = this.buildRegistry();
      this.providerClients = { ...this.extraClients } as Record<AgentProvider, AgentClient>;
      for (const [provider, client] of Object.entries(previous.providerClients)) {
        const { proxyPolicy: _before, ...before } = previous.providerOverrides?.[provider] ?? {};
        const { proxyPolicy: _after, ...after } = this.providerOverrides?.[provider] ?? {};
        if (this.providerRegistry[provider] && equal(before, after)) {
          this.providerClients[provider] = client;
        }
      }

      for (const cwd of this.snapshots.keys()) {
        this.providerLoads.delete(cwd);
        this.snapshots.set(cwd, this.reconcileSnapshotForRegistry(cwd));
      }

      return {
        agentManagerState: this.getAgentManagerProviderState(),
        publish: () => {
          const clients = new Set([...this.ownedClients, ...Object.values(this.providerClients)]);
          const policies = this.providerOverrides;
          const hostPolicy = policies?.omp?.proxyPolicy ?? this.runtimeSettings?.omp?.proxyPolicy;
          this.proxyPolicyUpdates = this.proxyPolicyUpdates
            .catch(() => undefined)
            .then(async () => {
              await Promise.all(
                Array.from(clients, async (client) => {
                  if (!client.setDefaultProxyPolicy) return;
                  const policy =
                    client.provider === "antigravity"
                      ? hostPolicy
                      : (policies?.[client.provider]?.proxyPolicy ?? policies?.omp?.proxyPolicy);
                  await client.setDefaultProxyPolicy(policy ?? { enabled: false });
                }),
              );
              return undefined;
            });
          // Errors stay observable by the mutation response and do not become unhandled rejections.
          void this.proxyPolicyUpdates.catch((error) =>
            this.logger.error({ error }, "Failed to apply proxy policy"),
          );
          for (const cwd of snapshotCwds) {
            this.emitChange(cwd);
            const target = createGlobalSnapshotTarget();
            const providers = this.resolveProvidersToWarm(cwd);
            if (providers.length > 0) void this.warmUp(target, providers);
          }
        },
        rollback: () => this.restoreMutableProviderState(previous),
      };
    } catch (error) {
      this.restoreMutableProviderState(previous);
      throw error;
    }
  }

  private captureMutableProviderState(): MutableProviderState {
    return {
      baseProviderOverrides: this.baseProviderOverrides,
      runtimeSettings: this.runtimeSettings,
      providerOverrides: this.providerOverrides,
      providerRegistry: this.providerRegistry,
      providerClients: this.providerClients,
      // Preserve the inner map identities: in-flight refreshes close over them.
      // Staging replaces active maps instead of mutating these originals.
      snapshots: new Map(this.snapshots),
      providerLoads: new Map(this.providerLoads),
    };
  }

  private restoreMutableProviderState(previous: MutableProviderState): void {
    this.baseProviderOverrides = previous.baseProviderOverrides;
    this.runtimeSettings = previous.runtimeSettings;
    this.providerOverrides = previous.providerOverrides;
    this.providerRegistry = previous.providerRegistry;
    this.providerClients = previous.providerClients;
    this.snapshots.clear();
    for (const [cwd, entries] of previous.snapshots) this.snapshots.set(cwd, entries);
    this.providerLoads.clear();
    for (const [cwd, loads] of previous.providerLoads) this.providerLoads.set(cwd, loads);
  }

  setRefreshTimeoutMs(refreshTimeoutMs: number | undefined): void {
    this.refreshTimeoutMs = resolveRefreshTimeoutMs(refreshTimeoutMs);
    this.diagnosticTimeoutMs = resolveDiagnosticTimeoutMs(undefined, this.refreshTimeoutMs);
  }

  on(event: "change", listener: ProviderSnapshotChangeListener): this {
    this.events.on(event, listener);
    return this;
  }

  off(event: "change", listener: ProviderSnapshotChangeListener): this {
    this.events.off(event, listener);
    return this;
  }

  onOmpProviderLoginCompleted(
    listener: (flow: OmpProviderLoginCompletedMessage["payload"]) => void,
  ): () => void {
    this.events.on("ompLoginCompleted", listener);
    return () => this.events.off("ompLoginCompleted", listener);
  }

  async shutdown(): Promise<void> {
    // Materialize a client per enabled provider so provider-owned resources
    // (background processes, sockets, etc.) get a chance to release even when
    // a given provider hasn't been touched yet during this daemon's lifetime.
    this.getAgentManagerProviderState();
    await shutdownAgentClients(this.ownedClients, this.logger);
  }

  destroy(): void {
    this.destroyed = true;
    for (const unsubscribe of this.catalogUnsubscribers.values()) {
      unsubscribe();
    }
    this.catalogUnsubscribers.clear();
    this.events.removeAllListeners();
    this.snapshots.clear();
    this.providerLoads.clear();
  }

  private buildRegistry(): Record<AgentProvider, ProviderDefinition> {
    const registry = buildProviderRegistry(this.logger, {
      runtimeSettings: this.runtimeSettings,
      providerOverrides: this.providerOverrides,
      workspaceGitService: this.workspaceGitService,
      managedProcesses: this.managedProcesses,
      isDev: this.isDev,
      desktopConfigDir: this.desktopConfigDir,
      localModelBridge: this.localModelBridge,
    });

    for (const [provider, client] of Object.entries(this.extraClients) as Array<
      [AgentProvider, AgentClient]
    >) {
      const definition = registry[provider];
      if (!definition) continue;
      registry[provider] = {
        ...definition,
        createClient: () => client,
        resolveCreateConfig:
          client.resolveCreateConfig?.bind(client) ?? definition.resolveCreateConfig,
        isCreateConfigUnattended:
          client.isCreateConfigUnattended?.bind(client) ?? definition.isCreateConfigUnattended,
        fetchCatalog: (options, _client, context) => client.fetchCatalog(options, context),
      };
    }

    return registry;
  }

  private resolveParent(parent: ManagedAgent): AgentCreateConfigParent {
    const definition = this.requireProvider(parent.provider);
    return {
      provider: parent.provider,
      modeId: parent.currentModeId,
      isUnattended: definition.isCreateConfigUnattended({
        modeId: parent.currentModeId,
        config: parent.config,
        features: parent.features,
        availableModes: parent.availableModes ?? definition.modes ?? [],
      }),
    };
  }

  private getSnapshotForTarget(target: ProviderSnapshotTarget): ProviderSnapshotEntry[] {
    const providersToWarm = this.resolveProvidersToWarm(target.snapshotCwd);
    if (providersToWarm.length > 0) {
      void this.warmUp(target, providersToWarm);
    }
    return entriesToArray(this.getOrCreateSnapshot(target.snapshotCwd));
  }

  private async getReadyProvider(
    input: ProviderSnapshotProviderOptions,
  ): Promise<ProviderSnapshotEntry> {
    const entry = await this.getProvider(input);
    if (!entry.enabled) {
      throw new Error(`Provider '${entry.provider}' is disabled`);
    }
    if (entry.status === "ready") {
      return entry;
    }
    if (entry.status === "error") {
      throw new Error(entry.error ?? `Failed to load provider '${entry.provider}'`);
    }
    throw new Error(`Provider '${entry.provider}' is not available`);
  }

  private requireProvider(provider: AgentProvider): ProviderDefinition {
    const definition = this.providerRegistry[provider];
    if (!definition) {
      throw new Error(`Provider ${provider} is not configured`);
    }
    return definition;
  }

  private async refreshDiagnosticSnapshotEntry(
    provider: AgentProvider,
    definition: ProviderDefinition,
  ): Promise<ProviderSnapshotEntry> {
    try {
      const target = createGlobalSnapshotTarget();
      this.resetSnapshotToLoading(target.snapshotCwd, [provider], { preserveExisting: false });
      this.emitChange(target.snapshotCwd);
      await this.refreshProviders(target, [provider]);
      return await this.getProvider({ provider, wait: false });
    } catch (error) {
      return {
        provider,
        status: "error",
        enabled: definition.enabled,
        source: this.getProviderSource(provider),
        label: definition.label,
        description: definition.description,
        defaultModeId: definition.defaultModeId,
        error: toErrorMessage(error),
      };
    }
  }

  private async getBaseProviderDiagnostic(
    provider: AgentProvider,
    definition: ProviderDefinition,
  ): Promise<string> {
    try {
      const client = this.ensureClient(provider, definition);
      if (client.getDiagnostic) {
        return (
          await withTimeout(
            client.getDiagnostic(),
            this.diagnosticTimeoutMs,
            `Timed out collecting ${definition.label ?? provider} diagnostic after ${
              this.diagnosticTimeoutMs
            }ms`,
          )
        ).diagnostic;
      }
      return formatProviderDiagnostic(definition.label ?? provider, [
        { label: "Diagnostic", value: "No diagnostic available" },
      ]);
    } catch (error) {
      return formatProviderDiagnosticError(definition.label ?? provider, error);
    }
  }

  private getProviderSource(provider: AgentProvider): ProviderSnapshotEntry["source"] {
    const isBuiltin = BUILTIN_PROVIDER_IDS.includes(provider);
    return !isBuiltin && this.providerOverrides?.[provider]?.extends ? "custom" : "builtin";
  }

  private createLoadingEntries(): Map<AgentProvider, ProviderSnapshotEntry> {
    const entries = new Map<AgentProvider, ProviderSnapshotEntry>();
    for (const provider of this.getProviderIds()) {
      const definition = this.providerRegistry[provider];
      entries.set(provider, {
        provider,
        status: "loading",
        enabled: definition?.enabled ?? true,
        source: this.getProviderSource(provider),
        label: definition?.label,
        description: definition?.description,
        defaultModeId: definition?.defaultModeId ?? null,
      });
    }
    return entries;
  }

  private reconcileSnapshotForRegistry(cwd: string): Map<AgentProvider, ProviderSnapshotEntry> {
    const existing = this.snapshots.get(cwd);
    const entries = new Map<AgentProvider, ProviderSnapshotEntry>();

    for (const provider of this.getProviderIds()) {
      const definition = this.providerRegistry[provider];
      const current = existing?.get(provider);
      const metadata = {
        provider,
        enabled: definition?.enabled ?? true,
        source: this.getProviderSource(provider),
        label: definition?.label,
        description: definition?.description,
        defaultModeId: definition?.defaultModeId ?? null,
      };

      if (!definition?.enabled) {
        entries.set(provider, {
          ...metadata,
          status: "unavailable",
          enabled: false,
        });
        continue;
      }

      entries.set(provider, {
        ...metadata,
        status: "loading",
        enabled: true,
        models: current?.models,
        modes: current?.modes,
        fetchedAt: current?.fetchedAt,
      });
    }

    return entries;
  }

  private async warmUp(target: ProviderSnapshotTarget, providers?: AgentProvider[]): Promise<void> {
    const providersToRefresh = providers ?? this.getProviderIds();

    await this.loadProviders({
      snapshotCwd: target.snapshotCwd,
      catalogScope: target.catalogScope,
      providers: providersToRefresh,
      force: false,
    });
  }

  private async refreshProviders(
    target: ProviderSnapshotTarget,
    providers: AgentProvider[],
  ): Promise<void> {
    await this.loadProviders({
      snapshotCwd: target.snapshotCwd,
      catalogScope: target.catalogScope,
      providers,
      force: true,
    });
  }

  private resolveProvidersToWarm(cwd: string, providers?: AgentProvider[]): AgentProvider[] {
    const providersToInspect = providers ?? this.getProviderIds();
    const snapshot = this.snapshots.get(cwd);
    if (!snapshot) {
      this.resetSnapshotToLoading(cwd, providers);
      return providersToInspect;
    }

    const missingProviders = providersToInspect.filter((provider) => !snapshot.has(provider));
    if (missingProviders.length > 0) {
      this.resetSnapshotToLoading(cwd, missingProviders);
    }

    return providersToInspect.filter((provider) => snapshot.get(provider)?.status === "loading");
  }

  private clearCachedProviders(providers?: AgentProvider[]): void {
    const providerSet = providers ? new Set(providers) : null;
    const loadingEntries = this.createLoadingEntries();

    for (const [cwd, providerLoads] of Array.from(this.providerLoads.entries())) {
      if (!providerSet) {
        this.providerLoads.delete(cwd);
        continue;
      }

      for (const provider of providerSet) {
        providerLoads.delete(provider);
      }
      if (providerLoads.size === 0) {
        this.providerLoads.delete(cwd);
      }
    }

    for (const [cwd, snapshot] of this.snapshots.entries()) {
      if (!providerSet) {
        snapshot.clear();
        for (const [provider, entry] of loadingEntries) {
          snapshot.set(provider, entry);
        }
        this.emitChange(cwd);
        continue;
      }

      let changed = false;
      for (const provider of providerSet) {
        const loadingEntry = loadingEntries.get(provider);
        if (!loadingEntry) continue;
        snapshot.set(provider, loadingEntry);
        changed = true;
      }
      if (changed) {
        this.emitChange(cwd);
      }
    }
  }

  private async loadProviders(options: ProviderLoadOptions): Promise<void> {
    await Promise.allSettled(
      options.providers.map((provider) => this.loadProvider({ ...options, provider })),
    );
  }

  private loadProvider(options: ProviderLoadOptions & { provider: AgentProvider }): Promise<void> {
    const definition = this.providerRegistry[options.provider];
    if (!definition) {
      return Promise.resolve();
    }

    const existingLoad = this.getProviderLoad(options.snapshotCwd, options.provider);
    if (existingLoad && !options.force) {
      return existingLoad.promise;
    }
    const existingEntry = this.snapshots.get(options.snapshotCwd)?.get(options.provider);
    if (existingEntry && existingEntry.status !== "loading" && !options.force) {
      return Promise.resolve();
    }

    const load: ProviderLoad = {
      promise: Promise.resolve(),
    };
    this.setProviderLoad(options.snapshotCwd, options.provider, load);
    load.promise = Promise.resolve()
      .then(() =>
        this.refreshProvider({
          snapshotCwd: options.snapshotCwd,
          catalogScope: options.catalogScope,
          provider: options.provider,
          definition,
          load,
          force: options.force,
        }),
      )
      .finally(() => {
        const providerLoads = this.providerLoads.get(options.snapshotCwd);
        if (providerLoads?.get(options.provider) === load) {
          providerLoads.delete(options.provider);
        }
        if (providerLoads?.size === 0) {
          this.providerLoads.delete(options.snapshotCwd);
        }
      });
    return load.promise;
  }

  private async refreshProvider(options: {
    snapshotCwd: string;
    catalogScope: ProviderCatalogScope;
    provider: AgentProvider;
    definition: ProviderDefinition;
    load: ProviderLoad;
    force: boolean;
  }): Promise<void> {
    const { snapshotCwd, catalogScope, provider, definition, load, force } = options;
    const snapshot = this.getOrCreateSnapshot(snapshotCwd);
    const base = {
      provider,
      source: this.getProviderSource(provider),
      label: definition.label,
      description: definition.description,
      defaultModeId: definition.defaultModeId,
    };
    const setEntry = (entry: ProviderSnapshotEntry) => {
      if (!this.isCurrentProviderLoad(snapshotCwd, provider, load)) {
        return false;
      }
      snapshot.set(provider, entry);
      this.emitChange(snapshotCwd);
      return true;
    };

    try {
      if (!definition.enabled) {
        setEntry({ ...base, status: "unavailable", enabled: false });
        return;
      }

      const client = this.ensureClient(provider, definition);
      const catalog = await runProviderRefreshWithDeadline({
        label: definition.label,
        timeoutMs: this.refreshTimeoutMs,
        operation: async (context) => {
          const available = await context.runActivity("availability", () =>
            raceProviderRefreshAbort(context.signal, client.isAvailable(context.signal)),
          );
          if (!available) {
            return null;
          }
          await raceProviderRefreshAbort(
            context.signal,
            this.proxyPolicyUpdates.catch(() => undefined),
          );
          return await definition.fetchCatalog(
            { scope: catalogScope.scope, force },
            client,
            context,
          );
        },
      });
      if (!catalog) {
        setEntry({ ...base, status: "unavailable", enabled: true });
        return;
      }

      setEntry({
        ...base,
        defaultModeId:
          catalog.defaultModeId === undefined ? definition.defaultModeId : catalog.defaultModeId,
        status: "ready",
        enabled: true,
        models: catalog.models,
        modes: catalog.modes,
        fetchedAt: new Date().toISOString(),
      });
    } catch (error) {
      const emitted = setEntry({
        ...base,
        status: "error",
        enabled: true,
        error: toErrorMessage(error),
      });
      if (emitted) {
        this.logger.warn(
          { err: error, provider, cwd: snapshotCwd },
          "Failed to refresh provider snapshot",
        );
      }
    }
  }

  private getProviderLoad(cwdKey: string, provider: AgentProvider): ProviderLoad | undefined {
    return this.providerLoads.get(cwdKey)?.get(provider);
  }

  private setProviderLoad(cwdKey: string, provider: AgentProvider, load: ProviderLoad): void {
    let providerLoads = this.providerLoads.get(cwdKey);
    if (!providerLoads) {
      providerLoads = new Map<AgentProvider, ProviderLoad>();
      this.providerLoads.set(cwdKey, providerLoads);
    }
    providerLoads.set(provider, load);
  }

  private isCurrentProviderLoad(
    cwdKey: string,
    provider: AgentProvider,
    load: ProviderLoad,
  ): boolean {
    return this.providerLoads.get(cwdKey)?.get(provider) === load;
  }

  private emitChange(cwdKey: string): void {
    if (this.destroyed) {
      return;
    }
    const snapshot = this.snapshots.get(cwdKey);
    if (!snapshot) {
      return;
    }
    this.events.emit("change", entriesToArray(snapshot), cwdKey);
  }

  private getOrCreateSnapshot(cwdKey: string): Map<AgentProvider, ProviderSnapshotEntry> {
    const existing = this.snapshots.get(cwdKey);
    if (existing) {
      return existing;
    }

    const created = this.createLoadingEntries();
    this.snapshots.set(cwdKey, created);
    return created;
  }

  private resetSnapshotToLoading(
    cwdKey: string,
    providers?: AgentProvider[],
    options: { preserveExisting?: boolean } = {},
  ): Map<AgentProvider, ProviderSnapshotEntry> {
    const snapshot = this.getOrCreateSnapshot(cwdKey);
    const loadingEntries = this.createLoadingEntries();
    const preserveExisting = options.preserveExisting ?? true;

    if (!providers) {
      snapshot.clear();
      for (const [provider, entry] of loadingEntries) {
        snapshot.set(provider, entry);
      }
      return snapshot;
    }

    for (const provider of providers) {
      const loadingEntry = loadingEntries.get(provider);
      if (!loadingEntry) continue;
      const existing = snapshot.get(provider);
      snapshot.set(provider, {
        ...loadingEntry,
        ...(preserveExisting
          ? {
              models: existing?.models,
              modes: existing?.modes,
              fetchedAt: existing?.fetchedAt,
            }
          : {}),
      });
    }
    return snapshot;
  }

  private getProviderIds(): AgentProvider[] {
    return Object.keys(this.providerRegistry);
  }

  private resolveRefreshProviders(providers?: AgentProvider[]): AgentProvider[] | undefined {
    if (!providers || providers.length === 0) {
      return undefined;
    }

    const providerIds = new Set(this.getProviderIds());
    return Array.from(new Set(providers)).filter((provider) => providerIds.has(provider));
  }
}

function createGlobalSnapshotTarget(): ProviderSnapshotTarget {
  return {
    snapshotCwd: GLOBAL_PROVIDER_SNAPSHOT_KEY,
    catalogScope: { scope: "global" },
  };
}

function entriesToArray(
  entries: Map<AgentProvider, ProviderSnapshotEntry>,
): ProviderSnapshotEntry[] {
  return Array.from(entries.values(), cloneEntry);
}

function cloneEntry(entry: ProviderSnapshotEntry): ProviderSnapshotEntry {
  return {
    ...entry,
    models: entry.models?.map((model) => ({ ...model })),
    modes: entry.modes?.map((mode) => ({ ...mode })),
  };
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (typeof error === "string" && error) {
    return error;
  }
  return "Unknown error";
}

function formatProviderStatus(entry: ProviderSnapshotEntry): string {
  if (entry.status === "ready") return "Ready";
  if (entry.status === "error") return `Error: ${entry.error ?? "Unknown error"}`;
  if (entry.status === "unavailable") return "Unavailable";
  return "Loading";
}
