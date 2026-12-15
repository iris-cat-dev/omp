import type { AgentBtwEvent, AgentBtwRecord } from "@omp-desktop/protocol/agent-btw";
import { describe, expect, it } from "vitest";
import { applyBtwEvent, latestBtwTurn, parseBtwQuestion } from "./agent-btw-state";

const start: AgentBtwRecord = {
  id: "topic",
  leafId: null,
  question: "Why?",
  answer: "",
  status: "running",
  createdAt: 1,
  updatedAt: 1,
};

function delta(offset: number, text: string, turnIndex = 0): AgentBtwEvent & { type: "delta" } {
  return { type: "delta", recordId: start.id, turnIndex, offset, delta: text };
}

function snapshot(record: AgentBtwRecord): AgentBtwEvent & { type: "record" } {
  return { type: "record", record };
}

describe("/btw composer command", () => {
  it("recognizes only the leading command and preserves question content", () => {
    expect(parseBtwQuestion("  /btw  ")).toBe("");
    expect(parseBtwQuestion(" /btw\nWhy?\nExplain it.")).toBe("Why?\nExplain it.");
    expect(parseBtwQuestion("/btw-helper")).toBeNull();
    expect(parseBtwQuestion("please explain /btw")).toBeNull();
  });
});

describe("side-question history replay", () => {
  it("keeps a partial history snapshot and appends only the new part of overlapping deltas", () => {
    const partial = { ...start, answer: "A 🐈 and " };
    const events = [snapshot(start), delta(0, "A 🐈"), delta(4, " and a dog"), delta(9, "a dog")];
    const records = events.reduce(applyBtwEvent, [partial]);
    expect(records[0]?.answer).toBe("A 🐈 and a dog");
  });

  it("does not regress a terminal turn or apply an earlier turn's deltas to its follow-up", () => {
    const complete: AgentBtwRecord = { ...start, status: "complete", answer: "Done", updatedAt: 2 };
    const followUp: AgentBtwRecord = {
      ...complete,
      followUps: [{ ...start, question: "How?", createdAt: 3, updatedAt: 3 }],
    };
    const records = [
      snapshot(start),
      delta(0, "Ignore me"),
      snapshot(followUp),
      snapshot(complete),
      delta(0, "Still ignore me"),
      delta(0, "Like this", 1),
    ].reduce(applyBtwEvent, [complete]);
    expect(records[0]?.answer).toBe("Done");
    expect(records[0]?.status).toBe("complete");
    expect(latestBtwTurn(records[0]!).answer).toBe("Like this");
  });

  it("keeps the newest-created topic first when older topics get follow-ups", () => {
    const newest = { ...start, id: "newer", createdAt: 5, updatedAt: 5 };
    const followUp = { ...start, answer: "Done", followUps: [{ ...start, updatedAt: 6 }] };
    expect([snapshot(start), snapshot(followUp)].reduce(applyBtwEvent, [newest])).toEqual([
      newest,
      followUp,
    ]);
  });
});
