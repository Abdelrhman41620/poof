'use strict';
/**
 * The update that is not the whole app.
 *
 * A release publishes a manifest of every file the version is made of, with its size and its
 * SHA-256, and one archive carrying those files. The app reads the manifest for the version on
 * offer, works out which files it does not already have, and builds the new version in a folder
 * of its own: files whose hash it already has are hardlinked, not copied, so the bytes stay one
 * copy on the disk; files that changed are unpacked and hashed before they are used. Nothing
 * that is running is touched. The switch is one small file - the pointer - written through to
 * the disk and replaced in a single step, with the version it replaced kept beside it so a
 * version that will not start can be swapped back.
 *
 * The installer is still the way a first install happens and the way the Electron runtime is
 * ever replaced. This module never touches the runtime.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zip = require('./zip');

const WAITS = [100, 200, 400, 800, 1600, 3200];

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/**
 * Windows hands out sharing violations for a few seconds after a file is written or an exe is
 * scanned by Defender. Every move and delete goes through this: the operation is retried with a
 * doubling wait instead of being reported as a failure it is not.
 */
async function retry(fn, waits = WAITS) {
  let last = null;
  for (let i = 0; i <= waits.length; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      const code = String((e && e.code) || '');
      const worth = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES' || code === 'ENOTEMPTY' || code === 'EEXIST';
      if (!worth || i === waits.length) throw e;
      await sleep(waits[i]);
    }
  }
  throw last;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('error', reject);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

function sha256Of(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

/** Every file under a version folder, with the size and hash the updater compares. */
async function manifestOf(dir, version) {
  const files = [];
  const walk = async (cur, rel) => {
    let names = [];
    try { names = fs.readdirSync(cur); } catch (_) { return; }
    names.sort();
    for (const n of names) {
      const full = path.join(cur, n);
      const r = rel ? rel + '/' + n : n;
      let st = null;
      try { st = fs.lstatSync(full); } catch (_) { continue; }
      if (st.isDirectory()) { await walk(full, r); continue; }
      if (!st.isFile()) continue;
      files.push({ path: r, size: st.size, sha256: await sha256File(full) });
    }
  };
  await walk(dir, '');
  return { version: String(version || ''), files };
}

function readManifest(file) {
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!m || !Array.isArray(m.files)) throw new Error('the manifest is not a list of files');
  return m;
}

/** Where a file the manifest names can be found in a folder that is already installed. */
function localIndex(manifest) {
  const map = new Map();
  for (const f of ((manifest && manifest.files) || [])) map.set(String(f.path), String(f.sha256));
  return map;
}

/**
 * What this install would have to download: the files whose hash it does not already have, and
 * the files it can hardlink from the version on disk. Nothing about the version it came from
 * matters - a person on 4.8.4 and a person on 4.8.6 get the same list.
 */
function plan(local, remote) {
  const have = localIndex(local);
  const fetch = [];
  const link = [];
  let fetchBytes = 0;
  let linkBytes = 0;
  for (const f of ((remote && remote.files) || [])) {
    const p = String(f.path);
    if (have.get(p) === String(f.sha256)) { link.push(p); linkBytes += Number(f.size) || 0; continue; }
    fetch.push(p);
    fetchBytes += Number(f.size) || 0;
  }
  return {
    version: String((remote && remote.version) || ''),
    fetch,
    link,
    // What the archive costs is what the caller shows before it starts; the bytes the files
    // weigh is the unpacked size and is not a download.
    bytes: fetchBytes,
    unpacked: fetchBytes + linkBytes,
    same: fetch.length === 0
  };
}

function ensureDir(d) { fs.mkdirSync(d, { recursive: true }); }

function writeFileVerified(file, data, sha) {
  const got = sha256Of(data);
  if (got !== String(sha)) throw new Error('the archive does not match the manifest for ' + path.basename(file));
  ensureDir(path.dirname(file));
  const tmp = file + '.part';
  fs.writeFileSync(tmp, data);
  return retry(() => { fs.renameSync(tmp, file); return true; });
}

/**
 * Build the new version beside the running one.
 *
 * @param {object} o
 * @param {string} o.currentDir the version that is installed now
 * @param {string} o.newDir where the new version is assembled (must not be the current one)
 * @param {object} o.manifest the manifest of the version being installed
 * @param {string} o.zipFile the archive carrying the files that changed
 */
