# Desktop packaging and releases

All shell and PowerShell commands below run from the repository root unless stated otherwise. See [development and verification](development.md) for development setup and native smoke procedures. Qualify the actual packaged application: directory installation through its UI, explicit enablement, real worker activity and client RPC, plus the SDK, CLI and terminal paths.

## Packaging commands and script layout

Package on either supported host with the same command:

```bash
npm run build:package
```

The Node.js launcher selects macOS on a Mac and Windows on Windows. It keeps native Windows builds independent of Git Bash. Published mini-electron runtimes support **macOS arm64 (Apple Silicon)** and **Windows x64**; Intel Mac and Windows arm64 packages are not currently supported.
Application builds stage the `desktop` SDK target with the `core` profile by default. Native builds compile `omp-sdk/` and require Node.js 24+, Bun, Rustup, and a native compiler toolchain. With `OMP_DESKTOP_SDK_ARTIFACT`, builds import the matching Actions artifact instead, without compiling or reinstalling its native dependencies. Applications include the SDK and embedded Node, not a standalone OMP executable. See [SDK build overrides](development.md#omp-sdk-backend) and [Mac-to-Windows packaging](#mac-to-windows-packaging).

The packaged App and its CLI use the bundled SDK, including for daemon status checks before the daemon starts. A separate OMP installation is unnecessary.

Standard packages and remote-backend payloads contain no specific plugin packages, pet assets or `hatch-pet` skill. The generic `@omp-desktop/plugin` SDK, compiler, worker and native overlay/media host remain available for folder-installed plugins. New profiles have empty plugin registries. Historical Desktop `source.type: "builtin"` and daemon `bundled: true` records remain saved but are hidden and never activated by the new host. Explicit folder reinstallation converts the same ID to a normal installation while preserving its configuration and data; Desktop installations start disabled. Normal settings saves retain legacy pet configuration and user resources.

Explicit targets remain available:

```bash
npm run build:mac           # Run on macOS; DMG + ZIP, arm64
npm run build:mac:app       # Signed local .app only; no DMG or ZIP
npm run build:mac:arm64     # Same explicit architecture
npm run build:windows      # NSIS installer + ZIP, x64
npm run build:package -- --help
```

Installer builds default to `--publish never` and write artifacts to `packages/desktop/release/unbundled/`. Additional electron-builder options are forwarded, for example:

```bash
npm run build:package -- mac --config.mac.identity=null
```

macOS packaging requires a Mac; the launcher rejects it on Windows before starting the workspace builds.

Packaging orchestration is centralized in [`scripts/packaging/`](../scripts/packaging):

| Script                                                                                        | Purpose                                                                   |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [`build-package.mjs`](../scripts/packaging/build-package.mjs)                                 | Cross-platform npm entry point; selects target and native shell           |
| [`build-mac.sh`](../scripts/packaging/build-mac.sh)                                           | macOS packaging helper                                                    |
| [`build-windows.ps1`](../scripts/packaging/build-windows.ps1)                                 | Native Windows packaging helper                                           |
| [`build-windows.sh`](../scripts/packaging/build-windows.sh)                                   | Windows x64 packaging on native Windows or macOS with a prebuilt SDK      |
| [`merge-windows-update-metadata.mjs`](../scripts/packaging/merge-windows-update-metadata.mjs) | Merges Windows update metadata documents for the same version             |
| [`sdk-artifact.mjs`](../scripts/packaging/sdk-artifact.mjs)                                   | Exports/imports the exact SDK archive with portable provenance            |
| [`smoke-sdk-artifact.mjs`](../scripts/packaging/smoke-sdk-artifact.mjs)                       | Exercises imported SDK native modules and its real worker                 |
| [`prepare-windows-runtime.mjs`](../scripts/packaging/prepare-windows-runtime.mjs)             | Downloads the Windows runtime without replacing the installed Mac runtime |

General-purpose scripts remain directly under `scripts/`: [`build-omp-sdk.mjs`](../scripts/build-omp-sdk.mjs), [`build-remote-backend.mjs`](../scripts/build-remote-backend.mjs), [`build-daemon-web-ui.mjs`](../scripts/build-daemon-web-ui.mjs), [`deploy-webui.sh`](../scripts/deploy-webui.sh), and [`clean-package-dist.mjs`](../scripts/clean-package-dist.mjs). SDK staging is shared with release construction through the submodule's [`stage-node-sdk.mjs`](../omp-sdk/scripts/stage-node-sdk.mjs).

For a signed unpacked application without creating installers, run:

```bash
npm run build:mac:app
```

The macOS arm64 application is written to:

```text
packages/desktop/release/unbundled/mac-arm64/OMP Desktop.app
```

For local testing, launch the `.app` directly or copy it to Downloads. The staged Desktop SDK loads its own native addon even when the checkout has a separate platform addon installed.

This command uses the `OMP Desktop Local` signing identity and can build before a release exists. Desktop installers do not require an embedded SSH runtime manifest; use `PASEO_REMOTE_BACKEND_DIR` below to test local unpublished SSH runtimes.

For local installer builds, pass `--publish never` to avoid uploading release artifacts.

### Packaging regression checks

Run the targeted packaging tests with Vitest, not Node's built-in test runner:

```bash
npx vitest run \
  packages/desktop/scripts/sdk-artifact.test.mjs \
  packages/desktop/scripts/after-pack.test.mjs \
  packages/desktop/scripts/run-electron-builder.test.mjs
```

These checks cover SDK artifact validation, relocated Sharp dependency confinement, target-runtime selection, and nonzero CLI failure status even when dependency exit handlers reset it. They do not replace native packaged-application acceptance.

## GitHub Actions release packaging

Desktop installers and SSH remote runtimes are packaged by two independent workflows so installer releases and SSH runtime builds never block each other or clash on archive hashes:

- [`Package release`](../.github/workflows/release.yml) builds **Windows x64 packages** by default (and optional unsigned **macOS arm64** packages): a Windows runner builds and smoke-tests the native SDK, then a Mac runner imports that artifact and produces the Windows NSIS installer, ZIP, blockmaps, and update YAML. A second Windows runner [installs, updates from inside the installation folder, and uninstalls the actual EXE](../packages/desktop/e2e/windows-installer-smoke.ps1). It also extracts the ZIP and runs the full packaged-application smoke in isolated profiles. Failed checks or missing interactive-desktop access block Desktop Release uploads. The `OMP-Windows-Acceptance` Actions artifact retains packaged-app evidence.
- [`Package SSH runtimes`](../.github/workflows/release-ssh-runtime.yml) runs four native runners for macOS x64/arm64 and glibc Linux x64/arm64, passes offline smoke on each archive, indexes `remote-runtime-manifest.json`, and uploads the four `omp-remote-runtime-<version>-<target>.tar.gz` archives followed by `remote-runtime-manifest.json` directly to the matching `<version>` GitHub Release without touching Desktop installers.

Both workflows run on **Release publication** (`release.published`, including pre-releases) or manually through **Actions → Run workflow**. Saving a draft or pushing a tag alone does not start packaging.

- The root and desktop package versions must match. A tag build also requires the exact tag `<packages/desktop/package.json version>` without a `v` prefix; neither workflow bumps versions.
- `Package release` uploads Actions artifacts named `OMP-Desktop-Setup-<version>-x64` or optional `OMP-Desktop-<version>-arm64` (retained 14 days), plus `OMP-SDK-win32-x64` for local Mac-to-Windows builds. `Package SSH runtimes` uploads `OMP-Remote-Runtime-Release`, `OMP-Remote-Runtime-Manifest`, per-target `OMP-Remote-Runtime-<target>` archives, and `OMP-SDK-darwin-arm64`.
- `Package release` uploads only Desktop payloads and update YAML; `Package SSH runtimes` uploads only the four `.tar.gz` archives and `remote-runtime-manifest.json` (deleting any stale manifest first and uploading the new manifest last). Manual `workflow_dispatch` runs can opt into uploading directly to the `<version>` Release via `upload_to_release` (default `true` for SSH runtimes, `false` for Desktop installers on branch runs).
- Because packaged Desktop apps fetch and verify `remote-runtime-manifest.json` on demand at SSH deployment time, you can build or re-upload Desktop installers and SSH runtimes in any order without rebuilding installers when SSH archives are refreshed.

The workflows use the repository's `GITHUB_TOKEN`; no personal access token is required. Repository or organization policy must permit the release jobs' `contents: write` permission. Windows artifacts are unsigned, so Windows may display SmartScreen warnings.

### Enable macOS CI packaging

Set the repository Actions **variable** `MACOS_RELEASE_ENABLED=true` to include macOS arm64 in tag and manual builds, or check the `macos` input for a single manual run. CI builds unsigned, unnotarized DMG and ZIP packages; no Apple certificate or notarization secrets are required.

The workflow invokes `build:desktop` directly with `mac.identity=null`, `mac.notarize=false`, `forceCodeSigning=false`, and signing-identity discovery disabled. It does not run the local `build:mac` signing/verification helper. Local signing commands remain unchanged.

These CI packages do not satisfy Gatekeeper's signed and notarized distribution requirements and may be blocked on other Macs. Artifact creation alone does not establish launchability or native application acceptance.

CI checks out recursive submodules, uses Node.js 24.14.0, and installs locked workspace dependencies. The target-specific SDK cache reuses a validated full artifact for an unchanged SDK commit. On a miss, the native addon cache can reuse the Rust build when native inputs match. Desktop packagers import the qualified Windows x64 and macOS arm64 SDK artifacts rather than compiling Rust again.

Commit the root `package-lock.json` together with dependency changes. Both the setup-node npm cache and `npm ci` require it in a fresh checkout; a lockfile present only on the developer's machine is insufficient. Nested/generated lockfiles remain ignored. After fixing a workflow dependency, start a new run on the updated commit: rerunning an older failed run still uses its original commit.

Native Desktop packaging uses `ELECTRON_SKIP_BINARY_DOWNLOAD="0"`: stock Electron skips downloads for any nonempty value, while mini-electron treats `"0"` as false. The SSH runtime matrix installs only the backend workspaces and root build tools, with npm lifecycle scripts disabled. The pinned mini-electron installer is an optional root dependency so npm can skip it on Linux; Desktop builds still require a validated native runtime for the requested target. Mac-to-Windows packaging installs the Windows GUI runtime separately and preserves the Mac runtime.

## Native runtime selection

The npm installer is pinned to official `@iriscat/mini-electron@0.1.12`; native runtime versions are released independently. Windows x64 discovers updates through `runtime-v1-win32-x64`; `runtime-v1` is the macOS channel, not a cross-platform latest pointer.

Packaging accepts newer native runtime releases without a script update, validating the selected distribution's platform, architecture, installer protocol, Electron API metadata, and executable SHA-256 instead of pinning a release number. Main-process code keeps Electron-compatible `electron` imports; the stock `electron` package is retained only for TypeScript declarations. Project scripts do not download or substitute its runtime.

Windows distributions must also declare `version.json.features.nativeClipboardFiles === 1`, after executable hash verification. This marks the native user-authorized Explorer-file → DOM File implementation, not merely PNG clipboard support. Unmodified Windows runtime 0.1.32 lacks this capability and is rejected; a frontend rebuild or npm-installer update cannot add it.

Windows distributions must also declare `version.json.features.asyncContextPropagation === 1`. The native build earns that marker by running the main-thread and Worker AsyncLocalStorage/Promise-hook probe against the actual executable; changing only a version number does not qualify a runtime.

Windows distributions must also declare `version.json.features.asyncStoragePersistence === 1`.
Runtime staging earns this marker by exercising the actual executable's broker-storage
regression: ordered background persistence, no-op suppression, restart/quit/exit
durability, and explicit disk-error recovery. This avoids shipping the synchronous
whole-file write path that can stall even short drafts. Do not add the marker to an
older executable by editing metadata.

Windows distributions must also declare `version.json.features.compositorDiagnostics === 1`.
The native staging probe must exercise the actual API and explicit unavailability
on CPU fallback. This prevents shipping Desktop's recorder with an older runtime
that cannot supply native evidence. The staging marker is an API capability, not
proof of hardware presentation or physical scanout. Before delivering an instrumented
Windows build, also run the full `windows-compositor-diagnostics-smoke.js` without
`--schema-only` on interactive hardware to exercise reload/resize identities,
independent windows, and metadata-only query behavior. Do not add this marker to
an uninstrumented binary.

Packaging uses the installed runtime (or `MINI_ELECTRON_DIST_PATH`) without downloading or downgrading it to a fixed release. Before packaging, refresh an existing installation with:

```bash
npx mini-electron --update-runtime
```

Normal dependency installation reuses an already valid native runtime; updating the npm installer alone does not refresh it. Verify the selected native version in `node_modules/@iriscat/mini-electron/dist/version.json`.

On Apple Silicon, use [macOS runtime `0.1.46`](https://github.com/iris-cat-dev/mini-electron/releases/tag/v0.1.46)
or newer so the Return that confirms a Pinyin candidate does not also send the
chat message. This runtime includes the earlier fix for dropped spaces and
punctuation. To select the released runtime explicitly, run
`npx mini-electron --update-runtime 0.1.46` from the repository root, then restart
the development app or rebuild the desktop package.

For reproducible Windows x64 builds, select
[runtime `0.1.53`](https://github.com/iris-cat-dev/mini-electron/releases/tag/v0.1.53)
or a newer qualified/local distribution. Desktop 0.7.14 uses 0.1.53 to fix a
Windows crash when formatting elapsed time with `Intl.NumberFormat`. Before
shipping, run the runtime's `test/intl-unit-smoke.js` in GUI mode to check
English and Simplified Chinese duration units in both main and renderer processes.
An existing installation can select the immutable release with:

```bash
npx mini-electron --update-runtime 0.1.53
```

For fresh reproducible installs, set `MINI_ELECTRON_RUNTIME_VERSION=0.1.53`.
Runtime `0.1.41` includes the native Windows HTTPS/WSS trust repair but lacks
`compositorDiagnostics`. Updating only the npm installer or rebuilding the
frontend cannot qualify that runtime. The macOS runtime channel is independent.

The installer checks the downloaded archive and every declared runtime file before atomic replacement. This changes the native runtime, not the pinned npm installer version. The separate upstream symbols ZIP must match the EXE's RSDS GUID and Age; symbols from a previous runtime release are not interchangeable.

### Local runtime distributions

For an unpublished local mini-electron build, run its `build.py --package-dist` with Python 3.12 or newer, then select its verified distribution explicitly:

```bash
MINI_ELECTRON_DIST_PATH=/absolute/path/to/mini-electron/out/mac-arm64/runtime-dist \
  npm run build:desktop -- --dir --publish never
```

The packager reads the selected runtime's `version.json`, defaults to that runtime's architecture (including when Node runs under Rosetta), and rejects a different target OS or architecture. `MINI_ELECTRON_DIST_PATH` must point to an extracted distribution for the requested target; it cannot reuse the host's runtime for another platform.

Windows runtime `0.1.51` rejects drops above 50 MiB before Composer sees
them. To test path-only drops before a native release includes the fix, select
a local distribution built from the repaired Mini Electron checkout. Rebuilding
only the frontend does not change the native drop limit.

See [local runtime regressions](development.md#locally-repaired-runtime-regressions) before packaging a repaired macOS runtime, and [Windows builds](#windows-builds) for a PowerShell distribution override.

### Windows rendering diagnostic build

The standard Windows build includes diagnostics. Use the qualified published
distribution above, or build a local runtime when testing native changes. For a
separately named diagnostic installer, keep matching EXE/PDB files and run:

```powershell
# Optional, from the mini-electron checkout for native changes:
python build.py --jobs 4 --package-dist --dist-output out/windows-x64/runtime-diagnostics-dist

# Only when using the local runtime:
$env:MINI_ELECTRON_DIST_PATH = "D:/Project/mini-electron/out/windows-x64/runtime-diagnostics-dist"

# From the Desktop checkout:
npm run build:windows -- '--config.nsis.artifactName=OMP-Desktop-Setup-${version}-${arch}-render-diagnostics.${ext}'
```

Use the actual qualified distribution path if it was staged elsewhere. The NSIS
name distinguishes the diagnostic installer without changing workspace package
versions or publishing an update. Inspect the selected `version.json` capability
markers and executable inventory; an old EXE in `release/` is not evidence that
this build succeeded. See [Windows rendering diagnostics](windows-rendering-diagnostics.md)
for the incident record, local log location, retention/privacy policy and the
no-reload issue marker.

## macOS signing

For a local test package, run:

```bash
npm run build:mac
```

Without notarization credentials, this requires a valid code-signing identity named `OMP Desktop Local` in the macOS keychain and signs the test package with it. Create this self-signed code-signing certificate once and reuse the same certificate and private key across rebuilds so Keychain access can recognize the application. The first launch after switching signing identities may require allowing credential access again. A missing or invalid identity fails the build instead of falling back to an ad-hoc signature.

This local signature is not notarized and does not satisfy Gatekeeper's distribution requirements on other Macs.

macOS signing uses electron-builder's bundled entitlement template for the app; no separate Helper applications or entitlement files are required in `packages/desktop/build`.

Include native acceptance in the local installer build with `PASEO_DESKTOP_SMOKE=1 npm run build:mac`. The [macOS packaged smoke](development.md#packaged-macos-application) exercises the actual signed application without Inspector/CDP; a failed smoke aborts installer construction and returns a nonzero build status.

For a signed, notarized release, the build machine needs a valid `Developer ID Application` certificate (or `CSC_LINK`) and one of electron-builder's notarization credential sets:

- `APPLE_API_KEY`, `APPLE_API_KEY_ID`, and `APPLE_API_ISSUER` (recommended);
- `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`; or
- `APPLE_KEYCHAIN_PROFILE`, with optional `APPLE_KEYCHAIN`.

Both local and release builds verify the application's code signature after packaging. When notarization credentials are present, the script also verifies the stapled notarization ticket and Gatekeeper assessment.

## Windows builds

Windows mini-electron packages currently support x64 only. Native Windows builds use [`scripts/packaging/build-windows.ps1`](../scripts/packaging/build-windows.ps1) with Windows PowerShell 5.1 or newer; Git Bash is not required. Source SDK builds require Node.js 24+, npm, Git, Bun, Rustup, Visual Studio C++ Build Tools, and Windows' built-in `tar.exe`. Supplying a matching SDK artifact removes the Bun/Rust/compiler requirement for SDK compilation.

NSIS packaging requires **Go 1.25+** on the build host, even with a prebuilt SDK. The [installer helper](../packages/desktop/scripts/windows-installer) uses only the standard library and is embedded in both setup and uninstall. End users do not need Go. Run its filesystem regression checks with `go -C packages/desktop/scripts/windows-installer test ./...`.

```powershell
npm run build:windows
# Equivalent explicit target:
npm run build:windows:x64
```

You can also run the native script directly from PowerShell, forwarding additional electron-builder arguments after the script path:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\packaging\build-windows.ps1
```

SDK native compilation still requires Windows x64. Installer construction can run on Windows x64 or on Mac using the complete Windows SDK artifact; Linux cross-builds remain unsupported. Selecting a Windows mini-electron distribution alone cannot make Mac SDK addons compatible.

### Native Windows packaging checklist

Use PowerShell from the repository root. Run the steps individually and stop on any nonzero native-command exit code; Windows PowerShell 5.1 does not automatically throw for failed Git, Node, or npm commands. Do not interpret an existing EXE in `release/` as proof that the current build succeeded.

#### 1. Check the toolchain before changing PATH

```powershell
Get-Command node,npm,bun,rustup,tar | Select-Object Name,Source
node -p "JSON.stringify({execPath:process.execPath,node:process.versions.node,bun:process.versions.bun ?? null})"
bun --version
rustup show
```

Prefer the Node.js version in `.tool-versions`; the SDK requires Node.js 24 or newer. `node` must resolve to a genuine Node.js installation, and the diagnostic's `bun` value must be `null`. Bun's temporary `bun-node-*` directories can contain both `bun.exe` and a Bun-backed `node.exe`. Prepending that directory can silently run npm's Node scripts under Bun. Keep the real Node.js directory ahead of it, or use a Bun installation that does not shadow `node`; rerun the diagnostics after every PATH change.

Check Visual Studio C++ Build Tools and the SDK's pinned Rust toolchain before a source build. A matching prebuilt SDK artifact is the alternative described in [Mac-to-Windows packaging](#mac-to-windows-packaging), not a reason to substitute Bun for Node.

#### 2. Synchronize source without discarding local changes

```powershell
git status --short
git -C omp-sdk status --short
git fetch origin
git merge --ff-only origin/main
git submodule update --init --recursive
```

Preserve or commit local work before resolving any overlap; do not reset or clean the checkout to make a pull succeed. The last command selects the SDK revision recorded by Desktop, which is the reproducible default. Only when intentionally updating to the upstream submodule branch, use `git submodule update --init --recursive --remote`, review compatibility, and commit the changed gitlink with the Desktop changes.

On a fresh checkout or after dependency/lockfile changes, run `npm ci` before proceeding. SDK source builds install their own dependencies with `bun install --frozen-lockfile` during SDK preparation; a separate manual SDK build is not required before the standard packaging command.

#### 3. Refresh and record the native runtime

```powershell
npx --no-install mini-electron --update-runtime
node -p "JSON.stringify(require('./node_modules/@iriscat/mini-electron/dist/version.json'),null,2)"
```

Record `runtimeVersion`, `platform`, `arch`, and the capability markers alongside the source commit and SDK revision. Packaging uses this installed runtime; ordinary npm installation is not an update request. See [native runtime selection](#native-runtime-selection) for immutable versions and local distributions. If GitHub downloads fail, resolve connectivity before rebuilding; an application rebuild cannot repair the runtime download.

#### 4. Build the complete installer payload

```powershell
$watch = [Diagnostics.Stopwatch]::StartNew()
npm run build:windows
if ($LASTEXITCODE -ne 0) { throw "Windows packaging failed: $LASTEXITCODE" }
$watch.Stop()
Write-Output ("Packaging: {0:N2}s" -f $watch.Elapsed.TotalSeconds)
```

The current pipeline runs these stages in order:

1. Clean/build frontend workspace dependencies, then export the Electron web UI through Expo.
2. Stage the verified four-target SSH manifest for this Desktop version and SDK commit.
3. Prepare the release `desktop/core` SDK and clean/build server dependencies, server and CLI.
4. Compile the desktop main process and stage Windows native dependencies.
5. Validate the mini-electron distribution and release SDK, assemble `win-unpacked`, run after-pack checks/pruning, and build NSIS, ZIP and blockmap artifacts.
6. Merge the Windows update metadata after the requested architecture finishes.

Use the high-level command for a complete build. Running `packages/desktop/scripts/run-electron-builder.mjs` alone does not refresh frontend, server, SDK or remote-backend inputs. A successful Expo `Exported: dist` message is only one completed stage, not installer completion.

#### 5. Qualify the actual packaged application

```powershell
node packages/desktop/e2e/packaged-app-smoke.js --app packages/desktop/release/unbundled/win-unpacked
if ($LASTEXITCODE -ne 0) { throw "Packaged application smoke failed: $LASTEXITCODE" }
```

Keep the interactive Windows desktop unlocked and avoid mouse/keyboard input during the native window scenarios. The smoke uses a disposable application copy and isolated profiles, exercises the embedded runtime, CLI/daemon, SDK/native tools, terminal, window gestures, Chinese Usage and real folder-plugin UI/service/RPC, and prints its evidence directory. To retain evidence under a chosen directory, set `PASEO_DESKTOP_SMOKE_ARTIFACT_DIR` outside `win-unpacked` before running it. A passing build without this smoke is not native acceptance; see [the Windows acceptance scope and limitations](development.md#packaged-windows-application).

#### 6. Check and hand off the new artifacts

```powershell
$version = node -p "require('./packages/desktop/package.json').version"
Get-Item "packages/desktop/release/unbundled/OMP-Desktop-Setup-$version-x64.exe",
  "packages/desktop/release/unbundled/OMP-Desktop-Setup-$version-x64.zip" |
  Select-Object Name,Length,LastWriteTime
Get-FileHash "packages/desktop/release/unbundled/OMP-Desktop-Setup-$version-x64.exe" -Algorithm SHA256
Get-Content packages/desktop/release/unbundled/win-unpacked/version.json
```

Standard stable builds produce the EXE, ZIP, EXE `.blockmap`, `latest.yml`, and `win-unpacked` under `packages/desktop/release/unbundled/`. Prereleases use their channel's update YAML. Verify the packaged runtime version, installer size/hash against the matching update metadata, and the smoke's passing report. If supplying a SHA-256 checksum file, regenerate it from this build; the packaging command does not maintain `SHA256SUMS.txt`. Keep update metadata with its exact installer, and record build time separately from acceptance time. Local packaging defaults to `--publish never`; committing source does not push it or publish installers.

### Timing and stalled-build diagnosis

One Windows x64 run on 2026-11-07 took **162.94 seconds** for complete packaging and **123.12 seconds** for the separate native smoke. SDK preparation within that build took 28.74 seconds; a separate same-environment complete-cache hit took 1.75 seconds. Remote-backend generation measured separately took 19.12 seconds. These are observations from one machine, not deadlines or additive stage measurements.

If output stops after Expo reports `Exported: dist`, first check which executable `node` resolves to and whether the export process has actually exited. A Bun-backed `node.exe` caused an observed post-export hang and an SDK dependency-resolution failure; putting genuine Node.js first restored a successful complete build. Do not assume silent time is compression work or wait for an hour-long whole-pipeline timeout before inspecting a stalled stage. Diagnose or stop only the build's owned processes, not every Node/Bun process on the workstation.

Preserve the last completed stage, command/exit code and elapsed time before retrying. Reuse generated inputs only when their source, dependencies, target and runtime remain valid; otherwise rerun the complete pipeline. Do not fabricate cache markers or skip SDK/runtime validation to advance a failed build.

The following are optimization opportunities, **not behavior already implemented by the commands above**:

- Build shared dependencies once in a single dependency order. The current full pipeline builds `protocol` four times and `client`, `relay` and `highlight` twice each, including repeated clean builds.
- Keep the toolchain/environment stable to retain SDK cache hits. Current cache inputs include PATH and broad build context; refine native, bundle and staging keys independently without removing content-integrity checks.
- Cache the six workspace archives and four remote-target lockfiles by their actual inputs instead of recreating them on every package. Preserve all supported remote targets.
- For a local EXE-only candidate, select NSIS without ZIP using the [unsigned local candidate command](#unsigned-local-candidate). Full release builds still need their complete target artifacts and update metadata.

### Mac-to-Windows packaging

1. Commit the build scripts and pinned SDK submodule revision to GitHub, then run **Actions → Package release → Run workflow** on that commit.
2. After **Build reusable SDK (win32-x64)** succeeds, download `OMP-SDK-win32-x64` from the run's **Artifacts** section. Extract its ZIP into `.tmp/windows-sdk` (the directory must contain `manifest.json`, `omp-sdk.tgz`, and `provenance.json` directly, not another wrapper directory).
3. In a local checkout with the same SDK commit, run:

```bash
git submodule update --init --recursive
npm ci
OMP_DESKTOP_SDK_ARTIFACT="$PWD/.tmp/windows-sdk" npm run build:windows
```

Mac cross-builds require Node.js 24+, Go 1.25+, npm, Git, `tar`, and access to npm and mini-electron's GitHub runtime assets. They do not require a local Windows compiler, Bun, or Rust. A supplied `MINI_ELECTRON_DIST_PATH` must already contain a genuine Windows x64 distribution; otherwise the script prepares one in a temporary directory without modifying an installed Mac runtime.

Import validates the SDK version, target/profile, Windows x64 identity, SDK checkout commit, archive checksum, and complete bundled dependency closure before replacing `sdk-dist`. It does not run SDK install scripts or load Windows addons on Mac. Desktop Windows Sharp, keyring, Koffi, and node-pty payloads are staged from exact locked npm packages; executable version/icon resource editing remains enabled. Workspace content search uses the SDK's native addon, without a separate ripgrep payload. Native Mac dependency payloads are retained for later Mac builds.

Cross-builds skip the native packaged-app smoke because Windows executables cannot run natively on Mac. Before distribution, copy the unpacked app to Windows x64 and run the [native packaged smoke](development.md#packaged-windows-application); creating an installer is not Windows runtime acceptance.

### Windows updates and uninstall

Run the new setup directly, including from inside the installation folder. Quit OMP Desktop (including the tray app) if prompted. Setup and uninstall check the full path of `OMP Desktop.exe` and never terminate processes. A sharing violation identifies the affected file separately. Silent operations fail rather than forcing a close.

Use the registered folder for an in-place update. **Do not uninstall a legacy version first**: its old uninstaller can delete the entire tree. Setup stages the payload in the NSIS temporary directory and replaces matching package paths without invoking that uninstaller. The first migration leaves unknown old files in place because legacy releases have no inventory. Back up personal edits to application files; ownership is by path, not by content.

Subsequent updates use `.omp-installed-files.json`, checked against the digest in the installation registry key, to retire obsolete package files. If the inventory was changed, setup stops. Uninstall uses its embedded list instead. Extra files and nonempty directories remain, and a failed replacement rolls back the files already moved. If a backup cannot be restored or removed, check the reported `.omp-rollback-*` location.

### Windows runtime version and local overrides

Windows packages use `@iriscat/mini-electron` installer 0.1.12. Screen-coordinate and DPI-position fixes require runtime **0.1.23 or newer** ([mini-electron #7](https://github.com/iris-cat-dev/mini-electron/issues/7)), but version alone is insufficient: the selected distribution must carry the native file-clipboard capability above. The macOS channel remains independent. Native SQLite, IPC frame identity, image clipboard/keyboard/OLE input, selection colors, and IME remain supported.

Windows distributions must also advertise `features.asyncContextPropagation: 1`. The repaired native build emits this capability only after running `test/node-async-context-smoke.js` against the staged executable: concurrent/nested ALS scopes, Promise/foreign-realm callbacks, timers, Workers, both Node ALS implementations, and ordered single Promise-hook notifications must pass. Do not add this field to an older binary or treat a newer runtime version as semantic proof.

The Windows packaged-app smoke additionally runs `scripts/packaging/runtime-async-context-probe.cjs` with the actual packaged EXE in `ELECTRON_RUN_AS_NODE=1` mode. SDK artifact smoke exercises synchronous and post-`await` printing, an object final expression, and explicit Eval errors in a real shared-host child. Cross-building an installer on Mac does not execute these Windows checks; qualify the exact executable on Windows before distribution.

The storage repair additionally requires `features.asyncStoragePersistence: 1`.
Until a qualifying native release is selected, rebuild mini-electron with
`python build.py --package-dist` and use `MINI_ELECTRON_DIST_PATH` below.
The staging step runs `node test/broker-storage-persistence-smoke.js --runtime <staged-exe>`
before publishing its local metadata. Its explicit storage flush and shutdown barrier
drain accepted mutations; a forced process kill is not a persistence guarantee.

To package an unpublished local runtime instead, build its checkout with `python build.py --package-dist` and select that distribution explicitly (PowerShell):

```powershell
$env:MINI_ELECTRON_DIST_PATH = "D:/Project/mini-electron/out/windows-x64/runtime-dist"
npm run build:windows
Remove-Item Env:MINI_ELECTRON_DIST_PATH
```

The file-list clipboard repair currently requires rebuilding the repaired mini-electron checkout on Windows x64, then selecting its distribution with the override above. Do not add the capability field by hand to an older runtime. Run the runtime's `test/windows-native-input-smoke.js` and `test/windows-clipboard-image-smoke.js` on an unlocked Windows desktop, then verify actual Composer single/multiple files, mixed PNG + text, Unicode names, busy state, and ordinary text paste. macOS native image smoke and shared-code compilation do not establish Windows file-clipboard or installer qualification.

The npm lockfile pins the installer, not the native runtime; ordinary postinstall reuses an already valid distribution instead of refreshing it.

### Unsigned local candidate

For a local unsigned NSIS candidate with signing credentials absent and publishing disabled:

```bash
npm exec -- cross-env CSC_IDENTITY_AUTO_DISCOVERY=false \
  npm run build:desktop -- --win nsis --x64 --publish never
```

Standard Windows builds include `OMP-Desktop-Setup-<version>-x64.exe`, its `.blockmap`, a `.zip`, and `latest.yml` (or the prerelease channel's metadata) in `packages/desktop/release/unbundled`. The explicit NSIS-only command above does not produce a ZIP.

Windows runtime builds disable Inspector/CDP. Qualify the real native window, bundled Desktop CLI, daemon, and SDK using the [Windows packaged application smoke](development.md#packaged-windows-application); do not enable Inspector or bypass IPC frame checks.

## Native runtime contracts

These are application runtime requirements, not evidence that a particular local build passed acceptance. See [verification](development.md#verification-policy) for commands, exercised scenarios, and limitations.

### macOS runtime

#### Bundle, transport, authority, and fonts

The macOS mini-electron distribution uses one runtime executable for the GUI, sandboxed renderer processes, and `ELECTRON_RUN_AS_NODE` daemon/CLI workers. It does not need the four Electron Helper application bundles. The remaining Squirrel, Mantle, and ReactiveObjC frameworks support updates and must remain.

The runtime bundle defaults to `LSUIElement=true`; only the GUI window host promotes itself to a normal Dock application. Background renderers and Node workers must not create additional Dock icons. The `app-builder-lib` patch applied by `npm install` allows distributions without a generic Helper bundle.

The macOS runtime must include a WebSocket-enabled libcurl build. A reachable daemon reported by the CLI is not sufficient: renderer TCP connections use native WebSocket, not the Node-side CLI transport. mini-electron statically links this network library and reuses its TLS implementation without adding another framework bundle.

IPC must also expose native-validated, stable `senderFrame`/`mainFrame` identity: desktop pet activity publication enforces main-window and main-frame authority. The macOS renderer permits only the extra `/System` directory metadata lookup needed by CoreText's system CJK font fallback, without bundling additional fonts.

#### Presentation and resize invariants

Native macOS presentation keeps the last complete shared frame during renderer writes. Hover and scroll animations must not clear the entire window when the new frame is temporarily unavailable; they remain enabled.

Hidden-titlebar macOS windows also require native edge/corner resize handling: the runtime reserves a five-point border ahead of caption and webpage input, preserving opposite-edge anchoring, size limits, and interior titlebar controls. Resize presentation must also retain the active child surface until replacement content activates. Latest size/scale updates coalesce, and completed software swaps are published before acknowledging the draw; newly allocated, unpainted pixels must never replace the visible page.

Retained frames must preserve pixel geometry rather than stretch to changed window proportions. Both publication and child-readiness transitions retry a pending latest viewport, so static session pages cannot remain at an old size; delayed metadata must not roll the canonical parent surface ID backward.

#### Native event loop, idle scheduling, and compatibility

Every renderer must service native AppKit application events even though it is a windowless `LSUIElement` process; live JavaScript or daemon requests do not establish WindowServer responsiveness. See [the responsiveness regression](development.md#locally-repaired-runtime-regressions).

The local macOS idle-scheduling runtime additionally replaces the fixed 10 ms AppKit/libuv poll with native events, backend I/O readiness and timer deadlines. It propagates physical visibility to Blink/Viz, including BrowserViews and guests, while preserving hidden first-frame preparation and `backgroundThrottling: false`. Select that rebuilt runtime with `MINI_ELECTRON_DIST_PATH`; rebuilding only the frontend does not add these native changes. The [idle regressions and frontend scheduling notes](development.md) distinguish hidden/inactive work from a visible animated homepage, which remains active GPU work.

Precise trackpad input must populate Blink's wheel ticks as well as pixel deltas. macOS runtime `0.1.21` leaves those ticks at zero, making xterm ignore gestures because it reads `wheelDeltaX/Y` before `deltaX/Y`. Package the locally repaired runtime until that native fix is released; [terminal qualification and local installation](development.md#terminal-trackpad-scrolling) describe the regression and selection steps. Rebuilding only the frontend cannot repair these native event fields.

QQ clipboard compatibility requires native runtime `0.1.12` or newer: QQ can advertise PNG bytes as TIFF, so the runtime must identify the actual encoding. The distribution override also selects a locally built fix.

Optional plugin overlay support and historical input qualification are documented with the [Desktop pet plugin](https://github.com/iris-cat-dev/omp-plugins/blob/main/desktop-pet/docs/qualification.md#runtime-support-boundary).

### Window lifecycle and recovery

Plain relaunch, native reopen, tray and pet requests reuse the existing main window and share one pending creation when none exists. Explicit New Window and project launches retain their additional-window behavior. Only the successful desktop single-instance lock owner performs daemon/update shutdown; a secondary launch must not stop the primary's daemon.

If a running main window loses its renderer, Desktop logs the exit reason and available exit code and opens a native recovery dialog, including for hidden or minimized windows. **Reload window** creates a new renderer at the same route, query, and fragment before closing the failed window; it does not restart the daemon or its Agent sessions. Unsent input may be lost. **Close window** closes the failed window through the normal application lifecycle. Initial startup failures retain their separate error dialog.

Window-close choices retain the application's existing modal sheet, including Cancel, Exit, background-to-tray, and the remembered choice. The main process holds pending requests until that renderer is ready. Choosing Exit hides the window before daemon and updater shutdown for immediate visual feedback.

Titlebars and empty workspace-tab strip areas use native draggable regions in both normal and maximized windows. Windows owns the entire press, restore-drag, return-to-top, and release-to-Snap gesture; Desktop does not capture the pointer or drive window positions through renderer IPC. Interactive controls and the top resize strip remain non-draggable. Keep the native path rather than reintroducing a manual `unmaximize()`/`setPosition()` loop or disabling window animations to hide its restore transition.

The macOS runtime must preserve native click gestures across event-pump turns: repeated `NSApplication.run`/`stop` calls cancel a normal mouse-down before its mouse-up. The native runtime must report `WebContents.isDestroyed()` from object lifetime, not renderer liveness, and deliver storage acknowledgements after pending mutations are registered. Synchronous reply notification must complete before its waiter's stack condition variable can be destroyed. See the [system-input window-close regression](development.md#native-window-close-interactions).

Startup paint handoff, the bounded Windows first-document fallback, and the rule that it cannot reopen a tray-hidden window are described in [startup and first-window work](development.md#startup-and-first-window-work).

### Windows runtime

The Windows runtime includes the upstream [`executeJavaScript` value/Promise/error fix](https://github.com/iris-cat-dev/mini-electron/issues/3) and [nonactivating companion focus fix](https://github.com/iris-cat-dev/mini-electron/issues/4).

Windows runtime 0.1.15 also has an observed [electron-log renderer-preload redeclaration issue](https://github.com/iris-cat-dev/mini-electron/issues/5). The native smoke retains this error; passing the application scenarios does not prove that renderer logging initialized successfully.

Windows runtimes must use system randomness for `mkdtemp`: repeated suffixes can block agent history loading before OMP starts, eventually reporting a 60-second message timeout.

Windows runtime [0.1.35](https://github.com/iris-cat-dev/mini-electron/releases/tag/v0.1.35) enables SQLite FTS5 in both embedded Node and application modes, and preserves the mandatory `node:sqlite` namespace through forwarding CommonJS hooks. Its final runtime ZIP passed both SQLite entry-mode smokes, including phrase/ranking queries, index updates/deletes, read-only reopen and Workers.

FTS5 does not add local embedding or small-model inference to the bundled `core` SDK. **Host Settings → Memory** explains both unavailable defaults and offers an explicit local keyword-only mode: `mnemopi.noEmbeddings: true` and `mnemopi.llmMode: none`. Saving that choice preserves the backend, existing data and automatic-retention preferences; it does not configure a remote service. New sessions expose memory tools and the memory prompt only after backend initialization actually succeeds. Keyword-only recall uses full-text matching, not semantic vectors or a memory LLM.

Windows daemon and CLI process-tree cleanup launch `taskkill.exe /T /F` directly with a hidden console, avoiding transient `cmd.exe` windows during provider refresh and process shutdown. Interactive terminal launches are unchanged. macOS and Linux retain signal-based tree cleanup.

## Packaged dependency and language policy

Desktop packaging keeps build/test-only dependencies out of the production dependency graph and excludes third-party TypeScript sources, declarations, and MCP SDK examples from the unpacked `resources/app` tree. Standard packages retain the bundled OMP executable, runtime workers, shell integration, and the target platform's native bindings.

The early OMP catalog hook is loaded through an encoded module URL, so installation directories containing spaces remain valid. Windows ConPTY files are loaded from the matching node-pty prebuild, not its duplicate `third_party` directory.
Run the root `npm run postinstall` after updating an existing dependency tree. The Windows `node-pty` patch gives each ConPTY session a fresh UUID pipe name: separate packaged workers can start with the same `Math.random()` sequence. To check for collisions, leave a terminal open in an installed copy while running the packaged smoke above.

Desktop uses Koffi for system-browser integration; its production dependency and after-pack loader/binary checks remain required. Koffi's `src/` contains runtime JavaScript, not build-only source. Existing `asar: false` keeps relative loaders on disk. The optional monitor's native dependencies and Windows input adapter are documented in [Agent Speed](https://github.com/iris-cat-dev/omp-plugins/blob/main/agent-speed/README.md#native-windows-dependencies).

Daemon command execution collects `execFile` callback stdout and stderr explicitly. The mini-electron runtime does not expose Node's custom `promisify(execFile)` result shape; using it can misreport a supported bundled OMP as older than the required version. The actual minimum remains **OMP 18.8.7**.

The Electron language allowlists retain all nine application languages and common regional variants. macOS also retains each selected language's grammatical-gender `.lproj` variants. Update both platform allowlists in [`packages/desktop/electron-builder.yml`](../packages/desktop/electron-builder.yml) when adding a language.

## Desktop updates and release metadata

Desktop updates use the public [`iris-cat-dev/omp` GitHub Releases](https://github.com/iris-cat-dev/omp/releases) feed. The app checks its configured Stable or Beta channel at startup, downloads a newer package in the background, verifies the SHA-512 value from electron-builder's update metadata, and installs it when the user chooses **Install & restart** or next quits the app.

Updates are upgrade-only, including when switching between Stable and Beta. Releases with the same or a lower semantic version are not downloaded or offered for installation.

A Git tag alone does not publish an update. Stable checks use GitHub's latest published production release. Every release must upload the updater metadata and payloads generated from the same build:

| Target                  | Required release assets                                                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| macOS                   | `OMP-Desktop-<version>-<arch>.dmg`, the matching `.zip`, and channel metadata (`latest-mac.yml` for Stable or `beta-mac.yml` for Beta) |
| Windows                 | The x64 `.exe` installer, its `.blockmap`, and channel metadata (`latest.yml` for Stable or `beta.yml` for Beta)                       |
| Linux AppImage releases | The AppImage, its blockmap, and matching `*-linux.yml` metadata                                                                        |

The Linux asset rule describes release metadata requirements, not an additional currently supported mini-electron packaging target.

Both `scripts/packaging/build-windows.ps1` and `scripts/packaging/build-windows.sh` write the updater metadata for the supported x64 target. A GitHub Release that only contains DMG or EXE files remains available for manual download but cannot be installed by the in-app updater. Publish the generated files only after every target for that release is complete; local Windows builds use `--publish never`.

## Bundled OMP SDK

`npm run build:omp-sdk:release` builds or content-validates and reuses the pinned submodule's release SDK in `packages/desktop/sdk-dist`; `npm run build:omp-sdk` also defaults to release. Standard application and remote-backend build entrypoints explicitly select release mode, even when the calling environment selects development. Packaging validates source, target, profile, canonical artifacts, and native runtime metadata before copying the runtime closure to `resources/omp-sdk` outside ASAR. Source-path metadata and staging tarballs are excluded from that local SDK directory.

Development builds use `npm run build:omp-sdk:dev` (also selected by `build:server`/`dev:desktop`), Cargo `local`, and an uncompressed runnable stage. Both modes share `sdk-dist`, but their cache keys and native directories are isolated; switching modes restages when necessary. Development manifests/packages and local-profile native sidecars cannot be packaged or exported as release SDK artifacts. Rebuild with `build:omp-sdk:release` before invoking packaging tools directly.

Desktop x64 builds explicitly compile the baseline ISA and ship `pi_natives.<platform>-x64-baseline.node`. A modern-only (AVX2) addon is not a portable Desktop payload: Windows Node embeds can conservatively select baseline when only Windows PowerShell 5.1 is available, even on an AVX2 machine. SDK artifact export/import rejects Desktop x64 archives without the named baseline addon, and the artifact smoke forces `PI_NATIVE_VARIANT=baseline` for both the SDK and its worker. Rebuild older modern-only SDK artifacts and their installers; do not rename a modern binary to baseline or force users onto the modern ISA.

On Windows, installed native addons use immutable cache paths identified by SDK version, variant filename, and the supplied binary's SHA-256. Rebuilding a profile with the same SDK version must not reuse an older version-only cached DLL. Upgrade acceptance must cover a populated cache with the old DLL still loaded, not only fresh profiles. Existing processes keep their resident native modules: after installing an updated backend or SDK, restart Desktop and its managed daemon when active work can be stopped safely. Reloading the QQ plugin alone cannot replace the daemon's native module; deleting the old cache is not required.

The application contains no standalone `omp`/`omp.exe` and never downloads one during a build. The bundled `omp-desktop` launcher remains: it runs Desktop's CLI and daemon with the application's embedded Node runtime, not the retired OMP executable.

Launching the packaged GUI automatically installs `omp-desktop` in `~/.local/bin` (`omp-desktop.cmd` on Windows). It refreshes the launcher when the application moves or updates and leaves an unchanged launcher intact. On macOS/Linux, supported shell startup files add `~/.local/bin` to PATH when needed; open a new terminal to pick up that change. There is no installation option in Settings.

The Node SDK runtime does not ship `@ts-morph/common` or transpile TypeScript/JSX. Executable extensions, custom tools/commands, and eval scripts must be JavaScript; plugin manifests must reference precompiled `.js`, `.mjs`, or `.cjs` entries. Desktop's internal extensions are compiled during the server build. Reading/editing TypeScript files and the standalone Bun CLI are unaffected.

The old `download:omp`, `build:windows:no-omp`, executable-preservation installer hook, and CLI-bound private distribution are removed. Standard installer and updater asset names remain unchanged.

### Remote runtime archives

The **Package SSH runtimes** workflow builds `omp-remote-runtime-<version>-<target>.tar.gz` for four native targets, using `desktop/core` SDK binaries built from the recorded `omp-sdk` submodule commit. The offline smoke runs the installed command, daemon, pairing RPC, SDK and native modules with IP egress blocked. The workflow publishes the four archives and `remote-runtime-manifest.json` to the matching `<version>` GitHub Release independently of Desktop installers. No separate SDK release or `sdk/node-release.json` change is needed for Desktop.

Desktop installer builds (`npm run build:mac`, `npm run build:windows`) do not require an embedded SSH manifest: at SSH deployment time, Desktop fetches `https://github.com/iris-cat-dev/omp/releases/download/<version>/remote-runtime-manifest.json`, validates schema v3, repository identity, exact version match, and `bundleHash`, caches the validated copy for offline fallback, and verifies every downloaded archive's exact size and SHA-256. To embed a manifest offline at build time instead, pass an absolute `OMP_REMOTE_BACKEND_MANIFEST` path or set `OMP_REMOTE_RUNTIME_RELEASE_TAG` to an exact matching release tag.

On a matching macOS or glibc Linux build host, create a single-target runtime and manifest:

```bash
runtime_dir="$(mktemp -d)"
node scripts/build-remote-runtime.mjs build \
  --out "$runtime_dir" --local-manifest "$runtime_dir/manifest.json"
```

On Apple Silicon, build the local app and launch it with that runtime. If the runtime was built on another host, copy the archive and manifest to one local directory and set `runtime_dir` to that directory first.

```bash
npm run build:mac:app
PASEO_REMOTE_BACKEND_DIR="$runtime_dir" \
PASEO_REMOTE_RUNTIME_ARCHIVE_DIR="$runtime_dir" \
  "packages/desktop/release/unbundled/mac-arm64/OMP Desktop.app/Contents/MacOS/OMP Desktop"
```

The local manifest covers only the built target. Desktop checks the archive's size and SHA-256 before upload. The build smoke uses macOS Seatbelt or a Linux network namespace; on a regular Linux user account, unprivileged user namespaces must be enabled. The runner also needs access to the pinned Node archive before entering network isolation.

## Bundled skills

The repository-root [`skills/`](../skills) directory is the source catalog for bundled orchestration skills. During the server build, [`packages/server/package.json`](../packages/server/package.json) removes the previous `dist/server/skills` directory and recursively copies `../../skills` into it. This makes the same catalog available to the development server and packaged application.

The core catalog is currently empty except for `.gitkeep`. Plugin-specific skills belong to their plugin packages, not this catalog. Package resources, skill distribution, and authoring workflows are maintained in the [plugin repository](https://github.com/iris-cat-dev/omp-plugins).

Keep the `skills/` directory even when no bundled skills are present: removing it causes the recursive copy step to fail. Add bundled skills as subdirectories containing their `SKILL.md` files.
