#!/usr/bin/env node
import readline from "node:readline";
import { daemonRequest } from "./lib/reverse-client.mjs";
import { result } from "./lib/common.mjs";

const suppressed = process.env.CODEX_AGY_BRIDGE_ORIGIN === "antigravity";
const str = { type: "string", minLength: 1 };
const job_id = str, conversation_id = str;
const timeout_seconds = { type: "integer", minimum: 1, maximum: 43200 };
function tool(name, description, required, properties) {
  return { name: "antigravity_" + name, description,
    inputSchema: { type: "object", additionalProperties: false, required, properties } };
}
const tools = [
  tool("start", "Start a Desktop conversation and wait for the returned job. Without a project match, the conversation is standalone unless require_project is true.", ["prompt"],
    { prompt: str, cwd: { ...str, description: "Absolute folder to match against Desktop project roots." },
      project_id: { ...str, description: "Select a Desktop project explicitly. Any cwd must belong to it." },
      require_project: { type: "boolean", default: false, description: "Reject standalone conversations for workspace tasks." },
      model: { ...str, maxLength: 160, description: "Use the requested display name or shorthand (Neon 超高, Claude Opus 5.5), a family with effort, a full ID or pro/flash/flash_lite. Omit for console default or Desktop Pro routing. Check antigravity_inspect models and refresh on request for new names. Never silently change models." },
      effort: { ...str, maxLength: 32, description: "Family-specific thinking level. Low/低, medium/中, high/高, xhigh/extra/超高 and max/最大. Max differs from Extra. Omit for aliases." },
      title: str, timeout_seconds }),
  tool("continue", "Send a follow-up to the same bridge-created Desktop conversation.", ["conversation_id","prompt"],
    { conversation_id, prompt: str, timeout_seconds }),
  tool("wait", "Wait for the Desktop reply. The receipt reports observed models and token usage for the final response step.", ["job_id"],
    { job_id, wait_seconds: { type: "integer", minimum: 0, maximum: 43200 } }),
  tool("control", "Cancel waiting for a job. Stop an already enqueued Desktop turn in Antigravity.", ["job_id","action"],
    { job_id, action: { type: "string", enum: ["cancel"] } }),
  tool("inspect", "Check Desktop status, bridge conversations, projects or model candidates. Only models accepts include_reference, refresh and scan_history. Refresh or scan only on explicit request.", ["action"],
    { action: { type: "string", enum: ["status","conversations","projects","models"] },
      refresh: { type: "boolean", default: false, description: "Fetch the bridge catalog and query agy if installed." },
      include_reference: { type: "boolean", default: false, description: "Include enterprise, Orchestrator and other discovered candidates. Availability depends on Desktop." },
      scan_history: { type: "boolean", default: false, description: "Read the tails of up to 30 recent Desktop logs for model IDs." },
      cwd: { ...str, description: "Only for projects. List projects containing this absolute directory." } }),
];
const pending = new Map();
let ready = false;
function write(id, payload) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...payload }) + "\n"); }
function validate(schema, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Expected arguments object.");
  for (const field of schema.required) if (!Object.hasOwn(args, field)) throw new Error("Missing " + field);
  for (const [k,v] of Object.entries(args)) {
    const spec = Object.hasOwn(schema.properties,k) && schema.properties[k];
    if (!spec || (spec.type === "integer" ? !Number.isInteger(v) || v < spec.minimum || v > spec.maximum
      : spec.type === "boolean" ? typeof v !== "boolean"
      : typeof v !== "string" || !v.trim() || v.length > spec.maxLength || spec.enum && !spec.enum.includes(v))) throw new Error("Invalid " + k);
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
      capabilities: { tools: {} }, serverInfo: { name: "antigravity-bridge", version: "2.0.0" } });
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
    validate(def.inputSchema, args);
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
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", line => {
  try { void handle(JSON.parse(line) ?? {}); }
  catch { write(null, { error: { code: -32700, message: "Invalid JSON" } }); }
});
input.on("close", () => { for (const control of pending.values()) control.abort(); });
