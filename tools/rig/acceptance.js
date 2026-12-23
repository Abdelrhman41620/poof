'use strict';
/**
 * The acceptance fixtures.
 *
 * A cleaner that deletes is not proven by a green test count or by a screenshot: it is proven by
 * the totals a person sees being right, and by the removal being right. These fixtures run on the
 * machine itself, in the app's own main process, and write what they measured to a JSON file. They
 * never print a pass they did not measure: every check carries the numbers behind it.
 *
 * Run:  electron tools/rig/acceptance.js
 * Out:  POOF_ACCEPT_OUT, or %TEMP%\poof-acceptance.json
 */
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const OUT = process.env.POOF_ACCEPT_OUT || path.join(os.tmpdir(), 'poof-acceptance.json');
const log = [];
const results = { startedAt: new Date().toISOString(), platform: process.platform, checks: [], numbers: {}, failures: [] };

function say(line) {
  log.push(line);
  try { process.stdout.write('[acceptance] ' + line + '\n'); } catch (_) {}
}

function check(id, title, ok, detail) {
  results.checks.push({ id, title, ok: !!ok, detail: detail === undefined ? null : detail });
  if (!ok) results.failures.push({ id, title, detail });
  say((ok ? 'PASS ' : 'FAIL ') + id + ' ' + title + (detail ? ' :: ' + JSON.stringify(detail) : ''));
  return !!ok;
}

function skip(id, title, why) {
  results.checks.push({ id, title, ok: null, skipped: why });
  say('SKIP ' + id + ' ' + title + ' :: ' + why);
}

