# Changelog

All notable changes to **Codex App Bridge** (`codex-app-bridge`) are documented in this file.

## [1.0.0] - 2026-12-14

First public open-source release (evolved from internal `codex-bridge` v1.0.0–v1.6.0).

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

## Internal Evolution History (pre-public `codex-bridge` v1.0.0–v1.6.0)

- **v1.6.0**: Added three-stage job timeout management (startup handshake 120s, inactivity idle timeout 60–7200s default 1200s, total timeout up to 43200s), progress tracking, and clean process-tree teardown on cancel/shutdown.
- **v1.5.0**: Added `service_tier` (`default` / `priority` / `ultrafast`), foreground `codex_app_inspect` (`models`, `rate_limits`, `threads`, `thread_read`), single-line persistent thread `title`, local `images` attachments, and structured usage/quota receipt reporting.
- **v1.4.0–v1.4.1**: Migrated `codex_app_start` and `codex_app_continue` to Antigravity native background tools (`background: "always"`) and added `${PLUGIN_ROOT}` / `${PLUGIN_DATA}` cross-platform portable layout.
- **v1.3.0–v1.3.1**: Added hybrid `wait_seconds`, `codex_app_wait`, `codex_app_cancel`, `client_request_key` idempotency, cancel decoupling, and atomic state-file locking.
- **v1.0.0–v1.2.0**: Replaced `codex mcp-server` with a zero-dependency Node.js ESM MCP server speaking official `codex app-server --listen stdio://`, adding `ephemeral` vs. persistent thread routing, `codex://threads/<id>` deep links, automatic `thread/fork` on writer-lock conflict, and safe bridge-owned thread archiving.
