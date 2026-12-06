import { describe, expect, test } from "vitest";

import { shouldAllowEmptyDraftText, validateDraftSubmission } from "./workspace-tab-core";

const baseComposerState = {
  providerDefinitions: [{ id: "codewhale" }],
  selectedProvider: "codewhale",
  isModelLoading: false,
  effectiveModelId: "",
  availableModels: [],
};

function validate(overrides = {}) {
  return validateDraftSubmission({
    text: "hello",
    allowsEmptyAutoSubmit: false,
    composerState: baseComposerState,
    autoSubmitConfig: null,
    workspaceDirectory: "/tmp/project",
    hasClient: true,
    ...overrides,
  });
}

describe("workspace draft agent model validation", () => {
  test("allows a ready provider with no models to submit without a selected model", () => {
    expect(validate({})).toBeNull();
  });

  test("validates ready Antigravity drafts with real models and rejects empty, unauthenticated, or missing CLI", () => {
    const antigravityModel = {
      provider: "antigravity",
      id: "gemini-4-neon",
      label: "Gemini 4 Neon",
    };
    const composerState = {
      ...baseComposerState,
      selectedProvider: "antigravity",
      effectiveModelId: "gemini-4-neon",
      availableModels: [antigravityModel],
    };
    const antigravityEntry = {
      provider: "antigravity",
      enabled: true,
      models: [antigravityModel],
      modes: [],
    };
    expect(
      validate({
        composerState: {
          ...composerState,
          allProviderEntries: [{ ...antigravityEntry, status: "ready" }],
        },
      }),
    ).toBeNull();
    expect(
      validate({
        composerState: {
          ...composerState,
          effectiveModelId: "",
          availableModels: [],
          allProviderEntries: [{ ...antigravityEntry, status: "ready", models: [] }],
        },
      }),
    ).toContain("agy acp --login");
    expect(
      validate({
        composerState: {
          ...composerState,
          allProviderEntries: [
            {
              ...antigravityEntry,
              status: "error",
              models: [],
              error: "Sign in to Antigravity by running `agy acp --login`.",
            },
          ],
        },
      }),
    ).toContain("agy acp --login");
    expect(
      validate({
        composerState: {
          ...composerState,
          allProviderEntries: [{ ...antigravityEntry, status: "unavailable", models: [] }],
        },
      }),
    ).toContain("Antigravity CLI (agy) was not found");
  });

  test("keeps waiting while model defaults are loading", () => {
    expect(
      validate({
        composerState: {
          ...baseComposerState,
          isModelLoading: true,
        },
      }),
    ).toBe("Model defaults are still loading");
  });

  test("still requires a selected model when the provider exposes models", () => {
    expect(
      validate({
        composerState: {
          ...baseComposerState,
          availableModels: [{ id: "deepseek/deepseek-v4-pro" }],
        },
      }),
    ).toBe("No model is available for the selected provider");
  });
});

describe("workspace draft empty text readiness", () => {
  test("allows attachment-only retries after a fork draft create fails", () => {
    expect(
      shouldAllowEmptyDraftText({
        allowsEmptyAutoSubmit: false,
        attachments: [{ kind: "chat_history" }],
      }),
    ).toBe(true);
  });

  test("still rejects empty drafts with no auto-submit and no attachments", () => {
    expect(
      shouldAllowEmptyDraftText({
        allowsEmptyAutoSubmit: false,
        attachments: [],
      }),
    ).toBe(false);
  });
});
