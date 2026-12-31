import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { fixture, root, readJson } from "./fixture.mjs";

test("only wait is backgrounded and start, inspect, steer, wait, continue use the same execution", async t => {
  const config = readJson(path.join(root,"mcp_config.json")).mcpServers["codex-app"];
  assert.equal(config.timeoutSeconds, 43260);
  assert.deepEqual(Object.keys(config.tools).filter(k => config.tools[k].background === "always"), ["codex_app_wait"]);
  const f = fixture(t);
  const { data } = await f.connect();
  const job = await data("start", { cwd: f.dir, prompt: "[hold]" });
  const { thread_id, job_id, turn_id } = job;
  assert.equal(job.status, "running");
  assert.equal(job.deep_link, "codex://threads/" + thread_id);
  assert.equal((await data("inspect",{ action: "jobs", job_id })).turn_id, turn_id);
  assert.equal((await data("inspect",{ action: "jobs" })).jobs.length, 1);
  const wait = data("wait", { job_id });
  const steer = await data("control", { action: "steer", job_id, thread_id, prompt: "finish" });
  assert.equal(steer.status, "steered");
  assert.deepEqual(f.events("turn/steer")[0].params, {
    threadId: thread_id, expectedTurnId: turn_id, input: [{ type: "text", text: "finish", text_elements: [] }],
  });
  assert.equal((await wait).reply, "Steered response");
  assert.equal((await data("control", { action: "steer", job_id, prompt: "Late" })).status, "already_finished");
  const next = await data("continue", { thread_id, prompt: "[hold]" });
  assert.equal(next.status, "running");
  assert.equal(next.thread_id, thread_id);
  assert.equal((await data("control", { job_id: next.job_id, action: "cancel" })).status, "cancelled");
  const e = await data("start", { prompt: "[hold]", ephemeral: true });
  assert.equal(e.deep_link, null);
});

