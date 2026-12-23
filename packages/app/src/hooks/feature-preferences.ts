import type { AgentFeature } from "@omp-desktop/protocol/agent-types";
import { TEAM_SETUP_FEATURE_ID } from "@omp-desktop/protocol/agent-team";
import { FAST_MODE_FEATURE_ID, normalizeFastModeFeatureValue } from "@/agent-controls/policy";
import type { SupportedLocale } from "@/i18n/locales";

export const WORKFLOW_MODE_FEATURE_ID = "workflow_mode";
export const WORKFLOW_LOCALE_FEATURE_ID = "workflow_locale";

const DRAFT_FEATURE_COMPANION_IDS: Record<string, true> = {
  [WORKFLOW_MODE_FEATURE_ID]: true,
  [WORKFLOW_LOCALE_FEATURE_ID]: true,
  goal_objective: true,
  goal_limits: true,
  [TEAM_SETUP_FEATURE_ID]: true,
};

function isGoalCompanion(id: string): boolean {
  return id === "goal_objective" || id === "goal_limits" || id === "goal_status";
}

export function hasTeamWorkflowOption(feature: AgentFeature): boolean {
  return (
    feature.id === WORKFLOW_MODE_FEATURE_ID &&
    feature.type === "select" &&
    feature.options.some(({ id }) => id === "team")
  );
}

export function hasSelectedTeamWorkflowOption(feature: AgentFeature): boolean {
  return feature.type === "select" && feature.value === "team" && hasTeamWorkflowOption(feature);
}

export function resolveWorkflowFeatures(
  features: AgentFeature[] | undefined,
  provider: string | null | undefined,
  allowTeam = false,
): AgentFeature[] | undefined {
  if (!features) return features;
  const workflow = features.find((feature) => feature.id === WORKFLOW_MODE_FEATURE_ID);
  const visible = features.some(({ id }) => isGoalCompanion(id))
    ? features.filter(({ id }) => !isGoalCompanion(id))
    : features;
  if (workflow?.type !== "select") return visible;

  // Session snapshots and cached model catalogs can predate the OMP workflow cutover.
  const isRetired = (id: unknown) => (provider === "omp" ? id === "enhanced" : id === "goal");
  const hidden = ({ id }: { id: string }) => isRetired(id) || (!allowTeam && id === "team");
  const value = isRetired(workflow.value) ? "standard" : workflow.value;
  const resetEffective = isRetired(workflow.effectiveValue);
  if (value === workflow.value && !resetEffective && !workflow.options.some(hidden)) {
    return visible;
  }
  const next = {
    ...workflow,
    value,
    ...(resetEffective ? { effectiveValue: "standard" } : {}),
    options: workflow.options.filter((option) => !hidden(option)),
  };
  return visible.map((feature) => (feature === workflow ? next : feature));
}

export function retainDraftSetupValues(
  values: Record<string, unknown>,
  supportsTeam: boolean,
  supportsGoal = true,
): Record<string, unknown> {
  const selected = values[WORKFLOW_MODE_FEATURE_ID] === "team";
  const removeWorkflow = selected && !supportsTeam;
  const removeSetup = (!selected || !supportsTeam) && Object.hasOwn(values, TEAM_SETUP_FEATURE_ID);
  const goal = values[WORKFLOW_MODE_FEATURE_ID] === "goal";
  const removeGoal = goal && !supportsGoal;
  const removeGoalSettings =
    (!goal || !supportsGoal) &&
    (Object.hasOwn(values, "goal_objective") || Object.hasOwn(values, "goal_limits"));
  if (!removeWorkflow && !removeSetup && !removeGoal && !removeGoalSettings) return values;
  const next = { ...values };
  if (removeWorkflow || removeGoal) delete next[WORKFLOW_MODE_FEATURE_ID];
  if (removeSetup) delete next[TEAM_SETUP_FEATURE_ID];
  if (removeGoalSettings) {
    delete next.goal_objective;
    delete next.goal_limits;
  }
  return next;
}

export function retainDraftWorkflowValues(
  featureValues: Record<string, unknown>,
  supportsTeam = true,
  supportsGoal = true,
): Record<string, unknown> {
  const retained: Record<string, unknown> = {};
  for (const featureId of Object.keys(DRAFT_FEATURE_COMPANION_IDS)) {
    if (Object.prototype.hasOwnProperty.call(featureValues, featureId)) {
      retained[featureId] = featureValues[featureId];
    }
  }
  return retainDraftSetupValues(retained, supportsTeam, supportsGoal);
}

