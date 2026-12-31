import { displayAsyncQuestion } from "./user-input.mjs";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { interfacePreferences, isPidAlive, pluginData, pluginName as draftOwner, preferencesFile, readJson, removeFile, updateJsonFile } from "./common.mjs";
import { desktopDataDir } from "./reverse-transcript.mjs";
import { createProgressTracker, planProgress, progressSnapshot } from "./progress.mjs";
import { defaultSnapshotBudget, forgetImageMap, imageFromView, readMappedImage, saveImageMap, validImageId,
  workspaceFileUri } from "./live-images.mjs";

const lifetime = 3 * 24 * 60 * 60_000;
const maxTraces = 20;
const maxText = 800;
const limits = { prompt: 4000, steer: 1600, agentMessage: 200_000 };
const eventLimit = 500;
const eventBudget = 4 * 1024 * 1024;
const patchLimit = 64 * 1024;
const transcriptTailLimit = 512 * 1024;
const transcriptScanLimit = 8 * 1024 * 1024;
const validId = id => typeof id === "string" && /^[\w-]{1,128}$/.test(id);
const validConvId = id => typeof id === "string" &&
  (/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) || /^v1(?:\/[\w-]{1,160}){3}$/.test(id));
const active = row => row.status === "running" || row.status === "starting";
const recentFirst = (a, b) => (b.started_at || 0) - (a.started_at || 0) || a.job_id.localeCompare(b.job_id);
const types = new Set(["reasoning", "commandExecution", "fileChange", "agentMessage", "plan", "exitedReviewMode"]);
const messagePhases = new Set(["commentary", "partial_answer", "final_answer"]);
export const liveDeltas = new Map([
  ["item/agentMessage/delta", "agentMessage"],
  ["item/reasoning/summaryTextDelta", "reasoning"],
  ["item/plan/delta", "plan"],
  ["item/commandExecution/outputDelta", "commandExecution"],
  ["item/fileChange/outputDelta", "fileChange"],
]);

// Count code points, even when the source is a multi-megabyte completed item.
function prefix(value, limit) {
  if (value.length <= limit) return value;
  return Array.from(value.slice(0, 2 * limit)).slice(0, limit).join("");
}

// Count only the incoming fragment. A complete item or a budget cut resets the counters.
function measurePrefix(value, limit, budget = Infinity) {
  let chars = 0, bytes = 0, end = 0;
  while (end < value.length && chars < limit) {
    const cp = value.codePointAt(end);
    const size = cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
    if (bytes + size > budget) break;
    bytes += size;
    end += cp < 65536 ? 1 : 2;
    chars++;
  }
  return { chars, bytes, end };
}

// Match whole paths before deciding which components may be shown. Delimited
// paths can contain spaces, and a streamed code span may still be open.
const windowsRoot = /^(?:[a-z]:[\\/]|[\\/]{2})/i;
const privateImages = /(?:^|[\\/])live-images[\\/]/i;
// A punctuation mark inside a name (O'Connor, repo,backup) must not
// terminate the match at a workspace prefix and expose the suffix.
const punctuation = String.raw`[',:;](?![a-z]:)(?=[^\s\x60\\/"'<>|:,，。；;])`;
const part = String.raw`(?:[^\s\x60\\/"'<>|:,，。；;]|${punctuation})`;
const word = String.raw`(?:[^\s\x60\\/"'<>|:,，。；;.]|${punctuation})`;
const bareName = String.raw`(?:${part}+(?: ${part}+)*[\\/]+)*(?:(?:${word}+ ){1,5}${part}+\.[\w-]+|${part}*)`;
const localPath = new RegExp([
  // Keep the matching quotes outside the replacement, including Markdown.
  String.raw`(?<=\x60)(?:[a-z]:[\\/]|\\\\|\/(?=[^\s\x60])|file:\/\/)[^\x60\r\n]*`,
  String.raw`(["'])(?:[a-z]:[\\/]|\\\\|\/(?=[^\s"'])|file:\/\/)(?:(?!\1)[^\r\n\x60])*\1`,
  String.raw`\bfile:\/\/(?:\/*[a-z]:)?[\\/]*${bareName}`,
  String.raw`[\\/]{2}[?.][\\/](?:[a-z]:[\\/])?${bareName}`,
  String.raw`(?:[a-z]:[\\/]+|[\\/]{2,})${bareName}`,
  // Restrict leading slashes to token boundaries. Keep fractions, dates,
  // relative names and ordinary prose such as "甲/乙、/丙" intact.
  String.raw`(?<![\p{L}\p{N}_./\\<>)\]}-])\/(?=${part}+(?:\/| [^/\s]+\/)|[a-z]{2,}\b|\.[\w-])${bareName}`,
].join("|"), "giu");

