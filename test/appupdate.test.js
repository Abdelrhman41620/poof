'use strict';
/**
 * The small update, proved without Windows and without the network: a manifest of a version, an
 * archive of the files that changed, a folder that is already installed, and what comes out.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const zip = require('../core/zip');
const up = require('../core/appupdate');

function tmp(name) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-upd-' + name + '-'));
  return d;
}

function write(dir, rel, text) {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return p;
}

/* Two versions of a small app: v1 installed, v2 on offer, one file changed and one added. */
function twoVersions(root) {
  const v1 = path.join(root, 'versions', '1.0.0');
  write(v1, 'main.js', 'console.log("v1");\n');
  write(v1, 'ui/app.js', 'old ui\n');
  write(v1, 'ps/clean.ps1', 'Write-Host clean\n');
  const v2 = path.join(root, 'stage-2');
  write(v2, 'main.js', 'console.log("v1");\n');
  write(v2, 'ui/app.js', 'new ui\n');
  write(v2, 'ps/clean.ps1', 'Write-Host clean\n');
  write(v2, 'ui/new.js', 'brand new\n');
  return { v1, v2 };
}

test('the zip it writes is the zip it reads, byte for byte', () => {
  const root = tmp('zip');
  const dir = path.join(root, 'tree');
  write(dir, 'a.txt', 'hello\n');
  write(dir, 'nested/b.js', 'let x = 1;\n');
  const file = path.join(root, 'out.zip');
  const w = zip.create(dir, file);
  assert.ok(w.bytes > 0);
  const back = zip.read(file);
  const names = back.map((e) => e.name).sort();
  assert.deepStrictEqual(names, ['a.txt', 'nested/b.js']);
  assert.strictEqual(back.find((e) => e.name === 'a.txt').data.toString(), 'hello\n');
  // The same tree makes the same bytes twice: a payload can be recognised.
  const again = path.join(root, 'again.zip');
  zip.create(dir, again);
  assert.strictEqual(fs.readFileSync(file).equals(fs.readFileSync(again)), true);
});

test('the plan asks for the changed files only, and links the rest', async () => {
  const root = tmp('plan');
  const { v1, v2 } = twoVersions(root);
  const local = await up.manifestOf(v1, '1.0.0');
  const remote = await up.manifestOf(v2, '2.0.0');
  const p = up.plan(local, remote);
  assert.deepStrictEqual(p.fetch.sort(), ['ui/app.js', 'ui/new.js']);
  assert.deepStrictEqual(p.link.sort(), ['main.js', 'ps/clean.ps1']);
  assert.strictEqual(p.same, false);
  assert.ok(p.bytes > 0);
  // The download is the changed files, not the app.
  assert.ok(p.bytes < p.unpacked);
});

test('a person two versions behind gets the same plan as a person one behind', async () => {
  const root = tmp('skip');
  const { v1, v2 } = twoVersions(root);
  const remote = await up.manifestOf(v2, '2.0.0');
  const old = { version: '0.9.0', files: [{ path: 'main.js', size: 1, sha256: 'nothing-like-it' }] };
  const fromOld = up.plan(old, remote);
  const fromV1 = up.plan(await up.manifestOf(v1, '1.0.0'), remote);
  // The older tree has less in common, so it fetches more - but it is the same manifest that
  // decides, never a diff against the release before this one.
  assert.ok(fromOld.fetch.length >= fromV1.fetch.length);
  assert.deepStrictEqual(fromOld.fetch, remote.files.map((f) => f.path));
});

test('staging builds the new version with hardlinks and writes only what changed', async () => {
  const root = tmp('stage');
  const { v1, v2 } = twoVersions(root);
  const manifest = await up.manifestOf(v2, '2.0.0');
  const zipFile = path.join(root, 'app-2.0.0.zip');
  zip.create(v2, zipFile);
  const newDir = path.join(root, 'versions', '2.0.0');
  const r = await up.stage({ currentDir: v1, newDir, manifest, zipFile });
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.written, 2);
  assert.strictEqual(r.linked, 2);
  // The file that did not change is the same bytes on the disk, not a second copy.
  if (process.platform !== 'win32') {
    const a = fs.statSync(path.join(v1, 'main.js'));
    const b = fs.statSync(path.join(newDir, 'main.js'));
    assert.strictEqual(a.ino, b.ino);
  }
  assert.strictEqual(fs.readFileSync(path.join(newDir, 'ui/app.js'), 'utf8'), 'new ui\n');
  assert.strictEqual(fs.readFileSync(path.join(newDir, 'ui/new.js'), 'utf8'), 'brand new\n');
});

test('an archive that does not match the manifest is refused and leaves nothing behind', async () => {
  const root = tmp('bad');
  const { v1, v2 } = twoVersions(root);
  const manifest = await up.manifestOf(v2, '2.0.0');
  // The archive carries a different ui/app.js than the manifest describes.
  const tampered = path.join(root, 'tampered');
  fs.cpSync(v2, tampered, { recursive: true });
  fs.writeFileSync(path.join(tampered, 'ui/app.js'), 'not what was published\n');
  const zipFile = path.join(root, 'app-2.0.0.zip');
  zip.create(tampered, zipFile);
  const newDir = path.join(root, 'versions', '2.0.0');
  const r = await up.stage({ currentDir: v1, newDir, manifest, zipFile });
  assert.strictEqual(r.ok, false);
  assert.match(String(r.error), /does not match the manifest/);
  assert.strictEqual(fs.existsSync(newDir), false);
  // The running version is untouched.
  assert.strictEqual(fs.readFileSync(path.join(v1, 'ui/app.js'), 'utf8'), 'old ui\n');
});

test('an archive missing a file is refused', async () => {
  const root = tmp('missing');
  const { v1, v2 } = twoVersions(root);
  const manifest = await up.manifestOf(v2, '2.0.0');
  const partial = path.join(root, 'partial');
  fs.mkdirSync(partial);
  fs.copyFileSync(path.join(v2, 'ui/new.js'), path.join(partial, 'new.js'));
  const zipFile = path.join(root, 'p.zip');
  zip.create(partial, zipFile);
  const r = await up.stage({ currentDir: v1, newDir: path.join(root, 'versions', '2.0.0'), manifest, zipFile });
  assert.strictEqual(r.ok, false);
  assert.match(String(r.error), /does not carry/);
});

test('the pointer is written whole, keeps the version it replaced, and can be swapped back', async () => {
  const root = tmp('pointer');
  const pointer = path.join(root, 'current.json');
  fs.writeFileSync(pointer, JSON.stringify({ version: '1.0.0', previous: '' }));
  const one = await up.swapPointer(pointer, { version: '2.0.0' });
  assert.strictEqual(one.version, '2.0.0');
  assert.strictEqual(one.previous, '1.0.0');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(pointer, 'utf8')).version, '2.0.0');
  const back = await up.swapPointer(pointer, { version: '1.0.0', previous: '2.0.0' });
  assert.strictEqual(back.version, '1.0.0');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root, 'previous.json'), 'utf8')).version, '1.0.0');
});

test('pruning removes what is not kept, and only that', async () => {
  const root = tmp('prune');
  const versions = path.join(root, 'versions');
  for (const v of ['1.0.0', '1.1.0', '2.0.0']) write(path.join(versions, v), 'main.js', v);
  const r = await up.prune(versions, ['2.0.0']);
  assert.deepStrictEqual(r.gone.sort(), ['1.0.0', '1.1.0']);
  assert.deepStrictEqual(fs.readdirSync(versions), ['2.0.0']);
});
