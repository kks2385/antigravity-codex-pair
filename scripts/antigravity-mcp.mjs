#!/usr/bin/env node
import { daemonRequest } from "./lib/reverse-client.mjs";
import { result } from "./lib/common.mjs";

const suppressed = process.env.CODEX_AGY_BRIDGE_ORIGIN === "antigravity";
const instructions = [
  "For the same task, default to antigravity_continue with the original conversation_id.",
  "Use antigravity_start only for a new topic or an explicit model or project change.",
  "Keep conversation_id across turns. Use each job_id only for antigravity_wait or antigravity_control.",
  'If the ID is lost, use antigravity_inspect(action="conversations") first. Ask if the match is unclear.',
  "Never start a new chat to bypass busy, failure or uncertain delivery.",
].join(" ");
const startOnly = new Set(["model", "effort", "cwd", "project_id", "require_project", "title"]);
const str = { type: "string", minLength: 1 };
const job_id = { ...str, description: "ID of one turn from start or continue. Use for wait or control only. Each turn has a new job_id." };
const conversation_id = { ...str, description: "Persistent Desktop chat ID from start, continue, wait or inspect. Reuse across turns. A job_id identifies only one turn." };
const timeout_seconds = { type: "integer", minimum: 1, maximum: 43200,
  description: "Total seconds to monitor this turn for a confirmed reply (default 43200). Timeout does not stop Desktop." };
