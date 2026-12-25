import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { launchCodexUrl, pluginData } from "./common.mjs";

const home = path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"));
const sqliteHome = path.resolve(process.env.CODEX_SQLITE_HOME || home);
const [major, minor] = process.versions.node.split(".").map(Number);
const supportsSQLite = major >= 24 || major === 23 && minor >= 4 || major === 22 && minor >= 13;
const require = createRequire(import.meta.url);

export const projectProperties = {
  project_policy: { type: "string", enum: ["auto", "create_project", "use_cwd", "none"], default: "auto",
    description: "auto aligns to a registered root. After user confirmation, create_project opens Codex Desktop to register cwd and may create the last folder only. Omit project_id and ephemeral. use_cwd keeps the confirmed directory. none uses an empty read-only workspace." },
  project_id: { type: "string", minLength: 1, description: "Project ID from codex_app_inspect(action=projects). Supply cwd as well." },
};

function exists(file) {
  try { fs.lstatSync(file); return true; }
  catch (err) { if (err.code === "ENOENT") return false; throw err; }
}

function canonical(dir) {
  const value = process.platform === "win32"
    ? dir.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "") : dir;
  return path.resolve(value);
}

const same = (a, b) => path.relative(a, b) === "";
function inside(root, dir) {
  const rel = path.relative(root, dir);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

function real(dir) {
  return canonical(fs.realpathSync.native(dir));
}

function aliases(dir) {
  try { return [canonical(dir), real(dir)]; }
  catch { return [canonical(dir)]; }
}
const internalRoots = [...new Set([os.tmpdir(), home, sqliteHome, pluginData].flatMap(aliases))];

function internal(dir) {
  return dir.split(path.sep).some(p => /^(\.gemini|plugin_data|\.codex)$/i.test(p)) ||
    internalRoots.some(base => inside(base, dir));
}

export function checkedDirectory(dir) {
  const target = real(dir);
  if (internal(canonical(dir)) || internal(target)) {
    throw new Error("Internal or temporary cwd is not allowed. Choose a real workspace or project_policy=none for a read-only task.");
  }
  return target;
}

// Do not open an unknown DB in create mode, checkpoint a live WAL or retry a busy writer.
function query(file, sql) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=100;");
    return db.prepare(sql).all();
  } finally { db.close(); }
}

function stateProjects(file) {
  const rows = query(file, "SELECT p.id, p.name, r.path FROM projects p LEFT JOIN project_roots r ON r.project_id=p.id ORDER BY p.position, r.position");
  const map = new Map();
  for (const { id, name, path } of rows) {
    if (!map.has(id)) map.set(id, { id, name, roots: [], server: true });
    if (path != null) map.get(id).roots.push(path);
  }
  return [...map.values()];
}

function desktopProjects(settings) {
  const local = settings["local-projects"];
  if (!settings || typeof settings !== "object" || Array.isArray(settings) || local != null && typeof local !== "object") throw new Error("Invalid project registry.");
  const list = Object.entries(local ?? {}).map(([key, p]) => ({
    id: p.id || key, name: p.name, roots: p.rootPaths,
  }));
  if (local != null) return list;
  const roots = settings["electron-saved-workspace-roots"] ?? [];
  if (!Array.isArray(roots)) throw new Error("Invalid workspace roots.");
  return roots.map(root => ({ name: path.basename(root), roots: [root] }));
}

