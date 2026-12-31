import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import { fixture, identity, readJson, root } from "./fixture.mjs";
import { cardImage, cardPreviewImage, jpegDimensions, scale, workspaceFileUri } from "../scripts/lib/live-images.mjs";
import { createLiveTrace, readLiveImage, readLiveSnapshot, readMonitorTrace } from "../scripts/lib/live-trace.mjs";

const ui = { extensions: { "io.modelcontextprotocol/ui": {} } };
const uri = "ui://codex-pair/monitor-card.html";
const html = fs.readFileSync(path.join(root, "assets/monitor-card.html"), "utf8");
const thread = "01900000-0000-7000-8000-000000000001";
const view_id = "01900000-0000-7000-8000-000000000003";
const meta = { conversationId: "v1/test/client/monitor" };
const wrong = { conversationId: "v1/test/client/other" };
const traceFile = (f, id) => path.join(f.env.PLUGIN_DATA, "live", id + ".json");
const views = new Map();
const action = (c, job_id, action, args = {}, options = {}) =>
  c.data("monitor_action", { job_id, action, view_id: views.get(job_id), ...args }, options);
async function render(c, job_id, options) {
  const response = await c.rpc("tools/call", { name: "codex_app_monitor_card", arguments: { job_id }, _meta: options?.meta });
  if (response._meta?.view_id) {
    views.set(job_id, response._meta.view_id);
    const { status } = response.structuredContent;
    assert.deepEqual(response.content, [{ type: "text", text: "Codex Pair · " + status }]);
    assert.deepEqual(Object.keys(response.structuredContent).sort(), ["job_id", "status", "ui_language"]);
    const first = response._meta.initial_snapshot;
    assert.equal(first.job_id, job_id);
    assert.equal(first.status, status);
    assert.doesNotMatch(JSON.stringify(response._meta), /"summary"|"report"|"images?"|image_id|data_uri|thread_id|private prompt|Working/);
  } else {
    assert.equal(response._meta?.initial_snapshot, undefined);
  }
  return response.structuredContent;
}
async function snapshot(c, job_id, ready = () => true, options) {
  for (let i = 0; i < 60; i++) {
    const state = await action(c, job_id, "snapshot", {}, options);
    if (ready(state)) return state;
    await delay(50);
  }
  assert.fail("Monitor snapshot did not reach expected state.");
}

