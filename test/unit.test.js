'use strict';
/**
 * Unit tests for the pure core. No Electron, no Windows, no admin.
 * Run with: node --test test/
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { planDelete, STEP } = require('../core/delete-plan');
const safety = require('../core/safety');
const { parseUninstall, buildPlan, msiProductCode } = require('../core/plan');
const verify = require('../core/verify');

const ids = (p) => p.steps.map((s) => s.id);

test('delete plan: the ladder runs in the order that actually works', () => {
  const p = planDelete('C:\\Program Files\\GlassWire', { exists: true, risk: 'ok', isAdmin: true, hasHolders: true });
  assert.deepStrictEqual(ids(p), [
    STEP.DELETE,
    STEP.TAKE_OWNERSHIP,
    STEP.CLEAR_ATTRIBUTES,
    STEP.POSIX_UNLINK,
    STEP.CLOSE_HOLDERS,
    STEP.RETRY_DELETE,
    STEP.SCHEDULE_REBOOT,
    STEP.VERIFY
  ]);
});

test('delete plan: reboot is the last step, never the first', () => {
  const p = planDelete('C:\\App', { exists: true, isAdmin: true });
  const reboot = p.steps.findIndex((s) => s.id === STEP.SCHEDULE_REBOOT);
  const verifyAt = p.steps.findIndex((s) => s.id === STEP.VERIFY);
  assert.ok(reboot > 0);
  assert.strictEqual(verifyAt, p.steps.length - 1);
});

test('delete plan: a missing path plans nothing but the check', () => {
  const p = planDelete('C:\\Gone', { exists: false });
  assert.deepStrictEqual(ids(p), [STEP.VERIFY]);
  assert.strictEqual(p.outcome, 'missing');
});

test('delete plan: a dangerous path without acknowledgement stops at the question', () => {
  const p = planDelete('C:\\Windows', { exists: true, risk: 'danger', confirmed: false });
  assert.deepStrictEqual(ids(p), [STEP.CONFIRM]);
  assert.strictEqual(p.outcome, 'needs-confirmation');
});

test('delete plan: once acknowledged, a dangerous path gets the full ladder', () => {
  const p = planDelete('C:\\Windows', { exists: true, risk: 'danger', confirmed: true, isAdmin: true });
  assert.ok(ids(p).includes(STEP.DELETE));
  assert.ok(ids(p).includes(STEP.VERIFY));
});

test('delete plan: no admin adds elevation to the ladder', () => {
  const p = planDelete('C:\\App', { exists: true, isAdmin: false });
  assert.strictEqual(p.steps[0].id, STEP.ELEVATE);
});

test('risk: a drive root is danger, not invalid', () => {
  const r = safety.assessPath('C:\\');
  assert.strictEqual(r.level, 'danger');
});

test('risk: the Windows folder and anything inside it is danger', () => {
  assert.strictEqual(safety.assessPath('C:\\Windows').level, 'danger');
  assert.strictEqual(safety.assessPath('C:\\Windows\\System32\\drivers').level, 'danger');
});

test('risk: an ordinary program folder is fine', () => {
  assert.strictEqual(safety.assessPath('C:\\Program Files\\GlassWire').level, 'ok');
});

test('risk: wildcards and relative paths are not paths', () => {
  assert.strictEqual(safety.assessPath('C:\\Program Files\\*').level, 'invalid');
  assert.strictEqual(safety.assessPath('Program Files\\App').level, 'invalid');
});

test('risk: registry roots are danger, a vendor key is not', () => {
  assert.strictEqual(safety.assessRegKey('HKLM\\SOFTWARE').level, 'danger');
  assert.strictEqual(safety.assessRegKey('HKLM\\SOFTWARE\\Microsoft').level, 'danger');
  assert.strictEqual(safety.assessRegKey('HKLM\\SOFTWARE\\GlassWire').level, 'ok');
  assert.strictEqual(safety.assessRegKey('HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\GlassWire 3.9').level, 'ok');
});

test('uninstall strings parse in all three shapes', () => {
  assert.deepStrictEqual(parseUninstall('"C:\\Program Files\\App\\uninstall.exe" /S'), { exe: 'C:\\Program Files\\App\\uninstall.exe', args: ['/S'] });
  assert.deepStrictEqual(parseUninstall('MsiExec.exe /X{1234}'), { exe: 'MsiExec.exe', args: ['/X{1234}'] });
  assert.strictEqual(parseUninstall(''), null);
});

test('uninstall arguments stay separate tokens', () => {
  // These used to arrive as ONE argument, so Inno and msiexec ignored every switch.
  const inno = parseUninstall('"C:\\App\\unins000.exe" /SILENT /SUPPRESSMSGBOXES /NORESTART');
  assert.deepStrictEqual(inno.args, ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART']);
  const msi = parseUninstall('MsiExec.exe /X{1234-5678} /qn /norestart');
  assert.deepStrictEqual(msi.args, ['/X{1234-5678}', '/qn', '/norestart']);
});

test('plan: a Store package plans an Appx removal and no WindowsApps folder delete', () => {
  const storePath = 'C:\\Program Files\\WindowsApps\\Vendor.App_1.0.0.0_x64__abc';
  const app = { id: 's', name: 'Vendor App', isStore: true, keyPath: 'Vendor.App_1.0.0.0_x64__abc', installLocation: storePath, uninstallString: '' };
  const plan = buildPlan(app, { paths: [{ path: storePath, reason: 'install' }], keys: [], services: [], tasks: [], startup: [], shortcuts: [] }, {});
  assert.ok(plan.steps.some((s) => s.kind === 'remove-appx' && s.package));
  const items = plan.steps.flatMap((s) => s.items || []);
  assert.strictEqual(items.filter((i) => /windowsapps/i.test(i.path || '')).length, 0);
});

test('plan: a service is never pre-ticked, and a sibling shortcut is not either', () => {
  const app = { id: 'x', name: 'Demo', installLocation: '', keyPath: '' };
  const scan = { paths: [], keys: [], services: [{ name: 'DemoSvc', display: 'Demo Service' }], tasks: [], startup: [], shortcuts: [{ path: 'C:\\x\\Demo.lnk', weak: true, reason: 'sibling' }] };
  const p = buildPlan(app, scan, {});
  const svc = p.steps.find((s) => s.kind === 'delete-service').items[0];
  assert.strictEqual(svc.selected, false);
  assert.strictEqual(svc.risk, 'caution');
  const lnk = p.steps.find((s) => s.kind === 'delete-shortcut').items[0];
  assert.strictEqual(lnk.selected, false);
  assert.strictEqual(lnk.risk, 'caution');
});

test('safety: HKCR is allowed for an app registration and refused at the root', () => {
  assert.strictEqual(safety.assessRegKey('HKCR\\Applications\\demo.exe').level, 'ok');
  assert.strictEqual(safety.assessRegKey('HKCR\\CLSID').level, 'danger');
  assert.strictEqual(safety.assessRegKey('HKCR').level, 'danger');
});

test('verify: a removed path reads removed, a surviving one does not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-test-'));
  const file = path.join(dir, 'a.txt');
  fs.writeFileSync(file, 'x');
  assert.strictEqual(verify.checkPath(file).state, 'still present');
  fs.unlinkSync(file);
  assert.strictEqual(verify.checkPath(file).state, 'removed');
  fs.rmdirSync(dir);
});

test('verify: a deferred item reads after restart, a kept one reads kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-test-'));
  assert.strictEqual(verify.checkPath(dir, { deferred: true }).state, 'after restart');
  assert.strictEqual(verify.checkPath(dir, { kept: true }).state, 'kept');
  fs.rmdirSync(dir);
});

test('plan: totals add the install folder and the leftover folders together', () => {
  const app = { id: 'x', name: 'Demo', installLocation: '', keyPath: 'HKLM\\SOFTWARE\\Demo' };
  const scan = { paths: [], keys: [], services: [], tasks: [], startup: [], shortcuts: [] };
  const p = buildPlan(app, scan, {});
  assert.strictEqual(p.totals.bytes, 0);
  assert.ok(p.steps.some((s) => s.kind === 'delete-registry'));
});

test('plan: a real folder is listed and ticked', { skip: process.platform !== 'win32' && 'needs a Windows path to be a valid target' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-app-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  const app = { id: 'x', name: 'Demo', installLocation: '', keyPath: '' };
  const scan = { paths: [{ path: dir, reason: 'test' }], keys: [], services: [], tasks: [], startup: [], shortcuts: [] };
  const p = buildPlan(app, scan, {});
  const item = p.steps.find((s) => s.kind === 'delete-path').items[0];
  assert.strictEqual(item.risk, 'ok');
  assert.strictEqual(item.selected, true);
  assert.ok(item.bytes > 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('plan: a dangerous path is marked and left unticked', () => {
  const app = { id: 'x', name: 'Demo', installLocation: '', keyPath: 'HKLM\\SOFTWARE\\Microsoft' };
  const scan = { paths: [], keys: [], services: [], tasks: [], startup: [], shortcuts: [] };
  const p = buildPlan(app, scan, {});
  const item = p.steps.find((s) => s.kind === 'delete-registry').items[0];
  assert.strictEqual(item.risk, 'danger');
  assert.strictEqual(item.selected, false);
});

test('worker: the executor runs off the main thread and streams its events', async () => {
  const { Worker } = require('node:worker_threads');
  const w = new Worker(path.join(__dirname, '..', 'core', 'worker.js'));
  const events = [];
  let id = 0;
  const jobs = new Map();
  w.on('message', (m) => {
    if (m.event) { events.push(m.event.kind); return; }
    const done = jobs.get(m.id);
    if (done) { jobs.delete(m.id); done(m); }
  });
  const call = (msg) => new Promise((res) => { const i = ++id; jobs.set(i, res); w.postMessage(Object.assign({ id: i }, msg)); });
  const plan = {
    app: { name: 'test', installLocation: '' },
    options: { dryRun: true, restorePoint: false, registryBackup: false, quarantine: false },
    steps: [{ id: 'paths', kind: 'delete-path', selected: true, items: [{ path: path.join(os.tmpdir(), 'poof-none.txt'), selected: true, bytes: 1 }] }]
  };
  const r = await call({ type: 'execute-plan', plan, selfDir: path.join(__dirname, '..') });
  await w.terminate();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.result.steps.length, 1);
  assert.ok(events.includes('done'), 'the main thread saw the executor events');
});

test('worker: cancel reaches a running executor and it unwinds', async () => {
  const { Worker } = require('node:worker_threads');
  const w = new Worker(path.join(__dirname, '..', 'core', 'worker.js'));
  let id = 0;
  const jobs = new Map();
  w.on('message', (m) => {
    if (m.event) return;
    const done = jobs.get(m.id);
    if (done) { jobs.delete(m.id); done(m); }
  });
  const call = (msg) => new Promise((res) => { const i = ++id; jobs.set(i, res); w.postMessage(Object.assign({ id: i }, msg)); });
  const slow = {
    app: { name: 'test', installLocation: '' },
    options: { restorePoint: false, registryBackup: false, quarantine: false, stopProcesses: false },
    steps: [{ id: 'uninstaller', kind: 'run-uninstaller', selected: true,
      exe: process.platform === 'win32' ? 'powershell.exe' : 'sleep',
      args: process.platform === 'win32' ? ['-NoProfile', '-Command', 'Start-Sleep -Seconds 10'] : ['10'] }]
  };
  const started = Date.now();
  const pending = call({ type: 'execute-plan', plan: slow, selfDir: path.join(__dirname, '..') });
  await new Promise((r) => setTimeout(r, 800));
  w.postMessage({ type: 'cancel' });
  const r = await pending;
  const took = Date.now() - started;
  await w.terminate();
  assert.strictEqual(r.result.blocked, 'uninstaller');
  assert.ok(took < 6000, 'stopped in ' + took + 'ms');
});

test('sweep: an installer file is recognised, a photo is not', () => {
  const { looksLikeInstaller } = require('../core/sweep');
  assert.strictEqual(looksLikeInstaller('GlassWire-setup-3.3.9.exe'), true);
  assert.strictEqual(looksLikeInstaller('dotnet-sdk-8.0.204-win-x64.msi'), true);
  assert.strictEqual(looksLikeInstaller('holiday.jpg'), false);
  assert.strictEqual(looksLikeInstaller('notes.txt'), false);
});

test('sweep: only the folders it is allowed to touch are proposed', () => {
  const { withinAllowedRoot } = require('../core/sweep');
  assert.strictEqual(withinAllowedRoot('C:\\Program Files\\SomeApp'), true);
  assert.strictEqual(withinAllowedRoot('C:\\ProgramData\\SomeApp'), true);
  assert.strictEqual(withinAllowedRoot('C:\\Windows\\System32'), false);
  assert.strictEqual(withinAllowedRoot('C:\\Windows\\WinSxS'), false);
  assert.strictEqual(withinAllowedRoot('D:\\Games'), false);
});

test('sweep: a sweep finishes and reports its shape', async () => {
  const { sweep, withinAllowedRoot } = require('../core/sweep');
  const seen = [];
  const res = await sweep({ apps: [], deadlineMs: 1500 }, (p) => seen.push(p.phase), () => false);
  // On a runner that has more to read than this machine, the deadline can stop it: both
  // answers are correct as long as the shape is right.
  assert.ok(res.state === 'finished' || res.state === 'stopped', 'state was ' + res.state);
  assert.ok(Array.isArray(res.items));
  assert.ok(Array.isArray(res.skipped));
  assert.ok(Array.isArray(res.errors));
  assert.ok(seen.length > 0, 'progress was reported');
  assert.ok(res.totals && typeof res.totals.items === 'number');
});

test('sweep: stopping returns what it had, and says it was stopped', async () => {
  const { sweep, withinAllowedRoot } = require('../core/sweep');
  const res = await sweep({ apps: [], deadlineMs: 1500 }, () => {}, () => true);
  assert.strictEqual(res.state, 'stopped');
  assert.ok(Array.isArray(res.items));
});

test('update: version comparison and the sums file', () => {
  const { isNewer, parseSums } = require('../core/update');
  assert.strictEqual(isNewer('v4.2.0', '4.1.0'), true);
  assert.strictEqual(isNewer('4.1.0', '4.1.0'), false);
  assert.strictEqual(isNewer('4.0.9', '4.1.0'), false);
  assert.strictEqual(isNewer('5.0.0', '4.99.99'), true);
  const map = parseSums('abc\n' + 'a'.repeat(64) + '  POOF-Setup-4.2.0.exe\n' + 'b'.repeat(64) + ' *other.txt\n');
  assert.strictEqual(map.get('poof-setup-4.2.0.exe'), 'a'.repeat(64));
  assert.strictEqual(map.get('other.txt'), 'b'.repeat(64));
  assert.strictEqual(map.size, 2);
});

test('update: a sums file with no entry can never install', () => {
  const { parseSums } = require('../core/update');
  const map = parseSums('Windows Registry Editor\n');
  assert.strictEqual(map.size, 0);
  assert.strictEqual(map.get('poof-setup-4.2.0.exe'), undefined);
});

/* ---------------- Phase B: MSI, quiet fallback, sizes, dead entries, the CLI ---------------- */