test("dispatches guide Live in final waiting reply, observers and attached waiters do not start a second wait", async t => {
  const f = fixture(t, { MOCK_REVIEW_PROMPT: "[hold]" });
  const server = createServer((req, res) => res.end(JSON.stringify({ ok: true, instance_id: "pane" })));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const dir = f.env.PLUGIN_DATA;
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "live-sidecar.json"), JSON.stringify({
    pid: process.pid, port: server.address().port, instance_id: "pane", started_at: Date.now(),
  }));
  const { rpc, data } = await f.connect();
  const request = (tool, args) => rpc("tools/call", { name: "codex_app_" + tool, arguments: args });
  const launch = async (tool, args) => {
    const res = await request(tool, args);
    const { job_id, thread_id, turn_id, live_link } = res.structuredContent;
    assert.equal(live_link, "sidecar://codex-pair/live/");
    assert.equal(res.structuredContent.inline_card_recommended, false);
    assert.doesNotMatch(res.structuredContent.next_action, /monitor_card/);
    const text = res.content[0].text;
    assert.doesNotMatch(text, /inline_card_recommended:/);
    assert(text.startsWith("deep_link: codex://threads/" + thread_id + "\njob_id: " + job_id +
      "\nthread_id: " + thread_id + "\nturn_id: " + turn_id + "\nlive_link: " + live_link + "\n"));
    assert.match(text, /status: running\nphase: running\nnext_action: Call codex_app_wait\(job_id="[^"]+"\) once without wait_seconds\. When it enters the background.*\[Codex Live\].*final user-facing reply.*deep_link/);
    assert(text.includes('codex_app_wait(job_id="' + job_id + '") once without wait_seconds.'));
    assert(text.indexOf("next_action:") < text.indexOf("model:"));
    return res.structuredContent;
  };
  const args = { cwd: f.dir, prompt: "[hold]", client_request_key: "live" };
  const { job_id, thread_id } = await launch("start", args);
  const wait = data("wait", { job_id });
  for (const [tool, params] of [["inspect", { action: "jobs", job_id }], ["start", args], ["wait", { job_id, wait_seconds: 0 }]]) {
    const response = await request(tool, params);
    assert.equal(response.structuredContent.live_link, "sidecar://codex-pair/live/");
    assert.doesNotMatch(response.content[0].text, /next_action:|codex_app_wait/);
  }
  await data("control", { job_id, action: "steer", prompt: "finish" });
  assert.equal((await wait).live_link, null);
  const terminal = await request("start", args);
  assert.equal(terminal.structuredContent.live_link, null);
  assert.doesNotMatch(terminal.content[0].text, /live_link|next_action/);
  const cancel = job => data("control", { action: "cancel", job_id: job.job_id });
  await cancel(await launch("continue", { thread_id, prompt: "[hold]", wait_seconds: 0 }));
  for (const fields of [{}, { thread_id }]) {
    await cancel(await launch("review", { cwd: f.dir, target: "uncommitted", ...fields }));
  }
  for (const fork_policy of ["force", "on_lock"]) {
    if (fork_policy === "on_lock") f.env.MOCK_LOCKED_THREADS = thread_id;
    const client = await f.connect();
    const fork = await client.data("continue", { thread_id, prompt: "[hold]", fork_policy });
    assert.equal(fork.live_link, "sidecar://codex-pair/live/");
    assert.equal(fork.forked_from, thread_id);
    assert.equal(fork.deep_link, "codex://threads/" + fork.thread_id);
    const file = path.join(dir, "live", fork.job_id + ".json");
    assert.equal(readJson(file).title, "Original title");
    await client.data("control", { job_id: fork.job_id, action: "cancel" });
    assert.equal(readJson(file).title, "Original title");
  }
  const ui = { extensions: { "io.modelcontextprotocol/ui": {} } };
  const inline = await f.connect(false, ui);
  for (const enabled of [true, false]) {
    await inline.data("preferences", { action: "set", advanced: { inline_monitor_card: enabled } });
    const receipt = await inline.rpc("tools/call", { name: "codex_app_start", arguments: { cwd: f.dir, prompt: "[hold]" } });
    const job = receipt.structuredContent, text = receipt.content[0].text;
    if (enabled) assert.match(text, /\ninline_card_recommended: true\nnext_action: Call codex_app_monitor_card\(/);
    else assert.doesNotMatch(text, /inline_card_recommended:|codex_app_monitor_card/);
    assert.equal(job.inline_card_recommended, enabled);
    assert.equal(job.next_action.includes("codex_app_monitor_card"), enabled);
    assert.equal(job.live_link, "sidecar://codex-pair/live/");
    assert.match(job.next_action, /codex_app_wait.*without wait_seconds.*\[Codex Live\].*final user-facing reply/);
    await inline.data("control", { job_id: job.job_id, action: "cancel" });
  }
  await inline.data("preferences", { action: "reset" });
  f.env.MOCK_EPHEMERAL = "1";
  const temporary = await f.connect(false, ui);
  const temp = await temporary.data("start", { cwd: f.dir, prompt: "[hold]" });
  assert.equal(temp.live_link, null);
  assert.equal(temp.inline_card_recommended, false);
  assert.equal((await temporary.data("monitor_card", { job_id: temp.job_id })).status, "expired");
  assert(!fs.existsSync(path.join(dir, "live", temp.job_id + ".json")));
  await temporary.data("control", { action: "cancel", job_id: temp.job_id });
});

test("steering leaves an unconfirmed target or timeout uncertain without resending", async t => {
  const f = fixture(t);
  for (const timeout of [false,true]) {
    if (timeout) f.env.MOCK_HANG_METHOD = "turn/steer";
    const { data } = await f.connect();
    const { job_id } = await data("start",{ cwd: f.dir, prompt:"[hold]"});
    const before = Date.now();
    const result = await data("control",{action:"steer",job_id,prompt:timeout ? "go" : "[wrong-ack]"});
    assert.equal(result.status,"uncertain");
    if (timeout) {
      assert.equal(result.reason,"timed_out");
      assert(Date.now() - before >= 9500);
    } else assert.equal(result.reason,undefined);
    assert.equal((await data("inspect",{action:"jobs",job_id})).status,"running");
    await data("control",{action:"cancel",job_id});
  }
  assert.equal(f.events("turn/steer").length,2);
});

