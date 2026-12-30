import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { pluginData, readJson, updateJsonFile } from "./common.mjs";

// Rounded duration landmarks (seconds) from local rollouts. Rare tiers borrow
// their neighbours' spread. These are fallback distributions, not observations.
//                             P10   P25   P50   P75   P90
const priors = {
  minimal:                   [  1,    2,    3,    6,   15],
  low:                       [  2,    3,    4,    8,   60],
  medium:                    [  8,   30,   90,  240,  600],
  high:                      [ 12,   60,  110,  360,  900],
  xhigh:                     [ 20,  130,  260,  700, 1000],
  max:                       [ 12,   30,  900, 1500, 3000],
  ultra:                     [ 90,  140,  390, 1200, 2100],
  persistent:                [700,  940, 1900, 2850, 3850],
  unknown:                   [ 15,  110,  720, 1500, 3000],
};
const limit = 200;
export const commandQuietSeconds = 45;
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
const positive = n => Number.isFinite(n) && n > 0 ? n : 0;

export function progressProfile({ effort, service_tier, mode, cwd, project_hash } = {}) {
  if (typeof cwd === "string" && cwd) {
    let key = path.resolve(cwd);
    if (process.platform === "win32") key = key.toLowerCase();
    project_hash = createHash("sha256").update(key).digest("hex").slice(0, 24);
  }
  return {
    effort: typeof effort === "string" && Object.hasOwn(priors, effort) ? effort : "unknown",
    service_tier: service_tier === "fast" ? "priority" :
      ["default", "priority", "ultrafast"].includes(service_tier) ? service_tier : "unknown",
    mode: ["start", "continue", "review"].includes(mode) ? mode : "unknown",
    project_hash: typeof project_hash === "string" && /^[0-9a-f]{24}$/.test(project_hash) ? project_hash : null,
  };
}

// Rebuild every row on both read and write. Never copy an untrusted object,
// including extra fields from an old or partially migrated statistics file.
export function progressSample(profile, signals, total_seconds, finished_at) {
  if (!positive(total_seconds) || !positive(finished_at)) return;
  const { first_edit_seconds, report_count, command_count, has_plan } = signals;
  return {
    ...progressProfile(profile), total_seconds,
    first_edit_seconds: Number.isFinite(first_edit_seconds) && first_edit_seconds >= 0 &&
      first_edit_seconds <= total_seconds ? first_edit_seconds : null,
    report_count: count(report_count), command_count: count(command_count), has_plan: has_plan === true,
    finished_at,
  };
}

export function readProgressStats(dir = pluginData) {
  const file = path.join(dir, "progress-stats.json");
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256 * 1024) return [];
    const data = readJson(file);
    if (data?.version !== 1 || !Array.isArray(data.samples)) return [];
    return data.samples.filter(Boolean).map(r => progressSample(r, r, r.total_seconds, r.finished_at))
      .filter(Boolean).sort((a, b) => a.finished_at - b.finished_at).slice(-limit);
  } catch { return []; }
}

export function saveProgressSample(dir = pluginData, sample) {
  const safe = sample && progressSample(sample, sample, sample.total_seconds, sample.finished_at);
  if (!safe) return;
  try {
    updateJsonFile(path.join(dir, "progress-stats.json"), () => {
      const samples = [...readProgressStats(dir), safe].sort((a, b) => a.finished_at - b.finished_at);
      return { version: 1, samples: samples.slice(-limit) };
    });
  } catch { /* A busy cache must never affect the job or its final reply. */ }
}

