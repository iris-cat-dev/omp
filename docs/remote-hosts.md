# Remote hosts

The Desktop app can provision a remote daemon from **Settings → General → Add host → Connect via SSH**. It uses the system OpenSSH client, including `~/.ssh/config`, agent identities, `ProxyJump`, host-key verification, passwords, passphrases, and MFA prompts.

On Windows, provisioning explicitly disables OpenSSH `ControlMaster`, `ControlPath`, and `ControlPersist`, including settings inherited from `~/.ssh/config`. Commands and checksum-verified uploads use the original authenticated terminal instead, avoiding `getsockname failed: Not a socket` without prompting again for passwords, key passphrases, or MFA. The application does not modify your SSH configuration. macOS and Linux clients continue using connection multiplexing.

## Connection and security model

SSH is used only to inspect the host, upload the version-matched backend, start the daemon, and obtain its pairing offer. After pairing, SSH closes and the app connects through the configured end-to-end encrypted Relay. The remote daemon remains bound to `127.0.0.1:6770`; **do not expose that port to the Internet**.

SSH passwords, private-key passphrases, MFA responses, and pairing links are never persisted. The local management profile stores only the SSH target fields, identity-file path, remote runtime path, server ID, and deployed version. Model-source choices are stored separately in the Desktop host registry.

See [self-hosted Web and relay deployment](deployment.md) for relay configuration, browser-facing addresses, and pairing-link precautions.

## Low-bandwidth connections

Updated Desktop/Web clients and daemons automatically negotiate lossless gzip
compression for large JSON messages, including history and local-model bridge
traffic. Messages are compressed before end-to-end encryption and only when
the result is smaller. Terminal and file-download binary traffic keeps its
existing format; no relay or reverse-proxy setting is required.

