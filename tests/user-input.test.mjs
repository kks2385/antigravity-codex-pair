import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fixture, readJson } from "./fixture.mjs";

const question = (job, answers) => ({ action: "answer", job_id: job.job_id, request_id: job.pending_input.request_id,
  ...(answers ? { answers } : { skip: true }) });
const answer = (source = "user", ...values) => ({ question_id: "path", values: values.length ? values : ["unit"], source });
const live = (f, id) => readJson(path.join(f.env.PLUGIN_DATA, "live", id + ".json"));
const feed = f => readJson(path.join(f.env.PLUGIN_DATA, "jobs-snapshot.json")).jobs;
const responses = f => f.events("question/response").map(e => e.params);
const flags = ["features.default_mode_request_user_input", "tools.experimental_request_user_input.enabled"];

test("a nonblocking request wakes the owning waiter, stays active, and accepts a single scoped response", async t => {
  const f = fixture(t);
  const { data, call } = await f.connect();
  const meta = { conversationId: "v1/test/client/session" };
  await data("preferences", { action: "set", advanced: { max_concurrent_tasks: 1 } });
  const args = { cwd: f.dir, prompt: "[question][defer][pair]", client_request_key: "key" };
  const { job_id } = await data("start", args, { meta });
  const q = await data("wait", { job_id }, { meta });
  assert.equal(q.status, "running");
  assert.equal(q.phase, "waiting_input");
  assert(q.needs_input);
  assert.equal(q.question_policy, "ask_user");
  assert.equal(q.pending_input.is_blocking, false);
  assert.equal(q.pending_input.questions.length, 2);
  assert.match(q.pending_input.questions[0].question, /auth token/);
  assert(q.pending_input.expires_at - Date.now() > 290000);
  assert.equal((await data("start", { cwd: f.dir, prompt: "other" })).status, "busy");
  const second = await data("wait", { job_id, cancel_on_abort: true }, { meta });
  assert.deepEqual(second.pending_input, q.pending_input);
  assert.equal((await data("inspect", { action: "jobs", job_id })).pending_input, undefined);
  assert.equal(feed(f)[0].phase, "waiting_input");
  assert(!JSON.stringify(feed(f)).includes(q.pending_input.request_id));
  assert.equal((await data("control", { action: "steer", job_id, prompt: "stop" })).status, "input_pending");
  await data("preferences", { action: "set", advanced: { question_policy: "agent_auto" } });
  assert.match(await call("start", args, { error: true }), /different arguments/);
  const answers = [answer(), { question_id: "name", source: "user", values: ["custom API_KEY=hidden123 " + "x".repeat(300)] }];
  const args2 = question(q, answers);
  assert.match(await call("control", args2, { error: true }), /originating/);
  for (const invalid of [{ skip: true }, { skip: false }, { answers: [answer()] }, { answers: [answer(), answer()] },
    { answers: [answer(), { ...answers[1], question_id: "alien" }] }, { answers: [answer("agent"), answers[1]] },
    { answers: [answer("user", "")] }, { request_id: "" }]) {
    await call("control", { ...args2, ...invalid }, { error: true, meta });
  }
  assert.equal((await data("control", { ...args2, request_id: "wrong" }, { meta })).status, "stale_request");
  assert.equal(responses(f).length, 0);
  assert.equal((await data("control", args2, { meta })).status, "answered");
  assert.equal((await data("control", args2, { meta })).status, "stale_request");
  const result = await data("wait", { job_id }, { meta });
  assert.equal(result.reply, "Resumed after question");
  assert.deepEqual(responses(f), [{ id: 3, result: { answers: { path: { answers: ["unit"] }, name: { answers: answers[1].values } } } }]);
  assert.equal(f.events("turn/interrupt").length, 0);
  const events = live(f, job_id).events.filter(e => e.type === "question");
  assert.equal(events[0].source, "user");
  assert.equal(events[0].answer, "unit");
  assert.match(events[1].answer, /custom \[redacted\]/);
  assert.equal(events[1].answer.length, 240);
  assert(!JSON.stringify(events).includes("hidden123"));
});

