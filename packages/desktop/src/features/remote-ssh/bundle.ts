import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  parseRemoteRuntimeManifest,
  RemoteTargetSchema,
  type RemoteBackendTarget,
  type RemoteDownloadAsset,
  type RemoteRuntimeManifest,
} from "./manifest.js";

export type { RemoteBackendTarget, RemoteDownloadAsset } from "./manifest.js";
export type RemoteBackendManifest = RemoteRuntimeManifest;

export interface RemoteBackendBundle {
  backendVersion: string;
  nodeVersion: string;
  bundleHash: string;
  target: RemoteBackendTarget;
  runtime: RemoteDownloadAsset;
  node: RemoteDownloadAsset;
}

export async function loadRemoteBackendManifest(directory: string): Promise<RemoteBackendManifest> {
  try {
    return parseRemoteRuntimeManifest(
      JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8")),
    );
  } catch (error) {
    throw new Error(
      `Remote runtime manifest is unavailable. For a development build, run npm run build:remote-backend:manifest or set PASEO_REMOTE_BACKEND_DIR to a directory with a v3 manifest.json. ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export function selectRemoteBackendBundle(
  manifest: RemoteBackendManifest,
  target: string,
): RemoteBackendBundle {
  const parsed = RemoteTargetSchema.safeParse(target);
  const selected = parsed.success && manifest.targets[parsed.data];
  if (!parsed.success || !selected) {
    throw new Error(`The packaged backend does not support ${target}`);
  }
  return {
    backendVersion: manifest.backendVersion,
    nodeVersion: manifest.nodeVersion,
    target: parsed.data,
    ...selected,
  };
}
