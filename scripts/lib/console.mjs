import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { result } from "./common.mjs";

const uri = "ui://codex-app-bridge/console.html";
const mimeType = "text/html;profile=mcp-app";
const title = "Codex App Bridge";
export const resource = { uri, name: "console.html", title, mimeType };
export function readConsole() {
  return { uri, mimeType, text: fs.readFileSync(new URL("../../assets/console.html", import.meta.url), "utf8") };
}

export const consoleTool = {
  name: "codex_app_console",
  description: "Open the Codex App Bridge console to view tasks, usage, drafts and settings. Pass {} to launch. Only use open_in_codex on a user request to open a known persistent thread.",
  inputSchema: {
    type: "object", additionalProperties: false,
    properties: {
      action: { type: "string", enum: ["snapshot", "open_in_codex"] },
      job_id: { type: "string" }, thread_id: { type: "string" },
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

function uuid(id) {
  return typeof id === "string" && id.length === 36 &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);
}

async function launch(url) {
  const stub = process.env.CODEX_BRIDGE_OPENER_JS;
  const [exe, ...args] = stub ? [process.execPath, path.resolve(stub), url]
    : process.platform === "win32"
      ? [path.join(process.env.SystemRoot, "System32", "rundll32.exe"), "url.dll,FileProtocolHandler", url]
      : [process.platform === "darwin" ? "/usr/bin/open" : "xdg-open", url];
  try {
    await promisify(execFile)(exe, args, { windowsHide: true, timeout: 8000, maxBuffer: 32768 });
  } catch {
    throw new Error("Cannot launch the Codex URL handler. Copy the thread link instead.");
  }
}

export async function callConsole(args, { listJobs, ownedThreads, snapshot }) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Expected console arguments.");
  const keys = Object.keys(args);
  if (!keys.length || (keys.length === 1 && args.action === "snapshot")) {
    return result(await snapshot(), "Codex App Bridge");
  }
  const byJob = Object.hasOwn(args, "job_id");
  if (args.action !== "open_in_codex" || keys.length !== 2 || !uuid(byJob ? args.job_id : args.thread_id)) {
    throw new Error("open_in_codex requires exactly one UUID job_id or thread_id.");
  }
  const known = listJobs().find(row => (byJob ? row.job_id === args.job_id : row.thread_id === args.thread_id)
    && row.ephemeral === false && row.deep_link === "codex://threads/" + row.thread_id);
  const thread = known?.thread_id ?? (!byJob && ownedThreads().includes(args.thread_id) ? args.thread_id : null);
  if (!uuid(thread)) throw new Error("Only known persistent bridge threads can be opened.");
  const url = "codex://threads/" + thread;
  await launch(url);
  return result({ status: "opened", thread_id: thread, deep_link: url });
}
