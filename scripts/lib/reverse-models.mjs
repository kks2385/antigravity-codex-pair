import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { pluginData, readJson, updateJsonFile } from "./common.mjs";
import { desktopDataDir } from "./reverse-transcript.mjs";

const cacheFile = () => path.resolve(process.env.CODEX_BRIDGE_REVERSE_MODELS_FILE || path.join(pluginData, "reverse-models.json"));
const catalogFile = path.join(pluginData, "reverse-catalog.json");
const catalogURL = "https://raw.githubusercontent.com/kks2385/antigravity-codex-bridge/main/catalog/reverse-models.json";
const maxBytes = 1024 * 1024;
const maxRows = 512;
export const isReverseAlias = id => ["pro", "flash", "flash_lite"].includes(id);
export const efforts = ["low", "medium", "high", "xhigh", "max"];
const variant = /^(.+)-(low|medium|high|xhigh|max)$/i;
const validId = id => typeof id === "string" && /^[a-z0-9][a-z0-9._-]{0,119}$/i.test(id) &&
  !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id);
const validLabel = text => typeof text === "string" && text.trim() && text.length <= 160 && !/[\p{Cc}\p{Cf}<>]/u.test(text);
const timestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value))
  ? new Date(value).toISOString() : undefined;
const normalized = text => text.normalize("NFKC").toLowerCase().replace(/[\s()_‐‑–—-]/g, "");
const reserved = text => ["pro","flash","flashlite"].includes(normalized(text));
const internal = text => /(?:^|[-_])tiered(?:[-_]|$)/i.test(text);
const allIds = data => data.families.flatMap(f => f.variants.map(v => v.id));
const shape = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).every(k => keys.includes(k));

export function validateCatalog(data) {
  function check(ok) { if (!ok) throw new Error("Invalid reverse model catalog."); }
  check(shape(data, ["schema_version","revision","updated_at","families"]) && data.schema_version === 1 &&
    Number.isSafeInteger(data.revision) && data.revision > 0 && timestamp(data.updated_at) &&
    /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?Z)?$/.test(data.updated_at) &&
    timestamp(data.updated_at).slice(0, 10) === data.updated_at.slice(0, 10) &&
    Array.isArray(data.families) && data.families.length > 0 && data.families.length <= maxRows);
  const ids = new Map(), names = new Map(), families = new Set(), active = new Set(), links = [];
  const lifecycle = x => {
    check(x.deprecated === undefined || typeof x.deprecated === "boolean");
    if (x.replaced_by !== undefined) {
      check(x.deprecated && validId(x.replaced_by));
      links.push(x.replaced_by);
    }
  };
  for (const f of data.families) {
    check(shape(f, ["family","label","aliases","kind","visibility","plans","default_effort","variants","deprecated","replaced_by"]) &&
      validId(f.family) && !families.has(f.family) && Array.isArray(f.aliases) && f.aliases.length <= 32 &&
      ["model","orchestrator"].includes(f.kind) && ["primary","reference","hidden"].includes(f.visibility) &&
      Array.isArray(f.plans) && f.plans.length <= 24 && f.plans.every(validId) && new Set(f.plans).size === f.plans.length &&
      Array.isArray(f.variants) && f.variants.length && f.variants.length <= efforts.length);
    families.add(f.family);
    lifecycle(f);
    for (const text of [f.family, f.label, ...f.aliases]) {
      check(validLabel(text) && normalized(text) && !internal(text) && !reserved(text));
      const key = normalized(text);
      check(!names.has(key) || names.get(key) === f.family);
      names.set(key, f.family);
    }
    const levels = new Set();
    for (const v of f.variants) {
      check(shape(v, ["id","effort","deprecated","replaced_by"]) && validId(v.id) && !internal(v.id) && !reserved(v.id) &&
        !ids.has(normalized(v.id)) && ids.size < maxRows && !levels.has(v.effort) &&
        (v.effort === null ? f.variants.length === 1 : efforts.includes(v.effort) && f.kind === "model"));
      lifecycle(v);
      levels.add(v.effort);
      ids.set(normalized(v.id), f.family);
      if (!f.deprecated && !v.deprecated && f.visibility !== "hidden") active.add(v.id);
    }
    check(f.default_effort === null || f.variants.some(v => v.effort === f.default_effort && (!v.deprecated || f.deprecated)));
    if (!f.deprecated && f.visibility !== "hidden") {
      check(f.variants.some(v => !v.deprecated));
      active.add(f.family);
    }
  }
  for (const [id, family] of ids) check(!names.has(id) || names.get(id) === family);
  check(links.every(id => active.has(id)) && data.families.some(f => f.visibility === "primary" && !f.deprecated));
  return data;
}

