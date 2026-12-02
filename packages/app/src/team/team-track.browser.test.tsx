import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { page, userEvent } from "vitest/browser";
import { expect, it, vi } from "vitest";
import type { TeamView, TeamWorkerView } from "@omp-desktop/protocol/agent-team";
import type * as Lucide from "lucide-react-native";
import type * as Reanimated from "react-native-reanimated";
import { i18n } from "@/i18n/i18next";
import { TeamTrack } from "./team-track";

vi.mock("lucide-react-native", async (importOriginal) => {
  const icons = await importOriginal<typeof Lucide>();
  return { ...icons, Users: icons.Circle };
});

// Keep the real menu and press behavior; the test does not need Reanimated's layout effects.
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof Reanimated>();
  // The hoisted mock factory runs before static imports initialize react-native.
  const { View } = await import("react-native");
  return { ...actual, default: { ...actual.default, View } };
});

const queuedAssignment =
  "Inspect timeout handling in the Team client. Trace request ordering while the socket reconnects and describe how a delayed response is handled without replaying the operation.\n\n  Include the literal <retry> marker & the final outcome.";

function worker(
  suffix: number,
  name: string,
  phase: TeamWorkerView["phase"],
  fields: Partial<TeamWorkerView> = {},
): TeamWorkerView {
  return {
    id: `00000000-0000-4000-8000-00000000000${suffix}`,
    name,
    phase,
    modelId: "anthropic/claude-sonnet",
    modelSelection: "inherit",
    waitingReason: null,
    summary: null,
    error: null,
    approvalStage: null,
    ...fields,
  };
}

it("reveals Team assignments independently of transcripts in the current and past rounds", async () => {
  vi.stubGlobal("React", React);
  const container = document.createElement("div");
  container.style.cssText = "position: absolute; bottom: 96px; left: 20px;";
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await i18n.changeLanguage("en");
    // Narrow browser popover: native sheet rendering is stubbed by the browser project.
    await page.viewport(360, 760);
    const queued = worker(2, "Audit Team timeouts", "queued", { assignment: queuedAssignment });
    const running = worker(3, "Fix socket cleanup", "running"); // Legacy host: no assignment.
    const child = worker(4, "Verify nested cleanup", "completed", {
      parentWorkerId: running.id,
      assignment: "Verify cleanup of a disconnected Worker.",
    });
    const failed = worker(5, "Migrate old snapshots", "failed", {
      assignment: "Preserve metadata from the earlier round.",
      error: "Unsupported format",
    });
    const view: TeamView = {
      leadId: "00000000-0000-4000-8000-000000000001",
      revision: 11,
      setup: {
        workers: [{ id: queued.id, name: "Worker", modelId: null }],
        maxParallel: 3,
        modelRouting: "manual",
      },
      availableCycles: [2, 1],
      cycle: {
        number: 2,
        objective: "Current objective, not the assignment",
        phase: "running",
        error: null,
        summary: null,
        workers: [queued, running, child],
      },
    };
    const past: TeamView = {
      ...view,
      cycle: {
        number: 1,
        objective: "Earlier objective",
        phase: "completed",
        error: null,
        summary: null,
        workers: [failed],
      },
    };
    const lead = { modelId: null, workingIntent: null, startedAt: null, canOpen: false };
    const onOpenWorker = vi.fn();
    const props: Omit<React.ComponentProps<typeof TeamTrack>, "view"> = {
      selected: true,
      compact: true,
      connection: "ready",
      error: null,
      lead,
      liveWorkers: new Map([
        [running.id, { ...lead, canOpen: true, workingIntent: "Closing the stale socket" }],
      ]),
      onOpenWorker,
      onControl: async () => {},
      onCancelWorker: async () => {},
      onReadCycle: async (cycle) => (cycle === null ? view : past),
      onReadActivity: async (cycle) => ({
        cycle,
        messages: [],
        notes: [],
        nextCursor: null,
        hasMore: false,
      }),
      onRetry: () => {},
    };
    const render = (snapshot: TeamView) =>
      act(() => root.render(<TeamTrack {...props} view={snapshot} />));
    render(view);
    const pill = page.getByTestId("team-track");
    await pill.click();
    const tasks = page.getByTestId("team-track-tasks");
    await expect.element(tasks.getByRole("heading", { name: "Task list" })).toBeVisible();
    await expect.element(tasks.getByText("Audit Team timeouts")).toBeVisible();
    const preview = tasks.getByTestId(`team-track-task-preview-${queued.id}`);
    await expect.element(preview).toHaveTextContent("Inspect timeout handling in the Team client.");
    await expect
      .poll(() => {
        const panel = page.getByTestId("team-track-panel").element().getBoundingClientRect();
        const bounds = preview.element().getBoundingClientRect();
        return bounds.top >= panel.top && bounds.bottom <= panel.bottom;
      })
      .toBe(true);
    const disclosure = tasks.getByRole("button", {
      name: "Show full assignment · Audit Team timeouts",
    });
    const details = tasks.getByTestId(`team-track-task-full-${queued.id}`);
    await expect.element(details).not.toBeInTheDocument();
    (disclosure.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    expect(details.element().textContent).toBe(queuedAssignment);
    await expect
      .element(
        tasks.getByRole("button", {
          name: "Hide full assignment · Audit Team timeouts",
        }),
      )
      .toHaveAttribute("aria-expanded", "true");
    await expect
      .element(tasks.getByTestId(`team-track-status-${queued.id}`))
      .toHaveTextContent("Queued");
    expect(onOpenWorker).not.toHaveBeenCalled();

    await expect
      .element(tasks.getByTestId(`team-track-children-${running.id}`))
      .toHaveTextContent("Verify nested cleanup");
    await expect
      .element(tasks.getByTestId(`team-track-task-preview-${running.id}`))
      .not.toBeInTheDocument();
    await page.getByTestId("team-track-history").click();
    await page.getByTestId("team-track-cycle-1").click();
    await expect.element(tasks.getByText("Migrate old snapshots")).toBeVisible();
    await expect
      .element(tasks.getByTestId(`team-track-status-${failed.id}`))
      .toHaveTextContent("Failed");
    await expect
      .element(tasks.getByText("Preserve metadata from the earlier round."))
      .toBeVisible();
    await expect.element(tasks.getByText("Audit Team timeouts")).not.toBeInTheDocument();

    await page.getByTestId("team-track-current").click();
    await tasks.getByRole("button", { name: /^Fix socket cleanup/ }).click();
    expect(onOpenWorker).toHaveBeenCalledWith(running.id);
    await expect.element(pill).toHaveAttribute("aria-expanded", "false");

    render({ ...view, cycle: null });
    await pill.click();
    await expect.element(tasks).toHaveTextContent("No tasks assigned yet.");
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
