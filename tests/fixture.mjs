import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));
const bridge = path.join(root, "scripts/codex-app-mcp.mjs");
const mock = path.join(root, "tests/mock-codex-app-server.mjs");
// Keep cwd, PLUGIN_DATA and file URLs on the same physical path, including
// checkouts reached through macOS aliases such as /var and /private/var.
const dist = path.join(fs.realpathSync.native(root), "dist");
export const identity = { name: "codex-pair", version: "2.6.0" };
export const readJson = file => JSON.parse(fs.readFileSync(file, "utf8"));

export function fixture(t, overrides = {}) {
  fs.mkdirSync(dist, { recursive: true });
  assert(fs.lstatSync(dist).isDirectory());
  const dir = fs.mkdtempSync(path.join(dist, ".bridge-test-"));
  const temp = path.join(dir, "tmp");
  fs.mkdirSync(temp);
  const log = path.join(dir, "events.jsonl");
  const state = path.join(dir, "state.json");
  const preferences = path.join(dir, "preferences.json");
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(MOCK_|CODEX_BRIDGE_)/i.test(k))),
    HOME: dir, USERPROFILE: dir, TMPDIR: temp, TEMP: temp, TMP: temp, CODEX_SQLITE_HOME: "", CODEX_HOME: path.join(dir, ".codex"),
    CODEX_AGY_BRIDGE_ORIGIN: "", ANTIGRAVITY_CONVERSATION_ID: "",
    CODEX_JS_PATH: mock,
    CODEX_BIN_PATH: path.join(dir, "missing-binary"),
    CODEX_BRIDGE_OPENER_JS: path.join(dir, "disabled-opener.mjs"),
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

  async function connect(reverse = false, capabilities = {}) {
    const client = mcpClient(env, reverse);
    clients.push(client);
    const handshake = await client.rpc("initialize", { protocolVersion: "2025-06-18", capabilities, clientInfo: { name: "test", version: "1" } });
    assert.deepEqual(handshake.serverInfo, reverse ? { name: "antigravity-bridge", version: identity.version } : identity);
    assert.equal(handshake.protocolVersion, "2025-06-18");
    client.handshake = handshake;
    client.capabilities = handshake.capabilities;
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

function mcpClient(env, reverse) {
  const child = spawn(process.execPath, [reverse ? path.join(root,"scripts/antigravity-mcp.mjs") : bridge], { cwd: path.dirname(env.MOCK_LOG), env, windowsHide: true });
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

  async function call(tool, args, { error = false, progressToken, timeout, meta } = {}) {
    const result = await rpc("tools/call", {
      name: "codex_app_" + tool, arguments: args, _meta: { progressToken, ...meta },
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

  async function data(tool, args, { error = false, meta } = {}) {
    const res = await rpc("tools/call", { name: (reverse ? "antigravity_" : "codex_app_") + tool, arguments: args, _meta: meta }, 35000);
    assert.equal(Boolean(res.isError), error, res.content[0].text);
    assert(res.structuredContent);
    return res.structuredContent;
  }
  return { rpc, call, data, notify, notifications, close };
}
