import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
import { setImmediate as tick } from "node:timers/promises";
import { identity } from "./fixture.mjs";

const html = fs.readFileSync(new URL("../assets/console.html", import.meta.url), "utf8");
const script = new vm.Script(html.match(/<script>([\s\S]*?)<\/script>/)[1], { filename: "console.html" });

// Exercise the shipped script against a small in-memory host, without opening a browser or OS handler.
function pane() {
  const ids = new Map(), labels = [], sent = [], timers = new Map(), outstanding = new Set();
  const listeners = {};
  let serial = 0;
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.textContent = ""; this.value = ""; }
    set id(value) { ids.set(value, this); }
    get valueAsNumber() { return Number(this.value); }
    reportValidity() {
      return Number.isInteger(this.valueAsNumber) && this.valueAsNumber >= this.min && this.valueAsNumber <= this.max;
    }
    setAttribute(name, value) { this[name] = value; }
    get childElementCount() { return this.children.length; }
    insertBefore(child, before) {
      child.remove();
      child.parent = this;
      this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child);
    }
    append(...items) { for (const el of items) this.insertBefore(el, null); }
    remove() {
      if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
      this.parent = null;
    }
    replaceChildren(...items) { for (const c of [...this.children]) c.remove(); this.append(...items); }
    focus() { this.focused = true; }
    select() { this.selected = true; }
    click() { return this.onclick(); }
    find(predicate) { return [this, ...this.children.flatMap(c => c.find(predicate))].filter(predicate); }
  }
  for (const [, tag, attrs] of html.matchAll(/<(\w+)([^>]*?)>/g)) {
    const el = new Element(tag);
    const id = attrs.match(/\bid="([^"]+)"/)?.[1];
    const label = attrs.match(/data-i="([^"]+)"/)?.[1];
    if (id) el.id = id;
    for (const [, key, value] of attrs.matchAll(/\b(min|max)="(\d+)"/g)) el[key] = Number(value);
    if (label) { el.dataset.i = label; labels.push(el); }
  }
  const get = id => ids.get(id);
  const root = { style: { setProperty(k,v) { this[k] = v; } }, classList: { toggle(k,v) { this[k] = v; } } };
  const on = (name, fn) => { listeners[name] = fn; };
  const document = { getElementById: get, documentElement: root, visibilityState: "visible",
    createElement: tag => new Element(tag), querySelectorAll: () => labels, addEventListener: on };
  const parent = { postMessage(msg, origin) {
    assert.equal(origin, "*");
    assert(listeners.message, "message listener must precede initialization");
    assert.equal(msg.jsonrpc, "2.0");
    if (msg.method && msg.id != null) outstanding.add(msg.id);
    assert(outstanding.size <= 2);
    sent.push(JSON.parse(JSON.stringify(msg)));
  } };
  const dispatch = (message, source = parent) => listeners.message({ source, data: { jsonrpc: "2.0", ...message } });
  const respond = (req, result) => { outstanding.delete(req.id); dispatch({ id: req.id, result }); };
  const toolCalls = () => sent.filter(m => m.method === "tools/call");
  const setTimeout = (callback, delay) => { timers.set(++serial, { callback, delay }); return serial; };
  const clearTimeout = id => timers.delete(id);
  script.runInNewContext({ window: { parent, addEventListener: on }, document, navigator: {}, setTimeout, clearTimeout });
  assert.equal(sent[0].method, "ui/initialize");
  assert.equal(sent[0].params.protocolVersion, "2026-01-26");
  assert.deepEqual(sent[0].params.appInfo, identity);
  const prefs = { preset: "interactive", confirm_before_write: true, receipt_card: "compact",
    advanced: { timeout_seconds: 43200, idle_timeout_seconds: 1200, on_writer_lock: "prompt", draft_workspace: "off" } };
  const data = { get: prefs, jobs: { jobs: [] }, list: { drafts: [] }, reverse_status: { registered: false },
    doctor: { ok: true, cli: { version: "v1" }, app_server: { defaults: { model: "test-model" } } },
    rate_limits: { rateLimits: { primary: { usedPercent: 28, windowDurationMins: 300 }, credits: { balance: "13" } } } };
  async function drain() {
    await tick();
    for (let i = 0; outstanding.size && i < 15; i++) {
      const req = toolCalls().findLast(r => outstanding.has(r.id));
      const action = req.params.arguments.action;
      assert(Object.hasOwn(data, action), "unexpected action " + action);
      respond(req, { structuredContent: data[action] });
      await tick();
    }
    assert.equal(outstanding.size, 0);
  }
  const btn = (id, label) => get(id).find(el => el.tag === "button" && el.textContent === label)[0];
  return { get, root, labels, sent, timers, dispatch, respond, outstanding, toolCalls, drain, data, btn,
    visible(v) { document.visibilityState = v ? "visible" : "hidden"; listeners.visibilitychange(); },
    start(hostContext = {}) { respond(sent[0], { hostContext }); return drain(); } };
}

