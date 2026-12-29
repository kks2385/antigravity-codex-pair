import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isPidAlive, pluginData, readJson, retryBusy, updateJsonFile } from "./common.mjs";

export const keepDurations = ["off", "5m", "10m", "15m", "30m"];
export const otherWindowMessage = "Another Antigravity window is keeping this session open. Release it in that window, then retry here.";

function codexHome() {
  let home = path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"));
  try { home = fs.realpathSync.native(home); } catch { /* The CLI may create it later. */ }
  return process.platform === "win32" ? home.toLowerCase() : home;
}

// The registry is advisory. Only the process with the original child handle can release it.
function registry(file) {
  const home = codexHome();
  const instance = crypto.randomUUID();
  function live() {
    const rows = retryBusy(() => readJson(file, { sessions: [] })).sessions;
    if (!Array.isArray(rows)) throw new Error("Invalid session list.");
    return rows.filter(r => Number.isFinite(r?.expires_at) && r.expires_at > Date.now() &&
      typeof r.thread_id === "string" && typeof r.hold_id === "string" && isPidAlive(r.owner_pid));
  }
  function peer(threadId) {
    return live().filter(r => r.codex_home === home && r.owner_instance_id !== instance &&
      (!threadId || r.thread_id === threadId)).sort((a, b) => b.updated_at - a.updated_at)[0];
  }
  function register(row, eligible) {
    return updateJsonFile(file, () => {
      const rows = live().filter(r => r.owner_instance_id !== instance);
      if (rows.some(r => r.codex_home === home && r.thread_id === row.thread_id) || !eligible()) return;
      rows.push({ ...row, owner_pid: process.pid, owner_instance_id: instance, codex_home: home });
      return { version: 1, sessions: rows };
    });
  }
  function remove(id) {
    try {
      updateJsonFile(file, () => {
        const sessions = live().filter(r => r.owner_instance_id !== instance || r.hold_id !== id);
        return sessions.length ? { version: 1, sessions } : null;
      });
    } catch { /* Other readers also discard expired or dead owners. */ }
  }
  return { peer, register, remove };
}

async function idleSession(request, threadId) {
  const call = (method, params) => request(method, params, 1500);
  async function onlyThisThread() {
    let cursor, found = false;
    do {
      const page = await call("thread/loaded/list", { limit: 2, ...(cursor && { cursor }) });
      if (!Array.isArray(page.data)) return false;
      for (const id of page.data) {
        if (found || id !== threadId) return false;
        found = true;
      }
      cursor = page.nextCursor;
      if (cursor != null && (!page.data.length || typeof cursor !== "string" || !cursor)) return false;
    } while (cursor);
    return found;
  }
  const [single, read, queue, goal, terminals] = await Promise.all([
    onlyThisThread(),
    call("thread/read", { threadId, includeTurns: false }),
    call("thread/queue/list", { threadId, limit: 1 }),
    call("thread/goal/get", { threadId }),
    call("thread/backgroundTerminals/list", { threadId, limit: 1 }),
  ]);
  const empty = page => Array.isArray(page?.data) && !page.data.length && page.nextCursor == null;
  const thread = read?.thread;
  return single && thread?.id === threadId && thread.ephemeral === false && thread.archivedAt == null &&
    thread.status?.type === "idle" && empty(queue) && empty(terminals) &&
    (goal?.goal === null || ["paused", "blocked", "usageLimited", "budgetLimited", "complete"].includes(goal?.goal?.status));
}

