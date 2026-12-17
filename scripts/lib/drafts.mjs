import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { pluginData, lease, readJson, updateJsonFile, removeFile } from "./common.mjs";

const root = path.join(pluginData, "drafts");
const draftOwner = "antigravity-codex-pair";
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const cap = 50 * 1024 * 1024;
const hash = data => crypto.createHash("sha256").update(data).digest("hex");
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const same = (a, b) => path.relative(a, b) === "";
function inside(parent, file) {
  const rel = path.relative(parent, file);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
}

function canonical(dir) {
  if (!fs.lstatSync(dir).isDirectory() || !same(fs.realpathSync(dir), dir)) throw new Error("Unsafe directory or junction: " + dir);
  return dir;
}

function fileAt(dir, name) {
  // Git emits slash-separated paths even on Windows. Validate every existing ancestor.
  let file = dir;
  for (const part of name.split("/")) {
    if (!part || /^\.{1,2}$|^\.git$|[\\:\0]/i.test(part)) throw new Error("Unsafe draft path: " + name);
    file = path.join(file, part);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && (stat.isSymbolicLink() || !(stat.isDirectory() || stat.isFile()) ||
        (stat.isFile() && stat.nlink !== 1))) throw new Error("Linked or special file unsupported: " + name);
  }
  return file;
}

function git(cwd, args, { input, index, raw = false } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_ATTR_NOSYSTEM: "1", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0",
    GIT_LITERAL_PATHSPECS: "1", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "file",
    GIT_AUTHOR_NAME: "Codex Draft", GIT_COMMITTER_NAME: "Codex Draft",
    GIT_AUTHOR_EMAIL: "draft@localhost", GIT_COMMITTER_EMAIL: "draft@localhost",
  });
  if (index) env.GIT_INDEX_FILE = index;
  const res = spawnSync("git", ["-c", "core.hooksPath=" + (process.platform === "win32" ? "NUL" : "/dev/null"),
    "-c", "core.fsmonitor=false", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false",
    "-c", "apply.whitespace=nowarn", "-c", "apply.ignoreWhitespace=no", ...args],
    { cwd, env, input, windowsHide: true, timeout: 120000, maxBuffer: 128 * 1024 * 1024 });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error("Git " + args[0] + " failed: " + res.stderr.toString().slice(0, 1500));
  return raw ? res.stdout : new TextDecoder("utf-8", { fatal: true }).decode(res.stdout).replace(/\r?\n$/, "");
}

const splitZ = s => s.split("\0").filter(Boolean);
function preflight(cwd) {
  let source;
  try { source = fs.realpathSync(git(cwd, ["rev-parse", "--show-toplevel"])); }
  catch { throw new Error("Draft isolation requires an existing Git worktree."); }
  if (inside(source, root) || inside(root, source)) throw new Error("Draft and source storage must be separate.");
  const admin = git(source, ["rev-parse", "--absolute-git-dir"]);
  for (const marker of ["MERGE_HEAD", "REBASE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge",
    "rebase-apply", "sequencer", "index.lock", "info/sparse-checkout"]) {
    if (fs.existsSync(path.join(admin, marker))) throw new Error("Unsupported Git operation or sparse checkout: " + marker);
  }
  if (git(source, ["ls-files", "-u"])) throw new Error("Unmerged index entries. Finish resolving conflicts first.");
  if (git(source, ["ls-files", "-t", "-z"]).split("\0").some(s => s.startsWith("S "))) throw new Error("Sparse checkout unsupported.");
  let head;
  try { head = git(source, ["rev-parse", "--verify", "HEAD^{commit}"]); }
  catch { throw new Error("Drafts require an existing HEAD commit."); }
  return { source, head };
}

function indexEntries(dir) {
  return Object.fromEntries(splitZ(git(dir, ["ls-files", "--stage", "-z"])).map(row => {
    const tab = row.indexOf("\t");
    if (!/^100(644|755) /.test(row)) throw new Error("Submodules and symlinks are unsupported.");
    return [row.slice(tab + 1), row.slice(0, tab)];
  }));
}

function describe(dir, name) {
  const file = fileAt(dir, name);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { path: name, exists: false, mode: null, sha256: null };
  if (!stat.isFile()) throw new Error("Unsupported nested repository or directory transition: " + name);
  if (stat.size > cap) throw new Error("Draft file exceeds 50 MiB: " + name);
  return { path: name, exists: true, mode: stat.mode & 0o777, sha256: hash(fs.readFileSync(file)) };
}

