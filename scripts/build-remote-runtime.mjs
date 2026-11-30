import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath,
  rename, rm, symlink, writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { resolveOmpSdkBuildConfig } from "./omp-sdk-build-config.mjs";
import {
  bundleHashFor, REMOTE_NODE_ASSETS, REMOTE_NODE_VERSION, REMOTE_RELEASE_REPOSITORY,
  REMOTE_RUNTIME_SCHEMA_VERSION, REMOTE_TARGETS, remoteNodeAssetName, remoteRuntimeAssetName,
  remoteRuntimeAssetUrl,
} from "./remote-runtime-config.mjs";
import { parseRemoteRuntimeManifest } from "./remote-runtime-manifest.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sdkRepo = path.join(root, "omp-sdk");
const sdkPackage = "@oh-my-pi/pi-coding-agent";
const runtimePackage = "omp-desktop-remote-runtime";
const workspaceNames = ["highlight", "protocol", "relay", "client", "plugin", "server", "cli"]
  .map((name) => `@omp-desktop/${name}`);
const receiptVersion = 1;
const json = async (file) => JSON.parse(await readFile(file, "utf8"));
const jsonText = (value) => `${JSON.stringify(value, null, 2)}\n`;

function run(command, args, options) {
  const result = spawnSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...options });
  if (result.error) throw new Error(`Could not run ${command} ${args[0] ?? ""}`, { cause: result.error });
  if (result.status !== 0) throw new Error(`${command} ${args[0] ?? ""} failed (${result.signal ?? result.status})`);
  return result.stdout?.trim();
}

function npm(args, options) {
  const cli = process.env.npm_execpath;
  return cli ? run(process.execPath, [cli, ...args], options) : run("npm", args, options);
}

function tar(args, options = {}) {
  return run("tar", args, { ...options, env: { ...process.env, COPYFILE_DISABLE: "1", TAR_OPTIONS: "" } });
}

function assertNativeTarget(target) {
  const native = `${process.platform}-${process.arch}`;
  if (target !== native || !REMOTE_TARGETS.includes(target)) {
    throw new Error(`Remote runtime ${target} requires a matching native darwin/glibc Linux runner; got ${native}.`);
  }
  if (process.platform === "linux" && !process.report.getReport().header.glibcVersionRuntime) {
    throw new Error("Remote runtimes require glibc Linux; musl is not supported.");
  }
}

function inside(directory, file) {
  const relative = path.relative(directory, file);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function temporaryDirectory(prefix) {
  const temp = await realpath(os.tmpdir());
  const checkout = await realpath(root);
  return mkdtemp(path.join(inside(checkout, temp) ? await realpath("/tmp") : temp, prefix));
}

async function saveJson(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, jsonText(data), { flag: "wx" });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function fingerprint(file) {
  const stat = await lstat(file);
  if (!stat.isFile()) throw new Error(`Expected a regular archive file: ${file}`);
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
    size += chunk.length;
  }
  if (size !== stat.size || size === 0) throw new Error(`Empty or changing archive: ${file}`);
  return { sha256: hash.digest("hex"), size };
}

