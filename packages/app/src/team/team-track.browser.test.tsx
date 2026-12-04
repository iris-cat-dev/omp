import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { page } from "vitest/browser";
import { expect, it, vi } from "vitest";
import {
  defaultTeamSetup,
  TEAM_USER_SENDER_ID,
  type TeamActivity,
  type TeamMessage,
  type TeamRequest,
  type TeamResult,
  type TeamSetup,
  type TeamView,
  type TeamWorkerView,
} from "@omp-desktop/protocol/agent-team";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type * as Lucide from "lucide-react-native";
import type * as Reanimated from "react-native-reanimated";
import { i18n } from "@/i18n/i18next";
import { TeamTrack } from "./team-track";
import { TeamWorkbench, type TeamWorkbenchTab } from "./team-workbench";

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
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: { sessions: Record<string, unknown> }) => unknown) =>
    selector({ sessions: {} }),
}));

const queuedAssignment =
  "Inspect timeout handling in the Team client. Trace request ordering while the socket reconnects and describe how a delayed response is handled without replaying the operation.\n\n  Include the literal <retry> marker & the final outcome.";

const LEAD_ID = "00000000-0000-4000-8000-000000000010";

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

it("toggles the parallel Team Workbench, inspects OMP and agy worker details, collaborates via channel, and scales setup", async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  await page.viewport(1240, 820);
  const container = document.createElement("div");
  container.style.cssText = "width: 1000px; height: 760px; display: flex;";
  document.body.appendChild(container);
  const root = createRoot(container);

  const ompWorker = makeWorker(1, "GPT Worker", "queued", {
    assignment: queuedAssignment,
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
  const onReadActivity = vi.fn(async () => activityState);
  const onReadCycle = vi.fn(async (cycle: number | null) =>
    cycle === 1 ? pastView : currentView,
  );
  const onOpenWorkerSplit = vi.fn();

  let draftApplied: TeamSetup | null = null;
  const fakeClient = {
    getLastServerInfoMessage: () => ({
      features: { ompTeamExternalWorkers: true, ompTeamCollaboration: true },
    }),
    requestAgentTeam: vi.fn(async (request: TeamRequest): Promise<TeamResult> => {
      if (request.op === "presets") return { kind: "presets", revision: 0, presets: [] };
      if (request.op === "setup") {
        draftApplied = request.setup;
        return { kind: "team", team: { ...currentView, revision: 3, setup: request.setup } };
      }
      return { kind: "team", team: currentView };
    }),
  } as unknown as DaemonClient;

  const onSelectLeadModel = vi.fn();
  function Harness() {
    const [open, setOpen] = useState(false);
    const [tab, setTab] = useState<TeamWorkbenchTab>("tasks");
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
          lead={{ modelId: "anthropic/claude-opus-4-6", workingIntent: null, startedAt: null, canOpen: false }}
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
            ready: true,
            setup: defaultTeamSetup(),
            onApply: (next) => {
              draftApplied = next;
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
          lead={{ modelId: "anthropic/claude-opus-4-6", workingIntent: null, startedAt: null, canOpen: false }}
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
          onReadActivity={onReadActivity}
          onSendMessage={onSendMessage}
          onSetNote={onSetNote}
          onDeleteNote={onDeleteNote}
        />
      </>
    );
  }

  try {
    await act(async () => root.render(<Harness />));

    // Toggle docked workbench open from bottom Team pill.
    await page.getByTestId("team-track").click();
    await expect.element(page.getByTestId("team-workbench-column")).toBeInTheDocument();

    // Verify both OMP and agy CLI workers are visible with write scope.
    await expect.element(page.getByText("GPT Worker")).toBeInTheDocument();
    await expect.element(page.getByText("Antigravity Worker")).toBeInTheDocument();
    await expect.element(page.getByText("agy CLI")).toBeInTheDocument();

    // Open inline Worker Detail View for the queued OMP worker (independent of transcript).
    await page.getByTestId(`team-worker-inspect-${ompWorker.id}`).click();
    await expect.element(page.getByTestId(`team-worker-detail-${ompWorker.id}`)).toBeInTheDocument();
    await expect.element(page.getByTestId("team-worker-detail-assignment")).toHaveTextContent(
      "Include the literal <retry> marker & the final outcome.",
    );

    // Go back and switch to past cycle 1 via History strip.
    await page.getByTestId("team-worker-detail-back").click();
    await page.getByTestId("team-workbench-history-toggle").click();
    await page.getByTestId("team-history-cycle-1").click();
    await expect.element(page.getByText("Past Worker")).toBeInTheDocument();
    await page.getByTestId("team-workbench-history-toggle").click();
    await page.getByTestId("team-history-cycle-2").click();
    await expect.element(page.getByText("GPT Worker")).toBeInTheDocument();

    // Collaborate via Channel tab: add a shared note & send an urgent message to the lead.
    await page.getByTestId("team-workbench-tab-channel").click();
    await page.getByTestId("team-note-add-button").click();
    await page.getByTestId("team-note-key-input").fill("api-rule");
    await page.getByTestId("team-note-value-input").fill("Keep backward compatibility.");
    await page.getByTestId("team-note-save-button").click();
    expect(onSetNote).toHaveBeenCalledWith({
      key: "api-rule",
      value: "Keep backward compatibility.",
    });
    await expect.element(page.getByTestId("team-note-api-rule")).toBeInTheDocument();

    await page.getByTestId("team-channel-message-input").fill("Focus on test coverage.");
    await page.getByTestId("team-channel-send-button").click();
    expect(onSendMessage).toHaveBeenCalledWith({
      to: "lead",
      text: "Focus on test coverage.",
      urgent: true,
    });
    await expect.element(page.getByTestId("team-message-1")).toHaveTextContent(
      "Focus on test coverage.",
    );

    // Switch to Setup tab: test renaming Lead, choosing agy CLI as Lead, steppers, and 2-level worker dropdowns.
    await page.getByTestId("team-workbench-tab-setup").click();
    await expect.element(page.getByTestId("team-setup-lead-model")).toHaveTextContent("Claude Opus 4.6");
    await page.getByTestId("team-setup-lead-name").fill("Architect");
    await page.getByTestId("team-setup-lead-model").click();
    await page.getByTestId("team-setup-lead-model-sub-antigravity").click();
    await page.getByTestId("team-model-agy-choice-high").click();
    expect(onSelectLeadModel).toHaveBeenCalledWith({
      provider: "antigravity",
      modelId: null,
      thinkingOptionId: "high",
    });
    await expect.element(page.getByTestId("team-setup-lead-model")).toHaveTextContent("agy CLI");

    // Rename Reviewer and pick Antigravity CLI (agy) -> CLI · High from the Reviewer 2-level dropdown.
    await expect.element(page.getByTestId("team-setup-reviewer-model")).toHaveTextContent("Follow team config");
    await page.getByTestId("team-setup-reviewer-name").fill("Security Auditor");
    await page.getByTestId("team-setup-reviewer-model").click();
    await page.getByTestId("team-setup-reviewer-model-sub-antigravity").click();
    await page.getByTestId("team-model-agy-choice-high").click();
    await expect.element(page.getByTestId("team-setup-reviewer-model")).toHaveTextContent("agy CLI");
    await page.getByTestId("team-setup-review-gate").click();
    await page.getByTestId("team-setup-rules-toggle").click();
    await expect.element(page.getByTestId("team-setup-routing-policy-desc")).toHaveTextContent(
      "assigned model",
    );
    await page.getByTestId("team-setup-worker-count-inc").click();
    await expect.element(page.getByTestId("team-setup-worker-count-value")).toHaveTextContent("2");
    await page.getByTestId("team-setup-max-parallel-inc").click();
    await expect.element(page.getByTestId("team-setup-max-parallel-value")).toHaveTextContent("4");

    // Pick OpenAI -> GPT-5.4 from Worker 1's 2-level dropdown.
    await page.getByTestId("team-setup-worker-model-0").click();
    await page.getByTestId("team-setup-worker-model-0-sub-OpenAI").click();
    await page.getByTestId("team-model-option-openai-codex/gpt-5.4").click();

    // Pick Antigravity CLI (agy) -> CLI · High from Worker 2's 2-level dropdown.
    await page.getByTestId("team-setup-worker-model-1").click();
    await page.getByTestId("team-setup-worker-model-1-sub-antigravity").click();
    await page.getByTestId("team-model-agy-choice-high").click();

    await page.getByTestId("team-setup-apply").click();
    expect(draftApplied).toMatchObject({
      leadName: "Architect",
      reviewerName: "Security Auditor",
      reviewerProvider: "antigravity",
      reviewerModelId: null,
      reviewerThinkingOptionId: "high",
      reviewGate: true,
      maxParallel: 4,
      workers: [
        expect.objectContaining({ modelId: "openai-codex/gpt-5.4" }),
        expect.objectContaining({
          provider: "antigravity",
          modelId: null,
          thinkingOptionId: "high",
        }),
      ],
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