test("early, queued and sequential groups have independent IDs, flags and attribution, including resume/fork", async t => {
  const f = fixture(t);
  const { data } = await f.connect();
  for (const [policy, source, mode, extra] of [
    ["agent_triage", "context", "continue", { thread_id: "t" }],
    ["agent_auto", "agent", "continue", { thread_id: "t", fork_policy: "force" }],
    ["ask_user", "user", "start", { ephemeral: true }],
  ]) {
    await data("preferences", { action: "set", advanced: { question_policy: policy } });
    assert.equal((await data("preferences", { action: "set", preset: "minimal" })).advanced.question_policy, policy);
    const first = await data(mode, { ...extra, prompt: "[early][question]" + (source === "agent" ? "[next]" : "[queue]"), wait_seconds: 5 });
    assert.equal(first.question_policy, policy);
    assert.equal(first.pending_input.sequence, 1);
    const { job_id } = first;
    const old = question(first, [answer(source)]);
    assert.equal((await data("control", old)).status, "answered");
    const second = await data("wait", { job_id });
    assert.equal(second.pending_input.sequence, 2);
    assert.equal(second.pending_input.is_blocking, true);
    assert.notEqual(second.pending_input.request_id, first.pending_input.request_id);
    assert.equal((await data("control", old)).status, "stale_request");
    assert.equal((await data("control", question(second))).status, "skipped");
    assert.equal((await data("wait", { job_id })).status, "completed");
    assert.deepEqual(responses(f).at(-1), { id: "second", result: { answers: {} } });
    if (!extra.ephemeral) {
      const cards = live(f, job_id).events.filter(e => e.type === "question");
      assert.equal(cards[0].source, source);
      assert.equal(cards[1].status, "skipped");
    } else assert(!fs.existsSync(path.join(f.env.PLUGIN_DATA, "live", job_id + ".json")));
  }
  for (const method of ["thread/start", "thread/resume", "thread/fork"]) {
    for (const flag of flags) assert.equal(f.events(method)[0].params.config[flag], true);
  }
});

test("off and native review disable both tools. Secret groups are skipped without exposing either question", async t => {
  const f = fixture(t, { MOCK_REVIEW_PROMPT: "[question]" });
  const { data } = await f.connect();
  const run = prompt => data("start", { cwd: f.dir, prompt, wait_seconds: 5 });
  const secret = await run("[early][question][secret]");
  assert.equal(secret.status, "completed");
  assert.match(secret.notices.join(), /secret/);
  assert.doesNotMatch(JSON.stringify([secret, live(f, secret.job_id), feed(f)]), /public sibling|password prompt/);
  const review = await data("review", { cwd: f.dir, target: "uncommitted", wait_seconds: 5 });
  await data("preferences", { action: "set", advanced: { question_policy: "off" } });
  const muted = await run("[question]");
  for (const job of [review, muted]) {
    assert.equal(job.question_policy, "off");
    assert.equal(job.status, "completed");
    assert(!live(f, job.job_id).events.some(e => e.type === "question"));
  }
  for (const { params } of f.events("thread/start").slice(1)) for (const flag of flags) assert.equal(params.config[flag], false);
  assert.deepEqual(responses(f), Array(3).fill({ id: 3, result: { answers: {} } }));
});

test("timeouts continue exactly once. Unclaimed success and failure survive until wait resets retention", async t => {
  const f = fixture(t, { CODEX_BRIDGE_QUESTION_TIMEOUT_MS: "500", CODEX_BRIDGE_KEEP_ALIVE_MS: "500" });
  const { data } = await f.connect();
  for (const failed of [false, true]) {
    const job = await data("start", { cwd: f.dir, prompt: "[question]" + (failed ? "[fail]" : ""), wait_seconds: 5 });
    const { job_id } = job;
    const inspect = () => data("inspect", { action: "jobs", job_id }, { error: failed });
    const row = () => feed(f).find(r => r.job_id === job_id);
    for (let i = 0; i < 120 && row()?.status === "running"; i++) await delay(50);
    await delay(600);
    assert(row().expires_at > Date.now() + 43_000_000);
    const old = await data("control", question(job, [answer()]));
    assert.equal(old.status, "auto_continued_on_timeout");
    assert.equal(old.job_status, failed ? "failed" : "completed");
    assert.match(old.message, /codex_app_wait/);
    const result = await inspect();
    assert.match(result.notices.join(), /auto_continued_timeout/);
    assert.equal(live(f, job_id).events.find(e => e.type === "question").status, "auto_continued_timeout");
    assert(row().expires_at > Date.now() + 43_000_000);
    const collected = await data("wait", { job_id }, { error: failed });
    assert.equal(collected.usage.total.totalTokens, 140);
    if (!failed) assert.equal(collected.reply, "Resumed after question");
    assert(row().expires_at <= Date.now() + 500);
  }
  assert.deepEqual(responses(f), Array(2).fill({ id: 3, result: { answers: {} } }));
});

