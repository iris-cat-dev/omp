import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  REMOTE_RELEASE_REPOSITORY,
  parseRemoteRuntimeManifest,
  remoteRuntimeManifestUrl,
  RemoteTargetSchema,
  type RemoteBackendTarget,
  type RemoteDownloadAsset,
  type RemoteRuntimeManifest,
} from "./manifest.js";

export type { RemoteBackendTarget, RemoteDownloadAsset } from "./manifest.js";
export type RemoteBackendManifest = RemoteRuntimeManifest;

const MANIFEST_FETCH_TIMEOUT_MS = 15_000;

export interface RemoteBackendBundle {
  backendVersion: string;
  nodeVersion: string;
  bundleHash: string;
  target: RemoteBackendTarget;
  runtime: RemoteDownloadAsset;
  node: RemoteDownloadAsset;
}

export interface ResolveRemoteBackendManifestOptions {
  explicitBundleDirectory?: string;
  defaultBundleDirectory?: string;
  cacheDirectory?: string;
  backendVersion?: string;
  repository?: string;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  signal: AbortSignal;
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

function validateRemoteManifestIdentity(
  raw: unknown,
  expectedRepository: string,
  expectedVersion: string,
): RemoteBackendManifest {
  const manifest = parseRemoteRuntimeManifest(raw);
  if (manifest.release.repository !== expectedRepository) {
    throw new Error(
      `Remote runtime manifest repository mismatch: expected ${expectedRepository}, received ${manifest.release.repository}`,
    );
  }
  if (manifest.backendVersion !== expectedVersion) {
    throw new Error(
      `Remote runtime manifest version mismatch: expected ${expectedVersion}, received ${manifest.backendVersion}`,
    );
  }
  return manifest;
}

async function readLocalManifestIfPresent(directory: string): Promise<RemoteBackendManifest | undefined> {
  let raw: string;
  try {
    raw = await readFile(path.join(directory, "manifest.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return parseRemoteRuntimeManifest(JSON.parse(raw));
  } catch (error) {
    throw new Error(
      `Bundled remote runtime manifest is invalid: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

async function readCachedManifest(
  cachePath: string | undefined,
  expectedRepository: string,
  expectedVersion: string,
): Promise<RemoteBackendManifest | undefined> {
  if (!cachePath) return undefined;
  try {
    const raw = await readFile(cachePath, "utf8");
    return validateRemoteManifestIdentity(JSON.parse(raw), expectedRepository, expectedVersion);
  } catch {
    return undefined;
  }
}

async function writeCachedManifest(cachePath: string, manifest: RemoteBackendManifest): Promise<void> {
  const directory = path.dirname(cachePath);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(directory, `.${path.basename(cachePath)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, cachePath);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function resolveRemoteBackendManifest(
  options: ResolveRemoteBackendManifestOptions,
): Promise<RemoteBackendManifest> {
  options.signal.throwIfAborted();
  if (options.explicitBundleDirectory?.trim()) {
    return loadRemoteBackendManifest(path.resolve(options.explicitBundleDirectory.trim()));
  }
  if (options.defaultBundleDirectory) {
    const bundled = await readLocalManifestIfPresent(options.defaultBundleDirectory);
    if (bundled) return bundled;
  }
  const backendVersion = options.backendVersion?.trim();
  if (!backendVersion) {
    throw new Error(
      "Remote runtime manifest is unavailable: Desktop version is unknown. Set PASEO_REMOTE_BACKEND_DIR to a directory with a v3 manifest.json.",
    );
  }
  const repository = options.repository?.trim() || REMOTE_RELEASE_REPOSITORY;
  const url = remoteRuntimeManifestUrl(repository, backendVersion);
  const cachePath = options.cacheDirectory
    ? path.join(options.cacheDirectory, "manifests", `${backendVersion}.json`)
    : undefined;
  const requestSignal = AbortSignal.any([
    options.signal,
    AbortSignal.timeout(MANIFEST_FETCH_TIMEOUT_MS),
  ]);

  let response: Response;
  try {
    response = await options.fetch(url, { signal: requestSignal, redirect: "follow" });
  } catch (error) {
    options.signal.throwIfAborted();
    const cached = await readCachedManifest(cachePath, repository, backendVersion);
    if (cached) return cached;
    throw new Error(
      `Failed to download the remote runtime manifest for ${backendVersion} from ${url}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status >= 500) {
      const cached = await readCachedManifest(cachePath, repository, backendVersion);
      if (cached) return cached;
    }
    throw new Error(
      `Remote runtime manifest for ${backendVersion} is unavailable (HTTP ${response.status}): ${url}. Ensure the SSH runtime assets for ${backendVersion} have been uploaded to GitHub Releases.`,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    options.signal.throwIfAborted();
    throw new Error(
      `Remote runtime manifest from ${url} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const manifest = validateRemoteManifestIdentity(payload, repository, backendVersion);
  if (cachePath) {
    await writeCachedManifest(cachePath, manifest).catch(() => undefined);
  }
  return manifest;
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
