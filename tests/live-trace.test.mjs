import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { spawn, spawnSync } from "node:child_process";
import { fixture, identity, readJson, root } from "./fixture.mjs";
import { createLiveTrace, forgetThreadTraces, pruneLiveTraces, readLiveDiff, readLiveImage, readLiveSnapshot, readMonitorTrace } from "../scripts/lib/live-trace.mjs";

const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

test("bridge captures only this turn's public activity, acknowledged steering and live and final usage", async t => {
  const f = fixture(t);
  const { data } = await f.connect();
  const pluginDataDir = f.env.PLUGIN_DATA;
  const { job_id } = await data("start", { prompt: "[trace] [hold] inspect repo with API_KEY=supersecret", title: "Verify work",
    cwd: f.dir, client_request_key: "private-retry-id", developer_instructions: "hidden-dev-rule", wait_seconds: 0 });
  const control = prompt => data("control", { action: "steer", job_id, prompt });
  assert.equal((await control("[wrong-ack]")).status, "uncertain");
  assert.equal((await control("focus on parser tests")).status, "steered");
  const file = path.join(pluginDataDir, "live", job_id + ".json");
  for (let i = 0; i < 40 && readJson(file).events.at(-1)?.type !== "steer"; i++) await delay(50);
  const run = readJson(file);
  assert.equal(run.status, "running");
  assert.equal(readLiveSnapshot({ pluginDataDir, jobId: job_id }).job.usage.totalTokens, 140);
  assert.equal(run.usage_exact, true);
  assert.equal(run.cwd_name, path.basename(f.dir));
  assert.deepEqual(run.plan, [{ step: "Check changes", status: "inProgress" }]);
  assert.deepEqual(run.files, ["src/app.js"]);
  const events = run.events;
  assert.deepEqual(events.map(e => e.type), ["prompt", "reasoning", "commandExecution", "fileChange", "plan", "agentMessage", "steer"]);
  assert.match(events[0].text, /inspect repo with \[redacted\]/);
  assert.equal(events[1].text, "Checking the diff.");
  assert.equal(events[2].text, "node --test");
  assert.equal(events[2].exit_code, 0);
  assert.match(events[2].output, /^ok 1/);
  assert.equal(events[3].output, "Applied edit");
  assert.equal(events[4].text, "Verify results");
  assert.equal(events[5].status, "running");
  assert.equal(events[5].text, "Working");
  assert.equal(events[6].text, "focus on parser tests");
  assert.equal((await control("finish")).status, "steered");
  await data("wait", { job_id });
  const final = readJson(file);
  assert.equal(final.status, "completed");
  assert.equal(final.events[5].status, "completed");
  assert.equal(final.events[5].phase, "final_answer");
  assert.equal(final.usage.totalTokens, 140);
  assert.equal(final.usage.cachedInputTokens, 60);
  assert.equal(final.usage_exact, true);
  for (const row of [run, final, readLiveSnapshot({ pluginDataDir })]) {
    const text = JSON.stringify(row);
    assert.doesNotMatch(text, /supersecret|hidden-dev-rule|wrong-ack|another turn|client_request_key|private-retry-id|mock-private-value/);
    assert(!text.includes(JSON.stringify(f.dir).slice(1, -1)));
  }
});

test("deltas coalesce before the next flush and terminal writes cancel trailing timers", async t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const trace = createLiveTrace({ pluginDataDir, jobId: "stream" });
  const read = () => readJson(path.join(pluginDataDir, "live/stream.json"));
  trace.start({});
  trace.record("item/started", { item: { id: "step", type: "reasoning" } });
  const delta = (delta, summaryIndex = 0) => trace.record("item/reasoning/summaryTextDelta", { itemId: "step", summaryIndex, delta });
  delta("Part");
  delta(" ");
  delta("one");
  assert.deepEqual(read().events, []);
  await delay(480);
  assert.equal(read().events[0].text, "Part one");
  delta("Part two", 1);
  trace.finish("cancelled");
  const last = read();
  assert.equal(last.events[0].text, "Part one\nPart two");
  assert.equal(last.status, "cancelled");
  await delay(450);
  assert.deepEqual(read(), last);
});

test("event, output, plan and file limits hold across split credentials and foreign paths", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const trace = createLiveTrace({ pluginDataDir, jobId: "bounds", cwd: "C:\\private\\my repo",
    privateValues: ["do not echo", "retry-123"] });
  trace.start({});
  const complete = item => trace.record("item/completed", { item });
  for (let i = 0; i < 502; i++) complete({ id: String(i), type: "reasoning", summary: [i + "a".repeat(900)] });
  trace.record("turn/plan/updated", { plan: Array.from({ length: 22 }, () => ({ step: "x".repeat(900) })) });
  complete({ id: "files", type: "fileChange", changes: [
    { path: "C:\\private\\my repo\\src\\a.js", kind: { move_path: "src/b.js" } },
    { path: "../escape" }, { path: "D:\\private\\outside" }, { path: "/private/outside" },
    ...Array.from({ length: 60 }, (_, index) => ({ path: index + ".js" })),
  ] });
  const cmd = { id: "test", type: "commandExecution", command: "node /private/cli --token=hidden retry-123" };
  trace.record("item/started", { item: cmd });
  for (const delta of ["x".repeat(5000), " do not ", "echo\nAPI_KEY=hid", "den\nBearer hidden\nC:\\other\\private\\file\nend"]) {
    trace.record("item/commandExecution/outputDelta", { itemId: cmd.id, delta });
  }
  complete(cmd);
  trace.finish("completed");
  const saved = readJson(path.join(pluginDataDir, "live/bounds.json"));
  assert.equal(saved.events.length, 500);
  assert.equal(saved.omitted_events, 4);
  assert(saved.event_limit_reached);
  assert.equal(saved.events[0].text[0], "4");
  assert.equal(saved.events[0].text.length, 800);
  assert(saved.events.every(e => e.text.length <= 800));
  assert.equal(saved.events.at(-1).output.length, 800);
  assert(saved.events.at(-1).output.endsWith("end"));
  assert.equal(saved.plan.length, 20);
  assert.equal(saved.plan[0].step.length, 800);
  assert.equal(saved.files.length, 50);
  assert.deepEqual(saved.files.slice(0, 2), ["src/a.js", "src/b.js"]);
  assert.equal(saved.cwd_name, "my repo");
  assert.doesNotMatch(JSON.stringify(saved), /private|retry-123|hidden|do not echo|escape|outside/);
});

test("snapshot merges feed and traces, selects the latest saved patch and leaves draft state untouched", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const read = jobId => readLiveSnapshot({ pluginDataDir, jobId });
  const diff = snapshot => readLiveDiff({ pluginDataDir, jobId: "one", snapshot });
  assert.equal(read().job, null);
  assert.equal(read().ui_language, null);
  assert(!fs.existsSync(pluginDataDir));
  const id = "sample";
  const dir = path.join(pluginDataDir, "drafts", id);
  fs.mkdirSync(dir, { recursive: true });
  const meta = JSON.stringify({ id, owner: identity.name, source: "/private/project", status: "ready",
    manifest: [{ path: "private-file" }] });
  fs.writeFileSync(path.join(dir, "metadata.json"), meta);
  const lease = dir + ".lease";
  fs.writeFileSync(lease, "busy");
  const trace = createLiveTrace({ pluginDataDir, jobId: "one", title: "Draft fix" });
  trace.start({ draftId: id });
  trace.finish("completed");
  const jobs = [
    { job_id: "one", status: "completed", elapsed_seconds: 2, prompt: "private task", phase: "finished" },
    { job_id: "two", title: "New task", status: "running", client_request_key: "private retry" },
    { job_id: "old", expires_at: 1, status: "running" },
  ];
  fs.writeFileSync(path.join(pluginDataDir, "jobs-snapshot.json"), JSON.stringify({ jobs }));
  assert.deepEqual(read().jobs.map(j => j.job_id), ["two", "one"]);
  assert.equal(read("../../anything").job.job_id, "two");
  const before = read("one");
  assert.equal(before.job.title, "Draft fix");
  assert.equal(before.job.phase, "finished");
  assert.equal(before.draft.source_name, "project");
  assert.equal(before.draft.diff, undefined);
  assert.equal(before.etag, read("one").etag);
  assert.notEqual(before.etag, read("two").etag);
  const old = path.join(dir, "previous.patch");
  fs.writeFileSync(old, "old patch");
  fs.utimesSync(old, 1, 1);
  const patch = "diff --git a/a b/a\n@@ -1 +1 @@\n-old\n+new\n" + "字".repeat(25000);
  fs.writeFileSync(path.join(dir, "next.patch"), patch);
  const after = read("one");
  assert.notEqual(before.etag, after.etag);
  assert.equal(after.etag, read("one").etag);
  assert.deepEqual(Object.keys(after.draft).sort(), ["has_diff", "saved_at", "snapshot", "source_name"]);
  assert.equal(after.draft.snapshot, "next");
  assert(after.draft.has_diff);
  assert.equal(diff("previous"), null);
  const preview = diff("next");
  assert(preview.truncated);
  assert(patch.startsWith(preview.diff));
  assert(Buffer.byteLength(preview.diff) <= 65536 && Buffer.byteLength(preview.diff) > 65532);
  assert.doesNotMatch(JSON.stringify(after), /private|manifest|client_request_key/);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["metadata.json", "next.patch", "previous.patch"]);
  assert.equal(fs.readFileSync(path.join(dir, "metadata.json"), "utf8"), meta);
  assert.equal(fs.readFileSync(lease, "utf8"), "busy");
  assert.equal(fs.readFileSync(path.join(dir, "next.patch"), "utf8"), patch);
  fs.writeFileSync(path.join(dir, "next.patch"), Buffer.alloc(30000, 0xff));
  const malformed = diff("next");
  assert(malformed.truncated && Buffer.byteLength(malformed.diff) <= 65536);
  const sensitive = "+token=not-public\n+Cookie: session=one; second=private\n+path=/home/user/config\n";
  fs.writeFileSync(old, sensitive);
  fs.writeFileSync(path.join(dir, "metadata.json"), JSON.stringify({ ...JSON.parse(meta), latest_preview: "previous", preview_saved_at: 123 }));
  assert.equal(read("one").draft.saved_at, 123);
  assert.equal(read("one").draft.snapshot, "previous");
  assert.doesNotMatch(diff("previous").diff, /not-public|second=|private|\/home/);
  assert.equal(fs.readFileSync(old, "utf8"), sensitive);
  assert.equal(readLiveDiff({ pluginDataDir, jobId: "two" }), null);
  const etagBeforeLang = read("one").etag;
  fs.writeFileSync(path.join(pluginDataDir, "preferences.json"), JSON.stringify({ advanced: { ui_language: "zh-CN", live_order: "newest_first" } }));
  const zhSnap = read("one");
  assert.equal(zhSnap.ui_language, "zh-CN");
  assert.equal(zhSnap.live_order, "newest_first");
  assert.notEqual(zhSnap.etag, etagBeforeLang);
  fs.writeFileSync(path.join(pluginDataDir, "preferences.json"), JSON.stringify({ advanced: { ui_language: "fr", live_order: "invalid" } }));
  assert.equal(read("one").ui_language, null);
  assert.equal(read("one").live_order, "chronological");

  // Conversation binding prioritizes jobs created or waited in the active conversation over newer peer jobs.
  const appDataDir = path.join(pluginDataDir, "mock-appdata");
  const convId = "11111111-2222-3333-4444-555555555555";
  const logDir = path.join(appDataDir, "brain", convId, ".system_generated", "logs");
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(path.join(logDir, "transcript.jsonl"), [
    JSON.stringify({ type: "GENERIC", content: "Command exited with code 0.\ntwo\n" }),
    JSON.stringify({ type: "GENERIC", tool_name: "codex_app_start", content: "deep_link: codex://threads/t1\njob_id: one\n\njob_id: two" }),
  ].join("\n") + "\n");
  const scoped = readLiveSnapshot({ pluginDataDir, conversationId: convId, appDataDir });
  assert.equal(scoped.job.job_id, "one");
  assert.deepEqual(scoped.jobs.map(j => [j.job_id, j.current_conversation]), [["one", true], ["two", false]]);
});

