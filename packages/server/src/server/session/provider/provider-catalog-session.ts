import type pino from "pino";
import { createHash } from "node:crypto";
import { parse } from "yaml";
import { getErrorMessage } from "@omp-desktop/protocol/error-utils";
import {
  compactProviderSnapshot,
  type CompactProviderSnapshot,
} from "@omp-desktop/protocol/provider-snapshot-codec";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import type { ProviderSnapshotManager } from "../../agent/provider-snapshot-manager.js";
import {
  filterSelectableAgentModels,
  OmpProviderLoginInputRequiredError,
  type AgentFeature,
  type AgentProvider,
  type AgentSessionConfig,
  type OmpProviderManagement,
  type ProviderSnapshotEntry,
} from "../../agent/agent-sdk-types.js";
import type { ProviderAvailability } from "../../agent/agent-manager.js";
import { withOmpCatalogSpeed } from "../../agent/providers/omp/agent.js";
import type {
  ProviderUsageListResult,
  ProviderUsageService,
} from "../../../services/quota-fetcher/service.js";
import { isStandaloneUsageScope } from "../../../services/quota-fetcher/manifest.js";
import { isZhipuProviderBaseUrl } from "../../../services/quota-fetcher/providers/zhipu.js";
import { expandTilde } from "../../../utils/path.js";
import { discoverOmpProviderModels } from "./omp-model-discovery.js";
import { OmpStatsResultSchema } from "@omp-desktop/protocol/omp-stats";

// COMPAT(customModeIcons): the only mode icons known to clients before v0.1.84. Any
// other icon name is downgraded to "ShieldCheck" for those clients.
const LEGACY_MODE_ICONS = new Set<string>([
  "ShieldCheck",
  "ShieldAlert",
  "ShieldOff",
  "ShieldQuestionMark",
]);

/**
 * The collaborators a provider-catalog request reaches that are NOT part of the
 * provider domain. Two are CLIENT-COMPAT predicates the Session shell owns because
 * agent-lifecycle shares the visibility gate: both read client state (appVersion /
 * capabilities) LIVE, mutated post-construction via updateAppVersion /
 * updateClientCapabilities. The two agent-control reads expose provider availability
 * and draft features the AgentManager owns.
 */
export interface ProviderCatalogSessionHost {
  emit(msg: SessionOutboundMessage): void;
  // COMPAT(providersSnapshot): visibility gating for older clients lives on the shell
  // (agent-lifecycle shares it). Reads appVersion live.
  isProviderVisibleToClient(provider: string): boolean;
  // COMPAT(customModeIcons): reads clientCapabilities live.
  supportsCustomModeIcons(): boolean;
  supportsCompactProviderSnapshots(): boolean;
  listProviderAvailability(): Promise<ProviderAvailability[]>;
  listDraftFeatures(
    config: AgentSessionConfig,
    options?: { allowTeam?: boolean; scope?: "all" | "base" },
  ): Promise<AgentFeature[]>;
  listActiveOmpAgentIds(): string[];
  stopOmpAgents(agentIds: readonly string[]): Promise<void>;
}

export interface ProviderCatalogSessionOptions {
  host: ProviderCatalogSessionHost;
  providerSnapshotManager: ProviderSnapshotManager;
  providerUsageService: ProviderUsageService;
  logger: pino.Logger;
}

interface EncodedProviderSnapshot {
  compactSnapshot: CompactProviderSnapshot;
  snapshotHash: string;
}

function encodeProviderSnapshot(entries: ProviderSnapshotEntry[]): EncodedProviderSnapshot {
  const compactSnapshot = compactProviderSnapshot(entries);
  const snapshotHash = createHash("sha256")
    .update(JSON.stringify(compactSnapshot))
    .digest("base64url");
  return { compactSnapshot, snapshotHash };
}

interface CustomProviderUsageConfig {
  providerId: string;
  displayName: string;
  baseUrl: string;
  apiKey: string;
}

function providerUsageConfig(
  providers: Record<string, { baseUrl?: unknown; apiKey?: unknown }>,
  providerId: string,
  zhipuOnly = false,
): CustomProviderUsageConfig | null {
  const provider = providers[providerId];
  const baseUrl = typeof provider?.baseUrl === "string" ? provider.baseUrl.trim() : "";
  const zhipu = isZhipuProviderBaseUrl(baseUrl);
  if (
    !provider ||
    !baseUrl ||
    (zhipuOnly && !zhipu) ||
    (!zhipu && (typeof provider.apiKey !== "string" || !provider.apiKey.trim()))
  ) {
    return null;
  }
  return {
    providerId,
    displayName: providerId,
    baseUrl,
    apiKey: typeof provider.apiKey === "string" ? provider.apiKey.trim() : "",
  };
}

