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
  const available = new Map(
    models
      .filter((model) => model.isSelectable !== false && Number.isFinite(model.intelligenceScore))
      .map((model) => [model.id, model.intelligenceScore!]),
  );
  const selected = new Map<number, { profile: TeamProfile; modelId: string }>();
  for (const profile of setup.workers) {
    const modelId = profile.modelId;
    if (modelId === null) continue;
    const score = available.get(modelId);
    if (score === undefined) continue;
    const prior = selected.get(score);
    if (!prior || compareIds(modelId, prior.modelId) < 0) selected.set(score, { profile, modelId });
  }
  const scores = [...selected.keys()].sort((a, b) => a - b);
  if (!scores.length) throw new Error("No available scored Worker model");
  const rank =
    difficulty === "routine"
      ? 0
      : difficulty === "complex"
        ? scores.length - 1
        : Math.floor(scores.length / 2);
  const score = scores[rank]!;
  return { ...selected.get(score)!, modelSelection: { kind: "score", difficulty, score } };
}
