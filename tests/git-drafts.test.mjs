import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fixture, identity } from "./fixture.mjs";
import { readLiveDiff, readLiveSnapshot } from "../scripts/lib/live-trace.mjs";

function repo(t, dirty = false, unborn = false) {
  const f = fixture(t);
  const source = path.join(f.dir,"source");
  const cwd = path.join(source,"sub");
  fs.mkdirSync(cwd,{recursive:true});
  const vars = Object.fromEntries(Object.entries(f.env).filter(([key]) => !/^git_/i.test(key)));
  const env = { ...vars, GIT_CONFIG_NOSYSTEM:"1", GIT_CONFIG_GLOBAL:path.join(f.dir,"no-global"),
    GIT_AUTHOR_NAME:"Fixture", GIT_AUTHOR_EMAIL:"test@localhost",
    GIT_COMMITTER_NAME:"Fixture", GIT_COMMITTER_EMAIL:"test@localhost" };
  const git = (...args) => execFileSync("git", args, { cwd:source, env, encoding:"utf8", windowsHide:true }).trim();
  git("init","--quiet","--template=","--initial-branch=main");
  const code = path.join(cwd,"code.txt");
  if (!unborn) {
    git("config","core.autocrlf","false");
    fs.writeFileSync(code,"A\r\n");
    fs.writeFileSync(path.join(source,"removed"),"gone");
    fs.writeFileSync(path.join(source,".gitignore"),"build/\n");
    git("add","-A");
    // Seed only this disposable repository with Git plumbing.
    const head = git("commit-tree",git("write-tree"),"-m","fixture baseline");
    git("update-ref","HEAD",head);
    if (dirty) {
      fs.writeFileSync(code,"B\r\n");
      git("add","sub/code.txt");
      fs.writeFileSync(code,"C\r\n");
      fs.unlinkSync(path.join(source,"removed"));
      fs.writeFileSync(path.join(source,"user-untracked"),"keep");
    }
  }
  const draft = id => path.join(f.env.PLUGIN_DATA,"drafts",id);
  const draftGit = (id, ...args) => git("-C", path.join(draft(id),"repo"), ...args);
  return { ...f, source, code, cwd, git, draft, draftGit };
}
async function launch(f, data, extras = {}) {
  const job = await data("start", { sandbox:"workspace-write", cwd:f.cwd, prompt:"[edit-draft]", draft_workspace:true, ...extras });
  assert(["starting","running"].includes(job.status), job.status);
  const done = await data("wait", { job_id:job.job_id });
  assert.equal(done.status,"completed");
  assert.equal(done.job_id,job.job_id);
  assert(done.draft_id && done.thread_id);
  if (job.status === "running") assert.equal(job.draft_id,done.draft_id);
  return done;
}
test("a saved Git preview can return to an older tree, and a failed binding never exposes it", async t => {
  const f = repo(t);
  const { data } = await f.connect();
  const { job_id, draft_id } = await launch(f, data);
  const pluginDataDir = f.env.PLUGIN_DATA;
  const read = jobId => readLiveSnapshot({ pluginDataDir, jobId });
  const dir = f.draft(draft_id);
  const file = path.join(dir, "repo/sub/code.txt");
  const preview = () => data("draft", { action: "diff", draft_id });
  const first = await preview();
  fs.writeFileSync(file, "second version\n");
  const second = await preview();
  assert.notEqual(first.snapshot, second.snapshot);
  fs.writeFileSync(file, "D\r\n");
  assert.equal((await preview()).snapshot, first.snapshot);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "metadata.json"))).latest_preview, first.snapshot);
  assert.equal(read(job_id).draft.snapshot, first.snapshot);
  assert.doesNotMatch(readLiveDiff({ pluginDataDir, jobId: job_id }).diff, /second version/);
  const bad = await data("start", { draft_id, cwd: f.dir, prompt: "wrong cwd", wait_seconds: 10 }, { error: true });
  assert.equal(bad.status, "failed");
  assert.equal(bad.draft_id, null);
  assert.equal(read(bad.job_id).draft, null);
  assert.equal(readLiveDiff({ pluginDataDir, jobId: bad.job_id }), null);
  const metadata = path.join(dir, "metadata.json");
  const legacy = { ...JSON.parse(fs.readFileSync(metadata, "utf8")), owner: "antigravity-codex-pair" };
  fs.writeFileSync(metadata, JSON.stringify(legacy));
  assert.equal(read(job_id).draft, null);
  assert.equal(readLiveDiff({ pluginDataDir, jobId: job_id }), null);
  await data("draft", { action: "discard", draft_id, confirm: true }, { error: true });
  assert.equal(fs.readFileSync(file, "utf8"), "D\r\n");
});

