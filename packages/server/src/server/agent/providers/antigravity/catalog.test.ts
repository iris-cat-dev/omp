import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import { describe, expect, test } from "vitest";
import {
  ANTIGRAVITY_SIGN_IN_MESSAGE,
  AntigravityAuthRequiredError,
  classifyAgyModelsFailure,
  inferThinkingFromModelOption,
  mergeSessionConfigOptionsIntoCatalog,
  parseAgyModelsOutput,
  resolveAcpModelSelection,
  resolveAcpModelVariantForThinking,
  resolveAcpThinkingChoice,
} from "./catalog.js";
import type { ConfigSelect } from "./events.js";

const SAMPLE_AGY_MODELS_STDOUT = [
  "gemini-4-neon-high\tGemini 4 Neon (High)",
  "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
  "gemini-4-neon-medium\tGemini 4 Neon (Medium)",
  "gemini-4-neon-low\tGemini 4 Neon (Low)",
  "gemini-4-carbon-high\tGemini 4 Carbon (High)",
  "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
  "claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)",
].join("\n");

describe("parseAgyModelsOutput", () => {
  test("groups effort variants into standard AgentModelDefinition entries with sorted thinking options and aliases", () => {
    const models = parseAgyModelsOutput(SAMPLE_AGY_MODELS_STDOUT);

    expect(models).toEqual([
      {
        provider: "antigravity",
        id: "gemini-4-neon",
        aliases: [
          "gemini-4-neon-high",
          "gemini-4-neon-xhigh",
          "gemini-4-neon-medium",
          "gemini-4-neon-low",
        ],
        label: "Gemini 4 Neon",
        isDefault: true,
        thinkingOptions: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High", isDefault: true },
          { id: "xhigh", label: "XHigh" },
        ],
        defaultThinkingOptionId: "high",
        metadata: {
          variantModelIds: {
            high: "gemini-4-neon-high",
            xhigh: "gemini-4-neon-xhigh",
            medium: "gemini-4-neon-medium",
            low: "gemini-4-neon-low",
          },
        },
      },
      {
        provider: "antigravity",
        id: "gemini-4-carbon",
        aliases: ["gemini-4-carbon-high"],
        label: "Gemini 4 Carbon",
        thinkingOptions: [{ id: "high", label: "High", isDefault: true }],
        defaultThinkingOptionId: "high",
        metadata: {
          variantModelIds: { high: "gemini-4-carbon-high" },
        },
      },
      {
        provider: "antigravity",
        id: "claude-opus-5-5",
        aliases: ["claude-opus-5-5-high"],
        label: "Claude Opus 5.5",
        thinkingOptions: [{ id: "high", label: "High", isDefault: true }],
        defaultThinkingOptionId: "high",
        metadata: {
          variantModelIds: { high: "claude-opus-5-5-high" },
        },
      },
      {
        provider: "antigravity",
        id: "claude-sonnet-5-5",
        aliases: ["claude-sonnet-5-5-high"],
        label: "Claude Sonnet 5.5",
        thinkingOptions: [{ id: "high", label: "High", isDefault: true }],
        defaultThinkingOptionId: "high",
        metadata: {
          variantModelIds: { high: "claude-sonnet-5-5-high" },
        },
      },
    ]);
  });

  test("ignores progress lines, supports space-aligned output, and does not falsely split non-effort names", () => {
    const models = parseAgyModelsOutput(
      [
        "Fetching available models...",
        "qwen-3-max    Qwen 3 Max",
        "gemini-2.5-pro    Gemini 2.5 Pro",
        "gemini-2.5-pro    Gemini 2.5 Pro",
      ].join("\n"),
    );

    expect(models).toEqual([
      {
        provider: "antigravity",
        id: "qwen-3-max",
        label: "Qwen 3 Max",
        isDefault: true,
      },
      {
        provider: "antigravity",
        id: "gemini-2.5-pro",
        label: "Gemini 2.5 Pro",
      },
    ]);
  });
});

describe("classifyAgyModelsFailure", () => {
  test("classifies official agy unauthenticated output into a safe sign-in error", () => {
    const error = classifyAgyModelsFailure(
      "Fetching available models...\nError: Please sign in to view available models. Launch the CLI without arguments to sign in.\n",
      1,
    );
    expect(error).toBeInstanceOf(AntigravityAuthRequiredError);
    expect(error.message).toBe(ANTIGRAVITY_SIGN_IN_MESSAGE);
  });

  test("never leaks raw stderr diagnostics or tokens for non-auth failures", () => {
    const error = classifyAgyModelsFailure(
      "transport failed: Authorization: Bearer super-secret-token-123",
      1,
    );
    expect(error).not.toBeInstanceOf(AntigravityAuthRequiredError);
    expect(error.message).not.toContain("super-secret-token-123");
    expect(error.message).toContain("agy acp --login");
  });
});

