import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { OmpAgentClient } from "./agent.js";
import { ompHistoryRuntimeSettings } from "./test-utils/history-sdk.js";
import { createToolCatalog } from "./test-utils/omp-harness.js";

test.each([true, false])(
  "starts a Team Worker with Persistent and Fast without allowing later changes (readOnly=%s)",
  async (readOnly) => {
    const root = await mkdtemp(join(tmpdir(), "omp-team-thinking-"));
    const agentDir = join(root, ".omp", "agent");
    vi.stubEnv("PASEO_DESKTOP_MANAGED", "1");
    vi.stubEnv("OMP_DESKTOP_SDK_ROOT", ompHistoryRuntimeSettings.ompSdkPath);
    vi.stubEnv("OMP_COMMAND", undefined);
    const client = new OmpAgentClient({
      logger: createTestLogger(),
      runtimeSettings: {
        env: {
          HOME: root,
          USERPROFILE: root,
          OMP_CONFIG_DIR: ".omp",
          PI_CONFIG_DIR: ".omp",
          OMP_CODING_AGENT_DIR: agentDir,
          PI_CODING_AGENT_DIR: agentDir,
          OMP_PROFILE: "",
          PI_PROFILE: "",
          OMP_AUTH_BROKER_URL: "",
          OMP_AUTH_BROKER_ACCOUNT_POOL_FILE: "",
          OPENAI_CODEX_OAUTH_TOKEN: "",
          XDG_DATA_HOME: join(root, "data"),
          XDG_STATE_HOME: join(root, "state"),
          XDG_CACHE_HOME: join(root, "cache"),
        },
      },
    });
    try {
      await mkdir(agentDir, { recursive: true });
      // Use the bundled Codex model rules without credentials or an inference request.
      await writeFile(
        join(agentDir, "models.yml"),
        `providers:
  openai-codex:
    baseUrl: http://127.0.0.1:9
    api: openai-codex-responses
    auth: none
    models:
      - id: gpt-6.3-astra
        reasoning: true
`,
      );
      const model = "openai-codex/gpt-6.3-astra";
      const context = {
        desktopTeam: {
          available: true,
          worker: { readOnly },
          tools: createToolCatalog("team_list"),
        },
      };
      const session = await client.createSession(
        {
          provider: "omp",
          cwd: root,
          model,
          modeId: "full",
          thinkingOptionId: "persistent",
          featureValues: { fast_mode: "on" },
        },
        context,
      );
      try {
        await session.verifyTeamWorkerSpeed!(model, "on");
        await expect(session.setThinkingOption!("high")).rejects.toThrow(/Worker/);
        expect(await session.getRuntimeInfo()).toMatchObject({
          model,
          thinkingOptionId: "persistent",
        });
      } finally {
        await session.close();
      }
    } finally {
      await client.shutdown();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
);