test("the in-chat monitor switch defaults on and saves a standalone boolean in both locales", async () => {
  const h = pane();
  await h.start({ locale: "zh-CN" });
  const sw = h.get("inline_monitor_card");
  assert.equal(h.get("monitorLabel").textContent, "对话内监控卡片");
  assert.match(h.get("monitorHint").textContent, /持久任务.*文字回复.*Codex Live/);
  assert(sw.checked && !sw.disabled);
  for (const value of [false, true]) {
    h.data.set = { ...h.data.get, advanced: { ...h.data.get.advanced, inline_monitor_card: value } };
    sw.checked = value;
    const pending = sw.onchange();
    assert(sw.disabled);
    assert.equal(sw.checked, value);
    assert.deepEqual(h.toolCalls().at(-1).params.arguments, { action: "set", advanced: { inline_monitor_card: value } });
    await h.drain();
    await pending;
    assert(!sw.disabled);
    assert.equal(sw.checked, value);
    h.dispatch({ method: "ui/notifications/host-context-changed", params: { locale: "en" } });
    assert.equal(h.get("monitorLabel").textContent, "In-chat monitor card");
    assert.match(h.get("monitorHint").textContent, /persistent tasks.*text replies.*Codex Live/);
    assert.equal(sw.checked, value);
  }
});

test("pane correlates out-of-order replies, limits concurrency, translates and applies host styling", async () => {
  const h = pane();
  assert(html.includes(`<span class="muted version">v${identity.version}</span>`));
  h.dispatch({ id: 1, result: {} }, {});
  await tick();
  assert.equal(h.sent.length, 1);
  await h.start({ locale: "zh-CN", theme: "dark", styles: { variables: { "--color-text-primary": "#fed", "display": "none" } } });
  assert.equal(h.sent[1].method, "ui/notifications/initialized");
  assert.equal(h.toolCalls().length, 6);
  assert.equal(h.root.lang, "zh-CN");
  assert(h.root.classList.dark);
  assert.equal(h.root.style["--color-text-primary"], "#fed");
  assert(!h.root.style.display);
  assert.equal(h.get("refresh").textContent, "刷新");
  assert.match(h.get("model").textContent, /test-model/);
  assert.equal(h.get("windows").find(el => el.tag === "progress")[0].value, 72);
  h.dispatch({ method: "ping", id: "ping" });
  assert.deepEqual(h.sent.at(-1), { id: "ping", result: {}, jsonrpc: "2.0" });
  h.data.set = { ...h.data.get, advanced: { ...h.data.get.advanced, ui_language: "en" } };
  const langSave = h.get("language").click();
  assert.deepEqual(h.toolCalls().at(-1).params.arguments, { action: "set", advanced: { ui_language: "en" } });
  await h.drain();
  await langSave;
  h.dispatch({ method: "ui/notifications/host-context-changed", params: { locale: "zh", theme: "light" } });
  assert.equal(h.root.lang, "en");
  assert(!h.root.classList.dark);
  assert.equal(h.get("ui_language").value, "en");
  h.get("ui_language").value = "auto_lang";
  h.data.set = { ...h.data.get, advanced: { ...h.data.get.advanced, ui_language: null } };
  const autoSave = h.get("ui_language").onchange();
  assert.deepEqual(h.toolCalls().at(-1).params.arguments, { action: "set", advanced: { ui_language: null } });
  await h.drain();
  await autoSave;
  assert.equal(h.root.lang, "zh-CN");
  h.data.set = { ...h.data.get, advanced: { ...h.data.get.advanced, ui_language: "en" } };
  const backEn = h.get("language").click();
  await h.drain();
  await backEn;
  h.dispatch({ method: "ui/notifications/tool-cancelled", params: {} });
  assert.match(h.get("notice").textContent, /cancelled/);
  h.dispatch({ method: "ui/notifications/tool-input", params: { arguments: { action: "open_in_codex" } } });
  assert.equal(h.toolCalls().length, 9);
  const save = h.get("minimal").click();
  assert.deepEqual(h.toolCalls().at(-1).params.arguments, { action: "set", preset: "minimal" });
  h.data.set = { ...h.data.get, preset: "minimal", receipt_card: "off", advanced: { ...h.data.get.advanced, ui_language: "en" } };
  await h.drain();
  await save;
  assert.equal(h.get("receipt").checked, false);
  assert.equal(h.get("notice").textContent, "Saved");
});

