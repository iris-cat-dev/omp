import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import {
  normalizeAgentModelDefinition,
  type AgentModelDefinition,
  type AgentSelectOption,
} from "../../agent-sdk-types.js";
import { configSelect, selectFeature, type ConfigSelect } from "./events.js";

const PROVIDER = "antigravity";

export const ANTIGRAVITY_SIGN_IN_MESSAGE =
  "Sign in to Antigravity on this host by running `agy acp --login` in its terminal, then retry. Desktop does not handle the OAuth code or credentials.";

export const ANTIGRAVITY_MISSING_CLI_MESSAGE =
  "Install the official Google Antigravity CLI on this host and ensure `agy` is on the daemon's PATH, or set OMP_AGY_PATH to its absolute executable path.";

export const ANTIGRAVITY_MODELS_FAILED_MESSAGE =
  "Could not load models from Antigravity CLI. Check network/proxy settings or sign in with `agy acp --login`, then retry.";

export const ANTIGRAVITY_MODELS_TIMEOUT_MESSAGE =
  "Timed out loading models from Antigravity CLI. Check network/proxy settings, then retry.";

export const ANTIGRAVITY_MODELS_EMPTY_MESSAGE =
  "Antigravity CLI returned no available models. Sign in with `agy acp --login` or check network/proxy settings, then retry.";

export class AntigravityAuthRequiredError extends Error {
  readonly code = "AUTH_REQUIRED" as const;

  constructor(message = ANTIGRAVITY_SIGN_IN_MESSAGE) {
    super(message);
    this.name = "AntigravityAuthRequiredError";
  }
}

const AUTH_REQUIRED_PATTERN =
  /\b(?:please\s+(?:sign|log)\s+in|not\s+(?:signed\s+in|logged\s+in|authenticated)|sign\s+in\s+to\s+view|unauthenticated|authentication[_\s]+required|login[_\s]+required)\b/i;

const PROGRESS_LINE_PATTERN = /^fetching\s+available\s+models(?:\.\.\.|…)?$/i;

const EFFORT_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type EffortId = (typeof EFFORT_ORDER)[number];

const EFFORT_RANK = new Map<string, number>(EFFORT_ORDER.map((id, index) => [id, index]));

const EFFORT_LABELS: Record<EffortId, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
};

const ID_EFFORT_SUFFIX = /^(.+)-(off|minimal|low|medium|high|xhigh|max)$/i;
const LABEL_EFFORT_SUFFIX = /^(.*?)\s*\((off|minimal|low|medium|high|xhigh|max)\)\s*$/i;

interface RawModelRow {
  id: string;
  label: string;
  description?: string;
}

interface ParsedEffortSuffix {
  baseId: string;
  effort: EffortId;
  baseLabel: string;
  labelMatchedEffort: boolean;
}

export function isAgyAuthRequired(output: string): boolean {
  return AUTH_REQUIRED_PATTERN.test(output);
}

export function classifyAgyModelsFailure(stderr: string, exitCode: number | null): Error {
  if (isAgyAuthRequired(stderr)) {
    return new AntigravityAuthRequiredError();
  }
  const detail = exitCode !== null ? ` (exit code ${exitCode})` : "";
  return new Error(
    `Could not load models from Antigravity CLI${detail}. Check network/proxy settings or sign in with \`agy acp --login\`, then retry.`,
  );
}

export function parseEffortSuffix(id: string, label?: string): ParsedEffortSuffix | null {
  const idMatch = ID_EFFORT_SUFFIX.exec(id.trim());
  if (!idMatch) return null;
  const baseId = idMatch[1]!.trim();
  const effort = idMatch[2]!.toLowerCase() as EffortId;
  if (!baseId) return null;

  const trimmedLabel = label?.trim() ?? "";
  if (trimmedLabel) {
    const labelMatch = LABEL_EFFORT_SUFFIX.exec(trimmedLabel);
    if (labelMatch && labelMatch[2]!.toLowerCase() === effort && labelMatch[1]!.trim().length > 0) {
      return {
        baseId,
        effort,
        baseLabel: labelMatch[1]!.trim(),
        labelMatchedEffort: true,
      };
    }
  }

  return {
    baseId,
    effort,
    baseLabel: trimmedLabel || baseId,
    labelMatchedEffort: false,
  };
}

function parseRawAgyModelsLines(stdout: string): RawModelRow[] {
  const rows: RawModelRow[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || PROGRESS_LINE_PATTERN.test(line)) continue;
    let id = "";
    let label = "";
    const tabIndex = line.indexOf("\t");
    if (tabIndex > 0) {
      id = line.slice(0, tabIndex).trim();
      label = line.slice(tabIndex + 1).trim();
    } else {
      const columns = line.split(/\s{2,}/);
      if (columns.length >= 2) {
        id = columns[0]!.trim();
        label = columns.slice(1).join(" ").trim();
      } else if (!/\s/.test(line)) {
        id = line;
        label = line;
      } else {
        continue;
      }
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    rows.push({ id, label: label || id });
  }
  return rows;
}

