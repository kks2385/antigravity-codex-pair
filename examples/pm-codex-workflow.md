# Example workflow for a project lead and Codex

Adapt this example to a project where Antigravity coordinates delivery and Codex handles a scoped change. The user decides which changes reach the working tree.

## 1. Agree on the change

For example, the user wants CSV exports to preserve leading zeros. Ask which columns are identifiers and agree on a small test case. Check `codex_app_preferences(action="get")`. Use `codex_app_console({})` if the user wants to see quota or change their workflow in a UI-enabled client.

Confirm the intended files and permission to write in an isolated draft. Hand Codex the actual repository directory and a clear acceptance test. Keep other editors off those files during integration.

## 2. Start work and share the thread

1. Call foreground `codex_app_start` with a concise title, `sandbox="workspace-write"`, `draft_workspace=true` and the agreed prompt. Omit `wait_seconds`. Save the returned job, thread and draft IDs.
2. When `deep_link` arrives, **immediately send the link in chat**. For example, `[Open in Codex App](codex://threads/01900000-0000-7000-8000-000000000001)`. Always use the actual returned link. If status is `starting` without a link, check `codex_app_inspect(action="jobs", job_id=…)` once for late identifiers.
3. If still active, call background `codex_app_wait(job_id=…)` and end the turn. For a completed result, proceed directly to verification. Use this sequence for `codex_app_continue` and `codex_app_review` too.
4. To clarify an active ordinary turn use `codex_app_control(action="steer", job_id=…, prompt=…)`. To stop it use `action="cancel"` in the originating chat. The separate sidebar can show progress even when it cannot control the job.

## 3. Resolve conflicts and verify the result

If continuation returns `locked`, no turn has started. Offer to retry the same thread with `fork_policy="never"` or fork with `fork_policy="force"` and the returned `last_turn_id`. Use a fresh request key for the decision. The bridge tries to archive a superseded bridge-owned source after success. Explain any pending archive.

Use `codex_app_review(target="uncommitted", draft_id=…)` for an independent review of uncommitted edits. Check the full draft with `codex_app_draft(action="diff", draft_id=…)`. Verify the identifier example and check that unrelated columns are unchanged. Summarize the test results and give the configured usage receipt.

After explicit user approval, apply with `action="apply"`, the reviewed `snapshot` and `confirm=true`, or discard with `action="discard"` and `confirm=true`. Preserve the draft and patch if integration conflicts.

## 4. Keep the conversation separate from the files

If the user asks to undo the latest conversation turn, use `codex_app_revert(action="preview", thread_id=…)`. Explain that **disk files remain unchanged**. After approval, confirm with `action="confirm"` and the exact `target_turn_id`. A stale preview requires a new decision.

When the prompt starts with `[Codex Reverse Delegation]`, answer Codex directly. Do not call any `codex_app_*` tool on that turn.
