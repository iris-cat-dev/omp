import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultTeamSetup } from "@omp-desktop/protocol/agent-team";
import { expect, test } from "vitest";
import { TeamStore } from "./store.js";

test("loads older Team conversations and presets without retaining their concurrency limit", async () => {
  const home = await mkdtemp(join(tmpdir(), "team-legacy-setup-"));
  try {
    const leadId = "00000000-0000-4000-8000-000000000010";
    const root = join(home, "agent-teams");
    const leadDir = join(root, leadId);
    const setup = { ...defaultTeamSetup(), leadName: "Architect", reviewGate: true };
    const state = { version: 1, leadId, revision: 3, cycle: null };
    const preset = { id: "00000000-0000-4000-8000-000000000011", name: "Review" };
    await mkdir(leadDir, { recursive: true });
    await Promise.all([
      writeFile(
        join(leadDir, "state.json"),
        JSON.stringify({ ...state, setup: { ...setup, maxParallel: 3 } }),
      ),
      writeFile(
        join(root, "presets.json"),
        JSON.stringify({
          version: 1,
          revision: 1,
          presets: [{ ...preset, setup: { ...setup, maxParallel: 8 } }],
        }),
      ),
    ]);

    const store = new TeamStore(home);
    expect(await store.read(leadId)).toEqual({ ...state, setup });
    expect(await store.presets()).toEqual({
      kind: "presets",
      revision: 1,
      presets: [{ ...preset, setup }],
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
