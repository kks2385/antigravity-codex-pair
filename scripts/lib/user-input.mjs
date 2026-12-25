import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

const configured = Number(process.env.CODEX_BRIDGE_QUESTION_TIMEOUT_MS);
const timeoutMs = Number.isSafeInteger(configured) && configured > 0 && configured <= 2 ** 31 - 1 ? configured : 300_000;
const duration = timeoutMs === 300_000 ? "5 minutes" : timeoutMs + " ms";
const sources = { ask_user: ["user"], agent_triage: ["user", "context"], agent_auto: ["agent", "context"], off: [] };
export const questionPolicies = Object.keys(sources);
export const answerProperties = {
  request_id: { type: "string", minLength: 1, description: "Opaque request_id from the current pending_input." },
  skip: { type: "boolean", description: "Set true to skip the entire group. Omit answers." },
  answers: { type: "array", minItems: 1, maxItems: 32, description: "One answer for every question. Use exact option labels or free text.",
    items: { type: "object", additionalProperties: false, required: ["question_id", "values", "source"],
      properties: {
        question_id: { type: "string", minLength: 1 },
        values: { type: "array", minItems: 1, maxItems: 16, items: { type: "string", minLength: 1, maxLength: 8192 } },
        source: { type: "string", enum: ["user", "context", "agent"] },
      } } },
};

const nonempty = value => typeof value === "string" && !!value.trim();
export function validateAnswer(args) {
  if (args.skip === true && !("answers" in args)) return;
  if ("skip" in args || !Array.isArray(args.answers) || !args.answers.length || args.answers.length > 32) {
    throw new Error("Specify either answers or skip=true.");
  }
  const ids = new Set();
  for (const entry of args.answers) {
    if (!nonempty(entry?.question_id) || ids.has(entry.question_id) ||
        Object.keys(entry).some(k => !["question_id", "values", "source"].includes(k)) ||
        !["user", "context", "agent"].includes(entry.source) ||
        !Array.isArray(entry.values) || !entry.values.length || entry.values.length > 16 ||
        !entry.values.every(v => nonempty(v) && v.length <= 8192)) throw new Error("Invalid or duplicate answer.");
    ids.add(entry.question_id);
  }
}

function publicQuestions(questions) {
  if (!Array.isArray(questions) || !questions.length || questions.length > 32 ||
      JSON.stringify(questions).length > 100_000) return;
  const ids = new Set();
  const result = [];
  for (const q of questions) {
    if (!nonempty(q?.id) || ids.has(q.id) || !nonempty(q.question) ||
        (q.isSecret != null && q.isSecret !== false) ||
        (q.options != null && (!Array.isArray(q.options) || !q.options.every(o => nonempty(o?.label))))) return;
    ids.add(q.id);
    result.push({ id: q.id, header: typeof q.header === "string" ? q.header : "", question: q.question,
      isOther: q.isOther === true, isSecret: false,
      options: q.options?.map(o => ({ label: o.label, description: typeof o.description === "string" ? o.description : "" })) ?? null });
  }
  return result;
}

// Async messages are advisory. They have no reverse RPC ID or reply channel.
export function displayAsyncQuestion(item) {
  if (item?.type !== "agentMessage" || item.delivery !== "async" || !Array.isArray(item.questions)) return item;
  if (item.questions.some(q => q?.isSecret)) return { type: "agentMessage", id: item.id, text: "" };
  const lines = item.questions.filter(q => nonempty(q?.title)).map(q => {
    const options = Array.isArray(q.options) ? q.options.filter(nonempty).join(" / ") : "";
    return q.title + (options ? "\n" + options : "");
  });
  return { ...item, text: [item.text, ...lines].filter(nonempty).join("\n") };
}

