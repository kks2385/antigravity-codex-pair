import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fixture } from "./fixture.mjs";

function workspace(t, env = {}) {
  const f = fixture(t, env);
  const dir = (...parts) => {
    const p = path.join(f.dir, ...parts);
    fs.mkdirSync(p, { recursive: true });
    return p;
  };
  const root = dir("Alpha");
  const sub = dir("Alpha", "src", "包");
  const other = dir("Alpha-2");
  const home = dir(".codex");
  const save = projects => fs.writeFileSync(path.join(home, ".codex-global-state.json"), JSON.stringify({
    "local-projects": Object.fromEntries(projects.map(([id, ...rootPaths]) => [id, { id, name: id, rootPaths }])),
  }));
  return { ...f, root, sub, other, dir, save, home };
}

const followUp = { thread_id: "existing", prompt: "follow up", expected_project_id: "server-1", wait_seconds: 10 };

async function rejectedProject(f, client, overrides = {}) {
  const result = await client.rpc("tools/call", { name: "codex_app_continue", arguments: { ...followUp, ...overrides } });
  const job = result.structuredContent;
  const text = result.content[0].text;
  assert.equal(result.isError, true, text);
  assert.equal(job.status, "failed");
  assert.match(job.error, /expected project ID.*No prompt was sent/);
  assert.match(text, /^status: failed$/m);
  assert(text.includes(job.error));
  assert.doesNotMatch(text, /^thread_id:|Writer lock conflict|already has a live local writer/m);
  for (const key of ["thread_id", "turn_id", "live_link", "deep_link"]) assert.equal(job[key], null);
  for (const key of ["project_id", "session_held", "turn_started", "unconfirmed_fork_id"]) assert(!Object.hasOwn(job, key));
  assert(!fs.existsSync(path.join(f.env.PLUGIN_DATA, "live", job.job_id + ".json")));
  assert.equal(f.events("turn/start").length, 0);
  return result;
}

test("only continue accepts an optional nonempty expected_project_id", async t => {
  const f = workspace(t);
  const { rpc, call } = await f.connect();
  const { tools } = await rpc("tools/list");
  const accepting = tools.filter(tool => Object.hasOwn(tool.inputSchema.properties, "expected_project_id"));
  assert.deepEqual(accepting.map(tool => tool.name), ["codex_app_continue"]);
  assert(!accepting[0].inputSchema.required.includes("expected_project_id"));
  for (const expected_project_id of ["", "  ", null, 1]) {
    assert.match(await call("continue", { ...followUp, expected_project_id }, { error: true }), /nonempty/);
  }
  for (const [tool, args] of [["start", { prompt: "go" }], ["review", { target: "uncommitted", thread_id: "existing" }]]) {
    assert.match(await call(tool, { ...args, expected_project_id: "server-1" }, { error: true }), /Unknown argument: expected_project_id/);
  }
  assert.equal(f.events().length, 0);
});

test("continue normalizes the project before checking both the thread and the retry key", async t => {
  const f = workspace(t, { MOCK_THREAD_PROJECT_ID: "server-1" });
  f.env.MOCK_THREAD_CWD = f.root;
  const { data, call } = await f.connect();
  const args = { ...followUp, cwd: f.sub, client_request_key: "resume-in-project" };
  const job = await data("continue", { ...args, expected_project_id: "  server-1 " });
  assert.equal(job.status, "completed");
  assert.equal(job.project_id, "server-1");
  assert.equal((await data("continue", { ...args, wait_seconds: 0 })).job_id, job.job_id);
  for (const expected_project_id of ["other", undefined]) {
    assert.match(await call("continue", { ...args, expected_project_id }, { error: true }), /different arguments/);
  }
  assert.deepEqual(f.events("thread/read").map(e => e.params), [{ threadId: "existing", includeTurns: false }]);
  const resume = f.events("thread/resume")[0].params;
  assert.equal(resume.cwd, f.sub);
  assert(!("projectId" in resume || "expected_project_id" in resume));
  assert.equal(f.events("turn/start").length, 1);
});

