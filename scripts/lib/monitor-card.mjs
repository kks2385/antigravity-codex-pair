import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { result } from "./common.mjs";
import { callConsole, knownThread, uuid } from "./console.mjs";
import { cardImage, validImageId } from "./live-images.mjs";
import { readLiveImage, readMonitorTrace } from "./live-trace.mjs";

const uri = "ui://codex-pair/monitor-card.html";
const mimeType = "text/html;profile=mcp-app";
const _meta = { ui: { prefersBorder: false }, "com.google.antigravity/ui": { scrollable: false } };
export const monitorResource = { uri, name: "monitor-card.html", title: "Codex Pair", mimeType, _meta };
export function readMonitorCard() {
  return { uri, mimeType, _meta, text: fs.readFileSync(new URL("../../assets/monitor-card.html", import.meta.url), "utf8") };
}

const job_id = { type: "string", format: "uuid" };
export const monitorTool = {
  name: "codex_app_monitor_card",
  description: "Display one in-chat progress card when the dispatch receipt shows inline_card_recommended: true or next_action requests this tool. Then follow the original wait instructions.",
  inputSchema: { type: "object", additionalProperties: false, required: ["job_id"], properties: { job_id } },
  _meta: { ui: { resourceUri: uri } },
};

const fields = { snapshot: [], image: ["image_id"], prepare_cancel: [],
  cancel: ["confirmation_id"], open_in_codex: [] };
export const monitorAction = {
  name: "codex_app_monitor_action",
  description: "Read or control the persistent job displayed by the in-chat monitor.",
  inputSchema: {
    type: "object", additionalProperties: false, required: ["job_id", "action", "view_id"],
    properties: { job_id, view_id: { type: "string", format: "uuid" }, action: { type: "string", enum: Object.keys(fields) },
      image_id: { type: "string", pattern: "^[A-Za-z0-9_-]{43}$" },
      confirmation_id: { type: "string", format: "uuid" } },
  },
  _meta: { ui: { visibility: ["app"] } },
};

const confirmations = new WeakMap();
const running = status => status === "running" || status === "starting";
const statuses = new Set(["starting", "running", "completed", "failed", "cancelled", "interrupted",
  "locked", "busy", "archived", "timed_out"]);

function validate(args, mount) {
  if (!args || typeof args !== "object" || Array.isArray(args) || !uuid(args.job_id)) throw new Error("A job UUID is required.");
  const keys = mount ? ["job_id"] : typeof args.action === "string" && Object.hasOwn(fields, args.action) &&
    ["job_id", "view_id", "action", ...fields[args.action]];
  if (!keys || keys.length !== Object.keys(args).length || !keys.every(k => Object.hasOwn(args, k))) {
    throw new Error("Invalid monitor arguments.");
  }
  if (!mount && !uuid(args.view_id)) throw new Error("Invalid monitor view.");
  if (args.action === "image" && !validImageId(args.image_id)) throw new Error("Invalid image identifier.");
}

function openTarget(thread_id, context) {
  if (!uuid(thread_id) || context.activeThreadIds.has(thread_id)) return;
  const rows = context.listJobs();
  if (rows.some(row => row.thread_id === thread_id && (running(row.status) || row.phase === "reaping"))) return;
  const source = { listJobs: () => rows, ownedThreads: context.ownedThreads };
  if (knownThread({ thread_id }, source)) return source;
}

