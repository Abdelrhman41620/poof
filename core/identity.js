'use strict';
/**
 * What a program *is*, for the length of a removal.
 *
 * A name is not an identity: two entries can share one, a name can be translated or truncated on
 * screen, and the list can be rescanned between the moment a row is shown and the moment it is
 * acted on. The tuple below is built from the record's own registry identity - hive, view,
 * normalised key path, and the product code for an MSI, or the package family name for a Store
 * package - so the same program resolves to the same string every time, and a different program
 * can never resolve to it by accident.
 *
 * The snapshot taken at scan time travels with the plan: the removal acts on the record it was
 * built from, never on a fresh lookup by name.
 */
const { msiProductCode } = require('./plan');

const FIELDS = ['id', 'identity', 'name', 'publisher', 'version', 'installLocation', 'uninstallString',
  'quietUninstallString', 'keyPath', 'scope', 'arch', 'view', 'sizeBytes', 'sizeKB', 'installDate',
  'isStore', 'category', 'packageFamilyName'];

/** The normalised registry path: no hive aliases, no WOW6432Node duplication, lower case. */
function normaliseKey(key) {
  let k = String(key || '').trim().replace(/\\+$/, '').toLowerCase();
  k = k.replace(/^hkey_local_machine/, 'hklm').replace(/^hkey_current_user/, 'hkcu').replace(/^hkey_classes_root/, 'hkcr');
  return k;
}

function hiveOf(key) {
  const m = /^(hklm|hkcu|hkcr)/.exec(normaliseKey(key));
  return m ? m[1] : '';
}

function viewOf(key) {
  return /wow6432node/.test(normaliseKey(key)) ? '32' : '64';
}

/** The identity tuple for an app record. Empty when the record carries nothing to identify it by. */
function forApp(app) {
  const a = app || {};
  if (a.isStore && a.packageFamilyName) return 'appx:' + String(a.packageFamilyName).trim();
  const key = normaliseKey(a.keyPath);
  if (!key) return '';
  const product = msiProductCode(a);
  return 'win32:' + hiveOf(key) + ':' + viewOf(key) + ':' + key + (product ? ':' + product : '');
}

/** The record as it was when the row was shown: what the removal is allowed to act on. */
function snapshot(app) {
  const a = app || {};
  const out = {};
  for (const f of FIELDS) if (a[f] !== undefined) out[f] = a[f];
  out.identity = a.identity || forApp(a);
  return out;
}

/** Same program? Only the identity decides, and only when both sides have one. */
function same(a, b) {
  const ia = (a && (a.identity || forApp(a))) || '';
  const ib = (b && (b.identity || forApp(b))) || '';
  if (!ia || !ib) return false;
  return ia === ib;
}

module.exports = { forApp, snapshot, same, normaliseKey, hiveOf, viewOf };
