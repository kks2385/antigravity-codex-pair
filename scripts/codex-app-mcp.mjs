#!/usr/bin/env node
// Codex App Bridge v1.0.0 runs ephemeral and persistent turns through Codex app-server over stdio.

import { spawn, execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function dataPath(override, filename, fallback) {
  if (override) return path.resolve(override);
  if (process.env.PLUGIN_DATA) return path.resolve(process.env.PLUGIN_DATA, filename);
  return path.join(__dirname, fallback);
}

const stateFile = () => dataPath(process.env.CODEX_BRIDGE_STATE_FILE, "bridge-state.json", ".bridge-state.json");
const preferencesFile = () => dataPath(process.env.CODEX_BRIDGE_PREFERENCES_FILE, "preferences.json", ".bridge-preferences.json");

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
  if (process.platform === "win32") return { windowsHide: true };
  const PATH = [process.env.PATH, path.dirname(launch.command), path.dirname(process.execPath)]
    .filter(Boolean).join(path.delimiter);
  return { env: { ...process.env, PATH } };
}

function spawnAppServer(launch) {
  return spawn(launch.command, launch.args, {
    ...launchOptions(launch),
    // Give the CLI and its descendants a separate POSIX process group.
    detached: process.platform !== "win32",
  });
}

const SERVER_INFO = {
  name: "codex-app-bridge",
  version: "1.0.0",
};

const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
];

const ALLOWED_SANDBOXES = new Set(["read-only", "workspace-write"]);

const VALID_APPROVALS = new Set(["never", "on-request", "untrusted"]);
const SERVICE_TIERS = ["default", "priority", "fast", "ultrafast"];

const MAX_CONCURRENT_TASKS = 3;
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
const STATE_LOCK_STALE_MS = 5000;
const STATE_LOCK_WAIT_MS = 400;

const STARTUP_TIMEOUT_MS = 120_000;
const MAX_TASK_TIMEOUT_SECONDS = 43_200;
const DEFAULT_TASK_TIMEOUT_SECONDS = MAX_TASK_TIMEOUT_SECONDS;
const DEFAULT_IDLE_TIMEOUT_SECONDS = 1_200;
const DEFAULT_WAIT_SECONDS = 120;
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
const commonProperties = {
  prompt: { type: "string", description: "Instructions to send to Codex." },
  cwd: { type: "string", description: "Absolute path of an existing working directory." },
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
    description: "Seconds to wait for this call. Omit to wait for completion and cancel the new job if the call is cancelled. With an explicit window or a retry, cancellation ends only the wait. Zero allows up to 10 seconds for the initial handshake. Job timeouts still apply.",
  },
};
const inspectProperties = {
  action: { type: "string", enum: ["models", "rate_limits", "threads", "thread_read"], description: "Information to retrieve without starting a turn." },
  cwd: commonProperties.cwd,
  search: { type: "string", description: "Filter threads by a substring of the title." },
  limit: { type: "integer", minimum: 1, maximum: 50, default: 20, description: "Maximum number of threads per page." },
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
  action: { type: "string", enum: ["get", "set", "reset"], description: "Read, update, or clear local workflow preferences." },
  preset: { type: "string", enum: Object.keys(PRESETS), description: "Apply this preset before individual overrides." },
  tier_prompt: { type: "string", enum: ["first_turn", "never"], description: "When to ask for a model, speed, and reasoning effort." },
  receipt_card: { type: "string", enum: ["compact", "off"], description: "How to display usage and quota after a run." },
  confirm_before_write: { type: "boolean", description: "Ask for confirmation before dispatching write tasks." },
};

