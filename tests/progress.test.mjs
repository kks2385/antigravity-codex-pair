import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fixture, readJson } from "./fixture.mjs";
import { createProgressTracker, progressSnapshot } from "../scripts/lib/progress.mjs";
import { createLiveTrace, readLiveSnapshot, readMonitorTrace } from "../scripts/lib/live-trace.mjs";

function track() {
  const { observe, state, quietSince } = createProgressTracker();
  const read = (now, phase, status = "running") =>
    progressSnapshot(state, { now, startedAt: 0, quietSince: quietSince(), phase, status });
  const item = (type, id, extra, at = 0, method = "item/completed") =>
    observe(method, { item: { type, id, ...extra } }, at);
  return { read, item, observe };
}

test("only native updates set steps, including revised plans and incomplete final steps", () => {
  const { read, observe, item } = track();
  item("plan", "p", { text: "a proposed plan" });
  const initial = { phase_code: "planning", plan_done: 0, plan_total: 0, plan_current: "",
    command_count: 0, failed_command_count: 0, edit_count: 0, elapsed_seconds: 10, waiting_command_seconds: 0 };
  assert.deepEqual(read(10999), initial);
  const step = (step, status) => ({ step, status });
  const update = (...plan) => observe("turn/plan/updated", { plan });
  update(step("a","completed"), step("b","completed"), step("c","completed"), step("d","inProgress"));
  assert.deepEqual(read(10000), { ...initial, plan_done: 3, plan_total: 4, plan_current: "d" });
  update(step("a","completed"), step("c","in_progress"), step("b","pending"));
  assert.deepEqual(read(10000, "finished", "completed"), { ...initial, phase_code: "finished",
    plan_done: 1, plan_total: 3, plan_current: "c" });
  update();
  assert.deepEqual(read(10000), initial);
});

test("only successful file changes count, commands and failures are deduplicated, later fixes are rework", () => {
  const { read, item } = track();
  item("reasoning", "a");
  for (const command of ["Test-Path src", "Get-Content tests/example.test.mjs", "git diff -- tests/live-ui.test.mjs"]) {
    item("commandExecution", command, { command, exitCode: 1 });
    assert.equal(read(0).phase_code, "exploring");
  }
  item("fileChange", "x", { status: "declined" });
  item("fileChange", "edit", {}, 1000, "item/started");
  assert.equal(read(1000).edit_count, 0);
  item("fileChange", "edit", {});
  assert.equal(read(2000).phase_code, "editing");
  item("ImageView", "view");
  assert.equal(read(2000).phase_code, "verifying");
  const command = "node --test";
  item("commandExecution", "test", { command }, 3000, "item/started");
  for (let i = 0; i < 2; i++) item("commandExecution", "test", { command, status: "failed", exitCode: 1 }, 4000);
  assert.equal(read(4000).phase_code, "verifying");
  item("fileChange", "fix", {}, 5000, "item/started");
  item("fileChange", "fix", {}, 6000);
  item("fileChange", "fix", {}, 6000);
  const progress = read(6000);
  assert.equal(progress.phase_code, "reworking");
  assert.deepEqual([progress.command_count, progress.failed_command_count, progress.edit_count], [4, 4, 2]);
});

test("45 seconds of silence are measured per command, with no wait time outside waiting_command", () => {
  const { read, observe, item } = track();
  const start = (id, at) => item("commandExecution", id, { command: "build" }, at, "item/started");
  const output = (itemId, at, delta = "more") => observe("item/commandExecution/outputDelta", { itemId, delta }, at);
  start("1", 1234);
  start("1", 5000);
  start("2", 9000);
  output("2", 46000);
  output("1", 46100, "");
  assert.equal(read(46233).phase_code, "verifying");
  assert.equal(read(46233).waiting_command_seconds, 0);
  assert.equal(read(46234).phase_code, "waiting_command");
  assert.equal(read(46234).waiting_command_seconds, 45);
  assert.equal(read(80000).waiting_command_seconds, 78);
  for (const phase of ["waiting_input", "finalizing"]) {
    assert.equal(read(80000, phase).phase_code, phase);
    assert.equal(read(80000, phase).waiting_command_seconds, 0);
  }
  assert.equal(read(80000, "stopping").waiting_command_seconds, 0);
  output("1", 81000);
  assert.equal(read(82000).waiting_command_seconds, 0);
  assert.equal(read(91000).waiting_command_seconds, 45);
  item("commandExecution", "2", {}, 92000);
  item("commandExecution", "1", {}, 93000);
  output("1", 94000);
  assert.equal(read(300000).command_count, 2);
  assert.equal(read(300000).waiting_command_seconds, 0);
});