test("only a UI-capable host can discover or invoke the independent inline resource and app callbacks", async t => {
  const f = fixture(t);
  for (const capabilities of [{}, { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/plain"] } } }]) {
    const c = await f.connect(false, capabilities);
    const { tools } = await c.rpc("tools/list");
    assert.equal(tools.length, 9);
    assert(!tools.some(tool => tool.name.includes("monitor")));
    assert(!(await c.rpc("resources/list")).resources.some(item => item.uri === uri));
    await assert.rejects(c.rpc("resources/read", { uri }), /Unknown resource/);
    for (const name of ["codex_app_monitor_card", "codex_app_monitor_action"]) {
      await assert.rejects(c.rpc("tools/call", { name, arguments: { job_id: thread } }), /Unknown tool/);
    }
  }
  const c = await f.connect(false, ui);
  const tools = (await c.rpc("tools/list")).tools;
  for (const name of ["start", "continue", "review", "wait", "control"]) {
    assert(!tools.find(tool => tool.name === "codex_app_" + name)._meta?.ui);
  }
  const display = tools.find(tool => tool.name === "codex_app_monitor_card");
  assert.deepEqual(display._meta, { ui: { resourceUri: uri } });
  assert.deepEqual(display.inputSchema.required, ["job_id"]);
  assert.deepEqual(Object.keys(display.inputSchema.properties), ["job_id"]);
  const callback = tools.find(tool => tool.name === "codex_app_monitor_action");
  assert.deepEqual(callback._meta, { ui: { visibility: ["app"] } });
  assert.deepEqual(callback.inputSchema.properties.action.enum,
    ["snapshot", "image", "image_preview", "details", "prepare_cancel", "cancel", "open_in_codex"]);
  assert.deepEqual(callback.inputSchema.properties.section.enum, ["commands", "failures", "changes", "summary"]);
  assert(!("prompt" in callback.inputSchema.properties));
  const descriptor = (await c.rpc("resources/list")).resources.find(res => res.uri === uri);
  const [content] = (await c.rpc("resources/read", { uri })).contents;
  for (const resource of [descriptor, content]) {
    assert.equal(resource.mimeType, "text/html;profile=mcp-app");
    assert.deepEqual(resource._meta, { ui: { prefersBorder: false }, "com.google.antigravity/ui": { scrollable: false } });
  }
  assert.equal(content.text, html);
  assert(html.includes("default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"));
  assert.doesNotMatch(html, /(?:\bfetch\s*\(|\bXMLHttpRequest|\.innerHTML|<iframe|<link |<script src|ui\/open-link|sidecar:|https?:\/\/)/i);
  await c.data("monitor_card", { job_id: "../live" }, { error: true });
  await c.data("monitor_card", { job_id: thread, action: "cancel" }, { error: true });
  assert.equal((await render(c, thread)).status, "expired");
});

test("start, continue and review recommend one card before one wait, never when disabled or ephemeral", async t => {
  const f = fixture(t, { MOCK_THREAD_ID: thread, MOCK_REVIEW_PROMPT: "[hold]" });
  const c = await f.connect(false, ui);
  assert((await c.data("preferences", { action: "get" })).advanced.inline_monitor_card);
  const run = async (name, args, enabled) => {
    const r = await c.rpc("tools/call", { name: "codex_app_" + name, arguments: args });
    const { inline_card_recommended, next_action, job_id } = r.structuredContent;
    assert.equal(inline_card_recommended, enabled);
    assert.equal(next_action.split("codex_app_wait(").length, 2);
    assert(next_action.includes('codex_app_wait(job_id="' + job_id + '") once without wait_seconds.'));
    assert(r.content[0].text.includes("next_action: " + next_action));
    assert.equal(r.content[0].text.split("\n").includes("inline_card_recommended: true"), enabled);
    if (enabled) {
      assert(next_action.startsWith('Call codex_app_monitor_card(job_id="' + job_id + '") once. Then call codex_app_wait'));
      const card = await render(c, job_id);
      assert.deepEqual(Object.keys(card).sort(), ["job_id", "status", "ui_language"]);
      assert.equal(card.status, "running");
      if (args.client_request_key) {
        const repeated = await c.rpc("tools/call", { name: "codex_app_" + name, arguments: args });
        assert.doesNotMatch(repeated.content[0].text, /inline_card_recommended:|codex_app_monitor_card/);
        const retry = repeated.structuredContent;
        assert.equal(retry.inline_card_recommended, false);
        assert.doesNotMatch(retry.next_action, /monitor_card/);
      }
    } else {
      assert.doesNotMatch(JSON.stringify(r), /codex_app_monitor_card|ui:\/\//);
    }
    await c.data("control", { action: "cancel", job_id });
  };
  for (const enabled of [true, false]) {
    if (!enabled) {
      await c.data("preferences", { action: "set", advanced: { inline_monitor_card: false } });
      assert(c.notifications.some(n => n.method === "notifications/tools/list_changed"));
      const { tools } = await c.rpc("tools/list");
      assert(!tools.some(tool => tool.name === "codex_app_monitor_card"));
      await assert.rejects(c.rpc("tools/call", { name: "codex_app_monitor_card", arguments: { job_id: thread } }), /Unknown tool/);
    }
    await run("start", { cwd: f.dir, prompt: "[hold]", client_request_key: "launch-" + enabled }, enabled);
    await run("continue", { thread_id: thread, prompt: "[hold]" }, enabled);
    await run("review", { cwd: f.dir, target: "uncommitted" }, enabled);
    await run("start", { ephemeral: true, prompt: "[hold]" }, false);
  }
  await c.data("preferences", { action: "reset" });
  assert((await c.rpc("tools/list")).tools.some(tool => tool.name === "codex_app_monitor_card"));
});

test("card and inspector share native progress, card actions stay scoped to one task and expose no steering", async t => {
  const f = fixture(t, { MOCK_THREAD_ID: thread });
  const log = path.join(f.dir, "handler.log");
  f.env.CODEX_BRIDGE_OPENER_JS = path.join(f.dir, "stub.mjs");
  fs.writeFileSync(f.env.CODEX_BRIDGE_OPENER_JS, 'import fs from "node:fs"; fs.writeFileSync("handler.log", process.argv[2])');
  const c = await f.connect(false, ui);
  const { job_id } = await c.data("start", { cwd: f.dir, title: "Verify", prompt: "[hold][trace] private prompt" }, { meta });
  const receipt = await render(c, job_id, { meta });
  assert.equal(receipt.job_id, job_id);
  assert(views.get(job_id));
  await c.data("monitor_action", { job_id, action: "snapshot" }, { meta, error: true });
  assert.equal((await action(c, job_id, "snapshot", { view_id: thread }, { meta })).status, "expired");
  assert.equal((await render(c, job_id, { meta: wrong })).status, "expired");
  const state = await snapshot(c, job_id, s => !!s.summary, { meta });
  assert.equal(state.title, "Verify");
  assert.equal(state.summary, "Working");
  assert.equal(state.report.current, "Working");
  assert(Number.isSafeInteger(state.report.seq));
  assert.deepEqual(Object.keys(state.report).sort(), ["current", "previous", "segment_id", "seq", "streaming", "truncated"]);
  assert.equal((await snapshot(c, job_id)).summary, "Working");
  assert(!JSON.stringify(readLiveSnapshot({ pluginDataDir: f.env.PLUGIN_DATA, jobId: job_id })).includes(views.get(job_id)));
  assert.deepEqual([state.progress.command_count, state.progress.failed_command_count, state.progress.edit_count], [1, 0, 1]);
  assert(!("can_steer" in state) && state.can_cancel && !state.can_open);
  assert.doesNotMatch(JSON.stringify(state), /private prompt|another turn|private reasoning|Checking the diff|node --test|project_hash|thread_id|storage_path/);
  const inspected = await c.data("inspect", { action: "jobs", job_id }, { meta });
  assert.equal(state.progress.phase_code, inspected.progress.phase_code);
  assert.equal(state.progress.plan_current, "Check changes");
  assert.equal(state.progress.plan_total, 1);
  assert.deepEqual({ ...state.progress, elapsed_seconds: inspected.progress.elapsed_seconds }, inspected.progress);
  const control = (kind, args = {}, other = {}) => action(c, job_id, kind, args, { meta, ...other });
  assert.equal((await control("snapshot", {}, { meta: wrong })).status, "expired");
  await control("steer", { prompt: "finish" }, { error: true });
  assert.equal((await control("prepare_cancel", {}, { meta: wrong })).status, "expired");
  assert.equal((await control("open_in_codex")).status, "unavailable");
  await control("open_in_codex", { thread_id: thread }, { error: true });
  assert(!fs.existsSync(log));
  assert.equal(f.events("turn/steer").length, 0);
  const other = await f.connect(false, ui);
  const peer = await snapshot(other, job_id, undefined, { meta });
  assert.equal(peer.summary, "Working");
  assert(!peer.can_cancel);
  assert.equal((await action(other, job_id, "prepare_cancel", {}, { meta })).status, "other_process");
  const wait = c.data("wait", { job_id }, { meta });
  assert.equal((await c.data("control", { job_id, action: "steer", prompt: "finish" }, { meta })).status, "steered");
  assert.equal((await wait).status, "completed");
  assert.equal(f.events("turn/steer").length, 1);
  const complete = await control("snapshot");
  assert.equal(complete.status, "completed");
  assert.equal(complete.progress.phase_code, "finished");
  assert.equal(complete.progress.plan_done, 0);
  assert.equal(complete.summary, "");
  assert(!("report" in complete));
  assert(!complete.can_cancel && complete.can_open);
  assert.equal((await control("open_in_codex")).status, "opened");
  assert.equal(fs.readFileSync(log, "utf8"), "codex://threads/" + thread);
  const next = await c.data("continue", { thread_id: thread, prompt: "[hold]" }, { meta });
  assert(!(await control("snapshot")).can_open);
  assert.equal((await control("open_in_codex")).status, "unavailable");
  await c.data("control", { action: "cancel", job_id: next.job_id }, { meta });
  await c.close();
  const retained = await snapshot(other, job_id, undefined, { meta });
  assert.equal(retained.status, "completed");
  assert.equal((await snapshot(other, job_id)).status, "completed");
  assert.equal(retained.summary, complete.summary);
  assert(retained.can_open);
  const file = traceFile(f, job_id);
  const raw = readJson(file);
  fs.writeFileSync(file, JSON.stringify({ ...raw, progress: { ...raw.progress, injected: "untrusted data",
    eta_range_seconds: ["file:///secret", 1] } }));
  const filtered = await snapshot(other, job_id);
  assert.deepEqual(filtered.progress, complete.progress);
  assert.doesNotMatch(JSON.stringify(filtered), /injected|untrusted data|file:\/\/\/secret/);
  fs.writeFileSync(file, JSON.stringify({ ...readJson(file), finished_at: Date.now() - 4 * 86400000 }));
  assert.deepEqual(await snapshot(other, job_id, undefined, { meta }), { job_id, status: "expired", ui_language: null });
  assert.equal((await render(other, job_id, { meta })).status, "expired");
});

test("details require a matching view and conversation, and only the active local job offers fileView", async t => {
  const f = fixture(t), c = await f.connect(false, ui);
  const file = path.join(f.dir, "src", "app.js");
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, "not returned");
  const { job_id } = await c.data("start", { cwd: f.dir, prompt: "[hold][trace] private prompt" }, { meta });
  await render(c, job_id, { meta });
  const state = await snapshot(c, job_id, s => s.summary && s.file_count, { meta });
  assert.equal(state.file_count, 1);
  assert.doesNotMatch(JSON.stringify(state), /file_uri|file:\/\/|app\.js|private prompt|node --test/);
  const get = (section, client = c) => action(client, job_id, "details", { section }, { meta });
  for (const section of ["commands", "failures", "changes", "summary"]) {
    assert.equal((await action(c, job_id, "details", { section }, { meta: wrong })).status, "expired");
    assert.equal((await action(c, job_id, "details", { section, view_id }, { meta })).status, "expired");
    const result = await get(section);
    assert.equal(result.status, "ok");
    assert.equal(result.section, section);
    assert.doesNotMatch(JSON.stringify(result), /private prompt|private reasoning|Checking the diff|not returned|live-images/);
  }
  for (const args of [{}, { section: "all" }, { section: ["changes"] }, { section: "changes", cwd: f.dir },
    { section: "summary", path: file }, { section: "commands", limit: 90 }]) {
    await action(c, job_id, "details", args, { meta, error: true });
  }
  const commands = await get("commands");
  assert.equal(commands.commands.length, 1);
  assert.match(commands.commands[0].command, /node --test/);
  assert.equal(commands.commands[0].output, undefined);
  assert.deepEqual((await get("failures")).commands, []);
  assert.equal((await get("summary")).text, "Working");
  assert.deepEqual((await get("changes")).files, [{ path: "src/app.js", file_uri: pathToFileURL(file).href }]);
  const other = await f.connect(false, ui);
  assert.deepEqual((await get("changes", other)).files, [{ path: "src/app.js" }]);
  const raw = readJson(traceFile(f, job_id));
  assert(!("cwd" in raw) && !JSON.stringify(raw).includes(JSON.stringify(f.dir).slice(1, -1)));
  fs.unlinkSync(file);
  assert.deepEqual((await get("changes")).files, [{ path: "src/app.js" }]);
  await c.data("control", { action: "cancel", job_id }, { meta });
  assert.deepEqual(await get("summary"), { status: "unavailable" });
});

test("detail projections cap recent commands, failure tails, distinct paths and Unicode text after redaction", t => {
  const f = fixture(t), pluginDataDir = f.env.PLUGIN_DATA;
  const opts = { pluginDataDir, jobId: thread, monitorId: view_id, conversationId: meta.conversationId, cwd: f.dir };
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const trace = createLiveTrace({ ...opts, privateValues: ["private-value"], deferWrite: true });
  trace.start({});
  function item(type, id, props) {
    trace.record("item/completed", { item: { type, id, ...props } });
  }
  for (let i = 1; i <= 13; i++) {
    item("commandExecution", "cmd" + i, { command: "check " + i + "\n --token=hidden-value private-value data/live-images/id/hidden.png " + "😀".repeat(420),
      status: i === 11 ? "failed" : "completed", exitCode: i % 2 ? 0 : 17,
      aggregatedOutput: "First line\n  Last line " + i + " password=hidden-value private-value live-images\\id\\hidden.png " + "测".repeat(200) + "\n" });
  }
  const changes = Array.from({ length: 24 }, (_, i) => ({ path: "src/" + i + ".js" }));
  changes.push({ path: "src/private-value" }, { path: "../foreign" }, { path: "data/live-images/id/hidden.png" });
  item("fileChange", "edit", { changes });
  item("fileChange", "edit2", { changes });
  item("agentMessage", "old", { text: "older report" });
  now += 500;
  item("agentMessage", "latest", { text: "Progress\nBearer hidden-value private-value ./live-images/id/hidden.png " + "😀".repeat(4200) + "beyond" });
  const read = section => readMonitorTrace({ ...opts, action: "details", section, viewId: view_id }).details;
  const commands = read("commands"), failures = read("failures");
  assert.equal(commands.commands.length, 5);
  assert.equal(failures.commands.length, 5);
  assert.equal(commands.failed_count, 7);
  assert.deepEqual(failures.commands.map(c => c.command.split(" ")[1]), ["12", "11", "10", "8", "6"]);
  assert.equal(commands.commands[0].status, "completed");
  assert.equal(commands.commands[0].output, undefined);
  assert.equal(failures.commands[0].exit_code, 17);
  for (const command of failures.commands) {
    assert.equal(command.status, "failed");
    assert.equal(Array.from(command.command).length, 400);
    assert.doesNotMatch(command.command, /[\r\n]/);
    assert.match(command.output, /^Last line/);
    assert.equal(Array.from(command.output).length, 180);
  }
  const files = read("changes"), summary = read("summary");
  assert.deepEqual([files.edit_count, files.file_count, files.files.length], [2, 25, 20]);
  assert.deepEqual(files.files[0], { path: "src/0.js" });
  assert.equal(Array.from(summary.text).length, 4000);
  assert(summary.truncated && summary.text.startsWith("Progress\n[redacted]"));
  assert.doesNotMatch(JSON.stringify([commands, failures, files, summary]),
    /beyond|older report|First line|private-value|hidden-value|foreign|live-images|hidden\.png|\\ud[89ab][0-9a-f]{2}/i);
  assert.equal(readMonitorTrace({ ...opts, action: "details", section: "commands", viewId: "wrong" }), null);
  assert.equal(readMonitorTrace({ ...opts, action: "details", section: "summary", viewId: view_id, ...wrong }), null);
  trace.forget();
  assert.equal(readMonitorTrace({ ...opts, action: "details", section: "commands", viewId: view_id }), null);
});

test("pending input and review support only freshly confirmed cancellation of the same live job", async t => {
  const f = fixture(t, { MOCK_REVIEW_PROMPT: "[hold]" }), c = await f.connect(false, ui);
  const ask = await c.data("start", { cwd: f.dir, prompt: "[hold][question]" });
  const review = await c.data("review", { cwd: f.dir, target: "uncommitted" });
  for (const job of [ask, review]) {
    await render(c, job.job_id);
    const state = await snapshot(c, job.job_id, s => job !== ask || s.phase === "waiting_input");
    assert(state.can_cancel && !("steer_reason" in state));
    if (job === ask) assert.equal(state.progress.phase_code, "waiting_input");
    await action(c, job.job_id, "cancel", {}, { error: true });
  }
  const prepare = async job => (await action(c, job.job_id, "prepare_cancel")).confirmation_id;
  const cancel = (job, confirmation_id) => action(c, job.job_id, "cancel", { confirmation_id });
  const old = await prepare(ask), confirm = await prepare(ask);
  assert.notEqual(old, confirm);
  assert.equal((await cancel(ask, old)).status, "confirmation_required");
  assert.equal((await cancel(review, confirm)).status, "confirmation_required");
  assert.equal(f.events("turn/interrupt").length, 0);
  assert.equal(f.events("turn/steer").length, 0);
  assert.equal((await cancel(ask, confirm)).status, "cancelled");
  assert.equal((await cancel(ask, confirm)).status, "not_running");
  assert.equal((await cancel(review, await prepare(review))).status, "cancelled");
  assert.equal((await snapshot(c, ask.job_id)).status, "cancelled");
  assert.equal(f.events("turn/interrupt").length, 2);
});

// Like the visible card, defer a busy decoder once. A second busy response
// still fails the calling test's exact result and payload checks.
async function imageWithRetry(request) {
  const result = await request();
  if (result.status !== "retry_later") return result;
  assert.deepEqual(result, { status: "retry_later" });
  await delay(2000);
  return request();
}

test("only twenty recent ImageViews are eligible, with distinct thumbnail and preview budgets and no path arguments", async t => {
  const f = fixture(t);
  const files = ["first", "small", "limit", "large", "unviewed", "latest"].map((name, i) => {
    const file = path.join(f.dir, name + ".png");
    const size = [40, 41, 640 * 1024, 640 * 1024 + 1, 42, 180 * 1024][i];
    const data = Buffer.alloc(size);
    Buffer.from("89504e470d0a1a0a", "hex").copy(data);
    fs.writeFileSync(file, data);
    return file;
  });
  f.env.MOCK_VIEW_IMAGE = files[0];
  const more = Array.from({ length: 16 }, (_, i) => path.join(f.dir, "middle-" + i + ".png"));
  for (const file of more) fs.copyFileSync(files[0], file);
  f.env.MOCK_MORE_VIEWS = JSON.stringify([...more, pathToFileURL(files[1]).href, files[2], files[3], files[5]]);
  const c = await f.connect(false, ui);
  const { job_id } = await c.data("start", { cwd: f.dir, prompt: "[hold][image-view]" }, { meta });
  await render(c, job_id, { meta });
  const state = await snapshot(c, job_id, s => s.image_count === 21, { meta });
  assert.equal(state.images.length, 20);
  assert.deepEqual(Object.keys(state.images[0]).sort(), ["at", "available", "basename", "image_id", "seq"]);
  assert.deepEqual(state.images.slice(-4).map(e => e.basename), ["small.png", "limit.png", "large.png", "latest.png"]);
  assert.doesNotMatch(JSON.stringify(state), /file:|\.bridge-test-|unviewed|first\.png/);
  const first = readJson(traceFile(f, job_id)).events.find(e => e.type === "imageView");
  const [small, limit, large, latest] = state.images.slice(-4);
  const image = (e, job = job_id, scope = meta) => action(c, job, "image", { image_id: e.image_id }, { meta: scope });
  assert.equal((await image(first)).status, "unavailable");
  const preview = (e, scope = meta) => action(c, job_id, "image_preview", { image_id: e.image_id }, { meta: scope });
  assert.equal((await preview(first)).status, "unavailable");
  assert.equal((await preview(state.images[0])).status, "ok");
  assert.equal((await preview(small, wrong)).status, "expired");
  assert.equal((await image(small, job_id, wrong)).status, "expired");
  assert.equal((await action(c, thread, "image", { image_id: small.image_id, view_id: views.get(job_id) }, { meta })).status, "expired");
  const another = await c.data("start", { cwd: f.dir, prompt: "[hold][image-view]" }, { meta });
  await render(c, another.job_id, { meta });
  assert.equal((await action(c, job_id, "image", { image_id: small.image_id, view_id: views.get(another.job_id) }, { meta })).status, "expired");
  assert.equal((await action(c, job_id, "image_preview", { image_id: small.image_id, view_id: views.get(another.job_id) }, { meta })).status, "expired");
  assert.equal((await action(c, another.job_id, "image_preview", { image_id: small.image_id }, { meta })).status, "unavailable");
  assert.equal((await action(c, job_id, "image", { image_id: small.image_id })).status, "ok");
  assert.equal((await image(small, another.job_id)).status, "unavailable");
  for (const args of [{}, { image_id: "../unviewed.png" }, { image_id: small.image_id, path: files[4] }]) {
    await action(c, job_id, "image", args, { meta, error: true });
    await action(c, job_id, "image_preview", args, { meta, error: true });
  }
  const originalSmall = "data:image/png;base64," + fs.readFileSync(files[1], "base64");
  assert.equal((await image(small)).data_uri, originalSmall);
  assert.deepEqual(await preview(small), { status: "ok", original: true, data_uri: originalSmall,
    file_uri: pathToFileURL(files[1]).href });
  assert.equal(Buffer.from((await image(latest)).data_uri.split(",")[1], "base64").length, 180 * 1024);
  const response = await c.rpc("tools/call", { name: "codex_app_monitor_action", _meta: meta,
    arguments: { job_id, view_id: views.get(job_id), action: "image_preview", image_id: limit.image_id } });
  assert.equal(response.structuredContent.original, true);
  assert.deepEqual(Buffer.from(response.structuredContent.data_uri.split(",")[1], "base64"), fs.readFileSync(files[2]));
  assert(Buffer.byteLength(JSON.stringify(response)) < 896 * 1024);
  assert.deepEqual(await imageWithRetry(() => image(limit)), { status: "unavailable" });
  assert.deepEqual(await imageWithRetry(() => image(large)), { status: "unavailable" });
  assert.equal(readLiveImage({ pluginDataDir: f.env.PLUGIN_DATA, jobId: job_id, imageId: large.image_id,
    conversationId: meta.conversationId }).body.length, 640 * 1024 + 1);
  fs.appendFileSync(files[1], "changed");
  assert.equal((await image(small)).data_uri, originalSmall);
  assert.deepEqual(await preview(small), { status: "ok", original: true, data_uri: originalSmall });
  fs.unlinkSync(path.join(f.env.PLUGIN_DATA, "live-images", job_id, small.image_id + ".png"));
  assert.equal((await image(small)).status, "unavailable");
  assert.equal((await preview(small)).status, "unavailable");
  for (const id of [another.job_id, job_id]) await c.data("control", { action: "cancel", job_id: id }, { meta });
  fs.unlinkSync(traceFile(f, job_id));
  assert.equal((await image(limit)).status, "expired");
  assert.equal((await preview(limit)).status, "expired");
});

test("web previews pass verified bytes through without a child process, and LRU hits still reauthorize", async t => {
  const exec = t.mock.method(childProcess, "execFile", () => { throw Error("unexpected conversion"); });
  const calls = [], id = i => String(i).padStart(43, "p");
  const get = (i, source) => cardPreviewImage(id(i), verify => {
    calls.push(verify);
    return source;
  });
  for (const [i, format] of ["png", "jpeg", "webp", "gif"].entries()) {
    const source = { body: Buffer.alloc(640 * 1024, i), contentType: "image/" + format };
    const image = await get(i, source);
    assert.equal(image.body, source.body);
    assert.equal(image.contentType, source.contentType);
    assert.equal(image.original, true);
  }
  assert.deepEqual(calls, [false, false, false, false]);
  const png = { body: Buffer.alloc(1024), contentType: "image/png" };
  for (let i = 4; i < 8; i++) await get(i, png);
  calls.length = 0;
  await get(0, png);
  await get(8, png);
  assert.equal((await get(0, png)).body.length, 640 * 1024);
  assert.equal((await get(1, png)).body.length, png.body.length);
  assert.equal(await get(0, undefined), undefined);
  assert.deepEqual(calls, [true, false, true, false, true]);
  assert.equal(exec.mock.callCount(), 0);
});

test("an 848×2080 PNG passes through intact, without granting access to siblings, links or private snapshots", async t => {
  const f = fixture(t), cwd = path.join(f.dir, "project"), sibling = cwd + "-other";
  fs.mkdirSync(cwd);
  fs.mkdirSync(sibling);
  const outside = path.join(sibling, "screen.png"), folder = path.join(cwd, "shots");
  fs.mkdirSync(folder);
  const source = path.join(folder, "screen.png");
  // A valid one-color, 1-bit PNG with a long run of zeros in IDAT.
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAA1AAAAggAQMAAAAV8EVJAAAAA1BMVEX///+nxBvIAAAACXBIWXMAAAPo" +
    "AAAD6AG1e1JrAAAA70lEQVR42u3BMQEAAADCoPVPbQ0Po" + "A".repeat(287) + "4N8AZY0AARdFLZkAAAAASUVORK5CYII=", "base64");
  assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [848, 2080]);
  for (const file of [outside, source]) fs.writeFileSync(file, bytes);
  const fileView = name => workspaceFileUri(f.env.PLUGIN_DATA, cwd, name);
  assert.equal(fileView("shots/screen.png"), pathToFileURL(source).href);
  const alias = path.join(f.dir, "alias");
  fs.symlinkSync(cwd, alias, process.platform === "win32" ? "junction" : "dir");
  assert.equal(workspaceFileUri(f.env.PLUGIN_DATA, alias, "shots/screen.png"), undefined);
  for (const name of [cwd, folder, outside, "../project-other/screen.png", "missing", "file://server/no", "shots/screen.png:secret"]) {
    assert.equal(fileView(name), undefined);
  }
  const privateFile = path.join(f.env.PLUGIN_DATA, "live-images", "preview.png");
  fs.mkdirSync(path.dirname(privateFile), { recursive: true });
  fs.writeFileSync(privateFile, bytes);
  assert.equal(workspaceFileUri(f.env.PLUGIN_DATA, f.dir, privateFile), undefined);
  const hard = path.join(cwd, "linked.png");
  fs.linkSync(outside, hard);
  assert.equal(fileView(hard), undefined);
  fs.unlinkSync(hard);
  f.env.MOCK_VIEW_IMAGE = source;
  f.env.MOCK_MORE_VIEWS = JSON.stringify([outside, privateFile]);
  const c = await f.connect(false, ui);
  const { job_id } = await c.data("start", { cwd, prompt: "[hold][image-view]" }, { meta });
  await render(c, job_id, { meta });
  const state = await snapshot(c, job_id, s => s.image_count >= 2, { meta });
  const preview = i => action(c, job_id, "image_preview", { image_id: state.images[i].image_id }, { meta });
  const original = await preview(0);
  assert.equal(original.file_uri, pathToFileURL(source).href);
  assert.equal(original.original, true);
  assert.deepEqual(Buffer.from(original.data_uri.split(",")[1], "base64"), bytes);
  for (let i = 1; i < state.images.length; i++) {
    const result = await preview(i);
    assert.equal(result.status, "ok");
    assert(!("file_uri" in result));
    assert(!JSON.stringify(result).includes("live-images"));
  }
  fs.renameSync(folder, path.join(cwd, "saved"));
  fs.symlinkSync(sibling, folder, process.platform === "win32" ? "junction" : "dir");
  assert.equal(fileView("shots/screen.png"), undefined);
  assert.deepEqual(await preview(0), { status: "ok", original: true, data_uri: "data:image/png;base64," + bytes.toString("base64") });
  await c.data("control", { action: "cancel", job_id }, { meta });
});

// Minimal headers for the simulated encoder. The 4K MCP case below still uses
// the platform's real decoder and encoder.
function jpegFrame(width, height, marker = 0xc0) {
  const header = Buffer.from("ffd8ffc0000b080000000001011100", "hex");
  header[3] = marker;
  header.writeUInt16BE(height, 7);
  header.writeUInt16BE(width, 9);
  return header;
}

function pngHeader(width, height) {
  const header = Buffer.alloc(33);
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(header);
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

test("JPEG dimensions skip embedded APP thumbnails, tables and fill bytes and stop before scan data", () => {
  const embedded = jpegFrame(32, 18);
  const app = Buffer.from("ffd8ffe10000", "hex");
  app.writeUInt16BE(embedded.length + 2, 4);
  for (const marker of [0xc0, 0xc1, 0xc2]) {
    const frame = jpegFrame(480, 270, marker);
    const jpeg = Buffer.concat([app, embedded, Buffer.from("ffc40004ffc0ff", "hex"), frame.subarray(2)]);
    assert.deepEqual(jpegDimensions(jpeg), { width: 480, height: 270 });
    for (let i = 0; i < jpeg.length; i++) assert.equal(jpegDimensions(jpeg.subarray(0, i)), undefined);
  }
  for (const prefix of ["", "ffd8ffe00000", "ffd8ffe00001", "ffd8ffe0ffff", "ffd8ffda", "ffd8ffd9", "ffd8ff00"]) {
    assert.equal(jpegDimensions(Buffer.concat([Buffer.from(prefix, "hex"), embedded.subarray(2)])), undefined);
  }
  assert.equal(jpegDimensions(jpegFrame(0, 270)), undefined);
  const bad = jpegFrame(480, 270);
  bad[11] = 3; // component count disagrees with the segment length
  assert.equal(jpegDimensions(bad), undefined);
});

// Exercise the actual execFile wrapper, private files and cleanup on every OS.
function mockSips(t, respond) {
  const calls = [];
  t.mock.method(childProcess, "execFile", (exe, args, options, done) => {
    const stdin = new EventEmitter();
    stdin.end = (...chunks) => {
      const output = args.at(-2) === "--out" ? args.at(-1) : undefined;
      const input = args.at(output ? -3 : -1);
      const flags = args.slice(0, output ? -3 : -1);
      const call = { exe, flags, options, input, output, chunks, bytes: fs.readFileSync(input) };
      calls.push(call);
      const result = respond(call, calls.length - 1);
      if (output && Buffer.isBuffer(result)) fs.writeFileSync(output, result, { flag: "wx" });
      stdin.emit("error", Object.assign(new Error("unused pipe closed"), { code: "EPIPE" }));
      queueMicrotask(() => done(result instanceof Error ? result : null, output ? Buffer.from("sips log") : result));
    };
    return { stdin };
  });
  t.after(() => {
    for (const call of calls) {
      assert.equal(call.exe, "/usr/bin/sips");
      assert.deepEqual(call.chunks, []);
      assert.equal(fs.existsSync(path.dirname(call.input)), false);
    }
  });
  return calls;
}

test("macOS thumbnails use a typed private source and retry an oversized or unscaled JPEG at the same edge", async t => {
  t.mock.method(Date, "now", () => 0);
  const source = { contentType: "image/png", body: pngHeader(3840, 2160) };
  const jpeg = Buffer.alloc(180 * 1024);
  jpegFrame(480, 270, 0xc2).copy(jpeg);
  const outputs = [Buffer.concat([jpeg, Buffer.alloc(1)]), jpeg, jpegFrame(3840, 2160), jpeg, jpeg];
  const calls = mockSips(t, (_, i) => outputs[i]);
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(await scale(source, false, "darwin"), { contentType: "image/jpeg", body: jpeg });
  }
  assert.equal(calls.length, 5);
  for (const [i, call] of calls.entries()) {
    assert.equal(path.basename(call.input), "source.png");
    assert.deepEqual(call.bytes, source.body);
    assert.equal(path.dirname(call.output), path.dirname(call.input));
    assert.equal(path.extname(call.output), ".jpg");
    assert.deepEqual(call.flags, [i % 2 ? "--resampleWidth" : "-Z", "480", "-s", "format", "jpeg",
      "-s", "formatOptions", i % 2 ? "normal" : "85"]);
    assert.equal(call.options.timeout, 10000);
  }
  assert.notEqual(calls[0].input, calls[2].input);
});

test("macOS previews try PNG then JPEG from the original with one 12 second deadline and an inclusive 640 KiB limit", async t => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const source = { contentType: "image/jpeg", body: jpegFrame(3840, 2160) };
  const large = Buffer.alloc(640 * 1024 + 1);
  const jpeg = Buffer.alloc(640 * 1024);
  jpegFrame(1920, 1080).copy(jpeg);
  const calls = mockSips(t, ({ flags }, i) => {
    now += 1000;
    if (i === 2) return jpeg;
    if (i === 7) return jpegFrame(1280, 720);
    const width = Number(flags[1]);
    (flags.includes("png") ? pngHeader : jpegFrame)(width, width * 9 / 16).copy(large);
    return large;
  });
  assert.deepEqual(await scale(source, true, "darwin"), { contentType: "image/jpeg", body: jpeg });
  assert.equal(calls.length, 3);
  assert.deepEqual(await scale(source, true, "darwin"), { contentType: "image/jpeg", body: jpegFrame(1280, 720) });
  assert.deepEqual(calls.slice(3).map(c => c.flags), [
    ["-Z", "1600", "-s", "format", "png"],
    ["-Z", "1440", "-s", "format", "png"],
    ["-Z", "1920", "-s", "format", "jpeg", "-s", "formatOptions", "92"],
    ["-Z", "1600", "-s", "format", "jpeg", "-s", "formatOptions", "90"],
    ["-Z", "1280", "-s", "format", "jpeg", "-s", "formatOptions", "85"],
  ]);
  assert.deepEqual(calls.map(c => c.options.timeout), [12000, 11000, 10000, 12000, 11000, 10000, 9000, 8000]);
  for (const call of calls) {
    assert.equal(path.basename(call.input), "source.jpg");
    assert.deepEqual(call.bytes, source.body);
    assert.equal(path.extname(call.output), call.flags.includes("png") ? ".png" : ".jpg");
  }
});

