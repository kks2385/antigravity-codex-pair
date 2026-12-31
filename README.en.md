# Antigravity × Codex Pair

[![Latest Release](https://img.shields.io/github/v/release/kks2385/antigravity-codex-pair?label=Release)](https://github.com/kks2385/antigravity-codex-pair/releases/latest)
[![Total Downloads](https://img.shields.io/github/downloads/kks2385/antigravity-codex-pair/total?label=Downloads&color=brightgreen)](https://github.com/kks2385/antigravity-codex-pair/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/kks2385/antigravity-codex-pair/ci.yml?branch=main&label=CI)](https://github.com/kks2385/antigravity-codex-pair/actions/workflows/ci.yml)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)
[![Mentioned in Awesome Antigravity Plugins](https://img.shields.io/badge/Awesome-Antigravity%20Plugins-6366f1?logo=google&logoColor=white)](https://github.com/biTQ-m/awesome-antigravity-plugins)
[![Glama MCP Server](https://glama.ai/mcp/servers/kks2385/antigravity-codex-pair/badges/score.svg)](https://glama.ai/mcp/servers/kks2385/antigravity-codex-pair)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-kks2385-antigravity-codex-pair-af8b6d75/badge.svg)](https://www.tensorblock.co/mcp/servers/github-kks2385-antigravity-codex-pair-af8b6d75)


[简体中文](README.md) · [Recommended Workflow](examples/pm-codex-workflow.md) · [Install](#install-or-upgrade) · [Everyday Use](#everyday-use) · [Technical Reference](#advanced--technical-reference) · [Releases](https://github.com/kks2385/antigravity-codex-pair/releases) · [Changelog](CHANGELOG.en.md)

> **Codex Pair** (`codex-pair` · v2.6.0) lets you assign tasks to Codex, follow progress, add instructions, and receive results in an Antigravity chat. You can also start or continue Antigravity Desktop conversations from Codex.

![The in-chat card opens its command drawer and previews a high-resolution chart. The user asks for refunds by date in the console. When the task finishes, the card collapses and Codex Live lists the refunds.](https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/docs/media/demo-en.gif)

## Core capabilities

1. **Two-way collaboration** keeps each app’s native conversation history intact. The plugin prevents recursive calls between the two apps.
2. **In-chat monitor cards** show native plan steps, elapsed time and the latest update. Open **Codex Live** to read the result, browse original images and inspect the work behind each update.
3. For each task, **choose a model, speed tier, and reasoning effort** (`effort`) and attach up to 8 local images. Review usage and remaining quota when the task ends. Reverse calls also accept model names and thinking levels in English or Chinese.
4. The plugin **matches the working directory to a registered Codex project**. Search by short name, pick a folder, create a project, specify a subdirectory, or run a read-only task outside a project.
5. For **questions during a task**, answer them yourself, let Gemini answer established facts first, let it decide within your authorization, or turn questions off. The task resumes after 5 minutes if a group of questions goes unanswered.
6. Let Codex work in an **isolated Git draft** and review the diff before applying it. Retry or fork a busy session, or keep the session open for a follow-up after a turn ends.

![The console shows remaining quota and tasks on the left. In the center, an isolated Git draft diff sits above the card’s open command drawer. The Codex Live timeline on the right shows steering instructions and chart thumbnails.](https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/docs/media/console-live-en.png)

## Example workflow

Suppose you want a Q4 spending dashboard based on three statements. Ask Antigravity to outline how to exclude credit card repayments and deduct refunds. Once you agree on the rules, have Codex write a script in an isolated Git draft to generate monthly spending charts you can view offline.

When Codex finds three refunds, use the console to add “List each refund by transaction date.” Preview the charts in Codex Live. When the task ends, check net spending and the refund details, then review the diff in the console before applying the draft.

![Antigravity breaks down the work of reconciling three statements. Codex Live tracks progress and a follow-up instruction. The offline dashboard shows monthly totals, reconciliation results and net Q4 spending of ¥12,806.90.](https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/docs/media/workflow-en.png)

See [Recommended Workflow for Antigravity × Codex Pair](examples/pm-codex-workflow.md) for more examples and an optional rules snippet.

<details>
<summary>More capabilities: native code review, history-only revert, structured receipts & cross-platform support</summary>

- **Native code review & history-only revert**: Run fresh-context inline reviews (`uncommitted`, `base_branch`, `commit`, `custom`), and preview/confirm reverting the latest turn (**conversation history only—files on disk stay untouched**).
- **Structured usage receipts**: Separates turn, last-call, and thread-cumulative tokens, cache-hit rate, remaining quota, and reset times.
- **Long background waits & thread routing**: Supports up to 12-hour background waits and separates ephemeral read-only checks from persistent Desktop threads.
- **Cross-platform with no npm dependencies**: The MCP servers use only Node.js built-ins across Windows, macOS, and Linux version managers, sidecars run in Antigravity's built-in runtime, and `--doctor` checks local readiness.

</details>

---

## Install or upgrade

Install Antigravity Desktop with plugin support and Node.js 18 or later, and sign in to the local Codex CLI (`@openai/codex`). Node.js 22.13+ or 24+ is recommended for direct access to newer Codex SQLite project registries. Isolated drafts require Git.

Before upgrading, let active tasks finish and save any local edits to plugin files. **If you use v2.2.x or earlier, read the migration steps below first.**

### Option 1. Install from an Antigravity chat

Send this request to Antigravity.

> Please review the installer for my system on the main branch of https://github.com/kks2385/antigravity-codex-pair (`scripts/install.ps1` on Windows or `scripts/install.sh` on macOS or Linux), run it to install or upgrade Codex Pair to the latest stable release, and report the results of `node scripts/codex-app-mcp.mjs --version` and `node scripts/codex-app-mcp.mjs --doctor` in the plugin directory.

If Antigravity asks for permission to run commands, check the script source and installation directory before approving. After installation, enable **Codex Pair** in the plugin manager and reload Antigravity.

### Option 2. Install with the Antigravity CLI

```sh
agy plugin install https://github.com/kks2385/antigravity-codex-pair
```

### Option 3. Run the installer yourself

These commands use the same scripts as option 1. The installer downloads the latest stable ZIP from GitHub Releases, checks its manifest, and temporarily backs up the existing installation. It attempts to restore the backup on failure and removes it on success. External `PLUGIN_DATA`, drafts, and other legacy plugin directories stay in place. Enable the plugin and reload Antigravity after installation.

**Windows (PowerShell 5.1 or 7+)** · [Review install.ps1](https://github.com/kks2385/antigravity-codex-pair/blob/main/scripts/install.ps1)

```powershell
& ([scriptblock]::Create((Invoke-RestMethod -UseBasicParsing -ErrorAction Stop -Uri 'https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/scripts/install.ps1')))
```

> If Windows blocks a directory rename because the plugin is in use, the script creates a temporary backup and updates files in place. If a file stays locked, disable Codex Pair in Antigravity or close Antigravity, then retry.

**macOS / Linux (sh or bash, curl, and Python 3)** · [Review install.sh](https://github.com/kks2385/antigravity-codex-pair/blob/main/scripts/install.sh)

```sh
script=$(curl -fsSL https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/scripts/install.sh) && sh -c "$script"
```

### Verify the installation

With Node.js available, the installer runs the first two commands automatically. If a check fails, the installation stays in place and the script prints diagnostics. You can also run these checks from the plugin directory. The third command prints JSON.

```sh
node scripts/codex-app-mcp.mjs --version
node scripts/codex-app-mcp.mjs --doctor
node scripts/codex-app-mcp.mjs --doctor --json
```

> If a GUI launch cannot locate Codex, set `CODEX_JS_PATH` to the CLI JavaScript entry point or `CODEX_BIN_PATH` to its executable in the host environment.

<details>
<summary>Offline install, pinned versions, and manual ZIP extraction</summary>

To choose a version or install offline, save the script locally and pass options to `.\install.ps1` or `sh install.sh`. A local ZIP takes precedence over the version—use only trusted archives:

| Option | PowerShell (`.\install.ps1`) | macOS / Linux (`sh install.sh`) |
|---|---|---|
| Release tag | `-Version v2.6.0` | `--version v2.6.0` |
| Plugin directory | `-InstallDir PATH` | `--dir PATH` |
| Local ZIP | `-ZipPath FILE` | `--zip FILE` |
| Skip version and health checks | `-SkipDoctor` | `--skip-doctor` |

**Manual install**: Back up any existing installation, download `codex-pair-2.6.0.zip` from [GitHub Releases](https://github.com/kks2385/antigravity-codex-pair/releases), and extract it into `~/.gemini/config/plugins/codex-pair` (`%USERPROFILE%\.gemini\config\plugins\codex-pair` on Windows) so `plugin.json` sits directly inside that folder. Enable the plugin and reload Antigravity.

</details>

<details>
<summary>Upgrading from v2.2.x and earlier versions</summary>

**Upgrading from v2.2.x (`antigravity-codex-pair`)**: The plugin ID changed to `codex-pair` in v2.3.0. Both display **Codex Pair**, so identify them by plugin ID; Antigravity treats them as separate plugins, and the new plugin uses `~/.gemini/antigravity/plugin_data/codex-pair` by default without importing old drafts or preferences.

1. Apply or save pending Git drafts in the old plugin, and keep both the old installation and old data directories until the upgrade is verified.
2. If reverse access was enabled, run `node scripts/codex-app-mcp.mjs --disable-reverse` in the old `antigravity-codex-pair` directory (the new plugin detects an existing legacy registration and leaves it intact).
3. Disable the old plugin, install v2.6.0 using any method above, enable `codex-pair`, reload Antigravity, and check your preferences in the new console.
4. To restore reverse access, run `node scripts/codex-app-mcp.mjs --enable-reverse` in the new `codex-pair` directory, confirm **Codex Reverse Bridge** is active in Antigravity, and reload Codex.

**Upgrading from `antigravity-codex-bridge` v2.1.x, `codex-app-bridge` v2.0.0, or v1.0.0**: Apply or save pending drafts and run `--disable-reverse` in the old directory if enabled, disable the old plugin, then install and enable `codex-pair` and re-enable reverse access if needed. From v1.0.0, existing workflow choices are preserved with v2 defaults, but note three protocol changes: only `codex_app_wait` runs in the background, cancellation moved to `codex_app_control(action="cancel")`, and writer-lock conflicts prompt before forking by default (current Desktop link timing follows the [technical reference](#advanced--technical-reference) below; see [CHANGELOG.en.md](CHANGELOG.en.md) for historical notes).

</details>

---

## Everyday use

### Using Codex in chat and the console

Once enabled, prompt Antigravity directly in plain language:

- “Discuss this refactoring plan with Codex first; once we agree, have Codex implement it in an isolated Git draft.”
- “Have Codex review my uncommitted changes, show Codex Live while it runs, and share the summary and Desktop link when done.”
- “Open the Codex Pair console.”

You can also open **Codex Pair** from the sidebar or side pane **+** menu to inspect diagnostics, default model, Codex quota remaining, reset times, and credits (`—` indicates an unreported value; click **Refresh** to reload):

- **Workflow & per-task tier selection**: Three workflow presets with descriptions—**Choose per task** (prompt for model, speed tier, and reasoning effort `effort` on each new task with a usage receipt), **Standard defaults** (inherit Codex defaults with receipt), and **Minimal defaults** (inherit Codex defaults without receipt). All three default to **Confirm before writes** and preserve advanced settings when switching presets.
- **Running & recent tasks**: Shows live status with **Open in Codex App**, **Copy link**, mid-turn **Steer** on ordinary running turns (answer pending questions first; native reviews cannot be steered), and two-click **Cancel**. Closing the pane leaves jobs running.
- **Draft workspaces**: Lists active isolated drafts and changed file counts; after a task finishes, preview color-coded diffs (with the full patch path shown when truncated), and apply or discard in two clicks.
- **Advanced settings** are collapsed by default. Set the UI language, in-chat monitor card, and Codex Live order. Other options cover reasoning summaries, reply length, web search, questions, busy sessions, session holds, automatic drafts, timeouts, concurrency (default 10, up to 20), and reverse bridge registration and model selection.

### In-chat monitor card

On hosts that support MCP Apps, persistent tasks display a card in the current chat by default. Its transparent background, text and border follow the host theme. The card reserves space and shows the title, phase and counts as soon as the task receipt arrives. It loads the latest summary and thumbnails in the background and refreshes about every 2 seconds while visible and the task is starting or running.

- **Progress and updates** follow the native plan. `3 / 4` means three of four steps are complete. Select a clipped three-line summary to read up to 4,000 characters of the latest update. The text stays in place until you collapse it. A pulsing amber dot means Codex is waiting for a command or an answer in the main chat. With reduced motion enabled, the dot stays still.
- **Commands and edits** open from the counts at the bottom. Review the five most recent commands or failures, including the last line of output for failures. Select the edit count to compare edits with distinct files and see up to 20 relative paths.
- **Image previews** show up to four thumbnails. Select a thumbnail for a higher-resolution view or `+N` for earlier images. Use the arrow keys to browse the latest 20 images. Tall images fit the width and scroll vertically. Click the image to toggle actual size. Esc closes the preview or the expanded details.
- **To stop a task**, hover over the card or focus the solid square beside the timer with the keyboard. Select it, then choose **Stop** within 10 seconds. Choose **Keep** or press Esc to dismiss. Use the console to add instructions.
- **When a task ends**, the card stops refreshing and collapses to a single row about 44px high, with the title, reported step count, elapsed time and image count. **Open in Codex** appears when the thread is available. Read the reply in the main chat or Codex Live. Reopening a conversation restores the retained Live record or shows a single line if it has expired.

Turn off **Advanced settings → Interface → In-chat monitor card** in the console to hide cards on new tasks. Text replies and available Codex Live links remain, with no empty frame. Existing cards remain accessible. Switching workflow presets preserves this setting.

### Follow a task in the Codex Live side pane

Once a persistent task is confirmed and the local Live sidecar is online, select the [Codex Live](sidecar://codex-pair/live/) link in Antigravity chat to open the read-only pane. The compact sticky header keeps the task selector and view switch above the project, native plan steps, elapsed time and reported token usage for this turn. Without a plan, **Update N** counts progress messages in this turn. Each streamed message counts once. If older records have been omitted, the label counts only the updates still shown.

- **Brief** opens with a single-line prompt. Select **Expand** to read it in place. The current phase appears under **Activity**. The active icon reflects the task state. If a command goes quiet, the pane shows how long it has been since the last output.
- **Activity** connects updates in time order. Select the command or edit counts above a message to see the corresponding records. Up to three thumbnails appear beneath each update; viewed images are snapshotted per task in private storage (up to 48 MiB per task, cleaned up with task retention) so later overwrites or temp-file cleanup still keep earlier frames viewable. Select a thumbnail or the image count beside **Activity** to view originals full screen, using the left and right arrows to navigate and Esc to close.
- **Steering** instructions appear in a lightly tinted card with an arrow and a label. Short instructions appear in full. Select **Expand** to read a longer instruction. It stays open across refreshes.
- **Details** groups consecutive image views. Command groups open by default. Each command starts as a single line with an exit code or status on failure. Select the line to see the full command and output. Details also shows file changes, reasoning summaries, questions and answers.
- **When the task ends**, Brief collapses the execution history and shows the full result. Newest-first ordering applies to the history. Parts of a final reply stay in their original order. The history stays open if you’re reading it.
- **Current conversation** The pane follows the host theme and the latest task dispatched in this chat. Multiple turns in one Codex thread have suffixes such as `-1`, `-2` and `-3`. When a chat has no tasks yet, select **View tasks from other conversations** to browse manually.
- **Reading position** Updates follow the bottom in chronological order and the top in newest-first order. The pane holds your place while you read older entries, select text or view an image. Select **Back to latest** to return.
- **Long replies & draft previews**: Displays up to 200,000 characters per reply or review (open the Desktop link for anything longer). After saving a preview via **View diff** in the console, expand **Draft diff** in Codex Live to inspect a redacted preview (first 64 KiB).

### Match and share a project workspace

Open **the same project root** in Antigravity and Codex Desktop. New persistent tasks and threadless reviews automatically match local Codex projects and show a tailored confirmation card whenever input is needed:

| Situation | How the bridge handles it |
|---|---|
| A working folder is open | Recommends creating a matching Codex project when eligible, or lets you pick an existing project or run in the current folder without creating one. Subdirectories align to their registered project root while telling Codex which subdirectory you asked for. |
| No folder is open | Lists existing projects; standalone read-only chats can also choose “No project this time” to run safely in a managed empty folder. |
| Multiple folders are attached | Uses the clear target directly, or asks you to pick the primary folder first and then create or select a project. |
| Name or full path in **Other** | Typing a short name (such as “beam”) searches all project names and root paths; typing an absolute path reuses an existing project or creates the final folder if its immediate parent exists. |

> Note: When your folder belongs to a registered project, Codex runs commands from the **project root** by default and adjusts its writable workspace accordingly. Choose “Run here without creating a project” when you need commands restricted to the current subdirectory.

When you confirm project creation, the first creation opens Codex Desktop once; once Desktop confirms registration, it automatically groups previously unassigned threads from that directory (confirm any folder trust prompt shown in Desktop).

### Handle Codex's mid-turn questions (optional)

When Codex needs a decision mid-run, it can pause and ask structured questions. Configure the policy under **Advanced settings → Collaboration & timeouts → Codex questions** (preserved across workflow preset switches; active tasks keep the policy they started with):

| Policy | Who answers |
|---|---|
| **Always ask me** (default) | Antigravity shows the original questions and options in the originating chat. |
| **Let Gemini answer known facts** | Gemini answers questions settled by context or repository facts, then asks you about open preferences and trade-offs. |
| **Let Gemini decide** | Gemini answers within the authorized scope without opening a card. |
| **Disable Codex questions** | Keeps the question tool disabled (always off for native reviews). |

**Each group waits up to 5 minutes**, then automatically sends an empty response so long runs do not stall waiting for input. While waiting for an answer you can cancel the job, but cannot steer until the group is resolved. Codex Live displays redacted questions, answers, and sources read-only; groups flagged as secret are skipped automatically—avoid putting credentials in ordinary answers.

### Isolated Git drafts (optional)

Useful when a change spans multiple files and you want to review diffs before touching your working tree. Off by default; request it per task or enable **Auto-isolate writes in Git repos** in the console.

1. **Private repository copy**: Creates an isolated Git copy capturing your visible staged/unstaged edits and non-ignored untracked files while leaving the source directory untouched.
2. **Review the diff & full patch**: Follow-up edits stay in the active draft. Once a turn finishes, inspect the color-coded diff preview in the console (including commits made inside the draft); if large changes are truncated, the console displays the local path to the full patch—review the full patch before applying.
3. **Confirm before applying**: Applying checks your source repository's `HEAD` and touched files for external changes, saves recovery copies, and writes exact reviewed bytes without altering your Git staging area or creating extra commits.
4. **Conflict protection & cleanup**: If `HEAD` or touched files changed externally, the draft and patch remain intact for manual resolution. Confirming **Discard** deletes the draft folder and its recovery files—save any recovery copy you still need first.

> Requirements: the source repository must have an existing commit, a valid index, and no unresolved conflicts or in-progress Git operations (existing staged and unstaged edits are supported; submodules, sparse checkouts, symlinks, special files, and visible snapshots over 50 MiB are unsupported). Unsuitable repositories stop cleanly rather than falling back to live writes.

### Busy sessions and Desktop handoff (optional)

If the same conversation is open in Codex Desktop, continuing from Antigravity can report a writer lock—by default you are prompted to **Retry the same conversation** or **Fork and continue** (configurable under advanced settings).

If you like opening Codex Desktop to inspect full results and then continuing in Antigravity, enable **Advanced settings → Collaboration & timeouts → Keep session after turn** for **5, 10, 15, or 30 minutes** (off by default; applies to ordinary completed persistent tasks without drafts):

- While held, opening the Desktop link lets you view the result while Desktop stays read-only (“Already open in another app”), so your original Antigravity window can keep chatting without lock conflicts.
- To switch back to Desktop for messaging, archiving, or deleting, click **Release to Codex App** or **Release & open in Codex** in the console, or ask in the original chat: “Release this session to Codex Desktop.” Sessions also release automatically on expiry, when turned off, when another eligible session finishes, or on bridge exit; closing the console pane does not release the session (click **Retry** in Desktop if it still shows read-only).
- Codex and tools started during the turn may remain running while held; release the session before moving, renaming, or deleting the working folder, especially on Windows. Detailed qualification rules and cross-window behavior are documented in the [technical reference](#advanced--technical-reference) below.

---

## Optional reverse bridge (Codex → Antigravity Desktop)

Skip this section if you only use forward Antigravity → Codex tasks.

### Setup

1. Enable **Codex Pair** in Antigravity Desktop and confirm **Codex Reverse Bridge** is active under the plugin's **Automations** page (older Desktop builds may show **Customizations** or **Automations / Sidecars**).
2. Under **Advanced settings → Reverse bridge** in the console, confirm **Enable in Codex config.toml** (writes the managed `[mcp_servers.antigravity_bridge]` block in `CODEX_HOME/config.toml` while preserving surrounding config and reporting conflicts).
3. Reload Codex, then start and continue Antigravity Desktop chats directly from Codex.

### Natural-language model selection

Choose the default model for new Desktop chats under **Advanced settings → Reverse bridge** (**Automatic** stores `null` and sends `pro` routing independently of Desktop's current picker; primary models cover **Gemini Neon, Gemini Carbon, Gemini Hydrogen, Gemini Helium, Claude Opus 5.5, and Claude Sonnet 5.5**, with enterprise and reference models collapsed by default).

When calling `antigravity_start`, pass English or Chinese model and thinking-level names in `model` and optional `effort` (prompt text is never scanned):

| `antigravity_start` arguments | Request sent to Desktop |
|---|---|
| `"model": "Helium"` or `"model": "氦"` | `gemini-helium-high` (defaults to `high`) |
| `"model": "Neon Extra"` or `"model": "Neon 超高"` | `gemini-4-neon-xhigh` |
| `"model": "Carbon high"` | `gemini-4-carbon-high` (Carbon lists `low`, `medium`, `high`) |
| `"model": "Claude Opus 5.5"` | `claude-opus-5-5-medium` (uses catalog default and adds a notice) |
| `"model": "Sonnet", "effort": "high"` | `claude-sonnet-5-5-high` |
| Only `"effort": "low"` | Switches within the saved console family (specify a family if automatic routing is active) |

Reading the reverse model list in the console and resolving models for new turns uses local cache by default without downloading online catalogs or scanning Desktop history. Click **Refresh models** in the console whenever you want to update the catalog without upgrading the plugin.

---

## Advanced & technical reference

### Tools and permissions

Clients without UI support receive the first nine forward tools in the table. Hosts advertising MCP Apps or Antigravity UI support also offer a console and monitor cards. Only the app can call the card’s action tool.

| Tool | Purpose |
|---|---|
| `codex_app_start` | Start a new Codex task (`prompt`, `cwd`, `title`, `ephemeral`, `images`, `project_policy`, `project_id`, etc.). |
| `codex_app_continue` | Continue an existing `thread_id`, inheriting its draft binding; accepts optional `expected_project_id`, `fork_policy`, and `last_turn_id`. |
| `codex_app_wait` | Wait in the background for questions or a terminal result (replies and reviews are capped at 200,000 characters). |
| `codex_app_control` | Submit `answer` or skip a question group, send `steer` to an active ordinary turn, `cancel` a running job, or call `release_session` (`thread_id` required, current `hold_id` optional and recommended; rejects `job_id`) to release a held session. Check status before resending on `uncertain`; confirm `released=true` on release. |
| `codex_app_review` | Run fresh-context inline review (`uncommitted`, `base_branch`, `commit`, `custom`). |
| `codex_app_revert` | `preview` (valid for 10 minutes) then `confirm` (with `target_turn_id`) removing the latest turn. **History only; files on disk stay intact.** |
| `codex_app_draft` | Manage isolated drafts (`list`, `diff`, `apply`, `discard`). |
| `codex_app_inspect` | Foreground queries for `projects`, `jobs`, `doctor`, `reverse_status`, `reverse_models`, `models`, `rate_limits`, `threads`, and `thread_read`. |
| `codex_app_preferences` | Read, update, or reset preferences, or enable/disable reverse registration. |
| `codex_app_console` | On UI hosts, pass `{}` to open `ui://codex-pair/console.html`. |
| `codex_app_monitor_card` | Visible to the model only on UI hosts with `advanced.inline_monitor_card=true` (the default). Pass a persistent task’s `job_id` to open `ui://codex-pair/monitor-card.html`. Only the app receives the initial state in `_meta.initial_snapshot`. The structured receipt visible to the model contains just `job_id`, `status` and `ui_language`. |
| `codex_app_monitor_action` | App-only (`visibility: ["app"]`), hidden from the model. The server checks `job_id` against the `view_id` from the card receipt’s `_meta`. Use `snapshot` for progress, `image` for a thumbnail and `image_preview` for a higher-resolution preview. Both image actions take `image_id`. Use `details` with `section` set to `commands`, `failures`, `changes` or `summary`. The other actions are `prepare_cancel`, `cancel` and `open_in_codex`. |

Launch defaults are `sandbox="read-only"` and `approval_policy="never"`. Interactive approval prompts are declined in headless mode; write access requires explicit `sandbox="workspace-write"` (disabling workflow confirmation does not relax sandbox enforcement). `images` accepts up to 8 local absolute file paths (PNG, JPEG, WebP, GIF, or BMP; ≤ 20 MiB each, ≤ 40 MiB total).

### Runtime behavior and protocol details

#### Handshake, background wait, timeouts, and console

- Omit `wait_seconds` on `codex_app_start`, `codex_app_continue`, and `codex_app_review` for a foreground handshake of up to 15 seconds. If the thread is unconfirmed, call `codex_app_inspect(action="jobs", job_id=…)` once to check the original task.
- If dispatch shows `inline_card_recommended: true` or `next_action` requests `codex_app_monitor_card`, call `codex_app_monitor_card(job_id=…)` once before a single unbounded `codex_app_wait(job_id=…)`. If the card is unavailable, proceed directly to the wait. Retries and subsequent waits for the same task should not add another card. Disabling `advanced.inline_monitor_card` makes dispatch return `inline_card_recommended=false`.
- Confirmed, running persistent tasks (including forks) return `live_link` when the Live sidecar is online. The agent shows the [Codex Live](sidecar://codex-pair/live/) link in chat after starting the background wait. To avoid taking a writer lock early, the agent normally shares the Desktop `deep_link` on completion or timeout. Ephemeral tasks omit the card and both links.
- Keep one unbounded waiter per job (owns cancellation by default; observers use `inspect` or `cancel_on_abort=false`). Same-process transport retries recover the original job via identical `client_request_key` and execution arguments; changing arguments requires a new key.
- Deadlines default to 43,200s total (10–43,200s) and 1,200s idle (60–7,200s); steering does not extend total time. Per-process concurrency (`advanced.max_concurrent_tasks`) defaults to 10 (1–20); lowering it leaves active jobs running. Console UI defaults to host/system language and chronological Live order, polling ~2s while visible and active, slowing when idle, and pausing when hidden; adjusting checkboxes highlights matching presets or **Custom**, choosing **Inherit Codex default** clears an override, and task controls belong to the originating chat/process.

#### Progress and timing

The bridge adds no planning prompt to a persistent `start`. It preserves explicit `developer_instructions` from the caller. When it aligns the working directory with the project root, it includes the originally requested relative subdirectory if needed.

The `progress` object in task snapshots reports the current `phase_code` and actual `elapsed_seconds`. `plan_done`, `plan_total` and `plan_current` come from `turn/plan/updated` and report completed steps, total steps and the active step’s title. With no plan the counts are zero and the title is empty. `command_count`, `failed_command_count` and `edit_count` count commands, failed commands and completed file edits. The final snapshot retains the last reported step counts.

A running command must go at least 45 seconds without output for `phase_code` to enter `waiting_command`. Waiting for an answer and finalization take precedence. Only in `waiting_command` does `waiting_command_seconds` report the full interval since the command started or last produced output, starting at 45. Each concurrent command has its own clock. The longest silent interval is shown. All other phases report zero.

#### Which images can appear

Only local images that Codex actually viewed through `imageView` or `ImageView` in the current turn are eligible. The plugin does not scan the project for other images. Codex Live checks the path, file type, and signature of each regular file. It accepts PNG, JPEG, WebP, GIF, and BMP files up to 16 MiB each. These limits are independent of the `images` attachments supplied at dispatch.

Live’s `POST /api/image` requires the host token and returns the verified original. The server checks the task, conversation, image ID, view event and file identity. Callers cannot supply a file path. The card requests images through its app-only callback and rechecks access on cache hits.

Thumbnails are limited to 180 KiB. For larger images, PowerShell with .NET `System.Drawing` on Windows or `sips` on macOS generates a JPEG thumbnail up to 480 pixels on its longest edge. Previews allow up to 640 KiB. PNG, JPEG, WebP and GIF images within that limit keep their original bytes. Larger previews use a resized PNG or, if needed, JPEG. If processing is delayed, the thumbnail stays visible while you retry. Linux can display web images within the respective limits.

On supported hosts, select `↗` to open a current workspace file. Only the bridge process running the task can offer this action. If an original has been replaced or deleted, its retained private snapshot can still appear in the preview without a file link.

#### Project alignment, creation, and continuation project checks

New persistent tasks and threadless native reviews require a real absolute `cwd` (internal/temporary paths such as `.gemini`, `plugin_data`, `.codex`, and `os.tmpdir()` are rejected); only standalone ordinary read-only tasks may choose `project_policy="none"`. Reading Codex's SQLite project registry directly requires Node.js 22.13+, 23.4+, or 24+ (older Node versions fall back to compatible JSON files). Use `codex_app_inspect(action="projects", cwd=..., search=..., limit=20)` for case-insensitive substring matching across all project names and root paths.

| `project_policy` | Allowed tasks | Behavior & constraints |
|---|---|---|
| `auto` (default) | New persistent tasks / reviews | Snaps subdirectories to their registered root (relative commands and writable roots align to the project root), appends the original relative path to developer instructions, reports `project_resolution="snapped_to_project_root"`, `requested_relative_dir`, and a verified server project ID when supported; CLI-only setups with a verified empty registry use ordinary directories directly. Missing `cwd`, unmatched/ambiguous projects, nested Git boundaries, or unreadable registries return `project_confirmation_needed` with `can_create_project`. |
| `use_cwd` | New persistent tasks / reviews | Runs in the exact requested directory with an optional `project_id` (Desktop versions that group by directory may list package threads separately). |
| `create_project` | New persistent tasks / reviews | Requires an absolute `cwd` and no `project_id`; creates only the final folder if its parent exists; rejects filesystem roots, home, top-level Desktop/Downloads/Documents, internal/temporary paths, and directories containing registered subprojects; existing roots are reused and nested Git repos can register separately. First creation opens `codex://threads/new?path=...`, waits up to 10s, reports `created_project`, or falls back to `create_project_pending` in the requested folder. |
| `none` | Standalone ordinary read-only tasks only | Uses an empty `PLUGIN_DATA/standalone` folder in read-only mode without a project ID; **rejected** with `project_id`, `workspace-write`, drafts, or code reviews. |

- **Project checks for direct MCP calls (advanced)**: Pass the server `project_id` from a previous successful structured result for the same thread as `expected_project_id` to `codex_app_continue`. The bridge checks the source thread before releasing a held session, resuming, or forking, and checks the resulting thread again before sending the prompt. If either check fails or the ID is unavailable, no prompt is sent. `codex_app_inspect(action="projects")` may include Desktop-local IDs, so do not copy an ID directly from that list. This option does not restrict `cwd`. Set `fork_policy="never"` to require the original thread; omit `expected_project_id` to keep default behavior.

#### Mid-turn questions (direct MCP)

When `needs_input=true`, read `pending_input` and follow `question_policy` even when `is_blocking=false`. Waiting pauses the idle timer while keeping the total deadline; answers must be submitted from the originating conversation via `codex_app_control` (never expanding original scope), followed by another `codex_app_wait`. On `auto_continued_on_timeout` or `stale_request`, inspect current state without resending. Codex Live shows up to 240 characters per answer.

| `question_policy` | Allowed `source` values | Notes |
|---|---|---|
| `ask_user` (default) | `user` | Present original questions and options to the user |
| `agent_triage` | `user`, `context` | `context` for established facts, `user` for user decisions |
| `agent_auto` | `agent`, `context` | `agent` for decisions within scope, `context` for established facts |
| `off` / native review | Disabled | Question tool disabled (always `off` for native reviews) |

To skip a group, omit `answers` and pass `skip=true`. Example single-question payload:

```json
{"action":"answer","job_id":"<job_id>","request_id":"<pending_input.request_id>","answers":[{"question_id":"path","values":["unit"],"source":"user"}]}
```

#### Isolated Git drafts, busy sessions, and session hold

- **Draft diff & safety details**: Drafts live under `PLUGIN_DATA/drafts/<draft_id>/repo` (50 MiB visible snapshot cap; keep secrets out of snapped files; tracked files matched by later ignore rules can still appear in patches while ignored untracked files are excluded). `codex_app_draft(action="diff")` returns up to the first **100,000 bytes**, setting `truncated: true` and returning `patchPath` for the full patch; draft leases prevent concurrent mutations while a turn runs. Direct MCP `action="apply"` requires the `snapshot` from `diff`, `draft_id`, and `confirm=true` (`stale_preview` requires re-review); `action="discard"` also requires `confirm=true`. Inspect recovery copies and working tree on `recovery_required`; `cleanup_pending` indicates remaining post-apply cleanup. After apply or confirmed discard, the next isolated write (omitting the old `draft_id`) starts a fresh draft; pass `draft_workspace=false` to return to the source directory; read-only follow-ups without a workspace selection stop if the old draft is unusable.
- **Locks, concurrency, session hold, and archiving**:

| Status / field | Meaning & action |
|---|---|
| `locked` (ordinary conflict) | No turn started. Retry the original thread with a new `client_request_key` + `fork_policy="never"`, or fork after approval with a new `client_request_key` + `fork_policy="force"` (plus `last_turn_id` if returned). |
| `held_by_other_window=true` | Held by another Antigravity window; release it there. Automatic forking and archiving are skipped even with `auto_fork_and_archive`. |
| `busy` | Active job/cleanup on the thread or process concurrency limit reached; wait and retry. |
| `archive_status="pending"` | Archiving the superseded bridge-owned original is queued and retries after later jobs only when the original is idle and unchanged. |
| `session_held=true` | Session is held, with `hold_id` and `hold_expires_at` returned. Release via `codex_app_control(action="release_session", thread_id=..., hold_id=...)` (console validates both IDs) and confirm `released=true` (failures may return `busy` or `not_held`). |

- **Session-hold qualification**: `advanced.keep_session_after_turn` and `advanced.on_writer_lock` are configured independently. Only confirmed, completed, draft-free persistent `start` / `continue` runs (including follow-ups to Desktop chats) qualify; each bridge process holds at most one session without counting toward concurrency. Temporary tasks, native reviews, drafts, cancellations, failures, and timeouts are skipped, as are sessions with queued messages, an active goal, running background terminals, other loaded conversations, or archive involvement. If the Codex CLI cannot run these checks, the task finishes normally and exits. If another tool queues a message and starts an unexpected turn while held, the bridge drops the hold and attempts to interrupt the turn; verify conversation and files before resending.

### Reverse protocol, workspaces, and recovery

- **Continuing Desktop chats & argument rules**: Keep `conversation_id` and call `antigravity_continue` with a new `job_id` per turn (`antigravity_continue` accepts only `conversation_id`, `prompt`, and `timeout_seconds`, rejecting `model`, `effort`, `cwd`, `project_id`, `require_project`, and `title`; rejected calls do not send a message—remove those fields and retry with the same `conversation_id`). Read `next_action` before retrying, and continue waiting with the same `job_id` while `running`. Recover missing IDs via `antigravity_inspect(action="conversations")` using title, project, `relative_dir`, and time (titles are single-line up to 120 chars, default `Codex delegation`, keep secrets out, prompts are never copied into titles, legacy entries may have null titles; verify `scope_unavailable` rows in Desktop). `antigravity_control(action="cancel")` detaches waiting only; stop enqueued Desktop turns inside Antigravity.

| Turn | Submit the message | Wait for the reply |
|---|---|---|
| 1 | `antigravity_start(title="Release plan", prompt="Draft a release plan.")` returns `C1` and `J1` | `antigravity_wait(job_id="J1")` |
| 2 | `antigravity_continue(conversation_id="C1", prompt="Add rollback steps.")` returns `C1` and `J2` | `antigravity_wait(job_id="J2")` |
| 3 | `antigravity_continue(conversation_id="C1", prompt="Summarize the revised plan.")` returns `C1` and `J3` | `antigravity_wait(job_id="J3")` |

- **Workspace matching**: Omit `cwd` and `project_id` for a standalone chat; pass an existing absolute `cwd` to match the deepest registered ordinary, Git, or multi-root project (falling back to standalone with a notice when unmatched); set `require_project: true` to stop before sending if unmatched; or query `antigravity_inspect(action="projects", cwd=...)` and pass `project_id` explicitly (excludes internal sidecar projects and reports skipped entries).
- **Error recovery**:

| Error code | What to do |
|---|---|
| `conversation_busy` | When `can_wait` is true, pass `active_job_id` to `antigravity_wait` as `job_id`; otherwise wait in Desktop for the chat to become idle. |
| `unknown_conversation` | Recover the bridge-created chat ID with `antigravity_inspect(action="conversations")`; check whether a `job_id` was supplied or `PLUGIN_DATA` changed. |
| `unknown_job` | A sidecar restart or job expiry can invalidate `job_id` while the chat may still exist; inspect conversations and check the last turn in Desktop. |
| `agentapi_unavailable` | The sender did not start; check executable and permissions, then retry the same conversation. |
| `delivery_uncertain` | Check the original chat in Desktop and do not auto-resend or open another chat; the next continue verifies Desktop state and logs, returning `busy` (optionally with `delivery_uncertain`) if completion is unconfirmed. |

- **Receipts, model catalog checks, CLI, and optional Codex rule**:
  - `antigravity_wait` reports workspace fields (`conversation_scope`, `project_id`, `project_matched`, `project_resolution`), model fields (`model_requested`, `model_reported`, `models_observed`, `model_source`, `effort_source`, `model_match`, `model_match_status`: `exact`, `mismatch`, `auto_routed`, `unreported`), and final-step usage `usage.input_tokens`, `usage.cache_read_tokens`, `usage.output_tokens` (preserved even when shortened replies are recovered from `transcript_full.jsonl`; replies over 200,000 characters set `reply_truncated: true`).
  - On tested Desktop builds, Claude Opus 5.5 and Sonnet 5.5 expose `low`, `medium` (default), and `high`, while the resolver keeps separate `max` support (distinct from `xhigh`). A newly discovered model earns **Bridge verified** only when requested by exact ID on turn 1 of a new chat and reported verbatim in the reply. Ambiguous names return `ambiguous_model`; well-formed full model IDs not yet listed (excluding internal routes and retired models) can be passed through without `effort`; Desktop rejections may include `suggested_models` without auto-retrying. Actual access depends on plan and administrator policy; see the [model guide](https://antigravity.google/docs/models.md) and [enterprise models](https://antigravity.google/docs/business/models/).
  - On explicit user request or **Refresh models** in the console (`codex_app_inspect(action="reverse_models", refresh=true, scan_history=true)` or `antigravity_inspect(action="models", refresh=true, scan_history=true)`, each flag controllable separately): fetches the [repository catalog](https://github.com/kks2385/antigravity-codex-pair/blob/main/catalog/reverse-models.json) (overridable with a trusted HTTPS or loopback HTTP `CODEX_BRIDGE_MODELS_CATALOG_URL`) and queries optional `agy --output-format json models` (5s timeout each; failures fall back to the last valid snapshot or bundled baseline), plus scans up to 128 KiB from the tail of the 30 most recent compact Desktop logs (storing only model IDs and timestamps—no prompt text or paths—excluding `*-tiered-*`).
  - Reverse registration CLI (writes `[mcp_servers.antigravity_bridge]` in `CODEX_HOME/config.toml`; sidecar listens on loopback with a random bearer token, requires no separate `agy` install, and still accepts standalone `pro`, `flash`, or `flash_lite`; disable the sidecar in Antigravity Desktop):
    ```sh
    node scripts/codex-app-mcp.mjs --reverse-status --json
    node scripts/codex-app-mcp.mjs --enable-reverse
    node scripts/codex-app-mcp.mjs --disable-reverse
    ```
  - Optional Codex project instruction (enabling the reverse bridge leaves your Codex rules untouched):
    > For the same task, keep `conversation_id` and use `antigravity_continue`. Wait with each new `job_id`. If the chat ID is missing, check `antigravity_inspect(action="conversations")` and ask if the match is unclear. Reserve `antigravity_start` for an independent topic or an explicit model or project change that requires a new chat. Never create a chat to bypass a busy, failed or uncertain turn.

---

## Local data and troubleshooting

- **Keep `PLUGIN_DATA` private**: Stores preferences, ownership records, `reverse-catalog.json`, `reverse-models.json`, drafts and recovery copies, reverse conversation metadata, and the local daemon connection token (when running MCP scripts directly without `PLUGIN_DATA`, some preference/state files fall back to `scripts/.bridge-preferences.json` and `scripts/.bridge-state.json`). Cross-process `jobs-snapshot.json` shares bounded metadata (title, activity, job ID, owner PID) without prompts, replies, or request keys. Cross-window session-hold discovery requires both a shared `PLUGIN_DATA/held-sessions.json` and the same `CODEX_HOME`, recording title, IDs, link, owning process, Codex config directory, and expiration time.
- **Codex Live history**: Finished tasks are kept for 3 days (72 hours after ending), up to the 20 most recently finished tasks across all conversations (starting and running tasks do not count). Each task has a shared limit of 500 events and 4 MiB of event text/output (draft previews read and redact up to 64 KiB on demand). Older files in `PLUGIN_DATA/live/` are removed during writes and cleanup. Traces can contain redacted prompts, replies, and command output tails—keep sensitive data out of tasks and commands.
- **Image paths** in `PLUGIN_DATA/live-images/` map task and image IDs to local files. The plugin deletes these mappings with their Live records and stores no image copies in this directory. Public image events expose only the ID, redacted filename, viewing time, and availability. Keep this directory private. A moved, modified, or deleted image may no longer open from the old record.
- **Retention and restarts**: Ordinary finished results stay in the originating process for 30 minutes (up to 100 ordinary finished jobs per process). When a question timed out and an unclaimed `completed` or `failed` result was produced (cancellations excluded), the process retains it for 12 hours, restoring normal retention after the first terminal `codex_app_wait`. After a restart, recover persistent history via `codex_app_inspect(action="thread_read")`; steering and cancellation require the originating process.
- **If a card is missing**, check that the host supports MCP Apps, the task is persistent and cards are enabled. For missing gallery images, check the original location, whether the file has changed, and the file type and size limits.
- **If the console is missing**, check plugin activation and host UI support. If a Desktop link fails, copy it and verify the Codex Desktop URL handler. For reverse connection errors, check **Codex Reverse Bridge** in the plugin settings and verify the registered project directory.

---

## Development, verification and model catalog checks

Run these commands from the source checkout. Offline tests use temporary repositories, mock services, and a stub for opening links. The first two commands require Node.js and Git. The last requires the Antigravity CLI (`agy`).

```sh
node --test
node scripts/pack-release.mjs --check
agy plugin validate --strict
```

- Add `--dry-run` to verify the ZIP in memory without writing an archive. For offline installer tests, set `CODEX_PAIR_RELEASES_API` to a local releases endpoint (the installer appends `/latest` or `/tags/<version>`).
- **Release verification** checks versions in both servers, the UI, and both languages of the README and changelog. It checks the repository images linked from each README and re-reads `dist/codex-pair-2.6.0.zip` to verify the file list, decompressed contents, CRC32, JSON syntax, and privacy rules. Tests, installer and maintenance scripts, CI configuration, and local state are excluded.
- **Scheduled model catalog checks**: A GitHub Actions workflow checks four public Antigravity sources every Monday and Thursday at 02:17 UTC (plus manual runs) and maintains a single marked review issue. Maintainers review changes, update `catalog/reverse-models.json`, and increment `revision`. Run `node scripts/check-reverse-models.mjs` locally for a read-only report.
- **Release & changelog convention**: Follow [docs/RELEASING.md](https://github.com/kks2385/antigravity-codex-pair/blob/main/docs/RELEASING.md) for releases and changelog updates—GitHub Releases use symmetric bilingual notes (Simplified Chinese first, English second) submitted via `--notes-file`, and repository history is maintained in parallel across [CHANGELOG.md](CHANGELOG.md) (Simplified Chinese) and [CHANGELOG.en.md](CHANGELOG.en.md) (English).

See also: [Recommended workflow](examples/pm-codex-workflow.md) · [简体中文 README](README.md) · [Release & changelog guide](https://github.com/kks2385/antigravity-codex-pair/blob/main/docs/RELEASING.md) · [Agent usage rules](rules/AGENTS.md)
