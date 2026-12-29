import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { createSessionHold } from "../scripts/lib/session-hold.mjs";
import { fixture, readJson } from "./fixture.mjs";

const ui = { extensions: { "io.modelcontextprotocol/ui": true } };
const registry = f => path.join(f.env.PLUGIN_DATA, "held-sessions.json");
const preferences = (c, keep_session_after_turn, extra) =>
  c.data("preferences", { action: "set", advanced: { keep_session_after_turn, ...extra } });
const start = (c, f, extra) => c.data("start", { cwd: f.dir, prompt: "task", wait_seconds: 12, ...extra });
const inspect = async c => (await c.data("inspect", { action: "jobs" })).held_session;
const release = (c, { thread_id, hold_id }) => c.data("control", { action: "release_session", thread_id, hold_id });
const pending = threadId => ({ threadId, forkedTo: "fork-" + threadId, expectedLastTurnId: "past-turn",
  expectedUpdatedAt: 1800000000, createdAt: new Date().toISOString(), attempts: 0 });

test("only the latest eligible session survives, independently of the request key, job list and concurrency limit", async t => {
  const f = fixture(t);
  const c = await f.connect();
  assert.equal((await start(c, f)).session_held, undefined);
  assert.equal(f.events("thread/loaded/list").length, 0);
  assert.equal(f.events("process/exit").length, 1);
  await preferences(c, "5m", { max_concurrent_tasks: 1 });
  const args = { title: "Read report", prompt: "private prompt", client_request_key: "private key" };
  const first = await start(c, f, args);
  assert.equal(first.session_held, true);
  assert.equal(first.deep_link, "codex://threads/" + first.thread_id);
  const text = await c.call("wait", { job_id: first.job_id });
  assert.match(text, /session_held: true\nhold_id: .+\nhold_expires_at: .+/);
  assert.equal((await start(c, f, args)).hold_id, first.hold_id);
  assert.equal(f.events("thread/start").length, 2);
  assert.equal(f.events("thread/resume").length, 0);
  assert.equal(f.events("process/exit").length, 1);
  assert.doesNotMatch(fs.readFileSync(registry(f), "utf8"), /private|Mock response|job_id/);
  const second = await start(c, f);
  assert(second.session_held);
  assert.notEqual(first.hold_id, second.hold_id);
  assert.equal((await inspect(c)).hold_id, second.hold_id);
  assert.equal(f.events("process/exit").length, 2);
  assert.equal((await c.data("wait", { job_id: first.job_id })).session_held, undefined);
  assert.equal((await release(c, first)).released, false);
  const results = await Promise.all([release(c, second), release(c, { thread_id: second.thread_id })]);
  assert(results.every(r => r.released && r.hold_id === second.hold_id));
  assert.equal(f.events("process/exit").length, 3);
  assert.equal(await inspect(c), null);
  assert(!fs.existsSync(registry(f)));
  for (const args of [{ action: "release_session" }, { action: "release_session", thread_id: "a", job_id: "b" },
    { action: "cancel", thread_id: "a" }, { action: "answer" }, { action: "steer", prompt: "ok" },
    { action: "cancel", job_id: second.job_id, hold_id: second.hold_id }]) {
    await c.call("control", args, { error: true });
  }
});

test("expiry and late close callbacks only affect the matching hold, and a failed release blocks reuse", async t => {
  const f = fixture(t);
  const scheduled = [];
  const realTimer = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (callback, ms, ...args) => {
    if (ms > 290000) {
      assert(ms <= 300000);
      scheduled.push(callback);
      return realTimer(() => {}, ms);
    }
    return realTimer(callback, ms, ...args);
  });
  const manager = createSessionHold({ setting: () => "5m", file: registry(f),
    load: () => ({ draftThreads: {}, pendingArchive: [] }) });
  let closes = 0;
  const threadId = "same-thread";
  const watch = (stillAlive, output = new PassThrough()) => manager.watch({
    job: { threadId }, output, canKeep: () => true, close: async () => { closes++; return { stillAlive }; },
    request: async method => ({
      "thread/read": { thread: { id: threadId, status: { type: "idle" }, ephemeral: false } },
      "thread/loaded/list": { data: [threadId] }, "thread/goal/get": { goal: null },
    })[method] ?? { data: [] },
  });
  const first = watch(false);
  assert(await first.keep());
  scheduled[0]();
  assert.equal(closes, 1);
  await Promise.resolve();
  assert.equal(manager.snapshot(), null);
  const next = watch(true);
  const id = await next.keep();
  scheduled[0]();
  first.closed();
  assert.equal(manager.snapshot().hold_id, id);
  assert.equal(closes, 1);
  assert.equal(await manager.handOver(threadId), false);
  assert.equal((await manager.releaseCurrent()).released, false);
  assert.equal(await watch(false).keep(), undefined);
  assert.equal(closes, 2);
  next.closed();
  assert.equal(manager.snapshot(), null);
  const output = new PassThrough();
  assert(await watch(false, output).keep());
  output.resume();
  output.end();
  await delay(10);
  assert.equal(closes, 3);
  assert.equal(manager.snapshot(), null);
});

