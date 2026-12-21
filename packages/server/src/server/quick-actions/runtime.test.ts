import { access, chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionRunSchema, type ActionModel, type RunSummary } from "@omp-desktop/protocol/quick-actions";
import type { CreateAgentCommandDependencies } from "../agent/create-agent/create.js";
import type {
  PersistedProjectRecord,
  PersistedWorkspaceRecord,
} from "../workspace-registry.js";
import { isQuickActionError, saveActionFile } from "./definitions.js";
import {
  buildQuickActionAgentPrompt,
  type QuickActionProviderValidator,
  type RunActionAgentFn,
} from "./agent.js";
import { StreamingQuickActionRedactor, redactQuickActionText } from "./redaction.js";
import { QuickActionRunStore, encodeQuickActionWorkspaceDir } from "./run-store.js";
import { QuickActionRuntime } from "./runtime.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await chmod(dir, 0o755).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

const DEFAULT_SELECTION: ActionModel = {
  provider: "omp",
  model: "omp-test-model",
};

function createStubValidator(): QuickActionProviderValidator {
  return {
    resolveCreateConfig: async ({ requestedMode, featureValues }) => ({
      modeId: requestedMode,
      featureValues,
    }),
    validateAgentConfiguration: async () => [],
  };
}

interface TestHarness {
  paseoHome: string;
  projectRoot: string;
  workspaceA: { id: string; directory: string; record: PersistedWorkspaceRecord };
  workspaceB: { id: string; directory: string; record: PersistedWorkspaceRecord };
  project: { id: string; record: PersistedProjectRecord };
  createRuntime: (runActionAgent?: RunActionAgentFn) => QuickActionRuntime;
}

async function createTestHarness(): Promise<TestHarness> {
  const paseoHome = await makeTempDir("omp-qa-home-");
  const projectRoot = await makeTempDir("omp-qa-proj-");
  const workspaceADir = await makeTempDir("omp-qa-ws-a-");
  const workspaceBDir = await makeTempDir("omp-qa-ws-b-");
  const now = new Date().toISOString();

  const projectRecord: PersistedProjectRecord = {
    projectId: "proj-1",
    rootPath: projectRoot,
    kind: "git",
    displayName: "Test Project",
    projectKey: null,
    customName: null,
    customIconRevision: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
  };

  const workspaceARecord: PersistedWorkspaceRecord = {
    workspaceId: "ws-a",
    projectId: projectRecord.projectId,
    cwd: workspaceADir,
    kind: "local_checkout",
    displayName: "Workspace A",
    title: null,
    titleSource: null,
    branch: null,
    worktreeRoot: null,
    baseBranch: null,
    isPaseoOwnedWorktree: false,
    mainRepoRoot: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    autoArchivedChangeRequestUrl: null,
    pinnedAt: null,
  };

  const workspaceBRecord: PersistedWorkspaceRecord = {
    workspaceId: "ws-b",
    projectId: projectRecord.projectId,
    cwd: workspaceBDir,
    kind: "worktree",
    displayName: "Workspace B",
    title: null,
    titleSource: null,
    branch: "feat/b",
    worktreeRoot: workspaceBDir,
    baseBranch: "main",
    isPaseoOwnedWorktree: false,
    mainRepoRoot: projectRoot,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    autoArchivedChangeRequestUrl: null,
    pinnedAt: null,
  };

  const workspaces = new Map<string, PersistedWorkspaceRecord>([
    [workspaceARecord.workspaceId, workspaceARecord],
    [workspaceBRecord.workspaceId, workspaceBRecord],
  ]);

  const createRuntime = (runActionAgent?: RunActionAgentFn): QuickActionRuntime =>
    new QuickActionRuntime({
      paseoHome,
      workspaceRegistry: { get: async (id) => workspaces.get(id) ?? null },
      projectRegistry: {
        get: async (id) => (id === projectRecord.projectId ? projectRecord : null),
      },
      workspaceGitService: { peekSnapshot: () => null },
      agentDeps: {} as CreateAgentCommandDependencies,
      providerSnapshotManager: createStubValidator(),
      runActionAgent:
        runActionAgent ??
        (async () => ({
          outcome: "completed",
          finalText: "Default stub response",
        })),
      logger: pino({ level: "silent" }),
    });

  return {
    paseoHome,
    projectRoot,
    workspaceA: { id: workspaceARecord.workspaceId, directory: workspaceADir, record: workspaceARecord },
    workspaceB: { id: workspaceBRecord.workspaceId, directory: workspaceBDir, record: workspaceBRecord },
    project: { id: projectRecord.projectId, record: projectRecord },
    createRuntime,
  };
}

