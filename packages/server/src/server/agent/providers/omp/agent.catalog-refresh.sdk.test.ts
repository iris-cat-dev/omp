import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { OmpAgentClient } from "./agent.js";
import { ompHistoryRuntimeSettings } from "./test-utils/history-sdk.js";

test("manual catalog refresh discovers upstream changes despite a fresh native cache", async () => {
  let currentModel = "previous-model";
  const server = createServer((request, response) => {
    if (request.url !== "/v1/models") {
      response.writeHead(404).end();
      return;
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ data: [{ id: currentModel, context_length: 64000 }] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP model endpoint");
  const root = await mkdtemp(join(tmpdir(), "omp-catalog-refresh-"));
  const agentDir = join(root, ".omp", "agent");
  const client = new OmpAgentClient({
    logger: createTestLogger(),
    runtimeSettings: {
      ...ompHistoryRuntimeSettings,
      env: {
        HOME: root,
        USERPROFILE: root,
        OMP_CONFIG_DIR: ".omp",
        PI_CONFIG_DIR: ".omp",
        OMP_CODING_AGENT_DIR: agentDir,
        PI_CODING_AGENT_DIR: agentDir,
        OMP_AUTH_BROKER_URL: "",
        OMP_AUTH_BROKER_ACCOUNT_POOL_FILE: "",
        XDG_DATA_HOME: join(root, "data"),
        XDG_STATE_HOME: join(root, "state"),
        XDG_CACHE_HOME: join(root, "cache"),
      },
    },
  });
  const models = async (force: boolean) => {
    const catalog = await client.fetchCatalog({ scope: "global", force });
    return catalog.models
      .filter((model) => model.metadata?.provider === "refresh-test")
      .map((model) => model.id);
  };
  try {
    await mkdir(agentDir, { recursive: true });
    await writeFile(
      join(agentDir, "models.yml"),
      [
        "providers:",
        "  refresh-test:",
        `    baseUrl: http://127.0.0.1:${address.port}/v1`,
        "    api: openai-completions",
        "    auth: none",
        "    discovery:",
        "      type: openai-models-list",
        "",
      ].join("\n"),
    );
    expect(await models(false)).toEqual(["refresh-test/previous-model"]);

    currentModel = "newly-released-model";
    expect(await models(false)).toEqual(["refresh-test/previous-model"]);
    expect(await models(true)).toEqual(["refresh-test/newly-released-model"]);
    expect(await models(false)).toEqual(["refresh-test/newly-released-model"]);
  } finally {
    await client.shutdown();
    server.closeAllConnections();
    const closed = once(server, "close");
    server.close();
    await closed;
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
