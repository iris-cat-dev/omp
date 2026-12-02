import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pino from "pino";
import { expect, test, vi } from "vitest";
import type { ImageGenerationRuntimeConfig } from "../../../daemon-config-store.js";
import { mergeOmpDesktopRpcBootstrapIntoModelsYaml } from "./agent.js";
import type { OmpAgentMessage } from "./rpc-types.js";
import type { OmpRuntimeSession } from "./runtime.js";
import { OmpSdkRuntime } from "./sdk-runtime.js";
import { ompHistoryRuntimeSettings } from "./test-utils/history-sdk.js";

const model = { provider: "team-image-fixture", id: "offline-chat", api: "team-image-fixture" };
const imageConfig: ImageGenerationRuntimeConfig = {
  enabled: true,
  provider: "openai",
  backend: "chatgpt-subscription",
  model: "gpt-image-1",
  apiKeyConfigured: false,
};

async function sendAndReadTools(session: OmpRuntimeSession, text: string): Promise<string[]> {
  const finished = Promise.withResolvers<OmpAgentMessage | undefined>();
  const stop = session.onEvent((event) => {
    if (event.type === "desktop_plugin_prompt_request")
      session.sendPluginPromptResult!(event.id, []);
    if (event.type === "agent_end") {
      finished.resolve(event.messages?.findLast(({ role }) => role === "assistant"));
    }
  });
  try {
    await session.prompt(text);
    await expect(finished.promise).resolves.toMatchObject({
      content: [{ type: "text", text: "Fixture reply" }],
    });
    const context = await session.getPromptContext!();
    return context.categories.flatMap(({ id, entries }) =>
      id === "built-in-tools" || id === "custom-tools" ? entries.map(({ label }) => label) : [],
    );
  } finally {
    stop();
  }
}

test("keeps subscription image refresh out of a Team turn and restores images in Standard", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-team-image-"));
  const sdkRoot = ompHistoryRuntimeSettings.ompSdkPath!;
  vi.stubEnv("PASEO_DESKTOP_MANAGED", "1");
  vi.stubEnv("OMP_DESKTOP_SDK_ROOT", sdkRoot);
  vi.stubEnv("OMP_COMMAND", undefined);
  let session: OmpRuntimeSession | undefined;
  try {
    const agentDir = join(root, ".omp", "agent");
    await mkdir(agentDir, { recursive: true });
    await writeFile(join(agentDir, "models.yml"), mergeOmpDesktopRpcBootstrapIntoModelsYaml(""));
    // Load the same runtime-selected SDK as the child, not a workspace dependency.
    const { SqliteAuthCredentialStore } = await import(
      pathToFileURL(join(sdkRoot, "dist/node/modules/oh-my-pi/pi-ai/_root.mjs")).href
    );
    const credentials = await SqliteAuthCredentialStore.open(join(agentDir, "agent.db"));
    try {
      await credentials.saveOAuth("openai-codex", {
        access: "offline-access",
        refresh: "offline-refresh",
        expires: Date.now() + 86_400_000,
        accountId: "offline-image-account",
      });
    } finally {
      credentials.close();
    }
    const extension = join(root, "scripted-model.mjs");
    await writeFile(
      extension,
      `
      const model = ${JSON.stringify(model)};
      export default function (pi) {
        pi.registerProvider(model.provider, {
          api: model.api, baseUrl: "http://127.0.0.1:9", apiKey: "fixture",
          models: [{ id: model.id, name: "Offline chat", reasoning: false, input: ["text"],
            contextWindow: 32768, maxTokens: 1024,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
          streamSimple() {
            const message = { role: "assistant", provider: model.provider, model: model.id, api: model.api,
              content: [{ type: "text", text: "Fixture reply" }], stopReason: "stop", timestamp: 1,
              usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
            return { result: async () => message, async *[Symbol.asyncIterator]() {
              yield { type: "start", partial: { ...message, content: [] } };
              yield { type: "text_start", contentIndex: 0, partial: message };
              yield { type: "text_delta", contentIndex: 0, delta: "Fixture reply", partial: message };
              yield { type: "text_end", contentIndex: 0, content: "Fixture reply", partial: message };
              yield { type: "done", reason: "stop", message };
            } };
          },
        });
      }
    `,
    );
    const runtime = new OmpSdkRuntime({
      logger: pino({ level: "silent" }),
      runtimeSettings: {
        env: {
          HOME: root,
          USERPROFILE: root,
          PI_CONFIG_DIR: join(root, ".omp"),
          PI_CODING_AGENT_DIR: agentDir,
          OMP_PROFILE: "",
          PI_PROFILE: "",
          OMP_AUTH_BROKER_URL: "",
          OMP_AUTH_BROKER_TOKEN: "",
          XDG_CONFIG_HOME: join(root, "config"),
          XDG_DATA_HOME: join(root, "data"),
          XDG_STATE_HOME: join(root, "state"),
          XDG_CACHE_HOME: join(root, "cache"),
        },
      },
    });
    session = await runtime.startSession({
      cwd: root,
      protocolMode: "rpc-ui",
      model: `${model.provider}/${model.id}`,
      getImageGenerationConfig: () => imageConfig,
      extraArgs: ["--no-lsp", "--no-skills", "--no-rules", "--extension", extension],
    });
    expect(await sendAndReadTools(session, "Standard first")).toContain("generate_image");
    await session.setHostTools([
      {
        name: "team_list",
        description: "Read the Team roster",
        loadMode: "essential",
        parameters: { type: "object", properties: {} },
      },
    ]);
    await session.setActiveTools!(["read", "team_list"], "lead");
    expect(await sendAndReadTools(session, "Continue in Team")).toEqual(["read", "team_list"]);
    await session.setHostTools([]);
    await session.setActiveTools!(null);
    expect(await sendAndReadTools(session, "Back to Standard")).toContain("generate_image");
  } finally {
    await session?.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
