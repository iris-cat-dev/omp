import type {
  TeamDifficulty,
  TeamModelSelection,
  TeamProfile,
  TeamSetup,
} from "@omp-desktop/protocol/agent-team";
import type { AgentModelDefinition } from "../agent-sdk-types.js";

function compareIds(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length) {
    const x = a.codePointAt(i)!;
    const y = b.codePointAt(i)!;
    if (x !== y) return x - y;
    i += x > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

type RatedProfile = {
  profile: TeamProfile;
  modelId: string;
  pricing: AgentModelDefinition["pricing"];
};
const NO_PRICED_MODEL =
  "No eligible scored Worker model has known pricing. Use Manual or Balanced routing.";

function compareRatedProfiles(a: RatedProfile, b: RatedProfile): number {
  if (a.pricing && b.pricing) {
    const aTotal = a.pricing.input + a.pricing.output;
    const bTotal = b.pricing.input + b.pricing.output;
    if (aTotal !== bTotal) return aTotal - bTotal;
    if (aTotal === Infinity) {
      // Both rates are finite, but their sums overflow. Compare half-sums instead.
      const difference =
        a.pricing.input / 2 + a.pricing.output / 2 - (b.pricing.input / 2 + b.pricing.output / 2);
      if (difference !== 0) return difference;
    }
  } else if (a.pricing || b.pricing) {
    return a.pricing ? -1 : 1;
  }
  return compareIds(a.modelId, b.modelId);
}

export function chooseScoredWorkerModel(
  setup: TeamSetup,
  models: readonly AgentModelDefinition[],
  difficulty: TeamDifficulty,
): {
  profile: TeamProfile;
  modelId: string;
  modelSelection: Extract<TeamModelSelection, { kind: "score" }>;
} {
  if (setup.modelRouting !== "score")
    throw new Error("Automatic model selection is not enabled for this Team");
  const policy = setup.routingPolicy ?? "balanced";
  const available = new Map<string, AgentModelDefinition>();
  for (const model of models) {
    if (model.isSelectable !== false && Number.isFinite(model.intelligenceScore)) {
      available.set(model.id, model);
    }
  }
  const selected = new Map<number, RatedProfile>();
  for (const profile of setup.workers) {
    if ((profile.provider ?? "omp") !== "omp") continue;
    const modelId = profile.modelId;
    if (modelId === null) continue;
    const model = available.get(modelId);
    if (!model || model.intelligenceScore === undefined) continue;
    const score = model.intelligenceScore;
    const candidate = { profile, modelId, pricing: model.pricing };
    const prior = selected.get(score);
    if (!prior || compareRatedProfiles(candidate, prior) < 0) selected.set(score, candidate);
  }
  const scores = [...selected.keys()].sort((a, b) => a - b);
  if (!scores.length) {
    throw new Error(policy === "cheap" ? NO_PRICED_MODEL : "No available scored Worker model");
  }
  const rank =
    difficulty === "routine"
      ? 0
      : difficulty === "complex"
        ? scores.length - 1
        : Math.floor(scores.length / 2);
  let score = scores[policy === "best" ? scores.length - 1 : rank]!;
  let chosen = selected.get(score)!;
  if (policy === "cheap") {
    for (let i = rank + 1; i < scores.length; i++) {
      const otherScore = scores[i]!;
      const candidate = selected.get(otherScore)!;
      if (compareRatedProfiles(candidate, chosen) < 0) {
        score = otherScore;
        chosen = candidate;
      }
    }
    if (!chosen.pricing) throw new Error(NO_PRICED_MODEL);
  }
  return {
    profile: chosen.profile,
    modelId: chosen.modelId,
    modelSelection: { kind: "score", difficulty, score, policy },
  };
}
