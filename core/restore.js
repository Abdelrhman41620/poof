'use strict';
/**
 * The restore point has to be real, not "the call returned".
 * status() reads the actual state, create() verifies the point appears in the list.
 */
const { runJson } = require('./ps');

function normalise(res, fallback) {
  if (!res || res.__error) return Object.assign({ ok: false, error: (res && res.__error) || fallback }, {});
  return res;
}

async function status() {
  const r = normalise(await runJson('restore-point.ps1', ['-Action', 'status'], { timeout: 60000 }), 'could not read System Protection');
  return {
    ok: true,
    protectionEnabled: !!r.protectionEnabled,
    serviceState: r.serviceState || '',
    disabledByPolicy: !!r.disabledByPolicy,
    points: r.points || 0,
    latest: r.latest || '',
    error: r.error || ''
  };
}

async function enable() {
  const r = normalise(await runJson('restore-point.ps1', ['-Action', 'enable'], { timeout: 120000 }), 'could not turn on System Protection');
  return {
    ok: !!r.protectionEnabled,
    protectionEnabled: !!r.protectionEnabled,
    error: r.error || ''
  };
}

async function create(label) {
  const desc = label || 'POOF - before removal';
  const r = normalise(await runJson('restore-point.ps1', ['-Action', 'create', '-Description', desc], { timeout: 300000 }), 'restore point failed');
  return {
    created: !!r.created,
    verified: !!r.verified,
    latest: r.latest || '',
    description: desc,
    protectionEnabled: !!r.protectionEnabled,
    disabledByPolicy: !!r.disabledByPolicy,
    serviceState: r.serviceState || '',
    error: r.error || ''
  };
}

async function restoreFrequency() {
  return normalise(await runJson('restore-point.ps1', ['-Action', 'restore-frequency'], { timeout: 45000 }), 'could not restore the frequency setting');
}

/**
 * The points POOF itself made, and taking them back. Only descriptions starting with POOF
 * are listed or touched, so a point the user made by hand can never be deleted from here.
 */
async function points() {
  const r = normalise(await runJson('restore-points.ps1', ['-Action', 'list'], { timeout: 90000 }), 'could not list restore points');
  return { ok: r.ok !== false, available: r.available !== false, points: r.points || [], error: r.error || '' };
}

async function remove(sequence) {
  const r = normalise(await runJson('restore-points.ps1', ['-Action', 'delete', '-Sequence', String(sequence)], { timeout: 120000 }), 'could not delete the restore point');
  return { ok: r.ok !== false && (r.deleted || 0) > 0, deleted: r.deleted || 0, error: r.error || '' };
}

async function removeAll() {
  const r = normalise(await runJson('restore-points.ps1', ['-Action', 'delete-all'], { timeout: 300000 }), 'could not delete the restore points');
  return { ok: !r.error, deleted: r.deleted || 0, error: r.error || '' };
}

module.exports = { status, enable, create, restoreFrequency, points, remove, removeAll };
