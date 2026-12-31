#!/usr/bin/env node
// Codex Pair (codex-pair) v2.6.1 runs ephemeral and persistent turns through Codex app-server over stdio.

import { spawn, execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import readline from "node:readline";

import { dataPath, preferencesFile, interfacePreferences, updateJsonFile, readJson, retryBusy, conversationFile,
  isLiveSidecarRunning, liveSidecarLink, result as toolResult } from "./lib/common.mjs";
import { registration, changeRegistration, reverseStatus } from "./lib/registration.mjs";
import { cachedReverseModels, reverseModels } from "./lib/reverse-models.mjs";
import { manageDraft, prepareDraft, verifyDraftSandbox, releaseDraft } from "./lib/drafts.mjs";
import { consoleTool, supportsUI, resource, readConsole, callConsole } from "./lib/console.mjs";
import { monitorTool, monitorAction, monitorResource, readMonitorCard, callMonitor } from "./lib/monitor-card.mjs";
import { answerProperties, createInputQueue, displayAsyncQuestion, questionPolicies, validateAnswer } from "./lib/user-input.mjs";
import { checkedDirectory, createProject, inspectProjects, projectProperties, resolveProject, serverProjectId,
  verifyProjectDirectory } from "./lib/codex-projects.mjs";
import { jobFeed } from "./lib/job-snapshots.mjs";
import { createLiveTrace, forgetThreadTraces, liveDeltas, pruneLiveTraces } from "./lib/live-trace.mjs";
import { latest, revertTurn, finishArchive } from "./lib/history.mjs";
import { createSessionHold, keepDurations, otherWindowMessage } from "./lib/session-hold.mjs";

const stateFile = () => dataPath(process.env.CODEX_BRIDGE_STATE_FILE, "bridge-state.json", ".bridge-state.json");

function isExistingFile(file, executable = false) {
  try {
    if (executable) fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

// Numeric components sort 20.10 above 20.9. Stable builds precede their prereleases.
function newestFirst(left, right) {
  const parts = name => name.replace(/^v/, "").split("+")[0].split(/-(.*)/);
  const [a, preA] = parts(left);
  const [b, preB] = parts(right);
  const order = b.localeCompare(a, "en", { numeric: true });
  if (order || !preA || !preB) return order || Number(!!preA) - Number(!!preB);
  return preB.localeCompare(preA, "en", { numeric: true });
}

// Bound both directory enumeration and file probes, even for very large manager caches.
function managerDirs(root, suffix, versions = true) {
  const names = [];
  let dir;
  try {
    dir = fs.opendirSync(root);
    for (let i = 0; i < 256; i++) {
      const entry = dir.readSync();
      if (!entry) break;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (versions && !/^v?\d+(?:\.\d+){0,2}(?:[-+][\w.-]+)?$/.test(entry.name)) continue;
      names.push(entry.name);
    }
  } catch {
    return [];
  } finally {
    try { dir?.closeSync(); } catch { /* A manager may remove its cache during discovery. */ }
  }
  names.sort(newestFirst);
  return names.slice(0, 16).map(name => path.join(root, name, suffix));
}

function codexSearchDirs() {
  const env = process.env;
  const windows = process.platform === "win32";
  const dirs = new Map();
  function add(root, ...parts) {
    if (!root) return;
    const dir = path.resolve(root, ...parts);
    dirs.set(windows ? dir.toLowerCase() : dir, dir);
  }
  function addManager(root, suffix, versions) {
    for (const dir of managerDirs(root, suffix, versions)) add(dir);
  }
  if (windows) add(env.APPDATA, "npm");
  for (const dir of (env.PATH || "").split(path.delimiter, 256)) {
    add(dir.trim().replace(/^"(.*)"$/, "$1"));
  }
  if (windows) {
    add(env.LOCALAPPDATA, "Volta", "bin");
    add(env.NVM_SYMLINK);
    add(env.FNM_MULTISHELL_PATH);
    if (env.APPDATA) {
      add(env.APPDATA, "fnm");
      addManager(path.join(env.APPDATA, "fnm", "node-versions"), "installation");
    }
    if (env.LOCALAPPDATA) addManager(path.join(env.LOCALAPPDATA, "fnm_multishells"), "", false);
  } else {
    const home = env.HOME;
    add(env.NVM_BIN);
    if (home) addManager(path.join(home, ".nvm", "versions", "node"), "bin");
    add(env.FNM_MULTISHELL_PATH, "bin");
    add(env.FNM_MULTISHELL_PATH);
    if (home) {
      for (const base of [".local/share", "Library/Application Support"]) {
        addManager(path.join(home, base, "fnm", "node-versions"), "installation/bin");
      }
    }
    add(env.VOLTA_HOME, "bin");
    add(home, ".volta", "bin");
    add(env.MISE_DATA_DIR, "shims");
    add(home, ".local", "share", "mise", "shims");
    if (home) addManager(path.join(home, ".local/share/mise/installs/node"), "bin");
    add(env.ASDF_DATA_DIR, "shims");
    add(home, ".asdf", "shims");
    add(home, ".npm-global", "bin");
    add(home, ".local", "bin");
    add("/opt/homebrew/bin");
    add("/usr/local/bin");
  }
  return [...dirs.values()];
}

function resolveCodexLaunch() {
  const args = ["app-server", "--listen", "stdio://"];
  const js = file => ({ command: process.execPath, args: [file, ...args] });
  const binary = file => process.platform === "win32" && /\.(cmd|bat)$/i.test(file)
    ? { command: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", file, ...args] }
    : { command: file, args };

  for (const key of ["CODEX_JS_PATH", "CODEX_BIN_PATH"]) {
    if (!process.env[key]) continue;
    const file = path.resolve(process.env[key].trim());
    if (!isExistingFile(file)) throw new Error(`${key} does not point to a file. Check the configured Codex path.`);
    return key === "CODEX_JS_PATH" ? js(file) : binary(file);
  }

  const dirs = codexSearchDirs();
  // Prefer Node directly on Windows to avoid an extra cmd.exe wrapper.
  const candidates = process.platform === "win32"
    ? ["node_modules/@openai/codex/bin/codex.js", "codex.exe", "codex.cmd"]
    : ["codex"];
  for (const name of candidates) {
    for (const dir of dirs) {
      const file = path.join(dir, name);
      if (isExistingFile(file, process.platform !== "win32")) {
        return name.endsWith(".js") ? js(file) : binary(file);
      }
    }
  }
  throw new Error("Codex CLI not found. Install @openai/codex on PATH or set CODEX_JS_PATH or CODEX_BIN_PATH.");
}

function launchOptions(launch) {
  // A GUI's PATH may lack node even when an npm launcher uses #!/usr/bin/env node.
  const env = { ...process.env, CODEX_AGY_BRIDGE_ORIGIN: "antigravity", CODEX_AGY_BRIDGE_CHAIN_ID: crypto.randomUUID() };
  if (process.platform === "win32") return { windowsHide: true, env };
  const PATH = [process.env.PATH, path.dirname(launch.command), path.dirname(process.execPath)]
    .filter(Boolean).join(path.delimiter);
  return { env: { ...env, PATH } };
}

function spawnAppServer(launch, cwd) {
  const args = [...launch.args];
  if (registration().registered) args.push("-c", "mcp_servers.antigravity_bridge.enabled=false");
  return spawn(launch.command, args, {
    cwd,
    ...launchOptions(launch),
    // Give the CLI and its descendants a separate POSIX process group.
    detached: process.platform !== "win32",
  });
}

const SERVER_INFO = {
  name: "codex-pair",
  version: "2.6.1",
};
const CLIENT_INFO = { ...SERVER_INFO, title: "Codex Pair" };

const initializeParams = { clientInfo: CLIENT_INFO, capabilities: { experimentalApi: true } };

const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
];

const ALLOWED_SANDBOXES = new Set(["read-only", "workspace-write"]);

const VALID_APPROVALS = new Set(["never", "on-request", "untrusted"]);
const SERVICE_TIERS = ["default", "priority", "fast", "ultrafast"];

const COMPLETED_CANCEL_NOTICE = "The job finished before cancellation. Its result is available.";
const MAX_STDERR_BYTES = 4096;
const MAX_RESULT_CHARS = 200_000;
const MAX_FINAL_BUCKET_CHARS = MAX_RESULT_CHARS + 1024; // Leave room to detect truncation.
const MAX_OTHER_BUCKET_CHARS = MAX_RESULT_CHARS;
const GRACEFUL_CLOSE_MS = 4000;
const SHUTDOWN_GRACEFUL_CLOSE_MS = 1500;
const FORCE_KILL_CMD_TIMEOUT_MS = 3500;
const FORCE_KILL_CLOSE_WAIT_MS = 2000;
const INTERRUPT_WAIT_MS = 2500;
const ARCHIVE_ITEM_TIMEOUT_MS = 2000;
const SHUTDOWN_DEADLINE_MS = 12_000;
const MAX_OWNED_HISTORY = 500;
const STARTUP_TIMEOUT_MS = 120_000;
const MAX_TASK_TIMEOUT_SECONDS = 43_200;
const DEFAULT_TASK_TIMEOUT_SECONDS = MAX_TASK_TIMEOUT_SECONDS;
const DEFAULT_IDLE_TIMEOUT_SECONDS = 1_200;
const LAUNCH_WINDOW_MS = 15_000;
const MAX_WAIT_SECONDS = 43_200;
const ZERO_WAIT_HANDSHAKE_MS = 10_000;
const PROGRESS_THROTTLE_MS = 30_000;
const RESULT_KEEP_ALIVE_MS =
  Number(process.env.CODEX_BRIDGE_KEEP_ALIVE_MS) > 0
    ? Number(process.env.CODEX_BRIDGE_KEEP_ALIVE_MS)
    : 30 * 60 * 1000;
const MAX_RETAINED_FINISHED_JOBS = 100;

const jobTimeoutProperties = {
  timeout_seconds: {
    type: "integer",
    minimum: 10,
    maximum: MAX_TASK_TIMEOUT_SECONDS,
    default: DEFAULT_TASK_TIMEOUT_SECONDS,
    description: "Total job timeout in seconds from process launch. Defaults to 43200.",
  },
  idle_timeout_seconds: {
    type: "integer",
    minimum: 60,
    maximum: 7_200,
    default: DEFAULT_IDLE_TIMEOUT_SECONDS,
    description: "Seconds without turn progress before interruption. Increase for long silent steps. Defaults to 1200.",
  },
};
const choices = (description, ...values) => ({ type: "string", enum: values, description });
const stringArg = description => ({ type: "string", minLength: 1, description });
const advancedOptions = {
  reasoning_summary: choices("Reasoning summary style.", "auto", "concise", "detailed", "none"),
  verbosity: choices("Response detail level.", "low", "medium", "high"),
  web_search: choices("Web search policy.", "disabled", "cached", "indexed", "live"),
};
const advancedSchema = {
  ...Object.fromEntries(Object.entries(advancedOptions).map(([key, spec]) =>
    [key, { ...spec, type: ["string", "null"], enum: [...spec.enum, null] }])),
  ...jobTimeoutProperties,
  max_concurrent_tasks: { type: "integer", minimum: 1, maximum: 20, default: 10,
    description: "Maximum concurrent Codex tasks per bridge process." },
  ui_language: { type: ["string", "null"], enum: ["zh-CN", "en", null],
    description: "Display language for the console, monitor cards and Codex Live. Use null to follow the host or system locale." },
  live_order: choices("Order of activity entries in Codex Live.", "chronological", "newest_first"),
  inline_monitor_card: { type: "boolean", default: true,
    description: "Show an interactive in-chat monitor card when dispatching a persistent task on a UI host." },
  question_policy: choices("Who answers Codex questions during a turn.", ...questionPolicies),
  on_writer_lock: choices("Default writer conflict behavior.", "prompt", "auto_fork_and_archive", "never_fork"),
  keep_session_after_turn: { ...choices("Keep the latest finished session open for follow-ups.", ...keepDurations), default: "off" },
  draft_workspace: choices("Default write isolation.", "off", "auto_on_write"),
  reverse_model: { type: ["string", "null"], minLength: 1, maxLength: 120, pattern: "^[^\\s\\u0000-\\u001f\\u007f-\\u009f]+$",
    description: "Default Desktop model ID. Use null for automatic Desktop Pro routing." },
};
const advancedDefaults = {
  reasoning_summary: null, verbosity: null, web_search: null,
  timeout_seconds: DEFAULT_TASK_TIMEOUT_SECONDS, idle_timeout_seconds: DEFAULT_IDLE_TIMEOUT_SECONDS,
  max_concurrent_tasks: advancedSchema.max_concurrent_tasks.default,
  ...interfacePreferences(),
  inline_monitor_card: advancedSchema.inline_monitor_card.default,
  question_policy: "ask_user", on_writer_lock: "prompt", draft_workspace: "off", reverse_model: null,
  keep_session_after_turn: advancedSchema.keep_session_after_turn.default,
};

const commonProperties = {
  ...advancedOptions,
  draft_workspace: { type: "boolean", description: "Use a private Git draft. Requires a Git working directory." },
  draft_id: stringArg("Use an existing managed draft."),

  prompt: { type: "string", description: "Instructions to send to Codex." },
  cwd: { type: "string", description: "Absolute working directory. Only create_project may create a missing final folder." },
  sandbox: { type: "string", enum: [...ALLOWED_SANDBOXES], description: "Defaults to read-only. Explicitly request workspace-write for approved edits." },
  approval_policy: { type: "string", enum: [...VALID_APPROVALS], description: "Approval policy. Defaults to never." },
  model: { type: "string", description: "Optional model name." },
  effort: { type: "string", minLength: 1, description: "Reasoning effort supported by the model, such as low, medium, high, xhigh, max, or ultra." },
  service_tier: { type: "string", enum: SERVICE_TIERS, description: "Omit to inherit Codex settings. Use default for standard speed. fast is an alias for priority." },
  images: { type: "array", maxItems: 8, items: { type: "string" }, description: "Absolute paths of local images in reading order. Limit 20 MiB per image and 40 MiB total." },
  ...jobTimeoutProperties,
  wait_seconds: {
    type: "integer",
    minimum: 0,
    maximum: MAX_WAIT_SECONDS,
    description: "Omit for a handshake within 15 seconds. Zero allows 10 seconds for startup. A positive window waits for completion up to that many seconds.",
  },
};
const inspectProperties = {
  job_id: stringArg("Specific job for jobs."),
  client_request_key: stringArg("Find job by request key."),
  action: { type: "string", enum: ["models", "rate_limits", "threads", "thread_read", "projects", "jobs", "doctor", "reverse_status", "reverse_models"], description: "Information to retrieve without starting a turn." },
  refresh: { type: "boolean", default: false, description: "Only for reverse_models. Fetch the curated bridge catalog and query the optional agy CLI on request." },
  scan_history: { type: "boolean", default: false, description: "Only for reverse_models. Inspect up to 30 recent Desktop log tails on request." },
  cwd: commonProperties.cwd,
  search: { type: "string", description: "Filter threads by title or projects by name or root path (case-insensitive substring)." },
  limit: { type: "integer", minimum: 1, maximum: 50, default: 20, description: "Maximum number of threads or projects to return." },
  cursor: { type: "string", description: "Page cursor from the previous threads result." },
  thread_id: { type: "string", description: "Thread to read for thread_read." },
  max_chars: { type: "integer", minimum: 1, maximum: 40000, default: 20000, description: "Maximum number of characters to return for thread_read." },
};

const PRESETS = {
  interactive: { tier_prompt: "first_turn", receipt_card: "compact", confirm_before_write: true },
  default_fast: { tier_prompt: "never", receipt_card: "compact", confirm_before_write: true },
  minimal: { tier_prompt: "never", receipt_card: "off", confirm_before_write: true },
};
const preferenceProperties = {
  advanced: { type: "object", additionalProperties: false, properties: advancedSchema, description: "Update advanced preferences. Use null for inherited model settings." },
  confirm: { type: "boolean", description: "Require explicit user approval to change Codex reverse registration." },
  action: { type: "string", enum: ["get", "set", "reset", "enable_reverse", "disable_reverse"], description: "Read, update, or clear local workflow preferences." },
  preset: { type: "string", enum: Object.keys(PRESETS), description: "Apply this preset before individual overrides." },
  tier_prompt: { type: "string", enum: ["first_turn", "never"], description: "When to ask for a model, speed, and reasoning effort." },
  receipt_card: { type: "string", enum: ["compact", "off"], description: "How to display usage and quota after a run." },
  confirm_before_write: { type: "boolean", description: "Ask for confirmation before dispatching write tasks." },
};

function tool(name, description, required, properties) {
  return { name: "codex_app_" + name, description, inputSchema: { type: "object", additionalProperties: false, required, properties } };
}
const threadArg = stringArg("Exact persistent thread ID.");
const { prompt: _prompt, images: _images, ...reviewProperties } = commonProperties;
const TOOLS = [
  {
    name: "codex_app_start",
    description:
      "Start one Codex turn. Supply cwd for persistent jobs or explicitly choose project_policy=none for standalone read-only work. Ask the user on project_confirmation_needed. The headless bridge declines interactive approval requests. Omit wait_seconds for the handshake, then call codex_app_wait and share a returned live_link in your final waiting reply. Use ephemeral for one-off read-only checks.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["prompt"],
      properties: {
        ...commonProperties,
        ...projectProperties,
        title: { type: "string", minLength: 1, maxLength: 120, description: "Single-line title for a persistent thread." },
        developer_instructions: {
          type: "string",
          description: "Optional developer instructions for the new thread.",
        },
        ephemeral: {
          type: "boolean",
          description:
            "Keep this one-off thread out of the Codex Desktop App sidebar and persistent history. Defaults to false.",
        },
        client_request_key: {
          type: "string",
          description:
            "Idempotency key for retries or recovery via codex_app_wait. Reusing a key with different execution arguments fails.",
        },
      },
    },
  },
  {
    name: "codex_app_continue",
    description:
      "Continue a persistent thread. Call codex_app_wait after the handshake and share a returned live_link in your final waiting reply, including after a fork. Prompt on writer conflict unless configured otherwise.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["thread_id", "prompt"],
      properties: {
        thread_id: {
          type: "string",
          description: "ID of the persistent thread to resume.",
        },
        ...commonProperties,
        expected_project_id: stringArg("Check the Codex server project ID from a previous successful result before resuming or forking and again before sending the prompt."),
        fork_policy: choices("Writer conflict policy. Force forks directly.", "inherit", "never", "on_lock", "force"),
        last_turn_id: stringArg("Optional inclusive terminal fork boundary."),
        fork_on_lock: { type: "boolean", description: "Deprecated alias for on_lock or never." },
        client_request_key: {
          type: "string",
          description: "Idempotency key for retries. Reusing a key with different execution arguments fails.",
        },
      },
    },
  },
  {
    name: "codex_app_inspect",
    description: "Read Codex models and defaults (models), quotas, projects, threads, jobs, diagnostics, or Desktop model candidates (reverse_models). Refresh or scan history only on explicit request.",
    inputSchema: { type: "object", additionalProperties: false, required: ["action"], properties: inspectProperties },
  },
  {
    name: "codex_app_wait",
    description:
      "Wait for completion or needs_input. On needs_input follow question_policy, submit control answer and wait again. Use inspect jobs for foreground snapshots.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      anyOf: [
        { required: ["job_id"] },
        { required: ["thread_id"] },
        { required: ["client_request_key"] },
        { required: ["list_jobs"] },
      ],
      properties: {
        job_id: {
          type: "string",
          description: "Job ID returned by codex_app_start or codex_app_continue.",
        },
        thread_id: {
          type: "string",
          description: "Find the most recent job for this thread.",
        },
        client_request_key: {
          type: "string",
          description: "Find the job with this idempotency key.",
        },
        cancel_on_abort: { type: "boolean", description: "Allow cancellation of this waiter to stop its job. Defaults to the first terminal waiter only." },
        list_jobs: {
          type: "boolean",
          description: "Immediately list active jobs and retained results.",
        },
        wait_seconds: {
          type: "integer",
          minimum: 0,
          maximum: MAX_WAIT_SECONDS,
          description: "Optional bounded wait. Omit for terminal state. Zero returns a snapshot.",
        },
      },
    },
  },
  tool("control", "Answer, steer or cancel by job ID. Release a finished session by thread ID on user request.", ["action"], {
    action: choices("Control operation.", "answer", "steer", "cancel", "release_session"), job_id: stringArg("Exact job ID."),
    ...answerProperties, thread_id: threadArg, hold_id: stringArg("Current session identifier from the completion report."), prompt: stringArg("Steering message."),
  }),
  tool("review", "Launch native inline review with a fresh reviewer context. Call codex_app_wait and share a returned live_link in your final waiting reply.", ["target"], {
    ...reviewProperties, ...projectProperties, thread_id: threadArg, client_request_key: stringArg("Unique retry key."),
    target: choices("Review target.", "uncommitted", "base_branch", "commit", "custom"),
    branch: stringArg("Base branch."), sha: stringArg("Commit SHA."), title: stringArg("Commit title."),
    instructions: stringArg("Custom review instructions."),
  }),
  tool("revert", "Preview or confirm removing the latest conversation turn. Files on disk stay unchanged.", ["action", "thread_id"], {
    action: choices("History action.", "preview", "confirm"), thread_id: threadArg,
    target_turn_id: stringArg("Turn ID from the preview, after user approval."),
  }),
  tool("draft", "Manage isolated workspaces. Confirm only after user approval.", ["action"], {
    action: choices("Draft action.", "list", "diff", "apply", "discard"),
    draft_id: stringArg("Managed draft ID."), confirm: { type: "boolean", description: "Approve apply or discard." },
    snapshot: stringArg("Required for apply. Use the snapshot from the reviewed draft diff."),
  }),
  {
    name: "codex_app_preferences",
    description: "Get, set, or reset local workflow preferences without launching Codex. Set a preset or individual options.",
    inputSchema: { type: "object", additionalProperties: false, required: ["action"], properties: preferenceProperties },
  },
];