function tool(name, description, required, properties) {
  return { name: "antigravity_" + name, description,
    inputSchema: { type: "object", additionalProperties: false, required, properties } };
}
const tools = [
  tool("start", "Create a NEW independent Desktop chat on every call. Use antigravity_continue for follow-ups. Returns conversation_id and job_id immediately after submission. Call antigravity_wait for the reply.", ["prompt"],
    { prompt: { ...str, description: "First message for the new task. This chat has no previous conversation history." },
      cwd: { ...str, description: "Absolute folder for matching a new chat to a Desktop project. An unmatched chat is standalone unless require_project is true." },
      project_id: { ...str, description: "Choose the new chat's Desktop project. Any cwd must belong to it." },
      require_project: { type: "boolean", default: false, description: "Reject standalone conversations for workspace tasks." },
      model: { ...str, maxLength: 160, description: "Model for a new chat. Use a display name or shorthand (Neon 超高, Claude Opus 5.5), family with effort, full ID or pro/flash/flash_lite. Omit for console default or Desktop Pro routing. Check antigravity_inspect for models. Refresh only on explicit request. Never silently change models." },
      effort: { ...str, maxLength: 32, description: "Thinking level for the new chat's model family. Low/低, medium/中, high/高, xhigh/extra/超高 and max/最大. Max differs from Extra. Omit for aliases." },
      title: { ...str, description: "Short, non-sensitive task title for finding this chat later. Stored on one line up to 120 characters." },
      timeout_seconds }),
  tool("continue", "Default for follow-ups, corrections and further work on the same task. Reuse the bridge-created conversation_id and its model and project settings, even when the user repeats the model or directory. Wait on the new job_id with antigravity_wait.", ["conversation_id","prompt"],
    { conversation_id, prompt: { ...str, description: "New message for the existing chat. Mention other files or folders in the same project here." }, timeout_seconds }),
  tool("wait", "Wait for one Desktop turn. If still running, wait again on the same job_id. Keep conversation_id for antigravity_continue. Job expiry does not imply chat deletion. Usage covers the final response step.", ["job_id"],
    { job_id, wait_seconds: { type: "integer", minimum: 0, maximum: 43200,
      description: "Seconds to wait in this call. Use 0 to check without waiting or omit to wait until the job ends." } }),
  tool("control", "Cancel the bridge wait only. An already submitted turn can still run. Stop it in Antigravity Desktop if needed.", ["job_id","action"],
    { job_id, action: { type: "string", enum: ["cancel"] } }),
  tool("inspect", 'Use action="conversations" to recover a missing conversation_id. Match the task, title and project. Ask if ambiguous. Also inspect status, projects or models. Only models accepts include_reference, refresh and scan_history. Refresh or scan only on explicit request.', ["action"],
    { action: { type: "string", enum: ["status","conversations","projects","models"] },
      refresh: { type: "boolean", default: false, description: "Fetch the bridge catalog and query agy if installed." },
      include_reference: { type: "boolean", default: false, description: "Include enterprise, Orchestrator and other discovered candidates. Availability depends on Desktop." },
      scan_history: { type: "boolean", default: false, description: "Read the tails of up to 30 recent Desktop logs for model IDs." },
      cwd: { ...str, description: "Only for projects. List projects containing this absolute directory." } }),
];
const pending = new Map();
let ready = false;
function write(id, payload) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...payload }) + "\n"); }
function validate({ name, inputSchema: schema }, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Expected arguments object.");
  for (const field of schema.required) if (!Object.hasOwn(args, field)) throw new Error("Missing " + field);
  const misplaced = [];
  for (const [k,v] of Object.entries(args)) {
    if (name === "antigravity_continue" && startOnly.has(k)) {
      misplaced.push(k);
      continue;
    }
    const spec = Object.hasOwn(schema.properties,k) && schema.properties[k];
    if (!spec || (spec.type === "integer" ? !Number.isInteger(v) || v < spec.minimum || v > spec.maximum
      : spec.type === "boolean" ? typeof v !== "boolean"
      : typeof v !== "string" || !v.trim() || v.length > spec.maxLength || spec.enum && !spec.enum.includes(v))) throw new Error("Invalid " + k);
  }
  if (misplaced.length) {
    throw new Error("Message not sent. These fields are only for antigravity_start: " + misplaced.join(", ") +
      ". Follow-ups keep the original model and project settings. Remove these fields and retry antigravity_continue with the same conversation_id." +
      " Put other files or directories in the same project in prompt. Only use antigravity_start if the user explicitly requests a model or project change the original chat cannot support.");
  }
}
async function handle({ id, method, params }) {
  if (id == null) {
    if (method === "notifications/cancelled") pending.get(params?.requestId)?.abort();
    return;
  }
  const send = result => write(id, { result });
  if (method === "initialize") {
    ready = true;
    const v = params?.protocolVersion;
    return send({ protocolVersion: ["2025-11-25","2025-06-18","2025-03-26","2024-11-05"].includes(v) ? v : "2025-11-25",
      capabilities: { tools: {} }, serverInfo: { name: "antigravity-bridge", version: "2.4.0" },
      ...(suppressed ? {} : { instructions }) });
  }
  if (method === "ping") return send({});
  if (!ready) return write(id, { error: { code: -32002, message: "Initialize first." } });
  if (method === "tools/list") return send({ tools: suppressed ? [] : tools });
  if (method !== "tools/call") return write(id, { error: { code: -32601, message: "Unknown method." } });
  if (pending.has(id)) return write(id, { error: { code: -32600, message: "Duplicate request." } });
  const controller = new AbortController();
  pending.set(id, controller);
  try {
    if (suppressed) throw new Error("Recursion guard: Antigravity called this Codex process. Reply directly.");
    const def = tools.find(t => t.name === params?.name);
    if (!def) throw new Error("Unknown reverse tool.");
    const args = params.arguments ?? {};
    validate(def, args);
    const method = def.name.slice("antigravity_".length);
    if (method === "inspect" && args.action !== "projects" && args.cwd !== undefined) {
      throw new Error("Only the projects action accepts cwd.");
    }
    if (method === "inspect" && args.action !== "models" && ("refresh" in args || "scan_history" in args || "include_reference" in args)) {
      throw new Error("Only the models action accepts refresh, scan_history and include_reference.");
    }
    const data = await daemonRequest(method === "inspect" ? args.action : method, args,
      method === "wait" ? 43260000 : 35000, controller.signal);
    if (!controller.signal.aborted) send(result(data, undefined, data.status === "failed"));
  } catch (err) {
    if (!controller.signal.aborted) send(result({ status: "failed", message: err.message, ...err.details }, err.details ? undefined : err.message, true));
  } finally { pending.delete(id); }
}
// MCP frames end at LF. readline also splits U+2028 and U+2029 inside valid JSON strings.
function receive(line) {
  try { void handle(JSON.parse(line) ?? {}); }
  catch { write(null, { error: { code: -32700, message: "Invalid JSON" } }); }
}
let partial = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
  const lines = chunk.split("\n");
  lines[0] = partial + lines[0];
  partial = lines.pop();
  for (const line of lines) receive(line);
});
process.stdin.on("end", () => {
  if (partial) receive(partial);
  for (const control of pending.values()) control.abort();
});