// Read synchronously before reserving a job so an async gap cannot race idempotency or concurrency checks.
function readRegistry() {
  const state = path.join(sqliteHome, "state_5.sqlite");
  const desktop = path.join(home, ".codex-global-state.sqlite");
  const json = path.join(home, ".codex-global-state.json");
  const projects = [];
  let unavailable = false;
  function add(entries, fallback) {
    for (const p of entries) {
      if (!Array.isArray(p.roots) || p.roots.some(r => typeof r !== "string" || !path.isAbsolute(r))) throw new Error("Invalid project roots.");
      p.roots = p.roots.map(canonical);
      if (fallback && p.roots.length && p.roots.every(r => projects.some(x => x.server && x.roots.some(s => same(r, s))))) continue;
      projects.push(p);
    }
  }
  try {
    const hasState = exists(state), hasDesktop = exists(desktop);
    if (hasState && supportsSQLite) {
      try { add(stateProjects(state), false); }
      catch { unavailable = true; }
    }
    let readDesktop = false;
    if (hasDesktop && supportsSQLite) {
      try {
        const settings = query(desktop, "SELECT key, value FROM settings WHERE scope='global' AND key IN ('local-projects','electron-saved-workspace-roots')");
        add(desktopProjects(Object.fromEntries(settings.map(r => [r.key, JSON.parse(r.value)]))), true);
        readDesktop = true;
      } catch { unavailable = true; }
    }
    if (!readDesktop && exists(json)) {
      add(desktopProjects(JSON.parse(fs.readFileSync(json, "utf8"))), true);
    }
    if (!supportsSQLite && (hasState || hasDesktop) && !projects.length) unavailable = true;
  } catch { unavailable = true; }
  return { projects, unavailable };
}

function matching(projects, cwd) {
  const hits = [];
  for (const project of projects) {
    for (const registered of project.roots) {
      if (internal(registered)) continue;
      let root = registered;
      if (!inside(root, cwd)) {
        // Do not probe disconnected network shares while matching an unrelated local task.
        if (registered.startsWith("\\\\")) continue;
        try { root = real(registered); } catch { continue; }
      }
      if (!inside(root, cwd) || internal(root)) continue;
      hits.push({ project, root, relative: pathRelative(root, cwd) });
    }
  }
  return hits.sort((a, b) => a.relative.length - b.relative.length);
}

function pathRelative(root, dir) {
  return path.relative(root, dir).split(path.sep).join("/");
}

function candidates({ projects, unavailable }, hits, limit, search) {
  const ordered = [...new Set([...hits.map(h => h.project), ...projects])];
  const term = search?.trim().toLowerCase();
  const matches = ordered.filter(p => !term || String(p.name ?? "").toLowerCase().includes(term) ||
    p.roots.some(r => !internal(r) && r.toLowerCase().includes(term)));
  return { registry_status: unavailable ? "registry_unavailable" : "available",
    project_count: unavailable ? null : projects.length,
    ...(term && { match_count: matches.length }),
    projects: matches.slice(0, limit).map(p => ({
      project_id: p.id, name: p.name, roots: p.roots.filter(r => !internal(r)),
      ...(hits.some(h => h.project === p) && { matches_cwd: true }),
    })) };
}

export function inspectProjects({ cwd, limit = 20, search }) {
  const registry = readRegistry();
  return candidates(registry, cwd ? matching(registry.projects, real(cwd)) : [], limit, search);
}

function checkStandalone(dir) {
  if (!fs.lstatSync(dir).isDirectory() || !same(real(dir), dir) || fs.readdirSync(dir).length) {
    throw new Error("The managed standalone directory must be empty and cannot be a symlink.");
  }
}

export function verifyProjectDirectory(args, result) {
  const actual = [result.cwd, result.thread?.cwd].filter(Boolean);
  if (!actual.length || actual.some(dir => !same(real(dir), real(args.cwd)))) {
    throw new Error("Server did not confirm the requested working directory.");
  }
  if (args.project_resolution === "none") {
    checkStandalone(args.cwd);
    if (result.thread?.projectId) throw new Error("Server assigned a project to a standalone task.");
  }
}

function standalone() {
  const dir = path.join(pluginData, "standalone");
  fs.mkdirSync(pluginData, { recursive: true });
  if (fs.lstatSync(pluginData).isSymbolicLink() || !same(real(pluginData), pluginData)) throw new Error("Unsafe plugin data directory.");
  fs.mkdirSync(dir, { recursive: true });
  checkStandalone(dir);
  return dir;
}

function nestedGit(root, cwd) {
  for (let dir = cwd; !same(dir, root); dir = path.dirname(dir)) {
    if (exists(path.join(dir, ".git"))) return true; // includes worktree/submodule .git files
  }
  return false;
}

const pendingCreations = new Map();
const broadDirectories = ["", "Desktop", "Downloads", "Documents"].map(name => path.join(os.homedir(), name));