async function stageUnbundledPackage(source, destination) {
  const metadata = await json(path.join(source, "package.json"));
  await mkdir(destination, { recursive: true });
  for (const entry of metadata.files ?? ["dist", "bin"]) {
    if (entry.startsWith("!") || entry.includes("*") || entry === ".env") continue;
    try {
      await cp(path.join(source, entry), path.join(destination, entry), {
        recursive: true,
        filter: (file) => !path.relative(source, file).split(path.sep)
          .some((part) => part === "hatch-pet" || part === "test-fixtures"),
      });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  delete metadata.devDependencies;
  await writeFile(path.join(destination, "package.json"), jsonText(metadata));
}

async function installLockedWorkspaces(temporary, target) {
  const install = path.join(temporary, "install");
  const modules = path.join(install, "node_modules");
  const lock = await json(path.join(root, "package-lock.json"));
  await mkdir(install);
  await Promise.all(["package.json", "package-lock.json"].map((file) => cp(path.join(root, file), path.join(install, file))));
  // Keep the original workspace shape so npm can use its exact registry tarballs,
  // peer resolutions and nested dependencies. Only these seven workspaces are installed.
  const workspaces = Object.values(lock.packages).filter((entry) => entry.link);
  await Promise.all(workspaces.map(async (entry) => {
    const workspace = path.join(install, entry.resolved);
    await mkdir(workspace, { recursive: true });
    await cp(path.join(root, entry.resolved, "package.json"), path.join(workspace, "package.json"));
  }));
  const [platform, arch] = target.split("-");
  npm([
    "ci", ...workspaceNames.map((name) => `--workspace=${name}`), "--include-workspace-root=false",
    "--omit=dev", "--include=optional", "--ignore-scripts", "--no-audit", "--no-fund",
    `--os=${platform}`, `--cpu=${arch}`, ...(platform === "linux" ? ["--libc=glibc"] : []),
  ], { cwd: install, stdio: "inherit" });
  const packed = path.join(temporary, "packed");
  await mkdir(packed);
  for (const name of workspaceNames) {
    const installed = path.join(modules, name);
    const entry = lock.packages[`node_modules/${name}`];
    const workspace = path.join(install, entry.resolved);
    if (!(await lstat(installed)).isSymbolicLink() || await realpath(installed) !== workspace) {
      throw new Error(`npm ci did not create the expected workspace link for ${name}`);
    }
    const source = path.join(root, entry.resolved);
    const staged = path.join(packed, path.basename(entry.resolved));
    await stageUnbundledPackage(source, staged);
    const [archive] = JSON.parse(npm(["pack", staged, "--pack-destination", packed, "--ignore-scripts", "--json"], { cwd: install }));
    assert.equal(archive?.name, name, `Wrong package packed from ${source}`);
    await rm(installed);
    await mkdir(installed);
    tar(["-xzf", path.join(packed, archive.filename), "-C", installed, "--strip-components=1"]);
    const nested = path.join(workspace, "node_modules");
    try {
      await rename(nested, path.join(installed, "node_modules"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  // The npm workspace shim points back to packages/cli; make it portable.
  const binaries = path.join(modules, ".bin");
  await mkdir(binaries, { recursive: true });
  await rm(path.join(binaries, "omp-desktop"), { force: true });
  await symlink("../@omp-desktop/cli/bin/omp-desktop", path.join(binaries, "omp-desktop"));
  await rm(path.join(modules, ".package-lock.json"), { force: true });
  return modules;
}

async function cleanRuntimeFiles(directory, runtime) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await cleanRuntimeFiles(file, runtime);
    } else if (entry.name === ".DS_Store" || /(?:\.map|\.d\.(?:ts|cts|mts))$/u.test(entry.name)) {
      await rm(file);
    } else if (entry.isSymbolicLink()) {
      // Runtime extraction must not require a workspace, the build directory, or an absolute symlink.
      if (path.isAbsolute(await readlink(file)) || !inside(runtime, await realpath(file))) {
        throw new Error(`Runtime contains a non-portable symlink: ${file}`);
      }
    }
  }
}

async function pruneRuntime(runtime, sdk, target) {
  const [platform, arch] = target.split("-");
  const modules = path.join(runtime, "node_modules");
  const sdkModules = path.join(sdk, "node_modules");
  const {
    pruneNodePty, pruneSharpLibvips, pruneKeyring, pruneKoffi, shareRuntimeSharp, stripNativeSdkAddon,
  } = (await import("../packages/desktop/scripts/after-pack.js")).default;
  for (const scope of [modules, sdkModules]) {
    pruneNodePty(scope, platform, arch);
    pruneSharpLibvips(scope, platform, arch);
    pruneKeyring(scope, platform, arch);
    pruneKoffi(scope, platform, arch);
    if (platform === "linux") {
      // Several registry packages have os/cpu constraints but no libc constraint.
      await Promise.all([
        path.join("@napi-rs", `keyring-${target}-musl`),
        path.join("koffi", "build", "koffi", `musl_${arch}`),
      ].map((file) => rm(path.join(scope, file), { recursive: true, force: true })));
    }
  }
  const esbuildScope = path.join(modules, "@esbuild");
  for (const name of await readdir(esbuildScope)) {
    if (name !== target) await rm(path.join(esbuildScope, name), { recursive: true, force: true });
  }
  const keyring = `${target}${platform === "linux" ? "-gnu" : ""}`;
  const pty = path.join(modules, "node-pty", "prebuilds", target);
  const nativeDir = path.join(sdkModules, "@oh-my-pi", "pi-natives", "native");
  const addonName = `pi_natives.${target}${arch === "x64" ? "-baseline" : ""}.node`;
  const addon = path.join(nativeDir, addonName);
  assert.deepEqual((await readdir(nativeDir)).filter((name) => name.endsWith(".node")), [addonName],
    `SDK must contain only the exact release addon for ${target}`);
  for (const relative of [
    `@img/sharp-${target}/package.json`, `@img/sharp-libvips-${target}/package.json`,
    `@napi-rs/keyring-${keyring}/keyring.${keyring}.node`,
    `node-pty/prebuilds/${target}/pty.node`,
  ]) assert.ok((await lstat(path.join(modules, relative))).isFile(), `Missing native file: ${relative}`);
  if (platform === "darwin") {
    stripNativeSdkAddon(addon);
    // This payload has no later Electron signing pass; keep the stripped Mach-O loadable.
    run("/usr/bin/codesign", ["--force", "--sign", "-", addon]);
    const sidecar = `${addon}.json`;
    const metadata = await json(sidecar);
    metadata.sha256 = (await fingerprint(addon)).sha256;
    await writeFile(sidecar, jsonText(metadata));
    await chmod(path.join(pty, "spawn-helper"), 0o755);
  }
  await chmod(path.join(esbuildScope, target, "bin", "esbuild"), 0o755);
  await chmod(path.join(modules, "@omp-desktop/cli/bin/omp-desktop"), 0o755);
  await chmod(path.join(modules, "@omp-desktop/server/dist/scripts/github-git-askpass.mjs"), 0o700);
  shareRuntimeSharp(runtime, sdk, platform, arch);
  await cleanRuntimeFiles(runtime, runtime);
}

function manifestFor({ backendVersion, sdk }, runtimes, repository, tag) {
  const nodeVersion = REMOTE_NODE_VERSION;
  return parseRemoteRuntimeManifest({
    schemaVersion: REMOTE_RUNTIME_SCHEMA_VERSION, backendVersion, nodeVersion,
    release: { repository, tag }, sdk,
    targets: Object.fromEntries(runtimes.map(({ target, sha256, size }) => [target, {
      bundleHash: bundleHashFor({ backendVersion, nodeVersion, target, sdkCommit: sdk.commit, runtimeSha256: sha256 }),
      runtime: { url: remoteRuntimeAssetUrl(repository, tag, backendVersion, target), sha256, size },
      node: REMOTE_NODE_ASSETS[target],
    }])),
  });
}

async function build(out, skipBuild, localManifest) {
  const target = `${process.platform}-${process.arch}`;
  assertNativeTarget(target);
  await mkdir(out, { recursive: true });
  const smokePath = path.join(out, `${target}.smoke.json`);
  await rm(smokePath, { force: true });
  const { version: backendVersion } = await json(path.join(root, "package.json"));
  const source = path.join(sdkRepo, "packages", "coding-agent");
  const env = {
    ...process.env, OMP_DESKTOP_SDK_SOURCE: source, OMP_DESKTOP_PACKAGE_TARGET: target,
    OMP_DESKTOP_SDK_BUILD_MODE: "release", OMP_DESKTOP_SDK_TARGET: "desktop", OMP_DESKTOP_SDK_PROFILE: "core",
  };
  const { buildTarget, profile } = resolveOmpSdkBuildConfig(env);
  const { version } = await json(path.join(source, "package.json"));
  const revision = () => run("git", ["rev-parse", "--verify", "HEAD^{commit}"], { cwd: sdkRepo });
  const sdk = { packageName: sdkPackage, version, commit: revision(), buildTarget, profile };
  if (!skipBuild) {
    const options = { cwd: root, stdio: "inherit" };
    npm(["run", "build:server-deps:clean"], options);
    npm(["run", "build:clean", "--workspace=@omp-desktop/server"], options);
    npm(["run", "build:clean", "--workspace=@omp-desktop/cli"], options);
  }
  const { buildOmpSdk } = await import("./build-omp-sdk.mjs");
  const staged = await buildOmpSdk({ env });
  if (!staged.archive || staged.buildMode !== "release" || staged.buildTarget !== buildTarget ||
      staged.profile !== profile || staged.version !== version || `${staged.platform}-${staged.arch}` !== target) {
    throw new Error(`Expected a release ${buildTarget}/${profile} SDK archive for ${target}`);
  }
  const temporary = await temporaryDirectory("omp-remote-runtime-build-");
  const asset = remoteRuntimeAssetName(backendVersion, target);
  const candidate = path.join(out, `.${asset}.${randomUUID()}.partial`);
  try {
    const modules = await installLockedWorkspaces(temporary, target);
    const runtime = path.join(temporary, "runtime");
    await mkdir(runtime);
    await rename(modules, path.join(runtime, "node_modules"));
    await writeFile(path.join(runtime, "package.json"), jsonText({ name: runtimePackage, version: backendVersion, private: true }));
    const sdkRoot = path.join(runtime, "node_modules", sdkPackage);
    await mkdir(sdkRoot, { recursive: true });
    tar(["-xzf", staged.archive, "-C", sdkRoot, "--strip-components=1"]);
    await pruneRuntime(runtime, sdkRoot, target);
    tar(["-czf", candidate, "-C", temporary, "runtime"]);
    const smokeReceipt = await smoke(candidate, target);
    assert.equal(smokeReceipt.backendVersion, backendVersion);
    assert.equal(smokeReceipt.sdkVersion, sdk.version);
    assert.equal(revision(), sdk.commit, "SDK checkout changed during runtime assembly");
    const { sha256, size } = smokeReceipt;
    const manifest = manifestFor({ backendVersion, sdk }, [{ target, sha256, size }], REMOTE_RELEASE_REPOSITORY, backendVersion);
    const { bundleHash } = manifest.targets[target];
    await rename(candidate, path.join(out, asset));
    await saveJson(path.join(out, `${target}.runtime.json`), {
      schemaVersion: receiptVersion, target, asset, backendVersion, nodeVersion: REMOTE_NODE_VERSION,
      sdk, sha256, size, bundleHash,
    });
    await saveJson(smokePath, smokeReceipt);
    if (localManifest) await saveJson(localManifest, manifest);
    console.log(`Built and qualified ${path.join(out, asset)}`);
  } finally {
    await Promise.all([rm(candidate, { force: true }), rm(temporary, { recursive: true, force: true })]);
  }
}

async function unpackOfficialNode(temporary, target) {
  const nodeAsset = REMOTE_NODE_ASSETS[target];
  const name = remoteNodeAssetName(REMOTE_NODE_VERSION, target);
  const file = path.join(temporary, name);
  const overrides = process.env.PASEO_REMOTE_RUNTIME_ARCHIVE_DIR;
  let source;
  if (overrides) {
    const override = path.join(overrides, name);
    try {
      if (!(await lstat(override)).isFile()) throw new Error(`Expected a regular Node archive: ${override}`);
      source = createReadStream(override);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  if (!source) {
    const response = await fetch(nodeAsset.url, { signal: AbortSignal.timeout(300_000) });
    if (!response.ok || !response.body) throw new Error(`Cannot fetch official Node archive ${nodeAsset.url}: HTTP ${response.status}`);
    source = Readable.fromWeb(response.body);
  }
  const hash = createHash("sha256");
  let size = 0;
  await pipeline(source, new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      if (size > nodeAsset.size) return callback(new Error(`Official Node archive exceeds pinned size: ${name}`));
      hash.update(chunk);
      callback(null, chunk);
    },
  }), createWriteStream(file, { flags: "wx" }));
  assert.deepEqual({ sha256: hash.digest("hex"), size }, { sha256: nodeAsset.sha256, size: nodeAsset.size },
    `Official Node archive did not match its pin: ${name}`);
  // There is no need for npm or Node's headers in any installed-runtime probe.
  const directory = name.slice(0, -".tar.gz".length);
  tar(["-xzf", file, "-C", temporary, `${directory}/bin/node`]);
  return path.join(temporary, directory, "bin", "node");
}

function offlineCommand(node, cwd, env) {
  const cleanEnv = ["/usr/bin/env", "-i", ...Object.entries(env).map(([key, value]) => `${key}=${value}`), node];
  let sandbox;
  if (process.platform === "darwin") {
    // Deny IP traffic while allowing the SDK's local Unix sockets.
    sandbox = ["/usr/bin/sandbox-exec", "-p", `(version 1)
      (allow default)
      (deny network-bind (local ip))
      (deny network-inbound (local ip))
      (deny network-outbound (remote ip) (literal "/private/var/run/mDNSResponder"))`];
  } else if (process.getuid() === 0) {
    sandbox = ["/usr/bin/unshare", "--net", "--"];
  } else if (process.env.CI === "true") {
    // The hosted Ubuntu runner has passwordless sudo. Drop privileges before running any probe.
    sandbox = ["/usr/bin/sudo", "-n", "/usr/bin/unshare", "--net", "--", "/usr/bin/setpriv",
      "--reuid", String(process.getuid()), "--regid", String(process.getgid()), "--clear-groups", "--"];
  } else {
    sandbox = ["/usr/bin/unshare", "--map-current-user", "--net", "--"];
  }
  const [command, ...args] = [...sandbox, ...cleanEnv];
  return (probe, { capture = false } = {}) => run(command, [...args, ...probe], {
    cwd, timeout: 120_000, ...(capture ? {} : { stdio: "inherit" }),
  });
}

const nativeProbe = `
import assert from "node:assert/strict";
import { readlink, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { createConnection } from "node:net";
import { networkInterfaces } from "node:os";
import path from "node:path";

assert.equal(process.versions.node, process.env.OMP_SMOKE_NODE_VERSION);
assert.equal(process.platform + "-" + process.arch, process.env.OMP_SMOKE_TARGET);
if (process.platform === "linux") {
  assert.ok(process.report.getReport().header.glibcVersionRuntime);
  assert.notEqual(await readlink("/proc/self/ns/net"), process.env.OMP_SMOKE_PARENT_NETNS);
  assert.ok(Object.values(networkInterfaces()).flat().every((network) => network.internal),
    "Smoke network namespace has an external interface");
} else {
  // Verify Seatbelt blocks a TCP connection that never leaves the host.
  const socket = createConnection({ host: "127.0.0.1", port: 9 });
  await new Promise((resolve, reject) => {
    socket.once("connect", () => { socket.destroy(); reject(new Error("Smoke sandbox allowed IP traffic")); });
    socket.once("error", ({ code }) => {
      if (code === "EPERM" || code === "EACCES") resolve();
      else reject(new Error("Smoke sandbox did not block IP traffic: " + code));
    });
  });
}

const { resolveOmpSdkInstallation } = await import("@omp-desktop/server");
const installation = await resolveOmpSdkInstallation();
assert.equal(await realpath(installation.root), path.join(process.cwd(), "node_modules", "@oh-my-pi/pi-coding-agent"));
assert.equal(installation.profile, "core");
assert.equal(installation.version, process.env.OMP_SDK_SMOKE_VERSION);
const load = createRequire(import.meta.url);
const keyring = load("@napi-rs/keyring");
assert.equal(typeof keyring.Entry, "function");
const binding = process.env.OMP_SMOKE_TARGET + (process.platform === "linux" ? "-gnu" : "");
assert.equal(keyring.Entry, load("@napi-rs/keyring-" + binding).Entry);
const sharp = load("sharp");
const png = await sharp({ create: { width: 2, height: 3, channels: 3, background: "red" } }).png().toBuffer();
assert.equal((await sharp(png).metadata()).height, 3);
assert.match(load("esbuild").transformSync("let x: number = 1", { loader: "ts" }).code, /let x = 1/);
const { spawn } = load("node-pty");
let output = "";
const pty = spawn("/bin/sh", ["-c", "printf omp-remote-pty"], { cwd: process.cwd(), env: process.env });
pty.onData((data) => { output += data; });
await new Promise((resolve, reject) => pty.onExit(({ exitCode }) => {
  try { assert.equal(exitCode, 0); assert.match(output, /omp-remote-pty/); resolve(); }
  catch (error) { reject(error); }
}));
`;

const daemonProbe = `
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { parseConnectionOfferFromUrl } from "@omp-desktop/protocol/connection-offer";

const home = path.join(process.env.HOME, "daemon");
const cli = "node_modules/@omp-desktop/cli/bin/omp-desktop";
function command(...args) {
  const result = spawnSync(process.execPath, [cli, "daemon", ...args, "--home", home], {
    encoding: "utf8", timeout: 30_000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, args[0] + ": " + result.stderr + result.stdout);
  return result.stdout;
}
try {
  command("start", "--listen", process.argv[2], "--no-web-ui");
  const status = JSON.parse(command("status", "--json"));
  const offer = JSON.parse(command("pair", "--relay", "--relay-address", "wss://127.0.0.1:9/ws", "--json"));
  assert.equal(status.connectedDaemon, "reachable");
  assert.equal(parseConnectionOfferFromUrl(offer.url)?.serverId, status.serverId);
  console.log("Installed daemon started, answered RPC, and generated the matching pairing offer");
} finally {
  command("stop", "--force");
}
`;

async function smoke(archive, target, receipt) {
  if (receipt === archive) throw new Error("The smoke receipt and runtime archive must be different files.");
  if (receipt) await rm(receipt, { force: true });
  assertNativeTarget(target);
  if (process.env.CI === "true" && process.versions.node !== REMOTE_NODE_VERSION) {
    throw new Error(`CI smoke requires build Node.js ${REMOTE_NODE_VERSION}; got ${process.versions.node}`);
  }
  const bytes = await fingerprint(archive);
  const temporary = await temporaryDirectory("omp-remote-runtime-smoke-");
  const socketDir = await mkdtemp("/tmp/omp-rs-");
  try {
    const runtime = path.join(temporary, "runtime");
    const home = path.join(temporary, "home");
    await Promise.all([mkdir(runtime), mkdir(home)]);
    tar(["-xzf", archive, "-C", runtime, "--strip-components=1"]);
    const metadata = await json(path.join(runtime, "package.json"));
    assert.equal(metadata.name, runtimePackage);
    const backendVersion = metadata.version;
    const { version: sdkVersion } = await json(path.join(runtime, "node_modules", sdkPackage, "package.json"));
    const { version: sourceVersion } = await json(path.join(sdkRepo, "packages/coding-agent/package.json"));
    assert.equal(sdkVersion, sourceVersion, "Runtime SDK version does not match the checkout that supplies the smoke probes");
    const node = await unpackOfficialNode(temporary, target);
    const offline = offlineCommand(node, runtime, {
      PATH: `${path.dirname(node)}:/usr/bin:/bin`, HOME: home, TMPDIR: temporary,
      XDG_CONFIG_HOME: path.join(home, "config"), XDG_DATA_HOME: path.join(home, "data"),
      XDG_STATE_HOME: path.join(home, "state"), XDG_CACHE_HOME: path.join(home, "cache"),
      PI_CODING_AGENT_DIR: path.join(home, "agent"), PI_CONFIG_DIR: ".omp", PI_PROFILE: "",
      NODE_PATH: "", NODE_OPTIONS: "", PASEO_DESKTOP_MANAGED: "1",
      OMP_SMOKE_NODE_VERSION: REMOTE_NODE_VERSION, OMP_SMOKE_TARGET: target, OMP_SDK_SMOKE_VERSION: sdkVersion,
      ...(process.platform === "linux" ? { OMP_SMOKE_PARENT_NETNS: await readlink("/proc/self/ns/net") } : {}),
    });
    const probes = ["node-sdk-installed-probe.mjs", "node-sdk-installed-rpc-probe.mjs"];
    await Promise.all(probes.map((probe) => cp(path.join(sdkRepo, "scripts", probe), path.join(runtime, probe))));
    await writeFile(path.join(runtime, "native-probe.mjs"), nativeProbe);
    offline(["native-probe.mjs"]);
    offline([probes[0]]);
    const cli = "node_modules/@omp-desktop/cli/bin/omp-desktop";
    assert.equal(offline([cli, "--version"], { capture: true }), backendVersion, "Installed CLI reports the wrong backend version");
    await writeFile(path.join(runtime, "daemon-probe.mjs"), daemonProbe);
    offline(["daemon-probe.mjs", path.join(socketDir, "daemon.sock")]);
    assert.deepEqual(await fingerprint(archive), bytes, "Runtime archive changed during smoke");
    const result = {
      schemaVersion: receiptVersion, target, backendVersion, nodeVersion: REMOTE_NODE_VERSION,
      sdkVersion, ...bytes,
    };
    if (receipt) await saveJson(receipt, result);
    return result;
  } finally {
    await rm(socketDir, { recursive: true, force: true });
    await rm(temporary, { recursive: true, force: true });
  }
}

async function index(directory, out, repository, tag) {
  const { version: backendVersion } = await json(path.join(root, "package.json"));
  const assets = new Set(REMOTE_TARGETS.map((target) => remoteRuntimeAssetName(backendVersion, target)));
  const found = (await readdir(directory)).filter((name) => name.endsWith(".tar.gz"));
  assert.deepEqual(new Set(found), assets, `Expected exactly the four ${backendVersion} runtime archives in ${directory}`);
  const runtimes = await Promise.all(REMOTE_TARGETS.map(async (target) => {
    const asset = remoteRuntimeAssetName(backendVersion, target);
    const [runtime, smokeResult, bytes] = await Promise.all([
      json(path.join(directory, `${target}.runtime.json`)), json(path.join(directory, `${target}.smoke.json`)),
      fingerprint(path.join(directory, asset)),
    ]);
    const common = { schemaVersion: receiptVersion, target, backendVersion, nodeVersion: REMOTE_NODE_VERSION, ...bytes };
    const bundleHash = bundleHashFor({
      backendVersion, nodeVersion: REMOTE_NODE_VERSION, target, sdkCommit: runtime.sdk?.commit,
      runtimeSha256: bytes.sha256,
    });
    assert.deepEqual(runtime, { ...common, asset, sdk: runtime.sdk, bundleHash }, `Invalid build receipt for ${target}`);
    assert.deepEqual(smokeResult, { ...common, sdkVersion: runtime.sdk?.version }, `Invalid smoke receipt for ${target}`);
    return runtime;
  }));
  const { sdk } = runtimes[0];
  const sdkGitlink = run("git", ["rev-parse", "--verify", "HEAD:omp-sdk"], { cwd: root });
  assert.equal(sdk.commit, sdkGitlink, "Remote runtime SDK must match the Desktop checkout's submodule commit");
  for (const runtime of runtimes.slice(1)) assert.deepEqual(runtime.sdk, sdk, `SDK identity differs for ${runtime.target}`);
  await saveJson(out, manifestFor({ backendVersion, sdk }, runtimes, repository, tag));
  console.log(`Indexed ${REMOTE_TARGETS.length} qualified remote runtimes in ${out}`);
}

const usage = `Usage:
  node scripts/build-remote-runtime.mjs build [--out <dir>] [--skip-build-workspaces] [--local-manifest <path>]
  node scripts/build-remote-runtime.mjs smoke --archive <file> --target <target> [--receipt <file>]
  node scripts/build-remote-runtime.mjs index --in <dir> --out <manifestPath> --tag <releaseTag> [--repository <owner/repo>]`;

async function main([command, ...args]) {
  if (command === "--help" || args.includes("--help")) {
    console.log(usage);
    return;
  }
  const string = { type: "string" };
  if (command === "build") {
    const { values } = parseArgs({ args, options: {
      out: string, "skip-build-workspaces": { type: "boolean" }, "local-manifest": string,
    } });
    await build(path.resolve(values.out ?? "remote-runtime-dist"), values["skip-build-workspaces"],
      values["local-manifest"] && path.resolve(values["local-manifest"]));
  } else if (command === "smoke") {
    const { values } = parseArgs({ args, options: { archive: string, target: string, receipt: string } });
    if (!values.archive || !values.target) throw new Error(`smoke requires --archive and --target.\n${usage}`);
    const result = await smoke(path.resolve(values.archive), values.target, values.receipt && path.resolve(values.receipt));
    console.log(jsonText(result).trimEnd());
  } else if (command === "index") {
    const { values } = parseArgs({ args, options: { in: string, out: string, tag: string, repository: string } });
    if (!values.in || !values.out || !values.tag) throw new Error(`index requires --in, --out, and --tag.\n${usage}`);
    await index(path.resolve(values.in), path.resolve(values.out), values.repository ?? REMOTE_RELEASE_REPOSITORY, values.tag);
  } else {
    throw new Error(usage);
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