async function waitForTerminal(
  runtime: QuickActionRuntime,
  workspaceId: string,
  runId: string,
  timeoutMs = 10_000,
): Promise<RunSummary> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const detail = await runtime.inspect(workspaceId, runId);
    if (
      detail.run.state === "succeeded" ||
      detail.run.state === "failed" ||
      detail.run.state === "canceled" ||
      detail.run.state === "interrupted"
    ) {
      return {
        runId: detail.run.runId,
        actionId: detail.run.actionId,
        name: detail.run.name,
        mode: detail.run.mode,
        projectId: detail.run.projectId,
        workspaceId: detail.run.workspaceId,
        state: detail.run.state,
        startedAt: detail.run.startedAt,
        endedAt: detail.run.endedAt,
        totalSteps: detail.run.steps.length,
        currentStep: detail.run.currentStep,
        aiOutcome: detail.run.aiOutcome,
        agentId: detail.run.agentId,
        activity: detail.run.activity,
        version: detail.run.version,
      };
    }
    await delay(25);
  }
  throw new Error(`Timed out waiting for run ${runId} to finish`);
}

describe("StreamingQuickActionRedactor", () => {
  it("redacts secrets split across chunk boundaries and unclosed PEM private key blocks", () => {
    const redactor = new StreamingQuickActionRedactor();
    const secretToken = "ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD";
    const bearer = "Authorization: Bearer supersecret_bearer_token_987654321";
    const pemStart = "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAsecretline1\n";
    const pemTail = "secretline2withoutfooter\n";

    // Feed tiny arbitrary chunks so every secret crosses chunk boundaries.
    const fullInput = `hello ${secretToken}\n${bearer}\n${pemStart}${pemTail}`;
    let redacted = "";
    for (let i = 0; i < fullInput.length; i += 7) {
      redacted += redactor.push(fullInput.slice(i, i + 7));
    }
    redacted += redactor.flush();

    expect(redacted).not.toContain(secretToken);
    expect(redacted).not.toContain("supersecret_bearer_token_987654321");
    expect(redacted).not.toContain("MIIEpAIBAAKCAQEAsecretline1");
    expect(redacted).not.toContain("secretline2withoutfooter");
    expect(redacted).toContain("[redacted]");
    expect(redactQuickActionText("API_KEY=sk-ant-api03-secretvalue1234567890")).not.toContain(
      "secretvalue1234567890",
    );
  });
});

