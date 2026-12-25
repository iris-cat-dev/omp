import React, { useMemo, useState } from "react";
import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type * as Lucide from "lucide-react-native";
import type * as Reanimated from "react-native-reanimated";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type { ProviderSnapshotEntry } from "@omp-desktop/protocol/agent-types";
import {
  defaultTeamSetup,
  type TeamPresetLibrary,
  type TeamRequest,
  type TeamResult,
  type TeamSetup,
  type TeamView,
} from "@omp-desktop/protocol/agent-team";
import { resolveLiveAntigravityModels } from "@/composer/agent-controls/utils";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import { i18n } from "@/i18n/i18next";
import { buildSelectableProviderSelectorProviders } from "@/provider-selection/provider-selection";
import { TeamSetupControl, type TeamSetupSource } from "./team-setup-form";

vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: { sessions: Record<string, never> }) => unknown) =>
    selector({ sessions: {} }),
}));
vi.mock("@/hooks/use-omp-provider-account-notes", () => ({
  useOmpProviderAccountNotes: () => ({ notes: {} }),
}));

vi.mock("lucide-react-native", async (importOriginal) => {
  const icons = await importOriginal<typeof Lucide>();
  return { ...icons, UsersRound: icons.Circle };
});

vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof Reanimated>();
  // Resolve the view inside the hoisted factory, before static imports initialize it.
  const { View } = await import("react-native");
  return { ...actual, default: { ...actual.default, View } };
});

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const LEAD_ID = "00000000-0000-4000-8000-000000000002";

it("keeps a confirmed live setup through a stale refresh without retaining unapplied edits", async () => {
  const view: TeamView = {
    leadId: LEAD_ID,
    revision: 1,
    setup: defaultTeamSetup(),
    cycle: null,
    availableCycles: [],
  };
  let rejectNextApply = true;
  const requestAgentTeam = vi.fn(async (request: TeamRequest): Promise<TeamResult> => {
    if (request.op === "presets") return { kind: "presets", revision: 0, presets: [] };
    if (request.op !== "setup") throw new Error(`Unexpected operation: ${request.op}`);
    if (rejectNextApply) {
      rejectNextApply = false;
      throw new Error("Configuration changed on the host");
    }
    return {
      kind: "team",
      team: {
        ...view,
        revision: (request.expectedRevision ?? view.revision) + 1,
        setup: request.setup,
      },
    };
  });
  const legacyClient = { requestAgentTeam } as unknown as DaemonClient;
  const pinnedClient = {
    requestAgentTeam,
    getLastServerInfoMessage: () => ({ features: { ompTeamAccountSelection: true } }),
  } as unknown as DaemonClient;
  const pinnedView: TeamView = {
    ...view,
    revision: 3,
    setup: { ...view.setup, leadAccountId: "11" },
  };
  const queryClient = new QueryClient();
  const tree = (running = false, restored = false) => (
    <QueryClientProvider client={queryClient}>
      <ComposerKeyboardScopeProvider isActiveComposer>
        <TeamSetupControl
          showLabel={false}
          source={{
            client: restored ? pinnedClient : legacyClient,
            serverId: "legacy-host",
            ready: true,
            view: restored ? pinnedView : view,
            leadModelId: "openai-codex/gpt-5.4",
            onRefresh: () => {},
            onSelectLeadModel: () => {},
          }}
          providers={[]}
          running={running}
        />
      </ComposerKeyboardScopeProvider>
    </QueryClientProvider>
  );
  const screen = render(tree());
  const trigger = page.getByRole("button", { name: "Team configuration" });
  const dialog = page.getByRole("dialog");
  const name = page.getByRole("textbox", { name: "Name for worker profile 1" });
  const footer = page.getByTestId("team-setup-footer");
  const apply = footer.getByRole("button", { name: "Apply to this conversation" });

  await trigger.click();
  await expect.element(page.getByTestId("team-setup-lead-model")).toBeInTheDocument();
  await expect.element(page.getByTestId("team-setup-lead-model-account")).not.toBeInTheDocument();
  await name.fill("Unapplied");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(requestAgentTeam.mock.calls.some(([request]) => request.op === "setup")).toBe(false);

  await trigger.click();
  await expect.element(name).toHaveValue("Worker");
  await name.fill("Reviewer");
  await apply.click();
  await expect
    .element(footer.getByRole("alert"))
    .toHaveTextContent("Configuration changed on the host");
  await apply.click();
  await expect
    .element(footer.getByRole("status"))
    .toHaveTextContent("Applied to this conversation.");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect.element(dialog).not.toBeInTheDocument();

  screen.rerender(tree(true));
  await trigger.click();
  await expect.element(name).toHaveValue("Reviewer");
  await expect.element(apply).toBeDisabled();
  await expect
    .element(footer.getByRole("status"))
    .toHaveTextContent("Finish or stop this team cycle");

  await dialog.getByRole("button", { name: "Close" }).click();
  screen.rerender(tree(true, true));
  await trigger.click();
  const leadAccount = page.getByTestId("team-setup-lead-model-account");
  await expect.element(leadAccount).toHaveTextContent("Pinned account unavailable");
  await expect.element(leadAccount).toHaveAttribute("aria-disabled", "true");
  await expect.element(apply).toBeDisabled();

  screen.rerender(tree(false, true));
  await leadAccount.click();
  await page.getByTestId("team-setup-lead-model-account-automatic").click();
  await apply.click();
  await expect
    .element(footer.getByRole("status"))
    .toHaveTextContent("Applied to this conversation.");
  await expect.element(leadAccount).toHaveTextContent("Automatic selection");
  expect(requestAgentTeam.mock.lastCall?.[0]).toEqual({
    op: "setup",
    leadId: LEAD_ID,
    setup: view.setup,
    expectedRevision: pinnedView.revision,
  });
});

