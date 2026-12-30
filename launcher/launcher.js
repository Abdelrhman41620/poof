'use strict';
/**
 * The one file an update never rewrites.
 *
 * Electron insists that resources\app is the application, so that folder holds this launcher, a
 * pointer file, and one folder per installed version. An update writes a new version folder and
 * flips the pointer; the files of the version that is running are never moved and never deleted.
 * If the pointer names a version that cannot start, the launcher starts the version it replaced
 * instead and writes a note, so a bad update costs a restart rather than the install.
 *
 * It has no dependencies outside electron and node's own modules, and nothing else in POOF is
 * allowed to be required from here: this file has to keep working when everything else is wrong.
 */
const path = require('path');
const fs = require('fs');
const { app, dialog } = require('electron');

const base = __dirname;
const versionsDir = path.join(base, 'versions');
const pointerFile = path.join(base, 'current.json');

function readPointer() {
  try { return JSON.parse(fs.readFileSync(pointerFile, 'utf8')) || {}; } catch (_) { return {}; }
}

function writePointer(data) {
  try {
    const tmp = pointerFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, pointerFile);
  } catch (_) {}
}

function baseDir() {
  return process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'POOF') : base;
}

/** Why a version did not start, in a file the running app can read and say out loud. */
function note(text) {
  try {
    const dir = baseDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'update-failed.json'),
      JSON.stringify({ at: new Date().toISOString(), error: String(text || '') }), 'utf8');
  } catch (_) {}
  // The app takes that file away when it shows the line, so the record of what happened to an
  // update would be gone the moment it was read. This one is never consumed.
  try {
    const logs = path.join(baseDir(), 'Logs');
    fs.mkdirSync(logs, { recursive: true });
    fs.appendFileSync(path.join(logs, 'updates.log'),
      new Date().toISOString() + '  ' + String(text || '') + '\n', 'utf8');
  } catch (_) {}
}

function dirOf(v) {
  return v ? path.join(versionsDir, String(v)) : '';
}

function usable(v) {
  const d = dirOf(v);
  try {
    return !!d && fs.existsSync(path.join(d, 'electron', 'main.js')) && fs.existsSync(path.join(d, 'package.json'));
  } catch (_) { return false; }
}

function parts(v) {
  return String(v || '').replace(/^v/i, '').split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
}

function newer(a, b) {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) > (y[i] || 0)) return true;
    if ((x[i] || 0) < (y[i] || 0)) return false;
  }
  return false;
}

function newestOnDisk() {
  try {
    return fs.readdirSync(versionsDir).filter(usable).reduce((best, v) => (newer(v, best) ? v : best), '');
  } catch (_) { return ''; }
}

function trialFile(v) { return path.join(dirOf(v), '.trial'); }

function clearTrial(v) { try { fs.rmSync(trialFile(v), { force: true }); } catch (_) {} }

/**
 * A version that was just installed is on trial.
 *
 * The mark is written into its folder before the pointer moves, and only a window that has
 * actually drawn and said so takes it away. If the mark is still there - because the process
 * died, or because the timer below ran out - that version did not start, and the pointer goes
 * back to the one it replaced. Nothing here guesses: the mark is the evidence.
 */
function rollback(from, why) {
  const p = readPointer();
  const back = String(p.previous || '');
  note('version ' + from + ' did not start: ' + why);
  clearTrial(from);
  if (back && back !== String(from) && usable(back)) {
    writePointer({ version: back, previous: '' });
    try { app.relaunch(); } catch (_) {}
    app.exit(1);
    return;
  }
  // Nothing to go back to: say it and let the window open, because a version that opens is
  // better than no window at all.
}

function start(v) {
  const d = dirOf(v);
  // Every module in the app resolves its own files from where it sits, and every PowerShell call
  // it makes inherits the working directory - so both have to point at the version being started,
  // not at the launcher.
  process.env.POOF_APP_DIR = d;
  try { process.chdir(d); } catch (_) {}
  require(path.join(d, 'electron', 'main.js'));
}

