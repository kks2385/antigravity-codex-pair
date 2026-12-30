import fs from "node:fs";
import { launchCodexUrl, result } from "./common.mjs";

const uri = "ui://codex-pair/console.html";
const mimeType = "text/html;profile=mcp-app";
const title = "Codex Pair";
export const resource = { uri, name: "console.html", title, mimeType };
export function readConsole() {
  return { uri, mimeType, text: fs.readFileSync(new URL("../../assets/console.html", import.meta.url), "utf8") };
}

export const consoleTool = {
  name: "codex_app_console",
  description: `Open the ${title} console to view tasks, usage, drafts and settings. Pass {} to launch. Only open or release sessions on user request. open_in_codex leaves the session as is.`,
  inputSchema: {
    type: "object", additionalProperties: false,
    properties: {
      action: { type: "string", enum: ["snapshot", "open_in_codex", "release_session", "release_and_open_in_codex"] },
      job_id: { type: "string" }, thread_id: { type: "string" }, hold_id: { type: "string" },
    },
  },
  _meta: {
    ui: { resourceUri: uri },
    "com.google.antigravity/ui": { entrypoints: ["aux_pane", "global"].map(type => ({ type, title })) },
  },
};

export function supportsUI(capabilities) {
  return ["io.modelcontextprotocol/ui", "com.google.antigravity/ui"].some(key => {
    const ext = capabilities?.extensions?.[key];
    return ext === true || Boolean(ext && typeof ext === "object" && !Array.isArray(ext) &&
      (!ext.mimeTypes || (Array.isArray(ext.mimeTypes) && ext.mimeTypes.includes(mimeType))));
  });
}

export function uuid(id) {
  return typeof id === "string" && id.length === 36 &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);
}

export function knownThread({ job_id, thread_id }, { listJobs, ownedThreads }) {
  const known = listJobs().find(row => (job_id ? row.job_id === job_id : row.thread_id === thread_id)
    && row.ephemeral === false && row.deep_link === "codex://threads/" + row.thread_id);
  const thread = known?.thread_id ?? (!job_id && ownedThreads().includes(thread_id) ? thread_id : null);
  return uuid(thread) ? thread : null;
}

export async function callConsole(args, { listJobs, ownedThreads, snapshot, release }) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Expected console arguments.");
  const keys = Object.keys(args);
  if (!keys.length || (keys.length === 1 && args.action === "snapshot")) {
    return result(await snapshot(), title);
  }
  if (["release_session", "release_and_open_in_codex"].includes(args.action)) {
    const open = args.action === "release_and_open_in_codex";
    if (keys.length !== 3 || !uuid(args.hold_id) || typeof args.thread_id !== "string" ||
        !args.thread_id.trim() || (open && !uuid(args.thread_id))) {
      throw new Error("Release requires thread_id and hold_id from the current session.");
    }
    const released = await release(args.thread_id, args.hold_id);
    if (!open) return result(released);
    if (!released.released) return result({ ...released, opened: false });
    const url = "codex://threads/" + args.thread_id;
    try {
      await launchCodexUrl(url);
      return result({ ...released, opened: true, deep_link: url });
    } catch {
      return result({ ...released, opened: false, deep_link: url, message: "Session released. Open it in Codex Desktop manually." });
    }
  }
  const byJob = Object.hasOwn(args, "job_id");
  if (args.action !== "open_in_codex" || keys.length !== 2 || !uuid(byJob ? args.job_id : args.thread_id)) {
    throw new Error("open_in_codex requires exactly one UUID job_id or thread_id.");
  }
  const thread = knownThread(args, { listJobs, ownedThreads });
  if (!thread) throw new Error("Only known persistent bridge threads can be opened.");
  const url = "codex://threads/" + thread;
  try { await launchCodexUrl(url); }
  catch { throw new Error("Cannot launch the Codex URL handler. Copy the thread link instead."); }
  return result({ status: "opened", thread_id: thread, deep_link: url });
}