test("ordinary continue skips preflight and cannot acquire a project constraint on retry", async t => {
  const f = workspace(t, { MOCK_THREAD_PROJECT_ID: "server-1" });
  const { data, call } = await f.connect();
  const args = { ...followUp, client_request_key: "ordinary" };
  const job = await data("continue", { ...args, expected_project_id: undefined });
  assert.equal(job.status, "completed");
  assert.equal(job.project_id, undefined);
  assert.match(await call("continue", args, { error: true }), /different arguments/);
  assert.equal(f.events("thread/read").length, 0);
  assert.equal(f.events("turn/start").length, 1);
});

for (const [reason, env] of [
  ["missing assignment", {}],
  ["null assignment", { MOCK_THREAD_PROJECTS: '{"thread/read":null}' }],
  ["different project", { MOCK_THREAD_PROJECT_ID: "other" }],
  ["wrong thread", { MOCK_THREAD_PROJECT_ID: "server-1", MOCK_READ_THREAD_ID: "another" }],
  ["read failure", { MOCK_FAIL_METHOD: "thread/read" }],
]) test("continue rejects before resume on " + reason, async t => {
  const f = workspace(t, env);
  await rejectedProject(f, await f.connect());
  assert.equal(f.events("thread/read").length, 1);
  assert.equal(f.events("thread/resume").length, 0);
  assert.equal(f.events("thread/fork").length, 0);
});

for (const project of [undefined, null, "other"]) test("continue rejects a resumed project ID of " + project, async t => {
  const f = workspace(t, { MOCK_THREAD_PROJECTS: JSON.stringify({ "thread/read": "server-1", "thread/resume": project }) });
  await rejectedProject(f, await f.connect());
  assert.equal(f.events("thread/resume").length, 1);
  assert.equal(f.events("thread/fork").length, 0);
});

for (const [reason, env] of [
  ["a different project", { MOCK_THREAD_PROJECT_ID: "other" }],
  ["a failed read", { MOCK_FAIL_METHOD: "thread/read" }],
  ["unavailable history", { MOCK_THREAD_PROJECT_ID: "server-1", MOCK_FAIL_METHOD: "thread/turns/list" }],
]) test("force stops before creating a fork on " + reason, async t => {
  const f = workspace(t, env);
  await rejectedProject(f, await f.connect(), { fork_policy: "force" });
  assert.equal(f.events("thread/read").length, 1);
  assert.equal(f.events("thread/resume").length, 0);
  assert.equal(f.events("thread/fork").length, 0);
});

test("a matching project is not reported until the sandbox is confirmed", async t => {
  const f = workspace(t, { MOCK_THREAD_PROJECT_ID: "server-1", MOCK_SANDBOX: "workspaceWrite" });
  const { data } = await f.connect();
  const job = await data("continue", followUp, { error: true });
  assert.match(job.error, /sandbox permissions/);
  assert.equal(job.project_id, undefined);
  assert.equal(f.events("turn/start").length, 0);
});

test("a project change during writer retries blocks auto-fork but preserves the never lock decision", async t => {
  const f = workspace(t, { MOCK_LOCKED_THREADS: "existing", MOCK_LOCAL_WRITER: "1",
    MOCK_THREAD_PROJECTS: '{"thread/read":["server-1","other"]}' });
  const client = await f.connect();
  await rejectedProject(f, client, { fork_policy: "on_lock" });
  assert.equal(f.events("thread/read").length, 2);
  assert(f.events("thread/resume").length > 1);
  const locked = await client.data("continue", { ...followUp, fork_policy: "never" });
  assert.equal(locked.status, "locked");
  assert.equal(locked.thread_id, "existing");
  assert.equal(f.events("thread/fork").length, 0);
  assert.equal(f.events("turn/start").length, 0);
});

