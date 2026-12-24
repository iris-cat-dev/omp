import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultTeamSetup, teamWorkerSpeedOptions } from "@omp-desktop/protocol/agent-team";
import { pino } from "pino";
import { expect, test } from "vitest";
import { teamDispatchSchema, teamWorkerDispatchSchema } from "./scheduler.js";
import { TeamService } from "./service.js";
import { TeamStore } from "./store.js";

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

test("a rejected speed-only preset change retains its saved revision and tier", async () => {
  const home = await mkdtemp(join(tmpdir(), "team-speed-"));
  const store = new TeamStore(home);
  const model = {
    id: "fixture/ultra",
    provider: "omp" as const,
    label: "Ultra",
    metadata: ultraOnly,
  };
  const service = new TeamService(store, async () => [model], pino({ level: "silent" }));
  try {
    const setup = defaultTeamSetup();
    setup.workers[0]!.modelId = model.id;
    setup.workers[0]!.speed = "ultrafast";
    const validate = service.validateSetup.bind(service);
    const saved = await store.savePreset({ name: "Review", setup, expectedRevision: 0 }, validate);
    setup.workers[0]!.speed = "fast";
    await expect(
      store.savePreset(
        {
          id: saved.presets[0]!.id,
          name: "Review",
          setup,
          expectedRevision: saved.revision,
        },
        validate,
      ),
    ).rejects.toThrow(/fixture\/ultra.*fast/);
    expect(await new TeamStore(home).presets()).toEqual(saved);
    expect(saved.presets[0]!.setup.workers[0]!.speed).toBe("ultrafast");
  } finally {
    service.shutdown();
    await rm(home, { recursive: true, force: true });
  }
});
