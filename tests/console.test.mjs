import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fixture, identity, root, readJson } from "./fixture.mjs";

const uri = "ui://codex-pair/console.html";
const title = "Codex Pair";
const mimeType = "text/html;profile=mcp-app";
const ui = { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [mimeType] } } };
const google = { extensions: { "com.google.antigravity/ui": {} } };
const thread = "01900000-0000-7000-8000-000000000001";
const unknown = "01900000-0000-7000-8000-000000000002";

test("console resource is fixed, self-contained, parseable and identical to the bundled HTML", async t => {
  const c = await fixture(t).connect();
  assert.deepEqual(c.capabilities, { tools: {}, resources: {} });
  const { resources } = await c.rpc("resources/list");
  assert.equal(resources.length, 1);
  assert.equal(resources[0].uri, uri);
  assert.equal(resources[0].title, title);
  assert.equal(resources[0].mimeType, mimeType);
  const html = fs.readFileSync(path.join(root, "assets/console.html"), "utf8");
  assert(html.includes(`<title>${title} v${identity.version}</title>`));
  assert.deepEqual((await c.rpc("resources/read", { uri })).contents, [{ uri, mimeType, text: html }]);
  assert(Buffer.byteLength(html) < 10 * 1024 * 1024);
  assert.doesNotMatch(html, /https?:\/\/|<script[^>]+src|<link\b|@import|\.innerHTML|insertAdjacentHTML|\bfetch\s*\(/i);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  new vm.Script(scripts[0][1]);
  await assert.rejects(c.rpc("resources/read", { uri: uri + "/../plugin.json" }), /Unknown resource/);
});

test("UI negotiation gates both discovery and invocation and an empty launch does no live work", async t => {
  const f = fixture(t);
  const { mcpServers } = readJson(path.join(root, "mcp_config.json"));
  assert.deepEqual(Object.keys(mcpServers), ["codex-app"]);
  const prefix = `mcp_${identity.name}_${Object.keys(mcpServers)[0]}_`;
  assert.equal(prefix.length, 25);
  for (const options of [{}, { extensions: { "io.modelcontextprotocol/ui": false } }, ui, google]) {
    const c = await f.connect(false, options);
    const { tools } = await c.rpc("tools/list");
    const app = tools.find(x => x.name === "codex_app_console");
    if (options !== ui && options !== google) {
      assert.equal(tools.length, 9);
      assert(!app);
      await assert.rejects(c.rpc("tools/call", { name: "codex_app_console", arguments: {} }), /Unknown tool/);
      continue;
    }
    assert.equal(tools.length, 12);
    assert.deepEqual(tools.filter(t => t._meta?.ui?.visibility?.includes("app")).map(t => t.name), ["codex_app_monitor_action"]);
    for (const tool of tools) assert((prefix + tool.name).length <= 64, prefix + tool.name);
    assert(app.description.includes(title));
    assert.deepEqual(app._meta.ui, { resourceUri: uri });
    assert.deepEqual(app._meta["com.google.antigravity/ui"].entrypoints,
      ["aux_pane", "global"].map(type => ({ type, title })));
    const snapshot = await c.data("console", {});
    assert.equal(snapshot.preferences.preset, "interactive");
    assert.equal(snapshot.preferences.advanced.keep_session_after_turn, "off");
    assert.equal(snapshot.preferences.advanced.inline_monitor_card, true);
    assert.equal(snapshot.held_session, null);
    assert.deepEqual(app.inputSchema.properties.action.enum, ["snapshot", "open_in_codex", "release_session", "release_and_open_in_codex"]);
    assert.deepEqual(snapshot.jobs, []);
    assert.deepEqual(snapshot.drafts, []);
    assert.equal(snapshot.reverse_status.registered, false);
    const { models, sources, revision } = snapshot.reverse_models;
    assert.equal(revision, 2);
    assert.equal(models.length, 32);
    assert.equal(models.filter(m => m.visibility === "primary").length, 21);
    const helium = models.filter(m => m.family === "gemini-helium");
    assert.deepEqual(helium.map(m => m.id), ["low", "medium", "high", "xhigh"].map(level => "gemini-helium-" + level));
    assert(helium.every(m => m.label === "Gemini Helium" && m.visibility === "primary" && m.default_effort === "high"));
    assert.equal(models.filter(m => m.kind === "orchestrator" && m.visibility === "reference").length, 2);
    assert(!models.some(m => /^(pro|flash|flash_lite)$/.test(m.id)));
    assert.equal(sources.remote_catalog.status, "not_loaded");
    assert(!Object.hasOwn(sources, "official_docs"));
    assert.equal(snapshot.doctor, null);
    assert.equal(snapshot.rate_limits, null);
  }
  assert.deepEqual(f.events(), []);
  for (const file of [f.state, f.preferences, f.env.PLUGIN_DATA, f.env.CODEX_HOME]) assert(!fs.existsSync(file));
  const c = await f.connect(false, ui);
  await Promise.all(["doctor", "rate_limits"].map(action => c.data("inspect", { action })));
  const before = f.events().length;
  const snapshot = await c.data("console", {});
  assert(snapshot.doctor.ok);
  assert.equal(snapshot.rate_limits.rateLimits.primary.usedPercent, 14);
  assert.equal(f.events().length, before);
});

function stub(f) {
  const script = path.join(f.dir, "handler.mjs");
  const log = path.join(f.dir, "handler.log");
  fs.writeFileSync(script, 'import fs from "node:fs"; fs.appendFileSync("handler.log", JSON.stringify(process.argv.slice(2)) + "\\n")');
  f.env.CODEX_BRIDGE_OPENER_JS = script;
  return () => fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
}

test("monitor preference is boolean, independently saved and retained across all work styles", async t => {
  const f = fixture(t), c = await f.connect(false, ui);
  const set = inline_monitor_card => c.data("preferences", { action: "set", advanced: { inline_monitor_card } },
    { error: typeof inline_monitor_card !== "boolean" });
  for (const bad of [null, "false", 0, {}]) await set(bad);
  assert(!fs.existsSync(f.preferences));
  const saved = await set(false);
  assert.equal(saved.initialized, false);
  assert.equal(readJson(f.preferences).advanced.inline_monitor_card, false);
  for (const preset of ["minimal", "interactive", "default_fast"]) {
    const prefs = await c.data("preferences", { action: "set", preset });
    assert.equal(prefs.preset, preset);
    assert.equal(prefs.advanced.inline_monitor_card, false);
  }
  assert.equal((await c.data("console", {})).preferences.advanced.inline_monitor_card, false);
  assert.equal((await c.data("preferences", { action: "reset" })).advanced.inline_monitor_card, true);
});

test("reverse defaults are validated and persist across presets without turning on the sidecar", async t => {
  const f = fixture(t);
  const c = await f.connect(false,ui);
  const set = reverse_model => ({ action:"set", advanced:{reverse_model} });
  assert.equal((await c.data("preferences",{action:"get"})).advanced.reverse_model, null);
  for (const model of ["", "x".repeat(121), "a b", "end\n", "\u001fhidden", "c\u0080", true]) {
    await c.data("preferences",set(model),{error:true});
  }
  assert(!fs.existsSync(f.preferences));
  const id = "z".repeat(120);
  await c.data("preferences",set(id));
  assert.equal((await c.data("preferences",{action:"set",preset:"minimal"})).advanced.reverse_model,id);
  assert.equal((await c.data("console",{})).preferences.advanced.reverse_model,id);
  assert.equal((await c.data("preferences",set(null))).advanced.reverse_model,null);
  for (const args of [{action:"reverse_models",refresh:1}, {action:"reverse_models",scan_history:"true"},
    {action:"reverse_models",cwd:f.dir}, {action:"models",scan_history:false}, {action:"reverse_status",refresh:true}]) {
    await c.call("inspect",args,{error:true});
  }
  assert.deepEqual(f.events(),[]);
});

test("only a persistent job, its known UUID or an owned thread can reach the OS handler", async t => {
  const f = fixture(t, { MOCK_THREAD_ID: thread });
  const calls = stub(f);
  const c = await f.connect(false, ui);
  const { job_id } = await c.data("start", { cwd: f.dir, prompt: "[hold]" });
  const open = (args, error = false) => c.data("console", { action: "open_in_codex", ...args }, { error });
  for (const args of [{ job_id }, { thread_id: thread }]) assert.equal((await open(args)).status, "opened");
  for (const args of [{}, { thread_id: unknown }, { job_id: unknown }, { thread_id: thread + "\n" },
    { thread_id: "codex://threads/" + thread }, { thread_id: thread + "&calc" }, { thread_id: 1 },
    { thread_id: thread, job_id }, { job_id, url: "anything" }, { job_id: "anything" }]) {
    await open(args, true);
  }
  assert.deepEqual(calls(), [["codex://threads/" + thread], ["codex://threads/" + thread]]);
  await c.close();
  const other = await f.connect(false, google);
  assert.equal((await other.data("console", { action: "open_in_codex", thread_id: thread })).status, "opened");
  assert.equal(calls().length, 3);
});

test("viewing keeps a session open, release checks both IDs and only opens after a confirmed exit", async t => {
  const f = fixture(t, { MOCK_THREAD_ID: thread });
  const calls = stub(f);
  const c = await f.connect(false, ui);
  await c.data("preferences", { action: "set", advanced: { keep_session_after_turn: "10m" } });
  const start = () => c.data("start", { cwd: f.dir, title: "My session", prompt: "hello", wait_seconds: 10 });
  const first = await start();
  const snapshot = async () => (await c.data("console", {})).held_session;
  const held = await snapshot();
  assert.equal(held.title, "My session");
  assert.equal(held.local, true);
  assert.equal(held.thread_id, thread);
  assert.equal(held.hold_id, first.hold_id);
  assert.equal(held.expires_at, first.hold_expires_at);
  assert(held.remaining_seconds > 0 && held.remaining_seconds <= 600);
  assert.equal(held.deep_link, "codex://threads/" + thread);
  await c.data("console", { action: "open_in_codex", job_id: first.job_id });
  assert.equal((await snapshot()).hold_id, held.hold_id);
  assert.equal(f.events("stdin/closed").length, 0);
  const args = { action: "release_session", thread_id: thread, hold_id: held.hold_id };
  for (const bad of [{ ...args, job_id: first.job_id }, { ...args, hold_id: undefined }, { ...args, thread_id: undefined }]) {
    await c.call("console", bad, { error: true });
  }
  assert.equal((await c.data("console", args)).released, true);
  assert.equal(f.events("process/exit").length, 1);
  assert.equal(await snapshot(), null);
  const second = await start();
  const open = { ...args, action: "release_and_open_in_codex" };
  for (const stale of [open, { ...open, thread_id: unknown, hold_id: second.hold_id }]) {
    const response = await c.data("console", stale);
    assert(!response.released && !response.opened);
  }
  assert.equal(calls().length, 1);
  assert.equal((await snapshot()).hold_id, second.hold_id);
  const result = await c.data("console", { ...open, hold_id: second.hold_id });
  assert(result.released && result.opened);
  assert.equal(f.events("process/exit").length, 2);
  assert.equal(await snapshot(), null);
  assert.deepEqual(calls(), [[held.deep_link], [held.deep_link]]);
  const third = await start();
  fs.writeFileSync(f.env.CODEX_BRIDGE_OPENER_JS, "process.exit(1)");
  const failed = await c.data("console", { ...open, hold_id: third.hold_id });
  assert(failed.released && !failed.opened);
  assert.equal(await snapshot(), null);
});

test("ephemeral job and thread are refused even when both IDs are well formed", async t => {
  const f = fixture(t, { MOCK_THREAD_ID: thread });
  const calls = stub(f);
  const c = await f.connect(false, google);
  const { job_id, thread_id } = await c.data("start", { prompt: "[hold]", ephemeral: true });
  assert.equal(thread_id, thread);
  for (const args of [{ job_id }, { thread_id }]) {
    await c.data("console", { action: "open_in_codex", ...args }, { error: true });
  }
  assert.deepEqual(calls(), []);
});

test("app-server ephemeral metadata prevents an accidental persistent link and ownership record", async t => {
  const f = fixture(t, { MOCK_THREAD_ID: thread, MOCK_EPHEMERAL: "1" });
  const calls = stub(f);
  const c = await f.connect(false, ui);
  const job = await c.data("start", { cwd: f.dir, prompt: "[hold]" });
  assert.equal(job.deep_link, null);
  assert.equal(job.ephemeral, true);
  await c.data("console", { action: "open_in_codex", thread_id: thread }, { error: true });
  assert.deepEqual(calls(), []);
});

test("sibling progress is visible without spilling prompt, key or reply and controls remain local", async t => {
  const f = fixture(t, { MOCK_THREAD_ID: thread });
  const calls = stub(f);
  const a = await f.connect();
  f.env.MOCK_THREAD_ID = unknown;
  const b = await f.connect(false, ui);
  const [one, two] = await Promise.all([
    a.data("start", { cwd: f.dir, prompt: "[hold] do not share", title: "Plan", client_request_key: "secret-key" }),
    b.data("start", { cwd: f.dir, prompt: "[hold]" }),
  ]);
  assert.notEqual(one.owner_pid, two.owner_pid);
  const file = path.join(f.env.PLUGIN_DATA, "jobs-snapshot.json");
  assert.equal(readJson(file).jobs.length, 2);
  for (const { jobs } of [await b.data("console", {}), await b.data("inspect", { action: "jobs" })]) {
    assert.equal(jobs.length, 2);
    const peer = jobs.find(row => !row.local);
    assert.equal(peer.owner_pid, one.owner_pid);
    assert.equal(peer.status, "running");
    assert.equal(peer.title, "Plan");
    assert.equal(peer.turn_id, one.turn_id);
    assert.equal(peer.deep_link, "codex://threads/" + thread);
    assert.equal(jobs.find(row => row.local).job_id, two.job_id);
  }
  const job_id = one.job_id;
  await b.data("console", { action: "open_in_codex", job_id });
  assert.deepEqual(calls(), [["codex://threads/" + thread]]);
  assert.match(await b.call("control", { action: "cancel", job_id }, { error: true }), /another bridge process/);
  await a.data("control", { action: "steer", job_id, prompt: "finish" });
  assert.equal((await a.data("wait", { job_id })).reply, "Steered response");
  assert.equal((await b.data("inspect", { action: "jobs", job_id })).status, "completed");
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /secret-key|do not share|Steered response|requestFingerprint|notices/);
  await a.close();
  assert.deepEqual(readJson(file).jobs.map(job => job.job_id), [two.job_id]);
  await b.close();
  assert(!fs.existsSync(file));
  assert(!fs.existsSync(file + ".lock"));
});