test("both model selectors and all dynamic preferences keep their native select inside the arrow wrapper", async () => {
  assert.match(html, /\.select-wrap::after\s*\{[^}]*right: 13px;[^}]*pointer-events: none/);
  assert.match(html, /\.select-wrap > select\s*\{[^}]*appearance: none;[^}]*padding-right: 34px/);
  for (const id of ["reverseModel", "reverseEffort"]) {
    assert(html.includes('<span class="select-wrap"><select id="' + id + '"></select></span>'));
  }
  const h = pane();
  await h.start();
  for (const id of ["ui_language", "live_order", "reasoning_summary", "verbosity", "web_search", "on_writer_lock", "draft_workspace", "question_policy", "keep_session_after_turn"]) {
    const select = h.get(id);
    assert.equal(select.tag, "select");
    assert.equal(select.parent.className, "select-wrap");
    assert.equal(select.parent.parent.tag, "label");
    assert.equal(select.disabled, false);
    assert.equal(typeof select.onchange, "function");
  }
});

test("the console saves only edited limits and preserves pending edits across language changes", async () => {
  const h = pane();
  await h.start();
  const field = h.get("max_concurrent_tasks");
  const label = () => h.labels.find(el => el.dataset.i === "maxTasks").textContent;
  assert.equal(label(), "Max concurrent tasks (1–20)");
  assert.equal(field.valueAsNumber, 10);
  const before = h.toolCalls().length;
  for (const value of ["0", "21", "2.5"]) {
    field.value = value;
    field.oninput();
    h.get("saveTimeouts").click();
  }
  assert.equal(h.toolCalls().length, before);
  field.value = "6";
  field.oninput();
  h.data.set = { ...h.data.get, advanced: { ...h.data.get.advanced, ui_language: "zh-CN" } };
  const switchZh = h.get("language").click();
  await h.drain();
  await switchZh;
  assert.equal(label(), "最大并发任务数（1–20）");
  assert.equal(field.valueAsNumber, 6);
  const advanced = { max_concurrent_tasks: 6 };
  h.data.set = { ...h.data.get, advanced: { ...h.data.get.advanced, ui_language: "zh-CN", ...advanced } };
  const save = h.get("saveTimeouts").click();
  assert.deepEqual(h.toolCalls().at(-1).params, { name: "codex_app_preferences", arguments: { action: "set", advanced } });
  await h.drain();
  await save;
  assert.equal(field.valueAsNumber, 6);
  assert.equal(h.get("notice").textContent, "已保存");
  h.get("timeout_seconds").value = "3600";
  h.get("timeout_seconds").oninput();
  h.data.get.advanced.max_concurrent_tasks = 8;
  const refresh = h.get("refresh").click();
  await h.drain();
  await refresh;
  assert.equal(h.get("timeout_seconds").valueAsNumber, 3600);
  assert.equal(field.valueAsNumber, 8);
  const next = h.get("saveTimeouts").click();
  assert.deepEqual(h.toolCalls().at(-1).params.arguments.advanced, { timeout_seconds: 3600 });
  await h.drain();
  await next;
});

