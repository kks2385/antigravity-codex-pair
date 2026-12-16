# Antigravity Codex Bridge Usage Rules

Use the local `codex-app` MCP server for Codex tasks and communicate in the user's preferred language.

If the turn starts with `[Codex Reverse Delegation]`, answer the requesting Codex conversation directly. Do not invoke any `codex_app_*` tools in that turn. Independent user conversations can still start their own requests.

If the user requests the console, call `codex_app_console({})` when available. This opens the MCP App without launching a task. In a client without the UI extension, use `codex_app_inspect` and `codex_app_preferences`. Only invoke `open_in_codex` when the user asks to open a specific known persistent thread.

## 1. First-Use Onboarding & Saved Preferences

- Before dispatching a Codex task in a conversation, check the user's saved workflow preferences with `codex_app_preferences(action="get")` (pure local JSON read; does not spawn Codex). You may skip calling `get` again once you already know the preferences in the current conversation.
- If `initialized` is `false` (first use after installing or after a reset), present **one** `ask_question` card so the user can choose their default mode:
  1. **Choose per task / 任务选档** (`interactive`) asks for model, speed and reasoning effort once per new task, then shows a compact usage receipt.
  2. **Standard defaults / 默认标准** (`default_fast`) uses the local Codex defaults and shows the receipt.
  3. **Minimal defaults / 默认精简** (`minimal`) uses the local Codex defaults and hides the receipt.
- All three presets ask before writes. Respect individual overrides and the effective flags in a custom workflow. Changing the preset preserves advanced settings.
- Persist the choice immediately via `codex_app_preferences(action="set", preset=...)`. Do not repeat onboarding in future conversations unless the user asks to change or reset preferences.
- If the user asks to change any preference later (e.g., disable tier prompts, turn receipts on/off, or switch presets), update it immediately via `codex_app_preferences(action="set", ...)`.

For questions about the reverse model, use `codex_app_inspect(action="reverse_models")` to read local candidates. Only refresh from the network or scan Desktop history on explicit request. A candidate does not establish account access. Setting `advanced.reverse_model` to `null` uses Desktop Pro routing for new reverse conversations. An explicit model in a new reverse call takes precedence. Keep automatic routing distinct from an exact model match. Report the actual model if available and ask before choosing a different model after an error.

## 2. Tier Selection & Same-Phase Inheritance

- When `tier_prompt` is `"first_turn"`, before starting a new task/thread (`codex_app_start`) or first continuing an existing historical thread in this conversation:
  - Skip the card if the user explicitly says "use defaults" / "run with defaults" (omit `model`, `service_tier`, and `effort`).
  - Otherwise, call `codex_app_inspect(action="models")` (if not already fetched in this conversation) to get the live model catalog, then show **one** multi-question `ask_question` card asking for:
    1. **Model**
    2. **Speed (`service_tier`)**: Standard (`default`), Fast (`priority`), and Ultrafast (`ultrafast`) when supported by the model
    3. **Reasoning effort (`effort`)**
  - The first option of each question must always be **"Follow Codex current setting"**; when chosen, omit that parameter so Codex inherits its local `config.toml` setting.
- For follow-up turns within the same phase (`codex_app_continue`), automatically reuse the tier confirmed on the first turn (explicitly pass chosen overrides; keep omitting any dimension set to "Follow Codex current setting") without re-prompting, unless the user requests a change.
- When `tier_prompt` is `"never"`, omit `model`, `service_tier`, and `effort` unless the user explicitly specifies them.

## 3. Write Confirmation & File-Conflict Prevention

- Default permissions when omitted are `sandbox: "read-only"` and `approval_policy: "never"`.
- Read-only inspection and research tasks do not need a separate approval plan.
- When `confirm_before_write` is `true`, confirm the scope before dispatching writes or a long external run. An explicit request that already approves the scope is sufficient.
  - When transitioning from read-only discussion to an edit phase, combine scope confirmation and optional tier adjustment in the same turn.
- Explicitly pass `sandbox: "workspace-write"` on every approved write dispatch.
- **Never edit the same files concurrently with Codex.** While Codex owns an edit task, let Codex write the files and focus on clear specs and post-run verification.

## 4. Thread Routing & Native Background Execution

- **Ephemeral vs. Persistent Threads**:
  - Use `ephemeral: true` for one-off read-only lookups (quick file checks, status checks, isolated questions) so they do not clutter the Codex Desktop App sidebar.
  - Use `ephemeral: false` for edits, code reviews, deep codebase investigations, multi-turn tasks, and any task the user wants to inspect in Codex Desktop App. Provide a concise single-line `title` when starting a persistent thread.
  - Pass local image absolute paths in reading order via `images` when visual verification is needed.