test("a matching project allows an earlier fork boundary without archiving the source", async t => {
  const f = workspace(t, { MOCK_THREAD_PROJECT_ID: "server-1" });
  fs.writeFileSync(f.state, JSON.stringify({ ownedThreads: ["existing"] }));
  const { data } = await f.connect();
  const job = await data("continue", { ...followUp, fork_policy: "force", last_turn_id: "previous-turn" });
  assert.equal(job.status, "completed");
  assert.equal(job.project_id, "server-1");
  assert.equal(job.thread_id, "fork-existing");
  assert.equal(f.events("thread/fork")[0].params.lastTurnId, "previous-turn");
  assert.equal(f.events("thread/archive").length, 0);
  assert.equal(f.events("turn/start").length, 1);
});

test("a mismatched fork is neither advertised nor owned and releases both thread locks", async t => {
  const f = workspace(t, { MOCK_THREAD_PROJECT_ID: "server-1", MOCK_THREAD_PROJECTS: '{"thread/fork":"other"}' });
  const state = { ownedThreads: ["existing"], pendingArchive: [], draftThreads: {} };
  fs.writeFileSync(f.state, JSON.stringify(state));
  const client = await f.connect();
  const result = await rejectedProject(f, client, { fork_policy: "force", client_request_key: "fork" });
  assert.equal(f.events("thread/fork").length, 1);
  assert.equal(result.structuredContent.forked_from, "existing");
  assert.doesNotMatch(JSON.stringify(result), /fork-existing/);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.state, "utf8")), state);
  assert.equal(f.events("thread/archive").length, 0);
  for (const thread_id of ["existing", "fork-existing"]) {
    const next = await client.data("continue", { ...followUp, thread_id, client_request_key: "retry-" + thread_id });
    assert.equal(next.status, "completed");
  }
});

test("confirmation happens before spawning, including empty cwd, new reviews, unmatched and ambiguous projects", async t => {
  const f = workspace(t);
  f.save([["one", f.root]]);
  const { data, rpc } = await f.connect();
  for (const [tool, args, reason] of [
    ["start", { prompt: "hello" }, "missing_cwd"],
    ["start", { prompt: "hello", project_policy: "use_cwd" }, "missing_cwd"],
    ["start", { prompt: "hello", cwd: f.other }, "unmatched"],
    ["review", { target: "uncommitted", cwd: f.other }, "unmatched"],
  ]) {
    const result = await rpc("tools/call", { name: "codex_app_" + tool, arguments: args });
    assert.equal(result.isError, false);
    const r = result.structuredContent;
    assert.equal(r.status, "project_confirmation_needed");
    assert.equal(r.reason, reason);
    assert.equal(r.can_create_project, Boolean(args.cwd));
    assert.match(r.message, args.cwd ? /create_project.*use_cwd/ : /none/);
    assert.doesNotMatch(r.message, args.cwd ? /\bnone\b/ : /use_cwd/);
    assert.equal(r.projects[0].project_id, "one");
    assert.match(r.message, /codex_app_inspect/);
  }
  f.save([["one", f.root], ["two", f.root]]);
  const args = { prompt: "go", cwd: f.sub, wait_seconds: 4, client_request_key: "retry" };
  assert.equal((await data("start", args)).reason, "ambiguous");
  assert.equal((await data("inspect", { action: "jobs" })).jobs.length, 0);
  assert.equal(f.events().length, 0);
  const job = await data("start", { ...args, project_id: "two" });
  assert.equal(job.project_resolution, "snapped_to_project_root");
  assert.equal(f.events("thread/start")[0].params.projectId, undefined);
  f.save([]);
  assert.equal((await data("start", { ...args, project_id: "two" })).job_id, job.job_id);
  assert.equal(f.events("thread/start").length, 1);
});