test('msi: the product code is read from the uninstall string, and only when there is one', () => {
  const code = '{1A2B3C4D-1111-2222-3333-444455556666}';
  assert.equal(msiProductCode({ uninstallString: 'MsiExec.exe /I' + code }), code);
  assert.equal(msiProductCode({ uninstallString: 'MsiExec.exe /X' + code }), code);
  assert.equal(msiProductCode({ uninstallString: 'msiexec /x ' + code.toLowerCase() }), code);
  assert.equal(msiProductCode({ uninstallString: 'C:\\Program Files\\App\\uninst.exe' }), '');
  assert.equal(msiProductCode({}), '');
});

test('msi: an MSI is removed by the installer service, quietly, with the code', () => {
  const code = '{1A2B3C4D-1111-2222-3333-444455556666}';
  const plan = buildPlan({ name: 'Thing', uninstallString: 'MsiExec.exe /I' + code, quietUninstallString: '' }, {}, {});
  const step = plan.steps.find((x) => x.kind === 'run-msi');
  assert.ok(step, 'an MSI gets its own step kind');
  assert.equal(step.productCode, code);
  assert.match(step.quietArgs.join(' '), /\/qn/);
  assert.match(step.quietArgs.join(' '), /\/norestart/);
  assert.ok(step.normalArgs.join(' ').indexOf('/qb') !== -1 || step.normalArgs.join(' ').indexOf('/qf') !== -1);
});

test('uninstaller: the quiet command is offered first, the normal one is kept as the fallback', () => {
  const app = {
    name: 'Thing',
    uninstallString: 'C:\\Program Files\\Thing\\uninst.exe /gui',
    quietUninstallString: 'C:\\Program Files\\Thing\\uninst.exe /S'
  };
  const plan = buildPlan(app, {}, {});
  const step = plan.steps.find((x) => x.kind === 'run-uninstaller');
  assert.ok(step, 'a plain uninstaller still gets a step');
  assert.equal(step.exe, 'C:\\Program Files\\Thing\\uninst.exe');
  assert.deepEqual(step.quiet, ['/S'], 'the quiet arguments are what the vendor declared');
  assert.ok(step.args.join(' ').indexOf('/gui') !== -1, 'the normal command line is still there to fall back to');
});

