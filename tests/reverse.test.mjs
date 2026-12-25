import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fork } from "node:child_process";
import { once } from "node:events";
import { gzipSync } from "node:zlib";
import { setTimeout as delay } from "node:timers/promises";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { fixture, root, readJson } from "./fixture.mjs";
import { absoluteDirectoryPath, listProjects, resolveProject } from "../scripts/lib/reverse-projects.mjs";
import { desktopDataDir } from "../scripts/lib/reverse-transcript.mjs";
import { resolveReverseModel, resolveModelSelection, validateCatalog } from "../scripts/lib/reverse-models.mjs";

const baseline = () => readJson(path.join(root, "catalog/reverse-models.json"));
const bundledCount = baseline().families.flatMap(f => f.variants).length;

function config(f) {
  fs.mkdirSync(f.env.CODEX_HOME,{recursive:true});
  return path.join(f.env.CODEX_HOME,"config.toml");
}

test("TOML block round-trips comments, BOM, strings and mixed line endings byte for byte", async t => {
  const f = fixture(t);
  const file = config(f);
  const { data } = await f.connect();
  for (const content of ["", "# one\n", "# literal\r\n\r\n[other]\r\na = 12",
      '\uFEFF# comment\r\nmodel="xyz"\r\n\n[profiles."多语言"]\r\nkey = [\r\n 1, # test\r\n 2,\r\n]\r\n',
      'msg = """\n[mcp_servers.antigravity_bridge]\n# BEGIN codex-pair managed reverse MCP\n"""\n'+
      Array.from({length:450},(_,i)=>"# comment " + i).join("\n") + "\n[mcp_servers.other]\ncommand = 'node'\n",
    ]) {
    fs.writeFileSync(file,content);
    const original = fs.readFileSync(file);
    assert(JSON.parse(f.cli(["--enable-reverse"])).registered);
    const enabled = fs.readFileSync(file,"utf8");
    assert(enabled.startsWith(content));
    assert.match(enabled.slice(content.length), /^# BEGIN codex-pair managed reverse MCP$/m);
    assert.match(enabled, /^# END codex-pair managed reverse MCP$/m);
    assert.match(enabled,/env_vars = \["CODEX_AGY_BRIDGE_ORIGIN", "CODEX_AGY_BRIDGE_CHAIN_ID"\]/);
    assert.match(enabled,/tool_timeout_sec = 43260/);
    const status = JSON.parse(f.cli(["--reverse-status","--json"]));
    assert(status.registered && status.managed && !status.conflict && !status.online);
    await data("preferences",{action:"enable_reverse",confirm:true});
    assert.equal(fs.readFileSync(file,"utf8"),enabled);
    await data("preferences",{action:"disable_reverse",confirm:true});
    assert.deepEqual(fs.readFileSync(file),original);
  }
  assert.deepEqual(fs.readdirSync(f.env.CODEX_HOME),["config.toml"]);
});

test("a 2.2 reverse registration is detected, guarded and left for the old plugin to disable", async t => {
  const f = fixture(t, { MOCK_CHECK_GUARD: "1" });
  const file = config(f);
  f.cli(["--enable-reverse"]);
  const legacy = fs.readFileSync(file, "utf8").replaceAll("codex-pair managed reverse MCP",
    "antigravity-codex-pair managed reverse MCP").replace(/^args = .*$/m,
    'args = ["old/antigravity-codex-pair/scripts/antigravity-mcp.mjs"]');
  fs.writeFileSync(file, legacy);
  const status = JSON.parse(f.cli(["--reverse-status", "--json"]));
  assert(status.registered && status.enabled && status.conflict && !status.managed);
  assert.match(status.message, /--disable-reverse.*antigravity-codex-pair/);
  const { call, data } = await f.connect();
  for (const action of ["enable_reverse", "disable_reverse"]) {
    assert.match(await call("preferences", { action, confirm: true }, { error: true }), /--disable-reverse/);
    assert.equal(fs.readFileSync(file, "utf8"), legacy);
  }
  await data("start", { cwd: f.dir, prompt: "OK", wait_seconds: 4 });
  assert(f.events("guard")[0].params.args.includes("mcp_servers.antigravity_bridge.enabled=false"));
});

test("TOML manager refuses unmanaged, malformed, duplicated and edited registrations", async t => {
  const f = fixture(t);
  const file = config(f);
  const { data } = await f.connect();
  await data("preferences",{action:"enable_reverse"},{error:true});
  assert(!fs.existsSync(file));
  f.cli(["--enable-reverse"]);
  const managed = fs.readFileSync(file,"utf8");
  for (const content of ['[mcp_servers."antigravity_bridge"]\ncommand = "custom"\n',
    'mcp_servers.antigravity_bridge.command = "mine"',
    '[mcp_servers]\nantigravity_bridge = { command = "custom" }',
    'mcp_servers = { antigravity_bridge = { command = "custom" } }',
    '[[bad]\n', '[foo]\nkey = [', '[foo]\nkey = "abc', 'x = 1\nx = 2\n', managed + managed,
    managed.replace("43260","20"), managed.replace("# BEGIN codex-pair", "# BEGIN antigravity-codex-pair"),
    '# BEGIN codex-pair managed reverse MCP\n']) {
    fs.writeFileSync(file,content);
    assert.equal((await data("inspect", { action: "reverse_status" })).conflict, true);
    for (const action of ["enable_reverse","disable_reverse"]) {
      await data("preferences",{action, confirm:true},{error:true});
      assert.equal(fs.readFileSync(file,"utf8"),content);
    }
  }
});

test("forward child guard is scoped and applies the configuration override only while registered", async t => {
  const f = fixture(t, { MOCK_CHECK_GUARD: "1" });
  const { data } = await f.connect();
  const start = () => data("start", { cwd: f.dir, prompt: "OK", wait_seconds: 4 });
  await start();
  f.cli(["--enable-reverse"]);
  await start();
  f.cli(["--disable-reverse"]);
  await start();
  const guards = f.events("guard").map(e => e.params);
  assert.deepEqual(guards.map(x => x.args.includes("mcp_servers.antigravity_bridge.enabled=false")),[false,true,false]);
  assert(guards.every(x=> x.origin === "antigravity" && x.chain));
  assert.equal(new Set(guards.map(x=>x.chain)).size,3);
  f.env.CODEX_AGY_BRIDGE_ORIGIN = "antigravity";
  const blocked = await f.connect(true);
  assert(!Object.hasOwn(blocked.handshake, "instructions"));
  assert.deepEqual((await blocked.rpc("tools/list")).tools,[]);
  assert.match((await blocked.data("start",{cwd:f.dir,prompt:"call back"},{error:true})).message,/Recursion guard/);
  f.env.CODEX_AGY_BRIDGE_ORIGIN = "";
  const independent = await f.connect(true);
  assert.equal((await independent.rpc("tools/list")).tools.length,5);
  const offline = await independent.data("inspect",{action:"status"},{error:true});
  assert.match(offline.message,/Open Antigravity Desktop.*Codex Reverse Bridge.*sidecar:\/\/dashboard/);
});

test("reverse discovery explains how to continue, wait, recover a chat and limit model scans", async t => {
  const client = await fixture(t).connect(true);
  const { instructions } = client.handshake;
  assert(instructions.length <= 512);
  assert.match(instructions, /^.{0,75}antigravity_continue.*conversation_id/);
  assert.match(instructions, /antigravity_start only.*new topic.*model.*project/);
  assert.match(instructions, /job_id.*antigravity_wait.*antigravity_control/);
  assert.match(instructions, /antigravity_inspect\(action="conversations"\).*first/);
  assert.match(instructions, /never.*busy.*fail.*uncertain/i);

  const { tools } = await client.rpc("tools/list");
  const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]));
  const expected = {
    start: [["prompt"], /new independent.*antigravity_continue.*antigravity_wait/i],
    continue: [["conversation_id", "prompt"], /default.*follow-ups.*conversation_id.*model.*project/i],
    wait: [["job_id"], /running.*same job_id.*conversation_id.*antigravity_continue/],
    control: [["job_id", "action"], /wait only.*still run/i],
    inspect: [["action"], /conversations.*recover.*conversation_id.*explicit request/i],
  };
  assert.equal(tools.length, Object.keys(expected).length);
  for (const [name, [required, guidance]] of Object.entries(expected)) {
    const { description, inputSchema } = byName["antigravity_" + name];
    assert.match(description, guidance);
    assert.deepEqual(inputSchema.required, required);
    assert.equal(inputSchema.additionalProperties, false);
    for (const [field, spec] of Object.entries(inputSchema.properties)) {
      if (field !== "action") assert(spec.description?.trim(), name + "." + field);
    }
  }
  const start = byName.antigravity_start.inputSchema.properties;
  assert.match(start.title.description, /120/);
  assert.match(start.model.description, /refresh only on explicit request/i);
  assert.match(byName.antigravity_continue.inputSchema.properties.conversation_id.description, /reuse across turns/i);
  assert.match(byName.antigravity_wait.inputSchema.properties.wait_seconds.description, /0.*without waiting/);
});

test("continue reports all creation-only fields before sending and still rejects unrelated invalid input", async t => {
  const { data } = await fixture(t).connect(true);
  const reject = args => data("continue", { conversation_id: "chat", prompt: "sensitive", ...args }, { error: true });
  const fields = { model: "Neon", effort: "high", cwd: "private-path", project_id: "private-project", require_project: true, title: "private-title" };
  for (const extra of [{ model: "Neon" }, fields]) {
    const { message } = await reject(extra);
    for (const key of Object.keys(extra)) assert(message.includes(key));
    assert.match(message, /not sent.*model and project.*remove.*retry antigravity_continue.*same conversation_id/i);
    assert.match(message, /directories.*prompt.*antigravity_start.*explicitly.*model or project/i);
    assert.doesNotMatch(message, /sensitive|private-|Neon/);
  }
  assert.equal((await reject({ other: true })).message, "Invalid other");
  assert.equal((await reject({ timeout_seconds: 0 })).message, "Invalid timeout_seconds");
  assert.equal((await reject({ prompt: " " })).message, "Invalid prompt");
});