function displayPath(raw, cwd) {
  if (!cwd || /^file:\/\//i.test(raw) || /[\0\r\n]/.test(raw) || privateImages.test(raw)) return "[path]";
  const windows = windowsRoot.test(raw);
  const paths = windows ? path.win32 : path.posix;
  if (windows !== windowsRoot.test(cwd) || !paths.isAbsolute(cwd) ||
      (windows && (/^[\\/]{2}[?.][\\/]/.test(raw) || /^[\\/]{2}[?.][\\/]/.test(cwd)))) return "[path]";
  if (!windows && raw.includes("\\")) return "[path]";
  const base = paths.normalize(cwd);
  // A drive, share or filesystem root is too broad to disclose descendants.
  if (base === paths.parse(base).root) return "[path]";
  const relative = paths.relative(base, raw);
  if (!relative) return ".";
  if (paths.isAbsolute(relative) || /^(?:\.\.(?:[\\/]|$)|[a-z]:)/i.test(relative)) return "[path]";
  return "." + paths.sep + relative;
}

function redact(text, hidden = [], cwd) {
  text = text.replace(/\x1b\[[0-9;]*[a-z]/gi, "")
    .replace(/-----BEGIN [^\r\n]*?PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n]*?PRIVATE KEY-----|$)/gi, "[redacted]")
    .replace(/\b(?:set-)?cookie["']?[ \t]*:[^\r\n]*/gi, "[redacted]")
    .replace(/\b(?:proxy-)?authorization["']?[ \t]*[:=][ \t]*["']?(?:bearer|basic|token)[ \t]+[^\s"',;]+/gi, "[redacted]")
    .replace(/\bbearer[ \t]+[^\s"',;]+|\b\w+:\/\/[^\s/]+@/gi, "[redacted]")
    .replace(/(?<![\w-])[\w-]*(?:token|password|passwd|secret|api[_-]?key|request[_-]?key|authorization|cookie)["']?[ \t]*[:=][ \t]*(?:"(?:\\.|[^"\\\r\n])*"?|'(?:\\.|[^'\\\r\n])*'?|[^\s,;]+)/gi, "[redacted]")
    .replace(/\b(?:(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{10,}|(?:AKIA|ASIA)[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/g, "[redacted]");
  for (const secret of hidden) {
    if (secret.length >= 6) text = text.replaceAll(secret, "[redacted]");
    else {
      const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      text = text.replace(new RegExp("(?<![\\p{L}\\p{N}_])" + escaped + "(?![\\p{L}\\p{N}_])", "gu"), "[redacted]");
    }
  }
  return text.split(/(https?:\/\/[^\s\x60"'<>\\，。；]+)/i).map((segment, i) => {
    if (i % 2) return segment;
    // Also mask relative snapshot paths printed without a drive or root.
    return segment.replace(localPath, (raw, quote, at) => {
      if (quote) return quote + displayPath(raw.slice(1, -1), cwd) + quote;
      if (at && /[\w./\\-]/.test(segment[at - 1])) return "[path]";
      // Do not consume the closing delimiter of a Markdown link or a
      // parenthesized path. A balanced "(x86)" remains part of the name.
      if (raw.endsWith(")") && !raw.includes("(") && segment[at - 1] !== "\x60") {
        return displayPath(raw.slice(0, -1), cwd) + ")";
      }
      return displayPath(raw, cwd);
    }).replace(/(?<![\w-])live-images[\\/][^\s\x60"'<>|]*/gi, "[path]");
  }).join("");
}

function imageName(name, clean = redact) {
  const basename = typeof name === "string" ? path.win32.basename(name) : "";
  return prefix(clean(basename).replace(/[\x00-\x1f\x7f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ""), 160);
}

function secrets(privateValues) {
  const hidden = new Set();
  function protect(value) {
    if (typeof value !== "string" || !value.trim()) return;
    hidden.add(value.trim());
    hidden.add(JSON.stringify(value.trim()).slice(1, -1));
  }
  privateValues.forEach(protect);
  for (const [key, value] of Object.entries(process.env)) {
    if (/(?:TOKEN|SECRET|PASSWORD|API_KEY|CREDENTIAL)/i.test(key) && value.length >= 6) protect(value);
  }
  return { hidden, protect };
}

// Paths reported by fileChange may use either separator. Never resolve against the sidecar's cwd.
function relativeFile(name, cwd) {
  if (typeof name !== "string" || !name || /[\0\r\n]/.test(name)) return;
  const paths = path.win32.isAbsolute(name) && !name.startsWith("/") ? path.win32 : path.posix;
  if (paths.isAbsolute(name)) {
    if (!cwd || !paths.isAbsolute(cwd)) return;
    name = paths.relative(cwd, name);
  }
  const rel = path.posix.normalize(name.replaceAll("\\", "/"));
  if (rel !== "." && rel.length <= maxText && !/^(?:\.\.(?:\/|$)|\/|[a-z]:)/i.test(rel)) return rel;
}

function entries(dir) {
  try {
    if (fs.lstatSync(dir).isDirectory()) return fs.readdirSync(dir, { withFileTypes: true });
  } catch { /* Missing or being discarded. */ }
  return [];
}

function readRecord(file) {
  try {
    const stat = fs.lstatSync(file);
    if (stat.isFile() && stat.nlink === 1) return readJson(file);
  } catch { /* A stale or incomplete cache entry is not a job. */ }
}

// Retain only metadata for the list and at most one selected task's body.
const summaries = new Map();
let selectedTrace;
function traces(dir, verifyId) {
  const rows = [];
  const present = new Set();
  for (const entry of entries(dir)) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const id = entry.name.slice(0, -5);
    if (!validId(id)) continue;
    const file = path.join(dir, entry.name);
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1) continue;
      let cached = summaries.get(file);
      // In-place rewrites of an archive can share both size and timestamps on
      // Windows. Recheck the requested archive before trusting its access or
      // retention fields. The list and running polls keep their normal cache.
      const verifyArchive = id === verifyId && cached && !active(cached.summary);
      if (!cached || verifyArchive || ["ino", "dev", "size", "mtimeMs"].some(k => stat[k] !== cached.stat[k])) {
        const row = readRecord(file);
        if (row?.job_id !== id) continue;
        const { job_id, thread_id, conversation_id, title, mode, status, phase, owner_pid, ephemeral,
          started_at, finished_at, updated_at, cwd_name, draft_id } = row;
        const previous = cached?.summary.started_at === started_at ? cached : undefined;
        cached = { stat, monitorId: previous?.monitorId,
          summary: { job_id, thread_id, conversation_id, title, mode, status, phase, owner_pid, ephemeral,
          started_at, finished_at, updated_at, cwd_name, draft_id } };
        summaries.set(file, cached);
        if (id === verifyId && !excluded(row)) selectedTrace = { file, entry: cached, body: row };
      }
      present.add(file);
      rows.push(cached.summary);
    } catch { /* A concurrent writer may have replaced or removed the file. */ }
  }
  for (const file of summaries.keys()) if (!present.has(file)) summaries.delete(file);
  if (selectedTrace && summaries.get(selectedTrace.file) !== selectedTrace.entry) selectedTrace = undefined;
  return rows;
}

function traceBody(dir, id) {
  const file = path.join(dir, id + ".json"), entry = summaries.get(file);
  if (!entry) return;
  if (selectedTrace?.entry === entry) return selectedTrace.body;
  const body = readRecord(file);
  if (body?.job_id !== id || excluded(body)) return;
  selectedTrace = { file, entry, body };
  return body;
}

const endedAt = row => row.finished_at ?? row.updated_at ?? row.started_at ?? 0;
const excluded = row => !!row?.ephemeral || row?.status === "history_changed";
const abandoned = row => active(row) && row.owner_pid && !isPidAlive(row.owner_pid);

// Only the bridge passes a removal callback. Sidecar reads obey the same limits without writing.
function retainedRows(pluginDataDir, { discard, verifyId } = {}) {
  const dir = path.join(pluginDataDir, "live"), now = Date.now();
  const jobs = readRecord(path.join(pluginDataDir, "jobs-snapshot.json"))?.jobs;
  const feed = new Map(), rows = new Map();
  for (const row of Array.isArray(jobs) ? jobs : []) {
    if (validId(row?.job_id) && !(row.expires_at <= now)) feed.set(row.job_id, row);
  }
  const candidates = traces(dir, verifyId).map(trace => {
    const row = feed.get(trace.job_id);
    feed.delete(trace.job_id);
    if (!row || excluded(trace)) return trace;
    const status = !active(row) || trace.status === "starting" ? row.status : trace.status;
    const phase = active(row) && trace.phase === "finalizing" ? trace.phase : row.phase ?? trace.phase;
    return { ...trace, status, ephemeral: row.ephemeral, thread_id: trace.thread_id || row.thread_id,
      title: trace.title || row.title, phase, elapsed_seconds: row.elapsed_seconds };
  });
  let finished = 0;
  for (const row of candidates.sort((a, b) => endedAt(b) - endedAt(a) || recentFirst(a, b))) {
    if (excluded(row) || abandoned(row) || (!active(row) && (endedAt(row) <= now - lifetime || ++finished > maxTraces))) {
      const file = path.join(dir, row.job_id + ".json");
      summaries.delete(file);
      if (selectedTrace?.file === file) selectedTrace = undefined;
      discard?.(file);
    } else rows.set(row.job_id, row);
  }
  // A new launch may precede its first trace. A feed alone cannot restore history or link a draft.
  for (const row of feed.values()) {
    if (!active(row) || excluded(row) || abandoned(row)) continue;
    const { job_id, thread_id, title, mode, status, phase, started_at } = row;
    rows.set(job_id, { job_id, thread_id, title, mode, status, phase, started_at });
  }
  return rows;
}

export function pruneLiveTraces(pluginDataDir = pluginData) {
  const discard = file => {
    try {
      removeFile(file);
      forgetImageMap(pluginDataDir, path.basename(file, ".json"));
    }
    catch { /* Another bridge may be writing. Retry on the next cleanup. */ }
  };
  const retained = retainedRows(pluginDataDir, { discard });
  // Repair an interrupted two-file write, without touching a new registration
  // that is still waiting for its first public trace.
  const maps = path.join(pluginDataDir, "live-images");
  for (const entry of entries(maps)) {
    const isIndex = entry.isFile() && entry.name.endsWith(".json");
    const id = isIndex ? entry.name.slice(0, -5) : entry.isDirectory() ? entry.name : "";
    if (!id || !validId(id) || retained.has(id)) continue;
    try {
      if (Date.now() - fs.lstatSync(path.join(maps, entry.name)).mtimeMs >= lifetime) forgetImageMap(pluginDataDir, id);
    } catch { /* A concurrent writer may have revoked the index. */ }
  }
}

export function forgetThreadTraces(threadId, pluginDataDir = pluginData) {
  const dir = path.join(pluginDataDir, "live");
  for (const row of traces(dir)) {
    if (row.thread_id === threadId) {
      removeFile(path.join(dir, row.job_id + ".json"));
      forgetImageMap(pluginDataDir, row.job_id);
    }
  }
}

// Keep raw context across fragments and flushes. When the ring wraps inside a
// credential, suppress the rest of the line (or PEM block) before rendering.
function appendOutput(e, delta) {
  const raw = (e.rawOutput || "") + delta;
  const cut = raw.length - 8192;
  if (cut > 0) {
    const head = raw.slice(0, cut);
    const begin = raw.lastIndexOf("-----BEGIN ", cut);
    if (begin >= 0 && /PRIVATE KEY-----/.test(raw.slice(begin, begin + 100))) e.inKey = true;
    if (head.lastIndexOf("-----END ") > begin) e.inKey = false;
    const line = head.lastIndexOf("\n") + 1;
    e.partialLine = line < cut && ((!line && e.partialLine) ||
      /[:=]|bearer |sk-|gh\w_|github_pat_|AKIA|ASIA|eyJ|xox\w-/i.test(raw.slice(line, cut + 16)));
    // Copy the bounded suffix so a small slice cannot retain an entire large stdout buffer.
    e.rawOutput = Buffer.from(raw.slice(cut)).toString();
  } else e.rawOutput = raw;
}

function outputTail(e, clean) {
  let raw = e.rawOutput;
  if (!raw) return;
  if (e.inKey) raw = raw.replace(/^[\s\S]*?(?:-----END [^\r\n]*?PRIVATE KEY-----|$)/i, "[redacted]");
  else if (e.partialLine) raw = raw.replace(/^[^\n]*/, "[redacted]");
  return Array.from(clean(raw)).slice(-maxText).join("");
}

export function createLiveTrace({ pluginDataDir = pluginData, jobId, mode, title, cwd, prompt,
  startedAt = Date.now(), privateValues = [], conversationId, monitorId, ephemeral = false, deferWrite = false,
  imageSnapshotBudget = defaultSnapshotBudget }) {
  if (!validId(jobId)) throw new Error("Invalid live job ID.");
  const file = path.join(pluginDataDir, "live", jobId + ".json");
  let sourceName = cwd ? path.win32.basename(cwd) : undefined;
  const { hidden, protect } = secrets(privateValues);
  const clean = value => typeof value === "string" ? redact(value, hidden, cwd) : "";
  const displayTitle = () => prefix(clean(title), 120);
  const events = new Map(), files = new Set();
  let imagesDirty = false;
  const state = { job_id: jobId, owner_pid: process.pid, mode, status: "starting",
    started_at: startedAt, plan: [], omitted_events: 0 };
  let tracker = createProgressTracker(), terminalProgress;
  function progress(phase = state.phase, now = Date.now()) {
    if (ephemeral) return;
    if (terminalProgress) return { ...terminalProgress };
    const snapshot = progressSnapshot(tracker.state, { status: state.status, phase, startedAt,
      now: state.finished_at ?? now, quietSince: tracker.quietSince() });
    snapshot.plan_current = prefix(clean(snapshot.plan_current), maxText);
    return snapshot;
  }
  if (validConvId(conversationId)) state.conversation_id = conversationId;
  // Private correlation for a restored MCP view. Never included in a Live
  // snapshot, image record or job feed.
  if (monitorId) state.monitor_id = monitorId;
  let timer, lastWrite = 0, nextCleanup = 0, seq = 0, bytes = 0;

  function visibleText(e) {
    let text = clean(e.text);
    if (e.lookahead) {
      // A credential crossing the cut may only be recognizable with more input.
      // Never publish any of the lookahead or an exposed partial credential.
      const full = clean(e.text + e.lookahead);
      if (!full.startsWith(text)) {
        let i = 0;
        while (i < text.length && text[i] === full[i]) i++;
        text = text.slice(0, i) + "[redacted]";
      }
    }
    return text.replace(/[\uD800-\uDBFF]$/, "");
  }
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (ephemeral) return;
    lastWrite = Date.now();
    try {
      const visible = [], replies = new Map();
      if (imagesDirty) {
        const images = [...events.values()].filter(e => e.image).map(e => e.image);
        imagesDirty = !saveImageMap(pluginDataDir, jobId, images);
      }
      for (const e of events.values()) {
        if (e.image) {
          visible.push({ type: "imageView", seq: e.seq, at: e.at, image_id: e.image.image_id,
            basename: imageName(e.image.file, clean), available: !imagesDirty });
          continue;
        }
        let key;
        if (e.type === "agentMessage") {
          key = e.truncated ? e.fullKey ?? e.seq : e.text.trim();
          const previous = replies.get(key);
          if (previous && (e.review || previous.review)) {
            // Merge only the snapshot. A streamed duplicate can still change.
            previous.review = true;
            previous.phase ??= e.phase;
            continue;
          }
        }
        const limit = limits[e.type] ?? maxText;
        const text = visibleText(e);
        const shown = prefix(text, limit);
        visible.push({
          seq: e.seq, type: e.type, at: e.at, status: e.status, exit_code: e.exit_code,
          phase: e.phase, review: e.review, source: e.source, answer: e.answer && prefix(clean(e.answer), 240),
          text: shown, truncated: e.truncated || shown.length < text.length || undefined,
          truncation_reason: e.truncationReason || (shown.length < text.length ? "length" : undefined),
          output: e.output ?? outputTail(e, clean),
        });
        if (key !== undefined) replies.set(key, visible.at(-1));
      }
      updateJsonFile(file, () => ({
        ...state, updated_at: lastWrite, title: displayTitle(),
        progress: progress(state.phase, lastWrite),
        command_quiet_since: active(state) ? tracker.quietSince() : undefined,
        cwd_name: clean(sourceName), files: [...files], events: visible,
      }));
      if (lastWrite >= nextCleanup || !active(state)) {
        nextCleanup = lastWrite + 60_000;
        pruneLiveTraces(pluginDataDir);
      }
    } catch { /* An unavailable progress cache must not fail the turn. */ }
  }
  function schedule() {
    if (ephemeral) return;
    const wait = lastWrite + 400 - Date.now();
    if (wait <= 0) flush();
    else timer ??= setTimeout(flush, wait).unref();
  }
  function event(id, type) {
    if (!events.has(id)) {
      events.set(id, { id, seq: ++seq, type, at: Date.now(), status: "running", text: "", bytes: 0 });
    }
    return events.get(id);
  }
  function setText(e, value, append = false) {
    if (!value || typeof value !== "string") return;
    if (append && e.truncated) {
      if (e.lookahead.length < 1024) e.lookahead += value.slice(0, 1024 - e.lookahead.length);
      return;
    }
    const limit = limits[e.type] ?? maxText;
    if (e.type === "agentMessage") {
      if (!append) {
        e.text = "";
        e.chars = e.textBytes = 0;
        e.fullKey = undefined;
      }
      // A delta can start with the second half of the previous delta's surrogate pair.
      if (/^[\uDC00-\uDFFF]/.test(value) && /[\uD800-\uDBFF]$/.test(e.text)) {
        value = e.text.slice(-1) + value;
        e.text = e.text.slice(0, -1);
        e.chars--;
        e.textBytes -= 3;
      }
      const part = measurePrefix(value, limit - (e.chars || 0));
      e.chars = (e.chars || 0) + part.chars;
      e.textBytes = (e.textBytes || 0) + part.bytes;
      e.text += value.slice(0, part.end);
      e.lookahead = value.slice(part.end, part.end + 1024);
    } else {
      const raw = append ? e.text + value : value;
      e.text = prefix(raw, limit);
      e.lookahead = raw.slice(e.text.length, e.text.length + 1024);
    }
    e.truncated = !!e.lookahead;
    e.truncationReason = e.truncated ? "length" : undefined;
    // A matching preview alone is insufficient to merge two different long replies.
    if (e.type === "agentMessage" && e.truncated && !append) {
      e.fullKey = createHash("sha256").update(value).digest("base64url");
    }
  }
  function shorten(item, excess) {
    const before = item.bytes;
    if (item.rawOutput) {
      item.bytes -= Buffer.byteLength(item.rawOutput);
      delete item.rawOutput;
    } else {
      const part = measurePrefix(item.text, Infinity, Math.max(4, before - excess));
      item.lookahead = (item.text.slice(part.end, part.end + 1024) + (item.lookahead || "")).slice(0, 1024);
      item.text = item.text.slice(0, part.end);
      if (item.type === "agentMessage") {
        item.chars = part.chars;
        item.textBytes = part.bytes;
      }
      item.bytes = part.bytes;
      item.truncated = true;
      item.truncationReason = "budget";
    }
    bytes -= before - item.bytes;
  }
  function bound(e) {
    bytes -= e.bytes;
    if ((e.type === "reasoning" || e.type === "plan") && !e.text.trim()) {
      if (e.status !== "running" || e.type === "plan") {
        events.delete(e.id);
        return;
      }
      e.text = "";
    }
    if (e.status !== "running" && e.rawOutput !== undefined) {
      e.output = outputTail(e, clean);
      delete e.rawOutput;
    }
    e.bytes = (e.textBytes ?? Buffer.byteLength(e.text)) + Buffer.byteLength(e.output ?? e.rawOutput ?? "") + Buffer.byteLength(e.answer ?? "");
    bytes += e.bytes;
    // Reclaim completed output tails before sacrificing any steps.
    if (bytes > eventBudget) {
      for (const item of events.values()) {
        if (!item.output) continue;
        const size = Buffer.byteLength(item.output);
        bytes -= size;
        item.bytes -= size;
        delete item.output;
        if (bytes <= eventBudget) break;
      }
    }
    // A transient "Thinking…" must not evict the oldest real step at the limit.
    let count = events.size;
    if (count > eventLimit) {
      for (const item of events.values()) {
        if (item.type !== "reasoning" || item.text) continue;
        if (events.size > 2 * eventLimit) events.delete(item.id);
        count--;
      }
    }
    if (count <= eventLimit && bytes <= eventBudget) return;
    let final, review;
    for (const item of events.values()) {
      if (item.phase === "final_answer") final = item;
      if (item.review) review = item;
    }
    const protectedReply = item => item === final || item === review;
    while (count > eventLimit || bytes > eventBudget) {
      let victim, priority = Infinity;
      for (const item of events.values()) {
        if (item.status === "running" || item.type === "prompt" || protectedReply(item)) continue;
        const rank = item.image ? 2 : item.type !== "agentMessage" && item.type !== "steer" ? 0 :
          ["commentary", "partial_answer"].includes(item.phase) ? 1 : 2;
        if (rank < priority) { priority = rank; victim = item; }
        if (!rank) break;
      }
      if (!victim) {
        const other = [...events.values()].find(item => item !== e && item.type !== "prompt" &&
          !protectedReply(item) && (count > eventLimit || item.bytes > 4));
        if (count > eventLimit) {
          victim = protectedReply(e) ? other : e;
          if (!victim) break;
        } else {
          // Preserve every in-flight identity. Make room for the newest final/review
          // by shortening lower priority streams, otherwise stop the growing stream.
          const target = protectedReply(e) || e.bytes <= 4 ? other : e;
          const before = bytes;
          shorten(target ?? e, bytes - eventBudget);
          if (bytes >= before) break;
          continue;
        }
      }
      events.delete(victim.id);
      if (victim.image) imagesDirty = true;
      bytes -= victim.bytes;
      state.event_limit_reached ||= count > eventLimit;
      count--;
      state.omitted_events++;
    }
  }
  function record(method, params) {
    if (!active(state)) return;
    if (method === "turn/plan/updated" && Array.isArray(params.plan)) {
      const plan = params.plan.slice(0, 20).map(item => ({
        step: prefix(clean(item?.step), maxText),
        status: item?.status === "in_progress" ? "inProgress" :
          ["inProgress", "completed"].includes(item?.status) ? item.status : "pending",
      }));
      const { plan_done, plan_total, plan_current } = tracker.state;
      // The detailed plan preview is bounded. Count the entire native plan.
      tracker.observe(method, params);
      if (JSON.stringify(plan) === JSON.stringify(state.plan) && plan_done === tracker.state.plan_done &&
          plan_total === tracker.state.plan_total && plan_current === tracker.state.plan_current) return false;
      state.plan = plan;
      schedule();
      return true;
    }
    if (ephemeral) return;
    tracker.observe(method, params);
    if (method === "turn/completed") {
      for (const item of params.turn?.items ?? []) {
        if (item?.type === "agentMessage" || item?.type === "exitedReviewMode") record("item/completed", { item });
        else if (item?.id && (item.type === "commandExecution" || item.type === "fileChange")) {
          tracker.observe("item/completed", { item });
        }
      }
      return;
    }
    const type = liveDeltas.get(method);
    if (type && typeof params.delta === "string" && params.delta) {
      const e = event(params.itemId ?? type, type);
      if (e.status !== "running") return;
      if (type === "commandExecution" || type === "fileChange") appendOutput(e, params.delta);
      else {
        const newline = type === "reasoning" && params.summaryIndex > e.index;
        e.index = params.summaryIndex;
        setText(e, (newline ? "\n" : "") + params.delta, true);
      }
      bound(e);
      return schedule();
    }
    const item = displayAsyncQuestion(params.item);
    const done = method === "item/completed";
    if ((done || method === "item/started") && (item?.type === "imageView" || item?.type === "ImageView")) {
      if (typeof item.id !== "string" || !item.id) return;
      const prior = events.get(item.id);
      if (prior && !prior.image) return;
      const failed = ["failed", "rejected", "declined", "cancelled", "interrupted"].includes(item.status);
      const usedSnapshots = new Set();
      let usedSnapshotBytes = 0;
      for (const existing of events.values()) {
        const snap = existing.image?.snapshot;
        if (snap && !usedSnapshots.has(existing.image.image_id)) {
          usedSnapshots.add(existing.image.image_id);
          usedSnapshotBytes += snap.size || 0;
        }
      }
      const remainingBudget = Math.max(0, imageSnapshotBudget - usedSnapshotBytes);
      const image = !failed && imageFromView(jobId, item, cwd, {
        root: pluginDataDir, remainingBudget, prior: prior?.image,
      });
      if (!image || (prior && prior.image.image_id !== image.image_id)) {
        if (!prior || !done || (!failed && item.path == null)) return;
        events.delete(item.id);
        bytes -= prior.bytes;
      } else {
        if (prior) return;
        const e = event(item.id, "imageView");
        e.image = image;
        e.status = "completed";
        bound(e);
      }
      imagesDirty = true;
      return schedule();
    }
    if ((!done && method !== "item/started") || !types.has(item?.type)) return;
    const review = item.type === "exitedReviewMode";
    if (review && (typeof item.review !== "string" || !item.review.trim())) return;
    const e = event(item.id ?? item.type, review ? "agentMessage" : item.type);
    if (item.type === "agentMessage" && messagePhases.has(item.phase)) e.phase = item.phase;
    if (done) e.status = item.status === "rejected" ? "declined" :
      ["failed", "declined", "cancelled", "interrupted"].includes(item.status) ? item.status : "completed";
    switch (item.type) {
      case "reasoning":
        if (Array.isArray(item.summary)) {
          const parts = item.summary.map(part => part?.type === "summary_text" ? part.text : part)
            .filter(text => typeof text === "string" && text.trim());
          if (parts.length) setText(e, parts.join("\n"));
        }
        break;
      case "commandExecution":
        setText(e, item.command);
        if (Number.isInteger(item.exitCode)) e.exit_code = item.exitCode;
        break;
      case "fileChange": {
        const names = new Set();
        for (const change of item.changes ?? []) {
          if (names.size === 50) break;
          for (const name of [change.path, change.kind?.move_path, change.kind?.movePath]) {
            const rel = relativeFile(name, cwd);
            if (rel && !privateImages.test(rel) && names.size < 50) names.add(clean(rel));
          }
        }
        if (names.size) {
          e.names = names;
          setText(e, [...names].join("\n"));
        }
        if (e.status === "completed") {
          for (const name of e.names ?? []) if (files.size < 50) files.add(name);
        }
        if (done) delete e.names;
        break;
      }
      case "exitedReviewMode":
        e.review = true;
        setText(e, item.review);
        break;
      default:
        if (typeof item.text === "string" && item.text.trim()) setText(e, item.text);
    }
    if ((item.type === "commandExecution" || item.type === "fileChange") && item.aggregatedOutput) {
      e.rawOutput = "";
      e.inKey = e.partialLine = false;
      appendOutput(e, item.aggregatedOutput);
    }
    bound(e);
    schedule();
  }

  function updateUsage(usage, exact) {
    if (ephemeral || !usage) return;
    const keys = ["inputTokens", "cachedInputTokens", "outputTokens", "reasoningOutputTokens", "totalTokens"];
    state.usage = Object.fromEntries(keys.filter(k => Number.isFinite(usage[k])).map(k => [k, usage[k]]));
    state.usage_exact = exact;
    if (active(state)) schedule();
  }

  if (!ephemeral && typeof prompt === "string" && prompt.trim()) {
    const e = event(Symbol(), "prompt");
    e.at = startedAt;
    e.status = "completed";
    setText(e, prompt.trim());
    bound(e);
  }
  // The app server may still classify a launch as ephemeral before acknowledging its turn.
  if (!deferWrite) flush();
  return {
    record,
    displayTitle,
    progress,
    updateUsage,
    protect(value) {
      protect(value);
      // Unconfirmed steering can mark text private after a command finished.
      for (const e of events.values()) if (e.output) {
        e.output = Array.from(clean(e.output)).slice(-maxText).join("");
        bound(e);
      }
    },
    forget() {
      ephemeral = true;
      clearTimeout(timer);
      events.clear();
      hidden.clear();
      forgetImageMap(pluginDataDir, jobId);
      try { removeFile(file); } catch { /* Expiry still applies if the file is busy. */ }
    },
    start({ workdir, draftId, name, threadId }) {
      cwd = workdir || cwd;
      if (!sourceName && workdir) sourceName = path.win32.basename(workdir);
      title ||= name;
      if (validId(draftId)) state.draft_id = draftId;
      if (typeof threadId === "string" && threadId) state.thread_id = threadId;
      state.status = "running";
      schedule();
    },
    finalizing() {
      if (!active(state) || ephemeral) return;
      state.phase = "finalizing";
      schedule();
    },
    question(sequence, questions, status, entries, waiting) {
      if (!active(state) || ephemeral) return;
      state.phase = waiting ? "waiting_input" : "running";
      for (const [index, q] of questions.entries()) {
        // Numeric group and question indexes only. Never persist RPC IDs or answer tokens.
        const e = event(-((sequence - 1) * 32 + index + 1), "question");
        const entry = entries.find(a => a.question_id === q.id);
        const choices = q.options?.map(o => "• " + o.label + (o.description ? " — " + o.description : "")).join("\n");
        setText(e, clean(choices ? q.question + "\n" + choices : q.question));
        e.status = status;
        e.source = entry?.source;
        e.answer = entry && prefix(clean(entry.values.join(" / ")), 240);
        bound(e);
      }
      flush();
    },
    steered(promptText) {
      if (!active(state) || ephemeral) return;
      const e = event(Symbol(), "steer");
      setText(e, promptText?.trim() || "Steering applied");
      e.status = "completed";
      bound(e);
      schedule();
    },
    finish(status, usage, exact, name) {
      if (!active(state)) return;
      title = name || title;
      state.status = status;
      state.phase = "finished";
      state.finished_at = Date.now();
      for (const e of events.values()) {
        if (e.status !== "running") continue;
        e.status = status === "completed" && e.type !== "agentMessage" ? "interrupted" : status;
        bound(e);
      }
      updateUsage(usage, exact);
      // Keep only the redacted, frozen clock and counts once the masks and
      // the live item identities have been discarded.
      terminalProgress = progress();
      tracker = undefined;
      flush();
      hidden.clear();
      events.clear();
    },
  };
}

// A preview is pinned to the last successful diff, even if that tree was saved earlier.
function readDraft(root, id, withDiff = false) {
  if (!validId(id)) return null;
  const dir = path.join(root, "drafts", id);
  try {
    if (!fs.lstatSync(path.dirname(dir)).isDirectory() || !fs.lstatSync(dir).isDirectory()) return null;
    const meta = readRecord(path.join(dir, "metadata.json"));
    if (meta?.owner !== draftOwner || meta.id !== id) return null;
    const draft = { source_name: redact(path.win32.basename(meta.source || "")), has_diff: false, saved_at: null, snapshot: null };
    // Legacy metadata has no pointer. A missing or invalid explicit pointer never falls back.
    const names = Object.hasOwn(meta, "latest_preview") ? [meta.latest_preview] :
      entries(dir).filter(e => e.isFile() && e.name.endsWith(".patch")).map(e => e.name.slice(0, -6));
    let latest;
    for (const snapshot of names) {
      if (!validId(snapshot)) continue;
      const file = path.join(dir, snapshot + ".patch");
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat?.isFile() && stat.nlink === 1 && (!latest || stat.mtimeMs > latest.stat.mtimeMs)) {
        latest = { file, stat, snapshot };
      }
    }
    if (!latest) return draft;
    draft.snapshot = latest.snapshot;
    draft.saved_at = meta.preview_saved_at ?? latest.stat.mtimeMs;
    draft.has_diff = latest.stat.size > 0;
    if (!withDiff || !draft.has_diff) return draft;
    const fd = fs.openSync(latest.file, "r");
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== latest.stat.ino || stat.dev !== latest.stat.dev) return null;
      const buffer = Buffer.alloc(Math.min(stat.size, patchLimit));
      const length = fs.readSync(fd, buffer);
      draft.truncated = stat.size > length;
      const text = new TextDecoder().decode(buffer.subarray(0, length), { stream: draft.truncated });
      const bytes = Buffer.from(redact(text, secrets([]).hidden));
      draft.diff = new TextDecoder().decode(bytes.subarray(0, patchLimit), { stream: bytes.length > patchLimit });
      draft.truncated ||= bytes.length > patchLimit;
      return draft;
    } finally { fs.closeSync(fd); }
  } catch { return null; } // A draft can disappear while the pane is open.
}

const liveTools = new Set(["codex_app_start", "codex_app_continue", "codex_app_review", "codex_app_wait", "codex_app_control"]);
const liveServers = new Set(["codex-pair_codex-app", "antigravity-codex-pair_codex-app", "antigravity-codex-bridge_codex-app"]);
const bindings = new Map();

function parseObject(value) {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
}

// Compact transcripts JSON-encode each argument separately. Full logs already
// contain native values. Decode only fields belonging to the tool protocol.
const scalar = value => typeof value === "string" && value.startsWith('"') ? parseObject(value) : value;
function liveCall(name, value) {
  const args = parseObject(value);
  const wrapped = name === "call_mcp_tool";
  const tool = wrapped ? scalar(args?.ToolName) : name;
  if (!liveTools.has(tool)) return;
  const server = scalar(args?.ServerName);
  if ((wrapped || server !== undefined) && !liveServers.has(server)) return;
  // A long launch prompt can truncate Arguments. The tool and server remain
  // independently verifiable, but no value may be recovered from the fragment.
  const params = wrapped ? parseObject(args.Arguments ?? args.ToolArguments ?? args.arguments) : args;
  return { tool, server, job: scalar(params?.job_id), thread: scalar(params?.thread_id) };
}

const timeHeader = /^(?:Created At: \d{4}-\d\d-\d\dT[\d:.+Z-]+\r?\nCompleted At: \d{4}-\d\d-\d\dT[\d:.+Z-]+\r?\n){1,2}(?:Duration: [^\r\n]*\r?\n)?/;
const receipt = /^(?:deep_link: codex:\/\/threads\/([\w-]+)\r?\n)?(?:draft_id: [^\r\n]*\r?\n)?(?:archive_status: [^\r\n]*\r?\n)?job_id: ([\w-]+)(?:\r?\n|$)(?:thread_id: ([\w-]+)(?:\r?\n|$))?(?:turn_id: [\w-]+\r?\n)?(?:live_link: sidecar:\/\/codex-pair\/live\/\r?\n)?(?:forked_from: ([\w-]+)(?:\r?\n|$))?/;
const background = /^Created At: \d{4}-\d\d-\d\dT[\d:.+Z-]+\r?\nTool is running as a background task with task id: ([\w/-]+)\/task-(\d+)\r?\nTask Description: Called tool "call_mcp_tool" with arguments (\{[^\r\n]*\})(?:\r?\n|$)/;

function matchTranscript(lines, conversationId, accept) {
  const calls = new Map(), steps = new Map();
  let single;
  function result(value) {
    const parsed = parseObject(value);
    const data = parsed?.structuredContent ?? parsed?.structured_content ?? parsed;
    if (data?.status !== "busy") accept(data?.job_id, data?.thread_id);
  }
  for (const line of lines) {
    const entry = parseObject(line);
    // The host assigns a result step to every tool, including shell calls.
    // Completion order can differ even across batches. Without step numbers
    // only a single call immediately followed by its result is unambiguous.
    const pending = steps.get(entry?.step_index) ?? single;
    steps.delete(entry?.step_index);
    single = undefined;
    if (entry?.type === "PLANNER_RESPONSE") {
      if ((entry.source && entry.source !== "MODEL") || !Array.isArray(entry.tool_calls)) continue;
      for (const [index, call] of entry.tool_calls.entries()) {
        const info = liveCall(call?.name, call?.args ?? call?.arguments);
        if (!info) continue;
        if (Number.isInteger(entry.step_index)) steps.set(entry.step_index + index + 1, info);
        else if (entry.tool_calls.length === 1) single = info;
        accept(info.job, info.thread);
        result(call.result ?? call.structuredContent);
        if (call.id) calls.set(call.id, info);
      }
      continue;
    }
    if (entry?.type !== "GENERIC" && entry?.type !== "TOOL_RESULT") continue;
    if (Object.hasOwn(entry, "exit_code") || entry.error) continue;
    const name = entry.tool_name ?? entry.toolName ?? entry.name;
    const text = typeof entry.content === "string" ? entry.content : "";
    const body = text.replace(timeHeader, "");
    if (name != null || entry.tool_call_id != null) {
      const info = name != null ? liveCall(name, entry.args) : calls.get(entry.tool_call_id);
      if (!info) continue;
      result(entry);
      result(entry.result);
      result(body || entry.content);
      const header = receipt.exec(body);
      if (header) accept(header[2], header[3] ?? header[1]);
      continue;
    }
    if (!pending || entry.type !== "GENERIC" || (entry.source && entry.source !== "MODEL")) continue;
    if (pending.tool === "codex_app_wait") {
      const task = background.exec(text);
      if (!task || task[1] !== conversationId || (entry.status && entry.status !== "RUNNING") ||
          (entry.step_index != null && Number(task[2]) !== entry.step_index)) continue;
      const info = liveCall("call_mcp_tool", task[3]);
      if (info?.tool !== pending.tool || info.server !== pending.server || (pending.job && pending.job !== info.job) ||
          (pending.thread && info.thread && pending.thread !== info.thread)) continue;
      accept(info.job, info.thread ?? pending.thread);
    } else if (pending.tool !== "codex_app_control" && body !== text && (!entry.status || entry.status === "DONE")) {
      const header = receipt.exec(body);
      if (!header?.[1] || header[1] !== header[3] || (pending.job && pending.job !== header[2])) continue;
      if (header[4]) {
        if (pending.tool !== "codex_app_continue" || header[4] !== pending.thread || header[4] === header[3]) continue;
      } else if (pending.thread && pending.thread !== header[3]) continue;
      accept(header[2], header[3]);
    }
  }
}

function conversationJobIds(id, rows, appDataDir) {
  const root = path.join(appDataDir ?? desktopDataDir(process.env), "brain");
  const file = path.resolve(root, id, ".system_generated", "logs", "transcript.jsonl");
  // Direct dispatch metadata always wins, including when another chat observes a job.
  const candidates = new Map([...rows].filter(([, row]) => !row.conversation_id));
  for (const [key, cache] of bindings) {
    for (const job of cache.matched) if (!candidates.has(job)) cache.matched.delete(job);
    if (key !== file && !cache.matched.size) bindings.delete(key);
  }
  if (!candidates.size) return new Set();
  let cached = bindings.get(file);
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 ||
        path.relative(fs.realpathSync(root), fs.realpathSync(file)) !== path.relative(root, file)) return new Set();
    const fd = fs.openSync(file, "r");
    try {
      const opened = fs.fstatSync(fd);
      if (opened.ino !== stat.ino || opened.dev !== stat.dev) return new Set();
      if (!cached || cached.ino !== opened.ino || cached.dev !== opened.dev || cached.size > opened.size ||
          (cached.size === opened.size && cached.mtimeMs !== opened.mtimeMs)) {
        cached = { ino: opened.ino, dev: opened.dev, matched: new Set(), checked: new Map() };
      }
      const { matched, checked } = cached;
      // A launch can be visible before its receipt. Negative matches are valid only
      // for the same file revision and the same candidate thread.
      let backfill = false;
      for (const [job, row] of candidates) {
        if (!checked.has(job) || checked.get(job) !== row.thread_id) {
          matched.delete(job);
          backfill = true;
        }
      }
      if (!backfill && cached.size === opened.size) return new Set(matched);
      function scan(buf, start) {
        const lines = buf.toString("utf8").split("\n");
        if (start) {
          const prev = Buffer.alloc(1);
          if (fs.readSync(fd, prev, 0, 1, start - 1) !== 1 || prev[0] !== 10) lines.shift();
        }
        matchTranscript(lines, id, (job, thread) => {
          const row = candidates.get(job);
          if (row && (thread == null || (validId(thread) && (!row.thread_id || row.thread_id === thread)))) matched.add(job);
        });
      }
      let start = opened.size;
      function previous() {
        const buf = Buffer.alloc(Math.min(start, transcriptTailLimit));
        start -= buf.length;
        if (fs.readSync(fd, buf, 0, buf.length, start) !== buf.length) throw new Error("Transcript changed");
        return buf;
      }
      const tail = previous();
      scan(tail, start);
      // On growth include the new bytes and overlap the previous tail so a
      // planner call and its receipt can straddle two polls.
      const from = backfill ? 0 : Math.max(0, cached.size - transcriptTailLimit);
      if (start > from && matched.size < candidates.size) {
        const chunks = [tail];
        while (start > from && opened.size - start < transcriptScanLimit) chunks.unshift(previous());
        scan(Buffer.concat(chunks), start);
      }
      cached.size = opened.size;
      cached.mtimeMs = opened.mtimeMs;
      cached.checked = new Map([...candidates].map(([job, row]) => [job, row.thread_id]));
      bindings.set(file, cached);
    } finally { fs.closeSync(fd); }
  } catch { /* A missing transcript cannot establish a new association. */ }
  return new Set(cached?.matched);
}

// The reader only advances real clocks. Old traces can reconstruct counts
// from retained events, but never infer extra steps from a terminal status.
function liveProgress(job, trace) {
  const startedAt = job.started_at;
  if (!Number.isFinite(startedAt)) return;
  let source = trace.progress;
  if (!Number.isSafeInteger(source?.command_count)) {
    const events = Array.isArray(trace.events) ? trace.events : [];
    const commands = events.filter(e => e?.type === "commandExecution");
    source = { ...planProgress(Array.isArray(trace.plan) ? trace.plan : []),
      phase_code: source?.phase_code, command_count: commands.length,
      failed_command_count: commands.filter(e => e.status === "failed" || (Number.isInteger(e.exit_code) && e.exit_code !== 0)).length,
      edit_count: events.filter(e => e?.type === "fileChange" && e.status === "completed").length };
  }
  const now = active(job) ? Date.now() : job.finished_at ?? startedAt + (job.elapsed_seconds ?? 0) * 1000;
  const result = progressSnapshot(source, { status: job.status, phase: job.phase, startedAt, now,
    quietSince: trace.command_quiet_since });
  result.plan_current = prefix(redact(result.plan_current), maxText);
  return result;
}

// Rebuild the public image fields even for a stale or partially migrated
// trace. The private locator is never an event or a browser attribute.
function publicEvents(events, showImages) {
  const visible = [];
  if (!Array.isArray(events)) return visible;
  for (const e of events) {
    if (typeof e?.type !== "string") continue;
    if (e.type !== "imageView" && e.type !== "ImageView") { visible.push(e); continue; }
    if (!showImages || !validImageId(e.image_id) || !Number.isSafeInteger(e.seq) || !Number.isFinite(e.at)) continue;
    visible.push({ type: "imageView", seq: e.seq, at: e.at, image_id: e.image_id,
      basename: imageName(e.basename), available: e.available === true });
  }
  return visible;
}

export function readLiveSnapshot(options = {}) {
  const { pluginDataDir = pluginData, jobId, conversationId, appDataDir } = options;
  const prefs = interfacePreferences(readRecord(preferencesFile(options.pluginDataDir))?.advanced);
  const rows = retainedRows(pluginDataDir);
  const scoped = conversationId !== undefined;
  if (scoped && !validConvId(conversationId)) rows.clear();
  const mine = scoped && rows.size ? conversationJobIds(conversationId, rows, appDataDir) : new Set();
  for (const row of rows.values()) if (scoped && row.conversation_id === conversationId) mine.add(row.job_id);
  const rank = (a, b) => Number(mine.has(b.job_id)) - Number(mine.has(a.job_id)) ||
    (mine.has(a.job_id) ? 0 : Number(active(b)) - Number(active(a))) || recentFirst(a, b);
  const threadGroups = new Map();
  for (const row of rows.values()) {
    if (!row.thread_id) continue;
    const key = (scoped && mine.has(row.job_id) ? "1:" : "0:") + row.thread_id;
    if (!threadGroups.has(key)) threadGroups.set(key, []);
    threadGroups.get(key).push(row);
  }
  const threadTurn = new Map();
  for (const group of threadGroups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => (a.started_at || 0) - (b.started_at || 0) || a.job_id.localeCompare(b.job_id));
    group.forEach((row, index) => threadTurn.set(row.job_id, index + 1));
  }
  const jobs = [...rows.values()].sort(rank).map(row => ({
    job_id: row.job_id, title: typeof row.title === "string" ? prefix(redact(row.title), 120) : "", mode: row.mode,
    status: row.status, phase: row.phase, started_at: row.started_at, finished_at: row.finished_at,
    elapsed_seconds: active(row) ? undefined : row.elapsed_seconds,
    cwd_name: row.cwd_name, draft_id: validId(row.draft_id) ? row.draft_id : undefined,
    ...(threadTurn.has(row.job_id) ? { thread_turn: threadTurn.get(row.job_id) } : {}),
    ...(scoped ? { current_conversation: mine.has(row.job_id) } : {}),
  }));
  const selected = jobs.find(row => row.job_id === jobId) ??
    (scoped ? jobs.find(row => row.current_conversation) : jobs[0]);
  const trace = selected && traceBody(path.join(pluginDataDir, "live"), selected.job_id) || {};
  const job = selected ? { ...selected, plan: trace.plan ?? [], files: trace.files ?? [],
    events: publicEvents(trace.events, options.includeImages !== false && selected.current_conversation !== false),
    omitted_events: trace.omitted_events ?? 0, event_limit_reached: trace.event_limit_reached,
    usage: trace.usage, usage_exact: trace.usage_exact } : null;
  if (job) job.summary = reportSummary(job.events);
  const draft = readDraft(pluginDataDir, job?.draft_id);
  const snapshot = { ...prefs, jobs, job, draft };
  // The heartbeat travels separately on an etag hit. Do not resend a large
  // transcript just because the elapsed or command clock changed.
  const etag = createHash("sha256").update(JSON.stringify(snapshot)).digest("base64url").slice(0, 16);
  if (job) job.progress = liveProgress(job, trace);
  return { ...snapshot, etag };
}

export function readLiveDiff({ pluginDataDir = pluginData, jobId, snapshot, conversationId }) {
  if (!validId(jobId) || (conversationId !== undefined && !validConvId(conversationId))) return null;
  const trace = retainedRows(pluginDataDir, { verifyId: jobId }).get(jobId);
  if (!trace) return null;
  const draft = readDraft(pluginDataDir, trace.draft_id, true);
  if (!draft?.has_diff || (snapshot !== undefined && draft.snapshot !== snapshot)) return null;
  return { snapshot: draft.snapshot, diff: draft.diff, truncated: draft.truncated };
}

// A card and an image are pinned to one job. Never use the sidebar's fallback
// selection when a record is expired, revoked or in another conversation.
function exactTrace(pluginDataDir, jobId, conversationId, appDataDir) {
  if (!validId(jobId) || (conversationId !== undefined && !validConvId(conversationId))) return null;
  const rows = retainedRows(pluginDataDir, { verifyId: jobId }), row = rows.get(jobId);
  if (!row) return null;
  if (conversationId !== undefined && row.conversation_id !== conversationId &&
      (row.conversation_id || !conversationJobIds(conversationId, rows, appDataDir).has(jobId))) return null;
  const trace = traceBody(path.join(pluginDataDir, "live"), jobId);
  if (!trace || trace.conversation_id !== row.conversation_id) return null;
  return { row, trace };
}

export function readMonitorTrace({ pluginDataDir = pluginData, jobId, conversationId, appDataDir, progress,
  viewId, mount, action, section, cwd }) {
  const match = exactTrace(pluginDataDir, jobId, conversationId, appDataDir);
  if (!match) return null;
  const { row, trace } = match;
  // A pre-card trace has no saved view ID. Allow an explicit mount in the
  // current session without modifying historical files or extending retention.
  const entry = summaries.get(path.join(pluginDataDir, "live", jobId + ".json"));
  const monitorId = trace.monitor_id ?? (entry.monitorId ??= randomUUID());
  if (mount ? row.conversation_id && !conversationId : viewId !== monitorId) return null;
  // Only the monitor tool uses these identifiers. Like the Live snapshot,
  // cache the bounded display fields until a new version of the trace arrives.
  const header = { thread_id: row.thread_id, monitor_id: monitorId, conversation_id: trace.conversation_id,
    status: row.status, phase: row.phase, mode: row.mode };
  if (mount) return { ...header, title: monitorTitle(trace), progress: progress ?? liveProgress(row, trace) };
  if (action === "details") {
    if (!active(row)) return header;
    const details = monitorDetails(trace, section, progress ?? liveProgress(row, trace), pluginDataDir, cwd);
    return { ...header, details };
  }
  const image = action === "image" || action === "image_preview";
  if (action && action !== "snapshot" && !image) return header;
  entry.monitor ??= monitorSummary(trace);
  if (image) return { ...header, images: entry.monitor.images };
  return { ...header, ...entry.monitor, progress: progress ?? liveProgress(row, trace) };
}

const latestReport = events => events.findLast(e => (e?.type === "agentMessage" || e?.type === "exitedReviewMode") &&
  typeof e.text === "string" && e.text.trim());

// Project only the requested section from the already masked, retained trace.
// No action accepts a command, a path or a caller-supplied working directory.
function monitorDetails(trace, section, progress, root, cwd) {
  const events = Array.isArray(trace.events) ? trace.events : [];
  if (section === "summary") {
    const latest = latestReport(events);
    const saved = latest ? redact(prefix(latest.text, limits.agentMessage)) : "";
    const text = prefix(saved, 4000);
    return { section, text, truncated: !!latest?.truncated || text.length < saved.length };
  }
  if (section === "changes") {
    const names = new Set();
    for (const name of Array.isArray(trace.files) ? trace.files.slice(0, 50) : []) {
      const rel = relativeFile(name);
      if (rel && !privateImages.test(rel)) names.add(redact(rel));
    }
    const files = [...names].slice(0, 20).map(name => {
      const uri = !/\[(?:redacted|path)\]/.test(name) && workspaceFileUri(root, cwd, name);
      return uri ? { path: name, file_uri: uri } : { path: name };
    });
    return { section, edit_count: progress?.edit_count ?? 0, file_count: names.size, files };
  }
  if (section !== "commands" && section !== "failures") return;
  const commands = [];
  for (let i = events.length - 1; i >= 0 && commands.length < 5; i--) {
    const e = events[i];
    if (e?.type !== "commandExecution") continue;
    const exit = Number.isSafeInteger(e.exit_code) ? e.exit_code : undefined;
    const failed = e.status === "failed" || (exit != null && exit !== 0);
    if (!failed && section === "failures") continue;
    const status = failed ? "failed" : ["running", "completed", "cancelled", "interrupted", "declined"].includes(e.status) ?
      e.status : "unknown";
    const command = typeof e.text === "string" ? prefix(redact(e.text).replace(/\s+/g, " ").trim(), 400) : "";
    const item = { status, command };
    if (exit != null) item.exit_code = exit;
    if (failed && typeof e.output === "string") {
      const last = redact(e.output).trim().split(/[\r\n]+/).at(-1).trim();
      if (last) item.output = prefix(last, 180);
    }
    commands.push(item);
  }
  return { section, commands, failed_count: progress?.failed_command_count ?? 0 };
}

// The card needs the end of the current message, even if a fence or link
// began well before the visible window. The trace already masks private
// values, including credentials crossing its cut. Never read raw deltas here.
function monitorReport(event) {
  if (!event || !Number.isSafeInteger(event.seq) || event.seq < 0) return;
  const saved = prefix(event.text, limits.agentMessage);
  const truncated = !!event.truncated || saved.length < event.text.length;
  const streaming = event.status === "running" && !truncated;
  const text = redact(saved);
  let previous = "", current = "", segment_id = 0, boundary = true;
  let fence, table = false, linkDepth = 0;
  let clipped = false;
  const tail = (value, limit) => {
    const chars = Array.from(value);
    if (chars.length > limit) clipped = true;
    return chars.slice(-limit).join("").trimStart();
  };
  function plainText(line) {
    // Strip targets (including a partially received or nested URL) without
    // discarding the label. Do not turn a literal privacy mask into "path".
    let out = "";
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (linkDepth) {
        if (c === "\\") i++;
        else if (c === "(") linkDepth++;
        else if (c === ")") linkDepth--;
      } else if (c === "]" && line[i + 1] === "(") {
        linkDepth = 1;
        i++;
      } else if (c === "[" && (line.startsWith("[path]", i) || line.startsWith("[redacted]", i))) {
        const end = line.indexOf("]", i);
        out += line.slice(i, end + 1);
        i = end;
      } else if (c !== "[" && c !== "]" && !(c === "!" && line[i + 1] === "[")) out += c;
    }
    return out.replace(/<[^>\n]*(?:>|$)/g, "").replace(/[*\x60]|~~|__/g, "").replace(/\s+/g, " ").trim();
  }
  for (let start = 0; start < text.length;) {
    const nl = text.indexOf("\n", start);
    let line = text.slice(start, nl < 0 ? text.length : nl).trim();
    start = nl < 0 ? text.length : nl + 1;
    const marker = /^(?:\x60{3,}|~{3,})/.exec(line)?.[0];
    if (fence) {
      if (marker?.startsWith(fence) && !line.slice(marker.length).trim()) fence = undefined;
      continue;
    }
    if (!linkDepth && marker) {
      fence = marker;
      boundary = true;
      continue;
    }
    if (!line) {
      boundary = true;
      table = false;
      linkDepth = 0;
      continue;
    }
    if (!linkDepth && line.includes("|")) {
      // Wait for a complete row before committing a possible table header.
      if (table || line.startsWith("|") || (nl < 0 && streaming) ||
          (nl >= 0 && /^\s*\|?\s*:?-{2}/.test(text.slice(start, start + 32)))) {
        table = boundary = true;
        continue;
      }
    }
    table = false;
    const lead = /^(?:(?:>\s*)+)?(?:#{1,6}\s+|[-+*]\s+|\d+[.)]\s+)/.exec(line);
    if (lead && !linkDepth) {
      boundary = true;
      line = line.slice(lead[0].length).replace(/^\[[ xX]\]\s+/, "");
    }
    if (!linkDepth && /^(?:[-_=:|*#>~\s]+|\d+[.)])$/.test(line)) continue;
    const part = plainText(line.replace(/^>\s*/, ""));
    if (!part) continue;
    if (boundary) {
      segment_id++;
      previous = tail(current, 96);
      current = "";
      boundary = false;
    }
    current = tail(current ? current + " " + part : part, 240);
    if (lead?.[0].includes("#")) boundary = true;
  }
  return { seq: event.seq, streaming, segment_id, previous, current, truncated: truncated || clipped || segment_id > 2 };
}

// Keep the original short prose preview for older consumers and Live.
function reportSummary(events) {
  const latest = latestReport(events);
  if (!latest) return "";
  const prose = [], fallback = [];
  let fence;
  for (const raw of redact(prefix(latest.text, 8192)).split(/\r?\n/)) {
    const line = raw.trim();
    const marker = /^(?:\x60{3,}|~{3,})/.exec(line)?.[0];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = undefined;
      continue;
    }
    if (fence || !line || /^[-_=:|*\s]+$/.test(line)) continue;
    const plain = line.replace(/^(?:#{1,6}\s+|>+\s*|[-+*]\s+|\d+[.)]\s+)+/, "")
      .replace(/^\[[ xX]\]\s+/, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>\n]+>/g, "").replace(/[*\x60]|~~|__/g, "")
      .replace(/^\||\|$/g, "").replace(/\s*\|+\s*/g, " · ").replace(/\s+/g, " ").trim();
    if (plain) (line.includes("|") || /^#{1,6}\s/.test(line) ? fallback : prose).push(plain);
  }
  const text = (prose.length ? prose : fallback).join(" ");
  const short = prefix(text, 320);
  return short + (text.length > short.length ? "…" : "");
}

function monitorTitle(trace) {
  return typeof trace.title === "string" ? prefix(redact(trace.title), 120) : "";
}

function monitorSummary(trace) {
  const events = publicEvents(trace.events, true);
  const images = events.filter(e => e.type === "imageView");
  return {
    title: monitorTitle(trace),
    summary: active(trace) ? reportSummary(events) : "",
    report: active(trace) ? monitorReport(latestReport(events)) : undefined,
    updated_at: Number.isFinite(trace.updated_at) ? trace.updated_at : undefined,
    file_count: Array.isArray(trace.files) ? Math.min(trace.files.length, 50) : 0,
    image_count: images.length, images: images.slice(-20).map(({ seq, at, image_id, basename, available }) =>
      ({ seq, at, image_id, basename, available })),
  };
}

export function readLiveImage({ pluginDataDir = pluginData, jobId, imageId, conversationId, appDataDir, verifyOnly }) {
  if (!validImageId(imageId)) return null;
  const trace = exactTrace(pluginDataDir, jobId, conversationId, appDataDir)?.trace;
  if (!Array.isArray(trace?.events) || !trace.events.some(e => e?.type === "imageView" &&
      e.available === true && e.image_id === imageId)) return null;
  return readMappedImage(pluginDataDir, jobId, imageId, verifyOnly) ?? null;
}
