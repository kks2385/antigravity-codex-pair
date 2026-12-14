import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const bridge = path.join(root, "scripts/codex-app-mcp.mjs");
const mock = path.join(root, "tests/mock-codex-app-server.mjs");
const dist = path.join(root, "dist");
const identity = { name: "codex-app-bridge", version: "1.0.0" };
const readJson = file => JSON.parse(fs.readFileSync(file, "utf8"));

function fixture(t, overrides = {}) {
  fs.mkdirSync(dist, { recursive: true });
  assert(fs.lstatSync(dist).isDirectory());
  const dir = fs.mkdtempSync(path.join(dist, ".bridge-test-"));
  const log = path.join(dir, "events.jsonl");
  const state = path.join(dir, "state.json");
  const preferences = path.join(dir, "preferences.json");
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(MOCK_|CODEX_BRIDGE_)/i.test(k))),
    CODEX_JS_PATH: mock,
    CODEX_BIN_PATH: path.join(dir, "missing-binary"),
    CODEX_BRIDGE_STATE_FILE: state,
    CODEX_BRIDGE_PREFERENCES_FILE: preferences,
    PLUGIN_DATA: path.join(dir, "data"),
    MOCK_LOG: log,
    ...overrides,
  };
  const clients = [];
  t.after(async () => {
    try {
      await Promise.all(clients.map(client => client.close()));
    } finally {
      assert.equal(path.dirname(dir), dist);
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  function events(method) {
    if (!fs.existsSync(log)) return [];
    return fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean)
      .map(line => JSON.parse(line)).filter(event => !method || event.method === method);
  }

  async function connect() {
    const client = mcpClient(env);
    clients.push(client);
    const handshake = await client.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    assert.deepEqual(handshake.serverInfo, identity);
    assert.equal(handshake.protocolVersion, "2025-06-18");
    client.notify("notifications/initialized");
    return client;
  }

  function cli(args, expectedStatus = 0) {
    const result = spawnSync(process.execPath, [bridge, ...args], { cwd: dir, env, encoding: "utf8", timeout: 26000, windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.status, expectedStatus, result.stderr + result.stdout);
    assert.equal(result.stderr, "");
    return result.stdout.trim();
  }

  return { dir, state, preferences, env, events, connect, cli };
}

function mcpClient(env) {
  const child = spawn(process.execPath, [bridge], { cwd: path.dirname(env.MOCK_LOG), env, windowsHide: true });
  const pending = new Map();
  const notifications = [];
  let nextId = 0;
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const closed = new Promise(resolve => child.once("close", code => {
    for (const callback of pending.values()) callback({ error: { message: "Bridge closed: " + stderr } });
    resolve(code);
  }));
  const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on("line", line => {
    const message = JSON.parse(line);
    assert.equal(message.jsonrpc, "2.0");
    if (message.method) notifications.push(message);
    else {
      assert(pending.has(message.id), "Unexpected RPC response");
      pending.get(message.id)(message);
    }
  });

  function notify(method, params = {}, id) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  }

  function rpc(method, params = {}, timeout = 20000) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => reject(new Error(`${method} timed out. ${stderr}`)), timeout);
      pending.set(id, message => {
        clearTimeout(timer);
        pending.delete(id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      });
      notify(method, params, id);
    });
  }

  async function call(tool, args, { error = false, progressToken, timeout } = {}) {
    const result = await rpc("tools/call", {
      name: "codex_app_" + tool, arguments: args, _meta: { progressToken },
    }, timeout);
    const text = result.content[0].text;
    assert.equal(Boolean(result.isError), error, text);
    return text;
  }

  async function close() {
    if (child.stdin.writable) child.stdin.end();
    const watchdog = setTimeout(() => child.kill("SIGKILL"), 15000);
    try {
      assert.equal(await closed, 0, stderr);
      assert.equal(stderr, "");
    } finally {
      clearTimeout(watchdog);
    }
  }

  return { rpc, call, notify, notifications, close };
}

function field(text, name) {
  const line = text.split("\n").find(line => line.startsWith(name + ": "));
  assert(line, `Missing ${name} in ${text}`);
  return line.slice(name.length + 2);
}

function assertExited(f, pid) {
  assert(f.events("stdin/closed").some(event => event.pid === pid), "app-server stdin still open");
  assert(f.events("process/exit").some(event => event.pid === pid && event.params.code === 0), "app-server did not exit cleanly");
}