Update both the client and the remote daemon, then reconnect to enable
compression. Older clients, older daemons and browsers without compression
support remain usable with uncompressed messages. See the
[wire protocol](../packages/protocol/README.md#compressed-json-messages).

On a constrained connection, models configured on the remote host avoid
forwarding full inference contexts to this Desktop. Compression reduces the
transfer size when local models are needed; it does not remove the requirement
to keep this Desktop connected.

## Use models configured on this Desktop

Each connected remote host can independently use models configured on **this computer** or on **the remote host**, whether connected through SSH provisioning, manual pairing, or direct TCP. Choose the source in **Host Settings → Model source** or **Host Settings → Model connections → Model source**. The choice persists across reconnections and Desktop restarts. When a remote host uses local models, its **Model connections** page links to the local host's settings for configuration and sign-in.

New SSH-managed hosts use local models by default. Existing SSH choices are migrated without overriding a choice already saved in the host registry; older SSH profiles with no choice keep the local default. Manually paired and TCP hosts with no saved choice continue using remote models and do not take over another Desktop's attached source.

The execution boundary is:

- **Local machine:** model configuration, API keys, OAuth refresh/account selection, and native model inference.
- **Remote host:** the Agent loop, conversation state, files, shell commands, terminals, and tools.
- **Existing encrypted connection:** the advertised credential-free model catalog, inference context, streamed native model events, and cancellation. No provider credentials or local model endpoint URLs are copied to the server.

The local daemon starts an inference-only native OMP model worker with built-in tools disabled. It loads enabled local provider extensions, including their model catalogs, authentication, and native streaming implementations; disabled plugins remain excluded. Both model-bridge listeners bind ephemeral loopback ports, require process-scoped bearer tokens, and expose only catalog/native inference operations; they are not public HTTP proxies. Native reasoning, tool calls, image input, and Unicode streaming do not pass through an OpenAI-format conversion. Keyless local providers (`auth: none`, such as locally configured compatible servers) remain keyless.

Plugin models discovered asynchronously become usable as soon as they appear in the shared model catalog.
Changes to visible model capabilities, such as the context window, refresh the shared model catalog even if the model ID is unchanged. Reordering the same catalog does not interrupt a turn.

Native `task` subagents reuse the same local model source and private bridge authorization. Starting a child keeps the parent session's local models usable; no remote provider API key is required for `desktop-local`.

Keep Desktop, its local daemon, and both host connections running while using local models. Losing the source cancels forwarding and fails inference explicitly; it does not fall back to a remotely configured model or retry a disconnected source indefinitely. Remote schedules and unattended work also require the local source to remain connected. Changing sources pauses existing OMP runtimes; their conversation history is retained for resuming with the selected source.

If the previous connection still owns the remote bridge during a reconnect, Desktop retries attachment until the ownership conflict clears or the binding changes. This requires a daemon that reports the ownership conflict explicitly. Other attachment errors are not retried automatically, and interrupted inference requests are not replayed.

To use the server's own models and credentials, turn off **Use models configured on this computer** in that host's settings. Another Desktop connection cannot take over an attached model source.

Both daemons need model-bridge support, and the local Desktop SDK must include the native model gateway. Update older daemons before enabling local models; SSH-managed hosts can use **Update via SSH**. SDK hosts execute the Agent loop and tools directly and require neither an OMP executable nor provider credentials in local-model mode.

If an older remote daemon reports `No API key for provider: desktop-local` after starting a task, update to a Desktop/backend build containing the local-model subagent fix, reconnect the model source, and resume the conversation. SSH-managed hosts install the matching backend through **Update via SSH**; do not add a `desktop-local` API key on the remote host.

Only enable sharing for hosts you trust: while attached, a host can submit inference to the advertised local models and consume their quota. Inference context is still sent to whichever provider you configured locally. The model gateway does not execute the remote host's tools on the local machine.

## Files and Changes in restored projects

Saved **Files** and **Changes** panels recover automatically after the host's workspace list finishes loading if their old workspace was removed. Recovery stays within the same host and project, preferring the focused checkout, then the project root checkout, then another available checkout. Valid bindings and panel state are retained; specific file views, path-focused diffs, commit diffs, and terminals keep their original workspace.

An empty Changes panel displaying **No uncommitted changes** means the selected checkout is clean. A missing-directory message means the panel could not resolve its workspace.

## 另存为本地文件

在 omp-desktop 的远程工作区中，右键单个文件，或打开文件预览，在文件操作中选择 **另存为本地文件**（Save as local file）。也可以从 Git 工作区变更中选择仍存在的文件。在本机保存对话框中选择位置和文件名；取消对话框不会发起本次传输。

确认后，客户端通过当前连接重新读取远程磁盘上的文件，保留原始字节，包括文本编码和换行符。保存的是完整文件，不是 Markdown 渲染结果、Git 差异或尚未保存的编辑内容。若要包含编辑内容，请先保存到远程主机。

仅有 Relay 连接也能另存，无需直连地址或额外开放端口。每个窗口一次可保存一个不超过 **50 MiB** 的文件。传输期间会显示保存提示；连续 60 秒没有传输进展或读取总时长达到 9 分钟时，本次读取会中止。

如果传输期间目标文件被创建、修改、替换或删除，客户端在提交时检测到冲突会停止保存，请重新选择保存位置。新文件需要目标文件系统支持硬链接；不支持时请选择其他位置。

远程文件名的首尾空格属于文件名。旧版服务端可能会去掉这些空格，客户端会拒绝有歧义的读取，并隐藏路径和文件名不一致的旧版目录项。如果提示升级，或找不到带尾随空格的文件，请更新远程服务端；通过 SSH 管理的主机可使用 **Update via SSH**。

## Supported hosts and prerequisites

SSH provisioning supports macOS x64/arm64 and glibc Linux x64/arm64, independently of the Desktop machine's platform. Remote Windows and musl Linux (such as Alpine) are unsupported. Desktop reads the exact release and archive checksums from its embedded manifest and downloads only the archive for the detected host.

The Desktop machine needs HTTPS access to GitHub on a runtime cache miss. If the remote host lacks a working managed Node.js 24.14.0, Desktop also downloads the pinned Node.js archive from `nodejs.org`. Desktop verifies size and SHA-256 before uploading, rechecks locally cached files, and never looks up `latest`. The SSH dialog shows download progress; **Cancel** removes an interrupted partial download.

The remote account needs:

- a POSIX shell, standard shell utilities, `tar`, `base64`, and `sha256sum` or `shasum`;
- write access to its home directory.

Installation needs no root access, package registry, remote HTTPS downloads, npm, or preinstalled OMP. The host must still be able to reach the configured Relay to connect to Desktop after installation. The application keeps managed files under `~/.omp-desktop/remote-runtime` and preserves daemon identity and data in `~/.omp-desktop`.

## Managed releases and updates

Desktop reuses a live managed daemon when its deployment fingerprint and Node version match. Otherwise, it uploads `runtime.tar.gz` and the installer script, adding a Node archive only for a first install or repair. SSH verifies the transfer; the installer extracts compiled dependencies and exercises the SDK's structured file search before stopping the old daemon.

The installer switches the `current` symlink atomically. Failed starts or pairing checks restore the previous release using its recorded Node version. A successful upgrade keeps the active and previous releases. Use **Host Settings → Update daemon → Update via SSH** to apply a later Desktop runtime release.

Removing a Host from the app forgets its local SSH management profile but **does not stop or delete the remote daemon**.
