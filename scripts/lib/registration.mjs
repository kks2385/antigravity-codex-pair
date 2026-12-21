import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { lease, removeFile, retryBusy } from "./common.mjs";
import { daemonRequest } from "./reverse-client.mjs";

const configFile = path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "config.toml");
const server = fileURLToPath(new URL("../antigravity-mcp.mjs", import.meta.url));
const marker = "codex-pair managed reverse MCP";
const legacyMarker = "antigravity-codex-pair managed reverse MCP";
const migration = "Run node scripts/codex-app-mcp.mjs --disable-reverse in the old antigravity-codex-pair directory before enabling reverse access in codex-pair.";
const begin = "# BEGIN " + marker;
const end = "# END " + marker;
const added = "# Preceding line break belongs to this block";
const target = "antigravity_bridge";

// Read structure only. Never reserialize user TOML. Quoted keys, comments and
// multi-line string bodies must not masquerade as headers or managed markers.
function parse(source) {
  let i = 0;
  const root = new Map(), declared = new Set(), dotted = new Set(), sealed = new Set(), markers = [];
  let table = root;
  const bad = () => { throw new Error("Invalid or unsupported TOML structure at line " + (source.slice(0, i).split("\n").length)); };
  function space() { while (/[ \t]/.test(source[i] ?? "")) i++; }
  function comment() {
    if (source[i] !== "#") return;
    const lineEnd = source.indexOf("\n", i);
    const stop = lineEnd === -1 ? source.length : lineEnd;
    const line = source.slice(i, stop).replace(/\r$/, "");
    if (line.includes(marker) || line.includes(legacyMarker)) {
      if (i && source[i-1] !== "\n") bad();
      markers.push({ i, line, after: Math.min(stop + 1, source.length) });
    }
    i = stop;
  }
  function trivia() {
    for (;;) {
      space();
      comment();
      if (source.startsWith("\r\n", i)) i += 2;
      else if (source[i] === "\n") i++;
      else break;
    }
  }
  function quoted(key) {
    const q = source[i], multi = !key && source.startsWith(q.repeat(3), i);
    const delim = q.repeat(multi ? 3 : 1);
    const start = i;
    i += delim.length;
    while (i < source.length) {
      if (source.startsWith(delim, i)) {
        i += delim.length;
        if (multi && !key) {
          for (let n = 0; n < 2 && source[i] === q; n++) i++;
          return source.slice(start + 3, i - 3);
        }
        const raw = source.slice(start, i);
        if (q === "'") return raw.slice(1,-1);
        try { return JSON.parse(raw.replace(/\\U([0-9a-fA-F]{8})/g, (_, h) => String.fromCodePoint(parseInt(h,16)))); }
        catch { bad(); }
      }
      if (!multi && /[\r\n]/.test(source[i])) bad();
      if (q === '"' && source[i] === "\\") i++;
      i++;
    }
    bad();
  }
  function keys() {
    const out = [];
    for (;;) {
      space();
      if (source[i] === '"' || source[i] === "'") out.push(quoted(true));
      else {
        const match = /^[\w-]+/.exec(source.slice(i));
        if (!match) bad();
        out.push(match[0]);
        i += match[0].length;
      }
      space();
      if (source[i] !== ".") return out;
      i++;
    }
  }
  function child(parent, key) {
    if (!parent.has(key)) parent.set(key, new Map());
    let node = parent.get(key);
    if (Array.isArray(node)) node = node.at(-1);
    if (!(node instanceof Map) || sealed.has(node)) bad();
    return node;
  }
  function set(parent, inline = false) {
    const names = keys(), last = names.pop();
    for (const name of names) {
      parent = child(parent, name);
      if (declared.has(parent)) bad();
      dotted.add(parent);
    }
    if (parent.has(last) || source[i++] !== "=") bad();
    space();
    parent.set(last, value(inline));
  }
  function value(inline) {
    if (source[i] === '"' || source[i] === "'") { return quoted(false); }
    if (source[i] === "[" || source[i] === "{") {
      const object = source[i++] === "{", close = object ? "}" : "]";
      const map = new Map();
      const skip = object ? space : trivia;
      skip();
      while (source[i] !== close) {
        if (object) set(map, true);
        else value(inline);
        skip();
        if (source[i] === close) break;
        if (source[i++] !== ",") bad();
        skip();
        if (object && source[i] === close) bad();
      }
      i++;
      sealed.add(map);
      return object ? map : null;
    }
    const raw = /^[^#,\]}\r\n]+/.exec(source.slice(i))?.[0] ?? "";
    const atom = raw.trim();
    if (!/^(?:true|false|[+-]?(?:nan|inf|(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[Ee][+-]?\d(?:_?\d)*)?)|0x[\da-fA-F](?:_?[\da-fA-F])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*|\d{4}-\d\d-\d\d(?:[Tt ]\d\d:\d\d:\d\d(?:\.\d+)?(?:[Zz]|[+-]\d\d:\d\d)?)?|\d\d:\d\d:\d\d(?:\.\d+)?)$/.test(atom)) bad();
    i += raw.length;
    return atom === "false" ? false : true;
  }
  trivia();
  while (i < source.length) {
    if (source[i] === "[") {
      const array = source.startsWith("[[", i);
      i += array ? 2 : 1;
      const parts = keys(), last = parts.pop();
      if (source[i++] !== "]" || (array && source[i++] !== "]")) bad();
      let p = root;
      for (const part of parts) p = child(p, part);
      if (array) {
        if (!p.has(last)) p.set(last, []);
        if (!Array.isArray(p.get(last))) bad();
        table = new Map();
        p.get(last).push(table);
      } else {
        if (Array.isArray(p.get(last))) bad();
        table = child(p,last);
        if (declared.has(table) || dotted.has(table)) bad();
      }
      declared.add(table);
    } else set(table);
    space();
    comment();
    if (i < source.length && source[i] !== "\n" && !source.startsWith("\r\n", i)) bad();
    trivia();
  }
  const servers = root.get("mcp_servers");
  if (root.has("mcp_servers") && !(servers instanceof Map)) bad();
  const entry = servers?.get(target);
  const legacy = markers[0]?.line === "# BEGIN " + legacyMarker;
  if (markers.length && (markers.length !== 2 || markers[0].line !== (legacy ? "# BEGIN " + legacyMarker : begin) ||
      markers[1].line !== (legacy ? "# END " + legacyMarker : end))) bad();
  const registered = entry instanceof Map && ["command", "url"].some(k => typeof entry.get(k) === "string" && entry.get(k).length);
  return { source, markers, legacy, registered, collision: !!servers?.has(target), enabled: registered && entry.get("enabled") !== false };
}

function read() {
  let bytes;
  try {
    if (!fs.lstatSync(configFile).isFile()) throw new Error("Codex config must be a regular file.");
    bytes = fs.readFileSync(configFile);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    bytes = Buffer.alloc(0);
  }
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const source = text.slice(bom.length);
  return { bytes, bom, ...parse(source) };
}

function block(eol, separator) {
  return [begin, ...(separator ? [added] : []), "[mcp_servers.antigravity_bridge]",
    "command = " + JSON.stringify(process.execPath), "args = [" + JSON.stringify(server) + "]",
    'env_vars = ["CODEX_AGY_BRIDGE_ORIGIN", "CODEX_AGY_BRIDGE_CHAIN_ID"]',
    "tool_timeout_sec = 43260", end, ""].join(eol);
}
function managedBlock({ source, markers }) {
  const fragment = source.slice(markers[0].i, markers[1].after);
  const eol = fragment.includes("\r\n") ? "\r\n" : "\n";
  const separator = fragment.includes(added);
  return { eol, separator, edited: fragment !== block(eol, separator) };
}

function status(state) {
  if (state.legacy) return { registered: state.registered, enabled: state.enabled, managed: false, conflict: true, message: migration };
  const managed = !!state.markers.length;
  const conflict = managed ? managedBlock(state).edited : state.collision;
  return { registered: state.registered, enabled: state.enabled, managed, ...(conflict ? { conflict: true } : {}) };
}
export function registration() { return status(read()); }

export function changeRegistration(enable) {
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  const release = lease(configFile + ".bridge.lock");
  const tmp = configFile + ".tmp-" + crypto.randomUUID();
  try {
    const state = read();
    if (state.legacy) throw new Error(migration);
    const { markers, source, bom } = state;
    let next;
    if (markers.length) {
      const { eol, separator, edited } = managedBlock(state);
      if (edited) throw new Error("Managed reverse MCP block was edited. Refusing to replace it.");
      if (enable) return status(state);
      let start = markers[0].i;
      if (separator && markers[1].after === source.length && source.slice(0,start).endsWith(eol)) start -= eol.length;
      next = source.slice(0,start) + source.slice(markers[1].after);
    } else {
      if (state.collision) throw new Error("Existing unmanaged antigravity_bridge registration. Refusing to overwrite it.");
      if (!enable) return status(state);
      const eol = source.includes("\r\n") ? "\r\n" : "\n";
      const separator = !!source && !source.endsWith("\n");
      next = source + (separator ? eol : "") + block(eol, separator);
    }
    const checked = status(parse(next));
    if (checked.conflict || checked.registered !== enable || checked.managed !== enable) throw new Error("Reverse registration validation failed.");
    fs.writeFileSync(tmp, bom + next, { flag: "wx", mode: 0o600 });
    retryBusy(() => {
      if (!state.bytes.equals(read().bytes)) throw new Error("Codex config changed concurrently. Retry.");
      fs.renameSync(tmp, configFile);
    });
    return checked;
  } finally {
    try { removeFile(tmp); } finally { release(); }
  }
}

export async function reverseStatus() {
  let config;
  try { config = registration(); } catch (err) { return { conflict: true, message: err.message }; }
  if (config.conflict && config.message) return config;
  try { return { ...config, ...await daemonRequest("status", {}, 1500) }; }
  catch (err) { return { ...config, online: false, message: err.message }; }
}
