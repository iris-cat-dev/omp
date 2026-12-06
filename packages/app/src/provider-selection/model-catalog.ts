import type { AgentFeature, AgentModelDefinition } from "@omp-desktop/protocol/agent-types";
import { AgentFeatureSchema } from "@omp-desktop/protocol/messages";
import { FAST_MODE_FEATURE_ID } from "@/agent-controls/policy";

export function findModelByReference(
  models: AgentModelDefinition[] | null,
  modelId: string,
): AgentModelDefinition | null {
  if (!models || models.length === 0) return null;
  const normalizedModelId = modelId.trim();
  if (!normalizedModelId) return null;
  return (
    models.find((model) => model.id === normalizedModelId) ??
    models.find((model) => model.aliases?.includes(normalizedModelId)) ??
    null
  );
}

export function filterSelectableModels(
  models: AgentModelDefinition[] | null,
): AgentModelDefinition[] | null {
  return models?.filter((model) => model.isSelectable !== false) ?? null;
}

/**
 * Catalog capabilities supersede old session snapshots, including removal of
 * Fast when the newly selected model does not support it. Other dynamic
 * features still come from the session metadata path.
 */
export function getModelDraftFeatures(
  model: AgentModelDefinition | null,
  sessionFeatures?: AgentFeature[],
): AgentFeature[] | undefined {
  if (!model) return sessionFeatures;
  const parsed = AgentFeatureSchema.array().safeParse(model.metadata?.draftFeatures);
  if (!parsed.success) return sessionFeatures;
  return [
    ...(sessionFeatures ?? []).filter(
      (feature) => feature.id !== "fast_mode" && feature.id !== "workflow_mode",
    ),
    ...parsed.data,
  ];
}

export function getOmpModelDraftFeatures(
  model: AgentModelDefinition | null,
): AgentFeature[] | undefined {
  if (!model) return undefined;
  const metadata = model.metadata;
  // Only old catalogs without a declaration may use the static fallback.
  if (metadata?.draftFeatures !== undefined) return getModelDraftFeatures(model) ?? [];

  const reference = resolveLegacyOmpModelReference(model);
  if (!reference) return [];
  const { provider, modelId } = reference;
  const openai = provider === "openai" || provider === "openai-codex";
  if (!openai && !isLegacyDirectClaude(provider, modelId, metadata?.api)) return [];

  const tiers = metadata?.serviceTiers;
  // Older catalogs lack wire API, origin and runtime capability evidence. Only
  // trust first-party tiers and require both declarations for a three-way control.
  if (tiers !== undefined && !declaresLegacyPriority(tiers)) return [];

  const details = {
    id: FAST_MODE_FEATURE_ID,
    label: "Fast mode",
    tooltip:
      "Requires provider access. Model capability does not guarantee account access or speed.",
    icon: "zap",
  };
  return openai && tiers?.includes("ultrafast")
    ? [
        {
          ...details,
          type: "select",
          value: "off",
          options: [
            { id: "off", label: "Standard" },
            { id: "on", label: "Fast" },
            { id: "ultrafast", label: "Ultrafast" },
          ],
        },
      ]
    : [{ ...details, type: "toggle", value: false }];
}

function resolveLegacyOmpModelReference(model: AgentModelDefinition) {
  const { id, metadata } = model;
  const separator = id.indexOf("/");
  const provider = separator > 0 ? id.slice(0, separator) : metadata?.provider;
  const modelId = separator > 0 ? id.slice(separator + 1) : id;
  if (!modelId || (metadata?.provider !== undefined && metadata.provider !== provider)) return null;
  if (metadata?.modelId !== undefined && metadata.modelId !== modelId) return null;
  return { provider, modelId };
}

function isLegacyDirectClaude(provider: unknown, modelId: string, api: unknown): boolean {
  return (
    provider === "anthropic" &&
    (api === undefined || api === "anthropic-messages") &&
    (modelId === "claude-opus-4-8" || modelId === "claude-opus-5" || modelId === "claude-opus-5-5")
  );
}

function declaresLegacyPriority(tiers: unknown): tiers is string[] {
  return (
    Array.isArray(tiers) &&
    tiers.every((tier) => typeof tier === "string") &&
    tiers.includes("priority")
  );
}