function sortThinkingOptions(options: AgentSelectOption[]): AgentSelectOption[] {
  return [...options].sort((left, right) => {
    const leftRank = EFFORT_RANK.get(left.id.toLowerCase());
    const rightRank = EFFORT_RANK.get(right.id.toLowerCase());
    if (leftRank !== undefined && rightRank !== undefined) return leftRank - rightRank;
    if (leftRank !== undefined) return -1;
    if (rightRank !== undefined) return 1;
    return left.id.localeCompare(right.id);
  });
}

function buildModelsFromRawRows(
  rows: readonly RawModelRow[],
  options?: { defaultModelId?: string | null },
): AgentModelDefinition[] {
  const suffixByRow = rows.map((row) => parseEffortSuffix(row.id, row.label));
  const siblingCounts = new Map<string, number>();
  for (const parsed of suffixByRow) {
    if (!parsed) continue;
    siblingCounts.set(parsed.baseId, (siblingCounts.get(parsed.baseId) ?? 0) + 1);
  }

  interface FamilyAccumulator {
    id: string;
    label: string;
    description?: string;
    aliases: string[];
    efforts: Map<EffortId, { rawId: string; label: string }>;
    firstEffort?: EffortId;
  }

  const order: string[] = [];
  const families = new Map<string, FamilyAccumulator>();

  rows.forEach((row, index) => {
    const parsed = suffixByRow[index];
    const shouldGroup = Boolean(
      parsed && (parsed.labelMatchedEffort || (siblingCounts.get(parsed.baseId) ?? 0) >= 2),
    );
    if (shouldGroup && parsed) {
      let family = families.get(parsed.baseId);
      if (!family) {
        family = {
          id: parsed.baseId,
          label: parsed.baseLabel,
          description: row.description,
          aliases: [],
          efforts: new Map(),
          firstEffort: parsed.effort,
        };
        families.set(parsed.baseId, family);
        order.push(parsed.baseId);
      } else if (parsed.labelMatchedEffort && family.label === family.id) {
        family.label = parsed.baseLabel;
      }
      if (row.id !== family.id && !family.aliases.includes(row.id)) {
        family.aliases.push(row.id);
      }
      if (!family.efforts.has(parsed.effort)) {
        family.efforts.set(parsed.effort, {
          rawId: row.id,
          label: EFFORT_LABELS[parsed.effort],
        });
      }
      return;
    }

    if (!families.has(row.id)) {
      families.set(row.id, {
        id: row.id,
        label: row.label,
        description: row.description,
        aliases: [],
        efforts: new Map(),
      });
      order.push(row.id);
    }
  });

  const preferredDefault = options?.defaultModelId?.trim() || null;
  const preferredDefaultFamily = preferredDefault
    ? (parseEffortSuffix(preferredDefault)?.baseId ?? preferredDefault)
    : null;

  return order.map((familyId, index) => {
    const family = families.get(familyId)!;
    const isDefault = preferredDefault
      ? family.id === preferredDefault ||
        family.id === preferredDefaultFamily ||
        family.aliases.includes(preferredDefault)
      : index === 0;

    let thinkingOptions: AgentSelectOption[] | undefined;
    let defaultThinkingOptionId: string | undefined;
    let variantModelIds: Record<string, string> | undefined;

    if (family.efforts.size > 0) {
      defaultThinkingOptionId = family.efforts.has("high") ? "high" : family.firstEffort;
      variantModelIds = {};
      const unsorted: AgentSelectOption[] = [];
      for (const [effortId, entry] of family.efforts.entries()) {
        variantModelIds[effortId] = entry.rawId;
        unsorted.push({
          id: effortId,
          label: entry.label,
          ...(effortId === defaultThinkingOptionId ? { isDefault: true } : {}),
        });
      }
      thinkingOptions = sortThinkingOptions(unsorted);
    }

    return normalizeAgentModelDefinition({
      provider: PROVIDER,
      id: family.id,
      ...(family.aliases.length > 0 ? { aliases: family.aliases } : {}),
      label: family.label,
      ...(family.description ? { description: family.description } : {}),
      ...(isDefault ? { isDefault: true } : {}),
      ...(thinkingOptions ? { thinkingOptions } : {}),
      ...(defaultThinkingOptionId ? { defaultThinkingOptionId } : {}),
      ...(variantModelIds ? { metadata: { variantModelIds } } : {}),
    });
  });
}

