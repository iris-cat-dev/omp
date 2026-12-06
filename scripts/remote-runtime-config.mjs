import {
  REMOTE_NODE_VERSION,
  remoteNodeAssetUrl,
} from "../packages/desktop/src/features/remote-ssh/manifest.ts";

export {
  REMOTE_TARGETS,
  REMOTE_NODE_VERSION,
  REMOTE_RELEASE_REPOSITORY,
  REMOTE_RUNTIME_SCHEMA_VERSION,
  remoteNodeAssetName,
  bundleHashFor,
  remoteRuntimeAssetName,
  remoteRuntimeAssetUrl,
  remoteRuntimeManifestUrl,
} from "../packages/desktop/src/features/remote-ssh/manifest.ts";

// Official SHASUMS256.txt and exact Content-Length for the named .tar.gz assets.
const nodePins = {
  "darwin-x64": ["f2879eb810e25993a0578e5d878930266fd2eafcffe9f2839b3d8db354d4879e", 52238343],
  "darwin-arm64": ["a1a54f46a750d2523d628d924aab61758a51c9dad3e0238beb14141be9615dd3", 51058258],
  "linux-x64": ["dbf5b8665dec15e59e6359a517fefb47b23fdb9152d8def975b9bca3dfc6d355", 56185866],
  "linux-arm64": ["f44740cd218de8127f1c44c41510a3a740fa5c9c8d1cdce1c3bedada79f3cde7", 55971213],
};

export const REMOTE_NODE_ASSETS = Object.fromEntries(
  Object.entries(nodePins).map(([target, [sha256, size]]) => [
    target,
    { url: remoteNodeAssetUrl(REMOTE_NODE_VERSION, target), sha256, size },
  ]),
);

export async function verifyRemoteNodeAssets() {
  const url = `https://nodejs.org/dist/v${REMOTE_NODE_VERSION}/SHASUMS256.txt`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Cannot read official Node checksums: HTTP ${response.status}`);
  const hashes = new Map((await response.text()).trim().split(/\r?\n/u).map((line) => {
    const [hash, name] = line.trim().split(/\s+/u);
    return [name, hash];
  }));
  await Promise.all(Object.values(REMOTE_NODE_ASSETS).map(async (asset) => {
    const name = asset.url.split("/").at(-1);
    const head = await fetch(asset.url, { method: "HEAD" });
    if (hashes.get(name) !== asset.sha256 || !head.ok || Number(head.headers.get("content-length")) !== asset.size) {
      throw new Error(`Official Node archive pin does not match: ${asset.url}`);
    }
  }));
}
