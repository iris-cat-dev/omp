import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OMP_MODES } from "@omp-desktop/protocol/provider-manifest";
import type { ActionModel, RunSummary } from "@omp-desktop/protocol/quick-actions";
import { DaemonClient } from "../../../client/src/daemon-client.js";
import type {
  AgentClient,
  AgentSession,
  AgentSessionConfig,
  FetchCatalogOptions,
} from "./agent/agent-sdk-types.js";
import { ompHistoryRuntimeSettings } from "./agent/providers/omp/test-utils/history-sdk.js";
import { OMP_WORKFLOW_FEATURE_ID } from "./agent/providers/omp/workflow-config.js";
import { createTestAgentClients } from "./test-utils/fake-agent-client.js";
import { createTestPaseoDaemon } from "./test-utils/paseo-daemon.js";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempGitProject(): Promise<{ projectRoot: string; secondWorkspace: string }> {
  const projectRoot = await mkdtemp(path.join(tmpdir(), "omp-qa-e2e-proj-"));
  const secondWorkspace = await mkdtemp(path.join(tmpdir(), "omp-qa-e2e-ws2-"));
  tempDirs.push(projectRoot, secondWorkspace);

  await execFileAsync("git", ["init", "-b", "main"], { cwd: projectRoot });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: projectRoot });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: projectRoot });
  await writeFile(path.join(projectRoot, "README.md"), "# Test\n", "utf8");
  await execFileAsync("git", ["add", "."], { cwd: projectRoot });
  await execFileAsync("git", ["commit", "-m", "initial"], { cwd: projectRoot });
  await writeFile(path.join(secondWorkspace, "README.md"), "# Workspace 2\n", "utf8");
  return { projectRoot, secondWorkspace };
}

function createOmpTestClient(onCreateSession?: (config: AgentSessionConfig) => void): AgentClient {
  const baseClients = createTestAgentClients();
  const base = baseClients.codex!;
  return {
    provider: "omp",
    capabilities: base.capabilities,
    async isAvailable() {
      return true;
    },
    async fetchCatalog(_options: FetchCatalogOptions) {
      return {
        models: [
          {
            provider: "omp",
            id: "omp-test-model",
            label: "OMP Test Model",
            isDefault: true,
            thinkingOptions: [
              { id: "low", label: "Low" },
              { id: "high", label: "High" },
            ],
            defaultThinkingOptionId: "low",
          },
        ],
        modes: [...OMP_MODES],
      };
    },
    async createSession(config, launchContext): Promise<AgentSession> {
      onCreateSession?.(config);
      return base.createSession({ ...config, provider: "omp" }, launchContext);
    },
    async resumeSession(handle, overrides, launchContext): Promise<AgentSession> {
      return base.resumeSession(handle, { ...overrides, provider: "omp" }, launchContext);
    },
  };
}

const OMP_SELECTION: ActionModel = {
  provider: "omp",
  model: "omp-test-model",
};

async function waitForTerminalViaClient(
  client: DaemonClient,
  workspaceId: string,
  runId: string,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const detail = await client.inspectQuickActionRun({ workspaceId, runId });
    if (
      detail.run.state === "succeeded" ||
      detail.run.state === "failed" ||
      detail.run.state === "canceled" ||
      detail.run.state === "interrupted"
    ) {
      return;
    }
    await delay(40);
  }
  throw new Error(`Timed out waiting for run ${runId} via DaemonClient`);
}