test("withdrawal without turn ID, server completion, cancel and shutdown clear timers. Async messages stay readable", async t => {
  const f = fixture(t, { CODEX_BRIDGE_QUESTION_TIMEOUT_MS: "600" });
  const { data, close } = await f.connect();
  const run = async prompt => {
    const { job_id } = await data("start", { cwd: f.dir, prompt });
    return data("wait", { job_id });
  };
  for (const suffix of ["[withdraw]", "[early][withdraw]", "[end]"]) {
    const job = await run("[question]" + suffix);
    // A question can wake wait before the withdrawal or turn completion
    // arrives in the next pipe read. Observe it clearing before collecting.
    const pending = () => feed(f).find(row => row.job_id === job.job_id)?.phase === "waiting_input";
    for (let i = 0; job.needs_input && i < 30 && pending(); i++) await delay(10);
    const done = await data("wait", { job_id: job.job_id });
    assert.equal(done.status, "completed");
    assert(!done.needs_input);
    assert.equal(done.reply, suffix === "[end]" ? "Server ended the turn" : "Question withdrawn");
  }
  const async = await run("[async]");
  assert.match(async.reply, /Choose a folder\nsrc \/ lib/);
  assert(live(f, async.job_id).events.some(e => /Choose a folder/.test(e.text)));
  const q = await run("[question]");
  const cancelled = await data("control", { action: "cancel", job_id: q.job_id });
  assert.equal(cancelled.status, "cancelled");
  assert.equal((await data("control", question(q))).status, "stale_request");
  await delay(700);
  assert((await run("[question]")).needs_input);
  await close();
  assert.equal(f.events("turn/interrupt").length, 2);
  assert.deepEqual(responses(f), []);
});

test("after an automatic skip the turn accepts steering and an attached waiter keeps ordinary retention", async t => {
  const f = fixture(t, { CODEX_BRIDGE_QUESTION_TIMEOUT_MS: "450", CODEX_BRIDGE_KEEP_ALIVE_MS: "3000" });
  const { data } = await f.connect();
  const job = await data("start", { cwd: f.dir, prompt: "[question][hold]", wait_seconds: 4 });
  const { job_id } = job;
  for (let i = 0; i < 80 && !responses(f).length; i++) await delay(50);
  const resumed = await data("inspect", { action: "jobs", job_id });
  assert.equal(resumed.phase, "running");
  assert.equal(resumed.needs_input, false);
  assert.equal((await data("control", question(job))).job_status, "running");
  const done = data("wait", { job_id });
  assert.equal((await data("control", { action: "steer", job_id, prompt: "finish" })).status, "steered");
  assert.equal((await done).status, "completed");
  assert(feed(f)[0].expires_at <= Date.now() + 3000);
  assert.equal(responses(f).length, 1);
});

test("the job's total deadline still interrupts a pending question before its own deadline", async t => {
  const f = fixture(t);
  const { data } = await f.connect();
  const job = await data("start", { cwd: f.dir, prompt: "[question]", wait_seconds: 4, timeout_seconds: 10 });
  assert(job.needs_input);
  for (let i = 0; i < 150 && feed(f)[0].status === "running"; i++) await delay(100);
  const result = await data("wait", { job_id: job.job_id }, { error: true });
  assert.equal(result.timeout_kind, "total");
  assert.equal(f.events("turn/interrupt").length, 1);
  assert.equal(responses(f).length, 0);
});