test('sizes: the cache key ignores case and a trailing separator', () => {
  const sizes = require('../core/sizecache');
  assert.equal(sizes.key('C:\\Program Files\\App\\'), sizes.key('c:\\program files\\app'));
  assert.equal(sizes.key(''), '');
});

test('sizes: a measured size is preferred, and a walk counts what is there', () => {
  const sizes = require('../core/sizecache');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-size-'));
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'a.bin'), Buffer.alloc(1024));
  fs.writeFileSync(path.join(dir, 'sub', 'b.bin'), Buffer.alloc(2048));
  const m = sizes.walk(dir, Date.now() + 5000);
  assert.equal(m.bytes, 3072);
  assert.equal(m.files, 2);
  assert.equal(m.truncated, false);
});

test('dead entries: only the program being removed, and only when it is really gone', async () => {
  const leftovers = require('../core/leftovers');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-dead-'));
  const live = path.join(dir, 'live');
  fs.mkdirSync(live);
  const exe = path.join(live, 'uninst.exe');
  fs.writeFileSync(exe, 'x');
  const scanner = require('../core/scanner');
  const original = scanner.cached;
  scanner.cached = () => ({
    apps: [
      { name: 'Gone', keyPath: 'HKLM\\...\\Gone', installLocation: path.join(dir, 'gone'), uninstallString: '"' + path.join(dir, 'gone', 'uninst.exe') + '"' },
      { name: 'Other', keyPath: 'HKLM\\...\\Other', installLocation: path.join(dir, 'other-gone'), uninstallString: '"' + path.join(dir, 'other-gone', 'uninst.exe') + '"' },
      { name: 'Live', keyPath: 'HKLM\\...\\Live', installLocation: live, uninstallString: '"' + exe + '"' }
    ]
  });
  try {
    const dead = await leftovers.scanDeadEntries({ name: 'Gone', keyPath: 'HKLM\\...\\Gone' });
    assert.equal(dead.length, 1, 'only the entry for the program being removed');
    assert.equal(dead[0].name, 'Gone');
    assert.match(dead[0].reason, /does not exist/);
    const liveDead = await leftovers.scanDeadEntries({ name: 'Live', keyPath: 'HKLM\\...\\Live' });
    assert.equal(liveDead.length, 0, 'a live program is never a dead entry');
    const none = await leftovers.scanDeadEntries(null);
    assert.equal(none.length, 0, 'no target, nothing offered');
  } finally {
    scanner.cached = original;
  }
});

test('msi: a {GUID} key with a different uninstaller keeps a fallback to that uninstaller', () => {
  const code = '{1A2B3C4D-1111-2222-3333-444455556666}';
  const base = { name: 'Named Like A Guid', keyPath: 'HKLM\\...\\' + code, installLocation: 'C:\\Program Files\\Guid' };

  const msiexecOnly = buildPlan(Object.assign({}, base, { uninstallString: 'MsiExec.exe /X' + code }), {}, {});
  const msi = msiexecOnly.steps.find((x) => x.kind === 'run-msi');
  assert.ok(msi, 'a {GUID} key is treated as an MSI first');
  assert.equal(msi.fallback, null, 'nothing to fall back to when the string is msiexec itself');

  const withOwn = buildPlan(Object.assign({}, base, {
    uninstallString: 'MsiExec.exe /X' + code,
    quietUninstallString: 'C:\\Program Files\\Guid\\uninst.exe /S'
  }), {}, {});
  const msi2 = withOwn.steps.find((x) => x.kind === 'run-msi');
  assert.ok(msi2, 'still an MSI step');
  assert.ok(msi2.fallback && /uninst\.exe$/.test(msi2.fallback.exe), 'the program\'s own uninstaller is kept as the fallback');
});

test('pending: what POOF queued is found from its own operation manifest, not by path guessing', () => {
  const pending = require('../core/pending');
  const fs = require('fs');
  const paths = require('../core/paths');
  // Nothing left over from another test.
  try { fs.rmSync(require('path').join(paths.base, 'pending'), { recursive: true, force: true }); } catch (_) {}

  const files = ['C:\\Program Files\\App\\a.exe', 'C:\\ProgramData\\App\\b.db'];
  const m = pending.remember(files);
  assert.ok(m && m.id, 'queueing writes one manifest with an id');
  assert.deepEqual(pending.ownPaths().sort(), files.slice().sort());
  assert.equal(pending.ownerOf('C:\\Program Files\\App\\a.exe'), m.id);
  assert.equal(pending.ownerOf('c:\\programdata\\app\\b.db'), m.id, 'case does not matter');
  assert.equal(pending.ownerOf('C:\\Program Files\\Other\\c.dll'), '', 'a path POOF never queued has no owner');

  // Forget one of the two: the manifest stays for the other one and only that one.
  pending.forget([files[0]]);
  assert.deepEqual(pending.ownPaths(), [files[1]]);
  assert.equal(pending.ownerOf(files[0]), '');

  // Forgetting the last one drops the manifest entirely.
  pending.forget([files[1]]);
  assert.deepEqual(pending.ownPaths(), []);

  // There is no machine-wide clear: the module does not offer one.
  assert.equal(typeof pending.clearAll, 'undefined');
  assert.equal(typeof pending.readOwn, 'undefined', 'ownership is not a list of path strings any more');
});

test('cli: a name matches exactly first, then by prefix, then by substring', () => {
  const { findApps } = require('../electron/cli');
  const apps = [{ name: 'Glass' }, { name: 'GlassWire' }, { name: 'Looking Glass' }];
  assert.deepEqual(findApps(apps, 'glass').map((a) => a.name), ['Glass'], 'the exact name wins');
  assert.deepEqual(findApps(apps, 'glassw').map((a) => a.name), ['GlassWire'], 'then a prefix');
  assert.deepEqual(findApps(apps, 'looking').map((a) => a.name), ['Looking Glass'], 'then anywhere in the name');
  assert.deepEqual(findApps(apps, '').map((a) => a.name), [], 'an empty query matches nothing');
});

test('the scripts the new paths call are all present', () => {
  const root = path.join(__dirname, '..', 'ps');
  for (const f of ['signature.ps1', 'pending-list.ps1', 'pending-clear.ps1', 'restore-points.ps1']) {
    assert.ok(fs.existsSync(path.join(root, f)), f + ' must exist');
  }
});

test('shared folder: a program inside the folder blocks it, and so does another program owning it', () => {
  const { sharedOwner } = require('../core/execute');
  const planFor = (name) => ({ app: { name } });
  const vendor = 'C:\\Program Files\\Vendor';
  const tool = vendor + '\\Tool';

  // A program installed inside the folder that is about to be removed.
  const onlyInner = [{ name: 'Inner', installLocation: tool }];
  const inside = sharedOwner(vendor, planFor('Something Else'), onlyInner);
  assert.equal(inside && inside.name, 'Inner');
  assert.equal(inside.why, 'inside');

  // A folder that sits inside another program's own folder.
  const outerApp = [{ name: 'Outer', installLocation: vendor }];
  const nested = sharedOwner(tool, planFor('Something Else'), outerApp);
  assert.equal(nested && nested.name, 'Outer');
  assert.equal(nested.why, 'nested');

  // Its own folder is not shared with itself.
  assert.equal(sharedOwner(tool, planFor('Inner'), onlyInner), null);

  // A folder nobody else lives in or owns is free.
  assert.equal(sharedOwner('C:\\Program Files\\Other', planFor('Other'), onlyInner), null);

  // A registry entry claiming a whole tree is not a reason to refuse everything inside it.
  const sloppy = [{ name: 'Sloppy', installLocation: 'C:\\Program Files' }];
  assert.equal(sharedOwner('C:\\Program Files\\Thing', planFor('Thing'), sloppy), null);
});

/* ---------------- 4.3.0: drives, the app update zip, and the words on screen ---------------- */

test('sweep: the allowlist is not C:-shaped any more, and a drive root is never allowed', () => {
  const { withinAllowedRoot } = require('../core/sweep');
  const drives = ['C:', 'D:', 'E:'];
  // the system drive keeps its narrow roots
  assert.equal(withinAllowedRoot('C:\\Program Files\\SomeApp', drives), true);
  assert.equal(withinAllowedRoot('C:\\Windows\\System32', drives), false);
  assert.equal(withinAllowedRoot('C:\\SomethingElse', drives), false);
  // another fixed drive: one folder deep is fine, the root and Windows are not
  assert.equal(withinAllowedRoot('D:\\Games', drives), true);
  assert.equal(withinAllowedRoot('D:\\Games\\Old Game\\data', drives), true);
  assert.equal(withinAllowedRoot('D:\\', drives), false);
  assert.equal(withinAllowedRoot('D:\\Windows\\System32', drives), false);
  // a drive that was not in the list is not swept
  assert.equal(withinAllowedRoot('E:\\Stuff', ['C:', 'D:']), false);
});

