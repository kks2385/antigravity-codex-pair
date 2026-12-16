import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { readJson, updateJsonFile, daemonFile, conversationFile, lease, pluginData } from "../../scripts/lib/common.mjs";
import {
  cachedReverseModels, isReverseAlias, recordReportedModel, resolveModelSelection, reverseModels,
} from "../../scripts/lib/reverse-models.mjs";
import { listProjects, projectsReadable, resolveProject } from "../../scripts/lib/reverse-projects.mjs";
import {
  delegationMarker, desktopDataDir, transcriptOffsets, turnReader, validateConversationId,
} from "../../scripts/lib/reverse-transcript.mjs";

const env = process.env;
const app = desktopDataDir(env);
const preferencesFile = path.resolve(env.CODEX_BRIDGE_PREFERENCES_FILE || path.join(pluginData, "preferences.json"));
const projects = path.resolve(env.CODEX_BRIDGE_PROJECTS_DIR || path.join(os.homedir(), ".gemini", "config", "projects"));
const address = env.ANTIGRAVITY_LS_ADDRESS;
const csrf = env.ANTIGRAVITY_CSRF_TOKEN;
const token = randomBytes(32).toString("hex");
const jobs = new Map(), pending = new Set();
let stopping = false;
const readRecords = () => readJson(conversationFile, { conversations: {} }).conversations;
function updateRecord(id, change) {
  updateJsonFile(conversationFile, () => {
    const conversations = readRecords();
    const next = change(conversations[id]);
    if (!next) return;
    conversations[id] = next;
    return { conversations };
  });
}
function record(id, update) {
  updateRecord(id, saved => ({ ...saved, ...update }));
}
function cleanTitle(title) {
  if (typeof title !== "string") return null;
  const line = title.replace(/[\s\p{Cc}]+/gu, " ").trim();
  return [...line].slice(0, 120).join("").trimEnd() || null;
}

function recoveryError(error_code, message, next_action, conversation_id) {
  return Object.assign(new Error(message), { details: { error_code, conversation_id, next_action } });
}
const inspectChats = 'Use antigravity_inspect(action="conversations") to find the original conversation_id. Ask if ambiguous.';
const uncertainAction = "Check the original conversation in Desktop. Do not resend the previous message or start a new chat.";
function configured() {
  return Boolean(csrf && /^(?:127\.0\.0\.1|localhost|\[::1\]):[1-9]\d{0,4}$/.test(address));
}
async function healthy() {
  if (!configured()) return false;
  try {
    const response = await fetch("http://" + address + "/healthz", {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(1000),
    });
    await response.body?.cancel();
    return response.ok;
  } catch { return false; }
}

