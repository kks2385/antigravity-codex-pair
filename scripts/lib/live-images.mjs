import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import childProcess from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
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

function mappedSource(root, jobId, id) {
  try {
    if (!validImageId(id)) return;
    const file = indexFile(root, jobId);
    if (!file) return;
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxIndexSize) return;
    const map = readJson(file);
    if (map?.job_id !== jobId || !map.files || !Object.hasOwn(map.files, id)) return;
    const source = map.files[id];
    if (typeof source !== "string") return;
    if (!map.snapshots || !Object.hasOwn(map.snapshots, id)) return { source };
    const snap = map.snapshots[id];
    if (snap?.file === source) return { source, snap };
  } catch { /* Missing, revoked, linked or malformed index. */ }
}

export function readMappedImage(root, jobId, id, verifyOnly) {
  const record = mappedSource(root, jobId, id);
  if (!record) return;
  if (record.snap) return readSnapshot(root, jobId, id, record.snap, verifyOnly);
  return openImage(jobId, record.source, undefined, id, verifyOnly);
}

function inside(base, file) {
  const rel = path.relative(base, file);
  return !!rel && !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
}

// fileView opens a *current workspace file*. A retained snapshot can authorize
// pixels, but can never authorize opening the path that used to contain them.
export function workspaceFileUri(root, cwd, value, expected) {
  try {
    if (!local(cwd) || !path.isAbsolute(cwd)) return;
    const file = localPath(value, cwd);
    if (!file || !inside(cwd, file)) return;
    const base = fs.realpathSync.native(cwd), real = fs.realpathSync.native(file);
    if (!local(real) || base === path.parse(base).root || path.relative(cwd, base) ||
        path.relative(file, real) || !inside(base, real)) return;
    const privateDir = path.join(root, "live-images");
    if (inside(privateDir, file) ||
        (fs.existsSync(privateDir) && inside(fs.realpathSync.native(privateDir), real))) return;
    const stat = fs.lstatSync(file, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n) return;
    if (expected && identity(expected.jobId, file, stat) !== expected.id) return;
    const uri = pathToFileURL(real).href;
    if (uri.length <= 8192) return uri;
  } catch { /* Deleted, inaccessible and redirected files have no open action. */ }
}

export function imageFileUri(root, jobId, id, cwd) {
  if (!cwd) return;
  const record = mappedSource(root, jobId, id);
  if (record) return workspaceFileUri(root, cwd, record.source, { jobId, id });
}

const thumbnailLimit = 180 * 1024;
const previewLimit = 640 * 1024;
const webImages = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const thumbnails = new Map(), pending = new Map();
const previews = new Map(), pendingPreviews = new Map();
const thumbSteps = [[480, 85]];
const macThumbSteps = [...thumbSteps, [480, "normal"]];
// A zero quality selects lossless PNG. Always sample from the verified original.
const previewSteps = [[1600, 0], [1440, 0], [1920, 92], [1600, 90], [1280, 85]];

// Walk marker segments up to the first scan. APP data can itself contain
// another JPEG (for example an EXIF thumbnail), including its own SOF.
export function jpegDimensions(bytes) {
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return;
  let pos = 2;
  while (pos < bytes.length) {
    if (bytes[pos++] !== 0xff) return;
    while (bytes[pos] === 0xff) pos++;
    const marker = bytes[pos++];
    if (!marker || marker === 0xd8 || marker === 0xd9 || marker === 0xda) return;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (pos + 2 > bytes.length) return;
    const length = bytes.readUInt16BE(pos);
    if (length < 2 || pos + length > bytes.length) return;
    // C4, C8 and CC are not frame headers.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 11 || length !== 8 + 3 * bytes[pos + 7]) return;
      const height = bytes.readUInt16BE(pos + 3), width = bytes.readUInt16BE(pos + 5);
      if (width && height) return { width, height };
      return;
    }
    pos += length;
  }
}

function pngDimensions(bytes) {
  if (bytes.length < 33 || !matchesFormat(bytes.subarray(0, 8), "image/png") ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString("latin1", 12, 16) !== "IHDR") return;
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (width && height) return { width, height };
}

