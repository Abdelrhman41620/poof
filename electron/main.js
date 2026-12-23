'use strict';
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

const scanner = require('../core/scanner');
const leftovers = require('../core/leftovers');
const { buildPlan } = require('../core/plan');
const { executePlan } = require('../core/execute');
const elevate = require('../core/elevate');
const quarantine = require('../core/quarantine');
const files = require('../core/files');
const paths = require('../core/paths');
const { writeReport } = require('../core/report');
const restore = require('../core/restore');
const { Worker } = require('worker_threads');
const { runJson } = require('../core/ps');
const firmware = require('../core/firmware');
const settings = require('../core/settings');
const guard = require('../core/guard');

const isWin = process.platform === 'win32';

/* ---------------- background worker ----------------
 * Scanning the registry, walking leftover folders and building a plan all happen in a
 * worker thread. The window never waits on them, and cancelling terminates the worker,
 * which takes its PowerShell children with it.
 */
let worker = null;
let workerSeq = 0;
const jobs = new Map();

function getWorker() {
  if (worker) return worker;
  worker = new Worker(path.join(__dirname, '..', 'core', 'worker.js'));
  worker.on('message', (msg) => {
    const job = jobs.get(msg.id);
    if (!job) return;
    if (msg.progress) {
      if (win) win.webContents.send('plan:event', { kind: 'scan', phase: msg.progress.phase });
      return;
    }
    jobs.delete(msg.id);
    if (msg.ok) job.resolve(msg.result);
    else job.reject(new Error(msg.error || 'worker failed'));
  });
  worker.on('error', (e) => {
    for (const [, job] of jobs) job.reject(e);
    jobs.clear();
    worker = null;
  });
  worker.on('exit', () => { worker = null; });
  return worker;
}

function runJob(type, payload, timeoutMs = 300000) {
  return new Promise((resolve, reject) => {
    const id = ++workerSeq;
    jobs.set(id, { resolve, reject });
    const timer = setTimeout(() => {
      if (jobs.has(id)) { jobs.delete(id); reject(new Error('job timed out')); cancelWorker(); }
    }, timeoutMs);
    const wrapped = { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } };
    jobs.set(id, wrapped);
    getWorker().postMessage(Object.assign({ id, type }, payload));
  });
}

function cancelWorker() {
  if (!worker) return;
  try { worker.terminate(); } catch (_) {}
  worker = null;
  for (const [, job] of jobs) job.reject(new Error('cancelled'));
  jobs.clear();
}
let win = null;
let abortFlag = false;
const iconCache = new Map();

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: isWin ? { color: '#0f1115', symbolColor: '#cfd3da', height: 44 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.setMenu(null);
  win.loadFile(path.join(__dirname, '..', 'ui', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; });
}

async function iconFor(p) {
  if (!p) return null;
  const clean = String(p).replace(/^"|"$/g, '').replace(/,\s*-?\d+\s*$/, '').trim();
  if (!clean) return null;
  if (iconCache.has(clean)) return iconCache.get(clean);
  let url = null;
  try {
    if (fs.existsSync(clean)) {
      const img = await app.getFileIcon(clean, { size: 'large' });
      if (img && !img.isEmpty()) url = img.toDataURL();
    }
  } catch (_) {}
  iconCache.set(clean, url);
  return url;
}

ipcMain.handle('app:info', async () => ({
  version: app.getVersion(),
  platform: process.platform,
  dataDir: paths.base,
  isWin
}));

ipcMain.handle('admin:check', async (_e, force) => {
  if (!isWin) return { isAdmin: false, info: null, error: 'not windows' };
  const s = await elevate.detect(!!force);
  return { isAdmin: s.isAdmin, info: s.info, error: s.error || '' };
});

ipcMain.handle('admin:relaunch', async () => {
  if (!isWin) return { launched: false, error: 'not windows' };
  const r = await elevate.relaunchElevated();
  if (r.launched) setTimeout(() => app.quit(), 350);
  return r;
});

ipcMain.handle('apps:scan', async (_e, opts = {}) => {
  if (!isWin) return { apps: [], error: 'not windows' };
  return runJob('scan-apps', { opts });
});

ipcMain.handle('jobs:cancel', async () => { cancelWorker(); return { ok: true }; });

ipcMain.handle('apps:icon', async (_e, p) => iconFor(p));

ipcMain.handle('plan:build', async (_e, payload = {}) => {
  if (!isWin) throw new Error('not windows');
  const target = payload.app;
  const opts = payload.opts || {};
  const defaults = settings.planOptions();
  return runJob('build-plan', {
    app: target,
    opts: Object.assign({ selfDir: app.getAppPath(), quarantineDir: paths.quarantine }, defaults, opts)
  });
});

ipcMain.handle('plan:execute', async (_e, payload = {}) => {
  if (!isWin) throw new Error('not windows');
  const g = await guard.check(true);
  if (g.running) {
    return { blocked: true, reason: guard.blockedMessage(g), guard: g };
  }
  const plan = payload.plan;
  const options = payload.options || {};
  for (const step of plan.steps) {
    if (options[step.id] === false) step.selected = false;
  }
  if (options.restorePoint === false) plan.options.restorePoint = false;
  if (options.quarantine === false) plan.options.quarantine = false;
  if (options.dryRun === true) plan.options.dryRun = true;
  if (options.skipRestorePoint === true) plan.options.skipRestorePoint = true;
  plan.options.confirmRisky = options.confirmRisky === true;
  abortFlag = false;
  const emit = (e) => { if (win) win.webContents.send('plan:event', e); };
  const result = await executePlan(plan, {
    selfDir: app.getAppPath(),
    shouldAbort: () => abortFlag
  }, emit);
  const rep = writeReport(result, plan);
  result.report = rep;
  return result;
});

