import { teamWorkerSpeedOptions } from "@omp-desktop/protocol/agent-team";
import { expect, test } from "vitest";
import { teamDispatchSchema, teamWorkerDispatchSchema } from "./scheduler.js";

const ultraOnly = {
  draftFeatures: [
    { id: "workflow", type: "toggle" },
    { id: "fast_mode", type: "select", options: [{ id: "off" }, { id: "ultrafast" }] },
  ],
};

test("only offers tiers advertised for the resolved OMP model", () => {
  expect(teamWorkerSpeedOptions("omp", ultraOnly)).toEqual(["standard", "ultrafast"]);
  expect(teamWorkerSpeedOptions("antigravity", ultraOnly)).toEqual([]);
  expect(teamWorkerSpeedOptions("omp", undefined)).toEqual([]);
  expect(
    teamWorkerSpeedOptions("omp", { draftFeatures: [{ id: "fast_mode", type: "toggle" }] }),
  ).toEqual(["standard", "fast"]);
  expect(
    teamWorkerSpeedOptions("omp", { draftFeatures: [{ id: "fast_mode", type: "select" }] }),
  ).toEqual([]);
});

test("only the lead can override a speed and null does not change retry identity", () => {
  const assignment = {
    key: "a",
    name: "A",
    assignment: "read",
    dependsOn: [],
    files: [],
    readOnly: true,
  };
  const withSpeed = (speed: unknown) => ({ assignments: [{ ...assignment, speed }] });
  expect(JSON.stringify(teamDispatchSchema.parse(withSpeed(null)))).toBe(
    JSON.stringify(teamDispatchSchema.parse({ assignments: [assignment] })),
  );
  expect(teamDispatchSchema.safeParse(withSpeed("on")).success).toBe(false);
  expect(teamDispatchSchema.safeParse(withSpeed(true)).success).toBe(false);
  expect(teamWorkerDispatchSchema.safeParse(withSpeed("fast")).success).toBe(false);
});