test("72 hours and 20 finished traces apply before and after cleanup, including explicit reads and diffs", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const dir = path.join(pluginDataDir, "live");
  fs.mkdirSync(dir, { recursive: true });
  const now = Date.now(), old = now - 72 * 3600_000;
  t.mock.method(Date, "now", () => now);
  const put = (job_id, status, updated_at, fields) => fs.writeFileSync(path.join(dir, job_id + ".json"),
    JSON.stringify({ job_id, status, started_at: updated_at, updated_at, ...fields }));
  put("stale", "completed", old);
  put("long", "running", old);
  put("edge", "failed", old + 1);
  put("too-old", "cancelled", now, { finished_at: old });
  put("temporary", "completed", now, { ephemeral: true });
  put("reverted", "history_changed", now);
  const read = jobId => readLiveSnapshot({ pluginDataDir, jobId });
  assert.deepEqual(read().jobs.map(j => j.job_id), ["long", "edge"]);
  assert.equal(fs.readdirSync(dir).length, 6);
  const draft = path.join(pluginDataDir, "drafts", "sample");
  fs.mkdirSync(draft, { recursive: true });
  fs.writeFileSync(path.join(draft, "metadata.json"), JSON.stringify({ id: "sample", owner: identity.name, latest_preview: "tree" }));
  fs.writeFileSync(path.join(draft, "tree.patch"), "+visible");
  const diff = jobId => readLiveDiff({ pluginDataDir, jobId });
  const jobs = [];
  for (let i = 1; i <= 21; i++) {
    const job_id = "job" + i;
    put(job_id, "completed", now - 30 + i, { draft_id: "sample", finished_at: now - i });
    jobs.push({ job_id, status: "completed", expires_at: now + 60000 });
  }
  put("removed", "completed", now);
  jobs.push({ job_id: "removed", status: "history_changed" },
    { job_id: "ghost", status: "completed" }, { job_id: "ephemeral", status: "running", ephemeral: true });
  fs.writeFileSync(path.join(pluginDataDir, "jobs-snapshot.json"), JSON.stringify({ jobs }));
  const before = read("job21");
  assert.equal(before.jobs.length, 21);
  assert.equal(before.job.job_id, "long");
  assert(!before.jobs.some(j => ["job21", "removed", "edge", "ghost", "ephemeral"].includes(j.job_id)));
  assert.equal(diff("job20").diff, "+visible");
  assert.equal(diff("job21"), null);
  const card = jobId => readMonitorTrace({ pluginDataDir, jobId, mount: true });
  const archived = card("job20");
  assert.equal(archived.status, "completed");
  assert(!readJson(path.join(dir, "job20.json")).monitor_id);
  assert.equal(readMonitorTrace({ pluginDataDir, jobId: "job20", viewId: archived.monitor_id }).status, "completed");
  for (const id of ["job21", "removed", "ghost", "ephemeral", "stale"]) assert.equal(card(id), null);
  assert(fs.existsSync(path.join(dir, "job21.json")));
  createLiveTrace({ pluginDataDir, jobId: "recent" });
  assert.equal(fs.readdirSync(dir).length, 22);
  assert(!fs.existsSync(path.join(dir, "stale.json")));
  assert(!fs.existsSync(path.join(dir, "job21.json")));
  assert(!read().jobs.some(j => j.job_id === "job21"));
  assert(fs.existsSync(path.join(dir, "long.json")));
  put("job1", "failed", old);
  for (let i = 0; i < 35; i++) put("peer" + i, "running", old);
  pruneLiveTraces(pluginDataDir);
  assert.equal(fs.readdirSync(dir).length, 56);
  assert.equal(readLiveSnapshot({ pluginDataDir }).jobs.filter(j => j.status === "running").length, 36);
});

test("unchanged trace summaries skip repeated reads, while replacement, removal and revocation invalidate them", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const dir = path.join(pluginDataDir, "live");
  const start = (jobId, title) => {
    const tr = createLiveTrace({ pluginDataDir, jobId, title, prompt: "prompt " + jobId });
    tr.start({ threadId: jobId, draftId: "approved" });
    tr.finish("completed");
  };
  start("a", "");
  start("b", "B");
  const file = path.join(dir, "b.json"), feed = path.join(pluginDataDir, "jobs-snapshot.json");
  const read = jobId => readLiveSnapshot({ pluginDataDir, jobId });
  fs.writeFileSync(feed, JSON.stringify({ jobs: [{ job_id: "a", status: "completed", title: "from feed" }] }));
  assert.equal(read("a").job.title, "from feed");
  fs.unlinkSync(feed);
  const a = read("a").job;
  assert.equal(a.draft_id, "approved");
  assert.equal(a.events[0].text, "prompt a");
  assert(a.finished_at >= a.started_at);
  let reads = 0;
  const original = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (name, ...args) => {
    if (name === file) reads++;
    return original(name, ...args);
  });
  assert.equal(read("a").jobs.length, 2);
  assert.equal(reads, 0);
  assert.equal(read("b").job.events[0].text, "prompt b");
  assert.equal(reads, 1);
  read("b");
  assert.equal(reads, 1);
  start("b", "Updated");
  assert.equal(read("b").job.title, "Updated");
  fs.writeFileSync(feed, JSON.stringify({ jobs: [{ job_id: "b", status: "history_changed" }] }));
  assert.equal(read("b").job.job_id, "a");
  fs.unlinkSync(path.join(dir, "a.json"));
  assert.equal(read("a").job, null);
});

test("a pinned archive rechecks access and expiry even when a rewrite preserves file metadata", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const file = path.join(pluginDataDir, "live", "fixed.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const row = { job_id: "fixed", monitor_id: "view", status: "completed", events: [],
    started_at: Date.now() - 5000, finished_at: Date.now() };
  fs.writeFileSync(file, JSON.stringify(row));
  const lstat = fs.lstatSync, stamp = lstat(file);
  t.mock.method(fs, "lstatSync", (name, ...args) => name === file ? stamp : lstat(name, ...args));
  const read = viewId => readMonitorTrace({ pluginDataDir, jobId: "fixed", viewId, action: "snapshot" });
  assert.equal(read("view").status, "completed");
  fs.writeFileSync(file, JSON.stringify({ ...row, monitor_id: "next" }));
  assert.equal(fs.statSync(file).size, stamp.size);
  assert.equal(read("view"), null);
  assert.equal(read("next").status, "completed");
  fs.writeFileSync(file, JSON.stringify({ ...row, monitor_id: "next", finished_at: row.finished_at - 4 * 86400000 }));
  assert.equal(fs.statSync(file).size, stamp.size);
  assert.equal(read("next"), null);
});

