import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { interfacePreferences, isPidAlive, pluginData, preferencesFile, readJson, removeFile, updateJsonFile } from "./common.mjs";
import { desktopDataDir } from "./reverse-transcript.mjs";

const lifetime = 30 * 60_000;
const maxTraces = 32;
const maxText = 800;
const limits = { prompt: 4000, steer: 1600, agentMessage: 16_000 };
const eventBudget = 256 * 1024;
const patchLimit = 64 * 1024;
const transcriptTailLimit = 512 * 1024;
const validId = id => typeof id === "string" && /^[\w-]{1,128}$/.test(id);
const validConvId = id => typeof id === "string" &&
  (/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) || /^v1(?:\/[\w-]{1,160}){3}$/.test(id));
const active = row => row.status === "running" || row.status === "starting";
const recentFirst = (a, b) => Number(active(b)) - Number(active(a)) || (b.started_at || 0) - (a.started_at || 0);
const types = new Set(["reasoning", "commandExecution", "fileChange", "agentMessage", "plan", "exitedReviewMode"]);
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

// Preserve web links as a unit. Spaces are legal inside directory names such as
// Program Files, but a following URL or another drive starts a separate token.
const unixRoot = String.raw`\/(?:Users|home|root|var|tmp|etc|opt|private|usr|bin|sbin|mnt|Volumes|Applications|Library)\/`;
const quotedPath = new RegExp(String.raw`(["'])(?:[a-z]:[\\/]|\\\\|${unixRoot})[^\r\n"']*\1`, "gi");
const unixPath = new RegExp(String.raw`(?<![\w./-])${unixRoot}[^\s"'<>|,，。；;]*`, "gi");
const part = String.raw`[^\s\\/"'<>|:,，。；;]`;
const word = String.raw`[^\s\\/"'<>|:,，。；;.]`;
const windowsPath = new RegExp(String.raw`(?<![\w./-])(?:[a-z]:[\\/]|\\\\)` +
  String.raw`(?:${part}+(?: ${part}+)*[\\/])*(?:(?:${word}+ ){1,5}${part}+\.[\w-]+|${part}*)`, "gi");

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
  return text.split(/(https?:\/\/[^\s"'<>\\，。；]+)/i).map((segment, i) => {
    if (i % 2) return segment;
    if (cwd && cwd.length > 1) segment = segment.replaceAll(cwd, ".");
    return segment.replace(quotedPath, "[path]").replace(windowsPath, "[path]").replace(unixPath, "[path]");
  }).join("");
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

function traces(dir) {
  const rows = [];
  for (const entry of entries(dir)) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const id = entry.name.slice(0, -5);
    const row = validId(id) && readRecord(path.join(dir, entry.name));
    if (row?.job_id === id) rows.push(row);
  }
  return rows;
}

function expired(row, now) {
  if (active(row)) return row.owner_pid && !isPidAlive(row.owner_pid);
  return (row.finished_at ?? row.updated_at ?? row.started_at) <= now - lifetime;
}

export function pruneLiveTraces(pluginDataDir = pluginData) {
  const dir = path.join(pluginDataDir, "live"), now = Date.now();
  let finished = 0;
  for (const row of traces(dir).sort((a, b) => b.updated_at - a.updated_at)) {
    if (expired(row, now) || (!active(row) && ++finished > maxTraces)) {
      try { removeFile(path.join(dir, row.job_id + ".json")); }
      catch { /* Another bridge may be writing. Retry on the next cleanup. */ }
    }
  }
}