function ps(script) {
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return execFileSync(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8', timeout: 60000 });
}

/* A tree with a size and a file count we know before anything touches it. */
function makeTree(root, dirs, filesPerDir, bytesPerFile) {
  let files = 0;
  let bytes = 0;
  const block = Buffer.alloc(bytesPerFile, 0x41);
  for (let d = 0; d < dirs; d++) {
    const dir = path.join(root, 'dir' + d);
    fs.mkdirSync(dir, { recursive: true });
    for (let f = 0; f < filesPerDir; f++) {
      fs.writeFileSync(path.join(dir, 'file' + f + '.bin'), block);
      files++;
      bytes += bytesPerFile;
    }
  }
  fs.writeFileSync(path.join(root, 'top.txt'), 'poof acceptance fixture\n');
  files++;
  bytes += 26;
  return { files, bytes };
}

function tmpRoot(tag) {
  const p = path.join(os.tmpdir(), 'poof-accept-' + tag + '-' + Date.now());
  fs.mkdirSync(p, { recursive: true });
  return p;
}

/* ---------------------------------------------------------------- checks */

/* 2. A real removal of a disposable fixture: plan it, remove it, then assert the files are gone,
 * the bytes match what the plan promised, and a report exists for it. */
async function checkRemoval() {
  const execute = require(path.join(ROOT, 'core', 'execute'));
  const report = require(path.join(ROOT, 'core', 'report'));
  const safety = require(path.join(ROOT, 'core', 'safety'));

  const root = tmpRoot('remove');
  const made = makeTree(root, 3, 8, 8192);
  const guard = safety.assessPath(root, { selfDir: ROOT });
  const plan = {
    app: { id: 'rig-fixture', name: 'POOF acceptance fixture', version: '0.0.0', publisher: 'rig', installLocation: root, keyPath: '', icon: '', sizeKB: Math.round(made.bytes / 1024), scope: 'user' },
    createdAt: new Date().toISOString(),
    steps: [{
      id: 'paths', kind: 'delete-path', label: 'Remove files and folders', selected: true,
      items: [{ cleanId: 'rig', path: root, reason: 'acceptance fixture', bytes: made.bytes, files: made.files, exists: true, risk: guard.level === 'invalid' ? 'danger' : guard.level, riskReason: guard.reason, selected: true }]
    }],
    totals: { bytes: made.bytes, files: made.files, paths: 1, keys: 0, services: 0, tasks: 0, startup: 0, shortcuts: 0, risky: 0 },
    warnings: [],
    options: { restorePoint: false, registryBackup: false, quarantine: false, stopProcesses: false, deferToReboot: false, runUninstaller: false }
  };
  const result = await execute.executePlan(plan, { selfDir: ROOT, quarantineDir: '', isAdmin: false }, () => {});
  const gone = !fs.existsSync(root);
  let reportFile = null;
  try { reportFile = report.writeReport(result, plan); } catch (e) { reportFile = { error: String((e && e.message) || e) }; }
  const reportPath = typeof reportFile === 'string' ? reportFile
    : (reportFile && (reportFile.json || reportFile.html || reportFile.path || reportFile.file)) || null;
  const reportExists = reportPath ? fs.existsSync(reportPath) : false;
  results.numbers.removal = { fixtureBytes: made.bytes, fixtureFiles: made.files, bytesFreed: result.bytesFreed, counts: result.counts, reportPath, reportExists };
  check('removal-gone', 'the fixture tree is gone after the plan ran', gone, { root });
  check('removal-bytes', 'the bytes freed match what the plan promised', Number(result.bytesFreed) === made.bytes, { promised: made.bytes, freed: result.bytesFreed });
  check('removal-report', 'a report file exists for the removal', reportExists, { reportPath });
}

/* 3. Exclusions hold: a fixture inside a protected path must not appear in a plan, and must
 * survive a clean. */
async function checkExclusions() {
  const planLib = require(path.join(ROOT, 'core', 'plan'));
  const execute = require(path.join(ROOT, 'core', 'execute'));
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const root = path.join(programFiles, 'Common Files', 'poof-rig-fixture-' + Date.now());
  try {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'keep.bin'), Buffer.alloc(4096, 0x42));
  } catch (e) {
    skip('exclusions', 'a fixture inside a protected path', 'the protected path could not be written: ' + ((e && e.message) || e));
    return;
  }
  const plan = planLib.buildPlan(
    { id: 'rig-protected', name: 'POOF protected fixture', version: '0.0.0', publisher: 'rig', installLocation: root, keyPath: '', icon: '', scope: 'machine' },
    { paths: [{ path: root, reason: 'install folder' }], keys: [], services: [], tasks: [], startup: [], shortcuts: [] },
    { selfDir: ROOT, quarantineDir: '' }
  );
  const inPlan = plan.steps.some((s) => (s.items || []).some((i) => i.path && path.resolve(i.path).toLowerCase().indexOf(path.resolve(root).toLowerCase()) === 0));
  await execute.executePlan(plan, { selfDir: ROOT, quarantineDir: '', isAdmin: false }, () => {});
  const survived = fs.existsSync(path.join(root, 'keep.bin'));
  // The negative, and it matters as much as the exclusion: a normal program folder under
  // Program Files must still be planned, or the rule would swallow everything and nothing
  // would ever be removable.
  const normalRoot = path.join(programFiles, 'poof-rig-normal-' + Date.now());
  let normalInPlan = null;
  let normalWhy = '';
  try {
    fs.mkdirSync(normalRoot, { recursive: true });
    fs.writeFileSync(path.join(normalRoot, 'app.bin'), Buffer.alloc(2048, 0x44));
    const normalPlan = planLib.buildPlan(
      { id: 'rig-normal', name: 'POOF normal fixture', version: '0.0.0', publisher: 'rig', installLocation: normalRoot, keyPath: '', icon: '', scope: 'machine' },
      { paths: [{ path: normalRoot, reason: 'install folder' }], keys: [], services: [], tasks: [], startup: [], shortcuts: [] },
      { selfDir: ROOT, quarantineDir: '' }
    );
    normalInPlan = normalPlan.steps.some((st) => (st.items || []).some((i) => i.path && path.resolve(i.path).toLowerCase().indexOf(path.resolve(normalRoot).toLowerCase()) === 0));
    normalWhy = (normalPlan.warnings || []).map((w) => w.reason).join(' | ');
    fs.rmSync(normalRoot, { recursive: true, force: true });
  } catch (e) { normalWhy = String((e && e.message) || e); }

  results.numbers.exclusions = { target: root, inPlan, survived, normalTarget: normalRoot, normalInPlan, normalWhy };
  check('exclusion-not-planned', 'a fixture inside a protected path is not in the plan', !inPlan, { target: root });
  check('exclusion-survives', 'it survives a clean', survived, { target: root });
  check('exclusion-negative', 'a normal folder in Program Files is still planned', normalInPlan === true, { target: normalRoot, why: normalWhy });
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
}

