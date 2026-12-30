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
  let currentCwd, reverted = false, resumeCount = 0;
  const loaded = new Set();
  const projects = JSON.parse(env.MOCK_THREAD_PROJECTS || "{}");
  function projectId(method) {
    const value = Object.hasOwn(projects, method) ? projects[method] : env.MOCK_THREAD_PROJECT_ID;
    return Array.isArray(value) ? value.shift() : value;
  }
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
    if (active.review) {
      const item = { id: "review", type: "exitedReviewMode", review: "Native review result" };
      activity("item/completed", { item });
      items.push(item);
    }
    if (active.revisions) {
      const revised = { ...items[0], text: "Updated public reply" };
      activity("item/completed", { item: revised });
      items.splice(0, 1, { ...revised, text: "Latest public reply" }, { ...revised, id: "extra", text: "Only at turn completion" });
    }
    const error = status === "failed" ? { message: "Mock turn failed" } : null;
    activity("turn/completed", { turn: { id: active.id, status, items, error } });
    const threadId = active.threadId;
    active = null;
    function afterTurn() {
      if (env.MOCK_EVENT_FILE && !fs.existsSync(env.MOCK_EVENT_FILE)) {
        timer = setTimeout(afterTurn, 20);
        return;
      }
      switch (env.MOCK_AFTER_TURN) {
        case "active-turn":
        case "turn": {
          active = { id: "unexpected-turn", threadId, prompt: "", requests: new Set() };
          const lines = [{ method: "turn/started", params: { threadId, turn: { id: active.id, status: "inProgress" } } }];
          if (env.MOCK_AFTER_TURN === "active-turn") {
            lines.unshift({ method: "thread/status/changed", params: { threadId, status: { type: "active" } } });
          }
          process.stdout.write(lines.map(line => JSON.stringify(line) + "\n").join(""));
          break;
        }
        case "queue": notify("thread/queue/changed", { threadId }); break;
        case "active": notify("thread/status/changed", { threadId, status: { type: "active" } }); break;
        case "closed": notify("thread/closed", { threadId }); break;
        case "exit": process.exit(0); break;
        case "request": send({ id: 900, method: "item/tool/requestUserInput", params: { threadId } }); break;
      }
    }
    if (status === "completed" && env.MOCK_AFTER_TURN) afterTurn();
  }

  function question(id) {
    const questions = [{ id: "path", header: "Location", question: "Where should auth token tests go?", isOther: true,
      isSecret: false, options: [{ label: "unit", description: "Fast tests" }, { label: "integration", description: "Server tests" }] }];
    if (active.prompt.includes("[secret]")) {
      questions[0].question = "Do not forward this public sibling";
      questions.push({ id: "private", isSecret: true, question: "Never expose this password prompt" });
    } else if (active.prompt.includes("[pair]")) {
      questions.push({ id: "name", isSecret: false, question: "Choose a test name", options: null });
    }
    active.requests.add(id);
    send({ id, method: "item/tool/requestUserInput", params: { threadId: active.threadId, turnId: active.id,
      itemId: "input-" + id, isBlocking: id !== 3, questions } });
  }

  function withdraw(id) {
    active.requests.delete(id);
    notify("serverRequest/resolved", { threadId: active.threadId, requestId: id });
  }

  function startTurn(params, reply) {
    active = { id: "turn-" + process.pid, threadId: params.threadId };
    active.review = !!params.target;
    const prompt = params.target ? (env.MOCK_REVIEW_PROMPT || "[slow]") : params.input[0].text;
    active.prompt = prompt;
    active.requests = new Set();
    active.revisions = prompt.includes("[revisions]");
    if (prompt.includes("[edit-draft]")) {
      if (!currentCwd || !currentCwd.startsWith(env.PLUGIN_DATA) || !currentCwd.includes("drafts")) throw new Error("Unexpected edit target");
      fs.writeFileSync(currentCwd + "/code.txt", "D\r\n");
      fs.writeFileSync(currentCwd + "/new.txt", "New file\r\n");
      fs.writeFileSync(currentCwd + "/image.bin", Buffer.from([0, 255, 4, 5]));
    }
    const turn = { id: active.id, status: "inProgress", items: [] };
    // Exercise notifications arriving before the response to turn/start.
    activity("turn/started", { turn });
    if (prompt.includes("[trace]")) {
      activity("turn/plan/updated", { plan: [{ step: "Check changes", status: "inProgress" }] });
    }
    if (prompt.includes("[early]")) {
      question(3);
      if (prompt.includes("[withdraw]")) withdraw(3);
    }
    reply({ turn, reviewThreadId: active.review ? active.threadId : undefined });
    if (prompt.includes("[image-view]")) {
      const item = { id: "image-1", type: "imageView", path: env.MOCK_VIEW_IMAGE };
      activity("item/completed", { turnId: "different", item: { ...item, id: "other-turn" } });
      activity("item/completed", { threadId: "different", item: { ...item, id: "other-thread" } });
      activity("item/started", { item });
      activity("item/completed", { item: { ...item, type: "ImageView" } });
      for (const [i, file] of JSON.parse(env.MOCK_MORE_VIEWS || "[]").entries()) {
        activity("item/completed", { item: { type: "ImageView", id: "image-" + (i + 2), path: file } });
      }
    }
    if (prompt.includes("[trace]")) {
      const reasoning = { id: "r", type: "reasoning" };
      activity("item/started", { item: reasoning });
      activity("item/reasoning/textDelta", { itemId: "r", delta: "private reasoning" });
      activity("item/reasoning/summaryTextDelta", { itemId: "r", delta: "Checking " });
      activity("item/reasoning/summaryTextDelta", { itemId: "r", delta: "the diff." });
      activity("item/completed", { item: { ...reasoning, summary: [], content: ["private reasoning"] } });
      activity("item/completed", { item: { type: "userMessage", id: "input", text: prompt } });
      activity("item/completed", { turnId: "different", item: { type: "agentMessage", id: "wrong", text: "another turn" } });
      const cmd = { id: "cmd", type: "commandExecution", command: "node --test", cwd: currentCwd };
      activity("item/started", { item: cmd });
      activity("item/commandExecution/outputDelta", { itemId: "cmd", delta: "ok 1\n" + currentCwd + "\n" + prompt });
      activity("item/completed", { item: { ...cmd, exitCode: 0, status: "completed" } });
      const edit = { id: "edit", type: "fileChange", changes: [{ path: currentCwd + "/src/app.js" }] };
      activity("item/started", { item: edit });
      activity("item/fileChange/outputDelta", { itemId: "edit", delta: "Applied edit" });
      activity("item/completed", { item: { ...edit, status: "completed" } });
      activity("item/started", { item: { id: "p", type: "plan" } });
      activity("item/plan/delta", { itemId: "p", delta: "Verify results" });
      activity("item/completed", { item: { id: "p", type: "plan" } });
    }
    activity("item/started", { item: { id: "answer", type: "agentMessage" } });
    activity("item/agentMessage/delta", { itemId: "answer", delta: "Working" });
    activity("thread/tokenUsage/updated", { tokenUsage: { last: tokens, total: tokens, modelContextWindow: 64000 } });
    notify("account/rateLimits/updated", { rateLimits });
    if (prompt.includes("[async]")) {
      activity("item/completed", { item: { id: "advisory", type: "agentMessage", delivery: "async", text: "",
        phase: "final_answer", questions: [{ title: "Choose a folder", options: ["src", "lib"] }] } });
      complete("completed");
    } else if (prompt.includes("[question]")) {
      const ask = () => {
        if (!prompt.includes("[early]")) question(3);
        if (prompt.includes("[queue]")) question("second");
        if (prompt.includes("[withdraw]")) {
          if (!prompt.includes("[early]")) withdraw(3);
          if (!active.requests.size) complete("completed", "Question withdrawn");
        } else if (prompt.includes("[end]")) complete("completed", "Server ended the turn");
      };
      if (prompt.includes("[defer]")) timer = setTimeout(ask, 250);
      else ask();
    } else if (prompt.includes("[repeat-plan]")) {
      const notifyPlan = () => activity("turn/plan/updated", { plan: [{ step: "Same plan", status: "inProgress" }] });
      notifyPlan();
      timer = setInterval(notifyPlan, 5000);
    } else if (prompt.includes("[approval]")) {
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
    if (!method && id === 900) return record("after/response", result);
    if (!method && active?.requests.has(id)) {
      record("question/response", { id, result });
      withdraw(id);
      if (active.prompt.includes("[next]") && id === 3) question("second");
      if (!active.requests.size && !active.prompt.includes("[hold]")) {
        complete(active.prompt.includes("[fail]") ? "failed" : "completed", "Resumed after question");
      }
      return;
    }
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
      case "project/list": return reply({ data: JSON.parse(env.MOCK_PROJECTS || "[]"), nextCursor: null });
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
      case "thread/loaded/list":
        if (env.MOCK_EXTRA_PAGE) return reply(params.cursor ? { data: ["unrelated"], nextCursor: null }
          : { data: [...loaded], nextCursor: "next" });
        return reply({ data: [...loaded], nextCursor: null });
      case "thread/queue/list": return reply({ data: env.MOCK_QUEUED ? [{ id: "waiting" }] : [], nextCursor: null });
      case "thread/goal/get": return reply({ goal: env.MOCK_GOAL ? { status: env.MOCK_GOAL } : null });
      case "thread/backgroundTerminals/list":
        return reply({ data: env.MOCK_TERMINAL ? [{ processId: "1" }] : [], nextCursor: null });
      case "thread/read": {
        const thread = {
          ...(threads.find(t => t.id === params.threadId) ?? { name: "Original title", cwd: process.cwd() }),
          id: env.MOCK_READ_THREAD_ID ?? params.threadId, projectId: projectId(method),
          status: { type: (loaded.has(params.threadId) && env.MOCK_LOADED_STATUS) || env.MOCK_THREAD_STATUS || "idle" }, historyMode: env.MOCK_HISTORY_MODE || "paginated",
          ephemeral: false, updatedAt: 1800000000,
        };
        // Return a successful preflight only after cancellation closes stdin. Hold checks run on loaded threads.
        if (env.MOCK_READ_ON_CLOSE && !loaded.has(params.threadId)) return rl.once("close", () => reply({ thread }));
        return reply({ thread });
      }
      case "thread/turns/list": {
        const tip = env.MOCK_TIP_FILE && fs.existsSync(env.MOCK_TIP_FILE) ? fs.readFileSync(env.MOCK_TIP_FILE, "utf8") : "past-turn";
        const items = [
          { type: "userMessage", content: [{ type: "text", text: "Previous question" }] },
          { type: "agentMessage", phase: "commentary", text: "Private progress" },
          { type: "agentMessage", phase: "final_answer", text: "Previous answer" },
        ];
        if (params.threadId === "review-history") items.push(
          { type:"exitedReviewMode", review:"Native review result" },
          { type:"agentMessage", phase:"final_answer", text:"Native review result" },
          { type:"agentMessage", phase:"final_answer", text:"Additional context" },
        );
        const data = [{ id: "previous-turn", status: "completed", items: [] }];
        if (!reverted) data.unshift({ id: tip, status: "completed", items });
        return reply({ data: data.slice(0,params.limit), nextCursor: null });
      }
      case "thread/revert":
        reverted = true;
        return reply({ thread: { id: params.threadId, turns: [] } });
      case "thread/start":
      case "thread/resume":
      case "thread/fork": {
        const resume = method === "thread/resume";
        currentCwd = env.MOCK_RESULT_CWD || params.cwd || process.cwd();
        if (resume && ++resumeCount <= Number(env.MOCK_UNLOCK_AFTER || 999) && (env.MOCK_LOCKED_THREADS ?? "").split(",").includes(params.threadId)) {
          if (env.MOCK_LOCAL_WRITER) {
            console.error("Thread already has a live local writer");
            return fail("Thread already has a live local writer");
          }
          return fail("Thread already has an active writer", { type: "thread_writer_lock_conflict" });
        }
        const tid = resume ? params.threadId : method === "thread/fork"
          ? "fork-" + params.threadId : env.MOCK_THREAD_ID ?? "thread-" + process.pid;
        loaded.add(tid);
        const sandbox = params.sandbox === "workspace-write" ? "workspaceWrite" : "readOnly";
        return reply({
          cwd: currentCwd, thread: { id: tid, projectId: projectId(method), cwd: env.MOCK_THREAD_CWD,
            ephemeral: env.MOCK_EPHEMERAL === "1" || !!params.ephemeral, name: resume ? "Original title" : null, status: { type: (resume && env.MOCK_LOADED_STATUS) || env.MOCK_THREAD_STATUS || "idle" } },
          model: params.model ?? config.model,
          serviceTier: params.serviceTier === "default" ? null : params.serviceTier ?? config.service_tier,
          reasoningEffort: params.config?.model_reasoning_effort ?? config.model_reasoning_effort,
          sandbox: { type: env.MOCK_SANDBOX ?? sandbox, networkAccess: false,
            excludeSlashTmp: true, excludeTmpdirEnvVar: true, writableRoots: env.MOCK_EXTRA_ROOT ? [env.MOCK_EXTRA_ROOT] : [] },
          approvalPolicy: params.approvalPolicy, approvalsReviewer: "user",
        });
      }
      case "thread/name/set": return reply({});
      case "thread/archive":
        if (env.MOCK_ARCHIVE_LOCK && fs.existsSync(env.MOCK_ARCHIVE_LOCK)) return fail("already has a live local writer");
        return reply({});
      case "turn/steer":
        if (active?.id !== params.expectedTurnId || active.threadId !== params.threadId) return fail("Wrong target");
        if (params.input[0].text === "[wrong-ack]") return reply({turnId:"another-turn"});
        reply({ turnId: active.id });
        if (params.input[0].text === "finish") complete("completed", "Steered response");
        return;
      case "review/start":
      case "turn/start": return startTurn(params, reply);
      case "turn/interrupt":
        if (!active || params.threadId !== active.threadId || params.turnId !== active.id) return fail("Wrong turn");
        reply({});
        if (env.MOCK_COMPLETE_ON_INTERRUPT) complete("completed", "Completed during cancellation");
        else complete("interrupted");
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
} else if (["app-server --listen stdio://","app-server --listen stdio:// -c mcp_servers.antigravity_bridge.enabled=false"].includes(args.join(" "))) {
  if (env.MOCK_CHECK_GUARD) record("guard", { args, origin: env.CODEX_AGY_BRIDGE_ORIGIN, chain: env.CODEX_AGY_BRIDGE_CHAIN_ID });
  serve();
} else {
  console.error("Expected --version or app-server --listen stdio://");
  process.exitCode = 1;
}