beforeEach(() => {
  vi.stubEnv("OMP_DESKTOP_SDK_ROOT", ompHistoryRuntimeSettings.ompSdkPath);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("Quick Actions E2E", () => {
  it(
    "supports CRUD, concurrent start dedupe, scoped updates, reconnect recovery, OMP read-only workflow verification, and archive-before-removal",
    async () => {
      const { projectRoot, secondWorkspace } = await makeTempGitProject();
      const observedSessionConfigs: AgentSessionConfig[] = [];
      const clients = {
        ...createTestAgentClients(),
        omp: createOmpTestClient((cfg) => observedSessionConfigs.push(cfg)),
      };

      const daemon = await createTestPaseoDaemon({
        agentClients: clients,
        providerOverrides: { omp: { enabled: true } },
      });
      const clientA = new DaemonClient({
        url: `ws://127.0.0.1:${daemon.port}/ws`,
        clientId: "qa-window-a",
      });
      const clientB = new DaemonClient({
        url: `ws://127.0.0.1:${daemon.port}/ws`,
        clientId: "qa-window-b",
      });
      const clientOtherWs = new DaemonClient({
        url: `ws://127.0.0.1:${daemon.port}/ws`,
        clientId: "qa-window-other-ws",
      });

      try {
        await Promise.all([clientA.connect(), clientB.connect(), clientOtherWs.connect()]);

        // 1. Handshake advertises quickActions: true
        expect(clientA.getLastServerInfoMessage()?.features?.quickActions).toBe(true);

        // Register project + two workspaces via real DaemonClient RPCs
        const createdWs1 = await clientA.createWorkspace({
          source: { kind: "directory", path: projectRoot },
          title: "Main Workspace",
        });
        expect(createdWs1.error).toBeNull();
        expect(createdWs1.workspace).not.toBeNull();
        const ws1 = createdWs1.workspace!;
        const projectId = ws1.projectId;

        const createdWs2 = await clientA.createWorkspace({
          source: { kind: "directory", path: secondWorkspace, projectId },
          title: "Second Workspace",
        });
        expect(createdWs2.error).toBeNull();
        expect(createdWs2.workspace).not.toBeNull();
        const ws2 = createdWs2.workspace!;
        expect(ws2.projectId).toBe(projectId);

        // Subscribe each client to its own workspace runs
        const updatesA: RunSummary[] = [];
        const updatesB: RunSummary[] = [];
        const updatesOtherWs: RunSummary[] = [];
        clientA.on("quick_action.run.update", (msg) => updatesA.push(msg.payload.summary));
        clientB.on("quick_action.run.update", (msg) => updatesB.push(msg.payload.summary));
        clientOtherWs.on("quick_action.run.update", (msg) =>
          updatesOtherWs.push(msg.payload.summary),
        );

        await clientA.listQuickActionRuns({ workspaceId: ws1.id });
        await clientB.listQuickActionRuns({ workspaceId: ws1.id });
        await clientOtherWs.listQuickActionRuns({ workspaceId: ws2.id });

        // 2. CRUD: list empty -> save -> read -> reject stale save -> update
        const emptyList = await clientA.listQuickActions({ projectId });
        expect(emptyList.files).toEqual([]);
        expect(emptyList.watchPath).toBe(".");

        const savedCheck = await clientA.saveQuickAction({
          projectId,
          id: "check-fail",
          expectedRevision: null,
          definition: {
            name: "Check with default diagnosis",
            steps: [
              { name: "Step 1", command: 'node -e "console.log(\'step 1 ok\')"' },
              {
                name: "Step 2",
                command: 'node -e "setTimeout(() => { console.error(\'boom\'); process.exit(3); }, 200)"',
              },
              { name: "Step 3", command: 'node -e "console.log(\'skipped\')"' },
            ],
          },
        });

        const rawSource = await clientA.readQuickAction({
          projectId,
          id: "check-fail",
        });
        expect(rawSource.revision).toBe(savedCheck.revision);
        expect(rawSource.yaml).toContain("Check with default diagnosis");

        // Stale revision rejected on start
        await expect(
          clientA.startQuickAction({
            workspaceId: ws1.id,
            projectId,
            id: "check-fail",
            expectedRevision: "0".repeat(64),
            selection: OMP_SELECTION,
          }),
        ).rejects.toThrow();

        // 3. Two windows concurrently starting same action produce ONE run;
        //    other-workspace client receives ZERO cross-workspace pushes.
        const [startedA, startedB] = await Promise.all([
          clientA.startQuickAction({
            workspaceId: ws1.id,
            projectId,
            id: "check-fail",
            expectedRevision: savedCheck.revision,
            selection: OMP_SELECTION,
          }),
          clientB.startQuickAction({
            workspaceId: ws1.id,
            projectId,
            id: "check-fail",
            expectedRevision: savedCheck.revision,
            selection: OMP_SELECTION,
          }),
        ]);
        expect(startedA.runId).toBe(startedB.runId);

        // Disconnect clientB mid-run, wait for completion, then reconnect clientB and recover
        await clientB.close();
        await waitForTerminalViaClient(clientA, ws1.id, startedA.runId);

        const finalDetail = await clientA.inspectQuickActionRun({
          workspaceId: ws1.id,
          runId: startedA.runId,
        });
        expect(finalDetail.run.state).toBe("failed");
        expect(finalDetail.run.aiOutcome).toBe("completed");
        expect(finalDetail.run.steps.map((s) => s.state)).toEqual([
          "succeeded",
          "failed",
          "skipped",
        ]);
        // Default fallback diagnosis MUST use OMP ask mode + chat (read-only) workflow
        expect(observedSessionConfigs.length).toBe(1);
        expect(observedSessionConfigs[0]?.modeId).toBe("ask");
        expect(observedSessionConfigs[0]?.featureValues?.[OMP_WORKFLOW_FEATURE_ID]).toBe("chat");

        // Cross-workspace isolation: ws2 client saw ZERO updates for ws1
        expect(updatesOtherWs).toEqual([]);
        expect(updatesA.some((u) => u.runId === startedA.runId && u.state === "failed")).toBe(true);

        // Reconnect clientB and verify history + incremental inspect recover cleanly
        const clientBReconnected = new DaemonClient({
          url: `ws://127.0.0.1:${daemon.port}/ws`,
          clientId: "qa-window-b-reconnected",
        });
        try {
          await clientBReconnected.connect();
          const recoveredPage = await clientBReconnected.listQuickActionRuns({
            workspaceId: ws1.id,
          });
          expect(recoveredPage.runs.some((r) => r.runId === startedA.runId)).toBe(true);
          const recoveredDetail = await clientBReconnected.inspectQuickActionRun({
            workspaceId: ws1.id,
            runId: startedA.runId,
          });
          expect(recoveredDetail.run.state).toBe("failed");
          expect(recoveredDetail.events.length).toBeGreaterThan(0);
        } finally {
          await clientBReconnected.close();
        }

        // 4. Custom-prompt AI execution attaches as child when root exists and uses standard workflow
        const savedAgent = await clientA.saveQuickAction({
          projectId,
          id: "ai-review",
          expectedRevision: null,
          definition: {
            name: "AI Review",
            prompt: "Review the README.",
          },
        });
        const agentRun = await clientA.startQuickAction({
          workspaceId: ws1.id,
          projectId,
          id: savedAgent.id,
          expectedRevision: savedAgent.revision,
          selection: OMP_SELECTION,
        });
        await waitForTerminalViaClient(clientA, ws1.id, agentRun.runId);
        const agentDetail = await clientA.inspectQuickActionRun({
          workspaceId: ws1.id,
          runId: agentRun.runId,
        });
        expect(agentDetail.run.state).toBe("succeeded");
        expect(agentDetail.run.agentId).toBeTruthy();
        expect(observedSessionConfigs.length).toBe(2);
        expect(observedSessionConfigs[1]?.featureValues?.[OMP_WORKFLOW_FEATURE_ID]).toBe(
          "standard",
        );

        // 5. Archiving workspace refuses onlyIfEmpty while quick action runs,
        //    and full archive stops the active quick action BEFORE removing contents.
        const savedSlow = await clientA.saveQuickAction({
          projectId,
          id: "slow-archive-test",
          expectedRevision: null,
          definition: {
            name: "Slow archive test",
            command: 'node -e "setTimeout(() => console.log(\'slow\'), 20000)"',
          },
        });
        const slowRun = await clientOtherWs.startQuickAction({
          workspaceId: ws2.id,
          projectId,
          id: savedSlow.id,
          expectedRevision: savedSlow.revision,
          selection: OMP_SELECTION,
        });

        const onlyIfEmptyRes = await clientOtherWs.archiveWorkspace(ws2.id, { onlyIfEmpty: true });
        expect(onlyIfEmptyRes.skipped).toBe(true);
        expect(onlyIfEmptyRes.archivedAt).toBeNull();

        const archiveRes = await clientOtherWs.archiveWorkspace(ws2.id);
        expect(archiveRes.error).toBeNull();
        expect(archiveRes.archivedAt).toBeTruthy();

        const slowDetail = await clientOtherWs.inspectQuickActionRun({
          workspaceId: ws2.id,
          runId: slowRun.runId,
        });
        expect(slowDetail.run.state).toBe("canceled");

        // 6. Delete cleans up file
        const deleted = await clientA.deleteQuickAction({
          projectId,
          id: "slow-archive-test",
          expectedRevision: savedSlow.revision,
        });
        expect(deleted).toEqual({ id: "slow-archive-test" });
        const afterDelete = await clientA.listQuickActions({ projectId });
        expect(afterDelete.files.some((f) => f.id === "slow-archive-test")).toBe(false);
      } finally {
        await clientA.close().catch(() => undefined);
        await clientB.close().catch(() => undefined);
        await clientOtherWs.close().catch(() => undefined);
        await daemon.close();
      }
    },
    30_000,
  );
});
