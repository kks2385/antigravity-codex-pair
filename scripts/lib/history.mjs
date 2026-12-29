// All history mutations stay on the same server connection as the final check.
const terminal = turn => ["completed", "failed", "interrupted"].includes(turn?.status);
const previews = new Map();
const warning = "Only conversation history changes. Workspace files on disk remain untouched, including edits and deletions.";

export async function latest(call, threadId) {
  const { thread } = await call("thread/read", { threadId, includeTurns: false });
  if (thread?.id !== threadId) throw new Error("Thread identity mismatch.");
  const turns = [];
  let cursor;
  do {
    const page = await call("thread/turns/list", { threadId, limit: 2, sortDirection: "desc", itemsView: "full",
      ...(cursor ? { cursor } : {}) });
    if (!Array.isArray(page.data) || (page.nextCursor && (!page.data.length || cursor === page.nextCursor))) {
      throw new Error("Unreliable history boundary.");
    }
    turns.push(...page.data);
    cursor = page.nextCursor;
  } while (turns.length < 2 && cursor);
  return { thread, tip: turns[0], previous: turns[1]?.id ?? null };
}

export async function revertTurn(call, args, invalidate, handOver) {
  const threadId = args.thread_id;
  const confirm = args.action === "confirm";
  const stale = { status: "stale_preview", thread_id: threadId, warning };
  const preview = previews.get(threadId);
  if (confirm) {
    if (!preview || preview.id !== args.target_turn_id || Date.now() > preview.until) return stale;
    if (!await handOver(threadId)) return { status: "busy", thread_id: threadId, warning };
    const { thread } = await call("thread/resume", {
      threadId, excludeTurns: true, approvalPolicy: "never", sandbox: "read-only",
    });
    if (thread?.id !== threadId || thread.status?.type !== "idle") return { ...stale, reason: "not_idle" };
  }
  const { thread, tip, previous } = await latest(call, threadId);
  if (thread.ephemeral !== false || thread.historyMode !== "paginated" || thread.archivedAt != null) {
    return { status: "unsupported", reason: "Requires an unarchived persistent paginated thread.", warning };
  }
  if (!tip?.id || !terminal(tip) || !(confirm ? ["idle"] : ["idle", "notLoaded"]).includes(thread.status?.type)) {
    return { ...stale, reason: "Empty history or active turn." };
  }
  if (!confirm) {
    if (previews.size >= 100) previews.delete(previews.keys().next().value);
    previews.set(threadId, { id: tip.id, previous, until: Date.now() + 600_000 });
    const message = tip.items?.find(x => x.type === "userMessage");
    return { status: "preview", thread_id: threadId, target_turn_id: tip.id, retained_turn_id: previous,
      prompt: message?.content?.map(x => x.text ?? "").join("").slice(0, 1000) ?? "", warning };
  }
  if (tip.id !== preview.id || previous !== preview.previous) return stale;
  previews.delete(threadId);
  // No upstream compare-and-swap or safe automatic retry after an ambiguous timeout.
  const stateSaved = invalidate(threadId);
  if (!stateSaved) throw new Error("Unable to invalidate outstanding archival operations. Revert stopped.");
  try {
    const response = await call("thread/revert", { threadId, beforeTurnId: tip.id });
    const after = await latest(call, threadId);
    if (response.thread?.id !== threadId || (after.tip?.id ?? null) !== previous) throw new Error("Unexpected retained boundary.");
    return { status: "reverted", thread_id: threadId, removed_turn_id: tip.id, retained_turn_id: previous, warning };
  } catch (err) {
    return { status: "unconfirmed", warning, message: err.message + " Re-read history before trying again." };
  }
}