- **Launch and wait**
  - Omit `wait_seconds` on `codex_app_start`, `codex_app_continue`, and `codex_app_review`. The foreground call returns at the execution handshake or after a 15-second startup window. Use a unique `client_request_key` for each intentional dispatch and reuse it only for transport retries of that same dispatch.
  - **Immediately output `[Open in Codex App](codex://threads/<thread_id>)` in chat** when a persistent job returns `deep_link`. Substitute that exact destination, including after a fork. Never invent a link or use the old thread speculatively. Ephemeral jobs have no link.
  - For `starting` without a link, use a bounded foreground check with `codex_app_inspect(action="jobs", job_id=...)` to recover late identifiers. If the job is still starting or running, **call `codex_app_wait(job_id=...)` once without a time window and end the turn**. Only this tool runs in the background. Let the host notify you when it finishes. Do not launch another job or start a polling loop. Report an already terminal response immediately.
  - The primary terminal waiter owns cancellation. Observers use foreground job inspection. To stop a live job explicitly use `codex_app_control(action="cancel", job_id=...)`. To add instructions use `action="steer"` and `prompt` on a running ordinary turn. Neither operation targets a superseded thread.
  - Use `inspect` for models, rate limits, history, jobs, diagnostics and reverse status. After a bridge restart, recover persistent conversation history with `thread_read`. The console and `inspect(action="jobs")` show sibling processes. Wait, steer and cancel from the originating chat. Closing the console leaves the task running.
- **Writer conflicts**
  - For `busy`, wait for the active job or its cleanup. For `locked`, no turn has started. Explain that Desktop can retain the writer after a tab switch. Offer **Retry the same conversation** and **Fork and continue, then archive the original if bridge-owned**. If the user chose `never_fork`, respect that preference unless they explicitly change course.
  - Retry with `fork_policy="never"`. For an approved fork use `fork_policy="force"` with the returned `last_turn_id` when available. Use a new request key for either decision, preserve the prompt and selected draft, and follow the new confirmed thread ID.
  - The bridge tries to archive a superseded bridge-owned source after success. Report `archive_status="pending"` honestly. Later job finalizations can retry. Never promise immediate archive or unlock.
- **Reviews, history and drafts**
  - Native `codex_app_review` runs in a fresh reviewer context. Use a normal continuation for discussion that depends on earlier turns. An uncommitted review can omit draft commits. Use the draft diff for the complete change set.
  - Call `codex_app_revert(action="preview", thread_id=...)`. Show exactly which latest turn would be removed from conversation history. **Files on disk remain unchanged.** After explicit approval call `codex_app_revert(action="confirm", thread_id=..., target_turn_id=...)` using that preview. If stale, preview again and ask about the new target.
  - Honor the saved draft policy. To isolate an approved edit request `draft_workspace=true` with the actual Git working directory. Drafts include the visible working files and non-ignored additions. Keep the returned `draft_id`. Never silently switch to live writes on isolation failure.
  - Show `codex_app_draft(action="diff", draft_id=...)` before applying. Obtain explicit approval for apply or discard. Pass `confirm=true` and the reviewed `snapshot` for apply. If there is a conflict or recovery warning, report the retained paths and leave the draft intact.
  - Changing reverse registration requires explicit user approval. Use `codex_app_preferences(action="enable_reverse" | "disable_reverse", confirm=true)`. To run reverse calls, enable **Codex Reverse Bridge** under Antigravity Desktop **Automations / Sidecars**.

## 5. Reporting Results & Usage Receipt Card

- For persistent threads, report the project name, thread title, and key findings (use a collapsible block for long raw output if helpful), and include a direct Markdown link `[Open in Codex App](codex://threads/<thread_id>)` (localized to the user's language). Do not paste bare `thread_id` strings in user-facing prose (keep `thread_id` in context for follow-ups). Do not include a deep link for `ephemeral: true` threads.
- When `receipt_card` is `"compact"`, end every completed or timed-out Codex run with a concise Markdown blockquote receipt (localized to the user's language, with thousand-separated numbers, cache-hit percentage when cached input tokens are present, `"unconfirmed"` for missing values, and clear distinction between this turn, last call, and thread cumulative usage):

  > **Codex Receipt** · Project `<project>` · [Open in Codex App](codex://threads/<thread_id>) *(use "Ephemeral thread" with no link when ephemeral)*
  > - **Tier**: `<model>` · effort `<effort>` · speed `<speed>` (`<duration>`; note requested value if downgraded)
  > - **Usage**: This turn **`<turn_total>`** (in `<in>`, cache hit `<pct>`, out `<out>`, reasoning `<reasoning>`) | Last call `<last_total>` · Thread total `<cum_total>` *(mark if observed-only)*
  > - **Quota**: Weekly remaining **`<rem%>`** (used `<used%>`, resets `<local_reset_time>`) | Credits **`<balance>`** *(omit credits when absent)*
  > - **Note**: *(include only on timeout, downgrade, or partial execution summary)*

- When `receipt_card` is `"off"`, give a concise summary of results plus the Codex App link (for persistent threads) without the full metrics card.