test('zip: an entry can never land outside the folder it is unpacked into', () => {
  const zip = require('../core/zip');
  const root = path.join(os.tmpdir(), 'poof-zip-root');
  assert.equal(zip.target(root, 'core/update.js'), path.join(root, 'core', 'update.js'));
  assert.throws(() => zip.target(root, '../escape.js'), /unsafe path/);
  assert.throws(() => zip.target(root, 'core/../../escape.js'), /unsafe path/);
  assert.throws(() => zip.target(root, 'C:\\Windows\\evil.dll'), /unsafe path/);
  assert.throws(() => zip.target(root, '/etc/passwd'), /unsafe path/);
});

test('update: the installer is the only file an update downloads or runs', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'core', 'update.js'), 'utf8');
  // What broke 4.8.3: an in-app update that swapped the running app's files from a zip. The
  // update is the installer now, started with no arguments so its own window runs.
  assert.ok(!src.includes('appAssetUrl && st.appAssetName'), 'nothing may choose an app zip any more');
  assert.ok(!/POOF-App-.*\\.zip/.test(src), 'the updater must not look for an app zip');
  assert.ok(src.includes("spawn(file, [], { detached: true, stdio: 'ignore', windowsHide: false })"),
    'the installer runs with no arguments: its own window, not a silent switch');
  assert.ok(!src.includes("'/S'"), 'no silent switch may be left in the updater');
  assert.ok(src.includes("downloadedKind: 'installer'"));
});

test('the finished screen counts the rows it shows, not just the files among them', () => {
  // The screen in his ad: four folders removed, three registry keys and a startup entry beside
  // them, eight rows all marked removed, and a card over them that said 4.
  const src = fs.readFileSync(path.join(__dirname, '..', 'ui', 'app.js'), 'utf8');
  // Windows checks the file out with CRLF, so the pattern has to allow the carriage returns:
  // matching only \n found nothing on the runner while passing here.
  const m = /\r?\nfunction removedTotals\(results\) \{[\s\S]*?\r?\n\}\r?\n/.exec(src);
  assert.ok(m, 'removedTotals is not in the window source');
  const totals = new Function(m[0] + '; return removedTotals;')();

  const rows = (n, state) => Array.from({ length: n }, (_, i) => ({ target: 'row-' + i, state }));
  const mixed = {
    counts: { deleted: 4, quarantined: 0, pending: 0, failed: 0, refused: 0, keys: 3, startup: 1 },
    verification: [].concat(rows(4, 'removed'), rows(3, 'removed'), rows(1, 'removed'))
  };
  const t1 = totals([mixed]);
  assert.strictEqual(t1.removed, 8, 'eight rows are marked removed, so the card says 8');
  assert.strictEqual(t1.rows, 8);
  assert.notStrictEqual(t1.removed, mixed.counts.deleted, 'the count is not just the folders');

  const t2 = totals([{ counts: { pending: 2 }, verification: rows(2, 'after restart') }]);
  assert.strictEqual(t2.pending, 2);

  const t3 = totals([{ counts: { failed: 1 }, verification: rows(1, 'still present') }]);
  assert.strictEqual(t3.left, 1);

  // No verification to read: the executor's own numbers, which the report and run log use.
  const t4 = totals([{ counts: { deleted: 2, quarantined: 1, pending: 0, failed: 1, refused: 0 }, verification: [] }]);
  assert.strictEqual(t4.removed, 3);
  assert.strictEqual(t4.left, 1);
});

test('every string the app asks t() for has an Arabic entry', () => {
  const i18n = fs.readFileSync(path.join(__dirname, '..', 'ui', 'i18n.js'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'ui', 'app.js'), 'utf8');
  const keys = new Set();
  for (const m of i18n.matchAll(/^  '((?:[^'\\]|\\.)*)':/gm)) keys.add(m[1].replace(/\\'/g, "'"));
  for (const m of i18n.matchAll(/^  "((?:[^"\\]|\\.)*)":/gm)) keys.add(m[1]);

  // Every literal passed to t() must resolve. This is the check that fails the build when a
  // new string is added to the app and not to the dictionary.
  const missing = [];
  for (const m of app.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)) {
    const key = m[1].replace(/\\'/g, "'");
    // 'phase.' is a prefix completed at runtime with a phase name; each has its own entry.
    if (key.endsWith('.')) continue;
    if (!keys.has(key)) missing.push(key);
  }
  assert.deepEqual(missing, [], 'strings with no Arabic: ' + missing.join(' | '));

  // And the strings he would see on the first screen of each page really are routed.
  for (const needed of ['Caches', 'Old installers', 'Empty folders', 'Orphaned files', 'Dead registry', 'Unused apps',
    'Sweep', 'Pending reboot', 'Restore points', 'queued', 'working', 'gone', 'failed', 'Reading drive',
    'Nothing is ticked', 'Restored', 'Deleted', 'Rescan', 'Cancel', 'Done', 'Close', 'Manage',
    'Temporary files', 'Chrome cache', 'Firefox cache', 'Windows Update download cache',
    'phase.restore-point', 'phase.verify', 'delete at reboot', 'replace at reboot', 'run once at sign-in',
    'hidden by the filter', 'No admin', 'Restart as administrator', 'Path copied']) {
    assert.ok(keys.has(needed), 'missing Arabic for: ' + needed);
  }
});


/* ---------------- 4.3.0 patch: the ps home, the atomic update, and the data-drive rule ---------------- */

test('ps scripts are loaded from the copy an app update replaces', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-ps-'));
  const stale = path.join(dir, 'resources-ps');
  fs.mkdirSync(stale, { recursive: true });
  fs.writeFileSync(path.join(stale, 'admin.ps1'), '# stale');
  const psPath = require.resolve('../core/ps');
  const saved = process.resourcesPath;
  delete require.cache[psPath];
  Object.defineProperty(process, 'resourcesPath', { value: dir, configurable: true });
  try {
    const ps = require('../core/ps');
    const resolved = ps.psDir();
    // resources\ps exists here and is deliberately stale: the app-local one must still win.
    assert.equal(resolved, path.join(__dirname, '..', 'ps'));
    assert.ok(fs.existsSync(path.join(resolved, 'admin.ps1')));
  } finally {
    Object.defineProperty(process, 'resourcesPath', { value: saved, configurable: true });
    delete require.cache[psPath];
  }
});

test('an app update that cannot be unpacked leaves the version that is running alone', async () => {
  const update = require('../core/update');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-upd-'));
  // The launcher layout: resources\app holds the launcher, the pointer and one folder per version.
  const base = path.join(dir, 'app');
  const versionDir = path.join(base, 'versions', '4.8.0');
  fs.mkdirSync(versionDir, { recursive: true });
  fs.writeFileSync(path.join(base, 'launcher.js'), '// launcher');
  fs.writeFileSync(path.join(base, 'current.json'), JSON.stringify({ version: '4.8.0', previous: '' }));
  fs.writeFileSync(path.join(versionDir, 'package.json'), '{"version":"4.8.0"}');
  const zipFile = path.join(dir, 'broken.zip');
  fs.writeFileSync(zipFile, 'this is not a zip at all');
  // Pretend it was verified, so the failure has to come from the unpack step.
  update.writeState({ downloadedSha256: require('crypto').createHash('sha256').update(fs.readFileSync(zipFile)).digest('hex'), latestVersion: '4.9.0' });
  const r = await update.installVersion(zipFile, base, { prove: async () => ({ ok: true }) });
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'extract');
  assert.ok(fs.existsSync(path.join(versionDir, 'package.json')), 'the running version is still there');
  assert.equal(JSON.parse(fs.readFileSync(path.join(base, 'current.json'), 'utf8')).version, '4.8.0', 'the pointer never moved');
  assert.deepEqual(fs.readdirSync(path.join(base, 'versions')).filter((n) => n.indexOf('.staging-') === 0), [], 'no half-written version is left behind');
});

test('an install from before the launcher layout is refused instead of moved', async () => {
  const update = require('../core/update');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-old-'));
  // The old layout: the app itself is resources\app, which is what an app zip cannot safely replace.
  const appDir = path.join(dir, 'app');
  fs.mkdirSync(path.join(appDir, 'core'), { recursive: true });
  fs.writeFileSync(path.join(appDir, 'package.json'), '{"version":"4.8.0"}');
  fs.writeFileSync(path.join(appDir, 'core', 'update.js'), '// poof');
  const zipFile = path.join(dir, 'update.zip');
  fs.writeFileSync(zipFile, 'nothing');
  update.writeState({ downloadedSha256: require('crypto').createHash('sha256').update(fs.readFileSync(zipFile)).digest('hex') });
  const r = await update.installVersion(zipFile, appDir);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'needs-installer');
  assert.ok(fs.existsSync(path.join(appDir, 'core', 'update.js')), 'the install is untouched');
});

