'use strict';
/**
 * The update matrix, run against the installed app on a real Windows machine.
 *
 * Every case ends with the same question: is there still a POOF that starts? A case passes only
 * if the app that is on disk after the case launches and passes its own selftest - not if the
 * function returned ok.
 *
 *   node tools/upgrade/update-matrix.js            every case
 *   node tools/upgrade/update-matrix.js bad-hash   one case
 *
 * The app under test is the installed one (POOF_APP_DIR or C:\Program Files\POOF\resources\app),
 * and the zips are built from the staged app tree this repository just built, so the case runs
 * the same code the installer put on the machine.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const APP = process.env.POOF_APP_DIR || 'C:\\Program Files\\POOF\\resources\\app';
const EXE = process.env.POOF_EXE || path.resolve(APP, '..', '..', 'POOF.exe');
const STAGE = process.env.POOF_APPSTAGE || path.resolve(__dirname, '..', '..', 'stage', 'appstage');
// resources\app is the launcher: the updater lives inside the version the pointer names, which is
// the same file the running app loads.
function currentVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(APP, 'current.json'), 'utf8')).version || ''; } catch (_) { return ''; }
}
const VERDIR = path.join(APP, 'versions', currentVersion());
const update = require(path.join(VERDIR, 'core', 'update.js'));
const zip = require(path.join(VERDIR, 'core', 'zip.js'));

const results = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-matrix-'));

function say(tag, value) {
  process.stdout.write(tag + ' ' + JSON.stringify(value) + '\n');
}

function pointer() {
  try { return JSON.parse(fs.readFileSync(path.join(APP, 'current.json'), 'utf8')); } catch (_) { return {}; }
}

function versionsOnDisk() {
  try { return fs.readdirSync(path.join(APP, 'versions')).sort(); } catch (_) { return []; }
}

/** Does the app that is on disk right now start, and pass its own checks? */
function appStarts() {
  const out = spawnSync(EXE, ['--selftest'], { windowsHide: true, timeout: 240000 });
  return { ok: out.status === 0, status: out.status, signal: out.signal || null };
}

/** A POOF tree at the given version, zipped the way the release builds it. */
function buildZip(version, opts = {}) {
  const dir = path.join(tmp, 'zip-' + version + '-' + Date.now());
  fs.cpSync(STAGE, dir, { recursive: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  pkg.version = version;
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2), 'utf8');
  if (opts.breakMain) {
    // A build that cannot start: the launcher requires this file before anything else runs.
    fs.writeFileSync(path.join(dir, 'electron', 'main.js'), 'throw new Error("this build cannot start");\n', 'utf8');
  }
  const file = path.join(tmp, 'POOF-App-' + version + '.zip');
  zip.create(dir, file);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  return { file, sha, bytes: fs.statSync(file).size };
}

/** What the check would have written before the person pressed Install. */
function arm(file, sha, latestVersion) {
  update.writeState({
    downloadedFile: file,
    downloadedSha256: sha,
    downloadedVersion: latestVersion,
    downloadedKind: 'app',
    latestVersion,
    currentVersion: pointer().version || ''
  });
}

async function caseRun(name, fn) {
  const before = pointer();
  let detail = {};
  let error = '';
  try {
    detail = await fn(before) || {};
  } catch (e) {
    error = String((e && e.message) || e);
  }
  const after = pointer();
  const starts = appStarts();
  const ok = !error && starts.ok && (detail.ok !== false);
  const row = { name, ok, error, before, after, versions: versionsOnDisk(), starts, ...detail };
  results.push(row);
  say('CASE ' + name, row);
  return row;
}

