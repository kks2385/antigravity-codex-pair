import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import childProcess from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { readJson, removeFile, updateJsonFile } from "./common.mjs";

const formats = new Map([
  [".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"],
  [".webp", "image/webp"], [".gif", "image/gif"], [".bmp", "image/bmp"],
]);
const extForType = new Map([
  ["image/png", ".png"], ["image/jpeg", ".jpg"], ["image/gif", ".gif"],
  ["image/webp", ".webp"], ["image/bmp", ".bmp"],
]);
const maxSize = 16 * 1024 * 1024;
const maxIndexSize = 4 * 1024 * 1024;
export const defaultSnapshotBudget = 48 * 1024 * 1024;
export const validImageId = id => typeof id === "string" && /^[\w-]{43}$/.test(id);
const local = name => typeof name === "string" && name.length > 0 && name.length <= 4096 &&
  !/[\x00-\x1f\x7f]|^[\\/]{2}|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(name) &&
  !name.replace(/^[a-z]:[\\/]/i, "").includes(":");

function localPath(value, cwd) {
  if (typeof value !== "string" || value.length > 16384) return;
  if (/^file:/i.test(value)) {
    if (!/^file:\/\/\/(?![\\/])/i.test(value) || /[?#\\]/.test(value) ||
        /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(decodeURIComponent(value))) return;
    const url = new URL(value);
    if (url.host) return;
    value = fileURLToPath(url);
  }
  if (!local(value)) return;
  if (!path.isAbsolute(value)) {
    if (!local(cwd) || !path.isAbsolute(cwd)) return;
    value = path.resolve(cwd, value);
  }
  if (!local(value) || (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(value))) return;
  return path.normalize(value);
}

function matchesFormat(header, type) {
  const sig = header.toString("hex");
  switch (type) {
    case "image/png": return sig.startsWith("89504e470d0a1a0a");
    case "image/jpeg": return sig.startsWith("ffd8ff");
    case "image/gif": return /^GIF8[79]a/.test(header.toString("latin1"));
    case "image/webp": return sig.startsWith("52494646") && sig.slice(16, 24) === "57454250";
    case "image/bmp": return sig.startsWith("424d");
    default: return false;
  }
}

// The job-scoped ID binds the public event to the exact file observed at
// registration. A moved, overwritten or replaced file requires a new view.
function identity(jobId, file, stat) {
  if (!stat.isFile() || stat.nlink !== 1n || stat.size < 12n || stat.size > maxSize) return;
  return createHash("sha256").update(JSON.stringify([jobId, file, ...[
    stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs,
  ].map(String)])).digest("base64url");
}

function readFd(fd, size) {
  const body = Buffer.alloc(Number(size));
  let pos = 0;
  while (pos < body.length) {
    const n = fs.readSync(fd, body, pos, body.length - pos, pos);
    if (!n) return;
    pos += n;
  }
  return body;
}

function snapshotDir(root, jobId, create = false) {
  if (!root || typeof jobId !== "string" || !/^[\w-]{1,128}$/.test(jobId)) return;
  const base = path.join(root, "live-images");
  if (create) fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(base).isDirectory()) return;
  const dir = path.join(base, jobId);
  if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(dir).isDirectory()) return dir;
}