async function stage(o) {
  const manifest = o.manifest;
  if (!manifest || !Array.isArray(manifest.files) || !manifest.files.length) return { ok: false, error: 'the manifest names no files' };
  const newDir = path.resolve(o.newDir);
  const curDir = path.resolve(o.currentDir || '');
  if (newDir === curDir) return { ok: false, error: 'the new version cannot be the running one' };
  if (fs.existsSync(newDir)) return { ok: false, error: 'a folder for this version is already there' };

  let entries = [];
  try { entries = zip.read(o.zipFile); } catch (e) { return { ok: false, error: 'the archive could not be read: ' + ((e && e.message) || e) }; }
  const byName = new Map(entries.map((e) => [String(e.name).replace(/\\/g, '/'), e.data]));

  ensureDir(newDir);
  let linked = 0;
  let written = 0;
  try {
    for (const f of manifest.files) {
      const rel = String(f.path);
      // The same guard the extractor uses: a manifest is data, and data does not get to name a
      // path outside the folder it is being written into.
      const dest = zip.target(newDir, rel);
      ensureDir(path.dirname(dest));
      const src = path.join(curDir, rel);
      let sameOnDisk = false;
      if (o.currentDir) {
        try {
          const st = fs.lstatSync(src);
          sameOnDisk = st.isFile() && st.size === Number(f.size) && (await sha256File(src)) === String(f.sha256);
        } catch (_) { sameOnDisk = false; }
      }
      if (sameOnDisk) {
        // One copy of the bytes, two names. A hardlink is what makes the second version free.
        try { await retry(() => { fs.linkSync(src, dest); return true; }); linked++; continue; } catch (_) {}
        // A different volume, or a file system that will not link: copy it instead. The disk
        // grows, which is honest, and the update still works.
        try { fs.copyFileSync(src, dest); linked++; continue; } catch (_) {}
      }
      const data = byName.get(rel);
      if (!data) throw new Error('the archive does not carry ' + rel);
      writeFileVerified(dest, data, f.sha256);
      written++;
    }
    // The tree is only a version once every file in it matches the manifest.
    const built = await manifestOf(newDir, manifest.version);
    const want = localIndex(manifest);
    if (built.files.length !== want.size) throw new Error('the new version has ' + built.files.length + ' files and the manifest names ' + want.size);
    for (const f of built.files) {
      if (want.get(f.path) !== f.sha256) throw new Error('a file in the new version does not match the manifest: ' + f.path);
    }
    return { ok: true, dir: newDir, linked, written, files: built.files.length };
  } catch (e) {
    try { fs.rmSync(newDir, { recursive: true, force: true }); } catch (_) {}
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/**
 * The one thing an update changes in the running install: which version the pointer names.
 *
 * Written to a temporary file, flushed to the disk, then renamed over the pointer, which on
 * Windows is a single MoveFileEx with replace. The version being replaced goes into the pointer
 * beside it, so a version that will not start can be swapped back without guessing.
 */
async function swapPointer(pointerFile, next) {
  const dir = path.dirname(pointerFile);
  ensureDir(dir);
  let prev = {};
  try { prev = JSON.parse(fs.readFileSync(pointerFile, 'utf8')) || {}; } catch (_) { prev = {}; }
  const body = {
    version: String(next.version),
    previous: next.previous != null ? String(next.previous) : String(prev.version || ''),
    at: new Date().toISOString()
  };
  const tmp = pointerFile + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(body, null, 2));
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  await retry(() => { fs.renameSync(tmp, pointerFile); return true; });
  // previous.json is the second chance: a launcher that cannot read the pointer can read this.
  try {
    const side = path.join(dir, 'previous.json');
    const sfd = fs.openSync(side, 'w');
    try { fs.writeSync(sfd, JSON.stringify(body, null, 2)); fs.fsyncSync(sfd); } finally { fs.closeSync(sfd); }
  } catch (_) {}
  return body;
}

/** The version folders to remove, once the new one has started cleanly twice. */
async function prune(versionsDir, keep) {
  const keepSet = new Set((keep || []).map(String));
  const gone = [];
  let names = [];
  try { names = fs.readdirSync(versionsDir); } catch (_) { return { gone, error: '' }; }
  for (const n of names) {
    if (keepSet.has(n)) continue;
    const dir = path.join(versionsDir, n);
    try {
      await retry(() => { fs.rmSync(dir, { recursive: true, force: true }); return true; });
      gone.push(n);
    } catch (_) {}
  }
  return { gone };
}

module.exports = { manifestOf, readManifest, plan, stage, swapPointer, prune, sha256File, sha256Of, retry, localIndex };