export function parseAgyModelsOutput(stdout: string): AgentModelDefinition[] {
  const rows = parseRawAgyModelsLines(stdout);
  if (rows.length === 0) return [];
  return buildModelsFromRawRows(rows);
}

function findMatchingModel(
  models: readonly AgentModelDefinition[],
  reference: string,
): AgentModelDefinition | undefined {
  const trimmed = reference.trim();
  if (!trimmed) return undefined;
  const direct = models.find((model) => model.id === trimmed || model.aliases?.includes(trimmed));
  if (direct) return direct;
  const stripped = parseEffortSuffix(trimmed);
  if (!stripped) return undefined;
  return models.find(
    (model) =>
      model.id === stripped.baseId ||
      model.aliases?.includes(stripped.baseId) ||
      parseEffortSuffix(model.id)?.baseId === stripped.baseId,
  );
}

function mergeAliases(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
  canonicalId: string,
): string[] | undefined {
  const merged = new Set<string>();
  for (const entry of left ?? []) {
    if (entry && entry !== canonicalId) merged.add(entry);
  }
  for (const entry of right ?? []) {
    if (entry && entry !== canonicalId) merged.add(entry);
  }
  return merged.size > 0 ? [...merged] : undefined;
}

function buildLiveThinkingOptions(
  thinkingOption: ConfigSelect | undefined,
): AgentSelectOption[] | undefined {
  if (!thinkingOption) return undefined;
  const options = selectFeature("thinking", thinkingOption).options;
  return options.length > 0 ? options : undefined;
}

function buildRawRowsFromModelOption(modelOption: ConfigSelect): RawModelRow[] {
  const rows: RawModelRow[] = [];
  for (const choice of selectFeature("model", modelOption).options) {
    const row: RawModelRow = { id: choice.id, label: choice.label };
    if (choice.description) row.description = choice.description;
    rows.push(row);
  }
  return rows;
}

function mergeCatalogModelWithPrior(input: {
  model: AgentModelDefinition;
  prior: AgentModelDefinition | undefined;
  isActiveModel: boolean;
  liveThinkingChoices: AgentSelectOption[] | undefined;
}): AgentModelDefinition {
  const { model, prior, isActiveModel, liveThinkingChoices } = input;
  let thinkingOptions = model.thinkingOptions ?? prior?.thinkingOptions;
  let defaultThinkingOptionId = model.defaultThinkingOptionId ?? prior?.defaultThinkingOptionId;
  if (isActiveModel && liveThinkingChoices) {
    const defaultChoice =
      liveThinkingChoices.find(({ id }) => id === prior?.defaultThinkingOptionId) ??
      liveThinkingChoices.find(({ id }) => id === "high") ??
      liveThinkingChoices[0]!;
    defaultChoice.isDefault = true;
    defaultThinkingOptionId = defaultChoice.id;
    thinkingOptions = liveThinkingChoices;
  }
  const aliases = mergeAliases(
    model.aliases,
    prior ? [prior.id, ...(prior.aliases ?? [])] : undefined,
    model.id,
  );
  const mergedMetadata =
    prior?.metadata || model.metadata ? { ...prior?.metadata, ...model.metadata } : undefined;

  return normalizeAgentModelDefinition({
    ...model,
    ...(aliases ? { aliases } : {}),
    ...(thinkingOptions ? { thinkingOptions } : {}),
    ...(defaultThinkingOptionId ? { defaultThinkingOptionId } : {}),
    ...(mergedMetadata ? { metadata: mergedMetadata } : {}),
  });
}

export function mergeSessionConfigOptionsIntoCatalog(
  existing: readonly AgentModelDefinition[],
  options: readonly SessionConfigOption[],
): AgentModelDefinition[] {
  const modelOption = configSelect(options, "model");
  if (!modelOption) {
    return [...existing];
  }

  const rawRows = buildRawRowsFromModelOption(modelOption);
  if (rawRows.length === 0) {
    return [...existing];
  }

  const thinkingOption = configSelect(options, "thinking");
  const liveThinkingChoices = buildLiveThinkingOptions(thinkingOption);
  const catalogDefault = existing.find((model) => model.isDefault);
  const fromSession = buildModelsFromRawRows(rawRows, {
    defaultModelId: catalogDefault?.id,
  });
  const activeSessionModel = findMatchingModel(fromSession, modelOption.currentValue);

  const merged = fromSession.map((model) =>
    mergeCatalogModelWithPrior({
      model,
      prior: findMatchingModel(existing, model.id),
      isActiveModel: activeSessionModel?.id === model.id,
      liveThinkingChoices,
    }),
  );
  // A session can expose fewer models than `agy models`. It cannot retire the host default.
  if (catalogDefault && !merged.some((model) => model.isDefault)) merged.push(catalogDefault);
  return merged;
}

