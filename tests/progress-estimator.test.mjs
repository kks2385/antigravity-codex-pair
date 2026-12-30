import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fixture } from "./fixture.mjs";
import { commandQuietSeconds, createProgressTracker, estimateProgress, progressProfile,
  progressSample, readProgressStats, saveProgressSample } from "../scripts/lib/progress-estimator.mjs";
import { createLiveTrace, readLiveSnapshot } from "../scripts/lib/live-trace.mjs";

const profile = progressProfile({ cwd: "my project", effort: "high", service_tier: "priority", mode: "start" });
const sample = (seconds, fields = {}) => progressSample({ ...profile, ...fields }, {}, seconds, 42);
const estimate = (t, options) => estimateProgress({ profile, elapsed_seconds: t, ...options });

test("cold starts use distinct effort distributions and never count defaults as history", () => {
  const prior = effort => estimate(0, { profile: { effort } });
  const times = ["low", "high", "xhigh", "max", "persistent"].map(effort => prior(effort).estimated_total_seconds);
  assert(times.every((t, i) => !i || t > times[i - 1]));
  assert(times[0] <= 6 && times[3] >= 600);
  for (const effort of ["high", "future-model", "constructor", undefined]) {
    const p = prior(effort);
    assert.equal(p.phase_code, "starting");
    assert.equal(p.percent, 3);
    assert.equal(p.sample_count, 0);
    assert.equal(p.confidence, "low");
    assert(p.eta_range_seconds[0] < p.estimated_total_seconds && p.eta_range_seconds[1] > p.estimated_total_seconds);
  }
});

test("sparse project data shrinks towards the tier, then yields to repeated local runs", () => {
  const peer = { project_hash: "b".repeat(24) };
  const history = Array.from({ length: 40 }, () => sample(130, peer));
  const run = samples => estimate(60, { samples });
  const tier = run(history);
  assert.equal(tier.estimated_total_seconds, 130);
  assert.equal(tier.sample_count, 40);
  assert.equal(tier.confidence, "high");
  const one = run([...history, sample(600)]);
  assert.equal(one.estimated_total_seconds, 130);
  const many = [...history, ...Array.from({ length: 20 }, () => sample(600))];
  assert.equal(run(many).estimated_total_seconds, 600);
  const unrelated = many.map(s => ({ ...s, effort: "low" }));
  assert.deepEqual(run(unrelated), run([]));
  const otherMode = many.map((s, i) => i < 40 ? s : { ...s, mode: "review", service_tier: "default" });
  assert(run(otherMode).estimated_total_seconds <= run(many).estimated_total_seconds);
});

test("one slow task cannot collapse the launch prior, and expired samples cannot alter the residual", () => {
  const max = { ...profile, effort: "max" };
  const longer = progressSample(max, { report_count: 10, command_count: 11 }, 1200, 42);
  const cold = estimate(0, { profile: max });
  const one = estimate(0, { profile: max, samples: [longer] });
  assert(one.estimated_total_seconds >= cold.estimated_total_seconds);
  for (const t of [29, 60, 300]) {
    const run = samples => estimate(t, { profile: max, samples });
    const expired = { ...longer, total_seconds: t };
    const a = run([longer]), b = run([longer, ...Array(12).fill(expired)]);
    assert.equal(a.estimated_total_seconds, b.estimated_total_seconds);
    assert.deepEqual(a.eta_range_seconds, b.eta_range_seconds);
    assert.equal(a.percent, b.percent);
  }
});

test("conditional survival excludes expired samples, widens after the tail and keeps a positive ETA", () => {
  const samples = Array.from({ length: 90 }, (_, i) => sample(i < 65 ? 90 : 900));
  const early = estimate(20, { samples });
  const late = estimate(90, { samples });
  assert.equal(early.estimated_total_seconds, 90);
  assert.equal(late.estimated_total_seconds, 900);
  for (const time of [900, 5000, 40000]) {
    const p = estimate(time, { samples });
    assert(p.estimated_total_seconds > time);
    assert(p.eta_range_seconds[0] >= 1 && p.eta_range_seconds[1] > p.eta_range_seconds[0]);
    assert.equal(p.confidence, "low");
    assert(p.percent >= 3 && p.percent < 98);
  }
});

test("step completion anchors the current interval and plan revisions cannot move the bar backwards", () => {
  const tracker = createProgressTracker(0);
  const advance = (t, done, previous) => {
    tracker.observe("turn/plan/updated", { plan: Array.from({ length: 4 }, (_, i) =>
      ({ step: "not recorded", status: i < done ? "completed" : "pending" })) }, t * 1000);
    return estimate(t, { signals: tracker.state, previous });
  };
  let p = advance(5, 0);
  assert.equal(p.phase_code, "planning");
  assert(p.percent < 25);
  const longStep = advance(36000, 0, p);
  assert(longStep.percent > p.percent && longStep.percent < 25);
  p = advance(10, 2, p);
  assert(p.percent >= 50 && p.percent < 75);
  const earlier = p;
  p = advance(11, 1, p);
  assert(p.percent > earlier.percent);
  p = advance(13, 4, p);
  assert(p.percent >= 95 && p.percent <= 98);
  assert(tracker.state.has_plan);
  assert(!JSON.stringify(tracker.state).includes("not recorded"));
});

