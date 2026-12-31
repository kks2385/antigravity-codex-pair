import test from "node:test";
import { files as releaseFiles } from "../scripts/pack-release.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { fixture, identity, root, readJson } from "./fixture.mjs";
const mock = path.join(root, "tests/mock-codex-app-server.mjs");

function field(text, name) {
  const line = text.split("\n").find(line => line.startsWith(name + ": "));
  assert(line, `Missing ${name} in ${text}`);
  return line.slice(name.length + 2);
}

function assertExited(f, pid) {
  assert(f.events("stdin/closed").some(event => event.pid === pid), "app-server stdin still open");
  assert(f.events("process/exit").some(event => event.pid === pid && event.params.code === 0), "app-server did not exit cleanly");
}

test("MCP negotiates the protocol and exposes nine English tools with fixed sandbox limits", async t => {
  const f = fixture(t, { CODEX_APP_ALLOW_DANGER_FULL_ACCESS: "1" });
  const { rpc, call } = await f.connect();
  const { tools } = await rpc("tools/list");
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    "codex_app_continue", "codex_app_control", "codex_app_draft", "codex_app_inspect", "codex_app_preferences",
    "codex_app_revert", "codex_app_review", "codex_app_start", "codex_app_wait",
  ]);
  assert.doesNotMatch(JSON.stringify(tools), /danger-full-access|\p{Script=Han}/u);
  for (const { description, inputSchema } of tools) {
    assert.match(description, /[A-Za-z]+ /);
    assert.equal(inputSchema.additionalProperties, false);
    for (const spec of Object.values(inputSchema.properties)) assert.match(spec.description, /[A-Za-z]/);
    if (inputSchema.properties.sandbox) assert.deepEqual(inputSchema.properties.sandbox.enum, ["read-only", "workspace-write"]);
  }
  for (const name of ["start", "continue", "review"]) {
    assert.match(tools.find(tool => tool.name === "codex_app_" + name).description, /live_link in your final waiting reply/);
  }
  const prefs = tools.find(tool => tool.name === "codex_app_preferences").inputSchema;
  assert.deepEqual(prefs.required, ["action"]);
  const limit = prefs.properties.advanced.properties.max_concurrent_tasks;
  assert.deepEqual([limit.type, limit.minimum, limit.maximum, limit.default], ["integer", 1, 20, 10]);
  assert.deepEqual(prefs.properties.advanced.properties.ui_language.enum, ["zh-CN", "en", null]);
  assert.deepEqual(prefs.properties.advanced.properties.live_order.enum, ["chronological", "newest_first"]);
  assert.equal(prefs.properties.advanced.properties.inline_monitor_card.type, "boolean");
  assert.equal(prefs.properties.advanced.properties.inline_monitor_card.default, true);
  const keep = prefs.properties.advanced.properties.keep_session_after_turn;
  assert.equal(keep.default, "off");
  assert.deepEqual(keep.enum, ["off", "5m", "10m", "15m", "30m"]);
  assert.deepEqual(prefs.properties.action.enum, ["get", "set", "reset", "enable_reverse", "disable_reverse"]);
  assert.deepEqual(prefs.properties.preset.enum, ["interactive", "default_fast", "minimal"]);
  assert.match(await call("start", { prompt: "test", sandbox: "danger-full-access" }, { error: true }), /Invalid sandbox/);
  assert.equal(f.events().length, 0);
});

test("preferences persist across sessions, apply overrides, recompute presets and reset locally", async t => {
  const f = fixture(t);
  const first = await f.connect();
  const pref = async args => JSON.parse(await first.call("preferences", args));
  const defaults = {
    schema_version: 2, advanced: { reasoning_summary: null, verbosity: null, web_search: null,
      timeout_seconds: 43200, idle_timeout_seconds: 1200, max_concurrent_tasks: 10, ui_language: null,
      live_order: "chronological", inline_monitor_card: true, keep_session_after_turn: "off", on_writer_lock: "prompt", draft_workspace: "off", question_policy: "ask_user", reverse_model: null },
    initialized: false, preset: "interactive", tier_prompt: "first_turn", receipt_card: "compact",
    confirm_before_write: true, updated_at: null, storage_path: f.preferences,
  };
  assert.deepEqual(await pref({ action: "get" }), defaults);
  assert(!fs.existsSync(f.preferences));
  const saved = await pref({ action: "set", preset: "minimal" });
  assert.equal(saved.updated_at, new Date(saved.updated_at).toISOString());
  assert.deepEqual(saved, { ...defaults, initialized: true, preset: "minimal", tier_prompt: "never", receipt_card: "off", updated_at: saved.updated_at });
  const { storage_path, ...stored } = saved;
  assert.equal(storage_path, f.preferences);
  assert.deepEqual(readJson(f.preferences), stored);
  const second = await f.connect();
  assert.deepEqual(JSON.parse(await second.call("preferences", { action: "get" })), saved);
  const custom = await pref({ action: "set", confirm_before_write: false });
  assert.deepEqual(custom, { ...saved, preset: "custom", confirm_before_write: false, updated_at: custom.updated_at });
  assert.equal((await pref({ action: "set", preset: "minimal", receipt_card: "compact" })).preset, "default_fast");
  assert.equal((await pref({ action: "set", tier_prompt: "first_turn" })).preset, "interactive");
  assert.deepEqual(await pref({ action: "reset" }), defaults);
  assert.deepEqual(await pref({ action: "reset" }), defaults);
  assert.deepEqual(fs.readdirSync(f.dir), ["tmp"]);
});