const allowedToolKeys = new Map(TOOLS.map(tool => [
  tool.name.slice("codex_app_".length),
  new Set(Object.keys(tool.inputSchema.properties)),
]));

// Persistent ownership, archival queue and draft associations.

function loadBridgeState() {
  try {
    const state = JSON.parse(retryBusy(() => fs.readFileSync(stateFile(), "utf8")));
    if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error("Invalid bridge state file.");
    return { ...state, pendingArchive: Array.isArray(state.pendingArchive) ? state.pendingArchive : [],
      draftThreads: state.draftThreads ?? {}, ownedThreads: Array.isArray(state.ownedThreads) ? state.ownedThreads : [] };
  } catch (err) {
    if (err.code === "ENOENT") return { ownedThreads: [], pendingArchive: [], draftThreads: {} };
    throw err;
  }
}

function mutateBridgeState(mutator) {
  try {
    updateJsonFile(stateFile(), () => {
      const current = loadBridgeState();
      if (mutator(current) === false) return;
      current.ownedThreads = [...new Set(current.ownedThreads)].slice(-MAX_OWNED_HISTORY);
      return current;
    });
    return true;
  } catch (err) {
    process.stderr.write(`[${SERVER_INFO.name}] Failed to save thread ownership: ${err.message}\n`);
    return false;
  }
}

function recordOwnedThread(tid) {
  if (!tid) return false;
  return mutateBridgeState((st) => {
    if (st.ownedThreads.includes(tid)) return false;
    st.ownedThreads.push(tid);
    return true;
  });
}

const preferenceFields = Object.keys(PRESETS.interactive);

function validateAdvanced(values) {
  if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error("advanced must be an object.");
  for (const [k, v] of Object.entries(values)) {
    const spec = Object.hasOwn(advancedSchema, k) && advancedSchema[k];
    if (k === "reverse_model") {
      if (v !== null && (typeof v !== "string" || v.length > spec.maxLength || !new RegExp(spec.pattern).test(v))) {
        throw new Error("Invalid advanced setting: reverse_model must be null or 1–120 characters without spaces or control characters.");
      }
      continue;
    }
    if (!spec || (spec.type === "boolean" ? typeof v !== "boolean" : spec.enum ? !spec.enum.includes(v) :
        !Number.isInteger(v) || v < spec.minimum || v > spec.maximum)) throw new Error("Invalid advanced setting: " + k);
  }
}

function validatePreferences(args) {
  if (["enable_reverse", "disable_reverse"].includes(args.action)) {
    if (args.confirm !== true || Object.keys(args).length !== 2) throw new Error("Registration changes require user approval and confirm=true.");
    return;
  }
  if ("confirm" in args) throw new Error("Only registration accepts confirm.");
  if (!preferenceProperties.action.enum.includes(args.action)) {
    throw new Error("action must be get, set, or reset.");
  }
  const fields = Object.keys(args).filter(key => key !== "action");
  if (args.action !== "set" && fields.length) {
    throw new Error("Only set accepts preference changes.");
  }
  if (args.action === "set" && !fields.length) {
    throw new Error("set requires at least one of preset, tier_prompt, receipt_card, confirm_before_write, or advanced.");
  }
  for (const key of fields) {
    if (key === "advanced") { validateAdvanced(args.advanced); continue; }
    const spec = preferenceProperties[key];
    if (spec.enum && !spec.enum.includes(args[key])) throw new Error(`${key} must be one of: ${spec.enum.join(", ")}.`);
    if (typeof args[key] !== spec.type) throw new Error(`${key} must be a ${spec.type}.`);
  }
}

function matchingPreset(values) {
  return Object.keys(PRESETS).find(name =>
    preferenceFields.every(key => values[key] === PRESETS[name][key])
  ) ?? "custom";
}

function defaultPreferences() {
  return { schema_version: 2, advanced: { ...advancedDefaults }, initialized: false, preset: "interactive", ...PRESETS.interactive, updated_at: null, storage_path: preferencesFile() };
}

function getPreferences() {
  const defaults = defaultPreferences();
  try {
    const saved = JSON.parse(retryBusy(() => fs.readFileSync(defaults.storage_path, "utf8")));
    if (typeof saved?.initialized === "boolean" &&
        preferenceProperties.tier_prompt.enum.includes(saved.tier_prompt) &&
        preferenceProperties.receipt_card.enum.includes(saved.receipt_card) &&
        typeof saved.confirm_before_write === "boolean" &&
        saved.preset === matchingPreset(saved) &&
        typeof saved.updated_at === "string" && Number.isFinite(Date.parse(saved.updated_at)) &&
        new Date(saved.updated_at).toISOString() === saved.updated_at) {
      if (saved.schema_version != null && ![1, 2].includes(saved.schema_version)) throw new Error("Unsupported preferences schema.");
      const advanced = { ...advancedDefaults, ...saved.advanced };
      const ui = interfacePreferences(advanced);
      ui.inline_monitor_card = typeof advanced.inline_monitor_card === "boolean" ?
        advanced.inline_monitor_card : advancedDefaults.inline_monitor_card;
      const invalid = Object.keys(ui).filter(key => advanced[key] !== ui[key]);
      Object.assign(advanced, ui);
      validateAdvanced(advanced);
      return { ...defaults, initialized: saved.initialized, preset: saved.preset, advanced, updated_at: saved.updated_at,
        ...(invalid.length && { warning: "Using defaults for invalid interface settings: " + invalid.join(", ") }),
        ...Object.fromEntries(preferenceFields.map(key => [key, saved[key]])) };
    }
  } catch (err) {
    if (err.code === "ENOENT") return defaults;
    if (!(err instanceof SyntaxError)) throw err;
  }
  return { ...defaults, warning: "Invalid preferences file. Using interactive defaults until you set or reset preferences." };
}

function managePreferences(args) {
  if (args.action === "get") return getPreferences();
  if (["enable_reverse", "disable_reverse"].includes(args.action)) return changeRegistration(args.action === "enable_reverse");
  const file = preferencesFile();
  if (file === stateFile()) throw new Error("Preferences and thread state must use separate files.");
  const saved = updateJsonFile(file, () => {
    if (args.action === "reset") return null;
    const current = getPreferences();
    const base = args.preset ? PRESETS[args.preset] : current;
    const values = Object.fromEntries(preferenceFields.map(key => [key, args[key] ?? base[key]]));
    const preserveSetup = !args.preset && !preferenceFields.some(key => Object.hasOwn(args, key)) &&
      Object.keys(args.advanced ?? {}).every(key => ["ui_language", "live_order", "inline_monitor_card", "keep_session_after_turn"].includes(key));
    return { schema_version: 2, advanced: { ...current.advanced, ...args.advanced },
      initialized: current.initialized || !preserveSetup, preset: matchingPreset(values), ...values, updated_at: new Date().toISOString() };
  });
  return saved ? { ...saved, storage_path: file } : defaultPreferences();
}

// Active jobs and MCP requests.

let uiEnabled = false;
function monitorEnabled() {
  if (!uiEnabled) return false;
  try { return getPreferences().advanced.inline_monitor_card === true; }
  catch { return false; } // A preferences read error must not interrupt an active dispatch.
}
const feed = jobFeed(localSummaries);
let serverPhase = "uninitialized"; // uninitialized -> initializing -> ready -> shutting_down
let stdoutBroken = false;

const inspectChildren = new Set();
const jobs = new Map();                 // jobId -> Job
const reapingJobs = new Map();          // Children awaiting close after a terminal result.
const threadToLatestJob = new Map();    // threadId -> jobId
const requestKeyToJob = new Map();      // client_request_key -> jobId
const activeThreadIds = new Map();      // Retain locks during archiving and cleanup.
const activeWaiters = new Map();        // mcpRequestId -> waiter
const inFlightRpcIds = new Set();       // All active tools/call request IDs.
const sessions = createSessionHold({
  setting: () => getPreferences().advanced.keep_session_after_turn, load: loadBridgeState,
});

process.stdout.on("error", (err) => {
  stdoutBroken = true;
  if (err?.code === "EPIPE" || err?.code === "ERR_STREAM_DESTROYED") {
    void gracefulShutdown("stdout_broken");
  }
});

function writeMcpMessage(msg) {
  if (stdoutBroken || process.stdout.destroyed || !process.stdout.writable) {
    return;
  }
  try {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
  } catch {
    stdoutBroken = true;
  }
}

function sendResult(id, result) {
  writeMcpMessage({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  writeMcpMessage({ jsonrpc: "2.0", id, error: err });
}

function stripUndefined(obj) {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== undefined && v !== null)
  );
}

function isValidWindowsAbsolutePath(p) {
  if (process.platform === "win32") {
    return /^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\]+\\[^\\]+/.test(p);
  }
  return path.isAbsolute(p);
}

function normalizeProgressToken(token) {
  if (typeof token === "string" && token.length > 0) return token;
  if (typeof token === "number" && Number.isInteger(token)) return token;
  return null;
}

function normalizeErrorText(errObj) {
  if (typeof errObj === "string") return errObj;
  if (errObj && typeof errObj === "object") {
    if (typeof errObj.message === "string" && errObj.message.length > 0) {
      return errObj.message;
    }
    try {
      const s = JSON.stringify(errObj);
      if (typeof s === "string") return s;
    } catch {
      // Fall back to string conversion.
    }
  }
  return String(errObj ?? "Unknown server error");
}

function buildRequestFingerprint(mode, args) {
  // Retries may change the wait window without changing job execution.
  return JSON.stringify({
    mode,
    thread_id: args.thread_id ?? null,
    prompt: args.prompt,
    cwd: args.cwd ?? null,
    project_policy: args.project_policy, project_id: args.project_id, question_policy: args.question_policy,
    sandbox: args.sandbox,
    approval_policy: args.approval_policy,
    service_tier: args.service_tier ?? null,
    title: args.title ?? null,
    images: args.images ?? [],
    model: args.model ?? null,
    effort: args.effort ?? null,
    developer_instructions: mode === "start" ? (args.developer_instructions ?? null) : null,
    ephemeral: mode === "start" ? Boolean(args.ephemeral === true) : null,
    expected_project_id: args.expected_project_id,
    fork_policy: args.fork_policy, last_turn_id: args.last_turn_id,
    reasoning_summary: args.reasoning_summary, verbosity: args.verbosity, web_search: args.web_search,
    draft_workspace: args.draft_workspace, isolate: args.isolate, draft_id: args.draft_id,
    review: args.reviewTarget,
    timeout_seconds: args.timeout_seconds,
    idle_timeout_seconds: args.idle_timeout_seconds,
  });
}

function occupiedJobs() {
  return [...Array.from(jobs.values()).filter(job => job.status === "running"), ...reapingJobs.values()];
}

function removeJobFromRegistry(job) {
  if (job.cleanupTimer) {
    clearTimeout(job.cleanupTimer);
    job.cleanupTimer = null;
  }
  jobs.delete(job.jobId);
  feed.publish(true);
  pruneLiveTraces();
  for (const tid of job.indexedThreadIds) {
    if (threadToLatestJob.get(tid) === job.jobId) {
      threadToLatestJob.delete(tid);
    }
  }
  if (job.clientRequestKey && requestKeyToJob.get(job.clientRequestKey) === job.jobId) {
    requestKeyToJob.delete(job.clientRequestKey);
  }
}

function scheduleResultCleanup(job, extended = false) {
  clearTimeout(job.cleanupTimer);
  job.extendedRetention = extended;
  const ms = extended ? 43_200_000 : RESULT_KEEP_ALIVE_MS;
  job.expiresAt = Date.now() + ms;
  job.cleanupTimer = setTimeout(() => removeJobFromRegistry(job), ms).unref();
  pruneFinishedJobs();
}

function pruneFinishedJobs() {
  const finished = [];
  for (const job of jobs.values()) {
    if (job.status !== "running" && !job.extendedRetention) {
      finished.push(job);
    }
  }
  if (finished.length <= MAX_RETAINED_FINISHED_JOBS) return;
  finished.sort((a, b) => (a.finishedAt || 0) - (b.finishedAt || 0));
  const toDrop = finished.slice(0, finished.length - MAX_RETAINED_FINISHED_JOBS);
  for (const job of toDrop) {
    removeJobFromRegistry(job);
  }
}

function resolveJobByArgs(args) {
  const jid = typeof args.job_id === "string" ? args.job_id.trim() : "";
  const tid = typeof args.thread_id === "string" ? args.thread_id.trim() : "";
  const rkey = typeof args.client_request_key === "string" ? args.client_request_key.trim() : "";

  let job = null;
  if (jid) {
    job = jobs.get(jid) || null;
    if (!job) {
      const peer = feed.list().find(row => row.job_id === jid && !row.local);
      if (peer) throw new Error("Job belongs to another bridge process (PID " + peer.owner_pid + "). Wait, steer or cancel in the originating chat.");
      throw new Error(`No job found for job_id=${jid}. The result may have expired or the bridge may have restarted.`);
    }
  } else if (rkey) {
    const mappedId = requestKeyToJob.get(rkey);
    job = mappedId ? jobs.get(mappedId) || null : null;
    if (!job) {
      throw new Error(`No recent job found for client_request_key=${rkey}.`);
    }
  } else if (tid) {
    const mappedId = threadToLatestJob.get(tid);
    job = mappedId ? jobs.get(mappedId) || null : null;
    if (!job) {
      throw new Error(`No recent job found for thread_id=${tid} in this bridge session.`);
    }
  } else {
    throw new Error("Provide job_id, thread_id, or client_request_key.");
  }

  if (tid) {
    if (!job.threadId) {
      throw new Error(`Job ${job.jobId} has no thread ID yet and cannot match thread_id=${tid}.`);
    }
    if (job.threadId !== tid && job.forkedFrom !== tid) {
      throw new Error(`Job ${job.jobId} belongs to thread ${job.threadId}, which does not match thread_id=${tid}.`);
    }
  }
  if (rkey && job.clientRequestKey !== rkey) {
    throw new Error(`Job ${job.jobId} does not match client_request_key=${rkey}.`);
  }

  return job;
}

function validateWaitSeconds(val) {
  if (val === undefined) return;
  if (
    typeof val !== "number" ||
    !Number.isInteger(val) ||
    val < 0 ||
    val > MAX_WAIT_SECONDS
  ) {
    throw new Error(`wait_seconds must be an integer from 0 to ${MAX_WAIT_SECONDS}.`);
  }
}

function validateOptionalNonEmptyString(val, name) {
  if (val === undefined) return false;
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new Error(`${name} must be a nonempty string.`);
  }
  return true;
}

