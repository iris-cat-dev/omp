import type { AgentFeature, AgentModelDefinition } from "@omp-desktop/protocol/agent-types";
import { i18n } from "@/i18n/i18next";
import {
  formatAgentFeatureLabel,
  formatAgentFeatureOptionLabel,
  formatThinkingOptionLabel,
} from "@/agent-controls/labels";
import {
  FAST_MODE_FEATURE_ID,
  normalizeFastModeFeatureValue,
  PLAN_MODE_FEATURE_ID,
  type FastModeTier,
} from "@/agent-controls/policy";

export type ExplainedAgentControl = "mode" | "model" | "thinking";
export type FeatureHighlightColor = "blue" | "default" | "green" | "yellow";
export type AgentControlHintKey =
  | "agentControls.hints.thinking"
  | "agentControls.hints.model"
  | "agentControls.hints.mode";
export type FastModeFeature = Extract<AgentFeature, { type: "toggle" | "select" }>;
export interface PartitionedModelFeatures {
  fastMode: FastModeFeature | null;
  remaining: AgentFeature[];
}

export function partitionModelFeatures(
  features: AgentFeature[] | undefined,
): PartitionedModelFeatures {
  let fastMode: FastModeFeature | null = null;
  const remaining: AgentFeature[] = [];
  for (const feature of features ?? []) {
    if (feature.id === FAST_MODE_FEATURE_ID) {
      fastMode = feature;
    } else if (feature.id === "model" || feature.id === "thinking") {
      // Model and thinking belong to the unified model selector and ModelSettingsPanel.
      continue;
    } else {
      remaining.push(feature);
    }
  }
  return { fastMode, remaining };
}

export function getFastModeTier(feature: FastModeFeature | null): FastModeTier | null {
  if (!feature) return null;
  const value = normalizeFastModeFeatureValue(feature, feature.value);
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? "on" : "off";
  return value;
}

export function getAgentControlHintKey(selector: ExplainedAgentControl): AgentControlHintKey {
  switch (selector) {
    case "thinking":
      return "agentControls.hints.thinking";
    case "model":
      return "agentControls.hints.model";
    case "mode":
      return "agentControls.hints.mode";
    default:
      throw new Error("unreachable");
  }
}

export function normalizeModelId(modelId: string | null | undefined): string | null {
  const normalized = typeof modelId === "string" ? modelId.trim() : "";
  if (!normalized) {
    return null;
  }
  return normalized;
}

export function getFeatureTooltip(
  feature: Pick<AgentFeature, "id" | "label" | "tooltip"> & {
    type?: string;
    value?: unknown;
  },
): string {
  if (
    feature.id === FAST_MODE_FEATURE_ID &&
    feature.type === "toggle" &&
    typeof feature.value === "boolean"
  ) {
    return `${i18n.t("shell.commandCenter.fastModeGroupLabel")}: ${i18n.t(
      feature.value ? "shell.commandCenter.settingOn" : "shell.commandCenter.settingOff",
    )}`;
  }
  if (feature.id === FAST_MODE_FEATURE_ID && feature.type === "select") {
    let id = String(feature.value);
    if (typeof feature.value === "boolean") id = feature.value ? "on" : "off";
    const value = formatAgentFeatureOptionLabel(feature.id, { id });
    return `${formatAgentFeatureLabel(feature)}: ${value}. ${i18n.t(
      "agentControls.features.fast.ultrafastDescription",
    )}`;
  }
  return feature.tooltip ?? feature.label;
}

export function isComposerFeatureVisible(feature: Pick<AgentFeature, "id">): boolean {
  return (
    feature.id !== "oauth_account_credential" && feature.id !== "model" && feature.id !== "thinking"
  );
}

export function getFeatureHighlightColor(featureId: string): FeatureHighlightColor {
  switch (featureId) {
    case FAST_MODE_FEATURE_ID:
      return "yellow";
    case "auto_accept":
      return "green";
    case PLAN_MODE_FEATURE_ID:
      return "blue";
    default:
      return "default";
  }
}

function findModelById(
  models: AgentModelDefinition[] | null,
  modelId: string | null,
): AgentModelDefinition | null {
  if (!models || !modelId) {
    return null;
  }
  return (
    models.find((model) => model.id === modelId) ??
    models.find((model) => model.aliases?.includes(modelId)) ??
    null
  );
}

function getFallbackModel(models: AgentModelDefinition[] | null): AgentModelDefinition | null {
  return models?.find((model) => model.isDefault) ?? models?.[0] ?? null;
}

