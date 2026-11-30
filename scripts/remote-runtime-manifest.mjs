import { isDeepStrictEqual } from "node:util";
import {
  parseRemoteRuntimeManifest as parseManifest,
} from "../packages/desktop/src/features/remote-ssh/manifest.ts";
import { REMOTE_NODE_ASSETS, REMOTE_NODE_VERSION } from "./remote-runtime-config.mjs";

export { requireReleaseTargets } from "../packages/desktop/src/features/remote-ssh/manifest.ts";

export function parseRemoteRuntimeManifest(value) {
  const manifest = parseManifest(value);
  if (manifest.nodeVersion !== REMOTE_NODE_VERSION) {
    throw new Error(`Remote runtime manifest must pin Node.js ${REMOTE_NODE_VERSION}`);
  }
  for (const [target, entry] of Object.entries(manifest.targets)) {
    if (!isDeepStrictEqual(entry.node, REMOTE_NODE_ASSETS[target])) {
      throw new Error(`Remote runtime manifest has incorrect official Node.js pins for ${target}`);
    }
  }
  return manifest;
}