function validateArgs(tool, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Tool arguments must be a JSON object.");
  }

  const allowedKeys = allowedToolKeys.get(tool);
  for (const key of Object.keys(args)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`Unknown argument: ${key}`);
    }
  }
  if (tool === "preferences") return validatePreferences(args);
  const requiredText = name => {
    if (!validateOptionalNonEmptyString(args[name], name)) throw new Error(name + " is required.");
  };
  if (tool === "control" || tool === "draft" || tool === "revert") {
    const schema = TOOLS.find(t => t.name === "codex_app_" + tool).inputSchema;
    if (!schema.properties.action.enum.includes(args.action)) throw new Error("Invalid " + tool + " action.");
    for (const key of Object.keys(args)) {
      if (tool === "control" && Object.hasOwn(answerProperties, key)) {
        if (args.action !== "answer") throw new Error("Only answer accepts " + key);
        continue;
      }
      if (key === "confirm") {
        if (typeof args[key] !== "boolean") throw new Error("confirm must be boolean.");
      } else requiredText(key);
    }
    if (tool === "control") {
      if (args.action === "release_session") {
        requiredText("thread_id");
        if ("job_id" in args || "prompt" in args) throw new Error("Release accepts only thread_id and optional hold_id.");
        return;
      }
      if ("hold_id" in args) throw new Error("Only release_session accepts hold_id.");
      requiredText("job_id");
      if (args.action === "steer") requiredText("prompt");
      else if ("prompt" in args) throw new Error("Only steer accepts a prompt.");
      if (args.action === "answer") {
        requiredText("request_id");
        validateAnswer(args);
      }
    }
    if (tool === "draft" && args.action !== "list") requiredText("draft_id");
    if (tool === "draft" && args.action === "apply") requiredText("snapshot");
    if (tool === "revert") {
      requiredText("thread_id");
      if (args.action === "confirm") requiredText("target_turn_id");
    }
    return;
  }
  if (tool === "inspect") {
    const options = { projects: ["cwd", "search", "limit"], doctor: [], reverse_status: [], reverse_models: ["refresh", "scan_history"],
      jobs: ["job_id", "thread_id", "client_request_key"], models: [], rate_limits: [],
      threads: ["cwd", "search", "limit", "cursor"], thread_read: ["thread_id", "max_chars"] };
    if (typeof args.action !== "string" || !Object.hasOwn(options, args.action)) throw new Error("Unknown inspect action.");
    for (const key of Object.keys(args)) {
      if (key !== "action" && !options[args.action].includes(key)) throw new Error("This action does not accept " + key);
    }
    if (args.action === "thread_read" && !validateOptionalNonEmptyString(args.thread_id, "thread_id")) throw new Error("thread_read requires thread_id.");
    for (const key of ["search", "cursor"]) validateOptionalNonEmptyString(args[key], key);
    for (const key of ["limit", "max_chars"]) {
      const n = args[key];
      if (n !== undefined && (!Number.isInteger(n) || n < 1 || n > inspectProperties[key].maximum)) throw new Error("Argument out of range: " + key);
    }
    if (args.cwd !== undefined && (typeof args.cwd !== "string" || !isValidWindowsAbsolutePath(args.cwd))) throw new Error("cwd must be an absolute path.");
    return;
  }
  if (tool === "wait") {
    for (const k of ["job_id", "thread_id", "client_request_key"]) validateOptionalNonEmptyString(args[k], k);
    for (const k of ["list_jobs", "cancel_on_abort"]) {
      if (args[k] !== undefined && typeof args[k] !== "boolean") throw new Error(k + " must be a boolean.");
    }
    validateWaitSeconds(args.wait_seconds);
    return;
  }
  for (const [k, spec] of Object.entries(advancedOptions)) {
    if (k in args && !spec.enum.includes(args[k])) throw new Error("Invalid " + k);
  }
  if ("project_policy" in args || "project_id" in args) {
    if ((args.thread_id || args.ephemeral) && (args.project_id || args.project_policy !== "auto")) {
      throw new Error("Project options require a new persistent thread.");
    }
    if ("project_policy" in args && !projectProperties.project_policy.enum.includes(args.project_policy)) throw new Error("Invalid project_policy.");
    validateOptionalNonEmptyString(args.project_id, "project_id");
  }
  if ("draft_workspace" in args && typeof args.draft_workspace !== "boolean") throw new Error("draft_workspace must be boolean.");
  validateOptionalNonEmptyString(args.draft_id, "draft_id");
  if (args.draft_id && args.draft_workspace === false) throw new Error("Conflicting draft arguments.");
  if (tool === "review") {
    validateOptionalNonEmptyString(args.thread_id, "thread_id");
    const options = { uncommitted: [], base_branch: ["branch"], commit: ["sha", "title"], custom: ["instructions"] };
    if (typeof args.target !== "string" || !Object.hasOwn(options, args.target)) throw new Error("Invalid review target.");
    for (const k of ["branch", "sha", "title", "instructions"]) {
      if (options[args.target].includes(k) && k !== "title") requiredText(k);
      else if (k in args && !options[args.target].includes(k)) throw new Error("Unexpected review field " + k);
    }
  } else if (typeof args.prompt !== "string" || args.prompt.trim().length === 0) {
    throw new Error("prompt must be a nonempty string.");
  }
  validateOptionalNonEmptyString(args.client_request_key, "client_request_key");

  if (tool === "continue") {
    if (typeof args.thread_id !== "string" || args.thread_id.trim().length === 0) {
      throw new Error("thread_id must be a nonempty string.");
    }
    validateOptionalNonEmptyString(args.expected_project_id, "expected_project_id");
    if ("fork_policy" in args && "fork_on_lock" in args) throw new Error("Supply only one fork policy.");
    if ("fork_policy" in args && !["inherit","never","on_lock","force"].includes(args.fork_policy)) throw new Error("Invalid fork_policy.");
    validateOptionalNonEmptyString(args.last_turn_id, "last_turn_id");
    if (args.fork_on_lock !== undefined && typeof args.fork_on_lock !== "boolean") {
      throw new Error("fork_on_lock must be a boolean.");
    }
  } else if (args.ephemeral !== undefined && typeof args.ephemeral !== "boolean") {
    throw new Error("ephemeral must be a boolean.");
  }

  if (args.cwd !== undefined) {
    if (typeof args.cwd !== "string" || !isValidWindowsAbsolutePath(args.cwd)) {
      throw new Error("cwd must be an absolute path. On Windows, include a drive letter or a UNC share.");
    }
    if (args.project_policy !== "create_project") {
      let stat;
      try {
        stat = fs.statSync(args.cwd);
      } catch {
        throw new Error(`Working directory does not exist: ${args.cwd}`);
      }
      if (!stat.isDirectory()) {
        throw new Error(`cwd is not a directory: ${args.cwd}`);
      }
    }
  }
  if (args.sandbox !== undefined && !ALLOWED_SANDBOXES.has(args.sandbox)) {
    throw new Error(
      `Invalid sandbox: ${args.sandbox}. Allowed values: ${Array.from(ALLOWED_SANDBOXES).join(", ")}.`
    );
  }
  if (args.approval_policy !== undefined && !VALID_APPROVALS.has(args.approval_policy)) {
    throw new Error(`Unsupported approval_policy: ${args.approval_policy}`);
  }
  if (args.model !== undefined && (typeof args.model !== "string" || args.model.trim().length === 0)) {
    throw new Error("model must be a nonempty string.");
  }
  validateOptionalNonEmptyString(args.effort, "effort");
  if (args.service_tier !== undefined && !SERVICE_TIERS.includes(args.service_tier)) throw new Error("service_tier must be default, priority, fast, or ultrafast.");
  if (args.title !== undefined) {
    if (args.ephemeral === true) throw new Error("Ephemeral threads cannot have a title.");
    if (typeof args.title !== "string" || !args.title.trim() || /[\r\n\u2028\u2029]/u.test(args.title) || [...args.title.trim()].length > 120) throw new Error("title must contain 1 to 120 characters on a single line.");
  }
  if (args.images !== undefined && (!Array.isArray(args.images) || args.images.length > 8)) throw new Error("images must be an array of up to eight file paths.");
  for (const file of args.images ?? []) {
    if (typeof file !== "string" || !isValidWindowsAbsolutePath(file) || !/\.(png|jpe?g|webp|gif|bmp)$/i.test(file)) throw new Error("Each image must be an absolute path to a supported local image file.");
  }
  if (
    args.developer_instructions !== undefined &&
    typeof args.developer_instructions !== "string"
  ) {
    throw new Error("developer_instructions must be a string.");
  }
  for (const [name, { minimum, maximum }] of Object.entries(jobTimeoutProperties)) {
    const value = args[name];
    if (value !== undefined && (!Number.isInteger(value) || value < minimum || value > maximum)) {
      throw new Error(`${name} must be an integer from ${minimum} to ${maximum}.`);
    }
  }
  validateWaitSeconds(args.wait_seconds);
}

function checkedSandboxPolicy(policy, requested) {
  const ceiling = {
    "read-only": ["readOnly"],
    "workspace-write": ["readOnly", "workspaceWrite"],
  };
  if (!ceiling[requested].includes(policy?.type)) {
    throw new Error(`Unconfirmed or excessive sandbox permissions: received ${policy?.type ?? "unknown"}, requested ${requested}.`);
  }
  const checked = { type: policy.type };
  const workspace = policy.type === "workspaceWrite";
  const flags = workspace ? ["networkAccess", "excludeSlashTmp", "excludeTmpdirEnvVar"]
    : policy.type === "readOnly" ? ["networkAccess"] : [];
  for (const key of flags) {
    if (!Object.hasOwn(policy, key)) continue;
    if (typeof policy[key] !== "boolean") throw new Error(`Sandbox policy field ${key} must be a boolean.`);
    checked[key] = policy[key];
  }
  if (Object.hasOwn(policy, "writableRoots")) {
    if (!Array.isArray(policy.writableRoots) ||
        (!workspace && policy.writableRoots.length > 0) ||
        !policy.writableRoots.every(root => typeof root === "string" && isValidWindowsAbsolutePath(root))) {
      throw new Error("Sandbox writableRoots are invalid or exceed the requested permissions.");
    }
    if (workspace) checked.writableRoots = policy.writableRoots;
  }
  return checked;
}

function normalizeLaunchArgs(args, defaults) {
  const write = args.sandbox === "workspace-write";
  let policy = args.fork_policy ?? (args.fork_on_lock === undefined ? "inherit" : args.fork_on_lock ? "on_lock" : "never");
  if (policy === "inherit") policy = defaults.on_writer_lock === "auto_fork_and_archive" ? "on_lock" : "never";
  const reviewTarget = {
    uncommitted: { type: "uncommittedChanges" }, base_branch: { type: "baseBranch", branch: args.branch },
    commit: { type: "commit", sha: args.sha, title: args.title ?? null },
    custom: { type: "custom", instructions: args.instructions },
  }[args.target];
  return { ...args, reviewTarget, thread_id: args.thread_id?.trim(),
    expected_project_id: args.expected_project_id?.trim(),
    model: args.model?.trim(), effort: args.effort?.trim(), title: reviewTarget ? undefined : args.title?.trim(),
    fork_policy: policy,
    question_policy: reviewTarget ? "off" : defaults.question_policy,
    project_policy: args.project_policy ?? "auto",
    ...Object.fromEntries(Object.keys(advancedOptions).map(k => [k, args[k] ?? defaults[k] ?? undefined])),
    service_tier: args.service_tier === "fast" ? "priority" : args.service_tier,
    timeout_seconds: args.timeout_seconds ?? defaults.timeout_seconds,
    idle_timeout_seconds: args.idle_timeout_seconds ?? defaults.idle_timeout_seconds,
    isolate: args.draft_workspace ?? (write && defaults.draft_workspace === "auto_on_write"),
    sandbox: args.sandbox ?? "read-only", approval_policy: args.approval_policy ?? "never" };
}

function checkImageFiles(images) {
  let bytes = 0;
  for (const file of images ?? []) {
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error(`Image path is not a regular file: ${file}`);
    const fd = fs.openSync(file, "r");
    try {
      if (!fs.fstatSync(fd).isFile()) throw new Error("Image must be a readable regular file: " + file);
    } finally {
      fs.closeSync(fd);
    }
    bytes += stat.size;
    if (stat.size > 20 * 1024 ** 2 || bytes > 40 * 1024 ** 2) throw new Error("Images must be at most 20 MiB each and 40 MiB in total.");
  }
}

function appendBoundedUtf8(buf, chunk, maxBytes) {
  const combined = Buffer.concat([buf, Buffer.from(chunk, "utf8")]);
  if (combined.length <= maxBytes) return combined;
  return combined.subarray(combined.length - maxBytes);
}

function killProcessTree(child) {
  const { pid } = child;
  return new Promise((resolve) => {
    if (!pid || child.exitCode !== null || child.signalCode !== null) {
      resolve({ ok: true, code: 0, timedOut: false });
      return;
    }
    if (process.platform === "win32") {
      let done = false;
      const taskkill = process.env.SystemRoot ? path.join(process.env.SystemRoot, "System32", "taskkill.exe") : "taskkill";
      const killer = spawn(taskkill, ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      const finish = (res) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        if (!res.ok && child.exitCode === null && child.signalCode === null) {
          try { child.kill("SIGKILL"); } catch { /* The CLI may have exited meanwhile. */ }
        }
        resolve(res);
      };
      const t = setTimeout(() => {
        try {
          killer.kill();
        } catch {
          // The helper may already have exited.
        }
        finish({ ok: false, code: null, timedOut: true });
      }, FORCE_KILL_CMD_TIMEOUT_MS);
      t.unref();

      killer.on("error", () => finish({ ok: false, code: null, timedOut: false }));
      killer.on("close", (code) => finish({ ok: code === 0 || code === 128, code, timedOut: false }));
    } else {
      try {
        process.kill(-pid, "SIGKILL");
        resolve({ ok: true, code: 0, timedOut: false });
      } catch (err) {
        resolve({ ok: err?.code === "ESRCH", code: null, timedOut: false });
      }
    }
  });
}

