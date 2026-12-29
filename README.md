# Antigravity × Codex Pair

[![Latest Release](https://img.shields.io/github/v/release/kks2385/antigravity-codex-pair?label=Release)](https://github.com/kks2385/antigravity-codex-pair/releases/latest)
[![Total Downloads](https://img.shields.io/github/downloads/kks2385/antigravity-codex-pair/total?label=Downloads&color=brightgreen)](https://github.com/kks2385/antigravity-codex-pair/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/kks2385/antigravity-codex-pair/ci.yml?branch=main&label=CI)](https://github.com/kks2385/antigravity-codex-pair/actions/workflows/ci.yml)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

[简体中文](README.zh-CN.md) · [Recommended Workflow](examples/pm-codex-workflow.md) · [Install](#install-or-upgrade) · [Releases](https://github.com/kks2385/antigravity-codex-pair/releases) · [Changelog](CHANGELOG.md) · [MITNC-1.0](LICENSE)

> **Codex Pair** (`codex-pair` · v2.4.0) — A bidirectional bridge between Antigravity and Codex: delegate tasks from Antigravity with a read-only **Codex Live** side pane, mid-turn steering, Desktop thread links in final reports, and isolated Git draft diffs, or start and continue Antigravity Desktop conversations from Codex.

![Antigravity × Codex Pair end-to-end workflow: casual request, Antigravity scoping and dispatch, Codex Live side pane, and verified offline dashboard output](https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/docs/media/workflow-en.png)

## Core capabilities

1. **Native progress side pane & Desktop thread links**. When Codex Live is online, the agent shares its read-only side pane for active persistent tasks. Follow prompts, plans, reasoning summaries, commands and replies without taking a Desktop writer lock. Use **Steer** during a turn. The agent shares the `codex://threads/…` link in the final report or earlier on request.
2. **Isolated Git drafts**: Optionally edit in a private Git copy that preserves visible uncommitted work and non-ignored files, review the syntax-colored full diff, verify conflicts, and apply exact reviewed bytes without touching your staging area or creating extra commits.
3. **Two-way Desktop collaboration**: Delegate from Antigravity to Codex, or start and continue Antigravity Desktop conversations from Codex with built-in recursion safeguards and native history on both sides.
4. **Built-in bilingual MCP App console**: Monitor Codex health, Codex quota remaining, running tasks, and pending drafts in one pane with three self-describing workflow cards and advanced controls (shared language, live order, and up to 20 concurrent tasks) with zero external dependencies.

![Codex Pair bilingual console, syntax-colored isolated Git draft diff, and dark Codex Live side pane](https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/docs/media/console-live-en.png)

## A recommended workflow

The plugin does not enforce a single style of work. One pattern the author uses regularly is letting **Antigravity** clarify rough requirements, scope changes, and present readable summaries, while **Codex** handles deep codebase analysis, multi-file edits, and edge-case testing—paired with Codex Live progress, isolated draft diffs, and Desktop thread links for review.

See [Recommended Workflow for Antigravity × Codex Pair](examples/pm-codex-workflow.md) for a walkthrough and an optional rules snippet.

<details>
<summary>More capabilities: per-task model tiers, image attachments, native code review, history-only revert, receipts & self-updating catalog</summary>

- **Per-task tiers & image attachments**: Choose model, speed tier (`default`, `priority`, `ultrafast`), reasoning effort, and up to 8 local images per task; supports up to 12-hour background waits and ephemeral vs. persistent thread routing.
- **Native code review & history-only revert**: Run fresh-context inline reviews (`uncommitted`, `base_branch`, `commit`, `custom`) and preview/confirm reverting the latest turn (**conversation history only—files on disk stay untouched**).
- **Structured usage receipts**: Separates turn, last-call, and thread-cumulative tokens, cache-hit rate, remaining quota, and reset times.
- **Self-updating reverse model catalog**: Request Antigravity Desktop models in English or Chinese (`Neon Extra`, `Claude Opus 5.5 High`), auto-match single/multi-root projects, and refresh the catalog on demand.
- **Zero-dependency & cross-platform**: Built strictly on Node.js built-ins across Windows, macOS, and Linux version managers with `--doctor` diagnostics.

</details>

---

## Install or upgrade

Let active jobs finish before upgrading. If you use v2.2.x, follow the [migration steps](#upgrading-from-v22x) below before installing v2.4.0.

**Antigravity CLI** users can install directly from the GitHub repository.

```sh
agy plugin install https://github.com/kks2385/antigravity-codex-pair
```

**One-line install or upgrade** scripts run from `main` and download the ZIP attached to the latest GitHub Release. Choose the command for your platform.

**Windows · PowerShell 5.1 or 7+** · [Review install.ps1](https://github.com/kks2385/antigravity-codex-pair/blob/main/scripts/install.ps1)

```powershell
& ([scriptblock]::Create((Invoke-RestMethod -UseBasicParsing -ErrorAction Stop -Uri 'https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/scripts/install.ps1')))
```

If Windows blocks a rename because the plugin directory is in use, the script backs up the directory and updates files in place. If a file is locked, disable Codex Pair in Antigravity or close Antigravity, then retry.

**macOS / Linux · sh or bash, curl and Python 3** · [Review install.sh](https://github.com/kks2385/antigravity-codex-pair/blob/main/scripts/install.sh)

```sh
script=$(curl -fsSL https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/scripts/install.sh) && sh -c "$script"
```

The installer checks the ZIP and root `plugin.json` in a temporary directory, backs up the current installation and attempts to restore it if the update fails. It only replaces a nonempty directory if its manifest identifies Codex Pair. Save any local edits to plugin files before upgrading. The installer leaves `PLUGIN_DATA`, drafts and older plugins in place. Enable **Codex Pair** in **Customizations / Plugins** and reload Antigravity.

To choose a version or install offline, save the script locally and pass these options to `.\install.ps1` or `sh install.sh`. A local ZIP takes precedence over the version. Use only trusted ZIPs.

| Option | PowerShell | macOS / Linux |
|---|---|---|
| Release tag | `-Version v2.4.0` | `--version v2.4.0` |
| Plugin directory | `-InstallDir PATH` | `--dir PATH` |
| Local ZIP | `-ZipPath FILE` | `--zip FILE` |
| Skip version and health checks | `-SkipDoctor` | `--skip-doctor` |

For offline tests, set `CODEX_PAIR_RELEASES_API` to the local server's releases endpoint, such as `http://127.0.0.1:8080/releases`. The installer appends `/latest` or `/tags/<version>`.

To **install manually**, back up any existing installation and download `codex-pair-2.4.0.zip` from [GitHub Releases](https://github.com/kks2385/antigravity-codex-pair/releases). Extract it into the default plugin directory, `~/.gemini/config/plugins/codex-pair` (`%USERPROFILE%\.gemini\config\plugins\codex-pair` on Windows). Make sure `plugin.json` is directly inside that directory. Enable the plugin and reload Antigravity.

**Running Codex Pair** requires Antigravity Desktop with plugin support, Node.js 18 or later (20+ recommended), and a signed-in local Codex CLI (`@openai/codex`). Git is required for isolated drafts. The console requires MCP Apps support and native deep links require a registered Codex Desktop URL handler.

With Node.js available the installer runs the first two commands below. If a check fails, the installation stays in place. Review the output, check your Codex CLI sign-in and rerun the checks from the plugin directory. The third command returns JSON.

```sh
node scripts/codex-app-mcp.mjs --version
node scripts/codex-app-mcp.mjs --doctor
node scripts/codex-app-mcp.mjs --doctor --json
```

If a GUI launch cannot locate Codex, set `CODEX_JS_PATH` to the CLI JavaScript entry point or `CODEX_BIN_PATH` to its executable in the host environment.

### Upgrading from v2.2.x

The plugin ID changed from `antigravity-codex-pair` to `codex-pair` in v2.3.0. Antigravity treats them as separate plugins even though both display **Codex Pair**.

1. Use the old plugin to apply or save pending Git drafts. Keep its installation and data directories until you have verified the upgrade. The new plugin uses `~/.gemini/antigravity/plugin_data/codex-pair` by default and does not import old drafts or preferences.
2. If you enabled reverse access, run `node scripts/codex-app-mcp.mjs --disable-reverse` in the old `antigravity-codex-pair` directory. The new plugin detects the old registration and leaves it intact.
3. Disable the old plugin, install v2.4.0 using one of the methods above, enable `codex-pair` under **Customizations / Plugins** and reload Antigravity. Check your preferences in the new console.
4. To restore reverse access, run `node scripts/codex-app-mcp.mjs --enable-reverse` in the new `codex-pair` directory, enable **Codex Reverse Bridge** under **Automations / Sidecars** and reload Codex.

### Earlier versions

**Upgrading from `antigravity-codex-bridge` v2.1.x or `codex-app-bridge` v2.0.0** — Apply or save pending draft changes with the old plugin first. If you use the reverse bridge, run `node scripts/codex-app-mcp.mjs --disable-reverse` in the old plugin directory. Install `codex-pair`, disable the old plugin and enable the new one, then reload Antigravity. To restore reverse access, run `node scripts/codex-app-mcp.mjs --enable-reverse` in the new directory and reload Codex.

**Upgrading from v1.0.0**: Existing workflow choices are preserved and upgraded with v2 advanced defaults on the next save. Three breaking protocol changes apply: only `codex_app_wait` runs in the background; `codex_app_cancel` is replaced by `codex_app_control(action="cancel")`; and writer-lock conflicts prompt before forking by default. See [CHANGELOG.md](CHANGELOG.md) for migration notes.

---

## Quick start and console

Once installed, prompt Antigravity directly in plain language:

- “Have Codex review my uncommitted changes and show Codex Live while it runs.”
- “Ask Codex to refactor this module in an isolated Git draft and show me the full diff before applying.”
- “Open the Codex Pair console.”

You can also open **Codex Pair** from the sidebar or side pane **+** menu. The console renders local state immediately, then loads live diagnostics, default model, quota windows, reset times and credits asynchronously (`—` indicates an unreported value; click **Refresh** to reload):

- **Workflow**: Three cards display each preset’s behavior upfront — **Choose per task** (ask for model, speed and effort per new task with usage receipt), **Standard defaults** (inherit Codex defaults with receipt), and **Minimal defaults** (inherit Codex defaults without receipt). All three default to **Confirm before writes**. Adjusting checkboxes highlights the matching preset or shows **Custom**; switching presets preserves advanced settings.
- **Running & recent tasks**: Polls every ~2 seconds while visible and active, slows when idle, and pauses when hidden. Supports **Open in Codex App**, **Copy link** (with selectable text fallback), **Steer** on ordinary running turns, and two-click **Cancel**. Closing the pane leaves jobs running; a separate sidebar process still shows job summaries, while control actions belong to the originating chat.
- **Draft workspaces**: Lists active drafts and changed file counts, with diff preview and two-click apply or discard.
- **Advanced settings** is collapsed by default. **Interface** sets the shared display language for both the console and Codex Live (auto by default, or fixed to `zh-CN` / `en`) and the Codex Live activity order (chronological by default, with newest-first optional). **Output & search** controls reasoning summaries, response verbosity and web search. Choose **Inherit Codex default** to clear an override. **Collaboration & timeouts** covers Codex questions, busy sessions, keeping a session after a turn, draft workspaces, timeouts and concurrency. **Reverse bridge** manages registration and the default reverse model.

Under **Collaboration & timeouts**, use **Save timeouts** to save both timeouts and **Max concurrent tasks** together. Each bridge process accepts up to 10 concurrent tasks by default. Set `advanced.max_concurrent_tasks` to an integer from 1 to 20. Lowering the limit leaves existing tasks running.

Open [Codex Live](sidecar://codex-pair/live/) to follow the most recently dispatched task in this conversation. The list shows local start times, adds the date for earlier days, and appends `-1`, `-2`, `-3`, etc. when a Codex thread has multiple turns. If an older task is still running when the latest one finishes, the pane keeps the latest result in view. If this conversation has no tasks, choose **View tasks from other conversations** to browse manually.

While you read an earlier task, a newly started task in this conversation takes focus once, unless you are selecting text or using a control. You can switch back to the earlier task. If the new task has already finished when the pane refreshes, a notice appears without interrupting your reading. Choose **Back to latest**, the latest task, or **Automatically follow this conversation** to resume following.

Each reply or native review can show up to 200,000 characters. A task has a shared limit of 500 events and 4 MiB of event text and output. Redaction and these limits can shorten what you see. For the full reply, open the thread in Codex Desktop. To see a draft, use **View diff** in the console to save a preview, then expand **Draft diff** in the pane. Codex Live reads and redacts up to 64 KiB on demand and leaves the saved patch unchanged.

### View results in Desktop and keep chatting in Antigravity

Opening a conversation in Codex Desktop can prevent Antigravity from continuing it, even if you only read the result. Under **Advanced settings → Collaboration & timeouts → Keep session after turn**, choose 5, 10, 15 or 30 minutes. This is off by default. Each bridge process keeps only its latest eligible session open. It does not count toward the concurrent task limit.

Completion and timeout reports still include a Desktop link when available. While the session is held, follow the link or choose **Open in Codex App** to view it. Desktop may say “Already open in another app.” You can keep chatting in the original Antigravity window. Desktop stays read-only, so sending messages, archiving and deleting the conversation there must wait.

To switch back to Desktop, use any of these options.

1. Select **Release to Codex App** above **Running & recent tasks**.
2. Select **Release & open in Codex** to open the conversation as well.
3. Ask in the original chat, “Release this session to Codex Desktop.”

If Desktop still shows a read-only view, click **Retry**. If another Antigravity window is keeping the session open, release it in that window. The session is also released when time runs out, you turn the setting off, another eligible session finishes or the bridge exits. Closing the console pane leaves the session open.

Only successful starts and follow-ups qualify, including follow-ups to Desktop conversations. The bridge skips temporary tasks, native reviews, drafts, cancellations, failures and timeouts. It also skips sessions with queued messages, an active goal, running background terminals or other loaded conversations, and cases where archiving involves this conversation or requires resuming another. If your Codex CLI cannot run these checks, the task finishes normally and the process exits.

Codex and tools started during the turn may keep running. Release the session before moving, renaming or deleting the working folder, especially on Windows. Queuing a message from another tool can start another turn automatically. The bridge stops keeping the session open when it detects this and tries to interrupt unexpected turns. Check the conversation and files before resending anything.

---

## Share a project workspace

Open **the same project root** in Antigravity and Codex Desktop. Supply an absolute working directory (`cwd`) for new persistent tasks and new review threads. Use `codex_app_inspect(action="projects", cwd=..., limit=20)` to see local projects and their roots, with matches first.

- The default `project_policy="auto"` moves execution from a subdirectory to its registered project root. The bridge appends the original subdirectory to the new thread's developer instructions and reports `project_resolution="snapped_to_project_root"` and `requested_relative_dir`. It also passes a verified project ID when the server supports it.
- Relative commands and workspace writes then use the project root. To run inside an exact package directory, use `project_policy="use_cwd"` with an optional `project_id`. Desktop versions that group by directory may display the package thread separately.
- A missing working directory, an unmatched or ambiguous project, a nested Git boundary or an unreadable registry returns `project_confirmation_needed` before launch. CLI-only installations with a verified empty registry can use ordinary directories directly. Temporary folders and internal plugin or Codex paths are rejected.
- For explicitly standalone read-only work, choose `project_policy="none"`. The bridge uses an empty `PLUGIN_DATA/standalone` folder and omits the project ID. Writes, drafts and reviews require a real workspace. New draft threads run in a private copy, with directory and permission checks before the turn.

### Choosing a project

| Situation | Choices on the confirmation card |
|---|---|
| A working folder is specified | When `can_create_project=true`, “Create «folder» in Codex (recommended)” comes first. You can also choose an existing project and switch to its root and `project_id`, or run in the current directory without creating a project (`use_cwd`). |
| No working folder | Select an existing project. Standalone read-only conversations also offer “No project this time” (`none`). |
| Multiple attached folders | A clear target is used directly. Otherwise choose the primary folder from the attached folders, then decide whether to create or select a project. |
| A name or full path in **Other** | For a short name, the agent calls `codex_app_inspect(action="projects", search="beam")`. It matches case-insensitive substrings in all project names and root paths before applying the limit. Pick among multiple matches. If the name is new, supply the full path when asked. An absolute path creates or reuses a project directly. |

Once you confirm creation, the agent supplies `project_policy="create_project"` and an absolute `cwd` for a new persistent thread, omitting `project_id`. The bridge can create the final folder if its parent exists. It rejects filesystem roots, your home directory, the top-level Desktop, Downloads and Documents folders, and folders containing registered projects. An existing root is reused. Ordinary subfolders stay with their parent project. A nested Git repository can have its own project.

The first creation opens Codex Desktop once via the official `codex://threads/new?path=...` link. Desktop registers the folder and automatically groups previously unassigned conversations from that directory. The bridge waits up to ten seconds for registration, reports `project_resolution="created_project"` on confirmation and checks the project ID with the server. If Desktop cannot open or registration remains unconfirmed, the task proceeds in the specified folder with `create_project_pending` and a notice. Confirm any folder trust prompt in Desktop.

## Answer Codex questions

Choose **Advanced settings → Collaboration & timeouts → Codex questions**. Switching workflow presets preserves this setting. Each job keeps the policy it started with.

| Policy | Who answers |
|---|---|
| Always ask me (`ask_user`, default) | Antigravity shows the original questions and choices in the originating chat. |
| Let Gemini answer known facts (`agent_triage`) | Gemini uses established context and repository facts, then asks you about undecided preferences and trade-offs. |
| Let Gemini decide (`agent_auto`) | Gemini answers within the authorized scope without opening a card. |
| Disable Codex questions (`off`) | The question tool stays disabled. Native reviews always use this setting. |

**Each group waits up to five minutes.** The bridge then submits an empty response so Codex can continue. Waiting pauses the idle timeout while the total deadline stays in effect. You can cancel a waiting job and resume steering after the question is resolved. Codex Live shows redacted questions, answer sources and up to 240 characters per answer in read-only cards. A single secret flag skips the entire group with a fixed notice. Keep credentials out of ordinary answers.

For direct MCP use, read `pending_input` when `needs_input=true`. Follow `question_policy` even when `is_blocking=false`. This example answers a single-question group via `codex_app_control`.

```json
{"action":"answer","job_id":"<job_id>","request_id":"<pending_input.request_id>","answers":[{"question_id":"path","values":["unit"],"source":"user"}]}
```

Send one entry per question. Set `source` to `user` for a confirmed choice, `context` for an established fact or `agent` for a decision Gemini made. To skip the group, omit `answers` and send `skip=true`. Call `codex_app_wait` again for the same job after submission. On `auto_continued_on_timeout` or `stale_request`, retrieve the current state or result without resending the answer.

## Isolated Git drafts

Isolation is off by default and can be enabled per task (`draft_workspace=true`) or automatically for Git writes (**Auto-isolate writes in Git repos** in the console).

1. **Private repository baseline**: The bridge creates an isolated Git repo under `PLUGIN_DATA/drafts/<draft_id>/repo` capturing visible staged and unstaged edits, tracked deletions and non-ignored untracked files while preserving subdirectory paths. Keep secrets out of snapped files.
2. **Review the full diff**: Follow-ups use the active draft. The diff includes changes committed inside the draft, even if a later ignore rule matches a tracked file. Untracked ignored files stay out of the patch.
3. **Confirm the reviewed changes**: The console sends the reviewed snapshot automatically. Direct MCP callers must pass the `snapshot` returned by `codex_app_draft(action="diff")` along with `draft_id` and `confirm=true` for `action="apply"`. If the preview is stale, review the new diff and confirm again. The bridge checks for conflicts, saves recovery copies and writes the reviewed bytes without changing the source index or creating a commit.
4. **Handling overlaps and cleanup**: If the source tree changed externally, the draft and patch stay intact for manual resolution. Inspect any reported recovery path before further edits. Confirming **Discard** deletes the draft folder and its recovery files — preserve any recovery copy you still need first.

After application or a confirmed discard, the next isolated write on the same thread creates a fresh draft from the original working directory. Request `workspace-write` with `draft_workspace=true` or enable `auto_on_write` and omit the old `draft_id`. To return to the source directory, explicitly select `draft_workspace=false`. A read-only follow-up without a workspace selection stops if the old draft is no longer usable.

*Requirements*: The source Git repository must have at least one commit, a normal index, and no merge/rebase/operation in progress. Sparse checkouts, submodules, symlinks and special files are unsupported, and the visible snapshot limit is 50 MiB. If isolation is requested on an unsuitable repository, launch stops cleanly instead of falling back to live writes.

---

## Optional reverse bridge (Codex → Antigravity Desktop)

Skip this section if you only use forward Antigravity → Codex tasks.

### Setup

1. In the console under **Advanced settings → Reverse bridge**, confirm **Enable in Codex config.toml**. This adds a managed `mcp_servers.antigravity_bridge` block in `CODEX_HOME/config.toml` (default `~/.codex/config.toml`) while preserving surrounding config and reporting any conflict.
2. In Antigravity Desktop, open **Automations / Sidecars** (`sidecar://dashboard`) and enable **Codex Reverse Bridge**.
3. Reload Codex, then use `antigravity_start`, `antigravity_wait` and `antigravity_continue` from Codex.

### Continue a Desktop conversation

For follow-ups on the same task, keep the **`conversation_id`** and call `antigravity_continue`. Each `antigravity_start` creates an independent Desktop chat. Use it for a new topic or when the user explicitly requests a model or project change the original chat cannot support.

Each submitted turn has a new **`job_id`** for `antigravity_wait` and `antigravity_control`. In this example, `C1` and `J1` through `J3` stand for the IDs returned by the bridge. Wait for each reply before sending the next message.

| Turn | Submit the message | Wait for the reply |
|---|---|---|
| 1 | `antigravity_start(title="Release plan", prompt="Draft a release plan.")` returns `C1` and `J1` | `antigravity_wait(job_id="J1")` |
| 2 | `antigravity_continue(conversation_id="C1", prompt="Add rollback steps.")` returns `C1` and `J2` | `antigravity_wait(job_id="J2")` |
| 3 | `antigravity_continue(conversation_id="C1", prompt="Summarize the revised plan.")` returns `C1` and `J3` | `antigravity_wait(job_id="J3")` |

Follow-ups retain the chat's model and project settings. Mention other files or folders in the same project in `prompt`. If `continue` rejects creation-only fields, the message has not been sent. Remove the fields and retry with the same ID if the original settings still meet the request.

### Find a chat or recover a turn

When an ID is missing, call `antigravity_inspect(action="conversations")`. The bridge lists chats by latest activity. Check the title, project, `relative_dir` when present, and time. Ask the user if several chats match. Give new chats a short, non-sensitive title. The bridge stores up to 120 characters on one line, defaults to `Codex delegation` and never copies the prompt into the title. Older entries may have a null title. If a row reports `scope_unavailable`, verify that chat's project in Desktop.

Read `next_action` before retrying. A `running` job can be checked again with the same `job_id`. Cancelling the wait leaves submitted Desktop work under Desktop control.

| Error code | What to do |
|---|---|
| `conversation_busy` | When `can_wait` is true, pass `active_job_id` to `antigravity_wait` as `job_id`. Otherwise check Desktop and wait for the original chat to become idle. |
| `unknown_conversation` | Recover the bridge-created chat ID with `inspect`. Check whether you supplied a job ID or switched plugin data directories. |
| `unknown_job` | A sidecar restart or job expiry can invalidate the job ID while the chat still exists. Inspect conversations and check the last turn in Desktop. |
| `agentapi_unavailable` | The sender did not start. Check the executable and permissions, then retry the same conversation. |
| `delivery_uncertain` | Check the original chat in Desktop. Do not automatically resend or start another chat. The bridge checks the previous turn before accepting another message. |

### Optional Codex rule

You can add this guidance to your project instructions. Enabling the reverse bridge leaves your Codex rules unchanged.

> For the same task, keep `conversation_id` and use `antigravity_continue`. Wait with each new `job_id`. If the chat ID is missing, check `antigravity_inspect(action="conversations")` and ask if the match is unclear. Reserve `antigravity_start` for an independent topic or an explicit model or project change that requires a new chat. Never create a chat to bypass a busy, failed or uncertain turn.

### Workspace matching

| Use case | How Desktop picks the workspace |
|---|---|
| General discussion or writing | Omit `cwd` and `project_id` to start a standalone conversation. |
| Working inside a folder | Pass an existing absolute `cwd`; the deepest registered ordinary or Git folder wins (including multi-root projects). With no match or a missing registry, falls back to a standalone conversation and notes it in `notices`. |
| Requiring project file access | Set `require_project: true` to stop before sending the prompt if no project matches. |
| Choosing a project explicitly | Query `antigravity_inspect(action="projects")` (optionally filtered by `cwd`), then pass `project_id`. Excludes internal sidecar projects and reports skipped entries. |

### Natural-language model selection and catalog refresh

Configure the default model for new Desktop conversations under **Advanced settings → Reverse bridge**:

- **Automatic (no specific model)** stores `null` and sends `pro` for Desktop to route independently of the current Desktop picker.
- The primary picker lists **Gemini Neon, Gemini Carbon, Gemini Hydrogen, Gemini Helium, Claude Opus 5.5 and Claude Sonnet 5.5**. Earlier names such as `Gemini 4 Neon` still work. A newly discovered ID earns **Bridge verified** only when the initial reply in a new conversation reports the exact requested ID.
- Enterprise models, Orchestrator and other discoveries stay collapsed behind **Show enterprise and other reference models** (toggled locally with zero extra requests). Actual access depends on plan and administrator policy; see the [model guide](https://antigravity.google/docs/models.md) and [enterprise model identifiers and levels](https://antigravity.google/docs/business/models/).

When invoking `antigravity_start`, pass English or Chinese names and thinking levels in `model` and optional `effort` (prompt text is never scanned):

| `antigravity_start` arguments | Request sent to Desktop |
|---|---|
| `"model": "Helium"` or `"model": "氦"` | `gemini-helium-high` (defaults to `high`) |
| `"model": "Neon Extra"` or `"model": "Neon 超高"` | `gemini-4-neon-xhigh` |
| `"model": "Carbon high"` | `gemini-4-carbon-high` (Carbon lists `low`, `medium`, `high`) |
| `"model": "Claude Opus 5.5"` | `claude-opus-5-5-medium` (uses catalog default and adds a notice) |
| `"model": "Sonnet", "effort": "high"` | `claude-sonnet-5-5-high` |
| Only `"effort": "low"` | Switches within the saved console family (specify a family if automatic routing is active) |

On the tested Desktop installation, Claude Opus 5.5 and Sonnet 5.5 accept `low`, `medium` (default) and `high`; the bundled catalog exposes those three levels, while the resolver and console retain separate `max` support (distinct from `xhigh`) for any future family that lists it. Ambiguous names (such as `"Gemini 4"`) return `ambiguous_model` with candidates instead of guessing. Unlisted future IDs pass through intact without `effort`. When Desktop explicitly rejects a model or effort, the bridge can attach `suggested_models` without retrying or substituting automatically.

**On-demand catalog updates (no plugin upgrade needed)**:
- Opening the console and launching turns read local data only.
- Clicking **Refresh models** (or calling `inspect` with `refresh: true, scan_history: true`) fetches the [repository catalog](https://github.com/kks2385/antigravity-codex-pair/blob/main/catalog/reverse-models.json) and queries `agy --output-format json models` if installed (5-second timeout each; failures retain the last valid snapshot or bundled baseline; override via `CODEX_BRIDGE_MODELS_CATALOG_URL`), and scans up to 128 KiB from the tail of the 30 most recent compact Desktop logs (storing only model IDs and timestamps, excluding `*-tiered-*` internal routes).

---

## Advanced & technical reference

### Tools and permissions

Non-UI clients receive nine forward tools; clients advertising MCP Apps or Antigravity UI support also receive `codex_app_console` (`{}` opens `ui://codex-pair/console.html`):

| Tool | Purpose |
|---|---|
| `codex_app_start` | Start a new Codex task (`prompt`, `cwd`, `title`, `ephemeral`, `images`, etc.). |
| `codex_app_continue` | Continue an existing `thread_id`, inheriting its draft binding. |
| `codex_app_wait` | Wait in the background for questions or a terminal result. |
| `codex_app_control` | Submit `answer` or skip a question group, send `steer` to an active ordinary turn or `cancel` a running job. Use `release_session` with `thread_id` and the current `hold_id` to release a session without a `job_id`. If steering returns `uncertain`, check the task before sending again. |
| `codex_app_review` | Run fresh-context inline review (`uncommitted`, `base_branch`, `commit`, `custom`). |
| `codex_app_revert` | `preview` then `confirm` (with `target_turn_id`) removing the latest turn. **History only; files on disk stay intact.** |
| `codex_app_draft` | Manage isolated drafts (`list`, `diff`, `apply`, `discard`). |
| `codex_app_inspect` | Foreground queries for `projects`, `jobs`, `doctor`, `reverse_status`, `reverse_models`, `models`, `rate_limits`, `threads` and `thread_read`. |
| `codex_app_preferences` | Read, update or reset preferences, or enable/disable reverse registration. |

Launch defaults are `sandbox="read-only"` and `approval_policy="never"`. Interactive approval prompts are declined in headless mode; write access requires explicit `sandbox="workspace-write"` (disabling workflow confirmation does not change sandbox enforcement).

### Runtime behavior and protocol details

- **Foreground handshake and background wait**. Omit `wait_seconds` on `start`, `continue` and `review` for a handshake within 15 seconds. If the thread is still unconfirmed, check `codex_app_inspect(action="jobs", job_id=…)` once. For a confirmed active persistent task, including a fork, the bridge checks the local sidecar instance on demand. The agent calls `codex_app_wait(job_id=…)` once without a time limit, and once waiting starts in the background, includes [Codex Live](sidecar://codex-pair/live/) in its final user-facing reply whenever the response returned a non-empty `live_link` (holding the Desktop `deep_link` until completion or timeout unless requested earlier, to avoid writer locks).
- Keep one unbounded `codex_app_wait(job_id=…)` active per job and resume waiting after each question group. The first unbounded waiter owns cancellation by default. Observers use `inspect` or `cancel_on_abort=false`. Retries in the same process recover the original job via identical `client_request_key` and arguments. Deadlines default to 43,200s total (10–43,200s) and 1,200s idle (60–7,200s). Steering does not extend total time.
- **Busy sessions and archiving**. `locked` means no turn started. Desktop may keep the conversation open after you switch tabs. By default you can **Retry the same conversation** (`fork_policy="never"`) or **Fork and continue** (`fork_policy="force"` with the returned `last_turn_id`). Set `advanced.on_writer_lock` independently of `advanced.keep_session_after_turn`. When `held_by_other_window=true`, release the session in the original window. Automatic forking and archiving are skipped even with `auto_fork_and_archive`. Otherwise a successful fork can archive a bridge-created original. Later tasks retry pending archives only when the original is idle and unchanged. `busy` indicates an active task or ongoing cleanup.
- **Project checks for direct MCP calls (advanced)**. To verify project assignment, pass the server `project_id` from a previous successful structured result for the same thread as `expected_project_id` to `codex_app_continue`. The bridge checks the source before resuming or forking and the resulting thread before sending the prompt. If either check fails or the ID is unavailable, the prompt is withheld. `codex_app_inspect(action="projects")` may include Desktop-local IDs, so do not copy an ID directly from that list. This option does not restrict `cwd`. Set `fork_policy="never"` to require the original thread. Omit `expected_project_id` to keep the default behavior.
- **Reverse receipts and follow-ups**: `antigravity_wait` reports workspace fields (`conversation_scope`, `project_id`, `project_matched`, `project_resolution`) and model fields (`model_requested`, raw final `model_reported`, distinct `models_observed`, `model_source`, `effort_source`, `model_match`, and `model_match_status`: `exact`, `mismatch`, `auto_routed` or `unreported`). Shortened final replies are recovered from the matching turn/step of `transcript_full.jsonl` while preserving final-step `usage` (`input_tokens`, `cache_read_tokens`, `output_tokens`); replies over 200,000 characters set `reply_truncated: true`. If a follow-up delivery is uncertain, the next continue verifies Desktop state and transcript before sending and returns `busy` rather than resending. `antigravity_control(action="cancel")` detaches waiting only; stop enqueued Desktop turns inside Antigravity.
- **Reverse registration CLI (optional)**: Equivalent commands from the installed plugin directory (disabling the sidecar itself is done in Antigravity Desktop):

```sh
node scripts/codex-app-mcp.mjs --reverse-status --json
node scripts/codex-app-mcp.mjs --enable-reverse
node scripts/codex-app-mcp.mjs --disable-reverse
```

The sidecar listens on loopback only with a random bearer token and requires no separate `agy` installation. The reverse API still accepts standalone `pro`, `flash` or `flash_lite`.

---

## Local data and troubleshooting

- **Keep `PLUGIN_DATA` private**: Stores preferences, ownership records, `reverse-catalog.json`, `reverse-models.json`, drafts and recovery copies, reverse conversation metadata and the local daemon connection token. Cross-process `jobs-snapshot.json` shares bounded metadata (title, activity, job ID, owner PID) and excludes prompts, replies and request keys. Windows sharing a `CODEX_HOME` use `held-sessions.json` to identify held conversations by title, IDs, link, owning process, Codex configuration directory and expiration time.
- **Codex Live history**. Finished tasks are kept for 3 days (72 hours after they end), up to the 20 most recently finished tasks across all conversations. Starting and running tasks do not count toward this limit. Older records disappear from the pane when either limit is reached. The bridge removes their files from `PLUGIN_DATA/live/` during writes and cleanup. Traces can contain redacted prompts, replies and command output tails. Keep sensitive information out of tasks and commands.
- **Retention and restarts**: Completed results remain available in the originating process for 30 minutes by default. If a question timed out and no waiter collected the completed or failed result, the process retains the result and usage for 12 hours. The first terminal `codex_app_wait` restores normal retention. After a restart, use `codex_app_inspect(action="thread_read")` to recover persistent history; steering and cancellation require the originating process.
- **Troubleshooting**: If the console is missing, check plugin activation and host MCP Apps support. If native links fail, copy the link and verify the Codex Desktop URL handler. For reverse errors, verify **Codex Reverse Bridge** status in Desktop and project registration.

---

## Development, verification and catalog patrol

Run the offline test suite and release verifier from the source checkout with Node.js and Git (tests use disposable repos, mock Codex/Desktop services and an opener stub):

```sh
node --test
node scripts/pack-release.mjs --check
```

- Add `--dry-run` to the packaging command to verify the ZIP in memory without writing an archive.
- **Release check**: Re-reads `dist/codex-pair-2.4.0.zip` to verify every runtime file in the release manifest, decompression, CRC32, JSON manifests and privacy constraints (excluding tests, installation, build and patrol scripts, CI and local state).
- **Scheduled model patrol**: A repository GitHub Actions workflow checks four public Antigravity sources every Monday and Thursday at 02:17 UTC (plus manual runs) and maintains a single marked review issue. Maintainers review changes, update `catalog/reverse-models.json` and increment `revision`. Run `node scripts/check-reverse-models.mjs` locally for a read-only report.

See also: [Recommended workflow](examples/pm-codex-workflow.md) · [Agent usage rules](rules/AGENTS.md)
