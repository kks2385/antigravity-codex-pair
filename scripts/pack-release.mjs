#!/usr/bin/env node
// Build a portable, single-disk ZIP with no directory walk or host-specific metadata.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, inflateRawSync } from "node:zlib";

const root = fileURLToPath(new URL("../", import.meta.url));
const files = [
  "plugin.json", "mcp_config.json", "README.md", "README.zh-CN.md", "CHANGELOG.md", "LICENSE",
  "assets/logo.svg", "rules/AGENTS.md", "scripts/codex-app-mcp.mjs",
  "examples/pm-codex-workflow.md", "examples/pm-codex-workflow.zh-CN.md",
];
const forbidden = /^(?:scripts\/(?:pack-release\.mjs$|\.bridge-)|(?:tests|\.github|\.git|dist)\/|\.gitignore$)/;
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
    if (name === "plugin.json" || name === "mcp_config.json") JSON.parse(bytes.toString("utf8"));
    pos += 46 + nameSize;
  }
  assert.equal(nextLocal, start, "Unexpected data before the central directory");
  assert.equal(pos, end, "Unexpected data after the central directory");
  for (const name of files) assert(seen.has(name), `Missing release file: ${name}`);
}

function main() {
  const args = process.argv.slice(2);
  const check = args.length === 1 && args[0] === "--check";
  if (args.length && !check) throw new Error("Usage: node scripts/pack-release.mjs [--check]");
  const entries = new Map();
  for (const name of files) {
    const file = path.join(root, name);
    assert(!forbidden.test(name) && !name.includes("\\"), `Invalid release path: ${name}`);
    assert(path.relative(root, fs.realpathSync(file)) === path.normalize(name), `Unexpected symlink: ${name}`);
    entries.set(name, fs.readFileSync(file));
  }
  const { name, version } = JSON.parse(entries.get("plugin.json").toString("utf8"));
  for (const part of [name, version]) {
    assert(typeof part === "string" && /^[a-z0-9][a-z0-9._+-]*$/i.test(part), "Invalid plugin name or version");
  }
  const dist = path.join(root, "dist");
  fs.mkdirSync(dist, { recursive: true });
  assert(fs.lstatSync(dist).isDirectory(), "dist must be a local directory");
  const output = path.join(dist, `${name}-${version}.zip`);
  const zip = buildZip(entries);
  const temp = fs.mkdtempSync(path.join(dist, ".pack-"));
  const file = path.join(temp, "release.zip");
  try {
    fs.writeFileSync(file, zip);
    if (check) checkZip(fs.readFileSync(file), entries);
    fs.renameSync(file, output);
  } finally {
    fs.rmSync(file, { force: true });
    fs.rmdirSync(temp);
  }
  console.log(`Built dist/${path.basename(output)} (${entries.size} files, ${zip.length} bytes).`);
  if (check) console.log("Verified ZIP directory, exclusions, decompression, CRC32, source contents and both JSON manifests.");
}

try {
  main();
} catch (err) {
  console.error("Release packaging failed:", err.message);
  process.exitCode = 1;
}