function truncateText(text, maxChars) {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n\n...[Output truncated at ${maxChars} characters]`;
}

function extractEventIds(params) {
  if (!params || typeof params !== "object") return { tid: null, turnId: null };
  const tid =
    params.threadId ||
    params.thread_id ||
    params.thread?.id ||
    null;
  const turnId =
    params.turnId ||
    params.turn_id ||
    params.turn?.id ||
    null;
  return { tid, turnId };
}

/**
 * Separate limits keep commentary from displacing final and partial answers.
 */
function messageBucket(limit) {
  const messages = new Map();
  let length = 0;
  let truncated = false;
  return {
    has(id) { return messages.has(id); },
    add(item) {
      const old = messages.get(item.id) ?? "";
      const available = limit - length + old.length;
      const text = item.text.slice(0, available);
      truncated ||= text.length < item.text.length;
      if (text) messages.set(item.id, text);
      length += text.length - old.length;
    },
    text() {
      const value = [...messages.values()].join("\n\n").trim();
      return truncated && value.length <= MAX_RESULT_CHARS ? `${value}\n[Output truncated]` : truncateText(value, MAX_RESULT_CHARS);
    },
  };
}

function handleServerReverseRequest(method) {
  switch (method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval": return { result: { decision: "decline" } };
    case "item/permissions/requestApproval": return { result: { permissions: {}, scope: "turn" } };
    case "mcpServer/elicitation/request": return { result: { action: "decline", content: null } };
    case "item/tool/requestUserInput": return { result: { answers: {} } };
    default: return { error: { code: -32601, message: `The headless bridge does not support ${method}.` } };
  }
}

function isWriterLockError(error) {
  const data = error?.data;
  const tags = [error?.code, data?.type, data?.code, data?.kind, data?.codexErrorInfo];
  return tags.some(tag => ["activewriter", "writerlockconflict", "threadwriterlockconflict", "threadalreadyhasactivewriter"].includes(String(tag).replace(/[_-]/g, "").toLowerCase())) ||
    [error?.message, error?.data?.message, typeof error === "string" ? error : ""].some(message => /already has (?:an active|a live local) writer/i.test(message ?? ""));
}

function pendingRequests(child) {
  let sequence = 100;
  let closedReason = null;
  const waiting = new Map();
  function settle(message) {
    const cb = waiting.get(message.id);
    if (!cb || message.method) return false;
    waiting.delete(message.id);
    cb(message);
    return true;
  }
  function close(reason) {
    closedReason ??= reason;
    for (const id of waiting.keys()) settle({ id, error: { message: reason } });
  }
  child.once("close", () => close("app-server closed"));
  return { settle, close, request(method, params = {}, timeout = 3000) {
    return new Promise((resolve, reject) => {
      const id = sequence++;
      const fail = (message, code) => settle({ id, error: { message, code } });
      if (closedReason || !child.stdin.writable) {
        reject(new Error(closedReason ?? "app-server stdin closed"));
        return;
      }
      const timer = setTimeout(() => fail(`${method} timed out`, "ETIMEDOUT"), timeout);
      waiting.set(id, msg => {
        clearTimeout(timer);
        if (msg.error) reject(Object.assign(new Error(`${method}: ${normalizeErrorText(msg.error)}`), { code: msg.error.code, data: msg.error.data }));
        else resolve(msg.result);
      });
      try {
        child.stdin.write(JSON.stringify({ id, method, params }) + "\n", err => { if (err) fail(err.message); });
      } catch (err) { fail(err.message); }
    });
  } };
}

function mergeRateLimits(previous, update) {
  const buckets = { ...previous?.rateLimitsByLimitId };
  const incoming = { ...update?.rateLimitsByLimitId };
  if (update?.rateLimits) incoming[update.rateLimits.limitId ?? "codex"] ??= update.rateLimits;
  for (const [id, value] of Object.entries(incoming)) {
    if (value) buckets[id] = { ...buckets[id], ...stripUndefined(value) };
  }
  return {
    ...previous, ...stripUndefined(update ?? {}),
    rateLimits: buckets.codex ?? Object.values(buckets)[0],
    rateLimitsByLimitId: buckets,
  };
}

function hasQuotaFigures(snapshot) {
  return Object.values(snapshot?.rateLimitsByLimitId ?? {}).some(limit =>
    Number.isFinite(limit.primary?.usedPercent) || Number.isFinite(limit.secondary?.usedPercent) ||
    limit.credits?.hasCredits === true
  );
}

function formatResetTime(unixSeconds) {
  if (!Number.isFinite(unixSeconds)) return undefined;
  const date = new Date(unixSeconds * 1000);
  if (!Number.isFinite(date.getTime())) return undefined;
  const pad = n => String(n).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const minutes = Math.abs(offset);
  const zone = `${offset < 0 ? "-" : "+"}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())} ${zone}`;
}

const creditFormat = new Intl.NumberFormat("en-US", { useGrouping: false, maximumFractionDigits: 2 });

function formatCreditBalance(balance) {
  if (balance == null) return "unconfirmed";
  if (typeof balance === "string" && !balance.trim()) return balance;
  return Number.isFinite(Number(balance)) ? creditFormat.format(balance) : balance;
}

function formatRateLimits(snapshot) {
  if (!snapshot) return "Quota unconfirmed";
  const limits = { ...(snapshot.rateLimitsByLimitId ?? {}) };
  const main = snapshot.rateLimits;
  if (main) limits[main.limitId ?? "codex"] ??= main;
  const parts = [];
  for (const [id, limit] of Object.entries(limits)) {
    if (!limit) continue;
    const fields = [];
    if (limit.planType) fields.push(limit.planType);
    for (const key of ["primary","secondary"]) {
      const w = limit[key];
      if (!w || !Number.isFinite(w.usedPercent)) continue;
      const minutes = w.windowDurationMins;
      const label = minutes === 10080 ? "Weekly" : minutes === 300 ? "5-hour" : minutes ? `${minutes}-minute` : key;
      const reset = formatResetTime(w.resetsAt);
      fields.push(`${label} window: ${w.usedPercent}% used / ${Math.max(0,100-w.usedPercent)}% remaining` +
        (reset ? `, resets ${reset}` : ""));
    }
    const credits = limit.credits;
    if (credits?.hasCredits) fields.push(`credits ${credits.unlimited ? "unlimited" : formatCreditBalance(credits.balance)}`);
    if (fields.length) parts.push(`${id} ${fields.join(", ")}`);
  }
  if (snapshot.rateLimitResetCredits?.availableCount != null) parts.push(`Available resets: ${snapshot.rateLimitResetCredits.availableCount}`);
  return parts.join(" | ") || "Quota unconfirmed";
}

function tokenText(counts) {
  return `input ${counts.inputTokens} (cached ${counts.cachedInputTokens}), output ${counts.outputTokens} (reasoning ${counts.reasoningOutputTokens}), total ${counts.totalTokens}`;
}

function confirmedTier(obj) {
  if (!obj || !Object.hasOwn(obj, "serviceTier")) return undefined;
  const tier = obj.serviceTier;
  // Explicit null confirms standard speed. A missing field leaves the tier unconfirmed.
  if (tier === null) return "default";
  if (typeof tier !== "string" || !tier.trim()) return undefined;
  return tier === "fast" ? "priority" : tier;
}

function receiptLines(job) {
  const requested = job.tierRequest ?? job.configTier;
  const confirmed = job.serviceTier;
  const lines = [
    `model: ${job.model ?? "unconfirmed"}`,
    `effort: ${job.confirmedEffort ?? "unconfirmed"}` + (job.effortRequest ? ` (requested ${job.effortRequest})` : ""),
    `service_tier_requested: ${job.tierRequest ?? (job.configTier ? `inherited ${job.configTier}` : "inherited")}`,
    `service_tier: ${confirmed ?? "unconfirmed"}`,
  ];
  if (job.projectResolution) lines.push("project_resolution: " + job.projectResolution);
  if (job.requestedRelativeDir) lines.push("requested_relative_dir: " + JSON.stringify(job.requestedRelativeDir));
  if (job.title) lines.push(`title: ${job.title}`);
  const notices = [...job.notices];
  if (requested && confirmed && requested !== confirmed) {
    const inherited = job.mode === "continue" && !job.tierRequest ? " Resumed threads can also retain their previous tier." : "";
    notices.push(`Requested ${requested}, received ${confirmed}. Model ${job.model ?? "unknown"} may not support the requested tier.${inherited}`);
  }
  if (job.discarded) notices.push(`Skipped ${job.discarded} progress notifications during the handshake.`);
  if (notices.length) lines.push(`notices: ${notices.join(" | ")}`);
  if (job.status !== "running") {
    const u = job.usage;
    if (u) {
      lines.push(`Turn tokens${job.usageExact ? "" : " (observed only)"}: ${tokenText(job.turnUsage)}`,
        `Last call: ${tokenText(u.last)} | Thread total: ${tokenText(u.total)}` + (u.modelContextWindow ? ` | Context window ${u.modelContextWindow}` : ""));
    } else lines.push("Turn tokens: no usage data received");
    lines.push(`Quota: ${formatRateLimits(job.quota)}`);
    if (job.files.size || job.unconfirmedFiles.size || job.commands.size) {
      const paths = [...job.files];
      const counts = { completed: 0, failed: 0, declined: 0 };
      for (const state of job.commands.values()) counts[state] = (counts[state] ?? 0) + 1;
      lines.push(`${job.status === "completed" ? "Execution" : "Partial execution"}: ${paths.length} patched paths, ${job.commands.size} commands (${counts.completed} completed, ${counts.failed} failed, ${counts.declined} declined)`);
      if (job.unconfirmedFiles.size) {
        const attempted = [...job.unconfirmedFiles];
        lines.push(`Unconfirmed patches (${attempted.length}): ${attempted.slice(0,30).join(", ")}${attempted.length > 30 ? ` (${attempted.length-30} omitted)` : ""}`);
      }
      if (paths.length) lines.push(paths.slice(0,30).join(", ") + (paths.length > 30 ? ` (${paths.length-30} omitted)` : ""));
    }
  }
  return lines;
}

async function waitBounded(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), ms); }),
    ]);
  } finally { clearTimeout(timer); }
}

function cliVersion(launch) {
  const index = launch.args.indexOf("app-server");
  return new Promise((resolve, reject) => {
    execFile(launch.command, [...launch.args.slice(0,index), "--version"],
      { ...launchOptions(launch), timeout: 3500, killSignal: "SIGKILL", maxBuffer: 65536 },
      (err, stdout) => err ? reject(err) : resolve(stdout.trim()));
  });
}

async function readRecentThread(call, args) {
  const threadId = args.thread_id.trim();
  const limit = args.max_chars ?? 20000;
  const { thread } = await call("thread/read", { threadId, includeTurns: false });
  const header = `${(thread.name || thread.preview || "Untitled thread").slice(0,160)}\nthread_id: ${threadId}\ncwd: ${thread.cwd}\n`;
  const sections = [];
  let size = header.length;
  let more = true;
  let cursor;
  const cursors = new Set();
  for (let page = 0; page < 10 && more && size < limit; page++) {
    const result = await call("thread/turns/list", stripUndefined({ threadId, cursor, limit: 1, sortDirection: "desc", itemsView: "full" }));
    for (const turn of result.data ?? []) {
      // Put the reply first so a long prompt cannot displace it.
      const items = [...(turn.items ?? [])].reverse();
      const review = items.find(item => item.type === "exitedReviewMode" && typeof item.review === "string" && item.review.trim())?.review;
      const messages = review ? ["Codex: " + review] : [];
      for (const item of items) {
        if (item.type === "userMessage") messages.push("User: " + (item.content ?? []).filter(x => x.type === "text").map(x => x.text).join("\n"));
        if (item.type === "agentMessage" && item.phase !== "commentary" && item.text !== review) messages.push("Codex: " + item.text);
      }
      const block = `turn_id: ${turn.id} (${turn.status})\n` + messages.join("\n");
      sections.push(block);
      size += block.length + 1;
    }
    cursor = result.nextCursor;
    more = cursor != null;
    if (more && cursors.has(cursor)) break;
    cursors.add(cursor);
  }
  const body = header + sections.join("\n\n");
  if (more || body.length > limit) {
    const marker = "\n[Truncated]";
    return limit <= marker.length ? marker.trimStart().slice(0,limit) : body.slice(0,limit-marker.length) + marker;
  }
  return body;
}

async function withAppServer(launch, run) {
  const child = spawnAppServer(launch);
  inspectChildren.add(child);
  const rpc = pendingRequests(child);
  const closed = new Promise(resolve => child.once("close", resolve));
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const notices = [];
  let stderr = Buffer.alloc(0);
  child.stderr.on("data", chunk => { stderr = appendBoundedUtf8(stderr, chunk, MAX_STDERR_BYTES); });
  child.stdin.on("error", err => rpc.close(err.message));
  child.once("error", err => rpc.close(err.message));
  rl.on("line", line => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (!msg || typeof msg !== "object") return;
    if (msg.id != null && msg.method && child.stdin.writable) {
      const reply = handleServerReverseRequest(msg.method);
      if (reply.error) notices.push(reply.error.message);
      child.stdin.write(JSON.stringify({ id: msg.id, ...reply }) + "\n");
    } else {
      rpc.settle(msg);
    }
  });
  const deadline = Date.now() + 15000;
  const call = (method, params = {}) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`${method} timed out.`);
    return rpc.request(method, params, remaining);
  };
  try {
    await call("initialize", initializeParams);
    child.stdin.write('{"method":"initialized","params":{}}\n');
    return await run(call, notices);
  } catch (err) {
    const detail = stderr.toString("utf8").trim().split("\n").filter(line => /^Error:| ERROR /.test(line)).at(-1);
    throw new Error(err.message + (detail ? "\n" + detail.slice(0,500) : ""));
  } finally {
    child.stdin.end();
    if (!await waitBounded(closed, 1000)) {
      await killProcessTree(child);
      if (!await waitBounded(closed, FORCE_KILL_CLOSE_WAIT_MS)) {
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
      }
    }
    rl.close();
    inspectChildren.delete(child);
  }
}

async function readModels(call) {
  const { config } = await call("config/read", { includeLayers: false });
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Invalid config/read response.");
  const models = [];
  let cursor;
  const seen = new Set();
  do {
    const page = await call("model/list", stripUndefined({ cursor, modelProvider: config.model_provider }));
    if (!Array.isArray(page?.data)) throw new Error("Invalid model/list response.");
    for (const model of page.data) {
      models.push({
        id: model.id, model: model.model, isDefault: model.isDefault,
        reasoningEfforts: model.supportedReasoningEfforts,
        serviceTiers: model.serviceTiers, inputModalities: model.inputModalities,
      });
    }
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error("Model catalog returned a duplicate cursor.");
    seen.add(cursor);
  } while (cursor);
  const defaults = {};
  for (const key of ["model", "model_provider", "service_tier", "model_reasoning_effort", "model_reasoning_summary", "sandbox_mode", "approval_policy"]) {
    defaults[key] = config[key] ?? null;
  }
  return { defaults, models };
}

const inspectCache = new Map();
function inspect(args, conversationId) {
  if (args.action === "projects") return toolResult(inspectProjects(args));
  if (args.action === "jobs") {
    if (!args.client_request_key && (args.job_id || args.thread_id)) {
      const match = feed.list().find(row => (!args.job_id || row.job_id === args.job_id) &&
        (!args.thread_id || row.thread_id === args.thread_id));
      if (match && !match.local) return toolResult(match);
    }
    if (args.job_id || args.client_request_key || args.thread_id) return formatJobResponse(resolveJobByArgs(args), { conversationId });
    return formatJobListResponse();
  }
  if (args.action === "reverse_status") return reverseStatus().then(data => toolResult(data));
  if (args.action === "reverse_models") return reverseModels(args).then(data => toolResult(data));
  if (!["doctor", "rate_limits"].includes(args.action)) return inspectCodex(args);
  const cached = inspectCache.get(args.action);
  if (cached && Date.now() < cached.until) return cached.promise;
  const promise = args.action === "doctor" ? doctor().then(r => toolResult(r, formatDiagnostics(r))) : inspectCodex(args);
  const current = { until: Infinity, promise };
  inspectCache.set(args.action, current);
  promise.then(response => { current.data = response.structuredContent; current.until = Date.now() + 3000; }, () => { current.until = 0; });
  return promise;
}

async function consoleSnapshot() {
  const cached = key => {
    const entry = inspectCache.get(key);
    return entry?.until > Date.now() ? entry.data ?? null : null;
  };
  let reverse;
  try { reverse = registration(); }
  catch (err) { reverse = { conflict: true, message: err.message }; }
  const { drafts } = await manageDraft({ action: "list", fast: true });
  return { preferences: getPreferences(), doctor: cached("doctor"), rate_limits: cached("rate_limits"),
    reverse_status: reverse, reverse_models: cachedReverseModels(), jobs: feed.list(), held_session: sessions.snapshot(), drafts };
}

async function inspectCodex(args) {
  const launch = resolveCodexLaunch();
  return withAppServer(launch, async (call, notices) => {
    let result, data;
    if (args.action === "models") {
      const [catalog, version] = await Promise.all([readModels(call), cliVersion(launch)]);
      const cli = [launch.command, ...launch.args.slice(0, launch.args.indexOf("app-server"))];
      result = { cli, version, ...catalog, preferences: getPreferences() };
    } else if (args.action === "rate_limits") {
      data = await call("account/rateLimits/read");
      result = formatRateLimits(data);
    } else if (args.action === "threads") {
      // Only expose display metadata in the console.
      const page = await call("thread/list", stripUndefined({
        cwd: args.cwd, searchTerm: args.search, limit: args.limit ?? 20,
        cursor: args.cursor, sortKey: "updated_at", currentAccountOnly: true,
      }));
      result = {
        threads: page.data.map(thread => ({
          thread_id: thread.id, title: thread.name, preview: (thread.preview ?? "").slice(0, 240),
          cwd: thread.cwd, updatedAt: thread.updatedAt, status: thread.status,
          link: `codex://threads/${encodeURIComponent(thread.id)}`,
        })),
        nextCursor: page.nextCursor,
      };
    } else {
      result = await readRecentThread(call, args);
    }
    const text = typeof result === "string" ? result : JSON.stringify(result, null, 2);
    const content = [{ type: "text", text }];
    if (notices.length) content.push({ type: "text", text: "notices: " + notices.join(" | ") });
    return { content, structuredContent: data ?? (typeof result === "string" ? { thread_id: args.thread_id, text } : result) };
  });
}

function describeItemActivity(action, item) {
  const type = String(item?.type || "step");
  const labels = {
    reasoning: "reasoning",
    commandExecution: "command execution",
    fileChange: "file edit",
    agentMessage: "response",
    plan: "plan update",
    mcpToolCall: "tool call",
    webSearch: "web search",
    imageView: "image review",
    ImageView: "image review",
  };
  const label = labels[type] || type;
  return action === "started" ? `Started ${label}` : `Finished ${label}`;
}

const PROGRESS_DELTA_TYPES = new Map([
  ...liveDeltas,
  ["item/reasoning/textDelta", "reasoning"],
]);

function secondsSince(at, now = performance.now()) {
  return Math.max(0, Math.floor((now - at) / 1000));
}

function publishProgress(job, waiters = job.waiters, force = false) {
  const now = performance.now();
  const listeners = Array.from(waiters).filter(waiter =>
    waiter.progressToken !== null && (force || now - waiter.lastProgressPushAt >= PROGRESS_THROTTLE_MS)
  );
  if (listeners.length === 0) return;
  const thread = job.threadId ? ` | thread=${job.threadId}` : "";
  const retries = job.retryCount ? ` | retries=${job.retryCount}` : "";
  const message = `[${secondsSince(job.startedAt, now)}s] ${job.lastActivity} (events=${job.eventCount}${thread}${retries})`;
  job.progressSeq += 1;
  for (const waiter of listeners) {
    waiter.lastProgressPushAt = now;
    writeMcpMessage({
      jsonrpc: "2.0",
      method: "notifications/progress",
      params: { progressToken: waiter.progressToken, progress: job.progressSeq, message },
    });
  }
}

// Background job lifecycle.