const bundled = validateCatalog(readJson(new URL("../../catalog/reverse-models.json", import.meta.url)));
function blockedIds(data, prior) {
  const blocked = new Set([...prior, ...allIds(data)].map(id => id.toLowerCase()));
  for (const f of data.families) for (const v of f.variants) {
    if (!f.deprecated && !v.deprecated && f.visibility !== "hidden") blocked.delete(v.id.toLowerCase());
  }
  return blocked;
}

function definitions() {
  let remote, saved_at, retired_ids = [], invalid = false;
  try {
    const raw = readJson(catalogFile, null);
    if (raw) {
      const { saved_at: saved, retired_ids: old = [], ...data } = raw;
      remote = validateCatalog(data);
      saved_at = timestamp(saved);
      if (Array.isArray(old)) retired_ids = old.filter(validId);
    }
  } catch { invalid = true; }
  const useRemote = remote && (remote.revision > bundled.revision || isDeepStrictEqual(remote, bundled));
  const data = useRemote ? remote : bundled;
  // Remember IDs removed between two remote revisions, including ones never bundled.
  const blocked = blockedIds(data, [...retired_ids, ...allIds(bundled), ...(remote ? allIds(remote) : [])]);
  return { data, blocked, source: useRemote ? "remote_catalog" : "bundled", saved_at: useRemote ? saved_at : undefined, invalid };
}

async function refreshCatalog() {
  let reason = "network";
  try {
    const url = new URL(process.env.CODEX_BRIDGE_MODELS_CATALOG_URL || catalogURL);
    if (url.username || url.password || (url.protocol !== "https:" &&
        !(url.protocol === "http:" && ["127.0.0.1","[::1]","localhost"].includes(url.hostname)))) {
      throw new Error("Unsafe catalog URL.");
    }
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
    if (!res.ok || /text\/html/i.test(res.headers.get("content-type"))) {
      await res.body?.cancel();
      throw new Error("Unexpected catalog response.");
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      if ((size += chunk.length) > 256 * 1024) { reason = "too_large"; throw new Error("Oversized catalog."); }
      chunks.push(chunk);
    }
    reason = "invalid_catalog";
    const incoming = validateCatalog(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))));
    reason = "storage";
    updateJsonFile(catalogFile, () => {
      const { data, blocked } = definitions();
      if (incoming.revision < data.revision ||
          (incoming.revision === data.revision && !isDeepStrictEqual(incoming, data))) {
        reason = "revision_conflict";
        throw new Error("Outdated or inconsistent catalog.");
      }
      for (const id of allIds(data)) blocked.add(id.toLowerCase());
      for (const id of allIds(incoming)) blocked.delete(id.toLowerCase());
      return { ...incoming, saved_at: new Date().toISOString(), retired_ids: [...blocked] };
    });
    return { status: "ok" };
  } catch { return { status: "failed", reason }; }
}

const observed = ["bridge_confirmed", "desktop_observed"];
function readCache() {
  const cache = { schema_version: 2 };
  let data;
  try { data = readJson(cacheFile(), {}); }
  catch (err) { if (!(err instanceof SyntaxError)) throw err; }
  for (const key of [...observed, "agy_cli"]) {
    const source = data?.[key];
    if (!Array.isArray(source?.models)) continue;
    const models = [];
    for (const row of source.models.slice(0, maxRows)) {
      if (!validId(row?.id) || internal(row.id) || reserved(row.id)) continue;
      if (observed.includes(key)) {
        const last_seen_at = timestamp(row.last_seen_at);
        if (last_seen_at) models.push({ id: row.id, last_seen_at });
      } else if (validLabel(row.label)) models.push({ id: row.id, label: row.label });
    }
    // v1 treated every reported route as a confirmed selection.
    const dest = data.schema_version !== 2 && key === "bridge_confirmed" ? "desktop_observed" : key;
    const dates = [timestamp(source.updated_at), cache[dest]?.updated_at].filter(Boolean).sort();
    cache[dest] = { updated_at: dates.at(-1), models: observed.includes(key) ? addObservations(cache[dest], models) : models };
  }
  return cache;
}

