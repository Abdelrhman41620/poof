'use strict';
const fs = require('fs');
const path = require('path');
const paths = require('./paths');

const DEFAULTS = {
  language: 'en',
  // Set the first time he picks a language himself. Until then POOF follows Windows, so an
  // Arabic Windows opens in Arabic instead of in the English nobody asked for.
  languageChosen: false,
  animations: true,
  sound: true,
  welcomed: false,
  deleteMode: 'quarantine7',
  restorePoint: true,
  registryBackup: true,
  confirmRisky: true,
  startWithWindows: false,
  tray: true,
  // Live update: a HEAD request to the release page every liveMinutes while the window is
  // open, and nothing at all while it is closed. Off until he turns it on, because he asked
  // for an app that does not use the network unless he asks it to.
  liveUpdate: false,
  liveMinutes: 2,
  // "Delete forever with POOF" in the Explorer right-click menu (HKCU, no admin).
  shellMenu: true,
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
  // A language he chose is his, so it is remembered as a choice even when the value is the
  // same one Windows would have given.
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'language')) next.languageChosen = true;
  const mins = Number(next.liveMinutes);
  next.liveMinutes = Number.isFinite(mins) ? Math.min(60, Math.max(1, Math.round(mins))) : 2;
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

/**
 * Follow the Windows display language until he picks one himself.
 *
 * POOF shipped defaulting to English, so an Arabic Windows opened an English app: that is the
 * "strange English" he photographed. A language he has chosen is never touched; this only fills
 * in the one he has not chosen yet.
 */
function adoptSystemLanguage(locale) {
  const cur = get();
  if (cur.languageChosen) return cur;
  const want = String(locale || '').toLowerCase().startsWith('ar') ? 'ar' : 'en';
  if (cur.language === want) return cur;
  const next = Object.assign({}, cur, { language: want });
  cache = next;
  paths.ensure();
  try { fs.writeFileSync(file(), JSON.stringify(next, null, 2), 'utf8'); } catch (_) {}
  return next;
}

module.exports = { get, set, planOptions, adoptSystemLanguage, DEFAULTS };
