import type {
  AgentModelDefinition,
  AgentProvider,
  AgentSelectOption,
  ProviderSnapshotEntry,
} from "@omp-desktop/protocol/agent-types";
import {
  resolveExplicitActionModel,
  resolveQuickActionMode,
  type ActionModel,
  type QuickActionDefinition,
} from "@omp-desktop/protocol/quick-actions";
import type { FormPreferences } from "@/create-agent-preferences/preferences";
import { filterSelectableModels } from "@/provider-selection/model-catalog";
import {
  buildSelectableProviderSelectorProviders,
  type ProviderSelectorProvider,
} from "@/provider-selection/provider-selection";
import type { Agent } from "@/stores/session-store";

export const OMP_PROVIDER_ID: AgentProvider = "omp";

export function isDefaultFallbackDiagnosis(definition: QuickActionDefinition): boolean {
  return (
    resolveQuickActionMode(definition) === "fallback" &&
    (!definition.prompt || definition.prompt.trim().length === 0)
  );
}

export function getReadyProviderEntries(
  entries: readonly ProviderSnapshotEntry[] | undefined,
  options?: { ompOnly?: boolean },
): ProviderSnapshotEntry[] {
  return (entries ?? []).filter((entry) => {
    if (!entry.enabled || entry.status !== "ready") return false;
    if (options?.ompOnly && entry.provider !== OMP_PROVIDER_ID) return false;
    return (filterSelectableModels(entry.models ?? null) ?? []).length > 0;
  });
}

export function buildQuickActionModelSelectorProviders(
  entries: readonly ProviderSnapshotEntry[] | undefined,
  options?: { ompOnly?: boolean },
): ProviderSelectorProvider[] {
  const filtered = options?.ompOnly
    ? (entries ?? []).filter((entry) => entry.provider === OMP_PROVIDER_ID)
    : [...(entries ?? [])];
  return buildSelectableProviderSelectorProviders(filtered);
}

export function findSelectableModelInEntries(
  entries: readonly ProviderSnapshotEntry[] | undefined,
  provider: string,
  modelId: string,
): { entry: ProviderSnapshotEntry; model: AgentModelDefinition } | null {
  const entry = (entries ?? []).find((candidate) => candidate.provider === provider);
  if (!entry || !entry.enabled || entry.status !== "ready") return null;
  const models = filterSelectableModels(entry.models ?? null) ?? [];
  const model = models.find((m) => m.id === modelId || m.aliases?.includes(modelId));
  if (!model) return null;
  return { entry, model };
}

export function getThinkingOptionsForModel(
  entries: readonly ProviderSnapshotEntry[] | undefined,
  provider: string,
  modelId: string,
): AgentSelectOption[] {
  const found = findSelectableModelInEntries(entries, provider, modelId);
  return found?.model.thinkingOptions ?? [];
}

export function normalizeThinkingForModel(
  model: AgentModelDefinition,
  thinkingOptionId?: string | null,
): string | undefined {
  const trimmed = thinkingOptionId?.trim();
  const options = model.thinkingOptions ?? [];
  if (!trimmed) {
    return undefined;
  }
  if (options.length === 0) {
    return undefined;
  }
  const matched = options.find((opt) => opt.id === trimmed);
  return matched ? matched.id : undefined;
}

export type QuickActionModelResolution =
  | {
      status: "resolved";
      selection: ActionModel;
      source: "explicit" | "focused_agent" | "root_agent" | "preferences" | "catalog_default";
      isExplicit: boolean;
    }
  | {
      status: "explicit_invalid";
      error: string;
      explicitSelection: ActionModel;
    }
  | {
      status: "needs_omp_override";
      reason: string;
      followedSelection: ActionModel;
      suggestedSelection: ActionModel | null;
    }
  | {
      status: "needs_selection";
      reason: string;
    };

function pickAgentModel(
  agent: Pick<Agent, "provider" | "model" | "thinkingOptionId" | "runtimeInfo">,
  entries: readonly ProviderSnapshotEntry[] | undefined,
): ActionModel | null {
  const provider = agent.runtimeInfo?.provider ?? agent.provider;
  const modelId = (agent.runtimeInfo?.model ?? agent.model ?? "").trim();
  if (!provider || !modelId) return null;
  const found = findSelectableModelInEntries(entries, provider, modelId);
  if (!found) return null;
  const rawThinking = agent.runtimeInfo?.thinkingOptionId ?? agent.thinkingOptionId ?? undefined;
  const thinkingOptionId = normalizeThinkingForModel(found.model, rawThinking);
  return {
    provider: found.entry.provider,
    model: found.model.id,
    ...(thinkingOptionId ? { thinkingOptionId } : {}),
  };
}

function pickDefaultCatalogModel(
  entries: readonly ProviderSnapshotEntry[] | undefined,
  options?: { preferredProvider?: string; ompOnly?: boolean },
): ActionModel | null {
  const ready = getReadyProviderEntries(entries, { ompOnly: options?.ompOnly });
  if (ready.length === 0) return null;
  const entry =
    (options?.preferredProvider
      ? ready.find((candidate) => candidate.provider === options.preferredProvider)
      : undefined) ??
    ready.find((candidate) => candidate.provider === OMP_PROVIDER_ID) ??
    ready[0];
  if (!entry) return null;
  const models = filterSelectableModels(entry.models ?? null) ?? [];
  const model = models.find((m) => m.isDefault) ?? models[0];
  if (!model) return null;
  return {
    provider: entry.provider,
    model: model.id,
    ...(model.defaultThinkingOptionId ? { thinkingOptionId: model.defaultThinkingOptionId } : {}),
  };
}