// Generic validation, project errors, rate limits and authentication failures
// must not trigger model suggestions or any second CreateConversation request.
function selectionError(message, requested) {
  // Allow a quoted value or a wire ID, not arbitrary words such as "config"
  // or "parameter" between the subject and the rejection.
  const value = "(?:['\"][\\w.-]+['\"]|[\\w.]+[-_][\\w.-]+|low|medium|high|xhigh|max|pro|flash)";
  const unavailable = noun => new RegExp(
    "\\b(?:unsupported|unknown|unavailable|unrecognized|invalid)\\s+" + noun +
    "(?=$|[.:,;]|\\s+(?:" + value + "|for|on)(?:$|[\\s.:,;]))|" +
    "\\b" + noun + "(?:\\s+" + value + ")?\\s+(?:is\\s+)?(?:not (?:available|supported|found|allowed)|unavailable|unsupported|does not exist)\\b", "i"
  ).test(message);
  const effort = unavailable("(?:effort|thinking level|reasoning effort)") ||
    /does(?: not|n't) support (?:the )?(?:requested )?(?:effort|thinking level)|(?:思考等级|推理强度)(?:不可用|不受支持)|不支持(?:该|此)?(?:思考等级|推理强度)/i.test(message);
  if (!effort && !unavailable("model(?: id)?") && !/模型(?:不可用|不受支持|不存在)|不支持(?:该|此)?模型/.test(message)) return;
  const { models } = cachedReverseModels();
  const family = models.find(m => m.id === requested)?.family;
  const picks = models.filter(m => m.id !== requested && m.family && (effort && family
    ? m.family === family : m.family !== family && m.visibility === "primary" && m.effort === m.default_effort));
  return { error_code: effort ? "unsupported_effort" : "model_unavailable",
    suggested_models: picks.slice(0, 5).map(m => m.id) };
}

async function service(method, body) {
  if (!configured()) {
    throw new Error("Desktop sidecar needs a local ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN.");
  }
  const response = await fetch("http://" + address + "/product.v1.ConversationService/" + method, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/json", "Connect-Protocol-Version": "1", "x-antigravity-csrf-token": csrf },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    // Do not forward headers, details, raw response text, or an echoed request.
    const code = typeof error?.code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(error.code) &&
      !error.code.includes(csrf) ? " " + error.code : "";
    let message = typeof error?.message === "string" ? error.message : "";
    const input = body.prompt?.[0]?.text;
    const prompt = input?.slice(input.indexOf("\n\n") + 2);
    if (/[{}]|\[Codex Reverse Delegation\]|["']?prompt["']?\s*[:=]/i.test(message) ||
        (prompt && (message === prompt || (prompt.length > 3 && message.includes(prompt))))) message = "";
    message = message.replaceAll(csrf, "[redacted]").replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 1200);
    const failure = new Error("Desktop " + method + " failed (HTTP " + response.status + code + ")." + (message ? " " + message : ""));
    if (method === "CreateConversation" && [400,403,404,422].includes(response.status)) {
      failure.details = selectionError(message, body.model);
    }
    throw failure;
  }
  return response.json();
}

async function conversation(conversationId) {
  const data = await service("GetConversation", { conversationId });
  const conv = data.conversation ?? data;
  if (conv.id !== conversationId || !conv.state?.runState) throw new Error("Unexpected Desktop conversation metadata.");
  return conv;
}

const launchErrors = new Set(["ENOENT", "EACCES", "EPERM", "ENOTDIR", "ENOEXEC", "E2BIG", "ENAMETOOLONG"]);
async function sendUser(id, prompt, projectId) {
  const childEnv = { ...env };
  // Windows treats environment names case-insensitively even in a child.
  for (const key of Object.keys(childEnv)) {
    if (key.toUpperCase() === "ANTIGRAVITY_PROJECT_ID") delete childEnv[key];
  }
  if (projectId) childEnv.ANTIGRAVITY_PROJECT_ID = projectId;
  const exe = env.ANTIGRAVITY_AGENTAPI_EXE;
  const mock = env.CODEX_BRIDGE_AGENTAPI_JS;
  const file = mock ? process.execPath : exe || "agentapi";
  const prefix = mock ? [mock] : exe ? ["agentapi"] : [];
  // Flags precede positional arguments. The fixed header makes even a prompt starting
  // with "--" a single non-option argument. Never retry a possibly enqueued turn.
  let started = false;
  try {
    const sending = promisify(execFile)(file, [...prefix, "send-message", "--as-user", id, prompt],
      { env: childEnv, windowsHide: true, shell: false, timeout: 15000, maxBuffer: 1024 * 1024 });
    sending.child.once("spawn", () => { started = true; });
    await sending;
  } catch (err) {
    // Only a confirmed failure to spawn permits rollback. Never forward argv or stderr.
    if (!started && !err.killed && !err.signal && err.syscall?.startsWith("spawn") && launchErrors.has(err.code)) {
      throw recoveryError("agentapi_unavailable", "Desktop agentapi could not start. Message not sent.",
        "Check the agentapi executable and permissions, then retry antigravity_continue with the same conversation_id.", id);
    }
    throw recoveryError("delivery_uncertain", "Desktop agentapi send-message failed. Delivery is uncertain.", uncertainAction, id);
  }
}

function scopeInfo(record) {
  const { conversation_scope, project_id, project_matched, project_resolution, relative_dir, model_requested, notices } = record;
  return { conversation_scope, project_id, project_matched, project_resolution, relative_dir, model_requested, notices,
    model_source: record.model_source ?? null, effort_source: record.effort_source ?? null };
}

function makePrompt(jobId, scope, input) {
  const lines = [delegationMarker(jobId), "Conversation scope: " + scope.conversation_scope + "."];
  if (scope.relative_dir) lines.push("Project subdirectory: " + JSON.stringify(scope.relative_dir));
  lines.push("Respond directly to Codex. Do not call codex_app_* or delegate back to Codex.", "", input);
  return lines.join("\n");
}

const nextActions = {
  running: "Call antigravity_wait with this job_id. Keep conversation_id for follow-ups.",
  completed: "For follow-ups on this task, use antigravity_continue with this conversation_id.",
  busy: "Check the original chat in Desktop. Wait until idle before continuing the same conversation_id.",
  cancelled: "Only the wait was cancelled. Check or stop the turn in Desktop before continuing this conversation_id.",
  failed: "Check the failure and original Desktop chat before continuing. Do not resend automatically or start a new chat.",
};
function snapshot(job) {
  const { job_id, conversation_id, status, error_code, active_job_id, can_wait, message, reply, reply_truncated } = job;
  const next_action = job.next_action ?? nextActions[status];
  return { conversation_id, job_id, status, error_code, active_job_id, can_wait, next_action, message,
    reply, reply_truncated, ...scopeInfo(job), ...job.receipt };
}
function busy(id, saved, uncertain = saved.uncertain) {
  const base = { conversation_id: id, status: "busy", ...scopeInfo(saved) };
  if (uncertain) return snapshot({ ...base, error_code: "delivery_uncertain",
    message: "Previous delivery is uncertain. No prompt was resent.", next_action: uncertainAction });
  const active = jobs.get(saved.job_id);
  const waitable = active?.conversation_id === id && active.status === "running";
  return snapshot({ ...base, error_code: "conversation_busy", message: "Desktop conversation is busy. Message not sent.",
    ...(waitable ? { active_job_id: active.job_id, can_wait: true,
      next_action: "Call antigravity_wait with active_job_id before continuing the same conversation_id." } : {}) });
}
function finish(job, status, message) {
  if (job.status !== "running") return;
  job.status = status;
  job.message = message;
  job.done();
  setTimeout(() => jobs.delete(job.job_id), 1800000).unref();
}

async function monitor(job, offsets) {
  const id = job.conversation_id;
  const read = turnReader(app, id, job.job_id, offsets);
  let outcome;
  let failure = "Timed out waiting for a confirmed Desktop reply.";
  try {
    while (!stopping && Date.now() < job.deadline) {
      const { state } = await conversation(id);
      outcome = read(state.runState === "RUN_STATE_IDLE");
      if (outcome) break;
      await delay(150);
    }
  } catch (err) {
    failure = err instanceof SyntaxError ? "Malformed Desktop transcript or response." : err.message;
  } finally {
    pending.delete(id);
    // Cancellation only detaches the waiter. Keep monitoring Desktop itself.
    record(id, { active: !outcome, uncertain: !outcome, updatedAt: new Date().toISOString() });
    if (job.status === "running" && outcome?.reply !== undefined) {
      job.reply = outcome.reply;
      job.reply_truncated = outcome.reply_truncated;
      const { model_reported, models_observed, usage } = outcome;
      const model_match = !model_reported || !job.model_requested || isReverseAlias(job.model_requested)
        ? null : job.model_requested === model_reported;
      const model_match_status = !model_reported || !job.model_requested ? "unreported" :
        model_match === null ? "auto_routed" : model_match ? "exact" : "mismatch";
      job.receipt = { model_reported, model_match, model_match_status, models_observed, usage };
      try { recordReportedModel(model_reported, job.initial && model_match === true); }
      catch { job.notices = [...job.notices, "Could not update the local model catalog."]; }
    }
    finish(job, outcome?.status ?? "failed", outcome ? outcome.message : failure);
  }
}

// Older bridge records predate scope metadata. They could only be created in
// a matched project. Recover its ID from Desktop, never from the sidecar env.
async function withScope(id, saved, desktop) {
  if (saved.conversation_scope) return saved;
  validateConversationId(id);
  const project_id = (desktop ?? await conversation(id)).metadata?.projectId;
  if (!project_id) throw new Error("Cannot verify the original Desktop project for this older conversation.");
  return { ...saved, project_id, conversation_scope: "project", project_matched: true,
    project_resolution: "cwd_match", model_requested: null, notices: ["Original requested model was not recorded."] };
}

async function priorTurnEnded(id, saved) {
  if (!saved.job_id) return false;
  const read = turnReader(app, id, saved.job_id, { compact: saved.turn_offset ?? 0 });
  const deadline = Date.now() + 1800;
  while (Date.now() < deadline) {
    if (read(true, { recovery: true })) {
      return (await conversation(id)).state.runState === "RUN_STATE_IDLE";
    }
    await delay(150);
  }
  return false;
}

async function start(args, follow) {
  if (typeof args.prompt !== "string" || !args.prompt.trim()) throw new Error("A prompt is required.");
  if (args.model !== undefined && (typeof args.model !== "string" || !args.model.trim())) throw new Error("Invalid model.");
  const seconds = args.timeout_seconds ?? 43200;
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 43200) throw new Error("Invalid timeout.");
  const job_id = randomUUID();
  let id, scope, offsets = { compact: 0, full: 0 };
  if (follow) {
    id = args.conversation_id;
    validateConversationId(id);
    const saved = readRecords()[id];
    if (!saved) throw recoveryError("unknown_conversation", "Unknown bridge conversation.", inspectChats, id);
    if (pending.has(id)) return busy(id, saved);
    pending.add(id);
    let staged = false;
    try {
      const desktop = await conversation(id);
      if (desktop.state.runState !== "RUN_STATE_IDLE") {
        pending.delete(id);
        return busy(id, saved);
      }
      // An active record without an in-memory owner can also be left by a restart.
      if (saved.active && !await priorTurnEnded(id, saved)) {
        pending.delete(id);
        return busy(id, saved, true);
      }
      scope = await withScope(id, saved, desktop);
      offsets = transcriptOffsets(app, id);
      record(id, { ...scopeInfo(scope), active: true, uncertain: false, job_id, turn_offset: offsets.compact,
        updatedAt: new Date().toISOString() });
      staged = true;
      await sendUser(id, makePrompt(job_id, scope, args.prompt), scope.project_id);
    } catch (err) {
      pending.delete(id);
      if (staged) updateRecord(id, current => {
        if (current?.job_id !== job_id) return;
        if (err.details?.error_code === "agentapi_unavailable") return saved;
        return { ...current, active: true, uncertain: true };
      });
      throw err;
    }
  } else {
    const selection = resolveModelSelection({
      model: args.model, effort: args.effort,
      defaultModel: args.model === undefined ? readJson(preferencesFile, {})?.advanced?.reverse_model : null,
    });
    const project = resolveProject(projects, args);
    const title = cleanTitle(args.title) ?? "Codex delegation";
    scope = { ...project, ...selection, notices: [...project.notices, ...selection.notices] };
    const { conversation: created } = await service("CreateConversation", {
      ...(scope.project_id === null ? {} : { projectId: scope.project_id }),
      title, model: scope.model_requested, tags: ["codex-reverse"],
      prompt: [{ text: makePrompt(job_id, scope, args.prompt) }],
    });
    id = created?.id;
    validateConversationId(id);
    if (Object.hasOwn(readRecords(), id)) throw new Error("Duplicate Desktop conversation ID.");
    record(id, { ...scope, title, active: true, uncertain: false, job_id, turn_offset: 0, createdAt: new Date().toISOString() });
    pending.add(id);
  }
  const job = { job_id, conversation_id: id, ...scopeInfo(scope), initial: !follow, status: "running", deadline: Date.now() + seconds * 1000 };
  job.completion = new Promise(resolve => { job.done = resolve; });
  jobs.set(job_id, job);
  void monitor(job, offsets).catch(() => finish(job, "failed", "Unable to persist conversation state."));
  return snapshot(job);
}

