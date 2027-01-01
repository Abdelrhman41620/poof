'use strict';
const { app, BrowserWindow, ipcMain, shell, Tray, Menu, dialog, screen } = require('electron');
// The selftest is a headless run of the app's own checks. It must not depend on a GPU process: an
// elevated run on a machine with no usable GPU died with "GPU process isn't usable. Goodbye." before
// it could write a single result, which then read as "the new version does not start".
// POOF runs elevated by design, and an elevated Chromium cannot start its GPU process with the
// sandbox on: it fails with "GPU process launch failed: error_code=18" and then "GPU process isn't
// usable. Goodbye." That killed the selftest outright, and it would kill the app on any machine
// where the GPU process cannot come up. The GPU sandbox is the part that cannot work elevated; the
// renderer's own sandbox stays on.
try { app.commandLine.appendSwitch('disable-gpu-sandbox'); } catch (_) {}
if (process.argv.includes('--selftest')) {
  try { app.disableHardwareAcceleration(); } catch (_) {}
  try { app.commandLine.appendSwitch('disable-gpu'); } catch (_) {}
}
const path = require('path');
const fs = require('fs');
const { execFile, spawn } = require('child_process');

const scanner = require('../core/scanner');
const { sortByName } = require('../core/namesort');
const leftovers = require('../core/leftovers');
const { buildPlan } = require('../core/plan');
// The restart press runs shutdown.exe through the same runner every other program goes through.
// It was called unqualified here, so pressing the button threw "runExe is not defined" and the
// restart never happened: the second thing he filmed.
const { runExe } = require('../core/execute');
const elevate = require('../core/elevate');
const quarantine = require('../core/quarantine');
const files = require('../core/files');
const paths = require('../core/paths');
const verify = require('../core/verify');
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
const shellmenu = require('../core/shellmenu');
const browse = require('../core/browse');
const safety = require('../core/safety');
const argsLib = require('../core/args');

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
    // A cancel acknowledgement is not the job's answer: the job still ends on its own, with
    // whatever it had done when the stop landed.
    if (msg.cancelAck) return;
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