test("native pane registers token-protected POST handlers and honors etags without a Desktop", t => {
  const { dir, env } = fixture(t);
  const live = path.join(root, "sidecars/live");
  assert.deepEqual(readJson(path.join(live, "sidecar.json")), {
    command: "node", args: ["main.mjs"], restart_policy: "always", display_name: "Codex Live",
    description: "Read-only live view of Codex reasoning summaries, commands, edited files, and isolated Git draft diffs inside the Antigravity side pane without taking a Codex Desktop writer lock.",
    has_web_ui: true, agent_permissions: { allows_user_interactions: false },
    ui_config: { display_name: "Codex Live", views: [{ path: "/", entrypoint: "SIDECAR_UI_ENTRYPOINT_AUX_PANE", title: "Codex Live" }] },
  });
  const logo = fs.readFileSync(path.join(root, "assets/logo.svg"), "utf8").trim().replaceAll("\r", "");
  for (const file of ["sidecars/live/index.html", "assets/console.html"]) {
    const html = fs.readFileSync(path.join(root, file), "utf8");
    assert.doesNotMatch(html, /innerHTML|insertAdjacentHTML|<script[^>]+src|<link\b|@import/i);
    if (file === "sidecars/live/index.html") {
      assert.doesNotMatch(html, /id="language"|Read-only|不占用写入锁/);
      const header = html.match(/<header id="task">([\s\S]*?)<\/header>/)[1];
      assert.match(header, /id="status"[\s\S]*<select id="jobs"/);
      assert.match(header, /id="brief"[\s\S]*id="technical"[\s\S]*id="meta"/);
    } else {
      assert(html.replaceAll("&#47;", "/").replaceAll("\r", "").includes(logo));
    }
    new Function(html.match(/<script>([\s\S]*?)<\/script>/)[1]);
  }
  // Model only the SDK's page, api and run registration surface.
  const sdk = path.join(dir, "node_modules/sidecar_sdk");
  fs.mkdirSync(sdk, { recursive: true });
  fs.writeFileSync(path.join(sdk, "index.js"), [
    "exports.SidecarApp = class {",
    "  page(path, fn) { this.pagePath = path; this.html = fn(); }",
    "  routes = {};",
    "  api(path, fn, method) { this.routes[path] = { fn, method }; }",
    "  run() {",
    "    const send = (path, token, data = {}) => {",
    "      const { fn, method } = this.routes[path];",
    "      if (method !== 'GET' && token !== 'test') return 401;",
    "      return fn(data);",
    "    };",
    "    const first = send('/api/live', 'test');",
    "    const rejected = Object.keys(this.routes).map(path => send(path));",
    "    const diff = send('/api/live/diff', 'test');",
    "    const cached = send('/api/live', 'test', {etag:first.etag});",
    "    delete process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;",
    "    const unconfigured = Object.keys(this.routes).map(path => this.routes[path].fn({}).status);",
    "    console.log(JSON.stringify({ ...this, first, diff, rejected, cached, unconfigured }));",
    "  }",
    "};",
  ].join("\n"));
  fs.cpSync(live, path.join(dir, "sidecars/live"), { recursive: true });
  fs.mkdirSync(path.join(dir, "scripts/lib"), { recursive: true });
  fs.cpSync(path.join(root, "scripts/lib"), path.join(dir, "scripts/lib"), { recursive: true });
  env.ANTIGRAVITY_SIDECAR_UI_TOKEN = "test";
  const run = spawnSync(process.execPath, ["sidecars/live/main.mjs"], { cwd: dir, env, encoding: "utf8", windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
  const app = JSON.parse(run.stdout);
  assert.equal(app.pagePath, "/");
  assert.equal(app.html, fs.readFileSync(path.join(live, "index.html"), "utf8"));
  assert.deepEqual(app.routes, { "/api/live": { method: "POST" }, "/api/live/diff": { method: "POST" }, "/api/image": { method: "POST" } });
  assert.deepEqual(app.rejected, [401, 401, 401]);
  assert.deepEqual(app.unconfigured, [401, 401, 401]);
  assert.equal(app.diff, null);
  assert.deepEqual(app.first.jobs, []);
  assert.deepEqual(app.cached, { unchanged: true, etag: app.first.etag });
  assert(!fs.existsSync(env.PLUGIN_DATA));
});

// The SDK is supplied by Antigravity. Exercise it directly where installed, without adding a package dependency.
const loader = path.join(os.homedir(), ".gemini/antigravity/lib/node_modules/sidecar_sdk/register_loader.js");
if (fs.existsSync(loader)) test("installed sidecar_sdk requires a token on every Live POST route and rejects GET", { timeout: 15000 }, async t => {
  const { env } = fixture(t);
  const pluginDataDir = env.PLUGIN_DATA;
  const dir = path.join(pluginDataDir, "drafts/sample");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "metadata.json"), JSON.stringify({
    id: "sample", owner: identity.name, source: "/home/demo", latest_preview: "tree",
  }));
  fs.writeFileSync(path.join(dir, "tree.patch"), "+token=hidden-value\n+visible\n");
  const trace = createLiveTrace({ pluginDataDir, jobId: "example", prompt: "public task" });
  trace.start({ draftId: "sample" });
  trace.finish("completed");
  const token = "fixture-token";
  const child = spawn(process.execPath, ["--import", pathToFileURL(loader).href, "sidecars/live/main.mjs"], {
    cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: { ...env, ANTIGRAVITY_LS_ADDRESS: "unused", ANTIGRAVITY_CSRF_TOKEN: "unused",
      ANTIGRAVITY_SIDECAR_WEB_PORT: "0", ANTIGRAVITY_SIDECAR_UI_TOKEN: token,
      ANTIGRAVITY_CONVERSATION_ID: "11111111-2222-3333-4444-555555555555" },
  });
  try {
    const [line] = await once(child.stdout, "data", { signal: AbortSignal.timeout(7000) });
    const origin = "http://" + line.toString().match(/127\.0\.0\.1:\d+/)[0];
    const health = await fetch(origin + "/healthz");
    assert.equal(health.status, 200);
    assert.match(health.headers.get("content-type"), /^application\/json/);
    const registration = path.join(pluginDataDir, "live-sidecar.json");
    const state = readJson(registration);
    assert.deepEqual(Object.keys(state).sort(), ["instance_id", "pid", "port", "started_at"]);
    assert.equal(state.pid, child.pid);
    assert.equal(state.port, Number(new URL(origin).port));
    assert(state.started_at > 0 && state.instance_id && !JSON.stringify(state).includes(token));
    assert.deepEqual(await health.json(), { ok: true, instance_id: state.instance_id });
    const api = (route, key, body = {}) => fetch(origin + route, { method: "POST",
      headers: { "Content-Type": "application/json", ...(key && { "X-Sidecar-Token": key }) }, body: JSON.stringify(body) });
    for (const route of ["/api/live", "/api/live/diff", "/api/image"]) {
      assert.equal((await fetch(origin + route)).status, 405);
      assert.equal((await api(route)).status, 401);
      assert.equal((await api(route, "wrong")).status, 401);
    }
    const auto = await (await api("/api/live", token)).json();
    assert.equal(auto.job, null);
    const body = { job_id: "example" };
    const poll = await api("/api/live", token, body);
    assert.equal(poll.status, 200);
    const data = await poll.json();
    assert.equal(data.job.events[0].text, "public task");
    assert.equal(data.draft.has_diff, true);
    assert.equal(data.draft.diff, undefined);
    const diff = await api("/api/live/diff", token, { ...body, snapshot: data.draft.snapshot });
    assert.equal(diff.status, 200);
    assert.equal((await diff.json()).diff, "+[redacted]\n+visible\n");
    assert.equal(await (await api("/api/live/diff", token, { draft_id: "sample" })).json(), null);
    const picture = path.join(pluginDataDir, "test.png");
    fs.writeFileSync(picture, pixel);
    const shot = createLiveTrace({ pluginDataDir, jobId: "viewed", conversationId: "11111111-2222-3333-4444-555555555555" });
    shot.start({});
    shot.record("item/completed", { item: { id: "native", type: "ImageView", path: pathToFileURL(picture).href } });
    shot.finish("completed");
    const { job } = await (await api("/api/live", token)).json();
    const get = (args = {}, key = token) => api("/api/image", key, { job_id: job.job_id, image_id: job.events[0].image_id, ...args });
    const image = await get();
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("cache-control"), "private, max-age=60");
    assert.equal(image.headers.get("content-type"), "image/png");
    assert.equal(image.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), pixel);
    assert.equal((await get({}, "wrong")).status, 401);
    for (const args of [{ job_id: "../viewed" }, { job_id: "example" }, { image_id: "../../test.png" },
      { image_id: "unseen", path: picture }, { conversation_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }]) {
      const denied = await get(args);
      assert.equal(denied.status, 404);
      assert.deepEqual(await denied.json(), { error: "not_found" });
    }
    const otherId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const other = createLiveTrace({ pluginDataDir, jobId: "other", conversationId: otherId });
    other.start({});
    other.record("item/completed", { item: { id: "same-file", type: "imageView", path: picture } });
    other.finish("completed");
    const otherImage = readLiveSnapshot({ pluginDataDir, jobId: "other", conversationId: otherId }).job.events[0];
    for (const override of [{ conversation_id: otherId }, { conversationId: otherId }]) {
      const args = { job_id: "other", image_id: otherImage.image_id, ...override };
      assert.equal((await get(args)).status, 404);
      assert.deepEqual((await (await api("/api/live", token, args)).json()).job.events, []);
    }
    fs.unlinkSync(picture);
    const preserved = await get();
    assert.equal(preserved.status, 200);
    assert.deepEqual(Buffer.from(await preserved.arrayBuffer()), pixel);
    fs.unlinkSync(path.join(pluginDataDir, "live-images", "viewed", job.events[0].image_id + ".png"));
    assert.equal((await get()).status, 404);
    assert.deepEqual(readJson(registration), state);
    const closed = once(child, "exit", { signal: AbortSignal.timeout(4000) });
    child.disconnect();
    assert.equal((await closed)[0], 0);
    assert(!fs.existsSync(registration));
  } finally {
    if (child.exitCode === null) {
      const closed = once(child, "exit");
      child.kill();
      await closed;
    }
  }
});

test("a replaced registration survives the old sidecar's exit, and no token prevents registration", t => {
  const { dir, env } = fixture(t);
  const sdk = path.join(dir, "node_modules/sidecar_sdk");
  fs.mkdirSync(sdk, { recursive: true });
  fs.writeFileSync(path.join(sdk, "index.js"), [
    "exports.SidecarApp = class {",
    "  page() {} api() {}",
    "  run() { return { address: () => ({ port: 43210 }) }; }",
    "};",
  ].join("\n"));
  fs.cpSync(path.join(root, "sidecars/live"), path.join(dir, "sidecars/live"), { recursive: true });
  fs.mkdirSync(path.join(dir, "scripts/lib"), { recursive: true });
  fs.cpSync(path.join(root, "scripts/lib"), path.join(dir, "scripts/lib"), { recursive: true });
  const marker = env.CODEX_BRIDGE_LIVE_SIDECAR_FILE = path.join(dir, "custom.json");
  const run = source => spawnSync(process.execPath, ["--input-type=module", "-e",
    'import fs from "node:fs"; await import("./sidecars/live/main.mjs");' + source],
    { cwd: dir, env, encoding: "utf8", windowsHide: true, timeout: 5000 });
  delete env.ANTIGRAVITY_SIDECAR_UI_TOKEN;
  assert.equal(run('if (fs.existsSync("custom.json")) throw Error("unexpected registration")').status, 0);
  assert(!fs.existsSync(marker));
  env.ANTIGRAVITY_SIDECAR_UI_TOKEN = "secret";
  const child = run('const state = JSON.parse(fs.readFileSync("custom.json"));' +
    'fs.writeFileSync("custom.json", JSON.stringify({...state, instance_id:"new"})); process.emit("SIGINT");');
  assert.equal(child.status, 0, child.stderr);
  assert.equal(readJson(marker).instance_id, "new");
  assert(!fs.existsSync(env.PLUGIN_DATA));
});

const liveServer = "codex-pair_codex-app";

test("only named tool parameters and structured results establish durable, scoped bindings", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const appDataDir = path.join(pluginDataDir, "host");
  const conversationId = "v1/realm/actor/leaf";
  const logDir = path.join(appDataDir, "brain", conversationId, ".system_generated", "logs");
  fs.mkdirSync(logDir, { recursive: true });
  const file = path.join(logDir, "transcript.jsonl");
  const read = (jobId, id = conversationId) => readLiveSnapshot({ pluginDataDir, appDataDir, conversationId: id, jobId });
  const ids = ["a", "b", "c", "d", "e", "other"];
  fs.writeFileSync(path.join(pluginDataDir, "jobs-snapshot.json"), JSON.stringify({ jobs:
    ids.map((job_id, started_at) => ({ job_id, started_at, status: "running", draft_id: "unconfirmed" })) }));
  assert.equal(readLiveSnapshot({ pluginDataDir }).job.job_id, "other");
  const call = (ToolName, Arguments) => ({ name: "call_mcp_tool", args: { ServerName: liveServer, ToolName, Arguments } });
  const write = (...entries) => fs.appendFileSync(file, entries.map(e => JSON.stringify(e) + "\n").join(""));
  write(
    { type: "PLANNER_RESPONSE", tool_calls: [
      call("codex_app_start", { prompt: 'job_id: other\n{"job_id":"b"}', title: "a", client_request_key: "c" }),
      call("codex_app_inspect", { job_id: "a" }), call("codex_app_wait", { job_id: "ab" }),
      { name: "run_command", args: { job_id: "d" } },
    ] },
    { type: "USER_INPUT", content: "job_id: other" },
    { type: "GENERIC", content: "Called tool \"call_mcp_tool\"\njob_id: other\nthread_id: demo\ndeep_link: codex://threads/demo" },
    { type: "GENERIC", tool_name: "run_command", content: '{"job_id":"other"}' },
    { type: "GENERIC", tool_name: "codex_app_wait", result: { reply: '{"job_id":"other"}' } },
  );
  const empty = read();
  assert.equal(empty.job, null);
  assert.equal(empty.draft, null);
  assert(empty.jobs.every(j => j.current_conversation === false && j.draft_id === undefined));
  assert.equal(read("other").job.job_id, "other");
  for (const id of ["", null, 42, "unknown", "../leaf", "v1/a/../leaf", "v1/a/b/c/d", "v1\\a\\b\\c"]) {
    assert.equal(read("other", id).job, null);
  }
  write(
    { type: "PLANNER_RESPONSE", tool_calls: [
      { id: "run1", ...call("codex_app_start", { prompt: "other" }) },
      call("codex_app_continue", JSON.stringify({ job_id: "b", prompt: "other" })),
      { name: "codex_app_review", arguments: { job_id: "c" } },
      { name: "call_mcp_tool", args: { ServerName: liveServer, ToolName: "codex_app_wait", ToolArguments: '{"job_id":"d"}' } },
    ] },
    { type: "TOOL_RESULT", tool_call_id: "run1", result: { structuredContent: { job_id: "a" } } },
    { type: "GENERIC", tool_name: "codex_app_control", content: '{"job_id":"e"}' },
  );
  assert.deepEqual(read().jobs.filter(j => j.current_conversation).map(j => j.job_id), ["e", "d", "c", "b", "a"]);
  write({ type: "USER_INPUT", content: "x".repeat(540000) });
  assert.equal(read().job.job_id, "e");
  assert.equal(read(undefined, "v1/realm/actor/different").job, null);
  assert.equal(readLiveSnapshot({ pluginDataDir, conversationId, appDataDir: pluginDataDir }).job, null);
});

