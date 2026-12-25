import React, { act, useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { expect, it, vi } from "vitest";
import {
  defaultTeamSetup,
  TEAM_USER_SENDER_ID,
  type TeamActivity,
  type TeamMessage,
  type TeamRequest,
  type TeamPreset,
  type TeamResult,
  type TeamSetup,
  type TeamView,
  type TeamWorkerView,
} from "@omp-desktop/protocol/agent-team";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type * as Lucide from "lucide-react-native";
import type * as Reanimated from "react-native-reanimated";
import type * as BottomSheet from "@gorhom/bottom-sheet";
import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import { TeamTrack } from "./team-track";
import { TeamWorkbench, type TeamWorkbenchTab } from "./team-workbench";
import { useTeamActivity } from "./use-team-activity";

vi.mock("lucide-react-native", async (importOriginal) => {
  const icons = await importOriginal<typeof Lucide>();
  return { ...icons, Users: icons.Circle };
});

// Keep real layout and press behavior without Reanimated layout effects in tests.
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof Reanimated>();
  // Resolve the view inside the hoisted factory, before static imports initialize it.
  const { View } = await import("react-native");
  return {
    ...actual,
    default: { ...actual.default, View },
    useSharedValue: (initial: number) => ({ value: initial }),
    useAnimatedStyle: (fn: () => Record<string, unknown>) => fn(),
  };
});

vi.mock("react-native-gesture-handler", () => ({
  Gesture: {
    Pan: () => {
      const chain = {
        hitSlop: () => chain,
        onBegin: () => chain,
        activeOffsetX: () => chain,
        failOffsetY: () => chain,
        onStart: () => chain,
        onUpdate: () => chain,
        onEnd: () => chain,
        onFinalize: () => chain,
      };
      return chain;
    },
  },
  GestureDetector: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("@/assistant-image/timeline-assets", () => ({
  persistTimelineImageAssets: vi.fn(),
  retainTimelineImageAssets: vi.fn(),
}));
vi.mock("@/hooks/use-omp-provider-account-notes", () => ({
  useOmpProviderAccountNotes: () => ({ notes: { "11": "Primary subscription" } }),
}));

vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useIsCompactFormFactor: () => window.innerWidth < 500,
}));

// The browser project stubs the native host. Render its children to exercise the real compact
// AdaptiveModalSheet branch without depending on native sheet gestures in this test.
vi.mock("@gorhom/bottom-sheet", async (importOriginal) => ({
  ...(await importOriginal<typeof BottomSheet>()),
  BottomSheetModal: ({ children }: { children: React.ReactNode }) => children,
}));

const queuedAssignment =
  "Inspect timeout handling in the Team client. Trace request ordering while the socket reconnects and describe how a delayed response is handled without replaying the operation.\n\n  Include the literal <retry> marker & the final outcome.";

const LEAD_ID = "00000000-0000-4000-8000-000000000010";
const SERVER_ID = "team-host";
const PRESET_ID = "00000000-0000-4000-8000-000000000042";
const NO_PROVIDERS: [] = [];

function makeWorker(
  suffix: number,
  name: string,
  phase: TeamWorkerView["phase"],
  fields: Partial<TeamWorkerView> = {},
): TeamWorkerView {
  return {
    id: `00000000-0000-4000-8000-00000000000${suffix}`,
    name,
    phase,
    provider: "omp",
    modelId: "openai-codex/gpt-5.4",
    modelSelection: "explicit",
    waitingReason: null,
    summary: null,
    error: null,
    approvalStage: null,
    files: ["src/team/"],
    readOnly: false,
    ...fields,
  };
}

