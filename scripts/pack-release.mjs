#!/usr/bin/env node
// Build a portable, single-disk ZIP with no directory walk or host-specific metadata.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, inflateRawSync } from "node:zlib";

const root = fileURLToPath(new URL("../", import.meta.url));
export const files = [
  "plugin.json", "mcp_config.json", "README.md", "README.en.md", "CHANGELOG.md", "CHANGELOG.en.md", "LICENSE",
  "assets/logo.svg", "assets/console.html", "assets/monitor-card.html", "catalog/reverse-models.json", "rules/AGENTS.md", "scripts/codex-app-mcp.mjs",
  "scripts/antigravity-mcp.mjs", "scripts/lib/common.mjs", "scripts/lib/console.mjs", "scripts/lib/job-snapshots.mjs",
  "scripts/lib/session-hold.mjs", "scripts/lib/progress-estimator.mjs", "scripts/lib/live-images.mjs", "scripts/lib/monitor-card.mjs",
  "scripts/lib/user-input.mjs", "scripts/lib/codex-projects.mjs", "scripts/lib/history.mjs", "scripts/lib/drafts.mjs", "scripts/lib/live-trace.mjs",
  "scripts/lib/reverse-projects.mjs", "scripts/lib/reverse-transcript.mjs", "scripts/lib/reverse-models.mjs",
  "scripts/lib/reverse-client.mjs", "scripts/lib/registration.mjs", "sidecars/reverse/sidecar.json", "sidecars/reverse/main.mjs",
  "sidecars/live/sidecar.json", "sidecars/live/main.mjs", "sidecars/live/index.html",
  "examples/pm-codex-workflow.md", "examples/pm-codex-workflow.zh-CN.md",
];
const forbidden = /^(?:scripts\/(?:(?:pack-release|check-reverse-models)\.mjs$|install\.(?:ps1|sh)$|\.bridge-)|(?:tests|\.github|\.git|dist)\/|\.gitignore$)/;
const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const records = [];
  const directory = [];
  let offset = 0;
  for (const [name, source] of entries) {
    const filename = Buffer.from(name, "utf8");
    const compressed = deflateRawSync(source, { level: 9 });
    const header = Buffer.alloc(30);
    header.writeUInt32LE(LOCAL, 0);
    header.writeUInt16LE(20, 4);          // ZIP version 2.0
    header.writeUInt16LE(0x800, 6);       // UTF-8 names
    header.writeUInt16LE(8, 8);           // DEFLATE
    header.writeUInt16LE(0x21, 12);       // 1980-01-01 for reproducible timestamps
    header.writeUInt32LE(crc32(source), 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(source.length, 22);
    header.writeUInt16LE(filename.length, 26);
    records.push(header, filename, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    header.copy(central, 6, 4);            // Shared version, flags, sizes and name length
    central.writeUInt32LE(offset, 42);
    directory.push(central, filename);
    offset += header.length + filename.length + compressed.length;
  }
  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END, 0);
  end.writeUInt16LE(entries.size, 8);
  end.writeUInt16LE(entries.size, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...records, index, end]);
}

