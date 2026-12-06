import { describe, expect, it } from "vitest";
import type {
  AgentModelDefinition,
  ProviderSnapshotEntry,
} from "@omp-desktop/protocol/agent-types";
import type { AgentProviderDefinition } from "@omp-desktop/protocol/provider-manifest";
import { i18n } from "@/i18n/i18next";
import {
  buildProviderQualifiedDescription,
  buildProviderSelectorProviders,
  buildSelectableProviderSelectorProviders,
  buildSelectedTriggerLabel,
  filterAndRankModelRows,
  getAllProviderModelRows,
  matchesModelSearch,
  resolveSelectedModelLabel,
  resolveSubmissionReadiness,
} from "./provider-selection";
import type { ProviderSelectorProvider } from "./provider-selection";

describe("combined model selector data", () => {
  const codexModel: AgentModelDefinition = {
    provider: "codex",
    id: "gpt-5.4",
    label: "GPT-5.4",
    contextWindowMaxTokens: 272_000,
  };

  function snapshotEntry(
    overrides: Partial<ProviderSnapshotEntry> & Pick<ProviderSnapshotEntry, "provider">,
  ): ProviderSnapshotEntry {
    return {
      ...overrides,
      provider: overrides.provider,
      status: overrides.status ?? "ready",
      enabled: overrides.enabled ?? true,
      label: overrides.label ?? overrides.provider,
      description: overrides.description ?? `${overrides.provider} provider`,
      defaultModeId: overrides.defaultModeId ?? "default",
      modes: overrides.modes ?? [{ id: "default", label: "Default" }],
      models: overrides.models ?? [codexModel],
    };
  }

  it("builds selector providers from ready enabled snapshot entries", () => {
    expect(
      buildSelectableProviderSelectorProviders([
        snapshotEntry({
          provider: "codex",
          label: "Codex",
          models: [codexModel],
        }),
      ]),
    ).toEqual([
      {
        id: "codex",
        label: "Codex",
        modelSelection: {
          kind: "models",
          rows: [
            {
              favoriteKey: "codex:gpt-5.4",
              provider: "codex",
              providerLabel: "Codex",
              modelId: "gpt-5.4",
              modelLabel: "GPT-5.4",
              description: "gpt-5.4",
              contextWindowMaxTokens: 272_000,
              isDefault: undefined,
            },
          ],
        },
      },
    ]);
  });

  it("refreshes explicit Unicode provider names without changing model row identity", () => {
    const rows = ["  私有-服务_API  ", "  新的服务商  "].map(
      (providerName) =>
        getAllProviderModelRows(
          buildSelectableProviderSelectorProviders([
            snapshotEntry({
              provider: "omp",
              label: "OMP",
              models: [
                {
                  provider: "omp",
                  id: "custom-123/gpt-5",
                  label: "GPT-5",
                  metadata: { provider: "custom-123", providerName },
                },
              ],
            }),
          ]),
        )[0]!,
    );

    expect(rows[0]).toMatchObject({
      favoriteKey: "omp:custom-123/gpt-5",
      provider: "omp",
      providerName: "私有-服务_API",
      providerLabel: "私有-服务_API",
      modelId: "custom-123/gpt-5",
    });
    expect(rows[1]).toMatchObject({
      favoriteKey: rows[0]!.favoriteKey,
      provider: rows[0]!.provider,
      modelId: rows[0]!.modelId,
      providerName: "新的服务商",
      providerLabel: "新的服务商",
    });
    expect(matchesModelSearch(rows[0]!, "私有")).toBe(true);
    expect(matchesModelSearch(rows[1]!, "新的服务商")).toBe(true);
    expect(matchesModelSearch(rows[1]!, "私有")).toBe(false);
    expect(buildProviderQualifiedDescription(rows[1]!)).toBe("新的服务商 · custom-123/gpt-5");
  });

  it.each([undefined, "", " \t "])(
    "keeps the existing provider fallback for a missing or blank name (%j)",
    (providerName) => {
      const [row] = getAllProviderModelRows(
        buildSelectableProviderSelectorProviders([
          snapshotEntry({
            provider: "omp",
            label: "OMP",
            models: [
              {
                provider: "omp",
                id: "custom-123/gpt-5",
                label: "中文标签/GPT-5",
                metadata: { provider: "custom-123", providerName },
              },
            ],
          }),
        ]),
      );

      expect(row?.providerLabel).toBe("OMP");
      expect(row?.providerName).toBeUndefined();
    },
  );

  it("hides compatibility-only model entries from new clients", () => {
    const compatibilityModel: AgentModelDefinition = {
      ...codexModel,
      id: "gpt-5.4-legacy",
      label: "GPT-5.4 legacy",
      isSelectable: false,
    };

    const [provider] = buildSelectableProviderSelectorProviders([
      snapshotEntry({ provider: "codex", models: [codexModel, compatibilityModel] }),
    ]);

    expect(provider?.modelSelection).toMatchObject({
      kind: "models",
      rows: [{ modelId: "gpt-5.4" }],
    });
  });

  it("synthesizes a default model row for ready enabled providers without explicit models", () => {
    expect(
      buildSelectableProviderSelectorProviders([
        snapshotEntry({
          provider: "codewhale",
          label: "CodeWhale",
          models: [],
        }),
      ]),
    ).toEqual([
      {
        id: "codewhale",
        label: "CodeWhale",
        modelSelection: {
          kind: "models",
          rows: [
            {
              favoriteKey: "codewhale:",
              provider: "codewhale",
              providerLabel: "CodeWhale",
              modelId: "",
              modelLabel: "Default",
              description: undefined,
              isDefault: true,
            },
          ],
        },
      },
    ]);
  });

  it("excludes import-only providers that list no modes, except OMP", () => {
    expect(
      buildSelectableProviderSelectorProviders([
        snapshotEntry({ provider: "omp", label: "OMP", modes: [] }),
        snapshotEntry({ provider: "pi", label: "Pi", modes: [] }),
      ]).map((provider) => provider.id),
    ).toEqual(["omp"]);
  });

  it("exposes real Antigravity models and sign-in errors without a synthetic default placeholder", () => {
    const antigravityModels = [
      {
        provider: "antigravity",
        id: "gemini-4-neon",
        label: "Gemini 4 Neon",
        isDefault: true,
        thinkingOptions: [
          { id: "low", label: "Low" },
          { id: "high", label: "High", isDefault: true },
        ],
        defaultThinkingOptionId: "high",
      },
    ];
    const antigravity = snapshotEntry({
      provider: "antigravity",
      label: "Antigravity CLI",
      models: antigravityModels,
    });
    // Excluded from non-conversation selectors such as metadata generation.
    expect(buildSelectableProviderSelectorProviders([antigravity])).toEqual([]);
    // New conversations receive real models only (never a synthetic empty-ID default row).
    expect(
      getAllProviderModelRows(
        buildSelectableProviderSelectorProviders([antigravity], { forNewConversation: true }),
      ),
    ).toEqual([
      expect.objectContaining({
        provider: "antigravity",
        modelId: "gemini-4-neon",
        modelLabel: "Gemini 4 Neon",
      }),
    ]);
    // Live Antigravity sessions also receive the unified model selector entries.
    expect(
      getAllProviderModelRows(
        buildSelectableProviderSelectorProviders([antigravity], { includeAntigravity: true }),
      ),
    ).toEqual([
      expect.objectContaining({
        provider: "antigravity",
        modelId: "gemini-4-neon",
      }),
    ]);
    // Empty ready catalog produces no synthetic placeholder row.
    expect(
      getAllProviderModelRows(
        buildSelectableProviderSelectorProviders([{ ...antigravity, models: [] }], {
          forNewConversation: true,
        }),
      ),
    ).toEqual([]);
    // Installed-but-unauthenticated CLI surfaces an error selection with sign-in guidance.
    expect(
      buildSelectableProviderSelectorProviders(
        [
          {
            ...antigravity,
            status: "error",
            models: [],
            error: "Sign in to Antigravity by running `agy acp --login`.",
          },
        ],
        { forNewConversation: true },
      ),
    ).toEqual([
      {
        id: "antigravity",
        label: "Antigravity CLI",
        modelSelection: {
          kind: "error",
          message: "Sign in to Antigravity by running `agy acp --login`.",
        },
      },
    ]);
    // Uninstalled CLI remains hidden from new-conversation pickers.
    expect(
      buildSelectableProviderSelectorProviders(
        [{ ...antigravity, status: "unavailable", models: [] }],
        { forNewConversation: true },
      ),
    ).toEqual([]);
  });

  it("excludes disabled providers from selector data", () => {
    expect(
      buildSelectableProviderSelectorProviders([
        snapshotEntry({
          provider: "codewhale",
          label: "CodeWhale",
          enabled: false,
          models: [],
        }),
      ]),
    ).toEqual([]);
  });

  it("surfaces non-ready providers with their state-specific selection", () => {
    expect(
      buildSelectableProviderSelectorProviders([
        snapshotEntry({ provider: "loading-provider", status: "loading", models: [] }),
        snapshotEntry({
          provider: "error-provider",
          status: "error",
          error: "boom",
          models: [],
        }),
        snapshotEntry({
          provider: "unavailable-provider",
          status: "unavailable",
          models: [],
        }),
      ]),
    ).toEqual([
      {
        id: "loading-provider",
        label: "loading-provider",
        modelSelection: { kind: "loading" },
      },
      {
        id: "error-provider",
        label: "error-provider",
        modelSelection: { kind: "error", message: "boom" },
      },
      {
        id: "unavailable-provider",
        label: "unavailable-provider",
        modelSelection: { kind: "error", message: "Unavailable" },
      },
    ]);
  });

  it("keeps stale models selectable and attaches a refresh error notice", () => {
    expect(
      buildSelectableProviderSelectorProviders([
        snapshotEntry({
          provider: "codex",
          status: "error",
          error: "network timeout",
          models: [codexModel],
        }),
      ]),
    ).toEqual([
      {
        id: "codex",
        label: "codex",
        modelSelection: {
          kind: "models",
          error: "network timeout",
          rows: [
            expect.objectContaining({
              provider: "codex",
              modelId: "gpt-5.4",
              modelLabel: "GPT-5.4",
            }),
          ],
        },
      },
    ]);
  });

  it("builds selector providers from an already-curated provider list", () => {
    const providerDefinitions: AgentProviderDefinition[] = [
      {
        id: "codex",
        label: "Codex",
        description: "Codex provider",
        defaultModeId: "auto",
        modes: [],
      },
    ];

    expect(
      buildProviderSelectorProviders({
        providerDefinitions,
        modelsByProvider: new Map([["codex", [codexModel]]]),
      }),
    ).toEqual([
      {
        id: "codex",
        label: "Codex",
        modelSelection: {
          kind: "models",
          rows: [
            expect.objectContaining({
              provider: "codex",
              providerLabel: "Codex",
              modelId: "gpt-5.4",
              modelLabel: "GPT-5.4",
            }),
          ],
        },
      },
    ]);
  });

  it("matches across label, provider, and description with multi-token fuzzy search", () => {
    const row = {
      favoriteKey: "opencode:opencode-zen/kimi-k2.5",
      provider: "opencode",
      providerLabel: "OpenCode",
      modelId: "opencode-zen/kimi-k2.5",
      modelLabel: "Kimi K2.5",
      description: "OpenCode Zen - kimi",
    };

    expect(matchesModelSearch(row, "kimi zen")).toBe(true);
    expect(matchesModelSearch(row, "zen kimi")).toBe(true);
    expect(matchesModelSearch(row, "k2.5 zen")).toBe(true);
    expect(matchesModelSearch(row, "kimi gemini")).toBe(false);
  });

  it("ranks model search results by fuzzy match quality", () => {
    const rows = [
      {
        favoriteKey: "openai:gpt-4.1",
        provider: "openai",
        providerLabel: "OpenAI",
        modelId: "gpt-4.1",
        modelLabel: "GPT-4.1",
      },
      {
        favoriteKey: "openai:gpt-5.4",
        provider: "openai",
        providerLabel: "OpenAI",
        modelId: "gpt-5.4",
        modelLabel: "GPT-5.4",
      },
      {
        favoriteKey: "google:gemini",
        provider: "google",
        providerLabel: "Google",
        modelId: "gemini",
        modelLabel: "Gemini",
      },
    ];

    expect(filterAndRankModelRows(rows, "gpt54").map((row) => row.modelId)).toEqual(["gpt-5.4"]);
  });

  it("keeps the selected trigger label model-only", () => {
    expect(buildSelectedTriggerLabel("GPT-5.4")).toBe("GPT-5.4");
  });

  it("names the provider first when a model row is shown outside its provider", () => {
    const row = {
      favoriteKey: "copilot:claude-opus-5",
      provider: "copilot",
      providerLabel: "Copilot",
      modelId: "claude-opus-5",
      modelLabel: "Opus 5",
      description: "claude-opus-5",
    };

    expect(buildProviderQualifiedDescription(row)).toBe("Copilot · claude-opus-5");
    expect(buildProviderQualifiedDescription({ ...row, description: undefined })).toBe("Copilot");
  });

  it("resolves selected labels from explicit provider model-selection state", () => {
    const providers = buildSelectableProviderSelectorProviders([
      snapshotEntry({
        provider: "codex",
        label: "Codex",
        models: [codexModel],
      }),
      snapshotEntry({
        provider: "codewhale",
        label: "CodeWhale",
        models: [],
      }),
    ]);

    expect(
      resolveSelectedModelLabel({
        providers,
        selectedProvider: "codex",
        selectedModel: "gpt-5.4",
        isLoading: false,
      }),
    ).toBe("GPT-5.4");
    expect(
      resolveSelectedModelLabel({
        providers,
        selectedProvider: "codewhale",
        selectedModel: "",
        isLoading: false,
      }),
    ).toBe("Default");
  });

  it("distinguishes a loading selection from a resolved empty selection", () => {
    expect(
      resolveSelectedModelLabel({
        providers: [],
        selectedProvider: "",
        selectedModel: "",
        isLoading: true,
      }),
    ).toBe("Loading...");
    expect(
      resolveSelectedModelLabel({
        providers: [],
        selectedProvider: "",
        selectedModel: "",
        isLoading: false,
      }),
    ).toBe("Select model");
  });

  it("keeps a stored selected model visible when current snapshot rows no longer offer it", () => {
    const providers = buildSelectableProviderSelectorProviders([
      snapshotEntry({
        provider: "codex",
        label: "Codex",
        models: [{ provider: "codex", id: "gpt-5.4", label: "GPT-5.4", isDefault: true }],
      }),
    ]);

    expect(
      resolveSelectedModelLabel({
        providers,
        selectedProvider: "codex",
        selectedModel: "gpt-5.3",
        isLoading: false,
      }),
    ).toBe("gpt-5.3");
  });

  it("keeps provider snapshot errors visible in the selected trigger label", () => {
    const providers = buildSelectableProviderSelectorProviders([
      snapshotEntry({
        provider: "opencode",
        label: "OpenCode",
        status: "error",
        error: "OpenCode app.agents timed out after 10s",
        models: [],
      }),
    ]);

    expect(
      resolveSelectedModelLabel({
        providers,
        selectedProvider: "opencode",
        selectedModel: "",
        isLoading: false,
      }),
    ).toBe("Error");
  });

  it("returns observable submission readiness reasons", () => {
    expect(
      resolveSubmissionReadiness({
        text: "hello",
        allowsEmptyAutoSubmit: false,
        providerCount: 1,
        selection: {
          provider: "codex",
          modelId: "",
          availableModels: [codexModel],
          isModelLoading: false,
        },
        autoSubmitConfig: null,
        workspaceDirectory: "/repo",
        hasClient: true,
      }),
    ).toEqual({
      ok: false,
      reason: "No model is available for the selected provider",
    });

    expect(
      resolveSubmissionReadiness({
        text: "hello",
        allowsEmptyAutoSubmit: false,
        providerCount: 1,
        selection: {
          provider: "codewhale",
          modelId: "",
          availableModels: [],
          isModelLoading: false,
        },
        autoSubmitConfig: null,
        workspaceDirectory: "/repo",
        hasClient: true,
      }),
    ).toEqual({ ok: true });
  });

  it("uses the active app language for utility labels", async () => {
    await i18n.changeLanguage("zh-CN");
    try {
      const providers = buildSelectableProviderSelectorProviders([
        snapshotEntry({
          provider: "deepseek-tui",
          label: "DeepSeek TUI",
          models: [],
        }),
        snapshotEntry({
          provider: "unavailable-provider",
          status: "unavailable",
          models: [],
        }),
      ]);

      expect(getAllModelLabels(providers)).toContain("默认");
      expect(providers[1]?.modelSelection).toEqual({
        kind: "error",
        message: "不可用",
      });
      expect(
        resolveSubmissionReadiness({
          text: "",
          allowsEmptyAutoSubmit: false,
          providerCount: 1,
          selection: {
            provider: "codex",
            modelId: "gpt-5.4",
            availableModels: [codexModel],
            isModelLoading: false,
          },
          autoSubmitConfig: null,
          workspaceDirectory: "/repo",
          hasClient: true,
        }),
      ).toEqual({ ok: false, reason: "初始 prompt 必填" });
    } finally {
      await i18n.changeLanguage("en");
    }
  });
});

function getAllModelLabels(providers: ProviderSelectorProvider[]) {
  return providers.flatMap((provider) =>
    provider.modelSelection.kind === "models"
      ? provider.modelSelection.rows.map((row) => row.modelLabel)
      : [],
  );
}