test("snapshot filters expired rows and dead owners without mutating a read-only launch", async t => {
  const f = fixture(t);
  const c = await f.connect(false, ui);
  const file = path.join(f.env.PLUGIN_DATA, "jobs-snapshot.json");
  fs.mkdirSync(f.env.PLUGIN_DATA);
  const raw = JSON.stringify({ jobs: [
    { owner_pid: 2147483647, job_id: "crashed", expires_at: Date.now() + 60000 },
    { owner_pid: process.pid, job_id: "expired", expires_at: Date.now() - 1 },
  ] });
  fs.writeFileSync(file, raw);
  assert.deepEqual((await c.data("console", {})).jobs, []);
  assert.equal(fs.readFileSync(file, "utf8"), raw);
  await c.data("start", { cwd: f.dir, prompt: "[hold]" });
  assert.equal(readJson(file).jobs.length, 1);
});

test("a history revert invalidates shared progress and retained rows expire while the owner stays alive", async t => {
  const f = fixture(t, { MOCK_THREAD_ID: thread, CODEX_BRIDGE_KEEP_ALIVE_MS: "2500" });
  const a = await f.connect();
  const b = await f.connect(false, ui);
  const { job_id } = await a.data("start", { cwd: f.dir, prompt: "test", wait_seconds: 5 });
  const trace = path.join(f.env.PLUGIN_DATA, "live", job_id + ".json");
  assert(fs.existsSync(trace));
  const preview = await a.data("revert", { action: "preview", thread_id: thread });
  const done = await a.data("revert", { action: "confirm", thread_id: thread, target_turn_id: preview.target_turn_id });
  assert.equal(done.status, "reverted");
  assert(!fs.existsSync(trace));
  assert.equal((await b.data("inspect", { action: "jobs", job_id })).status, "history_changed");
  const file = path.join(f.env.PLUGIN_DATA, "jobs-snapshot.json");
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && fs.existsSync(file)) await new Promise(resolve => setTimeout(resolve, 50));
  assert(!fs.existsSync(file));
  assert.deepEqual((await b.data("console", {})).jobs, []);
});