test("Desktop fallback maps server IDs, root case and multiple roots, preserves cwd on opt-out, and stops at nested Git", async t => {
  const f = workspace(t);
  f.save([["local-1", f.other, f.root]]);
  f.env.MOCK_PROJECTS = JSON.stringify([{ id: "server-1", roots: [{ path: f.root }, { path: f.other }] }]);
  const { data } = await f.connect();
  const cwd = process.platform === "win32" ? f.sub.toLowerCase() : f.sub;
  const inspect = await data("inspect", { action: "projects", cwd, limit: 1 });
  assert.equal(inspect.project_count, 1);
  assert.equal(inspect.projects[0].matches_cwd, true);
  const run = extra => data("start", { cwd, prompt: "test", wait_seconds: 5, developer_instructions: "Existing instruction", ...extra });
  const thread = () => f.events("thread/start").at(-1).params;
  const exact = await run({ cwd: f.root });
  assert.equal(exact.project_resolution, "matched_project_root");
  assert.equal(thread().projectId, "server-1");
  const withPlan = thread().developerInstructions;
  assert.match(withPlan, /^Existing instruction\nFor multi-step tasks, .*native plan tool.*3–6.*one-step questions\.$/);
  assert.equal(f.events("initialize")[0].params.capabilities.experimentalApi, true);
  const snapped = await run({});
  assert.equal(snapped.requested_relative_dir, "src/包");
  assert.equal(snapped.project_id, "server-1");
  assert.equal(thread().cwd, f.root);
  assert.equal(thread().developerInstructions, withPlan + '\nRequested working subdirectory relative to project root: "src/包"');
  const pinned = await run({ project_policy: "use_cwd", project_id: "local-1" });
  assert.equal(pinned.project_resolution, "use_cwd");
  assert.equal(thread().cwd, cwd);
  assert.equal(thread().projectId, "server-1");
  assert.equal(thread().developerInstructions, withPlan);
  assert.equal((await run({ project_policy: "use_cwd" })).project_id, undefined);
  fs.writeFileSync(path.join(f.root, "src", ".git"), "gitdir: elsewhere");
  const nested = await run({});
  assert.equal(nested.reason, "nested_git");
  assert.equal(nested.can_create_project, true);
  assert.equal((await data("review", { cwd, target: "uncommitted" })).reason, "nested_git");
  assert.equal(f.events("thread/start").length, 4);
  f.save([["local-1", f.root], ["nested", f.sub]]);
  assert.equal((await run({})).project_resolution, "matched_project_root");
});

test("pure CLI allows ordinary cwd. Corrupt registries require confirmation. Internal paths and their aliases stay blocked", async t => {
  const f = workspace(t);
  const { data, call } = await f.connect();
  const start = (extra = {}) => data("start", { cwd: f.sub, prompt: "test", wait_seconds: 5, ...extra });
  for (const legacy of [false, true]) {
    if (legacy) f.save([]);
    assert.equal((await data("inspect", { action: "projects" })).project_count, 0);
    assert.equal((await start()).project_resolution, "no_registered_projects");
    assert.equal(f.events("thread/start").at(-1).params.cwd, f.sub);
  }
  fs.writeFileSync(path.join(f.home, ".codex-global-state.json"), "{");
  assert.equal((await start()).reason, "registry_unavailable");
  assert.equal((await start({ project_policy: "use_cwd" })).status, "completed");
  const alias = path.join(f.dir(), "alias");
  fs.symlinkSync(f.home, alias, process.platform === "win32" ? "junction" : "dir");
  for (const cwd of [alias, f.home, f.dir(".gemini", "antigravity", "brain", "test", "scratch"),
    f.dir("plugin_data", "drafts"), f.dir("data", "standalone"), f.dir("tmp", "temp-project")]) {
    assert.match(await call("start", { prompt: "test", cwd, project_policy: "use_cwd" }, { error: true }), /temporary cwd/);
  }
  assert.equal(f.events("thread/start").length, 3);
});

