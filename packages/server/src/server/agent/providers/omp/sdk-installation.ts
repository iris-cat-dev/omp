import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { z } from "zod";
import type { ProviderRuntimeSettings } from "../../provider-launch-config.js";
import {
  OMP_SDK_ROOT_ENV,
  OMP_SDK_TEAM_ACCOUNT_VERSION,
  OMP_SDK_TEAM_WORKER_VERSION,
} from "./sdk-host-protocol.js";

const sdkMetadata = z.object({
  name: z.literal("@oh-my-pi/pi-coding-agent"),
  version: z.string().min(1),
  ompNodeSdk: z
    .object({
      profile: z.enum(["core", "full"]).optional(),
    })
    .optional(),
});
const desktopSdkMetadata = sdkMetadata.extend({
  ompNodeSdk: z.object({ target: z.literal("desktop") }),
});
const desktopTeamModules = z.object({
  version: z.literal(1),
  buildTarget: z.literal("desktop"),
  desktopTeamWorkerVersion: z.literal(OMP_SDK_TEAM_WORKER_VERSION),
});
const desktopTeamAccountModules = desktopTeamModules.extend({
  desktopTeamAccountVersion: z.literal(OMP_SDK_TEAM_ACCOUNT_VERSION),
});
const sdkIpcModule = z.object({
  ipcEndpoint: z.custom<(dir: string, name: string) => string>(
    (value) => typeof value === "function",
    "The selected SDK native module does not export ipcEndpoint",
  ),
});

export interface OmpSdkInstallation {
  root: string;
  version: string;
  profile: "core" | "full" | "unknown";
  sdkEntry: string;
  rpcEntry: string;
  workerEntry: string;
}

/** Read capability metadata without evaluating the SDK (which initializes process-wide hooks). */
export function hasOmpSdkTeamWorker(root: string, requireAccountSelection = false): boolean {
  try {
    const nodeDir = path.join(root, "dist", "node");
    return (
      desktopSdkMetadata.safeParse(
        JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")),
      ).success &&
      (requireAccountSelection ? desktopTeamAccountModules : desktopTeamModules).safeParse(
        JSON.parse(readFileSync(path.join(nodeDir, "modules.json"), "utf8")),
      ).success &&
      statSync(path.join(nodeDir, "rpc.mjs")).isFile()
    );
  } catch {
    return false;
  }
}

const sdkRequire = createRequire(import.meta.url);