function createCodexAppJob(mode, args, requestFingerprint, conversationId, inlineMonitor) {
  const launchSpec = resolveCodexLaunch();

  const isEphemeral = mode === "start" && args.ephemeral === true;
  const creatingProject = args.project_resolution === "creating_project";
  const forkOnLock = mode === "continue" && args.fork_policy === "on_lock";
  const initialThreadId = args.thread_id ?? null;
  const clientRequestKey =
    typeof args.client_request_key === "string" && args.client_request_key.trim().length > 0
      ? args.client_request_key.trim()
      : null;

  const bindings = initialThreadId ? loadBridgeState().draftThreads : {};
  const binding = Object.hasOwn(bindings, initialThreadId) ? bindings[initialThreadId] : null;
  if (initialThreadId === "__proto__") throw new Error("Invalid thread ID.");
  if (binding && (typeof binding.id !== "string" || !binding.sourceCwd)) throw new Error("Invalid draft binding.");
  const renew = args.isolate && args.sandbox === "workspace-write" && !args.draft_id ? binding : null;
  if (binding && args.draft_workspace !== false) {
    if (args.draft_id && args.draft_id !== binding.id) throw new Error("Thread belongs to another draft.");
    args.draft_id = binding.id;
  }
  if (binding && args.draft_workspace === false) args.cwd ??= binding.sourceCwd;
  if (args.isolate && !args.cwd && !args.draft_id) throw new Error("Specify the Git cwd to isolate this workspace.");
  const jobId = crypto.randomUUID();
  const startedAt = performance.now();
  const startupDeadline = startedAt + STARTUP_TIMEOUT_MS;
  const totalDeadline = startedAt + args.timeout_seconds * 1000;
  const idleMs = args.idle_timeout_seconds * 1000;

  let resolveDone;
  const donePromise = new Promise((res) => {
    resolveDone = res;
  });

  let releaseHandshake;
  const handshake = new Promise(resolve => { releaseHandshake = resolve; });
  let handshakeResolved = false;
  const job = {
    jobId, conversationId, questionPolicy: args.question_policy,
    monitorId: inlineMonitor && !isEphemeral ? crypto.randomUUID() : undefined,
    projectResolution: args.project_resolution, requestedRelativeDir: args.requested_relative_dir,
    clientRequestKey,
    requestFingerprint,
    mode, requestedTitle: args.title, draftId: null, confirmed: false,
    wallStart: Date.now(),
    steer: async () => ({ status: "not_ready" }),
    status: "running", // running | completed | failed | cancelled
    phase: "startup",
    startupMethod: creatingProject ? "project/create" : "initialize",
    startedAt,
    finishedAt: null,
    timeoutSeconds: args.timeout_seconds,
    idleTimeoutSeconds: args.idle_timeout_seconds,
    timeoutKind: null,
    lastProgressAt: null,
    lastProgress: null,
    lastDiagnosticAt: null,
    lastDiagnostic: null,
    retryCount: 0,
    eventCount: 0,
    progressSeq: 0,
    lastActivity: creatingProject ? "Waiting for Codex Desktop to register the project" : "Starting codex app-server",
    threadId: initialThreadId,
    forkedFrom: null,
    ephemeral: isEphemeral,
    turnId: null,
    model: null, tierRequest: args.service_tier, effortRequest: args.effort,
    configTier: null, confirmedEffort: null, serviceTier: undefined, title: null,
    notices: args.projectNotice ? [args.projectNotice] : [], quota: null, usage: null, turnUsage: null, usageExact: false,
    discarded: 0, files: new Set(), unconfirmedFiles: new Set(), commands: new Map(),
    outcome: null,
    errorMessage: null,
    lockedThreadIds: new Set(),
    indexedThreadIds: new Set(),
    waiters: new Set(),
    cleanupTimer: null,
    donePromise,
    isHandshakeReady: () => handshakeResolved,
    cancel: async () => donePromise,
  };

  let inheritedTitle;
  const traceTitle = () => args.title || inheritedTitle || job.title;
  const trace = createLiveTrace({
    jobId, mode, startedAt: job.wallStart, title: args.title, cwd: args.cwd, conversationId, ephemeral: isEphemeral,
    monitorId: job.monitorId,
    prompt: args.prompt || args.reviewTarget?.instructions,
    privateValues: [clientRequestKey, args.developer_instructions], deferWrite: true,
  });
  job.forgetTrace = trace.forget;
  job.progress = trace.progress;
  job.monitorTitle = trace.displayTitle;

  function notifyWaitersHandshake() {
    if (handshakeResolved) return;
    handshakeResolved = true;
    if (job.status === "running") feed.publish(true);
    releaseHandshake();
    for (const waiter of Array.from(job.waiters)) {
      if (waiter.onHandshake) waiter.onHandshake();
    }
  }

  function notifyWaitersDone() {
    trace.finish(job.status, job.turnUsage, job.usageExact, traceTitle());
    feed.publish(true);
    for (const waiter of Array.from(job.waiters)) {
      waiter.onDone();
    }
  }

  function releaseThreadLocks() {
    for (const tid of job.lockedThreadIds) {
      if (activeThreadIds.get(tid) === jobId) {
        activeThreadIds.delete(tid);
      }
    }
    job.lockedThreadIds.clear();
    if (job.draft) {
      try { releaseDraft(job.draft); } catch (err) { job.notices.push(err.message); }
      job.draft = null;
    }
  }

  function bindThreadId(tid) {
    if (!tid) return true;
    if (typeof tid !== "string" || tid === "__proto__") throw new Error("Invalid thread ID.");
    const existingOwner = activeThreadIds.get(tid);
    if (existingOwner && existingOwner !== jobId) {
      void failOrAbort(
        new Error(`Thread ${tid} is already in use by ${existingOwner}. Stopping this job to prevent concurrent writes.`),
        "failed"
      );
      return false;
    }
    job.threadId = tid;
    job.lockedThreadIds.add(tid);
    job.indexedThreadIds.add(tid);
    activeThreadIds.set(tid, jobId);
    threadToLatestJob.set(tid, jobId);
    return true;
  }

  if (initialThreadId) {
    bindThreadId(initialThreadId);
  }
  if (clientRequestKey) {
    requestKeyToJob.set(clientRequestKey, jobId);
  }
  jobs.set(jobId, job);
  feed.publish(true);

  // Reserve the slot and request key before waiting for Desktop or cloning a draft.
  let stopped = false;
  let stopWaitingForProject;
  job.cancel = job.shutdown = async () => {
    stopped = true;
    job.phase = "stopping";
    stopWaitingForProject?.();
    return donePromise;
  };
  function checkStartup() {
    if (stopped) throw new Error("Cancelled during startup.");
    if (performance.now() >= totalDeadline) throw new Error("Total timeout during startup.");
  }
  void (async () => {
    try {
      if (creatingProject) {
        // A cancelled job must not launch a child or cancel another job's shared registration.
        const stop = new Promise(resolve => { stopWaitingForProject = resolve; });
        const resolution = await Promise.race([createProject(args.cwd), stop]);
        checkStartup();
        Object.assign(args, resolution);
        job.projectResolution = resolution.project_resolution;
        if (resolution.projectNotice) job.notices.push(resolution.projectNotice);
        job.startupMethod = "initialize";
        job.lastActivity = "Starting codex app-server";
      }
      if (args.isolate || args.draft_id) {
        job.startupMethod = "draft/prepare";
        job.draft = await prepareDraft(args, renew);
        job.draftId = job.draft.id;
        args.cwd = job.draft.cwd;
      }
      checkStartup();
      runChild();
    } catch (err) {
      releaseThreadLocks();
      job.status = stopped ? "cancelled" : "failed";
      job.finishedAt = performance.now();
      job.errorMessage = err.message;
      job.phase = "finished";
      job.lastActivity = stopped ? "Job cancelled" : "Startup failed";
      scheduleResultCleanup(job);
      notifyWaitersHandshake();
      notifyWaitersDone();
      resolveDone(job);
    }
  })();
  return job;

  function runChild() {
    const child = spawnAppServer(launchSpec, args.cwd);

    let settled = false;
    let childClosed = false;
    let exitInfo = null;
    let lastErrorNotice = null;
    let finalizationStarted = false;
    let abortIntent = null;
    let shutdownPromise = null;
    let deadlineTimer = null;
    let activityType = null;
    const rpc = pendingRequests(child);
    const threadOverrides = stripUndefined({
      cwd: args.cwd,
      model: args.model,
      serviceTier: args.service_tier,
      sandbox: args.sandbox,
      approvalPolicy: args.approval_policy,
      approvalsReviewer: "user",
      config: stripUndefined({
        "features.default_mode_request_user_input": job.questionPolicy !== "off",
        "tools.experimental_request_user_input.enabled": job.questionPolicy !== "off",
        model_reasoning_effort: args.effort, model_reasoning_summary: args.reasoning_summary,
        model_verbosity: args.verbosity, web_search: args.web_search,
        ...(job.draft ? { sandbox_workspace_write: {
          writable_roots: [job.draft.repo], exclude_slash_tmp: true, exclude_tmpdir_env_var: true, network_access: false,
        } } : {}),
      }),
    });
    const finalText = messageBucket(MAX_FINAL_BUCKET_CHARS);
    const partialText = messageBucket(MAX_RESULT_CHARS);
    const otherText = messageBucket(MAX_OTHER_BUCKET_CHARS);
    const commentaryText = messageBucket(MAX_OTHER_BUCKET_CHARS);
    const fileItemIds = new Set();
    const itemProgressStates = new Set();
    let turnStarted = false;
    let peakTurnTokens = 0;
    let reviewText = "";
    let forkSource;
    let lockDeadline;
    const finalReply = () => reviewText || finalText.text() || partialText.text() || otherText.text() || commentaryText.text();
    const bufferedEvents = [];
    const serverNotices = job.notices;
    let threadPolicy = null;
    let workdir = args.cwd;
    let confirmedApproval = null;
    let appliedSettings = null;
    let turnPending = false;
    let completedSeen = false;
    let sessionWatch;
    let cancelledDuringCompletion = false;
    let quotaRead = null;
    let priorUsage = null;
    let baseline = null;
    let configRead = null;
    let stderrBuf = Buffer.alloc(0);

    const closeResolvers = new Set();
    function waitForChildClose(ms) {
      if (childClosed) return Promise.resolve(true);
      return new Promise(resolve => {
        const onClose = () => {
          clearTimeout(timer);
          resolve(true);
        };
        const timer = setTimeout(() => {
          closeResolvers.delete(onClose);
          resolve(false);
        }, ms);
        timer.unref();
        closeResolvers.add(onClose);
      });
    }

    function setActivity(summary, type) {
      const changed = type !== activityType;
      activityType = type;
      job.lastActivity = summary;
      feed.publish();
      publishProgress(job, job.waiters, changed);
    }

    function recordDiagnostic(summary, receivedAt) {
      if (job.lastDiagnosticAt !== null && receivedAt < job.lastDiagnosticAt) return;
      job.lastDiagnosticAt = receivedAt;
      job.lastDiagnostic = summary;
    }

    function clearDeadline() {
      clearTimeout(deadlineTimer);
      deadlineTimer = null;
    }

    function activityDeadline() {
      if (job.phase === "waiting_input") return Infinity;
      return job.turnId ? job.lastProgressAt + idleMs : startupDeadline;
    }

    function expireIfDue(now) {
      if (settled || abortIntent || finalizationStarted) return false;
      const phaseDeadline = activityDeadline();
      if (now < Math.min(totalDeadline, phaseDeadline)) return false;

      let kind, reason;
      if (totalDeadline <= phaseDeadline) {
        kind = "total";
        reason = `Total timeout after ${secondsSince(startedAt, now)} seconds (limit ${job.timeoutSeconds}s).`;
      } else if (job.turnId) {
        kind = "idle";
        reason = `Idle timeout after ${secondsSince(job.lastProgressAt, now)} seconds without progress (limit ${job.idleTimeoutSeconds}s).`;
      } else {
        kind = "startup";
        reason = `Startup timeout waiting for ${job.startupMethod} after ${secondsSince(startedAt, now)} seconds (limit ${STARTUP_TIMEOUT_MS / 1000}s).`;
      }
      void job.cancel(reason, "timeout", kind);
      return true;
    }

    function scheduleDeadline() {
      clearDeadline();
      const now = performance.now();
      if (settled || abortIntent || finalizationStarted || expireIfDue(now)) return;
      // Progress updates the timestamp. Recalculate the deadline when the timer fires.
      deadlineTimer = setTimeout(scheduleDeadline, Math.ceil(Math.min(totalDeadline, activityDeadline()) - now));
      deadlineTimer.unref();
    }

    function recordProgress(summary, type, receivedAt) {
      if (abortIntent || finalizationStarted || expireIfDue(performance.now())) return;
      job.lastProgressAt = Math.max(job.lastProgressAt, receivedAt);
      job.lastProgress = summary;
      if (type) setActivity(summary, type);
      else publishProgress(job);
    }

    function sendStartupRequest(payload) {
      if (abortIntent || finalizationStarted || expireIfDue(performance.now())) return false;
      job.startupMethod = payload.method;
      setActivity(`Waiting for ${payload.method}`, payload.method);
      return sendToAppServer(payload);
    }

    function sendToAppServer(payload) {
      if (child.stdin.destroyed || !child.stdin.writable) {
        void failOrAbort(new Error("Cannot send a request because codex app-server stdin is closed."), "failed");
        return false;
      }
      try {
        child.stdin.write(`${JSON.stringify(payload)}\n`);
        return true;
      } catch (err) {
        void failOrAbort(new Error(`Failed to write to codex app-server: ${err.message}`), "failed");
        return false;
      }
    }

    const inputs = job.inputs = createInputQueue(job, {
      send: sendToAppServer, trace,
      canAnswer: () => !!job.turnId && !abortIntent && !finalizationStarted && !settled && !expireIfDue(performance.now()),
      changed(waiting) {
        job.phase = waiting ? "waiting_input" : "running";
        if (!waiting) job.lastProgressAt = performance.now();
        job.lastProgress = waiting ? "Waiting for answers" : "Question resolved";
        setActivity(job.lastProgress, job.phase);
        scheduleDeadline();
        feed.publish(true);
        if (waiting) for (const waiter of [...job.waiters]) waiter.onInput();
      },
    });

    async function runPostTurnArchiveCleanup() {
      if (job.ephemeral || serverPhase === "shutting_down" || mode === "review") return;
      try {
        await finishArchive(job, forkSource, (m, p) => rpc.request(m, p, ARCHIVE_ITEM_TIMEOUT_MS), {
          load: loadBridgeState, mutate: mutateBridgeState, active: activeThreadIds,
          isHeld: sessions.isHeld, ifUnheld: sessions.ifUnheld,
        });
      } catch (err) { serverNotices.push("Archive cleanup failed: " + err.message); }
    }

    function blockedByPeer() {
      try {
        if (!sessions.peer(initialThreadId)) return false;
        job.heldByOtherWindow = true;
        void failOrAbort(new Error(otherWindowMessage), "locked");
      } catch {
        void failOrAbort(new Error("Cannot check which window is using this session. Retry later."), "locked");
      }
      return true;
    }

    function matchesExpectedProject(thread) {
      return args.expected_project_id === undefined || thread?.projectId === args.expected_project_id;
    }

    function rejectProject() {
      trace.forget();
      // A previous resume attempt may have logged a writer conflict. Forking cannot fix this failure.
      return failOrAbort(new Error("Codex did not confirm the expected project ID. No prompt was sent."),
        "failed", { includeStderr: false });
    }

    async function handleConflict(force = false) {
      if (!force) {
        if (blockedByPeer()) return;
        lockDeadline ??= performance.now() + 2000;
        if (performance.now() < lockDeadline) {
          await new Promise(resolve => setTimeout(resolve, Math.min(500, lockDeadline - performance.now())));
          return resume();
        }
      }
      try { forkSource = await latest(rpc.request, initialThreadId); }
      catch (err) { serverNotices.push("Original history unavailable: " + err.message); }
      if (abortIntent || finalizationStarted || (!force && blockedByPeer())) return;
      const tip = forkSource?.tip;
      if (tip?.status === "inProgress" && !force) {
        return failOrAbort(new Error("The original conversation has an active turn. Wait for it to finish."), "busy");
      }
      job.lastTurnId = ["completed","failed","interrupted"].includes(tip?.status) ? tip.id : forkSource?.previous ?? null;
      if (force || forkOnLock) {
        if (!matchesExpectedProject(forkSource?.thread)) return rejectProject();
        if (args.last_turn_id && tip?.id !== args.last_turn_id) forkSource = null;
        sendStartupRequest({ id: 4, method: "thread/fork", params: stripUndefined({
          threadId: initialThreadId, lastTurnId: args.last_turn_id ?? (tip?.status === "completed" ? tip.id : undefined),
          excludeTurns: true, ...threadOverrides, threadSource: "user",
        }) });
      } else {
        await failOrAbort(new Error("Writer lock conflict. Retry the same conversation or fork after user approval."), "locked");
      }
    }

    async function startThread() {
      if (args.project) {
        try { job.projectId = await serverProjectId(args.project, rpc.request); }
        catch { /* Older app servers may not expose the experimental project API. */ }
        if (!job.projectId) job.notices.push("Project ID unavailable on this server. Desktop grouping depends on cwd.");
      }
      let instructions = args.developer_instructions;
      if (job.requestedRelativeDir) {
        const hint = "Requested working subdirectory relative to project root: " + JSON.stringify(job.requestedRelativeDir);
        instructions = [instructions, hint].filter(Boolean).join("\n");
      }
      // Inherit the draft child's cwd to avoid auto-trusting transient Git roots.
      // prepareTurn verifies both the effective directory and sandbox before submitting work.
      sendStartupRequest({ id: 2, method: "thread/start", params: stripUndefined({
        ...threadOverrides, cwd: job.draft ? undefined : args.cwd, projectId: job.projectId,
        developerInstructions: instructions, ephemeral: isEphemeral ? true : undefined, threadSource: "user",
      }) });
    }

    async function resumeAfterInitialize() {
      if (args.expected_project_id !== undefined) {
        if (blockedByPeer()) return;
        // Resume may persist new settings even if no turn follows. Check before releasing a local hold.
        job.startupMethod = "thread/read";
        setActivity("Checking the thread's project", job.startupMethod);
        const result = await rpc.request("thread/read", { threadId: initialThreadId, includeTurns: false }).catch(() => null);
        if (abortIntent || finalizationStarted || expireIfDue(performance.now())) return;
        if (result?.thread?.id !== initialThreadId || !matchesExpectedProject(result.thread)) return rejectProject();
      }
      if (!await sessions.handOver(initialThreadId)) {
        return failOrAbort(new Error("Codex is still closing the previous session. Wait and retry."), "busy");
      }
      resume();
    }

    function resume() {
      sendStartupRequest({ id: 2, method: "thread/resume", params: {
        threadId: initialThreadId, excludeTurns: true, ...threadOverrides,
      } });
    }

    async function refreshQuota() {
      if (!job.turnId || hasQuotaFigures(job.quota) || serverPhase === "shutting_down" || childClosed) return;
      quotaRead ??= rpc.request("account/rateLimits/read")
        .then(result => { job.quota = mergeRateLimits(mergeRateLimits(null, result), job.quota); })
        .catch(() => {});
      await quotaRead;
    }

    function forceReapChild() {
      // Pipes can outlive the child. Its PID may already have been reused after exit.
      if (childClosed || exitInfo) return Promise.resolve();
      return killProcessTree(child);
    }

    function shutdownChildGracefully() {
      if (shutdownPromise) return shutdownPromise;
      shutdownPromise = (async () => {
        if (!settled) setActivity("Closing child process", "closing");
        if (!child.stdin.destroyed) {
          try {
            child.stdin.end();
          } catch {
            // The pipe may already be closed.
          }
        }
        const waitMs = serverPhase === "shutting_down"
          ? SHUTDOWN_GRACEFUL_CLOSE_MS
          : GRACEFUL_CLOSE_MS;
        const exitedCleanly = await waitForChildClose(waitMs);
        if (exitedCleanly) {
          return { exitedCleanly: true, forceKilled: false, stillAlive: false };
        }
        const killRes = await forceReapChild();
        const closedAfterKill = await waitForChildClose(FORCE_KILL_CLOSE_WAIT_MS);
        return {
          exitedCleanly: false,
          forceKilled: !!killRes,
          stillAlive: !closedAfterKill && !childClosed,
        };
      })();
      return shutdownPromise;
    }

    function commitTerminalState(nextStatus, { outcome = null, errorMessage = null, stillAlive = false } = {}) {
      if (settled) return;
      settled = true;
      clearDeadline();

      if (stillAlive && !childClosed) {
        reapingJobs.set(jobId, job);
      } else {
        releaseThreadLocks();
      }

      job.status = nextStatus;
      job.phase = "finished";
      job.timeoutKind = nextStatus === "failed" ? abortIntent?.timeoutKind ?? null : null;
      job.outcome = outcome;
      job.errorMessage = errorMessage;
      job.lastActivity =
        nextStatus === "completed"
          ? job.sessionWarning ?? "Turn completed"
          : nextStatus === "cancelled"
            ? "Job cancelled"
            : "Job failed";
      notifyWaitersHandshake();
      job.finishedAt = performance.now();
      scheduleResultCleanup(job, job.autoContinued && ["completed", "failed"].includes(nextStatus) &&
        ![...job.waiters].some(w => w.waitingForResult));
      notifyWaitersDone();
      resolveDone(job);
    }

    async function finalizeTitle() {
      const name = args.title ?? inheritedTitle;
      if (!name || !job.threadId || job.ephemeral || childClosed || serverPhase === "shutting_down") return;
      try {
        await rpc.request("thread/name/set", { threadId: job.threadId, name }, 5000);
        job.title = name;
      } catch (err) {
        serverNotices.push("Could not confirm the thread title: " + err.message);
      }
    }

    async function finalizeCompletedTurn() {
      if (finalizationStarted || settled) return;
      finalizationStarted = true;
      inputs.close();
      clearDeadline();
      job.phase = "finalizing";
      trace.finalizing();
      setActivity("Finalizing completed turn", "finalizing");

      const canKeep = () => serverPhase !== "shutting_down" && !abortIntent && !cancelledDuringCompletion &&
        !shutdownPromise && !childClosed && !exitInfo && child.stdin.writable && !child.stdout.destroyed &&
        !reapingJobs.has(jobId) && !job.archiveResumeAttempted;
      if (canKeep() && job.confirmed && !job.ephemeral && !job.draftId && !binding && ["start", "continue"].includes(mode)) {
        try {
          if (getPreferences().advanced.keep_session_after_turn !== "off") {
            sessionWatch = sessions.watch({ job, output: child.stdout, request: rpc.request, close: shutdownChildGracefully, canKeep,
              warn(message) {
                serverNotices.push(message);
                job.sessionWarning = message;
                if (settled) { job.lastActivity = message; feed.publish(true); }
              } });
          }
        } catch { /* If settings cannot be read, finish normally. */ }
      }
      await Promise.all([refreshQuota(), finalizeTitle(), runPostTurnArchiveCleanup(), configRead]);
      job.holdId = await sessionWatch?.keep();
      if (job.holdId) {
        commitTerminalState("completed", { outcome: { reply: finalReply() } });
        return;
      }
      const closeRes = await shutdownChildGracefully();
      const notices = serverNotices;
      const replySnapshot = finalReply();
      if (!closeRes.exitedCleanly) {
        if (closeRes.stillAlive) {
          notices.push("Turn completed. Child cleanup timed out. Thread locks remain held until the child exits.");
        } else if (closeRes.forceKilled) {
          notices.push("Turn completed. The child did not exit in time and required forced cleanup.");
        }
      }
      commitTerminalState("completed", {
        outcome: { reply: replySnapshot },
        stillAlive: closeRes.stillAlive,
      });
    }

    async function failOrAbort(err, requestedStatus = "failed", { includeStderr = true } = {}) {
      if (finalizationStarted || settled) return;
      finalizationStarted = true;
      inputs.close();
      clearDeadline();
      job.phase = "finalizing";
      setActivity("Finalizing and preserving results received so far", "finalizing");

      const effectiveStatus = abortIntent
        ? abortIntent.kind === "timeout"
          ? "failed"
          : "cancelled"
        : requestedStatus;

      await Promise.all([refreshQuota(), finalizeTitle(), configRead]);
      const closeRes = await shutdownChildGracefully();
      if (completedSeen) {
        commitTerminalState("completed", { outcome: { reply: finalReply() }, stillAlive: closeRes.stillAlive });
        return;
      }
      if (settled) return;

      const stderrTail = includeStderr ? stderrBuf.toString("utf8").trim() : "";
      let message = err instanceof Error ? err.message : err == null ? "" : normalizeErrorText(err);
      if (abortIntent) {
        const reason = abortIntent.kind === "timeout" ? abortIntent.reason : `Job cancelled (${abortIntent.reason})`;
        message = message ? `${reason}\n${message}` : reason;
      }
      if (!job.heldByOtherWindow && (isWriterLockError(message) || isWriterLockError(stderrTail))) {
        message = `Writer lock conflict on thread ${job.threadId || ""}. Close the application using the conversation and retry, or ask before creating a branch.\nOriginal error: ${message}`;
      }
      if (closeRes.stillAlive) {
        message += "\n\n[Cleanup warning] codex app-server did not exit in time. Thread locks remain held until it exits.";
      }
      const extra = stderrTail ? `\n\n[codex app-server stderr]\n${stderrTail}` : "";
      commitTerminalState(effectiveStatus, {
        errorMessage: `${message}${extra}`,
        stillAlive: closeRes.stillAlive,
      });
    }

    job.steer = async prompt => {
      const check = () => {
        if (abortIntent) return "cancelling";
        if (settled || finalizationStarted || completedSeen) return "already_finished";
        if (mode === "review") return "not_steerable";
        if (job.phase === "waiting_input") return "input_pending";
        if (!job.turnId || job.phase !== "running") return "not_ready";
      };
      if (check()) return { status: check() };
      const expectedTurnId = job.turnId;
      try {
        const ack = await rpc.request("turn/steer", { threadId: job.threadId, expectedTurnId,
          input: [{ type: "text", text: prompt, text_elements: [] }] }, 10000);
        if (ack?.turnId !== expectedTurnId) {
          trace.protect(prompt);
          return { status: "uncertain", message: "Unconfirmed steering target." };
        }
        trace.steered(prompt);
        return { status: "steered", turn_id: expectedTurnId };
      } catch (err) {
        if (err.code === "ETIMEDOUT") return { status: "uncertain", reason: "timed_out", message: err.message };
        return { status: check() ?? "not_steerable", message: err.message };
      }
    };

    job.cancel = async (reason, kind = "cancel", timeoutKind = null) => {
      if (settled) return donePromise;
      if (finalizationStarted) {
        if (kind === "cancel" && completedSeen) {
          cancelledDuringCompletion = true;
          noteCompletedCancel();
        }
        return donePromise;
      }
      if (!abortIntent) {
        abortIntent = { kind, reason, timeoutKind };
        inputs.close();
        clearDeadline();
        job.phase = "stopping";
        setActivity(`Stopping job (${reason})`, "stopping");
        if (turnPending && !job.turnId && kind !== "shutdown") {
          await waitBounded(handshake, INTERRUPT_WAIT_MS);
          if (finalizationStarted || settled) return donePromise;
        }
        if (job.threadId && job.turnId && !child.stdin.destroyed && child.stdin.writable) {
          try {
            child.stdin.write(
              `${JSON.stringify({
                id: 99,
                method: "turn/interrupt",
                params: { threadId: job.threadId, turnId: job.turnId },
              })}\n`
            );
          } catch {
            // Continue cleanup if the child has already closed stdin.
          }
          await waitForChildClose(INTERRUPT_WAIT_MS);
        }
        await failOrAbort(null);
      }
      return donePromise;
    };

    job.shutdown = async reason => {
      clearDeadline();
      rpc.close(reason);
      if (settled) {
        await forceReapChild();
        await waitForChildClose(FORCE_KILL_CLOSE_WAIT_MS);
        return;
      }

      // Allow one interrupt window before taking over child cleanup.
      // Reserve the remaining shutdown time for forced termination.
      const stopping = job.cancel(reason, "shutdown");
      if (!await waitBounded(stopping, INTERRUPT_WAIT_MS)) await shutdownChildGracefully();
    };

    function disconnected() {
      if (!shutdownPromise) sessionWatch?.stop();
    }
    child.stdin.once("close", disconnected);
    child.stdin.on("error", (err) => {
      disconnected();
      if (!shutdownPromise && !settled) {
        void failOrAbort(new Error(`codex app-server stdin error: ${err.message}`), "failed");
      }
    });

    child.stderr.on("data", (chunk) => {
      stderrBuf = appendBoundedUtf8(stderrBuf, chunk, MAX_STDERR_BYTES);
    });

    child.on("error", (err) => {
      disconnected();
      void failOrAbort(new Error(`Failed to start codex app-server: ${err.message}`), "failed");
    });

    child.on("exit", (code, signal) => {
      exitInfo = { code, signal };
      disconnected();
    });

    child.on("close", (code, signal) => {
      childClosed = true;
      sessionWatch?.closed();
      rl.close();
      if (reapingJobs.delete(jobId)) {
        releaseThreadLocks();
        feed.publish(true);
      }
      for (const resolve of closeResolvers) resolve();
      closeResolvers.clear();

      if (!settled && !finalizationStarted && !abortIntent) {
        const info = exitInfo || { code, signal };
        const detail = lastErrorNotice ? `. Last error: ${lastErrorNotice}` : "";
        void failOrAbort(
          new Error(
            `codex app-server closed before the turn finished (code=${info.code}, signal=${info.signal})${detail}`
          ),
          "failed"
        );
      }
    });

    function noteCompletedCancel() {
      const message = COMPLETED_CANCEL_NOTICE;
      if (!serverNotices.includes(message)) serverNotices.push(message);
    }

    function collectItem(item, fallback = false) {
      if (item?.type === "exitedReviewMode" && typeof item.review === "string" && (!fallback || !reviewText)) {
        reviewText = item.review.slice(0, MAX_RESULT_CHARS);
      }
      if (!item?.id) return;
      item = displayAsyncQuestion(item);
      if (item.type === "agentMessage" && typeof item.text === "string" && item.text) {
        const buckets = { final_answer: finalText, partial_answer: partialText, commentary: commentaryText };
        const bucket = Object.hasOwn(buckets, item.phase) ? buckets[item.phase] : otherText;
        if (!fallback || !bucket.has(item.id)) bucket.add(item);
      }
      if (item.type === "fileChange" && !fileItemIds.has(item.id)) {
        fileItemIds.add(item.id);
        const paths = item.status === "completed" ? job.files : job.unconfirmedFiles;
        for (const change of item.changes ?? []) {
          if (change.path) paths.add(change.path);
          if (change.kind?.move_path) paths.add(change.kind.move_path);
        }
      }
      if (item.type === "commandExecution" && (!fallback || !job.commands.has(item.id))) {
        job.commands.set(item.id, item.status ?? "unknown");
      }
    }

    function recordUsage(usage) {
      const fields = ["inputTokens","cachedInputTokens","outputTokens","reasoningOutputTokens","totalTokens"];
      if (!fields.every(k => Number.isFinite(usage?.last?.[k]) && Number.isFinite(usage?.total?.[k]))) return;
      if (!baseline) {
        job.usageExact = mode === "start" || !!priorUsage;
        baseline = Object.fromEntries(fields.map(k => [k, mode === "start" ? 0 : priorUsage?.[k] ?? usage.total[k] - usage.last[k]]));
      }
      if (fields.some(k => usage.total[k] < baseline[k])) {
        job.usageExact = false;
        baseline = Object.fromEntries(fields.map(k => [k, usage.total[k] - usage.last[k]]));
      }
      job.turnUsage = Object.fromEntries(fields.map(k => [k, usage.total[k] - baseline[k]]));
      job.usage = usage;
      if (job.turnUsage.totalTokens <= peakTurnTokens) return false;
      peakTurnTokens = job.turnUsage.totalTokens;
      return true;
    }

    function applySettings(settings) {
      if (settings.model) job.model = settings.model;
      const tier = confirmedTier(settings);
      if (tier !== undefined) job.serviceTier = tier;
      if (Object.hasOwn(settings, "effort")) job.confirmedEffort = settings.effort;
    }

    async function prepareTurn(result) {
      try {
        job.ephemeral ||= result.thread?.ephemeral === true;
        if (job.ephemeral) trace.forget();
        job.model = result.model ?? result.thread?.model;
        job.serviceTier = confirmedTier(result);
        job.confirmedEffort = result.reasoningEffort;
        if (result.approvalPolicy !== args.approval_policy ||
            (result.approvalsReviewer != null && result.approvalsReviewer !== "user" && result.approvalPolicy !== "never")) {
          throw new Error(`Unconfirmed or excessive approval policy: approvalPolicy=${result.approvalPolicy ?? "unknown"}.`);
        }
        if (result.thread?.status?.type === "active") throw new Error("This thread has an active turn. Wait for it to finish before resuming.");
        if (!matchesExpectedProject(result.thread)) return rejectProject();
        threadPolicy = checkedSandboxPolicy(result.sandbox, args.sandbox);
        workdir ??= result.cwd ?? result.thread?.cwd;
        if (!job.draft && args.project_resolution) verifyProjectDirectory(args, result);
        if (job.draft) {
          verifyDraftSandbox(job.draft, result, threadPolicy);
          if (!job.ephemeral && !mutateBridgeState(s => {
            s.draftThreads[job.threadId] = { id: job.draft.id, sourceCwd: job.draft.sourceCwd };
          })) throw new Error("Could not persist the thread's draft binding.");
        } else if (binding && args.draft_workspace === false && !mutateBridgeState(s => {
          delete s.draftThreads[job.threadId];
        })) throw new Error("Could not clear draft binding.");
        if (args.expected_project_id !== undefined) job.projectId = result.thread.projectId;
        job.confirmed = true;
        if (!job.ephemeral && (!initialThreadId || job.forkedFrom)) recordOwnedThread(job.threadId);
        feed.publish();
        confirmedApproval = result.approvalPolicy;
        if (appliedSettings?.threadId === job.threadId) applySettings(appliedSettings.threadSettings);
        if (args.effort && job.confirmedEffort !== args.effort) job.confirmedEffort = null;
        job.title = result.thread?.name ?? null;
        if (job.forkedFrom) {
          try {
            const old = await rpc.request("thread/read", {threadId: job.forkedFrom, includeTurns: false});
            if (old.thread?.name && old.thread.name !== job.title) inheritedTitle = old.thread.name;
          } catch (err) { serverNotices.push("Could not read the original thread title: " + err.message); }
        }
        if (!abortIntent && !finalizationStarted) sendTurnStart();
      } catch (err) { await failOrAbort(err); }
    }

    function processNotification(msg, receivedAt) {
      const { tid, turnId: evTurnId } = extractEventIds(msg.params);
      sessionWatch?.observe(msg.method, msg.params, tid, evTurnId);
      if (settled) return;
      if ((job.threadId && tid && tid !== job.threadId) ||
          (job.turnId && evTurnId && evTurnId !== job.turnId)) {
        recordDiagnostic(`Notification for a different thread or turn (${msg.method})`, receivedAt);
        return;
      }
      const currentTurn = job.turnId && evTurnId === job.turnId && tid === job.threadId;

      if (msg.method === "serverRequest/resolved") {
        if (tid === job.threadId) inputs.resolved(msg.params.requestId);
        return;
      }
      if (msg.method === "account/rateLimits/updated") {
        const snapshot = msg.params?.rateLimits;
        if (snapshot) {
          job.quota = mergeRateLimits(job.quota, msg.params);
        }
        recordDiagnostic("Account rate limits updated", receivedAt);
        return;
      }
      if (msg.method === "thread/settings/updated") {
        recordDiagnostic("Thread settings updated", receivedAt);
        if (!tid || !msg.params.threadSettings) return;
        appliedSettings = msg.params;
        if (tid === job.threadId && threadPolicy) applySettings(msg.params.threadSettings);
        return;
      }
      if (msg.method === "thread/tokenUsage/updated") {
        const usage = msg.params.tokenUsage;
        if (currentTurn && recordUsage(usage)) {
          trace.updateUsage(job.turnUsage, job.usageExact);
          recordProgress("Turn token usage increased", null, receivedAt);
        } else {
          if (!turnPending && !job.turnId && tid === job.threadId && evTurnId && usage?.total) priorUsage = usage.total;
          recordDiagnostic("Token snapshot without new turn usage", receivedAt);
        }
        return;
      }
      if (msg.method === "model/rerouted") {
        if (currentTurn) job.model = msg.params.toModel ?? job.model;
        recordDiagnostic("Server rerouted the model", receivedAt);
        return;
      }
      if (msg.method === "error") {
        const errObj = msg.params?.error ?? msg.params;
        const text = normalizeErrorText(errObj);
        lastErrorNotice = text;
        const summary = text.slice(0, 80);
        if (msg.params?.willRetry === true || /\breconnect(?:ing)?\b/i.test(text)) {
          job.retryCount += 1;
          recordDiagnostic(`Server reconnect or retry: ${summary}`, receivedAt);
          if (!abortIntent && !finalizationStarted) publishProgress(job);
        } else {
          recordDiagnostic(`Server error: ${summary}`, receivedAt);
          if (msg.params?.willRetry === false && !serverNotices.includes(`Server error: ${text}`)) {
            serverNotices.push(`Server error: ${text}`);
          }
        }
        return;
      }

      if (!currentTurn) {
        recordDiagnostic(msg.method, receivedAt);
        return;
      }

      if (msg.method === "turn/plan/updated") {
        if (trace.record(msg.method, msg.params)) recordProgress("Updated plan", "plan", receivedAt);
        return;
      }

      if (msg.method === "turn/started") {
        if (!turnStarted) {
          turnStarted = true;
          recordProgress("Turn started", null, receivedAt);
        }
        return;
      }

      if (msg.method === "item/started" || msg.method === "item/completed") {
        const item = msg.params?.item;
        const completed = msg.method === "item/completed";
        if (completed) collectItem(item);
        trace.record(msg.method, msg.params);
        if (typeof item?.id !== "string" || !item.id || !item.type) return;
        const key = JSON.stringify([item.id, msg.method, item.status]);
        if (!itemProgressStates.has(key)) {
          itemProgressStates.add(key);
          recordProgress(describeItemActivity(completed ? "completed" : "started", item), item.type, receivedAt);
        }
        return;
      }

      if (msg.method === "turn/completed") {
        if (settled) return;
        const turn = msg.params?.turn;
        const status = turn?.status;

        trace.record(msg.method, msg.params);
        for (const item of turn?.items ?? []) collectItem(item, true);
        if (status === "completed") {
          completedSeen = true;
          if (abortIntent?.kind === "cancel") noteCompletedCancel();
          void finalizeCompletedTurn();
          return;
        }
        if (finalizationStarted) return;
        if (abortIntent) {
          void failOrAbort(new Error(`Codex turn ended with status ${String(status)}.`));
          return;
        }


        if (status === "interrupted") {
          void failOrAbort(
            new Error(`Codex turn interrupted (status=interrupted, thread_id=${job.threadId}, turn_id=${job.turnId})`),
            "failed"
          );
          return;
        }

        if (status === "failed" || turn?.error) {
          const errText =
            (turn?.error ? normalizeErrorText(turn.error) : null) ||
            lastErrorNotice ||
            normalizeErrorText(turn);
          void failOrAbort(
            new Error(`Codex turn failed (thread_id=${job.threadId}, turn_id=${job.turnId}): ${errText}`),
            "failed"
          );
          return;
        }

        void failOrAbort(
          new Error(`Unknown or missing turn status from Codex (status=${String(status)}, thread_id=${job.threadId})`),
          "failed"
        );
        return;
      }

      const type = PROGRESS_DELTA_TYPES.get(msg.method);
      if (liveDeltas.has(msg.method)) trace.record(msg.method, msg.params);
      if (type && typeof msg.params?.delta === "string" && msg.params.delta.trim()) {
        recordProgress(describeItemActivity("started", { type }), type, receivedAt);
      } else {
        recordDiagnostic(msg.method, receivedAt);
      }
    }

    function sendTurnStart() {
      if (args.reviewTarget) {
        turnPending = sendStartupRequest({ id: 3, method: "review/start",
          params: { threadId: job.threadId, delivery: "inline", target: args.reviewTarget } });
        return;
      }
      turnPending = sendStartupRequest({
        id: 3,
        method: "turn/start",
        params: stripUndefined({
          threadId: job.threadId,
          effort: args.effort, summary: args.reasoning_summary,
          sandboxPolicy: threadPolicy,
          approvalPolicy: confirmedApproval,
          input: [{ type: "text", text: args.prompt, text_elements: [] }, ...(args.images ?? []).map(path => ({ type: "localImage", path }))],
        }),
      });
    }

    const rl = readline.createInterface({
      input: child.stdout,
      crlfDelay: Infinity,
    });
    rl.on("error", err => {
      disconnected();
      if (!shutdownPromise && !settled) void failOrAbort(new Error("Cannot read Codex output: " + err.message));
    });

    rl.on("line", (rawLine) => {
      try {
        const receivedAt = performance.now();
        const line = rawLine.trim();
        if (!line) return;

        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
          return;
        }

        if (sessionWatch && msg.id !== undefined && typeof msg.method === "string") {
          sendToAppServer({ id: msg.id, ...handleServerReverseRequest(msg.method) });
          sessionWatch.stop("Codex requested input after completion. Check the conversation before retrying.");
          return;
        }
        if (settled) {
          if (typeof msg.method === "string") processNotification(msg, receivedAt);
          else rpc.settle(msg);
          return;
        }

        const isResponse =
          msg.id !== undefined &&
          typeof msg.method !== "string" &&
          (Object.prototype.hasOwnProperty.call(msg, "result") ||
            Object.prototype.hasOwnProperty.call(msg, "error"));

        // Both peers allocate IDs. Identify server requests by method before matching responses.
        if (msg.id !== undefined && typeof msg.method === "string") {
          if (msg.method === "item/tool/requestUserInput") {
            if (abortIntent || finalizationStarted) return;
            const p = inputs.prepare(msg);
            if (p && turnPending && !job.turnId) {
              if (bufferedEvents.length < 256) bufferedEvents.push({ input: p });
              else sendToAppServer({ id: msg.id, result: { answers: {} } });
            } else if (p && !job.turnId) sendToAppServer({ id: msg.id, result: { answers: {} } });
            else inputs.enqueue(p);
            return;
          }
          serverNotices.push(`Headless bridge declined or could not handle server request: ${msg.method}`);
          const reply = handleServerReverseRequest(msg.method);
          sendToAppServer({ id: msg.id, ...reply });
          return;
        }

        // Only responses without a method can resolve an outbound request.
        if (isResponse && rpc.settle(msg)) return;
        if (isResponse && (abortIntent || finalizationStarted) && msg.id !== 3) return;

        if (isResponse && msg.id === 1) {
          if (msg.error) {
            void failOrAbort(new Error(`initialize failed: ${normalizeErrorText(msg.error)}`), "failed");
            return;
          }
          if (expireIfDue(receivedAt)) return;
          sendToAppServer({ method: "initialized", params: {} });

          if (args.service_tier === undefined) {
            configRead = rpc.request("config/read", stripUndefined({ cwd: args.cwd, includeLayers: false }))
              .then(result => { const tier = result?.config?.service_tier; job.configTier = tier === "fast" ? "priority" : tier; })
              .catch(() => {});
          }
          if (!initialThreadId) {
            void startThread().catch(err => failOrAbort(err));
          } else if (mode === "continue" && args.fork_policy === "force") {
            void handleConflict(true);
          } else void resumeAfterInitialize().catch(err => failOrAbort(err, "busy"));
          return;
        }

        if (isResponse && msg.id === 2) {
          if (msg.error) {
            if (initialThreadId && isWriterLockError(msg.error)) {
              void handleConflict();
              return;
            }
            const action = !initialThreadId ? "thread/start" : "thread/resume";
            void failOrAbort(new Error(action + " failed: " + normalizeErrorText(msg.error)), "failed");
            return;
          }
          const result = msg.result;
          if (!result || typeof result !== "object") {
            void failOrAbort(new Error("codex app-server returned an invalid thread response."), "failed");
            return;
          }
          const resolvedTid = result.thread?.id || result.threadId;
          if (!resolvedTid) {
            void failOrAbort(new Error("codex app-server did not return a valid threadId."), "failed");
            return;
          }
          if (initialThreadId && resolvedTid !== initialThreadId) {
            void failOrAbort(new Error("thread/resume returned a different thread ID."));
            return;
          }
          if (!bindThreadId(resolvedTid)) return;
          prepareTurn(result);
          return;
        }

        if (isResponse && msg.id === 4) {
          if (msg.error) {
            void failOrAbort(new Error(`thread/fork failed: ${normalizeErrorText(msg.error)}`), "failed");
            return;
          }
          const result = msg.result;
          if (!result || typeof result !== "object") {
            void failOrAbort(new Error("codex app-server returned an invalid thread/fork response."), "failed");
            return;
          }
          const newTid = result.thread?.id || result.threadId;
          if (!newTid || newTid === initialThreadId) {
            void failOrAbort(new Error("thread/fork did not return a valid new threadId."), "failed");
            return;
          }
          if (!bindThreadId(newTid)) return;
          job.forkedFrom = initialThreadId;
          prepareTurn(result);
          return;
        }

        if (isResponse && msg.id === 3) {
          if (!turnPending || job.turnId) return;
          if (msg.error) {
            void failOrAbort(new Error(`${args.reviewTarget ? "review/start" : "turn/start"} failed: ${normalizeErrorText(msg.error)}`), "failed");
            return;
          }
          if (args.reviewTarget && msg.result?.reviewThreadId !== job.threadId) {
            void failOrAbort(new Error("Review started in an unexpected thread."));
            return;
          }
          const turnId = msg.result?.turn?.id ?? msg.result?.turnId;
          if (typeof turnId !== "string" || !turnId.trim()) {
            void failOrAbort(new Error("turn/start did not return a valid turn.id."), "failed");
            return;
          }
          expireIfDue(receivedAt);
          job.turnId = turnId;
          // Only the local owner can offer fileView. Never persist this path in the Live trace.
          if (!job.ephemeral) Object.defineProperty(job, "cwd", { value: workdir });
          trace.start({ workdir, draftId: job.draftId, name: traceTitle(), threadId: job.threadId });
          if (!abortIntent && !finalizationStarted) {
            job.phase = "running";
            job.lastProgressAt = receivedAt;
            job.lastProgress = "Turn start confirmed";
            setActivity("Turn started, waiting for the model", "running");
            scheduleDeadline();
          }
          notifyWaitersHandshake();
          for (const event of bufferedEvents.splice(0, bufferedEvents.length)) {
            if (event.input && sessionWatch) {
              sendToAppServer({ id: event.input.rpcId, result: { answers: {} } });
              sessionWatch.stop("Codex requested input after completion. Check the conversation before retrying.");
            } else if (event.input) inputs.enqueue(event.input);
            else processNotification(event.msg, event.receivedAt);
          }
          return;
        }

        if (typeof msg.method === "string") {
          job.eventCount += 1;
          if (turnPending && !job.turnId) {
            if (msg.method === "serverRequest/resolved" && msg.params?.threadId === job.threadId) {
              const i = bufferedEvents.findIndex(e => e.input && e.input.rpcId === msg.params.requestId);
              if (i >= 0) bufferedEvents.splice(i, 1);
              return;
            }
            const critical = ["thread/closed","thread/queue/changed","thread/status/changed","turn/started","turn/completed","thread/tokenUsage/updated","item/completed","model/rerouted"].includes(msg.method);
            const transient = msg.method === "item/started" || msg.method === "turn/plan/updated" || PROGRESS_DELTA_TYPES.has(msg.method);
            if (critical || transient) {
              const { tid } = extractEventIds(msg.params);
              if (tid !== job.threadId) recordDiagnostic(`Notification for a different thread (${msg.method})`, receivedAt);
              else if (critical || bufferedEvents.length < 200) bufferedEvents.push({ msg, receivedAt });
              else job.discarded += 1;
              return;
            }
          }
          processNotification(msg, receivedAt);
        }
      } catch (err) {
        void failOrAbort(
          new Error(`Failed to process a codex app-server message: ${err instanceof Error ? err.message : String(err)}`),
          "failed"
        );
      }
    });

    sendStartupRequest({
      id: 1,
      method: "initialize",
      params: initializeParams,
    });
    scheduleDeadline();
  }
}