test("macOS re-encodes small images without upscaling or repeating identical PNG attempts", async t => {
  const source = { contentType: "image/png", body: pngHeader(240, 360) };
  const calls = mockSips(t, ({ output }, i) => {
    if (!output) return Buffer.from("  pixelWidth: 240\n  pixelHeight: 360\n");
    if (i === 1) return Buffer.alloc(640 * 1024 + 1);
    return output.endsWith(".png") ? source.body : jpegFrame(240, 360);
  });
  assert.deepEqual((await scale(source, false, "darwin")).body, jpegFrame(240, 360));
  assert.equal((await scale(source, true, "darwin")).contentType, "image/jpeg");
  const bmp = { contentType: "image/bmp", body: Buffer.from("BM") };
  assert.deepEqual(await scale(bmp, true, "darwin"), source);
  assert.equal(path.basename(calls[3].input), "source.bmp");
  assert.deepEqual(calls.map(c => c.flags), [
    ["-s", "format", "jpeg", "-s", "formatOptions", "85"],
    ["-s", "format", "png"],
    ["-s", "format", "jpeg", "-s", "formatOptions", "92"],
    ["-g", "pixelWidth", "-g", "pixelHeight"],
    ["-s", "format", "png"],
  ]);
});

test("macOS distinguishes unusable output from transient decoder failures and an exhausted preview deadline", async t => {
  let now = 0, result;
  t.mock.method(Date, "now", () => now);
  const source = { contentType: "image/png", body: pngHeader(2160, 3840) };
  const calls = mockSips(t, () => { now += 3000; return result; });
  for (result of [undefined, Buffer.alloc(0), pngHeader(270, 480), Buffer.alloc(180 * 1024 + 1),
    Object.assign(new Error("unsupported image"), { code: 13 })]) {
    assert.equal(await scale(source, false, "darwin"), undefined);
  }
  assert.equal(calls.length, 10);
  assert.equal(calls[1].flags[0], "--resampleHeight");
  for (result of [Object.assign(new Error("timeout"), { killed: true }), Object.assign(new Error("busy"), { code: "EAGAIN" })]) {
    assert.deepEqual(await scale(source, false, "darwin"), { retry: true });
  }
  assert.equal(calls.length, 12);
  result = Buffer.alloc(640 * 1024 + 1);
  assert.deepEqual(await scale(source, true, "darwin"), { retry: true });
  assert.deepEqual(calls.slice(12).map(c => c.options.timeout), [12000, 9000, 6000, 3000]);
});

