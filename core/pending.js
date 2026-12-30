'use strict';
/**
 * What POOF has queued for the next reboot, and taking it back.
 *
 * The queue is machine-wide and other software puts its own entries in it, including
 * replace-at-reboot operations that are not deletions. POOF therefore keeps its own record of
 * what it queued, and that record is a manifest per operation with an id - not a guess made by
 * comparing path strings. Everything POOF queued can be found, listed and taken back from its
 * manifests; everything else in the queue is somebody else's and is only ever shown, never
 * cleared. There is no machine-wide clear: emptying PendingFileRenameOperations also throws away
 * servicing operations Windows and drivers put there, and that is not POOF's to discard.
 */
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const { runJson } = require('./ps');

function dir() {
  return path.join(paths.base, 'pending');
}

function newId() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

function manifestFile(id) {
  return path.join(dir(), String(id) + '.json');
}

function readManifests() {
  try {
    return fs.readdirSync(dir())
      .filter((n) => n.endsWith('.json'))
      .map((n) => {
        try {
          const m = JSON.parse(fs.readFileSync(path.join(dir(), n), 'utf8'));
          return m && Array.isArray(m.files) ? m : null;
        } catch (_) { return null; }
      })
      .filter(Boolean);
  } catch (_) { return []; }
}

function writeManifest(files) {
  paths.ensure();
  const m = { id: newId(), at: new Date().toISOString(), files: (files || []).map(String) };
  try {
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(manifestFile(m.id), JSON.stringify(m, null, 2), 'utf8');
  } catch (_) {}
  return m;
}

function dropManifest(id) {
  try { fs.rmSync(manifestFile(id), { force: true }); } catch (_) {}
}

/** Every path POOF itself queued, from its own manifests. */
function ownPaths() {
  const out = [];
  for (const m of readManifests()) for (const f of m.files) out.push(String(f));
  return out;
}

/** Which manifest a queued path belongs to, if any. */
function ownerOf(p) {
  const k = String(p || '').toLowerCase();
  for (const m of readManifests()) {
    if (m.files.some((f) => String(f).toLowerCase() === k)) return m.id;
  }
  return '';
}

/** Record the paths POOF just queued, as one operation with an id. Called by the executor. */
function remember(paths0) {
  const list = (paths0 || []).filter(Boolean).map(String);
  if (!list.length) return null;
  return writeManifest(list);
}

/** Forget paths that are no longer in the queue, and any manifest left empty. */
function forget(paths0) {
  const gone = new Set((paths0 || []).map((p) => String(p).toLowerCase()));
  if (!gone.size) return;
  for (const m of readManifests()) {
    const left = m.files.filter((f) => !gone.has(String(f).toLowerCase()));
    if (!left.length) { dropManifest(m.id); continue; }
    if (left.length !== m.files.length) {
      try { fs.writeFileSync(manifestFile(m.id), JSON.stringify(Object.assign({}, m, { files: left }), null, 2), 'utf8'); } catch (_) {}
    }
  }
}

async function list() {
  const verify = require('./verify');
  const r = await runJson('pending-list.ps1', [], { timeout: 45000 });
  if (!r || r.__error) {
    return { count: 0, ownCount: 0, items: [], own: [], others: [], error: (r && r.__error) || 'could not read the pending queue' };
  }
  // A queue entry is not a removal. Each one is checked against the disk as it is now, so a
  // path that is already gone is not listed as waiting, and a path that is still there says so.
  const all = (r.items || []).map((it) => {
    const id = ownerOf(it.path);
    const onDisk = verify.exists(it.path);
    return Object.assign({}, it, { own: !!id, operation: id, onDisk });
  });
  const gone = all.filter((i) => i.own && !i.onDisk).map((i) => i.path);
  if (gone.length) forget(gone);
  const items = all.filter((i) => !i.own || i.onDisk);
  return {
    count: items.length,
    ownCount: items.filter((i) => i.own).length,
    items,
    // The screen shows these apart: what POOF queued, and what Windows or another program did.
    own: items.filter((i) => i.own),
    others: items.filter((i) => !i.own),
    alreadyGone: gone,
    error: r.error || ''
  };
}

/** Clear the entries POOF queued. Everything else in the queue is left alone. */
async function clearOwn() {
  const current = await list();
  const mine = (current.items || []).filter((i) => i.own).map((i) => i.path);
  if (!mine.length) return { ok: true, removed: 0, kept: (current.items || []).length, scope: 'own', error: '' };
  const r = await runJson('pending-clear.ps1', ['-Paths'].concat(mine).concat(['-ClearRunOnce']), { timeout: 45000 });
  if (!r || r.__error) return { ok: false, removed: 0, scope: 'own', error: (r && r.__error) || 'could not clear the queue' };
  if (!r.error) forget(mine);
  return { ok: !r.error, removed: r.removed || 0, kept: r.kept || 0, runOnceCleared: !!r.runOnceCleared, scope: 'own', error: r.error || '' };
}

/** Kept for the CLI: no paths means POOF's own entries, never the whole queue. */
async function clear(paths0) {
  if (!paths0 || !paths0.length) return clearOwn();
  const r = await runJson('pending-clear.ps1', ['-Paths'].concat(paths0.map(String)), { timeout: 45000 });
  if (!r || r.__error) return { ok: false, removed: 0, scope: 'paths', error: (r && r.__error) || 'could not clear the queue' };
  if (!r.error) forget(paths0);
  return { ok: !r.error, removed: r.removed || 0, kept: r.kept || 0, scope: 'paths', error: r.error || '' };
}

module.exports = { list, clear, clearOwn, remember, forget, ownPaths, ownerOf, readManifests };