let activeJobId = null;
function runJob(type, payload, timeoutMs = 300000) {
  return new Promise((resolve, reject) => {
    const id = ++workerSeq;
    activeJobId = id;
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
  // The id travels with the cancel. A stop pressed for one run used to land on the next one,
  // because the message arrived after a new job had already registered itself as cancellable.
  try { worker.postMessage({ type: 'cancel', id: activeJobId }); } catch (_) {}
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
  // The window is never bigger than the screen it opens on. It used to ask for 1200x800 whatever
  // the display was, so on a laptop with the taskbar and 125% scaling it opened taller than the
  // desktop and its bottom - Settings and the line under it - was off the screen with no way to
  // reach it. workAreaSize is already in the same units the window is measured in, and it already
  // has the taskbar taken out, so scaling needs no arithmetic here.
  const area = (screen && screen.getPrimaryDisplay ? screen.getPrimaryDisplay().workAreaSize : null) || { width: 1200, height: 800 };
  const width = Math.max(760, Math.min(1200, area.width));
  const height = Math.max(520, Math.min(800, area.height));
  win = new BrowserWindow({
    width,
    height,
    // The smallest the layout can take, and never larger than the display: on a short screen the
    // minimum has to come down with it or he could not resize the window to fit at all.
    minWidth: Math.min(960, area.width),
    minHeight: Math.min(600, area.height),
    center: true,
    show: false,
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    // The title bar is POOF's own, all the way across. The native caption buttons used to be
    // drawn by Windows in a rectangle of one flat colour, which is the black box he
    // photographed next to the minimise and close marks: it could never match the app's
    // gradient, so POOF now draws those three buttons itself, in the app's own material.
    titleBarStyle: 'hidden',
    roundedCorners: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.setMenu(null);
  // A display change - unplugging a monitor, changing scaling - moves the working area under a
  // window that is already open: it is brought back inside it rather than left hanging off.
  const fitToDisplay = () => {
    if (!win || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return;
    try {
      const a = screen.getDisplayMatching(win.getBounds()).workArea;
      const b = win.getBounds();
      const w = Math.min(b.width, a.width);
      const h = Math.min(b.height, a.height);
      if (w !== b.width || h !== b.height) win.setSize(w, h);
      const nb = win.getBounds();
      const x = Math.min(Math.max(nb.x, a.x), a.x + a.width - nb.width);
      const y = Math.min(Math.max(nb.y, a.y), a.y + a.height - nb.height);
      if (x !== nb.x || y !== nb.y) win.setPosition(x, y);
    } catch (_) {}
  };
  if (screen && screen.on) {
    screen.on('display-metrics-changed', fitToDisplay);
    screen.on('display-removed', fitToDisplay);
  }
  win.loadFile(path.join(__dirname, '..', 'ui', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; });
  const sendState = () => {
    if (!win) return;
    try { win.webContents.send('win:state', { maximized: win.isMaximized() }); } catch (_) {}
  };
  win.on('maximize', sendState);
  win.on('unmaximize', sendState);
}

/* The three buttons in the title bar. They are the window's own controls, so they act on the
 * window directly and never through a renderer trick that would stop working when the page is
 * busy. */
ipcMain.handle('win:minimize', async () => { if (win) win.minimize(); return { ok: !!win }; });
ipcMain.handle('win:toggle-max', async () => {
  if (!win) return { ok: false };
  if (win.isMaximized()) win.unmaximize(); else win.maximize();
  return { ok: true, maximized: win.isMaximized() };
});
ipcMain.handle('win:close', async () => { if (win) win.close(); return { ok: !!win }; });
ipcMain.handle('win:state', async () => ({ maximized: !!(win && win.isMaximized()) }));

/* The program an uninstall command line runs: "C:\Program Files\App\uninst.exe" /S. */
function exeFromCommand(cmd) {
  const raw = String(cmd || '').trim();
  if (!raw) return '';
  const quoted = /^"([^"]+\.exe)"/i.exec(raw);
  if (quoted) return quoted[1];
  const bare = /^([^\s]+\.exe)/i.exec(raw);
  return bare ? bare[1] : '';
}

/* Where a program's icon can come from, in the order it is worth asking. The first two were the
 * whole list, which left a row with no icon whenever the uninstall entry named none and the
 * install folder held no exe - a vendor's uninstaller usually carries the same icon and lives
 * one level down, and a program installed from a folder still has that folder. Windows' own
 * folder is never a candidate: every MSI would then show the same msiexec icon, which is a
 * wrong logo rather than a missing one. */
function iconCandidates(req, opts = {}) {
  const out = [];
  const seen = new Set();
  const add = (p) => {
    const v = String(p || '').trim();
    if (!v || seen.has(v.toLowerCase())) return;
    // Windows' own binaries are never the program's icon: every MSI would show msiexec. The
    // Installer cache under Windows is a different matter - that is where an MSI's own icon
    // resource lives, and most of the rows that looked empty point straight at it.
    const root = String(process.env.SystemRoot || 'C:\\Windows').toLowerCase().replace(/\\+$/, '');
    const low = v.toLowerCase();
    const systemBin = ['\\system32', '\\syswow64', '\\winsxs', '\\servicing', '\\assembly'];
    if (systemBin.some((d) => low.startsWith(root + d))) return;
    if (low === root + '\\system32\\msiexec.exe' || /\\msiexec\.exe$/.test(low) && low.startsWith(root)) return;
    // The rig's "before" pass has to be the code as it was, or the comparison measures nothing:
    // before 8e67095 every path inside Windows was refused, the Installer cache included.
    if (opts.legacy && (low === root || low.startsWith(root + '\\'))) return;
    try { if (!fs.existsSync(v)) return; } catch (_) { return; }
    seen.add(v.toLowerCase());
    out.push(v);
  };
  const clean = String(req.path || '').replace(/^"|"$/g, '').replace(/,\s*-?\d+\s*$/, '').trim();
  add(clean);
  const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const want = norm(req.name).slice(0, 6);
  const exesIn = (dir, limit) => {
    let exes = [];
    try { exes = fs.readdirSync(dir).filter((f) => /\.exe$/i.test(f)); } catch (_) { return []; }
    exes.sort((a, b) => {
      const sa = want && norm(a).includes(want) ? 0 : 1;
      const sb = want && norm(b).includes(want) ? 0 : 1;
      return sa - sb;
    });
    return exes.slice(0, limit).map((f) => path.join(dir, f));
  };
  // A folder that holds the program often holds it one level down: bin for a toolchain,
  // Application for a Chromium app, current for a versioned install. Only a folder the machine
  // already named is searched, and only its own subfolders, so this widens the search without
  // guessing where anything lives.
  const exesUnder = (dir, limit) => {
    let found = exesIn(dir, limit);
    if (found.length) return found;
    for (const sub of ['bin', 'Application', 'app', 'current']) {
      found = exesIn(path.join(dir, sub), 2);
      if (found.length) return found;
    }
    // Three levels down, bounded: AMD puts its Radeon software under CNext\CNext, Arduino under
    // its own versioned folder, and a vendor's launcher is often one level deeper again. A name
    // match wins; otherwise the biggest exe in the tree is the program itself far more often
    // than it is a helper.
    const seen = [];
    const walk = (d, depth) => {
      if (depth > 3 || seen.length > 40) return;
      let items = [];
      try { items = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
      for (const e of items) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) { walk(full, depth + 1); continue; }
        if (!/\.exe$/i.test(e.name)) continue;
        if (/^(unins|setup|update|installer|helper|crashpad|elevate)/i.test(e.name)) continue;
        let size = 0;
        try { size = fs.statSync(full).size; } catch (_) {}
        seen.push({ full, size, match: want && norm(e.name).includes(want) ? 1 : 0 });
      }
    };
    walk(dir, 0);
    seen.sort((x, y) => (y.match - x.match) || (y.size - x.size));
    return seen.slice(0, limit).map((x) => x.full);
  };
  const loc = String(req.location || '').trim();
  if (loc) exesUnder(loc, 3).forEach(add);
  if (opts.legacy) return out;
  // The uninstaller itself, then the folder it was installed from.
  add(exeFromCommand(req.uninstall));
  add(exeFromCommand(req.quiet));
  const src = String(req.source || '').trim().replace(/^"|"$/g, '').replace(/\\+$/, '');
  if (src) exesUnder(src, 2).forEach(add);
  return out;
}

/* Icons are resolved once and kept: in memory for this run, and on disk so the next open of the
 * list does not extract two hundred icons again. A file that was resolved to nothing is remembered
 * too - that is an answer, and re-asking it every launch is what made the list feel slow. */
function iconCacheDir() {
  try {
    const dir = path.join(paths.base, 'icons');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch (_) { return ''; }
}

function iconFileFor(key) {
  const dir = iconCacheDir();
  if (!dir) return '';
  const h = require('crypto').createHash('sha1').update(key).digest('hex');
  return path.join(dir, h + '.png');
}

function readCachedIcon(key) {
  const file = iconFileFor(key);
  if (!file) return null;
  try {
    if (!fs.existsSync(file)) return null;
    const bytes = fs.readFileSync(file);
    if (!bytes.length) return null;
    return 'data:image/png;base64,' + bytes.toString('base64');
  } catch (_) { return null; }
}

function writeCachedIcon(key, url) {
  const file = iconFileFor(key);
  if (!file || !url) return;
  try {
    const comma = String(url).indexOf(',');
    if (comma === -1) return;
    fs.writeFileSync(file, Buffer.from(String(url).slice(comma + 1), 'base64'));
  } catch (_) {}
}

async function iconFor(input, opts = {}) {
  const req = typeof input === 'string' ? { path: input } : (input || {});
  const clean = String(req.path || '').replace(/^"|"$/g, '').replace(/,\s*-?\d+\s*$/, '').trim();
  const key = (clean || (String(req.location || '') + '|' + String(req.name || ''))) + (opts.legacy ? '|legacy' : '');
  if (!key) return null;
  if (iconCache.has(key)) return iconCache.get(key);
  const fromDisk = readCachedIcon(key);
  if (fromDisk) { iconCache.set(key, fromDisk); return fromDisk; }
  let url = null;
  for (const c of iconCandidates(req, opts)) {
    try {
      const img = await app.getFileIcon(c, { size: 'large' });
      if (img && !img.isEmpty()) { url = img.toDataURL(); break; }
    } catch (_) {}
  }
  iconCache.set(key, url);
  writeCachedIcon(key, url);
  return url;
}

// The window is up and this is the real UI: the launcher is waiting for exactly this.
ipcMain.on('ui:ready', () => {
  try {
    if (typeof global.__poofReady === 'function') global.__poofReady();
  } catch (_) {}
});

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
  // A sweep of caches and leftovers has nothing to do with the game. Only a ticked item that is
  // Riot's own is held back, and it is named.
  const riotItems = g.active ? items.filter((i) => i.path && guard.isRiotPath(i.path)) : [];
  if (g.active && riotItems.length && riotItems.length === items.length) {
    return { blocked: true, reason: guard.blockedMessage(g), guard: g };
  }
  const confirmedDanger = !!(payload.options && payload.options.confirmedDanger === true);
  // Held back for the guard: named in the result, never dropped in silence.
  const riotHeld = riotItems.map((i) => ({ id: i.id, name: i.name, path: i.path, reason: guard.blockedMessage(g) }));
  const usable = items
    .filter((i) => !riotItems.includes(i))
    .filter((i) => !(i.risk === 'danger' && !confirmedDanger));
  const refusedDanger = items.length - usable.length - riotHeld.length;
  const uninstallItems = usable.filter((i) => i.action === 'uninstall');
  const pathItems = usable.filter((i) => i.action === 'delete-path' && i.path);
  const keyItems = usable.filter((i) => i.action === 'delete-key' && i.key);
  const startItems = usable.filter((i) => i.action === 'delete-startup-value');
  const svcItems = usable.filter((i) => i.action === 'delete-service' && i.serviceName);
  const taskItems = usable.filter((i) => i.action === 'delete-task' && i.taskName);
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
  if (svcItems.length) {
    plan.steps.push({
      id: 'services',
      kind: 'delete-service',
      label: 'Sweep',
      selected: true,
      items: svcItems.map((i) => ({ cleanId: i.cleanId || ('s:' + i.serviceName), name: i.serviceName, selected: true }))
    });
  }
  if (taskItems.length) {
    plan.steps.push({
      id: 'tasks',
      kind: 'delete-task',
      label: 'Sweep',
      selected: true,
      items: taskItems.map((i) => ({ cleanId: i.cleanId || ('t:' + (i.taskPath || '') + i.taskName), name: i.taskName, path: i.taskPath || '\\', selected: true }))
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
  // An app row in the Sweep is not cleanable here, and it is not silently dropped either: the
  // rows come back by id so the screen can take him to the removal that can actually do it.
  const appsToRemove = uninstallItems.map((i) => ({ id: i.appId || i.id, name: i.name }));
  if (!plan.steps.length) {
    return {
      blocked: false, counts: { deleted: 0, quarantined: 0, failed: 0 }, bytesFreed: 0,
      appsToRemove, skippedUninstall: appsToRemove.length, refusedDanger, guardHeld: riotHeld
    };
  }
  const elev = await elevate.detect();
  let result = await runJob('execute-plan', {
    plan,
    selfDir: app.getAppPath(),
    isAdmin: !!(elev && elev.isAdmin),
    apps: appListForGuard(payload.apps)
  }, 3600000);
  // Whatever came back, it is an object by the time anything is written on it. A run that
  // answered with nothing is reported as a run that returned no detail, not as a TypeError the
  // person sees instead of a report.
  if (!result || typeof result !== 'object') {
    result = {
      app: plan.app,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      steps: [],
      counts: { deleted: 0, quarantined: 0, pending: 0, refused: 0, failed: 0, keys: 0, processes: 0, services: 0, tasks: 0, startup: 0, shortcuts: 0 },
      bytesFreed: 0,
      aborted: true,
      executorReturnedNothing: true
    };
  }
  // The report is evidence, not a step in the run: if writing it fails, the run still has an
  // answer, and the failure is named on the result instead of thrown away as a crash.
  try {
    result.report = writeReport(result, plan);
  } catch (e) {
    result.report = null;
    result.reportError = String((e && e.message) || e);
  }
  try { result.log = runlog.writeRun('sweep-clean', plan, result); } catch (_) { result.log = null; }
  result.skippedUninstall = appsToRemove.length;
  result.appsToRemove = appsToRemove;
  result.refusedDanger = refusedDanger;
  if (riotHeld.length) result.guardHeld = riotHeld;
  return result;
});

/* ---------------- files he brings ----------------
 * A file dropped on the window, a file chosen with Browse and a file picked in Explorer all end
 * up in the same place: the executor's own force delete, with the same escalation ladder and the
 * same verification a program removal uses. There is no second deleter in this app.
 *
 * What is different here is the line it will not cross. A removal from the program list is about
 * a program he owns and confirmed; a file dragged onto the window can be anything, including
 * something Windows needs. So a target the safety rules call dangerous (inside Windows, a system
 * folder, a boot file) is refused outright instead of being offered with a warning: he asked for
 * leftovers gone, not for system files touched.
 */
function measureTargets(list) {
  return (list || []).filter(Boolean).map((p) => {
    let st = null;
    let refused = '';
    try { st = fs.lstatSync(p); } catch (e) {
      // A look that was refused is not a file that has gone. EPERM, EACCES and EBUSY mean the
      // question could not be answered, and the Files page once answered it anyway: a file with
      // a deny entry on it was listed as "not there any more" while it sat on the disk. The
      // ladder is the thing that decides what happens to a path it is not allowed to touch.
      const code = String((e && e.code) || '');
      if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') refused = code;
    }
    let m = { bytes: 0, files: 0, truncated: false };
    if (st) { try { m = files.measure(p, { files: 0, limit: 20000 }); } catch (_) {} }
    return {
      path: p,
      name: path.basename(p) || p,
      exists: !!(st || refused),
      dir: !!(st && st.isDirectory()),
      lookedRefused: !!refused,
      lookError: refused,
      bytes: m.bytes || 0,
      files: m.files || 0,
      truncated: !!m.truncated
    };
  });
}

/* The queue for the next restart, written and read back. The Files page and the small window go
 * through this: a file the ladder could not delete is only "waiting for a restart" if Windows
 * actually took it, and the count comes from the registry, never from what was asked for. */
async function queueForRestart(list) {
  const pathsIn = (list || []).filter(Boolean).map(String);
  if (!pathsIn.length) return { registered: [], error: '' };
  const operation = 'op-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  const manifestFile = path.join(paths.base, 'pending-' + operation + '.json');
  const runOnce = '"' + process.execPath + '" --cleanup-pending "' + manifestFile + '"';
  try {
    paths.ensure();
    fs.writeFileSync(manifestFile, JSON.stringify({ id: operation, at: new Date().toISOString(), files: pathsIn, runOnce }, null, 2), 'utf8');
  } catch (e) { return { registered: [], error: 'could not write the queue record: ' + String((e && e.message) || e) }; }
  let res = null;
  try { res = await runJson('pending-delete.ps1', ['-ManifestPath', manifestFile], { timeout: 120000 }); } catch (e) { res = { registered: 0, error: String((e && e.message) || e) }; }
  const registered = Math.max(0, Number((res && res.registered) || 0));
  const took = pathsIn.slice(0, registered);
  if (registered > 0) { try { pending.remember(took); } catch (_) {} }
  return { registered: took, error: (res && res.error) || '' };
}

async function deleteTargets(list) {
  const targets = measureTargets(list);
  const elev = await elevate.detect();
  const isAdmin = !!(elev && elev.isAdmin);
  const items = [];
  let bytesFreed = 0;
  let deleted = 0;
  let refused = 0;
  let failed = 0;
  for (const t of targets) {
    if (!t.exists) { items.push(Object.assign({ status: 'missing', reason: 'it is not there any more' }, t)); continue; }
    // The line that is not crossed: anything the safety rules call dangerous is refused here,
    // before the deleter is asked, so a file dropped on the window can never take the Windows
    // folder, a boot file or a shared system folder with it. A caution target (a top-level
    // folder, POOF's own quarantine) is his to confirm, and the window is that confirmation.
    const risk = safety.assessPath(t.path, { selfDir: app.getAppPath(), quarantineDir: paths.quarantine });
    if (risk.level === 'invalid' || risk.level === 'danger') {
      refused++;
      items.push(Object.assign({}, t, { status: 'refused', reason: risk.reason || 'POOF will not remove this' }));
      continue;
    }
    const r = await files.removePath(t.path, {
      selfDir: app.getAppPath(),
      quarantineDir: paths.quarantine,
      isAdmin,
      confirmed: true,
      deferToReboot: true,
      // This run already saw the path; a refused look inside the ladder is not a reason to
      // declare it gone.
      wasPresent: true
    });
    if (r.status === 'deleted') { deleted++; bytesFreed += t.bytes; }
    else if (r.status === 'needs-confirmation' || r.status === 'invalid') refused++;
    else if (r.status !== 'pending-reboot') failed++;
    if (r.status === 'pending-reboot') {
      // It is only waiting for a restart if the queue took it. This is the step that was missing
      // on the Files page: the ladder said "Windows will remove it at the next restart" and
      // nothing was ever queued, so the file sat there while the app called it handled.
      const q = await queueForRestart(r.pendingFiles || []);
      if (!q.registered.length) {
        failed++;
        items.push(Object.assign({}, t, {
          status: 'failed',
          reason: 'locked, and Windows would not queue it for a restart' + (q.error ? ': ' + q.error : ''),
          holders: r.holders || []
        }));
        continue;
      }
      items.push(Object.assign({}, t, {
        status: 'pending-reboot',
        reason: r.reason || 'queued for the next restart',
        pendingFiles: q.registered,
        holders: r.holders || []
      }));
      continue;
    }
    const lookError = r.lookError ? ' (Windows answered ' + r.lookError + ' when asked about it)' : '';
    items.push(Object.assign({}, t, { status: r.status, reason: (r.reason || '') + (r.status === 'missing' ? lookError : ''), method: r.method || '', escalations: r.escalations || [] }));
  }
  let log = null;
  try {
    // The run log says what happened to each path, in the app's own words: a report that lists
    // only the paths he chose is not a record of what POOF did with them.
    log = runlog.writeRun('delete-files',
      { app: { id: 'files', name: 'Files' }, steps: [{ id: 'paths', kind: 'delete-path', label: 'Files', items: items.map((i) => ({ path: i.path, bytes: i.bytes })) }] },
      {
        items,
        bytesFreed,
        counts: {
          deleted,
          quarantined: 0,
          pending: items.filter((i) => i.status === 'pending-reboot').length,
          failed,
          refused
        },
        steps: items.map((i) => ({ path: i.path, status: i.status, reason: i.reason || '' }))
      });
  } catch (_) {}
  return { ok: failed === 0, items, bytesFreed, deleted, refused, failed, isAdmin, log };
}

/* Browse opens Windows' own picker, from the app's window, and hands back the full paths it
 * chose. It removes nothing: the app's own dialog lists what came back, with the whole name and
 * the whole path, and that dialog is the only thing that removes a file. */
ipcMain.handle('files:pick', async () => {
  const note = (what) => {
    try {
      paths.ensure();
      require('fs').appendFileSync(path.join(path.dirname(paths.quarantine), 'pick.log'), JSON.stringify(Object.assign({ at: new Date().toISOString() }, what)) + '\n');
    } catch (_) {}
  };
  if (!win) { note({ invoked: true, opened: false, why: 'no window' }); return { canceled: true, paths: [] }; }
  note({ invoked: true, opened: true });
  let r = null;
  try {
    r = await dialog.showOpenDialog(win, {
      title: 'Choose what to delete',
      buttonLabel: 'Choose',
      properties: ['openFile', 'openDirectory', 'multiSelections', 'dontAddToRecent']
    });
  } catch (e) {
    note({ invoked: true, opened: true, error: String((e && e.message) || e) });
    return { canceled: true, paths: [], error: String((e && e.message) || e) };
  }
  const out = { canceled: !!r.canceled, paths: (r.filePaths || []).slice() };
  note({ invoked: true, opened: true, canceled: out.canceled, paths: out.paths });
  return out;
});

ipcMain.handle('files:measure', async (_e, list) => measureTargets(Array.isArray(list) ? list : []));

// The delete tool's own browser: the disk, listed by POOF, with full names and long paths.
ipcMain.handle('files:browse', async (_e, dir) => (isWin ? browse.entries(String(dir || '')) : { dir: '', parent: '', drives: ['/'], entries: [] }));

/* There is no native "choose a file" dialog in POOF, on purpose. Windows' own open dialog cannot
 * name a file whose name it truncates: it fills its field with part of the name and then answers
 * "File not found. Check the file name and try again" before POOF is ever given a path. That is
 * the dialog he photographed, on a file he could see in Explorer. Picking is done in the app's own
 * browser (files:browse), which lists the disk itself and carries the full path of what is ticked. */

ipcMain.handle('files:delete', async (_e, payload = {}) => {
  const list = Array.isArray(payload.paths) ? payload.paths : [];
  if (!list.length) return { ok: false, items: [], error: 'nothing was chosen' };
  const g = await guard.check(true);
  // One folder he chose is not the game. Only Riot's own paths are held back, and each one that
  // is says why; the rest of the list is deleted as asked.
  const held = g.active ? list.filter((p) => guard.isRiotPath(p)) : [];
  const allowed = held.length ? list.filter((p) => !guard.isRiotPath(p)) : list;
  if (!allowed.length) {
    return { ok: false, blocked: true, reason: guard.blockedMessage(g), guard: g, items: held.map((p) => ({ path: p, status: 'refused', reason: guard.blockedMessage(g) })) };
  }
  const out = await deleteTargets(allowed);
  if (held.length) {
    out.items = (out.items || []).concat(held.map((p) => ({ path: p, status: 'refused', reason: guard.blockedMessage(g) })));
    out.guardHeld = held;
  }
  return out;
});

/* ---------------- the small window Explorer opens ----------------
 * Right-click a file, choose "Delete forever with POOF", and this is what appears: one small
 * panel with the file, its size and two buttons. The main window is never built for it, so the
 * program list is not read and nothing is scanned.
 */
let quickWin = null;
let quickList = [];

async function openQuick(targets) {
  const list = (Array.isArray(targets) ? targets : []).filter(Boolean);
  if (!list.length) return;
  quickList = quickList.concat(list.filter((p) => !quickList.includes(p)));
  if (quickWin) {
    try { quickPayload().then((payload) => { if (quickWin) quickWin.webContents.send('quick:targets', payload); }); } catch (_) {}
    if (quickWin.isMinimized()) quickWin.restore();
    quickWin.show();
    quickWin.focus();
    return;
  }
  // The window is only as tall as what it has to show: one file is a small panel, six files
  // is a taller one, and neither leaves a field of empty space under the buttons.
  const height = Math.min(560, 214 + Math.max(1, quickList.length) * 64);
  quickWin = new BrowserWindow({
    width: 520,
    height,
    minWidth: 440,
    minHeight: 320,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    show: false,
    frame: false,
    backgroundColor: '#141227',
    title: 'POOF',
    icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'quick-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  quickWin.setMenu(null);
  quickWin.loadFile(path.join(__dirname, '..', 'ui', 'quick.html'));
  quickWin.once('ready-to-show', () => { quickWin.show(); quickWin.focus(); });
  quickWin.on('closed', () => { quickWin = null; quickList = []; });
}

async function quickPayload() {
  const items = measureTargets(quickList);
  // The real icon Windows has for the file, the same one Explorer shows. A letter in a box is
  // what a program does when it has no icon to give; this has one.
  for (const it of items) {
    try {
      const img = await app.getFileIcon(it.path, { size: 'normal' });
      if (img && !img.isEmpty()) it.icon = img.toDataURL();
    } catch (_) {}
  }
  return {
    paths: quickList,
    items,
    version: app.getVersion(),
    lang: settings.get().language,
    admin: !!(await elevate.detect()).isAdmin
  };
}

ipcMain.handle('quick:targets', async () => quickPayload());
ipcMain.handle('quick:delete', async () => {
  const g = await guard.check(true);
  const list = quickList.filter((p) => !(g.active && guard.isRiotPath(p)));
  if (!list.length && quickList.length) return { blocked: true, reason: guard.blockedMessage(g) };
  const r = await deleteTargets(list);
  quickList = [];
  return r;
});
ipcMain.handle('quick:elevate', async () => {
  const r = await elevate.relaunchElevated(['--poof'].concat(quickList));
  if (r && r.launched) setTimeout(() => { if (quickWin) quickWin.close(); }, 400);
  return r;
});
ipcMain.handle('quick:close', async () => { if (quickWin) quickWin.close(); return { ok: true }; });

/* ---------------- live update ----------------
 * A HEAD request to the release page: a few hundred bytes, no API quota, no body. It runs only
 * while the POOF window is open, only when he has switched live update on, and never while a
 * download is already running. Nothing here exists while the app is closed.
 */
let liveTimer = null;
let liveBusy = false;
let liveLast = null;

function stopLive() {
  if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
}

async function liveTick() {
  if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return;
  if (liveBusy) return;
  liveBusy = true;
  try {
    const probe = await update.liveCheck(app.getVersion());
    liveLast = { at: new Date().toISOString(), ok: !!(probe && probe.ok), latest: (probe && probe.latest) || '', error: (probe && probe.error) || '' };
    if (!probe || !probe.ok) { pushUpdate({ type: 'live', probe: liveLast, newer: false }); return; }
    pushUpdate({ type: 'live', probe: liveLast, newer: !!probe.newer });
    if (!probe.newer) return;
    // Something is published. The release is read once, and the small app zip is fetched at
    // once: that is the "live" part - it arrives without him pressing anything.
    const r = await update.check(app.getVersion());
    const d = update.dot(app.getVersion());
    pushUpdate({ type: 'state', dot: d.dot, result: r, state: d.state });
    if (!r || !r.ok || !r.newer) return;
    if (r.downloaded && String(r.downloaded.version) === String(r.latest)) { pushUpdate({ type: 'live-ready', latest: r.latest, stored: true }); return; }
    const dl = await update.download(app.getVersion(), (p) => pushUpdate({ type: 'progress', received: p.received, total: p.total }), () => updateAbort);
    pushUpdate({ type: 'downloaded', result: dl });
    if (dl && dl.ok) pushUpdate({ type: 'live-ready', latest: r.latest, stored: false });
  } catch (_) {
  } finally {
    liveBusy = false;
  }
}

function startLive() {
  stopLive();
  const s = settings.get();
  if (!s.liveUpdate) return;
  const every = Math.max(1, Math.min(60, Number(s.liveMinutes) || 2)) * 60000;
  liveTimer = setInterval(() => { liveTick().catch(() => {}); }, every);
  // The first probe lands a few seconds after the window is up, never on the path that draws it.
  setTimeout(() => { liveTick().catch(() => {}); }, 3000);
}

ipcMain.handle('live:state', async () => {
  const s = settings.get();
  return { on: !!s.liveUpdate, minutes: s.liveMinutes, last: liveLast };
});

/* ---------------- the Explorer entry ---------------- */
async function applyShellMenu() {
  if (!isWin) return { ok: false, error: 'not windows' };
  const s = settings.get();
  try { return await shellmenu.apply(process.execPath, s.shellMenu !== false); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

ipcMain.handle('shellmenu:state', async () => (isWin ? shellmenu.status(process.execPath) : { ok: false, keys: [] }));
ipcMain.handle('shellmenu:apply', async () => applyShellMenu());

/* ---------------- update ---------------- */
function pushUpdate(payload) {
  if (win) win.webContents.send('update:event', payload);
}

ipcMain.handle('update:state', async () => {
  const d = update.dot(app.getVersion());
  // kind is what this update will actually download: the window names it before the first byte
  // arrives, so it comes from the same function the download uses.
  return { version: app.getVersion(), dot: d.dot, state: d.state, kind: update.plannedKind(d.state) };
});

ipcMain.handle('update:check', async () => {
  pushUpdate({ type: 'checking' });
  const r = await update.check(app.getVersion());
  const d = update.dot(app.getVersion());
  pushUpdate({ type: 'state', dot: d.dot, result: r, state: d.state });
  return Object.assign({}, r, { dot: d.dot });
});

let updateAbort = false;
ipcMain.handle('update:download', async (_e, opts = {}) => {
  updateAbort = false;
  // opts.installer is the screen saying "the small update failed, take the full installer":
  // an explicit choice, never a silent fallback.
  const r = await update.download(app.getVersion(), (p) => pushUpdate({ type: 'progress', received: p.received, total: p.total }), () => updateAbort, { installer: !!(opts && opts.installer) });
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

/* The small update: the new version is put on disk beside the running one, checked against the
 * manifest, and only then does the pointer name it. Nothing that is running is touched. */
async function installSmall() {
  const versionDir = path.join(__dirname, '..');
  const base = path.dirname(versionDir);
  const versionsDir = path.join(base, 'versions');
  const pointerFile = path.join(base, 'current.json');
  const manifestFile = path.join(base, 'manifest-' + app.getVersion() + '.json');
  if (!fs.existsSync(versionsDir) || !fs.existsSync(pointerFile)) {
    return { ok: false, error: 'this install predates the safe updater: install the new Setup once, and updates work from then on' };
  }
  return update.installApp({
    currentDir: versionDir,
    versionsDir,
    pointerFile,
    manifestFile,
    currentVersion: app.getVersion()
  });
}

ipcMain.handle('update:install', async () => {
  const st = update.readState();
  if (update.SMALL_UPDATE_READY && st.downloadedKind === 'app') {
    const small = await installSmall();
    if (!small.ok) {
      // The old version is exactly where it was; say what stopped it instead of starting a
      // download of the installer behind his back.
      return { ok: false, error: small.error || 'the update could not be put in place' };
    }
    pushUpdate({ type: 'installed', version: small.version, plan: small.plan });
    setTimeout(() => { app.relaunch(); app.exit(0); }, 400);
    return { ok: true, kind: 'app', version: small.version, previous: small.previous, plan: small.plan, linked: small.linked, written: small.written };
  }
  if (!st.downloadedFile) return { ok: false, error: 'there is nothing downloaded to install' };
  let hash = '';
  try { hash = await update.hashFile(st.downloadedFile); } catch (e) { return { ok: false, error: 'the update could not be read' }; }
  if (!st.downloadedSha256 || hash !== st.downloadedSha256) return { ok: false, error: 'the update changed on disk after it was verified' };

  // One way to install an update, and it is the installer's own window: the same Next / Update /
  // Finish a first install runs, ending with Run, which starts the new version. The silent swap
  // of the app files is gone - it is what left 4.8.3 unable to start - and so is the helper that
  // ran the installer with /S.
  const r = await update.install(st.downloadedFile);
  if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'the installer did not start' };
  pushUpdate({ type: 'installing' });
  // POOF holds its own exe open, and the wizard is about to replace it: the window closes now so
  // the installer is not waiting on a running copy.
  setTimeout(() => app.exit(0), 500);
  return { ok: true, kind: 'installer', ui: true, file: st.downloadedFile };
});

/* Rig only: the staged install, given a payload the rig made itself, so the failure paths can be
 * proved on a real machine without a release and without the network. It runs the same
 * update.installApp the button runs - a door, not a second implementation. */
if (process.env.POOF_RIG === '1') {
  ipcMain.handle('rig:install-app', async (_e, o) => {
    const opts = o || {};
    return update.installApp({
      currentDir: String(opts.currentDir || ''),
      versionsDir: String(opts.versionsDir || ''),
      pointerFile: String(opts.pointerFile || ''),
      manifestFile: String(opts.manifestFile || ''),
      currentVersion: String(opts.currentVersion || app.getVersion()),
      remote: opts.remote || null
    });
  });
}

ipcMain.handle('apps:icon', async (_e, p) => iconFor(p, { legacy: !!(p && p.legacy) }));

/* Why a row has no icon: every candidate that was tried, whether it was on disk, and what the
 * shell said. The rig prints this for the rows that stay empty, so the answer is the machine's,
 * not a guess. Rig only. */
ipcMain.handle('apps:icon-debug', async (_e, req) => {
  const r = req || {};
  const list = iconCandidates(r, { legacy: !!r.legacy });
  const out = [];
  for (const c of list) {
    let exists = false;
    try { exists = fs.existsSync(c); } catch (_) {}
    let got = false;
    let err = '';
    try {
      const img = await app.getFileIcon(c, { size: 'large' });
      got = !!(img && !img.isEmpty());
    } catch (e) { err = String((e && e.message) || e); }
    out.push({ path: c, exists, got, err });
  }
  return { ask: { path: r.path || '', location: r.location || '', uninstall: r.uninstall || '', source: r.source || '' }, candidates: out };
});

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

/* A record whose program is gone still has its uninstall entry. Removing that entry is the only
 * honest action left, and it is built here rather than in the page so it goes through the same
 * executor, the same registry backup and the same verification as everything else. No restore
 * point: it changes one key and nothing on disk. */
ipcMain.handle('plan:remove-entry', async (_e, entry = {}) => {
  if (!isWin) throw new Error('not windows');
  const key = String((entry && entry.keyPath) || '').trim();
  if (!key) return { ok: false, empty: true, reason: 'this entry has no registry key to remove' };
  const plan = {
    app: { id: (entry && entry.id) || 'entry', name: (entry && entry.name) || '', installLocation: '', keyPath: key },
    createdAt: new Date().toISOString(),
    steps: [{
      id: 'registry', kind: 'delete-registry', label: 'Remove the entry', selected: true,
      items: [{ cleanId: 'k:' + key, key, view: 'auto', risk: 'ok', selected: true }]
    }],
    totals: {},
    warnings: [],
    options: { restorePoint: false, registryBackup: true, quarantine: false, stopProcesses: false, deferToReboot: false, runUninstaller: false }
  };
  const elev = await elevate.detect();
  const result = await runJob('execute-plan', {
    plan,
    selfDir: app.getAppPath(),
    isAdmin: !!(elev && elev.isAdmin),
    apps: appListForGuard([])
  }, 120000);
  try { result.report = writeReport(result, plan); } catch (_) {}
  return result;
});

ipcMain.handle('plan:execute', async (_e, payload = {}) => {
  if (!isWin) throw new Error('not windows');
  const plan = payload.plan;
  // The guard only stands down for work that collides with the game: stopping processes, or
  // touching Riot's own files. Removing something unrelated while Valorant is open is allowed,
  // and the answer to an app removal is never a modal about a game he is not playing.
  const g = await guard.check(true);
  const targets = [];
  for (const step of ((plan && plan.steps) || [])) {
    for (const it of (step.items || [])) if (it.path) targets.push(it.path);
  }
  if (g.active && guard.conflicts(targets)) {
    return { blocked: true, reason: guard.blockedMessage(g), guard: g };
  }
  const options = payload.options || {};
  for (const step of plan.steps) {
    if (options[step.id] === false) step.selected = false;
  }
  // Nothing ticked means nothing to do: no restore point, no run, and a reason the screen can
  // say. A restore point for a run that removes nothing costs him a checkpoint for nothing.
  const live = (plan.steps || []).filter((s) => s.selected !== false && (!s.items || s.items.some((i) => i.selected !== false)));
  if (!live.length) {
    return {
      ok: false, empty: true,
      reason: 'there is nothing ticked in this plan, so nothing was started and no restore point was made',
      counts: { deleted: 0, quarantined: 0, failed: 0, pending: 0, refused: 0 }, bytesFreed: 0
    };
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
  if (patch && (Object.prototype.hasOwnProperty.call(patch, 'liveUpdate') || Object.prototype.hasOwnProperty.call(patch, 'liveMinutes'))) startLive();
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'shellMenu')) applyShellMenu().catch(() => {});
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

/* A plain Windows restart, for the one case where POOF is the reason to restart: files it had to
 * leave for Windows to delete. It is only reachable from the banner that appears when such a
 * queue exists, and the person presses it. */
ipcMain.handle('power:restart', async () => {
  if (!isWin) return { started: false, message: 'not windows' };
  try {
    // The rig cannot reboot the machine it is running on, so under the rig the same press
    // schedules the restart far enough out that the rig can ask Windows to cancel it. Nothing
    // outside the rig ever sets this: on a real machine the restart is immediate.
    const rigDelay = process.env.POOF_RIG === '1' ? Math.max(0, Math.min(600, Number(process.env.POOF_RIG_RESTART_DELAY || 0) || 0)) : 0;
    const r = await runExe('shutdown.exe', ['/r', '/t', String(rigDelay)], { timeout: 20000 });
    const ok = r && (r.code === 0 || r.code === 1116 || r.code === 1190);
    return { started: !!ok, code: r && r.code, output: String((r && r.out) || '').slice(-300) };
  } catch (e) {
    return { started: false, message: String((e && e.message) || e) };
  }
});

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
  if (it.disabledId) { args.push('-Id', String(it.disabledId)); }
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
  // There is no machine-wide clear: emptying PendingFileRenameOperations also throws away
  // servicing work Windows and drivers queued, and that is not POOF's to discard.
  if (scope === 'all') return { ok: false, removed: 0, scope: 'all', error: 'POOF only clears the entries it queued itself' };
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
    const still = [];
    const log = [];
    for (const p of manifest.files || []) {
      let res = null;
      try { res = await files.removePath(p, { deferToReboot: false }); } catch (e) { res = { status: 'failed', reason: String((e && e.message) || e) }; }
      // The queue said Windows would remove it. Whether it did is checked, not assumed: a
      // record that says "removed" for a path that is still there is the whole defect again,
      // one restart later.
      const gone = !verify.exists(p);
      log.push({ at: new Date().toISOString(), path: p, gone, status: (res && res.status) || '', reason: (res && res.reason) || '' });
      if (!gone) still.push(p);
    }
    try {
      paths.ensure();
      const file = path.join(paths.base, 'pending.log');
      for (const l of log) require('fs').appendFileSync(file, JSON.stringify(l) + '\n');
    } catch (_) {}
    if (still.length) {
      // Still there after the restart it was queued for: it stays in the record so the next
      // start tries again, and the manifest is not thrown away.
      try { fs.writeFileSync(manifestFile, JSON.stringify(Object.assign({}, manifest, { files: still, retriedAt: new Date().toISOString() }), null, 2)); } catch (_) {}
    } else {
      try { pending.forget(manifest.files || []); } catch (_) {}
      fs.rmSync(manifestFile, { force: true });
    }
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
      else push('worker-cancel', !!r10 && r10.blocked === 'uninstaller' && took < 6000,
        'blocked=' + (r10 && r10.blocked) + ' took=' + took + 'ms'
        + ' keys=' + JSON.stringify(r10 && typeof r10 === 'object' ? Object.keys(r10) : typeof r10)
        + ' aborted=' + (r10 && r10.aborted) + ' error=' + String((r10 && r10.error) || '').slice(0, 120));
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

  /* ---- 4.6: the Explorer entry, the small window's delete, and the live probe ---- */

  // The right-click entry: written, read back, removed, and read back again. A menu entry that
  // does not work is worse than no entry, so what is checked is the registry, not the intent.
  try {
    const wrote = await shellmenu.apply(process.execPath, true);
    const on = await shellmenu.status(process.execPath);
    const removed = await shellmenu.apply(process.execPath, false);
    const off = await shellmenu.status(process.execPath);
    push('shell-menu', wrote.ok && on.ok && removed.ok && !off.ok,
      'write=' + wrote.ok + ' read-back=' + on.ok + ' remove=' + removed.ok + ' gone=' + !off.ok
      + ' errors=' + ((wrote.errors || []).concat(removed.errors || []).join('; ') || 'none'));
  } catch (e) { push('shell-menu', false, (e && e.message) || e); }

  // The small window's delete, on a real file, and the line it will not cross: the same call
  // with a Windows system file in its hands refuses instead of deleting.
  const qdir = path.join(paths.base, 'selftest-quick-' + Date.now());
  try {
    fs.mkdirSync(qdir, { recursive: true });
    const one = path.join(qdir, 'quick me.tmp');
    fs.writeFileSync(one, 'poof');
    const r = await deleteTargets([one]);
    const gone = !fs.existsSync(one);
    const sysFile = path.join(process.env.SystemRoot || 'C:\\Windows', 'notepad.exe');
    const r2 = await deleteTargets([sysFile]);
    const kept = fs.existsSync(sysFile);
    push('quick-delete', r.ok && r.deleted === 1 && gone && r2.refused === 1 && kept,
      'deleted=' + r.deleted + ' gone=' + gone + ' refused=' + r2.refused + ' system kept=' + kept
      + ' why=' + ((r2.items[0] && r2.items[0].reason) || ''));
  } catch (e) { push('quick-delete', false, (e && e.message) || e); }
  try { fs.rmSync(qdir, { recursive: true, force: true }); } catch (_) {}

  // The live probe: one HEAD request to the release page, and the tag it resolves to. This is
  // what a live-update tick costs, so it is measured rather than described.
  try {
    const t = await update.latestTag();
    push('live-probe', !!t.ok, 'tag=' + (t.tag || '') + (t.error ? ' error=' + t.error : ''));
  } catch (e) { push('live-probe', false, (e && e.message) || e); }

  try {
    const fw = await firmware.info();
    push('firmware-read', !fw.error, fw.biosVendor || '');
  } catch (e) { push('firmware-read', false, (e && e.message) || e); }
}

const cli = require('./cli');

if (cli.maybeRun(process.argv)) {
  // Headless: no window, no tray, no window event wiring. The CLI runs the same engine.
} else if (process.argv.includes('--apply-update') || process.argv.includes('--apply-app-update')) {
  // Nothing starts these any more. They are kept only so a build already on a machine that is
  // told to run one of them says what happened instead of opening a window with no app in it:
  // the updater runs the installer's own window now, and there is no silent path left.
  app.whenReady().then(() => {
    update.noteFailure('This build no longer installs updates silently. Open POOF and press Install, and the installer window will do it.');
    app.exit(0);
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
} else if (argsLib.isQuickDelete(process.argv)) {
  /* Explorer's entry, or files dropped straight on the exe: one small window, no program list,
   * no scan, no main window. The lock is taken so a second right-click lands in the window that
   * is already open instead of starting a second copy of POOF. */
  const targets = argsLib.quickTargets(process.argv);
  const gotLock = process.env.POOF_RIG === '1' ? true : app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', (_e, argv) => {
      const more = argsLib.quickTargets(argv);
      if (more.length) openQuick(more);
    });
    app.setAppUserModelId('com.vyron.poof');
    app.whenReady().then(async () => {
      paths.ensure();
      if (isWin) { try { await elevate.detect(); } catch (_) {} }
      await openQuick(targets);
    });
    app.on('window-all-closed', () => app.quit());
  }
} else {
  // The rig photographs several states at once by launching more than one instance. Those are
  // not the person's app: an environment variable only the rig sets tells them apart, and the
  // lock is untouched for everybody else.
  const gotLock = process.env.POOF_RIG === '1' ? true : app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', (_e, argv) => {
      // A right-click in Explorer while POOF is open belongs to the small window, not to a
      // second copy of the app.
      const more = argsLib.quickTargets(argv || []);
      if (more.length) { openQuick(more); return; }
      if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
    });
    app.setAppUserModelId('com.vyron.poof');
    app.whenReady().then(async () => {
      paths.ensure();
      // Until he picks a language himself, POOF speaks the language Windows is in.
      try { settings.adoptSystemLanguage(app.getLocale()); } catch (_) {}
      if (isWin) {
        await elevate.detect();
        try { quarantine.expireOld(settings.get().purgeAfterDays); } catch (_) {}
      }
      createWindow();
      // A new version is on trial until it has actually drawn its window: the renderer sends
      // 'ui:ready' from the real UI once the first paint is done, and that - with the window
      // loaded and no render process gone - is what tells the launcher to keep it.
      win.webContents.on('render-process-gone', (_e, details) => {
        try { update.noteFailure('the window stopped while it was starting: ' + ((details && details.reason) || 'gone')); } catch (_) {}
        if (global.__poofTrial) { try { process.exit(1); } catch (_) {} }
      });
      win.webContents.once('did-finish-load', () => {
        // The version this process is running is the one the launcher picked; prune reads the
        // pointer itself, so it is only asked after this version has proved it starts twice.
        const versionDir = path.join(__dirname, '..');
        let starts = 0;
        try { starts = update.countStart(versionDir); } catch (_) { starts = 0; }
        if (starts >= 2) { try { update.pruneVersions(path.dirname(versionDir)); } catch (_) {} }
      });
      applyShellSettings(settings.get());
      // The Explorer entry is written once, only when what is in the registry is not already
      // what it should be, and it never blocks the window: it is a handful of reg calls.
      applyShellMenu().catch(() => {});
      // Live update, if he has switched it on. With it off, POOF makes no request at all until
      // he presses Check for updates.
      startLive();
      // If the last update failed, he hears about it in the app instead of nothing.
      const failed = update.takeFailure();
      if (failed) {
        win.webContents.once('did-finish-load', () => {
          pushUpdate({ type: 'failed', error: failed.error, at: failed.at });
        });
      }
      if (process.argv.includes('--tray') && win) { try { win.hide(); } catch (_) {} }
      // Nothing here reaches the network on its own. The old four-second check on every launch
      // was exactly the background traffic he asked to be rid of; the check now happens when he
      // presses the button, or from the live loop he switched on himself.
    });
    app.on('window-all-closed', () => app.quit());
    app.on('will-quit', async () => { try { await restore.restoreFrequency(); } catch (_) {} });
  }
}
