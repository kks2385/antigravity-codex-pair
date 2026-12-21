import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { interfacePreferences, isPidAlive, pluginData, pluginName as draftOwner, preferencesFile, readJson, removeFile, updateJsonFile } from "./common.mjs";
import { desktopDataDir } from "./reverse-transcript.mjs";

const lifetime = 30 * 60_000;
const maxTraces = 32;
const maxText = 800;
const limits = { prompt: 4000, steer: 1600, agentMessage: 16_000 };
const eventLimit = 500;
const eventBudget = 1024 * 1024;
const patchLimit = 64 * 1024;
const transcriptTailLimit = 512 * 1024;
const transcriptScanLimit = 4 * 1024 * 1024;
const validId = id => typeof id === "string" && /^[\w-]{1,128}$/.test(id);
const validConvId = id => typeof id === "string" &&
  (/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) || /^v1(?:\/[\w-]{1,160}){3}$/.test(id));
const active = row => row.status === "running" || row.status === "starting";
const recentFirst = (a, b) => Number(active(b)) - Number(active(a)) || (b.started_at || 0) - (a.started_at || 0);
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
        const text = clean(e.text).replace(/[\uD800-\uDBFF]$/, "");
        const shown = prefix(text, limit);
        visible.push({
          seq: e.seq, type: e.type, at: e.at, status: e.status, exit_code: e.exit_code,
          phase: e.phase, review: e.review,
          text: shown, truncated: e.truncated || shown.length < text.length || undefined,
          output: e.output ?? outputTail(e, clean),
        });
        if (key !== undefined) replies.set(key, visible.at(-1));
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
      events.set(id, { id, seq: ++seq, type, at: Date.now(), status: "running", text: "", bytes: 0 });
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
    e.bytes = Buffer.byteLength(e.text) + Buffer.byteLength(e.output ?? e.rawOutput ?? "");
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
    while (count > eventLimit || bytes > eventBudget) {
      let victim;
      for (const item of events.values()) {
        if (item.status === "running" || item.type === "prompt") continue;
        if (item.type !== "agentMessage" && item.type !== "steer") { victim = item; break; }
        victim ??= item;
      }
      if (!victim) {
        // Only in-flight items remain. Preserve the existing steps and their identities.
        if (count <= eventLimit) {
          bytes -= e.bytes;
          e.text = "";
          e.rawOutput = undefined;
          e.bytes = 0;
          e.truncated = true;
          break;
        }
        victim = e;
      }
      events.delete(victim.id);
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
    if ((item.type === "commandExecution" || item.type === "fileChange") && item.aggregatedOutput) {
      e.rawOutput = "";
      e.inKey = e.partialLine = false;
      appendOutput(e, item.aggregatedOutput);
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
    record,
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
        if (e.status !== "running") continue;
        e.status = status === "completed" && e.type !== "agentMessage" ? "interrupted" : status;
        bound(e);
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
const receipt = /^(?:deep_link: codex:\/\/threads\/([\w-]+)\r?\n)?(?:draft_id: [^\r\n]*\r?\n)?(?:archive_status: [^\r\n]*\r?\n)?job_id: ([\w-]+)(?:\r?\n|$)(?:thread_id: ([\w-]+)(?:\r?\n|$))?/;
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
      if (!header?.[1] || header[1] !== header[3] || (pending.thread && pending.thread !== header[3]) ||
          (pending.job && pending.job !== header[2])) continue;
      accept(header[2], header[3]);
    }
  }
}

function conversationJobIds(id, rows, appDataDir) {
  const root = path.join(appDataDir ?? desktopDataDir(process.env), "brain");
  const file = path.resolve(root, id, ".system_generated", "logs", "transcript.jsonl");
  // Cache only job IDs and file metadata, never transcript text.
  for (const [key, cache] of bindings) {
    for (const job of cache.checked) if (!rows.has(job)) {
      cache.checked.delete(job);
      cache.matched.delete(job);
    }
    if (!cache.checked.size) bindings.delete(key);
  }
  let cached = bindings.get(file);
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 ||
        path.relative(fs.realpathSync(root), fs.realpathSync(file)) !== path.relative(root, file)) return new Set();
    const fd = fs.openSync(file, "r");
    try {
      const opened = fs.fstatSync(fd);
      if (opened.ino !== stat.ino || opened.dev !== stat.dev) return new Set();
      if (!cached || cached.ino !== opened.ino || cached.size > opened.size) {
        cached = { ino: opened.ino, matched: new Set(), checked: new Set() };
      }
      const { matched, checked } = cached;
      function scan(buf, start) {
        const lines = buf.toString("utf8").split("\n");
        if (start) lines.shift();
        matchTranscript(lines, id, (job, thread) => {
          const row = rows.get(job);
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
      // Backfill once per unseen job. Join bytes before decoding so a chunk
      // boundary cannot split a UTF-8 character, a JSON line or a call batch.
      if (start && [...rows.keys()].some(job => !matched.has(job) && !checked.has(job))) {
        const chunks = [tail];
        while (start && opened.size - start < transcriptScanLimit) chunks.unshift(previous());
        scan(Buffer.concat(chunks), start);
      }
      cached.size = opened.size;
      cached.checked = new Set(rows.keys());
      bindings.set(file, cached);
    } finally { fs.closeSync(fd); }
  } catch { /* A missing transcript cannot establish a new association. */ }
  return cached?.matched ?? new Set();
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
    const { job_id, thread_id, title, mode, status, phase, started_at, elapsed_seconds } = row;
    rows.set(job_id, { job_id, thread_id, title, mode, status, phase, started_at, elapsed_seconds });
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
  const mine = scoped && rows.size ? conversationJobIds(conversationId, rows, appDataDir) : new Set();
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
    events: trace.events ?? [], omitted_events: trace.omitted_events ?? 0, event_limit_reached: trace.event_limit_reached,
    usage: trace.usage, usage_exact: trace.usage_exact } : null;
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
