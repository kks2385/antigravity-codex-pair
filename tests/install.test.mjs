import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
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
  for (const name of ["plugin.json", "mcp_config.json", "README.md", "README.zh-CN.md", "CHANGELOG.md",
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
      const { install, target, dir, env, events } = setup(t);
      const parent = path.dirname(target);
      const checks = [env.PLUGIN_DATA, path.join(dir, ".gemini/antigravity/plugin_data", plugin),
        path.join(dir, ".gemini/antigravity/plugin_data/antigravity-codex-pair"),
        ...oldNames.map(old => path.join(parent, old))].map(sentinel);
      const output = await install();
      assert.match(output, /Customizations \/ Plugins/);
      for (const old of oldNames) assert(output.includes(old));
      assert.deepEqual(readJson(path.join(target, "plugin.json")), readJson(path.join(root, "plugin.json")));
      assert(fs.existsSync(path.join(target, "scripts/codex-app-mcp.mjs")));
      for (const file of ["install.sh", "install.ps1"]) assert(!fs.existsSync(path.join(target, "scripts", file)));
      fs.writeFileSync(path.join(target, "obsolete"), "old");
      fs.writeFileSync(path.join(target, "plugin.json"), JSON.stringify({ name: plugin, version: "1.0.0" }));
      await install();
      assert.equal(readJson(path.join(target, "plugin.json")).version, identity.version);
      assert(!fs.existsSync(path.join(target, "obsolete")));
      for (const check of checks) check();
      assert.deepEqual(fs.readdirSync(parent).sort(), [...oldNames, plugin].sort());
      assert.deepEqual(events(), []);
    });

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