test("late preference reads and host snapshots cannot undo a language save from either control", async () => {
  const h = pane();
  assert(h.get("language").disabled && h.get("ui_language").disabled);
  await h.start({ locale: "en" });
  const refresh = h.get("refresh").click();
  const stale = h.toolCalls().findLast(req => req.params.arguments.action === "get");
  const save = h.get("language").click();
  assert(h.get("language").disabled && h.get("ui_language").disabled);
  await h.get("ui_language").onchange();
  h.data.set = { ...h.data.get, updated_at: "2026-12-01T00:00:00.000Z", advanced: { ...h.data.get.advanced, ui_language: "zh-CN" } };
  while (!h.toolCalls().some(req => req.params.arguments.action === "set")) {
    const req = h.toolCalls().find(r => h.outstanding.has(r.id) && r.id !== stale.id);
    h.respond(req, { structuredContent: h.data[req.params.arguments.action] });
    await tick();
  }
  h.respond(h.toolCalls().at(-1), { structuredContent: h.data.set });
  await save;
  h.respond(stale, { structuredContent: h.data.get });
  await refresh;
  h.dispatch({ method: "ui/notifications/tool-result", params: { structuredContent: {
    preferences: h.data.get, jobs: [], drafts: [],
  } } });
  await h.drain();
  assert.equal(h.root.lang, "zh-CN");
  assert.equal(h.get("ui_language").value, "zh-CN");
  assert.equal(h.toolCalls().filter(req => req.params.arguments.action === "set").length, 1);
  h.get("ui_language").value = "en";
  const back = h.get("ui_language").onchange();
  assert(h.get("language").disabled && h.get("ui_language").disabled);
  h.data.set = h.data.get;
  await h.drain();
  await back;
  assert.equal(h.root.lang, "en");
  assert(!h.get("language").disabled && !h.get("ui_language").disabled);
});

test("workflow cards show all descriptions across locales and custom settings clear all highlights", async () => {
  const h = pane();
  await h.start({locale:"zh"});
  const label = key => h.labels.find(el=>el.dataset.i===key).textContent;
  const cards = ["interactive","default_fast","minimal"];
  for (const id of cards) {
    assert(html.includes('<button id="'+id+'"><strong data-i="'+id+'">'));
    assert(label("desc_"+id));
  }
  assert.deepEqual(cards.map(label),["任务选档","默认标准","默认精简"]);
  assert.equal(h.get("interactive")["aria-pressed"],"true");
  assert(h.get("presetDesc").hidden);
  h.data.set = {...h.data.get, advanced:{...h.data.get.advanced, ui_language:"en"}};
  const switchEn = h.get("language").click();
  await h.drain();
  await switchEn;
  assert.deepEqual(cards.map(label),["Choose per task","Standard defaults","Minimal defaults"]);
  assert.equal(h.toolCalls().length,7);
  h.get("confirm").checked = false;
  h.data.set = {...h.data.get,preset:"custom",confirm_before_write:false, advanced:{...h.data.get.advanced, ui_language:"en"}};
  const set = h.get("confirm").onchange();
  await h.drain();
  await set;
  assert(cards.every(id=>h.get(id)["aria-pressed"]==="false"));
  assert(!h.get("presetDesc").hidden);
  assert.equal(h.get("presetNote").textContent,"Custom");
});