const TOOLS = [
  {
    name: "codex_app_start",
    description:
      "Start a Codex thread and run one turn. The headless bridge declines interactive approval requests. Omit wait_seconds to wait for completion. Use ephemeral for one-off read-only checks.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["prompt"],
      properties: {
        ...commonProperties,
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
      "Run another turn on a persistent thread. By default, fork with the existing context on a writer lock and try to archive the superseded thread only if the bridge owns it. Omit wait_seconds to wait for completion.",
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
        fork_on_lock: {
          type: "boolean",
          description:
            "Fork on a writer lock and try to archive the original bridge-owned thread after success. Defaults to true.",
        },
        client_request_key: {
          type: "string",
          description: "Idempotency key for retries. Reusing a key with different execution arguments fails.",
        },
      },
    },
  },
  {
    name: "codex_app_inspect",
    description: "Read CLI defaults, models and preferences (models), account quotas (rate_limits), paginated threads (threads), or recent messages (thread_read).",
    inputSchema: { type: "object", additionalProperties: false, required: ["action"], properties: inspectProperties },
  },
  {
    name: "codex_app_wait",
    description:
      "Check or wait for a job by job_id, thread_id, or client_request_key, or list recent jobs with list_jobs. By default the bridge retains up to 100 finished jobs for 30 minutes.",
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
        list_jobs: {
          type: "boolean",
          description: "Immediately list active jobs and retained results.",
        },
        wait_seconds: {
          type: "integer",
          minimum: 0,
          maximum: MAX_WAIT_SECONDS,
          description: "Seconds to wait. Defaults to 120. Use 0 for an immediate snapshot.",
        },
      },
    },
  },
  {
    name: "codex_app_cancel",
    description:
      "Interrupt a running turn and close its child process. Specify job_id, thread_id, or client_request_key. Repeated calls return the terminal state.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      anyOf: [
        { required: ["job_id"] },
        { required: ["thread_id"] },
        { required: ["client_request_key"] },
      ],
      properties: {
        job_id: {
          type: "string",
          description: "ID of the job to cancel.",
        },
        thread_id: {
          type: "string",
          description: "Cancel the latest job for this thread.",
        },
        client_request_key: {
          type: "string",
          description: "Cancel the job with this idempotency key.",
        },
      },
    },
  },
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

// Cross-process locking and atomic JSON updates.

const SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4));
function sleepSyncMs(ms) {
  try {
    Atomics.wait(SLEEP_ARRAY, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // Fallback for runtimes without blocking Atomics.wait.
    }
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function retryBusy(operation) {
  for (let attempt = 0; ; attempt++) {
    try {
      return operation();
    } catch (err) {
      if (attempt >= 5 || !["EPERM", "EBUSY"].includes(err.code)) throw err;
      sleepSyncMs(5 * 2 ** attempt);
    }
  }
}

function removeFile(file) {
  try {
    retryBusy(() => fs.unlinkSync(file));
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
}

function acquireFileLock(lock, token) {
  const deadline = Date.now() + STATE_LOCK_WAIT_MS;
  do {
    try {
      const fd = fs.openSync(lock, "wx", 0o600);
      try {
        fs.writeFileSync(fd, token);
      } finally {
        fs.closeSync(fd);
      }
      return;
    } catch (err) {
      if (!["EEXIST", "EPERM", "EBUSY"].includes(err.code)) throw err;
      try {
        const owner = fs.readFileSync(lock, "utf8");
        const pid = Number.parseInt(owner.split(":")[0], 10);
        // A new lock can be empty until its owner finishes writing the token.
        const stale = pid > 0 ? !isPidAlive(pid) : Date.now() - fs.statSync(lock).mtimeMs > STATE_LOCK_STALE_MS;
        if (stale && fs.readFileSync(lock, "utf8") === owner) fs.unlinkSync(lock);
      } catch {
        // Another process may have released the lock.
      }
      sleepSyncMs(15);
    }
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for the lock on ${path.basename(lock)}. Retry the update.`);
}

// The callback reads under the lock. Return undefined to skip writing or null to delete.
function updateJsonFile(file, update) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = file + ".lock";
  const token = `${process.pid}:${crypto.randomUUID()}`;
  acquireFileLock(lock, token);
  const checkOwner = () => {
    if (fs.readFileSync(lock, "utf8") !== token) throw new Error("Lost the file lock before saving.");
  };
  try {
    const value = update();
    if (value === undefined) return;
    if (value === null) {
      checkOwner();
      removeFile(file);
      return;
    }
    const tmp = `${file}.tmp-${crypto.randomUUID()}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      retryBusy(() => {
        checkOwner();
        fs.renameSync(tmp, file);
      });
    } catch (err) {
      removeFile(tmp);
      throw err;
    }
    return value;
  } finally {
    retryBusy(() => {
      checkOwner();
      fs.unlinkSync(lock);
    });
  }
}

function loadBridgeState() {
  try {
    const state = JSON.parse(retryBusy(() => fs.readFileSync(stateFile(), "utf8")));
    if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error("Invalid bridge state file.");
    return { ...state, ownedThreads: Array.isArray(state.ownedThreads) ? state.ownedThreads : [] };
  } catch (err) {
    if (err.code === "ENOENT") return { ownedThreads: [] };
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
    process.stderr.write(`[codex-app-bridge] Failed to save thread ownership: ${err.message}\n`);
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

function isOwnedThread(tid) {
  if (!tid) return false;
  try {
    return loadBridgeState().ownedThreads.includes(tid);
  } catch (err) {
    process.stderr.write(`[codex-app-bridge] Cannot verify thread ownership: ${err.message}\n`);
    return false;
  }
}

const preferenceFields = Object.keys(PRESETS.interactive);

function validatePreferences(args) {
  if (!preferenceProperties.action.enum.includes(args.action)) {
    throw new Error("action must be get, set, or reset.");
  }
  const fields = Object.keys(args).filter(key => key !== "action");
  if (args.action !== "set" && fields.length) {
    throw new Error("Only set accepts preference changes.");
  }
  if (args.action === "set" && !fields.length) {
    throw new Error("set requires at least one of preset, tier_prompt, receipt_card, or confirm_before_write.");
  }
  for (const key of fields) {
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
  return { initialized: false, preset: "interactive", ...PRESETS.interactive, updated_at: null, storage_path: preferencesFile() };
}

function getPreferences() {
  const defaults = defaultPreferences();
  try {
    const saved = JSON.parse(retryBusy(() => fs.readFileSync(defaults.storage_path, "utf8")));
    if (saved?.initialized === true &&
        preferenceProperties.tier_prompt.enum.includes(saved.tier_prompt) &&
        preferenceProperties.receipt_card.enum.includes(saved.receipt_card) &&
        typeof saved.confirm_before_write === "boolean" &&
        saved.preset === matchingPreset(saved) &&
        typeof saved.updated_at === "string" && Number.isFinite(Date.parse(saved.updated_at)) &&
        new Date(saved.updated_at).toISOString() === saved.updated_at) {
      // Only return known fields, even if the file contains unrelated data.
      return Object.fromEntries(Object.keys(defaults).map(key => [key, key === "storage_path" ? defaults[key] : saved[key]]));
    }
  } catch (err) {
    if (err.code === "ENOENT") return defaults;
    if (!(err instanceof SyntaxError)) throw err;
  }
  return { ...defaults, warning: "Invalid preferences file. Using interactive defaults until you set or reset preferences." };
}

function managePreferences(args) {
  if (args.action === "get") return getPreferences();
  const file = preferencesFile();
  if (file === stateFile()) throw new Error("Preferences and thread state must use separate files.");
  const saved = updateJsonFile(file, () => {
    if (args.action === "reset") return null;
    const base = args.preset ? PRESETS[args.preset] : getPreferences();
    const values = Object.fromEntries(preferenceFields.map(key => [key, args[key] ?? base[key]]));
    return { initialized: true, preset: matchingPreset(values), ...values, updated_at: new Date().toISOString() };
  });
  return saved ? { ...saved, storage_path: file } : defaultPreferences();
}

// Active jobs and MCP requests.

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
    thread_id: mode === "continue" ? args.thread_id.trim() : null,
    prompt: args.prompt,
    cwd: args.cwd ?? null,
    sandbox: args.sandbox,
    approval_policy: args.approval_policy,
    service_tier: args.service_tier ?? null,
    title: args.title ?? null,
    images: args.images ?? [],
    model: args.model ?? null,
    effort: args.effort ?? null,
    developer_instructions: mode === "start" ? (args.developer_instructions ?? null) : null,
    ephemeral: mode === "start" ? Boolean(args.ephemeral === true) : null,
    fork_on_lock: mode === "continue" ? args.fork_on_lock !== false : null,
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
  for (const tid of job.indexedThreadIds) {
    if (threadToLatestJob.get(tid) === job.jobId) {
      threadToLatestJob.delete(tid);
    }
  }
  if (job.clientRequestKey && requestKeyToJob.get(job.clientRequestKey) === job.jobId) {
    requestKeyToJob.delete(job.clientRequestKey);
  }
}

function pruneFinishedJobs() {
  const finished = [];
  for (const job of jobs.values()) {
    if (job.status !== "running") {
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
  if (tool === "inspect") {
    const options = { models: [], rate_limits: [], threads: ["cwd", "search", "limit", "cursor"], thread_read: ["thread_id", "max_chars"] };
    if (typeof args.action !== "string" || !Object.hasOwn(options, args.action)) throw new Error("action must be models, rate_limits, threads, or thread_read.");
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
  if (tool === "wait" || tool === "cancel") {
    const hasJobId = validateOptionalNonEmptyString(args.job_id, "job_id");
    const hasThreadId = validateOptionalNonEmptyString(args.thread_id, "thread_id");
    const hasReqKey = validateOptionalNonEmptyString(args.client_request_key, "client_request_key");
    if (tool === "wait") {
      if (args.list_jobs !== undefined && typeof args.list_jobs !== "boolean") {
        throw new Error("list_jobs must be a boolean.");
      }
      validateWaitSeconds(args.wait_seconds);
      if (!args.list_jobs && !hasJobId && !hasThreadId && !hasReqKey) {
        throw new Error("Provide job_id, thread_id, or client_request_key, or set list_jobs to true.");
      }
    } else if (!hasJobId && !hasThreadId && !hasReqKey) {
      throw new Error("Provide job_id, thread_id, or client_request_key.");
    }
    return;
  }

  if (typeof args.prompt !== "string" || args.prompt.trim().length === 0) {
    throw new Error("prompt must be a nonempty string.");
  }
  validateOptionalNonEmptyString(args.client_request_key, "client_request_key");

  if (tool === "continue") {
    if (typeof args.thread_id !== "string" || args.thread_id.trim().length === 0) {
      throw new Error("thread_id must be a nonempty string.");
    }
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

function normalizeLaunchArgs(args) {
  return { ...args, model: args.model?.trim(), effort: args.effort?.trim(), title: args.title?.trim(),
    service_tier: args.service_tier === "fast" ? "priority" : args.service_tier,
    timeout_seconds: args.timeout_seconds ?? DEFAULT_TASK_TIMEOUT_SECONDS,
    idle_timeout_seconds: args.idle_timeout_seconds ?? DEFAULT_IDLE_TIMEOUT_SECONDS,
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
    [error?.message, error?.data?.message, typeof error === "string" ? error : ""].some(message => /already has an active writer/i.test(message ?? ""));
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
      const fail = message => settle({ id, error: { message } });
      if (closedReason || !child.stdin.writable) {
        reject(new Error(closedReason ?? "app-server stdin closed"));
        return;
      }
      const timer = setTimeout(() => fail(`${method} timed out`), timeout);
      waiting.set(id, msg => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(`${method}: ${normalizeErrorText(msg.error)}`));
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
      const messages = [];
      for (const item of [...(turn.items ?? [])].reverse()) {
        if (item.type === "userMessage") messages.push("User: " + (item.content ?? []).filter(x => x.type === "text").map(x => x.text).join("\n"));
        if (item.type === "agentMessage" && item.phase !== "commentary") messages.push("Codex: " + item.text);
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
    await call("initialize", { clientInfo: { ...SERVER_INFO, title: "Codex Bridge" } });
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

async function inspectCodex(args) {
  const launch = resolveCodexLaunch();
  return withAppServer(launch, async (call, notices) => {
    let result;
    if (args.action === "models") {
      const [catalog, version] = await Promise.all([readModels(call), cliVersion(launch)]);
      const cli = [launch.command, ...launch.args.slice(0, launch.args.indexOf("app-server"))];
      result = { cli, version, ...catalog, preferences: getPreferences() };
    } else if (args.action === "rate_limits") {
      result = formatRateLimits(await call("account/rateLimits/read"));
    } else if (args.action === "threads") {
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
    return { content };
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
  };
  const label = labels[type] || type;
  return action === "started" ? `Started ${label}` : `Finished ${label}`;
}

const PROGRESS_DELTA_TYPES = new Map([
  ["item/agentMessage/delta", "agentMessage"],
  ["item/reasoning/textDelta", "reasoning"],
  ["item/reasoning/summaryTextDelta", "reasoning"],
  ["item/commandExecution/outputDelta", "commandExecution"],
  ["item/fileChange/outputDelta", "fileChange"],
  ["item/plan/delta", "plan"],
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

function createCodexAppJob(mode, args, requestFingerprint) {
  const launchSpec = resolveCodexLaunch();

  const isEphemeral = mode === "start" && args.ephemeral === true;
  const forkOnLock = mode === "continue" && args.fork_on_lock !== false;
  const initialThreadId = mode === "continue" ? args.thread_id.trim() : null;
  const clientRequestKey =
    typeof args.client_request_key === "string" && args.client_request_key.trim().length > 0
      ? args.client_request_key.trim()
      : null;

  if (initialThreadId && activeThreadIds.has(initialThreadId)) {
    const owner = activeThreadIds.get(initialThreadId);
    if (jobs.has(owner)) {
      throw new Error(
        `Thread ${initialThreadId} already has an active job (job_id=${owner}). Use codex_app_wait or codex_app_cancel.`
      );
    }
    throw new Error(
      `The bridge is busy with thread ${initialThreadId} (${owner}). Retry after cleanup.`
    );
  }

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
    jobId,
    clientRequestKey,
    requestFingerprint,
    mode,
    status: "running", // running | completed | failed | cancelled
    phase: "startup",
    startupMethod: "initialize",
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
    lastActivity: "Starting codex app-server",
    threadId: initialThreadId,
    forkedFrom: null,
    ephemeral: isEphemeral,
    turnId: null,
    model: null, tierRequest: args.service_tier, effortRequest: args.effort,
    configTier: null, confirmedEffort: null, serviceTier: undefined, title: null,
    notices: [], quota: null, usage: null, turnUsage: null, usageExact: false,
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

  function notifyWaitersHandshake() {
    if (handshakeResolved) return;
    handshakeResolved = true;
    releaseHandshake();
    for (const waiter of Array.from(job.waiters)) {
      if (waiter.onHandshake) waiter.onHandshake();
    }
  }

  function notifyWaitersDone() {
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
  }

  function bindThreadId(tid) {
    if (!tid) return true;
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

  const child = spawnAppServer(launchSpec);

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
    config: args.effort ? { model_reasoning_effort: args.effort } : undefined,
  });
  const finalText = messageBucket(MAX_FINAL_BUCKET_CHARS);
  const partialText = messageBucket(MAX_RESULT_CHARS);
  const otherText = messageBucket(MAX_OTHER_BUCKET_CHARS);
  const commentaryText = messageBucket(MAX_OTHER_BUCKET_CHARS);
  const fileItemIds = new Set();
  const itemProgressStates = new Set();
  let turnStarted = false;
  let peakTurnTokens = 0;
  const finalReply = () => finalText.text() || partialText.text() || otherText.text() || commentaryText.text();
  const bufferedEvents = [];
  const serverNotices = job.notices;
  let threadPolicy = null;
  let confirmedApproval = null;
  let appliedSettings = null;
  let turnPending = false;
  let completedSeen = false;
  let inheritedTitle = null;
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

  async function runPostTurnArchiveCleanup() {
    if (job.ephemeral || !job.forkedFrom || job.forkedFrom === job.threadId || serverPhase === "shutting_down" || !isOwnedThread(job.forkedFrom)) return;
    try {
      await rpc.request("thread/archive", { threadId: job.forkedFrom }, ARCHIVE_ITEM_TIMEOUT_MS);
      serverNotices.push("Archived the original bridge-owned thread after the fork.");
    } catch (err) { serverNotices.push("Could not confirm archival of the original thread: " + err.message); }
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
      setActivity("Closing child process", "closing");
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

  function scheduleResultCleanup() {
    job.finishedAt = performance.now();
    job.cleanupTimer = setTimeout(() => {
      removeJobFromRegistry(job);
    }, RESULT_KEEP_ALIVE_MS);
    job.cleanupTimer.unref();
    pruneFinishedJobs();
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
        ? "Turn completed"
        : nextStatus === "cancelled"
          ? "Job cancelled"
          : "Job failed";
    notifyWaitersHandshake();
    scheduleResultCleanup();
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
    clearDeadline();
    job.phase = "finalizing";
    setActivity("Finalizing completed turn", "finalizing");

    await Promise.all([refreshQuota(), finalizeTitle(), runPostTurnArchiveCleanup(), configRead]);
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

  async function failOrAbort(err, requestedStatus = "failed") {
    if (finalizationStarted || settled) return;
    finalizationStarted = true;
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

    const stderrTail = stderrBuf.toString("utf8").trim();
    let message = err instanceof Error ? err.message : err == null ? "" : normalizeErrorText(err);
    if (abortIntent) {
      const reason = abortIntent.kind === "timeout" ? abortIntent.reason : `Job cancelled (${abortIntent.reason})`;
      message = message ? `${reason}\n${message}` : reason;
    }
    if (message.includes("already has an active writer") || stderrTail.includes("already has an active writer")) {
      message = `Writer lock conflict on thread ${job.threadId || ""}. Switch away from this thread in Codex Desktop App or enable fork_on_lock.\nOriginal error: ${message}`;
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

  job.cancel = async (reason, kind = "cancel", timeoutKind = null) => {
    if (settled) return donePromise;
    if (finalizationStarted) {
      if (kind === "cancel" && completedSeen) noteCompletedCancel();
      return donePromise;
    }
    if (!abortIntent) {
      abortIntent = { kind, reason, timeoutKind };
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

  child.stdin.on("error", (err) => {
    if (!shutdownPromise && !settled) {
      void failOrAbort(new Error(`codex app-server stdin error: ${err.message}`), "failed");
    }
  });

  child.stderr.on("data", (chunk) => {
    stderrBuf = appendBoundedUtf8(stderrBuf, chunk, MAX_STDERR_BYTES);
  });

  child.on("error", (err) => {
    void failOrAbort(new Error(`Failed to start codex app-server: ${err.message}`), "failed");
  });

  child.on("exit", (code, signal) => {
    exitInfo = { code, signal };
  });

  child.on("close", (code, signal) => {
    childClosed = true;
    rl.close();
    if (reapingJobs.delete(jobId)) releaseThreadLocks();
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
    if (!item?.id) return;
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
      job.model = result.model ?? result.thread?.model;
      job.serviceTier = confirmedTier(result);
      job.confirmedEffort = result.reasoningEffort;
      if (result.approvalPolicy !== args.approval_policy ||
          (result.approvalsReviewer != null && result.approvalsReviewer !== "user" && result.approvalPolicy !== "never")) {
        throw new Error(`Unconfirmed or excessive approval policy: approvalPolicy=${result.approvalPolicy ?? "unknown"}.`);
      }
      if (result.thread?.status?.type === "active") throw new Error("This thread has an active turn. Wait for it to finish before resuming.");
      threadPolicy = checkedSandboxPolicy(result.sandbox, args.sandbox);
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
    if ((job.threadId && tid && tid !== job.threadId) ||
        (job.turnId && evTurnId && evTurnId !== job.turnId)) {
      recordDiagnostic(`Notification for a different thread or turn (${msg.method})`, receivedAt);
      return;
    }
    const currentTurn = job.turnId && evTurnId === job.turnId && tid === job.threadId;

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
    if (type && typeof msg.params?.delta === "string" && msg.params.delta.trim()) {
      recordProgress(describeItemActivity("started", { type }), type, receivedAt);
    } else {
      recordDiagnostic(msg.method, receivedAt);
    }
  }

  function sendTurnStart() {
    turnPending = sendStartupRequest({
      id: 3,
      method: "turn/start",
      params: stripUndefined({
        threadId: job.threadId,
        effort: args.effort,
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

  rl.on("line", (rawLine) => {
    if (settled) return;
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

      const isResponse =
        msg.id !== undefined &&
        typeof msg.method !== "string" &&
        (Object.prototype.hasOwnProperty.call(msg, "result") ||
          Object.prototype.hasOwnProperty.call(msg, "error"));

      // Both peers allocate IDs. Identify server requests by method before matching responses.
      if (msg.id !== undefined && typeof msg.method === "string") {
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
        if (mode === "start") {
          sendStartupRequest({
            id: 2,
            method: "thread/start",
            params: stripUndefined({
              ...threadOverrides,
              developerInstructions: args.developer_instructions,
              ephemeral: isEphemeral ? true : undefined,
              threadSource: "user",
            }),
          });
        } else {
          sendStartupRequest({
            id: 2,
            method: "thread/resume",
            params: stripUndefined({
              threadId: job.threadId,
              excludeTurns: true,
              ...threadOverrides,
            }),
          });
        }
        return;
      }

      if (isResponse && msg.id === 2) {
        if (msg.error) {
          if (mode === "continue" && forkOnLock && isWriterLockError(msg.error)) {
            sendStartupRequest({
              id: 4,
              method: "thread/fork",
              params: stripUndefined({
                threadId: initialThreadId,
                excludeTurns: true,
                ...threadOverrides,
                threadSource: "user",
              }),
            });
            return;
          }
          const action = mode === "start" ? "thread/start" : "thread/resume";
          void failOrAbort(new Error(`${action} failed: ${normalizeErrorText(msg.error)}`), "failed");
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
        if (mode === "continue" && resolvedTid !== initialThreadId) {
          void failOrAbort(new Error("thread/resume returned a different thread ID."));
          return;
        }
        if (!bindThreadId(resolvedTid)) return;
        if (mode === "start" && !isEphemeral) {
          recordOwnedThread(job.threadId);
        }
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

        recordOwnedThread(job.threadId);
        prepareTurn(result);
        return;
      }

      if (isResponse && msg.id === 3) {
        if (!turnPending || job.turnId) return;
        if (msg.error) {
          void failOrAbort(new Error(`turn/start failed: ${normalizeErrorText(msg.error)}`), "failed");
          return;
        }
        const turnId = msg.result?.turn?.id ?? msg.result?.turnId;
        if (typeof turnId !== "string" || !turnId.trim()) {
          void failOrAbort(new Error("turn/start did not return a valid turn.id."), "failed");
          return;
        }
        expireIfDue(receivedAt);
        job.turnId = turnId;
        if (!abortIntent && !finalizationStarted) {
          job.phase = "running";
          job.lastProgressAt = receivedAt;
          job.lastProgress = "Turn start confirmed";
          setActivity("Turn started, waiting for the model", "running");
          scheduleDeadline();
        }
        notifyWaitersHandshake();
        for (const event of bufferedEvents.splice(0, bufferedEvents.length)) {
          processNotification(event.msg, event.receivedAt);
        }
        return;
      }

      if (typeof msg.method === "string") {
        job.eventCount += 1;
        if (turnPending && !job.turnId) {
          const critical = ["turn/started","turn/completed","thread/tokenUsage/updated","item/completed","model/rerouted"].includes(msg.method);
          const transient = msg.method === "item/started" || PROGRESS_DELTA_TYPES.has(msg.method);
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
    params: {
      clientInfo: {
        name: SERVER_INFO.name,
        title: "Antigravity Codex App Bridge",
        version: SERVER_INFO.version,
      },
    },
  });
  scheduleDeadline();

  return job;
}

// Job snapshots, terminal results, and wait windows.

function formatJobListResponse() {
  const now = performance.now();
  const list = Array.from(new Set([...jobs.values(), ...reapingJobs.values()]))
    .sort((a, b) => b.startedAt - a.startedAt);
  if (list.length === 0) {
    return {
      content: [{ type: "text", text: "No active or retained jobs in this bridge session." }],
    };
  }
  const lines = [`total_jobs: ${list.length}`, ""];
  for (const job of list) {
    const elapsedSec = secondsSince(job.startedAt, job.finishedAt ?? now);
    const parts = [
      `job_id=${job.jobId}`,
      `status=${job.status}`,
      `phase=${reapingJobs.has(job.jobId) ? "reaping (awaiting child exit)" : job.phase}`,
      `elapsed=${elapsedSec}s`,
    ];
    if (job.threadId) parts.push(`thread_id=${job.threadId}`);
    if (job.clientRequestKey) parts.push(`client_request_key=${job.clientRequestKey}`);
    parts.push(`activity=${job.lastActivity}`);
    lines.push(`- ${parts.join(" | ")}`);
  }
  return {
    content: [{ type: "text", text: lines.join("\n") }],
  };
}

function formatJobResponse(job, { forCancel = false } = {}) {
  const now = performance.now();
  const elapsedSec = secondsSince(job.startedAt, job.finishedAt ?? now);

  if (job.status === "running") {
    const lines = [`job_id: ${job.jobId}`];
    if (job.threadId) lines.push(`thread_id: ${job.threadId}`);
    if (job.turnId) lines.push(`turn_id: ${job.turnId}`);
    if (job.clientRequestKey) lines.push(`client_request_key: ${job.clientRequestKey}`);
    lines.push(
      `status: running`,
      `phase: ${job.phase}`,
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
    if (job.forkedFrom) lines.push(`forked_from: ${job.forkedFrom}`);
    lines.push(...receiptLines(job));
    lines.push(
      `next_action: The job is still running. Use codex_app_wait(job_id="${job.jobId}") to retrieve the result or codex_app_cancel(job_id="${job.jobId}") to stop it.`
    );
    return {
      content: [{ type: "text", text: lines.join("\n") }],
    };
  }

  if (job.status === "completed" && job.outcome) {
    const o = job.outcome;
    const headerLines = [`job_id: ${job.jobId}`, `thread_id: ${job.threadId}`, `turn_id: ${job.turnId}`, `status: completed`, `elapsed_seconds: ${elapsedSec}`];
    if (job.clientRequestKey) headerLines.push(`client_request_key: ${job.clientRequestKey}`);
    if (job.ephemeral) headerLines.push("ephemeral: true");
    if (job.forkedFrom) headerLines.push(`forked_from: ${job.forkedFrom}`);
    headerLines.push(...receiptLines(job));
    const body = o.reply || "(Codex returned no final text for this turn.)";
    return {
      content: [{ type: "text", text: `${headerLines.join("\n")}\n\n${body}` }],
    };
  }

  const lines = [`job_id: ${job.jobId}`];
  if (job.threadId) lines.push(`thread_id: ${job.threadId}`);
  if (job.clientRequestKey) lines.push(`client_request_key: ${job.clientRequestKey}`);
  lines.push(`status: ${job.status}`, `elapsed_seconds: ${elapsedSec}`);
  if (job.timeoutKind) lines.push(`timeout_kind: ${job.timeoutKind}`);
  if (job.turnId) lines.push("turn_id: " + job.turnId);
  if (job.forkedFrom) lines.push("forked_from: " + job.forkedFrom);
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
  if (job.status !== "running") {
    return Promise.resolve({ cancelledByClient: false, job });
  }
  if (waitSeconds === 0 && (!isInitialLaunch || job.isHandshakeReady())) {
    return Promise.resolve({ cancelledByClient: false, job });
  }

  return new Promise((resolve) => {
    let finished = false;
    const waitMs =
      waitSeconds === null
        ? null
        : waitSeconds === 0
          ? ZERO_WAIT_HANDSHAKE_MS
          : waitSeconds * 1000;

    function cleanup(cancelledByClient, abortReason = null, fromClientCancel = false) {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      job.waiters.delete(waiter);
      if (activeWaiters.get(mcpRequestId) === waiter) {
        activeWaiters.delete(mcpRequestId);
      }
      if (
        fromClientCancel &&
        cancelJobOnAbort &&
        job.status === "running"
      ) {
        void job.cancel(abortReason || "Client cancelled the background job", "cancel");
      }
      resolve({ cancelledByClient, job });
    }

    const waiter = {
      jobId: job.jobId,
      progressToken,
      lastProgressPushAt: -Infinity,
      abortWait: (reason, fromClientCancel = false) =>
        cleanup(true, reason, fromClientCancel),
      onDone: () => cleanup(false),
      onHandshake: waitSeconds === 0 && isInitialLaunch ? () => cleanup(false) : null,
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
    serverPhase = "initializing";
    sendResult(id, {
      protocolVersion: negotiated,
      capabilities: {
        tools: {},
      },
      serverInfo: SERVER_INFO,
    });
    return;
  }

  if (serverPhase === "uninitialized") {
    sendError(id, -32002, "Call initialize before making requests.");
    return;
  }

  if (method === "tools/list") {
    sendResult(id, { tools: TOOLS });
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
      const toolMap = {
        codex_app_start: "start",
        codex_app_continue: "continue",
        codex_app_inspect: "inspect",
        codex_app_wait: "wait",
        codex_app_cancel: "cancel",
        codex_app_preferences: "preferences",
      };
      const action = Object.hasOwn(toolMap, toolName) ? toolMap[toolName] : null;

      if (!action) {
        sendError(id, -32602, `Unknown tool: ${String(toolName)}`);
        return;
      }

      try {
        validateArgs(action, args);

        if (action === "preferences") {
          const text = JSON.stringify(managePreferences(args), null, 2);
          sendResult(id, { content: [{ type: "text", text }] });
          return;
        }
        if (action === "inspect") {
          sendResult(id, await inspectCodex(args));
          return;
        }
        if (action === "wait") {
          if (args.list_jobs === true) {
            sendResult(id, formatJobListResponse());
            return;
          }
          const job = resolveJobByArgs(args);
          const waitSeconds = args.wait_seconds ?? DEFAULT_WAIT_SECONDS;
          const { cancelledByClient } = await waitForJobWindow(
            id,
            job,
            waitSeconds,
            progressToken,
            false
          );
          if (!cancelledByClient) {
            sendResult(id, formatJobResponse(job));
          }
          return;
        }

        if (action === "cancel") {
          const job = resolveJobByArgs(args);
          if (job.status === "running") {
            await job.cancel("Explicit codex_app_cancel request", "cancel");
          }
          if (job.status === "completed" && !job.notices.includes(COMPLETED_CANCEL_NOTICE)) job.notices.push(COMPLETED_CANCEL_NOTICE);
          sendResult(id, formatJobResponse(job, { forCancel: true }));
          return;
        }

        // Only reuse a job when all execution arguments match.
        args = normalizeLaunchArgs(args);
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
              false,
              { cancelJobOnAbort: false }
            );
            if (!cancelledByClient) {
              sendResult(id, formatJobResponse(existing));
            }
            return;
          }
        }

        const active = occupiedJobs();
        if (active.length >= MAX_CONCURRENT_TASKS) {
          const runningIds = active
            .map(j => `${j.jobId}${j.threadId ? ` (thread=${j.threadId})` : ""}${reapingJobs.has(j.jobId) ? " (awaiting child exit)" : ""}`)
            .join(", ");
          sendResult(id, {
            isError: true,
            content: [
              {
                type: "text",
                text: `All ${MAX_CONCURRENT_TASKS} job slots are occupied: ${runningIds}. Retry after a job finishes or its child exits.`,
              },
            ],
          });
          return;
        }

        checkImageFiles(args.images);
        const job = createCodexAppJob(action, args, fingerprint);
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
          sendResult(id, formatJobResponse(job));
        }
      } catch (err) {
        sendResult(id, {
          isError: true,
          content: [
            {
              type: "text",
              text: err instanceof Error ? err.message : String(err),
            },
          ],
        });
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
} else if (args.includes("--doctor") && args.every(arg => ["--doctor", "--json"].includes(arg))) {
  const report = await doctor();
  console.log(args.includes("--json") ? JSON.stringify(report, null, 2) : formatDiagnostics(report));
  process.exitCode = report.ok ? 0 : 1;
} else {
  console.error(usage);
  process.exitCode = 1;
}
