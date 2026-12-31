# Conversations and workflows

Run, steer, queue, organize, and stop conversations, manage independent agents, and schedule work. For model selection see [Models and providers](models-and-providers.md); for tabs and project ownership see [Workspaces, files, and Git](workspaces-files-git.md).

## Contents

- [Antigravity conversations](#antigravity-conversations)
- [Completion and failures](#completion-and-failures)
- [Context compaction](#context-compaction)
- [Context analysis](#context-analysis)
- [Turn usage and speed](#turn-usage-and-speed)
- [Workflow and approval modes](#workflow-and-approval-modes)
  - [Team workflow](#team-workflow)
- [Steering and stopping](#steering-and-stopping)
- [Queued messages](#queued-messages)
- [Side questions (`/btw`)](#side-questions-btw)
- [Questions and background processes](#questions-and-background-processes)
- [Conversation organization and history](#conversation-organization-and-history)
- [Independent agents](#independent-agents)
- [Schedules](#schedules)
- [Notifications](#notifications)

## Antigravity conversations

Install [Google's official Antigravity CLI](https://antigravity.google/docs/getting-started/?tab=cli) on the same host that runs the Desktop daemon. On that host, run `agy acp --login` in a terminal and follow Google's instructions. Desktop checks Google's default install directory and the daemon's `PATH`. For a custom location, set `OMP_AGY_PATH` to the executable's absolute path in the daemon's launch environment, then restart the daemon. On an SSH workspace, install and sign in as the daemon user on the remote host, not on your laptop. Desktop neither installs `agy` nor exports or refreshes its OAuth tokens.

Open **Host Settings → Model connections → Antigravity CLI** on the conversation host. **Check again** refreshes CLI detection and runs the official `agy models` command to load the account's available models; if `agy` is installed but not signed in, the card and model picker show a clear prompt to run `agy acp --login`.

In a new conversation, select **Antigravity CLI** from the sidebar provider selector or the main model picker to browse real models reported by `agy models` and choose a thinking level before sending the first message. Drafts and live Antigravity sessions share the same unified model picker and model settings panel rather than splitting model and thinking into separate toolbar buttons. Subsequent new drafts remember your last selected Antigravity model and thinking level, and gracefully fall back with a notice if a cached model is no longer available. Live ACP `configOptions` describe that conversation's choices. Foreground conversations can refresh the host catalog without changing its default model; Team Workers and Reviewers do not update the host catalog. Existing conversations stay on their original engine.

Desktop applies an explicitly chosen model and thinking level when it starts an Antigravity session, restores an unloaded conversation, or reconnects to the CLI. The model picker keeps the conversation's last known options while its runtime is unloaded.

**Follow-up suggestions** are off by default in Antigravity. The OMP suggestion setting does not enable them. Turn on **Suggest follow-ups in Antigravity** in Desktop chat settings to send the last 2,000 UTF-16 code units of user text and the last 4,000 of the assistant reply to the conversation host's default OMP model. A different provider may process this text and charge for the extra tokens. With an empty draft, press **Enter** to send the suggestion or **Tab** or **Right Arrow** to edit it first.

Only regular chats and Team leads can request suggestions. For automatic reviews after a reload, the host retains the latest direct user text (up to 2,000 UTF-16 code units) in the active Team cycle, even when suggestions are off. It clears this field when the cycle ends. The prediction request excludes attachments, tool results, and Team briefs. It uses no tools, does not append to the conversation, and bypasses SDK diagnostic logs and HTTP dumps. If the private gateway is unavailable, the model declines, or the request times out, Desktop shows no suggestion.

If the CLI starts without the options needed for your selection, Desktop checks again before sending and reconnects to the same conversation once if supported. If the options are still missing, Desktop stops instead of sending your message to the CLI default. Check the host's network and proxy settings, then retry. Desktop also retries a fast model catalog error once if no response or tool call has started. It never replays a turn after a tool call.

Use the approval menu beside the model picker to choose **CLI permissions** or **Auto approval**. **CLI permissions** is the default for each new conversation: `agy` decides which tools prompt, and Desktop sends back the exact option you choose. **Auto approval** starts this conversation's ACP process with [`--dangerously-skip-permissions`](https://antigravity.google/docs/ide/extensions/acp/#permissions) to skip tool confirmation prompts, including Team leader MCP prompts. Use it only in a trusted, sandboxed or disposable workspace. The selection is saved with this conversation; it does not modify `agy` settings, set a default for new conversations, or change Team Workers' permissions.

You can switch approval modes between turns. The next message reconnects to the same native Antigravity session with the new mode. Tool calls and edit diffs remain visible. **Stop** cancels the active turn; if the CLI does not respond, Desktop terminates its ACP process before continuing.

When the Antigravity CLI presents a question and numbered choices as chat text, reply with your choices in the composer. If the turn ends normally without a separate tool result, Desktop marks the question card complete rather than showing a missing-result error. The question and choices stay in the conversation when you reopen it.

In **Standard** workflow and in **Team** leader conversations, native Antigravity `invoke_subagent` workers appear under **Subagents** above the composer, with their role, type, and status. Open a worker to see its recorded thinking, tool calls, and output as new steps arrive, even after the parent turn ends. Desktop reads the native journals on the conversation host, so recorded steps are also available when reopening the conversation if those journals are still present. This panel is read-only: it cannot send messages to or stop native workers. Workers dispatched through `team_dispatch` appear separately in the Team workbench.

After a daemon restart, opening a saved Antigravity conversation loads its history from the original CLI session. The first open can take longer because it starts the CLI; it does not send another message.

Opening an archived Antigravity conversation starts `agy acp` only if its history needs to be loaded. Desktop closes that process after reading the history and uses the cached transcript for subsequent pages. Sending a message after reopening the conversation starts an interactive session with the same native conversation ID.

Antigravity runs its own tools and context. OMP account selection, Persistent thinking, OMP model fallback, and OMP rewind do not apply to the Antigravity conversation itself. With `daemon.mcp.enabled` and `daemon.mcp.injectIntoAgents` on, interactive **Standard** conversations receive the enabled Desktop host tools (such as `create_agent` and `send_agent_prompt`) through the private `omp_desktop` stdio bridge. **Team** leads receive `omp_team` coordination tools, not bare `create_agent` or `send_agent_prompt`. When the workspace capability is enabled, leads can also call `rename_workspace` through `omp_team` with only `title` to rename their current workspace. Ordinary Antigravity Team Workers and history-only sessions receive neither bridge; the Team Reviewer keeps its limited review tools.

Standard conversations and Team leads can also [borrow existing Chrome tabs](tools-and-plugins.md#borrow-chrome-tabs-from-antigravity) when the separate browser capability is enabled. **Auto approval** does not approve scripts in those tabs. To add external MCP servers or manage fine-grained permission rules, configure `agy` on the conversation host. Antigravity still rejects user-supplied MCP servers passed through Desktop session settings.

## Completion and failures

Desktop completes a turn automatically after OMP finishes its model turn and reports that it is neither streaming nor compacting. **Stop** interrupts work; it is not an acknowledgement button. Internal `developer` messages, including project-rule reminders, are accepted in completion events and RPC history but do not appear as user or assistant messages, including after reopening history.

The current turn's **Fork** button stays hidden while the conversation is running and appears in its completed-turn footer after the turn ends. Fork actions on earlier completed turns remain available.

Forking a completed turn from reopened OMP history reads the same persisted timeline as the chat, without resuming the source runtime or changing its timeline epoch. The copied history stops at the selected response; genuinely stale or missing timeline positions remain errors.

Conversation rewind removes the selected prompt from the new transcript, while preserving earlier messages, images, and outline anchors. Desktop reads the new persisted active tip; the removed checkpoint is not a valid branch leaf and must not turn the retained history into an empty snapshot.

Opening OMP history only reads saved messages. Explicit **Rewind** and **Resync message** actions resume the original provider session when its runtime is unloaded, then operate on the hydrated timeline. Concurrent activation requests share the existing loader; archived conversations remain inactive and reject these actions.

Typing `/` in an existing conversation reads its saved command snapshot first. If an older conversation has no valid snapshot, that explicit completion request resumes the original, unarchived session and loads its real built-in, plugin, and skill commands without sending a model prompt. Concurrent requests share the loader; subsequent unloaded reads reuse the saved snapshot. Plain `list_commands_request` reads remain passive unless `resumeIfNeeded: true` is supplied. Draft completion never opts into resuming a saved conversation.

Rewind and resync failures display the underlying runtime or provider error. Message-pending, unavailable-identity, and synchronization failures retain their localized guidance.

Each prompt's rewind control stays disabled while its native message identity is synchronizing and unlocks when confirmation arrives. Earlier confirmed prompts remain rewindable during a new turn; rewind still requires confirmed cancellation of active work. If the identity cannot be located, **Resync message** retries the association without stopping work, changing history, or restoring the composer. Successful resync enables an explicit rewind; an unresolved association remains visible and retryable.

If an older Desktop build stays running after the final answer, save active work, update Desktop, and restart its daemon. Updating only the bundled OMP executable does not update Desktop's RPC adapter.

After a daemon restart, saved `running` or `initializing` snapshots without a loaded runtime appear as `closed`, not as evidence that the interrupted work completed. **Stop**, `cancel_agent`, and `kill_agent` accept an existing unloaded conversation as already stopped without launching a provider or deleting history. Unknown Agent IDs remain errors. Stopping an unloaded conversation returns its inactive snapshot and refreshes the requesting client's subscribed conversation directory.

Provider-request failures after the Agent runtime starts appear as sanitized system errors, including the HTTP status and safe proxy error code when available, never proxy credentials. The existing Agent and provider session remain retryable; a transient network or proxy failure does not require a new conversation.

## Context compaction

`/compact` shows a progress marker and explains that compaction may take a few minutes. New messages submitted during compaction wait for it to finish; they do not need to be resent. Desktop does not apply the short 30-second control-plane deadline to prompt admission, because OMP may still be compacting or preparing that input. Runtime exit and genuine submission errors remain failures.

Native manual-compaction progress updates the marker even before a model turn starts. The completion event or successful RPC result clears the loading state without duplicate markers. The waiting explanation disappears when compaction finishes.

## Context analysis

Hover over the composer's context meter and click **Context analysis** at the bottom of the **Context window** tooltip. For Claude, open its usage panel and select **Context analysis** there. The conversation tab menu also includes this action.

Desktop opens a separate workspace tab; opening it again reveals the same conversation's analysis tab without replacing the chat.

The composition view separates `systemPrompt`, `messages`, and `tools`. Select a fragment to inspect its complete snapshot text, token estimate, character count, and available SDK source metadata. Messages include developer input, assistant text/thinking, tool calls, and tool output present in the current context. **Copy raw** copies the selected text; **Refresh** samples the current context again and retains the selected fragment when it still exists. Wide panes show the inspector beside the composition; narrow panes stack independently scrollable views.

This is the SDK's current context snapshot, not a capture of the final provider request. Inspection does not call a model or run provider/extension transformation hooks. Category and fragment token attribution are local estimates and can differ from SDK total usage; the skill listing is counted separately without duplicating system-block text. Images and encrypted fields use SDK summaries rather than binary contents.

Inspection requires a resident OMP runtime with `get_prompt_context` support. An unloaded or unsupported conversation reports why the current context is unavailable; opening analysis never activates it. Resume the conversation explicitly, then refresh. A failed refresh or disconnected host leaves the previous snapshot visible with its timestamp and error.

## Turn usage and speed

A completed response puts its file-change button beside Copy and Fork. A single available file opens directly; multiple files open a scrollable list with paths and change types. A deleted file opens its recorded diff when available. This list does not restore files or discard working-tree edits. Turn changes are based on confirmed tool results, not the workspace's current Git diff or guesses from shell commands. Known create-then-delete and edit-then-revert sequences are omitted; a write with no recorded previous state is labeled **Changed**. Turn activity without recorded file outcomes is not included.

The completed footer shows elapsed time and input-plus-output tokens. Narrow panes show only elapsed time when available. Open **Turn statistics** for the full completion time, token total, output speed when measured, and any plugin metrics. Hover previews the details on desktop; click or tap keeps the panel open. Neither the file list nor the statistics panel changes the transcript height.

Native token usage, duration, context, quota facts, and live/completed output speed remain available without plugins. The default application owns its native speed calculation and footer UI; the optional [Agent Speed plugin](https://github.com/iris-cat-dev/omp-plugins/blob/main/agent-speed/README.md) supplies the separate local monitor. Historical assistant messages retain their native per-turn facts for replay and footer restoration, including Plan messages. After reconnecting, completed replayed facts take precedence over retained in-flight samples.

Desktop instructs OMP to write tool-call intent labels, including the live working label, in the interface language resolved when the prompt is sent. This also applies to `/skill:<name>` requests, with or without arguments. The hidden directive stays out of displayed prompts and reopened history; response language and other tool arguments are unchanged.

## Workflow and approval modes

**Standard** is the default OMP workflow. Conversations saved with the former **Enhanced** workflow open in **Standard**, with their conversation history intact. Switching workflows does not change tool approvals.

**Standard**, **Chat**, **Plan**, **Goal**, and **Team** have localized hover descriptions. **Chat** (`对话` in Chinese) restricts active OMP tools to read-only file inspection (`read`, `glob`, `grep`), suppresses plugin prompt injections, and restores the full toolset when switching back to another workflow.

Choose **Workflow → Goal** (`目标`) when a task should span multiple turns. Set an objective or send the first ordinary message as the objective. In an existing conversation, saving a draft does not start work: click **Start**. The bar shows the objective, iterations, elapsed time and token usage. **Pause** preserves the goal and its counters; **Resume** continues it. Editing a paused goal or its limits starts a new run on **Start**. Delete or switch workflows to discard the goal, not the conversation.

The end of an assistant reply is not completion. Goal schedules another turn and checks completion evidence against the original request, not optional suggestions. If you specify an **acceptance command**, the agent must run that exact command in the foreground through the normal `bash` tool, in the default directory, after other work. It must exit successfully. Approval and denial rules still apply. Completion restores Standard.

Iteration, time (seconds), and token budgets are optional ceilings, not minimums. One iteration is an agent run, which can include many model and tool calls. A model response can exceed the remaining tokens before usage is reported. Reaching a limit stops the goal; change its limits or delete it before starting again. Manual interruption, blocked tasks, repeated lack of progress, errors, or unavailable or repeatedly failed review can also pause work. Check the reason in the bar before resuming. Reloading a conversation does not restart its saved goal.

**Thinking → Persistent** (`持续`) is independent of Goal. It appears only when the selected OMP model reports support, such as Codex GPT‑6.3 Astra. Persistent uses a renewable deadline within the current task; it does not submit another prompt or change tool approval. Selecting Goal does not change the thinking level.

In iPad browsers, switching workflows leaves the keyboard closed when you aren't typing. When you tap the message field, the composer stays above the docked keyboard.

OMP automatically retries transient model-request failures by default, including connection drops, timeouts (408), temporary rate limits (429), and server errors (5xx), when it is safe to repeat the request. Recovery stays in the current turn without resending your message. **Stop** cancels a pending retry.

The SDK handles backoff and respects configured retry limits. When it reports a retry, the current turn shows its progress. Each attempt stops showing as running when the next one starts or recovery finishes. If recovery is unsafe, the retry limit is reached, or the request needs a correction (such as invalid input), the turn ends with an error.

If a response reaches the model's output-length limit, **Standard** automatically asks the model to continue the answer.

Plan cards use accent colors for section headings and numbered steps. Inline code, such as file paths and identifiers, uses a tinted monospace style. Fenced blocks use the configured syntax theme when their language is supported.

**Continue planning** closes the review and keeps Plan mode on. The next message you send starts a new read-only planning turn. Use the normal send action, including **Enter** in the desktop chat composer.

### Team workflow

In a top-level OMP or Antigravity CLI (`agy`) Desktop conversation, choose **Workflow → Team**. The leader reads and coordinates work without editing files or running commands. When the leader runs on Antigravity CLI, Desktop exposes the Team coordination tools (`team_list`, `team_dispatch`, `team_followup`, `team_cancel_worker`, `team_wait_for_user`, `team_finish`, `team_send_message`, `team_read_mailbox`, `team_notes`) over a private local `omp_team` stdio MCP bridge and injects Team instructions via ACP `systemPrompt.append`. The leader starts Workers only when it dispatches work. Each Worker has its own conversation and shares the workspace checkout. Declared write paths keep overlapping assignments from running together within that Team; they do not isolate the file system or other tools using the checkout.

You can also switch an existing, unarchived workspace conversation to Team. Wait for its current turn to finish or stop it, then choose **Workflow → Team** in the same conversation. Its transcript stays in place. The next message starts the team round; switching workflows alone does not start a Worker.

On compact screens, **Workflow → Team** is directly in the composer toolbar, separate from the model picker. **Team configuration** opens **Models & setup** on either layout. The workspace draft opens it in the workbench, while the project setup dialog opens it in a separate sheet and keeps the draft underneath. On wide conversation panes, the workbench docks beside the chat; on narrow panes it opens as a sheet.

In a new draft, sending the first message creates the Team with the leader and Worker profiles configured in the workbench. Only interactive, top-level workspace conversations can create Teams; sandboxed conversations and providers without Team support are rejected rather than started in a different workflow.

When an Antigravity Worker uses the default model, Team records the model its session actually selects, even if the CLI model list is unavailable or out of date. Follow-ups keep that model as long as it remains available, even after the host default changes. Older Workers with no recorded model pick up their session's last known model on the next run. The Worker profile stays unchanged.

OMP's Team workflow requires **Host Settings → Agents → Enable OMP Desktop tools**. This is a host setting, not a model-provider capability: changing it refreshes open drafts, and switching between built-in and custom OMP model providers does not reset the Team selection. If Desktop cannot complete the first availability check, the **Workflow** menu shows the reason and offers **Retry** when connected. A failed refresh does not erase a previously confirmed result.

**Models & setup** presents a compact member list: an editable leader row (custom name + two-level model dropdown supporting OMP models or Antigravity CLI in drafts), an editable **Reviewer** row (custom name + two-level model dropdown defaulting to following team config or pinning either an OMP model or **Antigravity CLI (`agy`)**, with Antigravity Reviewers submitting verdicts via the local `omp_team` MCP bridge), editable Worker rows with two-level model dropdowns, a `-` / `+` stepper for the number of Worker profiles (1–8), and a collapsible **Rules & presets** section for routing policies, independent review gate, and presets. Each Worker profile can inherit the leader's engine and model or explicitly pick an **OMP model** or **Antigravity CLI (`agy`)** (CLI default, thinking level, or custom model ID). Configuration edits stay locked while a cycle is active. Selecting a preset fills the form; **Apply to this conversation** commits the change, and **Save as preset** saves a named copy without modifying teams that previously loaded it.

The leader's name identifies them inside the Team. Applying a preset or editing that name does not rename the conversation. The sidebar follows the task's automatic title unless you [rename the workspace](workspaces-files-git.md#conversation-names-and-navigation) yourself.

The model selector shows the selected thinking level in parentheses for both OMP and Antigravity, for example `GPT-5.4 (high)`.

Before a round starts, select an OMP model for a Worker or a dedicated Reviewer. If the model supports thinking levels, choose one from **Thinking** or leave it at **Default**. Applying the setup or saving a preset keeps the choice. Reselecting the same model preserves the level; changing models resets it to **Default**. The level applies to new Reviewer sessions and to new Workers dispatched explicitly or by score. It does not change sessions already in progress.

On a compatible host, open **Speed** in a Worker’s model menu. **Default** removes the profile’s speed preference; **Standard** explicitly turns acceleration off. **Fast** and **Ultrafast** may use more of your quota. The menu disables speeds the selected or inherited OMP model does not support. Antigravity CLI Workers can only use **Default**. Apply the setup to keep the preference in this conversation, or save a preset to reuse it.

Speed controls require a host that can launch OMP Team Workers. While the model catalog is loading or unavailable, the editor keeps saved speeds and disables the selector. Older clients can read teams and presets without seeing speeds. They can rename members without clearing a saved speed, but must upgrade before replacing a Worker that has one.

When the host reports **Antigravity CLI (`agy`)** model capabilities, the leader, Reviewer, and each Worker show the thinking levels of their own selected model. Gemini 4 Neon offers **XHigh**, Gemini 4 Carbon does not, and Orchestrator offers no thinking levels. Switching models clears any selected level the new model does not support.

On a compatible host, choosing a specific **Codex** model adds an **OAuth account** dropdown below the existing provider and model dropdowns for that member. **Automatic selection** is the default: Team setup does not pin an account. You can instead pin one of the host's signed-in Codex accounts for the leader, reviewer, or an individual Worker. Inherited models and non-Codex providers do not show the account dropdown. Choosing and applying a non-Codex model clears that member's pin; returning to Codex starts at Automatic selection.

Each account option and the selected-account field show the remaining **5-hour** and **weekly** quota reported for that signed-in account in **Settings → Usage**. The 5-hour window appears only when the provider reports it. An exhausted window can show **0% left**; missing or unavailable data are shown as unknown, not zero. **Automatic selection** has no account-specific quota. This display does not change routing or account selection.

Use **Apply to this conversation** to keep account choices in a draft or existing Team, or save them in a preset to reuse on the same host. Presets do not change the leader's model; choose a Codex model for the leader before loading a preset that pins its account. The workbench displays account notes or labels, but the Team setup stores only host-local account references, never OAuth tokens. A pinned account that is no longer available is not replaced automatically; choose another account or switch the member back to **Automatic selection**.

In an existing Team, finish or stop the active cycle before changing account choices. A host that does not advertise Team account selection still accepts the old setup without account fields and does not show the account dropdown.

Score-based routing compares only explicitly selected, available OMP models with capability scores. Manual choices take priority, unscored OMP models can still be chosen manually, and Antigravity CLI profiles are always dispatched explicitly. A Worker keeps its assigned engine and model on retry and resume.

- **Balanced** (default when scoring is enabled) matches routine, standard, and complex tasks to low, middle, and high available score bands.
- **Lowest cost** picks the lowest combined input/output catalog rate at or above the task's score band. Missing or ambiguous rates do not count as free. If no eligible model has known rates, select a model manually or change the policy. Catalog rates are a comparison, not a prediction of your bill.
- **Most capable** prioritizes the highest score regardless of task difficulty.

A **Reviewer** is a separate read-only OMP team member: it has a named audit focus, cannot edit files or run commands, and submits a pass or blocker with evidence. With the **review gate** enabled, the backend requires two distinct passing focuses on the current delivery and no current blocker before marking the round complete. New write-capable work invalidates earlier verdicts; ask Reviewers to check the revised delivery. The gate is off by default, and Reviewers can still be used without it. Antigravity CLI Workers run with `agy`'s native tools and report outcomes in their final response; they cannot serve as independent Reviewers or use OMP-only `team_dispatch` / `team_checkpoint` host tools.

Call `team_list` with `{}` for the current Team overview and first page of Workers. The leader and direct OMP Workers also see `profiles` and `modelRouting`. Pass a real `workerId` only to inspect that Worker's details; pass `nextCursor` as `after` to page through the overview. For dispatch, use a returned profile ID, omit `profileId` if there is only one profile, or use `profileId: "auto"` with `difficulty` when score routing is enabled.

In `team_dispatch`, send each `assignments` entry as an object. List write scopes in `files` relative to the workspace checkout (for example, `src/index.ts`), even if Antigravity's native file tools use absolute paths. Do not include drive letters, leading `/` or `./`, trailing slashes, or empty, `.` or `..` segments. Use `files: []` for read-only work; an empty list for a writer reserves the entire checkout.

Set `speed` on individual `team_dispatch` assignments to `"standard"`, `"fast"`, or `"ultrafast"`. For example, omit `speed` for a Worker whose profile uses **Fast** and set `speed: "ultrafast"` for another in the same batch. An explicit speed applies only to that assignment. Omitting it or passing `null` uses the selected profile’s preference, if any; otherwise OMP keeps its native setting. Independent Reviewers take only explicit speeds. Neither entry point changes the leader, other Workers, or global settings.

If the assigned model does not support a requested speed, dispatch rejects the entire batch and identifies the assignment, model, and speed. OMP must confirm the requested speed before the Worker receives its task. In **Team activity**, expand the Worker to see the confirmed speed. If the provider falls back or OMP cannot reconfirm the speed after the turn, Desktop removes the speed label and reports the problem without discarding the completed result. The label reflects the SDK setting, not measured latency or billing. Speed cannot be changed directly on a running Worker.

Within a running Team, eligible Workers launch without a separate concurrency cap. Overlapping writes, unfinished dependencies, and pending parent handoffs still delay launch, and independent Reviewers wait for implementation Workers to finish. A cycle can still contain at most 64 Workers. Older conversations and presets still load, but their saved concurrency setting is ignored.

Only the leader can dispatch an independent Reviewer, with `role: "reviewer"`, a distinct `reviewFocus`, and `files: []`. A direct OMP Worker leaves out `role` and `reviewFocus` and can delegate one layer within its declared scope. It ends its current turn before delegated Workers run and keeps its write scope reserved against unrelated writes. It then continues in its original conversation with the delegated results. `team_checkpoint` saves the Worker’s progress, next steps, and blocker for handoff and recovery.

A Worker keeps its final result when native retry recovery, context compaction, runtime notices, or tool completion updates arrive after its answer. Only a new, non-synthetic running tool call discards pre-tool progress; a tool-only turn without a final answer still fails.

The **Team workbench** combines the roster and mailbox in **Team activity**. Expand **Shared notes** above the feed to read, add, edit, or delete notes during an active or paused cycle. OMP teammates can read these notes, and newly launched Antigravity CLI Workers receive them automatically. The same mailbox and notes are available through `team_send_message`, `team_read_mailbox`, and `team_notes`.

The workbench counts **UTF-8 bytes**, not characters. A message can contain 8,192 bytes (8 KiB) after trimming; a shared note can contain 16,384 bytes (16 KiB), including whitespace. If you go over the limit, the draft stays editable. For longer reports, send a summary and a reference to the full report rather than splitting it across messages.

Each cycle has 1,024 shared message slots, then 64 more reserved for user messages. Reading the mailbox does not free slots. Once the shared slots are full, agents can still retry an identical message with the same key or update shared notes. A cycle holds 64 note keys; to add another, delete an obsolete note first. `team_list` reports remaining capacity and warns when 10% or less remains.

`team_read_mailbox` returns up to 20 messages per page, even if you request more. When `hasMore` is true, pass `nextCursor` as `after` to continue.

Start a message with `@` to pick a recipient, or type `@name` followed by a space and your message. Messages to the leader wake an idle leader by default. Messages to everyone or to an individual Worker do not. Open the recipient picker to change the wake setting for the leader or everyone. **Send feedback to lead** keeps the selected Worker's name in the message but addresses it to the leader. You can also send follow-up instructions in the leader's conversation without interrupting running Workers.

Sending a message while the leader is working keeps the current Team cycle and its Workers running. OMP steers the active turn. Antigravity interrupts only the leader's turn, then starts a new turn with your message. If Desktop cannot confirm the interruption, it keeps your message for manual retry. **Stop** still cancels the entire Team. Interrupting a resumed results review does not discard the review: the leader picks it up again if the cycle still needs it.

When a draft or proposed next step needs your decision, the leader calls `team_wait_for_user` once its Workers have settled and asks in its final reply. The Team shows **Waiting for your reply** and does not start new Worker work until you reply. Reply in the leader's conversation to continue the same cycle; there is no need to click **Continue**. If you reply while the OMP leader is still finishing its turn, the wait clears when OMP consumes your reply, not when it queues it or updates the transcript. A delayed reply to an earlier question cannot clear a later wait. The leader follows your instructions rather than treating every reply as approval. This checkpoint does not need independent reviews. Your confirmation does not count as a review: final `team_finish` still requires the configured review gate to pass.

If the leader replies without calling `team_wait_for_user` or `team_finish` after reviewing all Worker results, Desktop shows **Waiting for your reply**. Your next message continues the same cycle. If that follow-up fails and no Worker or review is pending, the Team pauses with the error. Choose **Continue** to review the existing results again.

Before the first assignment, a question without an explicit wait leaves the Team **Ready**. Follow-ups reuse that cycle while the review policy is unchanged. Leaving Team and selecting it again starts a fresh cycle on the next message; the previous objective and shared notes remain in history. Desktop does not approve work, mark the delivery complete, or start another turn automatically. Pending reviews still run, including a resumed review interrupted by a new message.

If an older version automatically paused a reviewed cycle because the leader omitted both tools, your next message resumes that cycle with its Worker results intact. Explicit pauses and errors keep their usual recovery controls.

After **Continue**, any unfinished Workers resume first. When the leader reviews the results, it receives the pause or interruption reason, current Worker results (including ones already reviewed), and the review gate's status and progress.

The **Team** pill above the composer, **Team overview** on compact screens, and the live workbench show how many Workers are running alongside task progress. For example, **3 running · 1/5** means three Workers are starting or executing and one of five tasks is complete. The count excludes the leader, queued Workers, and Workers waiting for approval or for child Workers. Offline snapshots and past rounds omit the live count.

The **Team** pill also shows pending approvals, unread messages, and shared-note changes. When the workbench is closed, it previews the latest message. It stays separate from the **Subagents** pill. Open **Team activity** to see delegated tasks nested under their parent, independent reviewers, and review progress. The feed shows numbered messages alongside assignments, current work, checkpoints, and review decisions. It follows new activity until you scroll up. Use the down arrow to return to the latest message.

The live roster shows the leader’s and each Worker’s model and thinking level when available. The roster and feed pair the Worker profile name with the task, for example `Architect · Check dependencies`. Renaming a profile later won’t change names recorded in past rounds. Older rounds without a recorded profile name show the task alone.

Expand a member in place to inspect the complete assignment, engine, full model ID, declared write scope, outcome or error, checkpoint, and review evidence. You can stop an active Worker or use **Open in split** to read its transcript alongside the leader's conversation. **Models & setup** stays separate from the live view.

**History** switches between past and current cycles. Past cycles are read-only. **Pause** retains unfinished work and checkpoints. **Stop** cancels unfinished work, including delegated Workers and Workers waiting for approval. After a daemon restart, choose **Resume** to continue interrupted work or **Stop** to discard what remains. Once the Team shows **Stopped**, choose **Workflow → Standard** to keep chatting in the same conversation. Team history and completed results are retained; previous file changes are not undone. If the leader fails before assigning any work, retry or switch workflows without stopping a Team.

On compact screens, **Team overview** above the leader's transcript shows the same activity indicators and opens the workbench as a sheet. Tap **Open transcript** on a member to switch to its read-only chat without splitting the pane, then **Back to team lead** to return to the original conversation.

The current round does not repeat its original request in the Team workbench. To see that context for a past round, switch cycles via **History**.

OMP Workers use OMP SDK's native **Auto approval** (`yolo`), independent of the leader's approval mode. Explicit SDK prompts and denials still apply; the leader does not grant or override them. Antigravity CLI Workers follow the rules configured in `agy` and forward their native approval options directly to you. Reviewer and read-only OMP Worker toolsets exclude writing and shell execution. Declared write scopes coordinate scheduling; they do not sandbox a Worker or the processes it starts.

Native prompts that need your input stay pinned above the roster in **Team activity**. You can also respond in the leader's conversation. **Allow once** applies only to that OMP call; Antigravity approvals send the exact option you select. The workbench shows **Waiting for team members** while the leader has no active turn and Workers are still working. Team execution requires Desktop's bundled OMP SDK with Team Worker support; saved rounds remain readable when that capability is unavailable.

The leader's tab shows the blue running ring while one of its Workers is active, even if the leader is idle or its tab is in the background. A Worker prompt that needs your input takes precedence over the ring on both the leader's tab and the workspace row. The prompt still belongs to the requesting Worker. Activity in unrelated conversations and terminals does not affect the leader's tab.

Image generation is not a Team tool. Desktop defers its image settings refresh while a conversation is in Team, including for subscription-backed image generation. Ordinary workflows apply the current settings again on the next message.

If **Team** is missing, check that the connected host is running a compatible Desktop build and that **Enable OMP Desktop tools** is on in the host's **Orchestration** settings (for OMP leaders/Workers) or `agy` is available on the host (for Antigravity CLI leaders/Workers). Team leaders require a top-level workspace conversation.

### Approval changes during a session

OMP SDK conversations offer **Always ask** and **Auto approval**. New OMP SDK conversations default to Auto approval (`yolo` in the SDK); an explicitly selected or saved Always ask preference is retained. The former Full access selection keeps its `full` ID and now displays as Auto approval. Retired Write approval preferences and stored conversations migrate to Always ask, without granting execution permission; imported native `write` settings also select Always ask.

Both modes can be changed in either direction while an OMP turn is running, including sessions launched with Auto approval. Desktop uses OMP's native `set_approval_mode` command; it does not restart the session, interrupt the turn, or synthesize approval responses. Desktop updates its runtime mode only after OMP accepts the update. A failed update leaves the current mode unchanged.

OMP withdraws pending tool approvals and re-evaluates the waiting calls under the new mode. Desktop removes the withdrawn requests: newly allowed calls continue, while calls that still require approval receive a fresh request. Answers to withdrawn requests are rejected. Questions and plan confirmations still need an explicit answer.

Explicit per-tool `prompt` and `deny` policies remain effective with Auto approval. Switching modes does not grant a persistent per-tool approval exemption.

## Steering and stopping

While a conversation runs, the composer defaults to **Steer**. Steering guides the active turn without canceling it or managed descendants; a parent stays steerable while an OMP-native subagent runs in the background. A submitted steer stays visibly pending until OMP's canonical user-message event confirms consumption. An RPC acknowledgement confirms only admission.

When the turn ends, the composer returns to normal sending. If a submitted message is still awaiting its server confirmation, the composer shows **Waiting for message confirmation…** instead of leaving the running indicator or **Stop** visible. The notice does not block the next message.

If the provider cannot accept steering, Desktop reports a send failure and leaves the current turn running. Agent-to-agent prompts and completion notifications follow this same non-destructive rule, rather than replacing the turn.

Prompt admission is serialized per target until its provider accepts the turn, not until the task finishes. Concurrent messages and completion notifications then steer that turn instead of replacing a still-starting request. Queued admissions retain their submission-time Stop epochs, including managed ancestors: Stop withdraws them rather than letting a late admission response restart work. Deliberate messages submitted after Stop can start normally. Other conversations remain independent; out-of-band controls bypass admission waits.

Sending immediately clears the submitted text and image/file attachments from the composer and cancels any deferred publication of that draft. The conversation shows a temporary message while the host processes it. The formal message confirms delivery by its client message ID, even if reloading the timeline removed the temporary row. On rejection, the submitted text and attachments return only if the current composer is still empty. New text or attachment edits, and drafts in a newly selected conversation, are never cleared or overwritten by an earlier submission.

In Desktop and web conversations, a new message appears in the live part of the transcript without waiting for the host or repartitioning history. When it becomes a confirmed history row, it keeps the same identity. History rows that remain mounted keep their DOM and interactive state when they cross the virtualized window boundary.

To diagnose a slow send, open the renderer's DevTools console, run `ompSendTiming.enable()`, reproduce the delay, then read `ompSendTiming.snapshot()`. Each sample reports milliseconds since the send or queue action: `bubbleMs` for the bubble's UI commit, `dispatchedMs` for transport handoff, `ackMs` for the RPC acknowledgement, `canonicalAckMs` for the conversation's canonical user-message echo, and `firstReplyMs` for the first attributable foreground reply received. Queued prompts include `dequeuedMs`; rejected sends can include `failedMs`. Missing stages are omitted: a same-turn steer, for example, has no separately attributable first reply.

Capture is off by default. It stores at most 100 samples in renderer memory and does not include message text, attachments, or conversation or host identifiers in the output. Run `ompSendTiming.disable()` to stop collecting and `ompSendTiming.clear()` to discard the samples. The bubble commit is not a measurement of the monitor's paint time.

For an existing OMP conversation, compatible hosts receive the interface language with the message, avoiding a separate settings round trip. Unchanged language settings are not written again. Older hosts still receive the separate update. Workspace drafts start creation without waiting for composer defaults to be saved for future drafts.

Workspace setup retains its submitted text and image/file attachments until creation is accepted. Directory-validation and agent-creation failures are rejected submissions, not acceptance. Successful creation clears only its unchanged originating snapshot before closing or navigating, cancels unpublished text, and preserves attachment edits or a replacement workspace draft.

Closing and reopening setup for the same directory starts a replacement setup. A creation accepted by the earlier setup cannot close the replacement or clear its text and attachments, including text still awaiting after-paint publication.

When starting a conversation in a new workspace, directory-check, workspace-creation, and agent-creation failures are reported as rejected submissions. The text and image/file attachments remain available for an explicit retry; displaying a creation error does not count as accepting the message.

Autonomous OMP continuations remain steerable after a foreground turn finishes: the provider and Desktop share one active turn identity. Delayed idle checks from an older turn or an earlier continuation cannot clear the current turn. Rejections distinguish unsupported steering, a provider with no active turn, and a mismatched turn identity; identity failures never trigger automatic cancellation or replacement.

The conversation's **Stop** interrupts its current run and all running managed descendants, including children still active when the parent finishes during the stop request. Detached agents are independent and are not stopped. The subagent list also offers **Stop** on each running child; stopped children remain listed, unlike archived children.

Interrupt-and-send and Stop share a 15-second cleanup budget for the selected agent and its managed descendants. The composer shows cleanup progress, prevents duplicate sends or recovery, and remains editable. A refusal does not start the replacement or pretend that the old run stopped. The message and attachments remain available; **Recover runtime** appears inline with the existing dangerous-operation confirmation. Recovery preserves history, does not undo completed side effects, and never automatically resends input. Switching conversations does not redirect delayed feedback or recovery to another agent.

Individual and parent-initiated OMP-native child cancellation uses `cancel_subagent` RPC, included in Desktop's pinned SDK. Standalone CLI hosts require OMP **18.4.9+** for that operation; older binaries report failure and leave the child marked running rather than claiming it stopped. Update packaged SDKs through Desktop updates. The general standalone CLI minimum remains **OMP 18.8.7**.

## Queued messages

### Independent conversations

Queued messages belong to their own conversation, not a shared host-wide execution queue. A running or initializing conversation does not block ready follow-ups in another conversation on the same host. Waiting for one conversation's submission acknowledgement or completion also leaves other conversations free to continue.

Each composer shows only its conversation's pending messages. There is no cross-conversation order board. Sorting pending messages does not change another conversation's execution or interrupt any running turn. **Send queued message now** remains a separate explicit action.

### Order within a conversation

Hold and drag a queued message's handle; the highlighted row and moving gap preview the committed delivery order. On native clients, briefly press and hold before dragging. For keyboard sorting, focus the handle, press **Space**, use **Up/Down**, and press **Space** again; **Escape** cancels.

Edits and additions during a drag retain their latest contents and order. A drop moves only the chosen message relative to a current queue neighbor; if either has been sent or removed, the drop is ignored and cannot restore it. Text, attachments, identity, and enqueue order are preserved unless explicitly moved. Submitted or executing messages are not sortable, and reordering does not send or interrupt a turn.

After normal completion, the next queued message starts automatically, even if completion precedes the previous submission acknowledgement. Each message is submitted once in queue order. Failed submission retains its original text and attachments for retry. A cancellation-refused item pauses automatic dispatch at its position, including after runtime recovery; use its existing send arrow or edit action to retry. The arrow's tooltip names the selected steering, interrupt-and-send, or ordinary-send action. Automatic dispatch also waits for cancellation and pending submission acknowledgements to settle.

## Side questions (`/btw`)

In an existing, non-sandbox OMP SDK conversation outside Team, type `/btw <question>` and send it, or select transcript text and choose **Ask** from the right-click menu or selection action bar. Desktop opens **Side questions** in a right-hand split pane tab and streams the answer as Markdown. The side question sees the full main conversation context, including the active turn while it is streaming. It does not execute tools, steer or stop the main turn, or add anything to the conversation transcript.

Selecting transcript text and choosing **Ask** attaches the excerpt as a removable quote pill in the **Side questions** composer and focuses the input without sending a request. Send `/btw` without a question to open the **Side questions** split pane tab directly. Choose **New topic** to ask separately, or select a topic and use **Follow up** to include that topic's previous questions and answers. **Copy answer** copies the Markdown source. Only one side question can run per conversation; **Cancel side question** stops it and keeps the partial answer. Closing the tab does not cancel it.

The **Side questions** composer shows the active model and thinking level for the next side question. By default it follows the main conversation's active model and thinking level so the provider can reuse the main conversation's prompt cache. You can switch the side question's model or thinking level independently per request without modifying the main conversation, configure a default side-question model in **Settings → Metadata generation → Side questions (`/btw`)**, or choose **Follow conversation model** to return to matching the main conversation.

Desktop and the OMP terminal UI share the native side-question history on the host. Reopening the tab or reconnecting reloads that history, including any in-progress answer; archived conversations expose it read-only. Desktop accepts text-only side questions. Team, sandbox, and Antigravity conversations do not offer `/btw` or the **Ask** selection action.

## Questions and background processes

Grouped OMP questions use labeled tabs that can be visited in any order, including returning from the third question to the first or second. Selections and typed answers survive switching and editing earlier answers. For multi-select questions, **Other** can supplement the selected options. **Submit** sends the whole group once every required question is answered; **Close** cancels the group.

Background work started by the current Agent, including Bash commands and `eval` cells, appears beside the workspace branch above the composer. The active indicator shows a count; opening it lists live and recently completed jobs. Select a job for read-only terminal output in a bottom pane, or **Stop** that job with the neutral borderless square control. Closing output does not stop work.

All native background job types share this list, live output, and cancellation. Foreground-to-background jobs appear when OMP exposes them in the current Agent's snapshot; foreground jobs and other Agents' native jobs are excluded. Stopping the Agent response cancels its running background work and suppresses late completion events. Reconnection restores retained job state and output.

The indicator stays hidden when no process content exists, including fetch failures and disconnections. Errors remain visible if retained process entries are available.

Background ownership is stable as `desktop:<agentId>` across rewind: changing the native transcript ID does not orphan or transfer jobs or retained eval variables.

### Runtime retention and safe unload

After five idle minutes Desktop considers unloading the runtime and rechecks retained conversations every 30 seconds. It keeps history and the conversation record. Running or admitted work, queued or unconfirmed input, pending permissions, background dependencies, and retained variables/resources prevent unload; idle does not mean disposable. The Agent tab menu's **Runtime resources** entry uses a CPU icon and opens the resource inventory and retention reasons. The conversation footer no longer shows runtime-retention status or an expandable retention panel; automatic unload behavior is unchanged.

Read-only commands such as `pwd` and `node --check` no longer keep an idle Team Worker or its parent resident. Desktop preserves changes to variables, functions, directories, shell options, resource limits, explicit command mappings and open file descriptors. Background jobs block unload even when they run entirely inside the shell. Once work finishes and changes are undone, the next idle check can release the runtime.

Resumable Antigravity conversations also unload after five idle minutes. Antigravity Team Workers use a 30-second idle timeout after their work settles; an active assignment or pending approval keeps the process resident. A follow-up resumes the same Worker conversation, preserving its history and assignment context.

The composer keeps the last recorded context percentage and token counts after unload. Opening its details shows **Last context usage** without starting the runtime. Older conversations with no recorded usage show **No data**, not 0%. After restore, the meter keeps the saved reading until the provider reports live context usage.

Browsing an OMP conversation or focusing its input does not start the runtime. When you start typing or paste text into a resumable, unarchived conversation, Desktop prepares the runtime in the background. It sends nothing until you submit. If the runtime is still preparing when you send, the submit waits for that same runtime. Hosts without background preparation still restore on send.

If restoring or waiting for confirmation takes at least 500 ms, a temporary divider at the end of the conversation shows **Restoring conversation…** or **Waiting for message confirmation…**. It clears when the wait ends and never appears for a quick send.

OMP history replay reads the active branch in bounded batches from the native journal's index, including when restoring subagent transcripts. It verifies each record against the captured branch so a concurrent append does not change the replay in progress. This does not alter the model's context or the send confirmation.

New and resumed SDK conversations use the selected SDK manifest to check image-setting support. The daemon does not start a separate version-probe process before launching the conversation runtime. Standalone CLI backends still check their external executable.

You can change the composer workflow while an OMP conversation is unloaded. Desktop saves the selection and its language without starting the runtime and applies the workflow before the next turn. In a loaded conversation, the workflow changes immediately; Plan still cannot be entered or exited during a turn or while a review decision is being resolved.

Explicit resource release permanently discards that resource's variables. Busy or shared resources and resources required by background work cannot be released. Safe unload inventories resources, drains pending persistence, inventories again, then synchronously fences final admission before invoking disposal. The runtime is detached only after provider closure succeeds; an unconfirmed close remains visible and blocks new work and safe unload.

Automatic idle retirement and `agent unload` never cancel or force work. Ordinary `kill_agent` requests acknowledged cancellation first, then applies the same data and variable gates. Explicit `kill_agent({ force: true })` performs controlled recovery of only the target provider runtime, requiring confirmed process exit and host-tool settlement. It discards that runtime's variables, preserves conversation records/history, and does not roll back side effects.

## Conversation organization and history

Open **History** and choose **By time** to see the latest activity across projects, or **By project** to browse projects by name. Conversations within each project stay newest first. Search ranks matches across the selected hosts; clearing the search restores your chosen view. Open a title to return to the conversation. A host that could not supply history is named separately so you can still browse the others.

If the selected conversation belongs to an archived workspace, click **Unarchive** (or **Restore** if the worktree must be rebuilt) once. Desktop keeps showing progress until the conversation is available, even if the workspace appears in the sidebar first. If the workspace is restored but the conversation fails to open, **Retry conversation recovery** retries only the conversation.

Choose **Select**, pick conversations, then confirm **Archive**, **Unarchive**, or **Delete**. **Select all** applies to the loaded results. **Unarchive** counts only archived conversations you can restore independently. It skips active conversations and Team Workers. If some restorations fail, only the failed conversations stay selected for retry.

Sidebar rows always use the conversation title and last-activity time (for example `2h` or `2d`); missing timestamps leave the space blank. The former **Title**, **Diff stats**, and **Last activity** display choices are removed without resetting other settings.

Automatically generated conversation/workspace titles use the interface language resolved when the creation request is sent, including **System** language selection. This requirement overrides the language of the prompt, attachments, and project `metadataGeneration.title.instructions`; technical identifiers such as file paths, commands, package names, and PR/issue numbers keep their original form. Git branch naming is unchanged. Changing the interface language does not rewrite existing titles or user-set names.

Only online hosts contribute project and chat rows. Disconnecting hides cached rows but preserves host profiles, project order, and host filters; reconnecting restores them. See [Remote hosts](../remote-hosts.md) for connection management.

Resuming a reopened conversation displays live output and late-arriving approvals without a wheel-scroll refresh. When already at the bottom, changes to live rows or loaded-message presentation keep the latest content visible. Scrolling upward disengages output following and preserves the reading position.

Older prompts do not reappear after newer replies when the latest history page loads, even if the first prompt is still shown as a temporary message from the draft. If the prompt is outside the loaded page, scroll up to find it in order with the rest of its turn. New messages still awaiting delivery confirmation remain visible.

The chat's left outline excludes prompts sent by another agent through **send_agent_prompt**, while keeping them visible in the transcript. Direct user input, top-level tool input, and self-sent prompts remain eligible. Source metadata survives native-history reloads. Older messages without recorded source metadata remain indexed; Desktop does not guess provenance from their text.

In project grouping, pinned chats stay above unpinned chats. Within each section, task-state order is running, needs input, failed, attention, then done; equal-state chats retain saved order and keyboard shortcuts follow displayed order. Drag pinned conversations to set their saved priority, previewed before release. Manual order persists locally across restarts, project switches, and sidebar collapse/expansion. Reordering does not open the chat or reorder unpinned chats, and is disabled when host or label filters hide part of the pinned list.

Hover a sidebar conversation for **Delete** and **Archive** before its three-dot menu, in both project and status groupings. Delete still asks for confirmation. **Fork** remains in the conversation menu and opens a draft with the source history without changing the source. The right-click and three-dot menus also offer **Copy Agent ID**, which copies that conversation's primary Agent ID, not its workspace ID or the currently selected conversation's ID. It prefers an active primary Agent and can resolve an archived conversation from history. Shortcut clicks do not open, drag, or rename the row. See [Conversation names and navigation](workspaces-files-git.md#conversation-names-and-navigation) for rename behavior.

Selecting a conversation, including its already active sidebar row or tab, marks its completion notification as read. If the connection or initial conversation state is not ready, the acknowledgement waits for it. This also works after runtime unload without activating the provider, and updates other connected clients.

A completion received while you are already viewing the conversation stays visible until you explicitly select it again, focus the composer, send another prompt, or leave the conversation. Permission requests still require a response, and marking attention as read does not change a failed task's lifecycle state. The workspace indicator can remain when another conversation or terminal has finished work to review; **Mark as read** acknowledges all clearable conversation notifications in that workspace.

When grouped by status, right-click **Done** and choose **Mark all as read** to move conversations from **Ready to review** to **Done** within the current sidebar filters. Failed conversations and permission requests are unaffected.

### Import complete provider history

**Import session** in the home screen or sidebar shows available sessions across projects, newest first. From a workspace or draft, it shows only that working directory. Search titles, prompt previews, project paths, or provider names. Combine keywords to narrow the list, then select a session to import it. Filtering searches the displayed catalog without rescanning transcripts; **Refresh** rescans the providers.

The list has no 15-session or recent-candidate cutoff. OMP scans its configured session directory recursively, including nested subagent transcripts. Active sessions already imported into Desktop and internal metadata-generation sessions are excluded; archived Desktop sessions remain eligible for reimport. Listing reads source transcripts without changing them.

### Replay and permanent deletion

OMP `model_usage` records, including background-memory usage, are metadata rather than chat messages. Replay preserves their original JSONL and usage values without an unsupported-record notice; surrounding messages remain visible. Truly unknown record types still produce diagnostics.

Desktop-injected tools distinguish:

| Tool            | Effect                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `cancel_agent`  | Stops a run.                                                                                                                    |
| `archive_agent` | Hides the conversation, retaining history.                                                                                      |
| `kill_agent`    | Requests acknowledged cancellation, then safely unloads an eligible runtime; explicit `force` recovers only its target runtime. |
| `delete_agent`  | Permanently removes the Desktop conversation record and retained timeline.                                                      |

Native `archive_agent` updates connected sidebars without a refresh. A workspace whose conversations are all archived is hidden from the project and status lists, including their keyboard shortcuts, but its workspace record, files, and history remain intact. New empty workspaces and workspaces with another unarchived conversation remain visible. Reopening an archived conversation restores its sidebar entry.

Use `delete_agent({ agentId, confirm: true })` only after explicit user authorization. It supports loaded, archived, and unloaded records without loading a provider session. Results are `deleted` or `not_found`; runtime-close/storage errors are failures, not successful deletions. The caller and its managed ancestors cannot be deleted through this tool.

Connected clients refresh directories and history/search caches after deletion. Project files, deliverables, workspaces, Git worktrees/branches, and provider-owned session files are not deleted: this removes Desktop history, not providers' independent logs.

After a successful deletion, the app drops the conversation's in-memory timeline without waiting for a directory refresh. Queued image previews for that timeline are skipped, and images referenced by other conversations remain protected from garbage collection. Closing the conversation only updates affected tabs and pins.

## Independent agents

Agent-scoped `create_agent` creates a child in the caller's workspace by default. Each workspace can have only one unarchived independent root conversation. For another independent conversation, call `create_workspace`, then `create_agent` with `detached: true` and its returned `workspaceId`. Assigning a child to another worktree keeps its parent relationship and execution workspace; it does not make it an independent conversation.

In the workspace tab bar, **+ → Agent** (Windows/Linux: **Ctrl+Shift+A**; macOS: **Cmd+Shift+A**) opens a blank Agent tab. Sending from that tab starts the workspace's main conversation if it has none. Otherwise it starts a child of the existing main conversation, leaving the main tab and its history intact. The new tab does not switch to Chat mode; **Team** remains available only for top-level conversations. Use a new workspace for a separate main conversation.

Omit `provider` or pass `provider: "omp"` to use the local Desktop host's remembered OMP model and its remembered Thinking option. If there is no remembered model available in the target workspace, the tool uses the configured OMP default instead. An explicit `settings.thinkingOptionId` takes precedence; remembered thinking does not carry to a different model.

To use a specific model for one new child, look up the model with `list_models` and pass `provider: "omp/<model-id>"` to `create_agent`, for example `omp/cursor/gemini-4-hydrogen`. This leaves the [configured built-in worker models](models-and-providers.md#subagent-model-overrides) unchanged. Native `task` uses those settings for ordinary workers; its `model` argument is reserved for `seance` history consults.

Model selection is optional; the permission policy is unchanged. When creating an OMP child from another provider such as Antigravity, pass an explicit OMP permission mode, for example `settings: { modeId: "ask" }`.

For a new or existing OMP conversation with a model that supports Persistent, pass `settings.thinkingOptionId: "persistent"` to `create_agent` or `update_agent`. `create_agent` still needs an `initialPrompt`; `update_agent` changes the thinking selection without starting a turn.

For an OMP goal, set `settings.features.workflow_mode` to `"goal"`. An optional `goal_objective` replaces the initial prompt as the target. `goal_limits` accepts `maxIterations`, `timeBudgetSeconds`, `tokenBudget` (positive integers) and `acceptanceCommand` (a nonempty string). For example, `{"features":{"workflow_mode":"goal","goal_limits":{"maxIterations":8,"acceptanceCommand":"npm test"}}}` uses the initial prompt as the objective. `update_agent` saves an objective and its limits without starting a turn.

A new workspace starts without a conversation. `create_workspace` registers a persistent sidebar workspace and instructs the caller to use `create_agent` with that ID so work appears as the workspace's own conversation; it is not intended for disposable Git operations (`git worktree add` in `bash`). Built-in task subagents retain the caller's workspace: editing another worktree changes its files, but does not relocate the conversation.

For a worktree under the current project, pass `isolation: "worktree"` and the Git checkout's `path`. In an agent session, the caller's project owns the new workspace even if the checkout is a separate repository nested in a non-Git project. To choose a different existing project, pass `projectId` alongside `path`. Set `separateProject: true` instead to use or create a project rooted at the repository. The result includes the owning `projectId` and whether it was newly created (`projectCreated`). Outside an agent session, omitting both ownership options retains checkout-based project selection and may create a project.

Managed children remain in their parent's subagent track, including children in another worktree. Child-only workspaces do not add sidebar conversation rows or automatically open tabs. Opening a child in the same project keeps it with the parent pane while preserving its own working directory and workspace; children in another project open in that project's layout. Detaching restores independent conversation visibility; empty workspaces and workspaces with an active independent root remain visible.

Older workspaces with multiple active roots restore each root as a tab and focus the one needing attention. Their workspace menu can open or archive each root without global history. In a visible workspace, the menu and attention selection also include children owned by that workspace whose parent belongs to another workspace. Archiving retains history. A shared workspace does not isolate concurrent file edits.

`notifyOnFinish: true` can notify the creator when an independent agent finishes, fails, or needs permission without creating a parent relationship. It does not revive an archived creator. Ordinary child agents retain parent-owned notifications, which cease if the child is detached.

Repeated finish subscriptions for the same target, caller, and ownership policy share one notification. Agent-scoped `send_agent_prompt` defaults to no finish notification when reporting to a parent or another managed ancestor, so a parent's completion does not restart finished reporters. Child tasks and independent collaborators still default to notifications; explicit `notifyOnFinish: true` opts in for ancestor reports.

### OMP-native task subagents

Native `task` workers appear in the parent's subagent track as soon as OMP reports them, without waiting for the parent tool result. They are provider children, not independent Desktop conversations. Opening a child shows a read-only transcript with live text, reasoning, tool arguments, and tool output; nested children retain their dotted native IDs.

The collapsed track counts children by state. In the wide popup, each row puts the task (up to two lines) and status on the left, with a role badge and short model name aligned on the right. The compact sheet puts those details below the task instead. Short model names omit provider prefixes and recognized OMP thinking suffixes; the full selector remains in the child's transcript panel.

The parent model supplies a short `title` in the same `task` call that creates each child, including each entry in a batch. Desktop's interface language is captured with the submitted message, including queued messages, and guides only the title; the assignment and agent ID are unchanged. The title is available from the start without a separate generation request. Existing titles are not rewritten; entries without a title still preview the original assignment.

The child's native progress owns its full model selector, including thinking level and fallback changes. Assistant-message metadata is used only until progress reports a model for that run; streaming text cannot toggle the model label between selector and response-model forms. Missing description fields preserve an existing task label rather than replacing it with the full assignment.

An idle child can resume under the same ID. A new native `started` event begins that run; delayed progress or metadata cannot reopen a completed or canceled run. The existing transcript remains available across continuation and reconnection.

Native snapshots and JSONL history restore child transcripts independently of the parent's conversation history. Retained child lists and paged transcripts can also be read while the parent runtime is unloaded. Ordinary reads preserve the timeline epoch; explicit history replacement, such as a session reload or rewind, can replace it and requires a fresh client snapshot.

Reading cold history, focus, attention, or model metadata does not start an SDK host or provider session. Retained snapshots are used when available; dynamic information without a snapshot is explicitly unavailable. Tool-body changes arrive incrementally through `contentVersion` and `revisedEntries`/`revisedRows`, even behind the sequence cursor. An older page cannot roll back a newer revision, and an ordinary tool revision does not reset an `after` history window.

`get_agent_activity` uses the same cold-history reader for unloaded OMP conversations, including archived conversations. It preserves complete projected activities and summary limits without restoring a runtime or appending lifecycle records. Missing or unsupported history reports that inspection is unavailable; reading history never implicitly resumes a conversation. The reported mode comes from retained metadata when no runtime is loaded.

## Schedules

Recurring new-Agent tasks, existing-Agent heartbeats, configuration, controls, persistence, tools, and historical acceptance are documented in the [Schedules plugin guide](https://github.com/iris-cat-dev/omp-plugins/blob/main/schedules/README.md).

## Notifications

Desktop **Settings → Notifications** provides localized permission controls, sound preferences, and a test. Native support is not proof of OS authorization: **Notification settings** opens macOS or Windows preferences where notifications must be allowed.

On Windows, **When I need to choose** and **When a task finishes** independently control system notifications for question cards with options and for successful task completion. Both are on by default, and choices are saved across restarts. Ordinary chat questions do not trigger choice notifications. Waiting for an answer, cancellation, and failure do not trigger completion notifications. These switches do not hide question cards or change tool approval, terminal, test, or mobile push notifications. The existing foreground suppression still applies.

Tests wait for native `show`/`failed` acknowledgement. OS rejection, closure before acknowledgement, or no acknowledgement within ten seconds reports undelivered. An accepted notification can still have its banner suppressed by system Focus or presentation settings.

Notification navigation reveals or adds a conversation in its owning project, preserving that project's other tabs, order, and splits without changing workspace ownership. See [Workspaces, files, and Git](workspaces-files-git.md).