test("reverse model controls load cached options, persist actual variants and refresh only by request", async () => {
  const h = pane();
  const models = JSON.parse(fs.readFileSync(new URL("../catalog/reverse-models.json",import.meta.url),"utf8"))
    .families.flatMap(({variants,...f}) => variants.map(v=>({...f,...v,sources:["remote_catalog","bridge_confirmed"]})));
  models.push({id:"other-model",visibility:"reference",sources:["desktop_observed"]},
    {id:"custom-verified",visibility:"primary",sources:["bridge_confirmed"]},
    {id:"gemini-4-hydrogen-tiered-high",visibility:"primary",sources:["bridge_confirmed"]});
  h.data.reverse_models = {models, sources:{}};
  await h.start({locale:"zh-CN"});
  const queries = () => h.toolCalls().filter(r=>r.params.arguments.action === "reverse_models");
  assert.equal(queries().length,0);
  h.dispatch({method:"ui/notifications/tool-result",params:{structuredContent:{
    preferences:h.data.get,jobs:[],drafts:[],reverse_models:h.data.reverse_models,
  }}});
  await h.drain();
  const select = h.get("reverseModel"), level = h.get("reverseEffort");
  const options = el => el.find(child=>child.tag==="option").map(child=>child.value);
  assert.equal(select.value,"auto");
  assert.match(h.get("reverseModelInfo").textContent,/Desktop Pro.*不跟随/);
  const main = ["auto","family:gemini-4-neon","family:gemini-4-carbon","family:gemini-4-hydrogen",
    "family:gemini-helium","family:claude-opus-5-5","family:claude-sonnet-5-5","id:custom-verified","custom"];
  assert.deepEqual(options(select),main);
  const toggle = h.get("showReference"), before = h.toolCalls().length;
  toggle.checked = true;
  toggle.onchange();
  assert(options(select).includes("id:other-model"));
  assert(options(select).includes("family:gemini-4-argon"));
  assert(options(select).includes("id:gemini-pro-orchestrator"));
  assert(!options(select).some(v=>v.includes("tiered")));
  toggle.checked = false;
  toggle.onchange();
  assert.deepEqual(options(select),main);
  assert.equal(h.toolCalls().length,before);
  assert(h.get("effortField").hidden && h.get("reverseCustom").hidden);
  h.get("advanced").open = true;
  const expand = h.get("advanced").ontoggle();
  await h.drain();
  await expand;
  const refresh = h.get("refresh").click();
  await h.drain();
  await refresh;
  assert.equal(queries().length,2);
  for (const q of queries()) assert.deepEqual(q.params.arguments,{action:"reverse_models",refresh:false,scan_history:false});
  async function save(action,expected) {
    h.data.set = {...h.data.get, advanced:{...h.data.get.advanced,reverse_model:expected}};
    const done = action();
    assert.deepEqual(h.toolCalls().at(-1).params,{name:"codex_app_preferences",arguments:{action:"set",advanced:{reverse_model:expected}}});
    await h.drain();
    await done;
  }
  select.value = "family:gemini-helium";
  await save(select.onchange,"gemini-helium-high");
  assert.deepEqual(options(level),["low","medium","high","xhigh"]);
  assert.equal(level.value,"high");
  select.value = "family:gemini-4-neon";
  await save(select.onchange,"gemini-4-neon-medium");
  assert(!h.get("effortField").hidden);
  assert.deepEqual(options(level),["low","medium","high","xhigh"]);
  level.value = "xhigh";
  await save(level.onchange,"gemini-4-neon-xhigh");
  assert.match(h.get("reverseModelInfo").textContent,/gemini-4-neon-xhigh.*桥接已验证.*在线模型目录/);
  select.value = "family:gemini-4-carbon";
  await save(select.onchange,"gemini-4-carbon-medium");
  assert.deepEqual(options(level),["low","medium","high"]);
  for (const family of ["claude-opus-5-5","claude-sonnet-5-5"]) {
    select.value = "family:" + family;
    await save(select.onchange,family + "-medium");
    assert.deepEqual(options(level),["low","medium","high"]);
    assert.equal(level.value,"medium");
  }
  select.value = "auto";
  await save(select.onchange,null);
  assert(h.get("effortField").hidden);
  select.value = "custom";
  select.onchange();
  assert(!h.get("reverseCustom").hidden);
  const field = h.get("reverseModelId"), button = h.get("saveReverseModel");
  field.value = "invalid model";
  const count = h.toolCalls().length;
  button.click();
  assert.equal(h.toolCalls().length,count);
  field.value = "next-new-v2";
  field.oninput();
  await save(button.onclick,"next-new-v2");
  assert.equal(field.value,"next-new-v2");
  const future = ["medium","max"].map(effort => ({
    id:"future-model-" + effort, family:"future-model", label:"Future Model", effort,
    default_effort:"medium", visibility:"primary", sources:["remote_catalog"],
  }));
  h.data.reverse_models = {models:[...models,...future,{id:"new-remote",visibility:"reference",sources:["agy_cli"]}],sources:{agy_cli:{status:"ok"}}};
  const update = h.get("refreshModels").click();
  assert(h.get("refreshModels").disabled);
  await h.get("refreshModels").click();
  await h.drain();
  await update;
  assert.equal(queries().length,3);
  assert.deepEqual(queries().at(-1).params.arguments,{action:"reverse_models",refresh:true,scan_history:true});
  assert(!options(select).includes("id:new-remote"));
  toggle.checked = true;
  toggle.onchange();
  assert(options(select).includes("id:new-remote"));
  assert.equal(field.value,"next-new-v2");
  assert.match(h.get("notice").textContent,/模型清单已更新/);
  select.value = "family:future-model";
  await save(select.onchange,"future-model-medium");
  assert.deepEqual(options(level),["medium","max"]);
  assert.equal(level.children.at(-1).textContent,"最大 (Max)");
  level.value = "max";
  await save(level.onchange,"future-model-max");
  h.data.set = {...h.data.get, advanced:{...h.data.get.advanced, reverse_model:"future-model-max", ui_language:"en"}};
  const switchEn = h.get("language").click();
  await h.drain();
  await switchEn;
  assert.equal(level.children.at(-1).textContent,"Max");
  assert.equal(h.get("refreshModels").textContent,"Refresh models");
  assert.equal(queries().length,3);
});