test("MCP negotiates the protocol and exposes six English tools with fixed sandbox limits", async t => {
  const f = fixture(t, { CODEX_APP_ALLOW_DANGER_FULL_ACCESS: "1" });
  const { rpc, call } = await f.connect();
  const { tools } = await rpc("tools/list");
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    "codex_app_cancel", "codex_app_continue", "codex_app_inspect", "codex_app_preferences", "codex_app_start", "codex_app_wait",
  ]);
  assert.doesNotMatch(JSON.stringify(tools), /danger-full-access|\p{Script=Han}/u);
  for (const { description, inputSchema } of tools) {
    assert.match(description, /[A-Za-z]+ /);
    assert.equal(inputSchema.additionalProperties, false);
    for (const spec of Object.values(inputSchema.properties)) assert.match(spec.description, /[A-Za-z]/);
    if (inputSchema.properties.sandbox) assert.deepEqual(inputSchema.properties.sandbox.enum, ["read-only", "workspace-write"]);
  }
  const prefs = tools.find(tool => tool.name === "codex_app_preferences").inputSchema;
  assert.deepEqual(prefs.required, ["action"]);
  assert.deepEqual(prefs.properties.action.enum, ["get", "set", "reset"]);
  assert.deepEqual(prefs.properties.preset.enum, ["interactive", "default_fast", "minimal"]);
  assert.match(await call("start", { prompt: "test", sandbox: "danger-full-access" }, { error: true }), /Invalid sandbox/);
  assert.equal(f.events().length, 0);
});

test("preferences persist across sessions, apply overrides, recompute presets and reset locally", async t => {
  const f = fixture(t);
  const first = await f.connect();
  const pref = async args => JSON.parse(await first.call("preferences", args));
  const defaults = {
    initialized: false, preset: "interactive", tier_prompt: "first_turn", receipt_card: "compact",
    confirm_before_write: true, updated_at: null, storage_path: f.preferences,
  };
  assert.deepEqual(await pref({ action: "get" }), defaults);
  assert(!fs.existsSync(f.preferences));
  const saved = await pref({ action: "set", preset: "minimal" });
  assert.equal(saved.updated_at, new Date(saved.updated_at).toISOString());
  assert.deepEqual(saved, { ...defaults, initialized: true, preset: "minimal", tier_prompt: "never", receipt_card: "off", updated_at: saved.updated_at });
  const { storage_path, ...stored } = saved;
  assert.equal(storage_path, f.preferences);
  assert.deepEqual(readJson(f.preferences), stored);
  const second = await f.connect();
  assert.deepEqual(JSON.parse(await second.call("preferences", { action: "get" })), saved);
  const custom = await pref({ action: "set", confirm_before_write: false });
  assert.deepEqual(custom, { ...saved, preset: "custom", confirm_before_write: false, updated_at: custom.updated_at });
  assert.equal((await pref({ action: "set", preset: "minimal", receipt_card: "compact" })).preset, "default_fast");
  assert.equal((await pref({ action: "set", tier_prompt: "first_turn" })).preset, "interactive");
  assert.deepEqual(await pref({ action: "reset" }), defaults);
  assert.deepEqual(await pref({ action: "reset" }), defaults);
  assert.deepEqual(fs.readdirSync(f.dir), []);
});

test("invalid preferences recover without rewriting and invalid requests cannot mutate storage", async t => {
  const f = fixture(t);
  const { call } = await f.connect();
  for (const data of ["{", '{"initialized":true,"preset":"custom"}', "null"]) {
    fs.writeFileSync(f.preferences, data);
    const result = JSON.parse(await call("preferences", { action: "get" }));
    assert.equal(result.initialized, false);
    assert.equal(result.preset, "interactive");
    assert.match(result.warning, /Invalid preferences/);
    assert.equal(fs.readFileSync(f.preferences, "utf8"), data);
  }
  for (const args of [
    {}, { action: "change" }, { action: "set" }, { action: "set", confirm_before_write: "false" },
    { action: "set", preset: "custom" }, { action: "set", receipt_card: "full" },
    { action: "set", tier_prompt: "always" }, { action: "set", extra: true }, { action: "reset", preset: "minimal" },
  ]) {
    assert.match(await call("preferences", args, { error: true }), /action|set|argument|must/);
  }
  assert.equal(fs.readFileSync(f.preferences, "utf8"), "null");
  const lock = f.preferences + ".lock";
  fs.writeFileSync(lock, process.pid + ":held");
  assert.match(await call("preferences", { action: "reset" }, { error: true }), /lock/);
  assert.equal(fs.readFileSync(f.preferences, "utf8"), "null");
  fs.unlinkSync(lock);
  const saved = JSON.parse(await call("preferences", { action: "set", receipt_card: "off" }));
  assert.equal(saved.preset, "custom");
  assert.equal(saved.confirm_before_write, true);
  assert.deepEqual(fs.readdirSync(f.dir), ["preferences.json"]);
});

