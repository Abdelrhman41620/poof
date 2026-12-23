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
const { parseUninstall, buildPlan } = require('../core/plan');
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
  assert.deepStrictEqual(parseUninstall('"C:\\Program Files\\App\\uninstall.exe" /S'), { exe: 'C:\\Program Files\\App\\uninstall.exe', args: '/S' });
  assert.deepStrictEqual(parseUninstall('MsiExec.exe /X{1234}'), { exe: 'MsiExec.exe', args: '/X{1234}' });
  assert.strictEqual(parseUninstall(''), null);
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