export function createSessionHold({ setting, load, file = path.join(pluginData, "held-sessions.json") }) {
  const records = registry(file);
  let current, sequence = 0, latest = 0, pending = Promise.resolve();

  function local(threadId) {
    return current?.row.thread_id === threadId ? current : null;
  }
  function snapshot() {
    try {
      const row = current?.row ?? records.peer();
      if (!row) return null;
      const { thread_id, hold_id, title, expires_at } = row;
      return { local: !!current, thread_id, hold_id, title, deep_link: "codex://threads/" + encodeURIComponent(thread_id),
        expires_at, remaining_seconds: Math.max(0, Math.ceil((expires_at - Date.now()) / 1000)) };
    } catch { return null; }
  }
  function receipt(id) {
    if (!id || current?.row.hold_id !== id || current.releasePromise || current.row.expires_at <= Date.now()) return;
    return { session_held: true, hold_id: id, hold_expires_at: current.row.expires_at };
  }
  function closed(id) {
    if (!id || current?.row.hold_id !== id) return;
    clearTimeout(current.timer);
    clearInterval(current.check);
    current = null;
    records.remove(id);
  }
  function release(threadId, id) {
    const slot = local(threadId);
    if (!slot || (id !== undefined && id !== slot.row.hold_id)) {
      return Promise.resolve({ status: "not_held", thread_id: threadId, released: false });
    }
    const target = { thread_id: threadId, hold_id: slot.row.hold_id };
    slot.releasePromise ??= slot.close().then(result => {
      if (result?.stillAlive !== false) return { ...target, status: "busy", released: false };
      closed(target.hold_id);
      return { ...target, status: "released", released: true };
    }).catch(() => ({ ...target, status: "busy", released: false }));
    return slot.releasePromise;
  }
  const releaseCurrent = () => current && release(current.row.thread_id, current.row.hold_id);
  async function handOver(threadId) {
    const slot = local(threadId);
    return !slot || (await release(threadId, slot.row.hold_id)).released;
  }

  // Start observing synchronously on turn/completed, before any finalization RPC.
  function watch({ job, output, request, close, canKeep, warn }) {
    const threadId = job.threadId;
    const order = ++sequence;
    let unsafe = false, holdId;
    function disconnect() {
      unsafe = true;
      if (holdId) void release(threadId, holdId);
      else void close();
    }
    output.once("end", disconnect);
    output.once("close", disconnect);
    function stop(reason, defer = false) {
      if (reason && (!unsafe || !defer)) warn(reason);
      unsafe = true;
      // Codex can send status/queue changes and turn/started in the same chunk.
      // Allow the interrupt to be written before ending stdin.
      if (defer) setImmediate(disconnect);
      else disconnect();
    }
    function observe(method, params, tid, turnId) {
      if (method === "turn/started" && (turnId !== job.turnId || (tid && tid !== threadId))) {
        if (turnId) void request("turn/interrupt", { threadId: tid || threadId, turnId }, 1000).catch(() => {});
        stop("Codex started another turn after completion. Check the conversation before retrying.");
      } else if (!tid || tid === threadId) {
        if (method === "thread/queue/changed") stop("Queued messages changed. Check the conversation before retrying.", true);
        if (method === "thread/status/changed" && params?.status?.type === "active") stop("Codex became active again. Check the conversation before retrying.", true);
        if (method === "thread/closed") stop();
      }
    }
    function eligible() {
      if (unsafe || !canKeep() || order < latest) return false;
      const state = load();
      return !Object.hasOwn(state.draftThreads, threadId) && !state.pendingArchive.some(e => e.threadId === threadId);
    }
    async function install() {
      if (!eligible() || setting() === "off") return false;
      if (current && !(await releaseCurrent()).released) return false;
      const duration = setting();
      if (!keepDurations.includes(duration) || duration === "off") return false;
      const updated_at = Date.now();
      const row = { hold_id: crypto.randomUUID(), thread_id: threadId, title: (job.title || job.requestedTitle || "").slice(0, 120),
        deep_link: "codex://threads/" + encodeURIComponent(threadId), updated_at,
        expires_at: updated_at + parseInt(duration, 10) * 60_000 };
      if (!records.register(row, eligible)) return false;
      latest = order;
      holdId = row.hold_id;
      const expire = () => void release(threadId, holdId);
      current = { row, close, timer: setTimeout(expire, row.expires_at - Date.now()).unref(),
        // Preferences are shared with other Antigravity windows.
        check: setInterval(() => {
          try { if (setting() === "off") expire(); } catch { expire(); }
        }, 5000).unref() };
      return true;
    }
    async function keep() {
      try {
        if (!eligible() || !await idleSession(request, threadId)) return;
        // Serialize replacements, even when two jobs complete in the same event loop turn.
        const accepted = pending.then(install);
        pending = accepted.catch(() => {});
        if (await accepted) return holdId;
      } catch { /* An older server or unavailable registry must not fail a completed job. */ }
    }
    return { keep, observe, stop, closed: () => closed(holdId) };
  }

  const isHeld = threadId => !!(local(threadId) || records.peer(threadId));
  // Publishing a hold checks pendingArchive under this same lock. Keep the
  // reciprocal check and archive insertion together, without awaiting any RPC.
  function ifUnheld(threadId, write) {
    let allowed = false;
    updateJsonFile(file, () => {
      if (isHeld(threadId)) return;
      write();
      allowed = true;
    });
    return allowed;
  }
  return { watch, snapshot, receipt, release, releaseCurrent, handOver, peer: records.peer, isHeld, ifUnheld };
}