it("keeps the roster and collaboration together while inspecting workers, browsing history, and editing setup", async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  await page.viewport(1240, 820);
  const container = document.createElement("div");
  container.style.cssText = "width: 1000px; height: 760px; display: flex;";
  document.body.appendChild(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  const ompWorker = makeWorker(1, "GPT Worker", "queued", {
    assignment: queuedAssignment,
    requestedSpeed: "fast",
    files: ["packages/server/src/team/"],
  });
  const agyWorker = makeWorker(2, "Antigravity Worker", "completed", {
    provider: "antigravity",
    modelId: null,
    thinkingOptionId: "high",
    assignment: "Build the client sync helper with agy.",
    summary: "Implemented client sync helper cleanly.",
    files: ["packages/app/src/team/"],
  });
  const pastWorker = makeWorker(3, "Past Worker", "completed", {
    assignment: "Past round assignment text.",
    requestedSpeed: "fast",
    effectiveSpeed: "ultrafast",
    summary: "Past round finished.",
  });

  const currentView: TeamView = {
    leadId: LEAD_ID,
    revision: 2,
    setup: defaultTeamSetup(),
    availableCycles: [1, 2],
    cycle: {
      number: 2,
      objective: "Current objective",
      phase: "running",
      error: null,
      summary: null,
      workers: [ompWorker, agyWorker],
    },
  };
  const pastView: TeamView = {
    ...currentView,
    cycle: {
      number: 1,
      objective: "Past objective",
      phase: "completed",
      error: null,
      summary: "Done.",
      workers: [pastWorker],
    },
  };

  let activityState: TeamActivity = {
    cycle: 2,
    messages: [],
    notes: [],
    nextCursor: null,
    hasMore: false,
  };
  const onSendMessage = vi.fn(
    async (input: { to: TeamMessage["to"]; text: string; urgent?: boolean }) => {
      activityState = {
        ...activityState,
        messages: [
          ...activityState.messages,
          {
            seq: activityState.messages.length + 1,
            senderId: TEAM_USER_SENDER_ID,
            to: input.to,
            recipients: [LEAD_ID],
            text: input.text,
            ...(input.urgent ? { urgent: true } : {}),
          },
        ],
      };
      return activityState;
    },
  );
  const onSetNote = vi.fn(async (input: { key: string; value: string }) => {
    const filtered = activityState.notes.filter((note) => note.key !== input.key);
    activityState = { ...activityState, notes: [...filtered, input] };
    return activityState;
  });
  const onDeleteNote = vi.fn(async (key: string) => {
    activityState = {
      ...activityState,
      notes: activityState.notes.filter((note) => note.key !== key),
    };
    return activityState;
  });
  const onReadActivity = vi.fn(async (cycle: number, after = 0) => ({
    ...activityState,
    cycle,
    messages: cycle === 2 ? activityState.messages.filter(({ seq }) => seq > after) : [],
    notes: cycle === 2 ? activityState.notes : [],
  }));
  const onReadCycle = vi.fn(async (cycle: number | null) => (cycle === 1 ? pastView : currentView));
  const onOpenWorkerSplit = vi.fn();

  let draftApplied: TeamSetup | null = null;
  let presets: TeamPreset[] = [];
  const serverInfo = {
    serverId: SERVER_ID,
    hostname: null,
    version: null,
    features: {
      ompTeamExternalWorkers: true,
      ompTeamCollaboration: true,
      ompTeamAccountSelection: true,
      ompProviderManagement: true,
    },
  };
  const fakeClient = {
    getLastServerInfoMessage: () => serverInfo,
    getOmpProviderManagement: async () => ({
      loginProviders: [
        {
          id: "openai-codex",
          authenticated: true,
          accounts: [
            {
              credentialId: 11,
              identityKey: "email:primary@example.test",
              quota: {
                status: "available",
                planLabel: "pro",
                fiveHourUsedPct: 100,
                weeklyUsedPct: 21,
              },
            },
            {
              credentialId: 22,
              identityKey: "email:backup@example.test",
              quota: { status: "available", weeklyUsedPct: 0 },
            },
            {
              credentialId: 44,
              identityKey: "email:worker@example.test",
              quota: {
                status: "error",
                weeklyUsedPct: 12,
                lastSuccessfulAt: "2026-12-01T00:00:00Z",
              },
            },
          ],
        },
        {
          id: "anthropic",
          authenticated: true,
          accounts: [{ credentialId: 33, identityKey: "email:claude@example.test" }],
        },
      ],
    }),
    requestAgentTeam: vi.fn(async (request: TeamRequest): Promise<TeamResult> => {
      if (request.op === "presets") return { kind: "presets", revision: presets.length, presets };
      if (request.op === "savePreset") {
        presets = [{ id: PRESET_ID, name: request.name, setup: request.setup }];
        return { kind: "presets", revision: presets.length, presets };
      }
      if (request.op === "setup") {
        draftApplied = request.setup;
        return { kind: "team", team: { ...currentView, revision: 3, setup: request.setup } };
      }
      return { kind: "team", team: currentView };
    }),
  } as unknown as DaemonClient;
  useSessionStore.getState().initializeSession(SERVER_ID, fakeClient);
  useSessionStore.getState().updateSessionServerInfo(SERVER_ID, serverInfo);

  const onSelectLeadModel = vi.fn();
  function Harness() {
    const [open, setOpen] = useState(false);
    const [tab, setTab] = useState<TeamWorkbenchTab>("live");
    const activity = useTeamActivity(currentView, true, onReadActivity);
    const [draftSetup, setDraftSetup] = useState(defaultTeamSetup);
    const [leadSelection, setLeadSelection] = useState<{
      provider: "omp" | "antigravity";
      modelId: string | null;
      thinkingOptionId: string | null;
    }>({
      provider: "omp",
      modelId: "anthropic/claude-opus-4-6",
      thinkingOptionId: null,
    });
    return (
      <>
        <TeamTrack
          view={currentView}
          selected
          compact={false}
          connection="ready"
          lead={{
            modelId: "anthropic/claude-opus-4-6",
            workingIntent: null,
            startedAt: null,
            canOpen: false,
          }}
          latestMessage={activity.data?.messages.at(-1)}
          unread={activity.unread}
          workbenchOpen={open}
          onToggleWorkbench={() => setOpen((prev) => !prev)}
        />
        <TeamWorkbench
          mode="live"
          open={open}
          presentation="column"
          containerWidth={1000}
          activeTab={tab}
          onTabChange={setTab}
          onClose={() => setOpen(false)}
          setupSource={{
            client: fakeClient,
            serverId: SERVER_ID,
            ready: true,
            setup: draftSetup,
            onApply: (next) => {
              draftApplied = next;
              setDraftSetup(next);
            },
            leadProvider: leadSelection.provider,
            leadModelId: leadSelection.modelId,
            leadThinkingOptionId: leadSelection.thinkingOptionId,
            onSelectLeadModel: (selection) => {
              onSelectLeadModel(selection);
              setLeadSelection({
                provider: selection.provider,
                modelId: selection.modelId,
                thinkingOptionId: selection.thinkingOptionId ?? null,
              });
            },
            antigravityAvailable: true,
            antigravityModels: [
              {
                provider: "antigravity",
                id: "gemini-2.5-pro",
                label: "Gemini 2.5 Pro",
                thinkingOptions: [{ id: "high", label: "High" }],
              },
            ],
            externalWorkersSupported: true,
          }}
          providers={[
            {
              id: "omp",
              label: "OMP",
              modelSelection: {
                kind: "models",
                rows: [
                  {
                    provider: "omp",
                    providerLabel: "OpenAI",
                    modelId: "openai-codex/gpt-5.4",
                    favoriteKey: "omp:openai-codex/gpt-5.4",
                    modelLabel: "GPT-5.4",
                    intelligenceScore: 95,
                    thinkingOptions: [{ id: "low", label: "Low" }],
                  },
                  {
                    provider: "omp",
                    providerLabel: "Anthropic",
                    modelId: "anthropic/claude-opus-4-6",
                    favoriteKey: "omp:anthropic/claude-opus-4-6",
                    modelLabel: "Claude Opus 4.6",
                    intelligenceScore: 96,
                  },
                ],
              },
            },
          ]}
          client={fakeClient}
          view={currentView}
          selected
          collaborationSupported
          connection="ready"
          lead={{
            modelId: "anthropic/claude-opus-4-6",
            workingIntent: null,
            startedAt: null,
            canOpen: false,
          }}
          liveWorkers={
            new Map([
              [
                agyWorker.id,
                { modelId: "gemini-2.5-pro", workingIntent: null, startedAt: null, canOpen: true },
              ],
            ])
          }
          onOpenWorkerSplit={onOpenWorkerSplit}
          onControl={async () => undefined}
          onCancelWorker={async () => undefined}
          onReadCycle={onReadCycle}
          liveActivity={activity}
          onReadActivity={onReadActivity}
          onSendMessage={onSendMessage}
          onSetNote={onSetNote}
          onDeleteNote={onDeleteNote}
        />
      </>
    );
  }

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <Harness />
        </QueryClientProvider>,
      ),
    );

    // Toggle docked workbench open from bottom Team pill.
    await page.getByTestId("team-track").click();
    await expect.element(page.getByTestId("team-workbench-column")).toBeInTheDocument();
    await expect.element(page.getByTestId("team-channel-message-input")).toBeVisible();
    await expect.element(page.getByTestId("team-channel-notes-section")).not.toBeInTheDocument();
    await page.getByTestId(`team-worker-open-${agyWorker.id}`).click();
    expect(onOpenWorkerSplit).toHaveBeenCalledExactlyOnceWith(agyWorker.id);
    await page.getByTestId(`team-worker-select-${ompWorker.id}`).click();
    await expect
      .element(page.getByTestId(`team-worker-select-${agyWorker.id}`))
      .toBeInTheDocument();
    await expect.element(page.getByTestId("team-channel-message-input")).toBeVisible();
    const queuedDetail = page.getByTestId(`team-worker-detail-${ompWorker.id}`);
    await expect.element(queuedDetail).toBeInTheDocument();
    await expect.element(queuedDetail).not.toHaveTextContent(/Speed|Fast/);
    await expect
      .element(page.getByTestId("team-worker-detail-assignment"))
      .toHaveTextContent("Include the literal <retry> marker & the final outcome.");

    await page.getByTestId(`team-worker-select-${ompWorker.id}`).click();
    await expect.element(queuedDetail).not.toBeInTheDocument();
    await page.getByTestId("team-workbench-history-toggle").click();
    await page.getByTestId("team-history-cycle-1").click();
    await expect
      .element(page.getByTestId(`team-worker-select-${pastWorker.id}`))
      .toBeInTheDocument();
    await expect.element(page.getByTestId("team-channel-message-input")).not.toBeInTheDocument();
    await page.getByTestId(`team-worker-select-${pastWorker.id}`).click();
    const pastDetail = page.getByTestId(`team-worker-detail-${pastWorker.id}`);
    await expect.element(pastDetail).toHaveTextContent("Speed: Ultrafast");
    await expect.element(pastDetail).not.toHaveTextContent("Fast");
    await page.getByTestId("team-workbench-history-toggle").click();
    await page.getByTestId("team-history-cycle-2").click();
    await expect
      .element(page.getByTestId(`team-worker-select-${ompWorker.id}`))
      .toBeInTheDocument();
    await page.getByTestId("team-note-add-button").click();
    await page.getByTestId("team-note-key-input").fill("api-rule");
    await page.getByTestId("team-note-value-input").fill("Keep backward compatibility.");
    await page.getByTestId("team-note-save-button").click();
    expect(onSetNote).toHaveBeenCalledWith({
      key: "api-rule",
      value: "Keep backward compatibility.",
    });
    await expect.element(page.getByTestId("team-note-api-rule")).toBeInTheDocument();
    await page.getByTestId("team-notes-toggle").click();

    await page.getByTestId("team-channel-message-input").fill("Focus on test coverage.");
    await page.getByTestId("team-channel-send-button").click();
    expect(onSendMessage).toHaveBeenCalledWith({
      to: "lead",
      text: "Focus on test coverage.",
      urgent: true,
    });
    await expect
      .element(page.getByTestId("team-message-1"))
      .toHaveTextContent("Focus on test coverage.");

    // Provider and model remain separate choices; non-Codex rows have no account selector.
    await page.getByTestId("team-workbench-tab-setup").click();
    await expect
      .element(page.getByTestId("team-setup-lead-model"))
      .toHaveTextContent("Claude Opus 4.6");
    await expect.element(page.getByTestId("team-setup-lead-model-account")).not.toBeInTheDocument();
    await page.getByTestId("team-setup-lead-name").fill("Architect");
    await page.getByTestId("team-setup-lead-model-provider").click();
    await page.getByRole("menuitem", { name: "Antigravity CLI (agy)" }).click();
    await page.getByTestId("team-setup-lead-model").click();
    await page.getByTestId("team-model-agy-choice-high").click();
    expect(onSelectLeadModel).toHaveBeenCalledWith({
      provider: "antigravity",
      modelId: null,
      thinkingOptionId: "high",
    });
    await expect.element(page.getByTestId("team-setup-lead-model")).toHaveTextContent("agy CLI");
    await expect.element(page.getByTestId("team-setup-lead-model-account")).not.toBeInTheDocument();
    await page.getByTestId("team-setup-lead-model-provider").click();
    await page.getByRole("menuitem", { name: "OpenAI" }).click();
    await page.getByTestId("team-setup-lead-model").click();
    await page.getByTestId("team-model-option-openai-codex/gpt-5.4").click();
    await expect
      .element(page.getByTestId("team-setup-lead-model-account"))
      .toHaveTextContent(/^Automatic selection$/);
    await page.getByTestId("team-setup-lead-model-account").click();
    await expect.element(page.getByText("claude@example.test")).not.toBeInTheDocument();
    await expect.element(page.getByText("primary@example.test")).not.toBeInTheDocument();
    await expect
      .element(page.getByTestId("team-setup-lead-model-account-automatic"))
      .toHaveTextContent(/^Automatic selection$/);
    await expect
      .element(page.getByTestId("team-setup-lead-model-account-11"))
      .toHaveTextContent("5-hour quota 0% left · Weekly quota 79% left");
    await expect
      .element(
        page
          .getByTestId("team-setup-lead-model-account-22")
          .getByText("Weekly quota 100% left", { exact: true }),
      )
      .toBeVisible();
    await expect
      .element(
        page
          .getByTestId("team-setup-lead-model-account-44")
          .getByText("Usage temporarily unavailable", { exact: true }),
      )
      .toBeVisible();
    await page.getByTestId("team-setup-lead-model-account-11").click();
    await expect
      .element(page.getByTestId("team-setup-lead-model-account"))
      .toHaveTextContent("5-hour quota 0% left · Weekly quota 79% left");

    // Rename Reviewer and pick Antigravity CLI (agy) -> CLI · High from the Reviewer 2-level dropdown.
    await expect
      .element(page.getByTestId("team-setup-reviewer-model"))
      .toHaveTextContent("Follow team config");
    await expect
      .element(page.getByTestId("team-setup-reviewer-model-account"))
      .not.toBeInTheDocument();
    await page.getByTestId("team-setup-reviewer-name").fill("Security Auditor");
    await page.getByTestId("team-setup-reviewer-model-provider").click();
    await page.getByRole("menuitem", { name: "Antigravity CLI (agy)" }).click();
    await page.getByTestId("team-setup-reviewer-model").click();
    await page.getByTestId("team-model-agy-choice-high").click();
    await expect
      .element(page.getByTestId("team-setup-reviewer-model"))
      .toHaveTextContent("agy CLI");
    await expect
      .element(page.getByTestId("team-setup-reviewer-model-account"))
      .not.toBeInTheDocument();
    await page.getByTestId("team-setup-reviewer-model-provider").click();
    await page.getByRole("menuitem", { name: "OpenAI" }).click();
    await page.getByTestId("team-setup-reviewer-model").click();
    await page.getByTestId("team-model-option-openai-codex/gpt-5.4").click();
    const reviewerThinking = page.getByTestId("team-setup-reviewer-model-thinking");
    await expect.element(reviewerThinking).toBeVisible();
    await reviewerThinking.click();
    await page.getByRole("menuitem", { name: "Low" }).click();
    await page.getByTestId("team-setup-reviewer-model").click();
    await page.getByTestId("team-model-option-openai-codex/gpt-5.4").click();
    await page.getByTestId("team-setup-reviewer-model-account").click();
    await page.getByTestId("team-setup-reviewer-model-account-22").click();
    await expect
      .element(page.getByTestId("team-setup-reviewer-model-account"))
      .toHaveTextContent("Weekly quota 100% left");
    await page.getByTestId("team-setup-review-gate").click();
    await page.getByTestId("team-setup-rules-toggle").click();
    await expect
      .element(page.getByTestId("team-setup-routing-policy-desc"))
      .toHaveTextContent("assigned model");
    await page.getByTestId("team-setup-worker-count-inc").click();
    await expect.element(page.getByTestId("team-setup-worker-count-value")).toHaveTextContent("2");

    // Pick OpenAI -> GPT-5.4 from Worker 1's 2-level dropdown.
    await page.getByTestId("team-setup-worker-model-0-provider").click();
    await page.getByRole("menuitem", { name: "OpenAI" }).click();
    await page.getByTestId("team-setup-worker-model-0").click();
    await page.getByTestId("team-model-option-openai-codex/gpt-5.4").click();
    await page.getByTestId("team-setup-worker-model-0-account").click();
    await page.getByTestId("team-setup-worker-model-0-account-44").click();
    await expect
      .element(page.getByTestId("team-setup-worker-model-0-account"))
      .toHaveTextContent("Usage temporarily unavailable");

    // CLI-reported models and thinking are still selectable for an Antigravity Worker.
    await page.getByTestId("team-setup-worker-model-1-provider").click();
    await page.getByRole("menuitem", { name: "Antigravity CLI (agy)" }).click();
    await page.getByTestId("team-setup-worker-model-1").click();
    await page.getByTestId("team-model-agy-live-model-gemini-2.5-pro").click();
    await page.getByTestId("team-setup-worker-model-1").click();
    await page.getByTestId("team-model-agy-choice-high").click();
    await expect
      .element(page.getByTestId("team-setup-worker-model-1-account"))
      .not.toBeInTheDocument();

    await page.getByTestId("team-setup-save-as").click();
    await page.getByTestId("team-setup-preset-name").fill("Pinned accounts");
    await page.getByTestId("team-setup-save-preset").click();
    await expect
      .element(page.getByTestId("team-setup-presets"))
      .toHaveTextContent("Pinned accounts");

    await page.getByTestId("team-setup-apply").click();
    expect(draftApplied).toMatchObject({
      leadName: "Architect",
      reviewerName: "Security Auditor",
      leadAccountId: "11",
      reviewerModelId: "openai-codex/gpt-5.4",
      reviewerThinkingOptionId: "low",
      reviewerAccountId: "22",
      reviewGate: true,
      workers: [
        expect.objectContaining({ modelId: "openai-codex/gpt-5.4", accountId: "44" }),
        expect.objectContaining({
          provider: "antigravity",
          modelId: "gemini-2.5-pro",
          thinkingOptionId: "high",
        }),
      ],
    });

    await page.getByTestId("team-track").click();
    await page.getByTestId("team-track").click();
    await expect
      .element(page.getByTestId("team-setup-lead-model-account"))
      .toHaveTextContent("Primary subscription");
    await expect
      .element(page.getByTestId("team-setup-reviewer-model-account"))
      .toHaveTextContent("backup@example.test");
    await expect
      .element(page.getByTestId("team-setup-worker-model-0-account"))
      .toHaveTextContent("worker@example.test");

    // Draft account reverts when crossing provider namespaces. Merely previewing
    // another provider without selecting a model does not change the applied pin.
    await page.getByTestId("team-setup-worker-model-0-provider").click();
    await page.getByRole("menuitem", { name: "Anthropic" }).click();
    await expect
      .element(page.getByTestId("team-setup-worker-model-0-account"))
      .not.toBeInTheDocument();
    await page.getByTestId("team-setup-worker-model-0-provider").click();
    await page.getByRole("menuitem", { name: "OpenAI" }).click();
    await expect
      .element(page.getByTestId("team-setup-worker-model-0-account"))
      .toHaveTextContent("worker@example.test");
    await page.getByTestId("team-setup-worker-model-0-provider").click();
    await page.getByRole("menuitem", { name: "Anthropic" }).click();
    await page.getByTestId("team-setup-worker-model-0").click();
    await page.getByTestId("team-model-option-anthropic/claude-opus-4-6").click();
    await page.getByTestId("team-setup-worker-model-0-provider").click();
    await page.getByRole("menuitem", { name: "OpenAI" }).click();
    await page.getByTestId("team-setup-worker-model-0").click();
    await page.getByTestId("team-model-option-openai-codex/gpt-5.4").click();
    await expect
      .element(page.getByTestId("team-setup-worker-model-0-account"))
      .toHaveTextContent("Automatic selection");
    await page.getByTestId("team-setup-reviewer-model-account").click();
    await page.getByTestId("team-setup-reviewer-model-account-automatic").click();
    await reviewerThinking.click();
    await page.getByRole("menuitem", { name: "Default" }).click();
    await expect
      .element(page.getByTestId("team-setup-reviewer-model-account"))
      .toHaveTextContent("Automatic selection");
    await page.getByTestId("team-setup-apply").click();
    expect(draftApplied).not.toHaveProperty("reviewerAccountId");
    expect(draftApplied).not.toHaveProperty("reviewerThinkingOptionId");
    expect((draftApplied as TeamSetup | null)?.workers[0]).not.toHaveProperty("accountId");

    await page.getByTestId("team-setup-rules-toggle").click();
    await page.getByTestId("team-setup-presets").click();
    await page.getByText("Pinned accounts", { exact: true }).click();
    await expect.element(reviewerThinking).toHaveTextContent("Low");
    await expect
      .element(page.getByTestId("team-setup-reviewer-model-account"))
      .toHaveTextContent("backup@example.test");
    await expect
      .element(page.getByTestId("team-setup-worker-model-0-account"))
      .toHaveTextContent("worker@example.test");
    await expect
      .element(page.getByTestId("team-setup-lead-model-account"))
      .toHaveTextContent("Primary subscription");
    await page.getByTestId("team-setup-lead-model-provider").click();
    await page.getByRole("menuitem", { name: "Anthropic" }).click();
    await page.getByTestId("team-setup-lead-model").click();
    await page.getByTestId("team-model-option-anthropic/claude-opus-4-6").click();
    await expect.element(page.getByTestId("team-setup-lead-model-account")).not.toBeInTheDocument();
    await page.getByTestId("team-setup-apply").click();
    expect(draftApplied).not.toHaveProperty("leadAccountId");
    await page.getByTestId("team-setup-lead-model-provider").click();
    await page.getByRole("menuitem", { name: "OpenAI" }).click();
    await page.getByTestId("team-setup-lead-model").click();
    await page.getByTestId("team-model-option-openai-codex/gpt-5.4").click();
    await expect
      .element(page.getByTestId("team-setup-lead-model-account"))
      .toHaveTextContent("Automatic selection");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    queryClient.clear();
    useSessionStore.getState().clearSession(SERVER_ID);
    vi.unstubAllGlobals();
  }
});