test("a failed project preflight leaves the current session held until a matching continuation", async t => {
  const f = fixture(t, { MOCK_THREAD_PROJECT_ID: "server-1" });
  const c = await f.connect();
  await preferences(c, "5m");
  const held = await start(c, f);
  assert(held.session_held);
  const args = { thread_id: held.thread_id, prompt: "follow up", wait_seconds: 10 };
  const rejected = await c.data("continue", { ...args, expected_project_id: "other" }, { error: true });
  assert.equal(rejected.status, "failed");
  assert.equal((await inspect(c)).hold_id, held.hold_id);
  assert.equal(f.events("thread/resume").length, 0);
  const next = await c.data("continue", { ...args, expected_project_id: "server-1" });
  assert(next.session_held);
  assert.notEqual(next.hold_id, held.hold_id);
  const original = f.events("thread/start")[0].pid;
  const resumed = f.events("thread/resume")[0].pid;
  const events = f.events();
  const index = (pid, method) => events.findIndex(e => e.pid === pid && e.method === method);
  const check = index(resumed, "thread/read"), exit = index(original, "process/exit");
  assert(check >= 0 && check < exit && exit < index(resumed, "thread/resume"));
});

test("cancelling during project preflight ignores a late match and keeps the original hold", async t => {
  const f = fixture(t, { MOCK_THREAD_PROJECT_ID: "server-1", MOCK_READ_ON_CLOSE: "1" });
  const c = await f.connect();
  await preferences(c, "5m");
  const held = await start(c, f);
  assert(held.session_held);
  const before = f.events("thread/read").length;
  const pending = c.rpc("tools/call", { name: "codex_app_continue", arguments: {
    thread_id: held.thread_id, prompt: "follow up", expected_project_id: "server-1", client_request_key: "checking",
  } });
  const deadline = Date.now() + 10000;
  while (f.events("thread/read").length === before && Date.now() < deadline) await delay(20);
  assert.equal(f.events("thread/read").length, before + 1);
  const job = await c.data("inspect", { action: "jobs", client_request_key: "checking" });
  assert.equal(job.status, "starting");
  const cancelled = await c.data("control", { action: "cancel", job_id: job.job_id });
  assert.equal(cancelled.status, "cancelled");
  assert.equal((await pending).structuredContent.status, "cancelled");
  assert.equal((await inspect(c)).hold_id, held.hold_id);
  assert.equal(f.events("thread/resume").length, 0);
  assert.equal(f.events("turn/start").length, 1);
});

test("continue and review initialize first, release once and then resume, including a Desktop-created thread", async t => {
  const f = fixture(t, { MOCK_REVIEW_PROMPT: "review" });
  const c = await f.connect();
  await preferences(c, "10m", { max_concurrent_tasks: 1, on_writer_lock: "auto_fork_and_archive" });
  const thread_id = "desktop";
  const repeat = { thread_id, prompt: "continue", wait_seconds: 10, client_request_key: "again" };
  const first = await c.data("continue", repeat);
  assert(first.session_held);
  assert(!fs.existsSync(f.state));
  await c.data("continue", { ...repeat, prompt: "" }, { error: true });
  const blocker = await c.data("start", { prompt: "[hold]", ephemeral: true });
  assert.equal((await c.data("continue", { ...repeat, client_request_key: "blocked" })).status, "busy");
  assert.equal((await inspect(c)).hold_id, first.hold_id);
  await c.data("control", { action: "cancel", job_id: blocker.job_id });
  const second = await c.data("continue", { ...repeat, client_request_key: "two" });
  assert(second.session_held);
  assert.notEqual(first.hold_id, second.hold_id);
  assert.equal((await release(c, first)).released, false);
  assert.equal((await c.data("continue", repeat)).session_held, undefined);
  const review = await c.data("review", { thread_id, target: "uncommitted", wait_seconds: 10 });
  assert.equal(review.status, "completed");
  assert.equal(review.session_held, undefined);
  assert.equal(await inspect(c), null);
  const pids = f.events("thread/resume").map(e => e.pid);
  assert.equal(new Set(pids).size, 3);
  const events = f.events();
  const index = (pid, method) => events.findIndex(e => e.pid === pid && e.method === method);
  for (let i = 1; i < pids.length; i++) {
    const exit = index(pids[i - 1], "process/exit");
    assert(index(pids[i], "initialize") < exit && exit < index(pids[i], "thread/resume"));
  }
  assert.equal(f.events("thread/fork").length, 0);
});