// No filenames or task data are interpolated into the script. The child sees
// exactly the bytes read from the checked descriptor, even if a path moves.
function scaleWindows(steps, limit) {
  return String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$inputBytes = [IO.MemoryStream]::new()
[Console]::OpenStandardInput().CopyTo($inputBytes)
$inputBytes.Position = 0
$source = [Drawing.Image]::FromStream($inputBytes, $false, $false)
if (([long]$source.Width * $source.Height) -gt 67108864) { exit 1 }
$codec = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
foreach ($step in @(${steps.map(([edge, quality]) => `'${edge} ${quality}'`).join(", ")})) {
  $edge, $quality = [int[]]($step -split ' ')
  $ratio = [Math]::Min(1.0, $edge / [double][Math]::Max($source.Width, $source.Height))
  $w = [Math]::Max(1, [int]($source.Width * $ratio))
  $h = [Math]::Max(1, [int]($source.Height * $ratio))
  $bitmap = [Drawing.Bitmap]::new($w, $h)
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  $out = [IO.MemoryStream]::new()
  $options = $null
  try {
    if ($quality) { $graphics.Clear([Drawing.Color]::White) }
    $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::Half
    $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::HighQuality
    $graphics.CompositingQuality = [Drawing.Drawing2D.CompositingQuality]::HighQuality
    $graphics.DrawImage($source, 0, 0, $w, $h)
    if ($quality) {
      $options = [Drawing.Imaging.EncoderParameters]::new(1)
      $options.Param[0] = [Drawing.Imaging.EncoderParameter]::new([Drawing.Imaging.Encoder]::Quality, [long]$quality)
      $bitmap.Save($out, $codec, $options)
    } else {
      $bitmap.Save($out, [Drawing.Imaging.ImageFormat]::Png)
    }
    if ($out.Length -le ${limit}) {
      $out.WriteTo([Console]::OpenStandardOutput())
      break
    }
  } finally {
    if ($options) { $options.Dispose() }
    $out.Dispose()
    $graphics.Dispose()
    $bitmap.Dispose()
  }
}
$source.Dispose()
$inputBytes.Dispose()
`;
}

function convert(exe, args, input, timeout, maxBuffer) {
  return new Promise((resolve, reject) => {
    let inputError;
    const child = childProcess.execFile(exe, args, { cwd: path.dirname(exe), windowsHide: true, timeout,
      killSignal: "SIGKILL", maxBuffer, encoding: "buffer" }, (error, stdout) => {
      // On Windows the pipe can close with EOF before the timeout callback.
      if (error || inputError) reject(error || inputError);
      else resolve(stdout);
    });
    // sips reads a file. Closing its unused pipe sends no bytes and a closed
    // pipe cannot invalidate an otherwise successful file conversion.
    child.stdin?.on("error", error => { if (input !== undefined) inputError = error; });
    if (input === undefined) child.stdin?.end();
    else child.stdin?.end(input);
  });
}

async function scaleMac(bytes, contentType, steps, limit, timeout) {
  const ext = extForType.get(contentType);
  if (!ext) return;
  const deadline = Date.now() + timeout;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-pair-image-"));
  const input = path.join(dir, "source" + ext);
  const sips = args => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw Object.assign(new Error("Image processing timed out"), { code: "ETIMEDOUT" });
    // Only diagnostics and property queries use stdout/stderr. Image bytes go to --out.
    return convert("/usr/bin/sips", args, undefined, remaining, 1024 * 1024);
  };
  try {
    fs.writeFileSync(input, bytes, { flag: "wx", mode: 0o600 });
    let size;
    if (contentType === "image/png") size = pngDimensions(bytes);
    else if (contentType === "image/jpeg") size = jpegDimensions(bytes);
    else {
      const info = (await sips(["-g", "pixelWidth", "-g", "pixelHeight", input])).toString();
      size = { width: Number(info.match(/^\s*pixelWidth:\s*(\d+)/m)?.[1]),
        height: Number(info.match(/^\s*pixelHeight:\s*(\d+)/m)?.[1]) };
    }
    if (!size?.width || !size.height) return;
    const longest = Math.max(size.width, size.height);
    // -Z also enlarges small images. Re-encode those at their native size once per quality.
    const tried = new Set();
    for (const [edge, quality] of steps) {
      const target = Math.min(longest, edge);
      const format = quality ? "jpeg" : "png";
      const output = path.join(dir, target + "-" + quality + (quality ? ".jpg" : ".png"));
      if (tried.has(output)) continue;
      tried.add(output);
      // An oversized or unscaled thumbnail gets a second encoding from the
      // original with a named quality and an explicit long-axis constraint.
      const resize = quality === "normal" ? (size.width >= size.height ? "--resampleWidth" : "--resampleHeight") : "-Z";
      const dimensions = longest > target ? [resize, String(target)] : [];
      const options = quality ? ["-s", "formatOptions", String(quality)] : [];
      try {
        await sips([...dimensions, "-s", "format", format, ...options, input, "--out", output]);
      } catch (error) {
        if (!error.killed && typeof error.code === "number" && error.code > 0) continue;
        throw error;
      }
      const stat = fs.lstatSync(output, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!stat.isFile() || stat.nlink !== 1) return;
      if (!stat.size || stat.size > limit) continue;
      const body = fs.readFileSync(output);
      const actual = quality ? jpegDimensions(body) : pngDimensions(body);
      if (body.length === stat.size && actual && Math.max(actual.width, actual.height) === target) {
        return { contentType: "image/" + format, body };
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function scale({ body: bytes, contentType }, preview, platform = process.platform) {
  const limit = preview ? previewLimit : thumbnailLimit;
  // Both deadlines leave room for the card's 15 s JSON-RPC timeout on busy hosts.
  const timeout = preview ? 12000 : 10000;
  try {
    if (platform === "darwin") {
      // Exhausting the encodings is deterministic. Only a transient failure
      // below warrants asking the card to repeat the same work.
      return await scaleMac(bytes, contentType, preview ? previewSteps : macThumbSteps, limit, timeout);
    }
    if (platform !== "win32") return;
    const steps = preview ? previewSteps : thumbSteps;
    const maxBuffer = preview ? 1024 * 1024 : thumbnailLimit;
    const body = await convert(path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoLogo", "-NonInteractive", "-NoProfile", "-Command", scaleWindows(steps, limit)], bytes, timeout, maxBuffer);
    if (!body?.length || body.length > limit) return { retry: true };
    if (body.length <= 12) return;
    const header = body.subarray(0, 12);
    if (matchesFormat(header, "image/jpeg")) return { contentType: "image/jpeg", body };
    if (preview && matchesFormat(header, "image/png")) return { contentType: "image/png", body };
  } catch (error) {
    if (error?.killed || ["EAGAIN", "ETIMEDOUT"].includes(error?.code) ||
        (platform === "win32" && error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")) {
      return { retry: true };
    }
  }
}

// Only encoded bytes are shared. Every caller verifies its own view, event,
// private mapping and file again on a cache hit or after waiting for a decoder.
async function cardBytes(id, read, preview) {
  if (!validImageId(id)) return;
  const cache = preview ? previews : thumbnails;
  const work = preview ? pendingPreviews : pending;
  const hit = cache.get(id);
  if (hit) {
    if (!read(true)) return;
    cache.delete(id);
    cache.set(id, hit);
    return hit;
  }
  const existing = work.get(id);
  if (existing) {
    const image = await existing;
    return read(true) ? image : undefined;
  }
  const source = read(false);
  if (!source) return;
  if (!preview && source.body.length <= thumbnailLimit) return source;
  let image;
  if (preview && source.body.length <= previewLimit && webImages.has(source.contentType)) {
    image = { contentType: source.contentType, body: source.body, original: true };
  } else {
    if (!["win32", "darwin"].includes(process.platform)) return;
    if (work.size >= (preview ? 2 : 4)) return { retry: true };
    const task = scale(source, preview);
    work.set(id, task);
    image = await task.finally(() => work.delete(id));
    if (!read(true)) return;
    if (!image || image.retry) return image;
  }
  if (cache.size >= (preview ? 8 : 24)) cache.delete(cache.keys().next().value);
  cache.set(id, image);
  return image;
}

export const cardImage = (id, read) => cardBytes(id, read, false);
export const cardPreviewImage = (id, read) => cardBytes(id, read, true);
