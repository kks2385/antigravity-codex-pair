import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

export const pluginName = "codex-pair";
export const pluginData = path.resolve(process.env.PLUGIN_DATA ||
  path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", pluginName));
export const liveSidecarFile = path.resolve(process.env.CODEX_BRIDGE_LIVE_SIDECAR_FILE ||
  path.join(pluginData, "live-sidecar.json"));
export const liveSidecarLink = "sidecar://" + pluginName + "/live/";
export const daemonFile = path.resolve(process.env.CODEX_BRIDGE_REVERSE_DAEMON_FILE ||
  path.join(pluginData, "reverse-daemon.json"));
export const conversationFile = path.join(path.dirname(daemonFile), "reverse-conversations.json");

// Only pass bridge-built Codex links. The entire URL is one argument, never a shell command.
export async function launchCodexUrl(url, timeout = 8000) {
  const stub = process.env.CODEX_BRIDGE_OPENER_JS;
  const [exe, ...args] = stub ? [process.execPath, path.resolve(stub), url]
    : process.platform === "win32"
      ? [path.join(process.env.SystemRoot, "System32", "rundll32.exe"), "url.dll,FileProtocolHandler", url]
      : [process.platform === "darwin" ? "/usr/bin/open" : "xdg-open", url];
  await promisify(execFile)(exe, args, { windowsHide: true, timeout, maxBuffer: 32768 });
}

export function dataPath(override, filename, fallback, dir = process.env.PLUGIN_DATA) {
  if (override) return path.resolve(override);
  if (dir) return path.resolve(dir, filename);
  return fileURLToPath(new URL("../" + fallback, import.meta.url));
}

export const preferencesFile = dir =>
  dataPath(process.env.CODEX_BRIDGE_PREFERENCES_FILE, "preferences.json", ".bridge-preferences.json", dir);

export function interfacePreferences(advanced) {
  const { ui_language, live_order } = advanced ?? {};
  return {
    ui_language: ["zh-CN", "en"].includes(ui_language) ? ui_language : null,
    live_order: live_order === "newest_first" ? live_order : "chronological",
  };
}

const STATE_LOCK_STALE_MS = 5000;
const STATE_LOCK_WAIT_MS = 400;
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

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

// A force-stopped sidecar may leave its registration behind, even after PID reuse.
export async function isLiveSidecarRunning() {
  try {
    const stat = fs.lstatSync(liveSidecarFile);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096) return false;
    const { pid, port, instance_id, started_at } = readJson(liveSidecarFile);
    const now = Date.now();
    if (!Number.isInteger(port) || port < 1 || port > 65535 ||
        typeof instance_id !== "string" || !instance_id.trim() ||
        !Number.isFinite(started_at) || started_at < now - os.uptime() * 1000 - 60_000 ||
        started_at > now + 60_000 || !isPidAlive(pid)) return false;
    const response = await fetch(`http://127.0.0.1:${port}/healthz`, {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(250),
    });
    if (!response.ok) return false;
    const data = await response.json();
    return data?.ok === true && data.instance_id === instance_id;
  } catch { return false; }
}

export function retryBusy(operation) {
  for (let attempt = 0; ; attempt++) {
    try {
      return operation();
    } catch (err) {
      if (attempt >= 5 || !["EPERM", "EBUSY"].includes(err.code)) throw err;
      sleepSyncMs(5 * 2 ** attempt);
    }
  }
}

export function removeFile(file) {
  try {
    retryBusy(() => fs.unlinkSync(file));
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
}

export function acquireFileLock(lock, token) {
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
export function updateJsonFile(file, update) {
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


export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (err) {
    if (err.code === "ENOENT" && arguments.length > 1) return fallback;
    throw err;
  }
}

export function lease(file) {
  const token = process.pid + ":" + crypto.randomUUID();
  acquireFileLock(file, token);
  return () => {
    if (fs.readFileSync(file, "utf8") !== token) throw new Error("Lock ownership changed.");
    removeFile(file);
  };
}

export function result(data, message = JSON.stringify(data, null, 2), error = false) {
  return { content: [{ type: "text", text: message }], structuredContent: data, ...(error ? { isError: true } : {}) };
}
