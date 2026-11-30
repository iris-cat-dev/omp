import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  REMOTE_NODE_VERSION,
  REMOTE_RELEASE_REPOSITORY,
  REMOTE_TARGETS,
  bundleHashFor,
  remoteNodeAssetUrl,
  remoteRuntimeAssetUrl,
} from "../src/features/remote-ssh/manifest.js";
import type { RemoteBackendManifest, RemoteBackendTarget } from "../src/features/remote-ssh/bundle.js";

export const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

export interface RemoteBackendFixture {
  manifest: RemoteBackendManifest;
  runtimeByTarget: Partial<Record<RemoteBackendTarget, Buffer>>;
  nodeByTarget: Partial<Record<RemoteBackendTarget, Buffer>>;
}

export async function writeRemoteBackendFixture(
  directory: string,
  { targets = REMOTE_TARGETS }: { targets?: readonly RemoteBackendTarget[] } = {},
): Promise<RemoteBackendFixture> {
  await mkdir(directory, { recursive: true });
  const manifest: RemoteBackendFixture["manifest"] = {
    schemaVersion: 3,
    backendVersion: "0.7.5",
    nodeVersion: REMOTE_NODE_VERSION,
    release: { repository: REMOTE_RELEASE_REPOSITORY, tag: "0.7.5" },
    sdk: {
      packageName: "@oh-my-pi/pi-coding-agent",
      version: "18.14.0",
      commit: "a".repeat(40),
      buildTarget: "desktop",
      profile: "core",
    },
    targets: {},
  };
  const runtimeByTarget: RemoteBackendFixture["runtimeByTarget"] = {};
  const nodeByTarget: RemoteBackendFixture["nodeByTarget"] = {};
  for (const target of targets) {
    const runtime = Buffer.from(`Full runtime archive payload for ${target}`);
    const node = Buffer.from(`Node.js archive payload for ${target}`);
    runtimeByTarget[target] = runtime;
    nodeByTarget[target] = node;
    const runtimeSha256 = sha256(runtime);
    manifest.targets[target] = {
      bundleHash: bundleHashFor({
        backendVersion: manifest.backendVersion,
        nodeVersion: manifest.nodeVersion,
        target,
        sdkCommit: manifest.sdk.commit,
        runtimeSha256,
      }),
      runtime: {
        url: remoteRuntimeAssetUrl(manifest.release.repository, manifest.release.tag, manifest.backendVersion, target),
        sha256: runtimeSha256,
        size: runtime.length,
      },
      node: { url: remoteNodeAssetUrl(manifest.nodeVersion, target), sha256: sha256(node), size: node.length },
    };
  }
  await writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest));
  return { manifest, runtimeByTarget, nodeByTarget };
}