function liveTranscript(t, ids) {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const conversationId = "11111111-2222-3333-4444-555555555555";
  const appDataDir = path.join(pluginDataDir, "desktop");
  const dir = path.join(appDataDir, "brain", conversationId, ".system_generated", "logs");
  fs.mkdirSync(dir, { recursive: true });
  const jobs = ids.map(job_id => ({ job_id, thread_id: "thread-" + job_id, status: "running", started_at: 1 }));
  fs.writeFileSync(path.join(pluginDataDir, "jobs-snapshot.json"), JSON.stringify({ jobs }));
  const write = (...entries) => fs.appendFileSync(path.join(dir, "transcript.jsonl"),
    entries.map(e => JSON.stringify(e) + "\n").join(""));
  const mine = () => readLiveSnapshot({ pluginDataDir, appDataDir, conversationId }).jobs
    .filter(j => j.current_conversation).map(j => j.job_id).sort();
  return { write, mine, conversationId };
}

const wrapped = (tool, params, server = liveServer) => ({ name: "call_mcp_tool", args: {
  ToolName: JSON.stringify("codex_app_" + tool), ServerName: JSON.stringify(server), Arguments: JSON.stringify(params),
} });
const planner = (step_index, ...tool_calls) => ({ type: "PLANNER_RESPONSE", source: "MODEL", step_index, tool_calls });
const created = "Created At: 2026-12-18T01:14:49+08:00\n";
const times = created + "Completed At: 2026-12-18T01:14:53+08:00\n";
const generic = (step_index, content, fields) => ({ type: "GENERIC", step_index, source: "MODEL", status: "DONE", content, ...fields });
const receipt = (id, thread = "thread-" + id) => times + "deep_link: codex://threads/" + thread +
  "\njob_id: " + id + "\nthread_id: " + thread + "\nturn_id: turn\nstatus: running";

test("compact and full tool arguments bind exact jobs, never prompts, other servers or a whole thread", t => {
  const { write, mine } = liveTranscript(t, ["compact", "full", "legacy", "direct", "quoted", "wrong", "other", "unknown"]);
  write(planner(0,
    wrapped("wait", { job_id: "compact" }),
    wrapped("wait", { job_id: "legacy" }, "antigravity-codex-pair_codex-app"),
    { name: "call_mcp_tool", args: { ServerName: "antigravity-codex-bridge_codex-app",
      ToolName: "codex_app_control", Arguments: { job_id: "full" } } },
    { name: "codex_app_wait", args: { job_id: '"direct"', thread_id: '"thread-direct"' } },
    wrapped("continue", { prompt: "job_id: quoted\n" + receipt("quoted"), thread_id: "thread-quoted" }),
    wrapped("wait", { job_id: "wrong", thread_id: "thread-direct" }),
    wrapped("wait", { job_id: "other" }, "unrelated_codex-app"),
    { name: "call_mcp_tool", args: { ToolName: "codex_app_wait", Arguments: { job_id: "unknown" } } }),
  { type: "USER_INPUT", content: receipt("quoted") });
  assert.deepEqual(mine(), ["compact", "direct", "full", "legacy"]);
});

test("anonymous receipts use the planner step slots even when shell and launch responses arrive out of order", t => {
  const { write, mine } = liveTranscript(t, ["launch", "review", "late", "shell", "spoof", "wrong", "other", "orphan"]);
  const launch = wrapped("continue", {});
  launch.args.Arguments = '{"prompt":"job_id: spoof\n<truncated 4533 bytes>';
  write({ ...planner(387, { name: "run_command" }, launch, wrapped("review", {})), truncated_fields: ["tool_calls"] },
    generic(389, receipt("launch") + "\n\n" + receipt("spoof")),
    generic(390, times + receipt("review").replace("job_id:", "draft_id: draft\njob_id:").replace(/\n/g, "\r\n")),
    generic(388, receipt("shell")),
    planner(391, wrapped("start", {})), generic(392, receipt("shell"), { exit_code: 0 }),
    planner(393, wrapped("start", {})), generic(394, "Command output:\n" + receipt("spoof")),
    planner(395, wrapped("start", {})), generic(396, receipt("wrong", "thread-launch")),
    planner(397, wrapped("start", {}, "unrelated_codex-app")), generic(398, receipt("other")),
    generic(399, receipt("orphan")),
    planner(400, wrapped("continue", { thread_id: "thread-review" })), generic(401, receipt("wrong")),
    planner(402, wrapped("start", {})), generic(403, receipt("spoof").replace("threads/thread-spoof", "threads/thread-other")),
    generic(404, receipt("shell"), { tool_name: "codex_app_start", exit_code: 1 }),
    planner(405, wrapped("continue", { thread_id: "thread-late" })),
    planner(407, { name: "run_command" }), generic(408, receipt("shell"), { exit_code: 0 }),
    generic(406, receipt("late")), generic(406, receipt("spoof")));
  assert.deepEqual(mine(), ["late", "launch", "review"]);
});

test("background wait requires the matching server, task, conversation and tool slot", t => {
  const { write, mine, conversationId } = liveTranscript(t, ["waited", "other"]);
  const task = (step, job_id, server = liveServer, id = conversationId, fields = {}) => generic(step,
    created + "Tool is running as a background task with task id: " + id + "/task-" + step +
    '\nTask Description: Called tool "call_mcp_tool" with arguments ' +
    JSON.stringify({ Arguments: { job_id }, ServerName: server, ToolName: "codex_app_wait" }) +
    "\nTask logs are available at: file:///logs/task-" + step + ".log", { status: "RUNNING", ...fields });
  const wait = wrapped("wait", { thread_id: "thread-waited" });
  write(planner(1, wait), task(2, "waited"),
    planner(3, wrapped("wait", {})), task(4, "other", "wrong-server"),
    planner(5, wrapped("wait", {})), task(6, "other", liveServer, "different"),
    planner(7, { name: "run_command" }), task(8, "other"),
    planner(9, wrapped("wait", {})), task(10, "other", liveServer, conversationId, { exit_code: 0 }),
    task(11, "other"));
  assert.deepEqual(mine(), ["waited"]);
});

test("anonymous forks require a matching original thread in the trusted receipt header", t => {
  const { write, mine } = liveTranscript(t, ["fork", "terminal", "spoof", "wrong", "different", "regular"]);
  const launch = wrapped("continue", { thread_id: "original" });
  const forked = (id, source = "original") => receipt(id).replace("status: running",
    "live_link: sidecar://codex-pair/live/\nforked_from: " + source + "\nstatus: running");
  write(planner(1, launch), generic(2, forked("fork")),
    planner(3, launch), generic(4, forked("terminal").replace("live_link: sidecar://codex-pair/live/\n", "").replace("running", "completed")),
    planner(5, launch), generic(6, receipt("spoof") + "\n\nforked_from: original"),
    planner(7, launch), generic(8, forked("wrong", "someone-else")),
    planner(9, launch), generic(10, forked("different").replace("threads/thread-different", "threads/thread-wrong")),
    planner(11, wrapped("start", {})), generic(12, receipt("regular").replace("status:", "live_link: sidecar://codex-pair/live/\nstatus:")));
  assert.deepEqual(mine(), ["fork", "regular", "terminal"]);
});

test("a previously unseen receipt remains discoverable after the transcript grows beyond the tail", t => {
  const { write, mine } = liveTranscript(t, ["new", "late"]);
  write(planner(1, wrapped("start", {})));
  assert.deepEqual(mine(), []);
  write(generic(2, receipt("new")), { type: "USER_INPUT", content: "跨".repeat(210000) });
  assert.deepEqual(mine(), ["new"]);
  write(planner(3, wrapped("wait", { job_id: "late" })), { type: "USER_INPUT", content: "a".repeat(570000) });
  assert.deepEqual(mine(), ["late", "new"]);
  assert.deepEqual(mine(), ["late", "new"]);
});

test("direct ownership overrides observer calls and later completion never changes dispatch order", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const conversationId = "v1/team/actor/one", other = "v1/team/actor/two";
  const appDataDir = path.join(pluginDataDir, "desktop");
  const dir = path.join(appDataDir, "brain", other, ".system_generated/logs");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "transcript.jsonl"), JSON.stringify(planner(1,
    wrapped("wait", { job_id: "a" }), wrapped("control", { job_id: "b" }))) + "\n");
  const start = (jobId, startedAt) => {
    const trace = createLiveTrace({ pluginDataDir, jobId, startedAt, conversationId });
    trace.start({ threadId: jobId });
    return trace;
  };
  const now = Date.now(), a = start("a", now - 1), b = start("b", now);
  const read = id => readLiveSnapshot({ pluginDataDir, conversationId: id, appDataDir });
  assert.equal(read(other).job, null);
  assert.equal(read(conversationId).job.job_id, "b");
  b.finish("completed");
  assert.equal(read(conversationId).job.job_id, "b");
  start("c", now).finish("completed");
  a.finish("completed");
  assert.deepEqual(read(conversationId).jobs.map(j => j.job_id), ["b", "c", "a"]);
  assert.equal(read(other).job, null);
});