test("PLUGIN_DATA is created on demand and concurrent preference updates preserve both changes", async t => {
  const f = fixture(t);
  delete f.env.CODEX_BRIDGE_PREFERENCES_FILE;
  const [a, b] = await Promise.all([f.connect(), f.connect()]);
  await Promise.all([
    a.call("preferences", { action: "set", receipt_card: "off" }),
    b.call("preferences", { action: "set", confirm_before_write: false }),
  ]);
  const result = JSON.parse(await a.call("preferences", { action: "get" }));
  assert.equal(result.storage_path, path.join(f.env.PLUGIN_DATA, "preferences.json"));
  assert.equal(result.receipt_card, "off");
  assert.equal(result.confirm_before_write, false);
  assert.deepEqual(fs.readdirSync(f.env.PLUGIN_DATA), ["preferences.json"]);
  assert.equal(f.events().length, 0);
});

test("inspect retrieves paged models with preferences, quota, filtered threads and recent replies", async t => {
  const f = fixture(t);
  const { call } = await f.connect();
  const prefs = JSON.parse(await call("preferences", { action: "set", preset: "default_fast" }));
  const inspect = (action, args) => call("inspect", { action, ...args });
  const catalog = JSON.parse(await inspect("models"));
  assert.deepEqual(catalog.preferences, prefs);
  assert.equal(catalog.version, "codex-cli 0.0.0-mock");
  assert.deepEqual(catalog.models.map(m => m.model), ["mock-model", "mock-alt"]);
  assert.equal(catalog.defaults.service_tier, "priority");
  assert.equal(catalog.defaults.model_reasoning_effort, "medium");
  assert.doesNotMatch(JSON.stringify(catalog), /mock-private-value/);
  const quota = await inspect("rate_limits");
  assert.match(quota, /Weekly window: 30% used \/ 70% remaining/);
  assert.match(quota, /credits 9.5/);
  const page = JSON.parse(await inspect("threads", { cwd: f.dir, search: "Project", limit: 1 }));
  assert.equal(page.threads[0].link, "codex://threads/thread-a");
  assert.equal(page.nextCursor, "1");
  const next = JSON.parse(await inspect("threads", { cursor: page.nextCursor }));
  assert.deepEqual(next.threads.map(t => t.thread_id), ["thread-b"]);
  const reply = await inspect("thread_read", { thread_id: "thread-a" });
  assert.match(reply, /Project review/);
  assert.match(reply, /Codex: Previous answer\nUser: Previous question/);
  assert.doesNotMatch(reply, /Private progress/);
  assert.equal(f.events("turn/start").length, 0);
  for (const { pid } of f.events("initialize")) assertExited(f, pid);
});

test("start separates ephemeral and persistent threads, sets titles, and reports progress and usage", async t => {
  const f = fixture(t);
  const { call, notifications } = await f.connect();
  const ephemeral = await call("start", { prompt: "Review", ephemeral: true }, { progressToken: "progress" });
  assert.equal(field(ephemeral, "ephemeral"), "true");
  assert.equal(field(ephemeral, "status"), "completed");
  assert.match(ephemeral, /Turn tokens: input 100 \(cached 60\), output 40 \(reasoning 10\), total 140/);
  assert.match(ephemeral, /Last call: .*Thread total: .*Context window 64000/);
  assert.match(ephemeral, /Quota: .*70% remaining/);
  assert.match(ephemeral, /Mock response$/);
  assert(notifications.some(msg => msg.method === "notifications/progress" && msg.params.progressToken === "progress"));
  const first = f.events("thread/start")[0].params;
  assert.equal(first.ephemeral, true);
  assert.equal(first.sandbox, "read-only");
  assert.equal(first.approvalPolicy, "never");
  assert.equal(f.events("turn/start")[0].params.sandboxPolicy.type, "readOnly");
  assert(!fs.existsSync(f.state));
  assert.match(await call("start", { prompt: "test", ephemeral: true, title: "no" }, { error: true }), /title/);

  const persistent = await call("start", {
    prompt: "Edit", title: "Project review", cwd: f.dir, sandbox: "workspace-write", service_tier: "fast", effort: "high",
  });
  const threadId = field(persistent, "thread_id");
  assert.equal(field(persistent, "status"), "completed");
  assert.equal(field(persistent, "title"), "Project review");
  assert.equal(field(persistent, "service_tier"), "priority");
  assert.doesNotMatch(persistent, /ephemeral: true/);
  assert.deepEqual(f.events("thread/name/set").map(e => e.params), [{ threadId, name: "Project review" }]);
  assert.equal(f.events("turn/start")[1].params.sandboxPolicy.type, "workspaceWrite");
  assert.deepEqual(readJson(f.state).ownedThreads, [threadId]);
});

