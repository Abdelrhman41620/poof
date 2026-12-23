'use strict';
const fs = require('fs');
const path = require('path');
const paths = require('./paths');

const DEFAULTS = {
  language: 'en',
  animations: true,
  deleteMode: 'quarantine7',
  restorePoint: true,
  registryBackup: true,
  confirmRisky: true,
  startWithWindows: false,
  tray: true,
  quarantineDir: '',
  purgeAfterDays: 7
};

let cache = null;

function file() {
  paths.ensure();
  return path.join(paths.base, 'settings.json');
}

function get() {
  if (cache) return cache;
  let stored = {};
  try { stored = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch (_) {}
  cache = Object.assign({}, DEFAULTS, stored);
  if (!cache.quarantineDir) cache.quarantineDir = paths.quarantine;
  return cache;
}

function set(patch) {
  const next = Object.assign({}, get(), patch || {});
  if (next.deleteMode === 'delete') next.purgeAfterDays = 0;
  if (next.deleteMode === 'quarantine30') next.purgeAfterDays = 30;
  if (next.deleteMode === 'quarantine7') next.purgeAfterDays = 7;
  cache = next;
  try { fs.writeFileSync(file(), JSON.stringify(next, null, 2), 'utf8'); } catch (_) {}
  return next;
}

// The settings that change what a removal actually does.
function planOptions() {
  const s = get();
  return {
    restorePoint: s.restorePoint !== false,
    registryBackup: s.registryBackup !== false,
    quarantine: s.deleteMode !== 'delete'
  };
}

module.exports = { get, set, planOptions, DEFAULTS };
