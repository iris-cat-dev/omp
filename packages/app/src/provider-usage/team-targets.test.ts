import { describe, expect, test } from "vitest";
import {
  defaultTeamSetup,
  type TeamProfile,
  type TeamSetup,
  type TeamWorkerView,
} from "@omp-desktop/protocol/agent-team";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";
import type { DraftTeamSetup, LiveTeamSetup } from "@/team/team-setup-form";
import { resolveTeamQuotaTargets } from "./team-targets";

function profile(
  index: number,
  modelId: string | null,
  options?: Partial<TeamProfile>,
): TeamProfile {
  return { id: `profile-${index}`, name: `Worker ${index}`, modelId, ...options };
}

function worker(
  index: number,
  modelId: string | null,
  options?: Partial<TeamWorkerView>,
): TeamWorkerView {
  return {
    id: `worker-${index}`,
    name: `Worker ${index}`,
    modelId,
    modelSelection: "explicit",
    phase: "running",
    waitingReason: null,
    summary: null,
    error: null,
    approvalStage: null,
    ...options,
  };
}

function draft(overrides: Partial<DraftTeamSetup>): DraftTeamSetup {
  return {
    client: null,
    serverId: "host",
    ready: true,
    setup: undefined,
    onApply: () => {},
    ...overrides,
  };
}

function live(setup: TeamSetup, workers: TeamWorkerView[]): LiveTeamSetup {
  return {
    client: null,
    serverId: "host",
    ready: true,
    onRefresh: () => {},
    leadProvider: "omp",
    leadModelId: "openai-codex/gpt-5.4",
    view: {
      leadId: "lead",
      revision: 1,
      availableCycles: [1],
      setup,
      cycle: {
        number: 1,
        objective: "Objective",
        phase: "running",
        error: null,
        summary: null,
        workers,
      },
    },
  };
}

function ompProvider(labels: Record<string, string>): ProviderSelectorProvider {
  return {
    id: "omp",
    label: "OMP",
    modelSelection: {
      kind: "models",
      rows: Object.entries(labels).map(([modelId, providerName]) => ({
        favoriteKey: `omp:${modelId}`,
        provider: "omp",
        providerLabel: "OMP",
        providerName,
        modelId,
        modelLabel: modelId,
      })),
    },
  };
}

describe("resolveTeamQuotaTargets", () => {
  test("deduplicates manual draft providers and merges explicit and automatic Codex accounts", () => {
    const source = draft({
      leadModelId: "openai-codex/gpt-5.4",
      setup: {
        ...defaultTeamSetup(),
        leadAccountId: "11",
        reviewerModelId: "anthropic/claude-opus",
        workers: [
          profile(1, "openai-codex/gpt-5.3", { accountId: "11" }),
          profile(2, "openai-codex/gpt-5.4", { accountId: "22" }),
          profile(3, null, { provider: "omp" }),
          profile(4, null, { provider: "antigravity" }),
          profile(5, "custom-gateway/model"),
          profile(6, "anthropic/claude-sonnet"),
        ],
      },
      quotaProviders: [
        ompProvider({ "custom-gateway/another-model": "My Gateway", "unused/model": "Unused" }),
        { id: "antigravity", label: "Antigravity CLI", modelSelection: { kind: "loading" } },
      ],
    });

    expect(resolveTeamQuotaTargets(source)).toEqual([
      { providerId: "openai-codex", accountCredentialIds: [11, 22], includeAutomaticAccount: true },
      { providerId: "anthropic" },
      { providerId: "antigravity", displayName: "Antigravity CLI" },
      { providerId: "custom-gateway", displayName: "My Gateway" },
    ]);
  });

  test("does not infer an OMP provider from an Antigravity lead or a follow-team reviewer", () => {
    const source = draft({
      leadProvider: "antigravity",
      leadModelId: "gemini/agy-model",
      setup: {
        ...defaultTeamSetup(),
        reviewerProvider: "omp",
        reviewerModelId: null,
        workers: [
          profile(1, null),
          profile(2, null, { provider: "omp" }),
          profile(3, "openai-codex/gpt-5.4", { accountId: "22" }),
        ],
      },
    });

    expect(resolveTeamQuotaTargets(source)).toEqual([
      { providerId: "antigravity" },
      { providerId: "openai-codex", accountCredentialIds: [22] },
    ]);
  });

  test("includes a dedicated Antigravity reviewer using the CLI's default model", () => {
    const source = draft({
      leadModelId: "openai/gpt-5",
      setup: { ...defaultTeamSetup(), reviewerProvider: "antigravity", reviewerModelId: null },
    });
    expect(resolveTeamQuotaTargets(source)).toEqual([
      { providerId: "openai" },
      { providerId: "antigravity" },
    ]);
  });

  test("uses the actual scored, explicit, and inherited assignments without predicting catalog candidates", () => {
    const source = live(
      {
        ...defaultTeamSetup(),
        leadAccountId: "11",
        reviewerModelId: "openai-codex/gpt-5.4",
        reviewerAccountId: "44",
        modelRouting: "score",
        workers: [profile(1, "anthropic/claude-opus")],
      },
      [
        worker(1, "openai-codex/gpt-5.3", {
          accountId: "33",
          modelSelection: { kind: "score", difficulty: "standard", score: 50 },
        }),
        worker(2, "openai-codex/gpt-5.4", { provider: "omp", modelSelection: "inherit" }),
        worker(3, "zhipu-coding-plan/glm"),
        worker(4, null, { provider: "antigravity", modelSelection: "inherit" }),
      ],
    );
    source.quotaProviders = [ompProvider({ "speculative/model": "Speculative" })];

    expect(resolveTeamQuotaTargets(source)).toEqual([
      {
        providerId: "openai-codex",
        accountCredentialIds: [11, 44, 33],
        includeAutomaticAccount: true,
      },
      { providerId: "anthropic" },
      { providerId: "zhipu-coding-plan" },
      { providerId: "antigravity" },
    ]);
  });
});