test("one Windows preview process tries the ordered encodings, with no grant after a timeout or revocation", {
  skip: process.platform !== "win32",
}, async t => {
  const source = { contentType: "image/png", body: Buffer.alloc(640 * 1024 + 1) };
  let failure = { killed: true }, encoded;
  const exec = t.mock.method(childProcess, "execFile", (exe, args, options, done) => {
    assert.match(exe, /powershell\.exe$/i);
    assert(options.timeout >= 10000 && options.timeout < 15000);
    assert(options.maxBuffer >= 1024 * 1024);
    const command = args.at(-1);
    assert.match(command, /'1600 0', '1440 0', '1920 92', '1600 90', '1280 85'/);
    assert.match(command, /PixelOffsetMode\]::Half/);
    assert.match(command, /InterpolationMode\]::HighQualityBicubic/);
    assert.match(command, /SmoothingMode\]::HighQuality/);
    assert.match(command, /CompositingQuality\]::HighQuality/);
    assert.match(command, /Color\]::White/);
    const stdin = new EventEmitter();
    stdin.end = bytes => {
      assert.equal(bytes, source.body);
      queueMicrotask(() => done(failure, encoded));
    };
    return { stdin };
  });
  const read = () => source;
  const id = "H".repeat(43);
  const [delayed, revoked] = await Promise.all([cardPreviewImage(id, read),
    cardPreviewImage(id, verify => verify ? undefined : source)]);
  assert.deepEqual(delayed, { retry: true });
  assert.equal(revoked, undefined);
  assert.equal(exec.mock.callCount(), 1);
  failure = null;
  for (encoded of [Buffer.alloc(0), Buffer.alloc(640 * 1024 + 1)]) {
    assert.deepEqual(await cardPreviewImage(id, read), { retry: true });
  }
  encoded = Buffer.from("ffd8ff" + "00".repeat(10), "hex");
  assert.equal(await cardPreviewImage(id, verify => verify ? undefined : source), undefined);
  assert.equal((await cardPreviewImage(id, read)).body, encoded);
  assert.equal(exec.mock.callCount(), 5);
});

