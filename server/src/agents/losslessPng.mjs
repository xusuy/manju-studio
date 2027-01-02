// Runs only in a short-lived child process. Neither the web server nor the
// Feishu worker should spend CPU inflating, filtering or verifying PNGs.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

const MiB = 1024 * 1024;
const signature = Buffer.from('89504e470d0a1a0a', 'hex');

function readPng(source) {
  if (!source.subarray(0, 8).equals(signature)) throw Error('signature');
  let start, end, finished = false;
  const parts = [];
  for (let pos = 8, count = 0; pos < source.length;) {
    const next = pos + 12 + source.readUInt32BE(pos);
    if (++count > 8192 || next > source.length || finished ||
        crc32(source.subarray(pos + 4, next - 4)) !== source.readUInt32BE(next - 4)) throw Error('chunk');
    const type = source.toString('latin1', pos + 4, pos + 8);
    if (pos === 8 && (type !== 'IHDR' || next !== 33)) throw Error('header');
    if (type === 'IDAT') {
      if (end !== undefined && end !== pos) throw Error('split data');
      start ??= pos;
      end = next;
      parts.push(source.subarray(pos + 8, next - 4));
    } else if (type === 'IEND') {
      if (next !== pos + 12) throw Error('end');
      finished = true;
    } else if (pos !== 8 && !['PLTE','tRNS','gAMA','cHRM','sRGB','iCCP','sBIT','pHYs',
      'bKGD','hIST','tIME','tEXt','zTXt','iTXt','eXIf','sPLT','cICP','mDCV','cLLI'].includes(type)) {
      // Includes animated PNG, signed provenance and unknown unsafe chunks.
      throw Error('unsupported');
    }
    pos = next;
  }
  const width = source.readUInt32BE(16), height = source.readUInt32BE(20);
  const channels = [1,0,3,1,2,0,4][source[25]];
  const depth = source[24];
  if (!finished || !parts.length || !width || !height || !channels ||
      ![8,16].includes(depth) || (source[25] === 3 && depth !== 8) ||
      source[26] || source[27] || source[28]) throw Error('layout');
  const bpp = channels * depth / 8, stride = 1 + width * bpp;
  const size = stride * height;
  if (size > 48 * MiB) throw Error('pixel budget');
  const pixels = inflateSync(Buffer.concat(parts), { maxOutputLength: size });
  if (pixels.length !== size) throw Error('length');
  for (let r = 0; r < size; r += stride) {
    const filter = pixels[r];
    if (filter > 4) throw Error('filter');
    if (!filter) continue;
    pixels[r] = 0;
    for (let i = r + 1; i < r + stride; i++) {
      const left = i > r + bpp ? pixels[i - bpp] : 0;
      const above = r ? pixels[i - stride] : 0;
      const corner = r && i > r + bpp ? pixels[i - stride - bpp] : 0;
      pixels[i] += filter === 1 ? left : filter === 2 ? above :
        filter === 3 ? (left + above) >>> 1 : paeth(left, above, corner);
    }
  }
  return { pixels, bpp, stride, prefix:source.subarray(0, start), suffix:source.subarray(end) };
}

function paeth(a, b, c) {
  const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function repack({ pixels, bpp, stride, prefix, suffix }) {
  const filtered = Buffer.allocUnsafe(pixels.length);
  for (let r = 0; r < pixels.length; r += stride) {
    filtered[r] = 4;
    for (let i = r + 1; i < r + stride; i++) {
      const left = i > r + bpp ? pixels[i - bpp] : 0;
      const above = r ? pixels[i - stride] : 0;
      const corner = r && i > r + bpp ? pixels[i - stride - bpp] : 0;
      filtered[i] = pixels[i] - paeth(left, above, corner);
    }
  }
  const data = deflateSync(filtered, { level:9 });
  const chunk = Buffer.allocUnsafe(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write('IDAT', 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return Buffer.concat([prefix, chunk, suffix]);
}

function verified(original, bytes) {
  const decoded = readPng(bytes);
  return original.prefix.equals(decoded.prefix) && original.suffix.equals(decoded.suffix) &&
    original.pixels.equals(decoded.pixels);
}

function cacheCopy(dir, target, bytes) {
  fs.mkdirSync(dir, { recursive:true });
  const entries = fs.readdirSync(dir);
  if (entries.length >= 512) return;
  let total = bytes.length;
  for (const name of entries) {
    total += fs.lstatSync(path.join(dir, name)).size;
    if (total > 512 * MiB) return;
  }
  const temp = target + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(temp, bytes, { flag:'wx', mode:0o600 });
  fs.renameSync(temp, target);
}

function optimize(source, dir) {
  const original = readPng(source);
  const target = path.join(dir, createHash('sha256').update(source).digest('hex') + '.png');
  try {
    const stat = fs.lstatSync(target);
    if (stat.isFile() && stat.size < source.length) {
      const bytes = fs.readFileSync(target);
      if (verified(original, bytes)) return { bytes, hit:true };
    }
  } catch { /* Missing or invalid cache. Always derive the copy from the source. */ }
  const bytes = repack(original);
  if (bytes.length >= source.length || !verified(original, bytes)) return;
  try { cacheCopy(dir, target, bytes); } catch { /* Disk errors cannot change the request. */ }
  return { bytes, hit:false };
}

try {
  const result = optimize(fs.readFileSync(0), process.argv[2]);
  if (result) {
    process.stdout.write(result.bytes);
    if (result.hit) process.stderr.write('hit');
  }
} catch {
  // No bytes on stdout means keep the original. Never log image contents.
  process.exitCode = 1;
}
