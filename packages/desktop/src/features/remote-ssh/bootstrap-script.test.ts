import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildRemoteInstallScript, type RemoteInstallScriptInput } from "./bootstrap-script.js";

const token = "runtimeinstallfixture";
const nodeVersion = process.versions.node;
const target = `${process.platform}-${process.arch}`;
const cliPath = "node_modules/@omp-desktop/cli/bin/omp-desktop";
const managedServerId = "managed-remote";
const oldNodeVersion = nodeVersion === "22.20.0" ? "22.20.1" : "22.20.0";
const protocolEntry = createRequire(import.meta.url).resolve("@omp-desktop/protocol/connection-offer");
const protocolDirectory = path.dirname(path.dirname(protocolEntry));
const zodDirectory = path.dirname(createRequire(protocolEntry).resolve("zod/package.json"));

const offerUrl = (serverId: string) => `https://app.example.test/#offer=${Buffer.from(JSON.stringify({
  v: 2,
  serverId,
  daemonPublicKeyB64: Buffer.alloc(32).toString("base64"),
  relay: { endpoint: "relay.example.test:443", useTls: true },
})).toString("base64url")}`;

async function shellPath(home: string) {
  const bin = path.join(home, "offline-path");
  await mkdir(bin);
  // A whitelist rather than /usr/bin alone: macOS ships curl there.
  for (const name of ["base64", "gzip", "hostname", "mkdir", "mv", "readlink", "rm", "rmdir", "tail", "tar", "tr", "uname"]) {
    const command = ["/usr/bin", "/bin"].map((directory) => path.join(directory, name)).find(existsSync);
    if (!command) throw new Error(`Missing shell fixture dependency: ${name}`);
    await symlink(command, path.join(bin, name));
  }
  // Keep the actual retry loop but skip its delay in a test fixture.
  await writeFile(path.join(bin, "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return bin;
}

function pack(archive: string, source: string, root: string) {
  const result = spawnSync("tar", ["-czf", archive, "-C", source, root], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(0);
}

interface InstallFixtureOptions {
  node?: "healthy" | "missing" | "broken" | "failed-switch";
  uploadNode?: "healthy" | "wrong-version" | "wrong-platform";
  runtime?: "healthy" | "bad-tar" | "missing-search";
  failure?: "start" | "pair" | "invalid-pair" | "wrong-server-id";
  previous?: "running" | "stopped";
}

async function installFixture(home: string, options: InstallFixtureOptions = {}) {
  const runtime = path.join(home, ".omp-desktop", "remote-runtime");
  const upload = path.join(runtime, "uploads", token);
  const current = path.join(runtime, "current");
  const managed = path.join(runtime, "managed.json");
  const node = path.join(runtime, "node", `v${nodeVersion}`, "bin", "node");
  const events = path.join(home, "daemon-events");
  const legacyNodeEvents = path.join(home, "legacy-node-events");
  const previous = path.join(runtime, "releases", "previous");
  const previousLink = "releases/previous";
  const legacyMetadata = JSON.stringify({ version: 2, nodeVersion: oldNodeVersion, bundleHash: "b".repeat(64), serverId: managedServerId });
  await mkdir(upload, { recursive: true });
  const executablePath = await shellPath(home);

  if (options.node !== "missing") {
    await mkdir(path.dirname(node), { recursive: true });
    if (options.node === "broken") {
      await writeFile(node, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    } else if (options.node === "failed-switch") {
      await writeFile(node, `#!/bin/sh\ncase "\${5-}" in */current) exit 1;; esac\nexec ${JSON.stringify(process.execPath)} "$@"\n`, { mode: 0o755 });
    } else {
      await symlink(process.execPath, node);
    }
  }
  if (options.uploadNode) {
    const root = `node-v${nodeVersion}-${target}`;
    const archiveNode = path.join(home, root, "bin", "node");
    await mkdir(path.dirname(archiveNode), { recursive: true });
    await mkdir(path.join(home, root, "include"));
    if (options.uploadNode === "healthy") {
      await symlink(process.execPath, archiveNode);
    } else {
      const versionAndTarget = options.uploadNode === "wrong-version" ? `0.0.0:${target}` : `${nodeVersion}:wrong-platform`;
      await writeFile(archiveNode, `#!/bin/sh\nprintf '%s\\n' '${versionAndTarget}'\n`, { mode: 0o755 });
    }
    pack(path.join(upload, "node.tar.gz"), home, root);
  }

  if (options.previous) {
    const oldNode = path.join(runtime, "node", `v${oldNodeVersion}`, "bin", "node");
    await mkdir(path.dirname(oldNode), { recursive: true });
    await writeFile(oldNode, `#!/bin/sh
if [ "$1" = '-p' ]; then printf '%s\\n' '${oldNodeVersion}:${target}'; exit 0; fi
printf '%s\\n' "$3" >> ${JSON.stringify(legacyNodeEvents)}
exec ${JSON.stringify(process.execPath)} "$@"
`, { mode: 0o755 });
    await mkdir(path.dirname(path.join(previous, cliPath)), { recursive: true });
    await writeFile(path.join(previous, cliPath), `require('node:fs').appendFileSync(${JSON.stringify(events)}, 'old:' + process.argv[3] + '\\n');`);
    await symlink(previousLink, current);
    await writeFile(managed, legacyMetadata);
    if (options.previous === "running") {
      // A live PID for kill -0; the fake CLI records stop without signalling it.
      await writeFile(path.join(home, ".omp-desktop", "omp-desktop.pid"), JSON.stringify({ pid: process.pid }));
    }
  }

  if (options.runtime === "bad-tar") {
    await writeFile(path.join(upload, "runtime.tar.gz"), "corrupt archive");
  } else {
    const source = path.join(home, "runtime");
    const cli = path.join(source, cliPath);
    const sdk = path.join(source, "node_modules", "@oh-my-pi", "pi-coding-agent");
    const natives = path.join(source, "node_modules", "@oh-my-pi", "pi-natives");
    await mkdir(path.dirname(cli), { recursive: true });
    // Include real package files, not a checkout symlink into the host's dependencies.
    const protocol = path.join(path.dirname(path.dirname(cli)), "node_modules", "@omp-desktop", "protocol");
    const entry = path.join(protocol, path.relative(protocolDirectory, protocolEntry));
    await mkdir(path.dirname(entry), { recursive: true });
    await copyFile(path.join(protocolDirectory, "package.json"), path.join(protocol, "package.json"));
    await copyFile(protocolEntry, entry);
    await cp(zodDirectory, path.join(source, "node_modules", "zod"), { recursive: true });
    await mkdir(sdk, { recursive: true });
    await mkdir(natives);
    await writeFile(path.join(source, "package.json"), '{"name":"runtime-fixture"}');
    await writeFile(path.join(sdk, "package.json"), '{}');
    await writeFile(path.join(natives, "index.js"), options.runtime === "missing-search" ? "module.exports = {};" : `
      exports.searchFiles = (input) => ({
        totalMatches: 2,
        matches: [{ ranges: [...require('node:fs').readFileSync(input.path, 'utf8').matchAll(/needle/g)].map(({ index }) => ({ start: index })) }],
      });
    `);
    const pair = options.failure === "invalid-pair" ? '{"url":"https://invalid.example.test/#offer=bad"}'
      : JSON.stringify({ url: offerUrl(options.failure === "wrong-server-id" ? "another-server" : managedServerId) });
    await writeFile(cli, `#!/usr/bin/env node
      const fs = require('node:fs');
      const action = process.argv[3];
      fs.appendFileSync(${JSON.stringify(events)}, 'new:' + action + '\\n');
      if (require('node:child_process').execFileSync('/bin/sh', ['-c', 'command -v node'], { encoding: 'utf8' }).trim() !== ${JSON.stringify(node)}) {
        process.exit(99);
      }
      if (action === ${JSON.stringify(options.failure)}) process.exit(1);
      if (action === 'pair') process.stdout.write(${JSON.stringify(pair)});
    `, { mode: 0o755 });
    pack(path.join(upload, "runtime.tar.gz"), home, "runtime");
  }

  return {
    runtime, current, managed, previous, previousLink, legacyMetadata, legacyNodeEvents, events, upload, node,
    install(input: Partial<RemoteInstallScriptInput> = {}) {
      return spawnSync("/bin/sh", [], {
        input: buildRemoteInstallScript({
          token,
          backendVersion: "1.0.0",
          nodeVersion,
          bundleHash: "a".repeat(64),
          installNode: Boolean(options.uploadNode),
          ...input,
        }),
        env: { HOME: home, PATH: executablePath },
        encoding: "utf8",
        timeout: 20_000,
      });
    },
  };
}

const remoteError = (stdout: string) => Buffer.from(stdout.match(new RegExp(`__OMP_ERROR_${token}__([^\\n]+)`))?.[1] ?? "", "base64").toString();

describe.skipIf(process.platform === "win32")("offline POSIX runtime installation", () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(path.join(os.tmpdir(), "omp offline install-"));
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("installs the uploaded Node and runtime, preserving the Node shebang PATH", async () => {
    const fixture = await installFixture(home, { node: "missing", uploadNode: "healthy" });
    const result = fixture.install();
    expect(result.status, `${result.stderr}\n${remoteError(result.stdout)}`).toBe(0);
    expect(result.stdout).toContain(`__OMP_RESULT_${token}__`);
    expect(await readlink(fixture.current)).toBe(path.join(fixture.runtime, "releases", `1.0.0-${token}`));
    expect(await readlink(fixture.node)).toBe(process.execPath);
    expect(existsSync(path.resolve(path.dirname(fixture.node), "../include"))).toBe(false);
    expect(JSON.parse(await readFile(fixture.managed, "utf8"))).toEqual({
      version: 3, backendVersion: "1.0.0", nodeVersion, serverId: managedServerId, bundleHash: "a".repeat(64),
    });
    expect(existsSync(fixture.upload)).toBe(false);
    expect(existsSync(path.join(fixture.runtime, ".deployment-lock"))).toBe(false);
  });

  it("replaces a broken Node only after the staged replacement passes validation", async () => {
    const fixture = await installFixture(home, { node: "broken", uploadNode: "healthy" });
    const result = fixture.install();
    expect(result.status, `${result.stderr}\n${remoteError(result.stdout)}`).toBe(0);
    expect(await readlink(fixture.node)).toBe(process.execPath);
  });

  it.each(["wrong-version", "wrong-platform"] as const)("preserves the broken Node after validating an uploaded %s binary", async (uploadNode) => {
    const fixture = await installFixture(home, { node: "broken", uploadNode });
    const original = await readFile(fixture.node, "utf8");
    const result = fixture.install();
    expect(result.status).toBe(1);
    expect(remoteError(result.stdout)).toContain("Uploaded Node.js does not match version");
    expect(await readFile(fixture.node, "utf8")).toBe(original);
    expect(existsSync(fixture.current)).toBe(false);
  });

  it("reuses a healthy Node despite a redundant upload and prunes only older releases", async () => {
    const fixture = await installFixture(home, { previous: "running", uploadNode: "wrong-version" });
    const releases = path.join(fixture.runtime, "releases");
    const outside = path.join(home, "outside");
    await mkdir(path.join(releases, "obsolete"));
    await mkdir(outside);
    await writeFile(path.join(outside, "state"), "untouched");
    await symlink(outside, path.join(releases, "external"));
    const result = fixture.install();
    expect(result.status, `${result.stderr}\n${remoteError(result.stdout)}`).toBe(0);
    expect(await readFile(fixture.events, "utf8")).toBe("old:stop\nnew:start\nnew:pair\n");
    expect((await readdir(releases)).sort()).toEqual([`1.0.0-${token}`, "external", "previous"]);
    expect(await readFile(path.join(outside, "state"), "utf8")).toBe("untouched");
  });

  it.each(["bad-tar", "missing-search"] as const)("leaves an active daemon untouched after %s", async (runtime) => {
    const fixture = await installFixture(home, { previous: "running", runtime });
    const result = fixture.install();
    expect(result.status).toBe(1);
    expect(remoteError(result.stdout)).toMatch(runtime === "bad-tar" ? /archive extraction failed/ : /SDK.*structured file search/);
    expect(await readlink(fixture.current)).toBe(fixture.previousLink);
    expect(await readFile(fixture.managed, "utf8")).toBe(fixture.legacyMetadata);
    expect(existsSync(fixture.events)).toBe(false);
  });

  it.each([
    { failure: "start", previous: "running", error: /Failed to start/, previousActions: "stop\nstart\n" },
    { failure: "pair", previous: "running", error: /did not become ready/, previousActions: "stop\nstart\n" },
    { failure: "invalid-pair", previous: "running", error: /Pairing result was invalid/, previousActions: "stop\nstart\n" },
    { failure: "wrong-server-id", previous: "stopped", error: /different server ID/, previousActions: "start\n" },
  ] as const)("restores the prior release and Node on $failure failure", async ({ error, previousActions, ...options }) => {
    const fixture = await installFixture(home, options);
    const result = fixture.install({ expectedServerId: managedServerId });
    expect(result.status).toBe(1);
    expect(remoteError(result.stdout)).toMatch(error);
    expect(await readlink(fixture.current)).toBe(fixture.previousLink);
    expect(await readFile(fixture.managed, "utf8")).toBe(fixture.legacyMetadata);
    expect(await readFile(fixture.legacyNodeEvents, "utf8")).toBe(previousActions);
    expect(await readFile(fixture.events, "utf8")).toContain("new:stop\nold:start\n");
    expect(await readdir(path.join(fixture.runtime, "releases"))).toEqual(["previous"]);
  });

  it("checks the requested server identity on an empty host and leaves no failed activation", async () => {
    const fixture = await installFixture(home, { failure: "wrong-server-id" });
    const result = fixture.install({ expectedServerId: managedServerId });
    expect(result.status).toBe(1);
    expect(remoteError(result.stdout)).toMatch(/different server ID/);
    expect(existsSync(fixture.current)).toBe(false);
    expect(existsSync(fixture.managed)).toBe(false);
    expect(await readFile(fixture.events, "utf8")).toBe("new:start\nnew:pair\nnew:stop\n");
  });

  it("restarts the old daemon after a failed atomic switch", async () => {
    const fixture = await installFixture(home, { node: "failed-switch", previous: "running" });
    const result = fixture.install();
    expect(result.status).toBe(1);
    expect(remoteError(result.stdout)).toMatch(/Failed to switch backend release/);
    expect(await readlink(fixture.current)).toBe(fixture.previousLink);
    expect(await readFile(fixture.managed, "utf8")).toBe(fixture.legacyMetadata);
    expect(await readFile(fixture.legacyNodeEvents, "utf8")).toBe("stop\nstart\n");
  });

  it("leaves another deployment's transaction lock and upload undisturbed", async () => {
    const fixture = await installFixture(home, { previous: "running" });
    const lock = path.join(fixture.runtime, ".deployment-lock");
    await mkdir(lock);
    const result = fixture.install();
    expect(result.status).toBe(1);
    expect(remoteError(result.stdout)).toMatch(/Another remote deployment is in progress/);
    expect(existsSync(lock)).toBe(true);
    expect(existsSync(path.join(fixture.upload, "runtime.tar.gz"))).toBe(true);
    expect(await readlink(fixture.current)).toBe(fixture.previousLink);
    expect(existsSync(fixture.events)).toBe(false);
  });
});
