import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeRemoteBackendFixture } from "../../../test-utils/remote-backend.js";
import {
  loadRemoteBackendManifest,
  resolveRemoteBackendManifest,
  selectRemoteBackendBundle,
} from "./bundle.js";
import { remoteRuntimeManifestUrl } from "./manifest.js";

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

describe("resolveRemoteBackendManifest", () => {
  it("fetches, validates, caches, and falls back to cache on transient failure when no local manifest exists", async () => {
    const fixtureDir = path.join(directory, "fixture");
    const emptyDefaultDir = path.join(directory, "empty-default");
    const cacheDir = path.join(directory, "cache");
    await mkdir(emptyDefaultDir, { recursive: true });
    const { manifest } = await writeRemoteBackendFixture(fixtureDir);
    const manifestUrl = remoteRuntimeManifestUrl(manifest.release.repository, manifest.backendVersion);

    const fetcher = vi.fn<typeof globalThis.fetch>(async (input) => {
      expect(String(input)).toBe(manifestUrl);
      return new Response(JSON.stringify(manifest), { status: 200 });
    });

    const fetched = await resolveRemoteBackendManifest({
      defaultBundleDirectory: emptyDefaultDir,
      cacheDirectory: cacheDir,
      backendVersion: manifest.backendVersion,
      repository: manifest.release.repository,
      fetch: fetcher,
      signal: new AbortController().signal,
    });
    expect(fetched).toEqual(manifest);
    expect(fetcher).toHaveBeenCalledOnce();
    const cachedRaw = await readFile(path.join(cacheDir, "manifests", `${manifest.backendVersion}.json`), "utf8");
    expect(JSON.parse(cachedRaw)).toEqual(manifest);

    const offlineFetcher = vi.fn<typeof globalThis.fetch>(async () => {
      throw new Error("network down");
    });
    const fromCache = await resolveRemoteBackendManifest({
      defaultBundleDirectory: emptyDefaultDir,
      cacheDirectory: cacheDir,
      backendVersion: manifest.backendVersion,
      repository: manifest.release.repository,
      fetch: offlineFetcher,
      signal: new AbortController().signal,
    });
    expect(fromCache).toEqual(manifest);

    const notFoundFetcher = vi.fn<typeof globalThis.fetch>(async () => new Response("Not found", { status: 404 }));
    await expect(
      resolveRemoteBackendManifest({
        defaultBundleDirectory: emptyDefaultDir,
        cacheDirectory: cacheDir,
        backendVersion: manifest.backendVersion,
        repository: manifest.release.repository,
        fetch: notFoundFetcher,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("HTTP 404");
  });

  it("rejects remote manifests whose version or repository does not match the running app", async () => {
    const fixtureDir = path.join(directory, "fixture");
    const emptyDefaultDir = path.join(directory, "empty-default");
    await mkdir(emptyDefaultDir, { recursive: true });
    const { manifest } = await writeRemoteBackendFixture(fixtureDir);

    const versionFetcher = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify(manifest), { status: 200 }));
    await expect(
      resolveRemoteBackendManifest({
        defaultBundleDirectory: emptyDefaultDir,
        backendVersion: "0.7.9",
        repository: manifest.release.repository,
        fetch: versionFetcher,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("version mismatch");

    await expect(
      resolveRemoteBackendManifest({
        defaultBundleDirectory: emptyDefaultDir,
        backendVersion: manifest.backendVersion,
        repository: "other-org/omp",
        fetch: versionFetcher,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("repository mismatch");
  });

  it("fails strictly on a missing explicit override and uses an embedded local manifest without fetching", async () => {
    const fetcher = vi.fn<typeof globalThis.fetch>(async () => {
      throw new Error("should not fetch");
    });
    await expect(
      resolveRemoteBackendManifest({
        explicitBundleDirectory: path.join(directory, "missing"),
        backendVersion: "0.7.5",
        fetch: fetcher,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("Remote runtime manifest is unavailable");
    expect(fetcher).not.toHaveBeenCalled();

    const embeddedDir = path.join(directory, "embedded");
    const { manifest } = await writeRemoteBackendFixture(embeddedDir);
    const loaded = await resolveRemoteBackendManifest({
      defaultBundleDirectory: embeddedDir,
      backendVersion: manifest.backendVersion,
      fetch: fetcher,
      signal: new AbortController().signal,
    });
    expect(loaded).toEqual(manifest);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
