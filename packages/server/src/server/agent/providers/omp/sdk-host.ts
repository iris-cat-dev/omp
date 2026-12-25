import { createRequire } from "node:module";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { resolveOmpCodexCatalogPreloadPath } from "./sdk-host-command.js";
import { createCodexCatalogFetch } from "./codex-catalog-policy.js";
import { hasOmpSdkTeamWorker, resolveOmpSdkInstallation } from "./sdk-installation.js";
import { createServiceTierBridge, type ServiceTierModel } from "./service-tier-extension.js";
import {
  OMP_SDK_LAUNCH_ENV,
  OMP_SDK_TEAM_ACCOUNT_REQUIRED,
  OMP_SDK_TEAM_ACCOUNT_VERSION,
  OMP_SDK_TEAM_WORKER_REQUIRED,
  OMP_SDK_TEAM_WORKER_VERSION,
  OmpSdkHostLaunchSchema,
  type OmpSdkHostLaunch,
} from "./sdk-host-protocol.js";

const hostModule = z.object({
  NODE_RPC_SANDBOX_VERSION: z.number().optional(),
  NODE_RPC_DESKTOP_TEAM_WORKER_VERSION: z.unknown().optional(),
  NODE_RPC_DESKTOP_TEAM_ACCOUNT_VERSION: z.unknown().optional(),
  startNodeRpcHost: z.custom<(options: OmpSdkHostLaunch) => Promise<never>>(
    (value) => typeof value === "function",
    "The selected SDK does not export startNodeRpcHost; rebuild its Node artifacts",
  ),
});
const daemonHostModule = z.object({
  stopNodeRpcDaemon: z.custom<(input: { cwd: string; name: string; id?: string }) => Promise<void>>(
    (value) => typeof value === "function",
    "The selected SDK does not export stopNodeRpcDaemon; rebuild its Node artifacts",
  ),
});
const pluginHostModule = z.object({
  runNodePluginCommand: z.custom<(args: readonly string[]) => Promise<void>>(
    (value) => typeof value === "function",
    "The selected SDK does not export runNodePluginCommand; rebuild its Node artifacts",
  ),
});

interface NativeWorkerSession {
  model?: ServiceTierModel;
  approvalMode: string;
  extensionRunner?: { desktopTeamWorker?: { readOnly: boolean } };
  serviceTierByFamily: Readonly<Record<string, string | undefined>>;
  setServiceTierFamily(family: "openai", tier: "priority" | "ultrafast" | undefined): void;
}

const workerTierSdk = z.object({
  MAIN_AGENT_ID: z.string().min(1),
  AgentRegistry: z.custom<{
    global(): { get(id: string): { session: NativeWorkerSession | null } | undefined };
  }>(
    (value) =>
      typeof value === "function" && "global" in value && typeof value.global === "function",
  ),
});

// The SDK ignores Worker extensions. Resolve Main on every bridge request:
// the SDK installs the Worker role during RPC startup, after the bridge binds.
async function startWorkerTierBridge(sdk: unknown, modelId: string | undefined) {
  const { MAIN_AGENT_ID, AgentRegistry } = workerTierSdk.parse(sdk);
  const registry = AgentRegistry.global();
  const worker = () => {
    const session = registry.get(MAIN_AGENT_ID)?.session;
    if (
      !session?.extensionRunner?.desktopTeamWorker ||
      session.approvalMode !== "yolo" ||
      !session.model ||
      `${session.model.provider}/${session.model.id}` !== modelId ||
      !session.serviceTierByFamily ||
      typeof session.setServiceTierFamily !== "function"
    ) {
      throw new Error("OMP Team Worker service tier control is unavailable");
    }
    return session;
  };
  const bridge = createServiceTierBridge({
    getServiceTiers: () => worker().serviceTierByFamily,
    setServiceTier: (family, tier) => worker().setServiceTierFamily(family, tier),
  });
  await bridge.start({
    get model() {
      return worker().model;
    },
  });
  return bridge;
}