test("the default bridge accepts ten simultaneous jobs and blocks the eleventh", async t => {
  const f = fixture(t);
  const { data } = await f.connect();
  const start = () => data("start", { prompt: "[hold]", ephemeral: true, wait_seconds: 0 });
  const jobs = await Promise.all(Array.from({ length: 10 }, start));
  assert(jobs.every(job => job.status === "running"));
  const blocked = await start();
  assert.equal(blocked.status, "busy");
  assert.match(blocked.message, /max_concurrent_tasks=10\b/);
  assert.equal(f.events("turn/start").length, 10);
});

test("the saved concurrency limit gates new jobs without interrupting active jobs or blocking retries", async t => {
  const f = fixture(t);
  const { data, call } = await f.connect();
  const setLimit = max_concurrent_tasks => data("preferences", { action: "set", advanced: { max_concurrent_tasks } });
  for (const value of [0, 21, 1.5, "3", null]) {
    const invalid = await call("preferences", { action: "set", advanced: { max_concurrent_tasks: value } }, { error: true });
    assert.match(invalid, /max_concurrent_tasks/);
  }
  assert(!fs.existsSync(f.preferences));
  await data("preferences", { action: "set", preset: "minimal" });
  const legacy = readJson(f.preferences);
  delete legacy.advanced.max_concurrent_tasks;
  fs.writeFileSync(f.preferences, JSON.stringify(legacy));
  const prefs = await data("preferences", { action: "get" });
  assert.equal(prefs.preset, "minimal");
  assert.equal(prefs.advanced.max_concurrent_tasks, 10);
  assert(!Object.hasOwn(readJson(f.preferences).advanced, "max_concurrent_tasks"));

  await setLimit(1);
  const args = { cwd: f.dir, prompt: "[hold]", client_request_key: "first", wait_seconds: 0 };
  const first = await data("start", args);
  assert.equal((await data("start", args)).job_id, first.job_id);
  const blocked = await data("review", { target: "uncommitted" });
  assert.equal(blocked.status, "busy");
  assert.match(blocked.message, /max_concurrent_tasks=1\b/);
  assert.equal(f.events("review/start").length, 0);
  await setLimit(2);
  const second = await data("start", { ...args, client_request_key: "second" });
  assert.equal(second.status, "running");
  await setLimit(1);
  const busy = await data("continue", { thread_id: "other", prompt: "hello" });
  assert.equal(busy.status, "busy");
  assert.match(busy.message, /max_concurrent_tasks=1, active=2/);
  assert.equal((await data("inspect", { action: "jobs" })).jobs.filter(j => j.status === "running").length, 2);
  await setLimit(20);
  const peer = await f.connect();
  assert.equal((await peer.data("preferences", { action: "get" })).advanced.max_concurrent_tasks, 20);
  assert.equal((await data("preferences", { action: "reset" })).advanced.max_concurrent_tasks, 10);
});

test("keeping a session preserves onboarding and legacy preferences without changing conflict policy", async t => {
  const f = fixture(t);
  const { data, call } = await f.connect();
  const set = keep_session_after_turn => ({ action: "set", advanced: { keep_session_after_turn } });
  for (const bad of [null, false, 10, "1h", "0m", "5"]) {
    assert.match(await call("preferences", set(bad), { error: true }), /keep_session_after_turn/);
  }
  assert(!fs.existsSync(f.preferences));
  const first = await data("preferences", set("5m"));
  assert.equal(first.initialized, false);
  assert.equal(first.preset, "interactive");
  await data("preferences", { action: "set", preset: "minimal", advanced: { on_writer_lock: "never_fork" } });
  const legacy = readJson(f.preferences);
  delete legacy.advanced.keep_session_after_turn;
  fs.writeFileSync(f.preferences, JSON.stringify(legacy));
  assert.equal((await data("preferences", { action: "get" })).advanced.keep_session_after_turn, "off");
  assert.deepEqual(readJson(f.preferences), legacy);
  for (const value of ["10m", "15m", "30m", "off"]) {
    const saved = await data("preferences", set(value));
    assert.deepEqual([saved.initialized, saved.preset, saved.advanced.on_writer_lock, saved.advanced.keep_session_after_turn],
      [true, "minimal", "never_fork", value]);
  }
});

