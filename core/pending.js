'use strict';
/**
 * What POOF has queued for the next reboot, and taking it back.
 * Both read the real registry after writing, so "cleared" means the queue no longer holds it.
 */
const { runJson } = require('./ps');

async function list() {
  const r = await runJson('pending-list.ps1', [], { timeout: 45000 });
  if (!r || r.__error) return { count: 0, items: [], error: (r && r.__error) || 'could not read the pending queue' };
  return { count: r.count || 0, items: r.items || [], error: r.error || '' };
}

async function clear(paths) {
  const all = !paths || !paths.length;
  const args = all ? ['-All'] : ['-Paths'].concat(paths.map(String));
  const r = await runJson('pending-clear.ps1', args, { timeout: 45000 });
  if (!r || r.__error) return { ok: false, removed: 0, error: (r && r.__error) || 'could not clear the queue' };
  return { ok: !r.error, removed: r.removed || 0, kept: r.kept || 0, runOnceCleared: !!r.runOnceCleared, error: r.error || '' };
}

module.exports = { list, clear };