test('a version that will not start is dropped and the pointer stays where it was', async () => {
  const update = require('../core/update');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-bad-'));
  const base = path.join(dir, 'app');
  const running = path.join(base, 'versions', '4.8.0');
  fs.mkdirSync(running, { recursive: true });
  fs.writeFileSync(path.join(base, 'launcher.js'), '// launcher');
  fs.writeFileSync(path.join(base, 'current.json'), JSON.stringify({ version: '4.8.0', previous: '' }));
  fs.writeFileSync(path.join(running, 'package.json'), '{"version":"4.8.0"}');
  // A real zip whose tree is a POOF, built by the reader's own writer so the test needs no tools.
  const zip = require('../core/zip');
  const src = path.join(dir, 'src');
  for (const d of ['electron', 'core', 'ui', 'ps']) fs.mkdirSync(path.join(src, d), { recursive: true });
  for (const f of ['package.json', 'electron/main.js', 'core/update.js', 'core/ps.js', 'ui/index.html', 'ui/style.css', 'ps/admin.ps1', 'ps/signature.ps1']) {
    fs.writeFileSync(path.join(src, f), f === 'package.json' ? '{"version":"4.9.0"}' : '// file');
  }
  const zipFile = path.join(dir, 'update.zip');
  zip.create(src, zipFile);
  update.writeState({ downloadedSha256: require('crypto').createHash('sha256').update(fs.readFileSync(zipFile)).digest('hex'), latestVersion: '4.9.0' });
  const r = await update.installVersion(zipFile, base, { prove: async () => ({ ok: false, why: 'its selftest exited with 1' }) });
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'selftest');
  assert.equal(JSON.parse(fs.readFileSync(path.join(base, 'current.json'), 'utf8')).version, '4.8.0', 'POOF still starts the version that worked');
  assert.equal(fs.existsSync(path.join(base, 'versions', '4.9.0')), false, 'the version that would not start is gone');
});

test('an update that passes its proof flips the pointer and keeps the version it replaced', async () => {
  const update = require('../core/update');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-good-'));
  const base = path.join(dir, 'app');
  const running = path.join(base, 'versions', '4.8.0');
  fs.mkdirSync(running, { recursive: true });
  fs.writeFileSync(path.join(base, 'launcher.js'), '// launcher');
  fs.writeFileSync(path.join(base, 'current.json'), JSON.stringify({ version: '4.8.0', previous: '' }));
  fs.writeFileSync(path.join(running, 'package.json'), '{"version":"4.8.0"}');
  const zip = require('../core/zip');
  const src = path.join(dir, 'src');
  for (const d of ['electron', 'core', 'ui', 'ps']) fs.mkdirSync(path.join(src, d), { recursive: true });
  for (const f of ['package.json', 'electron/main.js', 'core/update.js', 'core/ps.js', 'ui/index.html', 'ui/style.css', 'ps/admin.ps1', 'ps/signature.ps1']) {
    fs.writeFileSync(path.join(src, f), f === 'package.json' ? '{"version":"4.9.0"}' : '// file');
  }
  const zipFile = path.join(dir, 'update.zip');
  zip.create(src, zipFile);
  update.writeState({ downloadedSha256: require('crypto').createHash('sha256').update(fs.readFileSync(zipFile)).digest('hex'), latestVersion: '4.9.0' });
  let proved = '';
  const r = await update.installVersion(zipFile, base, { prove: async (b, v) => { proved = v; return { ok: true }; } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(proved, '4.9.0', 'the new version is the one that has to prove itself');
  const pointer = JSON.parse(fs.readFileSync(path.join(base, 'current.json'), 'utf8'));
  assert.equal(pointer.version, '4.9.0');
  assert.equal(pointer.previous, '4.8.0');
  assert.ok(fs.existsSync(path.join(base, 'versions', '4.8.0', 'package.json')), 'the version he was on is still on disk to fall back to');
});

test('pruning keeps the version that runs and the one it replaced', () => {
  const update = require('../core/update');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-prune-'));
  for (const v of ['4.6.0', '4.7.0', '4.8.0', '4.8.1']) fs.mkdirSync(path.join(dir, 'versions', v), { recursive: true });
  fs.writeFileSync(path.join(dir, 'current.json'), JSON.stringify({ version: '4.8.1', previous: '4.8.0' }));
  const out = update.pruneVersions(dir);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'versions')).sort(), ['4.8.0', '4.8.1']);
  assert.deepEqual(out.removed.sort(), ['4.6.0', '4.7.0']);
});

test('another drive only offers what is recognisably a leftover', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'core', 'sweep.js'), 'utf8');
  // The protected names are there, and a plain data folder can never be offered.
  for (const name of ["'program files'", "'program files (x86)'", "'programdata'", "'users'", "'onedrivetemp'", "'$windows.~bt'", "'$windows.~ws'"]) {
    assert.ok(src.includes(name), 'missing protected name: ' + name);
  }
  assert.ok(src.includes('LEFTOVER_NAME'), 'the leftover-name rule must exist');
  assert.ok(src.includes('leftoverShaped(name)'), 'and it must gate the other-drive folders');
});

test('clean id: a plan item and its executor entry build the same string', () => {
  const { cleanId } = require('../core/cleanid');
  assert.strictEqual(cleanId({ path: 'C:\\Apps\\Demo' }), 'p:C:\\Apps\\Demo');
  assert.strictEqual(cleanId({ key: 'HKLM\\Software\\Demo' }), 'k:HKLM\\Software\\Demo|');
  assert.strictEqual(cleanId({ key: 'HKLM\\Software\\Demo', valueName: 'Path' }), 'k:HKLM\\Software\\Demo|Path');
  assert.strictEqual(cleanId({ id: 'x1' }), 'i:x1');
  assert.strictEqual(cleanId(null), '');
  // Whatever the item carries, recomputing from its own fields must give the stored id,
  // otherwise the screen waits forever for a row the executor already reported.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-cleanid-'));
  fs.mkdirSync(path.join(dir, 'Demo'), { recursive: true });
  const folder = path.join(dir, 'Demo');
  const app = { id: 'c', name: 'Demo', installLocation: folder, keyPath: 'HKLM\\Software\\DemoVendor' };
  const scan = { paths: [{ path: folder, reason: 'install' }], keys: [{ key: 'HKLM\\Software\\DemoVendor' }], services: [], tasks: [], startup: [], shortcuts: [] };
  const plan = buildPlan(app, scan, {});
  const items = plan.steps.flatMap((s) => s.items || []).filter((i) => i.cleanId);
  // The registry item always plans (a POSIX temp folder is not a valid Windows target, so the
  // path step is left out here; on Windows both steps carry an id).
  assert.ok(items.length >= 1, 'the plan carries clean ids');
  for (const item of items) assert.strictEqual(item.cleanId, cleanId(item), 'clean id disagrees for ' + (item.path || item.key));
});

test('counts: each language counts in its own forms', () => {
  const vm = require('vm');
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'ui', 'i18n.js'), 'utf8'), sandbox);
  const c = sandbox.window.POOF_COUNT;
  assert.ok(c && c.en && c.ar, 'both languages are there');
  assert.strictEqual(c.en(0), '0 programs on this machine');
  assert.strictEqual(c.en(1), '1 program on this machine');
  assert.strictEqual(c.en(12), '12 programs on this machine');
  assert.strictEqual(c.ar(0), 'لا برامج على هذا الجهاز');
  assert.strictEqual(c.ar(1), 'برنامج واحد على هذا الجهاز');
  assert.strictEqual(c.ar(2), 'برنامجان على هذا الجهاز');
  assert.strictEqual(c.ar(3), '3 برامج على هذا الجهاز');
  assert.strictEqual(c.ar(10), '10 برامج على هذا الجهاز');
  assert.strictEqual(c.ar(11), '11 برنامجًا على هذا الجهاز');
  assert.strictEqual(c.ar(12), '12 برنامجًا على هذا الجهاز');
});

