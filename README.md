# Codex App Bridge

**English** | [简体中文](README.zh-CN.md)

[![CI](https://github.com/kks2385/codex-app-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/kks2385/codex-app-bridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A **zero-dependency** Antigravity plugin that bridges your local OpenAI Codex installation through the official `codex app-server --listen stdio://` protocol — with native Antigravity background execution, live Codex Desktop App thread sync, automatic writer-lock forking, configurable first-use onboarding, and structured token/quota receipts.

---

## Why Codex App Bridge?

Standard `codex mcp-server` sessions often hide threads from the Codex Desktop App sidebar, suffer from rigid timeout ceilings, and leave no built-in way to manage speed tiers, writer locks, or rate-limit visibility.

**Codex App Bridge** talks directly to `codex app-server` in a single zero-dependency Node.js ESM file (`scripts/codex-app-mcp.mjs`):

- **Zero npm dependencies, single-file server**: Uses only Node.js built-in modules. Automatically discovers Codex across npm, PATH, Homebrew, `nvm`, `fnm`, `volta`, `mise`, and `asdf` (launches `node + codex.js` directly on Windows to avoid stray `cmd.exe` wrappers).
- **Codex Desktop App native symbiosis**:
  - Splits one-off lookups (`ephemeral: true`, keeps sidebar clean) from real persistent engineering threads (`ephemeral: false`, visible in Codex Desktop App with `codex://threads/<thread_id>` deep links).
  - Handles Codex Desktop App **writer-lock conflicts automatically** via `thread/fork`, preserving full conversation context and safely archiving only bridge-owned superseded threads.
- **Native Antigravity background execution**:
  - Configures `codex_app_start` and `codex_app_continue` with `background: "always"` (`timeoutSeconds: 43260`) — no polling loops flooding your main chat.
  - Three-stage timeouts: startup handshake (`120s`), inactivity idle watchdog (`60–7200s`, default `1200s`), and total runtime cap (up to `43200s` / 12 hours), plus clean process-tree teardown on `codex_app_cancel` or host shutdown.
- **Fine-grained controls & multimodal input**: Choose model, speed (`default` / `priority` / `ultrafast`), reasoning effort, persistent thread `title`, local `images` attachments, and `client_request_key` idempotent recovery.
- **First-use preference onboarding**: Lets each user pick their preferred workflow once (`interactive`, `default_fast`, or `minimal`) and persists it locally in `${PLUGIN_DATA}/preferences.json`.
- **One-command diagnostics (`--doctor`)**: Verify Node.js, resolved Codex CLI path, `app-server` handshake, and active configuration before troubleshooting.

---

## Architecture

```mermaid
flowchart LR
    U[User in Antigravity] --> AG[Antigravity Host & Primary Agent]
    AG -->|MCP stdio + native background| MCP[codex-app-mcp.mjs]
    MCP -->|Local JSON| PREF[preferences.json & bridge-state.json]
    MCP -->|codex app-server --listen stdio://| CLI[Local OpenAI Codex CLI]
    CLI -->|Shared local sessions & config| APP[Codex Desktop App]
    APP -.->|codex://threads/id deep link| U
```

---

## Prerequisites

- **Google Antigravity** (2.0+ with plugin support and `${PLUGIN_ROOT}` / `${PLUGIN_DATA}` resolution)
- **Node.js 18+** (Node.js 20+ or 22+ recommended)
- **OpenAI Codex CLI** (`@openai/codex`) installed and signed in locally (verified via `codex --version` and your Codex account/API configuration)

---

## Installation

### Option 1: Install from a GitHub Release Archive (Recommended)

1. Download `codex-app-bridge-<version>.zip` from [GitHub Releases](https://github.com/kks2385/codex-app-bridge/releases).
2. Extract it into your Antigravity plugins directory:
   - **Windows**: `%USERPROFILE%\.gemini\config\plugins\codex-app-bridge\`
   - **macOS / Linux**: `~/.gemini/config/plugins/codex-app-bridge/`
3. Verify the plugin loads in Antigravity's **Customizations / Plugins** page.

### Option 2: Clone from GitHub

**Windows (PowerShell):**
```powershell
git clone https://github.com/kks2385/codex-app-bridge.git "$env:USERPROFILE\.gemini\config\plugins\codex-app-bridge"
```

**macOS / Linux:**
```bash
git clone https://github.com/kks2385/codex-app-bridge.git ~/.gemini/config/plugins/codex-app-bridge
```

### Verify Your Environment (`--doctor`)

Run the built-in self-check to confirm Node.js, Codex CLI resolution, and `app-server` handshake:

```bash
node ~/.gemini/config/plugins/codex-app-bridge/scripts/codex-app-mcp.mjs --doctor
```

*(On Windows PowerShell: `node "$env:USERPROFILE\.gemini\config\plugins\codex-app-bridge\scripts\codex-app-mcp.mjs" --doctor`)*

If Codex is installed in a non-standard path, set either `CODEX_JS_PATH` (pointing to `@openai/codex/bin/codex.js`) or `CODEX_BIN_PATH` (pointing to the `codex` binary) in your environment.

---

## First-Use Onboarding & Preferences

The first time your Antigravity agent prepares to call Codex, it checks `codex_app_preferences` and presents **one** quick choice (saved locally in `${PLUGIN_DATA}/preferences.json` so you are not asked again):

| Preset | Tier Selection Card | Write Confirmation | Usage & Quota Receipt Card |
|---|---|---|---|
| **`interactive`** *(Recommended)* | Once per new task/phase (auto-inherited on follow-ups) | Enabled | Compact blockquote card |
| **`default_fast`** | Skipped (always inherits `~/.codex/config.toml`) | Enabled | Compact blockquote card |
| **`minimal`** | Skipped | Enabled | Off (concise text + thread link only) |

You can change or reset your preferences anytime in chat (e.g., *"switch Codex App Bridge to default_fast mode"* or *"disable tier prompts"*).

### Example Usage Receipt Card

> **Codex Receipt** · Project `my-app` · [Open in Codex App](codex://threads/01900000-0000-7000-8000-000000000001)
> - **Tier**: `gpt-6.3-astra` · effort `high` · speed `priority` (42.8s)
> - **Usage**: This turn **48,920** (in 42,100, cache hit 78.4%, out 3,420, reasoning 3,400) | Last call 16,200 · Thread total 112,450
> - **Quota**: Weekly remaining **84%** (used 16%, resets Mon 09:00)

---

## MCP Tools Reference

| Tool | Execution Mode | Purpose |
|---|---|---|
| `codex_app_start` | Background (`always`) | Create a new persistent or `ephemeral` Codex thread and execute a turn (`prompt`, `cwd`, `model`, `service_tier`, `effort`, `sandbox`, `title`, `images`, `client_request_key`, timeout overrides). |
| `codex_app_continue` | Background (`always`) | Continue an existing persistent `thread_id`. Automatically forks via `thread/fork` if Codex Desktop App holds the writer lock, and archives only bridge-owned superseded threads. |
| `codex_app_inspect` | Foreground (read-only) | Inspect local Codex without starting a turn: `models` (CLI, defaults, live models + preferences), `rate_limits`, `threads` (filter by `cwd` / search / pagination), and `thread_read` (recover persisted recent replies). |
| `codex_app_wait` | Foreground | Inspect job snapshots (`list_jobs: true` / `wait_seconds: 0`), recover after a client timeout/disconnect while the same bridge process is still alive (via `client_request_key`), or retrieve terminal output (in-memory registry retained for 30 min, up to 100 jobs; does not survive a bridge restart). |
| `codex_app_cancel` | Foreground | Explicitly interrupt an active job via `turn/interrupt` and clean up its child process tree. Idempotent on already-finished jobs. |
| `codex_app_preferences` | Foreground (local only) | `get`, `set`, or `reset` persisted workflow preferences (`${PLUGIN_DATA}/preferences.json`) in milliseconds without spawning Codex. |

---

## Security & Permission Defaults

- **Read-only by default**: When `sandbox` and `approval_policy` are omitted, the bridge enforces `sandbox: "read-only"` and `approval_policy: "never"`.
- **Headless safety**: Interactive approval prompts from `codex app-server` are automatically declined; `danger-full-access` is intentionally not exposed by the MCP tool schema.
- **Explicit write elevation**: Every write task must explicitly pass `sandbox: "workspace-write"` (restricted to the target workspace) after user confirmation.
- **Safe archiving**: Auto-archiving after a writer-lock fork only touches threads originally created and tracked by the bridge in `bridge-state.json` — never threads you created manually in Codex Desktop App.

---

## Optional Workflow Templates

Want a structured **User — Antigravity (PM & Reviewer) — Local Codex (Execution Engineer)** role split on top of the core bridge rules? See the optional templates in [`examples/`](examples/):

- English: [`examples/pm-codex-workflow.md`](examples/pm-codex-workflow.md)
- 简体中文: [`examples/pm-codex-workflow.zh-CN.md`](examples/pm-codex-workflow.zh-CN.md)

---

## Development, Testing & Release Packaging

Run the zero-dependency automated test suite (uses a local mock `codex app-server`, requires no OpenAI account):

```bash
node --test tests/bridge.test.mjs
```

Build a clean release archive in `dist/` (excludes `tests/`, `.git/`, and runtime state files):

```bash
node scripts/pack-release.mjs
```

---

## Troubleshooting

- **Codex CLI not found from GUI Antigravity**: Run `--doctor`. If your Node/Codex installation lives in a custom path not visible to GUI launches, set `CODEX_JS_PATH` or `CODEX_BIN_PATH`.
- **Model or speed tier rejected**: Run `codex_app_inspect(action="models")` to inspect individual model capabilities and supported speed tiers (e.g., `ultrafast`), or `--doctor` to check your installed `@openai/codex` version, defaults, and model count. Updating `@openai/codex` usually resolves stale model catalogs.
- **Writer-lock conflict while viewing a thread in Codex Desktop App**: Keep `fork_on_lock: true` (the default). The bridge forks cleanly and returns the new `thread_id` for subsequent turns.

---

## Roadmap

- Optional Antigravity MCP App side-pane monitor UI (kept out of v1.0.0 to preserve zero-dependency single-file simplicity).
- Additional onboarding presets and per-project default overrides.

---

## License

[MIT](LICENSE) © 2026 kks2385
