import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const MAX_REPLY = 200_000;
const STABLE_MS = 300;
const FULL_GRACE_MS = 3000;
const MAX_LINE = 64 * 1024 * 1024;

export function desktopDataDir(env) {
  if (env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR) return path.resolve(env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR);
  if (env.ANTIGRAVITY_EXECUTABLE_DATA_DIR) {
    let dir = path.resolve(env.ANTIGRAVITY_EXECUTABLE_DATA_DIR);
    while (path.dirname(dir) !== dir) {
      if (path.basename(dir).toLowerCase() === "sidecar_data") return path.dirname(dir);
      dir = path.dirname(dir);
    }
  }
  return path.join(os.homedir(), ".gemini", "antigravity");
}

export function validateConversationId(id) {
  if (typeof id === "string" && /[\\/]/.test(id)) {
    throw new Error("Hierarchical Desktop conversation IDs are not supported. Use a top-level conversation.");
  }
  if (typeof id !== "string" || !/^[\w-]{1,160}$/.test(id) || Object.hasOwn(Object.prototype, id)) {
    throw new Error("Missing or invalid Desktop conversation ID.");
  }
}

export const delegationMarker = jobId => "[Codex Reverse Delegation] " + jobId;

function logFile(app, id, full) {
  validateConversationId(id);
  const root = path.join(app, "brain");
  const file = path.join(root, id, ".system_generated", "logs", full ? "transcript_full.jsonl" : "transcript.jsonl");
  return { root, file };
}

function size({ root, file }) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) return 0;
  if (!stat.isFile() || path.relative(fs.realpathSync(root), fs.realpathSync(file)) !== path.relative(root, file)) {
    throw new Error("Unsafe Desktop transcript path.");
  }
  return stat.size;
}

export function transcriptOffsets(app, id) {
  const compact = size(logFile(app, id, false));
  // Only stat the optional full log here. Do not reparse all prior tool output
  // when a late turn needs recovery, or block ordinary turns if it is unavailable.
  let full = 0;
  try { full = size(logFile(app, id, true)); } catch { /* Recheck at recovery time. */ }
  return { compact, full };
}

// Consume complete lines only. Keep bytes (not decoded text) across partial UTF-8 writes.
function reader(log, marker, offset = 0) {
  let partial = Buffer.alloc(0);
  let matched = false, ended = false;
  const boundary = { matched: true, ended: true, complete: true };
  return function poll(accept) {
    if (ended) return boundary;
    const end = size(log);
    if (end < offset) throw new Error("Transcript was replaced during the delegated turn.");
    const before = offset;
    if (end > offset) {
      const fd = fs.openSync(log.file, "r");
      try {
        const bytes = Buffer.allocUnsafe(Math.min(1024 * 1024, end - offset));
        const count = fs.readSync(fd, bytes, 0, bytes.length, offset);
        offset += count;
        const data = Buffer.concat([partial, bytes.subarray(0, count)]);
        let start = 0, next;
        while ((next = data.indexOf(10, start)) >= 0) {
          if (next - start > MAX_LINE) throw new Error("Oversized transcript record.");
          const raw = data.toString("utf8", start, next).trim();
          start = next + 1;
          if (!raw) continue;
          const step = JSON.parse(raw);
          if (step.type === "USER_INPUT") {
            if (matched) {
              ended = true;
              return boundary;
            }
            matched = typeof step.content === "string" && step.content.includes(marker);
          } else if (matched) accept(step);
        }
        partial = Buffer.from(data.subarray(start));
        if (partial.length > MAX_LINE) throw new Error("Oversized transcript record.");
      } finally { fs.closeSync(fd); }
    }
    return { matched, changed: offset !== before, complete: !partial.length && offset === size(log), backlog: offset < end };
  };
}

function isAnswer(step) {
  return step.type === "PLANNER_RESPONSE" && step.status === "DONE" && !step.tool_calls?.length &&
    (truncated(step) || (typeof step.content === "string" && Boolean(step.content.trim())));
}

function truncated(step) {
  return Array.isArray(step.truncated_fields) && step.truncated_fields.includes("content");
}

function completed(text) {
  let end = 0, count = 0;
  for (const char of text) {
    if (count++ === MAX_REPLY) break;
    end += char.length;
  }
  return { status: "completed", reply: text.slice(0, end), reply_truncated: end < text.length };
}

// Never search by index alone. Different turns can reuse the same step index.
function fullReply(log, marker, candidate, offset) {
  const poll = reader(log, marker, offset);
  let answer;
  return () => {
    const tail = poll(step => {
      if (step.step_index !== candidate.step_index || step.created_at !== candidate.created_at ||
          step.type !== candidate.type || !isAnswer(step) || truncated(step)) return;
      answer = completed(step.content);
    });
    return { ...tail, answer };
  };
}

export function turnReader(app, id, jobId, { compact = 0, full: fullOffset = 0 } = {}) {
  const marker = delegationMarker(jobId);
  const read = reader(logFile(app, id, false), marker, compact);
  const observed = new Set();
  let candidate, error = false, stableSince, full, fullSince;
  function accept(step) {
    if (step.tool_calls?.length) candidate = undefined;
    if (step.type !== "PLANNER_RESPONSE") return;
    if (step.status === "ERROR") {
      candidate = undefined;
      error = true;
    }
    const model = typeof step.model === "string" && step.model.trim() ? step.model : null;
    if (step.status === "DONE" && model) observed.add(model);
    if (isAnswer(step)) {
      // Keep only public answer fields, never the thinking or tool payloads.
      const { step_index, created_at, type, content } = step;
      const usage = {};
      for (const key of ["input_tokens", "cache_read_tokens", "output_tokens"]) {
        if (Number.isFinite(step[key])) usage[key] = step[key];
      }
      candidate = { step_index, created_at, type, content, truncated: truncated(step), model, usage };
    }
  }
  // Full logs supply the missing text only. The compact final step owns the receipt.
  function receipt(answer) {
    return { ...answer, model_reported: candidate.model, models_observed: [...observed], usage: candidate.usage };
  }
  return function poll(idle, { recovery = false } = {}) {
    const tail = read(accept);
    // A later input interrupts live delivery. Recovery can still inspect the sealed turn.
    if (tail.ended && !recovery) return { status: "failed", message: "Another user turn interrupted the Desktop reply." };
    if (!idle || !tail.matched || !tail.complete || tail.changed) {
      stableSince = full = fullSince = undefined;
    }
    if (!idle || !tail.matched || !tail.complete) return;
    stableSince ??= Date.now();
    if (Date.now() - stableSince < STABLE_MS) return;
    if (!candidate) {
      if (error && Date.now() - stableSince >= 750) return { status: "failed", message: "Desktop agent reported an error without a final reply." };
      return;
    }
    // Recovery needs proof of completion, never the previous answer or prompt.
    if (recovery) return { status: "completed" };
    if (!candidate.truncated) return receipt(completed(candidate.content));
    if (candidate.step_index == null || !candidate.created_at) {
      return { status: "failed", message: "Cannot verify a truncated Desktop reply without step_index and created_at." };
    }
    full ??= fullReply(logFile(app, id, true), marker, candidate, fullOffset);
    fullSince ??= Date.now();
    const result = full();
    if (result.complete && result.answer) return receipt(result.answer);
    if (result.backlog) fullSince = Date.now();
    if (result.ended || Date.now() - fullSince >= FULL_GRACE_MS) {
      return { status: "failed", message: "Desktop truncated the reply. No matching complete reply arrived in transcript_full.jsonl." };
    }
  };
}