test("none uses only the empty private standalone folder and rejects writes, drafts, reviews, contents and symlinks", async t => {
  const f = workspace(t);
  f.save([["one", f.root]]);
  const { call, data } = await f.connect();
  const args = { project_policy: "none", prompt: "standalone", wait_seconds: 5 };
  const job = await data("start", args);
  const dir = path.join(f.env.PLUGIN_DATA, "standalone");
  const { params } = f.events("thread/start")[0];
  assert.equal(params.cwd, dir);
  assert.equal(params.projectId, undefined);
  assert.equal(params.sandbox, "read-only");
  assert.equal(job.project_resolution, "none");
  assert.deepEqual(fs.readdirSync(dir), []);
  for (const extra of [{ sandbox: "workspace-write" }, { draft_workspace: true }, { draft_id: "draft" }]) {
    assert.match(await call("start", { ...args, ...extra }, { error: true }), /real working directory/);
  }
  assert.match(await call("review", { target: "uncommitted", project_policy: "none" }, { error: true }), /real working directory/);
  const marker = path.join(dir, ".git");
  fs.writeFileSync(marker, "foreign");
  assert.match(await call("start", args, { error: true }), /empty/);
  fs.unlinkSync(marker);
  fs.rmdirSync(dir);
  fs.symlinkSync(f.other, dir, process.platform === "win32" ? "junction" : "dir");
  assert.match(await call("start", args, { error: true }), /symlink/);
  assert.equal(f.events("thread/start").length, 1);
});

const [major, minor] = process.versions.node.split(".").map(Number);
const sqlite = major >= 24 || major === 23 && minor >= 4 || major === 22 && minor >= 13;
test("read-only SQLite sees committed WAL data, honors CODEX_SQLITE_HOME and newer Desktop settings, and fails closed on damage", { skip: !sqlite }, async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const f = workspace(t, { NODE_NO_WARNINGS: "1" });
  f.env.CODEX_SQLITE_HOME = f.dir("db");
  const file = path.join(f.env.CODEX_SQLITE_HOME, "state_5.sqlite");
  const db = new DatabaseSync(file);
  const desktop = new DatabaseSync(path.join(f.home, ".codex-global-state.sqlite"));
  try {
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE projects(id TEXT,name TEXT,position INTEGER); CREATE TABLE project_roots(project_id TEXT, path TEXT,position INTEGER)");
    db.exec("INSERT INTO projects VALUES('p','Project',0)");
    db.prepare("INSERT INTO project_roots VALUES ('p',?,0)").run(f.root);
    db.exec("BEGIN IMMEDIATE; DELETE FROM projects;");
    desktop.exec("CREATE TABLE settings(scope TEXT,key TEXT,value TEXT)");
    desktop.prepare("INSERT INTO settings VALUES ('global','local-projects',?)").run(JSON.stringify({
      one: { id: "local-1", rootPaths: [f.root] }, two: { id: "local-2", rootPaths: [f.other] },
    }));
    f.save([["stale", f.dir()]]);
    f.env.MOCK_PROJECTS = JSON.stringify([{ id: "p", name: "Project", roots: [{ path: f.root }] }]);
    const { data } = await f.connect();
    const registry = await data("inspect", { action: "projects", cwd: f.sub });
    assert.equal(registry.registry_status, "available");
    assert.deepEqual(registry.projects.map(p => p.project_id), ["p", "local-2"]);
    const job = await data("start", { prompt: "test", cwd: f.sub, wait_seconds: 5 });
    assert.equal(job.project_id, "p");
    assert.equal(f.events("thread/start")[0].params.cwd, f.root);
    db.exec("ROLLBACK;");
  } finally {
    db.close();
    desktop.close();
  }
  fs.writeFileSync(file, "damaged sqlite");
  const { data } = await f.connect();
  const decision = await data("start", { prompt: "blocked", cwd: f.root });
  assert.equal(decision.reason, "registry_unavailable");
  assert.equal(decision.can_create_project, false);
  assert.equal(decision.project_count, null);
  assert.equal(f.events("thread/start").length, 1);
});