function capture(source, repo) {
  const index = indexEntries(source);
  const tracked = splitZ(git(source, ["ls-tree", "-r", "--name-only", "-z", "HEAD"]));
  const added = splitZ(git(source, ["ls-files", "--others", "--exclude-standard", "-z"]));
  const names = [...new Set([...tracked, ...Object.keys(index), ...added])].sort();
  let size = 0;
  const manifest = names.map(name => {
    const item = describe(source, name);
    if (item.exists) {
      const src = fileAt(source, name);
      size += fs.statSync(src).size;
      if (size > cap) throw new Error("Visible workspace exceeds the 50 MiB draft limit.");
      if (repo) {
        const dest = fileAt(repo, name);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
        fs.chmodSync(dest, item.mode);
        if (!equal(describe(repo, name), item)) throw new Error("File changed during draft creation: " + name);
      }
    }
    return item;
  });
  return { manifest, index };
}

function location(id) {
  if (!idPattern.test(id)) throw new Error("Invalid draft ID.");
  if (!fs.existsSync(path.join(root, id))) throw new Error("Draft is missing or discarded. Explicitly select a workspace before continuing.");
  canonical(root);
  const dir = canonical(path.join(root, id));
  return { id, dir, repo: path.join(dir, "repo"), meta: path.join(dir, "metadata.json"), lock: path.join(root, id + ".lease") };
}

function owned(loc) {
  const m = readJson(loc.meta);
  if (m.owner !== draftOwner || m.id !== loc.id || !path.isAbsolute(m.source) ||
      inside(root, m.source) || inside(m.source, root)) throw new Error("Draft ownership check failed.");
  return m;
}

function verifyRepo(loc) {
  canonical(loc.repo);
  canonical(path.join(loc.repo, ".git"));
  if (!same(git(loc.repo, ["rev-parse", "--show-toplevel"]), loc.repo)) throw new Error("Unexpected draft root.");
}

function create(sourceCwd) {
  const { source, head } = preflight(sourceCwd);
  const relative = path.relative(source, sourceCwd);
  if (!inside(source, sourceCwd)) throw new Error("Invalid working directory.");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  canonical(root);
  const id = crypto.randomUUID();
  fs.mkdirSync(path.join(root,id), { mode: 0o700 });
  const loc = location(id);
  const { dir, repo } = loc;
  try {
    // Nested Windows drafts can put pack files beyond MAX_PATH, including for Git run inside the draft.
    const longPaths = process.platform === "win32" ? ["--config=core.longpaths=true"] : [];
    git(dir, ["clone", ...longPaths, "--no-local", "--no-checkout", "--no-tags", "--single-branch", "--template=", "--", source, repo]);
    git(repo, ["remote", "remove", "origin"]);
    if (git(repo, ["remote"]) || git(repo, ["rev-parse", "HEAD"]) !== head) throw new Error("Unexpected clone state.");
    git(repo, ["config", "core.autocrlf", "false"]);
    const info = path.join(repo, ".git", "info");
    fs.mkdirSync(info, { recursive: true });
    fs.writeFileSync(path.join(info, "attributes"), "* -text -ident -filter -working-tree-encoding -eol\n");
    const snapshot = capture(source, repo);
    if (preflight(source).head !== head || !equal(capture(source), snapshot)) throw new Error("Source changed during capture.");
    fs.mkdirSync(path.join(repo,relative), { recursive: true });
    git(repo, ["read-tree", head]);
    git(repo, ["add", "-A", "-f", "--", "."]);
    const tree = git(repo, ["write-tree"]);
    // The synthetic baseline commit lives exclusively in the private object store.
    const baseline = git(repo, ["commit-tree", tree, "-p", head, "-m", "Private draft baseline"]);
    git(repo, ["update-ref", "HEAD", baseline, head]);
    updateJsonFile(loc.meta, () => ({ owner: draftOwner, id, source, relative, head, baseline,
      ...snapshot, status: "ready", createdAt: new Date().toISOString() }));
    return loc;
  } catch (err) {
    canonical(dir);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    throw err;
  }
}