function checkScope(data, id, resolution, model = "pro") {
  assert.equal(data.conversation_scope, id === null ? "standalone" : "project");
  assert.equal(data.project_id, id);
  assert.equal(data.project_matched, id !== null);
  assert.equal(data.project_resolution, resolution);
  assert.equal(data.model_requested, model);
  assert(Array.isArray(data.notices));
}

function writeProject(dir, file, id, resources, extra = {}) {
  fs.writeFileSync(path.join(dir, file), JSON.stringify({ id, projectResources: { resources }, ...extra }));
}
const folder = dir => ({ folderUri: pathToFileURL(dir).href });

test("project resolver rejects incomplete Windows paths, accepts UNC shares and locates sidecar data", () => {
  for (const p of ["C:relative", "\\folder", "/folder", "//host", "\\\\?\\C:\\dir", "\\\\.\\pipe\\x"]) {
    assert.equal(absoluteDirectoryPath(p, "win32"), false, p);
  }
  for (const p of ["D:/dir", "c:\\", "\\\\host\\share", "//host/share/folder"]) {
    assert.equal(absoluteDirectoryPath(p, "win32"), true, p);
  }
  const expected = path.join(root, "app");
  assert.equal(desktopDataDir({ ANTIGRAVITY_EXECUTABLE_DATA_DIR: path.join(expected, "sidecar_data", "a", "b") }), expected);
  assert.equal(desktopDataDir({ ANTIGRAVITY_EXECUTABLE_DATA_DIR: path.join(expected, "sidecar_data") }), expected);
  assert.equal(desktopDataDir({ ANTIGRAVITY_SIDECAR_APP_DATA_DIR: expected, ANTIGRAVITY_EXECUTABLE_DATA_DIR: path.join(root, "sidecar_data") }), expected);
  assert.equal(path.basename(desktopDataDir({})), "antigravity");
});

test("registry diagnostics, mixed roots, nested projects, explicit disambiguation and missing records", t => {
  const { dir } = fixture(t);
  const projects = path.join(dir, "registry");
  const a = path.join(dir, "空 格 #1 %");
  const b = path.join(a, "nested"), cwd = path.join(b, "here"), other = path.join(dir, "else");
  for (const p of [cwd, other, a + "-sibling"]) fs.mkdirSync(p, { recursive: true });
  assert.equal(listProjects(projects).projects_readable, false);
  assert.equal(resolveProject(projects, { cwd }).project_resolution, "registry_missing");
  assert.throws(() => resolveProject(projects, { cwd, require_project:true }), /required/);
  fs.mkdirSync(projects);
  assert.equal(resolveProject(projects, { cwd }).project_resolution, "unmatched_cwd");
  assert.deepEqual(listProjects(projects).projects, []);
  fs.writeFileSync(path.join(projects, "bad.json"), "{");
  writeProject(projects, "internal.json", "internal", [folder(cwd)], { sidecar: null });
  writeProject(projects, "empty.json", "empty", []);
  writeProject(projects, "ordinary.JSON", "ordinary", [null, folder(a), { folderUri: "invalid" }, folder(a)]);
  writeProject(projects, "more.json", "ordinary", [{ gitFolder: folder(other) }]);
  writeProject(projects, "git.json", "git", [{ gitFolder: folder(b) }, folder(b)]);
  const result = listProjects(projects);
  assert.equal(result.projects_readable, true);
  assert.equal(result.projects.length, 3);
  assert.equal(result.projects.find(p => p.project_id === "ordinary").folder_count, 2);
  assert.deepEqual(result.diagnostics, { skipped_files: 1, skipped_resources: 2, excluded_sidecars: 1 });
  assert.deepEqual(listProjects(projects, cwd).projects.map(p=>p.project_id).sort(), ["git","ordinary"]);
  assert.equal(resolveProject(projects, { cwd: a }).project_id, "ordinary");
  assert.equal(resolveProject(projects, { cwd: a + "-sibling" }).project_id, null);
  assert.equal(resolveProject(projects, { cwd: other }).project_id, "ordinary");
  assert.equal(resolveProject(projects, { project_id:"empty" }).project_id,"empty");
  assert.throws(() => resolveProject(projects, { project_id:"internal" }), /Unknown/);
  assert.throws(() => resolveProject(projects, { project_id:"empty", cwd }), /outside/);
  const exact = resolveProject(projects, { cwd });
  assert.equal(exact.project_id, "git");
  assert.equal(exact.relative_dir, "here");
  if (process.platform === "win32") {
    const changedCase = cwd.replace(/^[a-z]/i, letter => letter === letter.toUpperCase() ? letter.toLowerCase() : letter.toUpperCase());
    assert.equal(resolveProject(projects, { cwd: changedCase }).project_id, "git");
  }
  writeProject(projects, "tie.json", "another", [folder(b)]);
  assert.throws(() => resolveProject(projects, { cwd }), /Ambiguous/);
  assert.equal(resolveProject(projects, { cwd, project_id:"git" }).project_resolution, "explicit_project");
  assert.throws(() => resolveProject(projects, { cwd: path.join(dir,"not-there") }), /existing/);
  assert.throws(() => resolveProject(projects, { cwd: "relative" }), /absolute/);
});

test("standalone Desktop accepts only a prompt, isolates agentapi and preserves scope for ten turns", { timeout: 45000 }, async t => {
  const f = fixture(t);
  const desktop = await mockDesktop(f, { discoverApp: true });
  try {
    desktop.wrapped = true;
    const { rpc, data } = await f.connect(true);
    const tools = (await rpc("tools/list")).tools;
    assert.equal(tools.length, 5);
    assert.deepEqual(tools.find(t => t.name === "antigravity_start").inputSchema.required, ["prompt"]);
    const first = await data("start", { prompt: "General question" });
    const { conversation_id } = first;
    const body = desktop.requests[0].body;
    assert(!Object.hasOwn(body, "projectId"));
    assert.equal(body.model, "pro");
    assert.match(body.prompt[0].text, /Conversation scope: standalone\./);
    assert(!body.prompt[0].text.includes(f.dir));
    for (let n = 1; n <= 10; n++) {
      const job = n === 1 ? first : await data("continue", { conversation_id, prompt: "follow " + n });
      checkScope(job, null, "no_cwd");
      const response = await data("wait", { job_id: job.job_id });
      checkScope(response, null, "no_cwd");
      assert.equal(response.reply, "Desktop answer " + n);
      assert.equal(response.reply_truncated, false);
    }
    const turns = desktop.requests.filter(r => r.url === "/mock-user");
    assert.equal(turns.length, 9);
    assert(turns.every(r => r.body.project === null && r.body.prompt.includes("Conversation scope: standalone.")));
    const [record] = (await data("inspect", { action: "conversations" })).conversations;
    checkScope(record, null, "no_cwd");
    assert.equal(record.active, false);
    assert(!JSON.stringify(record).includes("General question"));
  } finally { await desktop.stop(); }
});

test("MCP project inspection, field validation, explicit selection and fallback never silently switch a requested workspace", async t => {
  const f = fixture(t);
  const desktop = await mockDesktop(f);
  try {
    const { data } = await f.connect(true);
    const cwd = desktop.cwd;
    const dir = desktop.projects;
    writeProject(dir, "internal.json", "hidden", [folder(cwd)], { sidecar: {} });
    writeProject(dir, "other.JSON", "other", [folder(path.dirname(cwd))]);
    fs.writeFileSync(path.join(dir,"corrupt.json"),"not-json");
    const status = await data("inspect", { action:"status" });
    assert(status.projects_readable);
    assert.equal(status.agentapi_exe_configured, false);
    const list = await data("inspect", { action: "projects", cwd });
    assert.equal(list.diagnostics.skipped_files, 1);
    assert.deepEqual(list.projects.map(p => p.project_id).sort(), ["child","other","parent"]);
    for (const args of [{action:"status",cwd},{action:"conversations",cwd},{action:"projects", project_id:"other"},
      {action:"resolve_project"}, {action:"projects",cwd:"   "}]) await data("inspect",args,{error:true});
    for (const args of [{cwd}, {project_id:"missing"}, {cwd:f.dir,project_id:"other"}, {project_id:"hidden"},
      {require_project:true}, {require_project:"false"}, {require_project:1}, {project_id:"  "}, {model:""},
      {cwd:"relative"}, {cwd:path.join(f.dir,"none")}]) await data("start",{prompt:"reject",...args},{error:true});
    assert.equal(desktop.requests.length, 0);
    const model = "gemini-4-neon-xhigh";
    const explicit = await data("start",{prompt:"pick",project_id:"other",cwd,model,require_project:true});
    checkScope(explicit,"other","explicit_project",model);
    const body = desktop.requests[0].body;
    assert.equal(body.projectId, "other");
    assert.equal(body.model, model);
    checkScope(await data("wait",{job_id:explicit.job_id}),"other","explicit_project",model);
    const byId = await data("start",{prompt:"project only",project_id:"parent"});
    checkScope(byId,"parent","explicit_project");
    await data("wait",{job_id:byId.job_id});
    for (const reason of ["unmatched_cwd", "registry_missing"]) {
      if (reason === "registry_missing") fs.renameSync(dir, path.join(f.dir,"registry-offline"));
      const job = await data("start",{prompt:"General",cwd:f.dir,require_project:false});
      checkScope(job,null,reason);
      assert.match(job.notices.join(" "),/no project workspace/);
      const last = desktop.requests.filter(r=>r.url.endsWith("CreateConversation")).at(-1).body;
      assert(!Object.hasOwn(last,"projectId"));
      assert(!last.prompt[0].text.includes(f.dir));
      await data("wait",{job_id:job.job_id});
      await data("start",{prompt:"requires files",cwd:f.dir,require_project:true},{error:true});
    }
    assert.equal((await data("inspect",{action:"status"})).projects_readable, false);
    const saved = await data("inspect",{action:"conversations"});
    assert.equal(saved.conversations.length,4);
    checkScope(saved.conversations.find(row => row.conversation_id === explicit.conversation_id),"other","explicit_project",model);
  } finally { await desktop.stop(); }
});