function checkReadme(name, body, entries, mediaBase) {
  const references = new Map([...body.matchAll(/^\s*\[([^\]]+)\]:\s*<?([^\s>]+)/gm)].map(([, id, url]) => [id, url]));
  const images = /!\[([^\]]*)\](?:\(\s*<?([^\s)>]+)|\[([^\]]*)\])|<img\b[^>]*?\bsrc\s*=\s*["']?([^\s"'>]+)/gi;
  for (const [, alt, inline, ref, src] of body.matchAll(images)) {
    const link = inline ?? src ?? references.get(ref || alt);
    assert(link && (/^https:\/\//i.test(link) || entries.has(path.posix.normalize(link))),
      "Missing README image in " + name + ": " + (link ?? ref));
    // Repository screenshots are hosted on GitHub, not shipped in the ZIP.
    // Check the matching source file offline. Badges need no network access.
    if (mediaBase && link.startsWith(mediaBase)) {
      const filename = decodeURIComponent(link.slice(mediaBase.length).split(/[?#]/, 1)[0]);
      assert(/^[^/\\:]+$/.test(filename) &&
        fs.lstatSync(path.join(root, "docs/media", filename), { throwIfNoEntry: false })?.isFile(),
        "Missing README image in " + name + ": " + link);
    }
  }
}

function checkVersions(entries, { name, displayName, version }) {
  const text = file => entries.get(file).toString("utf8");
  const consoleHtml = text("assets/console.html");
  assert(consoleHtml.includes(`<title>${displayName} v${version}</title>`), "Console title version mismatch");
  assert.equal(consoleHtml.match(/class="[^"]*\bversion\b[^"]*">\s*v([^<\s]+)/)?.[1], version, "Console badge version mismatch");
  for (const file of ["assets/console.html", "assets/monitor-card.html",
    "scripts/codex-app-mcp.mjs", "scripts/antigravity-mcp.mjs"]) {
    const info = text(file).match(/(?:appInfo:|serverInfo:|const SERVER_INFO =)\s*\{[^}]*\bversion:\s*"([^"]+)"/);
    assert.equal(info?.[1], version, "MCP version mismatch: " + file);
  }
  const archive = `${name}-${version}.zip`;
  let releaseDate;
  for (const suffix of [".md", ".en.md"]) {
    const readme = "README" + suffix;
    const body = text(readme);
    assert.equal(body.match(/^> .*?\bv(\d[\w.+-]*)/m)?.[1], version, "README version mismatch: " + readme);
    assert(body.includes("-Version v" + version) && body.includes("--version v" + version) &&
      body.includes(archive), "README release examples mismatch: " + readme);
    const log = "CHANGELOG" + suffix;
    const current = text(log).split(/^## /m, 2)[1] ?? "";
    const heading = current.match(/^\[([^\]]+)\] - (\d{4}-\d{2}-\d{2})\r?$/m);
    assert.equal(heading?.[1], version, "Changelog version mismatch: " + log);
    releaseDate ??= heading[2];
    assert.equal(heading[2], releaseDate, "Changelog release date mismatch: " + log);
    const asset = current.split("\n").find(line => line.includes(archive));
    assert(asset && new RegExp("\\b" + entries.size + "\\b").test(asset),
      "Changelog release asset or file count mismatch: " + log);
  }
}

// This reader checks the exact ZIP subset written above, including contiguous local
// records so an unindexed file cannot be hidden between the listed entries.
function checkZip(zip, entries) {
  const end = zip.length - 22;
  assert(end >= 0 && zip.readUInt32LE(end) === END, "Missing end of central directory");
  assert.equal(zip.readUInt32LE(end + 4), 0, "Unexpected disk number");
  assert.equal(zip.readUInt16LE(end + 20), 0, "Unexpected archive comment");
  const count = zip.readUInt16LE(end + 10);
  assert.equal(count, zip.readUInt16LE(end + 8));
  assert.equal(count, files.length, "Unexpected entry count");
  const start = zip.readUInt32LE(end + 16);
  assert.equal(start + zip.readUInt32LE(end + 12), end, "Invalid central directory size");

  let pos = start;
  let nextLocal = 0;
  const seen = new Set();
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(pos), CENTRAL, "Invalid central header");
    const nameSize = zip.readUInt16LE(pos + 28);
    const name = zip.toString("utf8", pos + 46, pos + 46 + nameSize);
    assert(!forbidden.test(name) && entries.has(name) && !seen.has(name), `Unexpected entry: ${name}`);
    seen.add(name);
    assert.equal(zip.readUInt16LE(pos + 8), 0x800, `Unexpected flags: ${name}`);
    assert.equal(zip.readUInt16LE(pos + 10), 8, `Unexpected compression: ${name}`);
    assert.equal(zip.readUInt32LE(pos + 30), 0, `Unexpected metadata: ${name}`);
    const local = zip.readUInt32LE(pos + 42);
    assert.equal(local, nextLocal, `Invalid local offset: ${name}`);
    assert.equal(zip.readUInt32LE(local), LOCAL, `Invalid local header: ${name}`);
    assert(zip.subarray(local + 4, local + 30).equals(zip.subarray(pos + 6, pos + 32)), `Header mismatch: ${name}`);
    const data = local + 30 + nameSize;
    assert.equal(zip.toString("utf8", local + 30, data), name, "Local filename mismatch");
    nextLocal = data + zip.readUInt32LE(pos + 20);
    assert(nextLocal <= start, `Invalid compressed length: ${name}`);
    const bytes = inflateRawSync(zip.subarray(data, nextLocal));
    assert.equal(bytes.length, zip.readUInt32LE(pos + 24), `Size mismatch: ${name}`);
    assert.equal(crc32(bytes), zip.readUInt32LE(pos + 16), `CRC mismatch: ${name}`);
    assert(bytes.equals(entries.get(name)), `Content mismatch: ${name}`);
    const body = bytes.toString("utf8");
    if (name.endsWith(".json")) JSON.parse(body);
    assert(!/[a-z]:[\\/]+users[\\/]+/i.test(body), "Local user path in " + name);
    for (const [id] of body.matchAll(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/ig)) {
      assert(/^01900000-0000-7000-8000-00000000000[123]$/.test(id), "Unexpected UUID in " + name);
    }
    pos += 46 + nameSize;
  }
  assert.equal(nextLocal, start, "Unexpected data before the central directory");
  assert.equal(pos, end, "Unexpected data after the central directory");
  for (const name of files) assert(seen.has(name), `Missing release file: ${name}`);
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const check = dryRun || args.includes("--check");
  if (args.some(arg => !["--check", "--dry-run"].includes(arg))) throw new Error("Usage: node scripts/pack-release.mjs [--check] [--dry-run]");
  const entries = new Map();
  for (const name of files) {
    const file = path.join(root, name);
    assert(!forbidden.test(name) && !name.includes("\\"), `Invalid release path: ${name}`);
    assert(path.relative(root, fs.realpathSync(file)) === path.normalize(name), `Unexpected symlink: ${name}`);
    entries.set(name, fs.readFileSync(file));
  }
  const manifest = JSON.parse(entries.get("plugin.json").toString("utf8"));
  const { name, version } = manifest;
  const mediaBase = check ? "https://raw.githubusercontent.com" + new URL(manifest.repository).pathname + "/main/docs/media/" : null;
  for (const file of ["README.md", "README.en.md"]) checkReadme(file, entries.get(file).toString("utf8"), entries, mediaBase);
  for (const part of [name, version]) {
    assert(typeof part === "string" && /^[a-z0-9][a-z0-9._+-]*$/i.test(part), "Invalid plugin name or version");
  }
  if (check) {
    const { displayName, description } = manifest;
    assert(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name), "Invalid Marketplace plugin name");
    for (const label of [name, displayName]) {
      assert(typeof label === "string" && label.trim() && !/^(antigravity|gemini|claude|cursor)/i.test(label.trim()),
        "Invalid Marketplace name: " + label);
    }
    assert(typeof description === "string" && [...description].length >= 120 && [...description].length <= 160,
      "Marketplace description must be 120-160 characters for this release");
    assert(entries.has(manifest.logo), "Missing plugin icon");
    const expected = ["scripts/lib", "examples"].flatMap(dir =>
      fs.readdirSync(path.join(root, dir)).filter(file => file.endsWith(dir === "examples" ? ".md" : ".mjs"))
        .map(file => dir + "/" + file));
    for (const name of expected) assert(entries.has(name), "Missing runtime file from release list: " + name);
    checkVersions(entries, manifest);
  }
  const zip = buildZip(entries);
  if (dryRun) {
    checkZip(zip, entries);
    console.log(`Verified ${name}-${version}.zip in memory (${entries.size} files, ${zip.length} bytes). No archive written.`);
    return;
  }
  const dist = path.join(root, "dist");
  fs.mkdirSync(dist, { recursive: true });
  assert(fs.lstatSync(dist).isDirectory(), "dist must be a local directory");
  const output = path.join(dist, `${name}-${version}.zip`);
  const temp = fs.mkdtempSync(path.join(dist, ".pack-"));
  const file = path.join(temp, "release.zip");
  try {
    fs.writeFileSync(file, zip);
    if (check) checkZip(fs.readFileSync(file), entries);
    fs.renameSync(file, output);
    if (check) checkZip(fs.readFileSync(output), entries);
  } finally {
    fs.rmSync(file, { force: true });
    fs.rmdirSync(temp);
  }
  console.log(`Built dist/${path.basename(output)} (${entries.size} files, ${zip.length} bytes).`);
  if (check) console.log("Verified ZIP directory, exclusions, decompression, CRC32, source contents, release versions, README images, JSON manifests and privacy checks.");
}

if (process.argv[1] && !path.relative(process.argv[1], fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (err) {
    console.error("Release packaging failed:", err.message);
    process.exitCode = 1;
  }
}
