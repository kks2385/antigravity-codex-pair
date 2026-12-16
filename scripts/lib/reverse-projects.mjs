import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const nonempty = value => typeof value === "string" && Boolean(value.trim());

// path.isAbsolute on Windows also accepts a path rooted on the *current* drive.
export function absoluteDirectoryPath(value, platform = process.platform) {
  if (!nonempty(value) || /[\0\r\n]/.test(value)) return false;
  if (platform !== "win32") return path.posix.isAbsolute(value);
  const win = value.replaceAll("/", "\\");
  return /^[a-z]:\\/i.test(win) || /^\\\\(?![.?]\\)[^\\]+\\(?!\.{1,2}(?:\\|$))[^\\]+(?:\\|$)/.test(win);
}

function directory(value) {
  if (!absoluteDirectoryPath(value)) throw new Error("cwd must be an absolute directory with a drive or UNC share on Windows.");
  try {
    const real = fs.realpathSync(value);
    if (fs.statSync(real).isDirectory()) return real;
  } catch { /* Never turn a bad cwd into a standalone task. */ }
  throw new Error("cwd must be an existing, accessible directory.");
}

export function projectsReadable(dir) {
  try { fs.readdirSync(dir); return true; } catch { return false; }
}

function registry(dir) {
  const projects = new Map();
  const diagnostics = { skipped_files: 0, skipped_resources: 0, excluded_sidecars: 0 };
  let files;
  try { files = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (err) {
    if (err.code === "ENOENT") return { projects, diagnostics, projects_readable: false };
    throw new Error("Cannot read the Desktop project registry. Check directory permissions.");
  }
  for (const file of files) {
    if (!file.isFile() || !/\.json$/i.test(file.name)) continue;
    let p;
    try { p = JSON.parse(fs.readFileSync(path.join(dir, file.name), "utf8").replace(/^\uFEFF/, "")); }
    catch { diagnostics.skipped_files++; continue; }
    if (!nonempty(p?.id)) { diagnostics.skipped_files++; continue; }
    if (Object.hasOwn(p, "sidecar")) { diagnostics.excluded_sidecars++; continue; }
    const entry = projects.get(p.id) ?? {
      project_id: p.id, name: [p.name, p.title].find(nonempty) ?? p.id, roots: new Set(),
    };
    projects.set(p.id, entry);
    const resources = p.projectResources?.resources ?? [];
    if (!Array.isArray(resources)) { diagnostics.skipped_resources++; continue; }
    for (const resource of resources) {
      const uris = [resource?.folderUri, resource?.gitFolder?.folderUri].filter(nonempty);
      if (!uris.length) diagnostics.skipped_resources++;
      for (const uri of uris) {
        try {
          const url = new URL(uri);
          if (url.search || url.hash) throw new Error("Invalid folder URI.");
          entry.roots.add(directory(fileURLToPath(url)));
        } catch { diagnostics.skipped_resources++; }
      }
    }
  }
  return { projects, diagnostics, projects_readable: true };
}

function closestRoot(entry, target) {
  let best;
  for (const root of entry.roots) {
    const rel = path.relative(root, target);
    if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) continue;
    const distance = rel ? rel.split(path.sep).length : 0;
    if (!best || distance < best.distance) best = { distance, relative_dir: rel, project_id: entry.project_id };
  }
  return best;
}

export function listProjects(dir, cwd) {
  const target = cwd === undefined ? null : directory(cwd);
  const { projects, ...info } = registry(dir);
  return {
    ...info,
    projects: [...projects.values()]
      .filter(entry => !target || closestRoot(entry, target))
      .map(({ project_id, name, roots }) => ({ project_id, name, folder_count: roots.size })),
  };
}

export function resolveProject(dir, { cwd, project_id, require_project = false }) {
  if (typeof require_project !== "boolean") throw new Error("Invalid require_project.");
  if (project_id !== undefined && !nonempty(project_id)) throw new Error("Invalid project_id.");
  const notices = [];
  function standalone(reason) {
    if (require_project) throw new Error("A Desktop project is required. Specify project_id or a matching cwd.");
    if (reason !== "no_cwd") notices.push("No matching Desktop project. This standalone conversation has no project workspace.");
    return { conversation_scope: "standalone", project_id: null, project_matched: false, project_resolution: reason, notices };
  }
  if (cwd === undefined && project_id === undefined) return standalone("no_cwd");
  const target = cwd === undefined ? null : directory(cwd);
  const { projects, projects_readable, diagnostics } = registry(dir);
  if (diagnostics.skipped_files || diagnostics.skipped_resources) {
    notices.push("Some Desktop project files or resources were skipped. Inspect projects for diagnostics.");
  }
  let match;
  if (project_id !== undefined) {
    const project = projects.get(project_id);
    if (!project) throw new Error("Unknown Desktop project_id. Use antigravity_inspect with action projects.");
    match = target ? closestRoot(project, target) : { project_id };
    if (!match) throw new Error("The supplied cwd is outside the selected Desktop project.");
  } else {
    const matches = [...projects.values()].map(p => closestRoot(p, target)).filter(Boolean)
      .sort((a, b) => a.distance - b.distance);
    if (!matches.length) return standalone(projects_readable ? "unmatched_cwd" : "registry_missing");
    if (matches[1]?.distance === matches[0].distance) {
      throw new Error("Ambiguous Desktop project. Inspect projects for this cwd and specify project_id.");
    }
    match = matches[0];
  }
  return {
    conversation_scope: "project", project_id: match.project_id, project_matched: true,
    project_resolution: project_id === undefined ? "cwd_match" : "explicit_project",
    ...(match.relative_dir ? { relative_dir: match.relative_dir } : {}), notices,
  };
}