function resolveCustomProviderUsageConfig(
  configYaml: string,
  providerId: string,
): CustomProviderUsageConfig | null {
  const config = parse(configYaml) as {
    providers?: Record<string, { baseUrl?: unknown; apiKey?: unknown }>;
  } | null;
  return config?.providers ? providerUsageConfig(config.providers, providerId) : null;
}

function configuredZhipuProviders(configYaml: string): CustomProviderUsageConfig[] {
  const config = parse(configYaml) as {
    providers?: Record<string, { baseUrl?: unknown; apiKey?: unknown }>;
  } | null;
  const providers = config?.providers;
  if (!providers || typeof providers !== "object") return [];
  return Object.keys(providers).flatMap((providerId) => {
    if (isStandaloneUsageScope(providerId.toLowerCase())) return [];
    const provider = providerUsageConfig(providers, providerId, true);
    return provider ? [provider] : [];
  });
}

/**
 * A client's provider catalog surface: model / mode / feature listing, the providers
 * snapshot push + pull, provider diagnostics, and usage. The snapshot PUSH (start) and
 * every PULL handler gate visibility and downgrade mode icons through the SAME predicates,
 * so an older client sees one consistent provider set across both paths — the COMPAT
 * invariant the shell could only enforce by code proximity before this carve.
 */
export class ProviderCatalogSession {
  private readonly host: ProviderCatalogSessionHost;
  private readonly providerSnapshotManager: ProviderSnapshotManager;
  private readonly providerUsageService: ProviderUsageService;
  private readonly logger: pino.Logger;
  private unsubscribeSnapshotEvents: (() => void) | null = null;

  constructor(options: ProviderCatalogSessionOptions) {
    this.host = options.host;
    this.providerSnapshotManager = options.providerSnapshotManager;
    this.providerUsageService = options.providerUsageService;
    this.logger = options.logger;
  }

  start(): void {
    const handleProviderSnapshotChange = (entries: ProviderSnapshotEntry[]) => {
      // COMPAT(providersSnapshot): keep provider visibility gating for older clients.
      const visibleEntries = entries.filter((entry) =>
        this.host.isProviderVisibleToClient(entry.provider),
      );
      const clientEntries = this.downgradeEntryModesForClient(visibleEntries);
      if (this.host.supportsCompactProviderSnapshots()) {
        const encoded = encodeProviderSnapshot(clientEntries);
        this.host.emit({
          type: "providers_snapshot_update",
          payload: {
            entries: [],
            ...encoded,
            generatedAt: new Date().toISOString(),
          },
        });
        return;
      }
      this.host.emit({
        type: "providers_snapshot_update",
        payload: {
          entries: clientEntries,
          generatedAt: new Date().toISOString(),
        },
      });
    };
    this.providerSnapshotManager.on("change", handleProviderSnapshotChange);
    const unsubscribeLoginCompleted = this.providerSnapshotManager.onOmpProviderLoginCompleted(
      (payload) => {
        this.providerUsageService.invalidateCache?.();
        this.host.emit({ type: "omp.provider.login.completed", payload });
      },
    );
    this.unsubscribeSnapshotEvents = () => {
      this.providerSnapshotManager.off("change", handleProviderSnapshotChange);
      unsubscribeLoginCompleted();
    };
  }

  dispose(): void {
    if (this.unsubscribeSnapshotEvents) {
      this.unsubscribeSnapshotEvents();
      this.unsubscribeSnapshotEvents = null;
    }
  }

  // COMPAT(customModeIcons): rewrite icons unknown to v0.1.83 clients (whose MODE_ICONS
  // map is a closed enum and would render `undefined`, crashing in render). Drop
  // this and the cap gate when floor >= v0.1.84.
  private downgradeModeIconsForClient<T extends { icon?: string }>(modes: T[]): T[] {
    if (this.host.supportsCustomModeIcons()) return modes;
    return modes.map((mode) =>
      mode.icon && !LEGACY_MODE_ICONS.has(mode.icon) ? { ...mode, icon: "ShieldCheck" } : mode,
    );
  }

  private downgradeEntryModesForClient<T extends { modes?: { icon?: string }[] }>(
    entries: T[],
  ): T[] {
    if (this.host.supportsCustomModeIcons()) return entries;
    return entries.map((entry) =>
      entry.modes ? { ...entry, modes: this.downgradeModeIconsForClient(entry.modes) } : entry,
    );
  }

  private emitProviderDisabledResponse(
    kind: "models" | "modes",
    provider: AgentProvider,
    requestId: string,
    fetchedAt: string,
  ): void {
    const payload = {
      provider,
      error: `Provider ${provider} is disabled`,
      fetchedAt,
      requestId,
    };
    if (kind === "models") {
      this.host.emit({ type: "list_provider_models_response", payload });
    } else {
      this.host.emit({ type: "list_provider_modes_response", payload });
    }
  }

