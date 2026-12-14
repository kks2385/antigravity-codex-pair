# Codex App Bridge Usage Rules

These rules govern how you dispatch tasks to local OpenAI Codex via the `codex-app` MCP server (`codex_app_start`, `codex_app_continue`, `codex_app_inspect`, `codex_app_wait`, `codex_app_cancel`, `codex_app_preferences`). Always communicate with the user in the user's preferred language.

## 1. First-Use Onboarding & Saved Preferences

- Before dispatching a Codex task in a conversation, check the user's saved workflow preferences with `codex_app_preferences(action="get")` (pure local JSON read; does not spawn Codex). You may skip calling `get` again once you already know the preferences in the current conversation.
- If `initialized` is `false` (first use after installing or after a reset), present **one** `ask_question` card so the user can choose their default mode:
  1. **Interactive tier selection (Recommended)**: Prompt for model, speed, and reasoning effort once at the start of each new task (and inherit automatically within the same phase), confirm before writes, and show a structured usage & quota receipt card. (`preset: "interactive"`)
  2. **Follow Codex defaults + receipts**: Skip the tier card and always inherit local Codex `config.toml` defaults unless explicitly overridden, confirm before writes, and show the structured usage & quota receipt card. (`preset: "default_fast"`)
  3. **Minimal tool mode**: Skip the tier card and omit detailed receipt cards; still confirm before writes unless disabled. (`preset: "minimal"`)
- Persist the choice immediately via `codex_app_preferences(action="set", preset=...)`. Do not repeat onboarding in future conversations unless the user asks to change or reset preferences.
- If the user asks to change any preference later (e.g., disable tier prompts, turn receipts on/off, or switch presets), update it immediately via `codex_app_preferences(action="set", ...)`.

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
- When `confirm_before_write` is `true`, summarize the task breakdown and expected edit scope and obtain user confirmation before dispatching any write task (`sandbox: "workspace-write"`), Git operation, or long external execution.
  - When transitioning from read-only discussion to an edit phase, combine scope confirmation and optional tier adjustment in the same turn.
- Explicitly pass `sandbox: "workspace-write"` on every approved write dispatch.
- **Never edit the same files concurrently with Codex.** While Codex owns an edit task, let Codex write the files and focus on clear specs and post-run verification.

## 4. Thread Routing & Native Background Execution

- **Ephemeral vs. Persistent Threads**:
  - Use `ephemeral: true` for one-off read-only lookups (quick file checks, status checks, isolated questions) so they do not clutter the Codex Desktop App sidebar.
  - Use `ephemeral: false` for edits, code reviews, deep codebase investigations, multi-turn tasks, and any task the user wants to inspect in Codex Desktop App. Provide a concise single-line `title` when starting a persistent thread.
  - Pass local image absolute paths in reading order via `images` when visual verification is needed.
- **Native Background Execution**:
  - `codex_app_start` and `codex_app_continue` are configured with `background: "always"` (`timeoutSeconds: 43260`).
  - Omit `wait_seconds` by default to wait for terminal state; once the host backgrounds the tool call, end your turn and wait for the completion notification. **Never poll `codex_app_wait` in a loop.**
  - Use `idle_timeout_seconds` (60–7200, default 1200) if a task has long silent steps; use `timeout_seconds` (10–43200, default 43200) to tighten overall budget.
  - Use `codex_app_wait` only to inspect status (`list_jobs: true` / `wait_seconds: 0`), recover after a disconnect while the same bridge process is still alive (with the original `client_request_key`), or fetch a finished job from the in-memory registry (does not survive a bridge restart; use `codex_app_inspect(action="thread_read")` after a restart).
  - Use `codex_app_cancel` to explicitly terminate a running job.
  - `codex_app_inspect` is a foreground read-only tool (`models`, `rate_limits`, `threads`, `thread_read`) and does not require a tier card.
- **Writer-Lock Auto-Fork**:
  - Reuse the existing `thread_id` via `codex_app_continue` for ongoing tasks. If Codex Desktop App holds the writer lock, the bridge automatically forks via `thread/fork` and tries to archive only the bridge-owned superseded thread. Always continue subsequent turns on the returned new `thread_id`.

## 5. Reporting Results & Usage Receipt Card

- For persistent threads, report the project name, thread title, and key findings (use a collapsible block for long raw output if helpful), and include a direct Markdown link `[Open in Codex App](codex://threads/<thread_id>)` (localized to the user's language). Do not paste bare `thread_id` strings in user-facing prose (keep `thread_id` in context for follow-ups). Do not include a deep link for `ephemeral: true` threads.
- When `receipt_card` is `"compact"`, end every completed or timed-out Codex run with a concise Markdown blockquote receipt (localized to the user's language, with thousand-separated numbers, cache-hit percentage when cached input tokens are present, `"unconfirmed"` for missing values, and clear distinction between this turn, last call, and thread cumulative usage):

  > **Codex Receipt** · Project `<project>` · [Open in Codex App](codex://threads/<thread_id>) *(use "Ephemeral thread" with no link when ephemeral)*
  > - **Tier**: `<model>` · effort `<effort>` · speed `<speed>` (`<duration>`; note requested value if downgraded)
  > - **Usage**: This turn **`<turn_total>`** (in `<in>`, cache hit `<pct>`, out `<out>`, reasoning `<reasoning>`) | Last call `<last_total>` · Thread total `<cum_total>` *(mark if observed-only)*
  > - **Quota**: Weekly remaining **`<rem%>`** (used `<used%>`, resets `<local_reset_time>`) | Credits **`<balance>`** *(omit credits when absent)*
  > - **Note**: *(include only on timeout, downgrade, or partial execution summary)*

- When `receipt_card` is `"off"`, give a concise summary of results plus the Codex App link (for persistent threads) without the full metrics card.