function createCompactTeamFixture() {
  const waitingWorker = makeWorker(1, "Waiting Worker", "running", { approvalStage: "human" });
  const doneWorker = makeWorker(2, "Finished Worker", "completed");
  const archivedWorker = makeWorker(3, "Archived Worker", "completed", {
    effectiveSpeed: "fast",
    summary: "Archived worker output",
  });
  const view: TeamView = {
    leadId: LEAD_ID,
    revision: 2,
    setup: defaultTeamSetup(),
    availableCycles: [2, 1],
    cycle: {
      number: 2,
      objective: "Current objective",
      phase: "running",
      error: null,
      summary: null,
      workers: [waitingWorker, doneWorker],
      reviewGate: { state: "reviewing", required: 2, passed: 1 },
    },
  };
  const history: TeamView = {
    ...view,
    cycle: {
      number: 1,
      objective: "Earlier objective",
      phase: "completed",
      error: null,
      summary: "Done",
      workers: [archivedWorker],
    },
  };
  const member = { modelId: null, workingIntent: null, startedAt: null, canOpen: true };
  return {
    waitingWorker,
    archivedWorker,
    view,
    member,
    liveWorkers: new Map([[archivedWorker.id, member]]),
    onReadCycle: async (cycle: number | null) => (cycle === 1 ? history : view),
  };
}