it.each(["live", "draft"] as const)(
  "uses each Antigravity model's thinking levels in %s Team setup",
  async (mode) => {
    const carbonThinking = [
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium" },
      { id: "high", label: "High" },
    ];
    const neonThinking = [...carbonThinking, { id: "xhigh", label: "XHigh" }];
    const antigravity: ProviderSnapshotEntry = {
      provider: "antigravity",
      status: "ready",
      enabled: true,
      models: [
        {
          provider: "antigravity",
          id: "gemini-4-carbon",
          label: "Gemini Carbon",
          isDefault: true,
          thinkingOptions: carbonThinking,
        },
        {
          provider: "antigravity",
          id: "gemini-4-neon",
          label: "Gemini Neon",
          thinkingOptions: neonThinking,
        },
        { provider: "antigravity", id: "orchestrator", label: "Orchestrator" },
      ],
    };
    const providers = buildSelectableProviderSelectorProviders([antigravity], {
      forNewConversation: true,
    });
    const liveModels = resolveLiveAntigravityModels(antigravity.models ?? null, [
      {
        type: "select",
        id: "model",
        label: "Model",
        value: "gemini-4-carbon",
        options: [
          { id: "gemini-4-carbon", label: "Gemini Carbon" },
          { id: "gemini-4-neon", label: "Gemini Neon" },
        ],
      },
      {
        type: "select",
        id: "thinking",
        label: "Thinking",
        value: "high",
        options: [{ id: "high", label: "High" }],
      },
    ]);
    const view: TeamView = {
      leadId: LEAD_ID,
      revision: 1,
      setup: defaultTeamSetup(),
      cycle: null,
      availableCycles: [],
    };
    let savedSetup: TeamSetup | undefined;
    const client = {
      async requestAgentTeam(request: TeamRequest): Promise<TeamResult> {
        if (request.op === "presets") return { kind: "presets", revision: 0, presets: [] };
        if (request.op !== "setup") throw new Error(`Unexpected operation: ${request.op}`);
        savedSetup = request.setup;
        return {
          kind: "team",
          team: {
            ...view,
            revision: (request.expectedRevision ?? view.revision) + 1,
            setup: savedSetup,
          },
        };
      },
    } as unknown as DaemonClient;

    const common = {
      client,
      serverId: "agy-host",
      ready: true,
      leadProvider: "antigravity" as const,
      leadModelId: "gemini-4-carbon",
      leadThinkingOptionId: "high",
      onSelectLeadModel: () => {},
      antigravityModels: antigravity.models,
      antigravityAvailable: true,
      externalWorkersSupported: true,
    };

    function Harness() {
      const [setup, setSetup] = useState(view.setup);
      const source = useMemo<TeamSetupSource>(
        () =>
          mode === "live"
            ? { ...common, view, onRefresh: () => {}, liveAntigravityModels: liveModels }
            : {
                ...common,
                setup,
                onApply: (next) => {
                  savedSetup = next;
                  setSetup(next);
                },
              },
        [setup],
      );
      return (
        <ComposerKeyboardScopeProvider isActiveComposer>
          <TeamSetupControl showLabel={false} source={source} providers={providers} />
        </ComposerKeyboardScopeProvider>
      );
    }

    render(
      <QueryClientProvider client={new QueryClient()}>
        <Harness />
      </QueryClientProvider>,
    );
    const apply = page.getByTestId("team-setup-apply");
    const thinking = (id: string) => page.getByTestId(`team-model-agy-choice-${id}`);
    const model = (id: string) => page.getByTestId(`team-model-agy-live-model-${id}`);
    const reviewer = "team-setup-reviewer-model";
    const worker = "team-setup-worker-model-0";

    await page.getByTestId("team-setup-trigger").click();
    await page.getByTestId("team-setup-lead-model").click();
    await expect.element(thinking("high")).toBeVisible();
    if (mode === "live") await expect.element(thinking("low")).not.toBeInTheDocument();
    else await expect.element(thinking("low")).toBeVisible();
    await expect.element(thinking("xhigh")).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    for (const member of [reviewer, worker]) {
      await page.getByTestId(`${member}-provider`).click();
      await page.getByRole("menuitem", { name: "Antigravity CLI (agy)" }).click();
      await page.getByTestId(member).click();
      await model("gemini-4-neon").click();
      await page.getByTestId(member).click();
      await expect.element(thinking("xhigh")).toBeVisible();
      await thinking("xhigh").click();
    }
    await apply.click();
    const status = page.getByTestId("team-setup-footer").getByRole("status");
    await expect.element(status).toHaveTextContent("Applied to this conversation.");
    expect(savedSetup).toMatchObject({
      reviewerModelId: "gemini-4-neon",
      reviewerThinkingOptionId: "xhigh",
      workers: [{ modelId: "gemini-4-neon", thinkingOptionId: "xhigh" }],
    });

    await page.getByTestId(reviewer).click();
    await model("gemini-4-carbon").click();
    await page.getByTestId(reviewer).click();
    await expect.element(thinking("high")).toBeVisible();
    await expect.element(thinking("xhigh")).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await page.getByTestId(worker).click();
    await model("orchestrator").click();
    await page.getByTestId(worker).click();
    await expect.element(model("orchestrator")).toBeVisible();
    await expect.element(page.getByTestId(/^team-model-agy-choice-/)).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await apply.click();
    await expect.element(status).toHaveTextContent("Applied to this conversation.");
    expect(savedSetup).toMatchObject({
      reviewerModelId: "gemini-4-carbon",
      workers: [{ modelId: "orchestrator" }],
    });
    expect(savedSetup?.reviewerThinkingOptionId).toBeUndefined();
    expect(savedSetup?.workers[0]?.thinkingOptionId).toBeUndefined();
  },
);