test("unknown saved IDs stay custom and a failed refresh reports the previous save time in both locales",async () => {
  const h = pane();
  h.data.get.advanced.reverse_model = "flash_lite";
  h.data.reverse_models = {models:[],sources:{ remote_catalog:{status:"failed",updated_at:"2026-01-15T10:20:30Z"} }};
  await h.start({locale:"zh-CN"});
  assert.equal(h.get("reverseModel").value,"custom");
  assert.equal(h.get("reverseModelId").value,"flash_lite");
  const refresh = async () => {
    const action = h.get("refreshModels").click();
    await h.drain();
    await action;
    return h.get("notice").textContent;
  };
  assert.match(await refresh(),/未能刷新.*保存时间.*2026/);
  h.data.set = {...h.data.get, advanced:{...h.data.get.advanced, ui_language:"en"}};
  const switchEn = h.get("language").click();
  await h.drain();
  await switchEn;
  assert.match(await refresh(),/Could not refresh.*saved on.*2026/);
  delete h.data.reverse_models.sources.remote_catalog.updated_at;
  assert.match(await refresh(),/bundled catalog/);
  assert.equal(h.get("reverseModelId").value,"flash_lite");
  assert(!h.toolCalls().some(r=>r.params.arguments.action==="set" && r.params.arguments.advanced?.reverse_model !== undefined));
});

test("active-only polling preserves steer text, falls back to a selectable link and never cancels on close", async () => {
  const h = pane();
  const job = { status: "running", local: true, title: "<img onerror=bad>", mode: "start", elapsed_seconds: 6,
    job_id: "demo", turn_id: "turn", phase: "running", deep_link: "codex://threads/01900000-0000-7000-8000-000000000001" };
  const delay = ms => [...h.timers.values()].find(t => t.delay === ms);
  await h.start();
  assert(!delay(2000));
  h.data.jobs.jobs = [job];
  h.dispatch({ method: "ui/notifications/tool-result", params: { structuredContent: {
    ...h.data.jobs, ...h.data.list, preferences: h.data.get, reverse_status: h.data.reverse_status } } });
  await h.drain();
  const list = h.get("jobs");
  assert.equal(list.find(el => el.tag === "strong")[0].textContent, job.title);
  await h.btn("jobs", "Copy link").click();
  assert.equal(list.find(el => el.selected)[0].value, job.deep_link);
  const input = list.find(el => el.placeholder === "Steer")[0];
  input.value = "keep this text";
  const poll = delay(2000).callback();
  h.visible(false);
  assert(!delay(2000));
  h.visible(true);
  assert.equal(h.outstanding.size, 1);
  await h.drain();
  await poll;
  assert.equal(list.find(el => el.placeholder === "Steer")[0].value, input.value);
  await h.btn("jobs", "Cancel").click();
  assert(h.btn("jobs", "Confirm · Cancel"));
  h.dispatch({ method: "ui/resource-teardown", id: "closing" });
  assert(!delay(2000));
  assert(!h.toolCalls().some(m => m.params.name === "codex_app_control"));
});

test("draft apply pins the preview and registration and discard require two explicit clicks", async () => {
  const h = pane();
  h.data.list.drafts = [{ draft_id: "demo", source: "project", status: "ready", changed_file_count: 1 }];
  await h.start();
  h.data.diff = { diff: "diff --git a/a b/a\n@@ -1 +1 @@\n-old\n+<img onerror=bad>", files: ["a"], snapshot: "reviewed" };
  h.data.apply = { status: "stale_preview" };
  h.data.discard = { status: "discarded" };
  h.data.enable_reverse = { registered: true, enabled: true };
  for (const [area, label, action] of [["drafts","Apply changes","apply"], ["drafts","Discard","discard"],
    ["reverseAction","Enable in Codex config.toml","enable_reverse"]]) {
    const btn = h.btn(area, label);
    const first = btn.click();
    await h.drain();
    await first;
    if (action === "apply") {
      const lines = h.get("drafts").find(el => el.tag === "pre")[0].find(el => el.tag === "span");
      assert.deepEqual(lines.map(line => line.className), ["file", "hunk", "del", "add"]);
      assert.equal(lines.map(line => line.textContent).join(""), h.data.diff.diff);
    }
    const calls = () => h.toolCalls().filter(m => m.params.arguments.action === action);
    assert.equal(calls().length, 0);
    const second = btn.click();
    await h.drain();
    await second;
    assert.equal(calls().length, 1);
    const args = calls()[0].params.arguments;
    assert.equal(args.confirm, true);
    if (action === "apply") assert.equal(args.snapshot, "reviewed");
  }
});