const responseStep = (content, overrides = {}) => ({
  step_index: 8, created_at: "2026-01-01T00:00:08Z", type:"PLANNER_RESPONSE", status:"DONE",
  content, thinking:"private thoughts", ...overrides,
});
const userStep = content => ({ type: "USER_INPUT", status:"DONE", content });

test("model selection respects explicit IDs, default families, exact variants and alias boundaries", () => {
  const resolve = (model, effort, defaultModel) => resolveReverseModel({ model, effort, defaultModel, catalog:baseline() });
  assert.equal(resolve(), "pro");
  for (const alias of ["flash", "flash_lite", "pro"]) {
    assert.equal(resolve(alias, undefined, "other"), alias);
    assert.throws(() => resolve(alias, "high"), /alias/i);
    assert.throws(() => resolve(undefined, "low", alias), /model/i);
  }
  assert.equal(resolve("gemini-4-neon", "xhigh"), "gemini-4-neon-xhigh");
  assert.equal(resolve("gemini-4-neon-low", "low"), "gemini-4-neon-low");
  assert.equal(resolve(undefined, "low", "gemini-4-neon-xhigh"), "gemini-4-neon-low");
  assert.equal(resolve(undefined, "high", "gemini-4-carbon"), "gemini-4-carbon-high");
  assert.throws(() => resolve(undefined, "medium", "unknown"), /specify model/i);
  assert.throws(() => resolve("gemini-4-neon-low", "high"), /conflict/);
  assert.throws(() => resolve("gemini-4-carbon", "xhigh"), /low, medium, high/);
  assert.equal(resolve("gemini-4-carbon-xhigh"), "gemini-4-carbon-xhigh");
  assert.equal(resolve("future-model-v19", undefined, "flash"), "future-model-v19");
  const catalog = baseline();
  catalog.families[0] = { ...catalog.families[0], family:"future-model", default_effort:null,
    variants:[{id:"future-model-low",effort:"low"},{id:"future-model-xhigh",effort:"xhigh"}] };
  assert.throws(() => resolveReverseModel({ catalog, model: "future-model", effort: "high" }), /low, xhigh/);
  assert.throws(() => resolveReverseModel({ catalog, model: "future-model" }), e => e.details.error_code === "effort_required");
});

test("Helium defaults to high and Gemini display names preserve existing wire IDs", () => {
  const catalog = validateCatalog(baseline());
  const pick = model => resolveModelSelection({catalog, model});
  for (const name of ["Gemini Helium", "Helium", "氦"]) {
    const row = pick(name);
    assert.equal(row.model_requested, "gemini-helium-high");
    assert.equal(row.effort_source, "catalog_default");
    assert.match(row.notices[0], /Gemini Helium.*high/);
  }
  assert.equal(pick("氦超高").model_requested, "gemini-helium-xhigh");
  assert.equal(pick("Helium low").model_requested, "gemini-helium-low");
  for (const name of ["Neon", "Carbon", "Hydrogen", "Argon"]) {
    const id = "gemini-4-" + name.toLowerCase() + "-high";
    assert.equal(pick("Gemini " + name + " high").model_requested, id);
    assert.equal(pick("Gemini 4 " + name + " high").model_requested, id);
  }
});

test("display names, localized effort, ambiguity and unknown IDs are resolved without guessing", () => {
  const catalog = baseline();
  catalog.families.push({
    family:"future-model",label:"Future Model",aliases:["Future"],kind:"model",visibility:"primary",
    plans:[],default_effort:"medium",variants:[{id:"future-model-medium",effort:"medium"},{id:"future-model-max",effort:"max"}],
  });
  validateCatalog(catalog);
  const pick = (model, effort) => resolveModelSelection({catalog, model, effort});
  for (const [expected, names] of Object.entries({low:["低","低档","low"],medium:["中","中档","MED","medium"],
    high:["高","高档","High"],xhigh:["超高","extra","extra high","extra_high","xhigh"],max:["最大","最大档","max"]})) {
    const family = expected === "max" ? "Future" : "Neon";
    for (const name of names) {
      const row = pick(family, name);
      assert.equal(row.effort_source, "explicit");
      assert.equal(row.model_requested, (expected === "max" ? "future-model-" : "gemini-4-neon-") + expected);
      assert.deepEqual(pick(family + " (" + name + ")"), row);
    }
  }
  assert.equal(pick("Gemini 4 Neon（Extra）").model_requested,"gemini-4-neon-xhigh");
  assert.equal(pick("氖超高").model_requested,"gemini-4-neon-xhigh");
  assert.equal(pick("carbon 高").model_requested,"gemini-4-carbon-high");
  assert.equal(pick("Future Model MAX").model_requested,"future-model-max");
  assert.equal(pick("Claude Sonnet 5.5 高").model_requested,"claude-sonnet-5-5-high");
  for (const family of ["Opus","Sonnet"]) {
    assert.throws(() => pick(family,"max"), /low, medium, high/);
    assert.throws(() => pick(family + " 最大档"), e => e.details.error_code === "unsupported_effort");
  }
  assert.equal(pick("Orchestrator (Carbon)").model_requested,"gemini-pro-orchestrator");
  for (const name of ["Neon","Claude Opus 5.5","Gemini 4 Carbon"]) {
    const row = pick(name);
    assert.match(row.model_requested,/-medium$/);
    assert.equal(row.effort_source,"catalog_default");
    assert.match(row.notices[0],/medium/);
  }
  for (const bad of ["Carbon 超高","Opus extra","Neon 最大","Future extra","Orchestrator (Carbon) 高"]) {
    assert.throws(() => pick(bad), e => e.details.error_code === "unsupported_effort");
  }
  assert.throws(() => pick("Gemini 4"), e => e.details.error_code === "ambiguous_model" && e.details.candidates.length >= 3);
  assert.throws(() => pick("Neon 超高","high"), /conflict/);
  assert.throws(() => pick("Gemini 5 Nova"), /complete model ID/);
  assert.throws(() => pick("gemini-5-nova","high"), /complete model ID/);
  assert.throws(() => pick("gemini-4-hydrogen-tiered-high"), /internal/);
  assert.equal(pick("gemini-5-nova-high").model_requested,"gemini-5-nova-high");
});

test("catalog rejects invalid shapes, duplicate IDs, name collisions, reserved aliases and unusable defaults", () => {
  for (const corrupt of [
    c => c.revision = 0, c => c.schema_version = 2, c => c.updated_at = "yesterday", c => c.fields = [],
    c => c.families[0].variants[0].id = c.families[1].variants[0].id,
    c => c.families[0].aliases.push("Flash Lite"), c => c.families[0].aliases.push("Carbon"),
    c => c.families[0].variants[0].id = "pro", c => c.families[0].label = "<script>",
    c => c.families[0].variants[0].id = "foo-tiered-high", c => c.families[1].default_effort = "xhigh",
    c => c.families[0].variants[0].effort = "high", c => c.families[0].variants[0].replaced_by = "missing",
  ]) {
    const c = baseline();
    corrupt(c);
    assert.throws(() => validateCatalog(c), /Invalid reverse model catalog/);
  }
});

test("Desktop applies saved preferences on new starts only and records the reported model across processes", async t => {
  const f = fixture(t);
  f.env.CODEX_BRIDGE_REVERSE_MODELS_FILE = path.join(f.dir, "isolated", "catalog.json");
  const desktop = await mockDesktop(f);
  try {
    const client = await f.connect(true), forward = await f.connect();
    const { tools } = await client.rpc("tools/list");
    const effort = tools.find(t => t.name === "antigravity_start").inputSchema.properties.effort;
    assert.equal(effort.maxLength,32);
    assert.equal(effort.minLength,1);
    assert.equal(effort.enum,undefined);
    for (const args of [{action:"models",cwd:f.dir}, {action:"models",scan_history:"true"},
      {action:"models",refresh:0}, {action:"status",include_reference:false}, {action:"models",include_reference:1},
      {action:"status",refresh:false}, {action:"projects",scan_history:true}]) {
      await client.data("inspect", args, {error:true});
    }
    for (const args of [{model:"gemini-4-carbon",effort:"xhigh"}, {model:"pro",effort:"low"},
      {model:"gemini-4-neon-low",effort:"high"}, {effort:"high"}, {effort:"ultra"}, {effort:" ".repeat(32)+"x"}]) {
      await client.data("start", {prompt:"never send",...args}, {error:true});
    }
    assert.equal(desktop.requests.length, 0);
    const saved = "gemini-4-neon-xhigh";
    await forward.data("preferences", {action:"set", advanced:{reverse_model:saved}});
    let model = saved;
    desktop.writeTurn = ({prompt,line}) => {
      line(userStep(prompt));
      line(responseStep("This is private", {model, input_tokens:101, cache_read_tokens:0, output_tokens:12}));
    };
    const start = await client.data("start",{prompt:"Private question"});
    assert.equal(start.model_requested, saved);
    assert.equal(desktop.requests[0].body.model, saved);
    const wait = job => client.data("wait",{job_id:job.job_id});
    const receipt = await wait(start);
    assert.equal(receipt.model_reported,saved);
    assert.equal(receipt.model_match,true);
    assert.equal(receipt.model_match_status,"exact");
    assert.equal(receipt.model_source,"console_default");
    assert.equal(receipt.effort_source,"console_default");
    assert.deepEqual(receipt.usage,{input_tokens:101, cache_read_tokens:0, output_tokens:12});
    const catalog = await client.data("inspect",{action:"models"});
    assert.equal(catalog.models.length,21);
    assert.deepEqual(await forward.data("inspect",{action:"reverse_models"}),
      await client.data("inspect",{action:"models",include_reference:true}));
    assert.deepEqual(catalog.models.find(row => row.id === saved).sources, ["bundled","bridge_confirmed"]);
    const raw = fs.readFileSync(f.env.CODEX_BRIDGE_REVERSE_MODELS_FILE,"utf8");
    assert.doesNotMatch(raw,/private|question|tokens|conversation|job_id|prompt|path/i);
    assert(!fs.existsSync(path.join(f.env.PLUGIN_DATA,"reverse-models.json")));
    model = "gemini-4-neon-low";
    const switched = await client.data("start",{prompt:"effort only",effort:"low"});
    assert.equal(switched.model_requested,model);
    assert.equal(switched.model_source,"console_default");
    assert.equal(switched.effort_source,"explicit");
    assert.equal((await wait(switched)).model_match,true);
    const family = await client.data("start",{prompt:"choose",model:"gemini-4-carbon",effort:"high"});
    assert.equal(family.model_requested,"gemini-4-carbon-high");
    assert.equal((await wait(family)).model_match,false);
    await forward.data("preferences",{action:"set",advanced:{reverse_model:"flash_lite"}});
    model = "future-desktop-23";
    const next = await wait(await client.data("continue",{conversation_id:start.conversation_id,prompt:"follow-up"}));
    assert.equal(next.model_requested,saved);
    assert.equal(next.model_reported,model);
    assert.equal(next.model_match,false);
    assert.equal(next.model_match_status,"mismatch");
    assert.equal(next.model_source,"console_default");
    const alias = await wait(await client.data("start",{prompt:"use alias"}));
    assert.equal(alias.model_requested,"flash_lite");
    assert.equal(alias.model_match,null);
    assert.equal(alias.model_match_status,"auto_routed");
    const explicit = await wait(await client.data("start",{prompt:"pin",model:"future-desktop-24"}));
    assert.equal(explicit.model_requested,"future-desktop-24");
    assert.equal(explicit.model_match,false);
    const latest = await client.data("inspect",{action:"models"});
    assert(!latest.models.some(r => r.id === model));
    const all = await client.data("inspect",{action:"models",include_reference:true});
    assert.deepEqual(all.models.find(r => r.id === model).sources,["desktop_observed"]);
    assert(!latest.models.some(r => r.id === "future-desktop-24"));
    assert.equal(desktop.requests.filter(r=>r.url.endsWith("CreateConversation")).length,5);
  } finally { await desktop.stop(); }
});