test("interface-only saves preserve onboarding and invalid stored UI preferences cannot block tasks", async t => {
  const f = fixture(t);
  const { data } = await f.connect();
  const set = advanced => data("preferences", { action: "set", advanced });
  assert.equal((await set({ ui_language: "zh-CN" })).initialized, false);
  const order = await set({ live_order: "newest_first" });
  assert.equal(order.initialized, false);
  assert.equal(order.advanced.ui_language, "zh-CN");
  assert.deepEqual(await data("preferences", { action: "get" }), order);
  await data("preferences", { action: "set", preset: "minimal" });
  assert.equal((await set({ ui_language: "en" })).initialized, true);
  const saved = readJson(f.preferences);
  Object.assign(saved.advanced, { live_order: false, ui_language: "unknown" });
  fs.writeFileSync(f.preferences, JSON.stringify(saved));
  const prefs = await data("preferences", { action: "get" });
  assert.equal(prefs.preset, "minimal");
  assert.equal(prefs.advanced.ui_language, null);
  assert.equal(prefs.advanced.live_order, "chronological");
  assert.match(prefs.warning, /ui_language.*live_order/);
  assert.equal((await data("start", { cwd: f.dir, prompt: "test", wait_seconds: 5 })).status, "completed");
  assert.deepEqual(readJson(f.preferences), saved);
});

test("invalid preferences recover without rewriting and invalid requests cannot mutate storage", async t => {
  const f = fixture(t);
  const { call } = await f.connect();
  for (const data of ["{", '{"initialized":true,"preset":"custom"}', "null"]) {
    fs.writeFileSync(f.preferences, data);
    const result = JSON.parse(await call("preferences", { action: "get" }));
    assert.equal(result.initialized, false);
    assert.equal(result.preset, "interactive");
    assert.match(result.warning, /Invalid preferences/);
    assert.equal(fs.readFileSync(f.preferences, "utf8"), data);
  }
  for (const args of [
    {}, { action: "change" }, { action: "set" }, { action: "set", confirm_before_write: "false" },
    { action: "set", preset: "custom" }, { action: "set", receipt_card: "full" },
    { action: "set", tier_prompt: "always" }, { action: "set", extra: true }, { action: "reset", preset: "minimal" },
  ]) {
    assert.match(await call("preferences", args, { error: true }), /action|set|argument|must/);
  }
  assert.equal(fs.readFileSync(f.preferences, "utf8"), "null");
  const lock = f.preferences + ".lock";
  fs.writeFileSync(lock, process.pid + ":held");
  assert.match(await call("preferences", { action: "reset" }, { error: true }), /lock/);
  assert.equal(fs.readFileSync(f.preferences, "utf8"), "null");
  fs.unlinkSync(lock);
  const saved = JSON.parse(await call("preferences", { action: "set", receipt_card: "off" }));
  assert.equal(saved.preset, "custom");
  assert.equal(saved.confirm_before_write, true);
  assert.deepEqual(fs.readdirSync(f.dir), ["preferences.json", "tmp"]);
});

test("PLUGIN_DATA is created on demand and concurrent preference updates preserve both changes", async t => {
  const f = fixture(t);
  delete f.env.CODEX_BRIDGE_PREFERENCES_FILE;
  const [a, b] = await Promise.all([f.connect(), f.connect()]);
  await Promise.all([
    a.call("preferences", { action: "set", receipt_card: "off" }),
    b.call("preferences", { action: "set", confirm_before_write: false }),
  ]);
  const result = JSON.parse(await a.call("preferences", { action: "get" }));
  assert.equal(result.storage_path, path.join(f.env.PLUGIN_DATA, "preferences.json"));
  assert.equal(result.receipt_card, "off");
  assert.equal(result.confirm_before_write, false);
  assert.deepEqual(fs.readdirSync(f.env.PLUGIN_DATA), ["preferences.json"]);
  assert.equal(f.events().length, 0);
});