const startedAt = new Date().toISOString();
async function dispatch(route, args) {
  if (route === "/status") return { online: true, pid: process.pid, startedAt, lsConnected: await healthy(),
    agentapi_exe_configured: Boolean(env.ANTIGRAVITY_AGENTAPI_EXE), projects_readable: projectsReadable(projects) };
  if (route === "/projects") return listProjects(projects, args.cwd);
  if (route === "/models") {
    const catalog = await reverseModels(args);
    if (!args.include_reference) catalog.models = catalog.models.filter(row => row.visibility === "primary");
    return catalog;
  }
  if (route === "/conversations") {
    const conversations = [];
    for (const [conversation_id, saved] of Object.entries(readRecords())) {
      try { validateConversationId(conversation_id); } catch { continue; }
      const title = cleanTitle(saved?.title);
      try {
        const r = await withScope(conversation_id, saved);
        const { job_id, active, uncertain, createdAt, updatedAt } = r;
        conversations.push({ conversation_id, title, job_id, active, uncertain, createdAt, updatedAt, ...scopeInfo(r) });
      } catch {
        // An unavailable legacy chat must not hide the others or forward Desktop errors.
        conversations.push({ conversation_id, title, createdAt: saved?.createdAt, updatedAt: saved?.updatedAt,
          error_code: "scope_unavailable",
          next_action: "Verify the original project in Desktop before continuing this chat." });
      }
    }
    const activity = row => Date.parse(row.updatedAt || row.createdAt) || 0;
    conversations.sort((a, b) => activity(b) - activity(a));
    return { conversations };
  }
  if (route === "/start" || route === "/continue") return start(args, route === "/continue");
  const job = jobs.get(args.job_id);
  if (!job) throw recoveryError("unknown_job", "Unknown or expired reverse job.",
    "Job expiry does not mean the Desktop conversation was deleted. " + inspectChats);
  if (route === "/control" && args.action === "cancel") {
    finish(job, "cancelled", "Bridge wait cancelled. An enqueued Desktop turn may still run. Stop it in Antigravity.");
  } else if (route === "/wait") {
    const seconds = args.wait_seconds;
    if (seconds === undefined) await job.completion;
    else if (seconds > 0) {
      let timer;
      try { await Promise.race([job.completion, new Promise(r => { timer = setTimeout(r, seconds * 1000); })]); }
      finally { clearTimeout(timer); }
    }
  } else throw new Error("Unknown sidecar action.");
  return snapshot(job);
}
const server = http.createServer(async (req,res) => {
  const send = (code, data) => {
    res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(data));
  };
  const expected = Buffer.from("Bearer " + token), actual = Buffer.from(req.headers.authorization ?? "");
  if (req.method !== "POST" || actual.length !== expected.length || !timingSafeEqual(expected,actual)) return send(403, { error: "Forbidden" });
  try {
    let size = 0;
    const parts = [];
    for await (const buf of req) {
      if ((size += buf.length) > 1024 * 1024) return send(413,{ error: "Request too large." });
      parts.push(buf);
    }
    const args = JSON.parse(Buffer.concat(parts).toString("utf8"));
    send(200, await dispatch(req.url, args));
  } catch (err) { send(400, { error: err instanceof SyntaxError ? "Invalid JSON data." : err.message, ...err.details }); }
});

fs.mkdirSync(path.dirname(daemonFile), { recursive: true, mode: 0o700 });
const release = lease(daemonFile + ".owner");
process.once("exit", () => {
  try { updateJsonFile(daemonFile, () => readJson(daemonFile, {})?.token === token ? null : undefined); }
  finally { release(); }
});
// Let Node drain the IPC and HTTP handles before exit, especially on Windows.
function shutdown() {
  if (stopping) return;
  stopping = true;
  server.close();
  server.closeAllConnections();
  if (process.connected) process.disconnect();
}
for (const sig of ["SIGINT","SIGTERM","disconnect"]) process.once(sig, shutdown);
server.listen(0, "127.0.0.1", async () => {
  const lsConnected = await healthy();
  if (stopping) return;
  updateJsonFile(daemonFile, () => ({ pid: process.pid, port: server.address().port, token, startedAt, lsConnected }));
});
