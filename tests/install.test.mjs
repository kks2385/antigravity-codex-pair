import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { promisify, stripVTControlCharacters } from "node:util";
import { fixture, identity, readJson, root } from "./fixture.mjs";

const run = promisify(execFile);
const windows = process.platform === "win32";
const plugin = identity.name;
const oldNames = ["antigravity-codex-pair", "antigravity-codex-bridge", "codex-app-bridge"];
const releaseFile = `${plugin}-${identity.version}.zip`;
const scripts = path.join(root, "scripts");

// Build from the real release list without writing to the checkout's release ZIP.
function releases(t) {
  const { dir, env } = fixture(t);
  for (const name of ["plugin.json", "mcp_config.json", "README.md", "README.en.md", "CHANGELOG.md", "CHANGELOG.en.md",
    "LICENSE", "assets", "catalog", "rules", "scripts", "sidecars", "examples"]) {
    fs.cpSync(path.join(root, name), path.join(dir, name), {
      recursive: true, filter: file => !path.basename(file).startsWith("."),
    });
  }
  const pack = () => execFileSync(process.execPath, ["scripts/pack-release.mjs"], { cwd: dir, env, windowsHide: true });
  pack();
  const file = path.join(dir, "dist", releaseFile);
  const valid = fs.readFileSync(file);
  const manifest = path.join(dir, "plugin.json");
  fs.writeFileSync(manifest, JSON.stringify({ ...readJson(manifest), name: "antigravity-codex-pair" }));
  pack();

  // Mutate both ZIP headers without changing record lengths or payloads.
  function rename(before, after) {
    assert.equal(before.length, after.length);
    const zip = Buffer.from(valid);
    const first = zip.indexOf(before), last = zip.lastIndexOf(before);
    assert(first >= 0 && last > first);
    zip.write(after, first);
    zip.write(after, last);
    return zip;
  }
  const badCrc = Buffer.from(valid);
  const central = badCrc.readUInt32LE(badCrc.length - 6);
  badCrc[central + 16] ^= 1;
  badCrc[14] ^= 1;
  const invalid = {
    truncated: valid.subarray(0, -20),
    misplaced: rename("plugin.json", "x/test.json"),
    traversal: rename("README.md", "../escape"),
    badCrc,
    wrongName: fs.readFileSync(path.join(dir, "dist", `antigravity-codex-pair-${identity.version}.zip`)),
  };
  return { file, valid, invalid };
}

function findCommand(name) {
  for (const dir of process.env.PATH.split(path.delimiter)) {
    const file = path.join(dir, name + (windows ? ".exe" : ""));
    // The Windows System32 bash launcher starts WSL, not a local POSIX shell.
    if (windows && /[\\/]system32[\\/]bash\.exe$/i.test(file)) continue;
    if (path.isAbsolute(file) && fs.existsSync(file)) return file;
  }
}

function installer(t, command, powershell, zip) {
  const f = fixture(t, { CODEX_PAIR_RELEASES_API: "http://127.0.0.1:1/releases" });
  const target = path.join(f.dir, ".gemini/config/plugins", plugin);
  const args = powershell
    ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(scripts, "install.ps1")]
    : [path.join(scripts, "install.sh")];
  async function install({ dir, file = zip.file, version, doctor = false, script } = {}) {
    const flags = [...args];
    if (script) flags[flags.length - 1] = script;
    if (dir) flags.push(powershell ? "-InstallDir" : "--dir", dir);
    if (file) flags.push(powershell ? "-ZipPath" : "--zip", file);
    if (version) flags.push(powershell ? "-Version" : "--version", version);
    if (!doctor) flags.push(powershell ? "-SkipDoctor" : "--skip-doctor");
    const { stdout, stderr } = await run(command, flags, { cwd: f.dir, env: f.env, windowsHide: true, timeout: 30000 });
    return stdout + stderr;
  }
  return { ...f, install, target };
}

function sentinel(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "draft.txt");
  fs.writeFileSync(file, "keep this draft");
  return () => assert.equal(fs.readFileSync(file, "utf8"), "keep this draft");
}

function protectData({ target, dir, env }) {
  const parent = path.dirname(target);
  const checks = [env.PLUGIN_DATA, path.join(dir, ".gemini/antigravity/plugin_data", plugin),
    path.join(dir, ".gemini/antigravity/plugin_data/antigravity-codex-pair"),
    ...oldNames.map(old => path.join(parent, old))].map(sentinel);
  return () => {
    for (const check of checks) check();
    assert.deepEqual(fs.readdirSync(parent).sort(), [...oldNames, plugin].sort());
  };
}

