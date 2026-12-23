'use strict';
/**
 * A small ZIP reader, because the app update ships as a zip and Node has no unzipper.
 *
 * It reads the central directory (the only place the real sizes live), supports stored and
 * deflated entries, and refuses anything that would land outside the target folder. No
 * symlinks, no zip bombs beyond a hard cap, no dependencies.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const MAX_TOTAL = 512 * 1024 * 1024;
const MAX_ENTRY = 64 * 1024 * 1024;

function readUInt64(buf, off) {
  const lo = buf.readUInt32LE(off);
  const hi = buf.readUInt32LE(off + 4);
  return hi * 0x100000000 + lo;
}

/** Every entry in the archive: name, sizes, method, and where its data starts. */
function entries(buf) {
  // End of central directory: search backwards for the signature.
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error('not a zip: no end of central directory');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  if (off === 0xffffffff) {
    // Zip64: the locator sits just before the EOCD.
    const loc = eocd - 20;
    if (loc < 0 || buf.readUInt32LE(loc) !== 0x07064b50) throw new Error('not a zip: bad zip64 locator');
    const z64 = readUInt64(buf, loc + 8);
    if (buf.readUInt32LE(z64) !== 0x06064b50) throw new Error('not a zip: bad zip64 record');
    off = readUInt64(buf, z64 + 48);
  }
  const out = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('not a zip: bad central directory entry');
    const flags = buf.readUInt16LE(off + 8);
    const method = buf.readUInt16LE(off + 10);
    let compSize = buf.readUInt32LE(off + 20);
    let size = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    let localOff = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString('utf8');
    // Zip64 extra field, when the 32-bit fields are saturated.
    if (size === 0xffffffff || compSize === 0xffffffff || localOff === 0xffffffff) {
      let e = off + 46 + nameLen;
      const end = e + extraLen;
      while (e + 4 <= end) {
        const id = buf.readUInt16LE(e);
        const len = buf.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let p = e + 4;
          if (size === 0xffffffff) { size = readUInt64(buf, p); p += 8; }
          if (compSize === 0xffffffff) { compSize = readUInt64(buf, p); p += 8; }
          if (localOff === 0xffffffff) { localOff = readUInt64(buf, p); p += 8; }
          break;
        }
        e += 4 + len;
      }
    }
    if (flags & 0x1) throw new Error('the archive is encrypted');
    out.push({ name, method, compSize, size, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function dataFor(buf, e) {
  const lo = e.localOff;
  if (buf.readUInt32LE(lo) !== 0x04034b50) throw new Error('not a zip: bad local header for ' + e.name);
  const nameLen = buf.readUInt16LE(lo + 26);
  const extraLen = buf.readUInt16LE(lo + 28);
  const start = lo + 30 + nameLen + extraLen;
  const raw = buf.slice(start, start + e.compSize);
  if (e.method === 0) return raw;
  // maxOutputLength stops a deflated entry that claims a small size but expands without end.
  if (e.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: MAX_ENTRY });
  throw new Error('unsupported compression in ' + e.name);
}

/** Safe destination: never outside root, never an absolute or drive-qualified name. */
function target(root, name) {
  const clean = String(name).replace(/\\/g, '/');
  if (!clean || clean.startsWith('/') || /^[a-zA-Z]:/.test(clean)) throw new Error('unsafe path in the archive: ' + name);
  const parts = clean.split('/').filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..')) throw new Error('unsafe path in the archive: ' + name);
  const full = path.join(root, ...parts);
  const rel = path.relative(root, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('unsafe path in the archive: ' + name);
  return full;
}

/** Unpack every entry under root. Returns what it wrote, for the report. */
function extract(zipFile, root) {
  const buf = fs.readFileSync(zipFile);
  const list = entries(buf);
  const written = [];
  let total = 0;
  for (const e of list) {
    if (/\/$/.test(e.name)) continue;
    total += e.size || 0;
    if (total > MAX_TOTAL) throw new Error('the archive is larger than an app update should be');
    const full = target(root, e.name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, dataFor(buf, e));
    written.push(full);
  }
  return { files: written, bytes: total };
}

module.exports = { entries, extract, target };