test("only exact initial selections are confirmed, aliases keep raw Desktop routes and continue inherits sources", async t => {
  const f = fixture(t);
  const desktop = await mockDesktop(f);
  try {
    const {data} = await f.connect(true);
    let model = "gemini-4-hydrogen-tiered-xhigh";
    desktop.writeTurn = ({line,prompt}) => { line(userStep(prompt)); line(responseStep("answer",{model})); };
    const wait = async job => data("wait",{job_id:(await job).job_id});
    const start = args => wait(data("start",{prompt:"question",...args}));
    const auto = await start({});
    assert.equal(auto.model_source,"server_auto");
    assert.equal(auto.model_requested,"pro");
    assert.equal(auto.model_reported,model);
    assert.equal(auto.effort_source,null);
    assert.equal(auto.model_match_status,"auto_routed");
    assert.match(auto.notices.join(" "),/routes.*pro/);
    const list = include_reference => data("inspect",{action:"models",include_reference});
    assert(!JSON.stringify(await list(true)).includes("tiered"));
    model = "external-unknown-high";
    const first = await start({model});
    assert.equal(first.model_source,"explicit");
    assert.equal(first.model_match_status,"exact");
    assert((await list(false)).models.find(row=>row.id===model).sources.includes("bridge_confirmed"));
    model = "claude-opus-5-5-medium";
    const changed = await start({model:"Claude Opus 5.5"});
    assert.equal(changed.effort_source,"catalog_default");
    assert.equal(changed.model_match,true);
    model = "another-model-low";
    const mismatch = await start({model:"Neon 超高"});
    assert.equal(mismatch.model_match_status,"mismatch");
    model = mismatch.model_requested;
    const follow = await wait(data("continue",{conversation_id:mismatch.conversation_id,prompt:"follow"}));
    assert.equal(follow.model_match_status,"exact");
    assert.equal(follow.model_source,"explicit");
    assert.deepEqual((await list(false)).models.find(row=>row.id===model).sources,["bundled","desktop_observed"]);
    model = undefined;
    assert.equal((await start({model:"Carbon",effort:"高"})).model_match_status,"unreported");
    const { conversations } = await data("inspect",{action:"conversations"});
    assert.equal(conversations.find(row => row.conversation_id === auto.conversation_id).model_source,"server_auto");
  } finally { await desktop.stop(); }
});

test("structured suggestions survive sidecar IPC only for specific failures and never retry Desktop", async t => {
  const f = fixture(t);
  const desktop = await mockDesktop(f);
  try {
    const {data} = await f.connect(true);
    const fail = model => data("start",{prompt:"sensitive question",model},{error:true});
    const ambiguous = await fail("Gemini 4");
    assert.equal(ambiguous.error_code,"ambiguous_model");
    assert(ambiguous.candidates.includes("Gemini Carbon"));
    assert(!ambiguous.candidates.includes("Gemini Helium"));
    assert.deepEqual((await fail("Carbon 超高")).supported_efforts,["low","medium","high"]);
    assert.equal(desktop.requests.length,0);
    for (const [message,expected,status] of [
      ["Model is not available for this plan","model_unavailable",403],
      ["Model 'gemini-4-neon-xhigh' is not supported","model_unavailable",400],
      ["Unknown model 'gemini-4-neon-xhigh'","model_unavailable",400],
      ["当前账号不支持此模型","model_unavailable",400],
      ["Unsupported thinking level","unsupported_effort",400],
      ["Invalid model configuration for this project",undefined,400],
      ["Model parameter not supported",undefined,400],
      ["Unsupported model field in project",undefined,400],
      ["Unknown project; invalid model parameter",undefined,400],
      ["Project not available",undefined,400],["invalid parameter",undefined,422],
      ["Model unavailable",undefined,503],["Model unavailable",undefined,429],
    ]) {
      desktop.httpStatus = status;
      desktop.error = () => ({code:"invalid_argument",message});
      const count = desktop.requests.length;
      const err = await fail("Neon 超高");
      assert.equal(err.error_code,expected);
      assert.equal(desktop.requests.length,count+1);
      if (expected) {
        assert(err.suggested_models.length >= 3 && err.suggested_models.length <= 5);
        assert(!err.suggested_models.includes("gemini-4-neon-xhigh"));
      } else assert.equal(err.suggested_models,undefined);
    }
  } finally { await desktop.stop(); }
});

test("Desktop semicolon errors retain the available model list and cap sanitized messages at 1200 characters", async t => {
  const f = fixture(t);
  const desktop = await mockDesktop(f);
  try {
    const {data} = await f.connect(true);
    const model = "claude-opus-5-5-max";
    const available = baseline().families.flatMap(family => family.variants.map(v => v.id)).sort().join(", ");
    const message = 'invalid_argument: unknown model "claude-opus-5-5-max"; available models: ' + available;
    assert(message.length > 400 && message.length < 1200);
    const fail = () => data("start",{model,prompt:"private request"},{error:true});
    desktop.error = () => ({code:"invalid_argument",message});
    const err = await fail();
    assert.equal(desktop.requests.length,1);
    assert.equal(desktop.requests[0].body.model,model);
    assert.equal(err.error_code,"model_unavailable");
    assert(err.suggested_models.length > 0 && err.suggested_models.length <= 5);
    assert(!err.suggested_models.includes(model));
    assert(err.message.endsWith(message));

    desktop.error = () => ({code:"invalid_argument",message:message + "\r\nlocal-test-csrf\t" + "x".repeat(1200)});
    const capped = await fail();
    assert.equal(capped.message,err.message.slice(0,-message.length) + (message + " [redacted] ").padEnd(1200,"x"));
    assert.doesNotMatch(capped.message,/local-test-csrf|private request|[\r\n\t]/);
  } finally { await desktop.stop(); }
});

test("v1 confirmations become observations, example rows and internal variants stay hidden", async t => {
  const f = fixture(t);
  fs.mkdirSync(f.env.PLUGIN_DATA);
  const file = path.join(f.env.PLUGIN_DATA,"reverse-models.json");
  const rows = (...ids) => ({models:ids.map(id=>({id,last_seen_at:"2026-12-01T00:00:00Z"}))});
  const original = JSON.stringify({schema_version:1,bridge_confirmed:rows("old-model","gemini-4-hydrogen-tiered-high"),
    desktop_observed:rows("seen-model"),official_docs:{models:[{id:"example-only",label:"Example"}]}});
  fs.writeFileSync(file,original);
  const {data} = await f.connect();
  const catalog = await data("inspect",{action:"reverse_models"});
  assert.equal(fs.readFileSync(file,"utf8"),original);
  assert.doesNotMatch(JSON.stringify(catalog),/tiered|example-only|official_docs/);
  for (const id of ["old-model","seen-model"]) {
    const row = catalog.models.find(row=>row.id===id);
    assert.equal(row.visibility,"reference");
    assert.deepEqual(row.sources,["desktop_observed"]);
  }
});

