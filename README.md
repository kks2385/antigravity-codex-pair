# Codex App Bridge

[简体中文](README.zh-CN.md) · [Releases](https://github.com/kks2385/codex-app-bridge/releases) · [Changelog](CHANGELOG.md) · [MIT](LICENSE)

**Version 2.0.0** connects Antigravity Desktop and local Codex in both directions. From Antigravity, start a Codex task, open its persistent thread in the Codex app, and follow progress in the console. From Codex, delegate to an Antigravity Desktop conversation and continue on that conversation. Each product keeps its own history. The initiating agent coordinates subsequent turns.

The plugin uses Node.js built-ins and Codex `app-server` over stdio. The optional reverse bridge uses the Antigravity Desktop sidecar and bundled `agentapi`. No npm install or frontend build is required for this repository.

## Install or upgrade

You need Antigravity Desktop with plugin support, Node.js 18 or later (20+ recommended), and a signed-in local Codex CLI (`@openai/codex`). Git is required for drafts. The console requires a host advertising MCP Apps support. Opening native links requires a registered Codex Desktop URL handler.

1. Download `codex-app-bridge-2.0.0.zip` from [GitHub Releases](https://github.com/kks2385/codex-app-bridge/releases) or build it from source. Create a `codex-app-bridge` directory under `~/.gemini/config/plugins/`. On Windows the parent is `%USERPROFILE%\.gemini\config\plugins\`.
2. Extract the contents so `plugin.json` is directly inside `codex-app-bridge`. Alternatively, clone [the repository](https://github.com/kks2385/codex-app-bridge) into that directory. For upgrades, finish active jobs first and preserve existing plugin data, especially drafts and recovery files.
3. Enable the plugin in **Customizations / Plugins** and reload Antigravity. From the plugin directory run the following checks.

```sh
node scripts/codex-app-mcp.mjs --version
node scripts/codex-app-mcp.mjs --doctor
node scripts/codex-app-mcp.mjs --doctor --json
```

The doctor checks CLI resolution, the app-server handshake, defaults and model availability. If a GUI launch cannot find Codex, set `CODEX_JS_PATH` to the CLI JavaScript entry point or `CODEX_BIN_PATH` to its executable in the host environment.

**Upgrading from v1** preserves saved workflow choices. The bridge reads the v1 file with advanced defaults and saves schema version 2 on the next update. Only `codex_app_wait` runs in the background. Use `codex_app_control(action="cancel")` for cancellation. The default lock policy now asks before forking. Read the [v2 migration notes](CHANGELOG.md) if you have custom rules.

## First run and console

Ask Antigravity to “Review my uncommitted changes with Codex and give me the link as soon as it starts.” For a one-off read-only question you can request an ephemeral thread, which has no Desktop link.

Open **Codex App Bridge** in the side pane **+** menu or sidebar, or ask “Open the Codex App Bridge console.” The panel first shows local state. It requests live diagnostics, the default model, quota windows, reset times and credits asynchronously. A dash means the account or server did not report a value. **Refresh** requests current data.

- **Choose per task** asks for model, speed and effort once per new task and shows a usage receipt. **Standard defaults** uses local Codex settings and shows the receipt. **Minimal defaults** uses the same settings and hides it. All three ask before writes. Changing a checkbox highlights the matching preset or shows **Custom**.
- **Running & recent tasks** updates about every two seconds while visible and active. It slows down when idle and stops polling while hidden. Use **Open in Codex App** or **Copy link**. A selectable link appears if the clipboard is unavailable. The OS handler accepts only a known persistent bridge thread.
- Use **Steer** to clarify an ordinary running turn. **Cancel** requires a second click. Closing the panel leaves tasks running. A separate sidebar process can see job summaries. Return to the initiating chat to control a job owned by another process.
- **Advanced settings** controls reasoning summary, output verbosity, web search, writer locks, draft isolation, timeouts and reverse registration. Select **Inherit Codex default** to clear a model option. Preset changes preserve advanced settings.

## How tasks run

The agent starts a task in the foreground. With `wait_seconds` omitted, the launch returns at the handshake or after a 15-second startup window. A persistent job gets a `deep_link` only once its actual thread is confirmed. The agent immediately posts the returned link in chat, for example [Open in Codex App](codex://threads/01900000-0000-7000-8000-000000000001). The ID here is synthetic.

For a still-active job, the agent calls `codex_app_wait(job_id=…)` once without a time window and ends its turn. The host delivers the final result. A slow startup may return `starting` before the thread ID exists. Use the foreground jobs query to check it. Never launch a duplicate to obtain a link. A `client_request_key` can recover the same launch in the same process when retried with identical execution arguments.

The first unbounded waiter owns cancellation by default. If the host cancels that request, the bridge interrupts its job. For observation use `inspect` or `cancel_on_abort=false`. An explicit `wait_seconds` requests a bounded wait, with zero returning immediately. The host can still schedule that tool in the background. Default deadlines are 43,200 seconds total and 1,200 seconds idle. Configurable ranges are 10–43,200 and 60–7,200 seconds respectively. Steering does not extend the total deadline.

### When Desktop holds the writer lock

A `locked` response means no turn started. Desktop can retain the writer after you change tabs. Choose **Retry the same conversation** (`fork_policy="never"`), or **Fork and continue** (`"force"` with the returned `last_turn_id` when available). Follow the new link after a fork. The bridge attempts to archive a superseded bridge-owned original after success. A pending archive can retry on later job finalizations if the source remains idle and unchanged. Displaying the console never initiates an archive.

The saved policy is `prompt`, `never_fork` or `auto_fork_and_archive`. Per-call choices are `inherit`, `never`, `on_lock` and `force`. The deprecated `fork_on_lock` boolean still works alone. A `busy` response means an existing operation or cleanup is occupying the resource.

## Tools and permissions

Non-UI clients see nine forward tools. When a client negotiates the MCP Apps or Antigravity UI extension, it also gets `codex_app_console`. Pass `{}` to launch the panel. The bundled resource is `ui://codex-app-bridge/console.html`.

| Tool | Use |
| --- | --- |
| `codex_app_start` | Start a task with `prompt`, a working directory and an optional title. |
| `codex_app_continue` | Continue an existing `thread_id`, inheriting its draft binding. |
| `codex_app_wait` | Collect the terminal result by `job_id`. |
| `codex_app_control` | Send a `steer` prompt to the active turn or `cancel` the job. |
| `codex_app_review` | Start an independent native inline review on a new thread, an existing thread or a draft. |
| `codex_app_revert` | Preview and confirm removal of the latest conversation turn. |
| `codex_app_draft` | List drafts, view a diff, apply or discard. |
| `codex_app_inspect` | Read `jobs`, `doctor`, `reverse_status`, `reverse_models`, `models`, `rate_limits`, `threads` or `thread_read`. |
| `codex_app_preferences` | Get, set or reset preferences, or enable and disable reverse registration. |

Launch defaults are `sandbox="read-only"` and `approval_policy="never"`. The headless bridge declines interactive approvals. Write tasks require explicit `sandbox="workspace-write"`. Workflow confirmation guides the agent. Turning it off does not change the sandbox. A compact receipt separates turn, last call and thread token usage where available and includes quota and credits.

Native review accepts `uncommitted`, `base_branch` with `branch`, `commit` with `sha` and optional `title`, or `custom` with `instructions`. The reviewer starts with fresh context. Use ordinary continuation for a discussion that depends on earlier messages.

**Revert changes conversation history only. Files on disk stay exactly as they are.** Preview on an idle, persistent, paginated thread. After explicit approval confirm the exact `target_turn_id`. If the latest turn changed, request a new preview.

## Isolated Git drafts

Isolation is off by default. Request `draft_workspace=true` for a task or enable `auto_on_write`. When isolation is requested, an unsuitable repository stops the launch. The bridge requires an existing commit, a normal index and no merge, rebase or similar operation in progress. Sparse checkouts, submodules, links and unsupported file types are rejected. The total visible snapshot is limited to 50 MiB.

1. The bridge creates a private Git repository in `PLUGIN_DATA/drafts/<draft_id>/repo`. Its baseline includes the visible staged and unstaged edits, tracked deletions and non-ignored untracked files. It preserves a subdirectory working location. Keep secrets out of included files.
2. Continue with the same thread or use its `draft_id`. View the **full draft diff** before integration. It includes new files and changes committed inside the draft. An uncommitted-only review may miss those commits.
3. **Apply changes** previews the current diff and asks for a second click. The bridge rechecks the snapshot and the original bytes of affected paths, saves recovery copies and applies the patch to the working tree, preserving the source index. It creates no commit on your branch.
4. If the source changed, keep the draft and patch and resolve the overlap. A changed draft requires a fresh preview. Check any recovery path before further edits. Ignored artifacts or draft history can require manual cleanup. **Discard** removes the managed draft, including its recovery files, after confirmation. Never discard a recovery copy you still need.

## Optional reverse bridge

1. In **Advanced settings**, confirm **Enable in Codex config.toml**. This adds a marked `mcp_servers.antigravity_bridge` block in `CODEX_HOME/config.toml` (default `~/.codex/config.toml`). A conflicting or modified block requires inspection. The bridge preserves surrounding configuration.
2. In Antigravity Desktop open **Automations / Sidecars** (`sidecar://dashboard`) and enable **Codex Reverse Bridge**. Reload the Codex client to pick up the MCP configuration.
3. Start with `antigravity_start`. Only `prompt` is required. Use `antigravity_wait` with the returned `job_id` and `antigravity_continue` with the same `conversation_id` for later turns.

| Task | How Desktop selects the workspace |
|---|---|
| General discussion or writing | Omit `cwd` and `project_id` to request a standalone conversation. |
| Work in a folder | Pass an existing absolute `cwd`. The deepest registered ordinary or Git folder wins, including roots in multi-folder projects. With no match or a missing registry, the bridge requests a standalone conversation and reports the fallback in `notices`. |
| Work that requires project files | Set `require_project: true` to stop before sending the prompt if no project matches. A standalone conversation has no project workspace. |
| Select a project | Use `antigravity_inspect(action="projects")` with an optional `cwd` filter, then pass `project_id` to start. The list excludes internal sidecars and reports skipped files and resources. Unknown IDs, conflicting paths and ambiguous matches require correction or explicit selection. |

Check `conversation_scope`, `project_id`, `project_matched` and `project_resolution` before relying on workspace access.

`antigravity_inspect` also supports `status` and `conversations`. If Desktop shortens the final answer in its compact log, the bridge looks up the same step in the same turn of the full log. Replies over 200,000 characters return `reply_truncated: true`. If delivery is uncertain, the next continue checks Desktop and the previous turn before sending a new message. It returns `busy` if completion cannot be established and never automatically resends the previous prompt.

`antigravity_control(action="cancel")` stops waiting. Stop a turn already submitted to Desktop in Antigravity itself.

### Choosing a Desktop model

In **Advanced settings → Reverse bridge**, select a default for new conversations. **Automatic (no specific model)** saves `advanced.reverse_model: null`. The bridge sends `pro` for Desktop to route independently of the current Desktop picker. An explicit `model` overrides the saved choice. Continuing a conversation leaves its Desktop settings unchanged.

The main list includes Gemini 4 Neon, Carbon, Hydrogen, Claude Opus 5.5 and Sonnet 5.5. A new ID earns **Bridge verified** only when the first reply in a new conversation reports the exact requested ID. **Show enterprise and other reference models** expands additional candidates, Orchestrator and other discoveries locally. Account access depends on plan and administrator settings. See the [model guide](https://antigravity.google/docs/models.md) and [enterprise model identifiers and levels](https://antigravity.google/docs/business/models/).

| `antigravity_start` arguments | Request to Desktop |
|---|---|
| `"model": "Neon 超高"` or `"model": "Neon", "effort": "extra"` | `gemini-4-neon-xhigh` |
| `"model": "Carbon high"` | `gemini-4-carbon-high`. Carbon lists low, medium and high. |
| `"model": "Claude Opus 5.5"` | `claude-opus-5-5-medium`. A notice identifies the catalog default. |
| `"model": "Sonnet", "effort": "high"` | `claude-sonnet-5-5-high` |
| Only `"effort": "low"` | Switches within the saved family. Specify a family if automatic routing is selected. |

The tested Desktop installation listed `low`, `medium` and `high` for Claude Opus 5.5 and Sonnet 5.5. The bundled catalog offers those three levels and defaults to `medium`. The resolver and console support Max (`max`) separately from Extra (`xhigh`) for families that list it.

Put the requested name in `model` and optional thinking level in `effort`. The resolver ignores prompt text. An ambiguous name returns `ambiguous_model` and candidates. For a new family, refresh or supply a full ID without `effort`. The API also accepts `pro`, `flash` and `flash_lite` alone. An explicit model or effort rejection from Desktop may return `suggested_models`. The bridge never retries or substitutes automatically.

`antigravity_wait` reports `model_requested`, the raw final `model_reported` and distinct `models_observed`. The initial `model_source` (`explicit`, `console_default`, `server_auto`) and `effort_source` (`explicit`, `console_default`, `catalog_default` or `null`) persist across follow-ups. Check `model_match_status` for `exact`, `mismatch`, `auto_routed` or `unreported`. The corresponding `model_match` values are true, false, null and null. Even for answers recovered from the full transcript, `usage` reports only the final step’s available `input_tokens`, `cache_read_tokens` and `output_tokens`.

### Refreshing model candidates

- `antigravity_inspect(action="models")` returns common and newly verified models by default. Add `include_reference: true` for the full list. The console reads both groups via `codex_app_inspect(action="reverse_models")` even when the sidecar is offline. Opening the pane and starting tasks use local data only for model selection.
- `refresh: true` requests the [repository catalog](https://github.com/kks2385/codex-app-bridge/blob/main/catalog/reverse-models.json) and runs `agy --output-format json models` if installed. Each has a five-second timeout. Valid snapshots go into `reverse-catalog.json`. The highest compatible revision wins. If GitHub Raw is unreachable the previous snapshot or bundled catalog remains available. Maintainers can set `CODEX_BRIDGE_MODELS_CATALOG_URL` to a trusted HTTPS copy.
- `scan_history: true` reads up to 128 KiB from the end of each of the 30 most recently modified compact Desktop logs. Only model IDs and timestamps from history go into `reverse-models.json`. Older confirmations count as observations. Internal routes stay out of the picker and name matching.
- **Refresh models** requests both options. CLI and Desktop accounts may differ. Only Desktop executes reverse conversations.

Equivalent registration commands from the installed plugin directory are shown below. Enabling or disabling changes the managed block. Disabling the sidecar is a separate Desktop action.

```sh
node scripts/codex-app-mcp.mjs --reverse-status --json
node scripts/codex-app-mcp.mjs --enable-reverse
node scripts/codex-app-mcp.mjs --disable-reverse
```

The sidecar uses a bearer-authenticated loopback listener and reads the matching Desktop transcript. There is no separate `agy` fallback. A turn marked `[Codex Reverse Delegation]` should answer directly without delegating back. Forward Codex children suppress reverse tools. Independent chats remain separate.

## Local state and troubleshooting

Keep `PLUGIN_DATA` private. It contains preferences, ownership records, drafts, reverse conversation metadata and a daemon connection file with a local token. `jobs-snapshot.json` shares bounded job metadata such as titles, activity, IDs and owner PIDs. It excludes task prompts, replies and request keys. Completed jobs normally remain available for 30 minutes in the owner process. After a restart use `thread_read` for persistent history. Job controls and full results depend on the original process.

If the pane is missing, check plugin activation and MCP Apps support. If a link fails, copy it and check the Codex Desktop URL handler. For reverse connection issues, check sidecar status, project registration and the Desktop installation. A working forward bridge does not require reverse registration.

## Development

Run from the source checkout with Node.js and Git. Tests use disposable repositories, mock Codex, a simulated Desktop service and an opener stub. The archive includes runtime scripts, sidecar, console, examples, docs and license. It excludes tests, build scripts and local state.

```sh
node --test
node scripts/pack-release.mjs --check
```

The repository workflow checks four public sources every Monday and Thursday at 02:17 UTC and supports manual runs. It maintains one marked issue for review. Maintainers update the catalog and increment `revision` after review. Run `node scripts/check-reverse-models.mjs` in the source checkout for a read-only report. The archive excludes the checker and workflow.

The release check reads back `dist/codex-app-bridge-2.0.0.zip` and verifies its entries, content, CRC32, manifests and privacy checks. See the [workflow example](examples/pm-codex-workflow.md) and [agent rules](rules/AGENTS.md).
