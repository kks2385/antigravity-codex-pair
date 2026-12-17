import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { setImmediate as tick } from "node:timers/promises";

const html = fs.readFileSync(new URL("../sidecars/live/index.html", import.meta.url), "utf8");
const script = new vm.Script(html.match(/<script>([\s\S]*?)<\/script>/)[1], { filename: "live.html" });

class Element {
  constructor(tag, text = "") {
    this.tag = tag;
    this.dataset = {};
    this.children = [];
    this.text = text;
    this.scrollTop = this.scrollLeft = 0;
    this.clientHeight = 100;
    this.scrollHeight = 300;
  }
  setAttribute(name, value) { this[name] = value; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.text = ""; this.children = items; }
  set textContent(text) { this.replaceChildren(); this.text = String(text); }
  get textContent() { return this.text + this.children.map(el => el.textContent).join(""); }
  all() { return [this, ...this.children.flatMap(el => el.all())]; }
  byTag(tag) { return this.all().filter(el => el.tag === tag); }
  byClass(cls) { return this.all().filter(el => el.className?.split(" ").includes(cls)); }
}

function pane() {
  const elements = new Map(), requests = [];
  for (const [, tag, id] of html.matchAll(/<(\w+)[^>]*?\bid="([^"]+)"/g)) elements.set(id, new Element(tag));
  const get = id => elements.get(id);
  const document = {
    getElementById: get, documentElement: {}, addEventListener() {},
    createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag),
    createTextNode: text => new Element("#text", text),
    querySelectorAll: query => query === ".output" ? get("events").byClass("output") :
      query === "#events details[open]" ? get("events").byTag("details").filter(el => el.open) : [],
  };
  const window = { scrollTo() {}, __ANTIGRAVITY_SIDECAR_CONFIG__: { token: "injected", conversationId: "chat1" } };
  const location = { search: "?conversationId=chat3&token=query" };
  const api = vm.createContext({ window, document, location, navigator: { language: "zh-CN" },
    URLSearchParams, AbortController, setTimeout() {}, clearTimeout() {},
    Option: class extends Element { constructor(text, value) { super("option", text); this.value = value; } },
    fetch: (url, opts) => new Promise(resolve => {
      requests.push({ url, ...opts, body: JSON.parse(opts.body), async respond(data, ok = true) {
        resolve({ ok, json: async () => data });
        await tick();
      } });
    }),
  });
  script.runInContext(api);
  return { get, window, location, requests, events: get("events"), last: () => requests.at(-1),
    poll: () => vm.runInContext("poll()", api), state: () => vm.runInContext("({ selected, snapshot })", api) };
}

const job = (id, events = []) => ({ job_id: id, title: "Same title", status: "running", events, plan: [], files: [] });
const snapshot = (job, rest = {}) => ({ job, jobs: job ? [job] : [], etag: "v1", ui_language: "zh-CN", ...rest });
const event = (seq, type, text, rest) => ({ seq, type, text, status: "completed", ...rest });

test("safe Markdown applies to both prompt views, steering, reasoning and responses without parsing markup", async () => {
  const h = pane();
  const text = [
    "# **Title**", "## B", "### C", "#### D", "---", "> quoted `code`", "- one", "* two", "1. A", "2. B",
    "| a | b |", "| :--- | ---: |", "| **cell** | <img src=x onerror=alert(1)> |",
    "```js", "<script>evil()</script>", "```", "```", "**unclosed**",
  ].join("\n");
  await h.last().respond(snapshot(job("task", ["prompt", "steer", "reasoning", "agentMessage"]
    .map((type, i) => event(i + 1, type, text, { truncated: type === "agentMessage" })))));
  const root = h.events;
  assert.equal(root.byClass("markdown").length, 5);
  assert.equal(root.byClass("prompt-full").length, 1);
  for (const tag of ["h1", "h2", "h3", "h4"]) assert.equal(root.byTag(tag).length, 5);
  for (const tag of ["hr", "blockquote", "code", "ul", "table", "th", "td"]) {
    assert.equal(root.byTag(tag).length, ["th", "td"].includes(tag) ? 8 : 4, tag);
  }
  assert.equal(root.byClass("table-wrap").length, 4);
  assert.equal(root.byTag("li").length, 20);
  assert(root.byTag("strong").some(el => el.textContent === "cell"));
  assert(root.byTag("pre").some(el => el.textContent === "**unclosed**"));
  assert(root.textContent.includes("<script>evil()</script>"));
  assert(root.textContent.includes("<img src=x onerror=alert(1)>"));
  assert.equal(root.byTag("img").length + root.byTag("script").length, 0);
  assert.match(root.byClass("truncation")[0].textContent, /16,000/);
  assert(h.get("order").hidden);
  assert(h.get("jobs").hidden && !h.get("title").hidden);
  assert.equal(h.get("title").textContent, "Same title");
  const more = root.byClass("prompt-more")[0];
  more.open = true;
  more.ontoggle();
  assert.equal(root.byClass("prompt-card")[0].children[0].hidden, true);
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
  assert.match(select.textContent, /alpha.*beta/);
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
  assert.match(h.get("omitted").textContent, /1/);
  byClass("work-group")[0].open = byClass("prompt-more")[0].open = true;
  folds()[3].open = folds()[4].open = true;
  const outputs = () => byClass("output");
  outputs()[0].scrollTop = 30;
  outputs()[1].scrollTop = 200;
  work.shift();
  work[0].output = "more";
  work[1].output = "new error";
  h.poll();
  await h.last().respond(show());
  assert(byClass("work-group")[0].open && byClass("prompt-more")[0].open);
  assert.deepEqual(folds().map(el => el.open), [false, false, false, true, true]);
  assert.deepEqual(outputs().map(el => el.scrollTop), [30, 300]);
  outputs()[1].scrollTop = 200;
  h.poll();
  await h.last().respond(show());
  assert.deepEqual(outputs().map(el => el.scrollTop), [30, 200]);
});