// Match actual commands and flags. Reading tests/foo.test.mjs or running
// PowerShell Test-Path is exploration, not a verification milestone.
export function isVerificationCommand(command) {
  return typeof command === "string" &&
    /(?:^|[\s"';&|])(?:--(?:test|check)|(?:npm|pnpm|yarn|bun|cargo|go|dotnet|make|gradle|mvn)\s+(?:run\s+)?(?:test|check|lint|build|verify|typecheck)|(?:npx\s+)?(?:tsc|pytest|vitest|jest|ctest)|build)(?=$|[\s"';&|=])/i.test(command);
}

// Keep counts independently of the Live event ring. Item IDs and command text
// never enter the serializable state. Multiple concurrent commands are allowed.
export function createProgressTracker(startedAt) {
  const commands = new Map(), completed = new Set();
  const state = { phase: "starting", first_edit_seconds: null, report_count: 0, command_count: 0,
    has_plan: false, plan_done: 0, plan_total: 0, reworks: 0, quiet_since: null };
  let failed = false;
  function observe(method, params, at = Date.now()) {
    const t = Math.max(0, (at - startedAt) / 1000);
    if (method === "turn/plan/updated" && Array.isArray(params.plan)) {
      state.plan_total = params.plan.length;
      state.plan_done = params.plan.filter(step => step?.status === "completed").length;
      state.has_plan ||= state.plan_total > 0;
      if (state.plan_total && state.first_edit_seconds == null) state.phase = "planning";
      return;
    }
    const delta = method === "item/commandExecution/outputDelta" && !!params.delta;
    const done = method === "item/completed";
    if (!delta && !done && method !== "item/started") return;
    const item = delta ? { type: "commandExecution", id: params.itemId } : params.item;
    if (!item?.type) return;
    const key = item.id ?? item.type;
    if (completed.has(key)) return;
    if (done && item.id != null) completed.add(key);
    switch (item.type) {
      case "commandExecution": {
        if (!commands.has(key)) state.command_count++;
        if (done) commands.delete(key);
        else commands.set(key, t);
        state.quiet_since = commands.size ? Math.max(...commands.values()) : null;
        if (done && state.first_edit_seconds != null &&
            (item.status === "failed" || (Number.isInteger(item.exitCode) && item.exitCode !== 0))) failed = true;
        if (delta) break;
        if (isVerificationCommand(item.command)) state.phase = "verifying";
        else if (state.first_edit_seconds == null && state.phase !== "planning") state.phase = "exploring";
        break;
      }
      case "fileChange":
        if (["declined", "rejected", "cancelled", "interrupted", "failed"].includes(item.status)) break;
        if (failed) { state.reworks++; failed = false; }
        state.phase = state.reworks ? "reworking" : "editing";
        if (done) state.first_edit_seconds ??= t;
        break;
      case "plan":
        state.phase = "planning";
        state.has_plan = true;
        break;
      case "agentMessage":
        if (done && item.phase !== "final_answer") state.report_count++;
        if (state.phase === "starting") state.phase = "exploring";
        break;
      case "imageView": case "ImageView":
        state.phase = state.first_edit_seconds == null ? "exploring" : "verifying";
        break;
      case "reasoning":
        if (state.phase === "starting") state.phase = "exploring";
        break;
    }
  }
  return { observe, state };
}

// Approximate the survival curve between the measured landmarks instead of
// imposing a single symmetrical distribution on a long, often bimodal tail.
function support([a, b, c, d, e]) {
  const knots = [[0, a / 2], [.1, a], [.25, b], [.5, c], [.75, d], [.9, e], [1, e * 1.8]];
  return Array.from({ length: 60 }, (_, i) => {
    const q = (i + .5) / 60, j = knots.findIndex(([p]) => p > q);
    const [p, x] = knots[j - 1], [next, y] = knots[j];
    return x * (y / x) ** ((q - p) / (next - p));
  });
}
const curves = Object.fromEntries(Object.entries(priors).map(([name, points]) => [name, support(points)]));

function residuals(profile, signals, samples, t) {
  const { effort, service_tier, mode, project_hash } = profile;
  const curve = curves[effort];
  const tier = samples.filter(r => effort === "unknown" || r.effort === effort);
  const survivors = tier.filter(r => r.total_seconds > t);
  const local = survivors.filter(r => project_hash && r.project_hash === project_hash);
  const points = [];
  // Empirical Bayes pseudo-counts: shrink the project's conditional CDF
  // towards the tier's, and the tier's towards the cold-start curve.
  // Reports are sparse early on. Three pseudo-reports keep long tasks in
  // consideration until there is enough evidence of a comparable workload.
  const weight = r => (r.mode === mode ? 1 : .65) * (r.service_tier === service_tier ? 1 : .5) *
    Math.min(1, (count(signals.report_count) + 3) / (count(r.report_count) + 3)) *
    (r.command_count < signals.command_count ? .15 : 1) * (r.report_count < signals.report_count ? .2 : 1) *
    (signals.first_edit_seconds != null && r.first_edit_seconds == null ? .5 : 1);
  const mass = rows => rows.reduce((sum, r) => sum + weight(r), 0);
  const projectMass = mass(local), globalMass = mass(survivors);
  const projectShare = projectMass / (projectMass + 4);
  const tierShare = (1 - projectShare) * globalMass / (globalMass + 6);
  for (const r of survivors) points.push([r.total_seconds - t, weight(r) * tierShare / globalMass]);
  for (const r of local) points.push([r.total_seconds - t, weight(r) * projectShare / projectMass]);
  const prior = curve.filter(x => x > t).map(x => x - t);
  // Beyond the observed tail there is no defensible deadline. Keep a wide,
  // positive residual instead of silently assuming completion.
  const tail = Math.max(5, .12 * t);
  if (prior.length < 4) prior.push(tail * .25, tail, tail * 2, tail * 4);
  for (const seconds of prior) points.push([seconds, (1 - tierShare - projectShare) / prior.length]);
  points.sort((a, b) => a[0] - b[0]);
  const quantile = (q, distribution = points) => {
    for (const [v, w] of distribution) if ((q -= w) <= 0) return v;
    return points.at(-1)[0];
  };
  // Sampling each task equally gives an in-flight checkpoint inverse-duration
  // density. At launch all tasks are observed equally. Ease in the correction
  // with elapsed time so adding a single sample cannot reweight the entire
  // prior. Keep the uncorrected tail for the interval and progress pacing.
  const power = t / (t + 5);
  const adjusted = points.map(([v, w]) => [v, w / (t + v + 10) ** power]);
  const area = adjusted.reduce((sum, [, w]) => sum + w, 0);
  return { low: quantile(area * .12, adjusted), mid: quantile(area * .5, adjusted),
    pace: quantile(.5), high: quantile(.88), power,
    sample_count: tier.length, usable: survivors.length, tail: t >= curve.at(-1) };
}

const phases = new Set(["starting", "exploring", "planning", "editing", "verifying", "reworking"]);
export function estimateProgress({ profile = {}, signals = {}, samples = [], elapsed_seconds = 0,
  status = "running", phase, previous } = {}) {
  const t = positive(elapsed_seconds);
  const active = status === "starting" || status === "running";
  const completed = status === "completed";
  const silence = Number.isFinite(signals.quiet_since) ? Math.max(0, t - signals.quiet_since) : 0;
  const finalizing = active && phase === "finalizing";
  const phase_code = !active ? "finished" : finalizing ? "finalizing" :
    phase === "waiting_input" ? "waiting_input" : silence >= commandQuietSeconds ? "waiting_command" :
    phases.has(signals.phase) ? signals.phase : "starting";
  const waiting = phase_code === "waiting_command" || phase_code === "waiting_input";
  const since = phase_code === "waiting_command" ? Math.floor(silence) : 0;
  const time = phase_code === "waiting_command" ? t - silence + commandQuietSeconds : t;
  const model = residuals(progressProfile(profile), signals, samples, time);
  const { sample_count } = model;
  const rework = phase_code === "reworking";
  const verify = phase_code === "verifying" && signals.first_edit_seconds != null;
  const factor = rework ? 1 + Math.min(.8, .25 + count(signals.reworks) * .12) : verify ? .65 : 1;
  // The calibration cohort overpredicted late residuals in wide distributions.
  // A single long outlier can widen the interval without moving its centre.
  // Only adjust a spread on both sides of the median, never a point mass.
  const spread = Math.min(model.mid - model.low, model.high - model.mid);
  const calibration = model.usable && model.high > 4 * model.low && spread > .1 * model.mid ? 1 - .1 * model.power : 1;
  let remaining = Math.max(1, model.mid * factor * calibration);
  let fraction = time / (time + .5 * (remaining + model.pace * factor));
  const total = count(signals.plan_total);
  const done = Math.min(total, count(signals.plan_done));
  if (total) {
    // Time can advance within the current step, never finish it by itself.
    fraction = Math.min(1, (done + Math.min(.85, fraction)) / total);
    if (done) {
      const fromPlan = Math.max(5, time * (1 - fraction) / fraction);
      remaining = .3 * remaining + .7 * fromPlan * factor;
    }
  } else {
    const anchor = verify ? .68 : rework || phase_code === "editing" ? .32 :
      phase_code === "planning" ? .1 : phase_code === "exploring" ? .05 : 0;
    fraction = Math.max(fraction, anchor);
  }
  const last = Math.min(99, positive(previous?.percent));
  const dt = Math.max(0, t - (previous?.elapsed_seconds ?? t));
  // Preserve the high-water mark across plan revisions and new long-tail
  // evidence. Sub-percent drift avoids a jump on each poll. Waiting is paused.
  const stepLimit = done < total ? 3 + 94 * (done + .9) / total : 98;
  const ceiling = finalizing ? 99 : last < stepLimit ? stepLimit : Math.min(98, Math.floor(last) + 1);
  const floor = last + Math.max(0, ceiling - last) * -Math.expm1(-dt / (finalizing ? 8 : 14400));
  const target = finalizing ? 95 : 3 + 94 * fraction;
  // While waiting stay within the same displayed integer, even over hours.
  const paused = last + (Math.floor(last) + 1 - last) * -Math.expm1(-dt / 86400);
  const percent = completed ? 100 : !active ? Math.max(3, last) : waiting && last ? Math.min(98, paused) :
    Math.max(last, Math.min(ceiling, Math.max(floor, target)));
  const confidence = waiting || model.tail || model.usable < 4 ? "low" :
    model.usable >= 15 && model.high < 4 * model.low ? "high" : "medium";
  const low = Math.max(1, Math.floor(Math.min(model.low * factor, remaining * .7)));
  const high = Math.max(low + 1, Math.ceil(Math.max(model.high * factor, remaining * 1.4)));
  return { percent, phase_code, confidence, sample_count, elapsed_seconds: t, waiting_command_seconds: since,
    estimated_total_seconds: completed ? t : !active || waiting || finalizing ? null : Math.ceil(t + remaining),
    eta_range_seconds: completed ? [0, 0] : !active || waiting || finalizing ? null : [low, high] };
}