// Job snapshots, terminal results, and wait windows.

function jobSnapshot(job) {
  const thread = job.confirmed || job.status === "locked" ? job.threadId : null;
  return {
    title: job.requestedTitle || job.title, mode: job.mode, owner_pid: process.pid, local: true,
    status: job.status === "running" && !job.turnId ? "starting" : job.status,
    job_id: job.jobId, thread_id: thread, turn_id: job.turnId, draft_id: job.draftId,
    deep_link: job.confirmed && !job.ephemeral ? "codex://threads/" + encodeURIComponent(thread) : null,
    forked_from: job.forkedFrom, archive_status: job.archiveStatus, ephemeral: job.ephemeral,
    phase: job.phase, activity: job.lastActivity, elapsed_seconds: secondsSince(job.startedAt, job.finishedAt ?? performance.now()),
    progress: job.progress?.(job.phase),
    timeout_kind: job.timeoutKind, notices: job.notices,
    question_policy: job.questionPolicy, needs_input: job.phase === "waiting_input",
    project_id: job.projectId, project_resolution: job.projectResolution, requested_relative_dir: job.requestedRelativeDir,
    ...(job.status === "locked" ? { turn_started: false, last_turn_id: job.lastTurnId,
      ...(job.heldByOtherWindow ? { held_by_other_window: true, options: ["retry_same_thread"] }
        : { options: ["retry_same_thread", "fork_and_continue"] }) } : {}),
  };
}

