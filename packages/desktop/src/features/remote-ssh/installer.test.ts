import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "electron";
import { sha256, writeRemoteBackendFixture, type RemoteBackendFixture } from "../../../test-utils/remote-backend.js";
import { RemoteSshDeployment, type RemoteSshSession } from "./installer.js";
import { remoteRuntimeManifestUrl } from "./manifest.js";
import { MarkerBuffer } from "./marker-buffer.js";
import type { RemoteSshEvent } from "./types.js";

vi.mock("electron", () => ({ app: {}, net: {} }));
vi.mock("node-pty", () => ({}));

const remoteTarget = "linux-arm64";
const expectedServerId = "managed-remote";
const offer = {
  v: 2,
  serverId: expectedServerId,
  daemonPublicKeyB64: Buffer.alloc(32).toString("base64"),
  relay: { endpoint: "relay.example.test:443", useTls: true },
};
const url = `https://app.example.test/#offer=${Buffer.from(JSON.stringify(offer)).toString("base64url")}`;
const pairingResult = `${Buffer.from(JSON.stringify({ url })).toString("base64")}|${Buffer.from("remote-host").toString("base64")}`;
const readyResult = `Linux|aarch64|${Buffer.from("/home/deploy").toString("base64")}|glibc 2.35`;

let directory: string;
let fixture: RemoteBackendFixture;
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "omp-ssh-lifecycle-"));
  fixture = await writeRemoteBackendFixture(directory);
  vi.stubEnv("PASEO_REMOTE_RUNTIME_ARCHIVE_DIR", "");
  vi.stubEnv("PASEO_REMOTE_BACKEND_DIR", "");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

function sessionFixture({ reusable = false, healthyNode = false } = {}) {
  const operationId = randomUUID();
  const token = operationId.replaceAll("-", "");
  const markers = new MarkerBuffer();
  const uploaded = new Map<string, Buffer>();
  const session = {
    writeInput: vi.fn(),
    close: vi.fn(() => markers.rejectAll(new Error("Session closed"))),
    finishAuthentication: vi.fn(),
    waitForLine(marker: string, timeoutMs?: number) {
      return marker.startsWith("__OMP_READY_") ? Promise.resolve(readyResult)
        : markers.waitForLine(marker, timeoutMs);
    },
    executeCommand: vi.fn(async (command: string) => {
      if (command.includes("managed.json")) {
        expect(command).toContain("kill -0");
        if (reusable) return pairingResult;
        throw new Error("No reusable deployment");
      }
      expect(command).toContain(`v${fixture.manifest.nodeVersion}/bin/node`);
      expect(command).toContain(`${fixture.manifest.nodeVersion}:${remoteTarget}`);
      if (healthyNode) return "ok\n";
      throw new Error("No healthy Node.js");
    }),
    writeCommand: vi.fn((command: string) => {
      expect(command).toBe('sh "$OMP_UPLOAD/install.sh"');
      // The PTY can coalesce several phase markers and the result in one chunk.
      markers.push(`__OMP_PHASE_${token}__installing\n__OMP_PHASE_${token}__starting\n__OMP_PHASE_${token}__pairing\n__OMP_RESULT_${token}__${pairingResult}\n`);
    }),
    async uploadFile(remotePath, source, expectedHash) {
      expect(session.finishAuthentication).toHaveBeenCalledOnce();
      expect(path.posix.dirname(remotePath)).toBe(`/home/deploy/.omp-desktop/remote-runtime/uploads/${token}`);
      const chunks: Buffer[] = [];
      for await (const bytes of Buffer.isBuffer(source) ? [source] : source) chunks.push(bytes);
      const uploadedBytes = Buffer.concat(chunks);
      expect(sha256(uploadedBytes)).toBe(expectedHash);
      uploaded.set(path.posix.basename(remotePath), uploadedBytes);
    },
  } satisfies RemoteSshSession;
  return { session, operationId, uploaded };
}

