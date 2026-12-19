import { describe, expect, test } from "vitest";

import { mapOmpModel } from "./map-omp-model.js";
import { OmpModelSchema, type OmpModel } from "./rpc-types.js";

function baseModel(overrides: Partial<OmpModel> = {}): OmpModel {
  return {
    provider: "pioneer",
    id: "canada-quant/glm-5.2",
    name: "GLM-5.2",
    ...overrides,
  };
}

test("reports whether OMP will forward images to this model", () => {
  expect(mapOmpModel(baseModel({ input: ["text", "image"] }), "omp").metadata?.supportsImages).toBe(
    true,
  );
  expect(mapOmpModel(baseModel({ input: ["text"] }), "omp").metadata?.supportsImages).toBe(false);
  expect(mapOmpModel(baseModel(), "omp").metadata?.supportsImages).toBe(false);
});

test("does not drop models with unknown scores or treat them as zero", () => {
  for (const int of [undefined, null, "57.3", Infinity]) {
    const model = OmpModelSchema.parse({ ...baseModel(), int });
    expect(mapOmpModel(model, "omp")).not.toHaveProperty("intelligenceScore");
  }

  const scored = OmpModelSchema.parse({ ...baseModel(), int: 0 });
  expect(mapOmpModel(scored, "omp").intelligenceScore).toBe(0);
});

test("only exposes comparable Team routing prices, not discovery's implicit zeros", () => {
  for (const cost of [{ input: 0, output: 0 }, { input: 0, output: 3 }, { input: 1 }]) {
    expect(mapOmpModel(baseModel({ cost }), "omp")).not.toHaveProperty("pricing");
  }
  expect(mapOmpModel(baseModel({ cost: { input: 1, output: 3 } }), "omp").pricing).toEqual({
    input: 1,
    output: 3,
  });
  const free = OmpModelSchema.parse({
    ...baseModel(),
    tier: "free",
    cost: { input: 0, output: 0 },
  });
  expect(mapOmpModel(free, "omp").pricing).toEqual({ input: 0, output: 0 });
});