function resolvePreferredModelId(
  runtimeSelectedModel: AgentModelDefinition | null,
  normalizedConfiguredModelId: string | null,
  normalizedRuntimeModelId: string | null,
): string | null {
  return runtimeSelectedModel?.id ?? normalizedConfiguredModelId ?? normalizedRuntimeModelId;
}

function pickSelectedModel(
  models: AgentModelDefinition[] | null,
  preferredModelId: string | null,
  fallbackModel: AgentModelDefinition | null,
): AgentModelDefinition | null {
  if (!models || !preferredModelId) {
    return fallbackModel;
  }
  return findModelById(models, preferredModelId) ?? fallbackModel;
}

function resolveThinkingId(
  explicitThinkingOptionId: string | null | undefined,
  selectedModel: AgentModelDefinition | null,
): string | null {
  if (explicitThinkingOptionId && explicitThinkingOptionId !== "default") {
    return explicitThinkingOptionId;
  }
  return selectedModel?.defaultThinkingOptionId ?? null;
}

type ThinkingOption = NonNullable<AgentModelDefinition["thinkingOptions"]>[number];

function resolveEffectiveThinking(
  thinkingOptions: ThinkingOption[] | null,
  resolvedThinkingId: string | null,
): ThinkingOption | null {
  const selectedThinking =
    thinkingOptions?.find((option) => option.id === resolvedThinkingId) ?? null;
  return selectedThinking ?? thinkingOptions?.[0] ?? null;
}

function resolveModelDisplay(
  selectedModel: AgentModelDefinition | null,
  preferredModelId: string | null,
  fallbackModel: AgentModelDefinition | null,
  unknownModelLabel: string,
): { activeModelId: string | null; displayModel: string } {
  return {
    activeModelId: selectedModel?.id ?? preferredModelId ?? null,
    displayModel:
      selectedModel?.label ?? preferredModelId ?? fallbackModel?.label ?? unknownModelLabel,
  };
}

function resolveThinkingDisplay(
  effectiveThinking: ThinkingOption | null,
  selectedThinkingId: string | null,
  unknownThinkingLabel: string,
): string {
  if (effectiveThinking) {
    return formatThinkingOptionLabel(effectiveThinking);
  }

  if (selectedThinkingId) {
    return formatThinkingOptionLabel({ id: selectedThinkingId });
  }

  return unknownThinkingLabel;
}

export function resolveAgentModelSelection(input: {
  models: AgentModelDefinition[] | null;
  runtimeModelId: string | null | undefined;
  configuredModelId: string | null | undefined;
  explicitThinkingOptionId: string | null | undefined;
}) {
  const { models, runtimeModelId, configuredModelId, explicitThinkingOptionId } = input;
  const normalizedRuntimeModelId = normalizeModelId(runtimeModelId);
  const normalizedConfiguredModelId = normalizeModelId(configuredModelId);

  const runtimeSelectedModel = findModelById(models, normalizedRuntimeModelId);
  const preferredModelId = resolvePreferredModelId(
    runtimeSelectedModel,
    normalizedConfiguredModelId,
    normalizedRuntimeModelId,
  );
  const fallbackModel = getFallbackModel(models);
  const selectedModel = pickSelectedModel(models, preferredModelId, fallbackModel);

  const { activeModelId, displayModel } = resolveModelDisplay(
    selectedModel,
    preferredModelId,
    fallbackModel,
    i18n.t("agentControls.model.unknown"),
  );

  const thinkingOptions = selectedModel?.thinkingOptions ?? null;
  const resolvedThinkingId = resolveThinkingId(explicitThinkingOptionId, selectedModel);
  const effectiveThinking = resolveEffectiveThinking(thinkingOptions, resolvedThinkingId);
  const selectedThinkingId = effectiveThinking?.id ?? null;
  const displayThinking = resolveThinkingDisplay(
    effectiveThinking,
    selectedThinkingId,
    i18n.t("agentControls.thinking.unknown"),
  );

  return {
    selectedModel,
    activeModelId,
    displayModel,
    thinkingOptions,
    selectedThinkingId,
    displayThinking,
  };
}

type SelectAgentFeature = Extract<AgentFeature, { type: "select" }>;

function findSelectFeature(
  features: readonly AgentFeature[] | undefined,
  id: string,
): SelectAgentFeature | undefined {
  return features?.find(
    (feature): feature is SelectAgentFeature => feature.type === "select" && feature.id === id,
  );
}