describe("ACP model and thinking resolution", () => {
  const familyOption: ConfigSelect = {
    id: "model",
    category: "model",
    name: "Model",
    type: "select",
    currentValue: "gemini-4-neon",
    options: [
      { value: "gemini-4-neon", name: "Gemini 4 Neon" },
      { value: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
    ],
  };

  const flatOption: ConfigSelect = {
    id: "model",
    category: "model",
    name: "Model",
    type: "select",
    currentValue: "gemini-4-neon-high",
    options: [
      { value: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
      { value: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
      { value: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (XHigh)" },
    ],
  };

  test("resolves base IDs, single-effort IDs, and legacy raw variant IDs across family and flat peers", () => {
    expect(resolveAcpModelSelection(familyOption, "gemini-4-neon", "xhigh")).toEqual({
      value: "gemini-4-neon",
    });
    expect(resolveAcpModelSelection(familyOption, "gemini-4-neon-xhigh")).toEqual({
      value: "gemini-4-neon",
      inferredThinking: "xhigh",
    });
    expect(resolveAcpModelSelection(familyOption, "claude-opus-5-5", "high")).toEqual({
      value: "claude-opus-5-5-high",
      inferredThinking: "high",
    });
    expect(resolveAcpModelSelection(flatOption, "gemini-4-neon", "xhigh")).toEqual({
      value: "gemini-4-neon-xhigh",
      inferredThinking: "xhigh",
    });
    expect(resolveAcpModelSelection(familyOption, "retired-model")).toBeNull();
  });

  test("resolves thinking options and flat model variants cleanly", () => {
    const thinkingOption: ConfigSelect = {
      id: "thought_level",
      category: "thought_level",
      name: "Thinking",
      type: "select",
      currentValue: "high",
      options: [
        { value: "low", name: "Low" },
        { value: "high", name: "High" },
      ],
    };
    expect(resolveAcpThinkingChoice(thinkingOption, "LOW")).toBe("low");
    expect(resolveAcpThinkingChoice(thinkingOption, "xhigh")).toBeNull();
    expect(resolveAcpModelVariantForThinking(flatOption, "gemini-4-neon-high", "xhigh")).toBe(
      "gemini-4-neon-xhigh",
    );
    expect(inferThinkingFromModelOption(flatOption)).toBe("high");
    expect(inferThinkingFromModelOption(familyOption)).toBeNull();
  });

  test("merges live session configOptions into existing catalog while preserving aliases and active thinking options", () => {
    const existing = parseAgyModelsOutput(SAMPLE_AGY_MODELS_STDOUT);
    const liveOptions: SessionConfigOption[] = [
      {
        id: "model",
        category: "model",
        name: "Model",
        type: "select",
        currentValue: "gemini-4-neon",
        options: [
          { value: "gemini-4-neon", name: "Gemini 4 Neon" },
          { value: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
        ],
      },
      {
        id: "thought_level",
        category: "thought_level",
        name: "Thinking",
        type: "select",
        currentValue: "xhigh",
        options: [
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
          { value: "xhigh", name: "XHigh" },
        ],
      },
    ];

    const merged = mergeSessionConfigOptionsIntoCatalog(existing, liveOptions);
    expect(merged.map((m) => m.id)).toEqual(["gemini-4-neon", "claude-sonnet-5-5"]);
    expect(merged[0]).toMatchObject({
      id: "gemini-4-neon",
      isDefault: true,
      defaultThinkingOptionId: "high",
      thinkingOptions: [
        { id: "medium", label: "Medium" },
        { id: "high", label: "High", isDefault: true },
        { id: "xhigh", label: "XHigh" },
      ],
      aliases: expect.arrayContaining(["gemini-4-neon-high", "gemini-4-neon-xhigh"]),
    });
    expect(merged[1]).toMatchObject({
      id: "claude-sonnet-5-5",
      aliases: ["claude-sonnet-5-5-high"],
      defaultThinkingOptionId: "high",
    });
  });

  test("keeps the host default when a session only offers a subset of the catalog", () => {
    const existing = parseAgyModelsOutput(SAMPLE_AGY_MODELS_STDOUT);
    const merged = mergeSessionConfigOptionsIntoCatalog(existing, [
      {
        id: "model",
        category: "model",
        name: "Model",
        type: "select",
        currentValue: "gemini-4-carbon",
        options: [{ value: "gemini-4-carbon", name: "Gemini 4 Carbon" }],
      },
    ]);
    expect(merged.filter(({ isDefault }) => isDefault)).toMatchObject([{ id: "gemini-4-neon" }]);
  });
});