test("the app-only callback maps a decoder timeout to a small retry_later receipt", {
  skip: !["win32", "darwin"].includes(process.platform),
}, async t => {
  const f = fixture(t);
  const stub = path.join(f.dir, "delayed.mjs");
  fs.writeFileSync(stub, `import cp from "node:child_process";
    const original = cp.execFile;
    cp.execFile = (file, args, opts, cb) => {
      if (!/powershell\\.exe$|\\/sips$/i.test(file)) return original(file, args, opts, cb);
      queueMicrotask(() => cb(Object.assign(new Error("timeout"), { killed: true })));
      return {};
    };`);
  f.env.NODE_OPTIONS = "--import=" + pathToFileURL(stub).href;
  f.env.MOCK_VIEW_IMAGE = path.join(root, "docs/media/console-live-zh.png");
  const c = await f.connect(false, ui);
  const { job_id } = await c.data("start", { cwd: f.dir, prompt: "[hold][image-view]" }, { meta });
  await render(c, job_id, { meta });
  const { images } = await snapshot(c, job_id, s => s.image_count === 1, { meta });
  const data = await action(c, job_id, "image_preview", { image_id: images[0].image_id }, { meta });
  assert.deepEqual(data, { status: "retry_later" });
  await c.data("control", { action: "cancel", job_id }, { meta });
});

test("a closed Windows image pipe preserves the decoder timeout, but never revives a revoked file", {
  skip: process.platform !== "win32",
}, async t => {
  let killed = true;
  t.mock.method(childProcess, "execFile", (file, args, options, done) => {
    const stdin = new EventEmitter();
    stdin.end = () => {
      stdin.emit("error", Object.assign(new Error("pipe closed"), { code: "EOF" }));
      done(Object.assign(new Error("decoder stopped"), { killed }));
    };
    return { stdin };
  });
  const image = { body: Buffer.alloc(513 * 1024), contentType: "image/png" };
  const id = "x".repeat(43);
  assert.deepEqual(await cardImage(id, () => image), { retry: true });
  assert.equal(await cardImage(id, verifyOnly => verifyOnly ? undefined : image), undefined);
  killed = false;
  assert.equal(await cardImage(id, () => image), undefined);
});

test("a real 4K ImageView is downscaled over MCP, the Live original is untouched and replacement revokes cached bytes", async t => {
  const f = fixture(t);
  const file = path.join(f.dir, "工程 ' [3] $.png");
  fs.copyFileSync(path.join(root, "docs/media/console-live-zh.png"), file);
  const original = fs.readFileSync(file);
  f.env.MOCK_VIEW_IMAGE = file;
  const c = await f.connect(false, ui);
  const { job_id } = await c.data("start", { cwd: f.dir, prompt: "[hold][image-view]" }, { meta });
  await render(c, job_id, { meta });
  const { images: [{ image_id }] } = await snapshot(c, job_id, s => s.image_count === 1, { meta });
  const get = () => action(c, job_id, "image", { image_id }, { meta });
  const [a, b] = await Promise.all([imageWithRetry(get), imageWithRetry(get)]);
  const preview = () => c.rpc("tools/call", { name: "codex_app_monitor_action", _meta: meta,
    arguments: { action: "image_preview", job_id, view_id: views.get(job_id), image_id } });
  const hd = await preview();
  assert(Buffer.byteLength(JSON.stringify(hd)) < 896 * 1024);
  if (["win32", "darwin"].includes(process.platform)) {
    assert.equal(a.status, "ok");
    assert.match(a.data_uri, /^data:image\/jpeg;base64,/);
    const bytes = Buffer.from(a.data_uri.split(",")[1], "base64");
    assert(bytes.length <= 180 * 1024);
    assert.deepEqual(jpegDimensions(bytes), { width: 480, height: 270 });
    assert.deepEqual(await get(), a);
    assert.equal(hd.structuredContent.status, "ok");
    assert.equal(hd.structuredContent.original, false);
    assert.equal(hd.structuredContent.file_uri, pathToFileURL(file).href);
    const large = Buffer.from(hd.structuredContent.data_uri.split(",")[1], "base64");
    assert(large.length <= 640 * 1024 && large.length > bytes.length);
    if (process.platform === "win32") {
      assert.match(hd.structuredContent.data_uri, /^data:image\/png;base64,/);
      assert.deepEqual([large.readUInt32BE(16), large.readUInt32BE(20)], [1600, 900]);
    } else if (hd.structuredContent.data_uri.startsWith("data:image/png;base64,")) {
      const width = large.readUInt32BE(16);
      assert([1600, 1440].includes(width));
      assert.equal(large.readUInt32BE(20), width * 9 / 16);
    } else {
      assert.match(hd.structuredContent.data_uri, /^data:image\/jpeg;base64,/);
      const { width, height } = jpegDimensions(large);
      assert([1920, 1600, 1280].includes(width));
      assert.equal(height, width * 9 / 16);
    }
    assert.deepEqual(await preview(), hd);
    const peer = await f.connect(false, ui);
    const remote = await action(peer, job_id, "image_preview", { image_id }, { meta });
    assert.equal(remote.data_uri, hd.structuredContent.data_uri);
    assert(!("file_uri" in remote));
  } else assert.deepEqual(a, { status: "unavailable" });
  assert.deepEqual(a, b);
  assert.deepEqual(readLiveImage({ pluginDataDir: f.env.PLUGIN_DATA, jobId: job_id, imageId: image_id,
    conversationId: meta.conversationId }).body, original);
  // Modifying the source path later preserves the snapshotted viewed image without exposing new bytes.
  fs.appendFileSync(file, "modified");
  assert.deepEqual(await get(), a);
  const after = (await preview()).structuredContent;
  assert.equal(after.data_uri, hd.structuredContent.data_uri);
  assert(!("file_uri" in after));
  fs.unlinkSync(file);
  assert.deepEqual((await preview()).structuredContent, after);
  assert.deepEqual(readLiveImage({ pluginDataDir: f.env.PLUGIN_DATA, jobId: job_id, imageId: image_id,
    conversationId: meta.conversationId }).body, original);
  // Tampering with the private snapshot revokes cached bytes immediately.
  fs.appendFileSync(path.join(f.env.PLUGIN_DATA, "live-images", job_id, image_id + ".png"), "tampered");
  assert.deepEqual(await get(), { status: "unavailable" });
  assert.deepEqual((await preview()).structuredContent, { status: "unavailable" });
  await c.data("control", { action: "cancel", job_id }, { meta });
});

const script = new vm.Script(html.match(/<script>([\s\S]+?)<\/script>/)[1]);
const tick = () => new Promise(resolve => setImmediate(resolve));

// Exercise the exact inline script with a deterministic host clock. The stub
// owns only the DOM surface and JSON-RPC transport, not card business logic.
function pane() {
  const sent = [], timers = new Map(), listeners = {}, outstanding = new Set();
  let clock = 0, next = 0, resize, focused;
  class Element {
    children = [];
    style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } };
    classList = { toggle(k, v) { this[k] = v; } };
    textContent = "";
    clientWidth = 320;
    clientHeight = 84;
    height = 58;
    value = "";
    attrs = {};
    get scrollHeight() { return Math.ceil(this.textContent.length / 20) * 21; }
    setAttribute(k, v) { this.attrs[k] = v; }
    removeAttribute(k) { delete this[k]; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    click() { if (!this.disabled) this.onclick?.(); }
    focus() { focused = this; }
    getBoundingClientRect() { return { height: this.height }; }
  }
  const els = new Map(Array.from(html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g), ([tag, id]) =>
    [id, Object.assign(new Element(), { hidden: tag.includes(" hidden"), disabled: tag.includes(" disabled") })]));
  const get = id => els.get(id);
  const on = (name, fn) => { listeners[name] = fn; };
  const document = { documentElement: new Element(), visibilityState: "visible", getElementById: get,
    createElement: () => new Element(), addEventListener: on };
  const parent = { postMessage(msg, origin) {
    assert.equal(origin, "*");
    assert.equal(msg.jsonrpc, "2.0");
    if (msg.method && msg.id != null) outstanding.add(msg.id);
    assert(outstanding.size <= 2);
    sent.push(JSON.parse(JSON.stringify(msg)));
  } };
  const dispatch = (m, source = parent) => listeners.message({ source, data: { jsonrpc: "2.0", ...m } });
  function reply(req, result) {
    assert(req && outstanding.delete(req.id), "expected a pending host request");
    dispatch({ id: req.id, result });
  }
  const calls = (action, all = false) => sent.filter(m => m.method === "tools/call" && (all || outstanding.has(m.id)) &&
    (!action || m.params.arguments.action === action));
  const respond = (action, data) => reply(calls(action)[0], { structuredContent: data });
  const setTimeout = (fn, delay) => { timers.set(++next, { fn, delay }); return next; };
  const clearTimeout = id => timers.delete(id);
  const fire = delay => {
    const [id, timer] = [...timers].find(([, t]) => t.delay === delay) || [];
    assert(timer, "missing timer " + delay);
    timers.delete(id);
    clock += delay;
    timer.fn();
  };
  script.runInNewContext({ window: { parent, addEventListener: on }, document, navigator: { language: "en" },
    getComputedStyle: () => ({ lineHeight: "21px" }), setTimeout, clearTimeout, Date: { now: () => clock },
    ResizeObserver: class { constructor(fn) { resize = fn; } observe() {} disconnect() { resize = null; } } });
  assert.equal(sent[0].method, "ui/initialize");
  assert.deepEqual(sent[0].params, { protocolVersion: "2026-01-26", appInfo: identity, appCapabilities: {} });
  return { sent, get, dispatch, reply, respond, calls, document, timers, fire, outstanding, listeners,
    resize: () => resize(), focus: () => focused,
    visible(v) { document.visibilityState = v ? "visible" : "hidden"; listeners.visibilitychange(); },
    mount(status = "running", id = thread, initial_snapshot) {
      dispatch({ method: "ui/notifications/tool-result", params: { _meta: { view_id, initial_snapshot }, structuredContent: { job_id: id, status } } });
    },
    async start(hostContext = {}) {
      reply(sent[0], { hostContext });
      await tick();
      assert.equal(sent[1].method, "ui/notifications/initialized");
      assert.equal(sent[2].method, "ui/notifications/size-changed");
    },
  };
}