export interface ResolvedAcpModelSelection {
  value: string;
  inferredThinking?: string;
}

export function resolveAcpModelSelection(
  modelOption: ConfigSelect,
  requestedModel: string,
  requestedThinking?: string | null,
): ResolvedAcpModelSelection | null {
  const trimmedModel = requestedModel.trim();
  if (!trimmedModel) return null;
  const choices = selectFeature("model", modelOption).options;
  const trimmedThinking = requestedThinking?.trim().toLowerCase() || undefined;
  const parsedRequested = parseEffortSuffix(trimmedModel);
  const effectiveThinking = trimmedThinking ?? parsedRequested?.effort;

  // 1. Exact choice match when no flat effort variant overrides it.
  const exact = choices.find((choice) => choice.id === trimmedModel);
  if (exact) {
    return {
      value: exact.id,
      ...(parsedRequested && !trimmedThinking ? { inferredThinking: parsedRequested.effort } : {}),
    };
  }

  // 2. Requested base ID + explicit/inferred effort matches a flat variant choice (e.g. gemini-4-neon + xhigh -> gemini-4-neon-xhigh).
  const baseId = parsedRequested?.baseId ?? trimmedModel;
  if (effectiveThinking) {
    const variant = choices.find(
      (choice) => choice.id.toLowerCase() === `${baseId}-${effectiveThinking}`.toLowerCase(),
    );
    if (variant) {
      return { value: variant.id, inferredThinking: effectiveThinking };
    }
  }

  // 3. Family base match: requested raw variant (gemini-4-neon-high) matches family choice (gemini-4-neon),
  //    or requested family (claude-opus-5-5) matches single-effort choice (claude-opus-5-5-high).
  const familyExact = choices.find((choice) => choice.id === baseId);
  if (familyExact) {
    return {
      value: familyExact.id,
      ...(effectiveThinking ? { inferredThinking: effectiveThinking } : {}),
    };
  }

  const familyVariants = choices.filter(
    (choice) => parseEffortSuffix(choice.id, choice.label)?.baseId === baseId,
  );
  if (familyVariants.length > 0) {
    const matchingEffort = effectiveThinking
      ? familyVariants.find(
          (choice) => parseEffortSuffix(choice.id, choice.label)?.effort === effectiveThinking,
        )
      : undefined;
    const highEffort = familyVariants.find(
      (choice) => parseEffortSuffix(choice.id, choice.label)?.effort === "high",
    );
    const chosen = matchingEffort ?? highEffort ?? familyVariants[0]!;
    return {
      value: chosen.id,
      ...(effectiveThinking ? { inferredThinking: effectiveThinking } : {}),
    };
  }

  return null;
}

export function resolveAcpThinkingChoice(
  thinkingOption: ConfigSelect,
  requestedThinking: string,
): string | null {
  const trimmed = requestedThinking.trim();
  if (!trimmed) return null;
  const choices = selectFeature("thinking", thinkingOption).options;
  const exact = choices.find((choice) => choice.id === trimmed);
  if (exact) return exact.id;
  const caseInsensitive = choices.find(
    (choice) => choice.id.toLowerCase() === trimmed.toLowerCase(),
  );
  return caseInsensitive?.id ?? null;
}

export function resolveAcpModelVariantForThinking(
  modelOption: ConfigSelect,
  currentModelId: string,
  requestedThinking: string,
): string | null {
  const trimmedThinking = requestedThinking.trim().toLowerCase();
  if (!trimmedThinking) return null;
  const parsedCurrent = parseEffortSuffix(currentModelId);
  const baseId = parsedCurrent?.baseId ?? currentModelId.trim();
  if (!baseId) return null;
  const choices = selectFeature("model", modelOption).options;
  const variant = choices.find((choice) => {
    const parsedChoice = parseEffortSuffix(choice.id, choice.label);
    return parsedChoice?.baseId === baseId && parsedChoice.effort === trimmedThinking;
  });
  return variant?.id ?? null;
}

export function inferThinkingFromModelOption(modelOption: ConfigSelect | undefined): string | null {
  if (!modelOption?.currentValue) return null;
  const parsedCurrent = parseEffortSuffix(modelOption.currentValue);
  if (!parsedCurrent) return null;
  const choices = selectFeature("model", modelOption).options;
  const siblingVariants = choices.filter(
    (choice) => parseEffortSuffix(choice.id, choice.label)?.baseId === parsedCurrent.baseId,
  );
  return siblingVariants.length >= 2 ? parsedCurrent.effort : null;
}