test("revert preview and wrong confirmations leave the session alone, a valid confirmation releases before resume", async t => {
  const f = fixture(t);
  const c = await f.connect();
  await preferences(c, "10m");
  const { thread_id, hold_id } = await start(c, f);
  const confirm = target_turn_id => c.data("revert", { action: "confirm", thread_id, target_turn_id });
  const preview = await c.data("revert", { action: "preview", thread_id });
  assert.equal(preview.status, "preview");
  assert.equal((await confirm("wrong")).status, "stale_preview");
  assert.equal((await inspect(c)).hold_id, hold_id);
  assert.equal((await confirm(preview.target_turn_id)).status, "reverted");
  assert.equal(await inspect(c), null);
  const pid = f.events("thread/start")[0].pid;
  const log = f.events();
  assert(log.findIndex(e => e.pid === pid && e.method === "process/exit") < log.findIndex(e => e.method === "thread/resume"));
});

test("off, reset and bridge shutdown each wait for the child to exit", async t => {
  const f = fixture(t);
  const c = await f.connect();
  for (const action of ["off", "reset", "shutdown"]) {
    await preferences(c, "15m");
    assert((await start(c, f)).session_held);
    if (action === "off") await preferences(c, "off");
    else if (action === "reset") await c.data("preferences", { action });
    else await c.close();
    assert(!fs.existsSync(registry(f)));
    assert.equal(f.events("process/exit").length, f.events("thread/start").length);
  }
});

test("failures and nonpersistent turns never qualify, including a completion racing cancellation", async t => {
  const f = fixture(t, { MOCK_COMPLETE_ON_INTERRUPT: "1" });
  const c = await f.connect();
  await preferences(c, "5m");
  const task = await c.data("start", { cwd: f.dir, prompt: "[hold]" });
  const cancel = await c.data("control", { action: "cancel", job_id: task.job_id });
  assert.equal(cancel.status, "completed");
  assert.equal(cancel.session_held, undefined);
  const failed = await c.data("start", { cwd: f.dir, prompt: "[fail]", wait_seconds: 10 }, { error: true });
  assert.equal(failed.status, "failed");
  assert.equal((await c.data("start", { ephemeral: true, prompt: "test", wait_seconds: 10 })).session_held, undefined);
  assert.equal(f.events("thread/loaded/list").length, 0);
  assert.equal(f.events("process/exit").length, 3);
});

for (const [key, value] of Object.entries({
  MOCK_EXTRA_PAGE: "1", MOCK_LOADED_STATUS: "active", MOCK_QUEUED: "1", MOCK_GOAL: "active", MOCK_TERMINAL: "1",
  MOCK_FAIL_METHOD: "thread/goal/get", MOCK_HANG_METHOD: "thread/loaded/list",
})) test("completed replies survive an unsafe or unavailable check: " + key, async t => {
  const f = fixture(t, { [key]: value });
  const c = await f.connect();
  await preferences(c, "5m");
  const done = await start(c, f);
  assert.equal(done.status, "completed");
  assert.equal(done.reply, "Mock response");
  assert.equal(done.session_held, undefined);
  assert.equal(f.events("thread/loaded/list").length, key === "MOCK_EXTRA_PAGE" ? 2 : 1);
  assert.equal(f.events("process/exit").length, 1);
  assert.equal(await inspect(c), null);
});

test("an attempted archive resume, a pending source or a damaged registry rules out retention", async t => {
  const f = fixture(t, { MOCK_THREAD_STATUS: "notLoaded", MOCK_LOADED_STATUS: "idle", MOCK_LOCKED_THREADS: "source" });
  const c = await f.connect();
  await preferences(c, "5m");
  fs.writeFileSync(f.state, JSON.stringify({ ownedThreads: ["source", "fork-source"], pendingArchive: [pending("source")] }));
  const attempted = await start(c, f);
  assert.equal(attempted.archive_status, "pending");
  assert(!attempted.session_held);
  assert.equal(f.events("thread/resume")[0].params.threadId, "source");
  fs.writeFileSync(f.state, JSON.stringify({ ownedThreads: ["old", "fork-old"], pendingArchive: [pending("old")] }));
  const archived = await start(c, f);
  assert.equal(archived.archive_status, "archived");
  assert(!archived.session_held);
  assert.equal(f.events("thread/archive")[0].params.threadId, "old");
  fs.writeFileSync(f.state, JSON.stringify({ pendingArchive: [pending("original")] }));
  assert(!(await c.data("continue", { thread_id: "original", prompt: "task", wait_seconds: 10 })).session_held);
  assert.equal(f.events("thread/loaded/list").length, 0);
  fs.writeFileSync(f.state, "{}");
  fs.writeFileSync(registry(f), "{broken");
  assert(!(await start(c, f)).session_held);
  assert.equal(fs.readFileSync(registry(f), "utf8"), "{broken");
  assert.equal(f.events("process/exit").length, 4);
});