function createApprovalClient() {
  const respondToPermissionAndWait = vi.fn(async () => undefined);
  return {
    respondToPermissionAndWait,
    client: { respondToPermissionAndWait } as unknown as DaemonClient,
  };
}

it("opens the compact overview for progress, approval, and archived worker transcripts", async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  await page.viewport(390, 844);

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const { waitingWorker, archivedWorker, view, member, liveWorkers, onReadCycle } =
    createCompactTeamFixture();
  const onOpenWorker = vi.fn();
  const { respondToPermissionAndWait, client } = createApprovalClient();
  const requestId = "worker-approval";
  useSessionStore.getState().initializeSession(SERVER_ID, client);

  function Harness() {
    const [open, setOpen] = useState(false);
    const [tab, setTab] = useState<TeamWorkbenchTab>("live");
    const toggle = useCallback(() => setOpen((current) => !current), []);
    const close = useCallback(() => setOpen(false), []);
    const openWorker = useCallback(
      (id: string) => {
        close();
        onOpenWorker(id);
      },
      [close],
    );

    return (
      <>
        <TeamTrack
          view={view}
          selected
          compact
          presentation="overview"
          connection="ready"
          lead={member}
          workbenchOpen={open}
          onToggleWorkbench={toggle}
        />
        <TeamWorkbench
          mode="live"
          presentation="sheet"
          containerWidth={390}
          open={open}
          activeTab={tab}
          onTabChange={setTab}
          onClose={close}
          providers={NO_PROVIDERS}
          view={view}
          selected
          runtimeAvailable
          connection="ready"
          serverId={SERVER_ID}
          client={client}
          liveWorkers={liveWorkers}
          onReadCycle={onReadCycle}
          onOpenWorker={openWorker}
        />
      </>
    );
  }

  try {
    await act(async () => root.render(<Harness />));
    const overview = page.getByRole("button", { name: /^Team overview, 1 of 2 tasks completed/ });
    await expect.element(overview).toHaveTextContent("Team overview");
    await expect.element(overview).toHaveTextContent("1/2");
    await expect.element(overview.getByTestId("team-track-approval-badge")).toHaveTextContent("1");
    await overview.click();
    await expect.element(page.getByTestId("team-workbench-sheet")).toBeInTheDocument();
    await expect
      .element(page.getByText("Review gate: In review · 1 of 2 reviews passed"))
      .toBeVisible();

    const approval = page.getByTestId(`team-inline-approval-${requestId}`);
    await expect.element(approval).not.toBeInTheDocument();
    await act(async () => {
      useSessionStore.getState().setPendingPermissions(
        SERVER_ID,
        new Map([
          [
            requestId,
            {
              key: requestId,
              agentId: waitingWorker.id,
              request: { id: requestId, provider: "omp", name: "Review change", kind: "other" },
            },
          ],
        ]),
      );
    });
    await expect.element(approval).toBeVisible();
    await approval.getByTestId("team-inline-approval-action-approve").click();
    expect(respondToPermissionAndWait).toHaveBeenCalledWith(
      waitingWorker.id,
      requestId,
      { behavior: "allow" },
      15_000,
    );

    await page.getByTestId("team-workbench-history-toggle").click();
    await page.getByTestId("team-history-cycle-1").click();
    await expect.element(approval).not.toBeInTheDocument();
    await page.getByTestId(`team-worker-select-${archivedWorker.id}`).click();
    await expect
      .element(page.getByTestId(`team-worker-detail-${archivedWorker.id}`))
      .toHaveTextContent("Speed: Fast");
    await expect
      .element(page.getByTestId("team-worker-detail-summary"))
      .toHaveTextContent("Archived worker output");
    await page.getByRole("button", { name: "Open transcript", exact: true }).click();
    expect(onOpenWorker).toHaveBeenCalledExactlyOnceWith(archivedWorker.id);
    await expect.element(page.getByTestId("team-workbench-sheet")).not.toBeInTheDocument();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    useSessionStore.getState().clearSession(SERVER_ID);
    await page.viewport(1024, 768);
    vi.unstubAllGlobals();
  }
});

