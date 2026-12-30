# Workspaces, files, and Git

Manage project layouts and conversation ownership, work with files and terminals, and review Git changes. See [Conversations](conversations.md) for execution and [Messages and media](messages-and-media.md) for file links and image rendering.

## Contents

- [Project focus and panel ownership](#project-focus-and-panel-ownership)
- [Conversation names and navigation](#conversation-names-and-navigation)
- [Empty workspaces and drafts](#empty-workspaces-and-drafts)
- [Terminals and split panes](#terminals-and-split-panes)
- [File selection and moves](#file-selection-and-moves)
- [Attachments and local previews](#attachments-and-local-previews)
- [File discovery and editing](#file-discovery-and-editing)
- [Git changes](#git-changes)

## Project focus and panel ownership

Click a project in the workspace sidebar to expand or collapse its conversation list. The folder icon shows the current state. On macOS, **Cmd-click** focuses the project without changing its expansion state. The sidebar remains global, while center tabs, right panel, bottom terminal panel, selections, and split sizes are saved per project and host.

To show or hide projects, open the sidebar's **Display preferences → Project** menu. The options scroll when they don't fit in the window.

In the project-grouped sidebar, drag a project header or a conversation row up or down with the mouse to reorder it within its list. Moving more than 12 pixels sideways before sorting starts cancels the gesture, even if you then move up or down. Releasing the mouse back on the same row won't toggle the project or open the conversation. In a long list, hold the dragged row near the top or bottom edge to scroll.

In iPad browsers, an expanded folder's header stays at the top of the project list while you scroll through its conversations. Tap the header to collapse the folder without scrolling back.

Switching projects restores panels without closing conversations, terminating terminals, or archiving workspaces. Unsent drafts and unsaved editors survive. Files and terminals retain their owning checkout even when two worktrees have identical relative paths. Empty projects can be focused without creating workspaces; **New conversation** creates the first draft.

### Importing folders with unavailable Git data

**Add project** still imports an existing folder when Git inspection fails, including a corrupt index or a missing `HEAD` object. The folder is registered as a non-Git project; local workspaces can still be created and files remain accessible. The daemon logs the inspection failure without deleting, repairing, or rewriting `.git` or project files.

Adding the same folder again reuses its project. After Git data is repaired, adding it again refreshes the same project to Git mode. Missing paths and files selected instead of folders remain errors; Git operations and archived-workspace restoration retain their existing error handling.

### Submodules and Git administrative paths

Submodule projects use their source checkout as the repository root, including submodules initialized inside a parent linked worktree. When Git reports an administrative directory outside the usual `.git` location, root discovery checks that directory's own local `core.worktree` and verifies that the candidate checkout's own `.git` points back to it. Included configuration and a `.git` found only in an ancestor cannot establish that relationship.

On daemon startup, verified administrative-directory values in project `rootPath` and workspace `mainRepoRoot` are corrected to the source checkout. IDs, relationships, titles, timestamps, and archive state remain unchanged. This repair neither merges records nor changes Git files, branches, or worktrees; unverified paths remain untouched.

### Existing layout migration

Old mixed layouts are automatically assigned using the same ownership/checkout context as new tabs. Conversations and terminals follow their actual workspace. Files follow their recorded opener or focused checkout, defaulting to the original route workspace if no opener was saved. No manual workspace-selection page is needed.

Migration waits for necessary workspace/conversation/terminal metadata and retries after hydration, directory updates, or reconnection. Pending records remain saved without blocking the workspace. Only references proven deleted by a complete catalog are removed; migration never creates, unarchives, restarts, or stops backend resources.

When old layouts merge into one project, tab state remains, the first split tree is kept, and incoming tabs join matching panes. Entity tabs use current identity/deduplication rules. Migrated layouts persist across client restart.

## Conversation names and navigation

The sidebar and its conversation shortcuts list independent conversations. A worktree containing only active managed children stays accessible through the parent's subagent track, not as another top-level conversation. Explicitly opening a child keeps its own execution workspace even when its tab is hosted beside the parent. Detaching makes it independent and visible; empty workspaces, unknown agent inventories, and mixed workspaces with an active independent root remain visible.

Ordinary workspaces follow their independent OMP session's native name. The first prompt can appear as a provisional name; native naming then replaces it without a separate Desktop naming-model request. Restoring a session synchronizes its saved name without starting a turn. Managed child names never rename the parent's workspace. Git branch naming remains independent and never changes workspace titles.

Double-click a sidebar conversation row to rename inline; **Enter** confirms and **Esc** cancels/restores the original. The row's Rename action uses the same editor, and tab context menus also rename. Renaming a primary conversation changes its workspace name; additional conversations retain their own titles.

On a touchscreen, tap a desktop tab to switch to it. Press and hold for its context menu without switching tabs.

Manual workspace names are persistent overrides, including a cleared title, and native naming cannot overwrite them after restart. Nonempty older titles without a recorded source are preserved.

Accepted names update tabs immediately, without waiting for directory events, and remain visible across tab changes even for unloaded conversations or unavailable provider history. Each tab's title and rename target come from its conversation's own workspace, including mixed-workspace tabs within one project. Focus changes may change tools' active workspace, never a conversation's primary-workspace identity or saved name. Tab-width measurements do not own names or selection. Saved metadata is published for unloaded conversations, and session initialization preserves concurrent renames.

For unloaded conversations, a combined title and label update is saved together without waking the provider. If a Team ownership or parent label is rejected, neither change is saved.

Opening a sidebar conversation preserves existing tabs in that project. Its draft keeps its own execution workspace. Opening a conversation from another project switches to that project's layout instead of adding to the current tabs.

A workspace without a conversation opens its own overview rather than showing a sibling conversation. The overview shows name, branch, changes, **New conversation**, and **View changes**. On desktop splits, changes open **Changes** in the side panel once per overview tab. A draft already containing text/attachments is focused instead; untouched drafts become the overview, so repeated clicks do not stack tabs. Titled empty workspaces (including those from `create_workspace`) retain titled sidebar rows; only untitled drafts are **New workspace**.

The sidebar hides a conversation while its archive request is pending. Its tabs stay open until the server confirms the archive. On failure the conversation returns to the sidebar; a batch closes tabs only for successful items.

Confirmation closes and unpins that conversation across workspaces on the same server, including on other subscribed clients. Other conversations keep their names and focus. Closing the last conversation leaves the new-tab page instead of creating a draft. You can still reopen an archived conversation from history.

In **History**, choose **Select** and **Unarchive** to restore archived conversations and their workspaces. If several workspaces share a removed Git worktree, the host rebuilds it once and checks each workspace's own directory. A missing subdirectory leaves that workspace archived.

Older hosts without a dedicated unarchive operation use a session reload. Desktop checks the current conversation before reloading and skips conversations that have already reopened. If the provider cannot reload, Desktop checks whether the host still saved the unarchive. A restored conversation may need its provider installed before you can send another message.

Workspace-open intents are page-scoped so consumed parent-route intents cannot reopen archived conversations elsewhere. Notification navigation likewise reveals/adds in the owning project while preserving tabs, order, and splits, never changing ownership.

## Empty workspaces and drafts

Repeated ordinary **New conversation** clicks for the same host and project share one pending workspace creation. Once it finishes, a later click creates an independent workspace. Forks and custom setups stay independent, and a failed creation can be retried.

In the project list, an open draft for an untitled ordinary Git checkout or non-Git directory keeps the localized **New workspace** label while conversation metadata loads, initial creation runs, or the project has configured scripts. Saved titles, known conversation history, and worktree ownership keep their workspace rows; draft naming does not use the unused-workspace classification.

Untitled ordinary Git checkouts and non-Git directories with a hydrated empty conversation inventory show **Conversation not started**, keeping any branch visible. Their menu offers **Remove unused workspace**. Existing empty records are not automatically archived merely because their names match a branch such as `main`.

A worktree with no conversation keeps its title and shows **Conversation not started** below it. Its row menu offers **Hide from sidebar**. This archives only the workspace record: the Git worktree, branch, and files stay on disk. The host rechecks for conversations and active workspace resources before hiding it. Closing an unsent draft never hides a worktree automatically.

Close an unsent draft with its tab **Close** button or sidebar **Delete new workspace** action. Both discard only the selected draft's input, attachments, and queued submission. Other drafts remain, including untouched siblings sharing the same workspace; outstanding agent creation also prevents cleanup.

Closing the last empty conversation tab returns to the project page. Supported hosts conditionally archive the unused workspace record without deleting project files or the project. Sidebar deletion completes in one action when cleanup succeeds, without a replacement draft restoring the workspace during navigation. Cleanup preserves history (including archived agents), live/pending resources, custom titles, pins, labels, and worktree ownership. Older hosts need updates; failed cleanup leaves the entry available for **Remove unused workspace** to retry.

**Files**, **Changes**, and **Pull request** companions do not keep an empty conversation alive and close only after daemon archive confirmation. If another draft, input, attachment, submission, or creation claims that workspace during the request, its tabs and ownership survive early directory events and the workspace is restored instead. A failed restore preserves those tabs for the existing workspace-recovery action to retry.

If the archived workspace owns the current route, navigation follows a surviving focused conversation. Unused draft tabs with confirmed missing workspace records are pruned when layouts load. The daemon rechecks emptiness before archiving and scopes in-flight content changes and agent registration to the owning workspace. Operations whose ownership is still unknown conservatively prevent cleanup until they finish.

## Terminals and split panes

Side-by-side conversations respond to their pane width, not whole-window width. If an expanded task rail leaves insufficient room for a complete compact conversation/composer, both rail and toggle hide until space returns, restoring expansion. Resizing/maximizing keeps text and controls within the pane.

**Terminal** in the new-tab menu opens the host's default shell in the current workspace. Command profiles and their settings have been removed; run CLI programs inside a normal terminal.

The header bottom-panel button and **Cmd+Shift+\\** on macOS toggle terminals. Hiding retains tabs, selected terminal, split sizes, and live shell processes, including across client reload. Showing restores them; a terminal is created only if no bottom terminal panel exists. Use terminal-tab **Close** to terminate a session.

The **+** beside the bottom terminal tabs creates and selects another terminal in the same pane. With the built-in zsh integration, starting a command changes the tab title to the executable name (for example, `sleep` or `node`); returning to the prompt restores the current directory. Application-provided terminal titles still take precedence while running, and manually renamed terminals keep their titles. Other shells retain their own terminal-title escape-sequence behavior.

Desktop scroll surfaces use compact terminal-style scrollbars. The project sidebar uses the same flat, draggable thumb as the Files tree in both grouping modes. The thumb appears only when the list needs scrolling and sits clear of the sidebar resize target without taking space from the list.

Sidebar and vertical splitters have two-pixel accent hover highlights without reducing invisible drag targets. Hit areas sit above adjacent panes, including horizontal terminal splits, and opt out of native window dragging so overhanging edges resize rather than move the window. Divider movement follows pointer distance even beside hidden panes; hidden panes retain stored sizes for restoration.

Adding or removing split panes invalidates saved resize weights with a different pane count. The current layout's sizes apply instead, keeping the Files divider draggable in both directions after opening a second side-by-side conversation. Compatible saved weights, including those of temporarily hidden panes, remain in use.

## File selection and moves

- **Ctrl/Cmd-click** toggles individual file/folder selection. **Shift-click** selects a contiguous range from the anchor; **Ctrl/Cmd+Shift-click** adds that range. These select without opening files or expanding folders.
- Right-click or touch and hold a row for its context menu. macOS **Control-click** also opens the menu, never toggles selection. Holding a file does not open it; a menu on selected entries preserves the group and anchor, while a menu on an unselected entry selects only that row.
- **Select files**, selection checkboxes, and row **More actions** work on desktop and touch without modifiers or secondary clicks. In checkbox mode, folder labels still expand/collapse and file labels toggle selection instead of opening.
- Multi-selection menus show count, **Copy path**, **Copy relative path** (one path per line), and **Delete**. Single-item rename/duplicate/download/reveal are hidden for groups; **Move selected** remains in the selection toolbar. Single-item menus retain normal actions.

Desktop Files-tree pointer dragging moves a file/folder into another folder in the same workspace; selected items move together. Blank tree space targets the root. Folder/nested-row indentation and action controls are not root-drop space: drop on the folder label to enter it; gutters/control drops do nothing. A translucent icon/name preview with multi-selection count follows the pointer within the window without blocking targets, disappearing on completion/cancellation.

Tree moves use pointer dragging, not native HTML drag-and-drop. **Escape** cancels before release. Folders cannot move into themselves/descendants, and cross-workspace moves are unsupported.

On touch, **Select files → Move selected items → Move here** provides explicit destinations, including workspace root. See [Appearance and input](appearance.md#touch-and-hybrid-input) for other non-hover controls.

## Attachments and local previews

These actions add content without sending the draft:

- Desktop/Web: drag a Files-tree entry to the composer in the same workspace for a workspace-file reference or directory attachment, not a move. Directories carry absolute paths, not uploaded contents. The input highlights and gains focus on drop; repeat drops avoid duplicate references. With multiple selected rows, only the row where dragging starts goes to chat (tree-to-tree still moves all). **Escape** cancels.
- Drop external files onto the input for attachments. On a local Desktop host, folders become directory attachments. macOS Retina and Windows high-DPI use the same visible target; Windows native OLE drops reject access through reparse-point path components.
- With a [native runtime that supports path-only drops](../packaging.md#local-runtime-distributions), dropping a file larger than **50 MiB** onto the Desktop composer appends its absolute path to the draft without reading or uploading its contents. It appears as editable text, not an attachment chip; smaller files in the same drop still attach normally. The agent can open the path only if its host can access it.
- Paste clipboard images, including Windows native PNG and DIB/DIBV5. Windows file-list paste also supports single/multiple Explorer files and mixed images/files with Unicode names when using the [repaired native runtime](../packaging.md#windows-runtime-version-and-local-overrides). Only a native user paste into the focused document authorizes those files; text that happens to contain a path is not uploaded. Windows editable-input context menus provide native Cut/Copy/Paste/Select All.

Desktop paste prefers native file-backed images when the same clipboard event also exposes a synthesized PNG bitmap, preventing one copied image from becoming two attachments. Screenshot-only pastes, multiple original images, other attached files, and separate repeated pastes remain intact; images are not deduplicated by filename, content, or timing.

Drop external text files or [supported images](#file-discovery-and-editing) onto chat history or another ordinary area to open local read-only tabs without uploading anything. Images up to **16 MiB** use the same zoom and pan controls as workspace images. Text files up to **2 MiB**, including extensionless files, offer **Preview / Source** for Markdown and HTML and use the same encoding selection as workspace files. Outside workspaces, drops open a dedicated preview page. Closing a tab releases its content; reloading removes these session-only tabs. Directories, unsupported formats, and oversize files show an explanation. The composer still accepts drops as attachments, and terminals still insert paths.

Long Markdown previews scroll inside the file pane, keeping the toolbar and file metadata visible while the final paragraph remains reachable.

In a workspace or dropped Markdown file, click inside **Preview** and select text, or press **Ctrl+A** (**Cmd+A** on macOS) to select just the document. **Ctrl+C** (**Cmd+C**) copies the selection as Markdown for plain-text editors and as HTML for rich-text editors, keeping headings, emphasis, links, code, tables and nested lists. Use **Source** to copy the original Markdown syntax verbatim.

Ordinary local Desktop Files-tree HTML/HTM clicks use the selected external browser, matching chat links. Explicit source-line links retain internal source viewing. Dropped read-only content previews are a separate intentional **Preview / Source** surface.

Click a supported audio or video file in the local Desktop Files tree to open it in the system's default app for that file type. This includes MP3, WAV, M4A, FLAC, Ogg, and Opus audio, and MP4, MOV, M4V, MKV, WebM, and AVI video. Playback depends on the default app's codec support. Desktop does not open a preview tab or include its own player. Remote files are not sent to the local player; download the file first if the host provides downloads.

On Windows Desktop, a left click on a chat link from the local daemon can open a directly named local directory or supported file (such as PDF, Office files, images, audio, video, HTML, or an archive), including in Downloads outside the workspace. An `.exe`, `.msi`, or `.msix` opens a Windows confirmation with the full resolved path and **Run installer**, **Show in File Explorer**, and **Cancel**. Cancel is the default; Desktop checks the file again before handing it to Windows and leaves Windows security prompts in place.

Windows does not open scripts, shortcuts, unknown file types, or paths redirected by symlinks or junctions through this action. For an existing target, the left-click dialog explains the restriction and offers **Show in File Explorer** or **Copy path**. Text and source links still open in the file pane, right-click reveal never opens the target, and paths from remote workspaces are never handed to the local Windows opener.

## File discovery and editing

File tabs and local image drops preview PNG, APNG, JPEG (including `.jfif`), GIF, WebP, BMP, SVG, and ICO. Extensions are case-insensitive. AVIF, HEIC/HEIF, TIFF, PSD, and camera RAW are not supported by the file preview.

Desktop/Web file tabs recognize UTF-8 and UTF-16 with a byte-order mark automatically. If a text file has no preview, use **Preview with encoding** to try GBK/GB18030, Big5, Shift JIS, Windows-1252, or UTF-16 LE/BE. Files decoded this way are read-only: previewing does not convert or overwrite the original file. Editing workspace text still requires UTF-8.

Images open fitted to the available pane space, keeping their aspect ratio and all edges visible as the pane resizes. Scroll over a detail to zoom toward it, or use **− / +** in the file toolbar. Drag an enlarged image to pan. Click the zoom percentage for **Actual size (100%)**, or choose **Fit to window** to recenter the whole image.

A file tab's **Reveal in Files** opens the right Files panel, expands parents, selects, and scrolls to the file, making hidden files visible if needed. It uses the owning workspace on local/remote hosts and cannot reveal files outside that workspace.

While **Files** is open, changes from terminals, other editors, and agents appear automatically on hosts that support directory watching. This works in non-Git projects and includes newly created empty folders. The panel groups events and rereads only affected expanded directories (both parents for a move if both are expanded). Collapsed folders reread their contents when opened. Older hosts still support manual refresh.

Visible Files-tree roots and expanded directories also refresh when a conversation in their workspace finishes, fails, or is canceled, or when you click **Refresh files**. Hidden retained panels defer initialization and coalesce completion revisions until shown again. Background conversations refresh only their own workspace, and older replies cannot overwrite newer ones. These refreshes read parents before their expanded descendants and skip branches no longer present as directories, so external moves/deletes do not turn stale expansion paths into a panel-wide missing-directory error. Existing expanded branches refresh at any depth; the five-level limit applies only to automatic restoration. Failed reads of existing directories stay visible even if another succeeds.

Large directories remain complete: listing metadata work has bounded concurrency, and the tree mounts a viewport-sized window rather than every file. Measured row geometry provides the full scroll range, including the last file, while preserving inline create/rename and move-mode sizing. Unchanged directory ordering is reused until its listing, sort, or hidden-file setting changes; selections in collapsed directories remain available.

Directory listings enumerate names before reading each entry's metadata. Entries removed concurrently (including temporary package-cache entries), dangling links, and links outside the workspace are skipped without hiding readable siblings, including on filesystems that do not supply entry types. In-workspace directory links remain browsable. Errors reading the requested directory itself or other metadata failures still surface instead of appearing as an empty directory.

Directory caches preserve existing collapsed branches, but successful parent refreshes and confirmed rename, move, or delete operations remove obsolete subtrees and cached previews. Archiving/removing a workspace or changing its checkout root retires its explorer cache. Delayed replies from an earlier cache lifetime or connection cannot recreate it.

Unobserved Files refresh queries are collected without a cache grace period. Bulk listing-derived data is kept outside the event callbacks' shared render scope, so earlier callbacks do not accumulate old tree rows. Selection, expansion, and move actions read the current listing while preserving complete directory contents.

Desktop/Web ScrollView ref changes use React's attach/detach lifecycle so the styling registry releases its DOM references when their owner changes or unmounts. Hidden panels with open tabs remain intentionally mounted; closing the final owning tab releases the view.

Desktop native editing shortcuts:

| Action                                 | macOS         | Windows        |
| -------------------------------------- | ------------- | -------------- |
| Select all / copy / cut / paste / undo | Cmd+A/C/X/V/Z | Ctrl+A/C/X/V/Z |
| Redo                                   | Cmd+Shift+Z   | Ctrl+Y         |

Zoom uses **Cmd+=** or **Cmd+Shift+=**, **Cmd+-**, and **Cmd+0** (actual size); Windows/Linux substitute Ctrl. Zoom is suspended during custom-shortcut recording. Windows **Ctrl+K** opens command palette and **Ctrl+,** opens Settings.

Editable source tabs use **Ctrl+/** to toggle comments in the current file type; macOS **Cmd+/** also works. On a local Desktop host, a file tab's context menu reveals in **Finder**, **Explorer**, or **Files**, localized to the app language. Remote files and Web clients do not offer it. Desktop editor targets expose only ID, label, and kind; detection/opening does not depend on bundled editor icon images.

On Windows, desktop file-manager actions normalize forward or mixed path separators to native backslashes before opening a directory or revealing an entry in Explorer. This includes paths with spaces, Unicode names, and UNC shares; macOS/Linux paths remain unchanged.

### Search file contents

Open content search in **Files**, enter text, and click a matching line to open its source position. **Enter** opens the first match. Use the case, whole-word, and regex toggles to refine matching; regex mode uses Rust regex syntax and shows invalid-pattern errors. Include/exclude filters accept comma-separated globs, for example include `*.ts,*.tsx` and exclude `*.test.ts`.

Search scans complete files, including large-file tails. Hidden files and repository-ignored paths are excluded by default; include globs can explicitly select them. Ignore files outside a Git repository do not apply, and unignored `node_modules` is searchable. Counts represent occurrences, including multiple matches on one line; Unicode highlights use source character positions.

Results show at most 2,000 matching lines while retaining complete counts. The 100,000-occurrence or 10-second search limit produces partial results. Collapse/expand controls affect display only; **Refresh** reruns the current search after files change. Changing the query or closing search cancels the old request, and late responses cannot replace the current results. **Escape** clears the query first, then closes an empty search.

## Git changes

### Comparison modes

Open **Changes → Git actions → Diff mode**. The checked mode is:

- **Uncommitted** (default): working-tree and staged changes. A clean checkout says **No uncommitted changes** even with committed/unpushed branch work.
- **Compared with `<baseRef>`**: differences from the displayed comparison branch, such as `origin/main`; commits do not clear those differences.

Modes can switch with empty or populated lists. Forge account setup never blocks local diff viewing or mode changes. Operation names, comparison labels, and action feedback follow General language in every supported locale. **Archive workspace** and **Open Changes tab** are not Git-menu actions.

In **Changes**, click a supported binary image to preview the current checkout copy. On a local Desktop workspace, clicking a supported binary audio or video entry opens that copy in the system's default player. This does not preview Git revisions. Text diffs and deleted entries keep their diff navigation. Download remote audio or video to play it locally.

Syntax highlighting for supported file types is consistent across LF, Windows CRLF, and mixed line endings. Each diff side keeps its own syntax context even when the committed file uses LF and the working tree uses CRLF, including C/C++ files with preprocessor directives.

Diff scrolling preserves transparent wallpaper without accumulated red/green shading or text trails. Pixel reuse depends on document/viewport heights, not a fixed changed-line threshold.

The Changes tree keeps full file summaries while virtualizing rows. Folder stage, unstage, and discard actions resolve descendant paths when invoked, preserving rename source/destination pathspecs. A single uncommitted summary shares untracked-file inspections across its net and unstaged views; later requests reread files. Closing or replacing a subscription prevents abandoned results and queued refreshes from being published, without canceling remaining shared consumers. Already-running Git and filesystem operations may finish.

### Discard behavior and large selections

Discarding unstaged changes preserves staged content. Full discard restores selected tracked paths to `HEAD` and removes selected untracked files. Large selections use NUL-separated stdin for `reset`, `checkout`, and `rm --cached`; `status`/`clean` split path arguments by Windows-escaped UTF-16 length to avoid command limits without broadening selection.

Only a symbolic branch with no existing ref counts as unborn `HEAD`. Process-start, index-lock, and corrupt-HEAD failures propagate instead of triggering index removal.
