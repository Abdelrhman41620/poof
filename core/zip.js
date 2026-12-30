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

/**
 * Every entry with its bytes, without writing anything. The app update installs file by file -
 * a file it already has is linked, not written - so it needs the archive's contents, not a tree.
 */
function read(zipFile) {
  const buf = fs.readFileSync(zipFile);
  const list = entries(buf);
  const out = [];
  let total = 0;
  for (const e of list) {
    if (/\/$/.test(e.name)) continue;
    total += e.size || 0;
    if (total > MAX_TOTAL) throw new Error('the archive is larger than an app update should be');
    out.push({ name: e.name, size: e.size, data: dataFor(buf, e) });
  }
  return out;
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

/* A stored-entry writer. The updater only ever reads zips, but the tests have to build one on a
 * machine with no zip tool and no PowerShell, and a tree that is written and then read by the same
 * code is the only way to test the reader against something real. */
let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[i] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

function create(dir, zipFile) {
  const files = [];
  const walk = (d, prefix) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      const name = prefix ? prefix + '/' + e.name : e.name;
      if (e.isDirectory()) walk(full, name);
      else if (e.isFile()) files.push({ name, data: fs.readFileSync(full) });
    }
  };
  walk(dir, '');
  files.sort((a, b) => (a.name < b.name ? -1 : 1));

  const locals = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const crc = crc32(f.data);
    // Deflated when that is actually smaller: the update payload is text, and the download is
    // the thing this exists to keep small. A file that does not shrink is stored as it is.
    const deflated = zlib.deflateRawSync(f.data, { level: 9 });
    const useDeflate = deflated.length < f.data.length;
    const body = useDeflate ? deflated : f.data;
    const method = useDeflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(0, 12);
    cen.writeUInt16LE(0, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(f.data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt16LE(0, 30);
    cen.writeUInt16LE(0, 32);
    cen.writeUInt16LE(0, 34);
    cen.writeUInt16LE(0, 36);
    cen.writeUInt32LE(0, 38);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);

    offset += 30 + name.length + body.length;
  }
  const cenBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cenBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  fs.writeFileSync(zipFile, Buffer.concat([...locals, cenBuf, end]));
  return { files: files.length, bytes: offset + cenBuf.length + 22 };
}

module.exports = { entries, extract, target, create, read };
