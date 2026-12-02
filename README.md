# OMP Desktop

A [mini-electron](https://github.com/iris-cat-dev/mini-electron) and Web client for [Oh My Pi](https://github.com/can1357/oh-my-pi). It runs a private daemon on your machine and talks to `omp --mode rpc-ui` through OMP's native JSONL RPC protocol. Web clients can control a remote daemon through an end-to-end encrypted relay.

Current source version: **0.7.6**. Packaged applications are available from [GitHub Releases](https://github.com/iris-cat-dev/omp-desktop/releases).

## Features

- OMP conversations with model/provider settings, approval modes, workflows, and managed subagents.
- [Antigravity conversations](docs/features/conversations.md#antigravity-conversations) with Google's official CLI, using the same workspace and chat UI.
- Project workspaces with split conversations, files, Git changes, terminals, and background processes.
- Provider usage and quotas, native OMP tools, and optional plugins for scheduled tasks and heartbeats.
- Desktop appearance controls and image/media previews; folder-installed plugins can extend settings, menus, backgrounds, and overlays.
- SSH-managed remote hosts that can use locally configured models without copying credentials, plus Web access through a hosted or self-hosted relay.

See the [documentation index](docs/README.md) for feature guides and operational details.

## Requirements

- Node.js 24+ (CI uses 24.14.0), npm, Bun, Rustup, and a native compiler toolchain for source builds.
- The pinned `omp-sdk/` submodule, initialized recursively. Development and packages use its Node SDK, not a system OMP executable.
- The pinned `plugins/` submodule from [omp-plugins](https://github.com/iris-cat-dev/omp-plugins), containing optional plugin packages and source examples.
- A configured OMP model provider for OMP conversations, or the official Antigravity CLI installed and signed in on the conversation host for Antigravity.

Standard **Apple Silicon macOS** and **Windows x64** packages include the SDK and embedded Node. No external Node, Bun, or OMP installation is required at runtime. See [packaging](docs/packaging.md#bundled-omp-sdk).

Packages include the generic plugin SDK, compiler and worker, but no specific plugins or pet assets. Install plugins through **Settings → Plugins → Discover**, inspect a folder and confirm trust, then enable the installation. Historical preinstalled records are preserved as inactive data: they are neither shown nor executed. Reinstalling from a folder with the same ID preserves installation data.

## Quick start

```bash
git submodule update --init --recursive
npm install
npm run dev:desktop
```

Development uses daemon address `127.0.0.1:6770` and isolated state under `.dev/omp-desktop-home`. Packaged Desktop uses `~/.omp-desktop`; OMP keeps its own configuration, credentials, and sessions under `~/.omp`.

See [development and verification](docs/development.md) for the workspace package map, dependency notes, and targeted checks.

## Build

```bash
npm run build:package          # Select macOS or Windows on the current host
npm run build:mac              # macOS arm64: DMG + ZIP; requires macOS
npm run build:windows          # Windows x64: NSIS installer + ZIP
npm run build:package -- --help
```

Installer builds default to `--publish never` and write to `packages/desktop/release/unbundled/`. Platform scripts live in [`scripts/packaging/`](scripts/packaging). SDK compilation remains target-native. **Package release** builds the Windows SDK on Windows, then packages Windows installers on Mac; local Mac builds use its extracted `OMP-SDK-win32-x64` artifact via `OMP_DESKTOP_SDK_ARTIFACT`. See [packaging](docs/packaging.md#mac-to-windows-packaging) for the download/build commands, runtime selection, signing, and updater metadata. A successful build does not replace native application verification.

## Documentation

| Guide                                            | Contents                                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| [All guides](docs/README.md) | Conversations, models, usage, workspaces, files, Git, appearance, tools, plugins, and media |
| [Development](docs/development.md)               | Local setup, workspace packages, runtime notes, and verification                                  |
| [Packaging](docs/packaging.md)                   | Build entry points, mini-electron, signing, installers, updates, and bundled OMP                  |
| [SSH remote hosts](docs/remote-hosts.md)         | Provisioning, pairing, managed updates, and credential handling                                   |
| [Web and relay deployment](docs/deployment.md)   | Web exports, Cloudflare Pages, self-hosting, and relay configuration                              |

## License

[AGPL-3.0-or-later](LICENSE). This project is derived from Paseo and retains its original Git history and license notices.