function merge(cache, statuses = {}) {
  const { data, blocked, source, saved_at, invalid } = definitions();
  const byId = new Map();
  for (const f of data.families) {
    for (const { id, effort } of f.variants) {
      if (blocked.has(id.toLowerCase())) continue;
      byId.set(id, { id, label: f.label, family: f.family, default_effort: f.default_effort, effort,
        visibility: f.visibility, kind: f.kind, plans: f.plans, sources: [source] });
    }
  }
  const remote = source === "remote_catalog";
  const sources = {
    bundled: { status: remote ? "superseded" : "ok", count: remote ? 0 : byId.size, updated_at: bundled.updated_at },
    remote_catalog: { status: remote ? "cached" : invalid ? "failed" : "not_loaded", ...statuses.remote_catalog,
      count: remote ? byId.size : 0, updated_at: saved_at },
  };
  for (const key of [...observed,"agy_cli"]) {
    const part = cache[key];
    const status = statuses[key] ?? (part ? "cached" : "not_loaded");
    sources[key] = { status, count: part?.models.length ?? 0, updated_at: part?.updated_at };
    for (const { id, label, last_seen_at } of part?.models ?? []) {
      if (blocked.has(id.toLowerCase()) || internal(id) || reserved(id)) continue;
      const row = byId.get(id) ?? { id, label: label || id, family: null, effort: null, kind: "model",
        visibility: key === "bridge_confirmed" ? "primary" : "reference", sources: [] };
      if (last_seen_at && (!row.last_seen_at || row.last_seen_at < last_seen_at)) row.last_seen_at = last_seen_at;
      if (!row.sources.includes(key)) row.sources.push(key);
      byId.set(id, row);
    }
  }
  const notices = [];
  if (sources.remote_catalog.status === "failed") notices.push("Catalog refresh failed. Using " +
    (saved_at ? "the snapshot saved at " + saved_at : "the bundled catalog") + ".");
  return { revision: data.revision, updated_at: data.updated_at, models: [...byId.values()], sources, notices };
}

export function cachedReverseModels() {
  try { return merge(readCache()); }
  catch { return { ...merge({}), cache_error: true }; }
}

function addObservations(previous, rows) {
  const times = new Map();
  for (const { id, last_seen_at } of [...(previous?.models ?? []), ...rows]) {
    if ((times.get(id) ?? "") < last_seen_at) times.set(id, last_seen_at);
  }
  return [...times].sort((a, b) => b[1].localeCompare(a[1])).slice(0, maxRows)
    .map(([id, last_seen_at]) => ({ id, last_seen_at }));
}