export function pruneFeatureValues(
  featureValues: Record<string, unknown>,
  features: AgentFeature[],
): Record<string, unknown> {
  const availableFeatures = new Map(features.map((feature) => [feature.id, feature]));
  let changed = false;
  const next: Record<string, unknown> = {};

  for (const [featureId, value] of Object.entries(featureValues)) {
    if (
      featureId === "goal_status" ||
      (!availableFeatures.has(featureId) &&
        featureId !== FAST_MODE_FEATURE_ID &&
        DRAFT_FEATURE_COMPANION_IDS[featureId] !== true)
    ) {
      changed = true;
      continue;
    }
    const feature = availableFeatures.get(featureId);
    const normalizedValue =
      featureId === FAST_MODE_FEATURE_ID && feature
        ? normalizeFastModeFeatureValue(feature, value)
        : value;
    // Retain an unsupported tier for when its model returns; never coerce it to Fast.
    const retainedValue = normalizedValue === undefined ? value : normalizedValue;
    if (!Object.is(retainedValue, value)) changed = true;
    next[featureId] = retainedValue;
  }

  return retainDraftSetupValues(
    changed ? next : featureValues,
    features.some(hasTeamWorkflowOption),
  );
}

export function applyWorkflowLocale(
  featureValues: Record<string, unknown>,
  locale: SupportedLocale,
): Record<string, unknown> {
  if (featureValues[WORKFLOW_LOCALE_FEATURE_ID] === locale) {
    return featureValues;
  }
  return {
    ...featureValues,
    [WORKFLOW_LOCALE_FEATURE_ID]: locale,
  };
}

export function applyFeatureValues(
  features: AgentFeature[],
  featureValues: Record<string, unknown>,
): AgentFeature[] {
  if (Object.keys(featureValues).length === 0) {
    return features;
  }

  return features.flatMap<AgentFeature>((feature) => {
    if (isGoalCompanion(feature.id)) return [];
    if (!Object.prototype.hasOwnProperty.call(featureValues, feature.id)) {
      return feature;
    }

    const value =
      feature.id === FAST_MODE_FEATURE_ID
        ? normalizeFastModeFeatureValue(feature, featureValues[feature.id])
        : featureValues[feature.id];
    // A saved tier that this definition cannot represent is unavailable, not
    // the native default and never an implicit ordinary Fast selection.
    if (value === undefined) return feature.id === FAST_MODE_FEATURE_ID ? [] : [feature];
    return {
      ...feature,
      value,
      ...(feature.type === "select" && !Object.is(feature.value, value)
        ? { effectiveValue: null }
        : {}),
    } as AgentFeature;
  });
}

export function resolveFeatureValues(args: {
  features: AgentFeature[];
  persistedFeatureValues: Record<string, unknown>;
  localFeatureValues: Record<string, unknown>;
}): Record<string, unknown> {
  const next: Record<string, unknown> = {};

  for (const feature of args.features) {
    if (isGoalCompanion(feature.id)) continue;
    if (Object.prototype.hasOwnProperty.call(args.localFeatureValues, feature.id)) {
      const value = args.localFeatureValues[feature.id];
      const normalizedValue =
        feature.id === FAST_MODE_FEATURE_ID ? normalizeFastModeFeatureValue(feature, value) : value;
      if (normalizedValue !== undefined) next[feature.id] = normalizedValue;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(args.persistedFeatureValues, feature.id)) {
      const value = args.persistedFeatureValues[feature.id];
      const normalizedValue =
        feature.id === FAST_MODE_FEATURE_ID ? normalizeFastModeFeatureValue(feature, value) : value;
      if (normalizedValue !== undefined) next[feature.id] = normalizedValue;
    }
  }
  // An unavailable native tier is a retained preference, not permission to use
  // a different service. Send it unchanged when starting a later capable model.
  const fastPreference = Object.prototype.hasOwnProperty.call(
    args.localFeatureValues,
    FAST_MODE_FEATURE_ID,
  )
    ? args.localFeatureValues[FAST_MODE_FEATURE_ID]
    : args.persistedFeatureValues[FAST_MODE_FEATURE_ID];
  if (fastPreference !== undefined && next[FAST_MODE_FEATURE_ID] === undefined) {
    next[FAST_MODE_FEATURE_ID] = fastPreference;
  }
  const supportsWorkflow = args.features.some((feature) => feature.id === "workflow_mode");
  if (supportsWorkflow) {
    for (const featureId of Object.keys(DRAFT_FEATURE_COMPANION_IDS)) {
      if (Object.prototype.hasOwnProperty.call(args.localFeatureValues, featureId)) {
        next[featureId] = args.localFeatureValues[featureId];
      }
    }
  }

  return retainDraftSetupValues(next, args.features.some(hasTeamWorkflowOption));
}