test("the pane targets only local job IDs and restricts steering to active ordinary turns", async () => {
  const h = pane();
  const job = { job_id: "owner", mode: "start", local: true, phase: "running", status: "running", turn_id: "turn", elapsed_seconds: 12 };
  h.data.jobs.jobs = [job, { ...job, job_id: "peer", local: false }, { ...job, job_id: "review", mode: "review" }];
  await h.start();
  const controls = () => h.toolCalls().filter(m => m.params.name === "codex_app_control").map(m => m.params.arguments);
  const list = h.get("jobs");
  const inputs = list.find(el => el.placeholder === "Steer");
  assert.equal(inputs.length, 1);
  assert.equal(list.find(el => el.textContent === "Cancel").length, 2);
  assert.equal(list.children[1].find(el => el.tag === "button").length, 0);
  h.data.steer = { status: "steered" };
  inputs[0].value = "check the tests";
  const sent = h.btn("jobs", "Send").click();
  await h.drain();
  await sent;
  assert.deepEqual(controls(), [{ action: "steer", job_id: "owner", prompt: "check the tests" }]);
  assert.equal(inputs[0].value, "");
  const cancel = h.btn("jobs", "Cancel");
  await cancel.click();
  assert.equal(controls().length, 1);
  h.data.cancel = { status: "cancelled" };
  h.data.jobs = { jobs: [] };
  const done = cancel.click();
  await h.drain();
  await done;
  assert.deepEqual(controls()[1], { action: "cancel", job_id: "owner" });
  assert(![...h.timers.values()].some(t => t.delay === 2000));
});

test("unconfirmed steering retains input and explains the outcome in both languages", async () => {
  for (const locale of ["zh","en"]) {
    const h = pane();
    h.data.jobs.jobs = [{job_id:"owner",mode:"start",local:true,phase:"running",status:"running",turn_id:"turn"}];
    await h.start({locale});
    const input = h.get("jobs").find(el => el.tag === "input" && el.placeholder)[0];
    input.value = "keep this text";
    for (const [status,expected] of [["uncertain",locale === "zh" ? /避免重复发送/ : /unconfirmed/],
      ["cancelling",locale === "zh" ? /正在取消/ : /Cancellation/]]) {
      h.data.steer = {status};
      const send = h.btn("jobs",locale === "zh" ? "发送" : "Send").click();
      await h.drain();
      await send;
      assert.match(h.get("notice").textContent,expected);
      assert.equal(input.value,"keep this text");
    }
  }
});

test("teardown drops queued reads and ignores late messages without sending job cancellation", async () => {
  const h = pane();
  h.respond(h.sent[0], { hostContext: {} });
  await tick();
  const pending = h.toolCalls();
  assert.equal(pending.length, 2);
  h.dispatch({ method: "ui/resource-teardown", id: "end" });
  for (const req of pending) h.respond(req, { structuredContent: {} });
  await tick();
  assert.equal(h.toolCalls().length, 2);
  assert.deepEqual(h.sent.at(-1), { id: "end", result: {}, jsonrpc: "2.0" });
});