test("the bridge stops before turn/start when Codex returns a more permissive sandbox", async t => {
  const f = fixture(t, { MOCK_SANDBOX: "workspaceWrite" });
  const { call } = await f.connect();
  const text = await call("start", { prompt: "Read only", ephemeral: true }, { error: true });
  assert.match(text, /sandbox permissions/);
  assert.equal(f.events("turn/start").length, 0);
});

test("continue resumes normally and archives only successfully superseded bridge threads", async t => {
  const f = fixture(t, { MOCK_THREAD_ID: "owned", MOCK_LOCKED_THREADS: "owned,external" });
  const client = await f.connect();
  await client.call("start", { prompt: "Create", title: "Original title" });
  await client.close();
  const { call } = await f.connect();
  const resume = (thread_id, overrides, options) => call("continue", { thread_id, prompt: "Continue", ...overrides }, options);
  const normal = await resume("unlocked");
  assert.equal(field(normal, "thread_id"), "unlocked");
  assert.doesNotMatch(normal, /forked_from/);
  assert.deepEqual(readJson(f.state).ownedThreads, ["owned"]);
  const refused = await resume("owned", { fork_on_lock: false }, { error: true });
  assert.match(refused, /Writer lock conflict/);
  assert.equal(f.events("thread/fork").length, 0);

  await resume("owned", { prompt: "[fail]" }, { error: true });
  assert.equal(f.events("thread/archive").length, 0);
  const owned = await resume("owned");
  assert.equal(field(owned, "thread_id"), "fork-owned");
  assert.equal(field(owned, "forked_from"), "owned");
  assert.equal(field(owned, "title"), "Original title");
  assert.match(owned, /Archived the original bridge-owned thread/);
  const external = await resume("external");
  assert.equal(field(external, "thread_id"), "fork-external");
  assert.equal(field(external, "forked_from"), "external");
  assert.deepEqual(f.events("thread/archive").map(e => e.params.threadId), ["owned"]);
  assert.deepEqual(readJson(f.state).ownedThreads, ["owned", "fork-owned", "fork-external"]);
});

test("wait snapshots, retries and completed results share one job per client_request_key", async t => {
  const f = fixture(t);
  const { call } = await f.connect();
  const args = { prompt: "[slow]", wait_seconds: 0, idle_timeout_seconds: 65, client_request_key: "retry" };
  const snapshot = await call("start", args);
  const job_id = field(snapshot, "job_id");
  const thread_id = field(snapshot, "thread_id");
  assert.equal(field(snapshot, "status"), "running");
  assert.equal(field(snapshot, "idle_timeout_seconds"), "65");
  assert.equal(field(snapshot, "timeout_seconds"), "43200");
  assert.equal(field(await call("start", args), "job_id"), job_id);
  assert.equal(field(await call("wait", { thread_id, wait_seconds: 0 }), "job_id"), job_id);
  assert.match(await call("wait", { list_jobs: true }), /total_jobs: 1/);
  for (const change of [{ prompt: "different" }, { idle_timeout_seconds: 100 }, { sandbox: "workspace-write" }]) {
    const conflict = await call("start", { ...args, ...change }, { error: true });
    assert.match(conflict, /client_request_key=retry.*different arguments/);
  }
  const recovered = await call("wait", { client_request_key: "retry", wait_seconds: 8 });
  assert.equal(field(recovered, "status"), "completed");
  assert.equal(field(recovered, "job_id"), job_id);
  assert.match(recovered, /Slow response/);
  assert.equal(await call("start", { ...args, wait_seconds: 2 }), recovered);
  assert.equal(f.events("turn/start").length, 1);
});