// Windows keeps the child's current directory open. Optionally lock a file as well.
async function withDirectoryLock({ target, env }, action, file = "") {
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `
    $ErrorActionPreference = 'Stop'
    if ($env:LOCK_FILE) { $lock = [IO.File]::Open($env:LOCK_FILE, 'Open', 'Read', 'None') }
    [Console]::Write('ready')
    [void][Console]::ReadLine()
  `], { cwd: target, env: { ...env, LOCK_FILE: file }, windowsHide: true });
  const closed = once(child, "close");
  try {
    const [ready] = await Promise.race([once(child.stdout, "data"), closed]);
    assert.equal(ready?.toString(), "ready");
    await action();
  } finally {
    child.stdin.end();
    await closed;
  }
}

function oldPlugin(target) {
  fs.mkdirSync(path.join(target, "scripts/lib"), { recursive: true });
  fs.writeFileSync(path.join(target, "scripts/lib/common.mjs"), "old code");
  fs.writeFileSync(path.join(target, "plugin.json"), JSON.stringify({ name: plugin, version: "1.0.0" }));
  fs.writeFileSync(path.join(target, "keys"), "obsolete");
  fs.mkdirSync(path.join(target, "obsolete/empty"), { recursive: true });
  fs.writeFileSync(path.join(target, "obsolete/old.bin"), Buffer.from([0, 255]));
  // Both directions of a file/directory change across releases.
  fs.writeFileSync(path.join(target, "assets"), "old file");
  sentinel(path.join(target, "mcp_config.json"));
}

function snapshot(dir) {
  return Object.fromEntries(fs.readdirSync(dir, { withFileTypes: true }).map(entry => {
    const file = path.join(dir, entry.name);
    return [entry.name, entry.isDirectory() ? snapshot(file) : fs.readFileSync(file)];
  }));
}