test("only one terminal waiter owns cancellation and explicit observers detach", async t => {
  const f = fixture(t);
  const { data, notify } = await f.connect();
  const { job_id } = await data("start", { cwd: f.dir, prompt: "[hold]" });
  const watch = (id, options) => notify("tools/call", { name: "codex_app_wait", arguments: { job_id, ...options } }, id);
  const abort = requestId => notify("notifications/cancelled", { requestId });
  watch(110, {});
  watch(111, {});
  watch(112, { wait_seconds: 10 });
  abort(111);
  abort(112);
  const conflict = await data("wait", { job_id, cancel_on_abort: true }, { error: true });
  assert.match(conflict.message, /owning waiter/);
  assert.equal((await data("inspect", { action: "jobs", job_id })).status, "running");
  abort(110);
  assert.equal((await data("wait", { job_id }, { error: true })).status, "cancelled");
  assert.equal(f.events("turn/interrupt").length, 1);
});

test("startup has a bounded foreground window, no premature link and no steering before turn acknowledgement", async t => {
  const f = fixture(t, { MOCK_HANG_METHOD: "thread/start" });
  const { data } = await f.connect();
  const before = Date.now();
  const j = await data("start", { cwd: f.dir, prompt: "test" });
  assert.equal(j.status, "starting");
  assert(Date.now() - before >= 14500);
  assert.equal(j.deep_link, null);
  assert.equal(j.live_link, null);
  assert.equal(j.turn_id, null);
  assert.equal((await data("control", { action: "steer", job_id: j.job_id, prompt: "Wait" })).status, "not_ready");
  await data("control", { job_id: j.job_id, action: "cancel" });
  assert.equal(f.events("turn/steer").length, 0);
});

test("v1 settings migrate on update and model controls reach thread start, resume and turn/start", async t => {
  const f = fixture(t);
  fs.writeFileSync(f.preferences, JSON.stringify({ initialized: true, preset: "minimal", tier_prompt: "never",
    receipt_card: "off", confirm_before_write: true, updated_at: new Date().toISOString() }));
  const { data } = await f.connect();
  const initial = await data("preferences", { action: "get" });
  assert.equal(initial.schema_version, 2);
  assert.equal(initial.preset, "minimal");
  assert.equal(initial.advanced.on_writer_lock, "prompt");
  const advanced = { reasoning_summary: "concise", verbosity: "high", web_search: "indexed",
    timeout_seconds: 120, idle_timeout_seconds: 75, on_writer_lock: "never_fork" };
  await data("preferences", { action: "set", advanced });
  await data("preferences", { action: "set", preset: "default_fast" });
  assert.deepEqual(readJson(f.preferences).advanced, { ...initial.advanced, ...advanced });
  await data("preferences", { action: "set", advanced: { personality: "friendly" } }, { error: true });
  const task = await data("start", { cwd: f.dir, prompt: "Hello", wait_seconds: 4 });
  await data("continue", { thread_id: task.thread_id, prompt: "More", wait_seconds: 4, reasoning_summary: "detailed" });
  const expected = { "features.default_mode_request_user_input": true, "tools.experimental_request_user_input.enabled": true,
    model_reasoning_summary: "concise", model_verbosity: "high", web_search: "indexed" };
  assert.deepEqual(f.events("thread/start")[0].params.config, expected);
  assert.deepEqual(f.events("thread/resume")[0].params.config, { ...expected, model_reasoning_summary: "detailed" });
  assert.deepEqual(f.events("turn/start").map(e => e.params.summary), ["concise","detailed"]);
  for (const action of ["rate_limits","doctor"]) {
    const [a,b] = await Promise.all([data("inspect",{ action }),data("inspect",{ action })]);
    assert.deepEqual(a,b);
    if (action === "doctor") assert.equal(a.ok,true);
    else assert.equal(a.rateLimits.primary.usedPercent,14);
  }
  assert.equal(f.events("account/rateLimits/read").length, 1);
  assert.equal(f.events("--version").length, 1);
});

