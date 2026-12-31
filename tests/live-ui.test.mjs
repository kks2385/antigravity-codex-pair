import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { setImmediate as tick } from "node:timers/promises";

const html = fs.readFileSync(new URL("../sidecars/live/index.html", import.meta.url), "utf8");
const script = new vm.Script(Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), m => m[1]).join("\n"),
  { filename: "live.html" });

class Element {
  constructor(tag, text = "") {
    this.tag = tag;
    this.tagName = tag.toUpperCase();
    this.dataset = {};
    this.style = {};
    this.children = [];
    this.text = text;
    this.scrollTop = this.scrollLeft = 0;
    this.clientHeight = 100;
    this.scrollHeight = 300;
  }
  getContext() {
    return { clearRect() {}, fillRect() {}, getImageData() {
      const hex = this.fillStyle.match(/^#([\da-f]{6})$/i);
      const rgb = hex ? hex[1].match(/../g).map(n => parseInt(n, 16)) : this.fillStyle.match(/\d+/g)?.map(Number);
      return { data: [...(rgb || [0, 0, 0]), rgb ? 255 : 0] };
    } };
  }
  setAttribute(name, value) { this[name] = value; }
  removeAttribute(name) { delete this[name]; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  append(...items) {
    for (const item of items) item.parentNode = this;
    this.children.push(...items);
  }
  replaceChildren(...items) {
    this.text = "";
    this.children = [];
    this.append(...items);
  }
  get childNodes() { return this.children; }
  get length() { return this.tag === "#text" ? this.text.length : undefined; }
  get isConnected() { return this.document?.getElementById("events").contains(this); }
  contains(el) { return this === el || this.children.some(child => child.contains(el)); }
  querySelectorAll(selector) {
    return selector === "[data-anchor]" ? this.all().filter(el => el.dataset.anchor) : this.byClass(selector.slice(1));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  getBoundingClientRect() { return this.document.bounds(this); }
  focus() { this.document.activeElement = this; }
  blur() { this.document.activeElement = null; }
  matches(selector) { return selector === ":focus-visible" && this.keyboardFocus; }
  scrollIntoView(options) { this.document.scrolls.push(["into", this.dataset.anchor, options.block]); }
  set textContent(text) { this.replaceChildren(); this.text = String(text); }
  get textContent() { return this.text + this.children.map(el => el.textContent).join(""); }
  all() { return [this, ...this.children.flatMap(el => el.all())]; }
  byTag(tag) { return this.all().filter(el => el.tag === tag); }
  byClass(cls) { return this.all().filter(el => el.className?.split(" ").includes(cls)); }
}

function pane(technical = false, IntersectionObserver) {
  const elements = new Map(), requests = [];
  const timers = [], listeners = {};
  for (const [, tag, id] of html.matchAll(/<(\w+)[^>]*?\bid="([^"]+)"/g)) elements.set(id, new Element(tag));
  for (const [, id, key] of html.matchAll(/<\w+[^>]*?\bid="([^"]+)"[^>]*?data-i="([^"]+)"/g)) elements.get(id).dataset.i = key;
  const get = id => elements.get(id);
  const make = (tag, text) => Object.assign(new Element(tag, text), { document });
  const selection = {
    isCollapsed: true, containsNode: () => false,
    setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset) {
      Object.assign(this, { anchorNode, anchorOffset, focusNode, focusOffset, isCollapsed: false });
    },
  };
  const document = {
    getElementById: get, addEventListener(name, fn) { listeners[name] = fn; },
    documentElement: { scrollHeight: 1600, dataset: {}, style: {
      getPropertyValue(key) { return this[key] || ""; },
      setProperty(key, value) { this[key] = value; },
      removeProperty(key) { delete this[key]; },
    } },
    activeElement: null, scrolls: [], bounds: () => ({ height: 0, top: 0, bottom: 0 }),
    createElement: tag => make(tag), createElementNS: (_, tag) => make(tag),
    createTextNode: text => make("#text", text),
    querySelectorAll: query => query === ".output" ? get("events").byClass("output") :
      query === "[data-i]" ? [...elements.values()].filter(el => el.dataset.i) :
      query === "#events details" ? get("events").byTag("details") :
      query === "#events details[open]" ? get("events").byTag("details").filter(el => el.open) : [],
  };
  const window = {
    parent: {}, addEventListener(name, fn) { listeners[name] = fn; },
    innerHeight: 600, scrollY: 0, getSelection: () => selection,
    scrollTo(x, y) { this.scrollY = Math.min(y, document.documentElement.scrollHeight - this.innerHeight); document.scrolls.push(["to", y]); },
    scrollBy(x, y) { this.scrollY += y; document.scrolls.push(["by", y]); },
    __ANTIGRAVITY_SIDECAR_CONFIG__: { token: "injected", conversationId: "chat1" },
  };
  for (const el of elements.values()) el.document = document;
  const location = { search: "?conversationId=chat3&token=query" };
  const revoked = [];
  const api = vm.createContext({ window, document, location, navigator: { language: "zh-CN" },
    IntersectionObserver,
    MutationObserver: class { constructor(fn) { listeners.mutation = fn; } observe() {} },
    CSS: { supports: (key, value) => !value.includes("invalid") },
    URL: { createObjectURL: blob => "blob:local-" + blob.name, revokeObjectURL: url => revoked.push(url) },
    URLSearchParams, AbortController, setTimeout(fn, ms) { timers.push(ms); }, clearTimeout() {},
    Option: class extends Element { constructor(text, value) { super("option", text); this.value = value; } },
    fetch: (url, opts) => new Promise(resolve => {
      requests.push({ url, ...opts, body: JSON.parse(opts.body), async respond(data, ok = true) {
        resolve({ ok, json: async () => data, blob: async () => data });
        await tick();
      } });
    }),
  });
  script.runInContext(api);
  if (technical) get("technical").onclick();
  return { get, window, document, selection, location, requests, timers, listeners, revoked, events: get("events"), last: () => requests.at(-1),
    poll: () => vm.runInContext("poll()", api), state: () => vm.runInContext("({ selected, snapshot })", api) };
}

const job = (id, events = []) => ({ job_id: id, title: "Same title", status: "running", events, plan: [], files: [] });
const snapshot = (job, rest = {}) => ({ job, jobs: job ? [job] : [], etag: "v1", ui_language: "zh-CN", ...rest });
const event = (seq, type, text, rest) => ({ seq, type, text, status: "completed", ...rest });
const message = (seq, text, phase, rest) => event(seq, "agentMessage", text, { phase, ...rest });
const finished = (events, rest) => ({ ...job("task", events), status: "completed", ...rest });
const processFold = h => h.events.querySelector(".process-fold");
const headings = h => h.events.byClass("event-head").map(head => head.children[0].textContent);
async function refresh(h, data) {
  h.poll();
  await h.last().respond(data);
  assert(h.get("offline").hidden);
}

test("the single-line prompt expands to safe Markdown, as do steering, reasoning and replies", async () => {
  const h = pane(true);
  const text = [
    "# **Title**", "## B", "### C", "#### D", "---", "> quoted `code`", "- one", "* two", "1. A", "2. B",
    "| a | b |", "| :--- | ---: |", "| **cell** | <img src=x onerror=alert(1)> |",
    "```js", "<script>evil()</script>", "```", "```", "**unclosed**",
  ].join("\n");
  await h.last().respond(snapshot(job("task", ["prompt", "steer", "reasoning", "agentMessage"]
    .map((type, i) => event(i + 1, type, text, { truncated: type === "agentMessage" })))));
  const root = new Element("main");
  root.append(h.get("promptBody"), h.events);
  assert.equal(root.byClass("markdown").length, 4);
  assert.equal(root.byClass("prompt-full").length, 1);
  for (const tag of ["h1", "h2", "h3", "h4"]) assert.equal(root.byTag(tag).length, 4);
  for (const tag of ["hr", "blockquote", "code", "ul", "table", "th", "td"]) {
    assert.equal(root.byTag(tag).length, ["th", "td"].includes(tag) ? 8 : 4, tag);
  }
  assert.equal(root.byClass("table-wrap").length, 4);
  assert.equal(root.byTag("li").length, 19);
  assert(root.byTag("strong").some(el => el.textContent === "cell"));
  assert(root.byTag("pre").some(el => el.textContent === "**unclosed**"));
  assert(root.textContent.includes("<script>evil()</script>"));
  assert(root.textContent.includes("<img src=x onerror=alert(1)>"));
  assert.equal(root.byTag("img").length + root.byTag("script").length, 0);
  assert.match(root.byClass("truncation")[0].textContent, /历史记录/);
  assert.doesNotMatch(root.byClass("truncation")[0].textContent, /200,000/);
  assert.equal(h.get("order").textContent, "正序");
  assert(h.get("jobsWrap").hidden && h.get("jobs").hidden && !h.get("title").hidden);
  assert.equal(h.get("title").textContent, "Same title");
  assert(!h.get("prompt").open && !h.get("prompt").hidden);
  assert(!h.get("promptPreview").textContent.includes("\n"));
  assert.equal(h.get("promptPreview").children.length, 0);
  assert(h.get("promptBody").textContent.includes("<script>evil()</script>"));
});

test("steering has its own node and badge, and only long instructions fold by task and event", async () => {
  for (const technical of [false, true]) {
    const h = pane(technical);
    const events = [
      message(1, "Checking", "commentary"), event(2, "steer", "😀".repeat(140)),
      message(3, "Noted", "commentary"), event(4, "steer", "Short\nbut\nthree lines"),
      event(5, "steer", "a".repeat(141)),
    ];
    const task = job("instructions", events);
    await h.last().respond(snapshot(task));
    const rows = h.events.byClass("is-steer");
    assert.equal(rows.length, 3);
    for (const row of rows) {
      assert.equal(row.querySelector(".anchor-glyph").children[0]["data-kind"], "steer");
      assert.equal(row.querySelector(".steer-badge").textContent, "追加指令");
      assert.equal(row.byClass("steer-box").length, 1);
    }
    assert.equal(h.events.byClass("steer-badge").length, 3);
    assert.equal(rows[0].querySelector(".steer-fold"), null);
    assert.equal(rows[0].querySelector(".steer-box").textContent, "😀".repeat(140));
    const folds = h.events.byClass("steer-fold");
    assert.equal(folds.length, 2);
    assert(folds.every(el => !el.open));
    assert.equal(folds[0].querySelector(".steer-preview").textContent, "Short but three lines");
    assert.equal(folds[1].querySelector(".steer-full").textContent, "a".repeat(141));
    folds[0].open = true;
    await refresh(h, snapshot({ ...task, events: [...events, message(6, "Now working", "commentary")] },
      { ui_language: "en", live_order: "newest_first" }));
    const [long, multiline] = h.events.byClass("steer-fold");
    assert(!long.open && multiline.open);
    assert.equal(multiline.querySelector(".steer-collapse").textContent, "Collapse");
    assert.equal(h.events.querySelector(".steer-badge").textContent, "Steering");
    assert(h.events.querySelector(".is-active"));
    await refresh(h, snapshot({ ...task, job_id: "other" }));
    assert(h.events.byClass("steer-fold").every(el => !el.open));
  }
});

test("bold replies keep nested code and redacted paths as literal code nodes, never HTML", async () => {
  const h = pane();
  const source = "**复核提交为 `a1823e3`。核对 `[path]` 和 `*.png`。** " +
    "**内容 `<img src=x onerror=alert(1)>`**；`**literal**`";
  await h.last().respond(snapshot(finished([event(1, "prompt", "**检查** `a1823e3`"),
    message(2, source, "final_answer")])));
  const body = h.events.querySelector(".final-response").querySelector(".markdown");
  assert.equal(h.get("promptPreview").textContent, "检查 a1823e3");
  assert.equal(body.byTag("strong")[0].textContent, "复核提交为 a1823e3。核对 [path] 和 *.png。");
  assert.deepEqual(body.byTag("strong")[0].byTag("code").map(el => el.textContent), ["a1823e3", "[path]", "*.png"]);
  assert.equal(body.byTag("strong")[1].byTag("code")[0].textContent, "<img src=x onerror=alert(1)>");
  assert.equal(body.byTag("code").at(-1).textContent, "**literal**");
  assert.equal(body.byTag("img").length, 0);
  assert(!body.textContent.includes("`"));
});

test("empty state, explicit selection, failed switch, reset and lazy authenticated diff", async () => {
  const h = pane();
  const a = job("alpha"), b = job("beta");
  const jobs = [a, b].map(j => ({ ...j, current_conversation: false }));
  const empty = snapshot(null, { jobs });
  assert.equal(h.last().url, "/api/live");
  assert.equal(h.last().method, "POST");
  assert.equal(h.last().headers["X-Sidecar-Token"], "injected");
  assert.equal(h.last().headers["Content-Type"], "application/json");
  await h.last().respond(empty);
  assert(!h.get("empty").hidden && h.get("workspace").hidden);
  assert.equal(h.get("others").textContent, "查看其他对话的任务（2）");
  h.get("others").onclick();
  assert.equal(h.last().body.job_id, "alpha");
  const draft = { has_diff: true, snapshot: "tree", saved_at: 1000 };
  await h.last().respond(snapshot(a, { jobs, draft }));
  const select = h.get("jobs");
  assert.equal(select.value, "alpha");
  assert.equal(select.byTag("option")[0].textContent, "自动跟随当前对话");
  assert.equal(select.byTag("option")[1].textContent, "Same title · 运行中");
  assert.doesNotMatch(select.textContent, /alpha|beta/);
  assert.deepEqual(select.byTag("option").map(o => o.value), ["", "alpha", "beta"]);
  assert.equal(h.requests.length, 2);
  h.get("draft").open = true;
  h.get("draft").ontoggle();
  assert.equal(h.last().url, "/api/live/diff");
  assert.equal(h.last().headers["X-Sidecar-Token"], "injected");
  assert.deepEqual(h.last().body, { job_id: "alpha", snapshot: "tree", conversation_id: "chat1" });
  await h.last().respond({ snapshot: "tree", diff: "+visible" });
  assert.equal(h.get("patch").textContent, "+visible");
  select.value = "beta";
  select.onchange();
  await h.last().respond(null, false);
  assert.equal(select.value, "alpha");
  assert.equal(h.state().selected, "alpha");
  select.value = "";
  select.onchange();
  assert.equal(h.last().body.job_id, "");
  await h.last().respond(empty);
  assert(h.get("workspace").hidden && !h.get("empty").hidden);
  assert.equal(h.get("patch").textContent, "");
  assert.equal(h.state().selected, "");
});

test("the switcher prefixes dates on older tasks, adds seconds only for collisions and counts this chat", async () => {
  const h = pane();
  const first = { ...job("aaaabbbb"), started_at: new Date(2020, 5, 2, 7, 3).getTime(), current_conversation: true };
  const second = { ...job("ccccdddd"), started_at: new Date().setHours(13, 47, 3, 0), current_conversation: false };
  const select = h.get("jobs");
  await h.last().respond(snapshot(first, { jobs: [first, second] }));
  assert(!select.hidden && !h.get("jobsWrap").hidden && h.get("title").textContent === "Same title");
  assert.deepEqual(select.byTag("optgroup").map(g => g.label), ["当前对话", "其他对话"]);
  assert.match(select.textContent, /06\/02 07:03 · Same title.*13:47 · Same title/);
  assert(h.get("chatCount").hidden);
  assert.doesNotMatch(select.textContent, /aaaabbbb|ccccdddd/);
  h.poll();
  const latest = { ...second, current_conversation: true };
  const unknown = { ...job("bad-time"), started_at: "invalid", current_conversation: true };
  const earlier = { ...latest, job_id: "early", started_at: second.started_at - 1000, status: "completed" };
  const otherTitle = { ...earlier, job_id: "different", title: "Check data" };
  const follow1 = { ...earlier, job_id: "follow1", started_at: second.started_at + 60_000, thread_turn: 1 };
  const follow2 = { ...earlier, job_id: "follow2", started_at: second.started_at + 120_000, thread_turn: 2 };
  await h.last().respond(snapshot(latest, { jobs: [follow2, follow1, latest, earlier, otherTitle, first, unknown], ui_language: "en" }));
  assert.match(select.textContent, /13:49 · Same title -2.*13:48 · Same title -1.*13:47:03 · Same title.*13:47:02 · Same title.*13:47 · Check data.*06\/02 07:03 · Same title/);
  assert.doesNotMatch(select.textContent, /Turn |第 \d+ 轮|NaN/);
  assert.equal(h.get("chatCount").textContent, "This conversation: 7 tasks · 3 running");
  assert.equal(select.value, latest.job_id);
  h.poll();
  await h.last().respond(snapshot(first));
  assert(select.hidden && h.get("jobsWrap").hidden && !h.get("title").hidden);
});

test("a newer active turn overrides a pin only on success, ignores peers and resets on chat change", async () => {
  const h = pane(), select = h.get("jobs");
  let time = 0;
  const mine = (id, status) => ({ ...job(id), current_conversation: true, status, started_at: ++time });
  const old = mine("old", "completed"), second = mine("second", "running");
  const peer = { ...job("peer"), current_conversation: false };
  const jobs = [second, old];
  await h.last().respond(snapshot(second, { jobs }));
  async function pin() {
    select.focus();
    select.value = "old";
    select.onchange();
    assert.equal(h.document.activeElement, null);
    await h.last().respond(snapshot(old, { jobs }));
    assert.equal(h.state().selected, "old");
  }
  await pin();
  jobs.push(peer, { ...mine("historical", "running"), started_at: 0 });
  h.poll();
  await h.last().respond(snapshot(old, { jobs }));
  assert.equal(h.state().selected, "old");
  for (const status of ["starting", "running"]) {
    const fresh = mine("new-" + status, status);
    jobs.unshift(fresh);
    h.poll();
    const pinned = h.last();
    assert.equal(pinned.body.job_id, "old");
    await pinned.respond(snapshot(old, { jobs }));
    assert.equal(h.state().selected, "old");
    assert.equal(h.last().body.job_id, "");
    await h.last().respond(null, false);
    assert.equal(h.state().selected, "old");
    assert.equal(select.value, "old");
    h.poll();
    await h.last().respond(snapshot(old, { jobs }));
    assert.equal(h.last().body.job_id, "");
    await h.last().respond(snapshot(fresh, { jobs }));
    assert.equal(h.state().selected, "");
    assert.equal(select.value, fresh.job_id);
    fresh.status = "running";
    await pin();
    h.poll();
    await h.last().respond(snapshot(old, { jobs }));
    assert.equal(h.state().selected, "old");
  }
  h.window.__ANTIGRAVITY_SIDECAR_CONFIG__.conversationId = "chat2";
  h.poll();
  await h.last().respond(snapshot(old, { jobs: [old, peer] }));
  select.value = "peer";
  select.onchange();
  await h.last().respond(snapshot(peer, { jobs: [old, peer] }));
  h.poll();
  await h.last().respond(snapshot(peer, { jobs: [second, old, peer] }));
  assert.equal(h.last().body.job_id, "");
  await h.last().respond(snapshot(second, { jobs: [second, old, peer] }));
  assert.equal(select.value, "second");
});

test("a quick completion preserves the pinned body, and picking the latest task restores follow", async () => {
  const h = pane(), select = h.get("jobs");
  const old = { ...finished([message(1, "old text", "final_answer")]), started_at: 1, current_conversation: true };
  const next = { ...old, job_id: "next", started_at: 2 };
  const quick = { ...next, job_id: "quick", started_at: 3 };
  const jobs = [next, old];
  await h.last().respond(snapshot(next, { jobs }));
  select.value = old.job_id;
  select.onchange();
  await h.last().respond(snapshot(old, { jobs }));
  assert(!h.get("followHint").hidden);
  assert.equal(h.get("followText").textContent, "正在查看较早任务");
  const row = h.events.children[0];
  h.document.scrolls.length = 0;
  await refresh(h, snapshot(old, { jobs: [quick, ...jobs] }));
  assert.equal(h.state().selected, old.job_id);
  assert.equal(h.events.children[0], row);
  assert.deepEqual(h.document.scrolls, []);
  assert.equal(h.get("followText").textContent, "有新的任务结果");
  select.value = quick.job_id;
  select.onchange();
  assert.equal(h.last().body.job_id, "");
  await h.last().respond(snapshot(quick, { jobs: [quick, ...jobs] }));
  assert.equal(h.state().selected, "");
  assert(h.get("followHint").hidden);
  await refresh(h, snapshot({ ...quick, job_id: "another", started_at: 4 }));
  assert.equal(h.state().snapshot.job.job_id, "another");
});

test("delayed history, selection and focus do not steal a pin, and removal clears it", async () => {
  for (const mode of ["focus", "selection", "late"]) {
    const h = pane(), select = h.get("jobs");
    const old = { ...job("old"), current_conversation: true, started_at: 2, status: "completed" };
    const current = { ...old, job_id: "current", started_at: 4 };
    const incoming = { ...current, job_id: "incoming", started_at: mode === "late" ? 3 : 5, status: "running" };
    await h.last().respond(snapshot(current, { jobs: [current, old] }));
    if (mode === "focus") {
      select.keyboardFocus = true;
      select.focus();
    }
    select.value = "old";
    select.onchange();
    await h.last().respond(snapshot(old, { jobs: [current, old] }));
    if (mode === "focus") assert.equal(h.document.activeElement, select);
    if (mode === "selection") h.selection.isCollapsed = false;
    // The previous newest task may no longer be in the feed.
    await refresh(h, snapshot(old, { jobs: [incoming, old] }));
    assert.equal(h.requests.length, 3, mode);
    assert.equal(h.state().selected, "old");
    assert.equal(h.get("followText").textContent, mode === "late" ? "正在查看较早任务" : "有新任务运行中");
    h.document.activeElement = null;
    h.selection.isCollapsed = true;
    if (mode === "focus") {
      h.get("returnLatest").onclick();
      assert.equal(h.last().body.job_id, "");
      await h.last().respond(snapshot(incoming, { jobs: [incoming, old] }));
      assert(h.get("expired").hidden);
    } else {
      await refresh(h, snapshot(incoming));
      assert(!h.get("expired").hidden);
    }
    assert.equal(h.state().selected, "");
    assert(h.get("followHint").hidden);
  }
  // Stale focus left inside an unfocused side pane (e.g., after clicking a summary and returning to chat)
  // must not block auto-switching to a newly started task.
  const h = pane(), select = h.get("jobs");
  const old = { ...job("old"), current_conversation: true, started_at: 2, status: "completed" };
  const current = { ...old, job_id: "current", started_at: 4 };
  const incoming = { ...current, job_id: "incoming", started_at: 5, status: "running" };
  await h.last().respond(snapshot(current, { jobs: [current, old] }));
  select.value = "old";
  select.onchange();
  await h.last().respond(snapshot(old, { jobs: [current, old] }));
  h.document.activeElement = h.get("returnLatest");
  h.document.hasFocus = () => false;
  h.poll();
  await h.last().respond(snapshot(old, { jobs: [incoming, old] }));
  assert.equal(h.last().body.job_id, "");
  await h.last().respond(snapshot(incoming, { jobs: [incoming, old] }));
  assert.equal(h.state().selected, "");
  assert.equal(h.state().snapshot.job.job_id, "incoming");
});

test("removing the automatically followed task also explains the switch to the previous task", async () => {
  const h = pane();
  const old = { ...job("old"), current_conversation: true, started_at: 1 };
  const current = { ...old, job_id: "current", started_at: 2 };
  await h.last().respond(snapshot(current, { jobs: [current, old] }));
  await refresh(h, snapshot(old));
  assert.equal(h.state().snapshot.job.job_id, "old");
  assert.equal(h.state().selected, "");
  assert(!h.get("expired").hidden);
});

test("only viewed or local activity speeds up polling and becoming visible polls immediately", async () => {
  const h = pane();
  const peer = { ...job("other"), current_conversation: false };
  const mine = { ...job("mine"), current_conversation: true, started_at: 5, status: "completed" };
  await h.last().respond(snapshot(mine, { jobs: [mine, peer] }));
  assert.equal(h.timers.at(-1), 2000);
  await refresh(h, snapshot(mine, { jobs: [mine, { ...peer, current_conversation: true, started_at: 3 }] }));
  assert.equal(h.timers.at(-1), 1000);
  assert.equal(h.get("chatCount").textContent, "当前对话 2 条 · 1 条运行中");
  h.document.hidden = true;
  h.listeners.visibilitychange();
  assert.equal(h.timers.at(-1), 15000);
  h.document.hidden = false;
  h.listeners.visibilitychange();
  assert.equal(h.requests.length, 3);
  await h.last().respond(snapshot(null, { jobs: [peer] }));
  assert.equal(h.timers.at(-1), 2000);
  h.get("others").onclick();
  await h.last().respond(snapshot(peer, { jobs: [peer] }));
  assert.equal(h.timers.at(-1), 1000);
});

test("both retention captions, reply limits and revisions before the last event are visible", async () => {
  assert.equal(html.match(/data-i="retention"/g).length, 2);
  assert.match(html, /已结束的任务保留 3 天，所有对话合计最多 20 条。/);
  assert.match(html, /Finished tasks are kept for 3 days, up to 20 across all conversations\./);
  const h = pane(), show = text => snapshot({ ...job("large", [
    message(1, text, "partial_answer", { truncated: true, truncation_reason: "budget" }),
    message(2, "result", "final_answer", { truncated: true, truncation_reason: "length" }),
  ]), omitted_events: 1, event_limit_reached: false });
  await h.last().respond(show("partial"));
  assert.match(h.get("omitted").textContent, /4 MiB/);
  const notes = h.events.byClass("truncation");
  assert.match(notes[0].textContent, /4 MiB/);
  assert.match(notes[1].textContent, /200,000/);
  assert.doesNotMatch(notes[1].textContent, /已显示前/);
  await refresh(h, show("revised"));
  assert.match(h.events.textContent, /revised/);
  await refresh(h, { ...show("revised"), ui_language: "en" });
  assert.match(h.events.textContent, /4 MiB.*200,000/);
});

test("context is reread at every poll and stale requests cannot restore an old conversation or patch", async () => {
  const h = pane();
  const a = job("alpha", [event(1, "prompt", "private".repeat(60))]);
  await h.last().respond(snapshot(null, { jobs: [a] }));
  h.get("others").onclick();
  await h.last().respond(snapshot(a, { draft: { has_diff: true, snapshot: "old" } }));
  h.get("draft").open = true;
  h.get("draft").ontoggle();
  const oldDiff = h.last();
  h.poll();
  const old = h.last();
  delete h.window.__ANTIGRAVITY_SIDECAR_CONFIG__;
  h.window.__ANTIGRAVITY_SIDECAR_SEARCH__ = "conversationId=chat2&token=search";
  h.poll();
  assert(old.signal.aborted && oldDiff.signal.aborted);
  assert.equal(h.events.textContent, "");
  assert.equal(h.state().selected, "");
  assert.equal(h.state().snapshot, undefined);
  assert.equal(h.last().body.conversation_id, "chat2");
  assert.equal(h.last().headers["X-Sidecar-Token"], "search");
  assert.equal(h.last().body.etag, undefined);
  await h.last().respond(snapshot(null));
  await old.respond(snapshot(a));
  await oldDiff.respond({ snapshot: "old", diff: "+private" });
  assert.equal(h.state().snapshot.job, null);
  assert.equal(h.get("patch").textContent, "");
  h.poll();
  delete h.window.__ANTIGRAVITY_SIDECAR_SEARCH__;
  await h.last().respond(snapshot(a));
  assert.equal(h.last().body.conversation_id, "chat3");
  assert.equal(h.last().headers["X-Sidecar-Token"], "query");
  assert.equal(h.events.textContent, "");
  h.location.search = "";
  h.poll();
  assert(!Object.hasOwn(h.last().body, "conversation_id"));
  await h.last().respond(snapshot(null));
});

test("live labels distinguish public summaries and progress from the trailing completed answers", async () => {
  const h = pane(true);
  const events = [
    event(1, "prompt", "request"), message(2, "note", "commentary"),
    event(3, "reasoning", "short public summary"), message(4, "partial", "partial_answer"),
    message(5, "premature", "final_answer"), event(6, "fileChange", "later.js"),
    message(7, "legacy"), event(8, "reasoning", "", { status: "running" }),
    message(9, "answer A", "final_answer"), message(10, "answer B", "final_answer", { status: "running" }),
  ];
  await h.last().respond(snapshot(job("task", events)));
  assert.deepEqual(headings(h), ["推理摘要", "阶段回复", "回复", "回复", "正在思考…", "回复", "回复"]);
  assert(!processFold(h));
  const summary = h.events.querySelector(".reasoning-summary");
  assert.match(summary.textContent, /short public summary/);
  assert.equal(summary.byTag("details").length, 0);
  events.at(-1).status = "completed";
  await refresh(h, snapshot(job("task", events)));
  assert(!processFold(h));
  await refresh(h, snapshot(finished(events)));
  assert.deepEqual(headings(h), ["推理摘要", "阶段回复", "回复", "回复", "最终回复", "最终回复"]);
  assert.match(processFold(h).textContent, /premature.*later\.js.*legacy/);
  assert.doesNotMatch(processFold(h).textContent, /answer [AB]|正在思考/);
  assert.deepEqual(h.events.byClass("final-response").map(row => row.dataset.anchor), ["9", "10"]);
  await refresh(h, snapshot(finished(events), { ui_language: "en" }));
  assert.deepEqual(headings(h), ["Reasoning summary", "Partial reply",
    "Response", "Response", "Final response", "Final response"]);
  await refresh(h, snapshot(finished(events), { live_order: "newest_first" }));
  assert.deepEqual(h.events.children.slice(-2).map(row => row.dataset.anchor), ["9", "10"]);
  assert.equal(h.events.children[0].querySelector(".process-fold"), processFold(h));
});

test("a process needs a successful turn, an unambiguous trailing result and some work or a plan", async () => {
  const h = pane(true), prompt = event(1, "prompt", "task"), work = event(2, "commandExecution", "work");
  const final = message(3, "result", "final_answer");
  const plan = [{ step: "check", status: "completed" }];
  await h.last().respond(snapshot(finished([prompt, final])));
  assert(!processFold(h));
  assert.equal(headings(h).at(-1), "最终回复");
  for (const status of ["starting", "running", "failed", "interrupted", "cancelled"]) {
    await refresh(h, snapshot(finished([prompt, work, final], { status, plan })));
    assert(!processFold(h) && !h.get("plan").hidden, status);
    assert.equal(headings(h).at(-1), "回复");
    assert.match(h.get("steps").textContent, /check/);
  }
  for (const last of [
    message(4, "old snapshot"), message(4, "note", "commentary"), message(4, "part", "partial_answer"),
    message(4, "  ", "final_answer"), message(4, "stream", "final_answer", { status: "running" }),
    message(4, "fake", "review", { review: "true" }),
    ...["fileChange", "commandExecution", "reasoning", "steer", "plan"].map(type => event(4, type, "later")),
  ]) {
    await refresh(h, snapshot(finished([prompt, work, final, last], { plan })));
    assert(!processFold(h) && !h.get("plan").hidden, last.type);
    assert(!headings(h).includes("最终回复"));
  }
  for (const phase of ["commentary", "partial_answer", undefined]) {
    await refresh(h, snapshot(finished([work, message(3, "only", phase)])));
    assert(!processFold(h));
  }
  const review = message(3, "findings", undefined, { review: true });
  await refresh(h, snapshot(finished([prompt, review], { job_id: "native-review", plan })));
  assert(processFold(h) && !processFold(h).open && h.get("plan").hidden);
  assert.equal(h.get("steps").children.length, 0);
  assert.equal(processFold(h).querySelector(".steps").textContent, "check");
  assert.equal(headings(h).at(-1), "评审结果");
  await refresh(h, snapshot(finished([work, { ...review, phase: "final_answer" }]), { ui_language: "en" }));
  assert.equal(headings(h).at(-1), "Review");
  assert.equal(h.events.children.length, 2);
  assert(!processFold(h).querySelector(".process-plan"));
});

test("duration and steering labels use the timer's clock, valid fallback seconds and both locales", async () => {
  const h = pane(true);
  await h.last().respond(snapshot(null));
  for (const [times, timer, zh, en] of [
    [{ started_at: 1000, finished_at: 329990, elapsed_seconds: 777 }, "05:28", "执行过程 · 用时 5 分 28 秒", "Worked for 5m 28s"],
    [{ started_at: 2000, finished_at: 1000, elapsed_seconds: 18.6 }, "00:18", "执行过程 · 用时 18 秒", "Worked for 18s"],
    [{ started_at: null, finished_at: 4000, elapsed_seconds: 3725 }, "1:02:05", "执行过程 · 用时 1 小时 02 分 05 秒", "Worked for 1h 02m 05s"],
    [{ elapsed_seconds: 0 }, "00:00", "执行过程 · 用时 0 秒", "Worked for 0s"],
    [{ started_at: 800, finished_at: null, elapsed_seconds: -1 }, "--:--", "执行过程", "Process"],
    [{ started_at: "1", finished_at: 12345, elapsed_seconds: Infinity }, "--:--", "执行过程", "Process"],
  ]) {
    const events = [event(1, "reasoning", "public"), message(4, "done", "final_answer")];
    await refresh(h, snapshot(finished(events, times)));
    assert.equal(h.get("timer").textContent, timer);
    assert.equal(processFold(h).children[0].textContent, zh);
    await refresh(h, snapshot(finished(events, times), { ui_language: "en" }));
    assert.equal(processFold(h).children[0].textContent, en);
  }
});

test("the process replaces earlier entries, keeps steering in order and retains manual states only for this task", async () => {
  const h = pane(true), prompt = event(1, "prompt", "request");
  const steps = [
    event(2, "commandExecution", "first"), event(3, "fileChange", "second.js"),
    event(4, "steer", "adjust"), ...Array.from({ length: 21 }, (_, i) => event(i + 5, "reasoning", "summary-" + i)),
    event(26, "steer", "confirm"),
  ];
  const events = [prompt, ...steps, message(27, "result", "final_answer")];
  const task = finished(events, { plan: [{ step: "verify", status: "completed" }], files: ["second.js"], elapsed_seconds: 18 });
  const draft = { has_diff: true, snapshot: "tree" };
  const show = (task, flags = {}) => snapshot(task, { draft, ...flags });
  await h.last().respond(show({ ...task, status: "running" }));
  assert(h.events.querySelector(".earlier-fold") && !processFold(h));
  await refresh(h, show({ ...task, status: "failed" }));
  assert(h.events.querySelector(".earlier-fold") && !processFold(h));
  await refresh(h, show(task));
  const fold = processFold(h);
  assert(!fold.open && !h.events.querySelector(".earlier-fold"));
  assert.equal(h.events.children.length, 2);
  assert.equal(h.events.children[0].className, "process");
  assert.equal(h.get("promptPreview").textContent, "request");
  assert.match(h.events.children[1].textContent, /最终回复.*result/);
  assert.equal(fold.children[0].textContent, "执行过程 · 用时 18 秒 · 2 次追加指令");
  assert.equal(fold.byClass("reasoning-summary").length, 21);
  assert.match(fold.textContent, /verify.*first.*second\.js.*adjust.*summary-0.*summary-20.*confirm/);
  assert(h.get("plan").hidden && !h.get("edits").hidden && !h.get("draft").hidden);
  assert.equal(h.get("files").textContent, "second.js");
  fold.open = fold.querySelector(".work-group").open = fold.byClass("step-fold")[0].open = true;
  await refresh(h, { unchanged: true });
  assert.equal(processFold(h), fold);
  await refresh(h, show(task, { live_order: "newest_first", ui_language: "en" }));
  const reversed = processFold(h);
  assert(reversed.open && reversed.querySelector(".work-group").open && reversed.byClass("step-fold")[1].open);
  assert.equal(reversed.children[0].textContent, "Worked for 18s · 2 steering");
  assert.match(reversed.textContent, /verify.*confirm.*summary-20.*summary-0.*adjust.*second\.js.*first/);
  assert.match(h.events.children.at(-1).textContent, /Final response.*result/);
  assert.equal(h.get("promptPreview").textContent, "request");
  assert(!reversed.querySelector(".earlier-fold"));
  reversed.open = false;
  await refresh(h, show(task));
  assert(!processFold(h).open && processFold(h).byClass("step-fold")[0].open);
  processFold(h).open = true;
  await refresh(h, show({ ...task, job_id: "other" }));
  assert(!processFold(h).open && processFold(h).querySelector(".work-group").open);
  processFold(h).open = true;
  h.window.__ANTIGRAVITY_SIDECAR_CONFIG__.conversationId = "other-chat";
  await refresh(h, show({ ...task, job_id: "other" }));
  assert(!processFold(h).open);
});

test("followers land at the final heading on completion in either order, without jumping again", async () => {
  for (const reverse of [false, true]) {
    const h = pane(), flags = { live_order: reverse ? "newest_first" : "chronological" };
    const events = [event(1, "commandExecution", "work"), message(2, "long ".repeat(2000), "final_answer")];
    await h.last().respond(snapshot(job("task", events), flags));
    h.window.scrollY = reverse ? 25 : 975;
    h.document.scrolls.length = 0;
    await refresh(h, snapshot(finished(events), flags));
    assert(!processFold(h).open);
    assert.deepEqual(h.document.scrolls, [["into", "2", "start"]]);
    processFold(h).open = true;
    await refresh(h, snapshot(finished(events), flags));
    assert(processFold(h).open);
    assert.equal(h.document.scrolls.length, 1);
    await refresh(h, snapshot(finished(events, { job_id: "fresh" }), flags));
    assert(!processFold(h).open);
  }
});

test("reading history, focusing a command or selecting text keeps the process open and the same row in view", async () => {
  for (const mode of ["history", "reverse", "focus", "selection", "outside"]) {
    const h = pane(true), flags = { live_order: mode === "reverse" ? "newest_first" : "chronological" };
    const events = [event(1, "commandExecution", "work"), event(2, "reasoning", "summary"),
      message(3, "answer", "final_answer")];
    await h.last().respond(snapshot(job("task", events), flags));
    h.window.scrollY = ["history", "reverse"].includes(mode) ? 420 : 990;
    h.document.scrolls.length = 0;
    const group = h.events.querySelector(".work-group"), step = h.events.querySelector(".step-fold");
    group.open = step.open = true;
    if (mode === "focus") step.children[0].focus();
    const selected = () => h.events.querySelector(".reasoning-summary").byTag("#text")[0];
    if (mode === "selection") h.selection.setBaseAndExtent(selected(), 1, selected(), 4);
    if (mode === "outside") {
      h.document.activeElement = h.get("jobs");
      h.selection.setBaseAndExtent(h.get("title"), 0, h.get("title"), 1);
    }
    h.document.bounds = el => {
      const top = processFold(h) ? 130 : 50;
      return el.dataset.anchor === "2" ? { top, bottom: top + 20, height: 20 } : { height: 0 };
    };
    await refresh(h, snapshot(finished(events), flags));
    if (mode === "outside") {
      assert(!processFold(h).open);
      assert.deepEqual(h.document.scrolls, [["into", "3", "start"]]);
      continue;
    }
    assert(processFold(h).open, mode);
    assert.deepEqual(h.document.scrolls, [["by", 80]]);
    assert(h.events.querySelector(".work-group").open && h.events.querySelector(".step-fold").open);
    if (mode === "focus") assert.equal(h.document.activeElement, h.events.querySelector(".step-fold").children[0]);
    if (mode === "selection") {
      assert.equal(h.selection.anchorNode, selected());
      assert.equal(h.selection.focusNode, selected());
      assert.deepEqual([h.selection.anchorOffset, h.selection.focusOffset], [1, 4]);
    }
    processFold(h).open = false;
    await refresh(h, snapshot(finished(events), flags));
    assert(!processFold(h).open);
  }
});

test("earlier entries fold after grouping, keep nested steps open and reverse independently of the prompt", async () => {
  const h = pane();
  const prompt = event(1, "prompt", "request");
  const work = [event(2, "commandExecution", "one"), event(3, "fileChange", "two.js")];
  const messages = Array.from({ length: 21 }, (_, i) => event(i + 4, "agentMessage", "reply-" + (i + 1)));
  const show = (n, reverse = false, withPrompt = true) => snapshot(job("task",
    [...(withPrompt ? [prompt] : []), ...work, event(40, "reasoning", ""), ...messages.slice(0, n)]),
    { live_order: reverse ? "newest_first" : "chronological", ui_language: reverse ? "en" : "zh-CN" });
  const earlier = () => h.events.byClass("earlier-fold")[0];
  await h.last().respond(show(19));
  assert.equal(earlier(), undefined);
  assert.equal(h.events.children.length, 20);
  assert(h.get("omitted").hidden);
  h.events.querySelector(".brow-cmd").onclick();
  h.events.byClass("step-fold")[1].open = true;
  h.poll();
  await h.last().respond(show(20));
  assert.equal(h.events.children.length, 21);
  assert.equal(h.get("promptPreview").textContent, "request");
  assert.equal(h.events.children[0].children[0], earlier());
  assert.match(h.events.children[1].textContent, /reply-1$/);
  assert(!earlier().open);
  assert.equal(earlier().children[0].textContent, "展开较早的 1 条记录");
  earlier().open = true;
  earlier().ontoggle();
  assert.equal(earlier().children[0].textContent, "收起较早的 1 条记录");
  h.poll();
  await h.last().respond(show(21, true));
  assert(earlier().open && !earlier().querySelector(".sub-branch").hidden);
  assert(earlier().byClass("step-fold")[0].open);
  assert.equal(earlier().children[0].textContent, "Hide 2 earlier entries");
  assert.match(earlier().textContent, /reply-1.*two\.js.*one/);
  assert.match(h.events.children[0].textContent, /reply-21$/);
  assert.equal(h.events.children[20].children[0], earlier());
  assert.equal(h.get("promptPreview").textContent, "request");
  earlier().open = false;
  earlier().ontoggle();
  assert.equal(earlier().children[0].textContent, "Show 2 earlier entries");
  h.poll();
  await h.last().respond(show(21, false, false));
  assert(!earlier().open && earlier().byClass("step-fold")[1].open);
  assert.equal(h.events.children[0].children[0], earlier());
  assert.match(earlier().textContent, /one.*two\.js.*reply-1/);
  assert.equal(h.get("omitted").textContent, "");
});

test("stable event sequences retain nested folds and scroll positions across eviction and reversed work order", async () => {
  const h = pane();
  const prompt = event(1, "prompt", "a".repeat(400));
  const work = [
    event(2, "commandExecution", "old"),
    event(3, "commandExecution", "cmd", { output: "old", status: "running" }),
    event(4, "fileChange", "file.js", { output: "error", status: "declined" }),
    event(5, "fileChange", "broken", { status: "failed" }),
    event(6, "fileChange", "next", { status: "running" }),
    event(7, "commandExecution", "oops", { exit_code: 1 }),
  ];
  const show = () => snapshot({ ...job("task", [prompt, ...work]), omitted_events: 1 }, { live_order: "newest_first" });
  await h.last().respond(show());
  const byClass = cls => h.events.byClass(cls);
  const folds = () => byClass("step-fold");
  const labels = () => byClass("step-label").map(el => el.textContent);
  assert.match(labels()[0], /失败.*oops/);
  assert.match(labels()[1], /正在修改.*next/);
  assert.match(labels()[2], /失败.*broken/);
  assert.match(labels()[3], /拒绝.*file/);
  assert.match(labels()[4], /正在运行.*cmd/);
  assert.match(labels()[5], /已运行.*old/);
  assert.match(h.get("omitted").textContent, /500.*1 条记录.*Codex 桌面端/);
  byClass("brow-cmd")[0].onclick();
  h.get("prompt").open = true;
  folds()[3].open = folds()[4].open = true;
  const outputs = () => byClass("output");
  outputs()[0].scrollTop = 30;
  outputs()[1].scrollTop = 200;
  work.shift();
  work[0].output = "more";
  work[1].output = "new error";
  h.poll();
  await h.last().respond(show());
  assert(!byClass("sub-branch")[0].hidden && h.get("prompt").open);
  assert.deepEqual(folds().map(el => el.open), [false, false, false, true, true]);
  assert.deepEqual(outputs().map(el => el.scrollTop), [30, 300]);
  outputs()[1].scrollTop = 200;
  h.poll();
  await h.last().respond(show());
  assert.deepEqual(outputs().map(el => el.scrollTop), [30, 200]);
});

test("waiting badges and read-only question cards use plain text for questions and attributed answers", async () => {
  const h = pane();
  const q = { ...job("task", [event(1, "question", "[Link](https://example.com)", { status: "running" })]), phase: "waiting_input" };
  await h.last().respond(snapshot(q, { jobs: [q, job("other")] }));
  assert.equal(h.get("status").textContent, "等待确认问题");
  assert.match(h.get("jobs").textContent, /等待确认问题/);
  assert.match(h.events.textContent, /Link.*example.com/);
  const roles = { user: "用户确认", context: "Gemini 依据上下文回答", agent: "Gemini 自主决定" };
  const answers = Object.keys(roles).map((source, i) => event(i + 1, "question", "Choose", {
    status: "answered", source, answer: "<img src=x> [answer](https://example.org)" }));
  await refresh(h, snapshot(job("task", [...answers, event(4, "question", "Later", { status: "auto_continued_timeout" }),
    event(5, "question", "Skip", { status: "skipped" })])));
  for (const label of [...Object.values(roles), "等待 5 分钟未收到答复", "已跳过", "<img src=x>", "https://example.org"]) {
    assert(h.events.textContent.includes(label), label);
  }
  assert.equal(h.events.byClass("question-card").length, 5);
  for (const card of h.events.byClass("question-card")) {
    assert(card.children.every(child => ["div", "small"].includes(child.tag) && !child.children.length));
  }
});

const view = (seq, name = "view-" + seq + ".png", available = true) =>
  ({ type: "imageView", seq, at: new Date(2020, 3, 5, 15, 16, seq).getTime(), image_id: "photo-" + seq, basename: name, available });

test("briefing binds inline pictures, actions and failures to the preceding update in both orders", async () => {
  const h = pane();
  const events = [
    event(1, "commandExecution", "setup"),
    message(2, "first stage", "commentary", { at: new Date(2026, 11, 31, 12, 39, 25).getTime() }),
    ...Array.from({ length: 11 }, (_, i) => event(3 + i, "commandExecution", "run-" + i, { exit_code: i === 5 ? 2 : 0 })),
    event(14, "reasoning", "public summary"), event(15, "fileChange", "a.js\nb.js"), view(16),
    message(17, "second stage", "commentary"), event(18, "commandExecution", "other"), view(19),
    event(20, "steer", "check again"), event(21, "question", "Confirm?", { status: "running" }),
  ];
  const show = (rest = {}) => snapshot(job("brief", events), rest);
  await h.last().respond(show());
  assert.equal(h.get("brief").textContent, "简报");
  assert.equal(h.get("technical").textContent, "明细");
  assert.doesNotMatch(h.events.textContent, /过程说明|公开摘要|public summary/);
  assert.equal(h.events.byClass("brief-work").length, 1);
  assert.equal(h.events.byClass("brief-note").length, 2);
  const [first, second] = h.events.byClass("brief-note");
  const brow = first.querySelector(".meta-brow"), button = brow.querySelector(".brow-cmd");
  const branch = first.querySelector(".sub-branch");
  assert.deepEqual(first.querySelector(".rail-body").children, [brow, first.querySelector(".markdown"), first.querySelector(".thumbs"), branch]);
  assert.equal(brow.children[0].textContent, "12:39:25");
  assert.equal(brow.children[1], button);
  assert.equal(button["aria-controls"], branch.id);
  assert.equal(button["aria-label"], "11 项命令 · 1 失败 · 1 项改动");
  assert.equal(branch.byClass("step-fold").length, 12);
  assert.equal(first.byClass("has-failure").length, 1);
  assert.deepEqual(h.events.byClass("thumb").map(button => button.dataset.anchor), ["image:16", "image:19"]);
  assert.equal(first.querySelector(".thumbs")["aria-label"], "查看了 1 张图");
  assert(!brow.textContent.includes("张图"));
  assert(!second.byClass("has-failure").length);
  assert(branch.hidden);
  assert.equal(button["aria-expanded"], "false");
  button.onclick();
  assert(!branch.hidden);
  assert.equal(button["aria-expanded"], "true");
  assert.match(first.textContent, /run-5.*退出码 2.*a\.js/s);
  await refresh(h, show({ live_order: "newest_first", ui_language: "en" }));
  const [later, earlier] = h.events.byClass("brief-note");
  assert.match(later.textContent, /1 command.*second stage/);
  assert.match(earlier.textContent, /11 commands · 1 failed.*1 edit.*first stage/);
  assert(!earlier.querySelector(".sub-branch").hidden);
  h.get("technical").onclick();
  assert.equal(h.get("technical")["aria-pressed"], "true");
  assert.equal(h.get("brief")["aria-pressed"], "false");
  assert.equal(h.get("technical").textContent, "Details");
  assert.match(h.events.textContent, /Confirm.*check again.*public summary.*first stage/s);
  assert.equal(h.events.byClass("reasoning-summary").length, 1);
  assert.equal(h.events.byClass("thumb").length, 2);
  assert(h.events.byClass("step-fold").every(step => step.open === !step.querySelector(".shell-box")));
  assert(h.events.byClass("work-group").every(group => group.open));
  h.get("brief").onclick();
  assert.equal(h.get("brief").textContent, "Brief");
  const restored = h.events.byClass("brief-note")[1];
  assert(!restored.querySelector(".sub-branch").hidden);
  restored.querySelector(".brow-cmd").onclick();
  assert(restored.querySelector(".sub-branch").hidden);
  assert.doesNotMatch(h.events.textContent, /Progress note|public summary/);
  assert.equal(h.events.byClass("diff").length, 0);
});

test("gallery uses authenticated blobs, keyboard navigation, zoom and close with explicit focus restoration", async () => {
  const h = pane(), el = h.get;
  const events = [message(1, "summary", "commentary"), view(2, "图 1.png"), view(3, "<script>name.png")];
  await h.last().respond(snapshot(job("a", events)));
  assert(!el("galleryButton").hidden);
  assert.equal(el("galleryLabel").textContent, "2 张图");
  const fetches = h.requests.filter(r => r.url === "/api/image");
  assert.equal(fetches.length, 2);
  for (const [index, r] of fetches.entries()) {
    assert.equal(r.method, "POST");
    assert.equal(r.redirect, "error");
    assert.equal(r.headers["X-Sidecar-Token"], "injected");
    assert.deepEqual(r.body, { job_id: "a", image_id: "photo-" + (index + 2), conversation_id: "chat1" });
    await r.respond({ type: "image/png", name: index });
  }
  const thumb = h.events.byClass("thumb")[1];
  assert.equal(thumb.children[0].src, "blob:local-1");
  thumb.onclick();
  await tick();
  assert(el("gallery").open);
  assert.equal(el("imageName").textContent, "<script>name.png");
  assert.equal(el("imageName").children.length, 0);
  assert.equal(el("imageIndex").textContent, "2 / 2");
  assert.match(el("viewedAt").textContent, /15:16:03/);
  assert.equal(el("largeImage").src, "blob:local-1");
  el("zoom").onclick();
  assert.equal(el("stage").dataset.zoom, "true");
  assert.equal(el("zoom").textContent, "适应窗口");
  const key = async key => {
    let prevented = false;
    el("gallery").onkeydown({ key, preventDefault: () => { prevented = true; } });
    assert(prevented);
    await tick();
  };
  await key("ArrowLeft");
  assert.equal(el("stage").dataset.zoom, "false");
  assert.equal(el("imageIndex").textContent, "1 / 2");
  await key("ArrowRight");
  assert.equal(el("largeImage").src, "blob:local-1");
  await key("Escape");
  assert(!el("gallery").open);
  assert.equal(h.document.activeElement, thumb);
  el("galleryButton").onclick();
  await tick();
  assert.equal(el("largeImage").src, "blob:local-0");
  assert.equal(h.requests.length, 3);
  await refresh(h, snapshot(job("b")));
  assert(!el("gallery").open && el("galleryButton").hidden);
  assert.deepEqual(h.revoked.sort(), ["blob:local-0", "blob:local-1"]);
  assert.equal(el("largeImage").src, undefined);
});

test("missing and invalid image responses degrade locally and a previous task cannot restore an image", async () => {
  const h = pane(), el = h.get;
  await h.last().respond(snapshot(job("a", [view(1), view(2), view(3, "old.png", false), view(4)]), {ui_language:"en"}));
  const requests = h.requests.filter(r => r.url === "/api/image");
  assert.equal(requests.length, 2);
  await requests[0].respond({}, false);
  await requests[1].respond({ type: "image/svg+xml", name: "injected" });
  const thumbs = h.events.byClass("thumb");
  for (const button of thumbs.slice(0, 3)) {
    assert(button.children[0].hidden);
    assert.match(button.textContent, /Image unavailable/);
  }
  assert.equal(el("galleryLabel").textContent, "4 images");
  el("galleryButton").onclick();
  await tick();
  assert.equal(el("imageStatus").textContent, "Image unavailable — original file was overwritten, removed, or expired");
  assert(el("zoom").disabled);
  el("previousImage").onclick();
  const late = h.last();
  assert.equal(late.body.image_id, "photo-4");
  el("closeGallery").onclick();
  h.window.__ANTIGRAVITY_SIDECAR_CONFIG__.conversationId = "changed";
  h.poll();
  assert(late.signal.aborted);
  await late.respond({type:"image/png", name:"late"});
  assert.equal(el("largeImage").src, undefined);
  assert(el("galleryButton").hidden && !el("gallery").open);
});

test("plan-free updates count messages, keep the current node in both orders and distinguish pictures and results", async () => {
  const h = pane(), el = h.get;
  const events = [event(1, "prompt", "go"), message(2, "Inspect", "commentary"), event(3, "commandExecution", "dir"),
    message(4, "See", "commentary"), view(5), event(6, "reasoning", "summary"),
    event(7, "steer", "continue"), message(8, "Check", "commentary", { status: "running" })];
  const task = () => ({ ...job("task", events), summary: events.at(-1).text, progress: { phase_code: "verifying" } });
  await h.last().respond(snapshot(task()));
  assert.equal(el("stepMeta").textContent, "第 3 次进展");
  assert.equal(el("phaseText").textContent, "验证结果");
  assert(!el("phaseText").hidden && el("phaseText").className === "active");
  const glyph = row => row.querySelector(".anchor-glyph").byTag("path")[0].d;
  const notes = h.events.byClass("brief-note");
  assert.equal(new Set(notes.map(glyph)).size, 3);
  assert.equal(h.events.querySelector(".is-active"), notes[2]);
  assert(!notes[1].querySelector(".brow-cmd"));
  assert.equal(notes[1].byClass("thumb").length, 1);
  events.at(-1).text += " more";
  await refresh(h, snapshot(task(), { live_order: "newest_first", ui_language: "en" }));
  assert.equal(el("stepMeta").textContent, "Update 3");
  assert.equal(h.events.children[0], h.events.querySelector(".is-active"));
  assert.equal(h.events.children[0].dataset.anchor, "8");
  await refresh(h, snapshot({ ...task(), omitted_events: 1 }));
  assert.equal(el("stepMeta").textContent, "已显示 3 次进展");
  events.at(-1).status = "completed";
  events.push(message(9, "Done", "final_answer"));
  await refresh(h, snapshot(finished(events)));
  assert.equal(el("stepMeta").textContent, "第 3 次进展");
  assert(!h.events.querySelector(".is-active"));
  const final = h.events.querySelector(".is-final");
  assert.equal(final.querySelector(".event-head").textContent, "最终结论");
  assert(!notes.map(glyph).includes(glyph(final)));
});

test("native steps, turn usage and quiet command time update without rebuilding selected text", async () => {
  const h = pane(), el = h.get;
  const progress = { plan_done: 3, plan_total: 4, plan_current: "Review", phase_code: "editing", elapsed_seconds: 175 };
  const task = { ...job("timed", [message(1, "keep", "commentary")]), progress, summary: "keep",
    usage: { totalTokens: 2420000, cachedInputTokens: 781000 }, usage_exact: true };
  await h.last().respond(snapshot(task));
  assert(!el("stepMeta").hidden && el("galleryButton").hidden);
  assert.equal(el("stepMeta").textContent, "3 / 4 步");
  assert.equal(el("timer").textContent, "02:55");
  assert.equal(el("usage").textContent, "2.42M 令牌");
  assert.match(el("usage").title, /2,420,000.*781,000/);
  assert.equal(el("currentStep").textContent, "Review");
  const old = h.events.children[0];
  assert.equal(old.querySelector(".anchor-glyph").children[0]["data-kind"], "current");
  assert(old.querySelector(".is-active"));
  const wait = { ...progress, phase_code: "waiting_command", waiting_command_seconds: 92 };
  await refresh(h, { unchanged: true, progress: wait });
  assert.equal(h.events.children[0], old);
  assert(!old.querySelector(".is-active") && old.querySelector(".is-waiting"));
  assert(old.querySelector(".wait-dot"));
  assert.equal(old.querySelector(".anchor-glyph").children.length, 1);
  assert(!old.querySelector(".anchor-glyph").children[0]["data-kind"]);
  assert.match(el("status").className, /waiting_command/);
  assert.equal(el("phaseText").textContent, "等待命令返回 · 无新输出 01:32");
  await refresh(h, snapshot({ ...task, progress: wait }, { ui_language: "en" }));
  assert.equal(el("phaseText").textContent, "Waiting for command · No output for 01:32");
  assert.equal(el("stepMeta").textContent, "3 / 4 steps");
  await refresh(h, { unchanged: true, progress: { ...progress, phase_code: "waiting_input" } });
  assert(el("stepMeta").hidden && !el("phaseText").hidden);
  assert(!h.events.querySelector(".is-active"));
  await refresh(h, snapshot({ ...task, phase: "stopping" }));
  assert(!h.events.querySelector(".is-active"));
  await refresh(h, snapshot({ ...task, progress }));
  assert(h.events.querySelector(".is-active"));
  assert(!h.events.querySelector(".wait-dot"));
  assert.equal(h.events.querySelector(".anchor-glyph").children[0]["data-kind"], "current");
  await refresh(h, snapshot({ ...task, phase: "waiting_input" }));
  assert(!h.events.querySelector(".is-active"));
  await refresh(h, snapshot({ ...task, status: "completed", progress: { ...progress, phase_code: "finished" } }));
  assert.equal(el("stepMeta").textContent, "3 / 4 步");
  assert(el("phaseText").hidden);
  await refresh(h, snapshot({ ...task, status: "failed" }));
  assert(!el("phaseText").hidden && el("phaseText").textContent === "失败");
  await refresh(h, snapshot(job("legacy")));
  assert(el("stepMeta").hidden && el("usage").hidden && !el("track"));
});

test("only the parent can supply theme tokens, including opaque origins and safe inline overrides", () => {
  const h = pane(), root = h.document.documentElement, style = root.style;
  const send = (cssVariables, source = h.window.parent, type = "theme-change") =>
    h.listeners.message({ source, origin: "null", data: { type, payload: { cssVariables } } });
  const paper = { "--background": "#f9efd8", "--foreground": "#201e19", "--sidebar": "#111111",
    "--muted": "#f7f1e5", "--muted-foreground": "#706555", "--font-family": "'Segoe UI', sans-serif" };
  send(paper, {});
  send(paper, h.window.parent, "other");
  send(["#aaaaaa"]);
  assert.equal(root.dataset.theme, undefined);
  send(paper);
  assert.equal(root.dataset.theme, "light");
  assert.equal(style["--live-bg"], "rgb(249 239 216)"); // Dark sidebar would hide dark text.
  assert.equal(style["--live-muted-bg"], "#f7f1e5");
  assert.equal(style["--live-muted-fg"], "#706555");
  assert.equal(style["--live-sans"], "'Segoe UI', sans-serif");
  send({ "--warning": "rgb(invalid)", "--border": "#222; color:red", "--error": "URL(https://example.org)",
    "--primary": "var(--error)", "--card": "#fff}", "--editor-font-family": "x\\y", "--live-bg": "#ffffff",
    "--success": "green".repeat(80), "--font-family": "url(a)" });
  for (const name of ["warning", "border", "danger", "active", "surface", "mono", "success"]) {
    assert.equal(style["--live-" + name], undefined, name);
  }
  assert.equal(style["--live-bg"], "rgb(249 239 216)");
  send({ "--background": "#101010", "--foreground": "#EEEEEE", "--sidebar": "#181818" });
  assert.equal(root.dataset.theme, "dark");
  assert.equal(style["--live-bg"], "rgb(24 24 24)");
  assert.equal(style["--live-muted-bg"], undefined);
  const direct = pane(), html = direct.document.documentElement;
  html.style.setProperty("--background", "#101010");
  direct.listeners.mutation();
  assert.equal(html.dataset.theme, "dark");
  html.style.removeProperty("--background");
  direct.listeners.mutation();
  assert.equal(html.dataset.theme, undefined);
});

test("a prompt alone shows the phase, then follows updates in the configured direction", async () => {
  for (const reverse of [false, true]) {
    const h = pane(), events = [event(1, "prompt", "request")];
    const show = phase_code => snapshot({ ...job("early", events), progress: { phase_code } },
      { live_order: reverse ? "newest_first" : "chronological" });
    await h.last().respond(show("exploring"));
    assert(!h.get("phaseText").hidden && h.get("phaseText").textContent);
    assert(h.get("waiting").hidden);
    events.push(event(2, "commandExecution", "dir", {status:"running"}));
    await refresh(h, show("editing"));
    assert.equal(h.window.scrollY, reverse ? 0 : 1000);
    assert(h.events.querySelector(".is-active"));
    h.window.scrollY = 380;
    events.push(message(3, "done", "commentary"));
    await refresh(h, show("verifying"));
    assert.equal(h.window.scrollY, 380);
  }
});

test("details merge only adjacent views before ordering and folding, and remember individual commands per mode", async () => {
  const h = pane(true);
  const images = [1,2,3,4,5].map(seq => view(seq));
  const events = [...images, event(6, "commandExecution", "bad", { exit_code: 4 }),
    event(7, "commandExecution", "skip", { status: "declined" }), event(8, "commandExecution", "oops", { status: "failed" }),
    view(9), event(10, "fileChange", "a.txt"), view(11), message(12, "progress", "commentary"), view(13),
    event(14, "question", "ok?"), view(15), event(16, "reasoning", "public"), view(17), view(19)];
  const show = () => snapshot(job("work", events), {live_order: "newest_first"});
  await h.last().respond(show());
  const pictures = () => h.events.byClass("picture-group");
  assert.deepEqual(pictures().map(el => el.dataset.anchor), [19,17,15,13,11,9,1].map(seq => "group:" + seq));
  assert.equal(pictures().at(-1).querySelector(".veil").textContent, "+2");
  assert(!h.events.querySelector(".earlier-fold"));
  assert.deepEqual(h.events.byClass("step-exit").map(el => el.textContent), ["失败", "已拒绝", "退出码 4"]);
  const cmd = () => h.events.byClass("step-fold").find(el => el.dataset.anchor === "6");
  assert.equal(cmd().open, false);
  cmd().open = true;
  events[5].output = "new output";
  await refresh(h, show());
  assert(cmd().open);
  h.get("brief").onclick();
  assert(!cmd().open);
  h.get("technical").onclick();
  assert(cmd().open);
  events.push(...Array.from({ length: 9 }, (_, i) => message(20 + i, "update", "commentary")));
  await refresh(h, show());
  assert.equal(h.events.querySelector(".earlier-fold").byClass("picture-group").length, 1);
  assert.equal(h.events.querySelector(".earlier-fold").querySelector(".veil").textContent, "+2");
});

test("a collapsed process cancels queued originals even when no intersection callback follows", async () => {
  let intersect;
  const watching = new Set();
  const h = pane(false, class {
    constructor(fn) { intersect = fn; }
    observe(el) { watching.add(el); }
    unobserve(el) { watching.delete(el); }
    disconnect() { watching.clear(); }
  });
  const steps = [view(1), view(2), view(3), message(4, "more", "commentary"), view(5)];
  const reads = () => h.requests.filter(r => r.url === "/api/image");
  await h.last().respond(snapshot(job("task", steps)));
  assert.equal(watching.size, 4);
  assert.equal(reads().length, 0);
  intersect([...watching].map(target => ({ target, isIntersecting: true })));
  assert.equal(reads().length, 3);
  await refresh(h, snapshot(finished([...steps, message(6, "answer", "final_answer")])));
  assert(!processFold(h).open);
  assert.equal(watching.size, 0);
  for (const r of reads()) {
    assert(r.signal.aborted);
    await r.respond({ type: "image/png", name: "late" });
  }
  assert.equal(reads().length, 3);
  processFold(h).open = true;
  h.listeners.toggle({ target: processFold(h) });
  assert.equal(watching.size, 4);
  const [target] = watching;
  intersect([{target, isIntersecting: true}]);
  assert.equal(reads().length, 4);
  await h.last().respond({ type: "image/png", name: "visible" });
  assert.equal(target.children[0].src, "blob:local-visible");
  processFold(h).open = false;
  h.listeners.toggle({ target: processFold(h) });
  assert.equal(target.children[0].src, undefined);
});

test("original downloads have three slots across rows, reuse blobs, and release them on task changes", async () => {
  const h = pane();
  const task = job("photos", [view(1), view(2), view(3), message(4, "more", "commentary"), view(5), view(6)]);
  const reads = () => h.requests.filter(r => r.url === "/api/image");
  await h.last().respond(snapshot(task));
  assert.equal(reads().length, 3);
  for (let i = 0; i < 5; i++) {
    await reads()[i].respond({name: "pic-" + i, type: "image/webp"});
    assert.equal(reads().length, Math.min(i + 4, 5));
  }
  task.events.push(message(7, "more", "commentary"));
  await refresh(h, snapshot(task));
  assert.equal(reads().length, 5);
  await refresh(h, snapshot(job("fresh")));
  assert.equal(new Set(h.revoked).size, 5);
});

test("completed brief keeps hidden images lazy, preserves the full result and isolates process folds", async () => {
  const h = pane(), el = h.get;
  const task = finished([event(1, "prompt", "request"), message(2, "Earlier", "commentary"),
    ...[3,4,5,6,7].map(seq => view(seq)), message(8, "**Answer**", "final_answer")], { summary: "Answer" });
  await h.last().respond(snapshot(task));
  const photos = () => h.requests.filter(r => r.url === "/api/image");
  assert.equal(h.window.scrollY, 0);
  assert(!el("focus") && !el("jump") && !el("lead") && !el("grid"));
  assert.equal(h.events.querySelector(".final-response").querySelector(".markdown").byTag("strong")[0].textContent, "Answer");
  assert(!processFold(h).open);
  assert.equal(photos().length, 0);
  el("galleryButton").onclick();
  assert.equal(el("imageIndex").textContent, "1 / 5");
  assert.equal(photos().length, 1);
  await h.last().respond({ type: "image/png", name: "first" });
  el("closeGallery").onclick();
  const process = processFold(h);
  process.open = true;
  h.listeners.toggle({ target: process });
  const tiles = h.events.byClass("thumb");
  assert.equal(tiles.length, 3);
  assert.equal(tiles[2].byClass("veil")[0].textContent, "+2");
  assert.equal(photos().length, 3);
  tiles[2].onclick();
  assert.equal(el("imageIndex").textContent, "3 / 5");
  el("nextImage").onclick();
  assert.equal(el("imageIndex").textContent, "4 / 5");
  assert.equal(h.last().body.image_id, "photo-6");
  el("closeGallery").onclick();
  process.open = false;
  h.listeners.toggle({ target: process });
  el("technical").onclick();
  assert(processFold(h).open);
  assert.equal(h.events.byClass("picture-group").length, 1);
  assert.equal(h.events.byClass("thumb").length, 3);
  el("brief").onclick();
  assert(!processFold(h).open);
});

test("the image and progress UI has complete local labels, a restrictive CSP and reduced-motion styles", () => {
  const policy = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(policy, /default-src 'none'; connect-src 'self'; img-src 'self' data: blob:;/);
  assert.doesNotMatch(policy, /https?:|\*|file:/);
  assert.match(policy, /script-src 'unsafe-inline';/);
  assert.doesNotMatch(html, /preload\.js/);
  assert.match(html, /\.is-active > \.anchor-glyph > \.icon\[data-kind="current"\]/);
  assert.match(html, /prefers-reduced-motion: no-preference/);
  assert.doesNotMatch(html, /innerHTML|insertAdjacentHTML|src\s*=\s*["'](?:https?:|file:)|@import/i);
  assert.match(html, /prefers-reduced-motion: reduce/);
  assert.match(html, /prefers-color-scheme: dark/);
  const words = vm.runInNewContext("(" + html.match(/const words = (\{[\s\S]*?\n\});/)[1] + ")");
  const keys = [...html.matchAll(/(?:data-i="|tr\(")(\w+)"/g)].map(m => m[1]);
  for (const key of [...keys,"starting","exploring","planning","editingPhase","verifying","reworking",
    "waiting_command","waiting_input","finalizing","imageView","zoom","fit","unavailable","technical","brief"]) {
    assert(Object.hasOwn(words, key), key);
  }
  for (const [key, text] of Object.entries(words)) {
    assert.equal(text.length, 2);
    assert.match(text[0], /[a-z]/i, key);
    assert.match(text[1], /\p{Script=Han}/u, key);
  }
});

test("an automatic follow never switches tasks under a selection, history reader or open gallery", async () => {
  for (const mode of ["selection","history","gallery"]) {
    const h = pane();
    const old = {...job("old",[message(1,"keep reading","commentary"),view(2,"photo.png",false)]),
      current_conversation:true, started_at:1};
    const next = {...job("latest"),current_conversation:true,started_at:2};
    const jobs=[next,old];
    await h.last().respond(snapshot(old));
    if(mode==="selection") h.selection.isCollapsed=false;
    if(mode==="history") h.window.scrollY=400;
    if(mode==="gallery") h.get("galleryButton").onclick();
    h.poll();
    await h.last().respond(snapshot(next,{jobs}));
    assert.equal(h.last().body.job_id,"old");
    await h.last().respond(snapshot(old,{jobs}));
    assert.equal(h.state().snapshot.job.job_id,"old");
    assert.equal(h.state().selected,"old");
    assert(!h.get("followHint").hidden);
    assert.equal(h.get("followText").textContent,"有新任务运行中");
    if(mode==="gallery") assert(h.get("gallery").open);
  }
});