export async function finishArchive(job, source, call, { load, mutate, active, isHeld, ifUnheld }) {
  const tid = job.forkedFrom;
  const current = load();
  let entry;
  if (tid && current.ownedThreads.includes(tid)) {
    if (!terminal(source?.tip) || !source.tip.id || !Number.isFinite(source.thread.updatedAt) ||
        source.thread.status?.type === "active" || source.thread.ephemeral) {
      job.archiveStatus = "skipped";
      job.notices.push("Original history could not be verified. Original conversation retained.");
      return;
    }
    entry = { threadId: tid, forkedTo: job.threadId, expectedLastTurnId: source.tip.id,
      expectedUpdatedAt: source.thread.updatedAt, createdAt: new Date().toISOString(), attempts: 0 };
    if (!ifUnheld(tid, () => {
      if (!mutate(s => {
        s.pendingArchive = s.pendingArchive.filter(x => x.threadId !== tid).concat(entry);
      })) throw new Error("Could not persist the archive request.");
    })) {
      job.archiveStatus = "skipped";
      job.notices.push("The original conversation is still open in Antigravity. It was left in place.");
      return;
    }
  } else {
    entry = current.pendingArchive.find(e => !active.has(e.threadId) && !active.has(e.forkedTo) && !isHeld(e.threadId));
  }
  if (!entry) return;
  const { threadId, forkedTo } = entry;
  const matches = e => e.threadId === threadId && e.forkedTo === forkedTo && e.createdAt === entry.createdAt;
  function finish(status, notice) {
    if (!mutate(s => { s.pendingArchive = s.pendingArchive.filter(e => !matches(e)); })) throw new Error("Could not clear archive record.");
    job.archiveStatus = status;
    job.notices.push(notice);
  }
  const held = !active.has(threadId);
  if (held) active.set(threadId, job.jobId);
  try {
    const state = load();
    if (!state.pendingArchive.some(matches)) return;
    if (active.get(threadId) !== job.jobId || !state.ownedThreads.includes(threadId) ||
        !state.ownedThreads.includes(forkedTo) || threadId === forkedTo || state.draftThreads?.[threadId]?.id !== state.draftThreads?.[forkedTo]?.id) {
      return finish("skipped", "Archive skipped because ownership or draft routing changed.");
    }
    if (!tid) {
      const replacement = (await call("thread/read", { threadId: forkedTo, includeTurns: false })).thread;
      if (replacement?.id !== forkedTo || replacement.archivedAt != null) return finish("skipped", "Replacement unavailable.");
    }
    let { thread, tip } = await latest(call, threadId);
    if (thread.archivedAt != null || thread.archived === true) return finish("archived", "Original thread already archived.");
    if (tip?.id !== entry.expectedLastTurnId || thread.updatedAt !== entry.expectedUpdatedAt || !terminal(tip)) {
      return finish("skipped", "Original conversation changed. It was left in place.");
    }
    // A fresh app-server typically sees the old thread as notLoaded. Acquire
    // its writer before treating it as idle. A Desktop lock keeps it queued.
    if (thread.status?.type === "notLoaded") {
      if (isHeld(threadId)) return finish("skipped", "Original conversation is still open in Antigravity.");
      job.archiveResumeAttempted = true;
      const loaded = await call("thread/resume", { threadId, excludeTurns: true });
      if (loaded.thread?.id !== threadId || loaded.thread.status?.type !== "idle") throw new Error("Source is busy.");
      ({ thread, tip } = await latest(call, threadId));
      if (tip?.id !== entry.expectedLastTurnId || thread.updatedAt !== entry.expectedUpdatedAt || !terminal(tip)) {
        return finish("skipped", "Source changed during archive verification.");
      }
    }
    if (thread.ephemeral || thread.status?.type !== "idle") throw new Error("Source is not confirmed idle.");
    if (!load().pendingArchive.some(matches)) return;
    if (isHeld(threadId)) return finish("skipped", "Original conversation is still open in Antigravity.");
    await call("thread/archive", { threadId });
    finish("archived", "Archived the original bridge-owned thread after the fork.");
  } catch (err) {
    mutate(s => {
      const index = s.pendingArchive.findIndex(matches);
      if (index < 0) return false;
      const [pending] = s.pendingArchive.splice(index, 1);
      pending.attempts++;
      s.pendingArchive.push(pending);
    });
    job.archiveStatus = "pending";
    job.notices.push("Archive pending: " + err.message);
  } finally {
    if (held && active.get(threadId) === job.jobId) active.delete(threadId);
  }
}