function validFolderName(name) {
  if (!name.trim() || name === "." || name === ".." || name.includes("\0")) return false;
  if (process.platform !== "win32") return true;
  return !/[<>:"|?*\\/\x00-\x1f]|[. ]$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name);
}

function pathBlock(dir) {
  const target = canonical(dir);
  if (same(target, path.parse(target).root)) return "Cannot create a project at a filesystem root. Choose a specific subfolder.";
  if (!validFolderName(path.basename(dir))) return "Invalid project folder name. Supply a full path ending in a valid folder name.";
  if (broadDirectories.some(base => aliases(base).some(p => same(p, target)))) {
    return "Cannot create a project at home, Desktop, Downloads or Documents. Choose a specific subfolder.";
  }
}

function creationBlock(cwd, requested, projects) {
  const targets = [...new Set([canonical(requested), cwd])];
  const block = pathBlock(requested) || pathBlock(cwd);
  if (block) return block;
  const below = root => targets.some(target => !same(target, root) && inside(target, root));
  for (const { roots } of projects) {
    // Compare both spellings for junctions. Do not contact unrelated UNC shares.
    if (roots.some(root => below(root) || (!root.startsWith("\\\\") && aliases(root).some(below)))) {
      return "This folder contains registered subprojects. Choose a specific project subfolder.";
    }
  }
  for (const pending of pendingCreations.keys()) {
    if (below(pending) || (!same(pending, cwd) && inside(pending, cwd) && !nestedGit(pending, cwd))) {
      return "Codex Desktop is registering an overlapping folder. Wait for that request and select a specific project.";
    }
  }
}

function creationPath({ cwd, project_id, ephemeral, thread_id }) {
  if (!cwd || !path.isAbsolute(cwd)) throw new Error("create_project requires an absolute cwd.");
  if (project_id !== undefined) throw new Error("create_project does not accept project_id.");
  if (ephemeral || thread_id) throw new Error("create_project requires a new persistent thread.");
  const block = pathBlock(cwd);
  if (block) throw new Error(block);
  const target = canonical(cwd);
  if (internal(target)) throw new Error("Internal or temporary cwd is not allowed for project creation.");
  const missing = !exists(target);
  const dir = missing ? path.dirname(target) : target;
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("The project folder or its immediate parent must be an existing directory.");
  }
  const resolved = checkedDirectory(dir);
  fs.accessSync(resolved, fs.constants.R_OK | fs.constants.X_OK);
  const result = missing ? path.join(resolved, path.basename(target)) : resolved;
  if (internal(result)) throw new Error("Internal or temporary cwd is not allowed for project creation.");
  return { cwd: result, missing };
}

