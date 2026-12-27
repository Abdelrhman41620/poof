'use strict';
/**
 * Put POOF's own manifest into the exe, where Windows will actually read it.
 *
 * Windows reads the manifest at RT_MANIFEST (type 24), id 1, and nothing else. The build used to
 * hand the file to resedit-cli as `--raw manifest,1,...`, which did not replace that resource: the
 * exe kept Electron's own asInvoker manifest, so POOF ran without administrator rights on a real
 * machine and every removal failed in silence. The version stamp and the icon were fine, which is
 * why the build looked right.
 *
 * So the manifest is written here, in place, into the existing resource. The new one has to fit:
 * Electron's is 1425 bytes and POOF's is about 1050, so it does. If a future manifest outgrows the
 * slot this fails loudly instead of shipping a build that cannot elevate.
 *
 *   node tools/stamp-manifest.js build/win-unpacked/POOF.exe app.manifest
 */
const fs = require('fs');

const RT_MANIFEST = 24;

function sections(b) {
  const pe = b.readUInt32LE(0x3c);
  if (b.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error('not a PE file');
  const nsec = b.readUInt16LE(pe + 6);
  const optSize = b.readUInt16LE(pe + 20);
  const opt = pe + 24;
  const magic = b.readUInt16LE(opt);
  const dd = opt + (magic === 0x20b ? 112 : 96);
  const rsrcRva = b.readUInt32LE(dd + 2 * 8);
  const sec = opt + optSize;
  const out = [];
  for (let i = 0; i < nsec; i++) {
    const o = sec + i * 40;
    out.push({
      va: b.readUInt32LE(o + 12),
      vsize: b.readUInt32LE(o + 8),
      raw: b.readUInt32LE(o + 20),
      rawsize: b.readUInt32LE(o + 16)
    });
  }
  return { sections: out, rsrcRva };
}

function locate(b) {
  const { sections: list, rsrcRva } = sections(b);
  const off = (rva) => {
    for (const s of list) {
      if (rva >= s.va && rva < s.va + Math.max(s.vsize, s.rawsize)) return s.raw + (rva - s.va);
    }
    return -1;
  };
  const base = off(rsrcRva);
  if (base < 0) throw new Error('no resource directory');
  const entries = (at) => {
    const named = b.readUInt16LE(at + 12);
    const ids = b.readUInt16LE(at + 14);
    const out = [];
    for (let i = 0; i < named + ids; i++) {
      const e = at + 16 + i * 8;
      out.push({ name: b.readUInt32LE(e), data: b.readUInt32LE(e + 4), entry: e });
    }
    return out;
  };
  for (const t of entries(base)) {
    if ((t.name & 0x7fffffff) !== RT_MANIFEST || (t.name & 0x80000000)) continue;
    for (const n of entries(base + (t.data & 0x7fffffff))) {
      if ((n.name & 0x7fffffff) !== 1) continue;
      for (const l of entries(base + (n.data & 0x7fffffff))) {
        const d = base + (l.data & 0x7fffffff);
        const rva = b.readUInt32LE(d);
        const size = b.readUInt32LE(d + 4);
        const start = off(rva);
        if (start < 0) continue;
        return { dataEntry: d, start, size };
      }
    }
  }
  throw new Error('no RT_MANIFEST id 1 to replace');
}

const exe = process.argv[2];
const manifestFile = process.argv[3] || 'app.manifest';
if (!exe) {
  console.error('usage: node tools/stamp-manifest.js <exe> [manifest]');
  process.exit(2);
}
const manifest = Buffer.from(fs.readFileSync(manifestFile, 'utf8').replace(/\r\n/g, '\n'), 'utf8');
const b = fs.readFileSync(exe);
const slot = locate(b);
if (manifest.length > slot.size) {
  console.error('the manifest is ' + manifest.length + ' bytes and the slot is ' + slot.size
    + ': it would have to move, and this tool only replaces in place');
  process.exit(1);
}
manifest.copy(b, slot.start);
b.fill(0, slot.start + manifest.length, slot.start + slot.size);
b.writeUInt32LE(manifest.length, slot.dataEntry + 4);
fs.writeFileSync(exe, b);
console.log('manifest written: ' + manifest.length + ' bytes into a ' + slot.size + '-byte slot in ' + exe);