async function checkRenewal(f, data, job, options) {
  const { thread_id, draft_id } = job;
  const args = { thread_id, prompt:"Continue in isolation", sandbox:"workspace-write", wait_seconds:15, ...options };
  const stale = await data("continue",{ ...args,draft_id },{error:true});
  assert.equal(stale.status,"failed");
  const next = await data("continue",args);
  assert.equal(next.status,"completed",JSON.stringify(next));
  assert.notEqual(next.draft_id,draft_id);
  assert.equal(f.events("thread/resume").at(-1).params.cwd,path.join(f.draft(next.draft_id),"repo","sub"));
  assert.deepEqual(JSON.parse(fs.readFileSync(f.state,"utf8")).draftThreads[thread_id],
    {id:next.draft_id,sourceCwd:f.cwd});
}
for (const dirty of [false,true]) test("Git draft integrates additions, CRLF and binary files with " + (dirty ? "dirty source" : "clean source"), async t => {
  const f = repo(t,dirty);
  const indexPath = path.join(f.source,".git","index");
  const index = fs.readFileSync(indexPath);
  const refs = f.git("show-ref");
  const { data } = await f.connect();
  await data("preferences", { action: "set", advanced: { keep_session_after_turn: "5m" } });
  const job = await launch(f,data);
  assert.equal(job.session_held, undefined);
  const draft_id = job.draft_id, dir = f.draft(draft_id);
  const request = (action, extra={}) => data("draft",{ draft_id, action, ...extra });
  const [listed] = (await data("draft",{action:"list"})).drafts;
  assert.equal(listed.draft_id, draft_id);
  assert.equal(listed.changed_file_count, 3);
  assert.equal(f.events("thread/start")[0].params.cwd, undefined);
  assert.equal(f.events("config/read")[0].params.cwd, path.join(dir,"repo","sub"));
  assert.equal(fs.readFileSync(f.code,"utf8"),dirty ? "C\r\n" : "A\r\n");
  const m = JSON.parse(fs.readFileSync(path.join(dir,"metadata.json"),"utf8"));
  assert.equal(m.owner, identity.name);
  assert.equal(m.manifest.find(x=>x.path==="removed").exists,!dirty);
  if (dirty) {
    assert.equal(fs.readFileSync(path.join(dir,"repo","user-untracked"),"utf8"),"keep");
    assert.equal(fs.existsSync(path.join(dir,"repo","removed")),false);
  }
  assert.deepEqual(fs.readFileSync(indexPath),index);
  const diff = await request("diff");
  assert.deepEqual(diff.files,["sub/code.txt","sub/image.bin","sub/new.txt"]);
  assert.match(diff.diff,/GIT binary patch/);
  assert(!diff.diff.includes("user-untracked"));
  assert.equal(fs.existsSync(diff.patchPath),true);
  const next = await data("continue", { thread_id: job.thread_id, prompt:"Inspect", wait_seconds:10 });
  assert.equal(next.draft_id,draft_id);
  assert.equal(next.session_held, undefined);
  assert.equal(f.events("thread/loaded/list").length, 0);
  assert.equal(f.events("thread/resume")[0].params.cwd,path.join(dir,"repo","sub"));
  const review = await data("review", { cwd: f.cwd, draft_id, target:"uncommitted", wait_seconds:10 });
  assert.equal(review.draft_id,draft_id);
  const applied = await request("apply",{confirm:true,snapshot:diff.snapshot});
  assert.equal(applied.status,"cleaned",JSON.stringify(applied));
  assert.equal(fs.existsSync(path.join(dir,"repo")),false);
  assert.equal(fs.readFileSync(path.join(applied.recovery,"sub","code.txt"),"utf8"),dirty ? "C\r\n" : "A\r\n");
  assert.deepEqual(fs.readFileSync(indexPath),index);
  assert.equal(f.git("show",":sub/code.txt"),dirty ? "B":"A");
  assert.equal(f.git("show-ref"),refs);
  assert.equal(fs.readFileSync(f.code,"utf8"),"D\r\n");
  assert.equal(fs.readFileSync(path.join(f.cwd,"new.txt"),"utf8"),"New file\r\n");
  assert.deepEqual(fs.readFileSync(path.join(f.cwd,"image.bin")),Buffer.from([0,255,4,5]));
  assert.equal(fs.existsSync(path.join(f.source,"removed")),!dirty);
  if (dirty) await checkRenewal(f,data,job,{draft_workspace:true});
});