test("cold snapshots backfill across 512 KiB and 4 MiB without scanning past the 8 MiB cap", t => {
  const { write, mine } = liveTranscript(t, ["early", "recent", "too-far"]);
  write(planner(0, wrapped("wait", { job_id: "too-far" })),
    { type: "USER_INPUT", content: "x".repeat(8 * 1024 * 1024) },
    planner(2, wrapped("start", {})), generic(3, receipt("early")),
    { type: "USER_INPUT", content: "跨段".repeat(800000) },
    planner(5, wrapped("wait", { job_id: "recent" })));
  assert.deepEqual(mine(), ["early", "recent"]);
  write({ type: "USER_INPUT", content: "x".repeat(540000) });
  assert.deepEqual(mine(), ["early", "recent"]);
});

test("host roots and junctions are checked before reading desktop transcripts", t => {
  const f = fixture(t);
  const pluginDataDir = f.env.PLUGIN_DATA, conversationId = "11111111-2222-3333-4444-555555555555";
  const app = path.join(f.dir, "app"), brain = path.join(app, "brain");
  const outside = path.join(f.dir, "outside");
  const trace = createLiveTrace({ pluginDataDir, jobId: "task" });
  trace.finish("completed");
  const read = () => readLiveSnapshot({ pluginDataDir, conversationId }).job?.job_id;
  const log = dir => {
    const logs = path.join(dir, ".system_generated", "logs");
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(path.join(logs, "transcript.jsonl"), JSON.stringify({
      type: "PLANNER_RESPONSE", tool_calls: [{ name: "codex_app_wait", args: { job_id: "task" } }],
    }) + "\n");
  };
  for (const key of ["ANTIGRAVITY_SIDECAR_APP_DATA_DIR", "ANTIGRAVITY_EXECUTABLE_DATA_DIR"]) {
    const previous = process.env[key];
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  process.env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR = app;
  fs.mkdirSync(brain, { recursive: true });
  log(outside);
  const link = path.join(brain, conversationId);
  fs.symlinkSync(outside, link, "junction");
  assert.equal(read(), undefined);
  fs.unlinkSync(link);
  log(link);
  assert.equal(read(), "task");
  delete process.env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR;
  process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR = path.join(app, "sidecar_data", "live", "bin");
  assert.equal(read(), "task");
});

test("dispatch metadata binds the task directly, ephemeral threads leave no live body, and peer revert removes only its thread", async t => {
  const f = fixture(t);
  const pluginDataDir = f.env.PLUGIN_DATA, conversationId = "v1/team/worker/task";
  const { data } = await f.connect();
  const meta = { "com.google.antigravity/conversationId": conversationId };
  const started = await data("start", { cwd: f.dir, prompt: "sample", wait_seconds: 5 }, { meta });
  const { thread_id, job_id } = started;
  const file = id => path.join(pluginDataDir, "live", id + ".json");
  const snapshot = () => readLiveSnapshot({ pluginDataDir, appDataDir: f.dir, conversationId });
  assert.equal(snapshot().job.job_id, job_id);
  assert.equal(snapshot().job.thread_id, undefined);
  assert.equal(readJson(file(job_id)).thread_id, thread_id);
  const second = await data("continue", { thread_id, prompt: "follow up", wait_seconds: 5 }, { meta });
  const third = await data("continue", { thread_id, prompt: "third turn", wait_seconds: 5 }, { meta });
  const unrelated = await data("start", { cwd: f.dir, prompt: "other", wait_seconds: 5 });
  const numbered = snapshot();
  assert.deepEqual(numbered.jobs.map(j => [j.job_id, j.thread_turn]), [
    [third.job_id, 3], [second.job_id, 2], [job_id, 1], [unrelated.job_id, undefined],
  ]);
  assert(numbered.jobs.every(j => j.thread_id === undefined));
  const temp = await data("start", { prompt: "[hold]", ephemeral: true });
  assert(!fs.existsSync(file(temp.job_id)));
  await data("control", { action: "cancel", job_id: temp.job_id });
  assert(!fs.existsSync(file(temp.job_id)));
  const peer = await f.connect();
  const preview = await peer.data("revert", { action: "preview", thread_id });
  assert(fs.existsSync(file(job_id)));
  const reverted = await peer.data("revert", { action: "confirm", thread_id, target_turn_id: preview.target_turn_id });
  assert.equal(reverted.status, "reverted");
  assert(!fs.existsSync(file(job_id)) && !fs.existsSync(file(second.job_id)));
  assert(fs.existsSync(file(unrelated.job_id)));
  assert.equal(snapshot().job, null);
  f.env.MOCK_EPHEMERAL = "1";
  const service = await f.connect();
  const result = await service.data("start", { cwd: f.dir, prompt: "server ephemeral", wait_seconds: 5 });
  assert(result.ephemeral);
  assert(!fs.existsSync(file(result.job_id)));
});

test("the bridge captures turn-only and revised replies, native reviews and failed partial answers", async t => {
  const f = fixture(t, { MOCK_REVIEW_PROMPT: "[review]" });
  const { data } = await f.connect();
  const read = job => readLiveSnapshot({ pluginDataDir: f.env.PLUGIN_DATA, jobId: job.job_id }).job.events
    .filter(e => e.type === "agentMessage").map(e => e.text);
  const updated = await data("start", { cwd: f.dir, prompt: "[revisions]", wait_seconds: 5 });
  assert.deepEqual(read(updated), ["Latest public reply", "Only at turn completion"]);
  const review = await data("review", { target: "uncommitted", cwd: f.dir, wait_seconds: 5 });
  assert.deepEqual(read(review), ["Mock response", "Native review result"]);
  const failed = await data("start", { cwd: f.dir, prompt: "[fail]", wait_seconds: 5 }, { error: true });
  assert.deepEqual(read(failed), ["Working"]);
});

test("message phases follow item IDs from the first delta through completion and turn revisions", async t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const jobId = "phases", trace = createLiveTrace({ pluginDataDir, jobId });
  const read = () => readLiveSnapshot({ pluginDataDir, jobId }).job.events;
  const msg = (id, phase) => ({ type: "agentMessage", id, phase });
  trace.start({});
  for (const [id, phase] of [["a", "commentary"], ["b", "partial_answer"], ["c", "final_answer"], ["d", "review"]]) {
    trace.record("item/started", { item: msg(id, phase) });
    trace.record("item/agentMessage/delta", { itemId: id, delta: id });
  }
  await delay(480);
  assert.deepEqual(read().map(e => e.phase), ["commentary", "partial_answer", "final_answer", undefined]);
  trace.record("item/completed", { item: msg("a") });
  trace.record("item/completed", { item: msg("b", "final_answer") });
  trace.record("item/completed", { item: msg("c", "unknown") });
  trace.record("turn/completed", { turn: { items: [msg("b", null), { ...msg("d", "review"), review: true }] } });
  trace.finish("completed");
  const events = read();
  assert.deepEqual(events.map(e => [e.text, e.phase]), [
    ["a", "commentary"], ["b", "final_answer"], ["c", "final_answer"], ["d", undefined],
  ]);
  assert(!Object.hasOwn(events[3], "phase") && events.every(e => !Object.hasOwn(e, "review")));
});

test("only public string and summary_text parts replace streamed reasoning", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const jobId = "summaries", trace = createLiveTrace({ pluginDataDir, jobId });
  const part = text => ({ type: "summary_text", text });
  const complete = (id, summary) => trace.record("item/completed", { item: {
    type: "reasoning", id, summary, content: ["private"], raw_content: ["private"],
  } });
  const hidden = [null, "", "   ", part(" "), part(42), { type: "text", text: "private" }, { text: "private" }];
  trace.record("item/reasoning/textDelta", { itemId: "x", delta: "private" });
  complete("x", hidden);
  trace.record("item/reasoning/summaryTextDelta", { itemId: "y", delta: "draft" });
  complete("y", ["First", ...hidden, part("Second")]);
  complete("z", [part("Third")]);
  trace.record("item/reasoning/summaryTextDelta", { itemId: "kept", delta: "Fourth" });
  complete("kept", hidden);
  trace.finish("completed");
  const events = readLiveSnapshot({ pluginDataDir, jobId }).job.events;
  assert.deepEqual(events.map(e => e.text), ["First\nSecond", "Third", "Fourth"]);
  assert.doesNotMatch(JSON.stringify(events), /private|raw_content|\[object Object\]/);
});

test("public streams survive missing text, corrections, cancellations and native review duplicates", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const read = jobId => readLiveSnapshot({ pluginDataDir, jobId }).job.events;
  for (const status of ["failed", "cancelled"]) {
    const trace = createLiveTrace({ pluginDataDir, jobId: status });
    trace.record("item/agentMessage/delta", { itemId: "msg", delta: "partial " });
    trace.record("item/reasoning/textDelta", { itemId: "private", delta: "hidden" });
    trace.record("item/agentMessage/delta", { itemId: "msg", delta: "reply" });
    if (status === "failed") trace.record("item/completed", { item: { id: "msg", type: "agentMessage", text: "" } });
    trace.finish(status);
    assert.deepEqual(read(status).map(e => e.text), ["partial reply"]);
  }
  const trace = createLiveTrace({ pluginDataDir, jobId: "review" });
  const msg = (id, text) => ({ id, type: "agentMessage", text });
  trace.record("item/agentMessage/delta", { itemId: "a", delta: "old" });
  trace.record("item/completed", { item: msg("a", "completed") });
  trace.record("item/completed", { item: msg("b", "earlier") });
  trace.record("turn/completed", { turn: { items: [
    { ...msg("b", "revised"), phase: "final_answer" }, msg("c", "missing"),
    { type: "exitedReviewMode", id: "review", review: "native" },
    { ...msg("d", "native"), phase: "partial_answer" }, { type: "exitedReviewMode", id: "other", review: "new findings" },
    { type: "exitedReviewMode", id: "first", review: "revised" },
  ] } });
  trace.finish("completed");
  assert.deepEqual(read("review").map(e => [e.text, e.phase, e.review]), [
    ["completed", undefined, undefined], ["revised", "final_answer", true], ["missing", undefined, undefined],
    ["native", "partial_answer", true], ["new findings", undefined, true],
  ]);
});

test("review deduplication compares full replies and preserves ordinary repeated messages", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const jobId = "long-review", trace = createLiveTrace({ pluginDataDir, jobId });
  const text = "a".repeat(200_000);
  const complete = item => trace.record("item/completed", { item });
  for (const id of ["a", "b"]) complete({ type: "agentMessage", id, text: "update", phase: "commentary" });
  complete({ type: "agentMessage", id: "c", text: text + "1", phase: "final_answer" });
  complete({ type: "exitedReviewMode", id: "d", review: text + "2" });
  complete({ type: "agentMessage", id: "e", text: text + "2" });
  trace.finish("completed");
  const events = readLiveSnapshot({ pluginDataDir, jobId }).job.events;
  assert.deepEqual(events.map(e => [e.seq, e.phase, e.review]), [
    [1, "commentary", undefined], [2, "commentary", undefined], [3, "final_answer", undefined], [4, undefined, true],
  ]);
});