test("other windows cannot auto-fork, archive or release a held thread, and only the matching Codex home sees it", async t => {
  const f = fixture(t, { MOCK_THREAD_ID: "source", MOCK_LOCKED_THREADS: "source", MOCK_GOAL: "paused" });
  const a = await f.connect(false, ui);
  await preferences(a, "5m", { on_writer_lock: "auto_fork_and_archive" });
  const held = await start(a, f);
  assert(held.session_held);
  const b = await f.connect(false, ui);
  const peer = (await b.data("console", {})).held_session;
  assert.equal(peer.local, false);
  assert.equal(peer.hold_id, held.hold_id);
  const other = path.join(f.dir, "other");
  f.env.CODEX_HOME = other;
  const different = await f.connect();
  assert.equal(await inspect(different), null);
  const locked = await b.data("continue", { thread_id: "source", prompt: "next", wait_seconds: 10 });
  assert.equal(locked.status, "locked");
  assert.equal(locked.held_by_other_window, true);
  assert.deepEqual(locked.options, ["retry_same_thread"]);
  assert.match(locked.message, /another Antigravity window/i);
  const reads = f.events("thread/read").length, resumes = f.events("thread/resume").length;
  const checked = await b.data("continue", { thread_id: "source", prompt: "next", expected_project_id: "server-1", wait_seconds: 10 });
  assert.equal(checked.status, "locked");
  assert.equal(checked.held_by_other_window, true);
  assert.deepEqual(checked.options, ["retry_same_thread"]);
  assert.equal(f.events("thread/read").length, reads);
  assert.equal(f.events("thread/resume").length, resumes);
  assert.equal(f.events("thread/fork").length, 0);
  assert.deepEqual(readJson(f.state).pendingArchive, []);
  assert.equal((await release(b, held)).released, false);
  const forced = await b.data("continue", { thread_id: "source", prompt: "next", fork_policy: "force", wait_seconds: 10 });
  assert.equal(forced.archive_status, "skipped");
  assert.deepEqual(readJson(f.state).pendingArchive, []);
  assert.equal((await inspect(b)).local, true);
  const state = readJson(f.state);
  state.pendingArchive = [pending("source")];
  fs.writeFileSync(f.state, JSON.stringify(state));
  await b.data("continue", { thread_id: "unrelated", prompt: "other", wait_seconds: 10 });
  assert.equal(f.events("thread/archive").length, 0);
  assert.equal((await inspect(a)).hold_id, held.hold_id);
  assert.equal(readJson(registry(f)).sessions.length, 2);
  assert((await release(a, held)).released);
  assert.equal(readJson(registry(f)).sessions.length, 1);
  const file = readJson(registry(f));
  file.sessions[0].expires_at = 0;
  file.sessions.push({ ...file.sessions[0], owner_pid: 0, expires_at: Date.now() + 60000 });
  fs.writeFileSync(registry(f), JSON.stringify(file));
  assert.equal(await inspect(a), null);
});

for (const event of ["turn", "queue", "active", "request", "closed", "exit", "active-turn", "early-turn"]) {
  test("a finished task keeps its original reply and stops on " + event, async t => {
    const early = event === "early-turn";
    const f = fixture(t, { MOCK_AFTER_TURN: early ? "turn" : event });
    if (!early) f.env.MOCK_EVENT_FILE = path.join(f.dir, "send-event");
    const c = await f.connect();
    await preferences(c, "5m");
    const done = await start(c, f);
    assert.equal(!!done.session_held, !early);
    if (!early) fs.writeFileSync(f.env.MOCK_EVENT_FILE, "");
    const deadline = Date.now() + 6000;
    while ((await inspect(c)) && Date.now() < deadline) await delay(30);
    assert.equal(await inspect(c), null);
    const receipt = await c.data("wait", { job_id: done.job_id });
    assert.equal(receipt.session_held, undefined);
    assert.equal(receipt.status, "completed");
    assert.equal(receipt.reply, "Mock response");
    if (early || event === "turn" || event === "active-turn") {
      assert.deepEqual(f.events("turn/interrupt").map(e => e.params), [{ threadId: done.thread_id, turnId: "unexpected-turn" }]);
      assert.match(receipt.notices.join(" "), /another turn/);
    }
    if (event === "request") assert.deepEqual(f.events("after/response")[0].params, { answers: {} });
    assert.equal(f.events("process/exit").length, 1);
  });
}