const levelNames = new Map([
  ["低","low"], ["低档","low"], ["中","medium"], ["中档","medium"], ["med","medium"],
  ["高","high"], ["高档","high"], ["超高","xhigh"], ["extra","xhigh"], ["extrahigh","xhigh"],
  ["最大","max"], ["最大档","max"], ...efforts.map(e => [e,e]),
]);
const levelSuffix = /^(.*?)(?:[\s(_-]+(extra[\s_-]*high|extra|xhigh|medium|med|low|high|max)|[\s(_-]*(最大档?|超高|[低中高]档?))\s*\)?$/i;

function fail(error_code, message, details = {}) {
  throw Object.assign(new Error(message), { details: { error_code, ...details } });
}
function level(text) {
  const value = typeof text === "string" && text.length <= 32 && levelNames.get(normalized(text));
  if (!value) fail("unsupported_effort", "Invalid effort. Choose low, medium, high, xhigh or max.", { supported_efforts: efforts });
  return value;
}

// Resolve only the model field, never words from the task prompt. Wire IDs come
// directly from a variant, including families whose IDs use different separators.
export function resolveModelSelection({ model, effort, defaultModel, catalog }) {
  const model_source = model !== undefined ? "explicit" : defaultModel != null ? "console_default" : "server_auto";
  const input = model ?? defaultModel ?? "pro";
  if (!validLabel(input)) fail("invalid_model", "Invalid model.");
  const text = input.trim();
  const explicit = effort === undefined ? null : level(effort);
  const notices = [];
  const result = (model_requested, effort_source = null) => ({ model_requested, model_source, effort_source, notices });
  if (isReverseAlias(text.toLowerCase())) {
    if (explicit) fail("unsupported_effort", "An alias has no fixed effort. Specify model and effort together.");
    if (model_source === "server_auto") notices.push("No specific model selected. Desktop routes the request using pro.");
    return result(text.toLowerCase());
  }
  const { data, blocked } = catalog ? { data: catalog, blocked: blockedIds(catalog, []) } : definitions();
  if (internal(text) || blocked.has(text.toLowerCase())) {
    fail("model_unavailable", "This model is retired or internal. Select a current public model ID.");
  }
  const families = data.families.filter(f => !f.deprecated && f.visibility !== "hidden");
  const exact = families.find(f => f.variants.some(v => !v.deprecated && v.id.toLowerCase() === text.toLowerCase()));
  const pinned = exact?.variants.find(v => v.id.toLowerCase() === text.toLowerCase());
  const suffix = !exact && text.normalize("NFKC").match(levelSuffix);
  const embedded = pinned?.effort ?? (suffix ? level(suffix[2] || suffix[3]) : null);
  const base = suffix ? suffix[1].trim() : text;
  const key = normalized(base);
  function ambiguous(matches) {
    const candidates = matches.map(f => f.label);
    fail("ambiguous_model", "Ambiguous model. Specify one of " + candidates.join(", ") + ".", { candidates });
  }
  const names = f => [f.family, f.label, ...f.aliases].map(normalized);
  const matches = exact ? [exact] : families.filter(f => names(f).includes(key));
  if (matches.length > 1) ambiguous(matches);
  const family = matches[0];
  // A complete unlisted wire ID can predate a catalog update. Never construct
  // such an ID from a display name or an independent effort argument.
  if (!exact && !explicit && validId(text) && family && variant.exec(text)?.[1] === family.family) {
    return result(text, model_source);
  }
  if (!family) {
    const prefixes = key && families.filter(f => names(f).some(name => name.startsWith(key)));
    if (prefixes.length > 1) ambiguous(prefixes);
    if (explicit) fail("unknown_model", "Specify model and effort using a known family, or pass the complete model ID alone.");
    if (validId(text) && /[-_.]/.test(text) && !reserved(text)) return result(text, variant.test(text) ? model_source : null);
    fail("unknown_model", "Unknown model. Supply a complete model ID or refresh the catalog with antigravity_inspect.");
  }
  if (embedded && explicit && embedded !== explicit && model !== undefined) {
    fail("effort_conflict", "The model ID conflicts with the requested effort.");
  }
  const variants = family.variants.filter(v => !v.deprecated);
  const supported_efforts = variants.map(v => v.effort).filter(Boolean);
  let selected = explicit || embedded;
  let effort_source = explicit ? "explicit" : embedded ? model_source : null;
  if (!selected && !pinned) {
    selected = family.default_effort ?? (variants.length === 1 ? variants[0].effort : null);
    if (!selected && variants.length > 1) {
      fail("effort_required", "Specify effort for " + family.label + ".", { supported_efforts });
    }
    if (selected) {
      effort_source = "catalog_default";
      notices.push("Using " + family.label + " with catalog default effort " + selected + ".");
    }
  }
  const match = variants.find(v => v.effort === selected);
  if (!match) {
    fail("unsupported_effort", family.label + (supported_efforts.length
      ? " supports these effort levels: " + supported_efforts.join(", ") + "." : " has no adjustable effort."), { supported_efforts });
  }
  return result(match.id, effort_source);
}

export function resolveReverseModel(args) {
  return resolveModelSelection(args).model_requested;
}

export function recordReportedModel(id, confirmed) {
  if (!validId(id) || internal(id) || reserved(id)) return;
  const now = new Date().toISOString();
  const key = confirmed ? "bridge_confirmed" : "desktop_observed";
  updateJsonFile(cacheFile(), () => {
    const cache = readCache();
    const models = addObservations(cache[key], [{ id, last_seen_at: now }]);
    cache[key] = { updated_at: now, models };
    return cache;
  });
}

async function cli() {
  const mock = process.env.CODEX_BRIDGE_AGY_JS;
  const win = process.platform === "win32";
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(dir => path.isAbsolute(dir));
  if (win && process.env.LOCALAPPDATA) dirs.push(path.join(process.env.LOCALAPPDATA, "agy", "bin"));
  const exists = exe => {
    try { return fs.statSync(exe).isFile(); } catch { return false; }
  };
  const file = mock ? exists(mock) && process.execPath : dirs.map(dir => path.join(dir, win ? "agy.exe" : "agy")).find(exists);
  if (!file) return { status: "not_installed" };
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ANTIGRAVITY_(LS_ADDRESS|CSRF_TOKEN|PROJECT_ID)$/i.test(k)));
  const stdout = await new Promise((resolve, reject) => {
    const args = [...(mock ? [mock] : []), "--output-format", "json", "models"];
    const child = execFile(file, args, { env, windowsHide: true, timeout: 5000, killSignal: "SIGKILL", maxBuffer: maxBytes },
      (err, output) => err ? reject(err) : resolve(output));
    child.stdin?.end();
  });
  const { status, command } = JSON.parse(stdout);
  const rows = command?.data?.models;
  if ((status !== undefined && status !== "SUCCESS") || (command?.name !== undefined && command.name !== "models") ||
      !Array.isArray(rows) || rows.length > maxRows || rows.some(row => !validId(row?.id))) return { status: "failed" };
  return { status: "ok", models: rows.filter(r => !internal(r.id) && !reserved(r.id)).map(({ id, label }) => ({ id, label: validLabel(label) ? label : id })) };
}