const running = { job_id: thread, title: "Live task", summary: "Checking changes", status: "running",
  can_cancel: true, images: [], image_count: 0,
  progress: { command_count: 13, failed_command_count: 1, edit_count: 4,
    elapsed_seconds: 434, phase_code: "verifying", plan_done: 3, plan_total: 4, plan_current: "Build" } };
const complete = { ...running, status: "completed", can_cancel: false, can_open: true };

test("the same visible card paints app-only counters synchronously and hydrates once in either initialization order", async () => {
  const first = { job_id: thread, status: "running", title: "Inspect layout", progress: running.progress,
    can_cancel: true, model: "model-1", effort: "high" };
  for (const early of [false, true]) {
    const h = pane(), { get } = h;
    assert.equal(get("card").hidden, false);
    const visibility = [];
    Object.defineProperty(get("card"), "hidden", { get: () => false, set: v => visibility.push(v) });
    if (!early) await h.start();
    h.mount("running", thread, first);
    // No await or snapshot response has run yet.
    assert.equal(get("title").textContent, first.title);
    assert.equal(get("phase").textContent, "Build");
    assert.equal(get("fraction").textContent, "3 / 4");
    assert.equal(get("commands").textContent, "13 commands");
    assert.equal(get("model").textContent, "model-1 · High");
    assert.equal(get("cancel").disabled, early);
    assert.equal(get("elapsed").textContent, "07:14");
    assert(!get("cancel").hidden && get("summary").hidden && get("media").hidden);
    assert.equal(h.calls().length, early ? 0 : 1);
    if (early) await h.start();
    assert(!get("cancel").disabled);
    h.mount("running", thread, first);
    h.visible(false);
    h.visible(true);
    assert.equal(h.calls("snapshot", true).length, 1);
    h.respond("snapshot", running);
    await tick();
    assert.equal(get("currentReport").textContent, running.summary);
    assert.equal(get("title").textContent, running.title);
    assert.deepEqual(visibility, []);
  }
});

test("a terminal first frame still refreshes once and an unrelated initial snapshot is ignored", async () => {
  const h = pane();
  await h.start();
  h.visible(false);
  h.mount("completed", thread, { job_id: thread, title: "Finished", status: "completed" });
  assert.equal(h.get("title").textContent, "Finished");
  assert(h.get("body").hidden && h.get("open").hidden);
  assert.equal(h.calls().length, 0);
  h.visible(true);
  h.respond("snapshot", complete);
  await tick();
  h.visible(true);
  assert.equal(h.calls("snapshot", true).length, 1);
  assert(!h.get("open").hidden);
  h.get("open").click();
  h.respond("open_in_codex", { status: "unavailable" });
  await tick();
  assert(h.get("open").hidden);
  h.get("open").click();
  assert.equal(h.calls("open_in_codex", true).length, 1);
  const other = pane();
  await other.start();
  other.mount("running", thread, { ...running, job_id: view_id });
  assert.notEqual(other.get("title").textContent, running.title);
  assert(other.get("cancel").hidden && !other.get("card").hidden);
  assert.equal(other.calls("snapshot")[0].params.arguments.job_id, thread);
});

test("parent-only initialization, size changes, visible 2 s polling, no overlap, live theme and locale updates", async () => {
  const h = pane(), { get } = h;
  h.dispatch({ id: 1, result: {} }, {});
  await tick();
  assert.equal(h.sent.length, 1);
  await h.start({ theme: "dark", locale: "zh-CN",
    styles: { variables: { "--color-text-primary": "#abc", color: "#fff", "--font-sans": "url(unsafe)" } } });
  const root = h.document.documentElement;
  assert(root.classList.dark);
  assert.equal(root.lang, "zh-CN");
  assert.equal(root.style["--color-text-primary"], "#abc");
  assert(!root.style.color && !root.style["--font-sans"]);
  h.dispatch({ method: "ui/notifications/tool-input", params: { arguments: { job_id: thread } } }, {});
  assert.equal(h.calls().length, 0);
  h.visible(false);
  h.mount();
  assert.equal(h.calls().length, 0);
  h.visible(true);
  h.mount();
  h.dispatch({ method: "ui/notifications/tool-input", params: { arguments: { job_id: thread, action: "cancel" } } });
  assert.equal(h.calls().length, 1);
  assert.deepEqual(h.calls()[0].params, { name: "codex_app_monitor_action", arguments: { action: "snapshot", job_id: thread, view_id } });
  h.respond("snapshot", running);
  await tick();
  assert.equal(get("phase").textContent, "Build");
  assert.equal(get("fraction").textContent, "3 / 4");
  assert.deepEqual(get("segments").children.map(n => n.className), ["done", "done", "done", "now"]);
  assert.equal(get("failures").textContent, "1 项失败");
  h.fire(1000);
  assert.equal(get("elapsed").textContent, "07:15");
  get("root").height = 234.3;
  h.resize();
  assert.equal(h.sent.at(-1).params.height, 235);
  const count = h.sent.length;
  h.resize();
  assert.equal(h.sent.length, count);
  h.fire(2000);
  h.visible(true);
  assert.equal(h.calls().length, 1);
  h.respond("snapshot", { ...running, progress: { ...running.progress, waiting_command_seconds: 87, phase_code: "waiting_command" } });
  await tick();
  assert.equal(get("phase").textContent, "等待命令返回");
  assert.equal(get("card").className, "active wait");
  assert(!get("phase").classList.shimmer);
  assert.equal(get("wait").textContent, "无新输出 01:27");
  h.dispatch({ method: "ui/notifications/host-context-changed", params: { theme: "light", locale: "en-US" } });
  assert(!root.classList.dark);
  assert.equal(get("phase").textContent, "Waiting for command");
  assert.equal(get("commands").textContent, "13 commands");
  h.visible(false);
  assert.equal(h.timers.size, 0);
  h.visible(true);
  h.respond("snapshot", { ...running, ui_language: "zh-CN", phase: "waiting_input" });
  await tick();
  assert(get("segments").hidden && get("fraction").hidden && !get("cancel").disabled);
  assert.equal(get("phase").textContent, "等待在主对话中确认问题");
  h.fire(2000);
  h.respond("snapshot", complete);
  await tick();
  assert.equal(h.timers.size, 0);
  assert(get("body").hidden && !get("archive").hidden && !get("open").hidden);
  h.mount();
  h.visible(false);
  h.visible(true);
  assert.equal(h.calls().length, 0);
});

test("archive hydration runs exactly once for every terminal state and never falls back to a different job", async () => {
  for (const status of ["completed", "failed", "cancelled", "interrupted", "locked", "busy", "archived", "expired"]) {
    const h = pane();
    await h.start({ locale: "en" });
    h.mount("running");
    h.respond("snapshot", { ...complete, status });
    await tick();
    h.mount("running", "01900000-0000-7000-8000-000000000002");
    h.visible(false);
    h.visible(true);
    assert.equal(h.calls("snapshot", true).length, 1);
    assert.equal(h.timers.size, 0);
    if (status === "expired") {
      assert(h.get("card").hidden);
      assert.match(h.get("notice").textContent, /no longer available/);
      continue;
    }
    assert(h.get("body").hidden && !h.get("archive").hidden);
    assert(h.get("status").textContent);
    assert.equal(h.get("currentReport").textContent, "");
    assert.equal(h.get("check").hidden, status !== "completed");
    h.get("open").click();
    assert.deepEqual(h.calls()[0].params.arguments, { job_id: thread, view_id, action: "open_in_codex" });
    h.respond("open_in_codex", { status: "opened" });
    await tick();
    assert.equal(h.timers.size, 0);
  }
});

test("card formats only known model tokens and effort labels without altering protocol data", async () => {
  const h = pane();
  await h.start();
  h.mount("running", thread, { ...running, model: "gpt-6.3-astra", effort: "persistent" });
  assert.equal(h.get("model").textContent, "GPT-6.3-Astra · Persistent");
  for (const [model, effort, expected] of [
    ["gpt-6.4-astra", "xhigh", "GPT-6.4-Astra · XHigh"],
    ["gpt-6.1-terra", "ultra", "GPT-6.1 Terra · Ultra"],
    ["gpt-5.4-mini", "high", "GPT-5.4-Mini · High"],
    ["gpt-next-codex-max", "minimal", "GPT-next-Codex-Max · Minimal"],
    ["codex-auto-review", "none", "Codex Auto Review · None"],
    ["o3-mini", "high", "o3-mini · High"], ["o4-mini", null, "o4-mini"],
    ["Lab.ThirdParty-MIX", "custom-X", "Lab.ThirdParty-MIX · custom-X"],
    [undefined, "medium", "Medium"], [null, null, ""],
  ]) {
    if (!h.calls("snapshot").length) h.fire(2000);
    h.respond("snapshot", { ...running, model, effort });
    await tick();
    assert.equal(h.get("model").textContent, expected);
  }
});