function localSummaries() {
  return Array.from(new Set([...jobs.values(), ...reapingJobs.values()]), job => {
    const row = jobSnapshot(job);
    return { ...row, phase: reapingJobs.has(job.jobId) ? "reaping" : job.phase,
      started_at: job.wallStart, expires_at: job.expiresAt ?? job.wallStart + (job.timeoutSeconds + 120) * 1000 };
  });
}

function formatJobListResponse() {
  const list = feed.list();
  const data = { jobs: list, held_session: sessions.snapshot() };
  if (!list.length) return toolResult(data, "No active or retained bridge jobs.");
  const lines = ["total_jobs: " + list.length, ""];
  for (const job of list) {
    const parts = ["job_id=" + job.job_id, "status=" + job.status, "phase=" + job.phase,
      "elapsed=" + job.elapsed_seconds + "s", "owner_pid=" + job.owner_pid];
    if (job.thread_id) parts.push("thread_id=" + job.thread_id);
    const key = job.local && jobs.get(job.job_id)?.clientRequestKey;
    if (key) parts.push("client_request_key=" + key);
    parts.push("activity=" + job.activity);
    lines.push("- " + parts.join(" | "));
  }
  return toolResult(data, lines.join("\n"));
}

async function formatJobResponse(job, options = {}) {
  const online = job.status === "running" && job.confirmed && !job.ephemeral &&
    (options.dispatch || job.phase !== "waiting_input") && await isLiveSidecarRunning();
  // The job can finish while the loopback check is pending. Take one snapshot afterwards.
  const data = jobSnapshot(job);
  if (options.dispatch) {
    data.inline_card_recommended = job.status === "running" && !job.ephemeral &&
      job.conversationId === options.conversationId && !job.monitorMounted &&
      !Array.from(job.waiters).some(waiter => waiter.waitingForResult) && monitorEnabled();
  }
  if (job.status === "completed") Object.assign(data, sessions.receipt(job.holdId));
  if (data.needs_input && (!job.conversationId || job.conversationId === options.conversationId)) {
    data.pending_input = job.inputs.snapshot();
    data.next_action = "answer";
  }
  if (["locked","busy"].includes(job.status)) {
    const response = toolResult({ ...data, message: job.errorMessage });
    response.structuredContent.live_link = null;
    return response;
  }
  data.live_link = online && job.status === "running" && !job.ephemeral ? liveSidecarLink : null;
  const response = formatJobText(job, data, options);
  response.structuredContent = { ...data, reply: job.outcome?.reply, error: job.errorMessage,
    model: job.model, usage: job.usage, turn_usage: job.turnUsage, quota: job.quota };
  const fields = ["deep_link", "draft_id", "archive_status"].filter(k => data[k]).map(k => k + ": " + data[k]);
  if (fields.length) response.content[0].text = fields.join("\n") + "\n" + response.content[0].text;
  return response;
}

function formatJobText(job, data, { forCancel = false, dispatch = false } = {}) {
  const now = performance.now();
  const elapsedSec = secondsSince(job.startedAt, job.finishedAt ?? now);

  if (job.status === "running") {
    const lines = [`job_id: ${job.jobId}`];
    if (job.confirmed) lines.push(`thread_id: ${job.threadId}`);
    if (job.turnId) lines.push(`turn_id: ${job.turnId}`);
    if (data.live_link) lines.push(`live_link: ${data.live_link}`);
    if (job.forkedFrom) lines.push(`forked_from: ${job.forkedFrom}`);
    lines.push(`status: ${data.status}`, `phase: ${job.phase}`);
    if (data.inline_card_recommended === true) lines.push("inline_card_recommended: true");
    const card = data.inline_card_recommended === true ? `Call codex_app_monitor_card(job_id="${job.jobId}") once. ` : "";
    if (data.needs_input) {
      lines.push("needs_input: true", "question_policy: " + job.questionPolicy);
      if (data.pending_input) {
        const answer = "Follow question_policy. Call codex_app_control(action=\"answer\", job_id, request_id, answers=[{question_id, values, source}]) or skip=true, then call codex_app_wait once without wait_seconds.";
        if (card) data.next_action = card + answer;
        lines.push("pending_input: " + JSON.stringify(data.pending_input), "next_action: " + (card ? data.next_action : answer));
      } else lines.push("Answer in the originating conversation.");
    } else if (dispatch && !Array.from(job.waiters).some(waiter => waiter.waitingForResult)) {
      let nextAction = (card ? card + "Then call " : "Call ") + `codex_app_wait(job_id="${job.jobId}") once without wait_seconds.`;
      if (data.live_link) {
        nextAction += ` When it enters the background, end your turn (with no tool calls) and include [Codex Live](${data.live_link}) once in that final user-facing reply (not only before the tool call). Hold deep_link until completion or timeout unless requested.`;
      } else if (!card && !job.confirmed && !job.ephemeral) {
        nextAction = `Check codex_app_inspect(action="jobs", job_id="${job.jobId}") once. If still active, follow the dispatch rules and call codex_app_wait(job_id="${job.jobId}") once without wait_seconds.`;
      }
      data.next_action = nextAction;
      lines.push(`next_action: ${data.next_action}`);
    }
    if (job.clientRequestKey) lines.push(`client_request_key: ${job.clientRequestKey}`);
    lines.push(
      `elapsed_seconds: ${elapsedSec}`,
      `timeout_seconds: ${job.timeoutSeconds}`,
      `idle_timeout_seconds: ${job.idleTimeoutSeconds}`,
      `last_activity: ${job.lastActivity} (${job.eventCount} notifications)`,
    );
    if (job.phase === "startup") {
      lines.push(`startup_method: ${job.startupMethod}`, `startup_timeout_seconds: ${STARTUP_TIMEOUT_MS / 1000}`);
    }
    if (job.lastProgressAt === null) {
      lines.push("last_progress: no turn progress yet");
    } else {
      lines.push(`last_progress: ${job.lastProgress} (${secondsSince(job.lastProgressAt, now)}s ago)`);
    }
    if (job.lastDiagnosticAt !== null) {
      lines.push(`last_diagnostic: ${job.lastDiagnostic} (${secondsSince(job.lastDiagnosticAt, now)}s ago)`);
    }
    if (job.retryCount) lines.push(`retry_count: ${job.retryCount}`);
    if (job.ephemeral) lines.push("ephemeral: true");
    lines.push(...receiptLines(job));
    return {
      content: [{ type: "text", text: lines.join("\n") }],
    };
  }

  if (job.status === "completed" && job.outcome) {
    const o = job.outcome;
    const headerLines = [`job_id: ${job.jobId}`, `thread_id: ${job.threadId}`, `turn_id: ${job.turnId}`];
    if (job.forkedFrom) headerLines.push(`forked_from: ${job.forkedFrom}`);
    headerLines.push(`status: completed`, `elapsed_seconds: ${elapsedSec}`);
    if (job.clientRequestKey) headerLines.push(`client_request_key: ${job.clientRequestKey}`);
    if (data.session_held) {
      headerLines.push("session_held: true", "hold_id: " + data.hold_id, "hold_expires_at: " + new Date(data.hold_expires_at).toISOString(),
        "Codex Desktop is read-only until then. Release the session in the console or ask me to release it.");
    }
    if (job.ephemeral) headerLines.push("ephemeral: true");
    headerLines.push(...receiptLines(job));
    const body = o.reply || "(Codex returned no final text for this turn.)";
    return {
      content: [{ type: "text", text: `${headerLines.join("\n")}\n\n${body}` }],
    };
  }

  const lines = [`job_id: ${job.jobId}`];
  if (data.thread_id) lines.push(`thread_id: ${data.thread_id}`);
  if (job.turnId) lines.push("turn_id: " + job.turnId);
  if (job.forkedFrom) lines.push("forked_from: " + job.forkedFrom);
  if (job.clientRequestKey) lines.push(`client_request_key: ${job.clientRequestKey}`);
  lines.push(`status: ${job.status}`, `elapsed_seconds: ${elapsedSec}`);
  if (job.timeoutKind) lines.push(`timeout_kind: ${job.timeoutKind}`);
  lines.push(...receiptLines(job));
  if (job.errorMessage) {
    lines.push("", job.errorMessage);
  }
  const isError = forCancel ? job.status === "failed" : true;
  return {
    isError,
    content: [{ type: "text", text: lines.join("\n") }],
  };
}

function waitForJobWindow(
  mcpRequestId,
  job,
  waitSeconds,
  progressToken,
  isInitialLaunch,
  { cancelJobOnAbort = false } = {}
) {
  if (job.status !== "running" || job.phase === "waiting_input") {
    return Promise.resolve({ cancelledByClient: false, job });
  }
  const handshakeOnly = isInitialLaunch && (waitSeconds == null || waitSeconds === 0);
  if ((waitSeconds === 0 && !isInitialLaunch) || (handshakeOnly && job.isHandshakeReady())) {
    return Promise.resolve({ cancelledByClient: false, job });
  }

  return new Promise((resolve) => {
    let finished = false;
    const waitMs = handshakeOnly ? (waitSeconds === 0 ? ZERO_WAIT_HANDSHAKE_MS : LAUNCH_WINDOW_MS)
      : waitSeconds == null ? null : waitSeconds * 1000;
    const owns = cancelJobOnAbort && !job.owner;
    if (owns) job.owner = { id: mcpRequestId };

    function cleanup(cancelledByClient, abortReason = null, fromClientCancel = false) {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      job.waiters.delete(waiter);
      if (owns) job.owner = null;
      if (activeWaiters.get(mcpRequestId) === waiter) {
        activeWaiters.delete(mcpRequestId);
      }
      if (
        fromClientCancel &&
        owns &&
        job.status === "running"
      ) {
        void job.cancel(abortReason || "Client cancelled the background job", "cancel");
      }
      resolve({ cancelledByClient, job });
    }

    const waiter = {
      jobId: job.jobId,
      waitingForResult: !isInitialLaunch,
      progressToken,
      lastProgressPushAt: -Infinity,
      abortWait: (reason, fromClientCancel = false) =>
        cleanup(true, reason, fromClientCancel),
      onDone: () => cleanup(false),
      onInput: () => cleanup(false),
      onHandshake: handshakeOnly ? () => cleanup(false) : null,
    };

    const timer =
      waitMs !== null
        ? setTimeout(() => {
            cleanup(false);
          }, waitMs)
        : null;
    if (timer) timer.unref();

    job.waiters.add(waiter);
    activeWaiters.set(mcpRequestId, waiter);
    publishProgress(job, [waiter]);
  });
}

async function gracefulShutdown(reason) {
  if (serverPhase === "shutting_down") return;
  serverPhase = "shutting_down";
  feed.close();
  mcpInput?.close();

  const hardExitTimer = setTimeout(() => {
    process.exit(0);
  }, SHUTDOWN_DEADLINE_MS);
  hardExitTimer.unref();

  for (const waiter of Array.from(activeWaiters.values())) {
    waiter.abortWait(reason);
  }
  activeWaiters.clear();

  await Promise.allSettled([
    sessions.releaseCurrent(),
    ...occupiedJobs().map(job => job.shutdown(reason)),
    ...Array.from(inspectChildren).map(killProcessTree),
  ]);

  for (const job of Array.from(jobs.values())) {
    removeJobFromRegistry(job);
  }
  clearTimeout(hardExitTimer);
  process.exit(0);
}

// MCP dispatch.

function checkedConversation(meta) {
  const ids = [meta?.conversationId, meta?.conversation_id, meta?.["com.google.antigravity/conversationId"],
    meta?.["com.google.antigravity"]?.conversationId, process.env.ANTIGRAVITY_CONVERSATION_ID].filter(Boolean);
  if (!ids.length) return;
  const records = readJson(conversationFile, { conversations: {} }).conversations;
  if (ids.some(id => records?.[id]?.active)) throw new Error("Recursion guard: this reverse turn must reply directly to Codex.");
  return ids[0];
}