ipcMain.handle('plan:abort', async () => { abortFlag = true; cancelWorker(); return { ok: true }; });

ipcMain.handle('restore:status', async () => (isWin ? restore.status() : { protectionEnabled: false, error: 'not windows' }));
ipcMain.handle('restore:enable', async () => (isWin ? restore.enable() : { ok: false, error: 'not windows' }));
ipcMain.handle('restore:finish', async () => (isWin ? restore.restoreFrequency() : { ok: true }));

ipcMain.handle('guard:check', async (_e, force) => (isWin ? guard.check(!!force) : { running: false, reason: '' }));

ipcMain.handle('settings:get', async () => settings.get());
ipcMain.handle('settings:set', async (_e, patch) => settings.set(patch));

ipcMain.handle('firmware:info', async () => (isWin ? firmware.info() : { error: 'not windows' }));
ipcMain.handle('firmware:reboot', async () => (isWin ? firmware.rebootToFirmware() : { rebooted: false, message: 'not windows' }));

ipcMain.handle('quarantine:list', async () => (isWin ? quarantine.listBatches() : []));
ipcMain.handle('quarantine:restore', async (_e, id) => quarantine.restoreBatch(id));
ipcMain.handle('quarantine:purge', async (_e, id) => quarantine.purgeBatch(id));

ipcMain.handle('tools:startup', async () => (isWin ? runJson('startup.ps1', [], { timeout: 60000 }) : []));
ipcMain.handle('tools:services', async () => (isWin ? runJson('services.ps1', [], { timeout: 90000 }) : []));
ipcMain.handle('tools:tasks', async () => (isWin ? runJson('tasks.ps1', [], { timeout: 90000 }) : []));
ipcMain.handle('tools:leftovers', async (_e, target) => (isWin ? leftovers.scanAll(target) : {}));

ipcMain.handle('tools:set-startup', async (_e, payload = {}) => {
  if (!isWin) return { ok: false };
  const it = payload.item || {};
  const args = ['-Kind', it.kind || 'run-key', '-Key', it.key || '', '-Name', it.name || '', '-Command', it.command || '', '-Scope', it.scope || 'machine'];
  if (payload.on) args.push('-Enable');
  return runJson('startup-toggle.ps1', args, { timeout: 45000 });
});

ipcMain.handle('tools:force-delete', async (_e, p) => {
  if (!isWin) throw new Error('not windows');
  return files.removePath(p, { selfDir: app.getAppPath(), quarantineDir: paths.quarantine });
});

ipcMain.handle('tools:open-path', async (_e, p) => {
  if (!p) return { ok: false };
  const target = fs.existsSync(p) ? p : path.dirname(p);
  shell.showItemInFolder(target);
  return { ok: true };
});

ipcMain.handle('tools:report', async (_e, p) => {
  if (p && fs.existsSync(p)) shell.openPath(p);
  return { ok: true };
});

async function runPendingCleanup(manifestFile) {
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    for (const p of manifest.files || []) {
      await files.removePath(p, { deferToReboot: false });
    }
    fs.rmSync(manifestFile, { force: true });
  } catch (_) {}
  try {
    execFile('reg', ['delete', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce', '/v', 'POOF-PendingCleanup', '/f']);
  } catch (_) {}
}

async function runSelftest() {
  const out = { version: app.getVersion(), at: new Date().toISOString(), platform: process.platform, checks: [] };
  const push = (name, ok, detail) => out.checks.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  push('windows', isWin, process.platform);
  const a = await elevate.detect(true);
  push('administrator', a.isAdmin, a.info && a.info.user);
  paths.ensure();
  const dir = path.join(paths.base, 'selftest-' + Date.now());
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'probe.txt');
  fs.writeFileSync(file, 'poof');
  const r = await files.removePath(file, {});
  push('delete-file', !fs.existsSync(file), r.status);
  const locked = path.join(dir, 'locked.txt');
  fs.writeFileSync(locked, 'poof');
  const fd = fs.openSync(locked, 'r');
  const r2 = await files.removePath(locked, { stopHolders: false });
  push('delete-open-file', !fs.existsSync(locked), r2.status);
  try { fs.closeSync(fd); } catch (_) {}
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  const fw = await firmware.info();
  push('firmware-read', !fw.error, fw.biosVendor || '');
  fs.writeFileSync(path.join(paths.base, 'selftest.json'), JSON.stringify(out, null, 2), 'utf8');
  return out;
}

if (process.argv.includes('--selftest')) {
  app.whenReady().then(async () => {
    let code = 1;
    try {
      const out = await runSelftest();
      code = out.checks.every((c) => c.ok) ? 0 : 1;
    } catch (_) {}
    app.exit(code);
  });
} else if (process.argv.includes('--cleanup-pending')) {
  const idx = process.argv.indexOf('--cleanup-pending');
  const manifest = process.argv[idx + 1];
  app.whenReady().then(async () => {
    await runPendingCleanup(manifest);
    app.quit();
  });
} else {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
    });
    app.setAppUserModelId('com.vyron.poof');
    app.whenReady().then(async () => {
      paths.ensure();
      if (isWin) {
        await elevate.detect();
        try { quarantine.expireOld(settings.get().purgeAfterDays); } catch (_) {}
      }
      createWindow();
    });
    app.on('window-all-closed', () => app.quit());
    app.on('will-quit', async () => { try { await restore.restoreFrequency(); } catch (_) {} });
  }
}