test("catalog refresh validates complete snapshots, resists rollback and never resurrects retired IDs", async t => {
  const f = fixture(t);
  const catalog = path.join(f.env.PLUGIN_DATA, "reverse-models.json");
  const snapshot = path.join(f.env.PLUGIN_DATA, "reverse-catalog.json");
  const app = path.join(f.dir, "app");
  const id = "gemini-4-neon-high";
  const remote = baseline();
  remote.revision++;
  remote.families[0].default_effort = "high";
  remote.families.push({...remote.families[0],family:"future-new",label:"Future New",aliases:["Future"],
    variants:[{id:"future-new-high",effort:"high"}]});
  let hits = 0, page = JSON.stringify(remote);
  const docs = http.createServer((req,res) => {
    hits++;
    assert.equal(req.url, "/catalog.json");
    if (page === "redirect") res.writeHead(302,{Location:"/catalog.json"});
    if (Buffer.isBuffer(page)) res.setHeader("content-encoding","gzip");
    res.end(page);
  });
  docs.listen(0,"127.0.0.1");
  await once(docs,"listening");
  t.after(() => { docs.closeAllConnections(); docs.close(); });
  const mock = path.join(f.dir,"agy.mjs");
  const marker = path.join(f.dir,"cli-invoked");
  const cliResult = path.join(f.dir,"mock-response.json");
  fs.writeFileSync(mock, [
    'import fs from "node:fs";',
    'if (process.argv.slice(2).join(" ") !== "--output-format json models") process.exit(2);',
    'if (process.env.ANTIGRAVITY_CSRF_TOKEN || process.env.ANTIGRAVITY_LS_ADDRESS) process.exit(3);',
    'for await (const chunk of process.stdin) process.exit(4);',
    'fs.appendFileSync("cli-invoked","x");',
    'process.stdout.write(fs.readFileSync("mock-response.json"));',
  ].join("\n"));
  fs.writeFileSync(cliResult,JSON.stringify({status:"SUCCESS", command:{name:"models",data:{
    models:[{id,label:"Neon"},{id:"cli-only",label:"CLI only",details:"private account"}]}}}));
  Object.assign(f.env,{ CODEX_BRIDGE_MODELS_CATALOG_URL:"http://127.0.0.1:"+docs.address().port+"/catalog.json",
    CODEX_BRIDGE_AGY_JS:mock, ANTIGRAVITY_SIDECAR_APP_DATA_DIR:app });
  const desktop = await mockDesktop(f);
  try {
    const reverse = await f.connect(true), forward = await f.connect();
    const query = args => forward.data("inspect",{action:"reverse_models",...args});
    const initial = await query({refresh:false,scan_history:false});
    assert.equal(initial.models.length,bundledCount);
    assert(!fs.existsSync(catalog) && !fs.existsSync(marker));
    assert.equal(hits,0);
    desktop.writeTurn = ({line,prompt}) => {
      line(userStep(prompt));
      line(responseStep("private text",{model:id}));
    };
    const task = await reverse.data("start",{prompt:"private request",model:id});
    await reverse.data("wait",{job_id:task.job_id});
    assert.equal(hits,0);
    assert(!fs.existsSync(marker));
    const scan = await query({scan_history:true});
    assert.equal(hits,0);
    assert(!fs.existsSync(marker));
    assert.deepEqual(scan.models.find(r=>r.id===id).sources,["bundled","bridge_confirmed","desktop_observed"]);
    const fresh = await reverse.data("inspect",{action:"models",refresh:true,include_reference:true});
    assert.equal(hits,1);
    assert.equal(fs.readFileSync(marker,"utf8"),"x");
    assert.equal(fresh.sources.remote_catalog.status,"ok");
    assert.equal(fresh.sources.agy_cli.status,"ok");
    assert.deepEqual(fresh.models.find(r=>r.id===id).sources,
      ["remote_catalog","bridge_confirmed","desktop_observed","agy_cli"]);
    assert.equal(fresh.models.find(r=>r.id==="future-new-high").label,"Future New");
    assert.equal(fresh.models.find(r=>r.id==="cli-only").visibility,"reference");
    assert.equal(fresh.models.length,bundledCount + 2);
    const cached = await query({});
    assert.deepEqual(cached.models,fresh.models);
    assert.equal(cached.sources.agy_cli.status,"cached");
    const before = fs.readFileSync(catalog,"utf8"), saved = fs.readFileSync(snapshot,"utf8");
    assert.doesNotMatch(before,/private|thoughts|conversation|token|prompt|\.jsonl|job_id|mock-response|future-new/i);
    assert.doesNotMatch(saved,/mock-response|cli-only|bridge_confirmed/);
    fs.writeFileSync(cliResult,JSON.stringify({status:"SUCCESS", command:{name:"models",data:{}}}));
    for (page of ["", "<html>", "redirect", gzipSync(" ".repeat(256*1024)+JSON.stringify(remote)),
      JSON.stringify(baseline()), JSON.stringify({...remote,families:[]}), JSON.stringify({...remote,updated_at:"2026-10-10"})]) {
      const result = await query({refresh:true});
      assert.equal(result.sources.remote_catalog.status,"failed");
      assert.equal(result.sources.remote_catalog.updated_at,fresh.sources.remote_catalog.updated_at);
      assert.match(result.notices[0],/snapshot saved at/);
      assert.equal(result.sources.agy_cli.status,"failed");
      assert.deepEqual(result.models,fresh.models);
      assert.equal(fs.readFileSync(catalog,"utf8"), before);
      assert.equal(fs.readFileSync(snapshot,"utf8"), saved);
    }
    assert.equal(hits,8);
    const start = await reverse.data("start",{prompt:"catalog",model:"Future"});
    assert.equal(start.model_requested,"future-new-high");
    await reverse.data("wait",{job_id:start.job_id});
    remote.revision++;
    remote.families.pop();
    remote.families[0].variants.find(v=>v.id===id).deprecated = true;
    remote.families[0].default_effort = "low";
    remote.families[1].visibility = "hidden";
    fs.writeFileSync(cliResult,JSON.stringify({command:{data:{models:[{id:"future-new-high"},{id},{id:id.toUpperCase()},{id:"gemini-4-carbon-high"}]}}}));
    for (const revision of [remote.revision,remote.revision + 1]) {
      page = JSON.stringify({...remote,revision});
      const result = await query({refresh:true});
      assert.equal(result.revision,revision);
      assert(!result.models.some(row=>[id,"future-new-high","gemini-4-carbon-high"].includes(row.id.toLowerCase())));
    }
    fs.writeFileSync(cliResult,JSON.stringify({command:{data:{models:[]}}}));
    const empty = await query({refresh:true});
    assert.equal(empty.sources.agy_cli.status,"ok");
    assert.equal(empty.sources.agy_cli.count,0);
    assert(!empty.models.some(r=>r.id==="cli-only"));
    const retired = await reverse.data("start",{prompt:"never",model:id},{error:true});
    assert.equal(retired.error_code,"model_unavailable");
  } finally { await desktop.stop(); }
});

