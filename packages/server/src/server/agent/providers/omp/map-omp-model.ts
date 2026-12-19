import type {
  AgentModelDefinition,
  AgentProvider,
  AgentSelectOption,
} from "../../agent-sdk-types.js";
import type { OmpModel, OmpThinkingLevel } from "./rpc-types.js";

export const DEFAULT_OMP_THINKING_LEVEL: OmpThinkingLevel = "medium";

export const OMP_THINKING_OPTIONS: ReadonlyArray<{
  id: OmpThinkingLevel;
  label: string;
  description: string;
  isDefault?: boolean;
}> = [
  { id: "off", label: "Off", description: "No extra reasoning" },
  { id: "minimal", label: "Minimal", description: "Light reasoning" },
  { id: "low", label: "Low", description: "Faster reasoning" },
  { id: "medium", label: "Medium", description: "Balanced reasoning", isDefault: true },
  { id: "high", label: "High", description: "Deeper reasoning" },
  { id: "xhigh", label: "XHigh", description: "Extra-high reasoning" },
  { id: "max", label: "Max", description: "Maximum reasoning" },
] as const;

const PERSISTENT_THINKING_OPTION: (typeof OMP_THINKING_OPTIONS)[number] = {
  id: "persistent",
  label: "Persistent",
  description: "Sustained reasoning for long-running tasks",
};

export function supportsOmpPersistentThinking(model: OmpModel | null | undefined): boolean {
  return model?.reasoning === true && model.thinking?.efforts?.includes("persistent") === true;
}

function mapThinkingOption(
  option: (typeof OMP_THINKING_OPTIONS)[number],
  isDefault?: boolean,
): AgentSelectOption {
  const mapped: AgentSelectOption = {
    id: option.id,
    label: option.label,
    description: option.description,
  };
  if (isDefault ?? option.isDefault) {
    mapped.isDefault = true;
  }
  return mapped;
}

export function mapOmpModel(
  model: OmpModel,
  provider: AgentProvider,
  configuredProviderName?: string,
): AgentModelDefinition {
  const { thinkingOptions, defaultThinkingOptionId } = resolveOmpThinkingConfig(model);
  const providerName = configuredProviderName?.trim() || undefined;
  const { input, output } = model.cost ?? {};
  // Discovery also emits zero placeholders. Only a catalog-marked free model
  // can use zero rates for routing; incomplete rates are not comparable.
  const free = model.tier === "free" && input === 0 && output === 0;
  return {
    provider,
    id: `${model.provider}/${model.id}`,
    label: model.name ?? model.id,
    description: `${model.provider}/${model.id}`,
    metadata: {
      provider: model.provider,
      ...(providerName ? { providerName } : {}),
      modelId: model.id,
      supportsImages: model.input?.includes("image") === true,
      ...(model.serviceTiers ? { serviceTiers: model.serviceTiers } : {}),
    },
    ...(typeof model.contextWindow === "number" &&
    Number.isSafeInteger(model.contextWindow) &&
    model.contextWindow > 0
      ? { contextWindowMaxTokens: model.contextWindow }
      : {}),
    ...(model.int != null ? { intelligenceScore: model.int } : {}),
    ...(typeof input === "number" &&
    Number.isFinite(input) &&
    (input > 0 || free) &&
    typeof output === "number" &&
    Number.isFinite(output) &&
    (output > 0 || free)
      ? { pricing: { input, output } }
      : {}),
    thinkingOptions,
    defaultThinkingOptionId,
  };
}

function resolveOmpThinkingConfig(model: OmpModel): {
  thinkingOptions: AgentSelectOption[] | undefined;
  defaultThinkingOptionId: string | undefined;
} {
  if (!model.reasoning) {
    return { thinkingOptions: undefined, defaultThinkingOptionId: undefined };
  }
  const efforts = model.thinking?.efforts;
  if (!efforts || efforts.length === 0) {
    // Older omp versions don't report per-model thinking config; expose the full set.
    return {
      thinkingOptions: OMP_THINKING_OPTIONS.map((option) => mapThinkingOption(option)),
      defaultThinkingOptionId: DEFAULT_OMP_THINKING_LEVEL,
    };
  }
  const effortSet = new Set(efforts);
  const filtered = OMP_THINKING_OPTIONS.filter((option) => effortSet.has(option.id));
  const persistent = supportsOmpPersistentThinking(model);
  if (persistent && filtered.length === 0) filtered.push(OMP_THINKING_OPTIONS[0]!);
  if (filtered.length === 0) {
    // All reported efforts are unrecognized; fall back to the full set with the standard default.
    return {
      thinkingOptions: OMP_THINKING_OPTIONS.map((option) => mapThinkingOption(option)),
      defaultThinkingOptionId: DEFAULT_OMP_THINKING_LEVEL,
    };
  }
  const reportedDefault = model.thinking?.defaultLevel;
  const defaultThinkingOptionId =
    reportedDefault && filtered.some((option) => option.id === reportedDefault)
      ? reportedDefault
      : (filtered[0]?.id ?? DEFAULT_OMP_THINKING_LEVEL);
  return {
    thinkingOptions: [
      ...filtered.map((option) => mapThinkingOption(option, option.id === defaultThinkingOptionId)),
      ...(persistent ? [mapThinkingOption(PERSISTENT_THINKING_OPTION)] : []),
    ],
    defaultThinkingOptionId,
  };
}
