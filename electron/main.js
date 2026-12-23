'use strict';
const { app, BrowserWindow, ipcMain, shell, Tray, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile, spawn } = require('child_process');

const scanner = require('../core/scanner');
const { sortByName } = require('../core/namesort');
const leftovers = require('../core/leftovers');
const { buildPlan } = require('../core/plan');
const elevate = require('../core/elevate');
const quarantine = require('../core/quarantine');
const files = require('../core/files');
const paths = require('../core/paths');
const report = require('../core/report');
const { writeReport } = report;
const restore = require('../core/restore');
const pending = require('../core/pending');
const { Worker } = require('worker_threads');
const { runJson } = require('../core/ps');
const firmware = require('../core/firmware');
const settings = require('../core/settings');
const guard = require('../core/guard');
const update = require('../core/update');
const downloads = require('../core/downloads');
const runlog = require('../core/runlog');
const netcount = require('../core/netcount');
const registry = require('../core/registry');

const isWin = process.platform === 'win32';

// The rig launches one instance per screen it photographs. They are not the person's app, so
// each gets its own data folder: two Chromium profiles cannot share one directory.
if (process.env.POOF_RIG === '1' && process.env.POOF_RIG_USERDATA) {
  try { app.setPath('userData', process.env.POOF_RIG_USERDATA); } catch (_) {}
}

/* ---------------- background worker ----------------
 * Scanning the registry, walking leftover folders and building a plan all happen in a
 * worker thread. The window never waits on them, and cancelling terminates the worker,
 * which takes its PowerShell children with it.
 */
let worker = null;
let workerSeq = 0;
let eventTap = null;
const jobs = new Map();