function buildLiveThinkingOptions(
  thinkingFeature: SelectAgentFeature | undefined,
): AgentModelDefinition["thinkingOptions"] {
  if (!thinkingFeature || thinkingFeature.options.length === 0) return undefined;
  const result: NonNullable<AgentModelDefinition["thinkingOptions"]> = [];
  for (const option of thinkingFeature.options) {
    const entry: NonNullable<AgentModelDefinition["thinkingOptions"]>[number] = {
      id: option.id,
      label: option.label,
    };
    if (option.description) entry.description = option.description;
    if (option.id === thinkingFeature.value) entry.isDefault = true;
    result.push(entry);
  }
  return result;
}

function isMatchingLiveAntigravityOption(
  activeValue: string | null,
  optionId: string,
  catalogModel: AgentModelDefinition | null,
): boolean {
  if (!activeValue) return false;
  if (activeValue === optionId) return true;
  if (!catalogModel) return false;
  return catalogModel.id === activeValue || catalogModel.aliases?.includes(activeValue) === true;
}

function resolveLiveAntigravityThinking(input: {
  catalogModel: AgentModelDefinition | null;
  isActive: boolean;
  liveThinkingOptions: AgentModelDefinition["thinkingOptions"];
  liveThinkingValue: string | null | undefined;
}): Pick<AgentModelDefinition, "thinkingOptions" | "defaultThinkingOptionId"> {
  const { catalogModel, isActive, liveThinkingOptions, liveThinkingValue } = input;
  if (isActive && liveThinkingOptions) {
    return {
      thinkingOptions: liveThinkingOptions,
      defaultThinkingOptionId: liveThinkingValue ?? catalogModel?.defaultThinkingOptionId,
    };
  }
  return {
    thinkingOptions: catalogModel?.thinkingOptions,
    defaultThinkingOptionId: catalogModel?.defaultThinkingOptionId,
  };
}

function buildLiveAntigravityModelDefinition(input: {
  option: SelectAgentFeature["options"][number];
  catalogModel: AgentModelDefinition | null;
  isActive: boolean;
  liveThinkingOptions: AgentModelDefinition["thinkingOptions"];
  liveThinkingValue: string | null | undefined;
}): AgentModelDefinition {
  const { option, catalogModel, isActive } = input;
  const canonicalId = catalogModel?.id ?? option.id;
  const model: AgentModelDefinition = {
    provider: "antigravity",
    id: canonicalId,
    label: catalogModel?.label ?? option.label,
  };
  const aliases = new Set<string>(catalogModel?.aliases);
  if (option.id !== canonicalId) aliases.add(option.id);
  if (aliases.size > 0) model.aliases = [...aliases];

  const description = option.description ?? catalogModel?.description;
  if (description) model.description = description;
  if (isActive) model.isDefault = true;

  const { thinkingOptions, defaultThinkingOptionId } = resolveLiveAntigravityThinking(input);
  if (thinkingOptions) model.thinkingOptions = thinkingOptions;
  if (defaultThinkingOptionId) model.defaultThinkingOptionId = defaultThinkingOptionId;
  if (catalogModel?.metadata) model.metadata = catalogModel.metadata;
  return model;
}

export function resolveLiveAntigravityModels(
  snapshotModels: AgentModelDefinition[] | null,
  features: readonly AgentFeature[] | undefined,
): AgentModelDefinition[] | null {
  const modelFeature = findSelectFeature(features, "model");
  if (!modelFeature || modelFeature.options.length === 0) {
    return snapshotModels;
  }
  const thinkingFeature = findSelectFeature(features, "thinking");
  const liveThinkingOptions = buildLiveThinkingOptions(thinkingFeature);
  const resolved: AgentModelDefinition[] = [];
  const seenIds = new Set<string>();

  for (const option of modelFeature.options) {
    const catalogModel = findModelById(snapshotModels, option.id);
    const canonicalId = catalogModel?.id ?? option.id;
    if (seenIds.has(canonicalId)) continue;
    seenIds.add(canonicalId);
    resolved.push(
      buildLiveAntigravityModelDefinition({
        option,
        catalogModel,
        isActive: isMatchingLiveAntigravityOption(modelFeature.value, option.id, catalogModel),
        liveThinkingOptions,
        liveThinkingValue: thinkingFeature?.value,
      }),
    );
  }

  return resolved;
}