test('classification: drivers, runtimes and updaters are Windows, not Default apps', () => {
  const { classify } = require('../core/scanner');
  const windows = [
    { name: 'NVIDIA Graphics Driver 566.36', publisher: 'NVIDIA Corporation' },
    { name: 'NVIDIA App', publisher: 'NVIDIA Corporation' },
    { name: 'NVIDIA GeForce Experience', publisher: 'NVIDIA Corporation' },
    { name: 'AMD Software: Adrenalin Edition', publisher: 'Advanced Micro Devices, Inc.' },
    { name: 'Realtek High Definition Audio Driver', publisher: 'Realtek Semiconductor Corp.' },
    { name: 'Intel(R) Wireless Bluetooth(R)', publisher: 'Intel Corporation' },
    { name: 'Intel Graphics Command Center', publisher: 'Intel Corporation' },
    { name: 'Qualcomm USB Driver', publisher: 'Qualcomm' },
    { name: 'Broadcom Bluetooth Software', publisher: 'Broadcom' },
    { name: 'MediaTek Wi-Fi Driver', publisher: 'MediaTek' },
    { name: 'Java 8 Update 411', publisher: 'Oracle Corporation' },
    { name: 'Microsoft Visual C++ 2015-2022 Redistributable (x64)', publisher: 'Microsoft Corporation' },
    { name: 'Microsoft .NET Runtime - 8.0.11', publisher: 'Microsoft Corporation' },
    { name: 'Dell SupportAssist', publisher: 'Dell Inc.' },
    { name: 'HP Support Assistant', publisher: 'HP Inc.' },
    { name: 'Lenovo Vantage Service', publisher: 'Lenovo' },
    { name: 'Windows Driver Package', publisher: '' },
    { name: 'Something Unnamed' }
  ];
  for (const a of windows) assert.strictEqual(classify(a), 'system', 'should be Windows: ' + a.name);

  // A real program from the same publishers is his, not a Windows component.
  const mine = [
    { name: 'GeForce NOW', publisher: 'NVIDIA Corporation' },
    { name: 'VirtualBox 7.0.12', publisher: 'Oracle Corporation' },
    { name: 'Intel Unison', publisher: 'Intel Corporation' },
    { name: 'Spotify', publisher: 'Spotify AB' },
    { name: 'Battlefield 1', publisher: 'Electronic Arts, Inc.' },
    { name: 'Node.js 22.12.0', publisher: 'OpenJS Foundation' },
    { name: 'Minecraft Launcher', publisher: 'Mojang Studios' },
    { name: 'GlassWire 3.9', publisher: 'GlassWire' },
    { name: 'BlueStacks 5', publisher: 'now.gg, Inc.' },
    { name: 'Vanguard', publisher: 'Riot Games, Inc.' }
  ];
  for (const a of mine) assert.strictEqual(classify(a), 'apps', 'should be a Default app: ' + a.name);

  assert.strictEqual(classify({ isStore: true, name: 'WhatsApp', publisher: 'WhatsApp LLC' }), 'store');
});

test('order: names sort naturally, and a tie keeps a fixed order', () => {
  const { sortByName } = require('../core/namesort');
  const names = ['Node.js 9', 'node.js 22', 'Node.js 3', 'Alpha', 'Beta 10', 'Beta 2'];
  const sorted = sortByName(names.map((n) => ({ id: n, name: n }))).map((x) => x.name);
  assert.deepStrictEqual(sorted, ['Alpha', 'Beta 2', 'Beta 10', 'Node.js 3', 'Node.js 9', 'node.js 22']);
  const tie = [{ id: 'b', name: 'Same' }, { id: 'a', name: 'Same' }];
  assert.deepStrictEqual(sortByName(tie).map((x) => x.id), ['a', 'b']);
  assert.deepStrictEqual(sortByName(tie).map((x) => x.id), sortByName(tie).map((x) => x.id));
});

test('every child_process call in the shipped code is actually imported', () => {
  // 4.2.0 shipped a `spawn(...)` that was never destructured, so pressing Check for
  // updates downloaded the whole installer and then threw "spawn is not defined".
  const fns = ['spawn', 'execFile', 'exec', 'fork', 'execSync', 'spawnSync'];
  const files = ['electron/main.js', ...fs.readdirSync(path.join(__dirname, '..', 'core')).filter((f) => f.endsWith('.js')).map((f) => path.join('core', f))];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
    const m = src.match(/const \{([^}]*)\} = require\('child_process'\)/);
    const imported = m ? m[1].split(',').map((x) => x.trim().split(':').pop().trim()) : [];
    for (const fn of fns) {
      const used = new RegExp('(^|[^\\w.])' + fn + '\\(').test(src);
      if (!used) continue;
      const declared = imported.includes(fn) || new RegExp('function\\s+' + fn + '\\s*\\(').test(src) || new RegExp('const\\s+' + fn + '\\s*=').test(src);
      assert.ok(declared, rel + ' calls ' + fn + '() but never imports or defines it');
    }
  }
});

/* ---------------- 4.6.1: the helper's arguments never travel on a command line ---------------- */

test('pressing Install starts the installer window and closes POOF, with nothing silent in between', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  const update = fs.readFileSync(path.join(__dirname, '..', 'core', 'update.js'), 'utf8');
  // The handler the Install button reaches: run the installer's own window, then quit so it can
  // replace the files that are running. No helper, no app-zip branch, no /S.
  assert.ok(main.includes('await update.install(st.downloadedFile)'), 'the handler must run the installer');
  assert.ok(main.includes('return { ok: true, kind: \'installer\', ui: true'), 'it must report the window, not a silent install');
  assert.ok(main.includes('app.exit(0)'), 'POOF has to close for the installer to replace its files');
  // The in-place app zip is what left 4.8.3 unable to start, and it is still gone: no helper,
  // no writing over the files that are running. What replaced it is a payload that is unpacked
  // into a version folder of its own and switched to by a pointer, so the rule this test keeps
  // is not "no app payload" but "never in place".
  assert.ok(!main.includes('update.installVersion('), 'nothing unpacks a payload over the files that are running');
  // The old silent flags are still answered, and the answer is a refusal: a build on a machine
  // that is told to run one must say so rather than open a window with no app in it.
  const legacy = /--apply-app-update'\)\) \{[\s\S]{0,400}?noteFailure\(/.test(main);
  assert.ok(legacy, 'the old silent flags must only refuse');
  assert.ok(main.includes('await installSmall()'), 'the payload path goes through the staged install');
  assert.ok(update.includes('async function installApp('), 'the staged install lives in core/update.js');
  assert.ok(update.includes('appupdate.stage('), 'the staged install is the hardlinked one, not an unpack over the running files');
  assert.ok(!main.includes("['--apply-app-update']"), 'nothing starts the silent helper any more');
  assert.ok(!main.includes("['--apply-update', st.downloadedFile]"), 'nothing starts the silent installer any more');
  assert.ok(update.includes("spawn(file, [],"), 'no arguments: the wizard, not /S');
});

test('the request the helper works from keeps a path with a space whole', () => {
  const update = require('../core/update');
  const appDir = 'C:\\Program Files\\POOF\\resources\\app';
  const file = 'C:\\Users\\someone\\AppData\\Local\\POOF\\Downloads\\POOF-App-4.6.1.zip';
  update.writeRequest({ file, appDir, sha256: 'abc123', pid: 4321 });
  const back = update.readRequest();
  assert.equal(back.appDir, appDir);
  assert.equal(back.file, file);
  assert.equal(back.sha256, 'abc123');
  assert.equal(back.pid, 4321);
  update.clearRequest();
  assert.deepEqual(update.readRequest(), {});
});


/* ---------------- 4.7.0: protected system paths, and a row that can always answer ---------------- */

test('a path inside Windows or Defender is refused, not merely warned about', () => {
  const safety = require('../core/safety');
  const sys = (process.env.SystemRoot || 'C:\\Windows');
  const pf = (process.env.ProgramFiles || 'C:\\Program Files');

  // The two shapes he saw in the queue: a driver under System32, and Defender's own files.
  for (const p of [
    sys + '\\System32\\drivers\\WdFilter.sys',
    sys + '\\System32\\Taskmgr.exe',
    pf + '\\Windows Defender\\MsMpEng.exe',
    pf + '\\Windows Defender Advanced Threat Protection\\MsSense.exe'
  ]) {
    const g = safety.assessPath(p);
    assert.equal(g.refuse, true, 'not refused: ' + p);
    assert.equal(g.code, 'protected', 'wrong code for ' + p + ': ' + g.code);
    assert.ok(g.reason && g.reason.length > 20, 'a refusal has to say why');
  }

  // A normal program folder is still a normal program folder.
  const ok = safety.assessPath(pf + '\\Some App\\app.exe');
  assert.notEqual(ok.refuse, true, 'an ordinary program must not be refused');
  assert.equal(safety.refuseForQueue(pf + '\\Some App\\app.exe'), null);

  // And the queue's own question answers the same way.
  assert.ok(safety.refuseForQueue(sys + '\\System32\\drivers\\WdFilter.sys'));
  assert.ok(safety.refuseForQueue(pf + '\\Windows Defender\\MsMpEng.exe'));
});