function getWorker() {
  if (worker) return worker;
  worker = new Worker(path.join(__dirname, '..', 'core', 'worker.js'));
  worker.on('message', (msg) => {
    // Executor events arrive one by one and go straight to the window. They are not
    // tied to a job reply, so they are forwarded before the job lookup.
    if (msg.event) {
      if (eventTap) { try { eventTap(msg.event); } catch (_) {} }
      if (win) win.webContents.send('plan:event', msg.event);
      return;
    }
    const job = jobs.get(msg.id);
    if (!job) return;
    if (msg.sweepProgress) {
      if (win) win.webContents.send('plan:event', Object.assign({ kind: 'sweep-progress' }, msg.sweepProgress));
      return;
    }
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

/* Ask the executor to stop at its next safe point. It answers within a moment because
 * every long step polls the flag. If it is wedged in something that cannot poll, the
 * thread is terminated after the grace period, which kills the PowerShell children too.
 */
function sendCancel() {
  if (!worker) return;
  try { worker.postMessage({ type: 'cancel' }); } catch (_) {}
}

function requestCancel(graceMs = 20000) {
  if (!worker) return;
  const w = worker;
  sendCancel();
  const timer = setTimeout(() => { if (worker === w) cancelWorker(); }, graceMs);
  if (timer.unref) timer.unref();
}

function cancelWorker(graceMs = 1200) {
  if (!worker) return;
  const w = worker;
  // Ask the worker to kill its PowerShell children before the thread goes. Terminating the
  // thread alone leaves them running on Windows, which is why a cancelled scan kept its
  // powershell.exe processes alive.
  try { w.postMessage({ type: 'cancel' }); } catch (_) {}
  const timer = setTimeout(() => { try { w.terminate(); } catch (_) {} }, graceMs);
  if (timer.unref) timer.unref();
  worker = null;
  for (const [, job] of jobs) job.reject(new Error('cancelled'));
  jobs.clear();
}
let win = null;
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

/* The installed programs, as the executor needs them: a name and where it lives.
 * The scan itself runs in the worker, so its cache lives in the worker's copy of the
 * module and never here. Main keeps its own copy from the result, and the renderer's
 * list is accepted as well, because it is the same list and it is already there. */
let guardApps = [];

function slimGuard(list) {
  return (list || [])
    .map((a) => ({ name: a && a.name, installLocation: a && a.installLocation }))
    .filter((a) => a.name && a.installLocation);
}

function appListForGuard(extra) {
  const byKey = new Map();
  for (const a of guardApps) byKey.set(String(a.name).toLowerCase() + '|' + String(a.installLocation).toLowerCase(), a);
  for (const a of slimGuard(extra)) byKey.set(String(a.name).toLowerCase() + '|' + String(a.installLocation).toLowerCase(), a);
  return [...byKey.values()];
}

ipcMain.handle('apps:scan', async (_e, opts = {}) => {
  if (!isWin) return { apps: [], error: 'not windows' };
  const res = await runJob('scan-apps', { opts });
  if (res && Array.isArray(res.apps) && res.apps.length) guardApps = slimGuard(res.apps);
  return res;
});

ipcMain.handle('jobs:cancel', async () => { cancelWorker(); return { ok: true }; });

/* Sweep runs in the same worker: a full disk read must never touch the process that owns
 * the window, and Stop has to reach it the same way it reaches the executor. */
ipcMain.handle('sweep:start', async (_e, opts = {}) => {
  if (!isWin) return { state: 'finished', items: [], totals: { items: 0, bytes: 0, files: 0, byKind: {} }, skipped: [], errors: ['not windows'] };
  return runJob('sweep', { opts: Object.assign({ selfDir: app.getAppPath(), quarantineDir: paths.quarantine }, opts) }, 3600000);
});
ipcMain.handle('sweep:cancel', async () => { requestCancel(); return { ok: true }; });

/* Cleaning what he ticked goes through the same executor as a removal: same restore point,
 * same verification, same report. Sweep only chooses the items. */
ipcMain.handle('sweep:clean', async (_e, payload = {}) => {
  if (!isWin) throw new Error('not windows');
  const items = Array.isArray(payload.items) ? payload.items : [];
  const g = await guard.check(true);
  if (g.running) return { blocked: true, reason: guard.blockedMessage(g), guard: g };
  const confirmedDanger = !!(payload.options && payload.options.confirmedDanger === true);
  const usable = items.filter((i) => !(i.risk === 'danger' && !confirmedDanger));
  const refusedDanger = items.length - usable.length;
  const uninstallItems = usable.filter((i) => i.action === 'uninstall');
  const pathItems = usable.filter((i) => i.action === 'delete-path' && i.path);
  const keyItems = usable.filter((i) => i.action === 'delete-key' && i.key);
  const startItems = usable.filter((i) => i.action === 'delete-startup-value');
  const plan = {
    app: { id: 'sweep', name: 'Sweep', version: '', installLocation: '', keyPath: '' },
    createdAt: new Date().toISOString(),
    steps: [],
    totals: { bytes: pathItems.reduce((a, i) => a + (i.bytes || 0), 0) },
    warnings: [],
    options: {
      restorePoint: payload.options && payload.options.restorePoint === false ? false : true,
      registryBackup: true,
      // Follows his own setting, and the page says which one is in force under the button.
      quarantine: payload.options && payload.options.quarantine === false ? false : true,
      stopProcesses: true,
      deferToReboot: true,
      runUninstaller: false,
      // The executor is the gate, not the renderer: a dangerous item only runs when the
      // person confirmed it in the dialog, and everything else keeps the scanner's risk.
      confirmRisky: confirmedDanger
    }
  };
  if (pathItems.length) {
    plan.steps.push({
      id: 'paths', kind: 'delete-path', label: 'Sweep', selected: true,
      items: pathItems.map((i) => ({
        cleanId: i.cleanId || ('p:' + i.path),
        path: i.path, bytes: i.bytes || 0, files: i.files || 0, exists: true,
        risk: i.risk === 'danger' ? 'danger' : i.risk === 'caution' ? 'caution' : 'ok',
        selected: true
      }))
    });
  }
  if (keyItems.length) {
    plan.steps.push({
      id: 'registry',
      kind: 'delete-registry',
      label: 'Sweep',
      selected: true,
      items: keyItems.map((i) => ({
        cleanId: i.cleanId || ('k:' + i.key + '|' + (i.valueName || i.name || '')),
        key: i.key, view: 'auto', selected: true, risk: 'ok'
      }))
    });
  }
  if (startItems.length) {
    plan.steps.push({
      id: 'startup',
      kind: 'delete-startup',
      label: 'Sweep',
      selected: true,
      items: startItems.map((i) => ({
        cleanId: i.cleanId || ('k:' + i.key + '|' + (i.valueName || i.name || '')),
        kind: 'run', key: i.key, name: i.valueName || i.name, selected: true
      }))
    });
  }
  if (!plan.steps.length) {
    return { blocked: false, counts: { deleted: 0, quarantined: 0, failed: 0 }, bytesFreed: 0, skippedUninstall: uninstallItems.length, refusedDanger };
  }
  const elev = await elevate.detect();
  const result = await runJob('execute-plan', {
    plan,
    selfDir: app.getAppPath(),
    isAdmin: !!(elev && elev.isAdmin),
    apps: appListForGuard(payload.apps)
  }, 3600000);
  const rep = writeReport(result, plan);
  result.report = rep;
  result.log = runlog.writeRun('sweep-clean', plan, result);
  result.skippedUninstall = uninstallItems.length;
  result.refusedDanger = refusedDanger;
  return result;
});

/* ---------------- update ---------------- */
function pushUpdate(payload) {
  if (win) win.webContents.send('update:event', payload);
}

ipcMain.handle('update:state', async () => {
  const d = update.dot(app.getVersion());
  return { version: app.getVersion(), dot: d.dot, state: d.state };
});

ipcMain.handle('update:check', async () => {
  pushUpdate({ type: 'checking' });
  const r = await update.check(app.getVersion());
  const d = update.dot(app.getVersion());
  pushUpdate({ type: 'state', dot: d.dot, result: r, state: d.state });
  return Object.assign({}, r, { dot: d.dot });
});

let updateAbort = false;
ipcMain.handle('update:download', async () => {
  updateAbort = false;
  const r = await update.download(app.getVersion(), (p) => pushUpdate({ type: 'progress', received: p.received, total: p.total }), () => updateAbort);
  pushUpdate({ type: 'downloaded', result: r });
  return r;
});

ipcMain.handle('update:cancel', async () => { updateAbort = true; return { ok: true }; });

// The downloads POOF is keeping: what is on disk, how big it is, and a way to clear it.
ipcMain.handle('downloads:list', async () => downloads.list());
ipcMain.handle('net:summary', async () => netcount.summary());
ipcMain.handle('net:clear', async () => netcount.clear());
ipcMain.handle('reports:list', async () => {
  paths.ensure();
  let files = [];
  try { files = fs.readdirSync(paths.reports).filter((f) => /\.json$/i.test(f)); } catch (_) { files = []; }
  const out = [];
  for (const f of files) {
    const full = path.join(paths.reports, f);
    let rec = null;
    try { rec = JSON.parse(fs.readFileSync(full, 'utf8')); } catch (_) { rec = null; }
    let st = null;
    try { st = fs.statSync(full); } catch (_) { st = null; }
    out.push({
      id: f.replace(/\.json$/i, ''),
      at: (st && st.mtime ? st.mtime.toISOString() : ''),
      size: (st && st.size) || 0,
      app: (rec && rec.result && rec.result.app && rec.result.app.name) || (rec && rec.plan && rec.plan.app && rec.plan.app.name) || '',
      version: (rec && rec.result && rec.result.app && rec.result.app.version) || '',
      counts: (rec && rec.result && rec.result.counts) || null,
      bytesFreed: (rec && rec.result && rec.result.bytesFreed) || 0,
      json: full,
      html: full.replace(/\.json$/i, '.html')
    });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
});
ipcMain.handle('downloads:clear', async () => ({ ok: true, removed: downloads.clear() }));

ipcMain.handle('update:install', async () => {
  const st = update.readState();
  if (!st.downloadedFile) return { ok: false, error: 'there is nothing downloaded to install' };
  let hash = '';
  try { hash = await update.hashFile(st.downloadedFile); } catch (e) { return { ok: false, error: 'the update could not be read' }; }
  if (!st.downloadedSha256 || hash !== st.downloadedSha256) return { ok: false, error: 'the update changed on disk after it was verified' };

  const appDir = app.getAppPath();
  if (st.downloadedKind === 'app') {
    // The app files only: no installer, no runtime download. A per-machine install cannot
    // write into Program Files from here, so that case goes through the elevated helper.
    const writable = update.canWrite(appDir);
    if (!writable) {
      const r = await update.spawnElevated(process.execPath, ['--apply-app-update', st.downloadedFile, appDir]);
      if (!r.ok) return { ok: false, error: r.error || 'the elevated helper could not start' };
    } else {
      try {
        spawn(process.execPath, ['--apply-app-update', st.downloadedFile, appDir], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    }
    pushUpdate({ type: 'installing' });
    setTimeout(() => app.exit(0), 300);
    return { ok: true, kind: 'app', elevated: !writable };
  }

  // POOF holds its own exe open. It quits first, a helper runs the installer to completion,
  // and only then does the helper start POOF again.
  try {
    spawn(process.execPath, ['--apply-update', st.downloadedFile], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  pushUpdate({ type: 'installing' });
  setTimeout(() => app.exit(0), 300);
  return { ok: true, kind: 'installer' };
});

ipcMain.handle('apps:icon', async (_e, p) => iconFor(p));

ipcMain.handle('plan:build', async (_e, payload = {}) => {
  if (!isWin) throw new Error('not windows');
  const target = payload.app;
  const opts = payload.opts || {};
  const defaults = settings.planOptions();
  return runJob('build-plan', {
    app: target,
    apps: appListForGuard(payload.apps),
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
  // The executor runs in the worker thread. This call returns when it is finished, but
  // it does not block the window: the main process is free while it waits.
  const elev = await elevate.detect();
  const result = await runJob('execute-plan', {
    plan,
    selfDir: app.getAppPath(),
    isAdmin: !!(elev && elev.isAdmin),
    apps: appListForGuard(payload.apps)
  }, 3600000);
  const rep = writeReport(result, plan);
  result.report = rep;
  result.log = runlog.writeRun('remove', plan, result);
  return result;
});

ipcMain.handle('plan:abort', async () => { requestCancel(); return { ok: true }; });

ipcMain.handle('restore:status', async () => (isWin ? restore.status() : { protectionEnabled: false, error: 'not windows' }));
ipcMain.handle('restore:enable', async () => (isWin ? restore.enable() : { ok: false, error: 'not windows' }));
ipcMain.handle('restore:finish', async () => (isWin ? restore.restoreFrequency() : { ok: true }));

ipcMain.handle('guard:check', async (_e, force) => (isWin ? guard.check(!!force) : { running: false, reason: '' }));

ipcMain.handle('settings:get', async () => settings.get());
ipcMain.handle('settings:set', async (_e, patch) => {
  const next = settings.set(patch);
  applyShellSettings(next);
  return next;
});

/* The two switches that used to do nothing: a login item Windows actually runs, and a tray
 * icon that exists while it is switched on. */
let tray = null;
function applyShellSettings(s0) {
  const s = s0 || {};
  try { app.setLoginItemSettings({ openAtLogin: !!s.startWithWindows, args: ['--tray'] }); } catch (_) {}
  if (s.tray && !tray) {
    try {
      tray = new Tray(path.join(__dirname, '..', 'assets', 'icon.ico'));
      tray.setToolTip('POOF');
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Open POOF', click: () => { if (win) { win.show(); win.focus(); } } },
        { type: 'separator' },
        { label: 'Quit', click: () => app.quit() }
      ]));
      tray.on('click', () => { if (win) { win.show(); win.focus(); } });
    } catch (_) { tray = null; }
  } else if (!s.tray && tray) {
    try { tray.destroy(); } catch (_) {}
    tray = null;
  }
}

ipcMain.handle('firmware:info', async () => (isWin ? firmware.info() : { error: 'not windows' }));
ipcMain.handle('firmware:reboot', async () => (isWin ? firmware.rebootToFirmware() : { rebooted: false, message: 'not windows' }));

ipcMain.handle('quarantine:list', async () => (isWin ? quarantine.listBatches() : []));
ipcMain.handle('quarantine:restore', async (_e, id) => quarantine.restoreBatch(id));
ipcMain.handle('quarantine:purge', async (_e, id) => quarantine.purgeBatch(id));

/* The registry, the service database and the scheduler hand their lists back in whatever
 * order they like. Every list is put in the same natural order before it reaches the screen. */
const ordered = (list) => sortByName(Array.isArray(list) ? list : []);
ipcMain.handle('tools:startup', async () => (isWin ? ordered(await runJson('startup.ps1', [], { timeout: 60000 })) : []));
ipcMain.handle('tools:services', async () => (isWin ? ordered(await runJson('services.ps1', [], { timeout: 90000 })) : []));
ipcMain.handle('tools:tasks', async () => (isWin ? ordered(await runJson('tasks.ps1', [], { timeout: 90000 })) : []));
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

ipcMain.handle('tools:pending', async () => (isWin ? pending.list() : { count: 0, items: [], error: 'not windows' }));
ipcMain.handle('tools:pending-clear', async (_e, opts = {}) => {
  if (!isWin) return { ok: false, error: 'not windows' };
  const scope = (opts && opts.scope) || 'own';
  if (scope === 'all') return pending.clearAll();
  if (Array.isArray(opts && opts.paths) && opts.paths.length) return pending.clear(opts.paths);
  return pending.clearOwn();
});

ipcMain.handle('restore:points', async () => (isWin ? restore.points() : { points: [], error: 'not windows' }));
ipcMain.handle('restore:remove', async (_e, seq) => (isWin ? restore.remove(seq) : { ok: false, error: 'not windows' }));
ipcMain.handle('restore:remove-all', async () => (isWin ? restore.removeAll() : { ok: false, error: 'not windows' }));

ipcMain.handle('tools:export-csv', async (_e, payload = {}) => {
  const result = payload.result;
  if (!result) return { ok: false, error: 'nothing to export' };
  try {
    const out = report.exportCsv(result, payload.plan || null);
    return { ok: true, path: out.csv };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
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
    try { pending.forget(manifest.files || []); } catch (_) {}
    fs.rmSync(manifestFile, { force: true });
  } catch (_) {}
  try {
    execFile('reg', ['delete', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce', '/v', 'POOF-PendingCleanup', '/f']);
  } catch (_) {}
}

async function runSelftest() {
  const out = { version: app.getVersion(), at: new Date().toISOString(), platform: process.platform, checks: [] };
  const push = (name, ok, detail) => out.checks.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  try {
    await selftestChecks(out, push);
  } catch (e) {
    // A check that throws must not take the result file with it. Without this, a crash
    // after the last successful check left a short list and no reason why.
    push('selftest-crashed', false, String((e && e.stack) || e).slice(0, 600));
  }
  fs.writeFileSync(path.join(paths.base, 'selftest.json'), JSON.stringify(out, null, 2), 'utf8');
  return out;
}

async function selftestChecks(out, push) {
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

  /* ---- Phase A checks. Each fix from the review is exercised here, because this run is
   * the only Windows machine we have. A check that cannot run is reported as failed,
   * never skipped silently.
   */
  const ps = (script, args) => runJson(script, args, { timeout: 120000 });
  const has = (o, k) => o && Object.prototype.hasOwnProperty.call(o, k);

  // 13: the restore-point state can be read without throwing.
  try {
    const rs = await restore.status();
    push('restore-read', rs && has(rs, 'protectionEnabled'), JSON.stringify(rs).slice(0, 160));
  } catch (e) { push('restore-read', false, e && e.message); }

  // 4: force delete on a path with spaces, the case that used to fail on every Program Files app.
  const spaced = path.join(dir, 'a b c');
  try {
    fs.mkdirSync(spaced, { recursive: true });
    fs.writeFileSync(path.join(spaced, 'one two.txt'), 'poof');
    const r4 = await files.removePath(spaced, { deferToReboot: false });
    push('force-delete-spaces', !fs.existsSync(spaced), r4.status);
  } catch (e) { push('force-delete-spaces', false, e && e.message); }

  // Hidden and System: the attributes that make a file invisible also block its deletion.
  try {
    const hiddenDir = path.join(dir, 'hidden and system');
    fs.mkdirSync(hiddenDir, { recursive: true });
    const hf = path.join(hiddenDir, 'invisible.dat');
    fs.writeFileSync(hf, 'poof');
    await new Promise((res) => execFile('attrib', ['+H', '+S', hf], () => res()));
    await new Promise((res) => execFile('attrib', ['+H', '+S', hiddenDir], () => res()));
    const rh = await files.removePath(hiddenDir, { deferToReboot: false });
    push('force-delete-hidden', !fs.existsSync(hiddenDir), rh.status);
  } catch (e) { push('force-delete-hidden', false, e && e.message); }

  // A registry key carrying an explicit Deny ACE: the takeover has to replace the DACL.
  try {
    const denyRoot = 'HKCU\\Software\\POOF Selftest Deny ' + Date.now();
    const made = await ps('selftest-reg-deny.ps1', ['-Root', denyRoot]);
    const child = denyRoot + '\\Denied';
    const applied = !!(made && made.ok && made.denyApplied);
    const del = await registry.deleteKey(child, 'auto', { confirmed: true });
    const still = await new Promise((res) => execFile('reg', ['query', child], (err) => res(!err)));
    // Every step is in the detail, so a failure says which one it was and why.
    push('registry-deny', applied && del.status === 'deleted' && !still,
      'denyApplied=' + applied + (made && made.error ? ' (' + made.error + ')' : '') + ' delete=' + del.status + ' states=' + (del.states || '') + ' remains=' + still);
    await new Promise((res) => execFile('reg', ['delete', denyRoot, '/f'], () => res()));
  } catch (e) { push('registry-deny', false, e && e.message); }

  // The Windows Installer cache lookup answers for a product code, even one that is not here.
  try {
    const msi = await ps('msi-info.ps1', ['-ProductCode', '{00000000-0000-0000-0000-000000000000}']);
    push('msi-lookup', !!(msi && msi.ok && typeof msi.packed === 'string' && msi.packed.length === 32), msi && (msi.packed || msi.error));
  } catch (e) { push('msi-lookup', false, e && e.message); }

  // Sweep: the scanner runs on this machine, and every item it proposes can be explained.
  try {
    const { sweep } = require('../core/sweep');
    const sw = await sweep({ apps: [] }, () => {}, () => false);
    const bad = (sw.items || []).filter((i) => !i.reason || !i.risk || (i.risk !== 'ok' && i.selected));
    push('sweep-scan', sw.state === 'finished' && bad.length === 0,
      'items=' + (sw.items || []).length + ' unexplained=' + bad.length + ' bytes=' + sw.totals.bytes + ' ms=' + sw.durationMs);
  } catch (e) { push('sweep-scan', false, e && e.message); }

  // The updater can find the release and read its published sums. Nothing is downloaded,
  // so this proves the lookup and the parsing without touching the running install.
  try {
    const u = await update.check(app.getVersion());
    let sumsOk = false;
    let sumsDetail = 'no sums file';
    if (u && u.ok && u.sums && u.sums.url) {
      const txt = await update.fetchText(u.sums.url);
      const map = update.parseSums(txt);
      const want = String((u.asset && u.asset.name) || '').toLowerCase();
      const entry = map.get(want);
      sumsOk = !!entry && /^[0-9a-f]{64}$/.test(entry);
      sumsDetail = 'sums-entries=' + map.size + ' entry=' + (entry ? entry.slice(0, 12) + '...' : 'none');
    }
    // A shared runner IP can be rate-limited by GitHub. That is someone else's traffic, not
    // a defect in POOF, so it is reported as skipped instead of failing the release build.
    const rateLimited = !!(u && u.error && /HTTP 403|HTTP 429|rate limit/i.test(u.error));
    if (rateLimited) {
      push('update-lookup', true, 'skipped: the release lookup was rate-limited (' + u.error + ')');
    } else {
      push('update-lookup', !!(u && u.ok && u.latest && u.asset && sumsOk),
        'latest=' + ((u && u.latest) || 'none') + ' current=' + app.getVersion()
        + ' asset=' + ((u && u.asset && u.asset.name) || 'none') + ' ' + sumsDetail
        + (u && u.error ? ' error=' + u.error : ''));
    }
  } catch (e) {
    const msg = String((e && e.message) || e);
    const limited = /HTTP 403|HTTP 429|rate limit/i.test(msg);
    push('update-lookup', limited, (limited ? 'skipped: ' : '') + msg);
  }

  // 6: registry key with spaces in its name, backed up and then deleted.
  const keyRoot = 'HKCU\\Software\\POOF Selftest ' + Date.now();
  const keySub = keyRoot + '\\Nested Key With Spaces';
  try {
    await new Promise((res) => execFile('reg', ['add', keySub, '/f'], () => res()));
    const bk = await registry.backupKey(keySub, registry.backupDir(path.join(dir, 'reg')));
    const del = await registry.deleteKey(keySub, 'auto', { confirmed: true });
    const still = await new Promise((res) => execFile('reg', ['query', keySub], (err) => res(!err)));
    push('registry-space', bk.ok && bk.bytes > 0 && del.status === 'deleted' && !still,
      'backup=' + (bk.ok ? bk.bytes + 'B' : 'failed') + ' delete=' + del.status + ' remains=' + still);
  } catch (e) { push('registry-space', false, e && e.message); }
  try { await new Promise((res) => execFile('reg', ['delete', keyRoot, '/f'], () => res())); } catch (_) {}

  // 3: the pending-delete queue writes what it claims to have written, and says so.
  try {
    const pend = path.join(dir, 'pend me.txt');
    fs.writeFileSync(pend, 'poof');
    const manifest = path.join(dir, 'pending.json');
    const runOnce = '"' + process.execPath + '" --cleanup-pending "' + manifest + '"';
    fs.writeFileSync(manifest, JSON.stringify({ files: [pend], runOnce }, null, 2));
    const before = await new Promise((res) => execFile('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager', '/v', 'PendingFileRenameOperations'], (err, out) => res(err ? '' : out)));
    const q = await ps('pending-delete.ps1', ['-ManifestPath', manifest]);
    push('pending-delete-queue', q && q.registered >= 1 && q.runOnce === true, JSON.stringify(q).slice(0, 200));
    await new Promise((res) => execFile('reg', ['delete', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce', '/v', 'POOF-PendingCleanup', '/f'], () => res()));
    await new Promise((res) => execFile('reg', ['delete', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager', '/v', 'PendingFileRenameOperations', '/f'], () => res()));
    if (before) {
      const lines = String(before).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^PendingFileRenameOperations/.test(l) && !/^HKEY_/.test(l) && !/^REG_/.test(l));
      if (lines.length) {
        const arr = lines.join('\\0') + '\\0';
        await new Promise((res) => execFile('reg', ['add', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager', '/v', 'PendingFileRenameOperations', '/t', 'REG_MULTI_SZ', '/d', arr, '/f'], () => res()));
      }
    }
    fs.rmSync(manifest, { force: true });
    fs.rmSync(pend, { force: true });
  } catch (e) { push('pending-delete-queue', false, e && e.message); }

  // 2: a Store app is planned as an Appx removal, never as a WindowsApps folder delete.
  // Synthetic on purpose: this must hold on any runner, whatever apps it happens to have.
  try {
    const storePath = 'C:\\Program Files\\WindowsApps\\Microsoft.WindowsCalculator_11.2210.0.0_x64__8wekyb3d8bbwe';
    const storeApp = {
      id: 'store-test',
      name: 'Calculator',
      isStore: true,
      keyPath: 'Microsoft.WindowsCalculator_11.2210.0.0_x64__8wekyb3d8bbwe',
      installLocation: storePath,
      uninstallString: ''
    };
    const sp = buildPlan(storeApp, { paths: [{ path: storePath, reason: 'install location' }], keys: [], services: [], tasks: [], startup: [], shortcuts: [] }, { selfDir: app.getAppPath(), quarantineDir: paths.quarantine });
    const appx = sp.steps.some((st) => st.kind === 'remove-appx' && !!st.package);
    const handDelete = sp.steps.some((st) => (st.items || []).some((i) => /\\windowsapps/i.test(String(i.path || ''))));
    push('appx-detect', appx && !handDelete, 'appx=' + appx + ' handDelete=' + handDelete);
  } catch (e) { push('appx-detect', false, e && e.message); }

  // 9: the executor runs in the worker thread and its events reach the main process.
  const events = [];
  eventTap = (e) => events.push(e && e.kind);
  try {
    const dry = {
      app: { name: 'selftest', installLocation: '' },
      options: { dryRun: true, restorePoint: false, registryBackup: false, quarantine: false },
      steps: [{ id: 'paths', kind: 'delete-path', label: 'files', selected: true, items: [{ path: path.join(dir, 'dry.txt'), selected: true, bytes: 3 }] }]
    };
    const r9 = await runJob('execute-plan', { plan: dry, selfDir: app.getAppPath() }, 120000);
    const streamed = events.length;
    push('worker-execute', !!(r9 && r9.steps && r9.steps.length) && streamed > 0, 'steps=' + (r9 && r9.steps && r9.steps.length) + ' events=' + streamed);
  } catch (e) { push('worker-execute', false, e && e.message); }

  // 10: Stop reaches the executor across the thread boundary while a long child is running.
  if (isWin) {
    const slow = {
      app: { name: 'selftest', installLocation: '' },
      options: { restorePoint: false, registryBackup: false, quarantine: false, stopProcesses: false },
      steps: [{ id: 'uninstaller', kind: 'run-uninstaller', label: 'slow', selected: true, exe: 'powershell.exe', args: ['-NoProfile', '-Command', 'Start-Sleep -Seconds 8'] }]
    };
    const started = Date.now();
    try {
      const pending = runJob('execute-plan', { plan: slow, selfDir: app.getAppPath() }, 120000);
      await new Promise((r) => setTimeout(r, 1500));
      sendCancel();
      const timeout = new Promise((res) => setTimeout(() => res({ timedOut: true }), 20000));
      const r10 = await Promise.race([pending, timeout]);
      const took = Date.now() - started;
      if (r10 && r10.timedOut) push('worker-cancel', false, 'the executor did not answer within 20s of the cancel');
      else push('worker-cancel', !!r10 && r10.blocked === 'uninstaller' && took < 6000, 'blocked=' + (r10 && r10.blocked) + ' took=' + took + 'ms');
    } catch (e) {
      // A rejected job still says what happened; a missing check says nothing at all.
      push('worker-cancel', false, 'the job was rejected: ' + ((e && e.message) || e));
    }
  } else {
    push('worker-cancel', false, 'windows only');
  }
  eventTap = null;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}

  /* ---- Phase B: the four scripts and the guard that had never run on Windows ---- */

  // signature.ps1: it must answer for a system binary without throwing, and it must name
  // the certificate whenever the file carries one. Most Windows system binaries are
  // catalog-signed, so "Valid" is not something this machine can promise; the detail
  // reports the raw answer, the language mode and the path so a failure names its cause.
  try {
    const tried = [];
    let signed = null;
    let answered = 0;
    for (const cand of ['notepad.exe', 'powershell.exe', 'cmd.exe']) {
      const r = await ps('signature.ps1', ['-Path', cand]);
      const status = String((r && r.status) || 'none');
      tried.push(cand + '=' + status + (r && r.signer ? ' signer' : ''));
      if (r && !r.__error && status !== 'none') answered += 1;
      if (!signed && r && (status === 'Valid' || status === 'Signed')) signed = { r, cand };
    }
    const own = path.join(require('../core/ps').psDir(), 'signature.ps1');
    const unsigned = await ps('signature.ps1', ['-Path', own]);
    const ownStatus = String((unsigned && unsigned.status) || 'none');
    // A signature we can see must come with a name; a file with none must say so plainly.
    const signerOk = signed ? String(signed.r.signer || '').trim().length > 0 : true;
    const ownOk = !(unsigned && unsigned.__error) && ownStatus !== 'Valid' && ownStatus !== 'Invalid' && ownStatus !== 'HashMismatch';
    // What the gate depends on is that the script ANSWERS, on every candidate, instead of
    // leaving the caller with nothing. Whether this particular machine can verify a
    // catalog-signed binary is not something we can require: on a box where the security
    // module cannot load, Get-AuthenticodeSignature answers NotSigned for a signed file,
    // and the script now says so instead of returning Unknown.
    const shapeOk = answered === 3 && !!unsigned && !unsigned.__error && ownStatus !== 'none';
    push('signature-check', shapeOk && signerOk && ownOk,
      'tried ' + tried.join(', ')
      + ' | signed via ' + (signed ? signed.cand : 'none') + ' status=' + (signed ? signed.r.status : 'none')
      + ' signer=' + String((signed && signed.r.signer) || '').slice(0, 70)
      + ' embedded=' + (signed ? signed.r.embedded : 'n/a')
      + ' resolved=' + ((signed && signed.r.resolved) || '')
      + ' | own file=' + ownStatus + ' embedded=' + (unsigned && unsigned.embedded)
      + ' mode=' + ((signed && signed.r.languageMode) || (unsigned && unsigned.languageMode) || '?')
      + ' error=' + ((signed && signed.r.error) || (unsigned && unsigned.error) || ''));
  } catch (e) { push('signature-check', false, (e && e.message) || e); }

  // pending-list.ps1: whatever the runner happens to have queued, the answer is a list.
  try {
    const pl = await pending.list();
    const ok = !!(pl && typeof pl.count === 'number' && Array.isArray(pl.items) && !pl.error
      && pl.items.every((it) => it && typeof it.path === 'string' && typeof it.operation === 'string'));
    push('pending-list-read', ok, 'count=' + (pl && pl.count) + ' error=' + ((pl && pl.error) || ''));
  } catch (e) { push('pending-list-read', false, (e && e.message) || e); }

  // restore-points.ps1: reading only. Nothing is created or deleted on the runner.
  try {
    const rp = await restore.points();
    const ok = !!(rp && Array.isArray(rp.points) && rp.ok !== false
      && (rp.available === false || rp.points.every((pt) => typeof pt.sequence === 'number' && typeof pt.description === 'string'))
      && (rp.available !== false || String(rp.error || '').length > 0));
    push('restore-points-list', ok,
      'points=' + ((rp && rp.points && rp.points.length) || 0) + ' available=' + (rp && rp.available)
      + ' error=' + ((rp && rp.error) || ''));
  } catch (e) { push('restore-points-list', false, (e && e.message) || e); }

  // The shared-folder guard, on two fake programs whose folders nest. The inner one is
  // refused by the outer one's name, and the outer one is refused because the inner
  // program lives inside it. Neither folder is deleted.
  try {
    const execute = require('../core/execute');
    const outer = path.join(dir, 'shared outer');
    const inner = path.join(outer, 'inner');
    fs.mkdirSync(inner, { recursive: true });
    fs.writeFileSync(path.join(outer, 'outer.exe'), 'poof');
    fs.writeFileSync(path.join(inner, 'inner.exe'), 'poof');
    const apps = [
      { name: 'Selftest Outer', installLocation: outer },
      { name: 'Selftest Inner', installLocation: inner }
    ];
    const planFor = (name, target) => ({
      app: { name, installLocation: target },
      options: { restorePoint: false, registryBackup: false, quarantine: false, stopProcesses: false, deferToReboot: false },
      steps: [{ id: 'paths', kind: 'delete-path', label: 'files', selected: true, items: [{ path: target, selected: true, bytes: 0, files: 0 }] }]
    });
    const ctx = { selfDir: app.getAppPath(), isAdmin: true, apps };
    const rInner = await execute.executePlan(planFor('Selftest Inner', inner), ctx, () => {});
    const innerStep = (rInner.steps || []).find((st) => st.kind === 'path') || {};
    const rOuter = await execute.executePlan(planFor('Selftest Outer', outer), ctx, () => {});
    const outerStep = (rOuter.steps || []).find((st) => st.kind === 'path') || {};
    const innerOk = innerStep.status === 'shared' && /Selftest Outer/.test(innerStep.reason || '') && fs.existsSync(inner);
    const outerOk = outerStep.status === 'shared' && /Selftest Inner/.test(outerStep.reason || '') && fs.existsSync(path.join(inner, 'inner.exe'));
    push('shared-folder-guard', innerOk && outerOk,
      'inner=' + innerStep.status + ' (' + (innerStep.reason || '') + ')'
      + ' outer=' + outerStep.status + ' (' + (outerStep.reason || '') + ')');
  } catch (e) { push('shared-folder-guard', false, (e && e.message) || e); }

  try {
    const fw = await firmware.info();
    push('firmware-read', !fw.error, fw.biosVendor || '');
  } catch (e) { push('firmware-read', false, (e && e.message) || e); }
}

const cli = require('./cli');

if (cli.maybeRun(process.argv)) {
  // Headless: no window, no tray, no window event wiring. The CLI runs the same engine.
} else if (process.argv.includes('--apply-update')) {
  const idx = process.argv.indexOf('--apply-update');
  const file = process.argv[idx + 1];
  app.whenReady().then(async () => {
    const r = await update.install(file);
    // Only start the new build when it actually replaced the old one. Restarting after a
    // failed install put the old version back on screen with nothing said.
    if (r && r.ok) {
      // The version that was just installed is the only download worth keeping; the older
      // ones are deleted, and nothing else in that folder is touched.
      downloads.pruneExcept(file);
      try { spawn(process.execPath, [], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch (_) {}
    }
    app.exit(r && r.ok ? 0 : 1);
  });
} else if (process.argv.includes('--apply-app-update')) {
  const idx = process.argv.indexOf('--apply-app-update');
  const file = process.argv[idx + 1];
  const dir = process.argv[idx + 2] || app.getAppPath();
  app.whenReady().then(async () => {
    const r = await update.installApp(file, dir);
    // Either way POOF comes back: on success it is the new build, on failure it is the old
    // one, with a note waiting for him that says the update did not land.
    if (!r || !r.ok) update.noteFailure((r && r.error) || 'the update did not complete');
    else downloads.pruneExcept(file);
    try { spawn(process.execPath, [], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch (_) {}
    app.exit(r && r.ok ? 0 : 1);
  });
} else if (process.argv.includes('--selftest')) {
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
  // The rig photographs several states at once by launching more than one instance. Those are
  // not the person's app: an environment variable only the rig sets tells them apart, and the
  // lock is untouched for everybody else.
  const gotLock = process.env.POOF_RIG === '1' ? true : app.requestSingleInstanceLock();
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
      // The old tree is kept until the new build has actually drawn its window. A build that
      // starts and then dies still has its predecessor on disk.
      win.webContents.once('did-finish-load', () => {
        try { update.cleanupPrevious(app.getAppPath()); } catch (_) {}
      });
      applyShellSettings(settings.get());
      // If the last update failed, he hears about it in the app instead of nothing.
      const failed = update.takeFailure();
      if (failed) {
        win.webContents.once('did-finish-load', () => {
          pushUpdate({ type: 'failed', error: failed.error, at: failed.at });
        });
      }
      if (process.argv.includes('--tray') && win) { try { win.hide(); } catch (_) {} }
      // One check when he opens POOF. No timer, no polling, nothing while the window is shut.
      setTimeout(() => {
        update.check(app.getVersion())
          .then((r) => pushUpdate({ type: 'state', dot: update.dot(app.getVersion()).dot, result: r }))
          .catch(() => {});
      }, 4000);
    });
    app.on('window-all-closed', () => app.quit());
    app.on('will-quit', async () => { try { await restore.restoreFrequency(); } catch (_) {} });
  }
}
