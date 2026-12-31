# Changelog

[简体中文](CHANGELOG.md) · [English README](README.en.md) · [Release & Changelog Guide](https://github.com/kks2385/antigravity-codex-pair/blob/main/docs/RELEASING.md)

All notable changes to **Codex Pair** (`codex-pair`) are documented in this file.

## [2.6.1] - 2027-01-01

### Fixed

- Fixed macOS `sips` image scaling for in-chat monitor card thumbnails and previews: removed the unused `--padColor` flag, added verified MIME extensions for temporary input files and `.jpg` output files, prevented `-Z` from upscaling smaller images, added a fallback explicit long-axis thumbnail encoding with decoded dimension verification before caching, and mapped deterministic encoding failures to `unavailable` instead of `retry_later`.
- Aligned macOS and Windows thumbnail conversion timeouts at 10 seconds and replaced naive `FF C0` scanning with segmented JPEG frame-header parsing (`jpegDimensions`) to avoid EXIF thumbnail and progressive-JPEG false matches.

### Upgrading

- Run `.\scripts\install.ps1` (or `-Version v2.6.1`) on Windows, or `sh scripts/install.sh` (or `--version v2.6.1`) on macOS/Linux, then reload Antigravity. macOS users are recommended to upgrade to v2.6.1.

### Release Asset

- `codex-pair-2.6.1.zip` contains 38 files, including both language versions of the README and changelog. Verified with `node --test`, `node scripts/pack-release.mjs --check`, `agy plugin validate --strict`, and GitHub Actions across `macos-latest`, Windows, and Ubuntu.

## [2.6.0] - 2027-01-01

### Added

- The **in-chat monitor card** follows the host theme and shows the task title, elapsed time and latest update. A 2-pixel segmented line tracks native plan steps. Without a plan, a subtle shimmer on the phase label signals activity. When the task ends, the card collapses to a single row about 44 pixels high. Select **Open in Codex** to view the thread when available.
- **Process images** come only from `imageView` or `ImageView` events in the current turn. The card shows up to four thumbnails. Select one or `+N` to browse the latest 20 images. Previews load in high resolution on demand. The toolbar shows the image dimensions. Scroll through tall images or click to switch between fit and actual size. Private snapshots are limited to 48 MiB per task and expire with it. Codex Live serves originals up to 16 MiB each through a token-protected endpoint.
- Select the command count at the bottom of the card to open the **command drawer**. It shows up to five recent entries, with **All** and **Failed** filters when there are failures. Select the edit count to see the file list. Expanded summaries preserve your reading position during updates. On supported hosts, `↗` opens a verified workspace file.

### Improved

- New persistent tasks retain the caller’s instructions and the relative subdirectory needed to match the project. The plugin adds no extra planning prompt. When Codex emits `turn/plan/updated`, the card and Codex Live show native step counts. Without a plan, the card shows the phase, elapsed time, command count and edit count. Codex Live numbers progress reports as **Update N**.
- The card shows the title, phase and counts as soon as the receipt arrives, then loads the summary and thumbnails. The footer identifies the model and reasoning effort. The three-line summary keeps the last line of the previous paragraph above the latest text as a long reply streams in. The previous summary fades up and out before the next appears from below.
- When a command produces no new output for 45 seconds and enters `waiting_command`, the card and Codex Live show a pulsing amber dot and the time since the last output. The dot stays still with reduced motion enabled. `waiting_command_seconds` reports the full silent interval in seconds during this phase and zero otherwise.
- On the Codex Live timeline, instructions sent from the console appear in lightly tinted cards with a thin border, an arrow and a **Steering** label. Long instructions start collapsed. Once expanded, they stay open as new updates arrive.
- The solid square beside the timer becomes more prominent when you hover over the card or focus the button with the keyboard. Select it to choose **Stop** or **Keep**. The single-use confirmation token is valid for that task for 10 seconds.

### Changed

- **Codex Live** follows the host theme. Its two-row sticky header keeps the task selector, **Brief** and **Details** controls, project, progress, elapsed time and token count for the current turn in view. Expand the task prompt in place.
- **Brief** connects updates with small icons and a thin vertical line. Related images appear below each update. Select a thumbnail or the image count beside **Activity** to open the full-screen gallery. When the task finishes, Brief collapses the execution history by default and shows the full result in its original order. It preserves your place while you read earlier entries.
- **Details** groups consecutive image views. Each command takes one line by default. Select it to see the full command and output.
- The installation guide includes a request you can paste into an Antigravity chat to install the plugin and run its health checks.

### Fixed

- Files in sibling folders whose names start with the workspace name no longer appear as relative paths inside the workspace. Redaction preserves backticks around inline code, and the sidebar renders inline code correctly inside bold text.

### Compatibility

- Clients without UI support retain the original nine forward tools. Ephemeral tasks do not show a card.
- If dispatch shows `inline_card_recommended: true` or `next_action` requests a card, call `codex_app_monitor_card(job_id=…)` once per task before `codex_app_wait`. Only the app can call `codex_app_monitor_action`. It is hidden from the model.
- **Advanced settings → Interface → In-chat monitor card** in the console controls `advanced.inline_monitor_card`, which defaults to on. Turning it off keeps text replies and available Codex Live links without adding an empty frame to new tasks. Switching workflow presets preserves this setting.

### Upgrading

1. Let active tasks finish and back up any local edits to plugin files. If upgrading from v2.2.x or earlier, follow the [migration instructions](https://github.com/kks2385/antigravity-codex-pair/blob/main/README.en.md#install-or-upgrade) for drafts and reverse calls first.
2. From the repository root, run `.\scripts\install.ps1 -Version v2.6.0` on Windows or `sh scripts/install.sh --version v2.6.0` on macOS or Linux. Alternatively, extract the release ZIP to `~/.gemini/config/plugins/codex-pair` with `plugin.json` directly inside that directory.
3. Enable Codex Pair and reload Antigravity. In the plugin directory, run `node scripts/codex-app-mcp.mjs --version` and `node scripts/codex-app-mcp.mjs --doctor` to verify the version and connection.

### Release Asset

- `codex-pair-2.6.0.zip` contains 38 files, including both language versions of the README and changelog. The README images and animations load from the repository and are excluded from the ZIP.
- Verified with `node --test`, `node scripts/pack-release.mjs --check`, and `agy plugin validate --strict`.

## [2.5.0] - 2026-12-30

### Added

- **Optional post-turn session hold and Desktop handoff (`advanced.keep_session_after_turn`)**: Keep the latest eligible finished Codex session open for `5m`, `10m`, `15m`, or `30m` (default `off`) so you can inspect results read-only in Codex Desktop without taking the writer lock away from Antigravity. Includes idle/safety qualification checks before retaining, automatic handoff when resuming a held thread for a follow-up or review, confirming a revert, or applying or discarding a related draft, cross-window lock and auto-fork/archive protection (`held_by_other_window`), **Release to Codex App** and **Release & open in Codex** console actions, and `codex_app_control(action="release_session", thread_id=..., hold_id=...)`.
- **Optional continuation project verification (`expected_project_id`)**: Direct MCP callers can pass a thread's server `project_id` from a previous successful structured result to `codex_app_continue` to verify project assignment before handing off a held session, resuming, or forking, and again before sending the prompt (contributed by `@sslkl` in [#2](https://github.com/kks2385/antigravity-codex-pair/pull/2), refined with preflight `thread/read` verification, whitespace normalization, failure text alignment, and unsubmitted Live trace cleanup).

### Changed

- **Documentation overhaul & Simplified Chinese default homepage**: Made Simplified Chinese the default repository homepage (`README.md`) and moved English to `README.en.md` (replacing `README.zh-CN.md`). Reordered core capabilities around bidirectional collaboration, in-Antigravity live progress, per-task tier selection, project matching, and optional mid-turn question handoff; highlighted the Antigravity + Codex iterative debate and defensive execution workflow; folded legacy migration instructions; separated everyday usage from the advanced MCP technical reference; updated `examples/pm-codex-workflow.zh-CN.md` and `examples/pm-codex-workflow.md`; and refreshed the 4K bilingual console + Codex Live screenshots (`docs/media/console-live-zh.png`, `docs/media/console-live-en.png`) for v2.5.0.

## [2.4.0] - 2026-12-26

### Added

- **4-tier mid-turn Codex question handoff (`advanced.question_policy`)**: Codex can ask structured questions during a turn (`item/tool/requestUserInput`). The console offers four policies under **Collaboration & Timeouts**: `ask_user` (default), `agent_triage`, `agent_auto`, and `off` (disabled for native review). Pending groups wake the current waiter and accept an answer or a skip through `codex_app_control(action="answer", ...)`. The read-only **Codex Live** pane shows redacted questions, responses, and their sources; entire groups marked secret are skipped automatically.
- **5-minute unanswered auto-continue & 12-hour result retention**: Each unanswered question group expires after five minutes and automatically sends an empty answer so Codex can continue. Unclaimed completed or failed results from these jobs remain available for 12 hours in the original bridge process until collected by `codex_app_wait`.
- **Codex Desktop project alignment & `codex_app_inspect(action="projects")`**: New persistent tasks and threadless review runs check the local project registry before launch. `project_policy="auto"` (default) aligns a subdirectory to its registered root and passes a verified server project ID when available; `use_cwd` keeps an exact directory; `none` uses a managed empty folder for standalone read-only tasks.
- **One-click Codex Desktop project creation (`project_policy="create_project"`)**: Can create a missing final folder and open Codex Desktop once via `codex://threads/new?path=...` to register a new project (grouping previously unassigned conversations from that directory). Existing roots are reused and independent nested Git repositories can be registered separately; an unconfirmed request proceeds in the requested directory with `create_project_pending`.
- **Streamlined project confirmation & `Other` lookup**: Project confirmation uses `can_create_project` to recommend creation only for eligible folders. With no working folder, read-only users can choose standalone mode; for multiple folders, select the primary one. **Other** accepts a full path or a short name for case-insensitive name and root matching via `codex_app_inspect(action="projects", search=...)`.

### Changed

- **Workspace path rules & cleaner Git draft isolation**: Supply an absolute workspace path for persistent dispatches or explicitly choose standalone read-only work, and handle `project_confirmation_needed` before retrying; a verified empty registry allows ordinary directories directly. New isolated Git draft threads inherit their child draft directory and verify the effective `cwd` and sandbox before starting a turn, avoiding temporary trust entries in `~/.codex/config.toml` on supported Codex versions.
- **Shared-workspace documentation**: Added guidance across bilingual READMEs and `examples/pm-codex-workflow*.md` recommending a shared workspace folder between Antigravity and Codex Desktop.

## [2.3.2] - 2026-12-24

### Improved

- **Reliable Codex Live button on dispatch**: `sidecars/live/main.mjs` now registers a one-shot runtime entry (`live-sidecar.json` with `pid`, `port`, `instance_id` and `started_at`, without storing UI tokens) once listening with a valid token, and exposes a lightweight `GET /healthz` probe while keeping `/api/live` and `/api/live/diff` strictly POST + token-authenticated. `scripts/codex-app-mcp.mjs` verifies the live instance on demand for confirmed active persistent dispatches, returns `live_link` in both text and `structuredContent`, and guides the agent via `next_action` and `rules/AGENTS.md` to call `codex_app_wait` and surface `[Codex Live](sidecar://codex-pair/live/)` in the final user-facing waiting reply rather than only inside a collapsed pre-tool step.
- **Unified 3-day / 20-task Codex Live retention**: Decoupled Codex Live trace retention from the 30-minute MCP in-memory result cache. Finished traces are now kept for 72 hours (`finished_at`), capped at the 20 most recently finished tasks across all conversations (active tasks do not count toward the cap, and ephemeral or trace-less summaries are excluded). Disk pruning, snapshot listing and draft diff reads share one retention rule, and the side pane states the rule in both the empty state and footer.
- **200,000-character responses & 4 MiB event budget**: Raised `agentMessage` and native review display limits from 16,000 to 200,000 characters and per-task event budgets from 1 MiB to 4 MiB. Protected the latest final response and review from budget eviction, kept growing prefixes instead of clearing streaming replies on budget cuts, safeguarded redaction across truncation boundaries, and added incremental byte/char tracking, cached trace summaries and DOM reuse when only the task list changes.
- **Multi-dispatch auto-follow & same-thread numbering**: Ordered tasks within the current conversation strictly by `started_at` descending so finishing a newer concurrent task no longer jumps back to an older running one. Fixed `conversationJobIds()` negative-match caching, expanded cold-start transcript backfill to 8 MiB, and supported forked receipts and fork title inheritance. Added local start timestamps (with dates across days and seconds on same-minute collisions), `-1` / `-2` / `-3` turn suffixes whenever a Codex thread has multiple turns in the same conversation (no suffix on single-turn threads), current-conversation counts, an inline **Back to latest** prompt when browsing earlier tasks or receiving a quick completion, 2-second visible idle polling, and unfocused-pane stale-focus handling.

### Fixed

- **Windows installer directory lock fallback**: `scripts/install.ps1` now falls back to in-place file updates with staging and rollback when Antigravity holds a lock on the plugin directory during an upgrade.

## [2.3.1] - 2026-12-21

### Changed

- **Dispatch progress & writer-lock avoidance**: Updated `rules/AGENTS.md`, `plugin.json`, READMEs and workflow examples so active persistent dispatches (including after a fork) share `[Codex Live](sidecar://codex-pair/live/)` on each dispatch when the sidecar is running, while holding the Codex Desktop `deep_link` until the completion or timeout report (unless requested upfront) to avoid accidentally taking a Codex Desktop writer lock mid-run. Ephemeral checks omit both Codex Live and Desktop links.

## [2.3.0] - 2026-12-21

### Changed

- **Renamed plugin to `codex-pair` for Antigravity Marketplace**: Renamed from `antigravity-codex-pair` to `codex-pair`. The MCP prefix is now `mcp_codex-pair_codex-app_`, leaving 39 characters for each tool name (passes `agy plugin validate --strict` with 0 errors and 0 warnings). The display name (**Codex Pair**), `codex-app` server key, tool names and GitHub repository are unchanged.
- **Official Marketplace manifest metadata**: Added `$schema`, `license` (`LicenseRef-MITNC-1.0`), `keywords`, and a shortened Marketplace description in `plugin.json`. The release archive is now `codex-pair-2.3.0.zip`.
- **Updated plugin URIs**: Updated the console URI to `ui://codex-pair/console.html` and the Codex Live link to `sidecar://codex-pair/live/`. Codex Live still recognizes the previous server names in conversation logs.

### Added

- **Cross-platform one-line installers & CLI install**: Added PowerShell (`scripts/install.ps1`) and POSIX shell (`scripts/install.sh`) installers that download GitHub Release assets or use a local ZIP, validate the package before replacing an installation, restore the backup if the switch fails, leave older plugin directories in place, and run `--doctor`; also added `agy plugin install https://github.com/kks2385/antigravity-codex-pair` support.
- **Gemini Helium in reverse model catalog (`revision: 2`)**: Added **Gemini Helium** with four effort levels and a default of `high` (aliases `Helium` / `氦`). Gemini Neon, Carbon, Hydrogen and Argon retain their previous Gemini 4 names as aliases and keep their existing API IDs.

### Upgrading from `antigravity-codex-pair` 2.2.x

1. Finish active jobs and apply or save pending drafts with the old plugin. Keep the old data directory. The new plugin stores data separately under `~/.gemini/antigravity/plugin_data/codex-pair`.
2. If reverse access is enabled, run `node scripts/codex-app-mcp.mjs --disable-reverse` in the old directory. The new plugin detects the old registration without rewriting it.
3. Disable the old plugin, install and enable `codex-pair`, reload Antigravity and check your preferences. To restore reverse access, run `node scripts/codex-app-mcp.mjs --enable-reverse` in the new directory, enable **Codex Reverse Bridge** under **Automations / Sidecars** and reload Codex.

## [2.2.1] - 2026-12-18

### Improved

- **Codex Live completion hierarchy**: Preserves `agentMessage.phase` (`commentary`, `partial_answer`, `final_answer`) and independent `review` flags across bidirectional deduplication, renders non-empty public reasoning summaries directly inline in a quieter secondary style, and collapses intermediate steps plus the completed plan into an expandable **Worked for … / 执行过程 · 用时 …** summary above the final response once a turn finishes with an unambiguous final result (keeping edited files and draft diffs independent).
- **Reading & scroll protection**: Auto-collapses and scrolls to the start of the final response when following a live run to completion, keeps the process expanded and preserves scroll position, focus and text selection if the user is reading earlier steps, and keeps manual toggle state across polls.
- **Expandable long histories & retention**: Stopped storing empty completed `reasoning` and `plan` placeholders, released raw command output buffers after completion, raised trace retention to `500` real events / `1 MiB` (reclaiming oldest command outputs before dropping any step), and replaced the unclickable earlier-omitted notice on long running/unfolded timelines with a clickable **Show/Hide N earlier entries** fold (mutually exclusive with the completed process fold).
- **Multi-turn switching & round labels**: Same-title tasks now display chronological round numbers with local start times (`Title (Turn 1 · HH:MM)` / `标题（第 1 轮 · HH:MM）`) instead of 8-character job IDs, newly started active turns in the current conversation auto-switch once without fighting manual switches back to earlier turns, and the task switcher remains visible whenever more than one task exists.

### Fixed

- **Conversation binding in real Antigravity transcripts**: Decodes per-field JSON-encoded `ToolName`, `ServerName` and `Arguments` in compact `transcript.jsonl` logs, pairs anonymous `GENERIC` dispatch receipts and background `codex_app_wait` rows strictly by planner step slots and trusted server names (rejecting shell `exit_code` outputs and prompt text references), and performs bounded backward backfill (up to `4 MiB`) on cold starts for transcripts larger than `512 KiB`.
- **Dropdown chevron spacing**: Wrapped all 10 `<select>` controls across Codex Live and the MCP App console in a CSP-safe pure CSS `.select-wrap` with an inset `::after` chevron (`13px` from the right edge, `34px` text clearance, disabled opacity styling and synchronized `#jobsWrap` visibility).

## [2.2.0] - 2026-12-17

### Added

- **Native read-only Codex Live side-pane sidecar (`sidecars/live/`)**: Powered by bounded local live traces (`scripts/lib/live-trace.mjs`), to follow the active conversation's Antigravity prompts, plans, reasoning summaries, collapsible commands, steering messages, responses, edited files and saved draft diffs inside Antigravity without taking a Codex Desktop writer lock.
- **Shared console & Live preferences**: Added `advanced.max_concurrent_tasks` (integer `1–20`, default `10`, previously fixed at `3`), `advanced.ui_language` (`null` for auto, `"zh-CN"`, or `"en"`), and `advanced.live_order` (`"chronological"` default or `"newest_first"`) to the MCP preference schema and the console's **Advanced settings**, sharing interface preferences across both the console and **Codex Live**.

### Changed

- **Unified identity under `antigravity-codex-pair`**: Unified the plugin package, repository, install directory, default data directory, draft owner, console URI (`ui://antigravity-codex-pair/console.html`), online catalog URL, reverse MCP managed block markers and model patrol issue markers under `antigravity-codex-pair`. The release archive is `antigravity-codex-pair-2.2.0.zip`.
- **Updated display name**: Updated the marketplace-ready `displayName`, console title and MCP client title to **Codex Pair** (`plugin.json` description now also reflects Antigravity/Gemini and Codex/GPT bidirectional pairing). The `codex-app` service key and all `codex_app_*` / `antigravity_*` tool names remain unchanged.
- **Redesigned icon & bilingual console**: Redesigned `assets/logo.svg` and `assets/console.html` across light and dark themes, adding syntax-colored draft diff rendering and clarifying the quota heading as **Codex quota remaining** / **Codex 剩余额度**.
- **Reorganized docs & workflow guide**: Reorganized the top section of `README.md` and `README.zh-CN.md` around the four core capabilities and an optional recommended collaboration workflow, and rewrote `examples/pm-codex-workflow.md` and `examples/pm-codex-workflow.zh-CN.md` with role division, an end-to-end example and a copyable rules snippet.

### Fixed

- Codex Live follows the current conversation until the user selects another task. It authenticates both POST endpoints through the sidecar SDK and reads redacted draft previews only on demand.
- Public replies and native reviews now stream into bounded traces with stable step numbers. Temporary threads leave no Live history, and reverting a thread clears its traces across bridge processes.
- Changing the interface language or activity order preserves first-run setup. The console ignores stale preference reads and saves only the timeout and concurrency values the user changed.
- Both READMEs use absolute links to the four repository images so the release ZIP stays small.
- Enabled repository-local `core.longpaths=true` when cloning isolated Git drafts on Windows so nested draft packs do not fail on `MAX_PATH`.

### Upgrading from `antigravity-codex-bridge` 2.1.x

1. Let active jobs finish and apply or save any pending isolated Git drafts under `antigravity-codex-bridge` (the new version checks for `antigravity-codex-pair` as the draft owner).
2. If you enabled the reverse bridge, run `node scripts/codex-app-mcp.mjs --disable-reverse` in the old plugin directory first.
3. Install `antigravity-codex-pair` into `~/.gemini/config/plugins/antigravity-codex-pair`, disable the old plugin and enable the new one, then reload Antigravity. To restore reverse access, run `node scripts/codex-app-mcp.mjs --enable-reverse` in the new directory, confirm **Codex Reverse Bridge** is enabled under **Automations / Sidecars** and reload Codex.

## [2.1.2] - 2026-12-16

### Compatibility

- `codex_app_draft(action="apply")` now requires the `snapshot` returned by the reviewed `diff`, along with `draft_id` and `confirm=true`. Direct MCP callers that omitted it must update their calls. The console already supplies it. Review and confirm again after `stale_preview`.

### Fixed

- An isolated write can start a new draft in the original working directory after application, cleanup or confirmed discard. An expired draft ID or an unresolved recovery still stops the request. Read-only follow-ups never switch workspaces implicitly.
- Draft patches preserve the reviewed bytes across source line-ending rules. They include tracked draft additions covered by later ignore rules and exclude ignored untracked files. On POSIX systems, existing files retain their original read and write permissions.
- A Desktop interruption ends the current reverse wait without exposing an unconfirmed reply or blocking future turns. Recovery and full-log lookups stay within the marked turn. A final planner error clears earlier answer candidates.
- `thread_read` includes native review results. Failed archive attempts move to the end of the queue.
- Steering waits up to ten seconds for acknowledgement. A timeout or mismatched turn returns `uncertain`. The console explains how to avoid duplicate instructions.
- The plugin manifest now uses a string repository URL to match the Antigravity schema.

### Changed

- Shortened the always-on bridge rules (`rules/AGENTS.md`) while retaining the workflow, permission and reporting requirements.

## [2.1.1] - 2026-12-16

### Changed

- Reverse MCP instructions, tool descriptions and `next_action` now guide Codex to reuse `conversation_id` for follow-ups and wait with each turn's `job_id`. The recursion guard suppresses the instructions along with the tools.
- Reverse history stores short titles and shows recent activity first, including project subdirectories when available. An unverifiable legacy project no longer blocks the rest of the list.

### Fixed

- `antigravity_continue` reports all creation-only arguments together before sending a message. Busy chats identify a waitable job only when the sidecar can confirm it is running.
- Confirmed failures to launch `agentapi` restore the previous conversation record. Possible deliveries remain protected against automatic resubmission. Unknown jobs and conversations now have distinct recovery guidance.

## [2.1.0] - 2026-12-16

### Changed

- Renamed **Codex App Bridge** to **Antigravity Codex Bridge**. The plugin and [repository](https://github.com/kks2385/antigravity-codex-bridge) now use `antigravity-codex-bridge`. The release archive is `antigravity-codex-bridge-2.1.0.zip`.
- The plugin installs in `~/.gemini/config/plugins/antigravity-codex-bridge`. When `PLUGIN_DATA` is unset, the default data directory is `~/.gemini/antigravity/plugin_data/antigravity-codex-bridge`. New Git drafts record `antigravity-codex-bridge` as their owner.
- The MCP App console now opens at `ui://antigravity-codex-bridge/console.html`. The `codex-app` service key and all forward and reverse tool names remain unchanged.
- The `mcp_servers.antigravity_bridge` block in Codex now uses `# BEGIN antigravity-codex-bridge managed reverse MCP` and `# END antigravity-codex-bridge managed reverse MCP`. The model catalog workflow marks its review issue with `<!-- antigravity-codex-bridge:reverse-models -->` and `<!-- /antigravity-codex-bridge:reverse-models -->`.
- On-demand model refreshes now read the [online catalog](https://raw.githubusercontent.com/kks2385/antigravity-codex-bridge/main/catalog/reverse-models.json) by default.
- Reorganized the English and Simplified Chinese READMEs. Both open with eight key features, cover installation and everyday use first, and group advanced settings and technical reference material in the second half.

### Upgrading from `codex-app-bridge` 2.0.0

1. Let active jobs finish and back up plugin data and recovery files. Apply or save pending draft changes with the old plugin because the new version checks for the new draft owner.
2. If you enabled the reverse bridge, run `node scripts/codex-app-mcp.mjs --disable-reverse` in the old plugin directory before replacing it.
3. Replace the old plugin directory with `antigravity-codex-bridge`, enable the new plugin and reload Antigravity. To restore reverse access, run `node scripts/codex-app-mcp.mjs --enable-reverse` in the new directory, enable **Codex Reverse Bridge** under **Automations / Sidecars** and reload Codex.

## [2.0.0] - 2026-12-15

### Upgrading from 1.0.0

- Start, continue and native review now return in the foreground at the handshake or after the startup window. Post the confirmed Desktop link immediately. Attach one background `codex_app_wait` to a still-active job and end the turn. Omitting `wait_seconds` on that waiter waits for completion.
- Replace `codex_app_cancel` with `codex_app_control(action="cancel", job_id=…)`. Use `codex_app_inspect(action="jobs")` for foreground status. The primary unbounded waiter owns cancellation by default.
- A writer lock prompts by default. Choose retry or fork explicitly, or set `on_writer_lock` to `auto_fork_and_archive` to restore automatic handling. Use `fork_policy` for new calls. A locked or uncertain archive can be retried after subsequent jobs if the original thread is still eligible.
- Existing workflow choices load with v2 advanced defaults. The next preference update saves schema version 2. Isolated writes and reverse registration remain opt-in.

### Added

- A self-contained English and Simplified Chinese MCP App console for settings, diagnostics, quota, progress, job controls and Git drafts. UI clients receive the console in addition to the nine core tools.
- Bounded, atomically updated job summaries across local processes. The originating process handles steering, cancellation and full results. The native opener validates persistent thread ownership.
- Native inline review, mid-turn steering and a previewed latest-turn revert. **Revert changes conversation history only. Files on disk remain unchanged.**
- Isolated Git drafts that capture visible local edits, compare changes against a private baseline and check for conflicting edits before applying a patch. Recovery copies and staged content are preserved during integration.
- Optional Codex-to-Antigravity Desktop conversations via the Codex Reverse Bridge sidecar, managed Codex registration and recursion guards. Cancelling the reverse wait leaves any submitted Desktop work under Desktop control.
- Reverse calls support standalone conversations, ordinary and Git folders, multi-root project matching, explicit project selection and a required-project option. Project inspection reports skipped entries. Replies identify the conversation scope and requested model.
- Three workflow cards show the differences between **Choose per task**, **Standard defaults** and **Minimal defaults** before selection.
- New Desktop conversations accept English or Chinese model names and thinking levels, explicit IDs and API aliases. Automatic selection uses Desktop Pro routing. Receipts identify the selection source, exact match, mismatch, automatic routing or missing report, along with observed models and final-step token counts.
- The bundled Claude Opus 5.5 and Sonnet 5.5 choices match the tested Desktop list of Low, Medium (default) and High. The resolver and console retain separate support for Max (`max`) and Extra (`xhigh`) when listed for a model.
- The sidecar recognizes semicolon-delimited unknown-model errors and preserves up to 1,200 characters of sanitized Desktop error text, including available model IDs.
- The console and both inspect tools share a versioned family catalog. An explicit refresh checks the repository snapshot and optional CLI. Bounded history scans are opt-in. Only exact initial replies verify new models. Older confirmations become observations. Reference models stay collapsed and internal routes stay out of the picker.
- A twice-weekly maintenance workflow checks four public Antigravity sources and maintains one review issue. The plugin uses the reviewed JSON catalog independently of this workflow.
- Desktop follow-ups use the target project's environment and verify uncertain deliveries before continuing. The bridge recovers shortened final replies from matching full transcript steps, preserves answers across checkpoints and flags replies over 200,000 characters.
- Offline protocol, UI, multi-process, Git integration and release archive tests. The release check validates the packaged runtime, manifests and privacy constraints.

## [1.0.0] - 2026-12-14

First open-source release of Codex Pair, previously known as `codex-bridge`.

### Added

- **First-use preference onboarding (`codex_app_preferences`)**: Pure local JSON preference persistence (`${PLUGIN_DATA}/preferences.json`) without spawning Codex, supporting `interactive`, `default_fast`, `minimal`, and custom presets (`tier_prompt`, `receipt_card`, `confirm_before_write`).
- **One-command diagnostics (`--doctor`)**: Run `node scripts/codex-app-mcp.mjs --doctor` to verify Node.js runtime, resolved Codex CLI binary, `codex app-server` handshake, active defaults, and model catalog availability.
- **Expanded cross-platform CLI discovery**: Added automatic path detection for `nvm`, `fnm`, `volta`, `mise`, and `asdf` alongside npm, PATH, and Homebrew.
- **Bilingual documentation & optional workflow templates**: Added English (`README.md`) and Simplified Chinese (`README.zh-CN.md`) docs, plugin vector logo (`assets/logo.svg`), and optional PM—Codex collaboration templates under `examples/`.
- **Automated test suite, release packager & CI**: Added zero-dependency mock `codex app-server` regression tests (`tests/`), clean release bundle packager (`scripts/pack-release.mjs`), and GitHub Actions workflow across Windows, macOS, and Linux.

### Changed

- Renamed public plugin and repository to `codex-app-bridge` (`Codex App Bridge`) to avoid namespace collision and reflect direct `codex app-server` protocol integration.
- Internationalized MCP tool descriptions, parameter schemas, and diagnostic errors to concise English.
- Split personal domain skills and host-specific preferences out of the core bridge plugin.

---

## Earlier versions (`codex-bridge` v1.0.0–v1.6.0)

- **v1.6.0**: Added three-stage job timeout management (startup handshake 120s, inactivity idle timeout 60–7200s default 1200s, total timeout up to 43200s), progress tracking, and clean process-tree teardown on cancel/shutdown.
- **v1.5.0**: Added `service_tier` (`default` / `priority` / `ultrafast`), foreground `codex_app_inspect` (`models`, `rate_limits`, `threads`, `thread_read`), single-line persistent thread `title`, local `images` attachments, and structured usage/quota receipt reporting.
- **v1.4.0–v1.4.1**: Migrated `codex_app_start` and `codex_app_continue` to Antigravity native background tools (`background: "always"`) and added `${PLUGIN_ROOT}` / `${PLUGIN_DATA}` cross-platform portable layout.
- **v1.3.0–v1.3.1**: Added hybrid `wait_seconds`, `codex_app_wait`, `codex_app_cancel`, `client_request_key` idempotency, cancel decoupling, and atomic state-file locking.
- **v1.0.0–v1.2.0**: Replaced `codex mcp-server` with a zero-dependency Node.js ESM MCP server speaking official `codex app-server --listen stdio://`, adding `ephemeral` vs. persistent thread routing, `codex://threads/<id>` deep links, automatic `thread/fork` on writer-lock conflict, and safe bridge-owned thread archiving.