  async handleListProviderModelsRequest(
    msg: Extract<SessionInboundMessage, { type: "list_provider_models_request" }>,
  ): Promise<void> {
    const fetchedAt = new Date().toISOString();

    const entry = this.providerSnapshotManager
      .getSnapshot()
      .find((candidate) => candidate.provider === msg.provider);

    if (!entry) {
      this.host.emit({
        type: "list_provider_models_response",
        payload: {
          provider: msg.provider,
          error: `Unknown provider: ${msg.provider}`,
          fetchedAt,
          requestId: msg.requestId,
        },
      });
      return;
    }

    if (!entry.enabled) {
      this.emitProviderDisabledResponse("models", msg.provider, msg.requestId, fetchedAt);
      return;
    }

    if (entry.status === "ready") {
      this.host.emit({
        type: "list_provider_models_response",
        payload: {
          provider: msg.provider,
          models: filterSelectableAgentModels(entry.models),
          error: null,
          fetchedAt: entry.fetchedAt ?? fetchedAt,
          requestId: msg.requestId,
        },
      });
      return;
    }

    const errorMessage =
      entry.status === "error"
        ? (entry.error ?? `Failed to list models for ${msg.provider}`)
        : `Provider ${msg.provider} metadata is still loading. Refresh providers explicitly to retry.`;

    this.host.emit({
      type: "list_provider_models_response",
      payload: {
        provider: msg.provider,
        error: errorMessage,
        fetchedAt,
        requestId: msg.requestId,
      },
    });
  }

  async handleListProviderModesRequest(
    msg: Extract<SessionInboundMessage, { type: "list_provider_modes_request" }>,
  ): Promise<void> {
    const fetchedAt = new Date().toISOString();
    const entry = this.providerSnapshotManager
      .getSnapshot()
      .find((candidate) => candidate.provider === msg.provider);

    if (!entry) {
      this.host.emit({
        type: "list_provider_modes_response",
        payload: {
          provider: msg.provider,
          error: `Unknown provider: ${msg.provider}`,
          fetchedAt,
          requestId: msg.requestId,
        },
      });
      return;
    }

    if (!entry.enabled) {
      this.emitProviderDisabledResponse("modes", msg.provider, msg.requestId, fetchedAt);
      return;
    }

    if (entry.status === "ready") {
      this.host.emit({
        type: "list_provider_modes_response",
        payload: {
          provider: msg.provider,
          modes: this.downgradeModeIconsForClient(entry.modes ?? []),
          error: null,
          fetchedAt: entry.fetchedAt ?? fetchedAt,
          requestId: msg.requestId,
        },
      });
      return;
    }

    const errorMessage =
      entry.status === "error"
        ? (entry.error ?? `Failed to list modes for ${msg.provider}`)
        : `Provider ${msg.provider} metadata is still loading. Refresh providers explicitly to retry.`;

    this.host.emit({
      type: "list_provider_modes_response",
      payload: {
        provider: msg.provider,
        error: errorMessage,
        fetchedAt,
        requestId: msg.requestId,
      },
    });
  }

  private buildDraftAgentSessionConfig(draftConfig: {
    provider: AgentProvider;
    cwd: string;
    modeId?: string;
    model?: string;
    thinkingOptionId?: string;
    featureValues?: Record<string, unknown>;
    sandbox?: AgentSessionConfig["sandbox"];
    internal?: boolean;
  }): AgentSessionConfig {
    return {
      provider: draftConfig.provider,
      cwd: expandTilde(draftConfig.cwd),
      ...(draftConfig.modeId ? { modeId: draftConfig.modeId } : {}),
      ...(draftConfig.model ? { model: draftConfig.model } : {}),
      ...(draftConfig.thinkingOptionId ? { thinkingOptionId: draftConfig.thinkingOptionId } : {}),
      ...(draftConfig.featureValues ? { featureValues: draftConfig.featureValues } : {}),
      ...(draftConfig.sandbox ? { sandbox: draftConfig.sandbox } : {}),
      ...(draftConfig.internal !== undefined ? { internal: draftConfig.internal } : {}),
    };
  }

