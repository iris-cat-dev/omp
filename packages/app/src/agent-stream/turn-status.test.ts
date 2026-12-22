import { describe, expect, it } from "vitest";
import type { TurnPresentation } from "@/timeline/turn-liveness";
import type { AgentToolCallItem, StreamItem } from "@/types/stream";
import { resolveTurnStatus } from "./turn-status";

const active: TurnPresentation = {
  isActive: true,
  isCancelling: false,
  turnId: "current",
  startedAt: new Date(0),
  workingIntent: "Waiting for npm run build:mac:app",
};
const idle: TurnPresentation = { ...active, isActive: false, turnId: null, startedAt: null };
const assistant: StreamItem = {
  kind: "assistant_message",
  id: "answer",
  timestamp: new Date(1),
  turnId: "current",
  text: "Waiting for npm run build:mac:app",
};

function wait(output: unknown, status: "running" | "completed" = "running"): AgentToolCallItem {
  return {
    kind: "tool_call",
    id: "agent_tool_wait_current",
    turnId: "current",
    timestamp: new Date(2),
    payload: {
      source: "agent",
      data: {
        provider: "omp",
        callId: "wait-1",
        name: "wait",
        status,
        error: null,
        detail: { type: "unknown", input: {}, output },
      },
    },
  };
}

function progress(label: string, status = "running", type = "bash") {
  return {
    content: [{ type: "text", text: "" }],
    details: { op: "wait", jobs: [{ id: "bg_1", label, status, type }] },
  };
}

describe("turn footer status", () => {
  it("only identifies a build from the current wait's live job snapshot", () => {
    expect(resolveTurnStatus(active, [assistant], false)).toBe("executing");
    for (const label of ["npm run build:mac:app", "npm run build:mac:app && ditto -c -k app zip"]) {
      const output = progress(label);
      const item = wait(output);
      expect(resolveTurnStatus(active, [assistant, item], false)).toBe("waitingBuild");
      expect(resolveTurnStatus(active, [wait(output, "completed")], false)).toBe("executing");
      expect(resolveTurnStatus(active, [{ ...item, turnId: "old" }], false)).toBe("executing");
      expect(resolveTurnStatus(active, [item, assistant], false)).toBe("executing");
      expect(resolveTurnStatus({ ...active, isCancelling: true }, [item], false)).toBe("cancelling");
    }
  });

  it("keeps reply waits, non-build jobs and incomplete progress generic", () => {
    for (const output of [
      null,
      { details: { jobs: [null] } },
      progress("npm run test"),
      progress("echo npm run build"),
      progress("npm run build", "completed"),
      progress("npm run build", "running", "task"),
    ]) {
      expect(resolveTurnStatus(active, [wait(output)], false)).toBe("waitingTask");
    }
  });

  it("does not infer completion or a stop from an idle snapshot or an older response", () => {
    expect(resolveTurnStatus(idle, [assistant], false)).toBeNull();
    expect(resolveTurnStatus(idle, [], true)).toBe("failed");
    const completed = {
      ...idle,
      terminal: { turnId: "current", outcome: "completed" as const },
    };
    expect(resolveTurnStatus(completed, [assistant], false)).toBe("completed");
    expect(resolveTurnStatus(completed, [{ ...assistant, turnId: "next" }], false)).toBeNull();
    expect(
      resolveTurnStatus(completed, [
        { kind: "user_message", text: "next", clientMessageId: "id", id: "id", timestamp: new Date() },
      ], false),
    ).toBeNull();
  });
});
