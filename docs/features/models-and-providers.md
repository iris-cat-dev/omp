# Models and providers

Configure host-scoped providers, select models and reasoning settings, and manage the OMP runtime. Quotas, account balances, and reset actions are covered in [Usage and quotas](usage-and-quotas.md).

## Contents

- [Getting started and host scope](#getting-started-and-host-scope)
- [Custom provider names](#custom-provider-names)
- [Catalog refresh and sign-in](#catalog-refresh-and-sign-in)
- [Frequently used model combinations](#frequently-used-model-combinations)
- [Thinking and Fast settings](#thinking-and-fast-settings)
- [Subagent model overrides](#subagent-model-overrides)
- [Proxy routing](#proxy-routing)
- [Runtime updates](#runtime-updates)

## Getting started and host scope

To connect your first model, choose **Configure models** on the home screen. It opens **Host Settings → Model connections** for the local host when available, otherwise the first configured host. With no configured host, it starts the add-host flow.

**Quick connect** shows OpenAI, Anthropic, DeepSeek, Cursor, Kimi, and GLM when available on the host. For another provider, search by brand or model (for example, **Gemini** for Google), or browse the full directory. If you have a gateway URL, open **Other gateways**.

Use the connection method shown for your host: browser sign-in opens the provider's authorization page, while **Use API key** stores the key with OMP's credentials for that built-in provider.

Use **Model connections** to connect and manage providers. To start a chat, open a new conversation in your project and choose a model in the composer.

For Gemini 4 Neon, Hydrogen, Carbon, or Gemini 3.5 Flash-Lite, open **Google** in **Model connections** and choose either **Sign in with Google (AI Ultra)** (`google-ai-ultra`, browser OAuth with device-bound DPoP credentials billed to your shared monthly Google AI Ultra third-party allowance) or **Google Gemini → Use API key** with a [Gemini API key](https://aistudio.google.com/apikey) (billed to your Google Cloud project, where Neon and Carbon require the paid Gemini API tier). Then select the model and its **Thinking** level in the composer.

AI Ultra sign-in is disabled by default. The OMP host must have `OMP_GOOGLE_AI_ULTRA_CLIENT_ID` and `OMP_GOOGLE_AI_ULTRA_CLIENT_SECRET` set to a fork-owned Google Desktop OAuth client approved for AI Ultra plan access. Restart the host after setting them. The Google Gemini API-key connection does not need these settings.

**Antigravity CLI** is listed separately in **Model connections** and the provider directory. It uses Google's official `agy` on the conversation host (discovering real models via `agy models` without touching OAuth tokens or `models.yml`). Use its entry to check detected models, view installation or `agy acp --login` instructions, and recheck detection, then select its models in the sidebar or conversation model picker. See [Antigravity conversations](conversations.md#antigravity-conversations).

Fresh configurations can list built-in sign-in providers without API keys or custom providers. If OMP exits with `No models available` or `No default model selected`, Desktop retries RPC startup with an internal keyless bootstrap model while preserving existing provider settings and YAML comments. That hidden entry is excluded from provider settings, the YAML editor, and selectable catalogs; it cannot run conversations.

**Add custom provider** treats a missing, empty, comment-only, or explicitly `null` `models.yml` as an empty configuration and initializes a YAML mapping without requiring a manual edit. Existing root settings, providers, models, and comments are preserved. Other scalar/sequence roots, non-object `providers` values, and duplicate provider IDs are rejected without overwriting the file.

Providers, credentials, and model catalogs are shared by all projects and conversations on a host through its active OMP configuration/profile. New conversations and project switches reuse that catalog instead of loading an empty project-specific list. The project working directory determines execution location, not provider scope. Different hosts have separate catalogs.

On touch/compact interfaces, **Settings → Model connections** for the selected host manages models, sign-in accounts, and connection state. App-level **Settings → Chat behavior** holds conversation defaults; host projects and providers remain host-scoped. Relay and pairing controls are under host connections/Connections, not model settings; see [Remote hosts](../remote-hosts.md).

### Official account numbers

Official providers assign OAuth accounts stable, provider-local display numbers. Deleting an account releases its number; the next account takes the smallest free positive number. Other accounts retain numbers through reordering and daemon restarts. Settings, account selectors, and usage cards use these when no name or note exists.

These numbers are separate from OMP's globally increasing credential IDs. Their mapping lives in `agent.db` without renumbering credentials or changing notes, provider configuration, or session references. Disabled credential records stay disabled; a freed display number does not reactivate or reuse a credential.

### Codex plan labels

The sidebar, account choices, usage cards, and ChatGPT image-generation account picker display **Free**, **Plus**, **Pro100**, **Pro200**, and **Pro500**. Native Codex identifiers `prolite`, `pro`, and `promax` map to the three Pro price tiers respectively; `free` and `plus` use their standard capitalization. This is display-only: raw quota/account data stays unchanged, other providers are not relabeled, and unknown plans are preserved rather than guessed. Plan labels do not override the model capability checks for Ultrafast. See [Codex's native plan identifiers](https://github.com/openai/codex/pull/47971) and [OpenAI's plan pricing](https://developers.openai.com/codex/pricing).

## Custom provider names

**Other gateways** asks for the API endpoint and key. The provider name defaults to the hostname. You can rename it without changing its stable internal ID or recreating the connection. Names support Chinese and other languages, spaces, and punctuation.

Settings, model-picker provider groups, and model search use the display name. Renaming refreshes the catalog without changing provider/model IDs, selected models, conversation references, or credentials. Different providers may share a display name; their internal IDs remain distinct.

Names are stored as `providers.<id>.name` in the host's native `models.yml`. For existing entries without a name, **Edit** prefills the old ID so you can replace it without recreating the provider. The editor preserves additional provider/model configuration such as custom headers and model pricing.

Model catalogs prefer an explicit `models.yml` display name, then the registered provider name from the same OMP runtime that loads the models, then the existing provider-ID fallback. Registered names such as **AIME** and **LLMBox** retain their exact capitalization.

In **Other gateways** or **Manage → Edit** for a custom provider, expand **Client identity overrides** to set `User-Agent` and `originator` for OpenAI-compatible inference requests (Responses or Chat Completions). The fields update `providers.<id>.headers` on the selected host without replacing its other headers. Clear either field and save to remove that override. Native Codex requests retain their built-in identity; the **Fetch model list** probe does not use these overrides.

**Fetch model list** tries `/v2/models` first, then `/v1/models` after any failed request, HTTP error, invalid or empty response, or body-decoding failure (including broken gzip). Unversioned API roots retain `/models` as the last fallback. Valid gzip responses remain supported, and successful v2 discovery retains its richer model metadata.

If discovery finds no models, the form offers manual entry and keeps the current model draft. Use the model ID and API format from the gateway's documentation. Context and output limits are under advanced model settings. Each discovery endpoint has a 15-second timeout, and the client allows 60 seconds for the complete fallback chain.

## Catalog refresh and sign-in

Updating OMP, saving provider configuration, or signing in/out refreshes the affected provider's global catalog. Open clients receive the refreshed result, or a terminal unavailable/error state, without reopening a picker or reloading the application.

In provider settings, **Refresh** refreshes provider/account management and asks OMP to fetch the upstream model catalog without waiting for its discovery cache to expire. Ordinary model-list reads still use the cache. If discovery fails, OMP falls back to its last usable catalog or bundled models. The sidebar continues receiving updates from the last-focused, still-mounted workspace while settings is open. Background workspaces cannot replace that source, and closing it removes its controls rather than leaving a stale snapshot.

When a successful provider/account management read finds models missing from the host's cached catalog—for example, after an SDK update invalidates discovery caches—Desktop reloads the full native catalog and pushes it to open model pickers. Unchanged lists do not start another catalog refresh. Explicitly configured replacement catalogs and local-model forwarding retain their own model scope.

Browser OAuth refreshes catalogs as soon as OMP confirms authorization, closes sign-in, and updates signed-in state; **Complete sign-in** need not be pressed again. Providers requesting an OAuth code or redirect URL still accept manual completion. Refresh never changes an existing conversation's selected model.

Signed-in providers reflect active credentials stored by OMP, including API-key login and shared login aliases. Configuration placeholders, environment keys, and external credential availability do not count as signed-in accounts. Sign-out removes OMP's stored credentials only; environment/config keys and external bytedcli grants must be removed at their source.

Provider settings includes sign-in providers even when they have no selectable models. Sidebar groups come only from selectable models, so the lists need not contain the same number of providers. Catalog entries are not removed merely because no stored sign-in account exists; environment credentials, external authentication, and keyless providers remain separate from stored account state.

If a historical conversation's selected model or provider has been removed, choose an available model in the conversation's model picker. Desktop restores the original session directly with that selection instead of trying to start the missing model first, including when a history restore is already failing in parallel. The conversation and its history are retained; catalogs never silently substitute another model. Invalid selections leave the stored model unchanged, and archived conversations must still be unarchived before changing settings.

When OMP offers both Codex sign-in methods, they appear under one Codex provider and share the same account list and models. Browser sign-in is recommended; use device-code sign-in for remote environments or when browser callbacks are unavailable. Either method can add another account.

On OMP Desktop, Codex browser sign-in uses a temporary browser profile. Cancel closes the proxy bridge and removes the temporary profile, including when browser startup is still pending. If the selected host requires a proxy for Codex, the app only opens the authorization page in an isolated browser on that same machine. Web and mobile clients do not fall back to ordinary browsing for a proxied flow. For a remote host with a proxy, use device-code sign-in or sign in from an OMP terminal on that host.

Codex quota requests reuse connections within an account and route, not across accounts. The daemon's shared quota cache retains up to 64 connection pools. An ordinary quota HTTP 403 is a quota error, not an account quarantine; only an explicit account or workspace deactivation can quarantine the matching active credential. A response for a signed-out or replaced credential does not change its profile.

Official Codex OAuth accepts dynamic models only from the dedicated Codex catalog and requires Codex capability metadata per entry. Credentials are never sent to the generic ChatGPT model catalog as a fallback. Temporary failure, invalid JSON, or non-Codex responses preserve the last validated catalog or OMP's built-in models and reasoning options. When upgrading from affected older versions, legacy Codex cache entries whose endpoint/protocol cannot be proven are removed; credentials, other provider caches, and conversation settings are untouched.

If the Codex client version changes and has no validated catalog yet, Desktop can reuse the most recent compatible official catalog for the same OAuth account set until discovery succeeds. A fallback catalog does not count as a fresh result or confirm current model access. Proxy-gateway catalogs and caches from a different account set are not eligible for this cross-version fallback.

### Connection errors in conversations

When a conversation cannot authenticate, Desktop shows a connection notice with a readable reason and next step. Expand **Technical details** to inspect the original error; the conversation's copy action retains that original message.

| Notice or reason                                                                    | Next step                                                                                                            |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Login credential refresh failed** — unsupported country or region                 | Check **Host Settings → Proxy** and ensure the network exit meets the provider's requirements.                       |
| **Login credential refresh failed** — connection timeout or another refresh failure | Check the host's proxy/network connection, then retry.                                                               |
| **Model connection unavailable** — no usable credentials                            | Check sign-in under **Host Settings → Model connections**. If already signed in, check the proxy/network connection. |

Older missing-key messages may have hidden a refresh failure, so Desktop does not guess their cause or claim that the account is signed out. Their original text remains in **Technical details**, including any obsolete database-creation hint. Resolve these errors through connection settings, not by creating or deleting a credentials database.

For a Codex `model_not_found` error that explicitly says the selected model is unsupported by the ChatGPT account, OMP first tries eligible alternate accounts and any configured model fallback. If neither is available, it retries the request up to twice, subject to the normal retry settings. Enhanced workflow is not required. If the error persists, select a model your account supports or switch to an account with access.

## Frequently used model combinations

The conversation model picker shows **Frequently used** above the full model list. Each record stores a model, Thinking level, and Speed together. Select a record to restore all three; Standard, Fast, and Ultrafast remain distinct. Unsupported Thinking or Speed is labeled explicitly.

Each menu visit with a model selection or changed settings records its final confirmed combination once when the picker closes. Simply opening the picker does not increase usage. Records sort by usage count, with most recently used first when counts match. They persist on this device, separately for each host, and are shared by drafts and existing conversations.

The **×** on the right deletes only that combination's record and count; it leaves the current model and settings unchanged. Deleted records stay deleted until the combination is selected or changed again. Search filters both frequently used combinations and the full catalog. Models no longer in the current catalog are hidden from the frequently used section.

The selected combination has the same highlighted background and leading accent bar as the selected model in the full list. The marker does not move the usage count or delete button.

Restoring a draft uses the target model's catalog speed options. An unavailable Thinking level, unsupported speed tier, or rejected update reports a failure without counting it as successful usage or silently downgrading Ultrafast.

## Thinking and Fast settings

Desktop model pickers open above or below their selector according to available space and constrain height so search and the scrollable list stay inside the window. Scroll or search for any available model, including in small windows. The list and its **Thinking**, **Fast**, and **Context window** footer retain opaque theme-matched backing over wallpaper.

The conversation's model picker contains model selection and model settings only, on desktop and compact interfaces. Proxy routing is configured separately in **Host Settings → Proxy** and never occupies the model list or its footer.

Model rows and the composer’s model selector show native model names without provider-name prefixes, repeated provider icons, or empty icon slots. Within a provider group, rows omit redundant provider/model-ID descriptions; cross-provider search retains provider context in secondary text. Provider browsing and provider headers keep their names and identifying icons. Model IDs and provider metadata remain unchanged, including model names or IDs containing slashes. The selected model has a highlighted background and a slim accent bar at the leading edge. Selecting a different model leaves the text and number columns in place.

The conversation's full model list and search results show a brain icon and a model intelligence score beside the context window when the host's OMP catalog provides a score. Desktop rounds it to a whole number and omits both the icon and the number when no score is available. Scores do not affect model ordering, and Thinking and Speed settings do not change the catalog score.

Host-wide Agent launch presets have been removed from model pickers, Host settings, daemon configuration, and Desktop MCP tools. Loading an older configuration ignores `daemon.agentProfiles` while preserving unrelated settings; retired device-local model favorites are ignored without replacing ordinary model, thinking, or feature preferences. OMP's native profiles and terminal profiles are unchanged.

Changing Thinking in an existing conversation updates OMP without restarting. It applies from the next model request, including after a tool call in the same turn, never to generation already in progress. Confirmed changes add a localized inline notice showing the level and effective timing. Failed requests and reselecting the same level add no notice. Notices retain their selected level through history replay and client reload.

Confirmed Fast changes add system notices too. Model switches show the selected model ID only after a conversation has received a user message; selecting a model for a draft adds none. These notices use centered muted text, an information icon, and separator lines, not chat bubbles. They persist in history and are not sent to the model. Failed requests, unchanged settings, and initial preferences produce no switch notices.

Hover **Fast** for its cost explanation, localized in all nine supported locales.

In a new OMP conversation, **Speed** comes from the selected model in the host catalog. Once the catalog is available, the setting is immediately usable on desktop and compact layouts. Switching Thinking, workflow, workspace, or OAuth account does not recheck speed or start an OMP process. Models with no supported speed show an unavailable setting. Older catalogs without a speed declaration can offer basic Fast for known first-party models, but never guess Ultrafast.

Team availability and OAuth account options load separately and do not block speed. A catalog refresh, a completed OMP update, or adding or removing an OAuth account reloads the model declarations. The last usable catalog stays visible during a refresh. If a model cannot use a saved Ultrafast preference, Desktop keeps that choice and restores it when you return to a compatible model.

Starting, resuming, or changing the model of a real conversation uses OMP's runtime capabilities. If the requested tier is unavailable or cannot be confirmed, the session shows a warning and keeps the preference without substituting another tier. Neither the catalog nor runtime confirmation proves account entitlement or guarantees speed.

### OpenAI Ultrafast

For supported models, the model picker and command center offer **Standard**, **Fast**, and **Ultrafast** as available. The catalog reports Ultrafast when the runtime has the native service-tier API and the built-in `/fast ultra` command, and the model supports that tier. Codex requires an advertised `ultrafast` tier; Desktop does not infer it from a model name or subscription label. Other supported providers keep the existing boolean Fast switch.

Existing conversations refresh their speed controls as soon as the native model-discovery update is received, including resumed idle conversations before their first new turn. A same-model change to advertised service tiers updates the native model even when its context window is unchanged. Desktop then rereads native state and publishes the confirmed controls without waiting for a reply to finish, changing the selected speed or thinking, or adding a model-switch notice. Catalog-only Ultrafast metadata never enables the control; model changes and runtime shutdown invalidate delayed readbacks.

Model selectors and the Speed setting distinguish Fast with a single outlined lightning bolt and Ultrafast with a filled front lightning bolt partially overlapping an outlined rear bolt, using the existing yellow icon color. Standard shows no speed badge beside the model name.

Desktop changes the native OpenAI-family service tier through a private authenticated loopback extension and reads it back before confirming the selection. SDK-backed and CLI-backed sessions share this native control plane. Standard clears the override, Fast selects `priority`, and Ultrafast selects `ultrafast`. Changing speed does not send a chat prompt, create a model request, or reduce thinking effort. Model and tier changes are serialized, and a rejected update does not save the requested value or add a success notice.

Existing boolean Fast preferences remain readable. New selections retain their exact tier in conversation defaults and OMP-native profiles. A native Ultrafast session is not downgraded merely because an older preference says Fast is enabled. Unsupported models do not silently turn an Ultrafast preference into ordinary Fast; the saved preference remains available when returning to a capable model. Unrelated native tiers such as Flex are not relabeled as Standard.

OpenAI documents Ultrafast for **GPT-6.2 Astra**, **GPT-6.2 Sol**, **GPT-6 Astra**, and **GPT-6.1 Sol**. **Pro $500** supports both 6.2 models; **Pro $200** supports 6.2 Sol. Eligible Enterprise/Edu workspaces require model access and separate Ultrafast permission. These plan rules do not replace Desktop's native capability checks or verify the selected account's entitlement.

With **ChatGPT sign-in**, Ultrafast consumes included plan usage and extra purchased credits separately, relative to **Standard on the same model**:

| Model                       | Included plan usage | Purchased credits                                                     |
| --------------------------- | ------------------- | --------------------------------------------------------------------- |
| GPT-6.2 Astra / GPT-6.2 Sol | 6×                  | 3× through 2027-02-28 inclusive; 6× from 2027-03-01 (US Pacific time) |
| GPT-6 Astra / GPT-6.1 Sol   | 8×                  | 6×                                                                    |

The model settings panel, subagent settings, and composer tooltip state these model-specific rules and both promotion dates. The command center uses a concise warning that included usage and purchased credits depend on model and date. The web Speed trigger's accessible description references the visible warning; native interfaces retain the same accessibility hint.

**API keys use separate API token billing**, including when used with Codex; ChatGPT multipliers do not apply. For unknown models, third-party providers, or unclear billing methods, check the provider's current rates. The selector requests a tier, not guaranteed account access, capacity, or measured speed. These warnings are localized in all nine locales.

Ordinary **Fast** consumes 6.2 Astra/Sol included usage at **2×**, versus **2.5×** for GPT-6.1 Sol/Terra and GPT-6 Astra/Sol/Luna; purchased credits use **2×**. Desktop's Fast explanation stays qualitative rather than assigning one fixed multiplier to every provider.

Sources: [OpenAI's model-specific speed pricing](https://learn.chatgpt.com/docs/pricing?codex-pricing-speed=ultrafast), [GPT-6.2 plan availability](https://learn.chatgpt.com/docs/whats-new/gpt-62-astra-sol), [Fast and Ultrafast requirements](https://learn.chatgpt.com/docs/agent-configuration/speed), and [Ultrafast API billing](https://developers.openai.com/api/docs/guides/ultrafast-mode).

### Claude Fast mode

Fast supports direct Anthropic **Claude Opus 4.8, Opus 5, and Opus 5.5** using native `set_fast_mode` RPC, `speed: "fast"`, and the `fast-mode-2026-02-01` beta header. It is not approximated with prompts or thinking changes.

Older Opus models, Sonnet, Haiku, third-party Claude providers (including Bedrock, Vertex, and OpenRouter), and runtimes without the RPC report speed selection as unsupported. Switching models rereads the runtime's per-family state before applying saved preference. New/resumed conversations use the same feature preference as the OpenAI Fast switch; without a preference, Desktop does not enable it automatically.

Fast costs more and requires Anthropic fast-mode access. Claude subscribers need usage credits; it is not included in subscription limits. The switch requests Fast, not guaranteed eligibility or speed: OMP and Anthropic manage rejection, capacity, and fallback. See [Anthropic availability and pricing](https://platform.claude.com/docs/en/build-with-claude/fast-mode) and [Claude subscription requirements](https://code.claude.com/docs/en/fast-mode#requirements).

## Subagent model overrides

In **Host Settings → OMP subagents**, enable **Override built-in subagent models** and select each built-in agent's model. The host catalog supplies the supported **Thinking** and speed options without a separate speed probe. The speed row reports unavailable options while retaining saved tiers. The selector can offer **OMP default**, **Standard**, **Fast**, and **Ultrafast**, limited to the host's advertised options; hosts with two-state Fast support keep the Fast switch. **OMP default** leaves native thinking/service-tier policy unchanged, and a manually configured tier is displayed rather than interpreted as explicit Fast-off. Fast and Ultrafast may increase usage costs; model capability does not guarantee account eligibility.

Changes are saved in OMP's user configuration and apply to newly spawned task/eval subagents, even from an already running conversation, not existing children. Thinking uses native selector suffixes such as `provider/model:high`; Standard, Fast, and Ultrafast write `none`, `priority`, and `ultrafast` respectively to that agent's `task.agentServiceTierOverrides`. Choosing **OMP default** removes only that agent's tier override. Editing the model or thinking alone preserves its existing tier.

Choosing inheritance clears the agent's model and speed overrides. Disabling the section removes the model mapping and bundled agents' speed overrides while preserving custom agents' tiers and unrelated settings.

## Proxy routing

In **Host Settings → Proxy**, turn on **Enable network proxy**, choose **Use a proxy** under **Default connection**, paste your HTTP(S) proxy address, and select **Save changes**. Addresses are hidden by default because they can contain credentials. Use **Show** to check the address before saving.

Only one provider needs a proxy? Leave the default on **Connect directly**, then set that provider to **Use a proxy** under **Advanced settings**. Choose **Use default** to remove a provider override. Use **Always connect directly to** to list hosts that should bypass the proxy, separated by commas.

Existing per-conversation policies remain persisted and are restored automatically. Host settings do not replace those policies.

For OMP model connections, saving a policy applies it to subsequent requests without restarting the conversation or daemon. In-flight requests finish on their existing connection; a reused Codex WebSocket reconnects for its next response when routing changes. Turning the policy off preserves configured addresses but sends requests directly. An omitted provider route uses the policy's default; an omitted default means direct.

OMP provider routes cover model HTTP/WebSocket traffic, OAuth login/refresh, provider usage and model discovery, remote compaction, and provider media/judgment requests. Host-level usage cards and runtime downloads use the host policy. Ordinary OMP tool/MCP fetches, local/private/metadata destinations, and explicit bypass rules stay direct. `PI_PROXY`, provider-specific proxy variables, and standard proxy environment variables no longer select OMP routes.

Under **Advanced settings → Antigravity CLI**, choose **Use default**, **Connect directly**, or **Use a proxy** with a separate address. Turning off **Enable network proxy** stops applying Desktop's saved proxy address without clearing it, leaving `agy` to inherit the host environment like standalone `agy` (and falling back to the OS system proxy on Windows/macOS when no proxy environment variable is set); choose **Connect directly** while network proxy is enabled to clear inherited proxy environment variables and force direct connections. Desktop applies the choice and bypass rules when it next starts `agy` on that host, recycles idle durable sessions whose policy changed (reconnecting automatically if they have no loaded models), and applies the change after an active turn completes. `agy` launched separately from a terminal—including `agy acp --login`—does not use Desktop settings. Commands started by Antigravity can inherit the proxy environment from `agy`.

Upgrades discard the retired `agents.providers.omp.params.proxyEnabled` setting before provider startup, including for custom providers extending OMP. Other parameters and explicit `proxyPolicy` settings remain intact; saving the configuration removes the retired key from disk. The old toggle and proxy environment variables are not converted into a policy: configure **Host Settings → Proxy** to enable routing.

Only HTTP(S) proxy URLs without paths, queries, or fragments are accepted; SOCKS is not supported. Broker-delegated OAuth refresh sends the effective policy to the broker, which must run the updated refresh endpoint and be able to reach that proxy. A desktop-only loopback proxy cannot route refreshes performed on a remote broker.

## Runtime updates

**Host Settings → Agents** reports the version, source, and package path of the SDK used for Agent sessions. Desktop-managed runtimes are updated through the whole application; SDK mode does not offer standalone CLI installation or binary replacement.

Reading a cold conversation's model metadata, focus, attention, or history does not wake its SDK runtime. Desktop uses retained conversation metadata; dynamic state with no snapshot is explicitly unavailable rather than resuming a provider to fill it in. Draft speed comes from the model catalog. Sending work or explicitly changing runtime settings remains a separate action.

The Agent tab menu's **Runtime resources** entry displays actual resource inventory and resource-retention reasons in a separate sheet, without a runtime-status notice or expandable panel below the conversation. Safe idle unload is considered after five minutes and rechecked every 30 seconds, preserving active/admitted work, unconfirmed input, permissions, background dependencies, and variables. Explicit release of an eligible resource discards its variables; busy, shared, or background-dependent resources refuse release. Unload keeps conversation history and does not imply deletion or a measured physical-memory reduction.

Standalone servers can explicitly select an external CLI backend. Its runtime update checks, checksum requests, downloads, and redirects use the enabled host proxy policy; cancellation, SHA-256 verification, and staged replacement remain unchanged.

Standard Apple Silicon macOS and Windows x64 applications include the SDK and embedded Node, without a system Node, Bun, or OMP installation. Legacy CLI-bound private packages and no-OMP installer variants are no longer built. See [Packaging](../packaging.md) and [Development](../development.md).