describe("QuickActionRuntime", () => {
  it("runs ordered steps sequentially and never calls AI when all steps pass", async () => {
    const h = await createTestHarness();
    const agentSpy = vi.fn<RunActionAgentFn>(async () => ({
      outcome: "completed",
      finalText: "should not run",
    }));
    const runtime = h.createRuntime(agentSpy);

    const saved = await saveActionFile(
      h.projectRoot,
      "checks",
      {
        definition: {
          name: "Project checks",
          steps: [
            { name: "First", command: 'node -e "console.log(\'step-one-ok\')"' },
            {
              name: "Second",
              command:
                'node -e "console.error(\'step-two-err-note\'); console.log(\'step-two-ok\')"',
            },
          ],
        },
      },
      null,
    );

    const summary = await runtime.start({
      workspaceId: h.workspaceA.id,
      projectId: h.project.id,
      id: saved.id,
      expectedRevision: saved.revision,
      selection: DEFAULT_SELECTION,
    });

    await waitForTerminal(runtime, h.workspaceA.id, summary.runId);
    const detail = await runtime.inspect(h.workspaceA.id, summary.runId);

    expect(detail.run.state).toBe("succeeded");
    expect(detail.run.steps.map((s) => ({ state: s.state, exitCode: s.exitCode }))).toEqual([
      { state: "succeeded", exitCode: 0 },
      { state: "succeeded", exitCode: 0 },
    ]);
    expect(agentSpy).not.toHaveBeenCalled();

    const step1Text = detail.events
      .filter((e) => e.kind === "log" && e.step === 1)
      .map((e) => e.text)
      .join("");
    const step2Text = detail.events
      .filter((e) => e.kind === "log" && e.step === 2)
      .map((e) => e.text)
      .join("");
    expect(step1Text).toContain("step-one-ok");
    expect(step2Text).toContain("step-two-ok");
    expect(step2Text).toContain("step-two-err-note");
    await runtime.shutdown();
  });

  it("skips remaining steps on non-zero exit, runs AI fallback once with redacted logs, and keeps run state failed", async () => {
    const h = await createTestHarness();
    let observedLogTail = "";
    const agentSpy = vi.fn<RunActionAgentFn>(async (input) => {
      observedLogTail = input.logTail ?? "";
      input.onAgent("agent-diag-1");
      input.onEvent({
        type: "agent_stream",
        agentId: "agent-diag-1",
        timestamp: new Date().toISOString(),
        event: {
          type: "timeline",
          provider: "omp",
          item: {
            type: "tool_call",
            callId: "call-1",
            name: "read",
            status: "completed",
            detail: { type: "read", filePath: "src/index.ts" },
          },
        },
      });
      return {
        outcome: "completed",
        finalText: "Step 2 failed due to exit code 2.",
      };
    });
    const runtime = h.createRuntime(agentSpy);

    const leakedSecret = "ghp_secretTokenValue1234567890abcdefghijkl";
    const saved = await saveActionFile(
      h.projectRoot,
      "pipeline",
      {
        definition: {
          name: "Pipeline",
          steps: [
            { name: "Lint", command: 'node -e "console.log(\'lint ok\')"' },
            {
              name: "Typecheck",
              command: `node -e "console.error('token=${leakedSecret} failed'); process.exit(2)"`,
            },
            { name: "Build", command: 'node -e "console.log(\'build should not run\')"' },
          ],
        },
      },
      null,
    );

    const summary = await runtime.start({
      workspaceId: h.workspaceA.id,
      projectId: h.project.id,
      id: saved.id,
      expectedRevision: saved.revision,
      selection: DEFAULT_SELECTION,
    });

    await waitForTerminal(runtime, h.workspaceA.id, summary.runId);
    const detail = await runtime.inspect(h.workspaceA.id, summary.runId);

    // Crucial invariant: AI fallback completion NEVER turns script failure into succeeded.
    expect(detail.run.state).toBe("failed");
    expect(detail.run.aiOutcome).toBe("completed");
    expect(detail.run.agentId).toBe("agent-diag-1");
    expect(detail.run.finalText).toBe("Step 2 failed due to exit code 2.");
    expect(detail.run.steps.map((s) => ({ state: s.state, exitCode: s.exitCode }))).toEqual([
      { state: "succeeded", exitCode: 0 },
      { state: "failed", exitCode: 2 },
      { state: "skipped", exitCode: null },
    ]);
    expect(agentSpy).toHaveBeenCalledTimes(1);
    expect(observedLogTail).not.toContain(leakedSecret);
    expect(observedLogTail).toContain("[redacted]");

    const allEventsText = JSON.stringify(detail.events);
    expect(allEventsText).not.toContain(leakedSecret);
    expect(allEventsText).not.toContain("build should not run");
    expect(JSON.stringify(detail.run)).not.toContain(leakedSecret);
    expect(
      buildQuickActionAgentPrompt({
        run: detail.run,
        failedStep: detail.run.steps[1],
        failedStepNumber: 2,
        logTail: observedLogTail,
      }),
    ).not.toContain(leakedSecret);
    await runtime.shutdown();
  });

  it("cancels running command without invoking AI fallback even if stop races with exit", async () => {
    const h = await createTestHarness();
    const agentSpy = vi.fn<RunActionAgentFn>(async () => ({
      outcome: "completed",
      finalText: "must never run",
    }));
    const runtime = h.createRuntime(agentSpy);

    const saved = await saveActionFile(
      h.projectRoot,
      "slow-job",
      {
        definition: {
          name: "Slow job",
          steps: [
            {
              name: "Wait",
              command:
                'node -e "console.log(\'started\'); setTimeout(() => process.exit(1), 15000)"',
            },
            { name: "After", command: 'node -e "console.log(\'after\')"' },
          ],
        },
      },
      null,
    );

    const summary = await runtime.start({
      workspaceId: h.workspaceA.id,
      projectId: h.project.id,
      id: saved.id,
      expectedRevision: saved.revision,
      selection: DEFAULT_SELECTION,
    });

    // Wait briefly for child process to emit output
    await delay(150);
    await runtime.stop(h.workspaceA.id, summary.runId);

    const terminal = await waitForTerminal(runtime, h.workspaceA.id, summary.runId);
    const detail = await runtime.inspect(h.workspaceA.id, summary.runId);

    expect(terminal.state).toBe("canceled");
    expect(detail.run.steps[0]?.state).toBe("canceled");
    expect(detail.run.steps[1]?.state).toBe("skipped");
    expect(agentSpy).not.toHaveBeenCalled();
    await runtime.shutdown();
  });

  it("cancels an active AI fallback turn cleanly via AbortSignal", async () => {
    const h = await createTestHarness();
    const agentEntered = Promise.withResolvers<void>();
    const agentSpy = vi.fn<RunActionAgentFn>(async (input) => {
      input.onAgent("agent-cancel-me");
      agentEntered.resolve();
      const canceled = Promise.withResolvers<void>();
      input.signal.addEventListener("abort", () => canceled.resolve(), { once: true });
      await canceled.promise;
      return { outcome: "canceled" };
    });
    const runtime = h.createRuntime(agentSpy);

    const saved = await saveActionFile(
      h.projectRoot,
      "fail-then-cancel-ai",
      {
        definition: {
          name: "Fail then cancel AI",
          command: 'node -e "process.exit(1)"',
        },
      },
      null,
    );

    const summary = await runtime.start({
      workspaceId: h.workspaceA.id,
      projectId: h.project.id,
      id: saved.id,
      expectedRevision: saved.revision,
      selection: DEFAULT_SELECTION,
    });

    await agentEntered.promise;
    await runtime.stop(h.workspaceA.id, summary.runId);
    await waitForTerminal(runtime, h.workspaceA.id, summary.runId);

    const detail = await runtime.inspect(h.workspaceA.id, summary.runId);
    expect(detail.run.state).toBe("canceled");
    expect(detail.run.aiOutcome).toBe("canceled");
    expect(detail.run.steps[0]?.state).toBe("failed");
    expect(agentSpy).toHaveBeenCalledTimes(1);
    await runtime.shutdown();
  });

  it("deduplicates concurrent starts per (workspaceId, actionId) while isolating workspaces", async () => {
    const h = await createTestHarness();
    const runtime = h.createRuntime();

    const saved = await saveActionFile(
      h.projectRoot,
      "parallel-check",
      {
        definition: {
          name: "Parallel check",
          command: 'node -e "setTimeout(() => console.log(process.cwd()), 250)"',
        },
      },
      null,
    );

    const [a1, a2, b1] = await Promise.all([
      runtime.start({
        workspaceId: h.workspaceA.id,
        projectId: h.project.id,
        id: saved.id,
        expectedRevision: saved.revision,
        selection: DEFAULT_SELECTION,
      }),
      runtime.start({
        workspaceId: h.workspaceA.id,
        projectId: h.project.id,
        id: saved.id,
        expectedRevision: saved.revision,
        selection: DEFAULT_SELECTION,
      }),
      runtime.start({
        workspaceId: h.workspaceB.id,
        projectId: h.project.id,
        id: saved.id,
        expectedRevision: saved.revision,
        selection: DEFAULT_SELECTION,
      }),
    ]);

    expect(a1.runId).toBe(a2.runId);
    expect(b1.runId).not.toBe(a1.runId);

    await Promise.all([
      waitForTerminal(runtime, h.workspaceA.id, a1.runId),
      waitForTerminal(runtime, h.workspaceB.id, b1.runId),
    ]);

    const pageA = await runtime.list(h.workspaceA.id);
    const pageB = await runtime.list(h.workspaceB.id);
    expect(pageA.runs.map((r) => r.runId)).toEqual([a1.runId]);
    expect(pageB.runs.map((r) => r.runId)).toEqual([b1.runId]);
    await runtime.shutdown();
  });

  it("evicts oldest events over 1 MiB, marks truncated, and returns reset when afterSeq falls behind", async () => {
    const h = await createTestHarness();
    const runtime = h.createRuntime();

    // Emit ~1.4 MiB of stdout in ~20 KiB bursts
    const saved = await saveActionFile(
      h.projectRoot,
      "big-log",
      {
        definition: {
          name: "Big log",
          command:
            'node -e "const line = \'x\'.repeat(1000) + \'\\n\'; for (let i = 0; i < 1400; i++) process.stdout.write(line);"',
        },
      },
      null,
    );

    const summary = await runtime.start({
      workspaceId: h.workspaceA.id,
      projectId: h.project.id,
      id: saved.id,
      expectedRevision: saved.revision,
      selection: DEFAULT_SELECTION,
    });
    await waitForTerminal(runtime, h.workspaceA.id, summary.runId);

    // A stale incremental cursor (afterSeq=1) that predates retained events triggers reset=true.
    const page1 = await runtime.inspect(h.workspaceA.id, summary.runId, 1);
    expect(page1.run.truncated).toBe(true);
    expect(page1.reset).toBe(true);
    expect(page1.events.length).toBeGreaterThan(0);
    expect(page1.events[0]!.seq).toBeGreaterThan(2);

    // Page through remaining events using afterSeq + hasMore
    let cursor = page1.lastSeq;
    let hasMore = page1.hasMore;
    let totalCollected = page1.events.length;
    while (hasMore) {
      const next = await runtime.inspect(h.workspaceA.id, summary.runId, cursor);
      expect(next.reset).toBe(false);
      expect(next.events.every((e) => e.seq > cursor)).toBe(true);
      cursor = next.lastSeq;
      hasMore = next.hasMore;
      totalCollected += next.events.length;
    }
    expect(totalCollected).toBeGreaterThan(page1.events.length);
    await runtime.shutdown();
  });

  it("recovers unfinished persisted runs as interrupted after host restart without replaying", async () => {
    const h = await createTestHarness();
    const crashedRunId = "11111111-1111-4111-8111-111111111111";
    const wsDir = path.join(
      h.paseoHome,
      "quick-actions",
      encodeQuickActionWorkspaceDir(h.workspaceA.id),
      crashedRunId,
    );
    await mkdir(wsDir, { recursive: true });
    const startedAt = new Date().toISOString();
    await writeFile(
      path.join(wsDir, "run.json"),
      JSON.stringify({
        runId: crashedRunId,
        actionId: "checks",
        name: "Checks",
        mode: "fallback",
        projectId: h.project.id,
        workspaceId: h.workspaceA.id,
        cwd: h.workspaceA.directory,
        branch: null,
        revision: "a".repeat(64),
        definition: { name: "Checks", command: "echo hi" },
        selection: DEFAULT_SELECTION,
        state: "running",
        startedAt,
        currentStep: 1,
        totalSteps: 1,
        steps: [
          {
            name: "Checks",
            command: "echo hi",
            state: "running",
            startedAt,
            exitCode: null,
          },
        ],
        changedFiles: [],
        truncated: false,
        version: 2,
      }),
      "utf8",
    );

    const runtime = h.createRuntime();
    const page = await runtime.list(h.workspaceA.id);
    expect(page.runs).toHaveLength(1);
    expect(page.runs[0]?.state).toBe("interrupted");

    const detail = await runtime.inspect(h.workspaceA.id, crashedRunId);
    expect(detail.run.state).toBe("interrupted");
    expect(detail.run.steps[0]?.state).toBe("interrupted");
    expect(detail.run.endedAt).toBeDefined();

    // Persisted file on disk was also updated
    const persisted = ActionRunSchema.parse(
      JSON.parse(await readFile(path.join(wsDir, "run.json"), "utf8")),
    );
    expect(persisted.state).toBe("interrupted");
    await runtime.shutdown();
  });

  it("blocks new runs while workspace is archiving and stops active runs via stopWorkspace", async () => {
    const h = await createTestHarness();
    const runtime = h.createRuntime();

    const saved = await saveActionFile(
      h.projectRoot,
      "long-script",
      {
        definition: {
          name: "Long script",
          command: 'node -e "setTimeout(() => console.log(\'done\'), 15000)"',
        },
      },
      null,
    );

    const summary = await runtime.start({
      workspaceId: h.workspaceA.id,
      projectId: h.project.id,
      id: saved.id,
      expectedRevision: saved.revision,
      selection: DEFAULT_SELECTION,
    });
    expect(runtime.isRunning(h.workspaceA.id)).toBe(true);

    runtime.setArchiving([h.workspaceA.id], true);
    await expect(
      runtime.start({
        workspaceId: h.workspaceA.id,
        projectId: h.project.id,
        id: saved.id,
        expectedRevision: saved.revision,
        selection: DEFAULT_SELECTION,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isQuickActionError(err) && err.code === "action_denied",
    );

    await runtime.stopWorkspace(h.workspaceA.id);
    expect(runtime.isRunning(h.workspaceA.id)).toBe(false);

    const detail = await runtime.inspect(h.workspaceA.id, summary.runId);
    expect(detail.run.state).toBe("canceled");
    runtime.setArchiving([h.workspaceA.id], false);
    await runtime.shutdown();
  });

  it("aborts active run and marks unsaved when persistence fails mid-run", async () => {
    if (process.getuid?.() === 0) return;
    const h = await createTestHarness();
    const runtime = h.createRuntime();

    const saved = await saveActionFile(
      h.projectRoot,
      "write-fail",
      {
        definition: {
          name: "Write fail",
          command:
            'node -e "setTimeout(() => { process.stdout.write(\'x\'.repeat(20000)); setTimeout(() => process.exit(0), 5000); }, 150)"',
        },
      },
      null,
    );

    const summary = await runtime.start({
      workspaceId: h.workspaceA.id,
      projectId: h.project.id,
      id: saved.id,
      expectedRevision: saved.revision,
      selection: DEFAULT_SELECTION,
    });

    const runDir = path.join(
      h.paseoHome,
      "quick-actions",
      encodeQuickActionWorkspaceDir(h.workspaceA.id),
      summary.runId,
    );
    // Make events.jsonl read-only so subsequent event flush fails cleanly.
    await chmod(path.join(runDir, "events.jsonl"), 0o400);
    await chmod(runDir, 0o500);

    try {
      const terminal = await waitForTerminal(runtime, h.workspaceA.id, summary.runId);
      expect(terminal.state).toBe("failed");

      const detail = await runtime.inspect(h.workspaceA.id, summary.runId);
      expect(detail.run.unsaved).toBe(true);
      expect(detail.run.error).toBeTruthy();
    } finally {
      await chmod(runDir, 0o700).catch(() => undefined);
      await chmod(path.join(runDir, "events.jsonl"), 0o600).catch(() => undefined);
      await runtime.shutdown();
    }
  });

  it("redacts structured JSON, escaped JSON, and quoted-key secrets across logs, run.json, and AI prompts", async () => {
    // Direct unit checks for structured & cross-chunk JSON logs
    const jsonLine = JSON.stringify({
      token: "jsonTok_sample123",
      password: "jsonPwd_sample456",
      apiKey: "jsonKey_sample789",
      nested: JSON.stringify({ client_secret: "nestedSec_999" }),
    });
    const redactedDirect = redactQuickActionText(jsonLine);
    expect(redactedDirect).not.toContain("jsonTok_sample123");
    expect(redactedDirect).not.toContain("jsonPwd_sample456");
    expect(redactedDirect).not.toContain("jsonKey_sample789");
    expect(redactedDirect).not.toContain("nestedSec_999");

    const streamRedactor = new StreamingQuickActionRedactor();
    const streamed =
      streamRedactor.push('{"token":"split_') +
      streamRedactor.push('tok_val","password":"split_pwd_val"}\n') +
      streamRedactor.flush();
    expect(streamed).not.toContain("split_tok_val");
    expect(streamed).not.toContain("split_pwd_val");

    // End-to-end runtime + AI fallback prompt check
    const h = await createTestHarness();
    let observedPrompt = "";
    const agentSpy = vi.fn<RunActionAgentFn>(async (input) => {
      observedPrompt = buildQuickActionAgentPrompt({
        run: input.run,
        failedStep: input.failedStep,
        failedStepNumber: input.failedStepNumber,
        logTail: input.logTail,
      });
      return { outcome: "completed", finalText: "Diagnosed JSON error" };
    });
    const runtime = h.createRuntime(agentSpy);

    const saved = await saveActionFile(
      h.projectRoot,
      "json-secret-fail",
      {
        definition: {
          name: "JSON Secret Check",
          command:
            'node -e \'console.error(JSON.stringify({ token: "sample123", password: "sample456", accessToken: "acc789" })); process.exit(4)\'',
        },
      },
      null,
    );

    const summary = await runtime.start({
      workspaceId: h.workspaceA.id,
      projectId: h.project.id,
      id: saved.id,
      expectedRevision: saved.revision,
      selection: DEFAULT_SELECTION,
    });
    await waitForTerminal(runtime, h.workspaceA.id, summary.runId);
    const detail = await runtime.inspect(h.workspaceA.id, summary.runId);

    const eventsJson = JSON.stringify(detail.events);
    const runJson = JSON.stringify(detail.run);
    for (const secret of ["sample123", "sample456", "acc789"]) {
      expect(eventsJson).not.toContain(secret);
      expect(runJson).not.toContain(secret);
      expect(observedPrompt).not.toContain(secret);
    }
    expect(eventsJson).toContain("[redacted]");
    await runtime.shutdown();
  });

  it("blocks and discards an in-flight start when workspace archiving runs during createActiveRun", async () => {
    const h = await createTestHarness();
    const runtime = h.createRuntime();
    const markerPath = path.join(h.workspaceA.directory, "archive-race-marker.txt");

    const saved = await saveActionFile(
      h.projectRoot,
      "archive-race",
      {
        definition: {
          name: "Archive race",
          command: `node -e "require('node:fs').writeFileSync(${JSON.stringify(markerPath)}, 'ran')"`,
        },
      },
      null,
    );

    const enteredCreate = Promise.withResolvers<void>();
    const releaseCreate = Promise.withResolvers<void>();
    const origCreate = QuickActionRunStore.prototype.createActiveRun;
    const createSpy = vi
      .spyOn(QuickActionRunStore.prototype, "createActiveRun")
      .mockImplementation(async function (this: QuickActionRunStore, ...args) {
        const result = await origCreate.apply(this, args);
        enteredCreate.resolve();
        await releaseCreate.promise;
        return result;
      });

    try {
      const startPromise = runtime.start({
        workspaceId: h.workspaceA.id,
        projectId: h.project.id,
        id: saved.id,
        expectedRevision: saved.revision,
        selection: DEFAULT_SELECTION,
      });

      await enteredCreate.promise;
      expect(runtime.isRunning(h.workspaceA.id)).toBe(true);

      runtime.setArchiving([h.workspaceA.id], true);
      let stopResolved = false;
      const stopPromise = runtime.stopWorkspace(h.workspaceA.id).then(() => {
        stopResolved = true;
      });

      await delay(30);
      // stopWorkspace MUST wait for the in-flight start admission instead of returning early.
      expect(stopResolved).toBe(false);

      releaseCreate.resolve();
      await stopPromise;
      expect(stopResolved).toBe(true);

      await expect(startPromise).rejects.toSatisfy(
        (err: unknown) => isQuickActionError(err) && err.code === "action_denied",
      );

      // Give any accidental background spawn time to run if it existed.
      await delay(100);
      await expect(access(markerPath)).rejects.toThrow();

      // No orphaned running record remains on disk.
      const page = await runtime.list(h.workspaceA.id);
      expect(page.runs).toHaveLength(0);
    } finally {
      createSpy.mockRestore();
      runtime.setArchiving([h.workspaceA.id], false);
      await runtime.shutdown();
    }
  });

  it("blocks and discards an in-flight start when daemon shutdown runs during createActiveRun", async () => {
    const h = await createTestHarness();
    const runtime = h.createRuntime();
    const markerPath = path.join(h.workspaceA.directory, "shutdown-race-marker.txt");

    const saved = await saveActionFile(
      h.projectRoot,
      "shutdown-race",
      {
        definition: {
          name: "Shutdown race",
          command: `node -e "require('node:fs').writeFileSync(${JSON.stringify(markerPath)}, 'ran')"`,
        },
      },
      null,
    );

    const enteredCreate = Promise.withResolvers<void>();
    const releaseCreate = Promise.withResolvers<void>();
    const origCreate = QuickActionRunStore.prototype.createActiveRun;
    const createSpy = vi
      .spyOn(QuickActionRunStore.prototype, "createActiveRun")
      .mockImplementation(async function (this: QuickActionRunStore, ...args) {
        const result = await origCreate.apply(this, args);
        enteredCreate.resolve();
        await releaseCreate.promise;
        return result;
      });

    try {
      const startPromise = runtime.start({
        workspaceId: h.workspaceA.id,
        projectId: h.project.id,
        id: saved.id,
        expectedRevision: saved.revision,
        selection: DEFAULT_SELECTION,
      });

      await enteredCreate.promise;
      let shutdownResolved = false;
      const shutdownPromise = runtime.shutdown().then(() => {
        shutdownResolved = true;
      });

      await delay(30);
      expect(shutdownResolved).toBe(false);

      releaseCreate.resolve();
      await shutdownPromise;
      expect(shutdownResolved).toBe(true);

      await expect(startPromise).rejects.toSatisfy(
        (err: unknown) => isQuickActionError(err) && err.code === "action_denied",
      );

      await delay(100);
      await expect(access(markerPath)).rejects.toThrow();

      const freshRuntime = h.createRuntime();
      const page = await freshRuntime.list(h.workspaceA.id);
      expect(page.runs).toHaveLength(0);
      await freshRuntime.shutdown();
    } finally {
      createSpy.mockRestore();
    }
  });

  it("coalesces 2+ MiB continuous log bursts with bounded 1 MiB file size and bounded heap/queue", async () => {
    const h = await createTestHarness();
    const store = new QuickActionRunStore({
      paseoHome: h.paseoHome,
      logger: pino({ level: "silent" }),
    });
    const runId = "22222222-2222-4222-8222-222222222222";
    const now = new Date().toISOString();

    await store.createActiveRun({
      runId,
      workspaceId: h.workspaceA.id,
      projectId: h.project.id,
      actionId: "big-log",
      name: "Big Log",
      mode: "fallback",
      version: 1,
      state: "running",
      startedAt: now,
      currentStep: 1,
      totalSteps: 1,
      revision: "b".repeat(64),
      definition: { name: "Big Log", command: "echo big" },
      selection: DEFAULT_SELECTION,
      cwd: h.workspaceA.directory,
      branch: null,
      steps: [{ name: "Big Log", command: "echo big", state: "running", startedAt: now, exitCode: null }],
      changedFiles: [],
      truncated: false,
    });

    const chunk = `${"L".repeat(16 * 1024 - 1)}\n`;
    const totalBatches = 160; // ~2.5 MiB
    const heapBefore = process.memoryUsage().heapUsed;
    for (let i = 0; i < totalBatches; i += 1) {
      store.appendLog(runId, 1, "stdout", chunk);
    }
    const heapDeltaMiB = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);

    await store.flushRun(runId);

    const eventsPath = path.join(
      h.paseoHome,
      "quick-actions",
      encodeQuickActionWorkspaceDir(h.workspaceA.id),
      runId,
      "events.jsonl",
    );
    const fileStat = await stat(eventsPath);
    expect(fileStat.size).toBeLessThanOrEqual(1024 * 1024);
    // Previously queued 1 MiB snapshot per batch (~67 MiB+); coalesced drain keeps delta well bounded.
    expect(heapDeltaMiB).toBeLessThan(25);

    const detail = await store.inspect(h.workspaceA.id, runId, 1);
    expect(detail.run.truncated).toBe(true);
    expect(detail.reset).toBe(true);
  });

  it("recovers interrupted run with version strictly above pre-restart streamed log versions", async () => {
    const h = await createTestHarness();
    const storeBeforeCrash = new QuickActionRunStore({
      paseoHome: h.paseoHome,
      logger: pino({ level: "silent" }),
    });
    const runId = "33333333-3333-4333-8333-333333333333";
    const now = new Date().toISOString();
    const streamedVersions: number[] = [];

    await storeBeforeCrash.createActiveRun(
      {
        runId,
        workspaceId: h.workspaceA.id,
        projectId: h.project.id,
        actionId: "crash-test",
        name: "Crash Test",
        mode: "fallback",
        version: 1,
        state: "running",
        startedAt: now,
        currentStep: 1,
        totalSteps: 1,
        revision: "c".repeat(64),
        definition: { name: "Crash Test", command: "npm test" },
        selection: DEFAULT_SELECTION,
        cwd: h.workspaceA.directory,
        branch: null,
        steps: [{ name: "Crash Test", command: "npm test", state: "running", startedAt: now, exitCode: null }],
        changedFiles: [],
        truncated: false,
      },
      {
        onBatchPersisted: (summary) => {
          streamedVersions.push(summary.version);
        },
      },
    );

    // Push multiple log batches (bumping in-memory version without rewriting run.json).
    for (let i = 0; i < 6; i += 1) {
      storeBeforeCrash.appendLog(runId, 1, "stdout", `line-${i}\n`);
      await storeBeforeCrash.flushRun(runId);
    }

    const preRestartVersion = Math.max(...streamedVersions);
    expect(preRestartVersion).toBeGreaterThan(2);

    // Simulate daemon restart by creating a brand new store/runtime over the same paseoHome.
    const runtimeAfterRestart = h.createRuntime();
    const page = await runtimeAfterRestart.list(h.workspaceA.id);
    expect(page.runs).toHaveLength(1);
    expect(page.runs[0]?.state).toBe("interrupted");
    expect(page.runs[0]!.version).toBeGreaterThan(preRestartVersion);

    const detail = await runtimeAfterRestart.inspect(h.workspaceA.id, runId);
    expect(detail.run.state).toBe("interrupted");
    expect(detail.run.version).toBeGreaterThan(preRestartVersion);
    await runtimeAfterRestart.shutdown();
  });

  it("propagates live AI activity events into RunSummary, list(), and inspect() immediately", async () => {
    const h = await createTestHarness();
    const emitStep = Promise.withResolvers<void>();
    const finishAi = Promise.withResolvers<void>();
    const observedSummaries: RunSummary[] = [];

    const agentSpy = vi.fn<RunActionAgentFn>(async (input) => {
      input.onAgent("agent-live-1");
      await emitStep.promise;

      input.onEvent({
        type: "agent_stream",
        agentId: "agent-live-1",
        timestamp: new Date().toISOString(),
        event: {
          type: "working_intent",
          intent: "Reading src/main.ts",
        },
      });
      await delay(30);

      input.onEvent({
        type: "agent_stream",
        agentId: "agent-live-1",
        timestamp: new Date().toISOString(),
        event: {
          type: "timeline",
          provider: "omp",
          item: {
            type: "tool_call",
            callId: "call-read-1",
            name: "read",
            status: "completed",
            detail: { type: "read", filePath: "src/app.ts" },
          },
        },
      });

      await finishAi.promise;
      return { outcome: "completed", finalText: "Done reviewing." };
    });

    const runtime = h.createRuntime(agentSpy);
    const unsub = runtime.subscribe((summary) => observedSummaries.push(summary));

    const saved = await saveActionFile(
      h.projectRoot,
      "live-ai-review",
      { definition: { name: "Live AI Review", prompt: "Inspect codebase" } },
      null,
    );

    const summary = await runtime.start({
      workspaceId: h.workspaceA.id,
      projectId: h.project.id,
      id: saved.id,
      expectedRevision: saved.revision,
      selection: DEFAULT_SELECTION,
    });

    emitStep.resolve();
    await delay(120);

    const listed = await runtime.list(h.workspaceA.id);
    const detail = await runtime.inspect(h.workspaceA.id, summary.runId);

    expect(observedSummaries.some((s) => s.activity === "Reading src/main.ts")).toBe(true);
    expect(listed.runs[0]?.activity).toContain("src/app.ts");
    expect(detail.run.activity).toContain("src/app.ts");
    expect(detail.run.activity).not.toBe("Starting AI...");

    finishAi.resolve();
    await waitForTerminal(runtime, h.workspaceA.id, summary.runId);
    unsub();
    await runtime.shutdown();
  });
});