/* 4. Every fixed drive, not just C:. */
async function checkDrives() {
  const sweepLib = require(path.join(ROOT, 'core', 'sweep'));
  const { drives, why } = await sweepLib.fixedDrives();
  let machine = [];
  let machineWhy = '';
  try {
    const raw = ps('Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object { $_.DeviceID }');
    machine = raw.split(/\r?\n/).map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z]:$/.test(s));
  } catch (e) { machineWhy = String((e && e.message) || e); }
  const got = drives.map((d) => d.letter.toUpperCase());
  const missing = machine.filter((l) => got.indexOf(l) === -1);
  results.numbers.drives = { fromApp: got, fromMachine: machine, why: why || '', machineWhy };
  check('drives-complete', 'the app lists every fixed drive the machine reports', machine.length > 0 && missing.length === 0, { fromApp: got, fromMachine: machine, missing });
  check('drives-honest', 'an empty drive list says so instead of pretending', got.length > 0, { why: why || '' });
}

/* 5 and 6. Placeholders are never fetched, and the scan costs what it costs.
 *
 * A cloud root is a folder whose files may live in the cloud. One is made here, pointed at by
 * the same environment variable OneDrive uses, and the sweep is run for real: the fixture must
 * not be measured, and the app's own network counter must not move by a single request. */
async function checkCloudAndCost() {
  const sweepLib = require(path.join(ROOT, 'core', 'sweep'));
  const cloud = require(path.join(ROOT, 'core', 'cloud'));
  const netcount = require(path.join(ROOT, 'core', 'netcount'));

  const root = tmpRoot('cloud');
  const file = path.join(root, 'placeholder.bin');
  fs.writeFileSync(file, Buffer.alloc(65536, 0x43));
  let marked = false;
  try { ps('attrib +O "' + file + '"'); marked = true; } catch (e) { marked = false; }
  process.env.OneDrive = root;
  cloud.reset();
  const roots = await cloud.list({ refresh: true });
  const isCloud = cloud.isCloud(file, roots);

  const before = netcount.summary();
  const cpu0 = process.cpuUsage();
  const t0 = Date.now();
  let swept = null;
  try {
    swept = await sweepLib.sweep({}, () => {}, () => false);
  } catch (e) {
    swept = { error: String((e && e.message) || e) };
  }
  const wallMs = Date.now() - t0;
  const cpu = process.cpuUsage(cpu0);
  const cpuMs = Math.round((cpu.user + cpu.system) / 1000);
  const after = netcount.summary();

  const measured = swept && Array.isArray(swept.items) ? swept.items : [];
  const touched = measured.filter((i) => i.path && path.resolve(i.path).toLowerCase().indexOf(path.resolve(root).toLowerCase()) === 0);
  const requests = (Number(after.requests) || 0) - (Number(before.requests) || 0);

  results.numbers.cloud = { root, markedOffline: marked, isCloud, roots, touched: touched.length };
  results.numbers.scan = {
    wallMs, cpuMs, cpuPercent: wallMs ? Math.round((cpuMs / wallMs) * 100) : null,
    items: swept && swept.totals ? swept.totals.items : null,
    bytes: swept && swept.totals ? swept.totals.bytes : null,
    files: swept && swept.totals ? swept.totals.files : null,
    drives: swept && swept.drives ? swept.drives : null,
    drivesWhy: swept && swept.drivesWhy ? swept.drivesWhy : '',
    requestsDuringScan: requests,
    errors: swept && swept.errors ? swept.errors.length : null
  };
  check('cloud-is-cloud', 'the fixture is recognised as a cloud root', isCloud, { root, roots });
  check('cloud-not-measured', 'the sweep never measured anything inside it', touched.length === 0, { touched: touched.length });
  check('cloud-no-requests', 'the scan made no network request at all', requests === 0, { before: before.requests, after: after.requests });
  check('scan-ran', 'the sweep finished and reported its totals', !!(swept && swept.state === 'finished'), { state: swept && swept.state, error: swept && swept.error });
}

/* ------------------------------------------------------------------ main */

async function run() {
  if (process.platform !== 'win32') {
    results.skipped = 'these fixtures measure Windows itself, and this is ' + process.platform;
    say('skipped: ' + results.skipped);
    return;
  }
  const steps = [checkRemoval, checkExclusions, checkDrives, checkCloudAndCost];
  for (const fn of steps) {
    try { await fn(); } catch (e) { check(fn.name, fn.name, false, { error: String((e && e.message) || e) }); }
  }
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  try { await run(); } catch (e) { results.error = String((e && e.stack) || e); }
  results.finishedAt = new Date().toISOString();
  results.log = log;
  try { fs.writeFileSync(OUT, JSON.stringify(results, null, 2), 'utf8'); } catch (_) {}
  say('written: ' + OUT);
  app.exit(results.failures && results.failures.length ? 1 : 0);
});