test('a plan never carries a system path, even when a leftover scan offers one', () => {
  const { buildPlan } = require('../core/plan');
  const safety = require('../core/safety');
  const sys = (process.env.SystemRoot || 'C:\\Windows');
  const pf = (process.env.ProgramFiles || 'C:\\Program Files');
  const app = { id: 'a1', name: 'Screenbox', keyPath: 'HKLM\\Software\\Screenbox', installLocation: sys + '\\System32' };
  const scan = {
    paths: [{ path: pf + '\\Windows Defender', reason: 'matched the name' }, { path: sys + '\\System32\\drivers\\WdFilter.sys', reason: 'matched the name' }],
    keys: [], services: [], tasks: [], startup: [], shortcuts: []
  };
  const plan = buildPlan(app, scan, {});
  const paths = [];
  for (const step of plan.steps) for (const it of (step.items || [])) if (it.path) paths.push(it.path);
  for (const p of paths) {
    const g = safety.assessPath(p);
    assert.notEqual(g.refuse, true, 'a protected path reached the plan: ' + p);
  }
  // Each refused path is still reported, so the person is told why it stayed.
  assert.ok(plan.warnings.some((w) => /Windows|Defender/.test(w.reason || '')), 'the refusal must be explained');
});

test('a record with nothing to act on says so instead of planning an empty removal', () => {
  const { buildPlan } = require('../core/plan');
  const bare = { id: 'a2', name: '184968SteamPipe_Screenbox.exe' };
  const plan = buildPlan(bare, { paths: [], keys: [], services: [], tasks: [], startup: [], shortcuts: [] }, {});
  assert.equal(plan.nothingToDo, true, 'an entry with no folder, no uninstaller and no key cannot be a plan');
  assert.equal(plan.target, null);
  // The registry entry it came from is still removable, and that is a plan.
  const withKey = buildPlan({ id: 'a3', name: 'X', keyPath: 'HKLM\\Software\\X' }, { paths: [], keys: [], services: [], tasks: [], startup: [], shortcuts: [] }, {});
  assert.equal(withKey.nothingToDo, false);
});

test('a record that carries its own exe resolves to a real target', { skip: process.platform !== 'win32' }, () => {
  const fs = require('fs');
  const { buildPlan } = require('../core/plan');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-target-'));
  const exe = path.join(dir, 'Screenbox.exe');
  fs.writeFileSync(exe, 'not really a program');
  // No InstallLocation at all: the icon is the only path the record carries.
  const app = { id: 'a4', name: 'Screenbox', icon: exe + ',0' };
  const plan = buildPlan(app, { paths: [], keys: [], services: [], tasks: [], startup: [], shortcuts: [] }, {});
  assert.equal(plan.nothingToDo, false, 'the record carries an exe, so there is something to act on');
  assert.ok(plan.target && plan.target.path, 'a target must be resolved');
  assert.equal(plan.target.path.toLowerCase(), dir.toLowerCase(), 'the folder the exe sits in is the target');
  const paths = [];
  for (const step of plan.steps) for (const it of (step.items || [])) if (it.path) paths.push(it.path.toLowerCase());
  assert.ok(paths.includes(dir.toLowerCase()), 'the resolved folder is in the plan: ' + paths.join(', '));
});


/* ---------------- 4.7.0: the guard answers about the game, not about an installed service ------- */

test('the anti-cheat guard only protects Riot, and only while the game is open', () => {
  const guard = require('../core/guard');
  const pf = (process.env.ProgramFiles || 'C:\\Program Files');
  const pd = (process.env.ProgramData || 'C:\\ProgramData');

  // Riot's own trees are the ones it protects.
  assert.equal(guard.isRiotPath(pf + '\\Riot Games\\VALORANT\\live\\ShooterGame.exe'), true);
  assert.equal(guard.isRiotPath(pf + '\\Riot Vanguard\\vgk.sys'), true);
  assert.equal(guard.isRiotPath(pd + '\\Riot Games\\RiotClientInstalls.json'), true);

  // Everything else is not its business, however installed the machine is.
  assert.equal(guard.isRiotPath(pf + '\\Some App\\app.exe'), false);
  assert.equal(guard.isRiotPath('C:\\Users\\someone\\Downloads\\Screenbox'), false);
  assert.equal(guard.conflicts([pf + '\\Some App', 'C:\\Users\\someone\\Downloads\\x']), false);
  assert.equal(guard.conflicts([pf + '\\Some App', pf + '\\Riot Games\\VALORANT']), true);
});

