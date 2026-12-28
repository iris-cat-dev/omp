# Tools, plugins, and image generation

Configure native OMP tool requests, manage runtime plugins, and enable image generation. These controls do not replace filesystem permissions or [approval rules](conversations.md#approval-changes-during-a-session).

## Contents

- [OMP built-in tools](#omp-built-in-tools)
- [Desktop host tools](#desktop-host-tools)
- [OMP working status](#omp-working-status)
- [Bash execution and build progress](#bash-execution-and-build-progress)
- [Browser and computer use](#browser-and-computer-use)
- [Screenshot annotation and text feedback](#screenshot-annotation-and-text-feedback)
- [Plugin management and native commands](#plugin-management-and-native-commands)
- [Distribution compatibility](#distribution-compatibility)
- [Image generation with references](#image-generation-with-references)

## OMP built-in tools

**Host Settings → Agents → OMP built-in tools** requests tools for new/resumed sessions. Expand the initially collapsed list to toggle tools, request all off, or reset. Choices persist per host. All-off passes `--no-tools`; partial selection passes `--tools <enabled names>`; reset removes the additional flag. Checkpoint and rewind share one switch. Running sessions are unchanged.

Known releases use their tool catalog; unfamiliar versions use the combined known list, not a version whitelist. Desktop checks native `--tools`/`--no-tools` support rather than rejecting unfamiliar releases. Builds sharing a version may expose different tools, so partial selection briefly starts an ephemeral session to request only tools in that build's active roster. No custom OMP build is needed for supported versions.

**This is not a strict denylist.** OMP may add tools excluded from `--tools`, even under `--no-tools`; child agents may use a different list. OMP's own settings may disable selected tools. These choices do not affect standalone OMP sessions, Desktop-injected tools/extensions, or replace permission/approval enforcement. Custom OMP commands cannot combine these settings with their own `--tools`/`--no-tools` flags.

## Desktop host tools

Desktop keeps capability entry points directly callable and exposes object-management tools on demand through OMP's `xd://` transport. With `tools.xdev` enabled and `tools.xdevDocs` set to `catalog`, the model sees a short catalog instead of every management tool's full schema.

The always-visible entry points, when their Desktop capability is enabled, are:

| Capability                | Entry points                                                  |
| ------------------------- | ------------------------------------------------------------- |
| Agents                    | `create_agent`, `list_agents`                                 |
| Workspaces                | `create_workspace`, `list_workspaces`                         |
| Terminals and scripts     | `create_terminal`, `list_terminals`, `list_workspace_scripts` |
| Providers and permissions | `list_providers`, `list_models`, `list_pending_permissions`   |
| Visual interaction        | `present_image`, `request_visual_feedback`                    |

With Desktop tool injection and **Visual interaction** (`optional`) enabled, Standard Antigravity sessions and Antigravity Team leads can use `present_image` to [show a local image in chat](messages-and-media.md#images-and-previews). Workers and Reviewers cannot publish images. The native OMP Team lead's SDK allowlist does not include `present_image`; it can embed the local image in Markdown instead, which requires the original file to remain available.

Other host tools remain enabled but discoverable, including sending prompts, inspecting status, updating, canceling, archiving, unloading, and deleting objects. Successful entry-point results preserve their IDs and existing guidance, then add references to available follow-up tools. Failed results do not add follow-up guidance. Automatically delivered agent results still do not require polling.

For example, after `create_terminal` returns an ID, read `xd://kill_terminal` for its parameters and write `{"terminalId":"<returned ID>"}` to that URI when the task calls for closing it. The existing Eval tool bridge also reaches enabled discoverable tools. These paths use the same host handlers, input validation, cancellation, and permission boundaries as direct calls; discovery does not grant extra access. Tools disabled by Desktop capability settings are neither registered nor recommended.

Turning off OMP's `tools.xdev` keeps enabled tools directly exposed. Inlining all device documentation also gives up the catalog-only savings. The policy applies when Desktop next registers host tools for a new or resumed SDK session; it does not replace tools in an already-running conversation by itself.

An isolated measurement on 2026-11-06, before scheduling moved to an optional plugin, used that revision's Desktop serializer, the installed SDK, `trae/gpt-6.1-sol@i18n-tt`, and `O200kBase`: the same 41 host tools changed from 55 total direct tools and 13,974 startup tokens to 29 direct tools and 11,714 tokens. The 26 discoverable host tools saved 2,260 tokens (16.2%), including catalog overhead. A real create → read documentation → pause → inspect flow through the RPC host bridge and temporary schedule storage succeeded; its result guidance cost 44 tokens and the pause documentation cost 40. These are local context estimates before user messages, history, or GPT with Taste turn hooks, not provider usage or a measurement of model tool-selection accuracy.

## OMP working status

During an OMP run, the conversation footer shows the latest tool intent next to the loading indicator, token speed, and elapsed time. The label can update while a tool call is being generated, before execution starts; it does not depend on a visible tool card. Missing or empty intent leaves the existing loading indicator unchanged.

Intent text uses the same looping shimmer as running tool-call labels, without changing its font size, single-line truncation, token speed, or elapsed-time layout. The shimmer pauses while the conversation pane is inactive and resumes when it becomes visible again.

New tool intent labels follow **App Settings → General → Language**, including the resolved system language. Desktop supplies an intent-only language instruction before ordinary messages and steering. OMP-generated `i` intent labels are display metadata; arguments passed to tools follow their own schemas. The instruction does not change assistant response language, commands, code, paths, or other tool arguments. Existing labels are retained as generated, not translated when the interface language changes.

The label belongs to the active run, survives reconnect, and clears when the run completes, fails, or stops. Late events from another or closed run cannot replace it. Saved tool history retains its original intent metadata without turning completed history into a live working status.

## Bash execution and build progress

Expand a Bash tool card to follow the current command, executed steps, and live stdout/stderr. The collapsed card keeps the current stage and compiler-reported progress visible.

CMake's `[N%]` output supplies a percentage; Ninja's `[N/M]` output supplies a completed/total counter and its corresponding progress bar. Commands without a reported total show their stage and logs without an estimated percentage. Progress belongs to the command producing it, so a previous command's `100%` does not carry into the next one.

Failed, cancelled, and timed-out calls retain their output and last reported progress. Reconnected history and child-agent tool cards use the same execution display.

## Browser and computer use

For an idle conversation, choose **Browser use** from the composer's attachment menu for visible browser tools, or **Computer use** for session-specific native desktop capture/input. These run `/browser visible` and `/computer on`, retaining the current draft. They are unavailable while a conversation runs.

Foreground computer control is task-scoped: finishing or interrupting a turn revokes its grant. **Stop** and `computer.close()` release the native worker without disabling Computer use for the conversation; a later desktop call waits for shutdown and starts a fresh worker, with new foreground authorization required. Screenshot frames, AX references, and worker variables must be reacquired after that restart. A physical Escape stop still blocks computer calls until your next message; closing and reopening the worker does not bypass it. The menu enables the capability, not the foreground-control grant.

The external-link browser preference is separate from assistant browser relay/CDP configuration; see [Messages and media](messages-and-media.md#external-browser-selection).

### Borrow Chrome tabs from Antigravity

On the conversation host, run `omp-desktop browser-relay install` and follow the instructions to load and enable the extension in the Chrome profile whose tabs you want to share. In **Host Settings → Agents → Enable OMP Desktop tools**, expand capabilities and turn on **Borrow Chrome tabs**. It is off by default and requires both `daemon.mcp.enabled` and `daemon.mcp.injectIntoAgents`. Open or reopen a Standard Antigravity conversation or Team lead to register the tools. Tool access is revoked immediately when the capability is disabled, including for sessions that already advertised the tools. The tools are not available through the general HTTP MCP endpoint.

- `browser_list_tabs` shows the attachable HTTP(S) tabs with only origin and pathname, title, and active state. It does not return tab IDs, URL credentials, queries, or fragments.
- `browser_read_tab` takes an exact canonical `origin` (no trailing slash), a segment-bounded `pathPrefix`, and an optional exact `title`. Exactly one existing tab must match. It returns a bounded excerpt of visible text. Narrow the selector when more than one tab matches.
- `browser_run_script` uses the same selector. Review the target and exact JavaScript in the local Desktop app, then choose **Run once** or **Cancel**. Every script needs this approval, even under Antigravity **Auto approval**. Scripts can change the selected page or act in its signed-in session. Desktop rechecks the target before execution, including navigation that changed only a query or fragment.

Desktop carries out the Relay calls without another model or Team Worker. Borrowing does not create, navigate, activate, group, or close a tab as a fallback. Desktop detaches from the borrowed tab when the call ends. It reuses a compatible Relay if one is listening on `127.0.0.1:9224`; otherwise it can start the bundled Relay and stop it after its last call. It leaves an existing Relay or unrelated listener alone.

## Screenshot annotation and text feedback

Choose **+ → Screenshot annotation** (**截图批注**) in the conversation composer to open the visual feedback editor. Import, paste, or drop a PNG, JPEG, or WebP image, take a screenshot, or submit text without an image. **Requested changes** (**修改要求**) is always shown. **Message body** (**消息正文**) appears only when an AI request supplies non-whitespace text; once shown, it remains editable for the session even if you clear it.

For the manually opened editor, **Submit feedback** adds one pending **Screenshot annotation** attachment card to the composer. It does not send or queue a message, insert JSON into the input, or change the existing message text and attachments. Open the card to review its requested changes, numbered notes, and annotated image; open the image for a zoomable preview, or remove the card like any other attachment. Only the composer's explicit send/queue action submits its body, requested changes, annotations, original image, and annotated preview.

AI can open the same editor with the Desktop host tool `request_visual_feedback`. In this tool-request flow, **Submit feedback** replies directly to the waiting tool request rather than creating a manual composer attachment:

OMP receives this tool through its native host-tool catalog; this feature does not start a separate MCP service. When enabled, the existing shared MCP endpoint exposes the same tool for MCP integrations. The **+** menu opens the editor directly and does not require MCP.

```json
{
  "title": "Review the homepage",
  "instructions": "Mark the areas to change and revise the heading.",
  "text": "Current heading",
  "imagePath": "screenshots/homepage.png"
}
```

All fields are optional; relative image paths resolve against the calling agent's workspace. The tool requires an agent-scoped session and the optional Desktop host-tool capability. Requests appear globally, even when another conversation is selected, and wait for an explicit submission or cancellation. Pending requests remain available after reconnect. Closing the window, aborting the tool, daemon shutdown, or the 30-minute timeout returns cancellation without draft text or images.

The editor fits images to the canvas when they open. Zoom in and scroll to inspect a detail, or select **Fit** to see the whole image again.

The editor supports points, rectangles, arrows, freehand strokes, editable numbered notes, annotation movement, rectangle resizing, and undo/redo. Replacing or removing an image clears incompatible annotations and history after confirmation. Failed submissions preserve edits in the open editor; in-progress editor drafts are not persisted across a renderer reload. Completed manual feedback cards are saved with the composer draft, including their body, requested changes, notes, and local references to both images.

The original and annotated preview are saved as separate binary image attachments. Imported or dropped files and pasted images up to 8 MiB keep their exact bytes. For larger clipboard images (up to 128 MiB), the editor compresses the image locally to JPEG without cropping or resizing. The compressed image becomes the original for annotation and submission. The editor rejects the paste if it cannot fit within 8 MiB. The 8 MiB input limit still applies to file imports and drops.

For a failed submission, search the desktop application log (`main.log`) or the web browser console for `[visual-feedback] Submit failed`. The entry identifies the failed step and includes image dimensions and byte counts, annotation count, and recognized error names, codes, or validation fields. It does not include feedback text, annotation notes, image contents, or local paths.

Annotations use the submitted original image's pixel coordinates, with a top-left origin, independent of display scaling or zoom. AI receives coordinate metadata and separate original/annotated image content, not base64 embedded in feedback text. The preview may be scaled to a 4096-pixel longest edge; coordinates always refer to the original. Each image is limited to 8 MiB, 32 × 1024 × 1024 pixels, and 32768 pixels per side.

On macOS Desktop, **Take screenshot** uses the system's interactive region selector and temporarily hides the requesting window. Screen-recording permission is required. On Windows Desktop, it temporarily hides the requesting window and opens a frozen, full-desktop region selector. Drag in either direction to select an area, then press **Enter** or **Capture selection**; drag again to replace the selection. **Entire desktop** captures all displays, including their full physical resolution under Windows display scaling. **Esc**, right-click, or **Cancel** returns to the editor without replacing its current image or annotations. The selector shows the selected area's pixel dimensions, and its controls and shading are excluded from the captured image. Web uses the browser's screen/window/tab picker and stops sharing after capturing one frame. Unsupported or denied capture reports an error; importing or pasting a screenshot remains independent. Capture and editing are local; submitted feedback and images are sent to the selected agent and its configured AI service.

If the Windows selector fails to open, press **Win+Shift+S** and paste the screenshot into the editor. The built-in Windows helper uses the capture's own temporary directory for PowerShell compiler files and reports startup errors in UTF-8.

This is an original implementation inspired by [EditHere's feedback workflow](https://github.com/Inginnng/EditHere), not an installation or copy of its noncommercial source.

## Plugin management and native commands

**Settings → Plugins** shows Desktop-local, daemon-owned and native OMP installations in one searchable list. Each row has its name, version, type/location, state, switch and **Configure** action. Desktop installation IDs distinguish independent instances. Source paths, installation identity and advanced actions are in the details; Desktop details also include permissions and logs. Packages ship the generic host, with no specific preinstalled plugins.

Select a host for daemon and native operations. Desktop-owned controls stay local: changing hosts or losing a remote connection does not move their configuration or resources to that daemon. Two installation IDs using the same source directory remain independent. Disabling/removing an installation keeps its data unless you explicitly choose **Clear data**; disabled installations can still be configured. **Plugin settings** contains the host execution switch, project context, marketplace sources and diagnostics. Pausing host execution preserves each daemon plugin's enabled selection and leaves Desktop-local and native OMP plugins unchanged.

On Desktop, choose a provider under **Settings → Appearance → Background provider**, or choose **Use as background** in the plugin's **Configure** panel. Once the choice is saved, you can change it or restore the theme color without waiting for other plugins to start. If the selected provider becomes unavailable, Desktop shows the theme color and keeps your choice until you replace or clear it.

Choose **Add plugin** to install. Available marketplace entries have a direct **Install** action. Without a catalog, the dialog shows **From folder** and **OMP package or URL**; the latter accepts npm packages, Git URLs and `plugin@marketplace` sources.

For a folder, choose **From folder → Choose folder**. The page identifies Desktop and OMP formats before installation; Desktop metadata determines local or daemon ownership. Local folders use the device picker where available, while remote folders are browsed on the selected host. A remote folder cannot install a Desktop-owned plugin onto this device. **Enter path** is an optional alternative, and **Custom installation ID** creates an independent Desktop instance.

Metadata inspection does not execute code. Both formats require trust confirmation before installation. Desktop installations start disabled; enable their switch when ready. Daemon execution also requires **Allow host plugins to run**. For a disabled daemon CLI installation, use `omp-desktop plugin install <folder> --trust --disabled`, then `omp-desktop plugin allow` and `omp-desktop plugin enable <id>`.

Host execution approval follows the same daemon installation, source folder, and fixed package ID (for example, `qqbot`), across version updates. Reload the plugin after updating its files. A different folder, a different package ID, or a new capability requires approval under **Configure → Permissions**. Revoked trust stays revoked across updates.
If an older installation uses a custom installation ID and has already been upgraded before the host records its package ID, confirm trust once to link it to the current package.

Device approval for a daemon plugin's client code survives reinstalling, upgrading or rebuilding from the same folder with the same host, installation ID and package ID. A different identity or source, or capabilities not previously approved for that source, still needs approval under **Configure → Permissions**. **Revoke trust** clears the installation's device approvals.

Historical Desktop `builtin` and daemon `bundled: true` records remain saved but are not listed, loaded or started by the new host. Reinstall from a folder with the same ID to use new code while retaining installation data. The renderer also hides these records from old hosts; it does not stop an already-running old daemon.

After installing a daemon-side fix, restart the built-in daemon from the new App when no tasks are running. Closing the App alone can leave the detached daemon running old code; the plugin's **Restart/reload** action does not reload the daemon implementation.

A trusted daemon-plugin API connection follows its worker channel's lifetime rather than a network heartbeat lease. Closing that channel releases its daemon session immediately. When a plugin worker exits, pending plugin RPCs fail and its running status clears without waiting for stdout/stderr to close.

Individual plugin setup, settings, business rules, and troubleshooting belong to the [plugin repository](https://github.com/iris-cat-dev/omp-plugins): [QQ connection](https://github.com/iris-cat-dev/omp-plugins/blob/main/qqbot/README.md), [Schedules](https://github.com/iris-cat-dev/omp-plugins/blob/main/schedules/README.md), [Desktop pet](https://github.com/iris-cat-dev/omp-plugins/blob/main/desktop-pet/README.md), [Wallpaper](https://github.com/iris-cat-dev/omp-plugins/blob/main/wallpaper/README.md), and [Agent Speed](https://github.com/iris-cat-dev/omp-plugins/blob/main/agent-speed/README.md).

In **Add plugin**, native marketplace entries show **Install**, **Installed** (current), or **Upgrade** (newer catalog version). Choose a project in **Plugin settings** to expose user/project installation scope. Upgrade installs the current catalog version, not a repeated install.

Native installed identity is exactly `plugin-name@marketplace-name`; a same-name plugin from another marketplace does not count. Upgrades preserve that exact entry's user/project scope and enabled state.

Management operations use the selected project's cwd, native `.env` discovery, and configured provider profile/environment. Explicit leading `launch` in a provider command is omitted for management only. Omitting enable/disable scope preserves native unique-scope inference; explicit user/project scope remains exact.

Native configuration uses the selected installation's schema without executing its factory. **Configure** edits non-secret values and optional features, including while disabled. Default features (`null`) and an explicit empty selection (`[]`) remain distinct; project overrides retain precedence. Changes apply to new or resumed sessions, without restarting running conversations. Secret values are never displayed or accepted here; the page shows configured markers and directs sensitive input to the selected OMP CLI.

The matching native CLI operation is:

```sh
omp plugin manage plugin-name@marketplace-name --scope project --json
omp plugin manage plugin-name@marketplace-name --scope project \
  --set '{"enabledFeatures":[],"settings":{"count":4}}'
```

Setting names and values must match that plugin's schema. `deleteSettings` removes specified non-secret overrides; omitted keys remain unchanged. Linked installations expose their actual source and cannot be upgraded from a catalog.

Busy actions, including **Remove** while confirmation is open, preserve button dimensions and adjacent spacing; progress overlays the existing icon/text footprint. A recovered catalog retry clears its old error without dismissing feedback from an operation's own refresh.

SDK sessions check plugins for their own project when starting or resuming. A broken plugin is disabled in its runtime scope before the session starts; unused projects are not scanned during Desktop startup. Fix the plugin and re-enable it here to check it again on the next session startup.

### Native extension replies and commands

Visible replies retain persisted native entry IDs, original text, and metadata in live/history views, even without model `agent_start`. They never complete a turn: RPC acknowledgements and model lifecycle events own completion. Literal punctuation, JSON quotes, and original text are not rewritten by smart typography; ordinary assistant Markdown keeps normal typography/math. Older history keeps each custom reply separate from adjacent model/custom replies.

Registered native commands are admitted before workflow/stale-plan reset envelopes, including after session restoration. They remain commands rather than model prompts; the next ordinary prompt still receives its workflow reset. Stopping while command discovery is pending cancels that turn: delayed discovery cannot dispatch it or claim a replacement request's identity.

## Distribution compatibility

Desktop builds now use the Node SDK. The former private Windows three-plugin build depended on a patched standalone OMP executable and is no longer supported: its staging command, packaging flag, executable resources, and native qualification path have been removed. Existing private installations need their own compatible distribution; SDK Desktop does not claim to migrate those private runtimes or accounts.

Use the standard SDK plugin-management page for Node-compatible plugins. Marketplace identity, scope, enable/disable state, and native commands retain their normal semantics. Bun-only or executable-bound plugins cannot be made compatible by changing the SDK path.

Desktop reuses or terminates managed daemons only when their reported distribution identity matches. An incompatible legacy/private daemon is preserved until explicitly stopped. The bundled Desktop CLI also checks live identity before using an implicit local target; explicit `--host` and `PASEO_HOST` remain unchanged.

## Image generation with references

Desktop uses native OMP `generate_image`, with no separate service or `image_gen` alias. Enable **Host Settings → Image generation**, independently of Desktop host-tool injection.

Choose an OpenAI-compatible API with an image model, Base URL, and key, or select a ChatGPT or Cursor account already signed into OMP on this host. The selected image account does not change the chat provider or account. ChatGPT and Cursor choose their hosted image model; sources never automatically fall back to each other.

Subscription image requests honor the image provider's proxy rule (`openai-codex` or `cursor`), even when the image and chat accounts differ.

Calls describe subject, scene, style, and requested changes. `input` accepts ordered local reference paths, absolute or relative to the agent workspace. Identify differing roles by list position, such as subject/composition/style. Cursor uses one isolated Cursor Agent turn, limited to its native `GenerateImage` tool. It can use references and request an aspect ratio, but it cannot select the rendering model or a pixel-size tier; usage is subject to the selected Cursor account's plan. With OMP device tools enabled, the same OMP tool is exposed through `xd://generate_image`. Canvas and other plugins that use host image generation share these settings.

Settings apply on the next agent input, including existing/resumed conversations. Missing/removed image credentials disable image access without blocking chat. See [Messages and media](messages-and-media.md#images-and-previews) for previews and saving, and the [Desktop pet plugin](https://github.com/iris-cat-dev/omp-plugins/blob/main/desktop-pet/README.md#create-and-import-pets) for image-based pet creation.