function desktop(t, mode = "json", wait = 4000) {
  const f = workspace(t, { MOCK_REGISTRATION: mode, NODE_NO_WARNINGS: "1", CODEX_BRIDGE_PROJECT_CREATE_WAIT_MS: String(wait) });
  const log = path.join(f.dir(), "project-links.jsonl");
  f.env.CODEX_BRIDGE_OPENER_JS = path.join(f.dir(), "opener.mjs");
  fs.writeFileSync(f.env.CODEX_BRIDGE_OPENER_JS, String.raw`import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const args = process.argv.slice(2);
fs.appendFileSync("project-links.jsonl", JSON.stringify(args) + "\n");
const target = new URL(args[0]).searchParams.get("path");
const { MOCK_REGISTRATION: mode, CODEX_HOME: home } = process.env;
if (mode === "fail") process.exit(1);
if (mode === "ignore") process.exit(0);
await delay(270);
if (mode === "sqlite") {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path.join(home, "state_5.sqlite"));
  db.exec("CREATE TABLE projects(id TEXT,name TEXT,position INTEGER); CREATE TABLE project_roots(project_id TEXT,path TEXT,position INTEGER)");
  db.exec("INSERT INTO projects VALUES ('official','Codex project',0)");
  db.prepare("INSERT INTO project_roots VALUES ('official',?,0)").run(target);
  db.close();
} else {
  const file = path.join(home, ".codex-global-state.json");
  const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { "local-projects": {} };
  state["local-projects"].desktop = { id: "desktop", name: "New", rootPaths: [target] };
  fs.writeFileSync(file, JSON.stringify(state));
}`);
  f.links = () => fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse) : [];
  return f;
}

const create = (cwd, extra) => ({ prompt: "work", cwd, project_policy: "create_project", wait_seconds: 8, ...extra });
const link = target => "codex://threads/new?" + new URLSearchParams({ path: target });

test("create_project creates only the final folder, encodes one URL, shares concurrent opens and verifies Desktop IDs", async t => {
  const f = desktop(t);
  const target = path.join(f.dir("Documents"), "磁浮 梁 #2 + R&D 50%");
  const official = { id: "official", roots: [{ path: target }] };
  f.env.MOCK_PROJECTS = JSON.stringify([{ id: "desktop", roots: [{ path: f.root }] }, official]);
  const { data, rpc } = await f.connect();
  const { tools } = await rpc("tools/list");
  for (const name of ["codex_app_start", "codex_app_review"]) {
    const policy = tools.find(tool => tool.name === name).inputSchema.properties.project_policy;
    assert.deepEqual(policy.enum, ["auto", "create_project", "use_cwd", "none"]);
    assert.equal(policy.default, "auto");
  }
  const start = client_request_key => data("start", create(target, { client_request_key }));
  const [first, retry, second] = await Promise.all([start("one"), start("one"), start("two")]);
  assert.equal(first.job_id, retry.job_id);
  assert.notEqual(first.job_id, second.job_id);
  assert(fs.statSync(target).isDirectory());
  assert.deepEqual(f.links(), [[link(target)]]);
  assert.match(f.links()[0][0], /%E7%A3%81.*\+%E6%A2%81\+%232\+%2B\+R%26D\+50%25/);
  for (const job of [first, retry, second]) {
    assert.equal(job.status, "completed");
    assert.equal(job.project_resolution, "created_project");
    assert.equal(job.project_id, "official");
  }
  assert.equal(f.events("project/list").length, 2);
  assert.equal(f.events("thread/start").length, 2);
  for (const event of f.events("thread/start")) {
    assert.equal(event.params.projectId, "official");
    assert.equal(event.params.cwd, target);
  }
  assert.equal((await start("three")).project_resolution, "matched_project_root");
  assert.equal(f.links().length, 1);
});

