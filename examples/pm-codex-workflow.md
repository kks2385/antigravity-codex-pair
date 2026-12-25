# Recommended Workflow for Antigravity × Codex Pair

This guide documents one collaboration pattern the author uses daily. It is strictly optional—the plugin works just as well for standalone code reviews, isolated draft edits, or reverse queries.

Early problem framing benefits from an assistant that clarifies fuzzy intent and summarizes trade-offs cleanly, while multi-file implementation benefits from deep repository traversal and rigorous verification. Pairing Antigravity and Codex around those strengths avoids manual copy-paste loops between two windows.

## Role division

| Role | Primary strength | Responsibility |
|---|---|---|
| **User** | Direction and product trade-offs | Express initial goals, confirm scope at decision points, and approve changes before they reach the working tree |
| **Antigravity** | Intent clarification, scoping, and clear reporting | Refine rough requests into concrete acceptance criteria, dispatch scoped tasks to Codex, verify outcomes, and present concise summaries |
| **Codex** | Deep codebase analysis, complex implementation, scripting, and verification | Execute multi-file edits, refactoring, modeling, and edge-case tests; optionally consult Antigravity for design trade-offs or writing |

> Keep delegation proportional: let Antigravity handle small lookups and lightweight edits directly, and reserve Codex for complex changes, deep debugging, or thorough verification.

## Workspace and questions

Open the same project root in Antigravity and Codex Desktop. The default aligns a package directory to its registered root and tells Codex which subdirectory you requested. For commands that must run inside the package, choose `project_policy="use_cwd"`. Antigravity can combine project confirmation with the first model selection card.

- With a target folder, the card recommends creating a Codex project for that folder when allowed. You can also select an existing project or run in the current folder without creating one.
- Without a target folder, choose an existing project. Standalone read-only chats can also use “No project this time”.
- With multiple attached folders, Antigravity uses the clear target or asks you to pick the primary folder and decide whether to create or select a project.
- Type “beam” in **Other** and Antigravity calls `codex_app_inspect(action="projects", search="beam")` to search project names and paths. For a new name, it asks for the full path. You can also enter a path directly, such as `D:\Projects\Beam`. If `D:\Projects` exists, the bridge can create the final folder.

After confirmation, Antigravity uses `project_policy="create_project"`. Existing roots are reused. The first creation opens Codex Desktop once via `codex://threads/new?path=...`. Desktop automatically groups previously unassigned conversations from that directory under the new project. If registration is still unconfirmed after ten seconds, the task proceeds in the specified directory. When you see `create_project_pending`, check Desktop for a folder trust prompt.

Under **Codex questions**, `ask_user` sends every question to you by default. With `agent_triage`, Gemini answers established facts and asks you to decide open issues. Choose `agent_auto` to delegate decisions within scope or `off` to disable questions. Each group expires after five minutes. Codex then receives an empty response and can continue. Check Codex Live for the answer source or timeout before adding instructions.

## End-to-end flow

Consider a familiar UI issue: keyboard page turning misfires while typing, and the top toolbar crowds when the window narrows. The request starts as a general usability complaint rather than a finished specification.

1. **Refine scope first**
   Describe the rough behavior in Antigravity. After inspecting the relevant files, Antigravity proposes concrete boundaries: ignore paging shortcuts while an input holds focus, collapse secondary toolbar actions on narrow viewports, add keyboard regression tests, and confirm whether to isolate edits in a Git draft.
2. **Dispatch and watch live**
   Once agreed, Antigravity sends a structured task to Codex and shares the **Codex Live** side-pane button. Waiting runs in the background; open Codex Live to watch exploration, commands, and edits read-only inside Antigravity without taking a Codex Desktop writer lock.
3. **Steer without restarting**
   If an additional constraint comes to mind mid-run—such as *"skip paging when `Ctrl` or `Cmd` is held"*—send a **Steer** instruction from chat or the **Codex Pair** side pane. Codex incorporates it in the active turn.
4. **Inspect the diff and review the summary**
   With an isolated Git draft enabled, edits stay in a private copy while your working directory remains untouched. After completion, Antigravity verifies the test outcome (optionally running an independent review) and summarizes what changed, what was checked, usage metrics, and the `codex://threads/…` Desktop link. You inspect the full diff in the console before applying it back to the repository.

**Reverse collaboration**: While working inside Codex Desktop, you can also start and continue an Antigravity Desktop conversation for design framing or clear documentation, keeping the same `conversation_id` across follow-ups.

## Optional rules snippet

The plugin's built-in `rules/AGENTS.md` already handles handshakes, background waits, draft snapshots, and usage receipts. To adopt this planning-and-execution split by default, add a short block to your personal rules or project `AGENTS.md`:

```markdown
# Antigravity × Codex Collaboration Preferences

- **Antigravity leads scoping and reporting**: Help clarify rough goals, boundaries, and acceptance criteria. Handle lightweight changes directly; delegate deep implementation, debugging, or rigorous refactoring to Codex, then verify results and report conclusions clearly.
- **Codex leads deep execution and verification**: Delegate multi-file changes, complex scripts, and thorough edge-case testing to Codex.
- **Confirm before writing**: Ask before broad edits and prefer isolated Git drafts when reviewing full diffs matters. When asked only to discuss or inspect, make no file changes.
```

## Default safeguards

| Situation | Default behavior |
|---|---|
| **Write access** | Starts in `read-only` sandbox and confirms before writes; applying an isolated draft requires the reviewed `snapshot` from `diff` plus confirmation |
| **External edits** | Checks for working-tree changes and saves recovery copies before applying; preserves draft and patch on conflict instead of overwriting |
| **Busy session** | Returns `locked` without starting a turn and asks whether to retry the same thread or fork |
| **Reverting a turn** | Two-step preview and confirmation; **updates conversation history only and leaves files on disk untouched** |
| **Recursion guard** | Prompts beginning with `[Codex Reverse Delegation]` reply directly with forward tools suppressed |
