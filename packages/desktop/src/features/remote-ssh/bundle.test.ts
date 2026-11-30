import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeRemoteBackendFixture } from "../../../test-utils/remote-backend.js";
import { loadRemoteBackendManifest, selectRemoteBackendBundle } from "./bundle.js";

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "omp-remote-bundle-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("remote backend manifest v3", () => {
  it("loads just the manifest and selects the pinned assets for one target", async () => {
    const fixture = await writeRemoteBackendFixture(directory, { targets: ["linux-x64"] });
    expect(await readdir(directory)).toEqual(["manifest.json"]);
    const manifest = await loadRemoteBackendManifest(directory);
    expect(selectRemoteBackendBundle(manifest, "linux-x64")).toEqual({
      target: "linux-x64",
      backendVersion: fixture.manifest.backendVersion,
      nodeVersion: fixture.manifest.nodeVersion,
      ...fixture.manifest.targets["linux-x64"],
    });
    expect(() => selectRemoteBackendBundle(manifest, "win32-x64")).toThrow("does not support win32-x64");
    expect(() => selectRemoteBackendBundle(manifest, "darwin-arm64")).toThrow("does not support darwin-arm64");
  });

  it("rejects the legacy schema and a manifest with no target", async () => {
    const { manifest } = await writeRemoteBackendFixture(directory);
    for (const invalid of [{ ...manifest, schemaVersion: 2 }, { ...manifest, targets: {} }]) {
      await writeFile(path.join(directory, "manifest.json"), JSON.stringify(invalid));
      await expect(loadRemoteBackendManifest(directory)).rejects.toThrow("Remote runtime manifest is unavailable");
    }
  });

  it.each(["runtime", "node"] as const)("rejects a %s URL pinned to the wrong target", async (asset) => {
    const { manifest } = await writeRemoteBackendFixture(directory);
    manifest.targets["linux-x64"]![asset].url = manifest.targets["darwin-arm64"]![asset].url;
    await writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest));
    await expect(loadRemoteBackendManifest(directory)).rejects.toThrow("pinned");
  });

  it("rejects an archive hash inconsistent with the deployment fingerprint", async () => {
    const { manifest } = await writeRemoteBackendFixture(directory);
    manifest.targets["linux-x64"]!.runtime.sha256 = "0".repeat(64);
    await writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest));
    await expect(loadRemoteBackendManifest(directory)).rejects.toThrow("inconsistent bundle hash");
  });
});