function deploymentFixture(options?: Parameters<typeof sessionFixture>[0]) {
  const { session, operationId, uploaded } = sessionFixture(options);
  const events: RemoteSshEvent[] = [];
  const assets = fixture.manifest.targets[remoteTarget]!;
  const nodeBytes = fixture.nodeByTarget[remoteTarget]!;
  const runtimeBytes = fixture.runtimeByTarget[remoteTarget]!;
  const fetcher = vi.fn<typeof globalThis.fetch>(async (input) => {
    const bytes = String(input) === assets.node.url ? nodeBytes : String(input) === assets.runtime.url ? runtimeBytes : undefined;
    if (!bytes) throw new Error(`Unexpected fetch: ${input}`);
    return new Response(new Uint8Array(bytes));
  });
  const createSession = vi.fn(() => session);
  const cacheDirectory = path.join(directory, "cache");
  const deployment = new RemoteSshDeployment(
    { operationId, target: { host: "remote.example.test" }, expectedServerId },
    (event) => events.push(event),
    { bundleDirectory: directory, cacheDirectory, fetch: fetcher, createSession },
  );
  return { deployment, events, session, uploaded, assets, nodeBytes, runtimeBytes, fetcher, createSession, cacheDirectory };
}

describe("remote SSH deployment lifecycle", () => {
  it("reuses a matching Linux arm64 host without probing, downloading, or uploading assets", async () => {
    const { deployment, events, session, uploaded, fetcher } = deploymentFixture({ reusable: true });
    await expect(deployment.run()).resolves.toMatchObject({ offerUrl: url, platform: "linux", arch: "arm64" });
    expect(session.executeCommand).toHaveBeenCalledOnce();
    expect(session.writeCommand).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(uploaded.size).toBe(0);
    expect(events.filter((event) => event.type === "phase").map((event) => event.phase)).toEqual(["connecting", "inspecting", "pairing", "complete"]);
    expect(session.close).toHaveBeenCalledOnce();
  });

  it.each([false, true])("installs from exactly the needed downloads when healthy Node is %s", async (healthyNode) => {
    const { deployment, session, events, uploaded, fetcher, assets, nodeBytes, runtimeBytes, cacheDirectory } = deploymentFixture({ healthyNode });
    await expect(deployment.run()).resolves.toMatchObject({ offerUrl: url, hostname: "remote-host", deployedVersion: fixture.manifest.backendVersion });
    expect(session.executeCommand).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.map(([assetUrl]) => assetUrl)).toEqual(healthyNode ? [assets.runtime.url] : [assets.node.url, assets.runtime.url]);
    expect([...uploaded.keys()]).toEqual(healthyNode ? ["runtime.tar.gz", "install.sh"] : ["node.tar.gz", "runtime.tar.gz", "install.sh"]);
    expect(uploaded.get("runtime.tar.gz")).toEqual(runtimeBytes);
    expect(uploaded.get("install.sh")?.toString()).toContain(expectedServerId);
    expect(await readFile(path.join(cacheDirectory, "runtimes", `${assets.runtime.sha256}.tar.gz`))).toEqual(runtimeBytes);
    if (!healthyNode) {
      expect(uploaded.get("node.tar.gz")).toEqual(nodeBytes);
      expect(await readFile(path.join(cacheDirectory, "node", `${assets.node.sha256}.tar.gz`))).toEqual(nodeBytes);
    }
    const phases = events.filter((event) => event.type === "phase");
    expect([...new Set(phases.map((event) => event.phase))]).toEqual([
      "connecting", "inspecting", "downloading", "uploading", ...(!healthyNode ? ["preparing-runtime"] : []),
      "installing", "starting", "pairing", "complete",
    ]);
    for (const phase of ["downloading", "uploading"]) {
      const values = phases.filter((event) => event.phase === phase).map((event) => event.progress);
      expect(values[0]).toBe(0);
      expect(values.at(-1)).toBe(100);
      expect(values).toEqual([...new Set(values)].sort((a, b) => a! - b!));
    }
  });

  it("uses pinned local archive filenames for both verified overrides", async () => {
    const { deployment, uploaded, fetcher, assets, nodeBytes, runtimeBytes } = deploymentFixture();
    const overrides = path.join(directory, "runtime-archives");
    await mkdir(overrides);
    await writeFile(path.join(overrides, path.posix.basename(new URL(assets.node.url).pathname)), nodeBytes);
    await writeFile(path.join(overrides, path.posix.basename(new URL(assets.runtime.url).pathname)), runtimeBytes);
    vi.stubEnv("PASEO_REMOTE_RUNTIME_ARCHIVE_DIR", overrides);
    await deployment.run();
    expect(fetcher).not.toHaveBeenCalled();
    expect(uploaded.get("node.tar.gz")).toEqual(nodeBytes);
    expect(uploaded.get("runtime.tar.gz")).toEqual(runtimeBytes);
  });

  it("does not open SSH or download an asset after cancellation before run", async () => {
    const { deployment, events, createSession, fetcher } = deploymentFixture();
    deployment.cancel();
    await expect(deployment.run()).rejects.toThrow("SSH deployment was cancelled");
    expect(createSession).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(events.filter((event) => event.type === "failed")).toHaveLength(1);
  });

  it("fetches remote-runtime-manifest.json on demand when a packaged build omits an embedded manifest", async () => {
    const { session, operationId, uploaded } = sessionFixture({ healthyNode: true });
    const assets = fixture.manifest.targets[remoteTarget]!;
    const runtimeBytes = fixture.runtimeByTarget[remoteTarget]!;
    const manifestUrl = remoteRuntimeManifestUrl(
      fixture.manifest.release.repository,
      fixture.manifest.backendVersion,
    );
    const fetcher = vi.fn<typeof globalThis.fetch>(async (input) => {
      if (String(input) === manifestUrl) {
        return new Response(JSON.stringify(fixture.manifest), { status: 200 });
      }
      if (String(input) === assets.runtime.url) {
        return new Response(new Uint8Array(runtimeBytes), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${input}`);
    });
    const emptyResources = path.join(directory, "packaged-resources");
    await mkdir(emptyResources, { recursive: true });
    const originalResourcesPath = Object.getOwnPropertyDescriptor(process, "resourcesPath");
    const mockApp = app as unknown as { isPackaged?: boolean; getVersion?: () => string };
    const originalIsPackaged = mockApp.isPackaged;
    const originalGetVersion = mockApp.getVersion;
    Object.defineProperty(process, "resourcesPath", {
      value: emptyResources,
      configurable: true,
      writable: true,
    });
    mockApp.isPackaged = true;
    mockApp.getVersion = () => fixture.manifest.backendVersion;
    try {
      const cacheDirectory = path.join(directory, "remote-cache");
      const deployment = new RemoteSshDeployment(
        { operationId, target: { host: "remote.example.test" }, expectedServerId },
        () => {},
        { cacheDirectory, fetch: fetcher, createSession: () => session },
      );
      await expect(deployment.run()).resolves.toMatchObject({
        offerUrl: url,
        hostname: "remote-host",
        deployedVersion: fixture.manifest.backendVersion,
      });
      expect(fetcher.mock.calls.map(([assetUrl]) => String(assetUrl))).toEqual([
        manifestUrl,
        assets.runtime.url,
      ]);
      expect(uploaded.get("runtime.tar.gz")).toEqual(runtimeBytes);
    } finally {
      mockApp.isPackaged = originalIsPackaged;
      mockApp.getVersion = originalGetVersion;
      if (originalResourcesPath) {
        Object.defineProperty(process, "resourcesPath", originalResourcesPath);
      } else {
        Reflect.deleteProperty(process, "resourcesPath");
      }
    }
  });
});