test("inspect retrieves paged models with preferences, quota, filtered threads and recent replies", async t => {
  const f = fixture(t);
  const { call } = await f.connect();
  const prefs = JSON.parse(await call("preferences", { action: "set", preset: "default_fast" }));
  const inspect = (action, args) => call("inspect", { action, ...args });
  const catalog = JSON.parse(await inspect("models"));
  assert.deepEqual(catalog.preferences, prefs);
  assert.equal(catalog.version, "codex-cli 0.0.0-mock");
  assert.deepEqual(catalog.models.map(m => m.model), ["mock-model", "mock-alt"]);
  assert.equal(catalog.defaults.service_tier, "priority");
  assert.equal(catalog.defaults.model_reasoning_effort, "medium");
  assert.doesNotMatch(JSON.stringify(catalog), /mock-private-value/);
  const quota = await inspect("rate_limits");
  assert.match(quota, /Weekly window: 30% used \/ 70% remaining/);
  assert.match(quota, /credits 9.5/);
  const page = JSON.parse(await inspect("threads", { cwd: f.dir, search: "Project", limit: 1 }));
  assert.equal(page.threads[0].link, "codex://threads/thread-a");
  assert.equal(page.nextCursor, "1");
  const next = JSON.parse(await inspect("threads", { cursor: page.nextCursor }));
  assert.deepEqual(next.threads.map(t => t.thread_id), ["thread-b"]);
  const reply = await inspect("thread_read", { thread_id: "thread-a" });
  assert.match(reply, /Project review/);
  assert.match(reply, /Codex: Previous answer\nUser: Previous question/);
  assert.doesNotMatch(reply, /Private progress/);
  assert.equal(f.events("turn/start").length, 0);
  for (const { pid } of f.events("initialize")) assertExited(f, pid);
});

test("start separates ephemeral and persistent threads, sets titles, and reports progress and usage", async t => {
  const f = fixture(t);
  const { call, notifications } = await f.connect();
  const ephemeral = await call("start", { prompt: "Review", ephemeral: true, wait_seconds: 12 }, { progressToken: "progress" });
  assert.equal(field(ephemeral, "ephemeral"), "true");
  assert.equal(field(ephemeral, "status"), "completed");
  assert.match(ephemeral, /Turn tokens: input 100 \(cached 60\), output 40 \(reasoning 10\), total 140/);
  assert.match(ephemeral, /Last call: .*Thread total: .*Context window 64000/);
  assert.match(ephemeral, /Quota: .*70% remaining/);
  assert.match(ephemeral, /Mock response$/);
  assert(notifications.some(msg => msg.method === "notifications/progress" && msg.params.progressToken === "progress"));
  const first = f.events("thread/start")[0].params;
  assert.equal(first.ephemeral, true);
  assert.equal(first.sandbox, "read-only");
  assert.equal(first.approvalPolicy, "never");
  assert.equal(f.events("turn/start")[0].params.sandboxPolicy.type, "readOnly");
  assert(!fs.existsSync(f.state));
  assert.match(await call("start", { prompt: "test", ephemeral: true, title: "no" }, { error: true }), /title/);

  const persistent = await call("start", {
    prompt: "Edit", wait_seconds: 12, title: "Project review", cwd: f.dir, sandbox: "workspace-write", service_tier: "fast", effort: "high",
  });
  const threadId = field(persistent, "thread_id");
  assert.equal(field(persistent, "status"), "completed");
  assert.equal(field(persistent, "title"), "Project review");
  assert.equal(field(persistent, "service_tier"), "priority");
  assert.doesNotMatch(persistent, /ephemeral: true/);
  assert.deepEqual(f.events("thread/name/set").map(e => e.params), [{ threadId, name: "Project review" }]);
  assert.equal(f.events("turn/start")[1].params.sandboxPolicy.type, "workspaceWrite");
  assert.deepEqual(readJson(f.state).ownedThreads, [threadId]);
});

test("the bridge stops before turn/start when Codex returns a more permissive sandbox", async t => {
  const f = fixture(t, { MOCK_SANDBOX: "workspaceWrite" });
  const { call } = await f.connect();
  const text = await call("start", { prompt: "Read only", ephemeral: true }, { error: true });
  assert.match(text, /sandbox permissions/);
  assert.equal(f.events("turn/start").length, 0);
});

test("continue resumes normally and archives only successfully superseded bridge threads", async t => {
  const f = fixture(t, { MOCK_THREAD_ID: "owned", MOCK_LOCKED_THREADS: "owned,external" });
  const client = await f.connect();
  await client.call("start", { cwd: f.dir, prompt: "Create", wait_seconds: 12, title: "Original title" });
  await client.close();
  const { call } = await f.connect();
  const resume = (thread_id, overrides, options) => call("continue", { thread_id, prompt: "Continue", fork_on_lock: true, wait_seconds: 12, ...overrides }, options);
  const normal = await resume("unlocked");
  assert.equal(field(normal, "thread_id"), "unlocked");
  assert.doesNotMatch(normal, /forked_from/);
  assert.deepEqual(readJson(f.state).ownedThreads, ["owned"]);
  const refused = await resume("owned", { fork_on_lock: false });
  assert.match(refused, /Writer lock conflict/);
  assert.equal(f.events("thread/fork").length, 0);

  await resume("owned", { prompt: "[fail]" }, { error: true });
  assert.equal(f.events("thread/archive").length, 0);
  const owned = await resume("owned");
  assert.equal(field(owned, "thread_id"), "fork-owned");
  assert.equal(field(owned, "forked_from"), "owned");
  assert.equal(field(owned, "title"), "Original title");
  assert.match(owned, /Archived the original bridge-owned thread/);
  const external = await resume("external");
  assert.equal(field(external, "thread_id"), "fork-external");
  assert.equal(field(external, "forked_from"), "external");
  assert.deepEqual(f.events("thread/archive").map(e => e.params.threadId), ["owned"]);
  assert.deepEqual(readJson(f.state).ownedThreads, ["owned", "fork-owned", "fork-external"]);
});