const speedModel = "openai-codex/priority";
const limitedModel = "openai-codex/limited";

function renderWorkerSetup(supported = true, loading = false) {
  const providers = buildSelectableProviderSelectorProviders(
    [
      {
        provider: "omp",
        enabled: true,
        status: "ready",
        models: [
          {
            provider: "omp",
            id: speedModel,
            label: "Priority",
            thinkingOptions: [{ id: "high", label: "High" }],
            metadata: {
              draftFeatures: [
                {
                  type: "select",
                  id: "fast_mode",
                  options: ["off", "on", "ultrafast"].map((id) => ({ id })),
                },
              ],
            },
          },
          {
            provider: "omp",
            id: limitedModel,
            label: "Limited",
            metadata: { draftFeatures: [{ type: "toggle", id: "fast_mode" }] },
          },
          { provider: "omp", id: "openai-codex/gpt-5.4", label: "No metadata" },
        ],
      },
    ],
    { forNewConversation: true },
  );
  const setup = defaultTeamSetup();
  if (!supported) setup.workers[0]!.speed = "fast";
  if (loading) setup.workers[0]!.speed = "standard";
  const view: TeamView = { leadId: LEAD_ID, revision: 1, setup, cycle: null, availableCycles: [] };
  let library: TeamPresetLibrary = { kind: "presets", revision: 0, presets: [] };
  let saved: TeamSetup | undefined;
  const client = {
    getLastServerInfoMessage: () => ({ features: { ompTeamWorkerSpeed: supported } }),
    async requestAgentTeam(request: TeamRequest): Promise<TeamResult> {
      if (request.op === "presets") return library;
      if (request.op === "savePreset") {
        library = {
          kind: "presets",
          revision: 1,
          presets: [{ id: LEAD_ID, name: request.name, setup: request.setup }],
        };
        return library;
      }
      if (request.op !== "setup") throw new Error(`Unexpected operation: ${request.op}`);
      saved = request.setup;
      return { kind: "team", team: { ...view, revision: view.revision + 1, setup: saved } };
    },
  } as unknown as DaemonClient;
  const source = (): TeamSetupSource => ({
    client,
    view,
    ready: true,
    serverId: "speed-host",
    leadModelId: speedModel,
    onRefresh: () => {},
    externalWorkersSupported: true,
    antigravityAvailable: true,
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ComposerKeyboardScopeProvider isActiveComposer>
        <TeamSetupControl
          showLabel={false}
          source={source()}
          providers={loading ? [] : providers}
        />
      </ComposerKeyboardScopeProvider>
    </QueryClientProvider>,
  );
  return {
    saved: () => saved?.workers[0],
    preset: () => library.presets[0]?.setup.workers[0],
    trigger: page.getByTestId("team-setup-trigger"),
    speed: page.getByTestId("team-setup-worker-model-0-speed"),
    apply: page.getByTestId("team-setup-apply"),
  };
}

it("keeps explicit Standard through unrelated edits before the catalog loads", async () => {
  const { trigger, speed, saved, apply } = renderWorkerSetup(true, true);
  await trigger.click();
  await expect.element(speed).toHaveTextContent(i18n.t("teamSetup.speed.standard"));
  await expect.element(speed).toHaveAttribute("aria-disabled", "true");
  await page.getByTestId("team-setup-worker-name-0").fill("Renamed");
  await apply.click();
  await expect.poll(saved).toMatchObject({ name: "Renamed", speed: "standard" });
});

it("saves an inherited model's speed, reopens it and restores the saved preset", async () => {
  const { trigger, speed, saved, preset, apply } = renderWorkerSetup();
  await trigger.click();
  await expect.element(page.getByTestId("team-setup-lead-model-speed")).not.toBeInTheDocument();
  await expect.element(page.getByTestId("team-setup-reviewer-model-speed")).not.toBeInTheDocument();
  await expect.element(speed).toHaveTextContent(i18n.t("teamSetup.speed.default"));
  await speed.click();
  await expect.element(page.getByText(i18n.t("teamSetup.speed.description"))).toBeVisible();
  await page.getByTestId("team-speed-fast").click();
  await page.getByTestId("team-setup-rules-toggle").click();
  await page.getByTestId("team-setup-save-as").click();
  await page.getByTestId("team-setup-preset-name").fill("Priority team");
  await page.getByTestId("team-setup-save-preset").click();
  await expect.poll(preset).toMatchObject({ modelId: null, speed: "fast" });
  await speed.click();
  await page.getByTestId("team-speed-ultrafast").click();
  await apply.click();
  await expect.poll(saved).toMatchObject({ modelId: null, speed: "ultrafast" });
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await trigger.click();
  await expect.element(speed).toHaveTextContent(i18n.t("teamSetup.speed.ultrafast"));
  await page.getByTestId("team-setup-rules-toggle").click();
  await page.getByTestId("team-setup-presets").click();
  await page.getByText("Priority team", { exact: true }).click();
  await expect.element(speed).toHaveTextContent(i18n.t("teamSetup.speed.fast"));
  await speed.click();
  await page.getByTestId("team-speed-default").click();
  await apply.click();
  await expect.poll(saved).not.toHaveProperty("speed");
});

it("retains compatible speed through thinking changes and clears unsupported model or engine tiers", async () => {
  const { trigger, speed, saved, apply } = renderWorkerSetup();
  const worker = page.getByTestId("team-setup-worker-model-0");
  const provider = page.getByTestId("team-setup-worker-model-0-provider");
  await trigger.click();
  await provider.click();
  await page.getByRole("menuitem", { name: "OMP" }).click();
  await worker.click();
  await page.getByTestId(`team-model-option-${speedModel}`).click();
  await speed.click();
  await page.getByTestId("team-speed-ultrafast").click();
  await page.getByTestId("team-setup-worker-model-0-thinking").click();
  await page.getByRole("menuitem", { name: "High" }).click();
  await expect.element(speed).toHaveTextContent(i18n.t("teamSetup.speed.ultrafast"));
  await worker.click();
  await page.getByTestId(`team-model-option-${limitedModel}`).click();
  await expect.element(speed).toHaveTextContent(i18n.t("teamSetup.speed.default"));
  await speed.click();
  await expect
    .element(page.getByTestId("team-speed-ultrafast"))
    .toHaveAttribute("aria-disabled", "true");
  await page.getByTestId("team-speed-standard").click();
  await apply.click();
  await expect.poll(saved).toMatchObject({ modelId: limitedModel, speed: "standard" });
  await worker.click();
  await page.getByTestId("team-model-option-openai-codex/gpt-5.4").click();
  await speed.click();
  await expect
    .element(page.getByTestId("team-speed-fast"))
    .toHaveAttribute("aria-disabled", "true");
  await userEvent.keyboard("{Escape}");
  await provider.click();
  await page.getByTestId("team-setup-worker-model-0-inherit").click();
  await speed.click();
  await page.getByTestId("team-speed-fast").click();
  await provider.click();
  await page.getByRole("menuitem", { name: "Antigravity CLI (agy)" }).click();
  await expect.element(speed).toHaveTextContent(i18n.t("teamSetup.speed.default"));
  await speed.click();
  for (const tier of ["standard", "fast", "ultrafast"]) {
    await expect
      .element(page.getByTestId(`team-speed-${tier}`))
      .toHaveAttribute("aria-disabled", "true");
  }
  await userEvent.keyboard("{Escape}");
  await apply.click();
  await expect.poll(saved).toMatchObject({ provider: "antigravity" });
  expect(saved()).not.toHaveProperty("speed");
});

it("strips stored worker speed from setup and preset requests to legacy hosts", async () => {
  const { trigger, speed, saved, preset, apply } = renderWorkerSetup(false);
  await trigger.click();
  await expect.element(speed).not.toBeInTheDocument();
  await page.getByTestId("team-setup-worker-name-0").fill("Legacy");
  await page.getByTestId("team-setup-rules-toggle").click();
  await page.getByTestId("team-setup-save-as").click();
  await page.getByTestId("team-setup-preset-name").fill("Legacy preset");
  await page.getByTestId("team-setup-save-preset").click();
  await expect.poll(preset).toMatchObject({ name: "Legacy" });
  expect(preset()).not.toHaveProperty("speed");
  await apply.click();
  await expect.poll(saved).toMatchObject({ name: "Legacy" });
  expect(saved()).not.toHaveProperty("speed");
});