// The order to try: the version the pointer names, then the version it replaced, then whatever is
// newest on disk. Three chances to end up with a working POOF.
const pointer = readPointer();

// A trial mark on the version the pointer names means the last start of it never finished. That
// is answered before it is started again: go back to the version it replaced.
// The mark the updater writes says "this version has not started yet"; the launcher adds a
// startedAt to it before it starts one. Only a mark with a startedAt means a start that died.
function trialStarted(v) {
  try { return !!JSON.parse(fs.readFileSync(trialFile(v), 'utf8')).startedAt; } catch (_) { return false; }
}

if (!process.argv.some((a) => a.indexOf('--poof-version=') === 0) && pointer.version && trialStarted(pointer.version)) {
  rollback(String(pointer.version), 'the previous start of it did not finish');
}
const order = [];
const forced = (process.argv.find((a) => a.indexOf('--poof-version=') === 0) || '').split('=')[1];
for (const v of [forced, pointer.version, pointer.previous, newestOnDisk()]) {
  if (v && order.indexOf(String(v)) === -1) order.push(String(v));
}

// A proof run names the version it wants and is allowed no fallback: the updater asks "does this
// new version start?", and a fallback would answer with the old one and call the new one good.
if (forced) {
  // No dialog here: a proof run is answered by an exit code, and a modal box would sit there
  // forever waiting for a person who is not watching, which is how a proof turns into a hang.
  if (!usable(forced)) {
    note('the version being tested is not on disk: ' + forced);
    app.exit(1);
  } else {
    try {
      start(forced);
    } catch (e) {
      note('version ' + forced + ' did not start: ' + ((e && e.message) || e));
      app.exit(1);
    }
  }
}

let loaded = '';
let firstError = null;
let failedVersion = '';
if (!forced) {
  for (const v of order) {
    if (!usable(v)) continue;
    const trial = fs.existsSync(trialFile(v));
    let timer = null;
    if (trial) {
      // The renderer says so from the real UI, after the first paint. Ten seconds is longer than
      // any start this app has taken on a slow machine and short enough not to look hung.
      global.__poofTrial = true;
      // From here on, a mark that is still there means this start died: nothing else can be
      // assumed about a version whose process is gone.
      try {
        const m = JSON.parse(fs.readFileSync(trialFile(v), 'utf8'));
        m.startedAt = new Date().toISOString();
        fs.writeFileSync(trialFile(v), JSON.stringify(m), 'utf8');
      } catch (_) {}
      global.__poofReady = () => {
        if (timer) { clearTimeout(timer); timer = null; }
        global.__poofTrial = false;
        clearTrial(v);
      };
      // A version that has not drawn its window in twelve seconds is not starting. Go back now,
      // in this same launch, instead of leaving him on a dead window until the next one.
      // This timer must keep the process alive. A version that opens no window leaves the main
      // process with nothing to do, and an unref'd timer let it exit quietly - so the rollback
      // never ran and the pointer was left on a version that never started.
      timer = setTimeout(() => { rollback(String(v), 'it did not draw its window in time'); }, 12000);
    }
    try {
      start(v);
      loaded = v;
      break;
    } catch (e) {
      if (timer) clearTimeout(timer);
      global.__poofTrial = false;
      if (!firstError) { firstError = e; failedVersion = v; }
    }
  }
} else {
  loaded = forced;
}

if (!loaded) {
  const message = (firstError && firstError.message) || 'no version on disk could start';
  note('POOF could not start any installed version: ' + message);
  try { dialog.showErrorBox('POOF', 'POOF did not start: ' + message); } catch (_) {}
  app.exit(1);
} else if (!forced && pointer.version && loaded !== String(pointer.version)) {
  // The version he was promised did not start. Say so where the next window can read it, and
  // point the launcher at the one that does start so the next launch is quiet.
  note('version ' + pointer.version + ' did not start (' + ((firstError && firstError.message) || 'unknown') + '); POOF started ' + loaded + ' instead');
  writePointer({ version: loaded, previous: pointer.previous && String(pointer.previous) !== loaded ? String(pointer.previous) : '' });
}
