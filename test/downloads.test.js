'use strict';
/**
 * The download history. Pure file work: no Electron, no network, no Windows.
 * Each test points the app's data folder at a fresh temporary directory first, because the
 * history lives beside the app's other data and never inside the install folder.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-dl-'));
process.env.LOCALAPPDATA = root;

const paths = require('../core/paths');
const downloads = require('../core/downloads');

function makeFile(name, body) {
  const dir = path.join(paths.base, 'Updates');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, body || name);
  return file;
}

test('a download is remembered with its version, name, size, hash and time', () => {
  const file = makeFile('POOF-App-4.3.2.zip', 'zip');
  downloads.record({ version: 'v4.3.2', name: 'POOF-App-4.3.2.zip', size: 3, sha256: 'abc', at: '2026-12-23T02:00:00.000Z', path: file });
  const found = downloads.find('4.3.2');
  assert.ok(found, 'found by version, with or without the v');
  assert.strictEqual(found.version, '4.3.2');
  assert.strictEqual(found.name, 'POOF-App-4.3.2.zip');
  assert.strictEqual(found.size, 3);
  assert.strictEqual(found.sha256, 'abc');
  assert.strictEqual(found.at, '2026-12-23T02:00:00.000Z');
  assert.strictEqual(downloads.list().length, 1);
  assert.strictEqual(downloads.find('4.3.1'), null);
});

test('one entry per version: recording the same version again replaces it', () => {
  const file = makeFile('POOF-App-4.3.2.zip', 'zip2');
  downloads.record({ version: '4.3.2', name: 'POOF-App-4.3.2.zip', size: 4, sha256: 'def', at: '2026-12-23T03:00:00.000Z', path: file });
  const all = downloads.list();
  assert.strictEqual(all.length, 1);
  assert.strictEqual(all[0].sha256, 'def');
});

test('a file that vanished is dropped from the history instead of shown', () => {
  const file = makeFile('POOF-App-4.3.0.zip', 'old');
  downloads.record({ version: '4.3.0', name: 'POOF-App-4.3.0.zip', size: 3, sha256: 'old', path: file });
  assert.strictEqual(downloads.list().length, 2);
  fs.rmSync(file);
  const after = downloads.list();
  assert.strictEqual(after.length, 1);
  assert.strictEqual(after[0].version, '4.3.2');
});

test('installing a version deletes the older downloads and nothing else', () => {
  const keep = makeFile('POOF-App-4.3.2.zip', 'keep');
  const other = makeFile('notes.txt', 'not a download');
  const older = makeFile('POOF-App-4.2.0.zip', 'older');
  downloads.record({ version: '4.2.0', name: 'POOF-App-4.2.0.zip', size: 5, sha256: 'x', path: older });
  downloads.pruneExcept(keep);
  assert.ok(fs.existsSync(keep), 'the installed version stays');
  assert.ok(fs.existsSync(other), 'a file POOF did not download is untouched');
  assert.strictEqual(fs.existsSync(older), false, 'the older download is deleted');
  assert.deepStrictEqual(downloads.list().map((d) => d.version), ['4.3.2']);
});

test('clearing deletes the files it names and leaves the rest alone', () => {
  const file = makeFile('POOF-App-4.3.2.zip', 'clear');
  const other = makeFile('notes.txt', 'keep me');
  downloads.record({ version: '4.3.2', name: 'POOF-App-4.3.2.zip', size: 5, sha256: 'y', path: file });
  const removed = downloads.clear();
  assert.strictEqual(removed, 1);
  assert.strictEqual(downloads.list().length, 0);
  assert.strictEqual(fs.existsSync(file), false);
  assert.strictEqual(fs.existsSync(other), true);
});

test('nothing outside the updates folder can be deleted through the history', () => {
  const outside = path.join(paths.base, 'settings.json');
  fs.writeFileSync(outside, '{"language":"en"}');
  assert.strictEqual(downloads.inside(outside), false);
  assert.strictEqual(downloads.inside(path.join(downloads.dir(), 'POOF-App-4.3.2.zip')), true);
  // A crafted index entry pointing at it must not take the file with it.
  fs.mkdirSync(downloads.dir(), { recursive: true });
  fs.writeFileSync(downloads.indexFile(), JSON.stringify([{ version: '9.9.9', name: 'x', path: outside }]));
  downloads.clear();
  assert.strictEqual(fs.existsSync(outside), true, 'the file outside the folder survived');
});

test('a stored update is only offered when its hash still matches the published sums', async () => {
  const crypto = require('crypto');
  const update = require('../core/update');
  const file = makeFile('POOF-App-4.4.0.zip', 'the update');
  const sha = crypto.createHash('sha256').update('the update').digest('hex');
  downloads.record({ version: '4.4.0', name: 'POOF-App-4.4.0.zip', size: 10, sha256: sha, path: file });

  // The published sums agree, and the file on disk hashes to them: it is ready.
  const good = await update.storedUpdate('4.4.0', 'POOF-App-4.4.0.zip', 'https://example.invalid/sums', async () => ({ body: Buffer.from(sha + '  POOF-App-4.4.0.zip') }));
  assert.ok(good, 'a verified copy is offered');
  assert.strictEqual(good.version, '4.4.0');
  assert.strictEqual(good.path, file);

  // The release was rebuilt under the same tag: the old file is deleted, not trusted.
  const rebuilt = await update.storedUpdate('4.4.0', 'POOF-App-4.4.0.zip', 'https://example.invalid/sums', async () => ({ body: Buffer.from('f'.repeat(64) + '  POOF-App-4.4.0.zip') }));
  assert.strictEqual(rebuilt, null);
  assert.strictEqual(fs.existsSync(file), false, 'the file that no longer matches is gone');
  assert.strictEqual(downloads.find('4.4.0'), null);

  // A file that changed on disk after it was recorded is caught by the hash too.
  const tampered = makeFile('POOF-App-4.5.0.zip', 'what came down');
  const tamperedSha = crypto.createHash('sha256').update('what came down').digest('hex');
  downloads.record({ version: '4.5.0', name: 'POOF-App-4.5.0.zip', size: 13, sha256: tamperedSha, path: tampered });
  fs.writeFileSync(tampered, 'something else');
  const caught = await update.storedUpdate('4.5.0', 'POOF-App-4.5.0.zip', 'https://example.invalid/sums', async () => ({ body: Buffer.from(tamperedSha + '  POOF-App-4.5.0.zip') }));
  assert.strictEqual(caught, null);
  assert.strictEqual(fs.existsSync(tampered), false);
});
