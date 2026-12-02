import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { TeamActivity, TeamSetup, TeamView } from "@omp-desktop/protocol/agent-team";
import { OMP_DESKTOP_RPC_BOOTSTRAP_PROVIDER_ID } from "../providers/omp/agent.js";
import type { OmpModel } from "../providers/omp/rpc-types.js";
import type { TeamAssignment } from "./scheduler.js";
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
      await client.setAgentFeature(leadId, "workflow_mode", "standard");
      await client.sendAgentMessage(leadId, "Continue as an ordinary chat.");
      const ordinary = await runtime.turn(leadId, 2);
      await ordinary.finish("Ordinary chat result.");
      expect((await getTeam(client, { op: "get", leadId })).cycle?.phase).toBe("stopped");
    } finally {
      await fixture.close();
    }
  });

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
});