test("create_project sees delayed SQLite registration of a nested Git root for a new review", { skip: !sqlite }, async t => {
  const f = desktop(t, "sqlite");
  f.save([["outer", f.root]]);
  fs.writeFileSync(path.join(f.sub, ".git"), "gitdir: elsewhere");
  f.env.MOCK_PROJECTS = JSON.stringify([{ id: "official", roots: [{ path: f.sub }] }]);
  f.env.MOCK_REVIEW_PROMPT = "review";
  const { data } = await f.connect();
  const job = await data("review", { cwd: f.sub, project_policy: "create_project", target: "uncommitted", wait_seconds: 8 });
  assert.equal(job.status, "completed");
  assert.equal(job.project_resolution, "created_project");
  assert.equal(job.project_id, "official");
  assert.deepEqual(f.links(), [[link(f.sub)]]);
  assert.equal(f.events("thread/start")[0].params.projectId, "official");
  assert.equal(f.events("thread/start")[0].params.cwd, f.sub);
});

test("create_project reuses existing roots and does not split a registered parent into subprojects", async t => {
  const f = desktop(t);
  f.save([["alpha", f.root]]);
  f.env.MOCK_PROJECTS = JSON.stringify([{ id: "server", roots: [{ path: f.root }] }]);
  const { data } = await f.connect();
  const exact = await data("start", create(f.root));
  assert.equal(exact.project_resolution, "matched_project_root");
  assert.equal(exact.project_id, "server");
  const nested = await data("start", create(f.sub));
  assert.equal(nested.project_resolution, "snapped_to_project_root");
  assert.equal(nested.requested_relative_dir, "src/包");
  assert(nested.notices.some(n => /already belongs to the parent project/.test(n)));
  assert.equal(f.events("thread/start").at(-1).params.cwd, f.root);
  assert.match(f.events("thread/start").at(-1).params.developerInstructions, /src\/包/);
  assert.deepEqual(f.links(), []);
});

test("invalid, internal, broad or parent targets cannot create folders, launch Desktop or start a job", async t => {
  const f = desktop(t);
  const parent = f.dir("Projects");
  const child = f.dir("Projects", "Nested");
  const alias = path.join(f.dir(), "alias");
  const privateAlias = path.join(f.dir(), "hidden");
  fs.symlinkSync(parent, alias, process.platform === "win32" ? "junction" : "dir");
  fs.symlinkSync(f.home, privateAlias, process.platform === "win32" ? "junction" : "dir");
  f.save([["child", child]]);
  const { call, data } = await f.connect();
  const blocked = async (cwd, re, extra) => assert.match(await call("start", create(cwd, extra), { error: true }), re);
  await blocked(undefined, /absolute cwd/);
  await blocked("relative", /absolute path/);
  await blocked(f.root, /project_id/, { project_id: "child" });
  await blocked(f.root, /persistent/, { ephemeral: true });
  for (const suffix of [".", ".."]) await blocked(f.root + path.sep + suffix, /folder name/);
  const missing = path.join(f.other, "missing");
  await blocked(path.join(missing, "leaf"), /immediate parent/);
  assert(!fs.existsSync(missing));
  for (const dir of [f.home, privateAlias, f.dir("tmp"), f.dir("plugin_data"), f.dir(".gemini")]) {
    const leaf = path.join(dir, "blocked");
    await blocked(leaf, /temporary cwd/);
    assert(!fs.existsSync(leaf));
  }
  if (process.platform === "win32") await blocked("\\\\unreachable.invalid\\share\\", /filesystem root/);
  for (const dir of [path.parse(f.root).root, f.dir(), f.dir("Desktop"), f.dir("Downloads"), f.dir("Documents"), parent, alias]) {
    const reason = [parent, alias].includes(dir) ? /contains registered subprojects/ : /filesystem root|home/;
    await blocked(dir, reason);
    const auto = await data("start", { prompt: "test", cwd: dir });
    assert.equal(auto.status, "project_confirmation_needed");
    assert.equal(auto.can_create_project, false);
    assert.doesNotMatch(auto.message, /create_project/);
  }
  f.save([["alias", path.join(alias, "Nested")]]);
  await blocked(parent, /contains registered subprojects/);
  assert.equal((await data("inspect", { action: "jobs" })).jobs.length, 0);
  assert.deepEqual(f.links(), []);
  assert.deepEqual(f.events(), []);
});