test('a boot-start anti-cheat service is not "the game is open"', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'ps', 'vanguard.ps1'), 'utf8');
  // The service state answers whether Vanguard is installed, and vgc/vgk are boot-start, so it
  // is Running on any machine with Valorant on it. Activity is the game and its client only.
  assert.ok(src.includes('active'), 'the script must report activity separately from being loaded');
  assert.ok(src.includes('loaded'), 'being loaded is its own fact');
  const processLine = src.split('\n').find((l) => l.includes('Get-Process')) || '';
  assert.ok(/VALORANT-Win64-Shipping/.test(src), 'the game process is the signal');
  assert.ok(!/foreach \(\$p in @\([^)]*'vgc'/.test(src), 'the vgc service process is not a game');
  assert.ok(!/foreach \(\$p in @\([^)]*'vgk'/.test(src), 'the vgk driver process is not a game');
  assert.ok(!/if \(\$svc\.Status -eq 'Running'\) \{ \$out\.running/.test(src), 'a running boot-start service must not set running');
});

test('a driver is never handed to the reboot queue', () => {
  const safety = require('../core/safety');
  const pf = (process.env.ProgramFiles || 'C:\\Program Files');
  const g = safety.refuseForQueue(pf + '\\Some App\\driver.sys');
  assert.ok(g, 'a .sys must not reach the boot queue');
  assert.equal(g.code, 'driver');
  assert.equal(safety.refuseForQueue(pf + '\\Some App\\app.exe'), null);
});

test('the screen is told which reason a record cannot be acted on', () => {
  const { buildPlan } = require('../core/plan');
  const empty = { paths: [], keys: [], services: [], tasks: [], startup: [], shortcuts: [] };
  const none = buildPlan({ id: 'x', name: 'Ghost' }, empty, {});
  assert.equal(none.nothingToDo, true);
  assert.equal(none.noTargetReason, 'no-uninstaller');
  // A record that has an uninstaller can be acted on: running it is the removal, folder or no
  // folder, so it is a plan and the screen opens normally.
  const withUninstaller = buildPlan({ id: 'y', name: 'Gone', uninstallString: '"C:\\Nope\\uninstall.exe"' }, empty, {});
  assert.equal(withUninstaller.nothingToDo, false);
  assert.ok(withUninstaller.steps.some((st) => st.kind === 'run-uninstaller'));
});

test('the zero-byte entry he pressed answers instead of sitting on "Preparing removal"', () => {
  const { buildPlan } = require('../core/plan');
  const empty = { paths: [], keys: [], services: [], tasks: [], startup: [], shortcuts: [] };
  // Exactly the record from his video: a Windows entry, 0 B, no uninstaller, no folder on disk.
  const rec = { id: 'z', name: '184968SteamPipe_Screenbox.exe', sizeKB: 0, installLocation: '', uninstallString: '' };
  const plan = buildPlan(rec, empty, {});
  assert.equal(plan.nothingToDo, true, 'a record with nothing to act on must say so, not look busy');
  assert.equal(plan.noTargetReason, 'no-uninstaller');
  // And the same record with a folder it claims but that is not on the disk is its own reason.
  const ghost = buildPlan({ id: 'g', name: 'Gone', sizeKB: 0, installLocation: 'C:\\Nope\\Gone', uninstallString: 'C:\\Nope\\Gone\\uninstall.exe' }, empty, {});
  assert.equal(ghost.nothingToDo, false, 'an uninstaller is something to act on even with no folder');
});

test('a leftover is grouped under the program it belongs to', () => {
  const { ownerOfPath } = require('../core/sweep');
  assert.equal(ownerOfPath('C:\\Program Files\\Google\\Chrome\\User Data\\Cache'), 'Google');
  assert.equal(ownerOfPath('C:\\Program Files (x86)\\Inno Setup 6\\tmp\\x.tmp'), 'Inno Setup 6');
  assert.equal(ownerOfPath('C:\\Users\\A\\AppData\\Local\\npm-cache\\_cacache'), 'npm-cache');
  assert.equal(ownerOfPath('D:\\Games\\Battlefield 1\\x.bin'), '');
  assert.equal(ownerOfPath(''), '');
});

test('confidence: a leftover is scored, not guessed, and the subtraction protects a shared folder', () => {
  const c = require('../core/confidence');
  // Names: a perfect match, a loose one, and two that must never match.
  assert.equal(c.matchName('Google Chrome', 'Google Chrome'), 0);
  assert.equal(c.matchName('Google Chrome', 'Google'), 2);
  assert.equal(c.matchName('VLC', 'VLC'), -1, 'a four-letter name is never distinctive enough');
  assert.equal(c.matchName('Inno Setup 6', 'NVIDIA Corporation'), -1);
  // Levels, with BCU's boundaries.
  assert.equal(c.score([c.RECORDS.uninstallKey]).level, 'veryGood');
  assert.equal(c.score([c.RECORDS.explicit]).level, 'questionable');
  assert.equal(c.score([c.RECORDS.namePerfect, c.RECORDS.explicit, c.RECORDS.publisherMatch]).level, 'good');
  assert.equal(c.score([c.RECORDS.dirStillUsed]).level, 'bad');
  // Only a Good candidate is ticked by itself; nothing below zero is offered.
  assert.equal(c.preTicked(c.score([c.RECORDS.explicit, c.RECORDS.namePerfect])), true);
  assert.equal(c.preTicked(c.score([c.RECORDS.explicit])), false);
  assert.equal(c.offered(c.score([c.RECORDS.dirStillUsed])), false);
  // A folder another installed program lives inside loses more than the match gained.
  const shared = c.score([c.RECORDS.explicit, c.RECORDS.namePerfect, c.RECORDS.dirStillUsed]);
  assert.ok(shared.raw < 0, 'a shared folder must not be pre-ticked');
  // A name that does not match is not a candidate at all, whatever else is true of it.
  assert.equal(c.partsFor({ name: 'NVIDIA Corporation', path: 'C:\\Program Files\\NVIDIA' },
    { productName: 'Inno Setup 6', apps: [] }), null);
});

test('a row that says what it is keeps its score when its name matches no program', () => {
  const c = require('../core/confidence');
  // The screen showed empty folders with no level at all: the row had an owner inferred from the
  // folder it sat in, the name did not resemble that program, and the name gate dropped the whole
  // score. An empty folder is on the list because it is empty, so it must still be scored.
  const folder = c.partsFor(
    { kind: 'empty-folder', name: '.temp', path: 'C:\\Users\\u\\AppData\\Local\\.temp', evidence: { mtime: '2026-12-01T00:00:00.000Z' } },
    { productName: 'Some Other Program', apps: [], otherInstallLocations: [] }
  );
  assert.ok(folder, 'an empty folder is scored even when the program named for it does not match');
  const score = c.score(folder);
  assert.ok(score.codes.indexOf('empty-folder') !== -1);
  assert.equal(score.level, 'questionable', 'an empty folder reads as a maybe, not as a certainty');
  // With the folder also measured as having nothing inside, the score climbs by that much.
  const measured = c.score(folder.concat([c.RECORDS.noSubfolders]));
  assert.equal(measured.level, 'good');
  // The same empty folder with nothing named for it is scored the same way.
  const alone = c.partsFor(
    { kind: 'empty-folder', name: '.temp', path: 'C:\\Users\\u\\AppData\\Local\\.temp', evidence: { mtime: 'x' } },
    { productName: '', apps: [], otherInstallLocations: [] }
  );
  assert.equal(c.score(alone).level, score.level);
  // A registration that names a binary which is gone is the same case: the name is not the tie.
  const reg = c.partsFor(
    { kind: 'registry', key: 'HKLM\\SOFTWARE\\Don Ho', name: 'Don Ho', evidence: { exe: 'C:\\Program Files\\Don Ho\\don.exe' } },
    { productName: 'Inno Setup 6', apps: [], otherInstallLocations: [] }
  );
  assert.ok(reg && c.score(reg).codes.indexOf('binary-missing') !== -1);
});

test('an orphan with no uninstall record can still earn its place, and a shared folder cannot', () => {
  const c = require('../core/confidence');
  const R = c.RECORDS;
  // The uninstall key is gone, which is where BCU gets most of its weight. What is left: the
  // folder name, a signature from the publisher, a service pointing into the folder, and the
  // publisher still installed here.
  const strong = c.score([R.namePerfect, R.signedByPublisher, R.serviceInside, R.publisherStillInstalled, R.insideKnownFolder]);
  assert.equal(strong.raw, 12);
  assert.equal(c.preTicked(strong), true, 'strong surviving evidence must reach the pre-ticked band');
  // A folder whose name matches and nothing else: offered, never ticked by itself.
  const weak = c.score([R.namePerfect, R.insideKnownFolder]);
  assert.equal(weak.raw, 1);
  assert.equal(c.preTicked(weak), false);
  assert.equal(c.offered(weak), true);
  // The veto: another installed program lives inside this folder. No score outvotes it.
  const shared = c.score([R.namePerfect, R.signedByPublisher, R.serviceInside, R.publisherStillInstalled, R.insideKnownFolder, R.dirStillUsed]);
  assert.equal(c.offered(shared), false, 'a folder another program lives inside is never offered');
  assert.equal(c.preTicked(shared), false, 'and never ticked, whatever its score');
  // Executables still inside: offered, but never ticked by itself.
  const used = c.score([R.namePerfect, R.explicit, R.publisherMatch, R.executablesPresent]);
  assert.equal(c.offered(used), true);
  assert.equal(c.preTicked(used), false);
});

test('a vendor key whose program is gone is an orphan candidate, on surviving evidence only', () => {
  const c = require('../core/confidence');
  const parts = c.partsFor(
    { kind: 'registry', key: 'HKLM\\SOFTWARE\\Don Ho', name: 'Don Ho', owner: 'Don Ho', vendorKey: true, recordedPath: true },
    { productName: 'Don Ho', apps: [], otherInstallLocations: [] }
  );
  assert.ok(parts, 'a vendor key with a recorded path is a candidate');
  const score = c.score(parts);
  assert.ok(score.codes.indexOf('vendor-key') !== -1, 'the vendor key itself is evidence');
  assert.ok(score.codes.indexOf('recorded-path') !== -1, 'the path it records is evidence');
  // No uninstall key and no signature: offered, never ticked by itself.
  assert.equal(c.offered(score), true);
  assert.equal(c.preTicked(score), false);
  // The same key, once the name matches a publisher that is still installed, can be pre-ticked.
  const strong = c.score(parts.concat([c.RECORDS.signedByPublisher, c.RECORDS.publisherStillInstalled]));
  assert.equal(c.preTicked(strong), true);
});

/* ---------------- 4.7.0: a program is its identity, not its name ---------------- */

test('identity: the same record always resolves the same way, and two programs never collide', () => {
  const id = require('../core/identity');
  const a = { name: 'Screenbox', keyPath: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Screenbox' };
  const b = { name: 'Screenbox', keyPath: 'HKEY_LOCAL_MACHINE\\SOFTWARE\\MICROSOFT\\WINDOWS\\CURRENTVERSION\\UNINSTALL\\SCREENBOX' };
  assert.equal(id.forApp(a), id.forApp(b), 'hive alias and case do not change the identity');
  assert.ok(id.forApp(a).startsWith('win32:hklm:64:'));
  assert.equal(id.same(a, b), true);

  // A different key is a different program, whatever it is called.
  const c = { name: 'Screenbox', keyPath: 'HKLM\\SOFTWARE\\WOW6432Node\\Screenbox' };
  assert.notEqual(id.forApp(a), id.forApp(c));
  assert.equal(id.same(a, c), false);

  // A Store package is its family name.
  assert.equal(id.forApp({ isStore: true, packageFamilyName: 'Vendor.App_abc' }), 'appx:Vendor.App_abc');

  // No key, no identity: the app says so instead of inventing one from the name.
  assert.equal(id.forApp({ name: 'Screenbox' }), '');
  assert.equal(id.same({ name: 'X' }, { name: 'X' }), false, 'two nameless records are not the same program');

  // The snapshot the plan carries is the record, plus its identity.
  const snap = id.snapshot(a);
  assert.equal(snap.identity, id.forApp(a));
  assert.equal(snap.name, 'Screenbox');
  assert.equal(snap.keyPath, a.keyPath);
});

test('the welcome screen is not a stored state: nothing about it is written to settings', () => {
  // It played once after install for a while, and a first launch that happened during a broken
  // update meant he never saw it. He asked for it on every launch, so there is no flag to store
  // and nothing for an update to reset.
  const settings = fs.readFileSync(path.join(__dirname, '..', 'core', 'settings.js'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'ui', 'app.js'), 'utf8');
  assert.ok(!/welcomed/.test(settings), 'settings must not carry a welcome flag');
  assert.ok(!/welcomed/.test(app), 'the window must not read or write a welcome flag');
  assert.ok(/if \(S\.view === 'home'\) bootMotion\(\);/.test(app), 'the opening plays on every launch');
});
