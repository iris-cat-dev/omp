import React, { act } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type { AgentGoalSnapshot } from "@omp-desktop/protocol/messages";
import type * as ModalSheet from "@/components/adaptive-modal-sheet";
import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import type { StreamItem } from "@/types/stream";
import { LiveGoalBar } from "./live-goal-bar";

vi.mock("expo-clipboard", () => ({}));
// The real session store imports native timeline-image hashing even for text-only events.
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: async (_algorithm: string, text: string) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
  },
}));
vi.mock("@/components/adaptive-modal-sheet", async (importOriginal) => ({
  ...(await importOriginal<typeof ModalSheet>()),
  AdaptiveModalSheet: ({ children, footer }: ModalSheet.AdaptiveModalSheetProps) => (
    <section>
      {children}
      {footer}
    </section>
  ),
}));

const agentId = "test-agent";
const serverId = "test-server";
const original = "Fix the test suite";
const client = {
  getAgentConfiguration: vi.fn<DaemonClient["getAgentConfiguration"]>(),
  setAgentGoalObjective: vi.fn<DaemonClient["setAgentGoalObjective"]>(),
  controlAgentGoal: vi.fn<DaemonClient["controlAgentGoal"]>(),
};
const props = { serverId, agentId, client };

function publish(status: AgentGoalSnapshot["status"]) {
  const item: StreamItem = {
    kind: "tool_call",
    id: "goal-update",
    timestamp: new Date(),
    payload: {
      source: "agent",
      data: {
        provider: "omp",
        callId: "omp-goal:g1",
        name: "omp_goal_updated",
        status: "completed",
        error: null,
        detail: { type: "plain_text", label: "Goal", text: original },
        metadata: {
          source: "omp_goal_updated",
          goalId: "g1",
          goalObjective: original,
          goalStatus: status,
          goalMaxIterations: 1,
          goalIterations: 1,
          goalStopReason: status === "budget-limited" ? "iterations" : null,
        },
      },
    },
  };
  act(() => useSessionStore.getState().setAgentStreamTail(serverId, new Map([[agentId, [item]]])));
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  if (!i18n.isInitialized) await i18n.init();
  await i18n.changeLanguage("en");
  useSessionStore.getState().initializeSession(serverId, null);
  client.getAgentConfiguration.mockResolvedValue({
    provider: "omp",
    cwd: "/workspace",
    featureValues: {
      workflow_mode: "goal",
      goal_objective: original,
      goal_limits: { maxIterations: 1 },
    },
  });
});

afterEach(() => {
  cleanup();
  useSessionStore.setState({ sessions: {} });
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("restores an unstarted goal, saves a replacement without running and starts only on request", async () => {
  const view = render(<LiveGoalBar {...props} selected={false} />);
  expect(client.getAgentConfiguration).not.toHaveBeenCalled();
  await act(async () => view.rerender(<LiveGoalBar {...props} selected />));
  const toggle = page.getByTestId("agent-goal-toggle");
  await expect.element(toggle).toHaveTextContent("Start");
  await expect.element(page.getByTestId("agent-goal-edit")).toHaveTextContent(original);
  publish("budget-limited");
  await expect.element(toggle).not.toBeInTheDocument();
  await expect
    .element(page.getByTestId("agent-goal-progress"))
    .toHaveTextContent("Iteration limit reached");
  await act(async () => page.getByTestId("agent-goal-edit").click());
  const objective = page.getByTestId("agent-goal-objective-input");
  const iterations = page.getByTestId("agent-goal-maxIterations");
  await expect.element(objective).toHaveValue(original);
  await expect.element(iterations).toHaveValue("1");
  await act(async () => {
    await objective.fill("Improve coverage");
    await iterations.fill("");
  });
  await act(async () => page.getByTestId("agent-goal-save").click());
  expect(client.setAgentGoalObjective).toHaveBeenCalledWith(agentId, "Improve coverage", {});
  expect(client.controlAgentGoal).not.toHaveBeenCalled();
  await expect.element(toggle).toHaveTextContent("Start");
  const goal = { id: "g2", objective: "Improve coverage" };
  client.controlAgentGoal.mockResolvedValueOnce({ ...goal, status: "active" });
  await act(async () => toggle.click());
  await expect.element(toggle).toHaveTextContent("Pause");
  client.controlAgentGoal.mockResolvedValueOnce({ ...goal, status: "paused" });
  await act(async () => toggle.click());
  await expect.element(toggle).toHaveTextContent("Resume");
  client.controlAgentGoal.mockResolvedValueOnce(null);
  await act(async () => page.getByTestId("agent-goal-delete").click());
  await expect.element(toggle).not.toBeInTheDocument();
});

it("only presents a read-only summary for a completed goal in Standard", async () => {
  publish("complete");
  render(<LiveGoalBar {...props} selected={false} />);
  await expect.element(page.getByTestId("agent-goal-progress")).toHaveTextContent("Goal verified");
  await expect.element(page.getByTestId("agent-goal-toggle")).not.toBeInTheDocument();
  await act(async () => page.getByTestId("agent-goal-dismiss").click());
  await expect.element(page.getByTestId("agent-goal-bar")).not.toBeInTheDocument();
  expect(client.getAgentConfiguration).not.toHaveBeenCalled();
  expect(client.controlAgentGoal).not.toHaveBeenCalled();
});