function resolveInstalledSdkRoot(): string | undefined {
  try {
    return path.dirname(sdkRequire.resolve("@oh-my-pi/pi-coding-agent/package.json"));
  } catch (error) {
    if (
      !error ||
      typeof error !== "object" ||
      !("code" in error) ||
      // The stock CLI does not export package.json; the built Node SDK does.
      (error.code !== "MODULE_NOT_FOUND" && error.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED")
    )
      throw error;
    return undefined;
  }
}

/** Do not let provider or per-session overrides opt a different SDK or CLI into Team. */
export function supportsOmpDesktopTeamSdk(
  settings?: ProviderRuntimeSettings,
  env: Readonly<Record<string, string | undefined>> = process.env,
  requireAccountSelection = false,
): boolean {
  const bundledRoot = process.env[OMP_SDK_ROOT_ENV];
  if (
    process.env.PASEO_DESKTOP_MANAGED !== "1" ||
    process.env.OMP_COMMAND?.trim() ||
    env[OMP_SDK_ROOT_ENV] !== bundledRoot ||
    settings?.ompSdkPath !== undefined ||
    settings?.env?.[OMP_SDK_ROOT_ENV] !== undefined ||
    settings?.ompBackend === "cli" ||
    (settings?.command && settings.command.mode !== "default")
  ) {
    return false;
  }
  try {
    // Desktop-managed remote installations resolve their co-installed SDK via Node.
    const root = bundledRoot ?? resolveInstalledSdkRoot();
    return !!root && path.isAbsolute(root) && hasOmpSdkTeamWorker(root, requireAccountSelection);
  } catch {
    return false;
  }
}

/** Desktop owns its runtime; standalone servers may deliberately select an external CLI. */
export function resolveOmpBackend(
  settings?: Pick<ProviderRuntimeSettings, "ompBackend" | "ompSdkPath" | "env">,
  env: Readonly<Record<string, string | undefined>> = process.env,
): "sdk" | "cli" {
  if (env.PASEO_DESKTOP_MANAGED === "1") return "sdk";
  if (settings?.ompBackend) return settings.ompBackend;
  return settings?.ompSdkPath ||
    settings?.env?.[OMP_SDK_ROOT_ENV] ||
    env[OMP_SDK_ROOT_ENV] ||
    resolveInstalledSdkRoot()
    ? "sdk"
    : "cli";
}

function resolveOmpSdkRoot(
  settings?: Pick<ProviderRuntimeSettings, "ompSdkPath" | "env">,
  env?: Readonly<Record<string, string | undefined>>,
): string | undefined {
  return (
    settings?.ompSdkPath ??
    (env
      ? env[OMP_SDK_ROOT_ENV]
      : (settings?.env?.[OMP_SDK_ROOT_ENV] ?? process.env[OMP_SDK_ROOT_ENV])) ??
    resolveInstalledSdkRoot()
  );
}

/** Cold capability for the pinned Desktop build; custom SDKs must answer the native probe. */
export function supportsBundledOmpBtwSdk(
  settings: ProviderRuntimeSettings | undefined,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (
    process.env.PASEO_DESKTOP_MANAGED !== "1" ||
    settings?.ompSdkPath !== undefined ||
    settings?.env?.[OMP_SDK_ROOT_ENV] !== undefined ||
    env[OMP_SDK_ROOT_ENV] !== process.env[OMP_SDK_ROOT_ENV]
  )
    return false;
  try {
    const root = resolveOmpSdkRoot(settings, env);
    if (!root || !path.isAbsolute(root)) return false;
    const manifest = desktopSdkMetadata.parse(
      JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")),
    );
    // 18.14.0 is the checked-in Desktop SDK baseline with native side-question RPC.
    const match = /^(\d+)\.(\d+)\.\d+(?:[-+][\w.+-]+)?$/.exec(manifest.version);
    if (!match) return false;
    const major = Number(match[1]);
    return major > 18 || (major === 18 && Number(match[2]) >= 14);
  } catch {
    return false;
  }
}

/** Locate the selected SDK, never substituting a CLI executable or another package. */
export async function resolveOmpSdkInstallation(
  settings?: Pick<ProviderRuntimeSettings, "ompSdkPath" | "env">,
  env?: Readonly<Record<string, string | undefined>>,
): Promise<OmpSdkInstallation> {
  const root = resolveOmpSdkRoot(settings, env);
  if (!root) {
    throw new Error(
      "No built OMP Node SDK is installed. The SDK backend and cold-history reads (including standalone CLI history) require a built SDK package with an indexed journal module. Set agents.providers.omp.ompSdkPath to that package root, build the project SDK, or package it with OMP_DESKTOP_SDK_SOURCE.",
    );
  }
  if (!path.isAbsolute(root)) throw new Error("OMP SDK package root must be absolute");
  const manifest = sdkMetadata.parse(
    JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8")),
  );
  const required = ["sdk.mjs", "rpc.mjs", "host.mjs", "plugins.mjs", "modules.json"];
  await Promise.all(
    required.map(async (file) => {
      const filename = path.join(root, "dist", "node", file);
      if (!(await fs.stat(filename)).isFile())
        throw new Error(`OMP Node SDK artifact is not a file: ${filename}`);
    }),
  );
  return {
    root,
    version: manifest.version,
    profile: manifest.ompNodeSdk?.profile ?? "unknown",
    sdkEntry: path.join(root, "dist", "node", "sdk.mjs"),
    rpcEntry: path.join(root, "dist", "node", "rpc.mjs"),
    workerEntry: path.join(root, "dist", "node", "host.mjs"),
  };
}

/** Load only the pure IPC helper from the selected SDK's own native dependency. */
export function resolveOmpSdkBrokerEndpoint(
  installation: OmpSdkInstallation,
  runtimeDir: string,
): string {
  const native = sdkIpcModule.parse(createRequire(installation.sdkEntry)("@oh-my-pi/pi-natives"));
  return native.ipcEndpoint(runtimeDir, "broker");
}