test("offline installers", async t => {
  const zip = releases(t);
  const shell = findCommand("sh") || findCommand("bash");
  const commands = [];
  if (windows) {
    commands.push(["powershell.exe", true]);
    const pwsh = findCommand("pwsh");
    if (pwsh) commands.push([pwsh, true]);
  }
  if (shell) commands.push([shell, false]);
  else if (windows) await t.test("install.sh", { skip: "No local sh or bash on PATH" }, () => {});
  else assert.fail("POSIX installer requires sh or bash");

  for (const [command, ps] of commands) {
    const name = path.basename(command);
    const setup = t => installer(t, command, ps, zip);
    await t.test(name + " installs the release, replaces stale files and leaves data and legacy plugins intact", async t => {
      const f = setup(t);
      const { install, target, events } = f;
      const check = protectData(f);
      const output = await install();
      assert.match(output, /Customizations \/ Plugins/);
      for (const old of oldNames) assert(output.includes(old));
      assert.deepEqual(readJson(path.join(target, "plugin.json")), readJson(path.join(root, "plugin.json")));
      assert(fs.existsSync(path.join(target, "scripts/codex-app-mcp.mjs")));
      for (const file of ["install.sh", "install.ps1"]) assert(!fs.existsSync(path.join(target, "scripts", file)));
      fs.writeFileSync(path.join(target, "obsolete"), "old");
      fs.writeFileSync(path.join(target, "plugin.json"), JSON.stringify({ name: plugin, version: "1.0.0" }));
      assert.doesNotMatch(await install(), /updating files in place/i);
      assert.equal(readJson(path.join(target, "plugin.json")).version, identity.version);
      for (const file of ["assets/monitor-card.html", "CHANGELOG.md", "CHANGELOG.en.md"]) {
        assert.deepEqual(fs.readFileSync(path.join(target, file)), fs.readFileSync(path.join(root, file)), file);
      }
      assert(!fs.existsSync(path.join(target, "obsolete")));
      check();
      assert.deepEqual(events(), []);
    });

    if (ps) {
      await t.test(name + " updates a busy directory in place and removes obsolete files and empty directories", async t => {
        const f = setup(t);
        const { target, install, dir } = f;
        oldPlugin(target);
        const check = protectData(f);
        const clean = path.join(dir, "clean");
        await install({ dir: clean });
        await withDirectoryLock(f, async () => {
          const output = await install();
          assert.match(output, /updating files in place/i);
          assert.deepEqual(snapshot(target), snapshot(clean));
          check();
        });
      });

      await t.test(name + " leaves the installation untouched if a locked file prevents backup", async t => {
        const f = setup(t);
        oldPlugin(f.target);
        const before = snapshot(f.target);
        await withDirectoryLock(f, () => assert.rejects(f.install(), /Could not back up the plugin/i),
          path.join(f.target, "scripts/lib/common.mjs"));
        assert.deepEqual(snapshot(f.target), before);
        assert.deepEqual(fs.readdirSync(path.dirname(f.target)), [plugin]);
      });

      await t.test(name + " rolls back a failed stale file deletion and cleans up read-only backup copies", async t => {
        const f = setup(t);
        oldPlugin(f.target);
        const file = path.join(f.target, "obsolete/old.bin");
        fs.chmodSync(file, 0o444);
        const before = snapshot(f.target);
        try {
          await withDirectoryLock(f, () => assert.rejects(f.install(), /In-place update failed/i));
          assert.deepEqual(snapshot(f.target), before);
          assert.equal(fs.statSync(file).mode & 0o200, 0);
          assert.deepEqual(fs.readdirSync(path.dirname(f.target)), [plugin]);
        } finally {
          fs.chmodSync(file, 0o666);
        }
      });

      for (const failRollback of [false, true]) {
        const expected = failRollback ? "retains a complete backup if rollback is blocked" : "rolls back a partial update";
        await t.test(name + " " + expected + " after an exclusive file lock", async t => {
          const f = setup(t);
          const { target, dir, install } = f;
          oldPlugin(target);
          const before = snapshot(target);
          // FileShare.None also prevents backup reads. Acquire real locks in a disposable
          // script after backup, stale removal and the installation of the root files.
          const script = path.join(dir, "install.ps1");
          const original = fs.readFileSync(path.join(scripts, "install.ps1"), "utf8");
          const loop = "foreach ($name in $incoming.psbase.Keys) {";
          assert(original.includes(loop));
          fs.writeFileSync(script, original.replace(loop, () => loop + `
            if ($name -eq 'scripts\\lib\\common.mjs') {
                $lock = [IO.File]::Open((Join-Path $Target $name), 'Open', 'Read', 'None')
                ${failRollback ? "$second = [IO.File]::Open((Join-Path $Target 'README.md'), 'Open', 'Read', 'None')" : ""}
                Write-Host 'Exclusive lock acquired'
            }`));
          await withDirectoryLock(f, async () => {
            await assert.rejects(install({ script }), error => {
              assert.match(error.stdout, /updating files in place/i);
              assert.match(error.stdout, /Exclusive lock acquired/);
              // PowerShell 7 may wrap long errors onto lines prefixed with "|".
              const message = stripVTControlCharacters(error.stderr).replace(/\r?\n\s*\|?\s*/g, " ");
              assert.match(message, /close Antigravity/i);
              const parent = path.dirname(target);
              if (failRollback) {
                const work = fs.readdirSync(parent).filter(name => name.startsWith(".codex-pair-"));
                assert.equal(work.length, 1);
                const backup = path.join(parent, work[0], "old");
                assert(message.replace(/\s/g, "").includes(backup.replace(/\s/g, "")), message);
                assert.deepEqual(snapshot(backup), before);
              } else {
                assert.match(message, /Restored the previous installation/i);
                assert.deepEqual(snapshot(target), before);
                assert.deepEqual(fs.readdirSync(parent), [plugin]);
              }
              return true;
            });
          });
        });
      }

      await t.test(name + " rejects a nested junction without writing through it", async t => {
        const f = setup(t);
        const { target, env, install } = f;
        const keep = sentinel(env.PLUGIN_DATA);
        const manifest = JSON.stringify({ name: plugin, version: "1.0.0" });
        fs.mkdirSync(path.join(target, "scripts"), { recursive: true });
        fs.writeFileSync(path.join(target, "plugin.json"), manifest);
        const link = path.join(target, "scripts/lib");
        fs.symlinkSync(env.PLUGIN_DATA, link, "junction");
        await withDirectoryLock(f, async () => {
          await assert.rejects(install(), /link or junction/i);
          assert(fs.lstatSync(link).isSymbolicLink());
          assert.equal(fs.readFileSync(path.join(target, "plugin.json"), "utf8"), manifest);
          keep();
          assert.deepEqual(fs.readdirSync(env.PLUGIN_DATA), ["draft.txt"]);
          assert.deepEqual(fs.readdirSync(path.dirname(target)), [plugin]);
        });
      });
    }

    await t.test(name + " refuses damaged or unsafe archives and protects the original installation", async t => {
      const { install, dir, env } = setup(t);
      const target = path.join(dir, "custom plugins", "Codex Pair");
      const keep = sentinel(target);
      const manifest = path.join(target, "plugin.json");
      const old = JSON.stringify({ name: plugin, version: "1.0.0" });
      fs.writeFileSync(manifest, old);
      for (const [kind, bytes] of Object.entries(zip.invalid)) {
        const file = path.join(dir, kind + ".zip");
        fs.writeFileSync(file, bytes);
        await assert.rejects(install({ dir: target, file }), e => typeof e.code === "number" && e.code !== 0, kind);
        assert.equal(fs.readFileSync(manifest, "utf8"), old);
        keep();
        assert.deepEqual(fs.readdirSync(path.dirname(target)), ["Codex Pair"]);
      }
      for (const protectedDir of [env.PLUGIN_DATA, path.join(dir, ".gemini/antigravity/plugin_data", plugin),
        path.join(dir, ".gemini/antigravity/plugin_data/antigravity-codex-pair/drafts")]) {
        await assert.rejects(install({ dir: protectedDir }), /PLUGIN_DATA/);
        assert(!fs.existsSync(protectedDir));
      }
    });

    await t.test(name + " restores the backup if the staged directory cannot be moved into place", async t => {
      const { install, dir, target } = setup(t);
      const keep = sentinel(target);
      const old = { name: plugin, version: "1.0.0" };
      fs.writeFileSync(path.join(target, "plugin.json"), JSON.stringify(old));
      // Inject the fault in a disposable copy, only after the old directory has moved.
      const file = ps ? "install.ps1" : "install.sh";
      const script = path.join(dir, file);
      const original = fs.readFileSync(path.join(scripts, file), "utf8");
      const move = ps ? "[IO.Directory]::Move($stage, $target)" : "stage.rename(target)";
      const fault = ps ? "if ([IO.Directory]::Exists($backup)) { throw 'switch failed' }"
        : 'if backup.is_dir(): raise OSError("switch failed")';
      assert(original.includes(move));
      fs.writeFileSync(script, original.replace(move, () => fault));
      await assert.rejects(install({ script }), /switch failed/);
      keep();
      assert.deepEqual(readJson(path.join(target, "plugin.json")), old);
      assert.deepEqual(fs.readdirSync(path.dirname(target)), [plugin]);
    });

    await t.test(name + " follows latest and tag asset URLs and treats failed diagnostics as advisory", async t => {
      const { install, dir, env, events } = setup(t);
      const requests = [];
      const server = http.createServer((req, res) => {
        requests.push(req.url);
        if (req.url === "/attachment") return res.end(zip.valid);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ zipball_url: base + "/source", assets: [
          { name: "antigravity-codex-pair-2.2.1.zip", browser_download_url: base + "/wrong" },
          { name: releaseFile, url: base + "/api-asset", browser_download_url: base + "/attachment" },
        ] }));
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      t.after(() => { server.closeAllConnections(); server.close(); });
      const base = "http://127.0.0.1:" + server.address().port;
      env.CODEX_PAIR_RELEASES_API = base + "/releases/";
      const dest = path.join(dir, "custom plugins", "Codex Pair");
      await install({ dir: dest, file: null });
      assert.deepEqual(requests, ["/releases/latest", "/attachment"]);
      assert.equal(readJson(path.join(dest, "plugin.json")).name, plugin);
      env.MOCK_FAIL_METHOD = "config/read";
      const version = "v" + identity.version;
      const output = await install({ dir: dest, file: null, version, doctor: true });
      assert.deepEqual(requests.slice(2), ["/releases/tags/" + version, "/attachment"]);
      assert(output.includes(plugin + " " + identity.version));
      assert.match(output, /app-server: unavailable/);
      assert.match(output, /Review --doctor/);
      assert.match(output, /Customizations \/ Plugins/);
      assert.equal(events("initialize").length, 1);
      assert.deepEqual(fs.readdirSync(path.dirname(dest)), ["Codex Pair"]);
    });
  }
});