test("native review uses all inline targets and prioritizes the completed review item", async t => {
  const f = fixture(t,{ MOCK_DELAY_MS: "200" });
  const { data } = await f.connect();
  for (const [params,target] of [
    [{ target: "uncommitted" }, { type: "uncommittedChanges" }],
    [{ target: "base_branch", branch: "main", thread_id: "feature" }, { type: "baseBranch", branch: "main" }],
    [{ target: "commit", sha: "abc", title: "Fix" }, { type: "commit", sha: "abc", title: "Fix" }],
    [{ target: "custom", instructions: "Inspect" }, { type: "custom", instructions: "Inspect" }],
  ]) {
    const job = await data("review", { cwd: f.dir, ...params });
    assert.equal(job.status, "running");
    assert(job.deep_link);
    assert.deepEqual(f.events("review/start").at(-1).params, { threadId: job.thread_id, target, delivery: "inline" });
    assert.equal((await data("control", { job_id: job.job_id, action: "steer", prompt: "Oops" })).status, "not_steerable");
    const result = await data("wait", { job_id: job.job_id });
    assert.equal(result.reply, "Native review result");
  }
  assert.equal(f.events("turn/start").length, 0);
  assert.equal(f.events("thread/resume").length, 1);
});

test("thread_read puts the native review first and suppresses its duplicate agent message", async t => {
  const { call } = await fixture(t).connect();
  const history = await call("inspect",{action:"thread_read",thread_id:"review-history"});
  assert.match(history,/\(completed\)\nCodex: Native review result\nCodex: Additional context/);
  assert.equal(history.match(/Native review result/g).length,1);
  assert.match(history,/User: Previous question/);
  assert.doesNotMatch(history,/Private progress/);
});

test("live local writer produces a cached lock decision and force forks directly with an inclusive boundary", async t => {
  const f = fixture(t, { MOCK_LOCKED_THREADS: "busy", MOCK_LOCAL_WRITER: "1" });
  const { data } = await f.connect();
  const args = { thread_id: "busy", prompt: "[hold]", client_request_key: "locked-attempt" };
  const locked = await data("continue", args);
  assert.equal(locked.status, "locked");
  assert.equal(locked.turn_started, false);
  assert.equal(locked.last_turn_id, "past-turn");
  assert.deepEqual(locked.options, ["retry_same_thread","fork_and_continue"]);
  assert.equal(f.events("turn/start").length,0);
  const n = f.events("thread/resume").length;
  assert(n > 1);
  await data("continue", { ...args, fork_policy: "never", fork_on_lock: false }, { error: true });
  const job = await data("continue", { ...args, fork_policy: "force", last_turn_id: locked.last_turn_id, client_request_key: "decision" });
  assert.equal(f.events("thread/resume").length,n);
  assert.equal(f.events("thread/fork")[0].params.lastTurnId,"past-turn");
  for (const action of ["cancel","steer"]) {
    const result = await data("control", { action, job_id: job.job_id, thread_id: "busy",
      ...(action === "steer" ? { prompt: "wrong" } : {}) }, { error: true });
    assert.match(result.message,/does not match/);
  }
  assert.equal(f.events("turn/interrupt").length,0);
  await data("control", { action: "cancel", job_id: job.job_id });
  assert.equal((await data("continue", args)).job_id, locked.job_id);
  assert.equal(f.events("turn/start").length,1);
});

test("writer lock release during retry stays on original conversation with never policy", async t => {
  const f = fixture(t, { MOCK_LOCKED_THREADS: "busy", MOCK_UNLOCK_AFTER: "1" });
  const { data } = await f.connect();
  const job = await data("continue", { thread_id:"busy", prompt:"Retry", fork_policy:"never", wait_seconds:4 });
  assert.equal(job.status,"completed");
  assert.equal(job.thread_id,"busy");
  assert.equal(f.events("thread/resume").length,2);
  assert.equal(f.events("thread/fork").length,0);
});

for (const changed of [false,true]) test("deferred archive " + (changed ? "preserves an advanced source" : "retries on successful job only"), async t => {
  const f = fixture(t, { MOCK_LOCKED_THREADS: "owned" });
  const lock = f.env.MOCK_ARCHIVE_LOCK = path.join(f.dir, "lock");
  const tip = f.env.MOCK_TIP_FILE = path.join(f.dir, "tip");
  fs.writeFileSync(f.state, JSON.stringify({ ownedThreads: ["owned"] }));
  fs.writeFileSync(lock,"locked");
  const { data } = await f.connect();
  const fork = await data("continue",{ thread_id:"owned", fork_policy:"on_lock", prompt:"Continue", wait_seconds:10 });
  assert.equal(fork.archive_status, "pending");
  assert.equal(readJson(f.state).pendingArchive[0].expectedLastTurnId, "past-turn");
  fs.unlinkSync(lock);
  if (changed) fs.writeFileSync(tip,"new-turn");
  await data("inspect", { action: "jobs" });
  assert.equal(f.events("thread/archive").length,1);
  const next = await data("start", { cwd: f.dir, prompt:"Next", wait_seconds:5 });
  assert.equal(next.archive_status,changed ? "skipped" : "archived");
  assert.equal(f.events("thread/archive").length,changed ? 1 : 2);
  assert.deepEqual(readJson(f.state).pendingArchive,[]);
});