test("streaming uses one message at a time, coalesces paragraph jumps and cancels stale transitions", async () => {
  const h = pane(), { get } = h;
  const swaps = [], pushes = [];
  for (const [id, list] of [["summary", swaps], ["reportLines", pushes]]) {
    get(id).animate = frames => {
      const anim = { frames, cancel() { this.cancelled = true; } };
      list.push(anim);
      return anim;
    };
  }
  await h.start();
  h.mount();
  const send = async (seq, segment_id, current, previous = "", streaming = true, extra = {}) => {
    if (!h.calls("snapshot").length) h.fire(2000);
    h.respond("snapshot", { ...running, report: { seq, segment_id, current, previous, streaming }, ...extra });
    await tick();
  };
  await send(1, 1, "first");
  await send(1, 1, "first grows");
  assert.equal(swaps.length, 1);
  assert.equal(get("currentReport").textContent, "first grows");
  assert.equal(get("announcement").textContent, "first");
  await send(1, 4, "four", "three");
  assert.equal(pushes.length, 1);
  assert.equal(get("previousReport").textContent, "three");
  assert(!get("priorLine").hidden);
  await send(1, 4, "four revised", "three", false);
  h.dispatch({ method: "ui/notifications/host-context-changed", params: { theme: "dark" } });
  assert.equal(pushes.length, 1);
  assert.equal(swaps.length, 1);
  await send(2, 1, "four revised");
  assert.equal(swaps.length, 2);
  await send(3, 1, "newest");
  assert.equal(get("currentReport").textContent, "four revised");
  swaps[1].onfinish();
  assert.equal(get("currentReport").textContent, "newest");
  assert(get("priorLine").hidden && !get("previousReport").textContent);
  await send(4, 1, "stale");
  await send(4, 1, "stale", "", true, { phase: "waiting_input" });
  swaps.at(-1).onfinish();
  assert(get("summary").hidden && !get("currentReport").textContent);
  h.visible(false);
  h.visible(true);
  await send(5, 1, "back");
  assert.equal(swaps.length, 4);
  assert.equal(get("currentReport").textContent, "back");
  await send(6, 1, "done", "", false, complete);
  assert(get("summary").hidden && !get("announcement").textContent);
});

test("a plan-free card shimmers only active text, replaces a single report, then clears it on completion", async () => {
  const h = pane(), { get } = h;
  const animations = [];
  get("summary").animate = (frames, options) => {
    const animation = { frames, options, cancel() {} };
    animations.push(animation);
    return animation;
  };
  await h.start({ locale: "zh-CN", styles: { variables: { "--wallpaper-tone": "#eee" } } });
  const root = h.document.documentElement;
  assert.equal(root.style["--wallpaper-tone"], "#eee");
  h.dispatch({ method: "ui/notifications/host-context-changed", params: { styles: { variables: { "--new": "1" } } } });
  assert.equal(root.style["--wallpaper-tone"], undefined);
  assert.equal(root.style["--new"], "1");
  h.mount();
  const sample = { ...running, progress: { phase_code: "verifying", elapsed_seconds: 30 } };
  h.respond("snapshot", sample);
  await tick();
  assert(get("phase").classList.shimmer && get("fraction").hidden && get("segments").hidden);
  assert.equal(get("phase").textContent, "验证结果");
  assert.equal(get("currentReport").textContent, "Checking changes");
  for (const summary of ["second", "third"]) {
    h.fire(2000);
    h.respond("snapshot", { ...sample, summary });
    await tick();
  }
  assert.equal(animations.length, 2);
  assert.equal(get("currentReport").textContent, "Checking changes");
  assert.equal(animations[1].frames[1].opacity, 0);
  assert.equal(animations[1].frames[1].transform, "translateY(-6px)");
  animations[1].onfinish();
  assert.equal(get("currentReport").textContent, "third");
  assert.equal(animations[2].frames[0].transform, "translateY(8px)");
  assert.equal(animations[2].frames[1].opacity, 1);
  h.fire(2000);
  h.respond("snapshot", { ...complete, image_count: 5 });
  await tick();
  assert.equal(get("archive").textContent, "3 / 4 步 · 07:14 · 5 张图");
  assert.equal(get("currentReport").textContent, "");
  assert(!get("paging") && !get("steer") && !get("composer"));
});

test("only Stop submits a fresh confirmation. Keep, Escape, timeout and losing visibility disarm it", async () => {
  const h = pane(), { get } = h;
  await h.start({ locale: "zh-CN" });
  h.mount();
  h.respond("snapshot", running);
  await tick();
  for (const mode of ["keep", "escape", "expire", "hide", "confirm"]) {
    get("cancel").click();
    assert.equal(h.calls("cancel").length, 0);
    h.respond("prepare_cancel", { status: "confirm_cancel", confirmation_id: mode });
    await tick();
    assert.equal(get("question").textContent, "停止此任务？");
    assert(get("cancel").hidden && !get("confirm").hidden && h.focus() === get("keep"));
    if (mode === "confirm") break;
    if (mode === "keep") get("keep").click();
    if (mode === "escape") h.listeners.keydown({ key: "Escape" });
    if (mode === "expire") h.fire(10000);
    if (mode === "hide") {
      h.visible(false);
      h.visible(true);
      h.respond("snapshot", running);
      await tick();
    }
    assert(get("confirm").hidden && !get("cancel").hidden);
    get("yes").click();
    assert.equal(h.calls("cancel").length, 0);
  }
  get("yes").click();
  get("yes").click();
  assert.equal(h.calls().length, 1);
  assert.deepEqual(h.calls()[0].params.arguments, { action: "cancel", job_id: thread, view_id, confirmation_id: "confirm" });
  h.respond("cancel", { status: "cancelled" });
  await tick();
  h.respond("snapshot", { ...complete, status: "cancelled" });
  await tick();
  assert(get("body").hidden && get("status").textContent === "已取消");
  assert.equal(h.timers.size, 0);
});

test("a busy decoder can recover on a later poll, with one retry per visible image", async () => {
  const h = pane();
  await h.start();
  h.mount();
  const images = ["ok", "slow"].map(image_id => ({ image_id, basename: "4k.png", available: true }));
  const poll = async () => {
    h.respond("snapshot", { ...running, images, image_count: 2 });
    await tick();
  };
  await poll();
  h.respond("image", { status: "retry_later" });
  h.respond("image", { status: "retry_later" });
  await tick();
  assert.equal(h.get("extra").textContent, "+2");
  assert.equal(h.calls("image").length, 0);
  h.fire(2000);
  await poll();
  h.respond("image", { status: "ok", data_uri: "data:image/jpeg;base64,AAAA" });
  h.respond("image", { status: "retry_later" });
  await tick();
  h.fire(2000);
  await poll();
  assert.equal(h.get("strip").children.length, 1);
  assert.equal(h.get("extra").textContent, "+1");
  assert.equal(h.calls("image", true).length, 4);
});

test("image callbacks are bounded, ordered, cached between polls, and lazy on history restore", async () => {
  const h = pane(), { get } = h;
  await h.start({ locale: "en" });
  const images = [0, 1, 2].map(i => ({ image_id: "id" + i, basename: i + ".png", available: true }));
  const sample = { ...running, images, image_count: 6 };
  h.mount();
  h.respond("snapshot", sample);
  await tick();
  assert.equal(h.calls("image").length, 1);
  assert.equal(get("strip").children.length, 3);
  assert(get("strip").children.every(s => s.attrs["aria-hidden"] === "true" && !s.onclick));
  assert.equal(get("extra").textContent, "+3");
  const [first] = h.calls();
  h.fire(2000);
  assert.equal(h.calls("snapshot").length, 1, "thumbnail work leaves room for the visible heartbeat");
  h.respond("snapshot", sample);
  await tick();
  const data_uri = "data:image/png;base64,AAAA";
  h.reply(first, { structuredContent: { status: "ok", data_uri } });
  await tick();
  assert(get("strip").children[0].onclick && !get("strip").children[1].onclick);
  h.respond("image", { status: "ok", data_uri });
  h.respond("image", { status: "unavailable" });
  await tick();
  assert.equal(get("strip").children.length, 2);
  assert.equal(get("extra").textContent, "+4");
  assert(!get("large") && !get("missing"));
  get("strip").children[0].click();
  assert.equal(get("photo").src, data_uri);
  assert.equal(get("filename").textContent, "0.png");
  h.listeners.keydown({ key: "Escape" });
  assert(get("preview").hidden && h.focus() === get("strip").children[0]);
  h.fire(2000);
  h.respond("snapshot", sample);
  await tick();
  assert.equal(h.calls("image", true).length, 3);
  h.fire(2000);
  h.dispatch({ id: 99, method: "ui/resource-teardown" });
  await tick();
  assert.equal(h.timers.size, 0);
  assert.deepEqual(h.sent.at(-1), { jsonrpc: "2.0", id: 99, result: {} });
  const archived = pane();
  await archived.start({ locale: "zh-CN" });
  archived.mount("completed");
  archived.respond("snapshot", { ...complete, images, image_count: 3 });
  await tick();
  assert.equal(archived.calls().length, 0);
  assert.equal(archived.get("strip").children.length, 0);
  assert.equal(archived.get("archive").textContent, "3 / 4 步 · 07:14 · 3 张图");
  archived.get("open").click();
  archived.respond("open_in_codex", { status: "expired" });
  await tick();
  assert(archived.get("card").hidden);
  assert.equal(archived.get("currentReport").textContent, "");
  assert.equal(archived.get("notice").textContent, "任务记录已过期或已清理");
});

