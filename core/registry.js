'use strict';
const path = require('path');
const fs = require('fs');
const { runJson } = require('./ps');
const safety = require('./safety');

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function safeName(key) {
  return key.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120);
}

async function backupKey(key, backupDir, view = 'auto') {
  const file = path.join(backupDir, `${stamp()}-${safeName(key)}.reg`);
  const res = await runJson('reg-backup.ps1', ['-Key', key, '-OutFile', file, '-View', view], { timeout: 45000 });
  if (!res || res.__error) return { ok: false, key, file, error: (res && res.__error) || 'export failed' };
  return { ok: !!res.ok, key, file: res.file || file, bytes: res.bytes || 0, error: res.error || '' };
}

async function deleteKey(key, view = 'auto', opts = {}) {
  const guard = safety.assessRegKey(key);
  if (guard.level === 'invalid') return { key, status: 'invalid', reason: guard.reason };
  if (guard.level === 'danger' && !opts.confirmed) {
    return { key, status: 'needs-confirmation', reason: guard.reason, risk: guard };
  }
  const res = await runJson('reg-delete.ps1', ['-Key', key, '-View', view], { timeout: 60000 });
  if (!res || res.__error) return { key, status: 'error', error: (res && res.__error) || 'delete failed' };
  return res;
}

function backupDir(backupDir) {
  try { fs.mkdirSync(backupDir, { recursive: true }); } catch (_) {}
  return backupDir;
}

module.exports = { backupKey, deleteKey, backupDir, stamp };
