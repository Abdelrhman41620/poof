'use strict';
/**
 * What POOF has queued for the next reboot, and taking it back.
 *
 * The queue is machine-wide and other software puts its own entries in it, including
 * replace-at-reboot operations that are not deletions. POOF therefore remembers what it
 * queued itself and clears only those by default; clearing the whole queue is a separate,
 * plainly named action.
 */
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const { runJson } = require('./ps');

function ownFile() {
  return path.join(paths.base, 'pending-own.json');
}

function readOwn() {
  try {
    const list = JSON.parse(fs.readFileSync(ownFile(), 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch (_) { return []; }
}

function writeOwn(list) {
  try {
    paths.ensure();
    fs.writeFileSync(ownFile(), JSON.stringify(list.slice(-500), null, 2), 'utf8');
  } catch (_) {}
}

/** Record the paths POOF just queued. Called by the executor after pending-delete.ps1. */
function remember(paths0) {
  const list = readOwn();
  const seen = new Set(list.map((p) => String(p).toLowerCase()));
  for (const p of paths0 || []) {
    if (!p) continue;
    const k = String(p).toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    list.push(String(p));
  }
  writeOwn(list);
}

/** Forget paths that are no longer in the queue. */
function forget(paths0) {
  const gone = new Set((paths0 || []).map((p) => String(p).toLowerCase()));
  writeOwn(readOwn().filter((p) => !gone.has(String(p).toLowerCase())));
}

function isOwn(p, ownList) {
  const k = String(p || '').toLowerCase();
  return ownList.some((o) => {
    const ok = String(o).toLowerCase();
    return ok === k || k.endsWith('\\' + ok) || ok.endsWith('\\' + k);
  });
}

async function list() {
  const r = await runJson('pending-list.ps1', [], { timeout: 45000 });
  if (!r || r.__error) return { count: 0, ownCount: 0, items: [], error: (r && r.__error) || 'could not read the pending queue' };
  const own = readOwn();
  const items = (r.items || []).map((it) => Object.assign({}, it, { own: isOwn(it.path, own) }));
  return {
    count: items.length,
    ownCount: items.filter((i) => i.own).length,
    items,
    error: r.error || ''
  };
}

/** Clear the entries POOF queued. Everything else in the queue is left alone. */
async function clearOwn() {
  const own = readOwn();
  const current = await list();
  const mine = (current.items || []).filter((i) => i.own).map((i) => i.path);
  if (!mine.length && !own.length) return { ok: true, removed: 0, kept: (current.items || []).length, scope: 'own', error: '' };
  const r = await runJson('pending-clear.ps1', ['-Paths'].concat(mine.length ? mine : own).concat(['-ClearRunOnce']), { timeout: 45000 });
  if (!r || r.__error) return { ok: false, removed: 0, scope: 'own', error: (r && r.__error) || 'could not clear the queue' };
  if (!r.error) forget(mine.length ? mine : own);
  return { ok: !r.error, removed: r.removed || 0, kept: r.kept || 0, runOnceCleared: !!r.runOnceCleared, scope: 'own', error: r.error || '' };
}

/** Clear the whole machine queue. Other software's entries go too; the dialog says so. */
async function clearAll() {
  const r = await runJson('pending-clear.ps1', ['-All', '-ClearRunOnce'], { timeout: 45000 });
  if (!r || r.__error) return { ok: false, removed: 0, scope: 'all', error: (r && r.__error) || 'could not clear the queue' };
  if (!r.error) writeOwn([]);
  return { ok: !r.error, removed: r.removed || 0, kept: r.kept || 0, runOnceCleared: !!r.runOnceCleared, scope: 'all', error: r.error || '' };
}

/** Kept for the CLI: no paths means POOF's own entries, never the whole queue. */
async function clear(paths0) {
  if (!paths0 || !paths0.length) return clearOwn();
  const r = await runJson('pending-clear.ps1', ['-Paths'].concat(paths0.map(String)), { timeout: 45000 });
  if (!r || r.__error) return { ok: false, removed: 0, scope: 'paths', error: (r && r.__error) || 'could not clear the queue' };
  if (!r.error) forget(paths0);
  return { ok: !r.error, removed: r.removed || 0, kept: r.kept || 0, scope: 'paths', error: r.error || '' };
}

module.exports = { list, clear, clearOwn, clearAll, remember, forget, readOwn };