test("cancel interrupts the running turn once and closes the child before returning", async t => {
  const f = fixture(t);
  const { call } = await f.connect();
  const snapshot = await call("start", { prompt: "[hold]", wait_seconds: 0, client_request_key: "cancel" });
  const job_id = field(snapshot, "job_id");
  const threadId = field(snapshot, "thread_id");
  const turnId = field(snapshot, "turn_id");
  assert.match(await call("continue", { prompt: "Overlapping", thread_id: threadId }, { error: true }), /active job/);
  const cancelled = await call("cancel", { client_request_key: "cancel" });
  assert.equal(field(cancelled, "status"), "cancelled");
  assert.equal(await call("cancel", { job_id }), cancelled);
  assert.deepEqual(f.events("turn/interrupt").map(e => e.params), [{ threadId, turnId }]);
  assertExited(f, f.events("turn/start")[0].pid);
});

test("MCP stdin EOF also interrupts active turns and reaps the child", async t => {
  const f = fixture(t);
  const { call, close } = await f.connect();
  await call("start", { prompt: "[hold]", wait_seconds: 0 });
  await close();
  assert.equal(f.events("turn/interrupt").length, 1);
  assertExited(f, f.events("turn/start")[0].pid);
});

test("a child that stays alive after EOF is terminated and the completed result is preserved", async t => {
  const f = fixture(t, { MOCK_DELAY_EXIT: "1" });
  const { call } = await f.connect();
  const result = await call("start", { prompt: "Review", ephemeral: true });
  assert.equal(field(result, "status"), "completed");
  assert.match(result, /required forced cleanup/);
  assert.match(result, /Mock response$/);
  const { pid } = f.events("stdin/closed")[0];
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("headless mode responds to interactive command approval with decline", async t => {
  const f = fixture(t);
  const { call } = await f.connect();
  const result = await call("start", { prompt: "[approval]", approval_policy: "on-request" });
  assert.equal(field(result, "status"), "completed");
  assert.match(result, /Headless bridge declined.*requestApproval/);
  assert.deepEqual(f.events("approval/response").map(e => e.params), [{ decision: "decline" }]);
});

test("CLI flags bypass MCP and doctor runs only a bounded read-only handshake", async t => {
  const f = fixture(t);
  assert.equal(f.cli(["--version"]), "codex-app-bridge 1.0.0");
  assert.equal(f.cli(["-v"]), "codex-app-bridge 1.0.0");
  const help = f.cli(["--help"]);
  assert.equal(help, f.cli(["-h"]));
  for (const option of ["--doctor --json", "--version", "CODEX_JS_PATH", "CODEX_BIN_PATH", "CODEX_BRIDGE_STATE_FILE", "CODEX_BRIDGE_PREFERENCES_FILE"]) {
    assert(help.includes(option));
  }
  assert.equal(f.events().length, 0);
  const { call } = await f.connect();
  const preferences = JSON.parse(await call("preferences", { action: "set", preset: "minimal" }));
  const output = f.cli(["--doctor", "--json"]);
  assert.doesNotMatch(output, /mock-private-value/);
  const report = JSON.parse(output);
  assert.equal(report.ok, true);
  assert.equal(report.node.ok, true);
  assert.equal(report.state_file, f.state);
  assert.deepEqual(report.preferences, preferences);
  assert.equal(report.cli.version, "codex-cli 0.0.0-mock");
  assert.deepEqual(report.cli.args, [mock, "app-server", "--listen", "stdio://"]);
  assert.deepEqual(report.app_server, {
    ready: true, model_count: 2,
    defaults: { model: "mock-model", service_tier: "priority", model_reasoning_effort: "medium" },
  });
  assert.deepEqual(f.events().map(e => e.method), [
    "--version", "initialize", "initialized", "config/read", "model/list", "model/list", "stdin/closed", "process/exit",
  ]);
  assert.match(f.cli(["--doctor"]), /app-server: ready/);
  assert(!fs.existsSync(f.state));
});

test("GUI discovery with an empty PATH picks the newest stable Node installation", t => {
  const f = fixture(t);
  for (const key of Object.keys(f.env)) {
    if (/^(PATH|CODEX_JS_PATH|CODEX_BIN_PATH|NVM_BIN|NVM_SYMLINK|FNM_MULTISHELL_PATH)$/i.test(key)) delete f.env[key];
  }
  Object.assign(f.env, { PATH: "", HOME: f.dir, APPDATA: f.dir, LOCALAPPDATA: f.dir });
  const windows = process.platform === "win32";
  const mockUrl = new URL("./mock-codex-app-server.mjs", import.meta.url).href;
  for (const version of ["v20.9.0", "v20.10.0-rc.2", "v20.10.0"]) {
    const file = windows
      ? path.join(f.dir, "fnm/node-versions", version, "installation/node_modules/@openai/codex/bin/codex.js")
      : path.join(f.dir, ".nvm/versions/node", version, "bin/codex");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/usr/bin/env node\nimport(${JSON.stringify(mockUrl)});\n`, { mode: 0o755 });
  }
  const report = JSON.parse(f.cli(["--doctor", "--json"]));
  const selected = windows ? report.cli.args[0] : report.cli.command;
  assert(selected.split(path.sep).includes("v20.10.0"), selected);
  if (windows) assert.equal(report.cli.command, process.execPath);
  assert.equal(report.cli.version, "codex-cli 0.0.0-mock");
  assert.equal(report.app_server.ready, true);
});

test("doctor reports missing CLI and handshake errors without echoing child credentials", t => {
  const f = fixture(t, { MOCK_FAIL_METHOD: "config/read" });
  const output = f.cli(["--doctor", "--json"], 1);
  assert.doesNotMatch(output, /mock-private-value/);
  const failed = JSON.parse(output);
  assert.equal(failed.ok, false);
  assert.equal(failed.app_server.ready, false);
  assert.equal(failed.cli.version, "codex-cli 0.0.0-mock");
  assertExited(f, f.events("initialize")[0].pid);
  f.env.CODEX_JS_PATH = path.join(f.dir, "missing.mjs");
  const missing = JSON.parse(f.cli(["--doctor", "--json"], 1));
  assert.equal(missing.ok, false);
  assert.match(missing.errors.join(" "), /CODEX_JS_PATH.*CODEX_BIN_PATH/);
});

test("release --check verifies the ZIP and includes only the eleven plugin files at its root", () => {
  const pack = path.join(root, "scripts/pack-release.mjs");
  const run = spawnSync(process.execPath, [pack, "--check"], { encoding: "utf8", windowsHide: true, timeout: 15000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Verified ZIP.*CRC32/);
  const zip = fs.readFileSync(path.join(dist, "codex-app-bridge-1.0.0.zip"));
  const names = [];
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const nameLength = zip.readUInt16LE(offset + 26);
    names.push(zip.toString("utf8", offset + 30, offset + 30 + nameLength));
    offset += 30 + nameLength + zip.readUInt16LE(offset + 28) + zip.readUInt32LE(offset + 18);
  }
  assert.equal(zip.readUInt32LE(offset), 0x02014b50);
  assert.deepEqual(names.sort(), [
    "plugin.json", "mcp_config.json", "README.md", "README.zh-CN.md", "CHANGELOG.md", "LICENSE",
    "assets/logo.svg", "rules/AGENTS.md", "scripts/codex-app-mcp.mjs",
    "examples/pm-codex-workflow.md", "examples/pm-codex-workflow.zh-CN.md",
  ].sort());
});

test("real total and idle timeouts interrupt silent turns independently", { timeout: 95000 }, async t => {
  const f = fixture(t);
  const { call } = await f.connect();
  const start = timeout_seconds => call("start", {
    prompt: "[hold]", ephemeral: true, wait_seconds: 0, timeout_seconds, idle_timeout_seconds: 60,
  });
  const invalid = await call("start", { prompt: "test", idle_timeout_seconds: 59 }, { error: true });
  assert.match(invalid, /idle_timeout_seconds.*60/);
  // Exercise the public limits concurrently, without test-only timer overrides in the bridge.
  const idle = await start(90);
  const total = await start(10);
  const wait = snapshot => call("wait", { job_id: field(snapshot, "job_id"), wait_seconds: 80 }, { error: true, timeout: 85000 });
  const [idleResult, totalResult] = await Promise.all([wait(idle), wait(total)]);
  assert.equal(field(idleResult, "timeout_kind"), "idle");
  assert.equal(field(totalResult, "timeout_kind"), "total");
  assert(Number(field(idleResult, "elapsed_seconds")) >= 60);
  assert(Number(field(totalResult, "elapsed_seconds")) >= 10);
  assert.equal(f.events("turn/interrupt").length, 2);
  for (const { pid } of f.events("turn/start")) assertExited(f, pid);
});
