import { randomUUID } from "node:crypto";
import { Ajv } from "ajv";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  defaultTeamSetup,
  type TeamActivity,
  type TeamSetup,
  type TeamView,
} from "@omp-desktop/protocol/agent-team";
import { OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER_ID } from "../providers/omp/agent.js";
import type { OmpModel } from "../providers/omp/rpc-types.js";
import type { TeamAssignment } from "./scheduler.js";
import { TeamStore } from "./store.js";
import {
  createTeamFixture,
  getTeam,
  hostReject,
  hostResult,
  modelId,
  rejectedPermission,
  requestApproval,
  socketEvent,
  waitForTeam,
  type NativeTurn,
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
const manualProfile = { id: randomUUID(), name: "Verifier", modelId: modelId(unscored) };
const manualSetup: TeamSetup = {
  workers: [{ id: manualProfile.id, name: "Worker", modelId: modelId(standard) }],
  maxParallel: 2,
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

type Dispatched = { workerId: string; modelId: string };
async function dispatch(turn: NativeTurn, ...assignments: TeamAssignment[]): Promise<Dispatched[]> {
  return (await hostResult<{ assignments: Dispatched[] }>(turn, "team_dispatch", { assignments }))
    .assignments;
}

function worker(view: TeamView, id: string) {
  const row = view.cycle?.workers.find((candidate) => candidate.id === id);
  if (!row) throw new Error(`Worker ${id} is missing from Team ${view.leadId}`);
  return row;
}

const approve = (requestId: string) => ({
  requestId,
  decision: "approve",
  reason: "Needed to check the sample file",
});

describe("OMP Team over the Desktop daemon", () => {
  beforeEach(() => {
    // Startup constructs the default registry before installing our injected clients.
    vi.stubEnv("OMP_DESKTOP_SDK_ROOT", process.env.OMP_DESKTOP_TEST_SDK_ROOT);
  });
  afterEach(() => vi.unstubAllEnvs());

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
      await hostReject(lead, "team_notes", { action: "set", key: "verified" }, /value/);
      expect(await hostResult(lead, "team_notes", listNotes)).toEqual({ notes: [note] });
      expect(await hostResult(lead, "team_read_mailbox")).toMatchObject({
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
        maxParallel: 2,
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

  test("only members can read their own mail; approval belongs to the permitted actor, worker, and call", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead(manualSetup);
      const lead = await runtime.turn(leadId);
      const [first, second] = await dispatch(lead, assignment("sender"), assignment("peer"));
      const sender = await runtime.turn(first!.workerId);
      const peer = await runtime.turn(second!.workerId);
      const message = { key: "private", to: "lead", text: "The first sample is ready for you." };
      const sent = await hostResult(sender, "team_send_message", message);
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
      const beforeLeadSettled = await waitForTeam(
        client,
        leadId,
        (view) => view.cycle?.workers.every(({ phase }) => phase === "running") === true,
      );

      await lead.finish("Review approvals as needed.");
      // This request arrives after the leader goes idle, not during the preceding turn.
      await waitForTeam(client, leadId, (view) => view.revision > beforeLeadSettled.revision);
      const approvedByLead = randomUUID();
      const escalated = randomUUID();
      const humanOnly = randomUUID();
      const detail = `Command: printf 'sample'\nWorking directory: ${fixture.cwd}`;
      const humanRequests: string[] = [];
      const unsubscribe = client.on("agent_permission_request", ({ payload }) =>
        humanRequests.push(payload.request.id),
      );
      try {
        requestApproval(sender, approvedByLead, "lead", detail);
        const approvalReview = await runtime.turn(leadId, 2);
        expect(approvalReview.prompt).toContain("Review team approvals.");
        await waitForTeam(
          client,
          leadId,
          (view) => worker(view, first!.workerId).approvalStage === "lead",
        );
        expect(await hostResult(approvalReview, "team_list_approvals")).toMatchObject([
          { requestId: approvedByLead, workerId: first!.workerId, stage: "lead", detail },
        ]);
        expect(await rejectedPermission(client, first!.workerId, approvedByLead)).toMatch(
          /not awaiting a decision from the user/i,
        );
        expect(sender.session.extensionUiResponses).toEqual([]);
        await hostResult(approvalReview, "team_resolve_approval", approve(approvedByLead));
        expect(sender.session.extensionUiResponses).toEqual([
          { id: approvedByLead, response: { value: "approve" } },
        ]);
        expect(humanRequests).not.toContain(approvedByLead);

        requestApproval(sender, escalated, "lead", detail);
        await waitForTeam(
          client,
          leadId,
          (view) => worker(view, first!.workerId).approvalStage === "lead",
        );
        const escalation = socketEvent(
          client,
          "agent_permission_request",
          ({ payload }) => payload.request.id === escalated,
        );
        await hostResult(approvalReview, "team_resolve_approval", {
          ...approve(escalated),
          decision: "escalate",
        });
        expect((await escalation).payload.agentId).toBe(first!.workerId);
        await hostReject(
          approvalReview,
          "team_resolve_approval",
          approve(escalated),
          /not awaiting a decision from the Team leader/i,
        );
        await client.respondToPermissionAndWait(first!.workerId, escalated, { behavior: "deny" });
        expect(sender.session.extensionUiResponses.at(-1)).toEqual({
          id: escalated,
          response: { value: "deny" },
        });

        const human = socketEvent(
          client,
          "agent_permission_request",
          ({ payload }) => payload.request.id === humanOnly,
        );
        requestApproval(sender, humanOnly, "human", detail);
        expect((await human).payload).toMatchObject({
          agentId: first!.workerId,
          request: { id: humanOnly, description: expect.stringContaining(detail) },
        });
        const leadList = await hostResult<Array<{ stage: string; detail?: string }>>(
          approvalReview,
          "team_list_approvals",
        );
        expect(leadList).toMatchObject([{ requestId: humanOnly, stage: "human" }]);
        expect(leadList[0]?.detail).toBeUndefined();
        await hostReject(
          approvalReview,
          "team_resolve_approval",
          approve(humanOnly),
          /not awaiting a decision from the Team leader/i,
        );
        await hostReject(peer, "team_resolve_approval", approve(humanOnly), /not registered/i);
        expect(await rejectedPermission(client, second!.workerId, humanOnly)).toMatch(
          /not awaiting a decision from the user/i,
        );
        await client.respondToPermissionAndWait(first!.workerId, humanOnly, { behavior: "allow" });
        expect(await rejectedPermission(client, first!.workerId, humanOnly)).toMatch(
          /not awaiting a decision from the user/i,
        );
        expect(sender.session.extensionUiResponses).toEqual([
          { id: approvedByLead, response: { value: "approve" } },
          { id: escalated, response: { value: "deny" } },
          { id: humanOnly, response: { value: "approve" } },
        ]);
        expect(peer.session.extensionUiResponses).toEqual([]);
      } finally {
        unsubscribe();
      }
    } finally {
      await fixture.close();
    }
  });

  test("a refused stop retains the run and its write reservation until a retry succeeds", async () => {
    const fixture = await createTeamFixture(models);
    const { client, runtime } = fixture;
    try {
      const leadId = await fixture.createLead(manualSetup);
      const lead = await runtime.turn(leadId);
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
      requestApproval(activeTurn, requestId, "human", "Worker tool is waiting for approval.");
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
      expect(runtime.conversations.map(({ agentId }) => agentId)).not.toContain(waiting!.workerId);
      expect(await rejectedPermission(client, active!.workerId, requestId)).toMatch(
        /not awaiting a decision from the user/i,
      );
      await client.setAgentFeature(leadId, "workflow_mode", "standard");
      await client.sendAgentMessage(leadId, "Continue as an ordinary chat.");
      const ordinary = await runtime.turn(leadId, 2);
      expect(ordinary.session.state.sessionFile).toBe(lead.session.state.sessionFile);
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
        const detail = `Command: printf 'sample'\nWorking directory: ${fixture.cwd}`;
        requestApproval(firstAttempt, oldRequest, "human", detail);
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
        requestApproval(retry, freshRequest, "human", detail);
        await freshApproval;
        expect(await rejectedPermission(client, active!.workerId, oldRequest)).toMatch(
          /not awaiting a decision from the user/i,
        );
        expect(retry.session.extensionUiResponses).toEqual([]);
        await client.respondToPermissionAndWait(active!.workerId, freshRequest, {
          behavior: "allow",
        });
        expect(retry.session.extensionUiResponses).toEqual([
          { id: freshRequest, response: { value: "approve" } },
        ]);
        await retry.finish("Resumed the unfinished sample.");
        const review = await runtime.turn(leadId);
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

  test("delegates one layer within scope with one slot and resumes both original sessions after restart", async () => {
    const fixture = await createTeamFixture(models);
    try {
      const leadId = await fixture.createLead({ ...manualSetup, maxParallel: 1 });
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
      const leadId = await fixture.createLead({ ...manualSetup, maxParallel: 1 });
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
});
