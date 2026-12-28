'use strict';
/**
 * Which file an update will download. This is the rule the screen, the download and the rig all
 * read, so it is tested where it cannot lie: the installer is the only file an update takes, even
 * when an old release still carries the app zip beside it, and the size it reports is the
 * installer's size. The app zip is not looked for at all any more.
 */
const test = require('node:test');
const assert = require('node:assert');

const update = require('../core/update');

const SETUP = { name: 'POOF-Setup-4.4.5.exe', size: 83273600 };
const APP = { name: 'POOF-App-4.4.5.zip', size: 186602 };
const SUMS = { name: 'SHA256SUMS.txt', size: 512 };

test('a release that still carries the app zip updates from the installer, and ignores the zip', () => {
  const picked = update.pickAssets([SETUP, APP, SUMS]);
  assert.strictEqual(picked.kind, 'installer');
  assert.strictEqual(picked.name, 'POOF-Setup-4.4.5.exe');
  assert.strictEqual(picked.size, SETUP.size);
  // This is the case a check has to fail on: the size is the installer's, not the app zip's
  // few hundred KB. Taking the zip again is the update that broke an install and left two
  // copies on disk, so a small size here means the retired path came back.
  assert.ok(picked.size > 5 * 1024 * 1024, 'the update must be the installer, not the app zip');
  assert.strictEqual(picked.setup && picked.setup.name, SETUP.name);
});

test('a release with only the installer says it is the installer, and the size it reports is the installer size', () => {
  const picked = update.pickAssets([SETUP, SUMS]);
  assert.strictEqual(picked.kind, 'installer');
  assert.strictEqual(picked.name, 'POOF-Setup-4.4.5.exe');
  assert.strictEqual(picked.size, SETUP.size);
  // This is the case a check has to fail on: the size is not the app zip's.
  assert.ok(picked.size > 5 * 1024 * 1024);
});

test('a release with nothing attached picks nothing and downloads nothing', () => {
  const picked = update.pickAssets([]);
  assert.strictEqual(picked.kind, 'installer');
  assert.strictEqual(picked.size, 0);
  assert.strictEqual(picked.name, '');
});

test('the names are matched however the release spells them', () => {
  const picked = update.pickAssets([{ name: 'poof-app-4.4.5.ZIP', size: 200000 }, { name: 'poof-setup-4.4.5.EXE', size: 80000000 }]);
  assert.strictEqual(picked.kind, 'installer');
  assert.strictEqual(picked.name, 'poof-setup-4.4.5.EXE');
  assert.strictEqual(picked.size, 80000000);
});

test('an app zip on its own offers nothing to install', () => {
  const picked = update.pickAssets([APP, SUMS]);
  assert.strictEqual(picked.kind, 'installer');
  assert.strictEqual(picked.setup, null);
  assert.strictEqual(picked.size, 0);
  assert.strictEqual(picked.name, '');
});