test("activity, successful edits, failed verification and another edit form a rework cycle", () => {
  const { observe, state } = createProgressTracker(1000);
  const item = (type, id, extra, t = 10000, method = "item/completed") => observe(method, { item: { type, id, ...extra } }, t);
  item("reasoning", "a");
  assert.equal(state.phase, "exploring");
  item("agentMessage", "b", { phase: "commentary" });
  item("agentMessage", "b", { phase: "commentary" });
  item("agentMessage", "c", { phase: "final_answer" });
  assert.equal(state.report_count, 1);
  item("fileChange", "declined", { status: "declined" });
  assert.equal(state.first_edit_seconds, null);
  item("fileChange", "edit");
  assert.equal(state.phase, "editing");
  assert.equal(state.first_edit_seconds, 9);
  item("commandExecution", "test", { command: "node --test" }, 11000, "item/started");
  item("commandExecution", "test", { command: "node --test", exitCode: 1 }, 12000);
  assert.equal(state.command_count, 1);
  const verify = estimate(12, { signals: state });
  assert.equal(verify.phase_code, "verifying");
  item("fileChange", "fix", {}, 13000, "item/started");
  item("fileChange", "fix", {}, 14000);
  assert.equal(state.reworks, 1);
  const rework = estimate(13, { signals: state, previous: verify });
  assert.equal(rework.phase_code, "reworking");
  assert(rework.estimated_total_seconds > verify.estimated_total_seconds && rework.percent > verify.percent);
  item("commandExecution", "fail", { status: "failed" }, 15000);
  item("fileChange", "fix2", {}, 16000);
  assert.equal(state.reworks, 2);
  assert.equal(state.first_edit_seconds, 9);
});

test("a quiet command pauses the ETA, output resets silence and pending input takes precedence", () => {
  const { observe, state } = createProgressTracker(0);
  const read = (t, previous, phase) => estimate(t, { signals: state, previous, phase });
  const item = { type: "commandExecution", id: "1", command: "build" };
  observe("item/started", { item }, 0);
  const pre = read(commandQuietSeconds - 1);
  assert.equal(pre.phase_code, "verifying");
  const waiting = read(commandQuietSeconds, pre);
  assert.equal(waiting.phase_code, "waiting_command");
  assert.equal(waiting.waiting_command_seconds, commandQuietSeconds);
  assert.equal(waiting.eta_range_seconds, null);
  assert.equal(waiting.estimated_total_seconds, null);
  assert.equal(read(100, waiting, "waiting_input").phase_code, "waiting_input");
  assert.equal(Math.floor(read(1000, waiting).percent), Math.floor(waiting.percent));
  observe("item/commandExecution/outputDelta", { itemId: "1", delta: "more" }, 110000);
  assert.equal(read(120, waiting).phase_code, "verifying");
  observe("item/completed", { item }, 121000);
  observe("item/commandExecution/outputDelta", { itemId: "1", delta: "late" }, 130000);
  assert.equal(read(500, waiting).waiting_command_seconds, 0);
  assert.equal(state.command_count, 1);
});

test("changing survival cohorts, revisions and finishing advance monotonically and only success reaches 100", () => {
  let previous;
  for (const t of [0, 1, 2, 5, 9, 25, 50, 59, 90, 120, 360, 500, 2000, 86400]) {
    const p = estimate(t, { previous, samples: [sample(25), sample(60), sample(360)] });
    assert(p.percent >= 3 && p.percent <= 98);
    if (previous) assert(p.percent > previous.percent);
    assert.equal(estimate(t, { previous: p, samples: [sample(25), sample(60), sample(360)] }).percent, p.percent);
    previous = p;
  }
  const a = estimate(86401, { phase: "finalizing", previous });
  const b = estimate(86405, { phase: "finalizing", previous: a });
  assert(a.percent >= 95 && a.percent < b.percent && b.percent <= 99);
  assert(estimate(86406, { status: "failed", previous: b }).percent < 100);
  const done = estimate(86406, { status: "completed", previous: b });
  assert.equal(done.percent, 100);
  assert.deepEqual(done.eta_range_seconds, [0, 0]);
});

