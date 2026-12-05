import React from "react";
import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type * as Lucide from "lucide-react-native";
import type * as Reanimated from "react-native-reanimated";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import {
  defaultTeamSetup,
  type TeamRequest,
  type TeamResult,
  type TeamView,
} from "@omp-desktop/protocol/agent-team";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import { i18n } from "@/i18n/i18next";
import { TeamSetupControl } from "./team-setup-form";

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