for (const mode of ["fail", "ignore"]) {
  test("create_project continues without an unverified ID when the opener reports " + mode, async t => {
    const f = desktop(t, mode, 750);
    f.save([["other", f.other]]);
    const { data } = await f.connect();
    const job = await data("start", create(f.root));
    assert.equal(job.status, "completed");
    assert.equal(job.project_resolution, "create_project_pending");
    assert(job.notices.some(n => /Codex Desktop.*unconfirmed.*trust this folder.*requested directory/.test(n)));
    assert.deepEqual(f.links(), [[link(f.root)]]);
    assert.equal(f.events("project/list").length, 0);
    assert.equal(f.events("thread/start")[0].params.cwd, f.root);
    assert.equal(f.events("thread/start")[0].params.projectId, undefined);
  });
}

test("project search matches names and any root case-insensitively across the whole registry before limit", async t => {
  const f = workspace(t);
  f.save([...Array.from({ length: 43 }, (_, i) => ["project-" + i, path.join(f.root, String(i))]),
    ["磁浮梁 West", f.other, f.dir("Research-Lab")], ["WEST Annex", f.sub]]);
  const { data, call } = await f.connect();
  const lookup = search => data("inspect", { action: "projects", search, limit: 1, cwd: f.root });
  const short = await lookup("磁浮梁");
  assert.equal(short.project_count, 45);
  assert.equal(short.match_count, 1);
  assert.equal(short.projects[0].name, "磁浮梁 West");
  const multiple = await lookup("wEsT");
  assert.equal(multiple.match_count, 2);
  assert.equal(multiple.projects.length, 1);
  assert.equal((await lookup("ARCH-lAb")).projects[0].name, "磁浮梁 West");
  assert.deepEqual((await lookup("no-such-project")).projects, []);
  assert.match(await call("inspect", { action: "projects", search: " " }, { error: true }), /nonempty/);
  assert.deepEqual(f.events(), []);
});

test("cancelling one pending registration leaves its peer running and blocks overlapping parent creation", async t => {
  const f = desktop(t, "ignore");
  const target = f.dir("Alpha-2", "nested");
  const { call, data } = await f.connect();
  const first = data("start", create(target, { client_request_key: "first" }), { error: true });
  const peer = data("start", create(target, { client_request_key: "peer" }));
  const pending = await data("inspect", { action: "jobs", client_request_key: "first" });
  assert.equal(pending.project_resolution, "creating_project");
  assert.equal(pending.status, "starting");
  assert.match(await call("start", create(f.other), { error: true }), /overlapping/);
  assert.equal((await data("control", { action: "cancel", job_id: pending.job_id })).status, "cancelled");
  assert.equal((await first).status, "cancelled");
  assert.deepEqual(f.events(), []);
  f.save([["registered", target]]);
  const job = await peer;
  assert.equal(job.status, "completed");
  assert.equal(job.project_resolution, "created_project");
  assert.equal(job.project_id, undefined);
  assert.equal(f.events("thread/start").length, 1);
  assert.equal(f.events("thread/start")[0].params.projectId, undefined);
  assert.deepEqual(f.links(), [[link(target)]]);
});

test("a folder redirected to an internal path during Desktop registration fails before child launch", async t => {
  const f = desktop(t, "ignore");
  const { data } = await f.connect();
  const job = data("start", create(f.other, { client_request_key: "swap" }), { error: true });
  const pending = await data("inspect", { action: "jobs", client_request_key: "swap" });
  assert.equal(pending.status, "starting");
  fs.rmdirSync(f.other);
  fs.symlinkSync(f.home, f.other, process.platform === "win32" ? "junction" : "dir");
  f.save([["registered", f.other]]);
  const failed = await job;
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /Internal or temporary/);
  assert.deepEqual(f.events(), []);
});