function parseHostLaunch(root: string) {
  const launch = OmpSdkHostLaunchSchema.parse(
    JSON.parse(process.env[OMP_SDK_LAUNCH_ENV] ?? "null"),
  );
  if (launch.enableTeamWorkerSpeed && !launch.desktopTeamWorker) {
    throw new Error(OMP_SDK_TEAM_WORKER_REQUIRED);
  }
  if (
    launch.desktopTeamWorker &&
    (launch.sandbox ||
      launch.noSession ||
      launch.protocolMode !== "rpc-ui" ||
      launch.desktopPluginPrompts ||
      launch.desktopPlanMode ||
      !hasOmpSdkTeamWorker(root))
  ) {
    throw new Error(OMP_SDK_TEAM_WORKER_REQUIRED);
  }
  if (
    launch.desktopTeamAccountId !== undefined &&
    (launch.sandbox ||
      launch.noSession ||
      launch.protocolMode !== "rpc-ui" ||
      !hasOmpSdkTeamWorker(root, true))
  ) {
    throw new Error(OMP_SDK_TEAM_ACCOUNT_REQUIRED);
  }
  return launch;
}

/** One child owns either an SDK agent session or a one-shot native management command. */
export async function runOmpSdkHost(): Promise<void> {
  const installation = await resolveOmpSdkInstallation();
  if (process.argv[2] === "--version" && process.argv.length === 3) {
    process.stdout.write(`omp/${installation.version}\n`);
    return;
  }
  if (process.argv[2] === "--stop-daemon" && process.argv.length === 4) {
    const sdk = daemonHostModule.parse(createRequire(import.meta.url)(installation.rpcEntry));
    await sdk.stopNodeRpcDaemon({
      cwd: process.cwd(),
      name: process.argv[3]!,
      id: process.env.OMP_DESKTOP_STOP_DAEMON_ID,
    });
    return;
  }
  if (process.argv[2] === "plugin") {
    const entry = path.join(installation.root, "dist", "node", "plugins.mjs");
    const sdk = pluginHostModule.parse(createRequire(import.meta.url)(entry));
    await sdk.runNodePluginCommand(process.argv.slice(2));
    return;
  }
  if (process.argv.length !== 2)
    throw new Error(
      "The SDK host accepts its private launch configuration through the environment",
    );
  const { enableTeamWorkerSpeed, ...launch } = parseHostLaunch(installation.root);
  if (!path.isAbsolute(launch.cwd)) throw new Error("OMP SDK cwd must be absolute");
  process.chdir(launch.cwd);
  // Catalog policy must wrap fetch and database access before SDK initialization.
  const load = createRequire(import.meta.url);
  load(resolveOmpCodexCatalogPreloadPath());
  const sdk = hostModule.parse(load(installation.rpcEntry));
  if (
    launch.desktopTeamWorker &&
    sdk.NODE_RPC_DESKTOP_TEAM_WORKER_VERSION !== OMP_SDK_TEAM_WORKER_VERSION
  ) {
    throw new Error(OMP_SDK_TEAM_WORKER_REQUIRED);
  }
  if (
    launch.desktopTeamAccountId !== undefined &&
    sdk.NODE_RPC_DESKTOP_TEAM_ACCOUNT_VERSION !== OMP_SDK_TEAM_ACCOUNT_VERSION
  ) {
    throw new Error(OMP_SDK_TEAM_ACCOUNT_REQUIRED);
  }
  const workerTierBridge = enableTeamWorkerSpeed
    ? await startWorkerTierBridge(load(installation.sdkEntry), launch.model)
    : undefined;
  // SDK initialization installs its undici proxy fetch onto globalThis.fetch on Node,
  // replacing the preload wrapper. Re-wrap so the Codex catalog guard stays outermost.
  globalThis.fetch = createCodexCatalogFetch(globalThis.fetch);
  if (launch.sandbox) {
    const requiredVersion = launch.sandbox.imageGeneration
      ? 3
      : launch.sandbox.javascript || launch.sandbox.network
        ? 2
        : 1;
    const version = sdk.NODE_RPC_SANDBOX_VERSION;
    if ((version !== 1 && version !== 2 && version !== 3) || version < requiredVersion)
      throw new Error(
        `Selected SDK lacks mandatory sandbox support (NODE_RPC_SANDBOX_VERSION=${requiredVersion}); rebuild or update the SDK`,
      );
  }
  try {
    await sdk.startNodeRpcHost(launch);
  } finally {
    workerTierBridge?.stop();
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void runOmpSdkHost().catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
      () => process.exit(1),
    );
  });
}