export function forgetThreadTraces(threadId, pluginDataDir = pluginData) {
  const dir = path.join(pluginDataDir, "live");
  for (const row of traces(dir)) {
    if (row.thread_id === threadId) removeFile(path.join(dir, row.job_id + ".json"));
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
  startedAt = Date.now(), privateValues = [], conversationId, ephemeral = false }) {
  if (!validId(jobId)) throw new Error("Invalid live job ID.");
  const file = path.join(pluginDataDir, "live", jobId + ".json");
  let sourceName = cwd ? path.win32.basename(cwd) : undefined;
  const { hidden, protect } = secrets(privateValues);
  const clean = value => typeof value === "string" ? redact(value, hidden, cwd) : "";
  const events = new Map(), files = new Set();
  const state = { job_id: jobId, owner_pid: process.pid, mode, status: "starting",
    started_at: startedAt, plan: [], omitted_events: 0 };
  if (validConvId(conversationId)) state.conversation_id = conversationId;
  let timer, lastWrite = 0, nextCleanup = 0, seq = 0, bytes = 0;

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (ephemeral) return;
    lastWrite = Date.now();
    try {
      const visible = [], replies = new Map();
      for (const e of events.values()) {
        if (e.type === "agentMessage") {
          const key = e.truncated ? e.fullKey ?? e.seq : e.text.trim();
          if (replies.has(key) && (e.review || replies.get(key))) continue;
          replies.set(key, e.review);
        }
        const limit = limits[e.type] ?? maxText;
        const text = clean(e.text).replace(/[\uD800-\uDBFF]$/, "");
        const shown = prefix(text, limit);
        visible.push({
          seq: e.seq, type: e.type, at: e.at, status: e.status, exit_code: e.exit_code,
          text: shown, truncated: e.truncated || shown.length < text.length || undefined,
          output: outputTail(e, clean),
        });
      }
      updateJsonFile(file, () => ({
        ...state, updated_at: lastWrite, title: prefix(clean(title), 120),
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
      events.set(id, { seq: ++seq, type, at: Date.now(), status: "running", text: "", bytes: 0 });
    }
    return events.get(id);
  }
  function setText(e, value, append = false) {
    if (!value || typeof value !== "string" || (append && e.truncated)) return;
    const raw = append ? e.text + value : value;
    e.text = prefix(raw, limits[e.type] ?? maxText);
    e.truncated = e.text.length < raw.length;
    // A matching preview alone is insufficient to merge two different long replies.
    if (e.type === "agentMessage" && e.truncated && !append) {
      e.fullKey = createHash("sha256").update(raw).digest("base64url");
    }
  }
  function bound(e) {
    bytes -= e.bytes;
    e.bytes = Buffer.byteLength(e.text) + Buffer.byteLength(e.rawOutput ?? "");
    bytes += e.bytes;
    while (events.size > 60 || bytes > eventBudget) {
      let victim;
      for (const entry of events) {
        const item = entry[1];
        if (item.status === "running" || item.type === "prompt" || item === e) continue;
        victim ??= entry;
        if (item.type !== "agentMessage" && item.type !== "steer") { victim = entry; break; }
      }
      if (!victim) {
        // Only in-flight items remain. Preserve the existing steps and their identities.
        if (events.size <= 60) {
          bytes -= e.bytes;
          e.text = "";
          e.rawOutput = undefined;
          e.bytes = 0;
          e.truncated = true;
          break;
        }
        victim = [...events].at(-1);
      }
      events.delete(victim[0]);
      bytes -= victim[1].bytes;
      state.omitted_events++;
    }
  }
  function record(method, params) {
    if (!active(state)) return;
    if (method === "turn/plan/updated" && Array.isArray(params.plan)) {
      const plan = params.plan.slice(0, 20).map(item => ({
        step: prefix(clean(item?.step), maxText),
        status: ["inProgress", "completed"].includes(item?.status) ? item.status : "pending",
      }));
      if (JSON.stringify(plan) === JSON.stringify(state.plan)) return false;
      state.plan = plan;
      schedule();
      return true;
    }
    if (ephemeral) return;
    if (method === "turn/completed") {
      for (const item of params.turn?.items ?? []) {
        if (item?.type === "agentMessage" || item?.type === "exitedReviewMode") record("item/completed", { item });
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
    const item = params.item;
    const done = method === "item/completed";
    if ((!done && method !== "item/started") || !types.has(item?.type)) return;
    const review = item.type === "exitedReviewMode";
    if (review && (typeof item.review !== "string" || !item.review.trim())) return;
    const e = event(item.id ?? item.type, review ? "agentMessage" : item.type);
    if (done) e.status = item.status === "rejected" ? "declined" :
      ["failed", "declined", "cancelled", "interrupted"].includes(item.status) ? item.status : "completed";
    switch (item.type) {
      case "reasoning":
        if (Array.isArray(item.summary) && item.summary.length) setText(e, item.summary.join("\n"));
        break;
      case "commandExecution":
        setText(e, item.command);
        if (item.aggregatedOutput) {
          e.rawOutput = "";
          e.inKey = e.partialLine = false;
          appendOutput(e, item.aggregatedOutput);
        }
        if (Number.isInteger(item.exitCode)) e.exit_code = item.exitCode;
        break;
      case "fileChange": {
        const names = new Set();
        for (const change of item.changes ?? []) {
          if (names.size === 50) break;
          for (const name of [change.path, change.kind?.move_path, change.kind?.movePath]) {
            const rel = relativeFile(name, cwd);
            if (rel && names.size < 50) names.add(clean(rel));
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
    bound(e);
    schedule();
  }

  if (!ephemeral && typeof prompt === "string" && prompt.trim()) {
    const e = event(Symbol(), "prompt");
    e.at = startedAt;
    e.status = "completed";
    setText(e, prompt.trim());
    bound(e);
  }
  flush();
  return {
    record, protect,
    forget() {
      ephemeral = true;
      clearTimeout(timer);
      events.clear();
      hidden.clear();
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
    steered(promptText) {
      if (!active(state) || ephemeral) return;
      const e = event(Symbol(), "steer");
      setText(e, promptText?.trim() || "Steering applied");
      e.status = "completed";
      bound(e);
      schedule();
    },
    finish(status, usage, exact) {
      state.status = status;
      state.finished_at = Date.now();
      for (const e of events.values()) {
        if (e.status === "running") e.status = status === "completed" && e.type !== "agentMessage" ? "interrupted" : status;
      }
      if (usage) {
        const keys = ["inputTokens", "cachedInputTokens", "outputTokens", "reasoningOutputTokens", "totalTokens"];
        state.usage = Object.fromEntries(keys.filter(k => Number.isFinite(usage[k])).map(k => [k, usage[k]]));
        state.usage_exact = exact;
      }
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
    if (meta?.owner !== "antigravity-codex-pair" || meta.id !== id) return null;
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
const bindings = new Map();

function parseObject(value) {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
}

// Never scan arbitrary strings (including prompts, replies, tool inputs and shell stdout) for IDs.
function matchTranscript(lines, accept) {
  const calls = new Set();
  function result(value) {
    const data = parseObject(value);
    accept(data?.structuredContent?.job_id ?? data?.structured_content?.job_id ?? data?.job_id);
  }
  for (const line of lines) {
    const entry = parseObject(line);
    if (entry?.type === "PLANNER_RESPONSE" && Array.isArray(entry.tool_calls)) {
      for (const call of entry.tool_calls) {
        const args = parseObject(call?.args ?? call?.arguments);
        const wrapper = call?.name === "call_mcp_tool";
        if (!liveTools.has(wrapper ? args?.ToolName : call?.name)) continue;
        const params = wrapper ? parseObject(args.Arguments ?? args.ToolArguments ?? args.arguments ?? args) : args;
        accept(params?.job_id);
        result(call.result ?? call.structuredContent);
        if (call.id) calls.add(call.id);
      }
    } else if (entry?.type === "GENERIC" || entry?.type === "TOOL_RESULT") {
      const name = entry.tool_name ?? entry.toolName ?? entry.name;
      const wrapped = name === "call_mcp_tool";
      const tool = wrapped ? parseObject(entry.args)?.ToolName : name;
      if (tool ? !liveTools.has(tool) : !calls.has(entry.tool_call_id)) continue;
      result(entry);
      result(entry.result);
      result(entry.content);
      // The text form of a named bridge result has a fixed header before the reply.
      if (typeof entry.content === "string") {
        const header = /^(?:(?:deep_link|draft_id|archive_status): [^\r\n]*\r?\n)*job_id: ([\w-]+)(?:\r?\n|$)/.exec(entry.content);
        if (header) accept(header[1]);
      }
    }
  }
}

function conversationJobIds(id, knownIds, appDataDir) {
  const root = path.join(appDataDir ?? desktopDataDir(process.env), "brain");
  const file = path.resolve(root, id, ".system_generated", "logs", "transcript.jsonl");
  // Keep only confirmed associations to still-visible jobs, not transcript text.
  for (const [key, ids] of bindings) {
    for (const job of ids) if (!knownIds.has(job)) ids.delete(job);
    if (!ids.size) bindings.delete(key);
  }
  const matched = bindings.get(file) ?? new Set();
  if (!knownIds.size) return matched;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 ||
        path.relative(fs.realpathSync(root), fs.realpathSync(file)) !== path.relative(root, file)) return new Set();
    const start = Math.max(0, stat.size - transcriptTailLimit);
    const buf = Buffer.alloc(stat.size - start);
    const fd = fs.openSync(file, "r");
    try {
      const opened = fs.fstatSync(fd);
      if (opened.ino !== stat.ino || opened.dev !== stat.dev) return new Set();
      const lines = buf.toString("utf8", 0, fs.readSync(fd, buf, 0, buf.length, start)).split("\n");
      if (start) lines.shift();
      matchTranscript(lines, job => { if (knownIds.has(job)) matched.add(job); });
      if (matched.size) bindings.set(file, matched);
    } finally { fs.closeSync(fd); }
  } catch { /* A missing transcript cannot establish a new association. */ }
  return matched;
}

export function readLiveSnapshot(options = {}) {
  const { pluginDataDir = pluginData, jobId, conversationId, appDataDir } = options;
  const now = Date.now();
  const prefs = interfacePreferences(readRecord(preferencesFile(options.pluginDataDir))?.advanced);
  const feed = readRecord(path.join(pluginDataDir, "jobs-snapshot.json"))?.jobs;
  const rows = new Map();
  for (const row of Array.isArray(feed) ? feed : []) {
    if (!validId(row?.job_id) || row.expires_at <= now || (active(row) && expired(row, now))) continue;
    // Only a successfully started trace can link to a draft. Never trust a requested feed ID.
    const { job_id, title, mode, status, phase, started_at, elapsed_seconds } = row;
    rows.set(job_id, { job_id, title, mode, status, phase, started_at, elapsed_seconds });
  }
  for (const trace of traces(path.join(pluginDataDir, "live"))) {
    if (expired(trace, now)) continue;
    const row = rows.get(trace.job_id);
    if (row?.status === "history_changed") continue;
    const status = row && (!active(row) || trace.status === "starting") ? row.status : trace.status;
    rows.set(trace.job_id, { ...row, ...trace, status });
  }
  const scoped = conversationId !== undefined;
  if (scoped && !validConvId(conversationId)) rows.clear();
  const mine = scoped && rows.size ? conversationJobIds(conversationId, new Set(rows.keys()), appDataDir) : new Set();
  for (const row of rows.values()) if (scoped && row.conversation_id === conversationId) mine.add(row.job_id);
  const rank = (a, b) => Number(mine.has(b.job_id)) - Number(mine.has(a.job_id)) || recentFirst(a, b);
  const jobs = [...rows.values()].sort(rank).map(row => ({
    job_id: row.job_id, title: typeof row.title === "string" ? prefix(redact(row.title), 120) : "", mode: row.mode,
    status: row.status, phase: row.phase, started_at: row.started_at, finished_at: row.finished_at,
    elapsed_seconds: active(row) ? undefined : row.elapsed_seconds,
    cwd_name: row.cwd_name, draft_id: validId(row.draft_id) ? row.draft_id : undefined,
    ...(scoped ? { current_conversation: mine.has(row.job_id) } : {}),
  }));
  const selected = jobs.find(row => row.job_id === jobId) ??
    (scoped ? jobs.find(row => row.current_conversation) : jobs[0]);
  const trace = rows.get(selected?.job_id);
  const job = selected ? { ...selected, plan: trace.plan ?? [], files: trace.files ?? [],
    events: trace.events ?? [], omitted_events: trace.omitted_events ?? 0, usage: trace.usage, usage_exact: trace.usage_exact } : null;
  const draft = readDraft(pluginDataDir, job?.draft_id);
  const snapshot = { ...prefs, jobs, job, draft };
  const etag = createHash("sha256").update(JSON.stringify(snapshot)).digest("base64url").slice(0, 16);
  return { ...snapshot, etag };
}

export function readLiveDiff({ pluginDataDir = pluginData, jobId, snapshot, conversationId }) {
  if (!validId(jobId) || (conversationId !== undefined && !validConvId(conversationId))) return null;
  const dir = path.join(pluginDataDir, "live");
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return null;
  const trace = readRecord(path.join(dir, jobId + ".json"));
  if (trace?.job_id !== jobId || expired(trace, Date.now()) || trace.status === "history_changed") return null;
  const draft = readDraft(pluginDataDir, trace.draft_id, true);
  if (!draft?.has_diff || (snapshot !== undefined && draft.snapshot !== snapshot)) return null;
  return { snapshot: draft.snapshot, diff: draft.diff, truncated: draft.truncated };
}