test("monitor follows the latest two redacted paragraphs past fences, tables and incomplete links", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const opts = { pluginDataDir, jobId: "tail", monitorId: "card" };
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const trace = createLiveTrace({ ...opts, privateValues: ["private-value"], deferWrite: true });
  const snapshot = () => readMonitorTrace({ ...opts, viewId: "card", action: "snapshot" });
  const send = (delta, itemId = "msg") => {
    now += 500;
    trace.record("item/agentMessage/delta", { itemId, delta });
    return snapshot().report;
  };
  trace.start({});
  const first = send("## Notes\n\n" + "😀".repeat(340) + "第一段");
  assert.equal(first.streaming, true);
  assert.equal(Array.from(first.current).length, 240);
  assert(first.current.endsWith("第一段"));
  const fence = send("\n\n~~~~js\n" + "code".repeat(2400) + "\n~~~\nsecret line");
  assert.deepEqual(fence, first);
  const next = send("\n~~~~\n|Name|Value|\n|----|-----|\n|ignored|42|\n\n- **检查** [文件](https://host/secret");
  assert.equal(next.seq, first.seq);
  assert.equal(next.segment_id, first.segment_id + 1);
  assert.equal(Array.from(next.previous).length, 96);
  assert.equal(next.current, "检查 文件");
  const growth = send("\n/path) \x60done\x60 private-value C:\\Private\\file.txt");
  assert.equal(growth.segment_id, next.segment_id);
  assert.equal(growth.current, "检查 文件 done [redacted] [path]");
  const jumped = send("\n- 二\n- 三\n- 四");
  assert.deepEqual([jumped.previous, jumped.current], ["三", "四"]);
  assert.equal(jumped.segment_id, next.segment_id + 3);
  assert.strictEqual(snapshot().report, snapshot().report);
  assert(!("report" in readLiveSnapshot(opts).job));
  assert(!("report" in readMonitorTrace({ ...opts, mount: true })));
  now += 500;
  trace.record("item/completed", { item: { id: "msg", type: "agentMessage", text: "Final correction" } });
  assert.deepEqual(snapshot().report, { seq: first.seq, previous: "", current: "Final correction",
    segment_id: 1, streaming: false, truncated: false });
  const later = send("Final correction", "another");
  assert.notEqual(later.seq, first.seq);
  const cut = send("a".repeat(200001) + "must-not-pass", "another");
  assert(cut.truncated && !cut.streaming && !cut.current.includes("must-not-pass"));
  trace.finish("completed");
  assert.equal(snapshot().report, undefined);
});

test("Live and the card share redacted plan titles, compact prose and real clocks even on a silent heartbeat", t => {
  const { PLUGIN_DATA: pluginDataDir } = fixture(t).env;
  const opts = { pluginDataDir, jobId: "example" };
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const trace = createLiveTrace({ ...opts, monitorId: "view", privateValues: ["secret-name"], deferWrite: true });
  const monitor = () => readMonitorTrace({ ...opts, viewId: "view" });
  const live = () => readLiveSnapshot(opts);
  trace.start({});
  trace.record("turn/plan/updated", { plan: Array.from({ length: 24 }, (_, i) =>
    ({ step: "secret-name " + i, status: i === 23 ? "inProgress" : "completed" })) });
  const report = (id, text) => trace.record("item/completed", { item: { id, type: "agentMessage", text } });
  report("old", "earlier");
  const md = "## Results\n| X | Y |\n|---|---|\n| 1 | 2 |\n**Checked** [files](a.txt) and \x60tests\x60.\n~~~js\nignore()\n~~~";
  report("new", md);
  now += 1000;
  trace.record("item/started", { item: { type: "commandExecution", id: "id", command: "build" } });
  const first = live();
  assert.equal(first.job.events.find(e => e.seq === 2).text, md);
  assert.equal(first.job.summary, "Checked files and tests.");
  assert.equal(monitor().summary, first.job.summary);
  assert.equal(monitor().report.current, "Checked files and tests.");
  assert.equal(monitor().report.streaming, false);
  assert.equal(first.job.progress.plan_current, "[redacted] 23");
  assert.equal(first.job.progress.plan_done, 23);
  assert.equal(first.job.progress.plan_total, 24);
  now += 60000;
  const wait = live();
  assert.equal(first.etag, wait.etag);
  assert.equal(wait.job.progress.phase_code, "waiting_command");
  assert.equal(wait.job.progress.waiting_command_seconds, 60);
  assert.deepEqual(monitor().progress, trace.progress());
  assert.deepEqual(wait.job.progress, trace.progress());
  trace.finalizing();
  assert.equal(live().job.progress.phase_code, "finalizing");
  trace.finish("completed");
  now += 60000;
  assert.equal(monitor().summary, "");
  assert.equal(live().job.progress.elapsed_seconds, 61);
  assert.equal(live().job.progress.waiting_command_seconds, 0);
  assert.deepEqual(trace.progress(), live().job.progress);
  assert.deepEqual(trace.progress(), monitor().progress);
  const saved = readJson(path.join(pluginDataDir, "live/example.json"));
  assert(!("progress_input" in saved));
  assert(!JSON.stringify(saved).includes("secret-name"));
  assert(!fs.existsSync(path.join(pluginDataDir, "progress-stats.json")));
});

test("start, ephemeral and review do not inject instructions or start extra turns", async t => {
  const f = fixture(t);
  const { data } = await f.connect();
  const run = async (tool, args) => {
    const result = await data(tool, { cwd: f.dir, wait_seconds: 5, ...args });
    assert.equal(result.status, "completed");
    return f.events("thread/start").at(-1).params.developerInstructions;
  };
  assert.equal(await run("start", { prompt: "hello" }), undefined);
  assert.equal(await run("start", { prompt: "question", ephemeral: true, developer_instructions: "Custom" }), "Custom");
  assert.equal(await run("review", { target: "uncommitted" }), undefined);
  assert.equal(f.events("turn/start").length, 2);
  assert.equal(f.events("review/start").length, 1);
});