  async handleListProviderFeaturesRequest(
    msg: Extract<SessionInboundMessage, { type: "list_provider_features_request" }>,
  ): Promise<void> {
    const fetchedAt = new Date().toISOString();
    try {
      const sessionConfig = this.buildDraftAgentSessionConfig(msg.draftConfig);
      let features = await this.host.listDraftFeatures(sessionConfig, {
        ...(msg.scope ? { scope: msg.scope } : {}),
        ...(msg.allowTeam !== undefined ? { allowTeam: msg.allowTeam } : {}),
      });
      if (sessionConfig.provider === "omp" && msg.scope !== "base" && sessionConfig.model) {
        const entry = this.providerSnapshotManager.getCachedProvider("omp");
        if (entry?.enabled && entry.status === "ready") {
          features = withOmpCatalogSpeed(features, entry.models, sessionConfig);
        }
      }
      this.host.emit({
        type: "list_provider_features_response",
        payload: {
          provider: msg.draftConfig.provider,
          features,
          error: null,
          fetchedAt,
          requestId: msg.requestId,
        },
      });
    } catch (error) {
      this.logger.debug(
        { err: error, provider: msg.draftConfig.provider, draftConfig: msg.draftConfig },
        `Failed to list features for ${msg.draftConfig.provider}`,
      );
      this.host.emit({
        type: "list_provider_features_response",
        payload: {
          provider: msg.draftConfig.provider,
          error: getErrorMessage(error),
          fetchedAt,
          requestId: msg.requestId,
        },
      });
    }
  }

  async handleListAvailableProvidersRequest(
    msg: Extract<SessionInboundMessage, { type: "list_available_providers_request" }>,
  ): Promise<void> {
    const fetchedAt = new Date().toISOString();
    try {
      const providers = (await this.host.listProviderAvailability()).filter((provider) =>
        this.host.isProviderVisibleToClient(provider.provider),
      );
      this.host.emit({
        type: "list_available_providers_response",
        payload: {
          providers,
          error: null,
          fetchedAt,
          requestId: msg.requestId,
        },
      });
    } catch (error) {
      this.logger.error({ err: error }, "Failed to list provider availability");
      this.host.emit({
        type: "list_available_providers_response",
        payload: {
          providers: [],
          error: getErrorMessage(error),
          fetchedAt,
          requestId: msg.requestId,
        },
      });
    }
  }

  async handleGetProvidersSnapshotRequest(
    msg: Extract<SessionInboundMessage, { type: "get_providers_snapshot_request" }>,
  ): Promise<void> {
    // COMPAT(providersSnapshot): keep legacy provider-list RPCs alongside snapshot flow.
    const entries = this.providerSnapshotManager
      .getSnapshot()
      .filter((entry) => this.host.isProviderVisibleToClient(entry.provider));
    const clientEntries = this.downgradeEntryModesForClient(entries);

    if (this.host.supportsCompactProviderSnapshots()) {
      const encoded = encodeProviderSnapshot(clientEntries);
      const notModified = msg.ifNoneMatch === encoded.snapshotHash;
      this.host.emit({
        type: "get_providers_snapshot_response",
        payload: {
          entries: [],
          ...(!notModified ? { compactSnapshot: encoded.compactSnapshot } : {}),
          snapshotHash: encoded.snapshotHash,
          ...(notModified ? { notModified: true } : {}),
          generatedAt: new Date().toISOString(),
          requestId: msg.requestId,
        },
      });
      return;
    }

    this.host.emit({
      type: "get_providers_snapshot_response",
      payload: {
        entries: clientEntries,
        generatedAt: new Date().toISOString(),
        requestId: msg.requestId,
      },
    });
  }

  async handleRefreshProvidersSnapshotRequest(
    msg: Extract<SessionInboundMessage, { type: "refresh_providers_snapshot_request" }>,
  ): Promise<void> {
    await this.providerSnapshotManager.refreshSettingsSnapshot({
      providers: msg.providers,
    });
    this.host.emit({
      type: "refresh_providers_snapshot_response",
      payload: {
        acknowledged: true,
        requestId: msg.requestId,
      },
    });
  }