export function createInputQueue(job, { send, trace, changed, canAnswer }) {
  const pending = new Map();
  const timedOut = new Set();
  let sequence = 0;
  const head = () => pending.values().next().value;
  const sendAnswers = (id, answers = {}) => send({ id, result: { answers } });

  function finish(p, status, entries = []) {
    if (!pending.delete(p.rpcId)) return;
    clearTimeout(p.timer);
    trace.question(p.sequence, p.questions, status, entries, pending.size > 0);
    changed(pending.size > 0);
  }

  function expire(p) {
    if (!pending.has(p.rpcId) || !canAnswer()) return;
    if (!sendAnswers(p.rpcId)) return;
    timedOut.add(p.requestId);
    job.autoContinued = true;
    job.notices.push("auto_continued_timeout: " + (timeoutMs === 300_000
      ? "等待超 5 分钟未作答，已自动放行继续执行" : "等待超 " + timeoutMs + " 毫秒未作答，已自动放行继续执行"));
    finish(p, "auto_continued_timeout");
  }

  return {
    // Filter before buffering, logging, or handing text to any agent.
    prepare({ id, params }) {
      if (pending.has(id)) return;
      if (Array.isArray(params?.questions) && params.questions.some(q => q?.isSecret === true)) {
        job.notices.push("Skipped a secret question group without collecting input.");
      } else if (job.questionPolicy !== "off" && params?.threadId === job.threadId &&
          nonempty(params?.turnId) && nonempty(params?.itemId) && pending.size < 32) {
        const questions = publicQuestions(params.questions);
        if (questions) return { rpcId: id, turnId: params.turnId, itemId: params.itemId,
          isBlocking: params.isBlocking !== false, questions };
        job.notices.push("Skipped an invalid question group.");
      }
      sendAnswers(id);
    },
    enqueue(p) {
      if (!p || pending.has(p.rpcId) || !canAnswer()) return;
      if (p.turnId !== job.turnId || pending.size >= 32) return sendAnswers(p.rpcId);
      p.sequence = ++sequence;
      p.requestId = randomUUID();
      p.deadline = performance.now() + timeoutMs;
      p.expiresAt = Date.now() + timeoutMs;
      pending.set(p.rpcId, p);
      p.timer = setTimeout(() => expire(p), timeoutMs).unref();
      trace.question(p.sequence, p.questions, "running", [], true);
      changed(true);
    },
    snapshot() {
      const p = head();
      if (p) return { request_id: p.requestId, sequence: p.sequence, item_id: p.itemId,
        is_blocking: p.isBlocking, questions: p.questions, expires_at: p.expiresAt };
    },
    answer({ request_id, answers = [], skip }) {
      const p = head();
      if (p?.requestId === request_id && performance.now() >= p.deadline) expire(p);
      if (timedOut.has(request_id)) return { status: "auto_continued_on_timeout", job_status: job.status,
        message: "Question timed out after " + duration + " and Codex continued automatically. Retrieve the job status or result with codex_app_wait." };
      if (!p || p.requestId !== request_id || !canAnswer()) return { status: "stale_request", job_status: job.status };
      const ids = new Set(p.questions.map(q => q.id));
      if (!skip && (ids.size !== answers.length || answers.some(a => !ids.has(a.question_id)))) {
        throw new Error("Answer every pending question exactly once using its question_id.");
      }
      if (answers.some(a => !sources[job.questionPolicy].includes(a.source))) throw new Error("Answer source is inconsistent with question_policy.");
      const wire = Object.fromEntries(answers.map(a => [a.question_id, { answers: a.values }]));
      if (!sendAnswers(p.rpcId, wire)) throw new Error("Could not send answers to Codex.");
      const status = skip ? "skipped" : "answered";
      finish(p, status, answers);
      return { status, next_action: "codex_app_wait" };
    },
    resolved(id) {
      if (pending.has(id)) finish(pending.get(id), "withdrawn");
    },
    close() {
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        trace.question(p.sequence, p.questions, "interrupted", [], false);
      }
      pending.clear();
    },
  };
}