for (const eol of ["crlf", "lf"]) test("draft keeps reviewed bytes with text eol=" + eol + " and a dirty index", async t => {
  const f = repo(t,true);
  fs.writeFileSync(path.join(f.source,".gitattributes"), "*.txt text eol=" + eol + "\n");
  const indexPath = path.join(f.source,".git","index");
  const index = fs.readFileSync(indexPath);
  const { data } = await f.connect();
  const { draft_id } = await launch(f,data);
  const draft = path.join(f.draft(draft_id),"repo","sub");
  const ending = eol === "crlf" ? "\n" : "\r\n";
  for (const file of ["code.txt","new.txt"]) fs.writeFileSync(path.join(draft,file),file + ending);
  const { snapshot } = await data("draft",{action:"diff",draft_id});
  const result = await data("draft",{action:"apply",draft_id,snapshot,confirm:true});
  assert.equal(result.status,"cleaned",JSON.stringify(result));
  for (const file of ["code.txt","new.txt"]) assert.equal(fs.readFileSync(path.join(f.cwd,file),"utf8"),file + ending);
  assert.deepEqual(fs.readFileSync(path.join(f.cwd,"image.bin")),Buffer.from([0,255,4,5]));
  assert.equal(fs.readFileSync(path.join(result.recovery,"sub","code.txt"),"utf8"),"C\r\n");
  assert.deepEqual(fs.readFileSync(indexPath),index);
  assert(!fs.existsSync(path.join(f.source,".git","info","attributes")));
});

test("a later ignore rule keeps tracked draft additions but excludes ordinary build artifacts", async t => {
  const f = repo(t);
  const { data } = await f.connect();
  const job = await launch(f,data);
  const { draft_id } = job;
  const dir = path.join(f.draft(draft_id),"repo");
  const git = (...args) => f.draftGit(draft_id,...args);
  const sample = "sub/test sample.log";
  fs.writeFileSync(path.join(dir,sample),"tracked");
  git("add","--",sample);
  const commit = git("commit-tree",git("write-tree"),"-p","HEAD","-m","Add test fixture");
  git("update-ref","HEAD",commit);
  fs.appendFileSync(path.join(dir,".gitignore"),"*.log\n");
  fs.writeFileSync(path.join(dir,sample),"updated after commit");
  fs.writeFileSync(path.join(dir,"sub","other.log"),"untracked");
  const diff = await data("draft",{action:"diff",draft_id});
  assert(diff.files.includes(sample));
  assert.deepEqual(diff.ignored,["sub/other.log"]);
  const applied = await data("draft",{action:"apply",draft_id,confirm:true,snapshot:diff.snapshot});
  assert.equal(applied.status,"applied");
  assert.equal(fs.readFileSync(path.join(f.source,sample),"utf8"),"updated after commit");
  assert(!fs.existsSync(path.join(f.cwd,"other.log")));
  await checkRenewal(f,data,job,{draft_workspace:true});
  assert(fs.existsSync(dir));
});

test("draft apply preserves private 0600 and 0700 file modes", {
  skip: process.platform === "win32" && "Windows does not implement POSIX permission bits",
}, async t => {
  const f = repo(t);
  fs.chmodSync(f.code,0o600);
  const executable = path.join(f.source,"removed");
  fs.chmodSync(executable,0o700);
  const { data } = await f.connect();
  const { draft_id } = await launch(f,data);
  fs.writeFileSync(path.join(f.draft(draft_id),"repo","removed"),"changed");
  const { snapshot } = await data("draft",{action:"diff",draft_id});
  const result = await data("draft",{action:"apply",draft_id,snapshot,confirm:true});
  assert.equal(result.status,"cleaned",JSON.stringify(result));
  assert.equal(fs.statSync(f.code).mode & 0o777,0o600);
  assert.equal(fs.statSync(executable).mode & 0o777,0o700);
});

test("overlap and stale draft refuse apply, ignored files retain draft, discard requires approval", async t => {
  const f = repo(t,true);
  const { data } = await f.connect();
  const { draft_id } = await launch(f,data);
  const dir = f.draft(draft_id);
  const preview = () => data("draft",{action:"diff",draft_id});
  const missing = await data("draft",{action:"apply",draft_id,confirm:true},{error:true});
  assert.match(missing.message,/snapshot is required/);
  assert.equal(fs.readFileSync(f.code,"utf8"),"C\r\n");
  const first = await preview();
  fs.writeFileSync(f.code,"Human edit\n");
  const apply = snapshot => data("draft",{action:"apply",draft_id,confirm:true,snapshot});
  const result = await apply(first.snapshot);
  assert.equal(result.status,"conflict");
  assert.deepEqual(result.conflicts,["sub/code.txt"]);
  assert(fs.existsSync(result.patchPath));
  assert.equal(fs.readFileSync(f.code,"utf8"),"Human edit\n");
  assert.equal(fs.existsSync(path.join(f.cwd,"new.txt")),false);
  fs.writeFileSync(f.code,"C\r\n");
  fs.writeFileSync(path.join(dir,"repo","extra"),"more");
  assert.equal((await apply(result.snapshot)).status,"stale_preview");
  fs.mkdirSync(path.join(dir,"repo","build"));
  fs.writeFileSync(path.join(dir,"repo","build","ignored"),"artifact");
  const ok = await apply((await preview()).snapshot);
  assert.equal(ok.status,"applied");
  assert.equal(ok.cleanup_pending,true);
  assert(ok.ignored.includes("build/ignored"));
  await data("draft",{action:"discard",draft_id},{error:true});
  await data("draft",{action:"discard",draft_id:"../source",confirm:true},{error:true});
  assert(fs.existsSync(dir));
  assert.equal((await data("draft",{ action:"discard",draft_id,confirm:true })).status,"discarded");
  assert(!fs.existsSync(dir));
  assert(fs.existsSync(f.code));
});