async function history() {
  const brain = path.join(desktopDataDir(process.env), "brain");
  let entries;
  try { entries = await fs.promises.readdir(brain, { withFileTypes: true }); }
  catch (err) {
    if (err.code === "ENOENT") return { status: "unavailable" };
    throw err;
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(brain, entry.name);
    for (const file of [path.join(dir, ".system_generated", "logs", "transcript.jsonl"), path.join(dir, "transcript.jsonl")]) {
      try {
        const stat = await fs.promises.lstat(file);
        if (stat.isFile()) files.push({ file, mtime: stat.mtimeMs });
        break;
      } catch (err) { if (err.code !== "ENOENT") break; }
    }
  }
  const root = await fs.promises.realpath(brain);
  const rows = [];
  for (const { file, mtime } of files.sort((a, b) => b.mtime - a.mtime).slice(0, 30)) {
    let handle;
    try {
      if (path.relative(root, await fs.promises.realpath(file)) !== path.relative(brain, file)) continue;
      handle = await fs.promises.open(file, "r");
      const { size } = await handle.stat();
      const buf = Buffer.allocUnsafe(Math.min(size, 128 * 1024));
      const start = size - buf.length;
      const { bytesRead } = await handle.read(buf, 0, buf.length, start);
      const lines = buf.toString("utf8", 0, bytesRead).split("\n");
      if (start) lines.shift();
      for (const line of lines) {
        if (!line.includes("PLANNER_RESPONSE")) continue;
        let step;
        try { step = JSON.parse(line); } catch { continue; }
        if (step?.type !== "PLANNER_RESPONSE" || step.status !== "DONE" || !validId(step.model) || internal(step.model) || reserved(step.model)) continue;
        rows.push({ id: step.model, last_seen_at: timestamp(step.created_at) ?? new Date(mtime).toISOString() });
      }
    } catch { /* Skip inaccessible, damaged or concurrently removed transcripts. */ }
    finally { await handle?.close(); }
  }
  return { status: "ok", models: addObservations(null, rows) };
}

// Perform slow reads before taking the shared file lock. Merge into the newest
// state under the lock so a simultaneous successful Desktop turn is retained.
export async function reverseModels({ refresh = false, scan_history = false } = {}) {
  if (typeof refresh !== "boolean" || typeof scan_history !== "boolean") throw new Error("Invalid model refresh flags.");
  if (!refresh && !scan_history) return cachedReverseModels();
  const results = {}, statuses = {};
  async function load(key, run) {
    try {
      const { status, models } = await run();
      statuses[key] = status;
      if (models) results[key] = { updated_at: new Date().toISOString(), models };
    } catch { statuses[key] = "failed"; }
  }
  await Promise.all([refresh && refreshCatalog().then(info => { statuses.remote_catalog = info; }), refresh && load("agy_cli", cli),
    scan_history && load("desktop_observed", history)]);
  try {
    if (!Object.keys(results).length) return merge(readCache(), statuses);
    const saved = updateJsonFile(cacheFile(), () => {
      const cache = readCache();
      const scan = results.desktop_observed;
      if (scan) scan.models = addObservations(cache.desktop_observed, scan.models);
      return { ...cache, ...results };
    });
    return merge(saved, statuses);
  } catch {
    let prior;
    try { prior = readCache(); } catch { /* Still return this refresh and the built-in choices. */ }
    return { ...merge({ ...prior, ...results }, statuses), cache_error: true };
  }
}