// Use a single job, never a thread's latest turn. Read-only snapshots remain
// available after a bridge restart. Mutations always require the actual Job.
export async function callMonitor(args, context) {
  const { mount, jobs, conversationId, ui_language } = context;
  validate(args, mount);
  const jobId = args.job_id, job = jobs.get(jobId);
  const unavailable = () => result({ job_id: jobId, status: "expired", ui_language }, "Task record unavailable.");
  // A host can omit conversation metadata on an app-originated callback.
  // An explicit different conversation never wins, even with the view ID.
  const viewId = args.view_id;
  if (job?.ephemeral || job?.status === "history_changed" || (job && job.conversationId !== conversationId &&
      (conversationId || !viewId || job.monitorId !== viewId))) return unavailable();
  if (job && !mount && viewId !== job.monitorId) return unavailable();
  const progress = mount || args.action === "snapshot" ? job?.progress?.(job.phase) : undefined;
  const trace = readMonitorTrace({ jobId, conversationId, viewId, mount, action: args.action, progress });
  if (!trace && job?.status !== "running") return unavailable();
  const monitorId = job?.monitorId ?? trace?.monitor_id;
  if (!uuid(monitorId) || (!mount && viewId !== monitorId)) return unavailable();
  const status = job ? job.status === "running" && !job.turnId ? "starting" : job.status : trace.status;
  if (!statuses.has(status)) return unavailable();
  const identity = { job_id: jobId, status, ui_language };
  const can_cancel = job?.status === "running" && !["finalizing", "stopping"].includes(job.phase);
  if (mount || args.action === "snapshot" || args.action === "open_in_codex") {
    const mode = job?.mode ?? trace?.mode, phase = job?.phase ?? trace?.phase;
    const state = {
      ...identity, mode: ["start", "continue", "review"].includes(mode) ? mode : "start",
      phase: ["startup", "running", "waiting_input", "finalizing", "stopping", "finished"].includes(phase) ? phase : undefined,
      title: trace?.title || job?.monitorTitle?.() || "", can_cancel, progress: progress ?? trace?.progress,
      model: typeof job?.model === "string" && /^[\w.-]{1,80}$/.test(job.model) ? job.model : undefined,
      effort: typeof job?.confirmedEffort === "string" && /^[\w-]{1,24}$/.test(job.confirmedEffort) ? job.confirmedEffort : undefined,
    };
    if (mount) {
      // Keep the model's receipt minimal. The app can paint immediately, before
      // fetching the current summary, image references and open permissions.
      const receipt = result(identity, "Codex Pair · " + status);
      if (state.progress?.plan_current) {
        state.progress = { ...state.progress, plan_current: Array.from(state.progress.plan_current).slice(0, 120).join("") };
      }
      receipt._meta = { view_id: monitorId, initial_snapshot: state };
      if (job) {
        job.monitorId = monitorId;
        job.monitorMounted = true;
      }
      return receipt;
    }
    const target = !running(status) && (!job || (job.confirmed && job.threadId === trace?.thread_id)) &&
      openTarget(trace?.thread_id, context);
    if (args.action === "open_in_codex") {
      if (!target) return result({ status: "unavailable" });
      try {
        await callConsole({ action: "open_in_codex", thread_id: trace.thread_id }, target);
        return result({ status: "opened" });
      } catch { return result({ status: "open_failed" }); }
    }
    return result({ ...state, can_open: !!target, summary: running(status) ? trace?.summary || "" : "",
      ...(running(status) && trace?.report ? { report: trace.report } : {}),
      image_count: trace?.image_count ?? 0, images: running(status) ? trace?.images ?? [] : [] }, "Codex Pair · " + status);
  }
  if (args.action === "image") {
    const imageId = args.image_id;
    const read = verifyOnly => {
      const current = verifyOnly ? readMonitorTrace({ jobId, conversationId, viewId, action: "image" }) : trace;
      if (!current?.images.some(e => e.available && e.image_id === imageId)) return;
      return readLiveImage({ jobId, conversationId: current.conversation_id ?? conversationId, imageId, verifyOnly });
    };
    const image = await cardImage(imageId, read);
    if (!image) return result({ status: "unavailable" });
    if (image.retry) return result({ status: "retry_later" });
    // No second base64 copy in content. The whole CallToolResult must fit in 1 MiB.
    return result({ status: "ok", data_uri: "data:" + image.contentType + ";base64," + image.body.toString("base64") }, "Image");
  }
  if (!can_cancel) return result({ status: job ? "not_running" : "other_process" });
  if (args.action === "prepare_cancel") {
    const confirmation_id = randomUUID();
    confirmations.set(job, { confirmation_id, expires: Date.now() + 10000 });
    return result({ status: "confirm_cancel", confirmation_id });
  }
  const pending = confirmations.get(job);
  if (!pending || pending.expires <= Date.now() || pending.confirmation_id !== args.confirmation_id) {
    return result({ status: "confirmation_required" });
  }
  confirmations.delete(job);
  await job.cancel("Explicit cancellation request", "cancel");
  return result({ status: job.status });
}
