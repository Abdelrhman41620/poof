'use strict';
/**
 * Which file an update will download. This is the rule the screen, the download and the rig all
 * read, so it is tested where it cannot lie: a release that carries the app zip must be updated
 * from the zip, and a release that carries only the installer must say so.
 */
const test = require('node:test');
const assert = require('node:assert');

const update = require('../core/update');

const SETUP = { name: 'POOF-Setup-4.4.5.exe', size: 83273600 };
const APP = { name: 'POOF-App-4.4.5.zip', size: 186602 };
const SUMS = { name: 'SHA256SUMS.txt', size: 512 };

test('a release with the app zip downloads the zip, not the installer', () => {
  const picked = update.pickAssets([SETUP, APP, SUMS]);
  assert.strictEqual(picked.kind, 'app');
  assert.strictEqual(picked.name, 'POOF-App-4.4.5.zip');
  assert.strictEqual(picked.size, APP.size);
  // The point of the small update: the download is the app, measured in hundreds of KB, not
  // the eighty-megabyte installer beside it.
  assert.ok(picked.size < 5 * 1024 * 1024, 'the app zip should be far smaller than the installer');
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
  assert.strictEqual(picked.kind, 'app');
  assert.strictEqual(picked.size, 200000);
});
