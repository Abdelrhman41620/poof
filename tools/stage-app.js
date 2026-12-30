'use strict';
/**
 * Assemble the two trees the installer and the updater are built from.
 *
 * stage/approot   what resources\app becomes: the launcher, the pointer, and one folder per
 *                 version. The launcher is the app Electron starts, and it is the only file an
 *                 update never rewrites - which is what makes a broken update a restart instead
 *                 of a dead install.
 * stage/appstage  the app itself, exactly the files the installer puts under versions\<v> and
 *                 exactly what POOF-App-<v>.zip carries for the in-app updater.
 *
 * Both are built from the same source list, so the tree that ships in the installer and the tree
 * that ships in the update cannot drift apart.
 */
const fs = require('fs');
const path = require('path');
const zip = require('../core/zip');
const appupdate = require('../core/appupdate');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = String(pkg.version || '');
if (!version) throw new Error('package.json has no version');

const stage = path.join(root, 'stage');
const appstage = path.join(stage, 'appstage');
const approot = path.join(stage, 'approot');
const versionDir = path.join(approot, 'versions', version);

function clean(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, e.name);
    const dst = path.join(to, e.name);
    if (e.isDirectory()) copyDir(src, dst);
    else if (e.isFile()) fs.copyFileSync(src, dst);
  }
}

function count(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) n += count(path.join(dir, e.name));
    else if (e.isFile()) n++;
  }
  return n;
}

clean(stage);
fs.mkdirSync(appstage, { recursive: true });

// The app itself. Same list electron-builder packages and the same list the updater zips.
for (const d of ['electron', 'core', 'ui', 'ps']) {
  const from = path.join(root, d);
  if (!fs.existsSync(from)) throw new Error('the app is missing ' + d);
  copyDir(from, path.join(appstage, d));
}
fs.copyFileSync(path.join(root, 'package.json'), path.join(appstage, 'package.json'));

// The launcher tree: resources\app as Electron will find it.
fs.mkdirSync(versionDir, { recursive: true });
copyDir(appstage, versionDir);
fs.copyFileSync(path.join(root, 'launcher', 'launcher.js'), path.join(approot, 'launcher.js'));
fs.writeFileSync(path.join(approot, 'package.json'), JSON.stringify({
  name: 'poof',
  productName: 'POOF',
  version,
  description: 'POOF by VYRON',
  main: 'launcher.js',
  author: 'VYRON'
}, null, 2) + '\n', 'utf8');
// The pointer names the version this build installed. previous is empty: there is nothing older
// on a fresh install, and an update fills it in when it flips.
fs.writeFileSync(path.join(approot, 'current.json'), JSON.stringify({ version, previous: '' }, null, 2) + '\n', 'utf8');

// A launcher that cannot find its own version is a dead app, so this is checked here rather than
// discovered on his machine.
for (const need of [path.join(versionDir, 'electron', 'main.js'), path.join(versionDir, 'core', 'update.js'),
  path.join(versionDir, 'ui', 'index.html'), path.join(versionDir, 'ps', 'admin.ps1'),
  path.join(approot, 'launcher.js')]) {
  if (!fs.existsSync(need)) throw new Error('the staged app is missing ' + path.relative(root, need));
}

// The small update: one manifest of every file this version is made of, and one archive of
// those files. Both are built from the same tree the installer carries, so the update and a
// fresh install cannot be two different apps. The manifest sits beside the version folder, not
// inside it, because a manifest cannot list itself.
(async () => {
  const manifest = await appupdate.manifestOf(versionDir, version);
  const manifestFile = path.join(approot, 'manifest-' + version + '.json');
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 1) + '\n', 'utf8');

  const buildDir = path.join(root, 'build');
  fs.mkdirSync(buildDir, { recursive: true });
  const zipFile = path.join(buildDir, 'app-' + version + '.zip');
  const made = zip.create(versionDir, zipFile);
  const manifestOut = path.join(buildDir, 'manifest-' + version + '.json');
  fs.copyFileSync(manifestFile, manifestOut);

  // The archive has to be readable by the thing that will read it on his machine.
  const back = zip.read(zipFile);
  if (back.length !== manifest.files.length) {
    throw new Error('the update archive carries ' + back.length + ' files and the manifest names ' + manifest.files.length);
  }
  const names = new Set(back.map((e) => e.name));
  for (const f of manifest.files) if (!names.has(f.path)) throw new Error('the update archive is missing ' + f.path);

  console.log('update payload: ' + path.basename(zipFile) + ' ' + made.bytes + ' bytes, '
    + path.basename(manifestOut) + ' ' + manifest.files.length + ' files');
  console.log('staged version ' + version + ': appstage ' + count(appstage) + ' files, approot ' + count(approot) + ' files');
})().catch((e) => { console.error('staging failed: ' + ((e && e.message) || e)); process.exit(1); });