const noop = () => undefined;

function createReplyCheckpointFixture() {
  const { view, member } = createCompactTeamFixture();
  const waiting: TeamView = {
    ...view,
    cycle: {
      ...view.cycle!,
      phase: "awaiting_user",
      workers: [makeWorker(1, "Draft Worker", "completed", { summary: "Draft ready." })],
      reviewGate: { state: "waiting", required: 2, passed: 0 },
    },
  };
  return { waiting, member };
}

it("shows a reply checkpoint instead of a Continue action", async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const { waiting, member } = createReplyCheckpointFixture();
  const onControl = vi.fn(async () => undefined);

  try {
    await act(async () => {
      root.render(
        <>
          <TeamTrack
            view={waiting}
            selected
            compact={false}
            connection="ready"
            lead={member}
            workbenchOpen
            onToggleWorkbench={noop}
          />
          <TeamWorkbench
            mode="live"
            presentation="column"
            containerWidth={900}
            open
            activeTab="live"
            onTabChange={noop}
            onClose={noop}
            providers={NO_PROVIDERS}
            view={waiting}
            selected
            runtimeAvailable
            connection="ready"
            onControl={onControl}
          />
        </>,
      );
    });
    await expect.element(page.getByTestId("team-workbench-resume")).not.toBeInTheDocument();
    await expect.element(page.getByTestId("team-workbench-stop")).toBeVisible();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