test("draft lease excludes concurrent manipulation and discarded thread routing fails closed", async t => {
  const f = repo(t);
  const { data } = await f.connect();
  await data("preferences",{ action:"set", advanced:{ draft_workspace:"auto_on_write" } });
  // Git preparation can outlast the foreground handshake window on a busy runner.
  // Observe the same held turn until it owns a draft and a thread before testing the lease.
  let job = await data("start",{ sandbox:"workspace-write", cwd:f.cwd, prompt:"[hold]" });
  const { job_id } = job;
  for (let i=0; job.status === "starting" && i<30; i++) {
    job = await data("wait", { job_id, wait_seconds:1 });
  }
  assert.equal(job.status,"running");
  assert.equal(job.job_id,job_id);
  assert(job.thread_id);
  assert(job.draft_id);
  const discard = { action:"discard", draft_id:job.draft_id, confirm:true };
  const other = await f.connect();
  const busy = await other.data("draft",discard,{error:true});
  assert.match(busy.message,/lock/);
  const blocked = await other.data("continue",{thread_id:job.thread_id,sandbox:"workspace-write",prompt:"Write",wait_seconds:10},{error:true});
  assert.match(blocked.error,/lock/);
  await data("control",{ action:"cancel",job_id:job.job_id });
  await other.data("draft",discard);
  const args = { thread_id:job.thread_id, prompt:"Continue", wait_seconds:10 };
  const failed = await data("continue",args,{error:true});
  assert.equal(failed.status,"failed");
  assert.equal(f.events("thread/resume").length,0);
  assert.equal((await data("continue",{...args,draft_workspace:false})).status,"completed");
  assert.equal(f.events("thread/resume")[0].params.cwd,f.cwd);
});

test("automatic isolation renews only after a confirmed discard, including across bridge processes", async t => {
  const f = repo(t);
  const { data } = await f.connect();
  await data("preferences",{action:"set",advanced:{draft_workspace:"auto_on_write"}});
  const job = await launch(f,data);
  const dir = f.draft(job.draft_id);
  const meta = path.join(dir,"metadata.json");
  const saved = fs.readFileSync(meta,"utf8");
  const refuse = async pattern => {
    const failed = await data("continue",{thread_id:job.thread_id,prompt:"Write",sandbox:"workspace-write",wait_seconds:10},{error:true});
    assert.match(failed.error,pattern);
    assert.equal(f.events("thread/resume").length,0);
  };
  fs.writeFileSync(meta,JSON.stringify({...JSON.parse(saved),status:"recovery_required"}));
  await refuse(/recovery_required/);
  fs.writeFileSync(meta,"{");
  await refuse(/JSON|property name/i);
  fs.writeFileSync(meta,saved);
  fs.renameSync(dir,dir+".missing");
  await refuse(/missing/);
  fs.renameSync(dir+".missing",dir);
  const other = await f.connect();
  await other.data("draft",{action:"discard",draft_id:job.draft_id,confirm:true});
  await checkRenewal(f,data,job,{});
});

test("draft creation rejects non-Git, unborn, in-progress repository and excessive writable roots", async t => {
  const f = repo(t);
  const missing = repo(t,false,true);
  const { data } = await f.connect();
  const launch = cwd => data("start",{cwd, prompt:"[edit-draft]",sandbox:"workspace-write",draft_workspace:true},{error:true});
  assert.equal((await launch(f.dir)).status,"failed");
  assert.match((await launch(missing.cwd)).error,/HEAD/);
  fs.writeFileSync(path.join(f.source,".git","MERGE_HEAD"),"unfinished");
  assert.match((await launch(f.cwd)).error,/MERGE_HEAD/);
  fs.unlinkSync(path.join(f.source,".git","MERGE_HEAD"));
  f.env.MOCK_EXTRA_ROOT = f.source;
  const other = await f.connect();
  const failure = await other.data("start",{cwd:f.cwd,prompt:"[edit-draft]",sandbox:"workspace-write",draft_workspace:true},{error:true});
  assert.match(failure.error,/outside the draft/);
  assert.equal(f.events("turn/start").length,0);
  assert.equal(fs.readFileSync(f.code,"utf8"),"A\r\n");
});