async function revert(args) {
  const tid = args.thread_id.trim();
  if (activeThreadIds.has(tid)) return { status: "busy", thread_id: tid };
  activeThreadIds.set(tid, "history");
  try {
    return await withAppServer(resolveCodexLaunch(), call => revertTurn(call, { ...args, thread_id: tid }, id => {
      const ok = mutateBridgeState(state => {
        state.pendingArchive = state.pendingArchive.filter(x => x.threadId !== id && x.forkedTo !== id);
      });
      let changed = false;
      if (ok) forgetThreadTraces(id);
      if (ok) for (const job of jobs.values()) {
        if (job.threadId === id || job.forkedFrom === id) {
          job.outcome = null;
          changed = true;
          job.status = "history_changed";
          job.forgetTrace();
          job.lastActivity = "Conversation history changed";
          job.errorMessage = "History changed. Retrieve current thread details using inspect.";
        }
      }
      if (changed) feed.publish(true);
      return ok;
    }, sessions.handOver));
  } catch (err) {
    if (isWriterLockError(err)) {
      let peer = false;
      try { peer = !!sessions.peer(tid); } catch { /* A damaged registry cannot hide the lock error. */ }
      return { status: "locked", thread_id: tid, ...(peer && { held_by_other_window: true, message: otherWindowMessage }) };
    }
    throw err;
  } finally { activeThreadIds.delete(tid); }
}

async function handleIncomingMessage(msg) {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    sendError(null, -32600, "Invalid Request: expected a JSON object.");
    return;
  }
  if (msg.jsonrpc !== "2.0") {
    const respId =
      typeof msg.id === "string" || typeof msg.id === "number" ? msg.id : null;
    sendError(respId, -32600, "Invalid Request: jsonrpc must be '2.0'.");
    return;
  }

  const hasId = Object.prototype.hasOwnProperty.call(msg, "id");
  const isValidId =
    typeof msg.id === "string" || typeof msg.id === "number";

  if (typeof msg.method !== "string") {
    if (
      hasId &&
      !Object.prototype.hasOwnProperty.call(msg, "result") &&
      !Object.prototype.hasOwnProperty.call(msg, "error")
    ) {
      sendError(isValidId ? msg.id : null, -32600, "Invalid Request: missing method.");
    }
    return;
  }

  if (!hasId) {
    if (msg.method === "notifications/initialized") {
      if (serverPhase === "initializing") {
        serverPhase = "ready";
      }
      return;
    }
    if (msg.method === "notifications/cancelled") {
      const reqId = msg.params?.requestId;
      const waiter = activeWaiters.get(reqId);
      if (waiter) {
        waiter.abortWait("Client sent notifications/cancelled", true);
      }
      return;
    }
    return;
  }

  if (!isValidId) {
    sendError(null, -32600, "Invalid Request: id must be a string or number.");
    return;
  }

  const { id, method, params } = msg;

  if (serverPhase === "shutting_down") {
    sendError(id, -32000, "The bridge is shutting down and cannot accept new requests.");
    return;
  }

  if (method === "ping") {
    sendResult(id, {});
    return;
  }

  if (method === "initialize") {
    if (serverPhase !== "uninitialized") {
      sendError(id, -32600, "This session has already been initialized.");
      return;
    }
    const reqVersion = params?.protocolVersion;
    if (typeof reqVersion !== "string" || reqVersion.trim().length === 0) {
      sendError(id, -32602, "initialize requires a nonempty protocolVersion string.");
      return;
    }
    const negotiated = SUPPORTED_PROTOCOL_VERSIONS.includes(reqVersion)
      ? reqVersion
      : SUPPORTED_PROTOCOL_VERSIONS[0];
    uiEnabled = supportsUI(params.capabilities);
    serverPhase = "initializing";
    sendResult(id, {
      protocolVersion: negotiated,
      capabilities: {
        tools: uiEnabled ? { listChanged: true } : {}, resources: {},
      },
      serverInfo: SERVER_INFO,
    });
    return;
  }

  if (serverPhase === "uninitialized") {
    sendError(id, -32002, "Call initialize before making requests.");
    return;
  }

  if (method === "resources/list") {
    sendResult(id, { resources: uiEnabled ? [resource, monitorResource] : [resource] });
    return;
  }
  if (method === "resources/read") {
    const reader = params?.uri === resource.uri ? readConsole :
      uiEnabled && params?.uri === monitorResource.uri ? readMonitorCard : null;
    if (!reader) sendError(id, -32002, "Unknown resource.");
    else {
      try { sendResult(id, { contents: [reader()] }); }
      catch { sendError(id, -32603, "UI resource unavailable. Check the plugin installation."); }
    }
    return;
  }

  // Only the display tool mounts an iframe. Existing cards can still refresh
  // after the user disables new cards. Non-UI clients get neither tool.
  const catalog = uiEnabled ? [...TOOLS, consoleTool, monitorAction] : TOOLS;
  if ((method === "tools/list" || params?.name === monitorTool.name) && monitorEnabled()) catalog.push(monitorTool);
  if (method === "tools/list") {
    sendResult(id, { tools: catalog });
    return;
  }

  if (method === "tools/call") {
    // Request IDs must be unique across all in-flight tool calls.
    if (inFlightRpcIds.has(id)) {
      sendError(id, -32600, `Duplicate active request ID: ${String(id)}.`);
      return;
    }
    inFlightRpcIds.add(id);

    try {
      const toolName = params?.name;
      let args = params?.arguments ?? {};
      const progressToken = normalizeProgressToken(params?._meta?.progressToken);
      const action = catalog.find(t => t.name === toolName)?.name.slice("codex_app_".length);

      if (!action) {
        sendError(id, -32602, `Unknown tool: ${String(toolName)}`);
        return;
      }

      try {
        const conversationId = checkedConversation(params?._meta);
        if (action === "monitor_card" || action === "monitor_action") {
          const mount = action === "monitor_card";
          sendResult(id, await callMonitor(args, { mount, jobs, conversationId, activeThreadIds, listJobs: feed.list,
            ownedThreads: () => loadBridgeState().ownedThreads, ui_language: getPreferences().advanced.ui_language }));
          return;
        }
        if (action === "console") {
          sendResult(id, await callConsole(args, { listJobs: feed.list, ownedThreads: () => loadBridgeState().ownedThreads,
            snapshot: consoleSnapshot, release: sessions.release }));
          return;
        }
        validateArgs(action, args);
        if (action === "preferences") {
          const updateTools = uiEnabled && ["set", "reset"].includes(args.action);
          const previous = updateTools && monitorEnabled();
          const data = managePreferences(args);
          if (updateTools && data.advanced.inline_monitor_card !== previous) {
            writeMcpMessage({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
          }
          if (args.action !== "get") inspectCache.delete("doctor");
          if (["set", "reset"].includes(args.action) && data.advanced.keep_session_after_turn === "off") {
            const result = await sessions.releaseCurrent();
            if (result && !result.released) data.warning = "Codex is still closing this session. Wait before retrying.";
          }
          sendResult(id, toolResult(data));
          return;
        }
        if (action === "inspect") {
          sendResult(id, await inspect(args, conversationId));
          return;
        }
        if (action === "draft" || action === "revert") {
          if (action === "draft" && args.confirm && ["apply", "discard"].includes(args.action)) {
            for (const [tid, binding] of Object.entries(loadBridgeState().draftThreads)) {
              if (binding.id !== args.draft_id) continue;
              let peer = false;
              try { peer = !!sessions.peer(tid); } catch { /* Fall back to local handover and Git draft lease. */ }
              if (peer || !await sessions.handOver(tid)) {
                sendResult(id, toolResult({ status: "busy", draft_id: args.draft_id, message: "Release this session in its Antigravity window first." }));
                return;
              }
            }
          }
          const data = await (action === "draft" ? manageDraft(args) : revert(args));
          if (data.status === "discarded" && !mutateBridgeState(state => {
            for (const binding of Object.values(state.draftThreads)) {
              if (binding.id === data.draft_id) binding.discarded = true;
            }
          })) data.message = "Draft discarded, but its thread bindings could not be updated.";
          sendResult(id, toolResult(data));
          return;
        }
        if (action === "wait") {
          if (args.list_jobs === true) {
            sendResult(id, formatJobListResponse());
            return;
          }
          const job = resolveJobByArgs(args);
          const waitSeconds = args.wait_seconds ?? null;
          if (args.cancel_on_abort === true && job.owner) throw new Error("A cancellation-owning waiter is already attached.");
          const { cancelledByClient } = await waitForJobWindow(
            id,
            job,
            waitSeconds,
            progressToken,
            false,
            { cancelJobOnAbort: args.cancel_on_abort ?? (waitSeconds === null) }
          );
          if (!cancelledByClient) {
            const response = await formatJobResponse(job, { conversationId });
            if (job.extendedRetention) {
              scheduleResultCleanup(job);
              feed.publish(true);
            }
            sendResult(id, response);
          }
          return;
        }

        if (action === "control") {
          if (args.action === "release_session") {
            sendResult(id, toolResult(await sessions.release(args.thread_id.trim(), args.hold_id)));
            return;
          }
          const job = resolveJobByArgs({ job_id: args.job_id });
          if (args.thread_id && args.thread_id !== job.threadId) throw new Error("Control thread does not match the current job thread.");
          switch (args.action) {
            case "answer": {
              if (job.conversationId && job.conversationId !== conversationId) throw new Error("Answer in the originating conversation.");
              const status = job.inputs?.answer(args) ?? { status: "stale_request", job_status: job.status };
              sendResult(id, toolResult({ ...status, job_id: job.jobId }));
              return;
            }
            case "steer": {
              const status = job.status !== "running" ? { status: "already_finished" } : await job.steer(args.prompt);
              sendResult(id, toolResult({ ...status, job_id: job.jobId }));
              return;
            }
            case "cancel":
              if (job.status === "running") await job.cancel("Explicit cancellation request", "cancel");
              if (job.status === "completed" && !job.notices.includes(COMPLETED_CANCEL_NOTICE)) job.notices.push(COMPLETED_CANCEL_NOTICE);
              sendResult(id, await formatJobResponse(job, { forCancel: true }));
              return;
            default: throw new Error("Invalid control action.");
          }
        }

        // Only reuse a job when all execution arguments match.
        const defaults = getPreferences().advanced;
        args = normalizeLaunchArgs(args, defaults);
        const fingerprint = buildRequestFingerprint(action, args);
        const reqKey =
          typeof args.client_request_key === "string" && args.client_request_key.trim().length > 0
            ? args.client_request_key.trim()
            : null;
        if (reqKey && requestKeyToJob.has(reqKey)) {
          const existing = jobs.get(requestKeyToJob.get(reqKey));
          if (existing) {
            if (existing.requestFingerprint !== fingerprint) {
              throw new Error(
                `client_request_key=${reqKey} is already bound to different arguments (job_id=${existing.jobId}). Use a new key or retrieve the original job with codex_app_wait.`
              );
            }
            const waitSeconds = args.wait_seconds ?? null;
            const { cancelledByClient } = await waitForJobWindow(
              id,
              existing,
              waitSeconds,
              progressToken,
              true,
              { cancelJobOnAbort: false }
            );
            if (!cancelledByClient) {
              sendResult(id, await formatJobResponse(existing, { dispatch: true, conversationId }));
            }
            return;
          }
        }

        if (args.thread_id && activeThreadIds.has(args.thread_id)) {
          sendResult(id, toolResult({ status: "busy", thread_id: args.thread_id, job_id: activeThreadIds.get(args.thread_id),
            message: "Thread has an active job or pending cleanup." }));
          return;
        }
        const active = occupiedJobs();
        if (active.length >= defaults.max_concurrent_tasks) {
          const runningIds = active
            .map(j => `${j.jobId}${j.threadId ? ` (thread=${j.threadId})` : ""}${reapingJobs.has(j.jobId) ? " (awaiting child exit)" : ""}`)
            .join(", ");
          sendResult(id, toolResult({ status: "busy", message:
            `Concurrent task limit reached (max_concurrent_tasks=${defaults.max_concurrent_tasks}, active=${active.length}). All slots occupied: ${runningIds}` }));
          return;
        }

        checkImageFiles(args.images);
        if (!args.thread_id && !args.ephemeral) {
          const resolution = resolveProject(args);
          if (resolution.status) {
            sendResult(id, { ...toolResult(resolution), isError: false });
            return;
          }
          Object.assign(args, resolution);
        } else if (args.thread_id && args.cwd) {
          checkedDirectory(args.cwd);
        }
        const job = createCodexAppJob(action, args, fingerprint, conversationId, uiEnabled && defaults.inline_monitor_card);
        const waitSeconds = args.wait_seconds ?? null;
        const cancelJobOnAbort = args.wait_seconds === undefined;
        const { cancelledByClient } = await waitForJobWindow(
          id,
          job,
          waitSeconds,
          progressToken,
          true,
          { cancelJobOnAbort }
        );
        if (!cancelledByClient) {
          sendResult(id, await formatJobResponse(job, { dispatch: true, conversationId }));
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendResult(id, toolResult({ status: "failed", message }, message, true));
      }
    } finally {
      inFlightRpcIds.delete(id);
    }
    return;
  }

  sendError(id, -32601, `Unsupported MCP method: ${method}`);
}

let mcpInput;
function startMcp() {
  mcpInput = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  mcpInput.on("line", (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (err) {
      sendError(null, -32700, `JSON parse error: ${err.message}`);
      return;
    }
    handleIncomingMessage(msg).catch((err) => {
      if (msg && typeof msg === "object" && (typeof msg.id === "string" || typeof msg.id === "number")) {
        sendError(msg.id, -32603, err instanceof Error ? err.message : String(err));
      }
    });
  });

  process.stdin.on("end", () => {
    void gracefulShutdown("stdin_eof");
  });
}

for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  try {
    process.on(sig, () => {
      void gracefulShutdown(`signal_${sig}`);
    });
  } catch {
    // Ignore signals unsupported on this platform.
  }
}

const identity = `${SERVER_INFO.name} ${SERVER_INFO.version}`;
const usage = `${identity}
Usage: node scripts/codex-app-mcp.mjs [option]
  (no option)      Serve MCP requests over stdio
  --doctor         Check Node.js, preferences, Codex CLI and app-server
  --doctor --json  Print the same diagnostics as JSON
  --enable-reverse Register the Desktop reverse MCP server
  --disable-reverse Remove the managed reverse registration
  --reverse-status [--json] Check registration and local sidecar
  --version, -v    Print the bridge version
  --help, -h       Show this help

Environment:
  CODEX_JS_PATH                 Path to codex.js (highest priority)
  CODEX_BIN_PATH                Path to the Codex executable
  CODEX_BRIDGE_STATE_FILE       Thread ownership file
  CODEX_BRIDGE_PREFERENCES_FILE Workflow preferences file
  PLUGIN_DATA                   Default directory for both files`;

function diagnosticIdentifier(value) {
  if (value == null) return null;
  if (typeof value !== "string" || !/^[\w./-]{1,100}$/.test(value) ||
      /^(?:sk-|gh[pousr]_|eyJ|bearer)/i.test(value)) return "[redacted]";
  return value;
}

async function doctor() {
  const report = {
    bridge: SERVER_INFO,
    node: { version: process.version, ok: Number(process.versions.node.split(".")[0]) >= 18 },
    state_file: stateFile(),
    preferences_file: preferencesFile(),
    preferences: null,
    cli: null,
    app_server: { ready: false },
    errors: [],
  };
  if (!report.node.ok) report.errors.push("Install Node.js 18 or newer.");
  try {
    report.preferences = getPreferences();
  } catch {
    report.errors.push("Cannot read preferences. Check the preferences file path and permissions.");
  }
  // Child stderr, protocol errors, and the full config can contain credentials.
  let launch;
  try {
    launch = resolveCodexLaunch();
    report.cli = { ...launch, version: null };
  } catch {
    report.errors.push("Cannot locate Codex. Install @openai/codex on PATH or check CODEX_JS_PATH and CODEX_BIN_PATH.");
  }
  if (launch) {
    try {
      const output = await cliVersion(launch);
      const version = output.match(/^(?:codex(?:-cli)? )?v?\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/m)?.[0];
      if (!version) throw new Error("Invalid Codex version.");
      report.cli.version = version;
    } catch {
      report.errors.push("Codex --version failed. Check the CLI executable and its permissions.");
    }
    try {
      const { defaults, models } = await withAppServer(launch, readModels);
      report.app_server = {
        ready: true,
        model_count: models.length,
        defaults: {
          model: diagnosticIdentifier(defaults.model ?? models.find(model => model.isDefault)?.model),
          service_tier: diagnosticIdentifier(defaults.service_tier),
          model_reasoning_effort: diagnosticIdentifier(defaults.model_reasoning_effort),
        },
      };
    } catch {
      report.errors.push("Codex app-server failed to initialize or read its config and models. Check the local CLI installation and sign-in.");
    }
  }
  return { ok: report.errors.length === 0, ...report };
}

function formatDiagnostics(report) {
  const { node, preferences, cli, app_server: server } = report;
  const lines = [
    `${identity} - ${report.ok ? "healthy" : "check failed"}`,
    `Node.js: ${node.version} (requires >=18)`,
    `State file: ${report.state_file}`,
    `Preferences file: ${report.preferences_file}`,
  ];
  if (preferences) {
    lines.push(`Preferences: ${preferences.preset}${preferences.initialized ? "" : " (uninitialized)"}, tier_prompt=${preferences.tier_prompt}, receipt_card=${preferences.receipt_card}, confirm_before_write=${preferences.confirm_before_write}`);
    if (preferences.warning) lines.push(`Warning: ${preferences.warning}`);
  }
  if (cli) lines.push(`Codex CLI: ${cli.version ?? "unknown"}`, `Launch: ${[cli.command, ...cli.args].join(" ")}`);
  lines.push(`app-server: ${server.ready ? "ready" : "unavailable"}`);
  if (server.ready) {
    const config = server.defaults;
    lines.push(`Models: ${server.model_count}, default=${config.model ?? "unset"}, service_tier=${config.service_tier ?? "unset"}, effort=${config.model_reasoning_effort ?? "unset"}`);
  }
  for (const error of report.errors) lines.push(`Error: ${error}`);
  return lines.join("\n");
}

const args = process.argv.slice(2);
if (!args.length) {
  startMcp();
} else if (args.length === 1 && ["--version", "-v"].includes(args[0])) {
  console.log(identity);
} else if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
  console.log(usage);
} else if ((args.length === 1 && ["--enable-reverse", "--disable-reverse"].includes(args[0])) ||
    (args[0] === "--reverse-status" && (args.length === 1 || (args.length === 2 && args[1] === "--json")))) {
  try {
    const report = args[0] === "--reverse-status" ? await reverseStatus() : changeRegistration(args[0] === "--enable-reverse");
    console.log(JSON.stringify(report, null, args.includes("--json") ? 0 : 2));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
} else if (args.includes("--doctor") && args.every(arg => ["--doctor", "--json"].includes(arg))) {
  const report = await doctor();
  console.log(args.includes("--json") ? JSON.stringify(report, null, 2) : formatDiagnostics(report));
  process.exitCode = report.ok ? 0 : 1;
} else {
  console.error(usage);
  process.exitCode = 1;
}