  async handleProviderDiagnosticRequest(
    msg: Extract<SessionInboundMessage, { type: "provider_diagnostic_request" }>,
  ): Promise<void> {
    try {
      const { diagnostic } = await this.providerSnapshotManager.getProviderDiagnostic(msg.provider);
      this.host.emit({
        type: "provider_diagnostic_response",
        payload: {
          provider: msg.provider,
          diagnostic,
          requestId: msg.requestId,
        },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        { err, provider: msg.provider },
        `Failed to get provider diagnostic for ${msg.provider}`,
      );
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to get provider diagnostic: ${err.message}`,
          code: "provider_diagnostic_failed",
        },
      });
    }
  }
  async handleOmpProviderManagementGetRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.provider.management.get.request" }>,
  ): Promise<void> {
    try {
      const management = await this.providerSnapshotManager.getOmpProviderManagement();
      this.host.emit({
        type: "omp.provider.management.get.response",
        payload: { ...management, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err }, "Failed to load OMP provider management");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to load OMP provider management: ${err.message}`,
          code: "omp_provider_management_failed",
        },
      });
    }
  }

  async handleOmpCodexResetCreditConsumeRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.codex.reset_credit.consume.request" }>,
  ): Promise<void> {
    try {
      const result = await this.providerSnapshotManager.consumeOmpCodexResetCredit(
        msg.credentialId,
        msg.creditId,
        msg.redeemRequestId,
      );
      this.host.emit({
        type: "omp.codex.reset_credit.consume.response",
        payload: { ...result, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: err.message,
          code: "omp_codex_reset_credit_consume_failed",
        },
      });
    }
  }

  async handleOmpClaudeLimitResetConsumeRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.claude.limit_reset.consume.request" }>,
  ): Promise<void> {
    try {
      const result = await this.providerSnapshotManager.consumeOmpClaudeLimitReset(
        msg.credentialId,
        msg.grantId,
        msg.redeemRequestId,
      );
      this.host.emit({
        type: "omp.claude.limit_reset.consume.response",
        payload: { ...result, requestId: msg.requestId },
      });
    } catch (error) {
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error:
            error instanceof Error ? error.message : "Claude limit reset redemption is unconfirmed",
          code: "omp_claude_limit_reset_consume_failed",
        },
      });
    }
  }

  async handleOmpProviderManagementSaveRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.provider.management.save.request" }>,
  ): Promise<void> {
    try {
      const management = await this.providerSnapshotManager.saveOmpProviderConfig(msg.configYaml);
      await this.providerSnapshotManager.refreshSettingsSnapshot({ providers: ["omp"] });
      this.host.emit({
        type: "omp.provider.management.save.response",
        payload: { ...management, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err }, "Failed to save OMP provider configuration");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to save OMP provider configuration: ${err.message}`,
          code: "omp_provider_management_save_failed",
        },
      });
    }
  }
  async handleOmpSubagentSettingsGetRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.subagents.management.get.request" }>,
  ): Promise<void> {
    try {
      const settings = await this.providerSnapshotManager.getOmpSubagentSettings();
      this.host.emit({
        type: "omp.subagents.management.get.response",
        payload: { ...settings, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err }, "Failed to load OMP subagent settings");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to load OMP subagent settings: ${err.message}`,
          code: "omp_subagent_settings_failed",
        },
      });
    }
  }

  async handleOmpSubagentSettingsUpdateRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.subagents.management.update.request" }>,
  ): Promise<void> {
    try {
      const settings = await this.providerSnapshotManager.updateOmpSubagentModel(
        msg.agentName,
        msg.model,
        { fastMode: msg.fastMode },
      );
      this.host.emit({
        type: "omp.subagents.management.update.response",
        payload: { ...settings, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err }, "Failed to update OMP subagent settings");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to update OMP subagent settings: ${err.message}`,
          code: "omp_subagent_settings_update_failed",
        },
      });
    }
  }
  async handleOmpSubagentSettingsEnabledUpdateRequest(
    msg: Extract<
      SessionInboundMessage,
      { type: "omp.subagents.management.enabled.update.request" }
    >,
  ): Promise<void> {
    try {
      const settings = await this.providerSnapshotManager.updateOmpSubagentSettingsEnabled(
        msg.enabled,
      );
      this.host.emit({
        type: "omp.subagents.management.enabled.update.response",
        payload: { ...settings, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err }, "Failed to update OMP subagent override state");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to update OMP subagent override state: ${err.message}`,
          code: "omp_subagent_settings_enabled_update_failed",
        },
      });
    }
  }

  async handleOmpCodexResetSettingsGetRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.codex.reset_settings.get.request" }>,
  ): Promise<void> {
    try {
      const settings = await this.providerSnapshotManager.getOmpCodexResetSettings();
      this.host.emit({
        type: "omp.codex.reset_settings.get.response",
        payload: { ...settings, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err }, "Failed to load OMP reset-card settings");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to load OMP reset-card settings: ${err.message}`,
          code: "omp_codex_reset_settings_failed",
        },
      });
    }
  }

  async handleOmpCodexResetSettingsUpdateRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.codex.reset_settings.update.request" }>,
  ): Promise<void> {
    try {
      const settings = await this.providerSnapshotManager.updateOmpCodexResetSettings(msg.enabled);
      this.host.emit({
        type: "omp.codex.reset_settings.update.response",
        payload: { ...settings, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err }, "Failed to update OMP reset-card settings");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to update OMP reset-card settings: ${err.message}`,
          code: "omp_codex_reset_settings_update_failed",
        },
      });
    }
  }

  async handleOmpMemorySettingsGetRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.memory.settings.get.request" }>,
  ): Promise<void> {
    try {
      const settings = await this.providerSnapshotManager.getOmpMemorySettings();
      this.host.emit({
        type: "omp.memory.settings.get.response",
        payload: { ...settings, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err }, "Failed to load OMP memory settings");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to load OMP memory settings: ${err.message}`,
          code: "omp_memory_settings_failed",
        },
      });
    }
  }

  async handleOmpMemorySettingsUpdateRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.memory.settings.update.request" }>,
  ): Promise<void> {
    try {
      const settings = await this.providerSnapshotManager.updateOmpMemorySettings(
        msg.expectedRevision,
        msg.patch,
      );
      this.host.emit({
        type: "omp.memory.settings.update.response",
        payload: { ...settings, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      const conflict = err.name === "OmpMemorySettingsConflictError";
      this.logger.error({ err }, "Failed to update OMP memory settings");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to update OMP memory settings: ${err.message}`,
          code: conflict ? "omp_memory_settings_conflict" : "omp_memory_settings_update_failed",
        },
      });
    }
  }

  async handleOmpProviderContextWindowOverridesUpdateRequest(
    msg: Extract<
      SessionInboundMessage,
      { type: "omp.provider.management.context_windows.update.request" }
    >,
  ): Promise<void> {
    try {
      const management = await this.providerSnapshotManager.updateOmpModelContextWindowOverrides(
        msg.providerId,
        msg.overrides,
      );
      await this.providerSnapshotManager.refreshSettingsSnapshot({ providers: ["omp"] });
      this.host.emit({
        type: "omp.provider.management.context_windows.update.response",
        payload: { ...management, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err }, "Failed to update OMP model context windows");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to update OMP model context windows: ${err.message}`,
          code: "omp_provider_context_windows_update_failed",
        },
      });
    }
  }
  async handleOmpProviderAccountOrderUpdateRequest(
    msg: Extract<
      SessionInboundMessage,
      { type: "omp.provider.management.accounts.reorder.request" }
    >,
  ): Promise<void> {
    try {
      const management = await this.providerSnapshotManager.reorderOmpProviderAccounts(
        msg.providerId,
        msg.credentialIds,
      );
      await this.providerSnapshotManager.refreshSettingsSnapshot({ providers: ["omp"] });
      this.host.emit({
        type: "omp.provider.management.accounts.reorder.response",
        payload: { ...management, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err }, "Failed to reorder OMP provider accounts");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to reorder OMP provider accounts: ${err.message}`,
          code: "omp_provider_accounts_reorder_failed",
        },
      });
    }
  }

  async handleOmpCodexAccountPriorityRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.provider.codex.accounts.priority.request" }>,
  ): Promise<void> {
    try {
      const management = await this.providerSnapshotManager.setOmpCodexAccountPriority(
        msg.credentialId,
        msg.priority,
      );
      this.host.emit({
        type: "omp.provider.codex.accounts.priority.response",
        payload: { ...management, requestId: msg.requestId },
      });
    } catch {
      this.logger.warn("Could not update the Codex account routing priority");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: "Could not update the Codex account routing priority",
          code: "omp_codex_account_priority_failed",
        },
      });
    }
  }

  async handleOmpProviderManagementAddRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.provider.management.add.request" }>,
  ): Promise<void> {
    try {
      const management = await this.providerSnapshotManager.addOmpProvider(msg.provider);
      await this.providerSnapshotManager.refreshSettingsSnapshot({ providers: ["omp"] });
      this.host.emit({
        type: "omp.provider.management.add.response",
        payload: { ...management, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err }, "Failed to add OMP provider");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to add OMP provider: ${err.message}`,
          code: "omp_provider_management_add_failed",
        },
      });
    }
  }
  async handleOmpProviderModelDiscoveryRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.provider.models.discover.request" }>,
  ): Promise<void> {
    try {
      const models = await discoverOmpProviderModels(msg);
      this.host.emit({
        type: "omp.provider.models.discover.response",
        payload: { models, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err }, "Failed to discover OMP provider models");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to fetch model list: ${err.message}`,
          code: "omp_provider_model_discovery_failed",
        },
      });
    }
  }

  async handleOmpProviderManagementRemoveRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.provider.management.remove.request" }>,
  ): Promise<void> {
    try {
      const management = await this.providerSnapshotManager.removeOmpProvider(msg.providerId);
      await this.providerSnapshotManager.refreshSettingsSnapshot({ providers: ["omp"] });
      this.host.emit({
        type: "omp.provider.management.remove.response",
        payload: { ...management, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err }, "Failed to remove OMP provider");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to remove OMP provider: ${err.message}`,
          code: "omp_provider_management_remove_failed",
        },
      });
    }
  }
  async handleOmpInstallStatusRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.install.status.request" }>,
  ): Promise<void> {
    try {
      const status = await this.providerSnapshotManager.getOmpInstallationStatus({
        checkForUpdates: msg.checkForUpdates,
      });
      this.host.emit({
        type: "omp.install.status.response",
        payload: {
          ...status,
          activeAgentCount: this.host.listActiveOmpAgentIds().length,
          requestId: msg.requestId,
        },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to detect OMP: ${err.message}`,
          code: "omp_install_status_failed",
        },
      });
    }
  }

  async handleOmpInstallRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.install.request" }>,
  ): Promise<void> {
    try {
      if (msg.action === "cancel") {
        const status = await this.providerSnapshotManager.cancelOmpInstall();
        this.host.emit({
          type: "omp.install.response",
          payload: {
            ...status,
            activeAgentCount: this.host.listActiveOmpAgentIds().length,
            requestId: msg.requestId,
          },
        });
        return;
      }

      let activeAgentIds = this.host.listActiveOmpAgentIds();
      if (msg.strategy === "stop-agents" && activeAgentIds.length > 0) {
        await this.host.stopOmpAgents(activeAgentIds);
        activeAgentIds = this.host.listActiveOmpAgentIds();
      }
      if (activeAgentIds.length > 0 && msg.strategy !== "defer") {
        const status = await this.providerSnapshotManager.getOmpInstallationStatus({
          checkForUpdates: true,
        });
        if (status.platform === "win32") {
          this.host.emit({
            type: "omp.install.response",
            payload: {
              ...status,
              updatePhase: "waiting-for-agents",
              activeAgentCount: activeAgentIds.length,
              message: `OMP is being used by ${activeAgentIds.length} Agent${activeAgentIds.length === 1 ? "" : "s"}. Stop them or install the update after restart.`,
              requestId: msg.requestId,
            },
          });
          return;
        }
      }

      const status = await this.providerSnapshotManager.installOmp({
        defer: msg.strategy === "defer",
      });
      if (status.updatePhase === "complete") {
        await this.providerSnapshotManager.refreshSettingsSnapshot({ providers: ["omp"] });
      }
      this.host.emit({
        type: "omp.install.response",
        payload: {
          ...status,
          activeAgentCount: this.host.listActiveOmpAgentIds().length,
          requestId: msg.requestId,
        },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err }, "Failed to install OMP");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to install OMP: ${err.message}`,
          code: "omp_install_failed",
        },
      });
    }
  }

  async handleOmpProviderLoginStartRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.provider.login.start.request" }>,
  ): Promise<void> {
    try {
      const flow = await this.providerSnapshotManager.startOmpProviderLogin(msg.providerId);
      this.host.emit({
        type: "omp.provider.login.start.response",
        payload: { ...flow, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err, providerId: msg.providerId }, "Failed to start OMP login");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to start OMP login: ${err.message}`,
          code: "omp_provider_login_start_failed",
        },
      });
    }
  }

  async handleOmpProviderLoginFinishRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.provider.login.finish.request" }>,
  ): Promise<void> {
    try {
      const management = await this.providerSnapshotManager.finishOmpProviderLogin(
        msg.flowId,
        msg.input,
      );
      this.providerUsageService.invalidateCache?.();
      this.host.emit({
        type: "omp.provider.login.finish.response",
        payload: { ...management, requestId: msg.requestId },
      });
    } catch (error) {
      const needsInput = error instanceof OmpProviderLoginInputRequiredError;
      if (!needsInput) this.logger.warn("Failed to finish OMP login");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: needsInput ? error.message : "Could not complete OMP login",
          code: needsInput
            ? "omp_provider_login_input_required"
            : "omp_provider_login_finish_failed",
        },
      });
    }
  }
  async handleOmpProviderLoginCancelRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.provider.login.cancel.request" }>,
  ): Promise<void> {
    try {
      const cancelled = await this.providerSnapshotManager.cancelOmpProviderLogin(msg.flowId);
      this.host.emit({
        type: "omp.provider.login.cancel.response",
        payload: { requestId: msg.requestId, flowId: msg.flowId, cancelled },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err, flowId: msg.flowId }, "Failed to cancel OMP login");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to cancel OMP login: ${err.message}`,
          code: "omp_provider_login_cancel_failed",
        },
      });
    }
  }
  async handleOmpProviderApiKeySetRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.provider.api_key.set.request" }>,
  ): Promise<void> {
    let management: OmpProviderManagement;
    try {
      management = await this.providerSnapshotManager.setOmpProviderApiKey(
        msg.providerId,
        msg.apiKey,
      );
    } catch {
      // This is a secret-bearing request. Never log or forward lower-layer errors.
      this.logger.warn("Could not save an OMP provider API key");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: "Could not save the OMP provider API key",
          code: "omp_provider_api_key_set_failed",
        },
      });
      return;
    }
    this.providerUsageService.invalidateCache?.();
    try {
      await this.providerSnapshotManager.refreshSettingsSnapshot({ providers: ["omp"] });
    } catch {
      this.logger.warn("Could not refresh the OMP settings catalog after saving an API key");
    }
    this.host.emit({
      type: "omp.provider.api_key.set.response",
      payload: { ...management, requestId: msg.requestId },
    });
  }

  async handleOmpCodexAccountsImportRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.provider.codex.accounts.import.request" }>,
  ): Promise<void> {
    let management: OmpProviderManagement;
    try {
      management = await this.providerSnapshotManager.importOmpCodexRefreshToken(msg.refreshToken);
    } catch {
      // OAuth and storage errors can include the supplied credential.
      this.logger.warn("Could not import the Codex refresh token");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: "Could not import the Codex refresh token",
          code: "omp_codex_accounts_import_failed",
        },
      });
      return;
    }
    this.host.emit({
      type: "omp.provider.codex.accounts.import.response",
      payload: { ...management, requestId: msg.requestId },
    });
    try {
      this.providerUsageService.invalidateCache?.();
      await this.providerSnapshotManager.refreshSettingsSnapshot({ providers: ["omp"] });
    } catch {
      this.logger.warn(
        "Could not refresh the OMP settings catalog after importing a Codex account",
      );
    }
  }

  async handleOmpProviderLogoutRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.provider.logout.request" }>,
  ): Promise<void> {
    try {
      const management = await this.providerSnapshotManager.logoutOmpProvider(
        msg.providerId,
        msg.credentialId,
      );
      this.providerUsageService.invalidateCache?.();
      await this.providerSnapshotManager.refreshSettingsSnapshot({ providers: ["omp"] });
      this.host.emit({
        type: "omp.provider.logout.response",
        payload: { ...management, requestId: msg.requestId },
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err, providerId: msg.providerId }, "Failed to log out OMP provider");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: `Failed to log out OMP provider: ${err.message}`,
          code: "omp_provider_logout_failed",
        },
      });
    }
  }

  async handleOmpStatsGetRequest(
    msg: Extract<SessionInboundMessage, { type: "omp.stats.get.request" }>,
  ): Promise<void> {
    try {
      const stats = OmpStatsResultSchema.parse(
        await this.providerSnapshotManager.getOmpStats(msg.range),
      );
      this.host.emit({
        type: "omp.stats.get.response",
        payload: { requestId: msg.requestId, stats },
      });
    } catch {
      // Neither SQLite errors nor rejected source payloads belong in the renderer.
      this.logger.error("Failed to read OMP statistics");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: "Failed to read OMP statistics",
          code: "omp_stats_read_failed",
        },
      });
    }
  }

  async handleProviderUsageListRequest(
    msg: Extract<SessionInboundMessage, { type: "provider.usage.list.request" }>,
  ): Promise<void> {
    try {
      let usage: ProviderUsageListResult | undefined;
      if (msg.providerId && !isStandaloneUsageScope(msg.providerId.toLowerCase())) {
        const configYaml = await this.providerUsageService.readProviderConfig();
        const customProvider = resolveCustomProviderUsageConfig(configYaml, msg.providerId);
        if (customProvider) {
          const provider = await this.providerUsageService.fetchCustomUsage(customProvider);
          usage = {
            fetchedAt: provider.fetchedAt ?? new Date().toISOString(),
            providers: [provider],
          };
        }
      }
      const options = {
        ...(msg.providerId ? { providerId: msg.providerId } : {}),
        ...(msg.forceRefresh ? { forceRefresh: true } : {}),
      };
      if (msg.providerId) {
        usage ??= await this.providerUsageService.listUsage(options);
      } else {
        const [builtIn, configured] = await Promise.all([
          this.providerUsageService.listUsage(msg.forceRefresh ? options : undefined),
          this.listConfiguredZhipuUsage(),
        ]);
        usage = {
          ...builtIn,
          providers: [
            ...builtIn.providers,
            ...configured.filter(
              (provider) =>
                !builtIn.providers.some((entry) => entry.providerId === provider.providerId),
            ),
          ],
        };
      }
      this.host.emit({
        type: "provider.usage.list.response",
        payload: {
          requestId: msg.requestId,
          fetchedAt: usage.fetchedAt,
          providers: usage.providers,
        },
      });
    } catch {
      // Never echo configuration, fetch, or parse errors (which may embed API keys).
      this.logger.error("Failed to list provider usage");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: "Failed to list provider usage",
          code: "provider_usage_list_failed",
        },
      });
    }
  }

  private async listConfiguredZhipuUsage(): Promise<ProviderUsageListResult["providers"]> {
    try {
      const configYaml = await this.providerUsageService.readProviderConfig();
      return await Promise.all(
        configuredZhipuProviders(configYaml).map(async (provider) => {
          try {
            return await this.providerUsageService.fetchCustomUsage(provider);
          } catch {
            // A single provider failure must not hide the built-in providers.
            return {
              providerId: provider.providerId,
              displayName: provider.displayName,
              status: "error" as const,
              planLabel: null,
              windows: [],
              balances: [],
              details: [],
              error: "Zhipu usage request failed",
            };
          }
        }),
      );
    } catch {
      this.logger.debug("Failed to discover Zhipu usage configuration");
      return [];
    }
  }
}
