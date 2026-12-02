import { beforeAll, describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { PaseoSubagentRow, ProviderSubagentRow, SubagentRow } from "./select";
import {
  buildSubagentPillPresentation,
  buildSubagentMetadata,
  buildSubagentRowPresentationData,
  countFinishedSubagents,
  sortWorkingSubagentsFirst,
} from "./track-presentation";

function row(
  overrides: Partial<PaseoSubagentRow> & Pick<PaseoSubagentRow, "id">,
): PaseoSubagentRow {
  return {
    kind: "paseo",
    id: overrides.id,
    provider: overrides.provider ?? "codex",
    title: overrides.title ?? `Agent ${overrides.id}`,
    model: overrides.model ?? null,
    description: null,
    status: overrides.status ?? "idle",
    requiresAttention: overrides.requiresAttention ?? false,
    createdAt: overrides.createdAt ?? new Date("2026-04-20T00:00:00.000Z"),
  };
}

describe("sortWorkingSubagentsFirst", () => {
  it("moves working children ahead of finished ones while retaining their source order", () => {
    const rows = [
      row({ id: "finished-a", status: "idle" }),
      row({ id: "working-a", status: "running" }),
      row({ id: "finished-b", status: "error" }),
      row({ id: "working-b", status: "running" }),
    ];
    expect(sortWorkingSubagentsFirst(rows).map(({ id }) => id)).toEqual([
      "working-a",
      "working-b",
      "finished-a",
      "finished-b",
    ]);
    expect(rows[0]?.id).toBe("finished-a");
  });
  it("places provider-owned running children before completed managed children", () => {
    const managed = row({ id: "managed", status: "idle" });
    const provider: ProviderSubagentRow = {
      kind: "provider",
      id: "provider",
      parentAgentId: "parent",
      provider: "claude",
      title: "task",
      description: null,
      model: null,
      status: "running",
      requiresAttention: false,
      createdAt: managed.createdAt,
    };
    expect(sortWorkingSubagentsFirst([managed, provider]).map(({ id }) => id)).toEqual([
      "provider",
      "managed",
    ]);
  });
});

describe("buildSubagentPillPresentation", () => {
  // The real instance, so a label that names a key nobody added renders as that key and fails.
  beforeAll(async () => {
    if (!i18n.isInitialized) {
      await i18n.init();
    }
    await i18n.changeLanguage("en");
  });

  const pill = (rows: SubagentRow[]) => buildSubagentPillPresentation(i18n.t, rows);

  it("counts every child in the state it reports", () => {
    expect(
      pill([
        row({ id: "a", status: "running" }),
        row({ id: "b", status: "running" }),
        row({ id: "c" }),
      ]),
    ).toEqual({
      segments: [
        { bucket: "running", text: "2 working" },
        { bucket: "done", text: "1 completed" },
      ],
      accessibilityLabel: "2 working, 1 completed",
    });
  });

  it("keeps a working child visible behind a failed one instead of collapsing to the worst", () => {
    expect(
      pill([
        row({ id: "a", status: "running" }),
        row({ id: "b", status: "error", requiresAttention: true }),
        row({ id: "c", status: "error" }),
      ]),
    ).toEqual({
      segments: [
        { bucket: "failed", text: "2 failed" },
        { bucket: "running", text: "1 working" },
      ],
      accessibilityLabel: "2 failed, 1 working",
    });
  });

  it("keeps the completed count marked when every child is done", () => {
    expect(pill([row({ id: "a" }), row({ id: "b" })])).toEqual({
      segments: [{ bucket: "done", text: "2 completed" }],
      accessibilityLabel: "2 completed",
    });
  });

  it("has nothing to mark without rows", () => {
    expect(pill([])).toEqual({
      segments: [{ bucket: null, text: "0 subagents" }],
      accessibilityLabel: "0 subagents",
    });
  });
});

describe("countFinishedSubagents", () => {
  it("counts eligible managed and terminal provider-owned children", () => {
    const providerRows: SubagentRow[] = [
      {
        kind: "provider",
        id: "native-running",
        parentAgentId: "parent",
        provider: "claude",
        title: "running",
        description: null,
        model: null,
        status: "running",
        requiresAttention: false,
        createdAt: new Date("2026-04-20T00:00:00.000Z"),
      },
      {
        kind: "provider",
        id: "native-failed",
        parentAgentId: "parent",
        provider: "claude",
        title: "failed",
        description: null,
        model: null,
        status: "failed",
        requiresAttention: true,
        createdAt: new Date("2026-04-20T00:00:01.000Z"),
      },
    ];

    expect(
      countFinishedSubagents([
        row({ id: "managed-running", status: "running" }),
        row({ id: "managed-idle", status: "idle" }),
        ...providerRows,
      ]),
    ).toBe(2);
  });

  it("excludes running and initializing managed children", () => {
    expect(
      countFinishedSubagents([
        row({ id: "running", status: "running" }),
        row({ id: "initializing", status: "initializing" }),
        row({ id: "finished", status: "idle" }),
      ]),
    ).toBe(1);
  });
});

describe("subagent capsule rows", () => {
  beforeAll(async () => {
    if (!i18n.isInitialized) await i18n.init();
  });

  function providerRow(overrides: Partial<ProviderSubagentRow> = {}): ProviderSubagentRow {
    return {
      kind: "provider",
      id: "child",
      parentAgentId: "parent",
      provider: "omp",
      title: "task",
      description: "Summarize the docs",
      model: "openai-codex/gpt-6.2-sol:high",
      status: "running",
      requiresAttention: false,
      createdAt: new Date("2026-07-26T00:00:00.000Z"),
      ...overrides,
    };
  }

  const present = (child: SubagentRow, language = "en") =>
    buildSubagentRowPresentationData(i18n.getFixedT(language), child);

  it("keeps the SDK task title while compacting the reported model", () => {
    expect(present(providerRow())).toMatchObject({
      label: "Summarize the docs",
      status: "Working",
      role: "Execution",
      model: "gpt-6.2-sol",
    });
  });

  it.each([
    ["task", "Execution", "执行"],
    ["scout", "Read-only research", "只读调研"],
    ["reviewer", "Code review", "代码审查"],
  ])("localizes the built-in OMP role %s", (title, en, zh) => {
    const child = providerRow({ title });
    expect(present(child).role).toBe(en);
    expect(present(child, "zh-CN").role).toBe(zh);
  });

  it("keeps custom OMP and other provider role identifiers unchanged", () => {
    expect(present(providerRow({ title: "My-Reviewer" }), "zh-CN").role).toBe("My-Reviewer");
    expect(present(providerRow({ provider: "claude", title: "task" }), "zh-CN").role).toBe("task");
  });

  it("reports no role for managed children or for providers missing a role", () => {
    expect(present(row({ id: "a", title: "scout" }))).toMatchObject({
      label: "scout",
      role: null,
      status: "Completed",
      model: "Unknown (not reported)",
    });
    expect(present(providerRow({ title: null })).role).toBeNull();
  });

  it.each([
    ["running", "Working"],
    ["completed", "Completed"],
    ["failed", "Failed"],
    ["canceled", "Canceled"],
  ] as const)("shows provider status %s as %s", (status, label) => {
    expect(present(providerRow({ status })).status).toBe(label);
  });

  it.each([
    ["  openai-codex/gpt-6.2-sol:med  ", "gpt-6.2-sol"],
    ["openrouter/anthropic/claude-sonnet-4-6", "claude-sonnet-4-6"],
    ["ollama-cloud/clef:27b", "clef:27b"],
    ["openrouter/z-ai/glm-4.7:max", "glm-4.7:max"],
    ["vendor/model:auto", "model:auto"],
    ["vendor/model:nightly", "model:nightly"],
    [null, "Unknown (not reported)"],
    ["   ", "Unknown (not reported)"],
  ])("uses the compact model for %s without guessing at literal tags", (model, label) => {
    expect(present(providerRow({ model })).model).toBe(label);
  });

  it("does not interpret other providers' model tags as OMP effort syntax", () => {
    expect(present(providerRow({ provider: "claude", model: "vendor/model:high" })).model).toBe(
      "model:high",
    );
  });

  it("distinguishes eight long same-role assignments by their work, not the shared scope", () => {
    const tasks = [
      "Repair the refresh timer",
      "Document the retry policy",
      "Trace the render loop",
      "Compare the storage adapters",
      "Check shortcuts in the composer",
      "Cover the archival edge case",
      "Remove unused exports",
      "Review the workspace migration",
    ];
    const labels = tasks.map(
      (task) =>
        present(
          providerRow({
            description: `# Target\r\n\r\nOnly own the designated files. Don't change unrelated code.\r\n# Change\r\n\r\n## Implementation\r\n- ${task}\r\n# Acceptance\r\nReport what changed and which checks apply.`,
          }),
        ).label,
    );
    expect(labels).toEqual(tasks);
  });

  it("uses prose in the target section when there is no change section", () => {
    const child = providerRow({
      description:
        "# Target\n\n---\n\n1. Review the caching policy.\n\n# Acceptance\nWrite a report.",
    });
    expect(present(child).label).toBe("Review the caching policy.");
  });

  it("falls back to the provider role when the assignment has only scaffolding", () => {
    expect(present(providerRow({ description: "# Target\n# Change\n# Acceptance" })).label).toBe(
      "Execution",
    );
  });
});

describe("subagent model metadata", () => {
  beforeAll(async () => {
    if (!i18n.isInitialized) await i18n.init();
  });

  it("shows a reported model once while retaining provider context", () => {
    expect(
      buildSubagentMetadata(
        i18n.getFixedT("en"),
        "  anthropic/claude-opus-4-6  ",
        "Explore · anthropic/claude-opus-4-6 · High · 16.5k tokens",
      ),
    ).toBe("Model: anthropic/claude-opus-4-6 · Explore · High · 16.5k tokens");
  });

  it("does not remove model-like words from provider context", () => {
    expect(
      buildSubagentMetadata(i18n.getFixedT("en"), "opus", "Review opus migration · 4k tokens"),
    ).toBe("Model: opus · Review opus migration · 4k tokens");
  });

  it.each([null, undefined, "", "   "])("reports unknown for an absent model (%s)", (model) => {
    expect(buildSubagentMetadata(i18n.getFixedT("en"), model, "Explore")).toBe(
      "Model: Unknown (not reported) · Explore",
    );
  });

  it("localizes the model label and missing-report state in Chinese", () => {
    const t = i18n.getFixedT("zh-CN");
    expect(buildSubagentMetadata(t, "openai/gpt-5", null)).toBe("模型：openai/gpt-5");
    expect(buildSubagentMetadata(t, null, null)).toBe("模型：未知（未上报）");
  });
});