test("a locked archive rotates behind the next entry, with one attempt per completed job", async t => {
  const f = fixture(t);
  const lock = f.env.MOCK_ARCHIVE_LOCK = path.join(f.dir,"lock");
  fs.writeFileSync(lock,"locked");
  const pendingArchive = ["first","second"].map(threadId => ({
    threadId,forkedTo:"fork-" + threadId,expectedLastTurnId:"past-turn",expectedUpdatedAt:1800000000,
    createdAt:new Date().toISOString(),attempts:0,
  }));
  const ownedThreads = pendingArchive.flatMap(e => [e.threadId,e.forkedTo]);
  fs.writeFileSync(f.state,JSON.stringify({ownedThreads,pendingArchive}));
  const { data } = await f.connect();
  const run = () => data("start",{ cwd: f.dir, prompt:"Next",wait_seconds:10});
  assert.equal((await run()).archive_status,"pending");
  assert.deepEqual(readJson(f.state).pendingArchive.map(e => [e.threadId,e.attempts]),[["second",0],["first",1]]);
  fs.unlinkSync(lock);
  assert.equal((await run()).archive_status,"archived");
  assert.deepEqual(f.events("thread/archive").map(e => e.params.threadId),["first","second"]);
  assert.deepEqual(readJson(f.state).pendingArchive.map(e => e.threadId),["first"]);
});

test("revert requires a preview, handles stale history, verifies the retained turn, and leaves disk untouched", async t => {
  const f = fixture(t);
  const sentinel = path.join(f.dir,"work.txt");
  fs.writeFileSync(sentinel, "untouched");
  const tip = f.env.MOCK_TIP_FILE = path.join(f.dir,"tip");
  fs.writeFileSync(f.state,JSON.stringify({ ownedThreads:["x"], pendingArchive:[{ threadId:"x" }] }));
  const { data } = await f.connect();
  const preview = () => data("revert",{ action:"preview", thread_id:"x" });
  const confirm = target_turn_id => data("revert",{ action:"confirm", thread_id:"x", target_turn_id });
  assert.equal((await confirm("past-turn")).status,"stale_preview");
  const first = await preview();
  assert.match(first.warning,/files on disk remain untouched/);
  assert.equal(first.prompt, "Previous question");
  fs.writeFileSync(tip,"other-turn");
  assert.equal((await confirm(first.target_turn_id)).status,"stale_preview");
  assert.equal(f.events("thread/revert").length,0);
  const done = await confirm((await preview()).target_turn_id);
  assert.equal(done.status,"reverted");
  assert.equal(done.retained_turn_id,"previous-turn");
  assert.deepEqual(f.events("thread/revert")[0].params, { threadId:"x", beforeTurnId:"other-turn" });
  assert.equal(fs.readFileSync(sentinel,"utf8"),"untouched");
  assert.deepEqual(readJson(f.state).pendingArchive,[]);
  assert.equal(f.events("thread/fork").length,0);
});

test("revert rejects an active writer and a concurrent bridge job", async t => {
  const f = fixture(t,{ MOCK_THREAD_STATUS: "active" });
  const client = await f.connect();
  assert.equal((await client.data("revert",{action:"preview", thread_id:"a"})).status,"stale_preview");
  delete f.env.MOCK_THREAD_STATUS;
  const { data } = await f.connect();
  const job = await data("start",{ cwd: f.dir, prompt:"[hold]"});
  assert.equal((await data("revert",{action:"preview", thread_id:job.thread_id})).status,"busy");
  assert.equal(f.events("thread/revert").length,0);
});