test("Unicode limits apply at intake and normal tasks keep their prompt, running steps and replies", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const trace = createLiveTrace({ pluginDataDir, jobId: "unicode", prompt: "🧭".repeat(4001) });
  const complete = item => trace.record("item/completed", { item });
  trace.steered("🧭".repeat(1601));
  complete({ type: "reasoning", id: "r", summary: ["🧭".repeat(801)] });
  complete({ type: "agentMessage", id: "reply", text: "a".repeat(199_999) + "🧭end" });
  complete({ type: "exitedReviewMode", id: "review", review: "🧭".repeat(200_001) });
  trace.record("item/agentMessage/delta", { itemId: "long", delta: "🧭".repeat(200_001) });
  trace.finish("completed");
  const events = readLiveSnapshot({ pluginDataDir }).job.events;
  assert.deepEqual(events.map(e => Array.from(e.text).length), [4000, 1600, 800, 200_000, 200_000, 200_000]);
  assert(events.every(e => e.truncated && e.truncation_reason === "length" && e.text.endsWith("🧭")));
  const many = createLiveTrace({ pluginDataDir, jobId: "many", prompt: "original" });
  many.record("item/started", { item: { id: "shell", type: "commandExecution", command: "long running" } });
  for (let i = 0; i < 70; i++) many.record("item/completed", { item: { id: String(i), type: "plan", text: "plan" } });
  for (let i = 0; i < 30; i++) many.record("item/completed", { item: { id: "reply" + i, type: "agentMessage", text: "x".repeat(20_000) } });
  many.finish("cancelled");
  const job = readLiveSnapshot({ pluginDataDir, jobId: "many" }).job;
  assert.equal(job.events[0].text, "original");
  assert.equal(job.events[1].text, "long running");
  assert(job.events.every((e, i) => i === 0 || e.seq > job.events[i-1].seq));
  assert.equal(job.events.length, 102);
  assert.equal(job.omitted_events, 0);
});

test("stream counters handle split surrogate pairs, exact limits, corrections and secrets across the cut", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const privateValue = "sensitive-credential-123456789";
  const tr = createLiveTrace({ pluginDataDir, jobId: "cut", privateValues: [privateValue] });
  const delta = (itemId, delta) => tr.record("item/agentMessage/delta", { itemId, delta });
  const complete = (id, text) => tr.record("item/completed", { item: { type: "agentMessage", id, text } });
  complete("below", "字".repeat(199_999));
  delta("exact", "字".repeat(199_999) + "\ud83e");
  delta("exact", "\udded");
  delta("corrected", "x".repeat(200_001));
  complete("corrected", "corrected");
  complete("full", "a".repeat(199_990) + privateValue);
  for (const part of ["b".repeat(199_990), privateValue.slice(0, 12), privateValue.slice(12)]) delta("stream", part);
  tr.finish("completed");
  const saved = fs.readFileSync(path.join(pluginDataDir, "live/cut.json"), "utf8");
  assert.doesNotMatch(saved, /sensitive-|lookahead|textBytes/);
  const events = JSON.parse(saved).events;
  assert.equal(events[0].text.length, 199_999);
  assert.equal(events[1].text, "字".repeat(199_999) + "🧭");
  assert.equal(events[2].text, "corrected");
  assert(events.slice(0, 3).every(e => !e.truncated));
  assert(events.slice(3).every(e => e.truncation_reason === "length" && e.text.endsWith("[redacted]")));
});

test("empty activity never displaces a real event, including at the 500-event boundary", async t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const jobId = "empty";
  const trace = createLiveTrace({ pluginDataDir, jobId });
  const send = (method, id, type, rest) => trace.record(method, { item: { id, type, ...rest } });
  const read = () => readJson(path.join(pluginDataDir, "live/empty.json"));
  send("item/started", "thought", "reasoning");
  await delay(450);
  assert.equal(read().events[0].status, "running");
  trace.record("item/reasoning/summaryTextDelta", { itemId: "thought", delta: "visible" });
  send("item/completed", "thought", "reasoning", { summary: [] });
  for (let i = 1; i < 500; i++) send("item/completed", i, "commandExecution", { command: "step " + i });
  for (const type of ["plan", "reasoning"]) {
    for (let i = 0; i < 50; i++) {
      const id = type + i;
      send("item/started", id, type);
      send("item/completed", id, type, { text: " ", summary: ["  "] });
    }
    send("item/started", "unfinished-" + type, type);
  }
  trace.finish("cancelled");
  const saved = read();
  assert.equal(saved.omitted_events, 0);
  assert.equal(saved.events.length, 500);
  assert.deepEqual(saved.events.filter(e => e.type !== "commandExecution").map(e => e.text), ["visible"]);
});

const fourMiB = 4 * 1024 * 1024;
const fullReply = "🧭".repeat(200_000);
function fillReplies(trace, count, running = false) {
  for (let i = 0; i < count; i++) {
    if (running) trace.record("item/agentMessage/delta", { itemId: "large" + i, delta: fullReply });
    else trace.record("item/completed", { item: { id: "large" + i, type: "agentMessage", phase: "partial_answer", text: fullReply } });
  }
}
const totalBytes = events => events.reduce((n, e) => n + Buffer.byteLength(e.text) + Buffer.byteLength(e.output || ""), 0);

test("completed command and edit tails use the redacted size, then shed oldest output before steps", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const jobId = "tails";
  const trace = createLiveTrace({ pluginDataDir, jobId, prompt: "keep prompt", privateValues: ["secret-value"] });
  const complete = item => trace.record("item/completed", { item });
  trace.steered("keep steering");
  complete({ id: "reply", type: "agentMessage", text: "keep reply" });
  fillReplies(trace, 4);
  for (let i = 0; i < 300; i++) {
    const id = "cmd" + i;
    complete({ id, type: "commandExecution", command: i + "步".repeat(800),
      aggregatedOutput: "长".repeat(9000) + " secret-value" });
  }
  trace.record("item/fileChange/outputDelta", { itemId: "edit", delta: "z".repeat(9000) + " later-private" });
  complete({ id: "edit", type: "fileChange", changes: [{ path: "edit.js" }] });
  trace.protect("later-private");
  trace.finish("completed");
  const job = readLiveSnapshot({ pluginDataDir, jobId }).job;
  assert.equal(job.omitted_events, 0);
  assert.equal(job.events.length, 308);
  assert.deepEqual(job.events.slice(0, 3).map(e => e.text), ["keep prompt", "keep steering", "keep reply"]);
  assert.equal(job.events[7].output, undefined);
  assert.match(job.events[7].text, /^0步/);
  assert.equal(job.events.at(-2).output.length, 800);
  assert.equal(job.events.at(-1).output.length, 800 - "later-private".length + "[redacted]".length);
  for (const item of job.events.slice(-2)) assert(item.output.endsWith("[redacted]"));
  assert.doesNotMatch(JSON.stringify(job.events), /secret-value|later-private|rawOutput/);
  // Completing the final edit also replaces its 8192-character raw ring with an 800-character tail.
  assert(totalBytes(job.events) <= fourMiB && totalBytes(job.events) > fourMiB - 12_000);
});

test("the byte limit can trim steps when no outputs remain, protecting core messages and running work", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const jobId = "byte-limit";
  const trace = createLiveTrace({ pluginDataDir, jobId, prompt: "original" });
  trace.steered("steer");
  trace.record("item/started", { item: { type: "commandExecution", id: "running", command: "unfinished" } });
  trace.record("item/completed", { item: { type: "agentMessage", id: "reply", text: "keep" } });
  fillReplies(trace, 4);
  for (let i = 0; i < 450; i++) {
    trace.record("item/completed", { item: { type: "plan", id: i, text: "步".repeat(800) } });
  }
  trace.finish("completed");
  const job = readLiveSnapshot({ pluginDataDir, jobId }).job;
  assert(job.omitted_events > 0 && job.events.length + job.omitted_events === 458);
  assert.equal(job.event_limit_reached, false);
  assert.deepEqual(job.events.slice(0, 4).map(e => e.text), ["original", "steer", "unfinished", "keep"]);
  assert.equal(job.events.filter(e => e.phase === "partial_answer").length, 4);
  assert(totalBytes(job.events) <= fourMiB && totalBytes(job.events) > fourMiB - 2500);
});

test("4 MiB preserves a growing prefix and favors the latest final and review over other streams", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  for (const running of [true, false]) {
    const jobId = running ? "all-running" : "completed-steps";
    const trace = createLiveTrace({ pluginDataDir, jobId, prompt: "request" });
    fillReplies(trace, 5, running);
    const delta = delta => trace.record("item/agentMessage/delta", { itemId: "prefix", delta });
    if (running) {
      delta("kept prefix");
      delta("字".repeat(180_000));
      delta("not appended");
    }
    trace.record("item/completed", { item: { type: "agentMessage", id: "final", phase: "final_answer", text: "终".repeat(200_000) } });
    trace.record("item/completed", { item: { type: "exitedReviewMode", id: "review", review: "审".repeat(200_000) } });
    trace.finish("completed");
    const task = readLiveSnapshot({ pluginDataDir, jobId }).job;
    const events = task.events;
    assert(totalBytes(events) <= fourMiB);
    assert.equal(events.at(-2).phase, "final_answer");
    assert.equal(events.at(-2).text.length, 200_000);
    assert.equal(events.at(-1).review, true);
    assert.equal(events.at(-1).text.length, 200_000);
    if (running) {
      assert.equal(task.omitted_events, 0);
      assert(events.every(e => e.text.length));
      const prefix = events.find(e => e.text.startsWith("kept prefix"));
      assert(prefix.truncated && prefix.truncation_reason === "budget");
      assert(!prefix.text.includes("not appended"));
    } else {
      assert.equal(task.omitted_events, 2);
      assert.equal(events[1].seq, 4);
    }
  }
});

test("structured redaction runs before short private values without altering normal prose, URLs, fractions or dates", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const normal = "basic usage, token count, cookie parsing, sk-short, cat, 方案甲/乙、/丙，6/8，2026/12/17 docs/media/pic.png ./lib/ok.txt foo(bar)/docs/main.js https://host/home/doc http://localhost:3000/path";
  const prompt = [
    normal, "a a1 abc",
    "Cookie: sid=HIDDEN; session=HIDDEN; second=HIDDEN",
    "Set-Cookie: user=HIDDEN; Path=/; HttpOnly",
    "Authorization: Token HIDDEN", "Authorization: Bearer HIDDEN", "Authorization: Basic HIDDEN==",
    "api_key=HIDDEN token: HIDDEN secret='HIDDEN key' password=HIDDEN",
    '{"access_token":"HIDDEN value"}', "-----BEGIN RSA PRIVATE KEY-----\nHIDDEN\n-----END RSA PRIVATE KEY-----",
    "sk-proj-HIDDEN1234567890 ghp_HIDDEN1234567890 github_pat_HIDDEN1234567890 AKIAHIDDEN1234567890 eyJHIDDEN.eyJHIDDEN.HIDDEN",
    "C:\\Program Files (x86)\\HIDDEN\\tool.exe and https://test.net/home/me，C:\\temp\\my HIDDEN.txt",
    '"D:\\some dir\\HIDDEN file.txt"', "\\\\host\\share\\HIDDEN",
    "/home/HIDDEN /root/HIDDEN /private/HIDDEN /var/HIDDEN /Users/HIDDEN /tmp/HIDDEN /etc/HIDDEN /opt/HIDDEN",
  ].join("\n");
  const trace = createLiveTrace({ pluginDataDir, jobId: "redact", prompt, privateValues: ["a", "x"] });
  trace.finish("completed");
  const text = readLiveSnapshot({ pluginDataDir }).job.events[0].text;
  assert(text.startsWith(normal + "\n[redacted] a1 abc\n"), text);
  assert.doesNotMatch(text, /HIDDEN|Program Files|some dir|second=|HttpOnly/);
  assert(text.includes("[path] and https://test.net/home/me，[path]"));
  assert.equal(text.match(/\[path\]/g).length, 12);
});