test("Live discovery rejects stale or wrong instances, redirects and timeouts without blocking jobs", async t => {
  const f = fixture(t);
  const file = f.env.CODEX_BRIDGE_LIVE_SIDECAR_FILE = path.join(f.dir, "override.json");
  const requests = [];
  let mode = "online";
  const server = createServer((req, res) => {
    requests.push([req.method, req.url, req.headers["x-sidecar-token"]]);
    if (mode === "hang") return;
    if (mode === "redirect") return res.writeHead(302, { Location: "/other" }).end();
    if (mode === "error") res.statusCode = 503;
    res.end(JSON.stringify({ ok: mode !== "unhealthy", instance_id: "current" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const state = { pid: process.pid, port: server.address().port, instance_id: "current", started_at: Date.now() };
  const write = fields => fs.writeFileSync(file, JSON.stringify({ ...state, ...fields }));
  const { rpc, data } = await f.connect();
  const args = { cwd: f.dir, prompt: "[hold]", client_request_key: "same-launch", wait_seconds: 0 };
  const start = () => rpc("tools/call", { name: "codex_app_start", arguments: args });
  const offline = result => {
    assert.equal(result.structuredContent.live_link, null);
    assert.doesNotMatch(result.content[0].text, /Codex Live|live_link/);
    assert.match(field(result.content[0].text, "next_action"), /codex_app_wait/);
  };
  const initial = await start();
  offline(initial);
  const { job_id } = initial.structuredContent;
  fs.writeFileSync(file, "{bad");
  offline(await start());
  for (const invalid of [{ pid: -1 }, { pid: 2147483647 }, { port: 0 }, { port: 65536 }, { port: "80" },
    { instance_id: " " }, { started_at: null }, { started_at: Date.now() - os.uptime() * 1000 - 120000 }]) {
    write(invalid);
    offline(await start());
  }
  assert.equal(requests.length, 0);
  write({ instance_id: "old" });
  offline(await start());
  write({});
  for (mode of ["unhealthy", "error", "redirect", "hang"]) {
    const before = Date.now();
    offline(await start());
    assert(Date.now() - before < 3000);
  }
  assert.equal(requests.length, 5);
  assert(requests.every(([method, url, token]) => method === "GET" && url === "/healthz" && !token));
  mode = "online";
  const result = await start();
  assert.equal(result.structuredContent.live_link, "sidecar://codex-pair/live/");
  assert.equal(field(result.content[0].text, "live_link"), result.structuredContent.live_link);
  assert.equal(requests.length, 6);
  assert.equal(f.events("turn/start").length, 1);
  await data("inspect", { action: "jobs" });
  const ephemeral = await data("start", { prompt: "[hold]", ephemeral: true });
  assert.equal(ephemeral.live_link, null);
  await data("control", { job_id: ephemeral.job_id, action: "cancel" });
  const done = await data("control", { job_id, action: "cancel" });
  assert.equal(done.live_link, null);
  assert.equal(requests.length, 6);
});

test("wait snapshots, retries and completed results share one job per client_request_key", async t => {
  const f = fixture(t);
  const { call } = await f.connect();
  const args = { cwd: f.dir, prompt: "[slow]", wait_seconds: 0, idle_timeout_seconds: 65, client_request_key: "retry" };
  const snapshot = await call("start", args);
  const job_id = field(snapshot, "job_id");
  const thread_id = field(snapshot, "thread_id");
  assert.equal(field(snapshot, "status"), "running");
  assert.equal(field(snapshot, "idle_timeout_seconds"), "65");
  assert.equal(field(snapshot, "timeout_seconds"), "43200");
  assert.equal(field(await call("start", args), "job_id"), job_id);
  assert.equal(field(await call("wait", { thread_id, wait_seconds: 0 }), "job_id"), job_id);
  assert.match(await call("wait", { list_jobs: true }), /total_jobs: 1/);
  for (const change of [{ prompt: "different" }, { idle_timeout_seconds: 100 }, { sandbox: "workspace-write" }]) {
    const conflict = await call("start", { ...args, ...change }, { error: true });
    assert.match(conflict, /client_request_key=retry.*different arguments/);
  }
  const recovered = await call("wait", { client_request_key: "retry", wait_seconds: 8 });
  assert.equal(field(recovered, "status"), "completed");
  assert.equal(field(recovered, "job_id"), job_id);
  assert.match(recovered, /Slow response/);
  assert.equal(await call("start", { ...args, wait_seconds: 2 }), recovered);
  assert.equal(f.events("turn/start").length, 1);
});

test("cancel interrupts the running turn once and closes the child before returning", async t => {
  const f = fixture(t);
  const { call } = await f.connect();
  const snapshot = await call("start", { cwd: f.dir, prompt: "[hold]", wait_seconds: 0, client_request_key: "cancel" });
  const job_id = field(snapshot, "job_id");
  const threadId = field(snapshot, "thread_id");
  const turnId = field(snapshot, "turn_id");
  assert.match(await call("continue", { prompt: "Overlapping", thread_id: threadId }), /active job/);
  const cancelled = await call("control", { action: "cancel", job_id });
  assert.equal(field(cancelled, "status"), "cancelled");
  assert.equal(await call("control", { action: "cancel", job_id }), cancelled);
  assert.deepEqual(f.events("turn/interrupt").map(e => e.params), [{ threadId, turnId }]);
  assertExited(f, f.events("turn/start")[0].pid);
});

test("MCP stdin EOF also interrupts active turns and reaps the child", async t => {
  const f = fixture(t);
  const { call, close } = await f.connect();
  await call("start", { cwd: f.dir, prompt: "[hold]", wait_seconds: 0 });
  await close();
  assert.equal(f.events("turn/interrupt").length, 1);
  assertExited(f, f.events("turn/start")[0].pid);
});

test("a child that stays alive after EOF is terminated and the completed result is preserved", async t => {
  const f = fixture(t, { MOCK_DELAY_EXIT: "1" });
  const { call } = await f.connect();
  const result = await call("start", { prompt: "Review", ephemeral: true, wait_seconds: 15 });
  assert.equal(field(result, "status"), "completed");
  assert.match(result, /required forced cleanup/);
  assert.match(result, /Mock response$/);
  const { pid } = f.events("stdin/closed")[0];
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("headless mode responds to interactive command approval with decline", async t => {
  const f = fixture(t);
  const { call } = await f.connect();
  const result = await call("start", { cwd: f.dir, prompt: "[approval]", wait_seconds: 12, approval_policy: "on-request" });
  assert.equal(field(result, "status"), "completed");
  assert.match(result, /Headless bridge declined.*requestApproval/);
  assert.deepEqual(f.events("approval/response").map(e => e.params), [{ decision: "decline" }]);
});

test("CLI flags bypass MCP and doctor runs only a bounded read-only handshake", async t => {
  const f = fixture(t);
  for (const flag of ["--version", "-v"]) {
    assert.equal(f.cli([flag]), `${identity.name} ${identity.version}`);
  }
  const help = f.cli(["--help"]);
  assert.equal(help, f.cli(["-h"]));
  for (const option of ["--doctor --json", "--version", "CODEX_JS_PATH", "CODEX_BIN_PATH", "CODEX_BRIDGE_STATE_FILE", "CODEX_BRIDGE_PREFERENCES_FILE"]) {
    assert(help.includes(option));
  }
  assert.equal(f.events().length, 0);
  const { call } = await f.connect();
  const preferences = JSON.parse(await call("preferences", { action: "set", preset: "minimal" }));
  const output = f.cli(["--doctor", "--json"]);
  assert.doesNotMatch(output, /mock-private-value/);
  const report = JSON.parse(output);
  assert.equal(report.ok, true);
  assert.deepEqual(report.bridge, identity);
  assert.deepEqual(f.events("initialize")[0].params.clientInfo, { ...identity, title: "Codex Pair" });
  assert.equal(report.node.ok, true);
  assert.equal(report.state_file, f.state);
  assert.deepEqual(report.preferences, preferences);
  assert.equal(report.cli.version, "codex-cli 0.0.0-mock");
  assert.deepEqual(report.cli.args, [mock, "app-server", "--listen", "stdio://"]);
  assert.deepEqual(report.app_server, {
    ready: true, model_count: 2,
    defaults: { model: "mock-model", service_tier: "priority", model_reasoning_effort: "medium" },
  });
  assert.deepEqual(f.events().map(e => e.method), [
    "--version", "initialize", "initialized", "config/read", "model/list", "model/list", "stdin/closed", "process/exit",
  ]);
  assert.match(f.cli(["--doctor"]), /app-server: ready/);
  assert(!fs.existsSync(f.state));
});

test("GUI discovery with an empty PATH picks the newest stable Node installation", t => {
  const f = fixture(t);
  for (const key of Object.keys(f.env)) {
    if (/^(PATH|CODEX_JS_PATH|CODEX_BIN_PATH|NVM_BIN|NVM_SYMLINK|FNM_MULTISHELL_PATH)$/i.test(key)) delete f.env[key];
  }
  Object.assign(f.env, { PATH: "", HOME: f.dir, APPDATA: f.dir, LOCALAPPDATA: f.dir });
  const windows = process.platform === "win32";
  const mockUrl = new URL("./mock-codex-app-server.mjs", import.meta.url).href;
  for (const version of ["v20.9.0", "v20.10.0-rc.2", "v20.10.0"]) {
    const file = windows
      ? path.join(f.dir, "fnm/node-versions", version, "installation/node_modules/@openai/codex/bin/codex.js")
      : path.join(f.dir, ".nvm/versions/node", version, "bin/codex");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/usr/bin/env node\nimport(${JSON.stringify(mockUrl)});\n`, { mode: 0o755 });
  }
  const report = JSON.parse(f.cli(["--doctor", "--json"]));
  const selected = windows ? report.cli.args[0] : report.cli.command;
  assert(selected.split(path.sep).includes("v20.10.0"), selected);
  if (windows) assert.equal(report.cli.command, process.execPath);
  assert.equal(report.cli.version, "codex-cli 0.0.0-mock");
  assert.equal(report.app_server.ready, true);
});

test("doctor reports missing CLI and handshake errors without echoing child credentials", t => {
  const f = fixture(t, { MOCK_FAIL_METHOD: "config/read" });
  const output = f.cli(["--doctor", "--json"], 1);
  assert.doesNotMatch(output, /mock-private-value/);
  const failed = JSON.parse(output);
  assert.equal(failed.ok, false);
  assert.equal(failed.app_server.ready, false);
  assert.equal(failed.cli.version, "codex-cli 0.0.0-mock");
  assertExited(f, f.events("initialize")[0].pid);
  f.env.CODEX_JS_PATH = path.join(f.dir, "missing.mjs");
  const missing = JSON.parse(f.cli(["--doctor", "--json"], 1));
  assert.equal(missing.ok, false);
  assert.match(missing.errors.join(" "), /CODEX_JS_PATH.*CODEX_BIN_PATH/);
});

test("release check verifies an isolated archive with only the plugin runtime and documentation", t => {
  const { dir, env } = fixture(t);
  const runtime = [...releaseFiles];
  for (const name of [...runtime, "scripts/pack-release.mjs", "glama.json"]) {
    fs.mkdirSync(path.dirname(path.join(dir,name)), { recursive: true });
    fs.copyFileSync(path.join(root,name), path.join(dir,name));
  }
  fs.cpSync(path.join(root, "docs/media"), path.join(dir, "docs/media"), { recursive: true });
  const pack = path.join(dir, "scripts/pack-release.mjs");
  const dry = spawnSync(process.execPath, [pack, "--check", "--dry-run"], { cwd: dir, env, encoding: "utf8", windowsHide: true });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /No archive written/);
  assert(!fs.existsSync(path.join(dir, "dist")));
  const run = spawnSync(process.execPath, [pack, "--check"], { cwd: dir, env, encoding: "utf8", windowsHide: true, timeout: 15000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Verified ZIP.*CRC32/);
  assert.match(run.stdout, /privacy/);
  const plugin = readJson(path.join(dir, "plugin.json"));
  assert.equal(plugin.name, identity.name);
  assert.equal(plugin.version, identity.version);
  assert.equal(plugin.displayName, "Codex Pair");
  assert.equal(plugin.homepage, "https://github.com/kks2385/antigravity-codex-pair");
  assert.equal(plugin.repository, plugin.homepage);
  assert.equal(plugin.$schema, "https://antigravity.google/schemas/v1/plugin.json");
  assert.equal(plugin.license, "LicenseRef-MITNC-1.0");
  assert.equal(plugin.suggestedPrompts.length, 3);
  assert.equal(plugin.logo, "assets/logo.svg");
  assert(plugin.keywords.length && plugin.keywords.every(k => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(k)));
  const rules = fs.readFileSync(path.join(dir, "rules/AGENTS.md"), "utf8");
  assert.match(rules, /inline_card_recommended: true.*next_action.*codex_app_monitor_card\(job_id=\.\.\.\).*once before waiting/);
  for (const file of ["assets/monitor-card.html", "scripts/lib/monitor-card.mjs"]) assert(runtime.includes(file));
  assert(rules.includes(`sidecar://${plugin.name}/live/`));
  assert.match(rules, /codex_app_wait\(job_id=\.\.\.\).*waiting in the background.*non-empty `live_link`.*final user-facing reply/);
  assert.match(rules, /codex_app_inspect\(action="jobs", job_id=\.\.\.\)/);
  assert.doesNotMatch(rules, /when the Codex Live sidecar is running/);
  const zip = fs.readFileSync(path.join(dir, "dist", `${plugin.name}-${plugin.version}.zip`));
  const names = [];
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const nameLength = zip.readUInt16LE(offset + 26);
    names.push(zip.toString("utf8", offset + 30, offset + 30 + nameLength));
    offset += 30 + nameLength + zip.readUInt16LE(offset + 28) + zip.readUInt32LE(offset + 18);
  }
  assert.equal(zip.readUInt32LE(offset), 0x02014b50);
  assert.deepEqual(names.sort(), runtime.sort());
  assert(!names.some(name => name === "glama.json" || name.startsWith("docs/media/")));
  function shouldReject(name, change, reason) {
    const file = path.join(dir, name);
    const original = fs.readFileSync(file, "utf8");
    const changed = change(original);
    assert.notEqual(changed, original);
    fs.writeFileSync(file, changed);
    try {
      const bad = spawnSync(process.execPath, [pack, "--check", "--dry-run"], { cwd: dir, env, encoding: "utf8", windowsHide: true });
      assert.equal(bad.status, 1, bad.stdout);
      assert.match(bad.stderr, reason);
    } finally {
      fs.writeFileSync(file, original);
    }
  }
  shouldReject("assets/console.html", s => s.replace("v" + plugin.version + "</span>", "v0.0.0</span>"), /Console badge version mismatch/);
  shouldReject("assets/monitor-card.html", s => s.replace(plugin.version, "0.0.0"), /MCP version mismatch/);
  shouldReject("README.en.md", s => s.replace("v" + plugin.version, "v0.0.0"), /README version mismatch/);
  shouldReject("CHANGELOG.md", s => s.replace("[" + plugin.version + "]", "[0.0.0]"), /Changelog version mismatch/);
  shouldReject("CHANGELOG.en.md", s => s.replace(/ - \d{4}-\d{2}-\d{2}/, " - 2000-01-01"), /Changelog release date mismatch/);
  shouldReject("CHANGELOG.en.md", s => s.replace(runtime.length + " files", "0 files"), /file count mismatch/);
  for (const [name, lang] of [["README.md", "zh"], ["README.en.md", "en"]]) {
    const readme = path.join(dir, name);
    const text = fs.readFileSync(readme, "utf8");
    assert(text.includes("agy plugin install " + plugin.repository));
    assert(text.includes(`sidecar://${plugin.name}/live/`));
    assert(text.includes(`ui://${plugin.name}/console.html`));
    assert(text.includes(`ui://${plugin.name}/monitor-card.html`));
    assert(text.includes("codex_app_monitor_action") && text.includes("advanced.inline_monitor_card"));
    assert(text.includes("MITNC--1.0") && text.includes("https://github.com/biTQ-m/awesome-antigravity-plugins"));
    assert(text.includes(`${plugin.name}-${plugin.version}.zip`));
    for (const file of [`demo-${lang}.gif`, `console-live-${lang}.png`, `workflow-${lang}.png`]) {
      assert(text.includes("https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/docs/media/" + file));
    }
    shouldReject(name, s => s.replace("docs/media/demo-", "docs/media/missing-"), /Missing README image/);
    shouldReject(name, s => s + "\n![missing](docs/media/missing.png)\n", /Missing README image/);
  }
});

test("total and idle timeouts interrupt independently even when the same plan keeps arriving", { timeout: 95000 }, async t => {
  const f = fixture(t);
  const { call } = await f.connect();
  await call("preferences", { action: "set", advanced: { keep_session_after_turn: "5m" } });
  const start = (timeout_seconds, prompt) => call("start", {
    prompt, cwd: f.dir, wait_seconds: 0, timeout_seconds, idle_timeout_seconds: 60,
  });
  const invalid = await call("start", { prompt: "test", idle_timeout_seconds: 59 }, { error: true });
  assert.match(invalid, /idle_timeout_seconds.*60/);
  // Exercise the public limits concurrently, without test-only timer overrides in the bridge.
  const idle = await start(90, "[repeat-plan]");
  const total = await start(10, "[hold]");
  const wait = snapshot => call("wait", { job_id: field(snapshot, "job_id"), wait_seconds: 80 }, { error: true, timeout: 85000 });
  const [idleResult, totalResult] = await Promise.all([wait(idle), wait(total)]);
  assert.equal(field(idleResult, "timeout_kind"), "idle");
  assert.equal(field(totalResult, "timeout_kind"), "total");
  for (const result of [idleResult, totalResult]) {
    assert.match(result, /deep_link: codex:\/\/threads\//);
    assert.doesNotMatch(result, /session_held/);
  }
  assert.equal(f.events("thread/loaded/list").length, 0);
  assert(Number(field(idleResult, "elapsed_seconds")) >= 60);
  assert(Number(field(totalResult, "elapsed_seconds")) >= 10);
  assert.equal(f.events("turn/interrupt").length, 2);
  for (const { pid } of f.events("turn/start")) assertExited(f, pid);
});