const cases = {
  // 1. The ordinary update: a newer version arrives, proves itself, the pointer moves, and the
  //    version he was on is still on disk to fall back to.
  async 'update-to-newer'(before) {
    const z = buildZip('9.9.9');
    arm(z.file, z.sha, '9.9.9');
    const r = await update.installVersion(z.file, APP);
    const after = pointer();
    return {
      ok: r.ok && after.version === '9.9.9' && after.previous === before.version
        && fs.existsSync(path.join(APP, 'versions', String(before.version), 'package.json')),
      result: r
    };
  },

  // 2. He presses Install when the release is the version he already has. Nothing should move.
  async 'already-latest'(before) {
    const z = buildZip(String(before.version));
    arm(z.file, z.sha, String(before.version));
    const r = await update.installVersion(z.file, APP);
    const after = pointer();
    return { ok: r.ok && after.version === before.version, result: r };
  },

  // 3. The download changed on disk after it was verified: refused, and nothing moves.
  async 'bad-hash'(before) {
    const z = buildZip('9.9.10');
    arm(z.file, z.sha, '9.9.10');
    fs.appendFileSync(z.file, 'tampered');
    const r = await update.installVersion(z.file, APP);
    const after = pointer();
    return { ok: r.ok === false && after.version === before.version && !fs.existsSync(path.join(APP, 'versions', '9.9.10')), result: r };
  },

  // 4. The new version is unpacked and then fails its own selftest. This is the case that used
  //    to leave a dead install: the pointer must stay where it was and the folder must go.
  async 'new-version-wont-start'(before) {
    const z = buildZip('9.9.11', { breakMain: true });
    arm(z.file, z.sha, '9.9.11');
    const r = await update.installVersion(z.file, APP);
    const after = pointer();
    return {
      ok: r.ok === false && r.stage === 'selftest' && after.version === before.version
        && !fs.existsSync(path.join(APP, 'versions', '9.9.11')),
      result: r
    };
  },

  // 5. The helper dies after unpacking and before the pointer moves. The app must be exactly as
  //    it was, and it must still start.
  async 'helper-killed-mid-update'(before) {
    const z = buildZip('9.9.12');
    arm(z.file, z.sha, '9.9.12');
    const out = spawnSync(EXE, ['--apply-app-update'], {
      windowsHide: true, timeout: 240000, env: Object.assign({}, process.env, { POOF_UPDATE_STOP_AT: 'after-extract' })
    });
    const after = pointer();
    return {
      ok: after.version === before.version && out.status !== 0,
      helperExit: out.status,
      leftoverStaging: versionsOnDisk().filter((n) => n.indexOf('.staging-') === 0)
    };
  },

  // 6. The whole press-Install path with POOF open: request file, helper, relaunch.
  async 'app-open'(before) {
    const z = buildZip('9.9.13');
    arm(z.file, z.sha, '9.9.13');
    const running = spawn(EXE, [], { windowsHide: true, detached: true, stdio: 'ignore' });
    running.unref();
    await new Promise((r) => setTimeout(r, 8000));
    update.writeRequest({ file: z.file, appDir: APP, sha256: z.sha, pid: running.pid });
    const out = spawnSync(EXE, ['--apply-app-update'], { windowsHide: true, timeout: 300000 });
    await new Promise((r) => setTimeout(r, 6000));
    const after = pointer();
    return { ok: out.status === 0 && after.version === '9.9.13', helperExit: out.status, result: after };
  },

  // 7. The same path with POOF closed.
  async 'app-closed'(before) {
    const z = buildZip('9.9.14');
    arm(z.file, z.sha, '9.9.14');
    update.writeRequest({ file: z.file, appDir: APP, sha256: z.sha, pid: 0 });
    const out = spawnSync(EXE, ['--apply-app-update'], { windowsHide: true, timeout: 300000 });
    const after = pointer();
    return { ok: out.status === 0 && after.version === '9.9.14', helperExit: out.status, result: after };
  },

  // 8. An install from before the launcher layout: the update refuses instead of moving files
  //    that are running, and says what to do.
  async 'old-layout-refused'() {
    const old = path.join(tmp, 'oldlayout');
    fs.mkdirSync(path.join(old, 'core'), { recursive: true });
    fs.writeFileSync(path.join(old, 'package.json'), '{"version":"4.8.0"}');
    fs.writeFileSync(path.join(old, 'core', 'update.js'), '// poof');
    const z = buildZip('9.9.15');
    arm(z.file, z.sha, '9.9.15');
    const r = await update.installVersion(z.file, old);
    return { ok: r.ok === false && r.code === 'needs-installer' && fs.existsSync(path.join(old, 'core', 'update.js')), result: r };
  }
};

(async () => {
  const only = process.argv[2];
  say('SETUP', { app: APP, exe: EXE, stage: STAGE, versionDir: VERDIR, pointer: pointer(), versions: versionsOnDisk(), exeExists: fs.existsSync(EXE) });
  for (const [name, fn] of Object.entries(cases)) {
    if (only && only !== name) continue;
    await caseRun(name, fn);
  }
  const failed = results.filter((r) => !r.ok);
  say('SUMMARY', { cases: results.length, failed: failed.map((r) => r.name), pointer: pointer(), versions: versionsOnDisk() });
  process.exit(failed.length ? 1 : 0);
})();