test("redacting local paths retains paired Markdown backticks in prompts, streamed replies and inline commands", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const cwd = "C:\\Users\\Private User\\Work Repo";
  const paths = [
    "C:\\Users\\Private User\\临时 文件\\card-01-plan.png", "D:/Private/tree/photo.jpg",
    "\\\\Private-host\\Private share\\note.txt", "/Users/Private Name/file one.txt",
    "/home/Private/图.png", "file:///C:/Users/Private/doc.pdf", "file:///tmp/Private Name/图.png",
  ];
  const example = paths.map(p => "`" + p + "`").join("、");
  const expected = paths.map(() => "`[path]`").join("、");
  const command = "`read C:\\Users\\Private\\image.png`、`cat /tmp/Private/abc`、`open file:///Users/Private/f`";
  const workspacePath = "`" + cwd + "\\docs\\media\\console-live-zh.png`";
  const prompt = "**复核 `https://host/home/doc`，" + workspacePath + "、" + example + "。** " + command;
  const trace = createLiveTrace({ pluginDataDir, jobId: "path-spans", cwd, prompt });
  const delta = delta => trace.record("item/agentMessage/delta", { itemId: "reply", delta });
  delta("检查 `C:\\Users\\Private User\\图 1.png");
  delta("`，保留 `card-01-plan.png`。");
  trace.finish("completed");
  const job = readLiveSnapshot({ pluginDataDir }).job;
  assert.equal(job.events[0].text, "**复核 `https://host/home/doc`，`.\\docs\\media\\console-live-zh.png`、" + expected +
    "。** `read [path]`、`cat [path]`、`open [path]`");
  assert.equal(job.events[1].text, "检查 `[path]`，保留 `card-01-plan.png`。");
  assert.doesNotMatch(JSON.stringify(job), /Private|临时 文件|Users|file:\/\/|图 1/);
});

test("only complete workspace paths become relative in saved prompts, replies and command output", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const cases = [
    ["C:\\Work\\Repo\\", [
      ["C:\\Work\\Repo", "."], ["c:/work/REPO\\src/a.js", ".\\src\\a.js"],
      ["C:\\Work\\Repo-other\\Private.txt"], ["C:\\Work\\Repo.logs\\Private.txt"],
      ["C:\\Work\\Repo2\\Private.txt"], ["C:\\Work\\Repo\\..\\Private\\log"],
      ["C:\\Work\\Repo backup\\Private.txt"], ["C:\\Work\\Repo\\sub\\..\\ok", ".\\ok"],
      ["D:\\Work\\Repo\\Private.pdf"], ["file:///C:/Work/Repo/Private.png"],
      ["\\\\?\\C:\\Work\\Repo\\Private.png"],
      ["C:\\Work\\Repo,backup\\Private.txt"], ["C:\\Users\\O'Connor\\Private\\x.png"],
      ["C:\\\\Work\\\\Repo-other\\\\Private.txt"], ["C:\\work\\\\repo\\src\\\\ok.txt", ".\\src\\ok.txt"],
      ["file:///C:/Other Name/Private.txt"],
    ]],
    ["D:\\Dir (v1)\\[repo]+.$", [["d:/Dir (v1)/[repo]+.$/source/app.js", ".\\source\\app.js"],
      ["D:\\Dir (v1)\\[repo]+.$.bak\\Private.txt"]]],
    ["\\\\server\\share\\repo", [["\\\\SERVER\\SHARE\\repo\\app.js", ".\\app.js"],
      ["\\\\server\\share\\repo-copy\\Private.txt"], ["\\\\server\\else\\repo\\Private.txt"]]],
    ["/srv/repo/", [["/srv/repo", "."], ["/srv/repo/src/file.txt", "./src/file.txt"],
      ["/srv/repo-next/Private.txt"], ["/srv/Repo/Private.txt"], ["/srv/repo/../../Private.txt"],
      ["/work/Private/a"], ["/other/srv/repo/Private/a"], ["/.env"],
      ["/srv/repo:old/Private/a"], ["/srv/repo/dir/..\\..\\Private/a"]]],
    ["C:\\", [["C:\\Users\\Private\\a.txt"]]], ["/", [["/srv/Private/file.txt"]]],
    ["\\\\server\\share\\", [["\\\\server\\share\\Private\\file.txt"]]],
  ];
  for (const [index, [cwd, examples]] of cases.entries()) {
    const mask = examples.map(([, expected = "[path]"]) => expected);
    const input = examples.map(([value]) => value);
    const wrap = values => values.map(s => "\x60" + s + "\x60").join("、");
    const jobId = "paths-" + index;
    const trace = createLiveTrace({ pluginDataDir, cwd, jobId, prompt: wrap(input) });
    trace.start({});
    trace.record("item/completed", { item: { id: "msg", type: "agentMessage", text: input.join("\n") } });
    trace.record("item/completed", { item: { id: "cmd", type: "commandExecution", command: "check",
      aggregatedOutput: input.map(v => '"' + v + '"').join("\n") } });
    trace.finish("completed");
    const { events } = readJson(path.join(pluginDataDir, "live", jobId + ".json"));
    assert.equal(events[0].text, wrap(mask), cwd);
    assert.equal(events[1].text, mask.join("\n"), cwd);
    assert.equal(events[2].output, mask.map(v => '"' + v + '"').join("\n"), cwd);
    assert(!JSON.stringify(events).includes("Private"));
  }
});

test("raw output retains credential context across throttled writes and window rollover", async t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const trace = createLiveTrace({ pluginDataDir, jobId: "tail" });
  const output = delta => trace.record("item/commandExecution/outputDelta", { itemId: "cmd", delta });
  const read = () => readJson(path.join(pluginDataDir, "live/tail.json"));
  const plan = { plan: [{ step: "Check", status: "inProgress" }] };
  assert.equal(trace.record("turn/plan/updated", plan), true);
  assert.equal(trace.record("turn/plan/updated", structuredClone(plan)), false);
  output("o".repeat(5000) + "\nAuthorization: Bearer HIDDEN");
  await delay(480);
  const partial = read();
  assert.doesNotMatch(JSON.stringify(partial), /HIDDEN/);
  output("SUFFIX\nCookie: key=HIDDEN; key2=");
  output("SUFFIX\napi_key=" + "x".repeat(10000));
  output("SUFFIX\nsafe end");
  const pem = delta => trace.record("item/fileChange/outputDelta", { itemId: "file", delta });
  pem("-----BEGIN RSA PRIVATE KEY-----\n" + "secret\n".repeat(1400));
  pem("HIDDEN\n-----END RSA PRIVATE KEY-----\ndone");
  trace.finish("completed");
  const saved = read();
  assert.doesNotMatch(JSON.stringify(saved), /SUFFIX|HIDDEN|rawOutput|secret/);
  assert(saved.events[0].output.endsWith("safe end"));
  assert(saved.events[1].output.endsWith("done"));
});

test("the sidecar uses the same preference override as the bridge", t => {
  const f = fixture(t);
  const old = process.env.CODEX_BRIDGE_PREFERENCES_FILE;
  t.after(() => { if (old === undefined) delete process.env.CODEX_BRIDGE_PREFERENCES_FILE; else process.env.CODEX_BRIDGE_PREFERENCES_FILE = old; });
  process.env.CODEX_BRIDGE_PREFERENCES_FILE = f.preferences;
  fs.writeFileSync(f.preferences, JSON.stringify({ advanced: { ui_language: "zh-CN", live_order: "newest_first" } }));
  const snapshot = readLiveSnapshot({ pluginDataDir: f.env.PLUGIN_DATA });
  assert.equal(snapshot.ui_language, "zh-CN");
  assert.equal(snapshot.live_order, "newest_first");
});

test("bridge registers only current-turn ImageView events and never publishes the private map or paths", async t => {
  const f = fixture(t);
  const pluginDataDir = f.env.PLUGIN_DATA;
  const dir = path.join(f.dir, "private-images");
  fs.mkdirSync(dir);
  const image = path.join(dir, "进度 图.PNG");
  fs.writeFileSync(image, pixel);
  fs.writeFileSync(path.join(dir, "not-viewed.png"), pixel);
  f.env.MOCK_VIEW_IMAGE = pathToFileURL(image).href;
  const { data } = await f.connect();
  const { job_id: jobId } = await data("start", { prompt: "[image-view]", cwd: f.dir });
  await data("wait", { job_id: jobId });
  const trace = readJson(path.join(pluginDataDir, "live", jobId + ".json"));
  const snapshot = readLiveSnapshot({ pluginDataDir, jobId });
  const images = snapshot.job.events.filter(e => e.type === "imageView");
  assert.equal(images.length, 1);
  assert.deepEqual(Object.keys(images[0]).sort(), ["at", "available", "basename", "image_id", "seq", "type"]);
  assert.equal(images[0].basename, "进度 图.PNG");
  assert.equal(images[0].available, true);
  const imageId = images[0].image_id;
  assert.equal(imageId, trace.events.find(e => e.type === "imageView").image_id);
  assert.match(imageId, /^[\w-]{43}$/);
  assert.doesNotMatch(JSON.stringify([trace, snapshot]), /private-images|not-viewed|file:\/\/|image-1|other-turn|other-thread/);
  const map = path.join(pluginDataDir, "live-images", jobId + ".json");
  assert.deepEqual(Object.values(readJson(map).files), [image]);
  if (process.platform !== "win32") assert.equal(fs.statSync(map).mode & 0o077, 0);
  assert.deepEqual(readLiveImage({ pluginDataDir, jobId, imageId }).body, pixel);
  forgetThreadTraces(trace.thread_id, pluginDataDir);
  assert.equal(readLiveImage({ pluginDataDir, jobId, imageId }), null);
  assert(!fs.existsSync(map));
});