export function resolveProject(args) {
  const { project_policy: policy, project_id: id } = args;
  const creating = policy === "create_project";
  const { cwd, missing } = creating ? creationPath(args) : { cwd: args.cwd && checkedDirectory(args.cwd) };
  if (policy === "none") {
    if (args.sandbox !== "read-only" || args.isolate || args.draft_id || args.reviewTarget) {
      throw new Error("Writes, drafts and Git reviews require a real working directory. Choose a project or use project_policy=use_cwd.");
    }
    if (id) throw new Error("project_policy=none does not accept project_id.");
    const dir = standalone();
    if (readRegistry().projects.some(p => p.roots.some(r => same(r, dir)))) throw new Error("The standalone directory is registered as a project.");
    return { cwd: dir, project_resolution: "none" };
  }
  if (cwd && policy === "use_cwd" && !id) return { cwd: args.cwd, project_resolution: "use_cwd" };
  const registry = readRegistry();
  if (creating) {
    const block = creationBlock(cwd, args.cwd, registry.projects);
    if (block) throw new Error(block);
  }
  const hits = cwd ? matching(registry.projects, cwd) : [];
  const confirm = reason => {
    const canCreate = Boolean(cwd) && !registry.unavailable && reason !== "ambiguous" && reason !== "root_changed" &&
      !creationBlock(cwd, args.cwd, registry.projects);
    const standalone = args.sandbox === "read-only" && !args.isolate && !args.draft_id && !args.reviewTarget;
    const options = cwd ? (canCreate ? "create_project, an existing project, or use_cwd" : "an existing project or use_cwd")
      : (standalone ? "an existing project or none (standalone read-only)" : "a working directory or existing project");
    return { status: "project_confirmation_needed", reason, can_create_project: canCreate,
      ...candidates(registry, hits, 5),
      message: "Ask the user to choose " + options + ". Accept a project name or absolute path under Other. See codex_app_inspect(action=\"projects\", search=...)."
    };
  };
  if (!cwd) return confirm("missing_cwd");
  if (registry.unavailable) return confirm("registry_unavailable");
  if (policy === "use_cwd") {
    const project = registry.projects.find(p => p.id === id);
    return project ? { cwd: args.cwd, project, project_resolution: "use_cwd" } : confirm("unknown_project");
  }
  if (!creating && !id && !registry.projects.length) return { cwd: args.cwd, project_resolution: "no_registered_projects" };
  const selected = hits.filter(h => !id || h.project.id === id);
  const best = selected[0];
  // Do not pick between projects sharing the closest root. Auto also asks on competing ancestor matches.
  const ambiguous = selected.some(h => h.project !== best.project &&
    (creating ? same(h.root, best.root) : best.relative || !h.relative));
  if (ambiguous) return confirm("ambiguous");
  const nested = best && nestedGit(best.root, cwd);
  if (creating) {
    if (missing) fs.mkdirSync(cwd);
    if (!same(checkedDirectory(cwd), cwd)) throw new Error("Project directory changed before registration.");
    if (!best || nested) return { cwd, project_resolution: "creating_project" };
  }
  if (!best) return confirm("unmatched");
  if (nested) return confirm("nested_git");
  const root = checkedDirectory(best.root);
  if (!inside(root, cwd)) return confirm("root_changed");
  return { project: best.project, cwd: root,
    project_resolution: best.relative ? "snapped_to_project_root" : "matched_project_root",
    ...(creating && best.relative && { projectNotice: "This directory already belongs to the parent project. Using its registered root." }),
    requested_relative_dir: best.relative || undefined };
}

async function registerProject(target) {
  const override = Number(process.env.CODEX_BRIDGE_PROJECT_CREATE_WAIT_MS);
  const waitMs = Number.isSafeInteger(override) && override > 0 && override <= 2147483647 ? override : 10000;
  const deadline = performance.now() + waitMs;
  const url = "codex://threads/new?" + new URLSearchParams({ path: target }).toString();
  // A successful launch is not proof of registration. Bound both operations by the same deadline.
  let failed = false;
  launchCodexUrl(url, waitMs).catch(() => { failed = true; });
  do {
    await delay(Math.min(200, deadline - performance.now()));
    const { projects } = readRegistry();
    const matches = projects.filter(p => p.roots.some(root => same(root, target)));
    if (matches.length === 1) return { project: matches[0], project_resolution: "created_project" };
  } while (!failed && performance.now() < deadline);
  return { project_resolution: "create_project_pending",
    projectNotice: "Requested Codex Desktop project creation, but registration is unconfirmed. If Desktop asks you to trust this folder, confirm it there. This task will run in the requested directory." };
}

// Reserve the job and its request key first. Concurrent jobs for one root share a single Desktop activation.
export async function createProject(target) {
  let registration = pendingCreations.get(target);
  if (!registration) {
    registration = registerProject(target).finally(() => pendingCreations.delete(target));
    pendingCreations.set(target, registration);
  }
  const resolution = await registration;
  if (!same(checkedDirectory(target), target) || !fs.statSync(target).isDirectory()) {
    throw new Error("Project directory changed during registration.");
  }
  return resolution;
}

// Legacy Desktop IDs must not be sent as app-server IDs. Confirm against the actual child.
export async function serverProjectId(project, request) {
  const matches = new Set();
  let cursor;
  for (let page = 0; page < 20; page++) {
    const result = await request("project/list", { limit: 100, ...(cursor && { cursor }) }, 3000);
    for (const candidate of result.data) {
      if (!candidate.id || !candidate.roots?.some(r => project.roots.some(root => same(root, canonical(r.path))))) continue;
      if (project.server && project.id === candidate.id) return candidate.id;
      if (!project.server) matches.add(candidate.id);
    }
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  if (!cursor && matches.size === 1) return [...matches][0];
}