test("held session bar and settings are bilingual, local-only and follow the existing jobs poll", async () => {
  assert.match(html, /id="heldSession" hidden/);
  assert.match(html, /@media \(max-width: 480px\)[^@]*#heldSession button/);
  for (const zh of [true, false]) {
    const h = pane();
    await h.start({ locale: zh ? "zh-CN" : "en", theme: zh ? "dark" : "light" });
    const bar = h.get("heldSession");
    assert(bar.hidden);
    const select = h.get("keep_session_after_turn");
    assert.equal(select.value, "off");
    assert.equal(h.get("settingsCollab").children.length, 4);
    assert.equal(select.parent.parent.children[0].textContent, zh ? "完成后保留会话" : "Keep session after turn");
    assert.deepEqual(select.children.map(o => o.value), ["off", "5m", "10m", "15m", "30m"]);
    assert.equal(select.children[0].textContent, zh ? "关闭（默认，完成后立即释放）" : "Off (release right after each turn)");
    assert.equal(select.children[2].textContent, zh ? "保留 10 分钟" : "Keep for 10 minutes");
    const set = async value => {
      select.value = value;
      const advanced = { keep_session_after_turn: value };
      h.data.set = { ...h.data.get, advanced: { ...h.data.get.advanced, ...advanced } };
      const save = select.onchange();
      assert.deepEqual(h.toolCalls().at(-1).params.arguments, { action: "set", advanced });
      await h.drain();
      await save;
    };
    await set("10m");
    const ids = { thread_id: "conversation", hold_id: "hold" };
    const held = { ...ids, local: true, title: "<unsafe> Long title", remaining_seconds: 595 };
    const poll = async session => {
      h.data.jobs.held_session = session;
      h.visible(false);
      h.visible(true);
      await h.drain();
    };
    const find = text => bar.find(el => el.textContent === text).length;
    await poll({ ...held, local: false });
    assert(!bar.hidden);
    assert(bar.find(el => /另一个 Antigravity 窗口|Another Antigravity window/.test(el.textContent)).length);
    assert.equal(bar.find(el => el.tag === "button").length, 0);
    for (const [action, label] of [
      ["release_session", zh ? "交还给 Codex 桌面端" : "Release to Codex App"],
      ["release_and_open_in_codex", zh ? "交还并在 Codex 中打开" : "Release & open in Codex"],
    ]) {
      await poll(held);
      assert(find(held.title) && find(zh ? "已保留会话" : "Session held") && find(zh ? "剩余 10 分钟" : "10m left"));
      const btn = h.btn("heldSession", label);
      await poll({ ...held, remaining_seconds: 534 });
      assert(find(zh ? "剩余 9 分钟" : "9m left"));
      assert.equal(h.btn("heldSession", label), btn);
      h.data[action] = { released: true, opened: action === "release_and_open_in_codex" ? false : undefined };
      h.data.jobs.held_session = null;
      const done = btn.click();
      assert.deepEqual(h.toolCalls().at(-1).params, { name: "codex_app_console", arguments: { action, ...ids } });
      await h.drain();
      await done;
      assert(bar.hidden);
      if (h.data[action].opened === false) assert.match(h.get("notice").textContent, /手动打开|manually/);
    }
    await poll(held);
    h.data.jobs.held_session = null;
    await set("off");
    assert(bar.hidden);
  }
});

test("question policy saves separately from draft isolation. Waiting tasks keep Cancel without a steer or answer input", async () => {
  for (const [lang, waiting, off, cancel] of [["zh-CN", "等待确认问题", "禁止 GPT 提问", "取消任务"], ["en", "Waiting for answers", "Disable Codex questions", "Cancel"]]) {
    const h = pane();
    h.data.jobs.jobs = [{ job_id: "task", status: "running", phase: "waiting_input", turn_id: "turn", local: true, mode: "start" }];
    await h.start({ locale: lang });
    const select = h.get("question_policy");
    assert.equal(select.value, "ask_user");
    assert.deepEqual(select.children.map(c => c.value), ["ask_user", "agent_triage", "agent_auto", "off"]);
    assert.equal(select.children.at(-1).textContent, off);
    assert.notEqual(h.get("draft_workspace").children[0].textContent, off);
    const jobs = h.get("jobs");
    assert(jobs.find(e => e.textContent === waiting).length);
    assert(h.btn("jobs", cancel));
    assert.equal(jobs.find(e => e.tag === "input" || e.tag === "textarea").length, 0);
    select.value = "agent_auto";
    const advanced = { question_policy: "agent_auto" };
    h.data.set = { ...h.data.get, advanced: { ...h.data.get.advanced, ...advanced } };
    const save = select.onchange();
    assert.deepEqual(h.toolCalls().at(-1).params.arguments, { action: "set", advanced });
    await h.drain();
    await save;
  }
});
