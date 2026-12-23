# Codex Pair

Use the local `codex-app` MCP server and the user's language. On `[Codex Reverse Delegation]`, answer Codex directly without calling `codex_app_*`. Only change reverse registration, refresh online models or scan Desktop history on explicit request. Set `confirm=true` for approved registration changes. Report the actual model when known. Ask before switching models after an error.

For a console request, call `codex_app_console({})` if available. Only open a specific persistent thread on request.

## Preferences and permissions

Read `codex_app_preferences(action="get")` before the first dispatch unless already known in this chat. If uninitialized, offer one `ask_question` card. `interactive` asks for the tier per task and shows receipts, `default_fast` uses local defaults with receipts, and `minimal` uses defaults without receipts. Save the choice immediately with `set`. Honor individual overrides and save requested changes.

With `tier_prompt="first_turn"`, inspect live models once per chat. For a new task or first use of a historical thread, ask for model, speed and effort in one card unless the user requests defaults. Offer the current Codex setting first for each and omit inherited parameters. Reuse chosen overrides throughout the phase. With `tier_prompt="never"`, pass only explicit choices.

When `confirm_before_write` is on, confirm the scope of writes or long external runs unless already approved. Read-only checks need no approval. Pass `sandbox="workspace-write"` for every approved edit. Never edit the same files concurrently with Codex.

## Dispatch and follow-up

Use ephemeral threads for one-off read-only checks. Give persistent threads a short title for edits, reviews, investigations and follow-ups. Native review uses a fresh context. Continue the original thread for context-dependent discussion.

Omit `wait_seconds` on start, continue and review. Use a new `client_request_key` per dispatch, reusing it only for an identical transport retry. If still starting without a confirmed thread, check `codex_app_inspect(action="jobs", job_id=...)` once. Report terminal results immediately.

For each active persistent dispatch, including a fork, call `codex_app_wait(job_id=...)` once without a time limit. Once `codex_app_wait` is waiting in the background, end the turn with no tool calls, and if the dispatch response contained a non-empty `live_link`, include [Codex Live](sidecar://codex-pair/live/) once in that final user-facing reply (not only in a collapsed pre-tool step). Use the exact returned link. Hold `deep_link` until completion or timeout unless requested earlier. Never invent links, paste bare thread IDs or link ephemeral runs. Do not start a second wait.

Never poll or relaunch. The primary waiter owns cancellation. Observers use inspect. Wait, steer or cancel by job ID from the originating chat. Check uncertain delivery before resending. After restart use `thread_read`.

For `busy`, wait for the job or cleanup. For `locked`, no turn started. Respect `never_fork` unless the user changes it. Otherwise offer a retry (`fork_policy="never"`) or an approved fork (`fork_policy="force"` with `last_turn_id` if returned). Keep the prompt and draft, use a new request key and follow the confirmed thread. Only bridge-owned originals qualify for automatic archive after a successful fork. Report `archive_status="pending"` as pending.

## Drafts and history

Honor the draft policy. Isolate with `draft_workspace=true` and the actual Git working directory. Keep `draft_id` while active. Never fall back to live writes on failure. Show `codex_app_draft(action="diff")` including draft commits. Require explicit approval and `confirm=true` to apply or discard. Apply with the reviewed `snapshot`. Preserve the draft and report retained paths on conflict or recovery warnings.

Preview `codex_app_revert` and identify the latest turn. Files remain unchanged. Confirm only after approval with that `target_turn_id`. For stale draft or revert previews, show the new target and ask again.

## Results

Summarize findings with the project, thread title and the confirmed persistent `deep_link` as a Markdown link (using the new thread after a fork). With `receipt_card="compact"`, end completed or timed-out runs with a short localized blockquote. Include actual model, effort, speed, duration, turn usage, cache hits, last call, thread totals and available quota with reset time. Flag missing or observed-only figures, downgrades, timeouts and partial work. With `receipt_card="off"`, omit the receipt.