test("statistics keep only the latest 200 safe summaries and tolerate a malformed cache", t => {
  const { PLUGIN_DATA: dir } = fixture(t).env;
  const file = path.join(dir, "progress-stats.json");
  assert.deepEqual(readProgressStats(dir), []);
  fs.mkdirSync(dir);
  fs.writeFileSync(file, "{bad json");
  assert.deepEqual(readProgressStats(dir), []);
  fs.writeFileSync(file, JSON.stringify({version: 1, samples: Array.from({ length: 201 }, (_, i) =>
    ({ ...sample(i+1), finished_at: i+1, prompt: "secret", events: ["secret"] }))}));
  saveProgressSample(dir, { ...sample(205), finished_at: 205, service_tier: "secret", mode: "secret",
    effort: "secret", project_hash: "C:\\secret", path: "secret", command_count: "secret", has_plan: "secret" });
  saveProgressSample(dir, { ...sample(204), finished_at: 204 });
  const data = readProgressStats(dir);
  assert.equal(data.length, 200);
  assert.equal(data[0].finished_at, 4);
  assert.deepEqual(data.slice(-2).map(s => s.finished_at), [204, 205]);
  assert.equal(data.at(-1).project_hash, null);
  assert.equal(data.at(-1).effort, "unknown");
  assert.equal(data.at(-1).command_count, 0);
  assert.equal(data.at(-1).has_plan, false);
  assert(!fs.readFileSync(file, "utf8").includes("secret"));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).samples, data);
});

test("Live heartbeats carry waiting time without modifying the trace. Only natural, persistent success trains the model", t => {
  const { PLUGIN_DATA: dir } = fixture(t).env;
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  for (const [jobId, status] of [["skip", "cancelled"], ["bad", "failed"], ["tmp", "completed"], ["ok", "completed"]]) {
    const trace = createLiveTrace({ pluginDataDir: dir, jobId, title: "private-title", prompt: "private-text",
      mode: "start", effort: "high", ephemeral: jobId === "tmp", deferWrite: true });
    trace.settings({ serviceTier: "fast", effort: "max" });
    trace.start({ workdir: path.join(dir, "private-project") });
    now += 1000;
    trace.record("item/started", { item: { type: "commandExecution", id: "private-id", command: "private-shell" } });
    if (jobId === "ok") {
      const read = () => readLiveSnapshot({ pluginDataDir: dir, jobId });
      const first = read();
      now += 60000;
      const wait = read();
      assert.equal(first.etag, wait.etag);
      assert.equal(wait.job.progress.phase_code, "waiting_command");
      assert.equal(wait.job.progress.waiting_command_seconds, 60);
      assert(!JSON.stringify(wait).includes("project_hash"));
      trace.record("item/completed", { item: { type: "commandExecution", id: "private-id", exitCode: 0 } });
      trace.record("item/completed", { item: { type: "fileChange", id: "e", changes: [] } });
      trace.record("item/completed", { item: { type: "agentMessage", id: "report", phase: "commentary", text: "report" } });
      trace.record("turn/plan/updated", { plan: [{ step: "private step" }] });
      now += 2000;
      trace.finalizing();
      assert.equal(read().job.progress.phase_code, "finalizing");
      assert(read().job.progress.percent >= 95);
    }
    now += 2000;
    trace.finish(status);
    trace.finish("completed");
  }
  const stats = readProgressStats(dir);
  assert.equal(stats.length, 1);
  const { project_hash, ...row } = stats[0];
  assert.match(project_hash, /^[a-f0-9]{24}$/);
  assert.deepEqual(row, { mode: "start", effort: "max", service_tier: "priority", total_seconds: 65,
    first_edit_seconds: 61, finished_at: now, report_count: 1, command_count: 1, has_plan: true });
  assert.doesNotMatch(fs.readFileSync(path.join(dir, "progress-stats.json"), "utf8"), /private|prompt|commandExecution|thread_id|job_id/);
  assert.equal(readLiveSnapshot({ pluginDataDir: dir, jobId: "ok" }).job.progress.percent, 100);
});

test("a bridge handshake with the offline server uses confirmed effort, tier and mode in structured results", async t => {
  const f = fixture(t);
  const { data } = await f.connect();
  const start = await data("start", { prompt: "[hold]", effort: "xhigh", service_tier: "fast", cwd: f.dir, wait_seconds: 0 });
  assert.equal(start.status, "running");
  assert(start.progress.percent >= 3 && start.progress.percent <= 98);
  await data("control", { action: "steer", job_id: start.job_id, prompt: "finish" });
  const final = await data("wait", { job_id: start.job_id });
  assert.equal(final.progress.percent, 100);
  const [record] = readProgressStats(f.env.PLUGIN_DATA);
  assert.equal(record.mode, "start");
  assert.equal(record.effort, "xhigh");
  assert.equal(record.service_tier, "priority");
  assert.equal(record.project_hash, progressProfile({cwd:f.dir}).project_hash);
});

test("reading a test file or checking path existence does not imply verification or a rework cycle", () => {
  const tracker = createProgressTracker(0);
  for (const command of ["Test-Path src", "Get-Content tests/example.test.mjs", "git diff -- tests/live-ui.test.mjs"]) {
    tracker.observe("item/completed", { item: { id: command, type: "commandExecution", command, exitCode: 1 } }, 100);
    assert.equal(tracker.state.phase, "exploring");
  }
  tracker.observe("item/completed", { item: { id: "edit", type: "fileChange" } }, 200);
  assert.equal(tracker.state.phase, "editing");
  assert.equal(tracker.state.reworks, 0);
  tracker.observe("item/completed", { item: { id: "image", type: "ImageView" } }, 300);
  assert.equal(tracker.state.phase, "verifying");
});