test("previews paint the thumbnail immediately, decode on demand, page through older images and ignore stale results", async () => {
  const h = pane(), { get } = h;
  await h.start({ locale: "zh-CN" });
  const images = Array.from({ length: 6 }, (_, i) => ({ image_id: "i" + i, basename: i + ".png", available: true }));
  const data = value => ({ status: "ok", data_uri: "data:image/png;base64," + value });
  h.mount();
  h.respond("snapshot", { ...running, images, image_count: 6 });
  await tick();
  for (let i = 2; i < 6; i++) {
    assert.equal(h.calls("image")[0].params.arguments.image_id, "i" + i);
    h.respond("image", data("thumb" + i));
    await tick();
  }
  assert.equal(h.calls("image_preview", true).length, 0);
  assert.equal(get("extra").textContent, "+2");
  get("strip").children[0].click();
  assert(!get("preview").hidden);
  assert.equal(get("photo").src, data("thumb2").data_uri);
  assert.equal(get("position").textContent, "3 / 6");
  assert(!get("photoNote").hidden);
  h.respond("image_preview", { status: "retry_later" });
  await tick();
  assert(!get("retryPhoto").hidden && !get("photo").hidden);
  assert.equal(get("photo").src, data("thumb2").data_uri);
  get("retryPhoto").click();
  h.respond("image_preview", { ...data("hd2"), original: true, file_uri: "file:///work/2.png" });
  await tick();
  assert.equal(get("photo").src, data("hd2").data_uri);
  Object.assign(get("photo"), { naturalWidth: 848, naturalHeight: 2080 });
  get("photo").onload();
  assert.equal(get("resolution").textContent, "原图 · 848×2080");
  assert(get("photoStage").classList.portrait && !get("photoStage").classList.actual);
  get("photo").click();
  assert(get("photoStage").classList.actual);
  assert.equal(get("zoomPhoto").textContent, "适配");
  get("zoomPhoto").click();
  assert(!get("photoStage").classList.actual);
  h.listeners.keydown({ key: "ArrowRight" });
  assert.equal(get("photo").src, data("thumb3").data_uri);
  h.listeners.keydown({ key: "ArrowLeft" });
  h.respond("image_preview", { ...data("hd3"), file_uri: "file:///work/3.png" });
  await tick();
  assert.equal(get("photo").src, data("hd2").data_uri);
  get("nextPhoto").click();
  assert.equal(get("photo").src, data("hd3").data_uri);
  assert.equal(h.calls("image_preview", true).length, 3);
  Object.assign(get("photo"), { naturalWidth: 1600, naturalHeight: 900 });
  get("photo").onload();
  assert.equal(get("resolution").textContent, "1600×900");
  assert(!get("photoStage").classList.portrait);
  get("openPhoto").click();
  get("prevPhoto").click();
  h.respond("image_preview", { ...data("hd3"), file_uri: "file:///work/3.png" });
  await tick();
  assert.equal(get("photo").src, data("hd2").data_uri);
  assert(!get("openPhoto").hidden && !get("openPhoto").disabled);
  assert(!h.sent.some(m => m.method === "com.google.antigravity/toggle-aux-pane"));
  get("extra").click();
  assert.equal(get("position").textContent, "2 / 6");
  assert.equal(h.calls("image_preview")[0].params.arguments.image_id, "i1");
  assert.equal(h.calls("image", true).length, 4);
  h.respond("image_preview", data("hd1"));
  await tick();
  get("prevPhoto").click();
  assert(get("prevPhoto").disabled);
  get("commands").click();
  assert(get("preview").hidden && !get("drawer").hidden);
  h.respond("image_preview", data("hd0"));
  await tick();
  assert(get("preview").hidden && !get("drawer").hidden);
  get("strip").children[0].click();
  assert(!get("preview").hidden && get("drawer").hidden);
  h.respond("details", { section: "commands", status: "ok", commands: [] });
  await tick();
  assert(get("drawer").hidden);
  h.listeners.keydown({ key: "Escape" });
  assert(get("preview").hidden);
  assert.equal(h.focus(), get("strip").children[0]);
});

test("summary reading freezes report animation, and live detail refresh respects selection, scroll and mutually exclusive sections", async () => {
  const h = pane(), { get } = h;
  const animations = [];
  get("summary").animate = () => {
    const a = { cancel() { this.cancelled = true; } };
    animations.push(a);
    return a;
  };
  await h.start({ locale: "zh-CN" });
  const report = { current: "短句", previous: "", seq: 1, segment_id: 1, streaming: true };
  const poll = async (item, revision, change = {}) => {
    if (!h.calls("snapshot").length) h.fire(2000);
    h.respond("snapshot", { ...running, report: item, updated_at: revision, ...change });
    await tick();
  };
  h.mount();
  await poll(report, 1);
  assert(get("summary").disabled && get("fullSummary").hidden && get("drawer").hidden);
  assert(!h.calls("details").length);
  await poll({ ...report, current: "进展".repeat(100) }, 2);
  assert(!get("summary").disabled);
  get("summary").click();
  assert(animations[0].cancelled);
  assert.equal(h.calls("details")[0].params.arguments.section, "summary");
  h.respond("details", { status: "ok", section: "summary", text: "First\n\n<script>not markup</script>" });
  await tick();
  get("fullSummary").scrollTop = 40;
  assert.equal(get("fullSummary").textContent, "First\n\n<script>not markup</script>");
  assert.equal(get("summary").attrs["aria-expanded"], "true");
  await poll({ ...report, seq: 2, current: "最新", truncated: true }, 3);
  assert.equal(animations.length, 1);
  assert.equal(get("fullSummary").scrollTop, 40);
  assert.equal(h.calls("details", true).length, 1);
  h.listeners.keydown({ key: "Escape" });
  assert.equal(get("currentReport").textContent, "最新");
  assert(get("fullSummary").hidden && !get("summary").disabled);
  get("summary").click();
  get("summary").click();
  h.respond("details", { section: "summary", status: "ok", text: "stale" });
  await tick();
  assert(get("fullSummary").hidden && !get("fullSummary").textContent);
  get("failures").click();
  assert.equal(h.calls("details")[0].params.arguments.section, "failures");
  h.respond("details", { section: "failures", status: "ok", failed_count: 1, commands: [
    { status: "failed", exit_code: 2, command: "check", output: "failed tail" }] });
  await tick();
  assert.equal(get("failures").attrs["aria-expanded"], "true");
  assert.equal(get("onlyFailures").attrs["aria-pressed"], "true");
  assert.equal(get("detailRows").children[0].children[1].children[1].textContent, "failed tail");
  get("allCommands").click();
  assert.equal(h.calls("details")[0].params.arguments.section, "commands");
  assert.equal(get("failures").attrs["aria-expanded"], "false");
  assert.equal(get("commands").attrs["aria-expanded"], "true");
  h.respond("details", { status: "ok", section: "commands", commands: [] });
  await tick();
  get("detailRows").scrollTop = 25;
  await poll(report, 4);
  assert.equal(h.calls("details").length, 0);
  assert.equal(get("detailRows").scrollTop, 25);
  get("detailRows").scrollTop = 0;
  await poll(report, 4);
  assert.equal(h.calls("details").length, 1);
  get("changes").click();
  h.respond("details", { status: "ok", section: "commands", commands: [] });
  h.respond("details", { status: "ok", section: "changes", file_count: 23, edit_count: 4,
    files: Array.from({ length: 20 }, (_, i) => ({ path: "src/" + i + ".ts" })) });
  await tick();
  assert.equal(get("drawerTitle").textContent, "4 次改动 · 23 个文件");
  assert.equal(get("detailRows").children.at(-1).textContent, "+3");
  assert(get("filters").hidden);
  get("summary").click();
  assert(get("drawer").hidden && !get("fullSummary").hidden);
  h.respond("details", { status: "ok", section: "summary", text: "Latest" });
  await tick();
  await poll(report, 5, complete);
  assert(get("drawer").hidden && get("fullSummary").hidden && get("preview").hidden);
  assert.equal(h.timers.size, 0);
});

test("fileView rechecks a live target before opening and silently disables unsupported host actions", async () => {
  for (const mode of ["gone", "unsupported", "isError"]) {
    const h = pane(), { get } = h;
    await h.start();
    h.mount();
    h.respond("snapshot", { ...running, file_count: 1, progress: {} });
    await tick();
    assert(get("commands").disabled && !get("changes").disabled && get("failures").disabled);
    get("changes").click();
    const item = { path: "src/app.js", file_uri: "file:///project/src/app.js" };
    const changed = { status: "ok", section: "changes", file_count: 1, edit_count: 1, files: [item] };
    h.respond("details", changed);
    await tick();
    assert.equal(get("drawerTitle").textContent, "1 file");
    const button = get("detailRows").children[0].children[1];
    button.click();
    assert.equal(h.calls("details")[0].params.arguments.section, "changes");
    h.respond("details", mode === "gone" ? { ...changed, files: [{ path: item.path }] } : changed);
    await tick();
    const req = h.sent.find(m => m.method === "com.google.antigravity/toggle-aux-pane");
    if (mode === "gone") assert(!req);
    else {
      assert.deepEqual(req.params, { tabType: "fileView", uri: item.file_uri });
      if (mode === "unsupported") h.dispatch({ id: req.id, error: { code: -32601 } });
      else h.reply(req, { isError: true });
      await tick();
    }
    assert(button.hidden && get("message").hidden && !get("drawer").hidden);
  }
});

test("a real bridge receipt drives the shipped script through wait, external steering and a fresh session after the switch is off", async t => {
  const f = fixture(t, { MOCK_THREAD_ID: thread }), c = await f.connect(false, ui);
  const job = await c.data("start", { cwd: f.dir, prompt: "[hold][trace]", title: "Test launch" }, { meta });
  const args = { job_id: job.job_id };
  const receipt = await c.rpc("tools/call", { name: "codex_app_monitor_card", arguments: args, _meta: meta });
  const first = receipt._meta.initial_snapshot;
  assert.equal(first.title, "Test launch");
  assert(first.can_cancel && first.progress.phase_code);
  assert.deepEqual(Object.keys(receipt.structuredContent).sort(), ["job_id", "status", "ui_language"]);
  assert.deepEqual(receipt.content, [{ type: "text", text: "Codex Pair · " + receipt.structuredContent.status }]);
  assert.doesNotMatch(JSON.stringify(receipt), /\[hold\]|\[trace\]|Working|summary|images|data_uri|private reasoning/);
  const wait = c.data("wait", args, { meta });
  async function load() {
    const h = pane();
    await h.start({ locale: "en" });
    h.dispatch({ method: "ui/notifications/tool-input", params: { arguments: args } });
    assert.equal(h.calls().length, 0);
    h.dispatch({ method: "ui/notifications/tool-result", params: receipt });
    assert.equal(h.get("title").textContent, first.title);
    assert(!h.get("card").hidden && h.get("summary").hidden);
    return h;
  }
  async function forward(h, c, action) {
    const [call] = h.calls();
    assert.equal(call.params.arguments.action, action);
    assert.equal(call.params.arguments.view_id, receipt._meta.view_id);
    h.reply(call, await c.rpc(call.method, call.params));
    await tick();
  }
  const h = await load();
  await forward(h, c, "snapshot");
  assert.equal(h.get("status").textContent, "Running");
  await c.data("preferences", { action: "set", advanced: { inline_monitor_card: false, ui_language: "zh-CN" } });
  h.fire(2000);
  await forward(h, c, "snapshot");
  assert.equal(h.get("status").textContent, "运行中");
  await c.data("control", { ...args, action: "steer", prompt: "finish" }, { meta });
  assert.equal((await wait).status, "completed");
  h.fire(2000);
  await forward(h, c, "snapshot");
  assert(h.get("body").hidden && h.get("status").textContent === "已完成");
  assert.equal(h.timers.size, 0);
  await c.close();
  const next = await f.connect(false, ui);
  assert(!(await next.rpc("tools/list")).tools.some(tool => tool.name === "codex_app_monitor_card"));
  const restored = await load();
  await forward(restored, next, "snapshot");
  assert(restored.get("body").hidden);
  assert.equal(restored.timers.size, 0);
  assert.equal(restored.get("currentReport").textContent, "");
  assert.equal(f.events("turn/steer").length, 1);
});
