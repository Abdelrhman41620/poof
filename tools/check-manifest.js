'use strict';
/**
 * Read the manifest Windows will actually use, out of a PE file.
 *
 * This exists because a build shipped with the wrong one. The stamp step wrote a manifest with
 * requireAdministrator into the exe, but it did not land in RT_MANIFEST id 1 - the one Windows
 * reads - so POOF kept Electron's own asInvoker manifest and ran as a normal user. Every
 * destructive action then failed silently on a real machine: remove a program, delete a file,
 * clean a sweep, restart. Nothing in CI caught it because a runner's account is already an
 * administrator, so asInvoker still runs with full rights there.
 *
 *   node tools/check-manifest.js build/win-unpacked/POOF.exe requireAdministrator
 *
 * Exits non-zero and says what it found when the level is not the one asked for.
 */
const fs = require('fs');

const RT_MANIFEST = 24;

function parse(file) {
  const b = fs.readFileSync(file);
  const pe = b.readUInt32LE(0x3c);
  if (b.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error('not a PE file: ' + file);
  const nsec = b.readUInt16LE(pe + 6);
  const optSize = b.readUInt16LE(pe + 20);
  const opt = pe + 24;
  const magic = b.readUInt16LE(opt);
  const dd = opt + (magic === 0x20b ? 112 : 96);
  const rsrcRva = b.readUInt32LE(dd + 2 * 8);
  const sec = opt + optSize;
  const sections = [];
  for (let i = 0; i < nsec; i++) {
    const o = sec + i * 40;
    sections.push({
      va: b.readUInt32LE(o + 12),
      vsize: b.readUInt32LE(o + 8),
      raw: b.readUInt32LE(o + 20),
      rawsize: b.readUInt32LE(o + 16)
    });
  }
  const off = (rva) => {
    for (const s of sections) {
      if (rva >= s.va && rva < s.va + Math.max(s.vsize, s.rawsize)) return s.raw + (rva - s.va);
    }
    return -1;
  };
  const base = off(rsrcRva);
  if (base < 0) throw new Error('no resource directory in ' + file);
  const list = (at) => {
    const named = b.readUInt16LE(at + 12);
    const ids = b.readUInt16LE(at + 14);
    const out = [];
    for (let i = 0; i < named + ids; i++) {
      const e = at + 16 + i * 8;
      out.push({ name: b.readUInt32LE(e), data: b.readUInt32LE(e + 4) });
    }
    return out;
  };
  const found = [];
  for (const t of list(base)) {
    // Type 24 is the manifest. A string-typed "manifest" resource is not one: Windows reads the
    // numeric type only, which is exactly how a stamped manifest went unnoticed.
    if ((t.name & 0x7fffffff) !== RT_MANIFEST) continue;
    for (const n of list(base + (t.data & 0x7fffffff))) {
      for (const l of list(base + (n.data & 0x7fffffff))) {
        const d = base + (l.data & 0x7fffffff);
        const rva = b.readUInt32LE(d);
        const size = b.readUInt32LE(d + 4);
        const start = off(rva);
        const text = b.toString('utf8', start, start + size);
        const m = /requestedExecutionLevel[^>]*level="([^"]+)"/.exec(text);
        found.push({ id: n.name & 0x7fffffff, lang: l.name & 0x7fffffff, size, level: m ? m[1] : '' });
      }
    }
  }
  const stringTyped = list(base).filter((t) => (t.name & 0x80000000) !== 0).length;
  return { manifests: found, stringTypedResources: stringTyped };
}

const file = process.argv[2];
const want = process.argv[3] || 'requireAdministrator';
if (!file) {
  console.error('usage: node tools/check-manifest.js <exe> [level]');
  process.exit(2);
}
let out;
try {
  out = parse(file);
} catch (e) {
  console.error('manifest check failed: ' + ((e && e.message) || e));
  process.exit(1);
}
const one = out.manifests.find((m) => m.id === 1);
console.log('manifests: ' + JSON.stringify(out.manifests));
if (!one) {
  console.error('no RT_MANIFEST id 1 in ' + file + ': Windows will run this exe with no manifest');
  process.exit(1);
}
if (one.level !== want) {
  console.error('the manifest Windows reads says ' + (one.level || '(none)') + ', not ' + want
    + ': POOF would run without the rights every removal needs');
  process.exit(1);
}
console.log('manifest ok: id 1, level ' + one.level);