function writeSnapshot(root, jobId, image_id, contentType, body, file) {
  const ext = extForType.get(contentType);
  if (!ext || !validImageId(image_id)) return;
  try {
    const dir = snapshotDir(root, jobId, true);
    if (!dir) return;
    const target = path.join(dir, image_id + ext);
    const sha256 = createHash("sha256").update(body).digest("hex");
    if (!fs.existsSync(target)) {
      const tmp = path.join(dir, `.${image_id}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
      fs.writeFileSync(tmp, body, { flag: "wx", mode: 0o600 });
      try {
        fs.renameSync(tmp, target);
      } catch (err) {
        removeFile(tmp);
        if (!fs.existsSync(target)) throw err;
      }
    }
    return { ext, sha256, size: body.length, file };
  } catch { /* Fall back to TOCTOU-checked live path when snapshot storage is unavailable. */ }
}

function readSnapshot(root, jobId, id, snap, verifyOnly) {
  try {
    if (!snap || typeof snap.ext !== "string" || typeof snap.sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(snap.sha256)) return;
    const contentType = formats.get(snap.ext);
    if (!contentType) return;
    const dir = snapshotDir(root, jobId, false);
    if (!dir) return;
    const target = path.join(dir, id + snap.ext);
    const stat = fs.lstatSync(target, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || stat.size < 12n || stat.size > maxSize) return;
    const real = fs.realpathSync.native(target);
    if (!local(real) || path.relative(target, real)) return;
    const fd = fs.openSync(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const fstat = fs.fstatSync(fd, { bigint: true });
      if (!fstat.isFile() || fstat.nlink !== 1n || fstat.size !== stat.size || fstat.ino !== stat.ino) return;
      const body = readFd(fd, stat.size);
      if (!body || !matchesFormat(body.subarray(0, 12), contentType)) return;
      if (createHash("sha256").update(body).digest("hex") !== snap.sha256) return;
      return verifyOnly ? { contentType } : { contentType, body };
    } finally { fs.closeSync(fd); }
  } catch { /* Missing, tampered or linked snapshot fails closed. */ }
}

function openImage(jobId, value, cwd, expectedId, verifyOnly, snapshotOptions) {
  try {
    const file = localPath(value, cwd);
    if (!file) return;
    const contentType = formats.get(path.extname(file).toLowerCase());
    if (!contentType) return;
    const stat = fs.lstatSync(file, { bigint: true });
    const image_id = identity(jobId, file, stat);
    if (!image_id || (expectedId && image_id !== expectedId)) return;
    const real = fs.realpathSync.native(file);
    if (!local(real) || path.relative(file, real) || formats.get(path.extname(real).toLowerCase()) !== contentType) return;
    const fd = fs.openSync(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const same = () => identity(jobId, file, fs.fstatSync(fd, { bigint: true })) === image_id;
      if (!same()) return;
      const header = Buffer.alloc(12);
      if (fs.readSync(fd, header, 0, 12, 0) !== 12 || !matchesFormat(header, contentType)) return;
      if (!expectedId) {
        const prior = snapshotOptions?.prior;
        if (prior) {
          if (prior.image_id === image_id) return prior;
          return { image_id, file };
        }
        const budget = snapshotOptions?.remainingBudget ?? 0;
        if (snapshotOptions?.root && Number(stat.size) <= budget) {
          const body = readFd(fd, stat.size);
          if (body && same() && matchesFormat(body.subarray(0, 12), contentType)) {
            const snapshot = writeSnapshot(snapshotOptions.root, jobId, image_id, contentType, body, file);
            if (snapshot) return { image_id, file, snapshot };
          }
        }
        return { image_id, file };
      }
      if (verifyOnly) return same() ? { contentType } : undefined;
      // A bounded read from the checked descriptor avoids path substitution
      // and cannot allocate beyond the limit, even if another writer appends.
      const body = readFd(fd, stat.size);
      if (body && same() && matchesFormat(body.subarray(0, 12), contentType)) return { contentType, body };
    } finally { fs.closeSync(fd); }
  } catch { /* No filesystem diagnostics or paths in API responses. */ }
}

export function imageFromView(jobId, item, cwd, snapshotOptions) {
  if (item?.type === "imageView" || item?.type === "ImageView") return openImage(jobId, item.path, cwd, undefined, false, snapshotOptions);
}

function indexFile(root, jobId, create = false) {
  if (typeof jobId !== "string" || !/^[\w-]{1,128}$/.test(jobId)) return;
  const dir = path.join(root, "live-images");
  if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(dir).isDirectory()) return path.join(dir, jobId + ".json");
}

export function forgetImageMap(root, jobId) {
  try {
    const file = indexFile(root, jobId);
    if (file) removeFile(file);
  } catch { /* A missing trace already revokes access. */ }
  try {
    const dir = snapshotDir(root, jobId, false);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  } catch { /* Missing or already removed snapshot directory. */ }
}

export function saveImageMap(root, jobId, images) {
  try {
    if (!images.length) { forgetImageMap(root, jobId); return true; }
    const file = indexFile(root, jobId, true);
    if (!file) return false;
    const files = Object.fromEntries(images.map(i => [i.image_id, i.file]));
    const snapshots = {};
    const keepFiles = new Set();
    for (const i of images) {
      if (i.snapshot) {
        snapshots[i.image_id] = i.snapshot;
        keepFiles.add(i.image_id + i.snapshot.ext);
      }
    }
    const payload = Object.keys(snapshots).length ? { job_id: jobId, files, snapshots } : { job_id: jobId, files };
    updateJsonFile(file, () => payload);
    try {
      const dir = snapshotDir(root, jobId, false);
      if (dir) {
        if (!keepFiles.size) fs.rmSync(dir, { recursive: true, force: true });
        else {
          for (const entry of fs.readdirSync(dir)) {
            if (!keepFiles.has(entry)) removeFile(path.join(dir, entry));
          }
        }
      }
    } catch { /* Best-effort orphan snapshot cleanup. */ }
    return true;
  } catch { return false; }
}

export function readMappedImage(root, jobId, id, verifyOnly) {
  try {
    if (!validImageId(id)) return;
    const file = indexFile(root, jobId);
    if (!file) return;
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxIndexSize) return;
    const map = readJson(file);
    if (map?.job_id !== jobId || !map.files || !Object.hasOwn(map.files, id)) return;
    if (map.snapshots && Object.hasOwn(map.snapshots, id)) {
      const snap = map.snapshots[id];
      if (snap?.file !== map.files[id]) return;
      return readSnapshot(root, jobId, id, snap, verifyOnly);
    }
    return openImage(jobId, map.files[id], undefined, id, verifyOnly);
  } catch { /* Missing, revoked, linked or malformed index. */ }
}

const thumbnailLimit = 180 * 1024;
const inlineLimit = 512 * 1024;
const thumbnails = new Map(), pending = new Map();

// No filenames or task data are interpolated into the script. The child sees
// exactly the bytes read from the checked descriptor, even if a path moves.
const scaleWindows = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$inputBytes = [IO.MemoryStream]::new()
[Console]::OpenStandardInput().CopyTo($inputBytes)
$inputBytes.Position = 0
$source = [Drawing.Image]::FromStream($inputBytes, $false, $false)
if (([long]$source.Width * $source.Height) -gt 67108864) { exit 1 }
$ratio = [Math]::Min(1.0, 480.0 / [Math]::Max($source.Width, $source.Height))
$w = [Math]::Max(1, [int]($source.Width * $ratio))
$h = [Math]::Max(1, [int]($source.Height * $ratio))
$bitmap = [Drawing.Bitmap]::new($w, $h)
$graphics = [Drawing.Graphics]::FromImage($bitmap)
$graphics.Clear([Drawing.Color]::White)
$graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$graphics.DrawImage($source, 0, 0, $w, $h)
$codec = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
$options = [Drawing.Imaging.EncoderParameters]::new(1)
$options.Param[0] = [Drawing.Imaging.EncoderParameter]::new([Drawing.Imaging.Encoder]::Quality, [long]85)
$out = [IO.MemoryStream]::new()
$bitmap.Save($out, $codec, $options)
$out.WriteTo([Console]::OpenStandardOutput())
`;

function convert(exe, args, input) {
  return new Promise((resolve, reject) => {
    let inputError;
    const child = childProcess.execFile(exe, args, { cwd: path.dirname(exe), windowsHide: true, timeout: 3000,
      killSignal: "SIGKILL", maxBuffer: thumbnailLimit, encoding: "buffer" }, (error, stdout) => {
      // On Windows the pipe can close with EOF before the timeout callback.
      // Prefer the process result so a busy decoder still gets its one retry.
      if (error || inputError) reject(error || inputError);
      else resolve(stdout);
    });
    child.stdin?.on("error", error => { inputError = error; });
    child.stdin?.end(input);
  });
}

async function scaleMac(bytes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-pair-thumb-"));
  const input = path.join(dir, "source"), output = path.join(dir, "preview.jpg");
  try {
    fs.writeFileSync(input, bytes, { flag: "wx", mode: 0o600 });
    await convert("/usr/bin/sips", ["-s", "format", "jpeg", "-s", "formatOptions", "85",
      "-Z", "480", input, "--out", output]);
    const stat = fs.lstatSync(output);
    if (stat.isFile() && stat.nlink === 1 && stat.size <= thumbnailLimit) return fs.readFileSync(output);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function thumbnail(bytes) {
  try {
    const body = process.platform === "win32" ?
      await convert(path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
        ["-NoLogo", "-NonInteractive", "-NoProfile", "-Command", scaleWindows], bytes) :
      await scaleMac(bytes);
    if (body?.length > 12 && body.length <= thumbnailLimit && matchesFormat(body.subarray(0, 12), "image/jpeg")) {
      return { contentType: "image/jpeg", body };
    }
  } catch (error) {
    // A busy machine can delay starting the native decoder. Distinguish this
    // from an unsupported format, unavailable tool or revoked source.
    if (bytes.length > inlineLimit && (error?.killed || ["EAGAIN", "ETIMEDOUT"].includes(error?.code))) {
      return { retry: true };
    }
  }
}

// An ID is a cache key, never authorization. Each caller verifies its own
// live view, event, mapping, file identity and signature again after any wait.
export async function cardImage(id, read) {
  if (!validImageId(id)) return;
  if (thumbnails.has(id)) return read(true) ? thumbnails.get(id) : undefined;
  const existing = pending.get(id);
  if (existing) {
    const scaled = await existing;
    if (scaled) return read(true) ? scaled : undefined;
  }
  const image = read(false);
  if (!image || image.body.length <= thumbnailLimit) return image;
  if (!existing && ["win32", "darwin"].includes(process.platform)) {
    if (pending.size >= 4) return image.body.length <= inlineLimit ? image : { retry: true };
    const work = thumbnail(image.body);
    pending.set(id, work);
    const scaled = await work.finally(() => pending.delete(id));
    if (!read(true)) return;
    if (scaled?.retry) return scaled;
    if (scaled) {
      if (thumbnails.size >= 24) thumbnails.delete(thumbnails.keys().next().value);
      thumbnails.set(id, scaled);
      return scaled;
    }
  }
  if (image.body.length <= inlineLimit) return image;
}
