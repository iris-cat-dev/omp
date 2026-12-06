import type { AgentModelDefinition } from "@omp-desktop/protocol/agent-types";
import { describe, expect, it } from "vitest";
import {
  findModelByReference,
  getModelDraftFeatures,
  getOmpModelDraftFeatures,
} from "./model-catalog";

describe("findModelByReference", () => {
  it("prefers an exact model id over another model's alias", () => {
    const models: AgentModelDefinition[] = [
      {
        provider: "claude",
        id: "canonical-model",
        label: "Canonical model",
        aliases: ["gateway-model"],
      },
      {
        provider: "claude",
        id: "gateway-model",
        label: "Exact gateway model",
      },
    ];

    expect(findModelByReference(models, "gateway-model")?.label).toBe("Exact gateway model");
  });
});

describe("getModelDraftFeatures", () => {
  it("honors capability metadata after an OMP provider is renamed by the registry", () => {
    const model: AgentModelDefinition = {
      provider: "custom-omp",
      id: "provider/model",
      label: "Model",
      metadata: { draftFeatures: [] },
    };
    expect(
      getModelDraftFeatures(model, [
        { id: "fast_mode", label: "Fast", type: "toggle", value: true },
        { id: "other_feature", label: "Other", type: "toggle", value: false },
      ]),
    ).toEqual([{ id: "other_feature", label: "Other", type: "toggle", value: false }]);
  });
});

describe("getOmpModelDraftFeatures", () => {
  function model(id: string, metadata?: AgentModelDefinition["metadata"]): AgentModelDefinition {
    return { provider: "omp", id, label: id, metadata };
  }

  it.each([
    "openai/gpt-first-party",
    "openai-codex/gpt-codex",
    "anthropic/claude-opus-4-8",
    "anthropic/claude-opus-5",
    "anthropic/claude-opus-5-5",
  ])("only offers two-state Fast for undeclared legacy first-party %s", (id) => {
    expect(getOmpModelDraftFeatures(model(id))).toMatchObject([
      { id: "fast_mode", type: "toggle", value: false },
    ]);
  });

  it.each([
    "custom-openai/gpt-third-party",
    "openrouter/gpt-routed",
    "gateway/claude-opus-5",
    "anthropic/claude-sonnet-5",
    "anthropic/claude-opus-4-6",
    "gpt-unqualified",
  ])("does not guess legacy capability for %s", (id) => {
    expect(getOmpModelDraftFeatures(model(id))).toEqual([]);
    expect(
      getOmpModelDraftFeatures(model(id, { serviceTiers: ["priority", "ultrafast"] })),
    ).toEqual([]);
  });

  it.each(["openai", "openai-codex"])(
    "requires explicitly declared Fast and Ultrafast for legacy %s",
    (provider) => {
      const id = `${provider}/gpt`;
      expect(
        getOmpModelDraftFeatures(model(id, { serviceTiers: ["priority", "ultrafast"] })),
      ).toMatchObject([
        {
          id: "fast_mode",
          type: "select",
          value: "off",
          options: [{ id: "off" }, { id: "on" }, { id: "ultrafast" }],
        },
      ]);
      expect(getOmpModelDraftFeatures(model(id, { serviceTiers: ["priority"] }))).toMatchObject([
        { id: "fast_mode", type: "toggle" },
      ]);
      expect(getOmpModelDraftFeatures(model(id, { serviceTiers: ["ultrafast"] }))).toEqual([]);
      expect(getOmpModelDraftFeatures(model(id, { serviceTiers: [] }))).toEqual([]);
    },
  );

  it("preserves the exact modern speed options even when legacy inference would omit them", () => {
    const draftFeatures = [
      {
        id: "fast_mode",
        type: "select",
        label: "Speed",
        value: "off",
        options: [
          { id: "off", label: "Standard" },
          { id: "ultrafast", label: "Ultrafast" },
        ],
      },
    ];
    expect(
      getOmpModelDraftFeatures(
        model("openai-codex/gpt", { draftFeatures, serviceTiers: ["ultrafast"] }),
      ),
    ).toEqual(draftFeatures);
  });

  it("does not override an empty or malformed modern capability declaration", () => {
    for (const draftFeatures of [[], [{ id: "fast_mode" }], null]) {
      expect(
        getOmpModelDraftFeatures(
          model("openai-codex/gpt", { draftFeatures, serviceTiers: ["priority", "ultrafast"] }),
        ),
      ).toEqual([]);
    }
  });
});
