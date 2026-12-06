import { createHash } from "node:crypto";
import { z } from "zod";

export const REMOTE_TARGETS = ["darwin-x64", "darwin-arm64", "linux-x64", "linux-arm64"] as const;
export const REMOTE_RUNTIME_SCHEMA_VERSION = 3;
export const REMOTE_RELEASE_REPOSITORY = "iris-cat-dev/omp";
export const REMOTE_NODE_VERSION = "24.14.0";
export const RemoteTargetSchema = z.enum(REMOTE_TARGETS);
export type RemoteBackendTarget = z.infer<typeof RemoteTargetSchema>;

export function remoteRuntimeAssetName(version: string, target: RemoteBackendTarget): string {
  return `omp-remote-runtime-${version}-${target}.tar.gz`;
}

export function remoteRuntimeAssetUrl(
  repository: string,
  tag: string,
  version: string,
  target: RemoteBackendTarget,
): string {
  return `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${remoteRuntimeAssetName(version, target)}`;
}

export function remoteRuntimeManifestUrl(repository: string, tag: string): string {
  return `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/remote-runtime-manifest.json`;
}

export function remoteNodeAssetName(version: string, target: RemoteBackendTarget): string {
  return `node-v${version}-${target}.tar.gz`;
}

export function remoteNodeAssetUrl(version: string, target: RemoteBackendTarget): string {
  return `https://nodejs.org/dist/v${version}/${remoteNodeAssetName(version, target)}`;
}

export function bundleHashFor(input: {
  backendVersion: string;
  nodeVersion: string;
  target: RemoteBackendTarget;
  sdkCommit: string;
  runtimeSha256: string;
}): string {
  const { backendVersion, nodeVersion, target, sdkCommit, runtimeSha256 } = input;
  return createHash("sha256").update(JSON.stringify({
    schemaVersion: REMOTE_RUNTIME_SCHEMA_VERSION,
    backendVersion, nodeVersion, target, sdkCommit, runtimeSha256,
  })).digest("hex");
}

const HashSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const BackendVersionSchema = z.string().regex(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?$/u);
const DownloadAssetSchema = z.strictObject({
  url: z.url(),
  sha256: HashSchema,
  size: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

export type RemoteDownloadAsset = z.infer<typeof DownloadAssetSchema>;

export const RemoteBackendManifestSchema = z.strictObject({
  schemaVersion: z.literal(REMOTE_RUNTIME_SCHEMA_VERSION),
  backendVersion: BackendVersionSchema,
  nodeVersion: z.string().regex(/^\d+\.\d+\.\d+$/u),
  release: z.strictObject({
    repository: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u),
    tag: BackendVersionSchema,
  }),
  sdk: z.strictObject({
    packageName: z.literal("@oh-my-pi/pi-coding-agent"),
    version: z.string().min(1),
    commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u),
    buildTarget: z.literal("desktop"),
    profile: z.literal("core"),
  }),
  targets: z.partialRecord(RemoteTargetSchema, z.strictObject({
    bundleHash: HashSchema,
    runtime: DownloadAssetSchema,
    node: DownloadAssetSchema,
  })),
}).superRefine((manifest, context) => {
  const { release, backendVersion, nodeVersion, targets } = manifest;
  const issue = (path: string[], message: string) => context.addIssue({ code: "custom", path, message });
  if (release.tag !== backendVersion) issue(["release", "tag"], "Release tag must equal the backend version");
  if (Object.keys(targets).length === 0) issue(["targets"], "Manifest must define at least one target");
  for (const target of REMOTE_TARGETS) {
    const entry = targets[target];
    if (!entry) continue;
    if (entry.runtime.url !== remoteRuntimeAssetUrl(release.repository, release.tag, backendVersion, target)) {
      issue(["targets", target, "runtime", "url"], "Runtime URL must name the pinned Release target asset");
    }
    if (entry.node.url !== remoteNodeAssetUrl(nodeVersion, target)) {
      issue(["targets", target, "node", "url"], "Node URL must name the pinned official Node.js target archive");
    }
    if (entry.bundleHash !== bundleHashFor({
      backendVersion, nodeVersion, target, sdkCommit: manifest.sdk.commit, runtimeSha256: entry.runtime.sha256,
    })) {
      issue(["targets", target, "bundleHash"], "Remote runtime manifest has an inconsistent bundle hash");
    }
  }
});

export type RemoteRuntimeManifest = z.infer<typeof RemoteBackendManifestSchema>;

export function parseRemoteRuntimeManifest(value: unknown): RemoteRuntimeManifest {
  return RemoteBackendManifestSchema.parse(value);
}

export function requireReleaseTargets(manifest: RemoteRuntimeManifest): void {
  const missing = REMOTE_TARGETS.filter((target) => !manifest.targets[target]);
  if (missing.length > 0) throw new Error(`Remote runtime manifest is missing release targets: ${missing.join(", ")}`);
}
