import { randomUUID } from "node:crypto";
import { Ajv } from "ajv";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  defaultTeamSetup,
  TEAM_CYCLE_MESSAGE_LIMIT,
  TEAM_MAILBOX_PAGE_SIZE,
  TEAM_NOTE_LIMIT,
  TEAM_SHARED_MESSAGE_LIMIT,
  TEAM_USER_MESSAGE_RESERVE,
  type TeamActivity,
  type TeamRequest,
  type TeamSetup,
  type TeamView,
  type TeamWorkerProvider,
} from "@omp-desktop/protocol/agent-team";
import type { SessionOutboundMessage } from "../../messages.js";
import { TeamSession } from "../../session/team/team-session.js";
import { OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER_ID } from "../providers/omp/agent.js";
import type { OmpModel, OmpRuntimeEvent } from "../providers/omp/rpc-types.js";
import type { TeamAssignment } from "./scheduler.js";
import { TeamStore } from "./store.js";
import {
  createTeamFixture,
  getTeam,
  hostCall,
  hostReject,
  hostResult,
  modelId,
  rejectedPermission,
  requestNativeApproval,
  socketEvent,
  waitForTeam,
  type NativeTurn,
  type TeamFixture,
} from "./team.integration.fixture.js";

const routineSecond = { provider: "fixture", id: "small-z", int: 30 } satisfies OmpModel;
const routineFirst = { provider: "fixture", id: "small-a", int: 30 } satisfies OmpModel;
const standard = { provider: "fixture", id: "medium", int: 55 } satisfies OmpModel;
const complex = { provider: "fixture", id: "large", int: 80 } satisfies OmpModel;
const unscored = { provider: "fixture", id: "unscored" } satisfies OmpModel;
const unavailable = {
  provider: OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER_ID,
  id: "catalog-bootstrap",
  int: 99,
} satisfies OmpModel;
const models: OmpModel[] = [standard, routineSecond, complex, routineFirst, unscored, unavailable];
const tieredCodex = {
  provider: "openai-codex",
  id: "tiered",
  api: "openai-codex-responses",
  serviceTiers: ["priority", "ultrafast"],
} satisfies OmpModel;
const fastOnlyCodex = {
  ...tieredCodex,
  id: "fast-only",
  serviceTiers: ["priority"],
  int: 30,
} satisfies OmpModel;
const manualProfile = { id: randomUUID(), name: "Verifier", modelId: modelId(unscored) };
const manualSetup: TeamSetup = {
  workers: [{ id: manualProfile.id, name: "Worker", modelId: modelId(standard) }],
  modelRouting: "manual",
};

function assignment(key: string, overrides: Partial<TeamAssignment> = {}): TeamAssignment {
  return {
    key,
    name: key,
    assignment: `Work on sample task ${key}.`,
    profileId: manualProfile.id,
    dependsOn: [],
    files: [`${key}.txt`],
    readOnly: false,
    ...overrides,
  } as TeamAssignment;
}

interface Dispatched {
  workerId: string;
  provider: TeamWorkerProvider;
  modelId: string | null;
}

async function dispatch(turn: NativeTurn, ...assignments: TeamAssignment[]): Promise<Dispatched[]> {
  return (await hostResult<{ assignments: Dispatched[] }>(turn, "team_dispatch", { assignments }))
    .assignments;
}

function worker(view: TeamView, id: string) {
  const row = view.cycle?.workers.find((candidate) => candidate.id === id);
  if (!row) throw new Error(`Worker ${id} is missing from Team ${view.leadId}`);
  return row;
}

function allWorkersRunning({ cycle }: TeamView): boolean {
  return !!cycle?.workers.length && cycle.workers.every(({ phase }) => phase === "running");
}

async function createAntigravityLead(fixture: TeamFixture, initialPrompt?: string) {
  const lead = await fixture.client.createAgent({
    provider: "antigravity",
    cwd: fixture.cwd,
    initialPrompt,
    featureValues: { workflow_mode: "team", team_setup: manualSetup },
  });
  await getTeam(fixture.client, { op: "watch", leadId: lead.id });
  return lead.id;
}

async function startAntigravityTeam(fixture: TeamFixture) {
  const leadId = await createAntigravityLead(fixture, "Start Team cycle as Antigravity lead.");
  const firstLeadTurn = await fixture.antigravity.turn(leadId);
  const team = fixture.agentManager.getTeamService()!;
  const [assigned] = await team.dispatch(leadId, [
    assignment("impl-worker", { profileId: manualSetup.workers[0]!.id, files: ["src/app.ts"] }),
  ]);
  const workerId = assigned!.workerId;
  const workerTurn = await fixture.runtime.turn(workerId);
  await waitForTeam(fixture.client, leadId, allWorkersRunning);
  return { leadId, firstLeadTurn, workerId, workerTurn };
}

async function startSummaryWorker(fixture: TeamFixture, key: string) {
  const leadId = await fixture.createLead(manualSetup);
  const lead = await fixture.runtime.turn(leadId);
  const [assigned] = await dispatch(lead, assignment(key));
  const member = await fixture.runtime.turn(assigned!.workerId);
  // Native prompt publication precedes streamWorker's accepted-turn subscription.
  await waitForTeam(
    fixture.client,
    leadId,
    (view) => worker(view, member.agentId).phase === "running",
  );
  await fixture.client.setAgentTimelineSubscription([member.agentId]);
  return { leadId, member };
}

async function streamWorkerText(fixture: TeamFixture, turn: NativeTurn, text: string) {
  const received = socketEvent(
    fixture.client,
    "agent_stream",
    ({ payload }) =>
      payload.agentId === turn.agentId &&
      payload.event.type === "timeline" &&
      payload.event.item.type === "assistant_message" &&
      payload.event.item.text === text,
  );
  // Write the native journal first and wait for the actual assistant timeline event,
  // not just synchronous native RPC ordering, before publishing trailing telemetry.
  const message = await turn.stream(text);
  await received;
  return message;
}

async function startWorkerTool(
  fixture: TeamFixture,
  turn: NativeTurn,
  toolCallId: string,
  command: string,
) {
  const started = socketEvent(
    fixture.client,
    "agent_stream",
    ({ payload }) =>
      payload.agentId === turn.agentId &&
      payload.event.type === "timeline" &&
      payload.event.item.type === "tool_call" &&
      payload.event.item.callId === toolCallId &&
      payload.event.item.status === "running",
  );
  turn.session.emit({
    type: "tool_execution_start",
    toolCallId,
    toolName: "bash",
    args: { command },
  });
  await started;
}

async function settledSummaryWorker(fixture: TeamFixture, leadId: string, workerId: string) {
  const view = await waitForTeam(fixture.client, leadId, (candidate) => {
    const phase = worker(candidate, workerId).phase;
    return phase === "completed" || phase === "failed";
  });
  return worker(view, workerId);
}

