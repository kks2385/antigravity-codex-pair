import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { readJson, removeFile, updateJsonFile } from "./common.mjs";

const formats = new Map([
  [".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"],
  [".webp", "image/webp"], [".gif", "image/gif"], [".bmp", "image/bmp"],
]);
const maxSize = 16 * 1024 * 1024;
const maxIndexSize = 4 * 1024 * 1024;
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

function openImage(jobId, value, cwd, expectedId, maxBytes = maxSize) {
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
      if (!expectedId) return { image_id, file };
      // The inline MCP transport has a smaller budget than the Live sidecar.
      if (stat.size > maxBytes) return { too_large_for_inline: true };
      // A bounded read from the checked descriptor avoids path substitution
      // and cannot allocate beyond the limit, even if another writer appends.
      const body = Buffer.alloc(Number(stat.size));
      let pos = 0;
      while (pos < body.length) {
        const n = fs.readSync(fd, body, pos, body.length - pos, pos);
        if (!n) return;
        pos += n;
      }
      if (same() && matchesFormat(body.subarray(0, 12), contentType)) return { contentType, body };
    } finally { fs.closeSync(fd); }
  } catch { /* No filesystem diagnostics or paths in API responses. */ }
}

export function imageFromView(jobId, item, cwd) {
  if (item?.type === "imageView" || item?.type === "ImageView") return openImage(jobId, item.path, cwd);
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
}

export function saveImageMap(root, jobId, images) {
  try {
    if (!images.length) { forgetImageMap(root, jobId); return true; }
    const file = indexFile(root, jobId, true);
    if (!file) return false;
    const files = Object.fromEntries(images.map(i => [i.image_id, i.file]));
    updateJsonFile(file, () => ({ job_id: jobId, files }));
    return true;
  } catch { return false; }
}

export function readMappedImage(root, jobId, id, maxBytes) {
  try {
    if (!validImageId(id)) return;
    const file = indexFile(root, jobId);
    if (!file) return;
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxIndexSize) return;
    const map = readJson(file);
    if (map?.job_id !== jobId || !map.files || !Object.hasOwn(map.files, id)) return;
    return openImage(jobId, map.files[id], undefined, id, maxBytes);
  } catch { /* Missing, revoked, linked or malformed index. */ }
}
