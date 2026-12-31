export const commandQuietSeconds = 45;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const phases = new Set(["starting", "exploring", "planning", "editing", "verifying", "reworking"]);

// Match actual commands and flags. Reading tests/foo.test.mjs or running
// PowerShell Test-Path is exploration, not a verification milestone.
export function isVerificationCommand(command) {
  return typeof command === "string" &&
    /(?:^|[\s"';&|])(?:--(?:test|check)|(?:npm|pnpm|yarn|bun|cargo|go|dotnet|make|gradle|mvn)\s+(?:run\s+)?(?:test|check|lint|build|verify|typecheck)|(?:npx\s+)?(?:tsc|pytest|vitest|jest|ctest)|build)(?=$|[\s"';&|=])/i.test(command);
}

export function planProgress(plan) {
  const current = plan.find(item => item?.status === "inProgress" || item?.status === "in_progress");
  return {
    plan_total: plan.length,
    plan_done: plan.filter(item => item?.status === "completed").length,
    plan_current: typeof current?.step === "string" ? current.step.trim() : "",
  };
}

// Used by the owner and by read-only views, including older traces. Always
// project the same fields. Only a native plan update can complete a step.
export function progressSnapshot(source, { status, phase, startedAt, now, quietSince }) {
  const active = status === "starting" || status === "running";
  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));
  const silence = Number.isFinite(quietSince) ? Math.floor((now - Math.max(startedAt, quietSince)) / 1000) : 0;
  const phase_code = !active ? "finished" : phase === "finalizing" || phase === "stopping" ? "finalizing" :
    phase === "waiting_input" ? "waiting_input" : silence >= commandQuietSeconds ? "waiting_command" :
    phases.has(source.phase_code) ? source.phase_code : "starting";
  const total = count(source.plan_total);
  const commands = count(source.command_count);
  return {
    phase_code, plan_done: Math.min(total, count(source.plan_done)), plan_total: total,
    plan_current: total && typeof source.plan_current === "string" ? source.plan_current : "",
    elapsed_seconds: count(elapsed), waiting_command_seconds: phase_code === "waiting_command" ? silence : 0,
    command_count: commands, failed_command_count: Math.min(commands, count(source.failed_command_count)),
    edit_count: count(source.edit_count),
  };
}

// Item identities stay in memory, independent of the bounded Live event list.
// Each command has its own clock. Output from a sibling cannot reset it.
export function createProgressTracker() {
  const commands = new Map(), completed = new Set();
  const state = { phase_code: "starting", ...planProgress([]), command_count: 0, failed_command_count: 0, edit_count: 0 };
  let needsRevision = false;
  function observe(method, params, at = Date.now()) {
    if (method === "turn/plan/updated" && Array.isArray(params.plan)) {
      Object.assign(state, planProgress(params.plan));
      if (state.plan_total && !state.edit_count) state.phase_code = "planning";
      return;
    }
    const delta = method === "item/commandExecution/outputDelta" && typeof params.delta === "string" && !!params.delta;
    const done = method === "item/completed";
    if (!delta && !done && method !== "item/started") return;
    const item = delta ? { type: "commandExecution", id: params.itemId } : params.item;
    if (!item?.type || completed.has(item.id)) return;
    const key = item.id ?? item.type;
    if (done && item.id != null && (item.type === "commandExecution" || item.type === "fileChange")) completed.add(key);
    switch (item.type) {
      case "commandExecution": {
        if (!commands.has(key)) state.command_count++;
        else if (!done && !delta) return;
        if (done) {
          commands.delete(key);
          if (item.status === "failed" || (Number.isInteger(item.exitCode) && item.exitCode !== 0)) {
            state.failed_command_count++;
            if (state.edit_count) needsRevision = true;
          }
        } else commands.set(key, at);
        if (isVerificationCommand(item.command)) state.phase_code = "verifying";
        else if (state.phase_code === "starting") state.phase_code = "exploring";
        break;
      }
      case "fileChange":
        if (["declined", "rejected", "cancelled", "interrupted", "failed"].includes(item.status)) break;
        state.phase_code = needsRevision ? "reworking" : "editing";
        if (done) {
          state.edit_count++;
          needsRevision = false;
        }
        break;
      case "plan":
        state.phase_code = "planning";
        break;
      case "imageView": case "ImageView":
        state.phase_code = state.edit_count ? "verifying" : "exploring";
        break;
      case "agentMessage": case "reasoning":
        if (state.phase_code === "starting") state.phase_code = "exploring";
        break;
    }
  }
  function quietSince() {
    let earliest;
    for (const time of commands.values()) if (earliest == null || time < earliest) earliest = time;
    return earliest;
  }
  return { observe, state, quietSince };
}
