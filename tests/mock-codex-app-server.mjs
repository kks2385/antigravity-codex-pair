#!/usr/bin/env node
import fs from "node:fs";
import readline from "node:readline";

const env = process.env;
const args = process.argv.slice(2);

function record(method, params) {
  if (env.MOCK_LOG) {
    fs.appendFileSync(env.MOCK_LOG, JSON.stringify({ pid: process.pid, method, params }) + "\n");
  }
}

const config = {
  model: "mock-model",
  model_provider: "mock",
  service_tier: "priority",
  model_reasoning_effort: "medium",
  sandbox_mode: "read-only",
  approval_policy: "never",
  api_key: "mock-private-value",
};
const rateLimits = {
  limitId: "codex", planType: "mock",
  primary: { windowDurationMins: 300, usedPercent: 14, resetsAt: 1800000000 },
  secondary: { windowDurationMins: 10080, usedPercent: 30, resetsAt: 1800050000 },
  credits: { hasCredits: true, balance: "9.50" },
};
const tokens = { inputTokens: 100, cachedInputTokens: 60, outputTokens: 40, reasoningOutputTokens: 10, totalTokens: 140 };
const threads = [
  { id: "thread-a", name: "Project review", preview: "First thread" },
  { id: "thread-b", name: "Project update", preview: "Second thread" },
].map(thread => ({ ...thread, status: { type: "idle" }, cwd: process.cwd(), updatedAt: 1800000000 }));

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function serve() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let initialized = false;
  let active;
  let timer;
  let approvalId;
  const notify = (method, params) => send({ method, params });
  const activity = (method, fields) => notify(method, { threadId: active.threadId, turnId: active.id, ...fields });

  function complete(status, text) {
    clearTimeout(timer);
    const items = [];
    if (text) {
      const item = { id: "answer", type: "agentMessage", phase: "final_answer", text };
      activity("item/completed", { item });
      items.push(item);
    }
    const error = status === "failed" ? { message: "Mock turn failed" } : null;
    activity("turn/completed", { turn: { id: active.id, status, items, error } });
    active = null;
  }

  function startTurn(params, reply) {
    active = { id: "turn-" + process.pid, threadId: params.threadId };
    const prompt = params.input[0].text;
    const turn = { id: active.id, status: "inProgress", items: [] };
    // Exercise notifications arriving before the response to turn/start.
    activity("turn/started", { turn });
    reply({ turn });
    activity("item/started", { item: { id: "answer", type: "agentMessage" } });
    activity("item/agentMessage/delta", { itemId: "answer", delta: "Working" });
    activity("thread/tokenUsage/updated", { tokenUsage: { last: tokens, total: tokens, modelContextWindow: 64000 } });
    notify("account/rateLimits/updated", { rateLimits });
    if (prompt.includes("[approval]")) {
      approvalId = 100;
      send({ id: approvalId, method: "item/commandExecution/requestApproval", params: { threadId: active.threadId, turnId: active.id, itemId: "cmd" } });
    } else if (prompt.includes("[slow]")) {
      timer = setTimeout(() => complete("completed", "Slow response"), Number(env.MOCK_DELAY_MS ?? 1200));
    } else if (prompt.includes("[fail]")) {
      complete("failed");
    } else if (!prompt.includes("[hold]")) {
      complete("completed", "Mock response");
    }
  }

  function dispatch({ id, method, params = {}, result }) {
    if (!method && approvalId != null && id === approvalId) {
      record("approval/response", result);
      approvalId = null;
      complete(result?.decision === "decline" ? "completed" : "failed", "Approval declined");
      return;
    }
    record(method, params);
    const reply = result => send({ id, result });
    const fail = (message, data) => send({ id, error: { code: -32000, message, data } });
    if (env.MOCK_HANG_METHOD === method) return;
    if (env.MOCK_FAIL_METHOD === method) {
      console.error("Error: mock-private-value");
      return fail("Mock failure: mock-private-value");
    }
    if (method === "initialize") return reply({ userAgent: "mock/1" });
    if (method === "initialized") {
      initialized = true;
      return;
    }
    if (!initialized) return fail("Missing initialized notification");
    switch (method) {
      case "config/read": return reply({ config });
      case "model/list": {
        const second = params.cursor === "second";
        const model = second ? "mock-alt" : config.model;
        return reply({
          data: [{
            id: model, model, isDefault: !second,
            supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }],
            serviceTiers: ["default", "priority"], inputModalities: ["text", "image"],
          }],
          nextCursor: second ? null : "second",
        });
      }
      case "account/rateLimits/read": return reply({ rateLimits });
      case "thread/list": {
        const matches = threads.filter(t => (!params.cwd || t.cwd === params.cwd) &&
          t.name.toLowerCase().includes((params.searchTerm ?? "").toLowerCase()));
        const start = Number(params.cursor ?? 0);
        const end = start + params.limit;
        return reply({ data: matches.slice(start, end), nextCursor: end < matches.length ? String(end) : null });
      }
      case "thread/read": return reply({
        thread: threads.find(t => t.id === params.threadId) ?? { id: params.threadId, name: "Original title", cwd: process.cwd() },
      });
      case "thread/turns/list": return reply({
        data: [{ id: "past-turn", status: "completed", items: [
          { type: "userMessage", content: [{ type: "text", text: "Previous question" }] },
          { type: "agentMessage", phase: "commentary", text: "Private progress" },
          { type: "agentMessage", phase: "final_answer", text: "Previous answer" },
        ] }],
        nextCursor: null,
      });
      case "thread/start":
      case "thread/resume":
      case "thread/fork": {
        const resume = method === "thread/resume";
        if (resume && (env.MOCK_LOCKED_THREADS ?? "").split(",").includes(params.threadId)) {
          return fail("Thread already has an active writer", { type: "thread_writer_lock_conflict" });
        }
        const tid = resume ? params.threadId : method === "thread/fork"
          ? "fork-" + params.threadId : env.MOCK_THREAD_ID ?? "thread-" + process.pid;
        const sandbox = params.sandbox === "workspace-write" ? "workspaceWrite" : "readOnly";
        return reply({
          thread: { id: tid, name: resume ? "Original title" : null, status: { type: "idle" } },
          model: params.model ?? config.model,
          serviceTier: params.serviceTier === "default" ? null : params.serviceTier ?? config.service_tier,
          reasoningEffort: params.config?.model_reasoning_effort ?? config.model_reasoning_effort,
          sandbox: { type: env.MOCK_SANDBOX ?? sandbox, networkAccess: false },
          approvalPolicy: params.approvalPolicy, approvalsReviewer: "user",
        });
      }
      case "thread/name/set":
      case "thread/archive": return reply({});
      case "turn/start": return startTurn(params, reply);
      case "turn/interrupt":
        if (!active || params.threadId !== active.threadId || params.turnId !== active.id) return fail("Wrong turn");
        reply({});
        complete("interrupted");
        return;
      default: return fail("Unknown method: " + method);
    }
  }

  rl.on("line", line => dispatch(JSON.parse(line)));
  rl.once("close", () => {
    clearTimeout(timer);
    record("stdin/closed");
    // Bound the lifetime of a deliberately uncooperative mock even if cleanup fails.
    if (env.MOCK_DELAY_EXIT) setTimeout(() => {}, 20000);
  });
  process.on("exit", code => record("process/exit", { code }));
}

if (args.length === 1 && args[0] === "--version") {
  record("--version");
  console.log("codex-cli 0.0.0-mock");
} else if (args.join(" ") === "app-server --listen stdio://") {
  serve();
} else {
  console.error("Expected --version or app-server --listen stdio://");
  process.exitCode = 1;
}
