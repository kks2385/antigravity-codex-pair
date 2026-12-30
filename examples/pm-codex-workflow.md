# Recommended Workflow for Antigravity × Codex Pair

This workflow is optional. Codex Pair stays neutral in architecture and also supports standalone code reviews, isolated draft edits, and direct conversations between Antigravity and Codex.

In practice, pairing **Antigravity** and **Codex** around their respective strengths produces reliable results: Antigravity can refine an initial idea with you and turn complex constraints into a clear prompt, then ask Codex to challenge the proposed design so assumptions, risks, and alternatives are worked through before you decide; once the plan is settled, Codex implements the agreed changes deep in the codebase—covering scripting, modeling calculations, edge-case checks, and regression tests. That removes both the effort of hand-writing long technical prompts and manual copy-pasting between two windows.

## Role division

| Role | Primary strength | Responsibility |
|---|---|---|
| **User** | Direction and final trade-offs | Express initial goals, settle key trade-offs, and approve changes before they reach the working tree |
| **Antigravity** | Intent clarification, scoping, design critique, and clear reporting | Refine fuzzy requests into concrete prompts, debate plans with Codex before implementation, verify outcomes, and present plain summaries |
| **Codex** | Deep codebase analysis, complex implementation, modeling, and defensive verification | Execute multi-file edits, refactoring, engineering scripts, modeling calculations, and edge-case tests; optionally consult Antigravity for trade-offs or writing |

> Keep delegation proportional: let Antigravity handle small lookups and lightweight edits directly, and reserve Codex for complex changes, deep debugging, modeling, or thorough verification.

## Workspace and questions

Open the same project root in Antigravity and Codex Desktop. The default aligns a package directory to its registered root (aligning relative commands and writable roots accordingly) and tells Codex which subdirectory you requested. For commands that must run inside the package, choose `project_policy="use_cwd"`. Antigravity can combine project confirmation with the first model selection card.

- With a target folder, the card recommends creating a Codex project for that folder when allowed. You can also select an existing project or run in the current folder without creating one.
- Without a target folder, choose an existing project. Standalone read-only chats can also use “No project this time”.
- With multiple attached folders, Antigravity uses the clear target or asks you to pick the primary folder and decide whether to create or select a project.
- Type “beam” in **Other** and Antigravity calls `codex_app_inspect(action="projects", search="beam")` to search project names and paths. For a new name, it asks for the full path. You can also enter a path directly, such as `D:\Projects\Beam`. If `D:\Projects` exists, the bridge can create the final folder.

After confirmation, Antigravity uses `project_policy="create_project"`. Existing roots are reused. The first creation opens Codex Desktop once via `codex://threads/new?path=...`; once Desktop confirms registration, it automatically groups previously unassigned conversations from that directory under the new project. If registration is still unconfirmed after ten seconds, the task proceeds in the specified directory. When you see `create_project_pending`, check Desktop for a folder trust prompt.

Under **Codex questions**, `ask_user` sends every question to you by default. With `agent_triage`, Gemini answers established facts and asks you to decide open issues. Choose `agent_auto` to delegate decisions within scope or `off` to disable questions (always off for native reviews). Each group expires after five minutes. Codex then receives an empty response and can continue. Check Codex Live for the answer source or timeout before adding instructions.

## End-to-end flow

Consider a familiar UI issue: keyboard page turning misfires while typing, and the top toolbar crowds when the window narrows. The request starts as a general usability complaint rather than a finished specification.

1. **Refine scope and debate the plan**
   Describe the rough behavior in Antigravity. After inspecting the relevant files and drafting concrete boundaries (ignoring paging shortcuts while an input holds focus, collapsing secondary toolbar actions on narrow viewports, adding keyboard regression tests), Antigravity can run a read-only design review with Codex to challenge assumptions and trade-offs. Once you approve the converged plan, decide whether to isolate edits in a Git draft.
2. **Pick tiers, dispatch, and watch live**
   Choose the Codex model, speed tier, and reasoning effort (`effort`) for the phase, send the scoped task to Codex, and click the **Codex Live** link returned in chat. Waiting runs in the background; follow exploration, commands, and edits read-only inside Antigravity without switching apps.
3. **Steer or answer mid-run**
   If an additional constraint comes to mind—such as *"skip paging when `Ctrl` or `Cmd` is held"*—send a **Steer** instruction on an ordinary running turn from chat or the **Codex Pair** console. If Codex pauses with clarifying questions, finish answering the pending group according to your policy without restarting the run.
4. **Inspect the diff and review the summary**
   With an isolated Git draft enabled, edits stay in a private copy while your working directory remains untouched. After completion, Antigravity verifies the test outcome (optionally running an independent review) and summarizes what changed, what was checked, usage metrics, and the `codex://threads/…` Desktop link. Inspect the diff preview in the console (and the full patch file if truncated) before applying it back to the repository.

**Viewing results in Desktop without taking the writer lock (non-draft tasks)**: For ordinary persistent tasks without an isolated Git draft, optionally enable **Keep session after turn** if you like checking results in Codex Desktop before continuing in Antigravity. When the completion report confirms the session is held, Desktop stays read-only until you release it in one click or one message.

**Reverse collaboration**: While working inside Codex Desktop, you can also start and continue an Antigravity Desktop conversation for design framing or clear documentation, keeping the same `conversation_id` across follow-ups.

## Optional rules snippet

The plugin's built-in `rules/AGENTS.md` already handles handshakes, background waits, draft snapshots, and usage receipts. To adopt this planning-and-execution split by default, add a short block to your personal rules or project `AGENTS.md`:

```markdown
# Antigravity × Codex Collaboration Preferences

- **Antigravity leads scoping, two-sided review, and reporting**: Clarify rough goals, boundaries, and acceptance criteria. For important plans, discuss and challenge trade-offs with Codex first and surface both agreements and disagreements for my decision. Handle lightweight changes directly; delegate heavy work to Codex, then verify results and report conclusions clearly.
- **Codex leads deep execution and defensive verification**: Delegate multi-file changes, complex scripts, modeling calculations, and thorough edge-case testing to Codex.
- **Confirm before writing**: Ask before unapproved broad edits and prefer isolated Git drafts when reviewing diffs matters. When asked only to discuss or inspect, make no file changes.
```

## Default safeguards

All safeguards below apply by default (see [README.en.md](../README.en.md#advanced--technical-reference) for full details):

| Situation | Default behavior |
|---|---|
| **Write access** | Starts in `read-only` sandbox and asks before unapproved writes; applying an isolated draft requires reviewing the diff (and full patch if truncated) plus the matching `snapshot` and confirmation |
| **External edits** | Checks source `HEAD` and touched files for external changes and saves recovery copies before applying; preserves draft and patch on conflict instead of overwriting |
| **Busy & held sessions** | Returns `locked` without starting a turn and asks whether to retry the same thread or fork; optional post-turn session hold (for non-draft persistent tasks) keeps Desktop read-only until released |
| **Reverting a turn** | Two-step preview and confirmation; **updates conversation history only and leaves files on disk untouched** |
| **Recursion guard** | On reverse delegation requests, Antigravity follows built-in rules to reply directly instead of delegating forward again, and the bridge blocks recursive calls when an active reverse session is identified |