function freeze(loc, m) {
  const { repo, dir } = loc;
  verifyRepo(loc);
  const index = path.join(dir, "snapshot-" + crypto.randomUUID());
  try {
    git(repo, ["read-tree", m.baseline], { index });
    const added = splitZ(git(repo, ["ls-files", "--others", "--exclude-standard", "-z"], { index }));
    const excluded = splitZ(git(repo, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"], { index }));
    // The baseline index predates files tracked later in the actual draft.
    const tracked = new Set(excluded.length ? splitZ(git(repo, ["ls-files", "--cached", "-z"])) : []);
    const restore = excluded.filter(name => tracked.has(name));
    const ignored = excluded.filter(name => !tracked.has(name));
    let size = 0;
    for (const name of new Set([...m.manifest.map(f => f.path), ...added, ...restore])) {
      const stat = fs.lstatSync(fileAt(repo, name), { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || (size += stat.size) > cap)) throw new Error("Draft contents unsupported or exceed 50 MiB.");
    }
    git(repo, ["add", "-A", "--", "."], { index });
    if (restore.length) git(repo, ["add", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"],
      { index, input: restore.join("\0") + "\0" });
    const snapshot = git(repo, ["write-tree"], { index });
    const pair = [m.baseline, snapshot, "--"];
    const files = splitZ(git(repo, ["diff", "--no-renames", "--name-only", "-z", ...pair]));
    const patch = git(repo, ["diff", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", "--no-renames", ...pair], { raw: true });
    if (!!files.length !== !!patch.length) throw new Error("Incomplete Git patch.");
    const patchPath = path.join(dir, snapshot + ".patch");
    if (!fs.existsSync(patchPath)) fs.writeFileSync(patchPath, patch, { flag: "wx", mode: 0o600 });
    const changedHistory = git(repo, ["rev-parse", "HEAD"]) !== m.baseline ||
      git(repo, ["write-tree"]) !== git(repo, ["rev-parse", m.baseline + "^{tree}"]);
    return { snapshot, files, ignored, patchPath, patch, changedHistory };
  } finally { removeFile(index); removeFile(index + ".lock"); }
}

function integrate(loc, m, args) {
  const { patch, ...info } = freeze(loc, m);
  if (args.action === "diff") {
    updateJsonFile(loc.meta, () => ({ ...m, latest_preview: info.snapshot, preview_saved_at: Date.now() }));
    return { ...info, status: m.status, diff: patch.subarray(0, 100000).toString(), truncated: patch.length > 100000 };
  }
  if (info.snapshot !== args.snapshot) return { status: "stale_preview", ...info };
  const { source } = m;
  const baseline = new Map(m.manifest.map(item => [item.path, item]));
  const conflicts = () => {
    const current = preflight(source);
    if (!same(current.source, source) || current.head !== m.head) return ["HEAD"];
    const index = indexEntries(source);
    return info.files.filter(name => {
      const item = describe(source, name);
      return (baseline.has(name) ? !equal(item, baseline.get(name)) : item.exists)
        || index[name] !== m.index[name];
    });
  };
  const conflict = paths => ({ ...info, status: "conflict", conflicts: paths });
  const bad = conflicts();
  if (bad.length) return conflict(bad);
  const recovery = path.join(loc.dir, "recovery-" + crypto.randomUUID());
  fs.mkdirSync(recovery, { mode: 0o700 });
  const expected = [];
  for (const name of info.files) {
    expected.push(describe(loc.repo, name));
    if (!baseline.get(name)?.exists) continue;
    const copy = fileAt(recovery, name);
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.copyFileSync(fileAt(source, name), copy, fs.constants.COPYFILE_EXCL);
    if (!equal(describe(recovery, name), baseline.get(name))) return conflict([name]);
  }
  // Apply with the same byte-preserving attributes used to build the patch.
  const apply = ["--git-dir=" + path.join(loc.repo, ".git"), "--work-tree=" + source, "apply"];
  if (patch.length) {
    try { git(source, [...apply, "--check", "-"], { input: patch }); }
    catch (err) { return { ...conflict(info.files), message: err.message, recovery }; }
  }
  const changed = conflicts();
  if (changed.length) return conflict(changed);
  if (freeze(loc, m).snapshot !== info.snapshot) return { status: "stale_preview", ...info };
  const save = status => updateJsonFile(loc.meta, () => ({ ...m, status, recovery, snapshot: info.snapshot, changed_file_count: info.files.length }));
  save("applying");
  try {
    if (patch.length) git(source, [...apply, "-"], { input: patch });
    const staged = indexEntries(source);
    for (const item of expected) {
      const check = describe(source, item.path); // Working bytes, independent of staging.
      if (check.sha256 !== item.sha256 || check.exists !== item.exists || staged[item.path] !== m.index[item.path]) {
        throw new Error("Post-apply verification failed for " + item.path);
      }
      const original = baseline.get(item.path);
      if (process.platform !== "win32" && original?.exists && item.exists) {
        const mode = (original.mode & 0o666) | (item.mode & 0o111);
        if (mode !== check.mode) fs.chmodSync(fileAt(source, item.path), mode);
      } else if ((check.mode ^ item.mode) & 0o111) {
        throw new Error("Post-apply mode mismatch for " + item.path);
      }
    }
    save("applied");
  } catch (err) {
    save("recovery_required");
    return { ...info, status: "recovery_required", recovery, message: err.message };
  }
  try {
    const now = freeze(loc, m);
    if (now.snapshot !== info.snapshot || now.ignored.length || now.changedHistory) {
      return { ...info, status: "applied", cleanup_pending: true, recovery, ignored: now.ignored };
    }
    verifyRepo(loc);
    fs.rmSync(loc.repo, { recursive: true, maxRetries: 3 });
    save("cleaned");
    return { ...info, status: "cleaned", applied: true, recovery };
  } catch (err) {
    return { ...info, status: "applied", cleanup_pending: true, recovery, message: err.message };
  }
}

function operate(args) {
  if (args.action === "list") {
    const drafts = [];
    if (fs.existsSync(root)) for (const id of fs.readdirSync(canonical(root)).filter(id => idPattern.test(id))) {
      try {
        const loc = location(id), m = owned(loc);
        const busy = fs.existsSync(loc.lock);
        let count = m.changed_file_count ?? null;
        // Initial pane opens only read metadata. Refresh counts without modifying the index or freezing a patch.
        if (!args.fast && m.status === "ready") {
          try {
            verifyRepo(loc);
            const tracked = splitZ(git(loc.repo, ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z", m.baseline, "--"]));
            const added = splitZ(git(loc.repo, ["ls-files", "--others", "--exclude-standard", "-z"]));
            count = new Set([...tracked, ...added]).size;
          } catch { count = null; }
        }
        drafts.push({ draft_id: id, status: m.status, busy, source: m.source, createdAt: m.createdAt, changed_file_count: count });
      } catch { drafts.push({ draft_id: id, status: "unavailable" }); }
    }
    return { drafts };
  }
  if (["apply", "discard"].includes(args.action) && args.confirm !== true) throw new Error("User approval and confirm=true required.");
  const loc = args.action === "prepare" && !args.draft_id ? create(fs.realpathSync(args.cwd)) : location(args.draft_id);
  const release = lease(loc.lock);
  let keep = false;
  try {
    const m = owned(loc);
    if (args.action === "discard") {
      canonical(loc.dir);
      fs.rmSync(loc.dir, { recursive: true, maxRetries: 3 });
      return { status: "discarded", draft_id: m.id };
    }
    if (args.action === "prepare" && args.renewFrom && ["cleaned", "applied"].includes(m.status)) {
      if (!same(path.join(m.source, m.relative), args.renewFrom)) throw new Error("Draft working directory mismatch.");
      return { expired: true };
    }
    if (m.status !== "ready") throw new Error("Draft is no longer ready: " + m.status);
    if (args.action === "prepare") {
      verifyRepo(loc);
      const sourceCwd = path.join(m.source, m.relative);
      const cwd = canonical(path.join(loc.repo, m.relative));
      if (!inside(loc.repo, cwd) || !inside(m.source, sourceCwd)) throw new Error("Invalid draft working directory.");
      if (args.cwd && ![sourceCwd, cwd].some(d => same(d, fs.realpathSync(args.cwd)))) throw new Error("Draft working directory mismatch.");
      keep = true;
      return { id: loc.id, repo: loc.repo, cwd, sourceCwd, token: fs.readFileSync(loc.lock, "utf8") };
    }
    if (!["apply", "diff"].includes(args.action)) throw new Error("Invalid draft action.");
    return { draft_id: loc.id, ...integrate(loc, m, args) };
  } finally { if (!keep) release(); }
}

export function manageDraft(args) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: args });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", code => { if (code) reject(new Error("Draft worker stopped.")); });
  });
}

export async function prepareDraft({ draft_id, cwd }, renew) {
  // Only a confirmed discard permits renewal without the old draft's metadata.
  if (!renew?.discarded) {
    const draft = await manageDraft({ action: "prepare", draft_id, cwd, renewFrom: renew?.sourceCwd });
    if (!draft.expired) return draft;
  }
  const source = canonical(renew.sourceCwd);
  if (cwd && !same(source, fs.realpathSync(cwd))) throw new Error("Draft working directory mismatch.");
  return manageDraft({ action: "prepare", cwd: source });
}

export function releaseDraft(draft) {
  const { lock } = location(draft.id);
  if (fs.readFileSync(lock, "utf8") !== draft.token) throw new Error("Draft lease ownership changed.");
  removeFile(lock);
}

export function verifyDraftSandbox(draft, result, policy) {
  const actual = [result.cwd, result.thread?.cwd].filter(Boolean);
  if (!actual.length || actual.some(dir => !same(fs.realpathSync(dir), draft.cwd))) throw new Error("Server did not confirm the draft working directory.");
  for (const root of policy.writableRoots ?? []) {
    if (!inside(draft.repo, canonical(root))) throw new Error("Writable root outside the draft.");
  }
  if (policy.type === "workspaceWrite") {
    if (!Array.isArray(policy.writableRoots)) throw new Error("Missing effective writable roots.");
    if (policy.excludeSlashTmp !== true || policy.excludeTmpdirEnvVar !== true || policy.networkAccess !== false) {
      throw new Error("Draft sandbox allows additional temporary roots or network access.");
    }
  }
}
if (!isMainThread && parentPort) parentPort.postMessage(operate(workerData));