describe("mapOmpModel thinking options", () => {
  test("limits thinking options to the model's reported efforts", () => {
    const model = baseModel({
      reasoning: true,
      thinking: {
        mode: "effort",
        efforts: ["high", "xhigh"],
        defaultLevel: "xhigh",
        effortMap: { high: "high", xhigh: "max" },
      },
    });

    const result = mapOmpModel(model, "omp");

    expect(result.thinkingOptions?.map((option) => option.id)).toEqual(["high", "xhigh"]);
    expect(result.defaultThinkingOptionId).toBe("xhigh");
    expect(result.thinkingOptions?.find((option) => option.isDefault)?.id).toBe("xhigh");
  });

  test("exposes Persistent only as an explicit effort, never a reported default", () => {
    const result = mapOmpModel(
      baseModel({
        reasoning: true,
        thinking: { efforts: ["high", "persistent"], defaultLevel: "persistent" },
      }),
      "omp",
    );
    expect(result.thinkingOptions).toEqual([
      expect.objectContaining({ id: "high", isDefault: true }),
      expect.objectContaining({ id: "persistent", label: "Persistent" }),
    ]);
    expect(result.thinkingOptions?.at(-1)?.isDefault).toBeUndefined();
    expect(result.defaultThinkingOptionId).toBe("high");
  });

  test("keeps an off option when Persistent is the only reported effort", () => {
    const result = mapOmpModel(
      baseModel({ reasoning: true, thinking: { efforts: ["persistent"] } }),
      "omp",
    );
    expect(result.thinkingOptions?.map(({ id }) => id)).toEqual(["off", "persistent"]);
    expect(result.defaultThinkingOptionId).toBe("off");
  });

  test("does not infer Persistent from effort aliases or non-reasoning model metadata", () => {
    const thinking = { efforts: ["high"], effortMap: { high: "persistent" } };
    expect(
      mapOmpModel(baseModel({ reasoning: true, thinking }), "omp").thinkingOptions?.map(
        ({ id }) => id,
      ),
    ).toEqual(["high"]);
    expect(
      mapOmpModel(baseModel({ reasoning: false, thinking: { efforts: ["persistent"] } }), "omp")
        .thinkingOptions,
    ).toBeUndefined();
  });

  test("exposes the full set when reasoning is true but no thinking config is reported", () => {
    const model = baseModel({ reasoning: true });

    const result = mapOmpModel(model, "omp");

    expect(result.thinkingOptions?.map((option) => option.id)).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(result.defaultThinkingOptionId).toBe("medium");
  });

  test("exposes the full set when efforts is empty", () => {
    const model = baseModel({
      reasoning: true,
      thinking: { mode: "effort", efforts: [], defaultLevel: "high" },
    });

    const result = mapOmpModel(model, "omp");

    expect(result.thinkingOptions?.map((option) => option.id)).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });

  test("omits thinking options entirely when reasoning is false", () => {
    const model = baseModel({ reasoning: false });

    const result = mapOmpModel(model, "omp");

    expect(result.thinkingOptions).toBeUndefined();
    expect(result.defaultThinkingOptionId).toBeUndefined();
  });

  test("omits thinking options when reasoning is absent", () => {
    const model = baseModel({});

    const result = mapOmpModel(model, "omp");

    expect(result.thinkingOptions).toBeUndefined();
    expect(result.defaultThinkingOptionId).toBeUndefined();
  });

  test("falls back to the first available option when defaultLevel is not in efforts", () => {
    const model = baseModel({
      reasoning: true,
      thinking: { mode: "effort", efforts: ["low", "high"], defaultLevel: "xhigh" },
    });

    const result = mapOmpModel(model, "omp");

    expect(result.thinkingOptions?.map((option) => option.id)).toEqual(["low", "high"]);
    expect(result.defaultThinkingOptionId).toBe("low");
    expect(result.thinkingOptions?.find((option) => option.isDefault)?.id).toBe("low");
  });

  test("uses the first option as default when defaultLevel is absent", () => {
    const model = baseModel({
      reasoning: true,
      thinking: { mode: "effort", efforts: ["low", "medium", "high"] },
    });

    const result = mapOmpModel(model, "omp");

    expect(result.thinkingOptions?.map((option) => option.id)).toEqual(["low", "medium", "high"]);
    expect(result.defaultThinkingOptionId).toBe("low");
  });

  test("falls back to the full set when every reported effort is unknown", () => {
    const model = baseModel({
      reasoning: true,
      thinking: { mode: "effort", efforts: ["ultra", "turbo"], defaultLevel: "turbo" },
    });

    const result = mapOmpModel(model, "omp");

    expect(result.thinkingOptions?.map((option) => option.id)).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(result.defaultThinkingOptionId).toBe("medium");
  });

  test("preserves provider and model id in the mapped definition", () => {
    const model = baseModel({
      reasoning: true,
      thinking: { mode: "effort", efforts: ["high", "xhigh"], defaultLevel: "xhigh" },
    });

    const result = mapOmpModel(model, "omp");

    expect(result.provider).toBe("omp");
    expect(result.id).toBe("pioneer/canada-quant/glm-5.2");
    expect(result.metadata).toMatchObject({ provider: "pioneer", modelId: "canada-quant/glm-5.2" });
  });

  test("uses a Unicode provider name only for display", () => {
    expect(mapOmpModel(baseModel(), "omp", "  我的模型 / 实验室  ")).toMatchObject({
      id: "pioneer/canada-quant/glm-5.2",
      description: "pioneer/canada-quant/glm-5.2",
      metadata: {
        provider: "pioneer",
        providerName: "我的模型 / 实验室",
        modelId: "canada-quant/glm-5.2",
      },
    });
  });

  test.each([undefined, "", "  "])("omits blank provider names from metadata for %s", (name) => {
    const model = mapOmpModel(baseModel(), "omp", name);
    expect(model.metadata).not.toHaveProperty("providerName");
  });

  test("maps a valid context window into the agent model definition", () => {
    expect(mapOmpModel(baseModel({ contextWindow: 1_000_000 }), "omp")).toMatchObject({
      contextWindowMaxTokens: 1_000_000,
    });
  });

  test.each([null, undefined, 0, -1, 1.5])(
    "omits an invalid context window value %s",
    (contextWindow) => {
      expect(
        mapOmpModel(baseModel({ contextWindow }), "omp").contextWindowMaxTokens,
      ).toBeUndefined();
    },
  );
});