describe("OMP Team over the Desktop daemon", () => {
  beforeEach(() => {
    // Startup constructs the default registry before installing our injected clients.
    vi.stubEnv("OMP_DESKTOP_SDK_ROOT", process.env.OMP_DESKTOP_TEST_SDK_ROOT);
  });
  afterEach(() => vi.unstubAllEnvs());

  test("keeps Team Automatic available when the SDK cannot bind Codex accounts", async () => {
    const codex = { provider: "openai-codex", id: "team-model" } satisfies OmpModel;
    const fixture = await createTeamFixture([codex]);
    const { client, runtime } = fixture;
    try {
      const features = client.getLastServerInfoMessage()?.features;
      expect(features?.ompTeamWorkflow).toBe(true);
      expect(features).not.toHaveProperty("ompTeamAccountSelection");
      const setup = { ...manualSetup, workers: [{ ...manualProfile, modelId: modelId(codex) }] };
      await expect(fixture.createLead({ ...setup, leadAccountId: "11" })).rejects.toThrow(
        "Team Codex account selection requires an updated Desktop OMP SDK",
      );
      const leadId = await fixture.createLead(setup);
      expect((await runtime.turn(leadId)).desktopTeamAccountId).toBeNull();
    } finally {
      await fixture.close();
    }
  });

  test("does not offer or save speeds on a host with only Antigravity Team support", async () => {
    const fixture = await createTeamFixture([fastOnlyCodex], { teamAvailableAtStartup: false });
    const { client } = fixture;
    try {
      const features = client.getLastServerInfoMessage()?.features;
      expect(features?.ompTeamWorkflow).toBe(true);
      expect(features?.ompTeamWorkerSpeed).not.toBe(true);
      await expect(
        client.requestAgentTeam({
          op: "savePreset",
          name: "Unavailable",
          expectedRevision: 0,
          setup: {
            ...manualSetup,
            workers: [{ ...manualProfile, modelId: modelId(fastOnlyCodex), speed: "fast" }],
          },
        }),
      ).rejects.toThrow(/Team Worker support/);
    } finally {
      await fixture.close();
    }
  });

  test("legacy clients can read and rename a preset without erasing its speed", async () => {
    const fixture = await createTeamFixture([fastOnlyCodex]);
    const { client } = fixture;
    try {
      const profile = { ...manualProfile, modelId: modelId(fastOnlyCodex) };
      const setup: TeamSetup = { ...manualSetup, workers: [{ ...profile, speed: "fast" }] };
      const saved = await client.requestAgentTeam({
        op: "savePreset",
        name: "Fast",
        setup,
        expectedRevision: 0,
      });
      if (saved.kind !== "presets") throw new Error("Expected presets");
      const id = saved.presets[0]!.id;
      await expect(
        client.requestAgentTeam({
          op: "savePreset",
          id,
          name: "Fast",
          expectedRevision: saved.revision,
          setup: { ...setup, workers: [{ ...profile, speed: "ultrafast" }] },
        }),
      ).rejects.toThrow(/fast-only.*ultrafast/);
      expect(await client.requestAgentTeam({ op: "presets" })).toEqual(saved);

      const emit = vi.fn();
      const legacy = new TeamSession({
        getService: () => fixture.agentManager.getTeamService(),
        supportsWorkflow: () => true,
        resolveLead: async () => {
          throw new Error("Presets do not require a lead");
        },
        emit,
        serviceOrigin: false,
        authorizeServiceCapability: undefined,
      });
      const request = { type: "agent.team.request", requestId: "legacy" } as const;
      await legacy.handle({ ...request, input: { op: "presets" } });
      const projected = emit.mock.calls[0]![0].payload.result.presets[0].setup;
      expect(projected.workers).toEqual([profile]);
      await legacy.handle({
        ...request,
        input: {
          op: "savePreset",
          id,
          name: "Renamed",
          setup: projected,
          expectedRevision: saved.revision,
        },
      });
      expect(await client.requestAgentTeam({ op: "presets" })).toMatchObject({
        presets: [{ id, name: "Renamed", setup }],
      });
    } finally {
      await fixture.close();
    }
  });

  test.each([undefined, "default"])(
    "resolves the OMP lead model before validating inherited speed (model: %s)",
    async (model) => {
      const fixture = await createTeamFixture([fastOnlyCodex]);
      const { client, runtime, cwd } = fixture;
      try {
        const setup: TeamSetup = {
          ...manualSetup,
          workers: [{ ...manualProfile, modelId: null, speed: "fast" }],
        };
        const lead = await client.createAgent({
          provider: "omp",
          cwd,
          ...(model !== undefined && { model }),
          initialPrompt: "Coordinate the sample notes.",
          featureValues: { workflow_mode: "team", team_setup: setup },
        });
        await getTeam(client, { op: "watch", leadId: lead.id });
        const [inherited] = await dispatch(await runtime.turn(lead.id), assignment("inherited"));
        const running = await waitForTeam(client, lead.id, allWorkersRunning);
        expect(worker(running, inherited!.workerId)).toMatchObject({
          modelId: modelId(fastOnlyCodex),
          modelSelection: "inherit",
          effectiveSpeed: "fast",
        });
      } finally {
        await fixture.close();
      }
    },
  );

  test("isolates Fast, Ultrafast, Standard and unset speeds in one dispatch", async () => {
    const fixture = await createTeamFixture([tieredCodex], { ultrafastAvailable: true });
    const { client, runtime } = fixture;
    try {
      expect(client.getLastServerInfoMessage()?.features?.ompTeamWorkerSpeed).toBe(true);
      const profile = { ...manualProfile, modelId: modelId(tieredCodex), speed: "fast" } as const;
      const native = { id: randomUUID(), name: "Native", modelId: modelId(tieredCodex) };
      const leadId = await fixture.createLead({ ...manualSetup, workers: [profile, native] });
      const lead = await runtime.turn(leadId);
      // A boolean Fast preference would preserve this tier instead of switching to priority.
      runtime.setInitialFastModeTier("ultrafast");
      const override = assignment("accelerated", { speed: "ultrafast" });
      const batch = await dispatch(
        lead,
        assignment("profile-default"),
        override,
        assignment("opt-out", { speed: "standard" }),
        assignment("native", { profileId: native.id }),
      );
      const running = await waitForTeam(client, leadId, allWorkersRunning);
      expect(lead.session.state.fastModeActive).toBe(false);
      const turns = await Promise.all(batch.map(({ workerId }) => runtime.turn(workerId)));
      expect(
        turns.map(({ fastModeTier, fastModeActive }) => [fastModeTier, fastModeActive]),
      ).toEqual([
        ["priority", true],
        ["ultrafast", true],
        [null, false],
        ["ultrafast", true],
      ]);
      expect(
        batch.map(({ workerId }) => {
          const row = worker(running, workerId);
          return [row.requestedSpeed, row.effectiveSpeed];
        }),
      ).toEqual([
        ["fast", "fast"],
        ["ultrafast", "ultrafast"],
        ["standard", "standard"],
        [undefined, undefined],
      ]);
      const workerId = batch[1]!.workerId;
      expect(await hostResult(lead, "team_list", { workerId })).toMatchObject({
        profiles: [profile, native],
        workers: [{ id: workerId, requestedSpeed: "ultrafast", effectiveSpeed: "ultrafast" }],
      });
      await expect(client.setAgentFeature(workerId, "fast_mode", "off")).rejects.toThrow(
        /controlled by its Team|Team Worker/i,
      );
      await hostReject(
        turns[0]!,
        "team_dispatch",
        {
          assignments: [assignment("delegate", { files: [], readOnly: true, speed: "ultrafast" })],
        },
        /speed/i,
      );
      expect(await dispatch(lead, override)).toEqual([batch[1]]);
      await hostReject(
        lead,
        "team_dispatch",
        { assignments: [{ ...override, speed: "fast" }] },
        /already used with different input/i,
      );
    } finally {
      await fixture.close();
    }
  });

  test("rejects the whole batch when a routed model lacks the requested speed", async () => {
    const ultraOnly = { ...tieredCodex, id: "ultra-only", serviceTiers: ["ultrafast"], int: 80 };
    const fixture = await createTeamFixture([fastOnlyCodex, ultraOnly, standard], {
      ultrafastAvailable: true,
    });
    const { client, runtime } = fixture;
    try {
      const inherited = randomUUID();
      const agy = randomUUID();
      const unsupported = randomUUID();
      const leadId = await fixture.createLead({
        workers: [
          { ...manualProfile, modelId: modelId(fastOnlyCodex) },
          { id: randomUUID(), name: "Complex", modelId: modelId(ultraOnly), speed: "ultrafast" },
          { id: inherited, name: "Lead model", modelId: null, speed: "fast" },
          { id: agy, name: "Agy", provider: "antigravity", modelId: null },
          { id: unsupported, name: "No tiers", modelId: modelId(standard) },
        ],
        modelRouting: "score",
      });
      const lead = await runtime.turn(leadId);
      const first = assignment("first", { profileId: inherited });
      const scored = assignment("scored", { profileId: "auto", difficulty: "complex" });
      const rejectBatch = async (invalid: TeamAssignment, error: RegExp) => {
        await hostReject(lead, "team_dispatch", { assignments: [first, invalid] }, error);
        expect((await getTeam(client, { op: "get", leadId })).cycle?.workers).toEqual([]);
      };
      await rejectBatch({ ...scored, speed: "fast" }, /scored.*ultra-only.*speed fast/i);
      await rejectBatch(
        assignment("inherited", { profileId: inherited, speed: "ultrafast" }),
        /inherited.*fast-only.*ultrafast/i,
      );
      await rejectBatch(
        assignment("external", { profileId: agy, speed: "fast" }),
        /external.*antigravity.*fast/i,
      );
      await rejectBatch(
        assignment("unsupported", { profileId: unsupported, speed: "standard" }),
        /unsupported.*fixture\/medium.*standard/i,
      );

      runtime.setInitialFastModeTier(null);
      const [fromLead, fromScore, external] = await dispatch(
        lead,
        first,
        scored,
        assignment("external", { profileId: agy }),
      );
      const running = await waitForTeam(client, leadId, allWorkersRunning);
      expect(worker(running, fromLead!.workerId)).toMatchObject({
        modelId: modelId(fastOnlyCodex),
        modelSelection: "inherit",
        effectiveSpeed: "fast",
      });
      expect(worker(running, fromScore!.workerId)).toMatchObject({
        modelId: modelId(ultraOnly),
        modelSelection: { kind: "score", difficulty: "complex", score: 80 },
        effectiveSpeed: "ultrafast",
      });
      expect((await runtime.turn(fromLead!.workerId)).fastModeTier).toBe("priority");
      expect((await runtime.turn(fromScore!.workerId)).fastModeTier).toBe("ultrafast");
      const agyTurn = await fixture.antigravity.turn(external!.workerId);
      expect(agyTurn.config.featureValues?.fast_mode).toBeUndefined();
    } finally {
      await fixture.close();
    }
  });

  test("revalidates speed-only edits without changing the saved profile on rejection", async () => {
    const fixture = await createTeamFixture([fastOnlyCodex], { ultrafastAvailable: true });
    const { client, runtime } = fixture;
    try {
      const profile = { ...manualProfile, modelId: modelId(fastOnlyCodex) };
      const setup: TeamSetup = { ...manualSetup, workers: [{ ...profile, speed: "fast" }] };
      const leadId = await fixture.createLead(setup);
      const lead = await runtime.turn(leadId);
      await hostResult(lead, "team_finish", { summary: "Ready for configuration." });
      await lead.finish("Ready for configuration.");
      const completed = await waitForTeam(
        client,
        leadId,
        ({ cycle }) => cycle?.phase === "completed",
      );
      const update = { op: "setup", leadId, expectedRevision: completed.revision } as const;
      await expect(
        getTeam(client, {
          ...update,
          setup: { ...setup, workers: [{ ...profile, speed: "ultrafast" }] },
        }),
      ).rejects.toThrow(/Verifier.*fast-only.*ultrafast/i);
      expect((await getTeam(client, { op: "get", leadId })).setup).toEqual(setup);
      const saved = await getTeam(client, {
        ...update,
        setup: { ...setup, workers: [{ ...profile, speed: "standard" }] },
      });
      expect(saved.setup.workers[0]!.speed).toBe("standard");
    } finally {
      await fixture.close();
    }
  });

  test("Reviewers using an ordinary profile take only explicitly assigned speeds", async () => {
    const fixture = await createTeamFixture([tieredCodex], { ultrafastAvailable: true });
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead({
        ...manualSetup,
        workers: [{ ...manualProfile, modelId: modelId(tieredCodex), speed: "fast" }],
      });
      const lead = await runtime.turn(leadId);
      const [implicit, explicit] = await dispatch(
        lead,
        assignment("audit", { role: "reviewer", reviewFocus: "Scope", files: [] }),
        assignment("verify", {
          role: "reviewer",
          reviewFocus: "Correctness",
          files: [],
          speed: "ultrafast",
        }),
      );
      const running = await waitForTeam(client, leadId, allWorkersRunning);
      expect((await runtime.turn(implicit!.workerId)).fastModeActive).toBe(false);
      expect((await runtime.turn(explicit!.workerId)).fastModeTier).toBe("ultrafast");
      expect(worker(running, implicit!.workerId)).not.toHaveProperty("requestedSpeed");
      expect(worker(running, implicit!.workerId)).not.toHaveProperty("effectiveSpeed");
      expect(worker(running, explicit!.workerId)).toMatchObject({
        requestedSpeed: "ultrafast",
        effectiveSpeed: "ultrafast",
      });
    } finally {
      await fixture.close();
    }
  });

  test("withdraws Fast after a native fallback without losing the completed result", async () => {
    const model = { provider: "anthropic", id: "claude-opus-5-5", api: "anthropic-messages" };
    const fixture = await createTeamFixture([model]);
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead({
        ...manualSetup,
        workers: [{ ...manualProfile, modelId: modelId(model), speed: "fast" }],
      });
      const [{ workerId }] = await dispatch(await runtime.turn(leadId), assignment("inspect"));
      const running = await waitForTeam(client, leadId, allWorkersRunning);
      expect(worker(running, workerId).effectiveSpeed).toBe("fast");
      const turn = await runtime.turn(workerId);
      turn.session.state = { ...turn.session.state, fastModeActive: false, fastModeEnabled: false };
      await turn.finish("Inspected.");
      const settled = await waitForTeam(
        client,
        leadId,
        (view) => worker(view, workerId).phase === "completed",
      );
      expect(worker(settled, workerId)).toMatchObject({
        requestedSpeed: "fast",
        summary: "Inspected.",
        error: expect.stringMatching(/speed fast/i),
      });
      expect(worker(settled, workerId)).not.toHaveProperty("effectiveSpeed");
    } finally {
      await fixture.close();
    }
  });

  test("blocks a live follow-up when the native tier is no longer active", async () => {
    const fixture = await createTeamFixture([tieredCodex], { ultrafastAvailable: true });
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead({
        ...manualSetup,
        workers: [{ ...manualProfile, modelId: modelId(tieredCodex) }],
      });
      const lead = await runtime.turn(leadId);
      const [{ workerId }] = await dispatch(lead, assignment("implement", { speed: "ultrafast" }));
      const running = await waitForTeam(client, leadId, allWorkersRunning);
      expect(worker(running, workerId).effectiveSpeed).toBe("ultrafast");
      const first = await runtime.turn(workerId);
      await first.finish("Implemented.");
      await waitForTeam(client, leadId, (view) => worker(view, workerId).phase === "completed");

      // The saved preference and tier are unchanged. Only a fresh native read detects the loss.
      first.session.state = { ...first.session.state, fastModeActive: false };
      await hostResult(lead, "team_followup", {
        workerId,
        key: "verify",
        assignment: "Verify the implementation.",
      });
      const failed = await waitForTeam(
        client,
        leadId,
        (view) => worker(view, workerId).phase === "failed",
      );
      expect(worker(failed, workerId)).toMatchObject({
        requestedSpeed: "ultrafast",
        error: expect.stringMatching(/ultrafast/i),
      });
      expect(worker(failed, workerId)).not.toHaveProperty("effectiveSpeed");
      expect(runtime.turns.filter(({ agentId }) => agentId === workerId)).toEqual([first]);
    } finally {
      await fixture.close();
    }
  });

  test("retains speed on follow-up and verifies it before each resumed prompt", async () => {
    const fixture = await createTeamFixture([tieredCodex], { ultrafastAvailable: true });
    try {
      const leadId = await fixture.createLead({
        ...manualSetup,
        workers: [{ ...manualProfile, modelId: modelId(tieredCodex), speed: "ultrafast" }],
      });
      const lead = await fixture.runtime.turn(leadId);
      const [fast, ultra] = await dispatch(
        lead,
        assignment("override", { speed: "fast" }),
        assignment("profile"),
      );
      const workerId = fast!.workerId;
      await waitForTeam(fixture.client, leadId, allWorkersRunning);
      const first = await fixture.runtime.turn(workerId);
      expect((await fixture.runtime.turn(ultra!.workerId)).fastModeTier).toBe("ultrafast");
      await first.finish("Delivered.");
      await waitForTeam(
        fixture.client,
        leadId,
        (view) => worker(view, workerId).phase === "completed",
      );
      const followup = { workerId, key: "verify", assignment: "Check the delivery." };
      await hostReject(lead, "team_followup", { ...followup, speed: "standard" }, /speed/i);
      await hostResult(lead, "team_followup", followup);
      const second = await fixture.runtime.turn(workerId, 2);
      expect(second.session).toBe(first.session);
      expect(second.fastModeTier).toBe("priority");
      await waitForTeam(fixture.client, leadId, allWorkersRunning);

      await fixture.restart([{ ...tieredCodex, serviceTiers: ["priority"] }]);
      const { client, runtime } = fixture;
      runtime.setInitialFastModeTier(null);
      const restored = await getTeam(client, { op: "watch", leadId });
      expect(restored.setup.workers[0]!.speed).toBe("ultrafast");
      expect(worker(restored, workerId).requestedSpeed).toBe("fast");
      expect(worker(restored, ultra!.workerId).effectiveSpeed).toBe("ultrafast");
      await getTeam(client, { op: "resume", leadId });
      const resumed = await runtime.turn(workerId);
      expect(resumed.launch.session).toBe(first.session.state.sessionFile);
      expect(resumed.fastModeTier).toBe("priority");
      const settled = await waitForTeam(
        client,
        leadId,
        (view) =>
          worker(view, workerId).phase === "running" &&
          worker(view, ultra!.workerId).phase === "failed",
      );
      expect(worker(settled, workerId).effectiveSpeed).toBe("fast");
      expect(worker(settled, ultra!.workerId)).toMatchObject({
        requestedSpeed: "ultrafast",
        error: expect.stringMatching(/ultrafast/i),
      });
      expect(worker(settled, ultra!.workerId)).not.toHaveProperty("effectiveSpeed");
      expect(runtime.turns.some(({ agentId }) => agentId === ultra!.workerId)).toBe(false);
    } finally {
      await fixture.close();
    }
  });

  test("preserves separate Codex accounts for scored Workers, Reviewers, and the lead after restart", async () => {
    const codex = { provider: "openai-codex", id: "team-model", int: 80 } satisfies OmpModel;
    const fixture = await createTeamFixture([codex], { teamAccountsAvailable: true });
    try {
      expect(fixture.client.getLastServerInfoMessage()?.features?.ompTeamAccountSelection).toBe(
        true,
      );
      const leadId = await fixture.createLead({
        ...manualSetup,
        leadAccountId: "11",
        reviewerModelId: modelId(codex),
        reviewerAccountId: "33",
        workers: [{ ...manualProfile, modelId: modelId(codex), accountId: "22" }],
        modelRouting: "score",
      });
      const lead = await fixture.runtime.turn(leadId);
      expect(lead.desktopTeamAccountId).toBe(11);
      const [workerAssignment, reviewAssignment] = await dispatch(
        lead,
        assignment("scored", { profileId: "auto", difficulty: "routine" }),
        assignment("review", {
          files: [],
          readOnly: true,
          role: "reviewer",
          reviewFocus: "Correctness",
        }),
      );
      const workerId = workerAssignment!.workerId;
      const reviewerId = reviewAssignment!.workerId;
      const firstWorker = await fixture.runtime.turn(workerId);
      await firstWorker.finish("Implemented.");
      await waitForTeam(
        fixture.client,
        leadId,
        (view) => worker(view, workerId).phase === "completed",
      );
      const firstReviewer = await fixture.runtime.turn(reviewerId);
      expect(firstWorker.desktopTeamAccountId).toBe(22);
      expect(firstReviewer.desktopTeamAccountId).toBe(33);
      await hostResult(lead, "team_followup", {
        workerId,
        key: "retry-worker",
        assignment: "Verify the original implementation.",
      });
      expect((await fixture.runtime.turn(workerId, 2)).desktopTeamAccountId).toBe(22);
      await fixture.restart();

      const { client, runtime } = fixture;
      runtime.revokedTeamAccounts.add(22);
      const restored = await getTeam(client, { op: "watch", leadId });
      expect(restored.setup.leadAccountId).toBe("11");
      expect(worker(restored, workerId).accountId).toBe("22");
      expect(worker(restored, reviewerId).accountId).toBe("33");
      await getTeam(client, { op: "resume", leadId });
      const reviewer = await runtime.turn(reviewerId);
      expect(reviewer.launch.session).toBe(firstReviewer.session.state.sessionFile);
      expect(reviewer.desktopTeamAccountId).toBe(33);
      const failed = await waitForTeam(
        client,
        leadId,
        (view) => worker(view, workerId).phase === "failed",
      );
      expect(worker(failed, workerId).error).toContain(
        "selected Codex OAuth account is unavailable",
      );
      expect(runtime.turns.some(({ agentId }) => agentId === workerId)).toBe(false);
      await hostResult(reviewer, "team_submit_review", {
        verdict: "pass",
        evidence: "Checked the restored transcript.",
      });
      await reviewer.finish("Reviewed.");
      expect((await runtime.turn(leadId)).desktopTeamAccountId).toBe(11);
    } finally {
      await fixture.close();
    }
  });

  test("refuses a live lead's unavailable Codex choice without sending a prompt, then permits Automatic", async () => {
    const codex = { provider: "openai-codex", id: "team-model", int: 80 } satisfies OmpModel;
    const fixture = await createTeamFixture([codex], { teamAccountsAvailable: true });
    const { client, runtime } = fixture;
    try {
      const setup = {
        ...manualSetup,
        workers: [{ ...manualProfile, modelId: modelId(codex) }],
      };
      const leadId = await fixture.createLead({ ...setup, leadAccountId: "11" });
      const lead = await runtime.turn(leadId);
      const running = await getTeam(client, { op: "get", leadId });
      await expect(
        getTeam(client, {
          op: "setup",
          leadId,
          setup: { ...setup, leadAccountId: "22" },
          expectedRevision: running.revision,
        }),
      ).rejects.toThrow(/active|unfinished Team cycle/);
      expect((await getTeam(client, { op: "get", leadId })).setup.leadAccountId).toBe("11");
      await hostResult(lead, "team_finish", { summary: "Finished the first cycle." });
      await lead.finish("Finished the first cycle.");
      const completed = await waitForTeam(
        client,
        leadId,
        ({ cycle }) => cycle?.phase === "completed",
      );
      runtime.revokedTeamAccounts.add(22);
      await getTeam(client, {
        op: "setup",
        leadId,
        setup: { ...setup, leadAccountId: "22" },
        expectedRevision: completed.revision,
      });
      await expect(
        client.sendAgentMessage(leadId, "Do not use the previous or an automatic account."),
      ).rejects.toThrow("selected Codex OAuth account is unavailable");
      const failed = await waitForTeam(
        client,
        leadId,
        ({ cycle }) =>
          cycle?.error?.includes("selected Codex OAuth account is unavailable") === true,
      );
      expect(runtime.turns.filter(({ agentId }) => agentId === leadId)).toEqual([lead]);
      await getTeam(client, {
        op: "setup",
        leadId,
        setup: { ...setup, leadAccountId: "33" },
        expectedRevision: failed.revision,
      });
      await client.sendAgentMessage(leadId, "Use the newly selected account.");
      const switched = await runtime.turn(leadId, 2);
      expect(switched.session).toBe(lead.session);
      expect(switched.desktopTeamAccountId).toBe(33);
      await switched.finish("Switched accounts.");
      const ready = await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "ready");
      await getTeam(client, { op: "setup", leadId, setup, expectedRevision: ready.revision });
      await client.sendAgentMessage(leadId, "Use Automatic now.");
      const automatic = await runtime.turn(leadId, 3);
      expect(automatic.session).toBe(lead.session);
      expect(automatic.desktopTeamAccountId).toBeNull();
      await automatic.finish("Automatic worked.");
    } finally {
      await fixture.close();
    }
  });

  test("clears a live lead's native pin on a non-Codex model and keeps Automatic after Apply", async () => {
    const codex = { provider: "openai-codex", id: "team-model" } satisfies OmpModel;
    const fixture = await createTeamFixture([codex, standard], { teamAccountsAvailable: true });
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead({ ...manualSetup, leadAccountId: "11" });
      const lead = await runtime.turn(leadId);
      await lead.finish("First turn complete.");
      await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "ready");

      lead.session.setModelResult = standard;
      await client.setAgentModel(leadId, modelId(standard));
      await client.sendAgentMessage(leadId, "Use the non-Codex model.");
      const nonCodex = await runtime.turn(leadId, 2);
      expect(nonCodex.session.state.model).toEqual(standard);
      expect(nonCodex.desktopTeamAccountId).toBeNull();
      await nonCodex.finish("Non-Codex turn complete.");
      const ready = await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "ready");

      await getTeam(client, {
        op: "setup",
        leadId,
        setup: manualSetup,
        expectedRevision: ready.revision,
      });
      lead.session.setModelResult = codex;
      await client.setAgentModel(leadId, modelId(codex));
      await client.sendAgentMessage(leadId, "Use Codex Automatic.");
      const automatic = await runtime.turn(leadId, 3);
      expect(automatic.session.state.model).toEqual(codex);
      expect(automatic.desktopTeamAccountId).toBeNull();
      await automatic.finish("Codex Automatic turn complete.");
    } finally {
      await fixture.close();
    }
  });

  test("starts the first Team cycle from a new Antigravity leader conversation", async () => {
    const fixture = await createTeamFixture(models);
    const { client, antigravity } = fixture;
    try {
      const initialPrompt = "Coordinate the release notes.";
      const { id } = await client.createAgent({
        provider: "antigravity",
        cwd: fixture.cwd,
        initialPrompt,
        featureValues: { workflow_mode: "team", team_setup: manualSetup },
      });

      const turn = await antigravity.turn(id);
      expect(turn.prompt).toContain(initialPrompt);
      expect(await getTeam(client, { op: "get", leadId: id })).toMatchObject({
        setup: manualSetup,
        cycle: { number: 1, objective: initialPrompt },
      });
      await turn.finish("Ready to coordinate.");
    } finally {
      await fixture.close();
    }
  });

  test("rejects Team creation for unattended, child, sandboxed, and unsupported conversations", async () => {
    const fixture = await createTeamFixture(models);
    const { client } = fixture;
    try {
      const parent = await client.createAgent({ provider: "antigravity", cwd: fixture.cwd });
      for (const overrides of [
        { unattended: true },
        { callerAgentId: parent.id },
        { sandbox: { root: fixture.cwd } },
        { provider: "codex" as const },
      ]) {
        await expect(
          client.createAgent({
            provider: "antigravity",
            cwd: fixture.cwd,
            initialPrompt: "Coordinate the release notes.",
            featureValues: { workflow_mode: "team", team_setup: manualSetup },
            ...overrides,
          }),
        ).rejects.toThrow("Only an interactive top-level conversation with Team support");
      }
    } finally {
      await fixture.close();
    }
  });

  test("opens a pre-Team conversation in Team without replacing its native transcript", async () => {
    const fixture = await createTeamFixture(models, { teamAvailableAtStartup: false });
    try {
      const { id } = await fixture.client.createAgent({
        provider: "omp",
        cwd: fixture.cwd,
        model: modelId(standard),
        initialPrompt: "This conversation predates Team.",
      });
      const firstTurn = await fixture.runtime.turn(id);
      const oldReply = "Answer saved before the Team upgrade.";
      await firstTurn.finish(oldReply);
      const beforeUpgrade = await fixture.client.fetchAgent(id);
      expect(beforeUpgrade?.agent.features).toContainEqual(
        expect.objectContaining({
          id: "workflow_mode",
          options: expect.not.arrayContaining([expect.objectContaining({ id: "team" })]),
        }),
      );
      const sessionFile = firstTurn.session.state.sessionFile;
      await fixture.restart();
      const { client, runtime } = fixture;

      const historical = await client.fetchAgent(id);
      expect(historical?.agent.features).toContainEqual(
        expect.objectContaining({
          id: "workflow_mode",
          value: "standard",
          options: expect.arrayContaining([expect.objectContaining({ id: "team" })]),
        }),
      );
      const oldTimeline = await client.fetchAgentTimeline(id);
      expect(oldTimeline.entries).toContainEqual(
        expect.objectContaining({
          item: expect.objectContaining({ type: "assistant_message", text: oldReply }),
        }),
      );
      await client.setAgentFeature(id, "workflow_mode", "team");
      const team = await getTeam(client, { op: "get", leadId: id });
      expect(team.cycle).toBeNull();
      expect(runtime.conversations).toEqual([]);

      await client.sendAgentMessage(id, "Continue in the same conversation as Team.");
      const lead = await runtime.turn(id);
      expect(lead.launch.session).toBe(sessionFile);
      expect(await hostResult(lead, "team_list")).toMatchObject({ leadId: id });
      await hostResult(lead, "team_finish", { summary: "Reused the original session." });
      await lead.finish("Continued in Team.");
      await getTeam(client, { op: "watch", leadId: id });
      await waitForTeam(client, id, (view) => view.cycle?.phase === "completed");
    } finally {
      await fixture.close();
    }
  });

  test("projects persisted Worker assignments only to opted-in Team snapshots", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      expect(client.getLastServerInfoMessage()?.features?.ompTeamTaskAssignments).toBe(true);
      const leadId = await fixture.createLead(manualSetup);
      const lead = await runtime.turn(leadId);
      const initial = assignment("active", {
        assignment: "Read <notes>.\nLeave `markup` literal.",
      });
      const queued = assignment("queued", {
        assignment: "Verify the sample.\nReport gaps.",
        files: initial.files,
      });
      const [active, waiting] = await dispatch(lead, initial, queued);
      const activeId = active!.workerId;
      const waitingId = waiting!.workerId;
      const activeTurn = await runtime.turn(activeId);
      await waitForTeam(client, leadId, (view) => worker(view, activeId).phase === "running");
      const optIn = { leadId, includeAssignments: true } as const;
      const watching = await getTeam(client, { op: "watch", ...optIn });
      expect(worker(watching, activeId)).toMatchObject({
        name: initial.name,
        profileName: "Worker",
        phase: "running",
        assignment: initial.assignment,
      });
      expect(worker(watching, waitingId)).toMatchObject({
        phase: "queued",
        assignment: queued.assignment,
      });
      expect(runtime.conversations.map(({ agentId }) => agentId)).not.toContain(waitingId);
      for (const op of ["get", "watch"] as const) {
        await expect(
          client.requestAgentTeam({ op, leadId: activeId, includeAssignments: true }),
        ).rejects.toThrow(/not found/i);
      }

      const legacy = await fixture.reconnect();
      try {
        const legacyWatch = await getTeam(legacy, { op: "watch", leadId });
        expect(worker(legacyWatch, waitingId)).not.toHaveProperty("assignment");
        const [change, legacyChange, canceled] = await Promise.all([
          socketEvent(
            client,
            "agent.team.changed",
            ({ payload }) => payload.revision > legacyWatch.revision,
          ),
          socketEvent(
            legacy,
            "agent.team.changed",
            ({ payload }) => payload.revision > legacyWatch.revision,
          ),
          getTeam(client, { op: "cancelWorker", ...optIn, workerId: waitingId }),
        ]);
        expect(worker(canceled, waitingId)).toMatchObject({
          phase: "canceled",
          assignment: queued.assignment,
        });
        for (const notification of [change, legacyChange]) {
          expect(notification).toEqual({
            type: "agent.team.changed",
            payload: { leadId, revision: canceled.revision },
          });
        }
        const withoutOptIn = await getTeam(client, { op: "get", leadId });
        expect(worker(withoutOptIn, waitingId)).not.toHaveProperty("assignment");
      } finally {
        await legacy.close();
      }

      await activeTurn.finish("First attempt delivered.");
      await waitForTeam(client, leadId, (view) => worker(view, activeId).phase === "completed");
      const followup = "Verify the delivery.\nDo not repeat the first pass.";
      await hostResult(lead, "team_followup", {
        workerId: activeId,
        key: "verify-delivery",
        assignment: followup,
      });
      await runtime.turn(activeId, 2);
      const paused = await getTeam(client, { op: "pause", ...optIn });
      expect(paused.cycle?.phase).toBe("paused");
      expect(worker(paused, activeId).assignment).toBe(followup);
      const resumed = await getTeam(client, { op: "resume", ...optIn });
      expect(resumed.cycle?.phase).toBe("running");
      expect(worker(resumed, activeId).assignment).toBe(followup);
      await runtime.turn(activeId, 3);
      const stopped = await getTeam(client, { op: "stop", ...optIn });
      expect(stopped.cycle?.phase).toBe("stopped");
      expect(worker(stopped, activeId).assignment).toBe(followup);
      const setup = await getTeam(client, {
        op: "setup",
        ...optIn,
        setup: { ...manualSetup, workers: [{ ...manualSetup.workers[0]!, name: "New role" }] },
        expectedRevision: stopped.revision,
      });
      expect(worker(setup, activeId).assignment).toBe(followup);

      await client.sendAgentMessage(leadId, "Start a new cycle with no prior assignments.");
      await runtime.turn(leadId, 2);
      await getTeam(client, { op: "stop", leadId });
      await client.archiveAgent(leadId);
      const history = await getTeam(client, { op: "get", ...optIn, cycle: 1 });
      expect(history.availableCycles).toEqual([2, 1]);
      expect(history.cycle?.number).toBe(1);
      expect(worker(history, activeId).assignment).toBe(followup);
      expect(worker(history, activeId)).toMatchObject({
        name: initial.name,
        profileName: "Worker",
      });
      const legacyHistory = await getTeam(client, { op: "get", leadId, cycle: 1 });
      expect(worker(legacyHistory, activeId)).not.toHaveProperty("assignment");
      await expect(client.requestAgentTeam({ op: "stop", ...optIn })).rejects.toThrow(/archived/i);
    } finally {
      await fixture.close();
    }
  });

  test("points invalid dispatch roles at the field to correct without reserving the assignment", async () => {
    const fixture = await createTeamFixture(models);
    try {
      const setup: TeamSetup = { ...manualSetup, modelRouting: "score" };
      const leadId = await fixture.createLead(setup);
      const lead = await fixture.runtime.turn(leadId);
      const candidate = assignment("inventory", {
        profileId: "auto",
        difficulty: "routine",
        readOnly: true,
        files: [],
      });
      const cases = [
        {
          args: { ...candidate, role: "worker", reviewFocus: "." },
          field: "reviewFocus",
          message: "Only reviewers may set reviewFocus; omit reviewFocus for workers",
        },
        {
          args: { ...candidate, role: "worker", reviewFocus: " " },
          field: "reviewFocus",
          message: "Only reviewers may set reviewFocus; omit reviewFocus for workers",
        },
        {
          args: { ...candidate, reviewFocus: "." },
          field: "reviewFocus",
          message: "Only reviewers may set reviewFocus; omit reviewFocus for workers",
        },
        {
          args: { ...candidate, role: "reviewer" },
          field: "reviewFocus",
          message: "Reviewers require a reviewFocus",
        },
        {
          args: { ...candidate, role: "reviewer", reviewFocus: " " },
          field: "reviewFocus",
          message: "Reviewers require a reviewFocus",
        },
        {
          args: { ...candidate, role: "reviewer", reviewFocus: "correctness", files: ["src/a.ts"] },
          field: "files",
          message: "Reviewers must declare an empty files list",
        },
      ];
      for (const { args, field, message } of cases) {
        const reply = await hostCall(lead, "team_dispatch", { assignments: [args] });
        expect(reply.isError).toBe(true);
        const item = reply.result.content[0];
        if (item?.type !== "text" || typeof item.text !== "string")
          throw new Error("Expected a tool validation error");
        expect(JSON.parse(item.text)).toMatchObject([{ path: ["assignments", 0, field], message }]);
      }

      // Strict providers use null for unused optional fields. The corrected request
      // can reuse the rejected key, and a replay with omitted fields returns it.
      const recovered = await hostResult(lead, "team_dispatch", {
        assignments: [{ ...candidate, role: null, reviewFocus: null, speed: null }],
      });
      expect(await hostResult(lead, "team_dispatch", { assignments: [candidate] })).toEqual(
        recovered,
      );
      const view = await getTeam(fixture.client, { op: "get", leadId });
      expect(view.cycle?.workers).toMatchObject([
        { role: "worker", modelSelection: { kind: "score", difficulty: "routine" } },
      ]);
    } finally {
      await fixture.close();
    }
  });

  test("recovers the Worker roster and dispatches from its restricted tool schema", async () => {
    const fixture = await createTeamFixture(models);
    try {
      const { client, runtime } = fixture;
      const leadId = await fixture.createLead({ ...manualSetup, modelRouting: "score" });
      const lead = await runtime.turn(leadId);
      const [owner] = await dispatch(lead, assignment("parent", { files: ["src"] }));
      const parent = await runtime.turn(owner!.workerId);
      const missingId = "00000000-0000-0000-0000-000000000000";
      await hostReject(
        parent,
        "team_list",
        { workerId: missingId, after: 0 },
        /Worker does not belong to this Team cycle.*omit workerId/i,
      );
      const roster = await hostResult<{ profiles: TeamSetup["workers"] }>(parent, "team_list", {
        workerId: null,
        after: null,
      });
      expect(roster).toMatchObject({
        modelRouting: "score",
        profiles: manualSetup.workers,
        workers: [{ id: owner!.workerId }],
      });
      await hostReject(
        parent,
        "team_dispatch",
        { assignments: [assignment("unknown", { profileId: missingId, files: ["src/a.ts"] })] },
        /Unknown Worker profile.*team_list with \{\}/i,
      );

      const definition = parent.session.hostToolSetRequests
        .at(-1)
        ?.find(({ name }) => name === "team_dispatch");
      const validate = new Ajv({ strict: false, validateFormats: false }).compile(
        definition!.parameters,
      );
      const manual = assignment("delegate", {
        profileId: roster.profiles[0]!.id,
        files: ["src/a.ts"],
      });
      const automatic = assignment("inspect", {
        profileId: "auto",
        difficulty: "routine",
        readOnly: true,
        files: [],
      });
      const invalid = {
        assignments: [{ ...automatic, role: "reviewer", reviewFocus: "correctness" }],
      };
      expect(validate({ assignments: [manual, automatic] })).toBe(true);
      expect(validate({ assignments: [{ ...manual, role: "worker" }] })).toBe(false);
      expect(validate({ assignments: [{ ...automatic, reviewFocus: "correctness" }] })).toBe(false);
      await hostReject(parent, "team_dispatch", invalid, /reviewFocus|cannot be a Reviewer/i);

      const [explicit, scored] = await dispatch(parent, manual, automatic);
      const view = await getTeam(client, { op: "get", leadId });
      expect(worker(view, explicit!.workerId)).toMatchObject({
        parentWorkerId: owner!.workerId,
        modelSelection: "explicit",
      });
      expect(worker(view, scored!.workerId)).toMatchObject({
        parentWorkerId: owner!.workerId,
        modelSelection: { kind: "score", difficulty: "routine" },
      });
    } finally {
      await fixture.close();
    }
  });

  test("discovers and uses the single default profile, then lists shared notes", async () => {
    const fixture = await createTeamFixture(models, { deferWorkerPromptEcho: true });
    const { client, runtime } = fixture;
    try {
      const setup = defaultTeamSetup();
      const leadId = await fixture.createLead(setup);
      const lead = await runtime.turn(leadId);
      const roster = await hostResult<{ modelRouting: string; profiles: TeamSetup["workers"] }>(
        lead,
        "team_list",
      );
      expect(roster).toMatchObject({
        modelRouting: "manual",
        profiles: setup.workers,
        workers: [],
      });

      const options: Partial<TeamAssignment> = { profileId: undefined, readOnly: true, files: [] };
      const first = assignment("inventory", options);
      const second = assignment("verify", options);
      const workers = await dispatch(lead, first, second);
      expect(await dispatch(lead, { ...first, profileId: roster.profiles[0]!.id })).toEqual([
        workers[0],
      ]);
      expect(
        await hostResult(lead, "team_dispatch", {
          assignments: [{ ...first, profileId: null }],
        }),
      ).toEqual({ assignments: [workers[0]] });
      await hostReject(
        lead,
        "team_dispatch",
        { assignments: [assignment("invalid-auto", { profileId: "auto", difficulty: "routine" })] },
        /Automatic model selection is not enabled.*team_list/i,
      );
      const [inventory, verify] = await Promise.all(
        workers.map(({ workerId }) => runtime.turn(workerId)),
      );
      expect(inventory!.launch.model).toBe(modelId(standard));
      expect(verify!.launch.model).toBe(modelId(standard));

      const notesDefinition = lead.session.hostToolSetRequests
        .at(-1)
        ?.find(({ name }) => name === "team_notes");
      const validateNotes = new Ajv({ strict: false }).compile(notesDefinition!.parameters);
      expect(validateNotes({})).toBe(false);
      const note = { key: "verified", value: "Two read-only Workers ran." };
      await hostResult(verify!, "team_notes", { action: "set", ...note });
      const listNotes = { action: "list" };
      expect(validateNotes(listNotes)).toBe(true);
      expect(await hostResult(lead, "team_notes", listNotes)).toEqual({ notes: [note] });
      await hostReject(
        lead,
        "team_notes",
        { action: "set", key: "verified", value: null },
        /value/,
      );
      expect(
        await hostResult(lead, "team_notes", { action: "list", key: null, value: null }),
      ).toEqual({ notes: [note] });
      expect(
        await hostResult(lead, "team_read_mailbox", { after: null, limit: null }),
      ).toMatchObject({
        messages: [],
        hasMore: false,
      });

      await Promise.all([inventory!.finish("Inventory complete."), verify!.finish("Verified.")]);
      await lead.finish("Workers returned their results.");
      const review = await runtime.turn(leadId, 2);
      await hostResult(review, "team_finish", { summary: "Both default Workers completed." });
      await review.finish("Done.");
      const completed = await waitForTeam(
        client,
        leadId,
        ({ cycle }) => cycle?.phase === "completed",
      );
      expect(
        completed.cycle?.workers.map(({ phase, modelSelection }) => ({ phase, modelSelection })),
      ).toEqual([
        { phase: "completed", modelSelection: "inherit" },
        { phase: "completed", modelSelection: "inherit" },
      ]);
    } finally {
      await fixture.close();
    }
  });

  test("keeps the final Worker summary when a native retry recovers after the answer", async () => {
    const fixture = await createTeamFixture(models);
    try {
      const { leadId, member } = await startSummaryWorker(fixture, "retry-final");
      member.session.emit({
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 0,
        errorMessage: "Temporary provider failure",
      });
      const summary = "Recovered and verified the final result.";
      const message = await streamWorkerText(fixture, member, summary);
      member.session.emit({ type: "auto_retry_end", attempt: 1, success: true });
      member.session.finishTurn(message);
      expect(await settledSummaryWorker(fixture, leadId, member.agentId)).toMatchObject({
        phase: "completed",
        summary,
        error: null,
      });
    } finally {
      await fixture.close();
    }
  });

  test("recovers consecutive native retries mid-task and completes the final Worker result", async () => {
    const fixture = await createTeamFixture(models);
    let unsubscribe = () => {};
    try {
      const { leadId, member } = await startSummaryWorker(fixture, "retry-consecutive");
      const retryCards = new Map<string, string>();
      unsubscribe = fixture.client.on("agent_stream", ({ payload }) => {
        if (payload.agentId !== member.agentId || payload.event.type !== "timeline") return;
        const item = payload.event.item;
        if (item.type === "tool_call" && item.name === "omp_auto_retry") {
          retryCards.set(item.callId, item.status);
        }
      });
      for (const attempt of [1, 2]) {
        member.session.emit({
          type: "auto_retry_start",
          attempt,
          maxAttempts: 3,
          delayMs: 0,
          errorMessage: "Temporary provider failure",
        });
      }
      await streamWorkerText(fixture, member, "Recovered the request; checking the result.");
      const recovered = socketEvent(
        fixture.client,
        "agent_stream",
        ({ payload }) =>
          payload.agentId === member.agentId &&
          payload.event.type === "timeline" &&
          payload.event.item.type === "tool_call" &&
          payload.event.item.callId === "omp-auto-retry:2" &&
          payload.event.item.status === "completed",
      );
      member.session.emit({ type: "auto_retry_end", attempt: 2, success: true });
      await recovered;
      // The first retry card must already be terminal, not canceled by final completion.
      expect([...retryCards.entries()]).toEqual([
        ["omp-auto-retry:1", "failed"],
        ["omp-auto-retry:2", "completed"],
      ]);
      const toolCallId = randomUUID();
      await startWorkerTool(fixture, member, toolCallId, "printf verified");
      member.session.emit({
        type: "tool_execution_end",
        toolCallId,
        toolName: "bash",
        result: { content: [{ type: "text", text: "verified" }] },
        isError: false,
      });
      const summary = "The task succeeded after two native retry attempts.";
      const message = await streamWorkerText(fixture, member, summary);
      member.session.finishTurn(message);
      expect(await settledSummaryWorker(fixture, leadId, member.agentId)).toMatchObject({
        phase: "completed",
        summary,
        error: null,
      });
    } finally {
      unsubscribe();
      await fixture.close();
    }
  });

  test.each([
    {
      name: "compaction",
      events: [
        { type: "auto_compaction_start", reason: "context", action: "compact" },
        { type: "auto_compaction_end", aborted: false, willRetry: false },
        { type: "manual_compaction_start" },
        { type: "manual_compaction_end", aborted: false },
      ],
    },
    {
      name: "notices",
      events: [
        { type: "notice", level: "info", message: "Provider recovered" },
        { type: "notice", level: "warning", message: "Runtime warning" },
        { type: "notice", level: "error", message: "Nonfatal runtime notice" },
      ],
    },
    {
      name: "synthetic retry and fallback statuses",
      events: [
        {
          type: "auto_retry_start",
          attempt: 1,
          maxAttempts: 3,
          delayMs: 0,
          errorMessage: "Temporary provider failure",
        },
        { type: "auto_retry_end", attempt: 1, success: true },
        { type: "retry_fallback_applied", from: "initial", to: "fallback", role: "worker" },
        { type: "retry_fallback_succeeded", model: "fallback", role: "worker" },
        { type: "goal_updated", goal: null },
      ],
    },
    {
      name: "todos and extension notifications",
      events: [
        { type: "todo_reminder", todos: [{ content: "Verify the result", status: "completed" }] },
        {
          type: "extension_error",
          extensionPath: "/fixture/notice.ts",
          event: "after_response",
          error: "Nonfatal extension notification",
        },
      ],
    },
  ] satisfies Array<{ name: string; events: OmpRuntimeEvent[] }>)(
    "preserves the exact final Worker summary after $name",
    async ({ name, events }) => {
      const fixture = await createTeamFixture(models);
      try {
        const { leadId, member } = await startSummaryWorker(fixture, name);
        const summary = "Verified all changes.\nNo remaining blockers.";
        const message = await streamWorkerText(fixture, member, summary);
        for (const event of events) member.session.emit(event);
        member.session.finishTurn(message);
        expect(await settledSummaryWorker(fixture, leadId, member.agentId)).toMatchObject({
          phase: "completed",
          summary,
          error: null,
        });
      } finally {
        await fixture.close();
      }
    },
  );

  test.each(["completed", "failed", "canceled"] as const)(
    "invalidates pre-tool progress but preserves the final summary after a %s real tool update",
    async (status) => {
      const fixture = await createTeamFixture(models);
      try {
        const { leadId, member } = await startSummaryWorker(fixture, `real-tool-${status}`);
        await streamWorkerText(fixture, member, "I am checking the implementation.");
        const toolCallId = randomUUID();
        await startWorkerTool(fixture, member, toolCallId, "printf verified");
        const summary = "Checked the implementation and delivered the final result.";
        const message = await streamWorkerText(fixture, member, summary);
        const terminal = socketEvent(
          fixture.client,
          "agent_stream",
          ({ payload }) =>
            payload.agentId === member.agentId &&
            payload.event.type === "timeline" &&
            payload.event.item.type === "tool_call" &&
            payload.event.item.callId === toolCallId &&
            payload.event.item.status === status,
        );
        member.session.emit({
          type: "tool_execution_end",
          toolCallId,
          toolName: "bash",
          result: {
            content: [{ type: "text", text: "Tool settled" }],
            details: { cancelled: status === "canceled" },
          },
          isError: status === "failed",
        });
        await terminal;
        member.session.finishTurn(message);
        expect(await settledSummaryWorker(fixture, leadId, member.agentId)).toMatchObject({
          phase: "completed",
          summary,
          error: null,
        });
      } finally {
        await fixture.close();
      }
    },
  );

  test("fails a tool-only Worker turn instead of reusing pre-tool progress", async () => {
    const fixture = await createTeamFixture(models);
    try {
      const { leadId, member } = await startSummaryWorker(fixture, "tool-only");
      await streamWorkerText(fixture, member, "I will inspect the implementation.");
      const toolCallId = randomUUID();
      await startWorkerTool(fixture, member, toolCallId, "printf inspected");
      member.session.emit({
        type: "tool_execution_end",
        toolCallId,
        toolName: "bash",
        result: { content: [{ type: "text", text: "inspected" }] },
        isError: false,
      });
      await member.finish();
      expect(await settledSummaryWorker(fixture, leadId, member.agentId)).toMatchObject({
        phase: "failed",
        summary: null,
        error: "Worker finished without a result",
      });
    } finally {
      await fixture.close();
    }
  });

  test("starts more than eight eligible Workers before any of them finish", async () => {
    const fixture = await createTeamFixture(models);
    const { runtime } = fixture;
    try {
      const leadId = await fixture.createLead(defaultTeamSetup());
      const lead = await runtime.turn(leadId);
      const firstBatch = await dispatch(
        lead,
        ...Array.from({ length: 8 }, (_, index) =>
          assignment(`writer-${index}`, { profileId: undefined }),
        ),
      );
      const secondBatch = await dispatch(
        lead,
        assignment("reader", { profileId: undefined, files: [], readOnly: true }),
      );
      const workers = [...firstBatch, ...secondBatch];
      expect(workers).toHaveLength(9);
      for (const { workerId } of workers) await runtime.turn(workerId);
    } finally {
      await fixture.close();
    }
  });

  test("dispatches once, schedules disjoint writes and dependencies, and pins the routed native model", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      const setup = {
        workers: [
          manualProfile,
          ...[routineSecond, routineFirst, standard, complex].map((model) => ({
            id: randomUUID(),
            name: model.id,
            modelId: modelId(model),
          })),
        ],
        modelRouting: "score",
      } satisfies TeamSetup;
      const library = await client.requestAgentTeam({ op: "presets" });
      if (library.kind !== "presets") throw new Error("Expected the Team preset library");
      await expect(
        client.requestAgentTeam({
          op: "savePreset",
          name: "Unavailable candidate",
          expectedRevision: library.revision,
          setup: {
            ...setup,
            workers: [
              ...setup.workers,
              { id: randomUUID(), name: "Unavailable", modelId: modelId(unavailable) },
            ],
          },
        }),
      ).rejects.toThrow(/Worker model is not available/i);
      const saved = await client.requestAgentTeam({
        op: "savePreset",
        name: "Two writers",
        setup,
        expectedRevision: library.revision,
      });
      if (saved.kind !== "presets") throw new Error("Expected the saved Team preset");
      const leadId = await fixture.createLead(saved.presets[0]!.setup);
      const lead = await runtime.turn(leadId);
      await hostReject(
        lead,
        "team_dispatch",
        { assignments: [assignment("ambiguous", { profileId: undefined })] },
        /profileId is required.*team_list/i,
      );
      const first = assignment("first", {
        profileId: "auto",
        difficulty: "routine",
        files: ["drafts"],
      });
      const [left, overlap, right] = await dispatch(
        lead,
        first,
        assignment("overlap", {
          profileId: "auto",
          difficulty: "complex",
          files: ["DRAFTS/nested/a.txt"],
        }),
        assignment("independent", {
          profileId: "auto",
          difficulty: "standard",
          files: ["drafts-copy/b.txt"],
        }),
      );
      const leftTurn = await runtime.turn(left!.workerId);
      const rightTurn = await runtime.turn(right!.workerId);
      expect(leftTurn.launch.model).toBe(modelId(routineFirst)); // Same score; ID order beats profile/catalog order.
      expect(rightTurn.launch.model).toBe(modelId(standard));
      const running = await waitForTeam(
        client,
        leadId,
        (view) =>
          worker(view, left!.workerId).phase === "running" &&
          worker(view, right!.workerId).phase === "running",
      );
      expect(worker(running, overlap!.workerId)).toMatchObject({
        phase: "queued",
        waitingReason: expect.stringContaining(left!.workerId),
        modelId: modelId(complex),
        profileName: complex.id,
        modelSelection: { kind: "score", difficulty: "complex", score: 80 },
      });
      expect(runtime.conversations.map(({ agentId }) => agentId)).not.toContain(overlap!.workerId);
      const [check] = await dispatch(
        lead,
        assignment("check", {
          files: [],
          readOnly: true,
          dependsOn: [left!.workerId, right!.workerId],
        }),
      );
      expect(check!.modelId).toBe(modelId(unscored));
      await hostReject(
        lead,
        "team_dispatch",
        { assignments: [{ ...first, assignment: "Different assignment for the same key" }] },
        /already used with different input/i,
      );

      runtime.catalog = models.map((model) =>
        model.id === complex.id ? { ...model, int: 10 } : model,
      );
      await client.refreshProvidersSnapshot({ providers: ["omp"] });
      expect((await client.listProviderModels("omp")).models).toContainEqual(
        expect.objectContaining({ id: modelId(complex), intelligenceScore: 10 }),
      );
      expect(await dispatch(lead, first)).toEqual([left]);

      await rightTurn.finish(); // A native turn without a conclusion is a failure, not a result.
      const blocked = await waitForTeam(
        client,
        leadId,
        (view) => worker(view, check!.workerId).phase === "blocked",
      );
      expect(worker(blocked, right!.workerId)).toMatchObject({ phase: "failed", summary: null });
      expect(
        worker(blocked, check!.workerId).waitingReason ?? worker(blocked, check!.workerId).error,
      ).toContain(right!.workerId);
      expect(runtime.conversations.map(({ agentId }) => agentId)).not.toContain(check!.workerId);

      const followup = {
        workerId: right!.workerId,
        key: "retry-right",
        assignment: "Recheck the second sample.",
      };
      const retried = await hostResult(lead, "team_followup", followup);
      expect(await hostResult(lead, "team_followup", followup)).toEqual(retried);
      const rightRetry = await runtime.turn(right!.workerId, 2);
      expect(rightRetry.session).toBe(rightTurn.session);
      expect(worker(await getTeam(client, { op: "get", leadId }), check!.workerId).phase).toBe(
        "queued",
      );
      await leftTurn.finish("First sample is ready.");
      const overlapTurn = await runtime.turn(overlap!.workerId);
      expect(overlapTurn.launch.model).toBe(modelId(complex));
      expect(worker(await getTeam(client, { op: "get", leadId }), check!.workerId).phase).toBe(
        "queued",
      );
      await rightRetry.finish("Second sample is ready.");
      const checkTurn = await runtime.turn(check!.workerId);
      expect(checkTurn.launch.model).toBe(modelId(unscored));
      expect(checkTurn.session.activeToolSetRequests.at(-1)).not.toContain("edit");
      expect(checkTurn.session.activeToolSetRequests.at(-1)).not.toContain("write");
      expect(checkTurn.session.activeToolSetRequests.at(-1)).not.toContain("bash");

      runtime.catalog = [unscored, unavailable];
      await client.refreshProvidersSnapshot({ providers: ["omp"] });
      await hostReject(
        lead,
        "team_dispatch",
        {
          assignments: [
            assignment("would-have-started"),
            assignment("no-score", { profileId: "auto", difficulty: "complex" }),
          ],
        },
        /no available scored Worker model/i,
      );
      expect((await getTeam(client, { op: "get", leadId })).cycle?.workers).toHaveLength(4);
      expect(
        runtime.conversations.filter(({ agentId }) => agentId === left!.workerId),
      ).toHaveLength(1);

      await overlapTurn.finish("Overlapping sample was updated after the first writer.");
      await checkTurn.finish("Verified both sample notes.");
      await lead.finish("Ready for review.");
      const review = await runtime.turn(leadId, 2);
      expect(review.prompt).toContain("Review team results.");
      expect(review.prompt).toContain("Verified both sample notes.");
      await hostResult(review, "team_finish", { summary: "Verified the sample notes and edits." });
      expect((await getTeam(client, { op: "get", leadId })).cycle?.phase).toBe("running");
      await review.finish("Verified the sample notes and edits.");
      const done = await waitForTeam(client, leadId, (view) => view.cycle?.phase === "completed");
      expect(done.cycle).toMatchObject({ summary: "Verified the sample notes and edits." });
      expect(done.cycle?.workers.map(({ phase }) => phase)).toEqual(Array(4).fill("completed"));
      expect(runtime.turns.filter((turn) => turn.agentId === right!.workerId)).toHaveLength(2);
      expect(worker(done, overlap!.workerId).modelSelection).toEqual({
        kind: "score",
        difficulty: "complex",
        score: 80,
        policy: "balanced",
      });
      const transcript = await client.fetchAgentTimeline(check!.workerId);
      expect(transcript.entries).toContainEqual(
        expect.objectContaining({
          item: expect.objectContaining({
            type: "assistant_message",
            text: "Verified both sample notes.",
          }),
        }),
      );
    } finally {
      await fixture.close();
    }
  });

  test("Continue restores the paused review and lets the user answer in the same cycle", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead({ ...manualSetup, reviewGate: true });
      const lead = await runtime.turn(leadId);
      const [draft] = await dispatch(lead, assignment("draft"));
      const summary = "Prepared the draft and saved reference material outside the checkout.";
      await (await runtime.turn(draft!.workerId)).finish(summary);
      await lead.finish("The draft is ready to review.");

      const review = await runtime.turn(leadId, 2);
      expect(review.prompt).toContain(summary);
      await review.finish("The draft is ready.");
      await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "awaiting_user");
      await getTeam(client, { op: "pause", leadId });
      const paused = await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "paused");
      expect(paused.cycle).toMatchObject({ number: 1, error: null });

      await getTeam(client, { op: "resume", leadId });
      const replay = await runtime.turn(leadId, 3);
      const context = JSON.parse(
        /^<desktop-team-context>(.+)<\/desktop-team-context>/.exec(replay.prompt)![1]!,
      );
      expect(context).toContain("The Team cycle was paused.");
      expect(context).toContain(summary);
      expect(context).toContain('"reviewGate":{"required":2,"passed":0,"state":"waiting"}');

      await hostResult(replay, "team_wait_for_user");
      await hostReject(
        replay,
        "team_dispatch",
        { assignments: [assignment("implementation")] },
        /waiting for user input/i,
      );
      await hostReject(
        replay,
        "team_followup",
        { workerId: draft!.workerId, key: "implement", assignment: "Implement the draft." },
        /waiting for user input/i,
      );
      await replay.finish("Here is the draft. May I proceed?");
      const waiting = await waitForTeam(
        client,
        leadId,
        ({ cycle }) => cycle?.phase === "awaiting_user",
      );
      expect(waiting.cycle).toMatchObject({ number: 1, error: null });

      const emit = vi.fn();
      const legacy = new TeamSession({
        getService: () => fixture.agentManager.getTeamService(),
        supportsWorkflow: () => true,
        resolveLead: async () => ({ id: leadId, archived: false, selected: true }),
        emit,
        serviceOrigin: false,
        authorizeServiceCapability: undefined,
      });
      await legacy.handle({
        type: "agent.team.request",
        requestId: "legacy",
        input: { op: "get", leadId },
      });
      expect(emit.mock.calls[0]?.[0]).toMatchObject({
        type: "agent.team.response",
        payload: { result: { team: { cycle: { number: 1, phase: "running", error: null } } } },
      });
      expect(emit.mock.calls[0]![0].payload.result.team.cycle.workers[0]).not.toHaveProperty(
        "profileName",
      );

      const response = "Revise the draft before proceeding.";
      await client.sendMessage(leadId, response);
      const collaboration = await runtime.turn(leadId, 4);
      expect(collaboration.prompt).toContain(response);
      expect(await getTeam(client, { op: "get", leadId })).toMatchObject({
        cycle: { number: 1, phase: "running", workers: [{ id: draft!.workerId }] },
      });
      await collaboration.finish("I will revise it first.");
    } finally {
      await fixture.close();
    }
  });

  test.each(["automatic", "pause intent", "different error", "unreviewed result"] as const)(
    "migrates only a legacy automatic pause on a user reply (%s)",
    async (scenario) => {
      const fixture = await createTeamFixture(models);
      const { client, runtime, agentManager } = fixture;
      try {
        const leadId = await fixture.createLead(manualSetup);
        const lead = await runtime.turn(leadId);
        const [draft] = await dispatch(lead, assignment("draft"));
        await (await runtime.turn(draft!.workerId)).finish("Prepared the draft.");
        await lead.finish("Ready for review.");
        await (await runtime.turn(leadId, 2)).finish("Tell me when the external setup is ready.");
        await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "awaiting_user");
        await agentManager.getTeamService()!.store.update(leadId, (state) => {
          const cycle = state.cycle!;
          cycle.phase = "paused";
          cycle.pauseIntent = scenario === "pause intent" ? "pause" : null;
          cycle.error =
            "The leader finished reviewing without ending the Team or requesting user input. Continue to review again, or stop the Team.";
          if (scenario === "different error") cycle.error = `Team review failed: ${cycle.error}`;
          if (scenario === "unreviewed result") cycle.reviewedRevision = 0;
          return true;
        });
        if (scenario !== "automatic") {
          await expect(client.sendMessage(leadId, "The setup is ready.")).rejects.toThrow(
            /continue or stop/i,
          );
          expect((await getTeam(client, { op: "get", leadId })).cycle?.phase).toBe("paused");
        } else {
          await client.sendMessage(leadId, "The setup is ready.");
          const resumed = await runtime.turn(leadId, 3);
          expect((await getTeam(client, { op: "get", leadId })).cycle).toMatchObject({
            number: 1,
            phase: "running",
            error: null,
            workers: [{ id: draft!.workerId, phase: "completed" }],
          });
          await resumed.finish("Which verification should run next?");
          await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "awaiting_user");
        }
      } finally {
        await fixture.close();
      }
    },
  );

  test("an omitted wait tool preserves the reviewed cycle and review gate across user replies", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead({ ...manualSetup, reviewGate: true });
      const lead = await runtime.turn(leadId);
      const [draft] = await dispatch(lead, assignment("draft"));
      await lead.finish("The Worker is preparing a draft.");
      expect((await getTeam(client, { op: "get", leadId })).cycle?.phase).toBe("running");
      await (await runtime.turn(draft!.workerId)).finish("Prepared the draft.");
      const review = await runtime.turn(leadId, 2);
      await review.finish("Open the draft and tell me which option you prefer.");
      const waiting = await waitForTeam(
        client,
        leadId,
        ({ cycle }) => cycle?.phase === "awaiting_user",
      );
      expect(waiting.cycle).toMatchObject({
        number: 1,
        error: null,
        summary: null,
        reviewGate: { required: 2, passed: 0, state: "waiting" },
        workers: [{ id: draft!.workerId, phase: "completed" }],
      });
      expect(runtime.turns.filter((turn) => turn.agentId === leadId)).toHaveLength(2);

      await client.sendMessage(leadId, "Explain the alternatives; do not implement either.");
      const explanation = await runtime.turn(leadId, 3);
      await hostReject(explanation, "team_finish", { summary: "Delivered." }, /review/i);
      await explanation.finish("Option A preserves the current layout; B changes it.");
      expect(
        (await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "awaiting_user")).cycle,
      ).toMatchObject({ number: 1, error: null, summary: null });

      await client.sendMessage(leadId, "Revise the draft for option A.");
      const revision = await runtime.turn(leadId, 4);
      await hostResult(revision, "team_followup", {
        workerId: draft!.workerId,
        key: "revise",
        assignment: "Revise for option A.",
      });
      await (await runtime.turn(draft!.workerId, 2)).finish("Revised for option A.");
      await revision.finish("The updated draft is ready for review.");
      const nextReview = await runtime.turn(leadId, 5);
      await nextReview.finish("Please inspect the revised draft.");
      expect(
        (await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "awaiting_user")).cycle,
      ).toMatchObject({
        number: 1,
        error: null,
        summary: null,
        workers: [{ id: draft!.workerId, phase: "completed" }],
      });
    } finally {
      await fixture.close();
    }
  });

  test("a failed reply after review pauses with the error and can resume the review", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime, agentManager } = fixture;
    try {
      const leadId = await fixture.createLead(manualSetup);
      const lead = await runtime.turn(leadId);
      const [draft] = await dispatch(lead, assignment("draft"));
      await lead.finish("Preparing the draft.");
      await (await runtime.turn(draft!.workerId)).finish("Prepared draft A.");
      await (await runtime.turn(leadId, 2)).finish("How should I proceed?");
      await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "awaiting_user");

      runtime.nextPromptError = new Error("Quota exhausted");
      await expect(client.sendAgentMessage(leadId, "Explain the draft.")).rejects.toThrow();
      const failed = await waitForTeam(
        client,
        leadId,
        ({ cycle }) => cycle?.error === "Quota exhausted" && cycle.phase !== "pausing",
      );
      expect(failed.cycle).toMatchObject({ number: 1, phase: "paused", summary: null });
      await vi.waitFor(() => expect(agentManager.hasInFlightRun(leadId)).toBe(false));
      await getTeam(client, { op: "resume", leadId });
      const resumed = await runtime.turn(leadId, 3);
      expect(resumed.prompt).toContain("Prepared draft A.");
      expect(resumed.prompt).toContain("Quota exhausted");
      await hostResult(resumed, "team_finish", { summary: "Checked draft A." });
      await resumed.finish("Checked draft A.");
      await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "completed");
    } finally {
      await fixture.close();
    }
  });

  test("leaving and re-entering Team isolates an unassigned cycle and its notes", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead(manualSetup, "Prepare release A.");
      const first = await runtime.turn(leadId);
      await hostResult(first, "team_notes", { action: "set", key: "target", value: "release A" });
      await first.finish("Which platform?");
      await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "ready");
      await client.setAgentFeature(leadId, "workflow_mode", "standard");
      await client.setAgentFeature(leadId, "workflow_mode", "team");
      await client.sendAgentMessage(leadId, "Inspect project B.");
      const next = await runtime.turn(leadId, 2);
      const current = await getTeam(client, { op: "get", leadId });
      expect(current.cycle).toMatchObject({ number: 2, objective: "Inspect project B." });
      expect(await hostResult(next, "team_notes", { action: "list" })).toEqual({ notes: [] });
      const history = await getTeam(client, { op: "get", leadId, cycle: 1 });
      expect(history.cycle?.objective).toBe("Prepare release A.");
      await next.finish("Which part of B?");
    } finally {
      await fixture.close();
    }
  });

  test("a pre-dispatch question without the wait tool resumes the same cycle", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead(manualSetup);
      await (await runtime.turn(leadId)).finish("Which file should the Worker inspect?");
      expect(
        (await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "ready")).cycle,
      ).toMatchObject({ number: 1, workers: [], error: null });
      await client.sendMessage(leadId, "Inspect the sample.");
      const lead = await runtime.turn(leadId, 2);
      const [assigned] = await dispatch(lead, assignment("sample"));
      await (await runtime.turn(assigned!.workerId)).finish("Inspected the sample.");
      await lead.finish("Inspection is ready.");
      const review = await runtime.turn(leadId, 3);
      await hostResult(review, "team_finish", { summary: "Inspection verified." });
      await review.finish("Inspection verified.");
      expect(
        (await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "completed")).cycle,
      ).toMatchObject({ number: 1, summary: "Inspection verified." });
    } finally {
      await fixture.close();
    }
  });

  test("a consumed user steer releases a Team wait without an extra user turn", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime, agentManager } = fixture;
    try {
      const leadId = await fixture.createLead(manualSetup);
      const lead = await runtime.turn(leadId);
      await client.setAgentTimelineSubscription([leadId]);
      await hostResult(lead, "team_wait_for_user");
      const clientMessageId = randomUUID();
      const reply = "Revise the draft instead of delivering it.";
      await expect(
        agentManager.steerAgentRun(leadId, reply, { sourceKind: "user", clientMessageId }),
      ).resolves.toMatchObject({ status: "accepted" });
      // Admission alone is not consumption: work stays held until the model receives the reply.
      await hostReject(
        lead,
        "team_dispatch",
        { assignments: [assignment("revised-draft")] },
        /waiting for user input/i,
      );
      const consumed = socketEvent(
        client,
        "agent_stream",
        ({ payload }) =>
          payload.agentId === leadId &&
          payload.event.type === "timeline" &&
          payload.event.item.type === "user_message" &&
          payload.event.item.clientMessageId === clientMessageId,
      );
      lead.session.acceptPrompt(reply, "consumed-reply", clientMessageId);
      await consumed;
      const [revision] = await dispatch(lead, assignment("revised-draft"));
      await (await runtime.turn(revision!.workerId)).finish("Draft revised, not delivered.");
      await waitForTeam(
        client,
        leadId,
        (view) => worker(view, revision!.workerId).phase === "completed",
      );
      expect(runtime.turns.filter((turn) => turn.agentId === leadId)).toEqual([lead]);
      await hostResult(lead, "team_wait_for_user");
      // A duplicate echo of that reply must not answer the next question.
      lead.session.acceptPrompt(reply, "consumed-reply", clientMessageId);
      await hostReject(
        lead,
        "team_followup",
        { workerId: revision!.workerId, key: "deliver", assignment: "Deliver the draft." },
        /waiting for user input/i,
      );
      await lead.finish("Please review the revision.");
      const waiting = await waitForTeam(
        client,
        leadId,
        ({ cycle }) => cycle?.phase === "awaiting_user",
      );
      expect(waiting.cycle?.number).toBe(1);
    } finally {
      await fixture.close();
    }
  });

  test.each(["before", "after"] as const)(
    "a live steer consumed %s a question is independent of delayed journal ID lookup",
    async (order) => {
      const fixture = await createTeamFixture(models);
      const { client, runtime } = fixture;
      try {
        const leadId = await fixture.createLead(manualSetup);
        const lead = await runtime.turn(leadId);
        const { session } = lead;
        await client.setAgentTimelineSubscription([leadId]);
        if (order === "after") await hostResult(lead, "team_wait_for_user");
        await client.sendAgentMessage(leadId, "Use draft A.", { activeTurnBehavior: "steer" });
        const clientMessageId = session.steerUserMessageOptions.at(-1)!.clientMessageId!;
        const text = session.steerRequests.at(-1)!.message;
        const lookup = Promise.withResolvers<typeof session.branchMessages>();
        session.getBranchMessages = () => lookup.promise;
        // Native steer messages have a client ID before their journal entry ID is available.
        session.emit({
          type: "message_end",
          message: { role: "user", clientMessageId, content: text },
        });
        if (order === "before") {
          await hostResult(lead, "team_wait_for_user");
          const echo = socketEvent(
            client,
            "agent_stream",
            ({ payload }) =>
              payload.agentId === leadId &&
              payload.event.type === "timeline" &&
              payload.event.item.type === "user_message" &&
              payload.event.item.clientMessageId === clientMessageId,
          );
          lookup.resolve([{ text, clientMessageId, entryId: "draft-a" }]);
          await echo;
          await hostReject(lead, "team_finish", { summary: "Done" }, /waiting for user input/i);
          await lead.finish("Publish draft A?");
          await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "awaiting_user");
        } else {
          // ID enrichment can overtake the lookup. Neither should control the wait.
          session.acceptPrompt(text, "draft-a", clientMessageId);
          await hostResult(lead, "team_finish", { summary: "Draft A selected." });
          lookup.resolve([{ text, clientMessageId, entryId: "draft-a" }]);
          await lead.finish("Draft A selected.");
          await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "completed");
        }
      } finally {
        await fixture.close();
      }
    },
  );

  test("two steers for the first question cannot release a second wait in the same turn", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead(manualSetup);
      const lead = await runtime.turn(leadId);
      await hostResult(lead, "team_wait_for_user");
      await client.sendAgentMessage(leadId, "Select A.");
      await client.sendAgentMessage(leadId, "A is the short version.");
      const [first, second] = lead.session.steerUserMessageOptions;
      lead.session.acceptPrompt("Select A.", "first", first!.clientMessageId);
      await hostResult(lead, "team_wait_for_user");
      lead.session.acceptPrompt("A is the short version.", "second", second!.clientMessageId);
      await hostReject(lead, "team_finish", { summary: "Delivered" }, /waiting for user input/i);
      await lead.finish("Should I deliver A?");
      await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "awaiting_user");
    } finally {
      await fixture.close();
    }
  });

  test("a late echo from a previous Lead turn cannot answer a new question", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime, agentManager } = fixture;
    try {
      const leadId = await fixture.createLead(manualSetup);
      const first = await runtime.turn(leadId);
      await client.setAgentTimelineSubscription([leadId]);
      await hostResult(first, "team_wait_for_user");
      const clientMessageId = randomUUID();
      const reply = "Use the first draft.";
      await expect(
        agentManager.steerAgentRun(leadId, reply, { sourceKind: "user", clientMessageId }),
      ).resolves.toMatchObject({ status: "accepted" });
      await first.finish("Which draft should I use?");
      await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "awaiting_user");

      await client.sendMessage(leadId, "Actually, use the second draft.");
      const second = await runtime.turn(leadId, 2);
      await hostResult(second, "team_wait_for_user");
      const echo = socketEvent(
        client,
        "agent_stream",
        ({ payload }) =>
          payload.agentId === leadId &&
          payload.event.type === "timeline" &&
          payload.event.item.type === "user_message" &&
          payload.event.item.clientMessageId === clientMessageId,
      );
      second.session.acceptPrompt(reply, "late-reply", clientMessageId);
      await echo;
      await hostReject(second, "team_finish", { summary: "Done." }, /waiting for user input/i);
      await second.finish("Should I publish the second draft?");
      await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "awaiting_user");
    } finally {
      await fixture.close();
    }
  });

  test("applies UTF-8 budgets to tool and user writes without truncating the original", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead(manualSetup);
      const lead = await runtime.turn(leadId);
      const [reporter] = await dispatch(lead, assignment("reporter"));
      const sender = await runtime.turn(reporter!.workerId);
      const text = "汉".repeat(2730) + "é";
      const value = "  " + text + "汉".repeat(2730);
      const message = { key: "report", to: "lead", text };
      const note = { action: "set", key: "evidence", value };
      await hostReject(
        sender,
        "team_send_message",
        { ...message, text: text + "x" },
        /text.*8193.*8192/i,
      );
      await hostReject(lead, "team_notes", { ...note, value: value + "x" }, /value.*16385.*16384/i);
      await hostResult(sender, "team_send_message", message);
      await hostResult(lead, "team_notes", note);
      expect(await client.requestAgentTeam({ op: "activity", leadId, cycle: 1 })).toMatchObject({
        activity: { messages: [{ seq: 1, text }], notes: [{ key: note.key, value }] },
      });

      const send = { op: "sendMessage", leadId, to: "lead", urgent: false, text } as const;
      const set = { op: "setNote", leadId, key: note.key, value } as const;
      await expect(client.requestAgentTeam({ ...send, text: text + "x" })).rejects.toThrow(
        /8193.*8192/,
      );
      await expect(client.requestAgentTeam({ ...set, value: value + "x" })).rejects.toThrow(
        /16385.*16384/,
      );
      await client.requestAgentTeam(send);
      await client.requestAgentTeam({ ...set, value: value.trimStart() + "  " });
      expect(await hostResult(lead, "team_read_mailbox", { after: 1 })).toMatchObject({
        messages: [{ seq: 2, senderId: "user", text }],
      });
      expect(await hostResult(sender, "team_notes", { action: "get", key: note.key })).toEqual({
        note: { key: note.key, value: value.trimStart() + "  " },
      });
    } finally {
      await fixture.close();
    }
  });

  test("resumes a full legacy mailbox, preserves retries and reserves space to wake the Lead", async () => {
    const fixture = await createTeamFixture(models);
    try {
      const leadId = await fixture.createLead(manualSetup);
      const lead = await fixture.runtime.turn(leadId);
      const [reporter] = await dispatch(lead, assignment("reporter"));
      const senderId = reporter!.workerId;
      await fixture.runtime.turn(senderId);
      await lead.finish("Collecting reports.");
      const fillTo = (count: number) =>
        fixture.agentManager.getTeamService()!.store.update(leadId, ({ cycle }) => {
          const { messages } = cycle!;
          while (messages.length < count) {
            const seq = messages.length + 1;
            messages.push({
              key: `report-${seq}`,
              seq,
              senderId: seq > TEAM_SHARED_MESSAGE_LIMIT ? "user" : senderId,
              to: "lead",
              recipients: [leadId],
              text: `Report ${seq}`,
            });
          }
          return true;
        });
      await fillTo(256);
      await fixture.restart();
      const { client, runtime } = fixture;
      await getTeam(client, { op: "resume", leadId });
      const sender = await runtime.turn(senderId);
      const retry = { key: "report-1", to: "lead", text: "Report 1" };
      const original = await hostResult(sender, "team_send_message", retry);
      expect(original).toMatchObject({ message: { seq: 1 } });
      const next = await hostResult(sender, "team_send_message", { ...retry, key: "new" });
      expect(next).toMatchObject({ message: { seq: 257 } });
      await fillTo(TEAM_SHARED_MESSAGE_LIMIT - 1);
      expect(await hostResult(sender, "team_list")).toMatchObject({
        capacity: { messages: { remaining: 1, warning: expect.any(String) } },
      });
      await hostResult(sender, "team_send_message", { ...retry, key: "last" });
      await hostReject(
        sender,
        "team_send_message",
        { ...retry, key: "full", text: "x" },
        /message quota.*1024/i,
      );
      await client.requestAgentTeam({ op: "sendMessage", leadId, to: "lead", text: "Review now." });
      const notification = await runtime.turn(leadId);
      expect(notification.prompt).toContain("Review now.");
      expect(await hostResult(notification, "team_list")).toMatchObject({
        capacity: { messages: { remaining: 0 }, userMessageReserve: TEAM_USER_MESSAGE_RESERVE - 1 },
      });
      const after = TEAM_SHARED_MESSAGE_LIMIT - TEAM_MAILBOX_PAGE_SIZE;
      const page = await hostResult<TeamActivity>(notification, "team_read_mailbox", {
        after,
        limit: 100,
      });
      expect(page.messages.map(({ seq }) => seq)).toEqual(
        Array.from({ length: TEAM_MAILBOX_PAGE_SIZE }, (_, i) => after + i + 1),
      );
      expect(page).toMatchObject({ hasMore: true, nextCursor: TEAM_SHARED_MESSAGE_LIMIT });
      expect(
        await hostResult(notification, "team_read_mailbox", { after: page.nextCursor, limit: 100 }),
      ).toMatchObject({ messages: [{ text: "Review now.", urgent: true }], hasMore: false });
      await fillTo(TEAM_CYCLE_MESSAGE_LIMIT);
      await expect(
        client.requestAgentTeam({ op: "sendMessage", leadId, to: "lead", text: "x" }),
      ).rejects.toThrow(/message quota.*1088/i);
      expect(await hostResult(sender, "team_send_message", retry)).toEqual(original);
      await hostReject(sender, "team_send_message", { ...retry, text: "x" }, /different content/i);
    } finally {
      await fixture.close();
    }
  });

  test("a full note key pool allows replacement and releases only deleted keys", async () => {
    const fixture = await createTeamFixture(models);
    try {
      const leadId = await fixture.createLead(manualSetup);
      const lead = await fixture.runtime.turn(leadId);
      await fixture.agentManager.getTeamService()!.store.update(leadId, ({ cycle }) => {
        for (let i = 0; i < TEAM_NOTE_LIMIT; i++) {
          cycle!.notes.push({ key: `key-${i}`, value: "draft" });
        }
        return true;
      });
      const note = { action: "set", key: "extra", value: "new" };
      await hostReject(lead, "team_notes", note, /note key quota.*64/i);
      await fixture.client.requestAgentTeam({ op: "setNote", leadId, key: "key-0", value: "edit" });
      expect(await hostResult(lead, "team_notes", { action: "get", key: "key-0" })).toMatchObject({
        note: { value: "edit" },
      });
      expect(await hostResult(lead, "team_list")).toMatchObject({
        capacity: { noteKeys: { remaining: 0, warning: expect.any(String) } },
      });
      await hostResult(lead, "team_notes", { action: "delete", key: "key-1" });
      expect(await hostResult(lead, "team_notes", note)).toEqual({
        note: { key: "extra", value: "new" },
      });
    } finally {
      await fixture.close();
    }
  });

  test("only members can read their own mail; native prompts belong to the user and exact Worker", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead(manualSetup);
      const lead = await runtime.turn(leadId);
      const [first, second] = await dispatch(lead, assignment("sender"), assignment("peer"));
      const sender = await runtime.turn(first!.workerId);
      const peer = await runtime.turn(second!.workerId);
      const message = { key: "private", to: "lead", text: "The first sample is ready for you." };
      const sent = await hostResult(sender, "team_send_message", { ...message, urgent: null });
      expect(await hostResult(sender, "team_send_message", message)).toEqual(sent);
      await hostReject(
        sender,
        "team_send_message",
        { ...message, text: "Changed text" },
        /already used with different content/i,
      );
      await hostResult(sender, "team_send_message", {
        key: "broadcast",
        to: "all",
        text: "Both samples use plain text.",
      });
      await hostResult(peer, "team_notes", {
        action: "set",
        key: "format",
        value: "One note per line.",
      });
      const mailbox = await hostResult<Pick<TeamActivity, "messages" | "nextCursor" | "hasMore">>(
        lead,
        "team_read_mailbox",
        { limit: 1 },
      );
      expect(mailbox).toMatchObject({
        hasMore: true,
        messages: [{ text: message.text, senderId: first!.workerId, recipients: [leadId] }],
      });
      expect(
        await hostResult(lead, "team_read_mailbox", { after: mailbox.nextCursor }),
      ).toMatchObject({
        hasMore: false,
        messages: [
          { text: "Both samples use plain text.", recipients: [leadId, second!.workerId] },
        ],
      });
      expect(await hostResult(peer, "team_read_mailbox")).toMatchObject({
        messages: [{ text: "Both samples use plain text." }],
      });
      expect(await hostResult(sender, "team_read_mailbox")).toMatchObject({ messages: [] });
      expect(await hostResult(lead, "team_notes", { action: "list" })).toEqual({
        notes: [{ key: "format", value: "One note per line." }],
      });
      expect(await hostResult(sender, "team_notes", { action: "get", key: "format" })).toEqual({
        note: { key: "format", value: "One note per line." },
      });
      const activity = await client.requestAgentTeam({ op: "activity", leadId, cycle: 1 });
      expect(activity).toMatchObject({
        kind: "activity",
        activity: {
          messages: [{ text: message.text }, { text: "Both samples use plain text." }],
          notes: [{ key: "format" }],
        },
      });
      expect(runtime.turns.map(({ agentId }) => agentId).sort()).toEqual(
        [leadId, first!.workerId, second!.workerId].sort(),
      );
      const beforeLeadSettled = await waitForTeam(client, leadId, allWorkersRunning);

      const leadTools = lead.session.hostToolSetRequests.flat().map(({ name }) => name);
      expect(leadTools).toContain("team_list");
      expect(leadTools).not.toContain("team_list_approvals");
      expect(leadTools).not.toContain("team_resolve_approval");
      await lead.finish("Workers are handling the sample notes.");
      // A native prompt must not wake an idle Team leader.
      await waitForTeam(client, leadId, (view) => view.revision > beforeLeadSettled.revision);
      const workerId = first!.workerId;
      const denied = randomUUID();
      const allowed = randomUUID();
      const command = "printf 'sample'\n\nprintf 'note'\n";
      for (const [id, behavior] of [
        [denied, "deny"],
        [allowed, "allow"],
      ] as const) {
        const permission = socketEvent(
          client,
          "agent_permission_request",
          ({ payload }) => payload.request.id === id,
        );
        const title = requestNativeApproval(sender, id, command);
        expect((await permission).payload).toMatchObject({
          agentId: workerId,
          request: {
            id,
            kind: "tool",
            detail: { type: "shell", command },
            metadata: { toolApproval: "omp_rpc_ui_tool_approval", approvalPrompt: title },
            actions: [
              { id: "deny", behavior: "deny" },
              { id: "approve", behavior: "allow" },
            ],
          },
        });
        await waitForTeam(
          client,
          leadId,
          (view) => worker(view, workerId).approvalStage === "human",
        );
        expect(await rejectedPermission(client, second!.workerId, id)).toMatch(
          /not awaiting a decision from the user/i,
        );
        expect(
          await rejectedPermission(client, workerId, id, {
            behavior: "allow",
            selectedActionId: "allow_always",
          }),
        ).toMatch(/limited to this call/i);
        expect(sender.session.extensionUiResponses.some((entry) => entry.id === id)).toBe(false);
        await client.respondToPermissionAndWait(workerId, id, { behavior });
        expect(await rejectedPermission(client, workerId, id)).toMatch(
          /not awaiting a decision from the user/i,
        );
        await waitForTeam(client, leadId, (view) => worker(view, workerId).approvalStage === null);
      }

      const ask = randomUUID();
      const asked = socketEvent(
        client,
        "agent_permission_request",
        ({ payload }) => payload.request.id === ask,
      );
      sender.session.emit({
        type: "extension_ui_request",
        method: "ask",
        id: ask,
        questions: [
          {
            id: "first",
            header: "Choice",
            question: "Which example?",
            options: [{ label: "A, B" }],
          },
          { id: "second", header: "Choice", question: "Any note?", options: [{ label: "None" }] },
        ],
      });
      expect((await asked).payload).toMatchObject({
        agentId: workerId,
        request: { id: ask, kind: "question" },
      });
      expect(
        await rejectedPermission(client, workerId, ask, {
          behavior: "allow",
          updatedInput: { answers: [] },
        }),
      ).toMatch(/requires an answer for every question/i);
      expect(sender.session.extensionUiResponses).toEqual([
        { id: denied, response: { value: "Deny" } },
        { id: allowed, response: { value: "Approve" } },
      ]);
      const answers = [
        { id: "first", selectedOptions: ["A, B"] },
        { id: "second", selectedOptions: [], customInput: "Keep the native note." },
      ];
      await client.respondToPermissionAndWait(workerId, ask, {
        behavior: "allow",
        updatedInput: { answers },
      });
      expect(sender.session.extensionUiResponses.at(-1)).toEqual({
        id: ask,
        response: { answers },
      });
      expect(peer.session.extensionUiResponses).toEqual([]);
      expect(runtime.turns.filter(({ agentId }) => agentId === leadId)).toEqual([lead]);
    } finally {
      await fixture.close();
    }
  });

  test("pushes workspace approval status for a Worker while the Team lead is idle", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead(manualSetup);
      const lead = await runtime.turn(leadId);
      const [assignmentResult] = await dispatch(lead, assignment("status"));
      const workerId = assignmentResult!.workerId;
      const member = await runtime.turn(workerId);
      const workspaceId = (await client.fetchAgent(leadId))?.agent.workspaceId;
      if (!workspaceId) throw new Error("Team lead is missing its workspace");

      await lead.finish("The worker is handling the sample.");
      const expectIdleLead = async () => {
        expect((await client.fetchAgent(leadId))?.agent).toMatchObject({
          status: "idle",
          activeTurn: null,
          pendingPermissions: [],
        });
      };
      await vi.waitFor(expectIdleLead);
      const initial = await client.fetchWorkspaces({ subscribe: {} });
      expect(initial.entries.find(({ id }) => id === workspaceId)?.status).toBe("running");

      const workspaceStatus = (status: "needs_input" | "running") =>
        socketEvent(
          client,
          "workspace_update",
          ({ payload }) =>
            payload.kind === "upsert" &&
            payload.workspace.id === workspaceId &&
            payload.workspace.status === status,
        );
      const requestId = randomUUID();
      const awaitingApproval = workspaceStatus("needs_input");
      requestNativeApproval(member, requestId, "printf 'sample'");
      await awaitingApproval;
      await expectIdleLead();
      expect((await client.fetchAgent(workerId))?.agent.pendingPermissions).toMatchObject([
        { id: requestId },
      ]);

      await Promise.all([
        workspaceStatus("running"),
        client.respondToPermissionAndWait(workerId, requestId, { behavior: "deny" }),
      ]);
    } finally {
      await fixture.close();
    }
  });

  test("pauses, resumes and stops a Team lead without extension commands", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead(manualSetup);
      const lead = await runtime.turn(leadId);
      const unavailable = async () => {
        throw new Error("OMP background-process bridge is not ready or recovery is unavailable");
      };
      Object.assign(lead.session, {
        listBackgroundJobs: unavailable,
        stopAllBackgroundJobs: unavailable,
      });
      const [assigned] = await dispatch(lead, assignment("sample"));
      await (await runtime.turn(assigned!.workerId)).finish("Sample verified.");
      await lead.finish("Review the sample.");
      await runtime.turn(leadId, 2);

      const completed = { id: assigned!.workerId, phase: "completed" };
      const paused = await getTeam(client, { op: "pause", leadId });
      expect(paused.cycle).toMatchObject({
        number: 1, phase: "paused", error: null, workers: [completed],
      });
      await getTeam(client, { op: "resume", leadId });
      const resumed = await runtime.turn(leadId, 3);
      expect(resumed.session).toBe(lead.session);
      const stopped = await getTeam(client, { op: "stop", leadId });
      expect(stopped.cycle).toMatchObject({
        number: 1, phase: "stopped", error: null, workers: [completed],
      });
    } finally {
      await fixture.close();
    }
  });

  test("a refused stop retains the run and its write reservation until a retry succeeds", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      // Toggle injection after the daemon binds TCP so the real config hook sets its MCP base URL.
      await client.patchDaemonConfig({ mcp: { injectIntoAgents: false } });
      const { config } = await client.patchDaemonConfig({ mcp: { injectIntoAgents: true } });
      expect(config.mcp).toMatchObject({ enabled: true, injectIntoAgents: true });

      const leadId = await fixture.createLead(manualSetup);
      const lead = await runtime.turn(leadId);
      expect(lead.session.activeToolSetRequests.at(-1)).toContain("team_dispatch");
      const [active, waiting] = await dispatch(
        lead,
        assignment("writer", { files: ["drafts"] }),
        assignment("same-path", { files: ["drafts/a.txt"] }),
      );
      const activeTurn = await runtime.turn(active!.workerId);
      await waitForTeam(
        client,
        leadId,
        (view) => worker(view, active!.workerId).phase === "running",
      );
      // A real Team Worker exposes the transport but never loads this extension.
      const unrecoverableBridge = async () => {
        throw new Error("OMP background-process bridge is not ready or recovery is unavailable");
      };
      Object.assign(activeTurn.session, {
        listBackgroundJobs: unrecoverableBridge,
        stopAllBackgroundJobs: unrecoverableBridge,
      });
      const requestId = randomUUID();
      const approval = socketEvent(
        client,
        "agent_permission_request",
        ({ payload }) => payload.agentId === active!.workerId && payload.request.id === requestId,
      );
      requestNativeApproval(activeTurn, requestId, "printf 'sample'");
      await approval;
      activeTurn.session.abortError = new Error("Native runtime refused cancellation");
      await expect(client.requestAgentTeam({ op: "stop", leadId })).rejects.toThrow(
        /cancellation was not acknowledged/i,
      );
      const refusal = await getTeam(client, { op: "get", leadId });
      expect(refusal.cycle).toMatchObject({
        phase: "pausing",
        error: expect.stringMatching(/not acknowledged/i),
      });
      expect(worker(refusal, active!.workerId).phase).toBe("running");
      expect(worker(refusal, waiting!.workerId)).toMatchObject({
        phase: "queued",
        waitingReason: expect.stringContaining(active!.workerId),
      });
      await expect(client.requestAgentTeam({ op: "resume", leadId })).rejects.toThrow(
        /cannot resume|not paused or interrupted/i,
      );
      await expect(client.setAgentFeature(leadId, "workflow_mode", "standard")).rejects.toThrow(
        /Team|active/i,
      );
      await expect(client.sendAgentMessage(active!.workerId, "Bypass the team")).rejects.toThrow(
        /Team Worker/i,
      );
      activeTurn.session.abortError = null;
      const stopped = await getTeam(client, { op: "stop", leadId });
      expect(stopped.cycle?.phase).toBe("stopped");
      expect(stopped.cycle?.workers.map(({ phase }) => phase)).toEqual(["canceled", "canceled"]);
      expect(stopped.cycle?.workers.map(({ approvalStage }) => approvalStage)).toEqual([
        null,
        null,
      ]);
      expect(runtime.conversations.map(({ agentId }) => agentId)).not.toContain(waiting!.workerId);
      expect(await rejectedPermission(client, active!.workerId, requestId)).toMatch(
        /not awaiting a decision from the user/i,
      );
      expect(activeTurn.session.extensionUiResponses).toEqual([]);
      await client.setAgentFeature(leadId, "workflow_mode", "standard");
      await client.sendAgentMessage(leadId, "Continue as an ordinary chat.");
      const ordinary = await runtime.turn(leadId, 2);
      expect(ordinary.session).toBe(lead.session);
      expect(ordinary.session.state.sessionFile).toBe(lead.session.state.sessionFile);
      expect(ordinary.session.hostToolSetRequests.at(-1)).toContainEqual(
        expect.objectContaining({ name: "list_agents" }),
      );
      expect(await hostResult(ordinary, "list_agents")).toMatchObject({
        agents: expect.arrayContaining([expect.objectContaining({ id: leadId, provider: "omp" })]),
      });
      await ordinary.finish("Ordinary chat result.");
      expect((await getTeam(client, { op: "get", leadId })).cycle?.phase).toBe("stopped");
    } finally {
      await fixture.close();
    }
  });

  test.each([false, true])(
    "switches away after a leader failure before dispatch (legacy paused state: %s)",
    async (legacy) => {
      const fixture = await createTeamFixture(models);
      try {
        const failure = "Desktop Team tool registry is not ready";
        fixture.runtime.nextPromptError = new Error(failure);
        const leadId = await fixture.createLead(manualSetup);
        await waitForTeam(
          fixture.client,
          leadId,
          ({ cycle }) => cycle?.error === failure && cycle.phase !== "pausing",
        );
        if (legacy) {
          // Older daemons saved this exact failure as a paused cycle with no Workers.
          await new TeamStore(fixture.paseoHome).update(leadId, ({ cycle }) => {
            if (!cycle) throw new Error("Expected the failed Team cycle to be persisted");
            cycle.phase = "paused";
            return true;
          });
          await fixture.restart();
        }
        const { client, runtime } = fixture;
        await client.setAgentFeature(leadId, "workflow_mode", "standard");
        await client.sendAgentMessage(leadId, "Continue without Team.");
        const ordinary = await runtime.turn(leadId);
        expect(ordinary.prompt).not.toContain("team_dispatch");
        await ordinary.finish("Continued in the original conversation.");
        expect((await getTeam(client, { op: "get", leadId })).cycle).toMatchObject({
          phase: "ready",
          error: failure,
          workers: [],
        });
      } finally {
        await fixture.close();
      }
    },
  );

  test.each([
    { explicitPause: true, restoredPhase: "paused" },
    { explicitPause: false, restoredPhase: "interrupted" },
  ])(
    "restart restores $restoredPhase without work; only Resume opens the original worker",
    async ({ explicitPause, restoredPhase }) => {
      const fixture = await createTeamFixture(models);
      try {
        const originalClient = fixture.client;
        const leadId = await fixture.createLead({
          ...manualSetup,
          workers: [
            ...manualSetup.workers,
            { id: randomUUID(), name: "Scored worker", modelId: modelId(complex) },
          ],
          modelRouting: "score",
        });
        const lead = await fixture.runtime.turn(leadId);
        const [complete, active] = await dispatch(
          lead,
          assignment("done"),
          assignment("resume", { profileId: "auto", difficulty: "complex" }),
        );
        const completeTurn = await fixture.runtime.turn(complete!.workerId);
        const firstAttempt = await fixture.runtime.turn(active!.workerId);
        await completeTurn.finish("Already finished; do not repeat.");
        await waitForTeam(
          originalClient,
          leadId,
          (view) => worker(view, complete!.workerId).phase === "completed",
        );
        const oldRequest = randomUUID();
        const approval = socketEvent(
          originalClient,
          "agent_permission_request",
          ({ payload }) => payload.request.id === oldRequest,
        );
        const command = "printf 'sample'";
        requestNativeApproval(firstAttempt, oldRequest, command);
        await approval;
        const before = await getTeam(originalClient, { op: "get", leadId });
        expect(worker(before, active!.workerId)).toMatchObject({
          phase: "running",
          approvalStage: "human",
        });
        const reconnected = await fixture.reconnect();
        try {
          await originalClient.close();
          const watching = await getTeam(reconnected, { op: "watch", leadId });
          expect(watching.revision).toBe(before.revision);
          expect(worker(watching, active!.workerId).phase).toBe("running");
          if (explicitPause) {
            const paused = await getTeam(reconnected, { op: "pause", leadId });
            expect(paused.cycle?.phase).toBe("paused");
            expect(worker(paused, active!.workerId)).toMatchObject({
              phase: "interrupted",
              approvalStage: null,
            });
            expect(await rejectedPermission(reconnected, active!.workerId, oldRequest)).toMatch(
              /not awaiting a decision from the user/i,
            );
          }
        } finally {
          await reconnected.close();
        }

        const file = firstAttempt.session.state.sessionFile;
        const changedModels = models.map((model) => ({
          ...model,
          int: model.id === standard.id ? 90 : model.int,
        }));
        await fixture.restart(changedModels);
        const { client, runtime } = fixture;
        const restored = await getTeam(client, { op: "watch", leadId });
        expect(restored.revision).toBeGreaterThan(before.revision);
        expect(restored.cycle?.phase).toBe(restoredPhase);
        expect(worker(restored, complete!.workerId)).toMatchObject({
          phase: "completed",
          summary: "Already finished; do not repeat.",
        });
        expect(worker(restored, active!.workerId)).toMatchObject({
          phase: "interrupted",
          approvalStage: null,
          modelId: modelId(complex),
          modelSelection: { kind: "score", difficulty: "complex", score: 80 },
        });
        expect(runtime.conversations).toEqual([]);
        expect(runtime.turns).toEqual([]);
        await expect(
          client.sendAgentMessage(leadId, "This is not a resume action."),
        ).rejects.toThrow(/Team|resume|continue/i);
        expect(runtime.turns).toEqual([]);

        await getTeam(client, { op: "resume", leadId });
        const retry = await runtime.turn(active!.workerId);
        expect(retry.launch.session).toBe(file);
        expect(retry.launch.model).toBe(modelId(complex));
        expect(retry.prompt).toContain("Previous side effects were not rolled back");
        expect(runtime.conversations.map(({ agentId }) => agentId)).not.toContain(
          complete!.workerId,
        );
        const freshRequest = randomUUID();
        const freshApproval = socketEvent(
          client,
          "agent_permission_request",
          ({ payload }) => payload.request.id === freshRequest,
        );
        requestNativeApproval(retry, freshRequest, command);
        await freshApproval;
        expect(await rejectedPermission(client, active!.workerId, oldRequest)).toMatch(
          /not awaiting a decision from the user/i,
        );
        expect(retry.session.extensionUiResponses).toEqual([]);
        await client.respondToPermissionAndWait(active!.workerId, freshRequest, {
          behavior: "allow",
        });
        expect(retry.session.extensionUiResponses).toEqual([
          { id: freshRequest, response: { value: "Approve" } },
        ]);
        await retry.finish("Resumed the unfinished sample.");
        const review = await runtime.turn(leadId);
        expect(review.prompt).toContain(
          explicitPause ? "The Team cycle was paused." : "The Team cycle was interrupted.",
        );
        await hostResult(review, "team_finish", { summary: "Samples verified after restart." });
        await review.finish("Samples verified after restart.");
        const finished = await waitForTeam(
          client,
          leadId,
          (view) => view.cycle?.phase === "completed",
        );
        expect(finished.cycle?.workers.map(({ summary }) => summary)).toEqual([
          "Already finished; do not repeat.",
          "Resumed the unfinished sample.",
        ]);
        expect(runtime.turns.filter(({ agentId }) => agentId === active!.workerId)).toHaveLength(1);
      } finally {
        await fixture.close();
      }
    },
  );

  test("requires two independent passing focuses on the current delivery and blocks completion after a veto", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead({ ...manualSetup, reviewGate: true });
      const lead = await runtime.turn(leadId);
      const finish = (turn: NativeTurn) =>
        hostResult(turn, "team_finish", { summary: "Implementation independently verified." });
      await hostReject(lead, "team_finish", { summary: "No reviews" }, /2 distinct passing/i);
      const reviewer = (key: string, reviewFocus: string) =>
        assignment(key, { role: "reviewer", reviewFocus, files: [] });
      const [implementation, accuracy, duplicate, regression] = await dispatch(
        lead,
        assignment("implementation"),
        reviewer("accuracy", "Correctness"),
        reviewer("duplicate", "correctness"),
        reviewer("regression", "Regression risk"),
      );
      const writer = await runtime.turn(implementation!.workerId);
      await hostReject(
        writer,
        "team_submit_review",
        { verdict: "pass", evidence: "Self review" },
        /not registered/i,
      );
      const queued = await getTeam(client, { op: "get", leadId });
      expect(worker(queued, accuracy!.workerId)).toMatchObject({
        phase: "queued",
        waitingReason: expect.stringContaining("implementation"),
      });
      await lead.finish("Waiting for implementation and independent review.");
      await writer.finish("Implemented the change.");
      const submit = async (id: string, verdict: "pass" | "block", attempt = 1) => {
        const review = await runtime.turn(id, attempt);
        const evidence =
          verdict === "pass" ? "Verified the relevant fixture." : "A fixture still regresses.";
        await hostResult(review, "team_submit_review", { verdict, evidence });
        await review.finish(evidence);
      };
      const audit = await runtime.turn(accuracy!.workerId);
      expect(audit.prompt).toContain("You cannot write or execute commands");
      await hostReject(
        audit,
        "team_dispatch",
        { assignments: [assignment("review-child")] },
        /not registered/i,
      );
      await submit(accuracy!.workerId, "pass");
      await submit(duplicate!.workerId, "pass");
      await submit(regression!.workerId, "block");
      const gateTurn = await runtime.turn(leadId, 2);
      expect((await getTeam(client, { op: "get", leadId })).cycle?.reviewGate).toEqual({
        required: 2,
        passed: 1,
        state: "blocked",
      });
      await hostReject(gateTurn, "team_finish", { summary: "Ignore veto" }, /blocking findings/i);
      await hostReject(
        gateTurn,
        "team_followup",
        {
          workerId: regression!.workerId,
          key: "ignore-veto",
          assignment: "Submit again.",
        },
        /before retrying/i,
      );
      await hostResult(gateTurn, "team_followup", {
        workerId: implementation!.workerId,
        key: "rework",
        assignment: "Fix the regression.",
      });
      for (const id of [accuracy!.workerId, regression!.workerId]) {
        await hostResult(gateTurn, "team_followup", {
          workerId: id,
          key: "recheck",
          assignment: "Audit the revised delivery.",
        });
      }
      const revised = await getTeam(client, { op: "get", leadId });
      expect(revised.cycle?.reviewGate?.passed).toBe(0);
      expect(worker(revised, duplicate!.workerId).reviewReport).toBeNull();
      await gateTurn.finish("Rework and review scheduled.");
      await (await runtime.turn(implementation!.workerId, 2)).finish("Fixed the regression.");
      await submit(accuracy!.workerId, "pass", 2);
      await submit(regression!.workerId, "pass", 2);
      const finalTurn = await runtime.turn(leadId, 3);
      await finish(finalTurn);
      await finalTurn.finish("Implementation independently verified.");
      const done = await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "completed");
      expect(done.cycle?.reviewGate).toEqual({ required: 2, passed: 2, state: "passed" });
    } finally {
      await fixture.close();
    }
  });

  test("delegates one layer within scope and resumes both original sessions after restart", async () => {
    const fixture = await createTeamFixture(models);
    try {
      const leadId = await fixture.createLead(manualSetup);
      const lead = await fixture.runtime.turn(leadId);
      const [owner, unrelated] = await dispatch(
        lead,
        assignment("parent", { files: ["src"] }),
        assignment("unrelated", { files: ["src"] }),
      );
      const parent = await fixture.runtime.turn(owner!.workerId);
      const parentFile = parent.session.state.sessionFile;
      await hostReject(
        parent,
        "team_dispatch",
        {
          assignments: [assignment("outside", { files: ["src-other/main.ts"] })],
        },
        /parent.*scope/i,
      );
      await hostReject(
        parent,
        "team_dispatch",
        {
          assignments: [assignment("wrong-case", { files: ["SRC/api.ts"] })],
        },
        /parent.*scope/i,
      );
      const [child] = await dispatch(parent, assignment("delegate", { files: ["src/api.ts"] }));
      const checkpoint = {
        summary: "Designed the request flow.",
        nextSteps: "Integrate the helper.",
        blocker: null,
      };
      await hostResult(parent, "team_checkpoint", checkpoint);
      await hostReject(
        parent,
        "team_cancel_worker",
        { workerId: unrelated!.workerId },
        /own delegated/i,
      );
      await parent.finish("Handed off the helper; will integrate once it is ready.");
      await lead.finish("Waiting for the parent and its delegated task.");
      const delegated = await fixture.runtime.turn(child!.workerId);
      const childFile = delegated.session.state.sessionFile;
      await hostReject(
        delegated,
        "team_dispatch",
        {
          assignments: [assignment("too-deep", { files: ["src/api.ts"] })],
        },
        /not registered/i,
      );
      const childCheckpoint = {
        summary: "Located the API contract.",
        nextSteps: "Finish the helper.",
        blocker: null,
      };
      await hostResult(delegated, "team_checkpoint", childCheckpoint);
      const waiting = await getTeam(fixture.client, { op: "get", leadId });
      expect(worker(waiting, owner!.workerId)).toMatchObject({
        phase: "waiting_children",
        checkpoint,
      });
      expect(worker(waiting, child!.workerId)).toMatchObject({
        phase: "running",
        parentWorkerId: owner!.workerId,
        checkpoint: childCheckpoint,
      });
      expect(worker(waiting, unrelated!.workerId)).toMatchObject({ phase: "queued" });
      await fixture.restart();
      const { client, runtime } = fixture;
      const interrupted = await getTeam(client, { op: "watch", leadId });
      expect(interrupted.cycle?.phase).toBe("interrupted");
      expect(worker(interrupted, child!.workerId)).toMatchObject({
        phase: "interrupted",
        checkpoint: childCheckpoint,
      });
      await getTeam(client, { op: "resume", leadId });
      const childRetry = await runtime.turn(child!.workerId);
      expect(childRetry.launch.session).toBe(childFile);
      expect(childRetry.prompt).toContain(childCheckpoint.summary);
      await childRetry.finish("Helper verified in the delegated job.");
      const parentRetry = await runtime.turn(owner!.workerId);
      expect(parentRetry.launch.session).toBe(parentFile);
      expect(parentRetry.prompt).toContain("Helper verified in the delegated job.");
      expect(parentRetry.prompt).toContain(checkpoint.summary);
      await parentRetry.finish("Integrated and verified the helper.");
      await (
        await runtime.turn(unrelated!.workerId)
      ).finish("Ran after the parent's write scope was released.");
      const review = await runtime.turn(leadId);
      await hostResult(review, "team_finish", { summary: "Integrated and verified." });
      await review.finish("Integrated and verified.");
      await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "completed");
    } finally {
      await fixture.close();
    }
  });

  test("stops a running delegated Worker after restart even when its waiting parent has no loaded runtime", async () => {
    const fixture = await createTeamFixture(models);
    try {
      const leadId = await fixture.createLead(manualSetup);
      const lead = await fixture.runtime.turn(leadId);
      const [owner] = await dispatch(lead, assignment("owner", { files: ["src"] }));
      const parent = await fixture.runtime.turn(owner!.workerId);
      const [child] = await dispatch(parent, assignment("child", { files: ["src/file.ts"] }));
      await parent.finish("Waiting for the child.");
      await lead.finish("Waiting for results.");
      await fixture.runtime.turn(child!.workerId);
      await fixture.restart();
      const { client, runtime } = fixture;
      await getTeam(client, { op: "resume", leadId });
      const activeChild = await runtime.turn(child!.workerId);
      expect(runtime.conversations.map(({ agentId }) => agentId)).not.toContain(owner!.workerId);
      const stopped = await getTeam(client, { op: "stop", leadId });
      expect(stopped.cycle?.phase).toBe("stopped");
      expect(stopped.cycle?.workers.map(({ phase }) => phase)).toEqual(["canceled", "canceled"]);
      expect(activeChild.session.abortAndRestoreQueueRequested).toBe(true);
      await client.setAgentFeature(leadId, "workflow_mode", "standard");
      await client.sendAgentMessage(leadId, "Continue without Team.");
      const ordinary = await runtime.turn(leadId);
      await ordinary.finish("Continued in Standard.");
    } finally {
      await fixture.close();
    }
  });

  test("wakes an idle leader for urgent mail and direct failure without interrupting another Worker", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead(manualSetup);
      const lead = await runtime.turn(leadId);
      const [sender, other] = await dispatch(lead, assignment("sender"), assignment("healthy"));
      const first = await runtime.turn(sender!.workerId);
      const healthy = await runtime.turn(other!.workerId);
      await hostResult(first, "team_send_message", {
        key: "normal",
        to: "lead",
        text: "Routine note.",
      });
      const urgent = {
        key: "urgent",
        to: "lead",
        text: "This assumption needs checking.",
        urgent: true,
      };
      await hostResult(first, "team_send_message", urgent);
      await hostResult(first, "team_send_message", urgent);
      expect(lead.session.abortAndRestoreQueueRequested).toBe(false);
      await lead.finish("Waiting for results.");
      const notification = await runtime.turn(leadId, 2);
      expect(notification.prompt).toContain("Review urgent Team activity.");
      expect(notification.prompt).toContain(urgent.text);
      expect(notification.prompt).not.toContain("Routine note.");
      expect(healthy.session.abortAndRestoreQueueRequested).toBe(false);
      first.session.finishTurn({
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: "Fixture Worker failed.",
      });
      await waitForTeam(
        client,
        leadId,
        (view) => worker(view, sender!.workerId).phase === "failed",
      );
      await notification.finish("Read the urgent message.");
      const failureNotice = await runtime.turn(leadId, 3);
      expect(failureNotice.prompt).toContain("Fixture Worker failed.");
      expect(failureNotice.prompt).not.toContain(urgent.text);
      expect(healthy.session.abortAndRestoreQueueRequested).toBe(false);
      expect(worker(await getTeam(client, { op: "get", leadId }), other!.workerId).phase).toBe(
        "running",
      );
      await failureNotice.finish("The other Worker can continue.");
      await healthy.finish("Healthy Worker completed.");
      const results = await runtime.turn(leadId, 4);
      await hostResult(results, "team_finish", { summary: "Reviewed both outcomes." });
      await results.finish("Reviewed both outcomes.");
      await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "completed");
    } finally {
      await fixture.close();
    }
  });

  test("retires settled Antigravity Workers and restores the same session on follow-up", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime, antigravity, agentManager } = fixture;
    const profileId = "00000000-0000-4000-8000-000000000032";
    try {
      const model = "gemini-4-neon";
      vi.spyOn(antigravity, "fetchCatalog").mockResolvedValue({
        models: [{ provider: "antigravity", id: model, label: model, isDefault: true }],
        modes: [],
        defaultModeId: null,
      });
      const leadId = await fixture.createLead({
        workers: [{ id: profileId, name: "Antigravity", provider: "antigravity", modelId: null }],
        modelRouting: "manual",
      });
      const lead = await runtime.turn(leadId);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const [{ workerId }] = await dispatch(lead, { ...assignment("agy"), profileId });
      const first = await antigravity.turn(workerId);
      const sessionId = agentManager.getAgent(workerId)?.persistence?.sessionId;
      expect(sessionId).toBeDefined();

      await vi.advanceTimersByTimeAsync(31_000);
      expect(agentManager.getAgent(workerId)?.lifecycle).toBe("running");
      await first.finish("First attempt delivered.");
      const settled = await waitForTeam(
        client,
        leadId,
        (view) => worker(view, workerId).phase === "completed",
      );
      expect(worker(settled, workerId).modelId).toBe(model);
      await vi.advanceTimersByTimeAsync(31_000);
      await agentManager.flush();
      expect(agentManager.getAgent(workerId)).toBeNull();
      const timeline = await client.fetchAgentTimeline(workerId, { direction: "tail" });
      expect(timeline.entries.map(({ item }) => item)).toContainEqual({
        type: "assistant_message",
        text: "First attempt delivered.",
      });
      expect(agentManager.getAgent(workerId)).toBeNull();

      await hostResult(lead, "team_followup", {
        workerId,
        key: "verify-delivery",
        assignment: "Verify the delivery.",
      });
      const second = await antigravity.turn(workerId, 2);
      expect(second.config.model).toBe(model);
      expect(agentManager.getAgent(workerId)?.persistence?.sessionId).toBe(sessionId);
      expect(second.prompt).toContain("Verify the delivery.");
      await getTeam(client, { op: "cancelWorker", leadId, workerId });
      await vi.advanceTimersByTimeAsync(31_000);
      await agentManager.flush();
      expect(agentManager.getAgent(workerId)).toBeNull();
    } finally {
      vi.useRealTimers();
      await fixture.close();
    }
  });

  test("dispatches mixed OMP and Antigravity Workers with exact Antigravity approval forwarding", async () => {
    const fixture = await createTeamFixture(models, { antigravityAvailable: true });
    const { client, runtime, antigravity } = fixture;
    const ompProfileId = "00000000-0000-4000-8000-000000000031";
    const agyProfileId = "00000000-0000-4000-8000-000000000032";
    try {
      const mixedSetup: TeamSetup = {
        workers: [
          { id: ompProfileId, name: "GPT Worker", provider: "omp", modelId: modelId(models[1]!) },
          {
            id: agyProfileId,
            name: "Antigravity Worker",
            provider: "antigravity",
            modelId: null,
            thinkingOptionId: "high",
          },
        ],
        modelRouting: "manual",
      };
      const leadId = await fixture.createLead(mixedSetup);
      const lead = await runtime.turn(leadId);

      // Add a shared note before dispatching so Antigravity receives it in its brief.
      const noteActivity = await client.requestAgentTeam({
        op: "setNote",
        leadId,
        key: "style-guide",
        value: "Prefer minimal diffs.",
      });
      expect(noteActivity.kind).toBe("activity");

      const [ompWorker, agyWorker] = await dispatch(
        lead,
        { ...assignment("gpt-part"), profileId: ompProfileId, files: ["src/a.ts"] },
        { ...assignment("agy-part"), profileId: agyProfileId, files: ["src/b.ts"] },
      );
      await lead.finish("Dispatched both OMP and Antigravity workers.");

      const ompTurn = await runtime.turn(ompWorker!.workerId);
      const agyTurn = await antigravity.turn(agyWorker!.workerId);
      expect(agyTurn.config.provider).toBe("antigravity");
      expect(agyTurn.config.thinkingOptionId).toBe("high");
      expect(agyTurn.prompt).toContain("Prefer minimal diffs.");
      expect(agyTurn.prompt).toContain("src/b.ts");

      const permId = "agy-perm-1";
      const permEvent = socketEvent(
        client,
        "agent_permission_request",
        ({ payload }) => payload.agentId === agyWorker!.workerId && payload.request.id === permId,
      );
      await waitForTeam(
        client,
        leadId,
        (view) => worker(view, agyWorker!.workerId).phase === "running",
      );
      const permDecision = agyTurn.requestToolPermission(permId, "echo hello");
      await permEvent;
      await waitForTeam(
        client,
        leadId,
        (view) => worker(view, agyWorker!.workerId).approvalStage === "human",
      );

      await client.respondToPermissionAndWait(agyWorker!.workerId, permId, {
        behavior: "allow",
        selectedActionId: "allow-once",
      });
      expect(await permDecision).toEqual({ behavior: "allow", selectedActionId: "allow-once" });

      await ompTurn.finish("GPT worker finished src/a.ts.");
      await agyTurn.finish("Antigravity worker finished src/b.ts.");

      const review = await runtime.turn(leadId, 2);
      expect(review.prompt).toContain("GPT worker finished src/a.ts.");
      expect(review.prompt).toContain("Antigravity worker finished src/b.ts.");
      const view = await getTeam(client, { op: "get", leadId, includeAssignments: true });
      expect(worker(view, agyWorker!.workerId)).toMatchObject({
        provider: "antigravity",
        files: ["src/b.ts"],
        readOnly: false,
      });
      await hostResult(review, "team_finish", { summary: "Merged mixed OMP + agy work." });
      await review.finish("Merged mixed OMP + agy work.");
      await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "completed");
    } finally {
      await fixture.close();
    }
  });

  test("supports human channel messages, shared notes, and mid-cycle instructions to an idle leader", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead(manualSetup);
      const lead = await runtime.turn(leadId);
      const [activeWorker] = await dispatch(lead, assignment("worker-1"));
      const workerTurn = await runtime.turn(activeWorker!.workerId);
      await lead.finish("Worker is running.");

      // User edits shared notes while the cycle is active.
      const setRes = await client.requestAgentTeam({
        op: "setNote",
        leadId,
        key: "constraint",
        value: "Keep API backward compatible.",
      });
      expect(setRes).toMatchObject({
        kind: "activity",
        activity: { notes: [{ key: "constraint", value: "Keep API backward compatible." }] },
      });

      // User sends an urgent channel message to the leader -> wakes idle leader without interrupting Worker.
      const msgRes = await client.requestAgentTeam({
        op: "sendMessage",
        leadId,
        to: "lead",
        text: "Please also check edge cases.",
        urgent: true,
      });
      expect(msgRes.kind).toBe("activity");
      const urgentTurn = await runtime.turn(leadId, 2);
      expect(urgentTurn.prompt).toContain("Please also check edge cases.");
      expect(workerTurn.session.abortAndRestoreQueueRequested).toBe(false);
      await urgentTurn.finish("Noted the user's message.");

      // User directly messages the idle leader mid-cycle without creating a new cycle or canceling Worker.
      await client.sendMessage(leadId, "Prioritize error handling in the summary.");
      const collabTurn = await runtime.turn(leadId, 3);
      expect(collabTurn.prompt).toContain("mid-cycle collaboration message");
      expect(collabTurn.prompt).toContain("Keep API backward compatible.");
      expect(workerTurn.session.abortAndRestoreQueueRequested).toBe(false);
      await collabTurn.finish("Will prioritize error handling.");

      // User deletes note.
      const delRes = await client.requestAgentTeam({
        op: "deleteNote",
        leadId,
        key: "constraint",
      });
      expect(delRes).toMatchObject({ kind: "activity", activity: { notes: [] } });

      // Worker finishes and cycle completes on cycle #1 (still the original cycle).
      await workerTurn.finish("Done with worker-1.");
      const finalReview = await runtime.turn(leadId, 4);
      await hostResult(finalReview, "team_finish", {
        summary: "Completed with user collaboration.",
      });
      await finalReview.finish("Completed with user collaboration.");
      const completed = await waitForTeam(
        client,
        leadId,
        ({ cycle }) => cycle?.phase === "completed",
      );
      expect(completed.cycle?.number).toBe(1);
    } finally {
      await fixture.close();
    }
  });

  test("requires separate Team service grants and acknowledges writes without disclosing Team data", async () => {
    const fixture = await createTeamFixture(models);
    const sessions: TeamSession[] = [];
    try {
      const { client, runtime, agentManager } = fixture;
      const leadId = await fixture.createLead(manualSetup);
      await runtime.turn(leadId);
      const service = agentManager.getTeamService();
      if (!service) throw new Error("Expected the daemon's Team service");

      function connectService(capabilities?: readonly string[]) {
        const source = {};
        const changes: Extract<SessionOutboundMessage, { type: "agent.team.changed" }>[] = [];
        const responses: Extract<SessionOutboundMessage, { type: "agent.team.response" }>[] = [];
        const session = new TeamSession({
          getService: () => service,
          supportsWorkflow: () => true,
          async resolveLead(identifier) {
            if (identifier !== leadId) throw new Error("Team leader not found");
            return { id: leadId, archived: false, selected: true };
          },
          serviceOrigin: true,
          authorizeServiceCapability: capabilities
            ? (capability) => {
                if (!capabilities.includes(capability)) {
                  throw new Error(`Plugin capability is not granted: ${capability}`);
                }
              }
            : undefined,
          emit(message, target) {
            expect(target).toBe(source);
            if (message.type === "agent.team.changed") changes.push(message);
            else responses.push(message);
          },
        });
        sessions.push(session);
        return {
          changes,
          disconnect: () => session.disconnect(source),
          async request(input: TeamRequest) {
            await session.handle(
              { type: "agent.team.request", requestId: randomUUID(), input },
              source,
            );
            const response = responses.shift()?.payload;
            if (!response) throw new Error(`Missing Team response for ${input.op}`);
            if (response.error) throw new Error(response.error);
            return response.result;
          },
        };
      }

      const unbound = connectService();
      const reader = connectService(["agents.events"]);
      const writer = connectService(["agents.prompt"]);
      const fullyGranted = connectService(["agents.events", "agents.prompt"]);
      const get = { op: "get", leadId } as const;
      const watch = { op: "watch", leadId } as const;
      const unwatch = { op: "unwatch", leadId } as const;
      const activity = { op: "activity", leadId, cycle: 1 } as const;
      const setNote = { op: "setNote", leadId, key: "format", value: "Plain text" } as const;
      const deleteNote = { op: "deleteNote", leadId, key: setNote.key } as const;
      const sendMessage = {
        op: "sendMessage",
        leadId,
        to: "lead",
        text: "Check formatting",
        urgent: false,
      } as const;
      const pause = { op: "pause", leadId } as const;

      await expect(unbound.request({ ...get, leadId: randomUUID() })).rejects.toThrow(
        "agents.events",
      );
      await expect(unbound.request(setNote)).rejects.toThrow("agents.prompt");
      for (const input of [get, watch, unwatch, activity]) {
        await expect(writer.request(input)).rejects.toThrow("agents.events");
      }
      for (const input of [
        pause,
        { op: "resume", leadId },
        { op: "stop", leadId },
        { op: "cancelWorker", leadId, workerId: randomUUID() },
        sendMessage,
        setNote,
        deleteNote,
      ] satisfies TeamRequest[]) {
        await expect(reader.request(input)).rejects.toThrow("agents.prompt");
      }

      const team = await client.requestAgentTeam(get);
      await expect(reader.request(get)).resolves.toEqual(team);
      await expect(reader.request(watch)).resolves.toMatchObject({
        kind: "team",
        team: { leadId },
      });
      await expect(reader.request(activity)).resolves.toMatchObject({
        kind: "activity",
        activity: { messages: [], notes: [] },
      });

      await expect(writer.request(setNote)).resolves.toEqual({ kind: "ack" });
      expect(reader.changes).toContainEqual({
        type: "agent.team.changed",
        payload: { leadId, revision: (await getTeam(client, get)).revision },
      });
      expect(writer.changes).toEqual([]);
      await expect(writer.request(sendMessage)).resolves.toEqual({ kind: "ack" });
      await expect(reader.request(activity)).resolves.toMatchObject({
        kind: "activity",
        activity: {
          messages: [{ text: sendMessage.text }],
          notes: [{ key: setNote.key, value: setNote.value }],
        },
      });

      await expect(reader.request(unwatch)).resolves.toEqual({ kind: "team", team: null });
      const changesAfterUnwatch = reader.changes.length;
      await expect(writer.request(deleteNote)).resolves.toEqual({ kind: "ack" });
      expect(reader.changes).toHaveLength(changesAfterUnwatch);
      await expect(reader.request(activity)).resolves.toMatchObject({
        kind: "activity",
        activity: { notes: [] },
      });
      await reader.request(watch);
      reader.disconnect();
      const changesAfterDisconnect = reader.changes.length;
      await expect(writer.request(pause)).resolves.toEqual({ kind: "ack" });
      expect(reader.changes).toHaveLength(changesAfterDisconnect);
      expect((await getTeam(client, get)).cycle?.phase).toBe("paused");

      const presets = await client.requestAgentTeam({ op: "presets" });
      if (presets.kind !== "presets") throw new Error("Expected the Team preset library");
      await expect(unbound.request({ op: "presets" })).resolves.toEqual(presets);
      for (const input of [
        {
          op: "setup",
          leadId,
          setup: manualSetup,
          expectedRevision: (await getTeam(client, get)).revision,
        },
        {
          op: "savePreset",
          name: "Host only",
          setup: manualSetup,
          expectedRevision: presets.revision,
        },
        { op: "deletePreset", id: randomUUID(), expectedRevision: presets.revision },
      ] satisfies TeamRequest[]) {
        await expect(fullyGranted.request(input)).rejects.toThrow(
          "requires an interactive session",
        );
      }
    } finally {
      for (const session of sessions) session.dispose();
      await fixture.close();
    }
  });

  test("dispatches independent Reviewers on dedicated reviewerModelId even when all Workers use Antigravity", async () => {
    const fixture = await createTeamFixture(models);
    const { client } = fixture;
    try {
      const agyProfileId = "00000000-0000-4000-8000-0000000000d1";
      const agyProfile2Id = "00000000-0000-4000-8000-0000000000d2";
      const dedicatedReviewer = modelId(complex);
      const leadId = await fixture.createLead({
        reviewerModelId: dedicatedReviewer,
        reviewGate: true,
        workers: [
          { id: agyProfileId, name: "Agy 1", provider: "antigravity", modelId: null },
          { id: agyProfile2Id, name: "Agy 2", provider: "antigravity", modelId: null },
        ],
        modelRouting: "manual",
      });

      // Rejects unavailable dedicated reviewer model on setup validation.
      const initialView = await getTeam(client, { op: "get", leadId });
      await expect(
        client.requestAgentTeam({
          op: "setup",
          leadId,
          expectedRevision: initialView.revision,
          setup: {
            reviewerModelId: "fixture/missing-reviewer",
            reviewGate: true,
            workers: [{ id: agyProfileId, name: "Agy 1", provider: "antigravity", modelId: null }],
            modelRouting: "manual",
          },
        }),
      ).rejects.toThrow(/Reviewer model is not available/);
    } finally {
      await fixture.close();
    }

    const fixture2 = await createTeamFixture([...models, tieredCodex], {
      ultrafastAvailable: true,
    });
    try {
      const agyProfileId = "00000000-0000-4000-8000-0000000000d1";
      const agyProfile2Id = "00000000-0000-4000-8000-0000000000d2";
      const dedicatedReviewer = modelId(tieredCodex);
      const leadId = await fixture2.createLead({
        reviewerModelId: dedicatedReviewer,
        reviewerThinkingOptionId: "high",
        reviewGate: true,
        workers: [
          { id: agyProfileId, name: "Agy 1", provider: "antigravity", modelId: null },
          { id: agyProfile2Id, name: "Agy 2", provider: "antigravity", modelId: null },
        ],
        modelRouting: "manual",
      });
      const lead = await fixture2.runtime.turn(leadId);
      expect(lead.prompt).toContain("reviewerModelId");
      expect(lead.prompt).toContain(dedicatedReviewer);

      // Dispatch 1 Antigravity Worker + 2 Reviewers (one omits profileId, one passes agy profileId -> both use dedicatedReviewer!).
      const [impl, rev1, rev2] = await dispatch(
        lead,
        assignment("impl-agy", { profileId: agyProfileId, files: ["src/feature.ts"] }),
        assignment("rev-correctness", {
          profileId: undefined,
          role: "reviewer",
          reviewFocus: "correctness",
          files: [],
          readOnly: true,
        }),
        assignment("rev-security", {
          profileId: agyProfile2Id,
          role: "reviewer",
          reviewFocus: "security",
          speed: "ultrafast",
          files: [],
          readOnly: true,
        }),
      );
      expect(impl?.provider).toBe("antigravity");
      expect(rev1).toMatchObject({ provider: "omp", modelId: dedicatedReviewer });
      expect(rev2).toMatchObject({ provider: "omp", modelId: dedicatedReviewer });
      const queued = await getTeam(fixture2.client, { op: "get", leadId });
      expect(worker(queued, rev2!.workerId)).toMatchObject({
        phase: "queued",
        requestedSpeed: "ultrafast",
      });
      expect(worker(queued, rev2!.workerId)).not.toHaveProperty("effectiveSpeed");
      await lead.finish("Dispatched agy impl and two dedicated OMP reviewers.");

      const agyTurn = await fixture2.antigravity.turn(impl!.workerId);
      await agyTurn.finish("Implemented feature via agy CLI.");

      const [rev1Turn, rev2Turn] = await Promise.all([
        fixture2.runtime.turn(rev1!.workerId),
        fixture2.runtime.turn(rev2!.workerId),
      ]);
      expect(rev1Turn.fastModeActive).toBe(false);
      expect(rev2Turn.fastModeTier).toBe("ultrafast");
      const reviewerLaunches = fixture2.runtime.recordedLaunches.filter(
        (launch) => launch.model === dedicatedReviewer,
      );
      expect(reviewerLaunches.map((launch) => launch.thinkingOptionId)).toEqual(["high", "high"]);
      await hostResult(rev1Turn, "team_submit_review", {
        verdict: "pass",
        evidence: "Verified correctness across all branches.",
      });
      await rev1Turn.finish("Correctness passed.");
      await hostResult(rev2Turn, "team_submit_review", {
        verdict: "pass",
        evidence: "Verified no injection or auth issues.",
      });
      await rev2Turn.finish("Security passed.");

      const finalTurn = await fixture2.runtime.turn(leadId, 2);
      await hostResult(finalTurn, "team_finish", {
        summary: "Agy implementation passed both dedicated reviews.",
      });
      await finalTurn.finish("Done.");
      const done = await waitForTeam(
        fixture2.client,
        leadId,
        ({ cycle }) => cycle?.phase === "completed",
      );
      expect(done.cycle?.reviewGate).toEqual({ required: 2, passed: 2, state: "passed" });
    } finally {
      await fixture2.close();
    }
  });

  test("replaces only an Antigravity Team leader turn on mid-turn sendAgentMessage while keeping Workers running", async () => {
    const fixture = await createTeamFixture(models, { antigravityAvailable: true });
    const { client, antigravity } = fixture;
    try {
      const { leadId, firstLeadTurn, workerId, workerTurn } = await startAntigravityTeam(fixture);

      // Sending with activeTurnBehavior "steer" (older clients / steer setting) replaces only the Lead turn.
      await client.sendAgentMessage(leadId, "Redirect via steer.", {
        activeTurnBehavior: "steer",
      });
      const secondLeadTurn = await antigravity.turn(leadId, 2);
      expect(secondLeadTurn.prompt).toContain("Redirect via steer.");
      expect(workerTurn.session.abortRequested).toBe(false);
      expect(worker(await getTeam(client, { op: "get", leadId }), workerId).phase).toBe("running");

      // Sending with activeTurnBehavior "interrupt" (updated composer) also replaces only the Lead turn.
      await client.sendAgentMessage(leadId, "Redirect via interrupt.", {
        activeTurnBehavior: "interrupt",
      });
      const thirdLeadTurn = await antigravity.turn(leadId, 3);
      expect(thirdLeadTurn.prompt).toContain("Redirect via interrupt.");
      expect(workerTurn.session.abortRequested).toBe(false);
      expect(worker(await getTeam(client, { op: "get", leadId }), workerId).phase).toBe("running");

      // Explicit cancelAgent still stops the entire Team cycle and cancels the Worker.
      await client.cancelAgent(leadId);
      const stopped = await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "stopped");
      expect(worker(stopped, workerId)?.phase).toBe("canceled");
      expect(workerTurn.session.abortRequested).toBe(true);
      expect(firstLeadTurn.prompt).toContain("Start Team cycle as Antigravity lead.");
    } finally {
      await fixture.close();
    }
  });

  test("a late Lead cancellation after a send timeout does not pause healthy Workers", async () => {
    const fixture = await createTeamFixture(models);
    const { client, agentManager, antigravity } = fixture;
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      const { leadId, workerTurn } = await startAntigravityTeam(fixture);
      const session = agentManager.getAgent(leadId)!.session!;
      const interrupt = session.interrupt.bind(session);
      vi.spyOn(session, "interrupt").mockImplementationOnce(async (reason) => {
        entered.resolve();
        await release.promise;
        await interrupt(reason);
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const rejected = expect(
        client.sendAgentMessage(leadId, "Not admitted"),
      ).rejects.toMatchObject({
        code: "team_lead_cancellation_unacknowledged",
      });
      await entered.promise;
      await vi.advanceTimersByTimeAsync(15_001);
      await rejected;
      vi.useRealTimers();
      expect(agentManager.hasInFlightRun(leadId)).toBe(true);
      release.resolve();
      await vi.waitFor(() => expect(agentManager.hasInFlightRun(leadId)).toBe(false));

      await client.sendAgentMessage(leadId, "Retry intentionally");
      const retry = await antigravity.turn(leadId, 2);
      expect(retry.prompt).toBe("Retry intentionally");
      expect((await getTeam(client, { op: "get", leadId })).cycle).toMatchObject({
        number: 1,
        phase: "running",
        workers: [{ phase: "running" }],
      });
      expect(workerTurn.session.abortRequested).toBe(false);
    } finally {
      vi.useRealTimers();
      release.resolve();
      await fixture.close();
    }
  });

  test("a failed interrupt after the terminal event leaves an empty Team retryable", async () => {
    const fixture = await createTeamFixture(models);
    const { client, agentManager, antigravity } = fixture;
    try {
      const leadId = await createAntigravityLead(fixture, "First");
      await antigravity.turn(leadId);
      const session = agentManager.getAgent(leadId)!.session!;
      const interrupt = session.interrupt.bind(session);
      vi.spyOn(session, "interrupt").mockImplementationOnce(async (reason) => {
        await interrupt(reason);
        throw new Error("Could not confirm ACP process exit");
      });
      await expect(client.sendAgentMessage(leadId, "Not admitted")).rejects.toMatchObject({
        code: "team_lead_cancellation_unacknowledged",
      });
      await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "ready");
      expect(agentManager.hasInFlightRun(leadId)).toBe(false);
      await client.sendAgentMessage(leadId, "Retry");
      expect((await antigravity.turn(leadId, 2)).prompt).toBe("Retry");
    } finally {
      await fixture.close();
    }
  });

  test("runAgent resolves on its own cancellation before the replacement finishes", async () => {
    const fixture = await createTeamFixture(models);
    const { client, antigravity } = fixture;
    try {
      const leadId = await createAntigravityLead(fixture);
      const original = client.runAgent(leadId, "Request A", { timeoutMs: 5000 });
      await antigravity.turn(leadId);
      await client.sendAgentMessage(leadId, "Request B", { activeTurnBehavior: "interrupt" });
      const replacement = await antigravity.turn(leadId, 2);
      const response = await original;
      expect(response).toMatchObject({ status: "idle", canceled: true, finalText: "" });
      expect(response.output).toContain("Request A");
      expect(response.output).not.toContain("Request B");
      await replacement.finish("Only the response to B");
      await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "ready");
    } finally {
      await fixture.close();
    }
  });

  test("reschedules a resumed results review when a user replaces it mid-turn", async () => {
    const fixture = await createTeamFixture(models);
    const { client, antigravity, agentManager } = fixture;
    try {
      const { leadId, firstLeadTurn, workerTurn } = await startAntigravityTeam(fixture);
      await workerTurn.finish("Draft complete");
      await firstLeadTurn.finish("Review the draft");
      await (await antigravity.turn(leadId, 2)).finish("No final decision");
      await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "awaiting_user");
      await getTeam(client, { op: "pause", leadId });
      await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "paused");
      await vi.waitFor(() => expect(agentManager.hasInFlightRun(leadId)).toBe(false));
      await getTeam(client, { op: "resume", leadId });
      await antigravity.turn(leadId, 3);
      await client.sendAgentMessage(leadId, "Focus on documentation");
      await (await antigravity.turn(leadId, 4)).finish("Noted.");
      const review = await antigravity.turn(leadId, 5);
      await agentManager.getTeamService()!.finish(leadId, "Documentation checked");
      await review.finish("Done");
      const done = await waitForTeam(client, leadId, ({ cycle }) => cycle?.phase === "completed");
      expect(done.cycle).toMatchObject({ number: 1, summary: "Documentation checked" });
    } finally {
      await fixture.close();
    }
  });
});
