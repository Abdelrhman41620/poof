'use strict';
/**
 * Which file an update will download. This is the rule the screen, the download and the rig all
 * read, so it is tested where it cannot lie: the update is the installer, always - the same file
 * a first install runs - and a release that carries an app zip beside it changes nothing.
 */
const test = require('node:test');
const assert = require('node:assert');

const update = require('../core/update');

const SETUP = { name: 'POOF-Setup-4.4.5.exe', size: 83273600 };
const APP = { name: 'POOF-App-4.4.5.zip', size: 186602 };
const SUMS = { name: 'SHA256SUMS.txt', size: 512 };

test('a release with an app zip beside it still updates from the installer', () => {
  const picked = update.pickAssets([SETUP, APP, SUMS]);
  // 4.8.3 shipped an in-app update that replaced the running app files from this zip, and the
  // install would not start afterwards. The update is the installer now: the one file that puts
  // a version on disk the way Windows, the shortcuts and the uninstaller expect, with a window
  // he can see and stop.
  assert.strictEqual(picked.kind, 'installer');
  assert.strictEqual(picked.name, 'POOF-Setup-4.4.5.exe');
  assert.strictEqual(picked.size, SETUP.size);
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
  assert.strictEqual(picked.size, 80000000);
});

test('a release that carries the payload and its manifest is the small update, and the picked size is the payload size', () => {
  const picked = update.pickAssets([
    { name: 'POOF-Setup-4.8.9.exe', size: 82016293 },
    { name: 'app-4.8.9.zip', size: 323730 },
    { name: 'manifest-4.8.9.json', size: 12348 },
    { name: 'SHA256SUMS.txt', size: 512 }
  ]);
  // The names the release workflow actually uses. A few hundred kilobytes, not eighty megabytes.
  assert.strictEqual(picked.kind, 'app');
  assert.strictEqual(picked.name, 'app-4.8.9.zip');
  assert.strictEqual(picked.size, 323730);
});

test('what an update will download is one answer, and the window and the download read the same one', () => {
  // plannedKind is what the download window, the download itself and the Settings card read, so
  // the window cannot describe the installer while the payload is what comes down.
  assert.strictEqual(update.plannedKind({ appAssetUrl: 'https://example.test/app-4.8.9.zip', manifestUrl: 'https://example.test/manifest-4.8.9.json' }), 'app');
  // Half of the pair is not a small update: the download would fall back to the installer, and
  // the window has to say so before the first byte arrives.
  assert.strictEqual(update.plannedKind({ appAssetUrl: 'https://example.test/app-4.8.9.zip' }), 'installer');
  assert.strictEqual(update.plannedKind({ manifestUrl: 'https://example.test/manifest-4.8.9.json' }), 'installer');
  assert.strictEqual(update.plannedKind({ assetUrl: 'https://example.test/POOF-Setup-4.8.9.exe' }), 'installer');
});