test("offline console reads at most 30 recent compact log tails and handles a missing CLI, cache or brain", async t => {
  const f = fixture(t);
  const app = path.join(f.dir,"logs-root");
  for (const k of Object.keys(f.env)) if (/^(path|localappdata)$/i.test(k)) delete f.env[k];
  Object.assign(f.env,{PATH:f.dir,LOCALAPPDATA:f.dir,ANTIGRAVITY_SIDECAR_APP_DATA_DIR:app,
    CODEX_BRIDGE_MODELS_CATALOG_URL:"http://127.0.0.1:1/unavailable"});
  const { data } = await f.connect();
  const query = args => data("inspect",{action:"reverse_models",...args});
  const initial = await query({refresh:true,scan_history:true});
  assert.equal(initial.sources.agy_cli.status,"not_installed");
  assert.equal(initial.sources.remote_catalog.status,"failed");
  assert.equal(initial.models.length,bundledCount);
  const cache = path.join(f.env.PLUGIN_DATA,"reverse-models.json");
  fs.mkdirSync(f.env.PLUGIN_DATA,{recursive:true});
  fs.writeFileSync(cache,"{invalid cache");
  assert.equal((await query({})).models.length,bundledCount);
  const logs = path.join(app,"brain");
  const step = (model, extra = {}) => JSON.stringify(responseStep("sensitive message",{model, ...extra})) + "\n";
  for (let i=0;i<31;i++) {
    const dir = path.join(logs,"private-conversation-"+i,...(i===30?[]:[".system_generated","logs"]));
    fs.mkdirSync(dir,{recursive:true});
    const file = path.join(dir,"transcript.jsonl");
    const prefix = i===30 ? step("outside-tail") + "x".repeat(128*1024) + "\n" : "";
    fs.writeFileSync(file,prefix + "invalid json\n" + step("log-model-"+i) +
      step("ignore-error",{status:"ERROR"}) + step("ignore-tool",{type:"TOOL_RESULT"}) +
      step("../unsafe") + step("log-model-"+i,{created_at:"2026-01-01T00:00:02Z"}) + '{"partial"');
    fs.writeFileSync(path.join(dir,"transcript_full.jsonl"),step("full-only"));
    fs.utimesSync(file, 1700000000+i, 1700000000+i);
  }
  assert.equal((await query({})).models.length,bundledCount);
  const result = await query({scan_history:true});
  const found = result.models.filter(r=>r.sources.includes("desktop_observed"));
  assert.equal(found.length,30);
  assert(found.every(row=>row.last_seen_at==="2026-01-01T00:00:08.000Z"));
  assert(found.some(row=>row.id==="log-model-30"));
  assert.doesNotMatch(fs.readFileSync(cache,"utf8"),/private|sensitive|conversation|thoughts|transcript|logs-root|unsafe|ignore-|outside-tail|full-only|log-model-0"/i);
  assert.equal(result.sources.agy_cli.status,"not_loaded");
  assert.deepEqual(f.events(),[]);
});

test("only the final public answer survives tool calls, transient failures, delayed tails and checkpoints", async t => {
  const f = fixture(t);
  const desktop = await mockDesktop(f);
  try {
    const { data } = await f.connect(true);
    desktop.writeTurn = ({ prompt, line, later, file }) => {
      line(userStep("unrelated old input"));
      line(responseStep("unrelated reply", {model:"prior-model"}));
      line(userStep(prompt));
      line(responseStep("shortened", { model:"first-model", truncated_fields:["content"] }));
      line(responseStep("interim explanation"));
      line(responseStep("more work", { model:"first-model", input_tokens:999, tool_calls:[{ name:"read_file" }] }));
      line({type:"TOOL_RESULT", content:"private output"});
      line(responseStep("error", {status:"ERROR",model:"failed-model"}));
      later(180, () => {
        line(responseStep("first draft"));
        line({type:"SYSTEM_MESSAGE", content:"internal"});
      });
      later(330, () => {
        const buf = Buffer.from(JSON.stringify(responseStep("最终结果 🌍", { truncated_fields:["thinking"],
          model:"answer-model",input_tokens:42,cache_read_tokens:null,output_tokens:"9" })) + "\n");
        const middle = buf.indexOf("🌍") + 1;
        fs.appendFileSync(file,buf.subarray(0, middle));
        later(220, () => {
          fs.appendFileSync(file,buf.subarray(middle));
          line({type:"CHECKPOINT"});
          line({type:"SYSTEM_MESSAGE", content:"private system message"});
        });
      });
    };
    const job = await data("start",{prompt:"multi-step"});
    const answer = await data("wait",{ job_id:job.job_id });
    assert.equal(answer.reply,"最终结果 🌍");
    assert.equal(answer.model_reported,"answer-model");
    assert.equal(answer.model_match,null);
    assert.deepEqual(answer.models_observed,["first-model","answer-model"]);
    assert.deepEqual(answer.usage,{input_tokens:42});
    assert.doesNotMatch(JSON.stringify(answer), /private|unrelated|shortened|interim|draft/);
    desktop.writeTurn = ({prompt, line}) => {
      line(userStep(prompt));
      line(responseStep("not final"));
      line(responseStep("tool", {tool_calls:[{}]}));
      line(responseStep("do not return", {status:"ERROR"}));
      line({ type:"CHECKPOINT" });
    };
    const next = await data("continue", { conversation_id:job.conversation_id, prompt:"error only" });
    const failure = await data("wait", {job_id:next.job_id}, {error:true});
    assert.equal(failure.status, "failed");
    assert.match(failure.next_action, /check.*Desktop.*do not resend/i);
    assert.match(failure.message,/error without a final reply/);
    assert.equal(failure.reply,undefined);
    assert.equal((await data("inspect",{action:"conversations"})).conversations[0].active,false);
    desktop.writeTurn = ({prompt,line}) => {
      line(userStep(prompt));
      line(responseStep("unconfirmed candidate"));
      line(responseStep("failure",{status:"ERROR"}));
    };
    const last = await data("continue",{conversation_id:job.conversation_id,prompt:"final error"});
    const error = await data("wait",{job_id:last.job_id},{error:true});
    assert.equal(error.reply,undefined);
    assert.match(error.message,/error without a final reply/);
  } finally { await desktop.stop(); }
});

test("truncated replies require matching full-log turn, index, time and type, even across delayed writes", async t => {
  const f = fixture(t);
  const desktop = await mockDesktop(f);
  try {
    const { data } = await f.connect(true);
    desktop.writeTurn = ({prompt, line, full, later, n}) => {
      line(userStep(prompt));
      line(responseStep("truncated prefix", { truncated_fields:["content"], model:"compact-model",
        input_tokens:50,cache_read_tokens:11,output_tokens:7 }));
      line({type:"CHECKPOINT"});
      line(userStep("another turn"),full);
      line(responseStep("wrong turn"),full);
      line(userStep(prompt),full);
      line(responseStep("wrong index", { step_index:9 }),full);
      line(responseStep("wrong time", { created_at:"2026-01-01T00:00:09Z" }),full);
      line(responseStep("wrong type", { type:"TOOL_RESULT" }),full);
      line(responseStep("wrong response", { tool_calls:[{}] }),full);
      if (n === 1) later(750, () => {
        const raw = JSON.stringify(responseStep("complete public reply", {model:"wrong-model",input_tokens:999})) + "\n";
        fs.appendFileSync(full,raw.slice(0,25));
        later(230,()=>{
          fs.appendFileSync(full,raw.slice(25));
          line(userStep("new input"),full);
          line(responseStep("wrong later answer"),full);
        });
      });
      if (n === 3) {
        line(userStep("other user"),full);
        line(responseStep("wrong matching step after boundary"),full);
      }
    };
    const start = await data("start",{prompt:"recover",timeout_seconds:10});
    const answer = await data("wait",{job_id:start.job_id});
    assert.equal(answer.reply, "complete public reply");
    assert.equal(answer.model_reported,"compact-model");
    assert.deepEqual(answer.models_observed,["compact-model"]);
    assert.deepEqual(answer.usage,{input_tokens:50,cache_read_tokens:11,output_tokens:7});
    assert.equal(answer.reply_truncated,false);
    assert.doesNotMatch(JSON.stringify(answer),/wrong|private thoughts|truncated prefix/);
    const second = await data("continue",{conversation_id:start.conversation_id,prompt:"unrecoverable",timeout_seconds:10});
    const failed = await data("wait",{job_id:second.job_id},{error:true});
    assert.match(failed.message,/No matching complete reply/);
    assert.equal(failed.reply,undefined);
    assert.doesNotMatch(JSON.stringify(failed),/wrong|private thoughts|truncated prefix|complete public reply/);
    const third = await data("continue",{conversation_id:start.conversation_id,prompt:"wrong turn only"});
    const crossed = await data("wait",{job_id:third.job_id},{error:true});
    assert.match(crossed.message,/No matching complete reply/);
    assert.equal(crossed.reply,undefined);
    assert.equal((await data("inspect",{action:"conversations"})).conversations[0].active,false);
  } finally { await desktop.stop(); }
});

test("long compact and recovered replies respect the 200,000 character boundary without splitting Unicode", async t => {
  const f = fixture(t);
  const desktop = await mockDesktop(f);
  try {
    const { data } = await f.connect(true);
    const prefix = "a".repeat(199_999) + "🌍";
    desktop.writeTurn = ({prompt,line,full,n}) => {
      line(userStep(prompt));
      if (n === 1) {
        line(responseStep(undefined,{truncated_fields:["content"]}));
        line(userStep(prompt),full);
        line(responseStep(prefix + "tail"),full);
      } else line(responseStep(n === 2 ? prefix + "tail" : prefix));
    };
    for (const truncated of [true,true,false]) {
      const job = await data("start",{prompt:"limit"});
      const answer = await data("wait",{job_id:job.job_id});
      const fields = Object.keys(answer);
      for (const field of ["conversation_id", "job_id", "next_action"]) {
        assert(fields.includes(field) && fields.indexOf(field) < fields.indexOf("reply"));
      }
      assert.equal(answer.reply.length,prefix.length);
      assert.equal(answer.reply,prefix);
      assert.equal(answer.reply_truncated,truncated);
    }
  } finally { await desktop.stop(); }
});

test("conversation history keeps short titles, ranks activity and isolates an unverifiable legacy scope", async t => {
  const f = fixture(t);
  const desktop = await mockDesktop(f);
  try {
    const { data } = await f.connect(true);
    const list = async () => (await data("inspect", { action: "conversations" })).conversations;
    const create = async options => {
      const job = await data("start", { prompt: "private text", ...options });
      await data("wait", { job_id: job.job_id });
      return job.conversation_id;
    };
    const prefix = "Design notes ";
    const title = prefix + "🌉".repeat(120 - prefix.length);
    const a = await create({ cwd: desktop.cwd, title: "  Design\r\nnotes\u2028\t" + "🌉".repeat(130) });
    const b = await create({ cwd: desktop.cwd });
    const c = await create({});
    const created = desktop.requests.filter(r => r.url.endsWith("CreateConversation"));
    assert.deepEqual(created.map(r => r.body.title), [title, "Codex delegation", "Codex delegation"]);

    const state = readJson(desktop.records);
    const rows = state.conversations;
    assert.equal(rows[a].title, title);
    assert.equal(rows[b].title, "Codex delegation");
    assert.doesNotMatch(JSON.stringify(rows), /private text/);
    // One older project is recoverable. Another has no verifiable project.
    for (const id of [b, c]) {
      delete rows[id].title;
      delete rows[id].conversation_scope;
      delete rows[id].project_id;
    }
    delete rows[b].updatedAt;
    rows[c].notices = ["private legacy data"];
    fs.writeFileSync(desktop.records, JSON.stringify(state));
    const before = await list();
    const legacy = before.find(r => r.conversation_id === b);
    assert.equal(legacy.title, null);
    assert.equal(legacy.project_id, "child");
    assert.equal(before.find(r => r.conversation_id === c).error_code, "scope_unavailable");
    assert.doesNotMatch(JSON.stringify(before), /private|local-test-csrf|Cannot verify|turn_offset/);
    assert.deepEqual(before.filter(r => !r.error_code).map(r => r.conversation_id), [b, a]);

    let finishTurn;
    desktop.writeTurn = ({ prompt, line }) => {
      line(userStep(prompt));
      finishTurn = () => line(responseStep("done"));
    };
    const follow = await data("continue", { conversation_id: a, prompt: "another private question" });
    const [running] = await list();
    assert.equal(running.conversation_id, a);
    assert.equal(running.title, title);
    assert.equal(running.relative_dir, "sub");
    assert.equal(running.active, true);
    assert(running.updatedAt > rows[a].updatedAt && running.updatedAt > rows[b].createdAt);
    finishTurn();
    await data("wait", { job_id: follow.job_id });
    const [done] = await list();
    assert.equal(done.conversation_id, a);
    assert.equal(done.active, false);
    assert(done.updatedAt > running.updatedAt);
    assert.equal(done.title, title);
  } finally { await desktop.stop(); }
});

test("restart expires jobs, ENOENT restores the exact prior turn, and the original chat remains usable", async t => {
  const f = fixture(t);
  const desktop = await mockDesktop(f);
  try {
    const { data } = await f.connect(true);
    const first = await data("start", { prompt: "first", title: "Existing chat" });
    const { conversation_id } = first;
    await data("wait", { job_id: first.job_id });
    const follow = (prompt, error = false) => data("continue", { conversation_id, prompt }, { error });
    const second = await follow("second");
    await data("wait", { job_id: second.job_id });
    const prior = readJson(desktop.records);
    assert(prior.conversations[conversation_id].turn_offset > 0);
    await desktop.restartSidecar({ CODEX_BRIDGE_AGENTAPI_JS: "",
      ANTIGRAVITY_AGENTAPI_EXE: path.join(f.dir, "missing-agentapi.exe") });
    const expired = await data("wait", { job_id: second.job_id }, { error: true });
    assert.equal(expired.error_code, "unknown_job");
    assert.match(expired.next_action, /expiry.*does not mean.*deleted.*antigravity_inspect.*conversations/i);
    const wrong = await data("continue", { conversation_id: second.job_id, prompt: "wrong ID" }, { error: true });
    assert.equal(wrong.error_code, "unknown_conversation");
    assert.equal(wrong.conversation_id, second.job_id);
    assert.match(wrong.next_action, /antigravity_inspect.*conversations.*conversation_id/);
    const failed = await follow("private message", true);
    assert.equal(failed.error_code, "agentapi_unavailable");
    assert.equal(failed.conversation_id, conversation_id);
    assert.match(failed.message, /not sent/i);
    assert.match(failed.next_action, /retry antigravity_continue.*same conversation_id/);
    assert.doesNotMatch(JSON.stringify(failed), /private message|missing-agentapi|local-test-csrf/);
    assert.deepEqual(readJson(desktop.records), prior);
    assert.equal(desktop.count, 2);
    await desktop.restartSidecar();
    const third = await follow("third");
    assert.equal(third.conversation_id, conversation_id);
    assert.equal((await data("wait", { job_id: third.job_id })).reply, "Desktop answer 3");
    assert.equal(desktop.requests.filter(r => r.url.endsWith("CreateConversation")).length, 1);
  } finally { await desktop.stop(); }
});

test("parallel clients wait only on the running job of the explicitly chosen chat", async t => {
  const f = fixture(t);
  const desktop = await mockDesktop(f);
  try {
    const clients = await Promise.all([f.connect(true), f.connect(true)]);
    const starts = await Promise.all(clients.map(({ data }, i) =>
      data("start", { prompt: "initial", ...(i ? { cwd: desktop.cwd } : {}) })));
    const ids = starts.map(job => job.conversation_id);
    assert.notEqual(ids[0], ids[1]);
    await Promise.all(starts.map((job, i) => clients[i].data("wait", { job_id: job.job_id })));
    const finish = new Map();
    desktop.writeTurn = ({ id, line, prompt }) => {
      line(userStep(prompt));
      finish.set(id, () => line(responseStep(prompt.split("\n").at(-1))));
    };
    const follow = (client, id, prompt) => client.data("continue", { conversation_id: id, prompt });
    const jobs = await Promise.all(ids.map((id, i) => follow(clients[i], id, "reply " + i)));
    const blocked = await Promise.all(ids.map((id, i) => follow(clients[1-i], id, "blocked")));
    for (const [i, row] of blocked.entries()) {
      assert.equal(row.status, "busy");
      assert.equal(row.error_code, "conversation_busy");
      assert.equal(row.conversation_id, ids[i]);
      assert.equal(row.active_job_id, jobs[i].job_id);
      assert.equal(row.can_wait, true);
      assert.equal(row.job_id, undefined);
      assert.match(row.next_action, /antigravity_wait.*active_job_id/);
    }
    for (const i of [1, 0]) {
      finish.get(ids[i])();
      const result = await clients[i].data("wait", { job_id: blocked[i].active_job_id });
      assert.equal(result.conversation_id, ids[i]);
      assert.equal(result.reply, "reply " + i);
      assert.equal(result.project_id, i ? "child" : null);
    }
    desktop.state = "RUN_STATE_RUNNING";
    const external = await follow(clients[0], ids[0], "also blocked");
    assert.equal(external.error_code, "conversation_busy");
    assert.equal(external.can_wait, undefined);
    assert.equal(external.active_job_id, undefined);
    assert.match(external.next_action, /Desktop.*idle/);
    assert.equal(desktop.requests.filter(r => r.url === "/mock-user").length, 2);
    assert.equal(desktop.requests.filter(r => r.url.endsWith("CreateConversation")).length, 2);
  } finally { await desktop.stop(); }
});

test("uncertain agentapi delivery self-recovers only after a marked terminal turn, never resends the previous prompt", async t => {
  const f = fixture(t);
  const desktop = await mockDesktop(f);
  try {
    const { data } = await f.connect(true);
    const first = await data("start",{prompt:"start"});
    const { conversation_id } = first;
    await data("wait", {job_id:first.job_id});
    const follow = (prompt, opts) => data("continue", {conversation_id,prompt}, opts);
    const inspect = async () => (await data("inspect",{action:"conversations"})).conversations[0];
    desktop.sendFailure = "after";
    desktop.writeTurn = ({prompt,line}) => {
      line(userStep(prompt));
      line(responseStep("original terminal answer"));
      line(userStep("Desktop follow-up"));
      line(responseStep("later Desktop answer"));
    };
    const failure = await follow("possibly accepted",{error:true});
    assert.match(failure.message,/uncertain/);
    assert.equal(failure.error_code,"delivery_uncertain");
    assert.equal(failure.conversation_id,conversation_id);
    assert.match(failure.next_action,/Desktop.*do not resend/i);
    assert.doesNotMatch(JSON.stringify(failure),/possibly accepted|ENOENT|local-test-csrf/);
    assert.equal((await inspect()).uncertain,true);
    await delay(150);
    desktop.state = "RUN_STATE_RUNNING";
    assert.equal((await follow("still busy")).status,"busy");
    assert.equal(desktop.count,2);
    desktop.state = "RUN_STATE_IDLE";
    desktop.sendFailure = undefined;
    desktop.writeTurn = undefined;
    const [next, duplicate] = await Promise.all([follow("next"),follow("concurrent")]);
    assert.equal(next.status,"running");
    assert.equal(duplicate.status,"busy");
    assert.equal((await data("wait",{job_id:next.job_id})).reply,"Desktop answer 3");
    assert.equal((await inspect()).uncertain,false);
    assert.deepEqual(desktop.requests.filter(r=>r.url==="/mock-user").map(r=>r.body.prompt.split("\n").at(-1)),
      ["possibly accepted","next"]);
    desktop.sendFailure = "before";
    assert.equal((await follow("never logged",{error:true})).error_code,"delivery_uncertain");
    const blocked = await follow("no overlap");
    assert.equal(blocked.status,"busy");
    assert.equal(blocked.error_code,"delivery_uncertain");
    assert.match(blocked.next_action,/do not resend/i);
    assert.equal(blocked.active_job_id,undefined);
    assert.equal(blocked.can_wait,undefined);
    assert.match(blocked.message,/uncertain/);
    assert.equal((await inspect()).active,true);
    assert.equal(desktop.requests.filter(r=>r.url==="/mock-user").length,3);
  } finally { await desktop.stop(); }
});

test("uncertain delivery cannot borrow terminal evidence from a later Desktop input", async t => {
  const f = fixture(t);
  const desktop = await mockDesktop(f);
  try {
    const { data } = await f.connect(true);
    const first = await data("start",{prompt:"start"});
    await data("wait",{job_id:first.job_id});
    const follow = (prompt,options) => data("continue",{conversation_id:first.conversation_id,prompt},options);
    desktop.sendFailure = "after";
    desktop.writeTurn = ({prompt,line}) => {
      line(userStep(prompt));
      line(responseStep("tool",{tool_calls:[{}]}));
      line(userStep("Desktop follow-up"));
      line(responseStep("unrelated terminal answer"));
    };
    assert.equal((await follow("uncertain",{error:true})).error_code,"delivery_uncertain");
    assert.equal((await follow("do not send")).error_code,"delivery_uncertain");
    assert.equal(desktop.count,2);
  } finally { await desktop.stop(); }
});

test("unexpected Desktop user inputs, hierarchical IDs and Connect error redaction fail safely", async t => {
  const f = fixture(t);
  const desktop = await mockDesktop(f);
  try {
    const { data } = await f.connect(true);
    desktop.error = body => ({code:"invalid_argument",message:"Model not available. local-test-csrf",details:[body]});
    const err = await data("start",{prompt:"sensitive request"},{error:true});
    assert.match(err.message,/HTTP 400 invalid_argument.*Model not available/);
    assert.doesNotMatch(err.message,/local-test-csrf|sensitive request|details/);
    desktop.error = body => ({code:"permission_denied",message:JSON.stringify(body)});
    const denied = await data("start",{prompt:"secret body"},{error:true});
    assert.match(denied.message,/permission_denied/);
    assert.doesNotMatch(denied.message,/secret|prompt|Delegation/);
    desktop.error = undefined;
    desktop.customId = "parent/child";
    const unknown = await data("start",{prompt:"hierarchy"},{error:true});
    assert.match(unknown.message,/Hierarchical/);
    await data("continue",{conversation_id:"..\\parent",prompt:"invalid"},{error:true});
    desktop.customId = undefined;
    desktop.writeTurn = ({prompt,line}) => {
      line(userStep(prompt));
      line(responseStep("draft response"));
      line(userStep("other user"));
      line(responseStep("another user's reply"));
    };
    const start = await data("start",{ prompt:"overlap" });
    const fail = await data("wait",{job_id:start.job_id},{error:true});
    assert.match(fail.message,/Another user turn/);
    assert.equal(fail.reply,undefined);
    assert.doesNotMatch(JSON.stringify(fail), /draft response|another user's reply/);
    const [row] = (await data("inspect",{action:"conversations"})).conversations;
    assert.equal(row.active,false);
    assert.equal(row.uncertain,false);
    desktop.writeTurn = undefined;
    const next = await data("continue",{conversation_id:start.conversation_id,prompt:"continue after interruption"});
    assert.equal(next.conversation_id,start.conversation_id);
    assert.equal((await data("wait",{job_id:next.job_id})).reply,"Desktop answer 2");
  } finally { await desktop.stop(); }
});

async function mockDesktop(f, { discoverApp = false, firstDelay = 25 } = {}) {
  const mock = { requests: [], count: 0, state: "RUN_STATE_IDLE", queued: false };
  const app = path.join(f.dir,"app"), projects = path.join(f.dir,"projects");
  mock.cwd = path.join(f.dir,"project","nested","sub");
  fs.mkdirSync(mock.cwd,{recursive:true});
  fs.mkdirSync(projects);
  for (const [id,folder] of [["parent",path.join(f.dir,"project")],["child",path.dirname(mock.cwd)]]) {
    fs.writeFileSync(path.join(projects,id+".json"),JSON.stringify({id,
      projectResources:{resources:[{gitFolder:{folderUri:pathToFileURL(folder).href}}]}}));
  }
  mock.projects = projects;
  const conversations = new Map();
  const timers = [];
  function enqueue(id, prompt) {
    const logs = path.join(app,"brain",id,".system_generated","logs");
    fs.mkdirSync(logs,{recursive:true});
    const file = path.join(logs, "transcript.jsonl");
    const full = path.join(logs, "transcript_full.jsonl");
    const line = (data, target = file) => fs.appendFileSync(target,JSON.stringify(data)+"\n");
    const later = (ms, fn) => timers.push(setTimeout(fn, ms));
    const n = ++mock.count;
    mock.queued = true;
    if (mock.writeTurn) return mock.writeTurn({ id, n, file, full, prompt, line, later });
    const append = () => {
      mock.state = "RUN_STATE_RUNNING";
      line({type:"USER_INPUT",content:prompt,status:"DONE"});
      line({type:"PLANNER_RESPONSE",tool_calls:[{name:"inspect"}],status:"DONE",content:"intermediate"});
      line({type:"GENERIC",status:"DONE"});
      mock.state = "RUN_STATE_IDLE";
      const final = JSON.stringify({type:"PLANNER_RESPONSE",status:"DONE",content:"Desktop answer " + n,thinking:"not for the caller"});
      fs.appendFileSync(file,final.slice(0,10));
      timers.push(setTimeout(() => fs.appendFileSync(file,final.slice(10)+"\n"),55));
    };
    // Leave the server idle briefly after enqueue. Old replies must never win.
    later(n===1?firstDelay:25,append);
  }
  const ls = http.createServer(async (req,res) => {
    if (req.method === "GET" && req.url === "/healthz") return res.end("ok");
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    assert.equal(req.headers["x-antigravity-csrf-token"],"local-test-csrf");
    mock.requests.push({url:req.url,body});
    if (req.url !== "/mock-user") assert.equal(req.headers["connect-protocol-version"],"1");
    let response;
    if (req.url === "/product.v1.ConversationService/CreateConversation") {
      if (mock.error) {
        res.statusCode = mock.httpStatus ?? 400;
        return res.end(JSON.stringify(mock.error(body)));
      }
      const id = mock.customId ?? "test-conversation-" + conversations.size;
      conversations.set(id, body.projectId);
      if (!mock.customId) enqueue(id, body.prompt[0].text);
      response = {conversation:{id}};
    } else if (req.url === "/product.v1.ConversationService/GetConversation") {
      const id = body.conversationId;
      assert(conversations.has(id));
      response = {id,metadata:{projectId:conversations.get(id)},state:{runState:mock.state}};
      if (mock.wrapped) response = {conversation:response};
    } else if (req.url === "/mock-user") {
      assert(conversations.has(body.conversationId));
      if (mock.sendFailure !== "before") enqueue(body.conversationId,body.prompt);
      if (mock.sendFailure) res.statusCode = 503;
      response = {};
    } else assert.fail("Unknown Desktop method");
    res.end(JSON.stringify(response));
  });
  ls.listen(0,"127.0.0.1");
  await once(ls,"listening");
  const daemon = path.join(f.dir,"ipc","reverse-daemon.json");
  mock.records = path.join(f.dir,"ipc","reverse-conversations.json");
  Object.assign(f.env,{ CODEX_BRIDGE_PROJECTS_DIR:projects, CODEX_BRIDGE_REVERSE_DAEMON_FILE:daemon,
    ANTIGRAVITY_SIDECAR_APP_DATA_DIR:discoverApp ? "" : app, ANTIGRAVITY_LS_ADDRESS:"127.0.0.1:"+ls.address().port,
    ANTIGRAVITY_PROJECT_ID:"internal-sidecar-project", ANTIGRAVITY_AGENTAPI_EXE:"",
    ANTIGRAVITY_EXECUTABLE_DATA_DIR:path.join(discoverApp ? app : f.dir,"sidecar_data","reverse"),
    ANTIGRAVITY_CSRF_TOKEN:"local-test-csrf", CODEX_BRIDGE_AGENTAPI_JS:path.join(root,"tests","mock-agentapi.mjs") });
  let stopSidecar;
  mock.restartSidecar = async (overrides = {}) => {
    if (stopSidecar) await stopSidecar();
    stopSidecar = await launchSidecar(f, daemon, overrides);
    mock.info = readJson(daemon);
  };
  mock.stop = async () => {
    try { await stopSidecar?.(); }
    finally {
      timers.forEach(clearTimeout);
      ls.closeAllConnections();
      ls.close();
    }
  };
  try { await mock.restartSidecar(); }
  catch (err) { await mock.stop(); throw err; }
  return mock;
}

async function launchSidecar(f, daemon, overrides) {
  const child = fork(path.join(root,"sidecars","reverse","main.mjs"),[],{
    env:{ ...f.env, ...overrides },cwd:f.dir,silent:true,windowsHide:true,
  });
  let stderr = "";
  child.stderr.on("data", c=> { stderr+=c; });
  // A disconnected fork can exit without a combined "close" event on Windows.
  const close = Promise.all([once(child,"exit"), once(child.stderr,"end")]);
  const stop = async () => {
    child.stdin.end();
    if (child.connected) child.disconnect();
    const watchdog = setTimeout(()=>child.kill(),3000);
    const timeout = AbortSignal.timeout(6000);
    try { await Promise.race([close, once(timeout,"abort").then(()=>assert.fail("Sidecar shutdown timed out"))]); } finally {
      clearTimeout(watchdog);
    }
    assert.equal(stderr,"");
    assert.equal(child.exitCode,0);
    assert(!fs.existsSync(daemon));
  };
  for (let n=0;n<100 && !fs.existsSync(daemon) && child.exitCode === null;n++) await delay(50);
  if (!fs.existsSync(daemon)) { await stop(); assert.fail("Sidecar offline: " + stderr); }
  return stop;
}

test("real sidecar IPC and reverse MCP preserve 10 Desktop turns, partial records, isolation and cancellation", {timeout:60000}, async t => {
  const f = fixture(t);
  const desktop = await mockDesktop(f, { firstDelay: 1000 });
  try {
    const { data } = await f.connect(true);
    const forward = await f.connect();
    assert.equal(desktop.info.token.length,64);
    assert(desktop.info.lsConnected);
    assert.equal((await fetch("http://127.0.0.1:"+desktop.info.port+"/status",{method:"POST"})).status,403);
    const status = await data("inspect",{action:"status"});
    assert(status.online && status.lsConnected);
    assert(!JSON.stringify(status).includes(desktop.info.token));
    assert((await forward.data("inspect",{action:"reverse_status"})).online);
    await data("start",{cwd:f.dir,prompt:"mismatch",require_project:true},{error:true});
    const first = await data("start",{cwd:desktop.cwd,prompt:"First",title:"Design",model:"pro"});
    const conversation_id = first.conversation_id;
    assert.equal(first.status,"running");
    assert.match(first.next_action,/antigravity_wait.*job_id.*conversation_id/);
    assert.equal(first.relative_dir,"sub");
    const body = desktop.requests[0].body;
    assert.equal(body.projectId,"child");
    assert.equal(body.title,"Design");
    assert.equal(body.model,"pro");
    assert.deepEqual(body.tags,["codex-reverse"]);
    assert.match(body.prompt[0].text,/Codex Reverse Delegation/);
    assert.match(body.prompt[0].text,/Project subdirectory: "sub"/);
    assert(!body.prompt[0].text.includes(f.dir));
    checkScope(first, "child", "cwd_match", "pro");
    const blocked = await forward.data("start",{prompt:"recurse"},{error:true,meta:{conversationId:conversation_id}});
    assert.match(blocked.message,/Recursion guard/);
    assert.equal((await forward.data("inspect",{action:"jobs"},{meta:{conversationId:"independent"}})).jobs.length,0);
    const polling = await data("wait",{job_id:first.job_id,wait_seconds:0});
    assert.equal(polling.status,"running");
    assert.equal(polling.next_action,first.next_action);
    const jobs = new Set();
    for(let n=1;n<=10;n++){
      const j = n === 1 ? first : await data("continue",{conversation_id,prompt:"--request "+n+" & echo | \"quoted\""});
      jobs.add(j.job_id);
      assert.equal(j.next_action,first.next_action);
      assert.equal(j.conversation_id,conversation_id);
      const completed = await data("wait",{job_id:j.job_id});
      checkScope(j, "child", "cwd_match", "pro");
      checkScope(completed, "child", "cwd_match", "pro");
      assert.equal(completed.status,"completed");
      assert.equal(completed.conversation_id,conversation_id);
      assert.match(completed.next_action,/antigravity_continue.*conversation_id/);
      assert.equal(completed.reply,"Desktop answer "+n);
      assert(!JSON.stringify(completed).includes("not for the caller"));
    }
    assert.equal(desktop.count,10);
    assert.equal(jobs.size,10);
    assert.equal(desktop.requests.filter(r=>r.url.endsWith("CreateConversation")).length,1);
    assert.equal(desktop.requests.filter(r=>r.url==="/mock-user").length,9);
    assert(desktop.requests.filter(r=>r.url==="/mock-user").every(r => r.body.project === "child"));
    assert.equal((await data("inspect",{action:"conversations"})).conversations[0].active,false);
    const pending = await data("continue",{conversation_id,prompt:"cancel"});
    const cancelled = await data("control",{job_id:pending.job_id,action:"cancel"});
    assert.equal(cancelled.status,"cancelled");
    assert.match(cancelled.message,/may still run/);
    assert.match(cancelled.next_action,/wait.*cancelled.*Desktop/i);
    assert.equal((await data("wait",{job_id:pending.job_id})).status,"cancelled");
  } finally { await desktop.stop(); }
});
