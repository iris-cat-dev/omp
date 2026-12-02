import type {
  TeamDifficulty,
  TeamRoutingPolicy,
  TeamSetup,
} from "@omp-desktop/protocol/agent-team";
import { describe, expect, test } from "vitest";
import { mapOmpModel } from "../providers/omp/map-omp-model.js";
import { OmpModelSchema } from "../providers/omp/rpc-types.js";
import { chooseScoredWorkerModel } from "./model-routing.js";

function model(id: string, int?: number, cost?: Record<string, unknown>, tier?: "free") {
  return mapOmpModel(OmpModelSchema.parse({ provider: "fixture", id, int, cost, tier }), "omp");
}

function setupFor(modelIds: (string | null)[], routingPolicy?: TeamRoutingPolicy): TeamSetup {
  return {
    workers: modelIds.map((modelId, index) => ({
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      name: `Worker ${index + 1}`,
      modelId,
    })),
    maxParallel: 3,
    modelRouting: "score",
    ...(routingPolicy === undefined ? {} : { routingPolicy }),
  };
}

describe("scored Team model routing", () => {
  const models = [
    model("a-lower", 10, { input: 0, output: 0 }, "free"),
    model("second", 20, { input: 1, output: 1 }),
    model("a-middle-unknown", 40),
    model("b-middle-expensive", 40, { input: 1, output: 10 }),
    model("c-middle-cheap", 40, { input: 2, output: 1 }),
    model("z-upper", 60, { input: 0, output: 0 }, "free"),
    model("a-high-unknown", 90),
    model("b-high", 90, { input: 3, output: 5 }),
  ];

  test.each<{
    policy?: TeamRoutingPolicy;
    difficulty: TeamDifficulty;
    winner: string;
    score: number;
  }>([
    { difficulty: "standard", winner: "c-middle-cheap", score: 40 },
    { policy: "cheap", difficulty: "routine", winner: "a-lower", score: 10 },
    { policy: "cheap", difficulty: "standard", winner: "z-upper", score: 60 },
    { policy: "cheap", difficulty: "complex", winner: "b-high", score: 90 },
    { policy: "best", difficulty: "standard", winner: "b-high", score: 90 },
  ])("routes $difficulty with $policy policy", ({ policy, difficulty, winner, score }) => {
    const setup = setupFor(models.map(({ id }) => id).reverse(), policy);
    expect(chooseScoredWorkerModel(setup, models, difficulty)).toEqual({
      profile: setup.workers.find(({ modelId }) => modelId === `fixture/${winner}`),
      modelId: `fixture/${winner}`,
      modelSelection: { kind: "score", difficulty, score, policy: policy ?? "balanced" },
    });
  });

  test("only ranks explicit, selectable, scored models and breaks equal prices by stable ID", () => {
    const catalog = [
      model("z-tie", 10, { input: 3, output: 1 }),
      model("a-tie", 10, { input: 1, output: 3 }),
      model("unscored", undefined, { input: 0, output: 0 }),
      { ...model("unselectable", 20, { input: 0, output: 0 }), isSelectable: false },
      model("unlisted", 30, { input: 0, output: 0 }),
    ];
    const setup = setupFor(
      [...catalog.slice(0, -1).map(({ id }) => id), null, "fixture/stale"],
      "best",
    );
    expect(chooseScoredWorkerModel(setup, catalog, "complex").modelId).toBe("fixture/a-tie");
    expect(
      chooseScoredWorkerModel({ ...setup, routingPolicy: "cheap" }, catalog, "routine").modelId,
    ).toBe("fixture/a-tie");
  });

  test("does not guess missing or invalid prices or move below the Cheap score floor", () => {
    const catalog = [
      model("below-floor", 10, { input: 0, output: 0 }, "free"),
      model("b-no-price", 20),
      model("a-no-price", 20),
      model("partial", 20, { input: 0 }),
      model("string", 20, { input: "0", output: 0 }),
      model("negative", 20, { input: -1, output: 0 }),
      model("infinite", 20, { input: 0, output: Infinity }),
    ];
    const setup = setupFor(
      catalog.map(({ id }) => id),
      "cheap",
    );
    expect(() => chooseScoredWorkerModel(setup, catalog, "standard")).toThrow(/Manual or Balanced/);
    expect(
      chooseScoredWorkerModel({ ...setup, routingPolicy: "balanced" }, catalog, "standard").modelId,
    ).toBe("fixture/a-no-price");
  });
});