function pickPreferencesModel(
  preferences: FormPreferences | null | undefined,
  entries: readonly ProviderSnapshotEntry[] | undefined,
): ActionModel | null {
  if (!preferences) return null;
  const preferredProvider = preferences.provider?.trim();
  if (!preferredProvider) return null;
  const providerPref = preferences.providerPreferences?.[preferredProvider];
  const preferredModel = providerPref?.model?.trim();
  if (preferredModel) {
    const found = findSelectableModelInEntries(entries, preferredProvider, preferredModel);
    if (found) {
      const thinking = normalizeThinkingForModel(
        found.model,
        providerPref?.thinkingByModel?.[found.model.id],
      );
      return {
        provider: found.entry.provider,
        model: found.model.id,
        ...(thinking ? { thinkingOptionId: thinking } : {}),
      };
    }
  }
  return pickDefaultCatalogModel(entries, { preferredProvider });
}

export function resolveQuickActionModel(input: {
  definition: QuickActionDefinition;
  entries: readonly ProviderSnapshotEntry[] | undefined;
  workspaceId: string;
  focusedAgent: Agent | null;
  workspaceAgents: readonly Agent[];
  preferences: FormPreferences | null;
}): QuickActionModelResolution {
  const defaultDiagnosis = isDefaultFallbackDiagnosis(input.definition);
  const explicit = resolveExplicitActionModel(input.definition);

  // 1. Explicit model configured in YAML — never silently switch models.
  if (explicit) {
    if (defaultDiagnosis && explicit.provider !== OMP_PROVIDER_ID) {
      return {
        status: "explicit_invalid",
        explicitSelection: explicit,
        error: `Provider '${explicit.provider}' does not enforce read-only tools for default diagnosis. Switch to an OMP model or write a custom fallback prompt.`,
      };
    }
    const found = findSelectableModelInEntries(input.entries, explicit.provider, explicit.model);
    if (!found) {
      return {
        status: "explicit_invalid",
        explicitSelection: explicit,
        error: `Configured model '${explicit.provider}/${explicit.model}' is not available on this host. Update the action configuration before running.`,
      };
    }
    if (explicit.thinkingOptionId) {
      const supported = (found.model.thinkingOptions ?? []).some(
        (opt) => opt.id === explicit.thinkingOptionId,
      );
      if (!supported) {
        return {
          status: "explicit_invalid",
          explicitSelection: explicit,
          error: `Thinking option '${explicit.thinkingOptionId}' is not supported by '${found.model.id}'. Update the action configuration before running.`,
        };
      }
    }
    return {
      status: "resolved",
      selection: {
        provider: found.entry.provider,
        model: found.model.id,
        ...(explicit.thinkingOptionId ? { thinkingOptionId: explicit.thinkingOptionId } : {}),
      },
      source: "explicit",
      isExplicit: true,
    };
  }

  // 2. Same workspace focused conversation
  const candidates: Array<{
    source: "focused_agent" | "root_agent" | "preferences" | "catalog_default";
    selection: ActionModel | null;
  }> = [];

  if (
    input.focusedAgent &&
    !input.focusedAgent.archivedAt &&
    input.focusedAgent.workspaceId === input.workspaceId
  ) {
    candidates.push({
      source: "focused_agent",
      selection: pickAgentModel(input.focusedAgent, input.entries),
    });
  }

  // 3. Same workspace root conversation (earliest/first unarchived root)
  const rootAgent = input.workspaceAgents
    .filter(
      (agent) =>
        agent.workspaceId === input.workspaceId &&
        !agent.archivedAt &&
        !agent.parentAgentId,
    )
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
  if (rootAgent) {
    candidates.push({
      source: "root_agent",
      selection: pickAgentModel(rootAgent, input.entries),
    });
  }

  // 4. Global new-conversation preferences, then provider catalog default
  candidates.push({
    source: "preferences",
    selection: pickPreferencesModel(input.preferences, input.entries),
  });
  candidates.push({
    source: "catalog_default",
    selection: pickDefaultCatalogModel(input.entries, { ompOnly: defaultDiagnosis }),
  });

  const resolved = candidates.find((candidate) => candidate.selection !== null);
  if (!resolved || !resolved.selection) {
    return {
      status: "needs_selection",
      reason: defaultDiagnosis
        ? "No available OMP model was found. Select an OMP model for this run."
        : "No available model was found. Select a model for this run.",
    };
  }

  // Followed model cannot enforce read-only default diagnosis -> allow one-off OMP override.
  if (defaultDiagnosis && resolved.selection.provider !== OMP_PROVIDER_ID) {
    const suggestedOmp = pickDefaultCatalogModel(input.entries, { ompOnly: true });
    return {
      status: "needs_omp_override",
      reason:
        "The followed workspace model cannot enforce read-only tools for default failure diagnosis. Select an OMP model for this run.",
      followedSelection: resolved.selection,
      suggestedSelection: suggestedOmp,
    };
  }

  return {
    status: "resolved",
    selection: resolved.selection,
    source: resolved.source,
    isExplicit: false,
  };
}