test("only local approved image formats with the right signature and bounded size enter the image allowlist", t => {
  const f = fixture(t), pluginDataDir = f.env.PLUGIN_DATA;
  const dir = path.join(f.dir, "private-images");
  fs.mkdirSync(dir);
  const view = (id, file, status, type = "imageView") =>
    trace.record("item/completed", { item: { id, path: file, type, status } });
  const trace = createLiveTrace({ pluginDataDir, jobId: "images", cwd: dir, privateValues: ["private-name"] });
  trace.start({});
  const html = path.join(dir, "html.png"), large = path.join(dir, "large.png");
  fs.writeFileSync(html, "<html>not a picture</html>");
  fs.writeFileSync(large, pixel);
  fs.truncateSync(large, 16 * 1024 * 1024 + 1);
  fs.writeFileSync(path.join(f.dir, "sibling.png"), pixel);
  fs.writeFileSync(path.join(dir, "forbidden.svg"), pixel);
  const allowed = ["private-name.png", "a.jpeg", "b.jpg", "c.gif", "d.webp", "e.bmp"];
  const signatures = [pixel, "ffd8ff", "ffd8ff", "474946383961", "524946460000000057454250", "424d"];
  for (const [i, name] of allowed.entries()) {
    const bytes = Buffer.concat([Buffer.from(signatures[i], "hex"), Buffer.alloc(16)]);
    const file = path.join(dir, name);
    fs.writeFileSync(file, bytes);
    view("image" + i, i % 2 ? name : file);
  }
  const local = path.join(dir, allowed[0]);
  const link = path.join(dir, "linked.png");
  fs.linkSync(local, link);
  view("hardlink", link);
  fs.unlinkSync(link);
  for (const [i, value] of [html, large, dir, "../sibling.png", "missing.png", "forbidden.svg",
    "file://server/some/path.png", "file:///tmp/%2e%2e/other.png", "\\\\server\\share\\test.png", "file:///%ZZ",
    pathToFileURL(local).href + "?size=100", "data:image/png;base64,", "https://invalid/image.png",
    "blob:private", "C:relative.png", null, 123, "./\0.png"].entries()) view("bad" + i, value);
  view("fake", local, "completed", "imageGeneration");
  view("failed", local, "failed");
  const removed = { id: "removed", type: "ImageView", path: local };
  trace.record("item/started", { item: removed });
  trace.record("item/completed", { item: { ...removed, status: "failed" } });
  trace.finish("completed");
  const { job } = readLiveSnapshot({ pluginDataDir });
  assert.equal(job.events.length, 6);
  assert.match(job.events[0].basename, /redacted/);
  assert.doesNotMatch(JSON.stringify(job), /private-name|forbidden|sibling|html\.png|large\.png|missing|linked/);
  for (const [i, image] of job.events.entries()) {
    if (i === 0) continue; // Link count and change time of this file changed after registration.
    assert.equal(readLiveImage({ pluginDataDir, jobId: "images", imageId: image.image_id }).contentType,
      ["image/png", "image/jpeg", "image/jpeg", "image/gif", "image/webp", "image/bmp"][i]);
  }
});

test("image access binds job, retained event, file identity and private index, including removal and expiry", t => {
  const f = fixture(t), pluginDataDir = f.env.PLUGIN_DATA;
  const file = path.join(f.dir, "view.png"), other = path.join(f.dir, "unseen.png");
  fs.writeFileSync(file, pixel);
  fs.writeFileSync(other, pixel);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const run = (jobId, ephemeral = false) => {
    const trace = createLiveTrace({ pluginDataDir, jobId, ephemeral });
    trace.start({});
    trace.record("item/completed", { item: { id: "photo", type: "ImageView", path: file } });
    trace.finish("completed");
    return readLiveSnapshot({ pluginDataDir, jobId }).job?.events[0]?.image_id;
  };
  const a = run("one"), b = run("two");
  run("tmp", true);
  assert.notEqual(a, b);
  const read = (jobId = "one", imageId = a) => readLiveImage({ pluginDataDir, jobId, imageId });
  assert.deepEqual(read().body, pixel);
  assert.equal(read("two", a), null);
  assert.equal(read("one", b), null);
  assert.equal(read("tmp", a), null);
  assert.equal(read("../one"), null);
  assert.equal(read("one", "../../unseen.png"), null);
  const dir = path.join(pluginDataDir, "live-images"), index = path.join(dir, "one.json");
  assert(!fs.existsSync(path.join(dir, "tmp.json")));
  const original = readJson(index);
  fs.writeFileSync(index, JSON.stringify({ ...original, files: { [a]: other } }));
  assert.equal(read(), null);
  fs.writeFileSync(index, JSON.stringify(original));
  const hard = path.join(dir, "index.bak");
  fs.linkSync(index, hard);
  assert.equal(read(), null);
  fs.unlinkSync(hard);
  assert.deepEqual(read().body, pixel);
  fs.renameSync(file, file + ".bak");
  fs.writeFileSync(file, Buffer.concat([pixel, Buffer.from("modified")]));
  // Private snapshots keep the exact viewed image readable even after the source is overwritten or removed.
  assert.deepEqual(read().body, pixel);
  fs.unlinkSync(file);
  assert.deepEqual(read().body, pixel);
  // Tampering with or linking the private snapshot fails closed.
  const snapFile = path.join(dir, "one", a + ".png");
  assert(fs.existsSync(snapFile));
  const snapLink = path.join(dir, "one", "linked.png");
  fs.linkSync(snapFile, snapLink);
  assert.equal(read(), null);
  fs.unlinkSync(snapLink);
  assert.deepEqual(read().body, pixel);
  fs.appendFileSync(snapFile, "tampered");
  assert.equal(read(), null);
  fs.writeFileSync(file, pixel);
  const fresh = run("fresh");
  assert.deepEqual(read("fresh", fresh).body, pixel);
  now += 73 * 3600000;
  assert.equal(read("fresh", fresh), null);
  pruneLiveTraces(pluginDataDir);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("private image snapshots preserve overwritten versions side by side and fall back cleanly beyond budget", t => {
  const f = fixture(t), pluginDataDir = f.env.PLUGIN_DATA;
  const file = path.join(f.dir, "card-01.png");
  const v1 = Buffer.concat([pixel, Buffer.from("render-v1")]);
  const v2 = Buffer.concat([pixel, Buffer.from("render-v2-longer")]);
  fs.writeFileSync(file, v1);
  const trace = createLiveTrace({ pluginDataDir, jobId: "versions" });
  trace.start({});
  trace.record("item/completed", { item: { id: "view-1", type: "ImageView", path: file } });
  // Overwrite the same filename, then inspect again and delete the temporary file.
  fs.writeFileSync(file, v2);
  trace.record("item/completed", { item: { id: "view-2", type: "ImageView", path: file } });
  fs.unlinkSync(file);
  trace.finish("completed");
  const events = readLiveSnapshot({ pluginDataDir, jobId: "versions" }).job.events.filter(e => e.type === "imageView");
  assert.equal(events.length, 2);
  assert.notEqual(events[0].image_id, events[1].image_id);
  assert.deepEqual(readLiveImage({ pluginDataDir, jobId: "versions", imageId: events[0].image_id }).body, v1);
  assert.deepEqual(readLiveImage({ pluginDataDir, jobId: "versions", imageId: events[1].image_id }).body, v2);
  // Beyond the per-job snapshot budget, images fall back to the TOCTOU-checked source file.
  const tightFile = path.join(f.dir, "over-budget.png");
  fs.writeFileSync(tightFile, v2);
  const capped = createLiveTrace({ pluginDataDir, jobId: "capped", imageSnapshotBudget: 16 });
  capped.start({});
  capped.record("item/completed", { item: { id: "over", type: "ImageView", path: tightFile } });
  capped.finish("completed");
  const overId = readLiveSnapshot({ pluginDataDir, jobId: "capped" }).job.events[0].image_id;
  assert.deepEqual(readLiveImage({ pluginDataDir, jobId: "capped", imageId: overId }).body, v2);
  fs.writeFileSync(tightFile, v1);
  assert.equal(readLiveImage({ pluginDataDir, jobId: "capped", imageId: overId }), null);
});

test("a changed file between ImageView notifications is withdrawn and file URIs in command output stay redacted", t => {
  const f = fixture(t), pluginDataDir = f.env.PLUGIN_DATA;
  const name = path.join(f.dir, "private-view.png");
  fs.writeFileSync(name, pixel);
  const pathUri = pathToFileURL(name).href;
  const trace = createLiveTrace({ pluginDataDir, jobId: "changing" });
  trace.start({});
  const item = {id:"registered",type:"imageView",path:pathUri};
  trace.record("item/started", { item });
  fs.renameSync(name, name + ".bak");
  fs.writeFileSync(name, pixel);
  trace.record("item/completed", { item });
  trace.record("item/completed", { item: { type:"commandExecution",id:"cmd", command:"check",aggregatedOutput:pathUri } });
  trace.finish("completed");
  const row = readLiveSnapshot({pluginDataDir}).job;
  assert.deepEqual(row.events.map(e=>e.type),["commandExecution"]);
  assert.equal(row.events[0].output, "[path]");
  assert(!fs.existsSync(path.join(pluginDataDir, "live-images/changing.json")));
  const maps = path.join(pluginDataDir, "live-images");
  fs.mkdirSync(maps, {recursive:true});
  const old = path.join(maps,"retired.json"), pending = path.join(maps,"pending.json");
  for (const file of [old,pending]) fs.writeFileSync(file,"{}");
  fs.utimesSync(old, 1, 1);
  pruneLiveTraces(pluginDataDir);
  assert(!fs.existsSync(old) && fs.existsSync(pending));
});

test("unrelated conversations cannot read image metadata or bytes even with an explicit job selection", t => {
  const f = fixture(t), pluginDataDir = f.env.PLUGIN_DATA;
  const own = "11111111-2222-3333-4444-555555555555", other = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const file = path.join(f.dir, "approved.png"), jobId = "bound";
  fs.writeFileSync(file, pixel);
  const trace = createLiveTrace({pluginDataDir, jobId, conversationId:own});
  trace.start({});
  trace.record("item/completed", {item:{type:"imageView",path:file,id:"private-image"}});
  trace.finish("completed");
  const current = readLiveSnapshot({pluginDataDir,jobId,conversationId:own});
  const imageId = current.job.events[0].image_id;
  assert.deepEqual(readLiveImage({pluginDataDir,jobId,imageId,conversationId:own}).body,pixel);
  assert.equal(readLiveImage({pluginDataDir,jobId,imageId,conversationId:other}),null);
  const unrelated = readLiveSnapshot({pluginDataDir,jobId,conversationId:other});
  assert.deepEqual(unrelated.job.events,[]);
  assert(!JSON.stringify(unrelated).includes(imageId));
  const traceFile = path.join(pluginDataDir, "live", jobId + ".json");
  const raw = readJson(traceFile);
  raw.events.push({ type: "ImageView", path: "file:///private/unregistered.png" });
  Object.assign(raw.events[0], { path: file, basename: "C:\\private\\approved.png", extra: "private" });
  fs.writeFileSync(traceFile, JSON.stringify(raw));
  const restored = readLiveSnapshot({ pluginDataDir, jobId, conversationId: own });
  assert.deepEqual(restored.job.events, current.job.events);
});
