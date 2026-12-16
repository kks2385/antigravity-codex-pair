import path from "node:path";
import { pluginData, readJson, updateJsonFile, isPidAlive } from "./common.mjs";

const file = path.join(pluginData, "jobs-snapshot.json");
const limit = 128;
const active = row => ["running", "starting"].includes(row.status);
const order = (a, b) => Number(active(b)) - Number(active(a)) || b.started_at - a.started_at;

// Allowlist: never spread the full job, request, notices, usage or reply onto disk.
function summary(row) {
  const { owner_pid, job_id, mode, phase, status, started_at, elapsed_seconds, expires_at,
    thread_id, turn_id, draft_id, ephemeral, deep_link, archive_status } = row;
  return { owner_pid, job_id, mode, phase, status, started_at, elapsed_seconds, expires_at,
    thread_id, turn_id, draft_id, ephemeral, deep_link, archive_status,
    title: typeof row.title === "string" ? row.title.slice(0, 120) : null,
    activity: typeof row.activity === "string" ? row.activity.slice(0, 200) : "" };
}

function peers() {
  const now = Date.now();
  const alive = new Map();
  let rows;
  try { rows = readJson(file, null)?.jobs; }
  catch (err) { if (err instanceof SyntaxError) return []; throw err; }
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, limit).filter(row => {
    const pid = row?.owner_pid;
    if (!pid || pid === process.pid || !(row.expires_at > now)) return false;
    if (!alive.has(pid)) alive.set(pid, isPidAlive(pid));
    return alive.get(pid);
  }).map(summary);
}

// Each writer replaces only its own rows while holding the shared file lock.
// Reads filter expired/crashed owners immediately. The next write reclaims their space.
export function jobFeed(localRows) {
  let timer, lastWrite = 0, closed = false, started = false;
  function list() {
    let other = [];
    try { other = peers(); } catch { /* A damaged cache cannot block local controls. */ }
    return [...localRows(), ...other].sort(order).slice(0, limit).map(row => ({
      ...row, local: row.owner_pid === process.pid,
      elapsed_seconds: active(row) ? Math.max(0, Math.floor((Date.now() - row.started_at) / 1000)) : row.elapsed_seconds,
    }));
  }
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    lastWrite = Date.now();
    try {
      updateJsonFile(file, () => {
        const own = closed ? [] : localRows().map(summary);
        const jobs = [...own, ...peers()].sort(order).slice(0, limit);
        return jobs.length ? { version: 1, jobs } : null;
      });
    } catch {
      // Progress is best-effort. A temporary lock or write failure must never fail a turn.
      if (!closed) timer = setTimeout(flush, 3000).unref();
    }
  }
  function publish(immediate = false) {
    if (closed) return;
    started = true;
    const delay = 1000 - (Date.now() - lastWrite);
    if (immediate || delay <= 0) flush();
    else timer ??= setTimeout(flush, delay).unref();
  }
  function close() {
    closed = true;
    if (started) flush();
  }
  return { list, publish, close };
}
