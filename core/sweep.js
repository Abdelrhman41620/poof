'use strict';
/**
 * Sweep: finds what is left behind, and says why for every single item.
 *
 * The scanner proposes; it never removes. Every item carries a reason a person can read and
 * check, the evidence behind it, and a risk from core/safety.js. Nothing here decides what
 * gets deleted: the screen does, and only for what the user ticked.
 *
 * It only proposes paths it is allowed to touch: under the user's own profile, ProgramData,
 * Program Files, or an explicitly listed cache directory. Anything core/safety.js calls
 * invalid is dropped and counted, never offered.
 */
const fs = require('fs');
const path = require('path');
const safety = require('./safety');
const confidence = require('./confidence');
const { cleanId } = require('./cleanid');
const { runJson } = require('./ps');
const cloud = require('./cloud');

const DAY = 86400000;
const PROFILE = process.env.USERPROFILE || '';
const LOCAL = process.env.LOCALAPPDATA || '';
const ROAMING = process.env.APPDATA || '';
const PROGRAMDATA = process.env.ProgramData || 'C:\\ProgramData';
const PF = process.env.ProgramFiles || 'C:\\Program Files';
const PF86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
const SYS = process.env.SystemRoot || 'C:\\Windows';
const TEMP = process.env.TEMP || (LOCAL ? path.join(LOCAL, 'Temp') : '');

/* ------------------------------------------------------------------ helpers */

function exists(p) {
  try { fs.lstatSync(p); return true; } catch (_) { return false; }
}

function isDir(p) {
  try { return fs.lstatSync(p).isDirectory(); } catch (_) { return false; }
}

function isLink(p) {
  try { return fs.lstatSync(p).isSymbolicLink(); } catch (_) { return false; }
}

function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function daysAgo(ms) {
  return Math.max(0, Math.round((Date.now() - ms) / DAY));
}

function humanDays(ms) {
  const d = daysAgo(ms);
  if (d === 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 31) return d + ' days ago';
  if (d < 365) return Math.round(d / 30) + ' months ago';
  return (d / 365).toFixed(1) + ' years ago';
}

function sizeOf(p, opts = {}) {
  const budget = { files: 0, limit: opts.limit || 250000, deadline: Date.now() + (opts.ms || 1200) };
  const out = { bytes: 0, files: 0, dirs: 0, newest: 0, truncated: false, unread: 0 };
  if (!p || !exists(p)) return out;
  // The same folder can be a cache and a leftover. It is walked once per scan and the answer
  // reused: the second walk was pure cost.
  if (opts.cache && opts.cache.has(p)) return opts.cache.get(p);
  const done = (v) => { if (opts.cache) opts.cache.set(p, v); return v; };
  // Never walk into a folder whose files may live in the cloud: that walk is what pulls them
  // down over the network.
  if (opts.cloudRoots && cloud.isCloud(p, opts.cloudRoots)) { out.cloud = true; return done(out); }
  const stack = [p];
  let seen = 0;
  while (stack.length) {
    // A cancel has to be felt inside a folder, not after it: one huge folder used to run its
    // whole budget before anything could stop it.
    if (opts.shouldAbort && ((seen++ & 63) === 0) && opts.shouldAbort()) { out.truncated = true; return done(out); }
    if (budget.files > budget.limit || Date.now() > budget.deadline) { out.truncated = true; return done(out); }
    const cur = stack.pop();
    let st;
    try { st = fs.lstatSync(cur); } catch (_) { continue; }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      out.dirs++;
      let entries = [];
      try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (_) { continue; }
      for (const e of entries) {
        const full = path.join(cur, e.name);
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) stack.push(full);
        else {
          budget.files++;
          // A file that cannot be read is counted as unread, not as zero bytes: the row says so
          // in words instead of quietly showing a size that leaves it out.
          try { const f = fs.lstatSync(full); out.bytes += f.size; out.files++; if (f.mtimeMs > out.newest) out.newest = f.mtimeMs; } catch (_) { out.unread++; }
        }
      }
    } else {
      budget.files++;
      out.files++;
      out.bytes += st.size;
      if (st.mtimeMs > out.newest) out.newest = st.mtimeMs;
    }
  }
  return done(out);
}

/** Newest mtime anywhere under p, with a time budget, so freshness cannot be fooled by depth. */
function newestDeep(p, opts = {}) {
  const deadline = Date.now() + (opts.ms || 400);
  if (opts.cloudRoots && cloud.isCloud(p, opts.cloudRoots)) return 0;
  let newest = 0;
  const stack = [p];
  while (stack.length) {
    if (Date.now() > deadline) break;
    const cur = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isSymbolicLink()) continue;
      try {
        const st = fs.lstatSync(full);
        if (st.mtimeMs > newest) newest = st.mtimeMs;
        if (e.isDirectory()) stack.push(full);
      } catch (_) {}
    }
  }
  return newest;
}

function newestInside(p, depth = 2) {
  // Cheap "when was this last touched" without walking everything.
  let newest = 0;
  const visit = (dir, d) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      try {
        const st = fs.lstatSync(full);
        if (st.mtimeMs > newest) newest = st.mtimeMs;
        if (e.isDirectory() && d > 0 && !e.isSymbolicLink()) visit(full, d - 1);
      } catch (_) {}
    }
  };
  visit(p, depth);
  return newest;
}

/** Only these roots may ever produce a path item. */
function roots() {
  return [PROFILE, PROGRAMDATA, PF, PF86].filter(Boolean).map((r) => safety.norm(r));
}

const SYSTEM_DRIVE = String(process.env.SystemDrive || 'C:').toUpperCase();

/**
 * Where a path item may come from.
 *
 * On the system drive the rule is unchanged and narrow: the user's own profile, ProgramData,
 * Program Files, and the two Windows cache folders that are explicitly listed. On any other
 * fixed drive the rule is: anything that is not the drive root, not inside that drive's
 * Windows folder, and at least one folder deep. The guard in safety.js still has the last
 * word on every single path.
 */
function withinAllowedRoot(target, drives) {
  const n = safety.norm(target);
  if (!n) return false;
  const allowed = roots();
  if (allowed.some((r) => n === r || n.startsWith(r + '\\'))) return true;
  const explicit = [safety.norm(path.join(SYS, 'SoftwareDistribution', 'Download')), safety.norm(path.join(SYS, 'Temp'))];
  if (explicit.some((e) => n === e || n.startsWith(e + '\\'))) return true;

  const m = /^([a-z]):\\(.+)$/.exec(n);
  if (!m) return false;
  const letter = m[1].toUpperCase() + ':';
  if (letter === SYSTEM_DRIVE) return false;
  const list = (drives && drives.length ? drives : []).map((d) => String(d).toUpperCase());
  if (!list.includes(letter)) return false;
  const win = safety.norm(letter + '\\Windows');
  if (n === win || n.startsWith(win + '\\')) return false;
  const parts = n.split('\\').filter(Boolean);
  return parts.length >= 2;
}

/**
 * The fixed drives on this machine. Removable and network drives are never swept.
 *
 * Two things used to go wrong here and both were silent. A failed script fell back to the
 * system drive, so a machine with D: and E: was swept on C: alone; and a one-drive machine
 * came back as an object rather than an array, which was thrown away the same way. Now both
 * shapes are read, and an empty answer is said out loud instead of being papered over.
 */
/** What the script answered, as a list of drives. One volume comes back as an object. */
function readDrives(res) {
  const list = Array.isArray(res) ? res : (res && (res.letter || res.Letter) ? [res] : []);
  return list
    .filter((d) => d && (d.letter || d.Letter) && !/^(a|b):$/i.test(String(d.letter || d.Letter)))
    .map((d) => ({
      letter: String(d.letter || d.Letter).toUpperCase(),
      label: d.label || d.Label || '',
      size: d.size || d.Size || 0,
      free: d.free || d.Free || 0,
      system: !!(d.system || d.System)
    }));
}

async function fixedDrives() {
  let res = null;
  let why = '';
  try {
    res = await runJson('drives.ps1', [], { timeout: 30000 });
  } catch (e) {
    why = 'the drive list could not be read: ' + ((e && e.message) || e);
  }
  if (res && res.__error) why = 'the drive list could not be read: ' + res.__error;
  const drives = readDrives(res);
  if (!drives.length) {
    return {
      drives: [{ letter: SYSTEM_DRIVE, label: '', size: 0, free: 0, system: true }],
      why: why || 'Windows did not list any fixed drive, so only ' + SYSTEM_DRIVE + ' was swept'
    };
  }
  return { drives, why };
}

/* ------------------------------------------------------------------ rules */

const CACHE_DIRS = () => {
  const list = [];
  const add = (p, label, why) => { if (p) list.push({ path: p, label, why }); };
  // Every user on the machine, not only the one running POOF. A profile used once and left
  // behind keeps its own caches, and they are the same leftovers under a different name.
  const otherProfiles = () => {
    if (!PROFILE) return [];
    const usersRoot = path.dirname(PROFILE);
    const me = path.basename(PROFILE).toLowerCase();
    const skip = new Set([me, 'public', 'default', 'default user', 'all users', 'defaultapppool']);
    let names = [];
    try { names = fs.readdirSync(usersRoot); } catch (_) { return []; }
    return names
      .filter((n) => !skip.has(n.toLowerCase()))
      .map((n) => ({ name: n, dir: path.join(usersRoot, n) }))
      .filter((u) => exists(u.dir) && exists(path.join(u.dir, 'AppData')));
  };
  for (const u of otherProfiles()) {
    const local = path.join(u.dir, 'AppData', 'Local');
    const roaming = path.join(u.dir, 'AppData', 'Roaming');
    const who = u.name;
    add(path.join(local, 'Temp'), 'Temporary files (' + who + ')', 'scratch files a previous user of this machine left in Temp');
    add(path.join(local, 'Microsoft', 'Windows', 'INetCache'), 'Internet cache (' + who + ')', 'pages and images Windows kept for that user');
    add(path.join(local, 'D3DSCache'), 'Direct3D shader cache (' + who + ')', 'compiled shaders; rebuilt on demand');
    add(path.join(local, 'npm-cache'), 'npm cache (' + who + ')', 'downloaded packages npm keeps to install faster');
    add(path.join(local, 'pip', 'Cache'), 'pip cache (' + who + ')', 'downloaded Python packages kept for reinstalls');
    add(path.join(roaming, 'npm-cache'), 'npm cache (' + who + ')', 'downloaded packages npm keeps to install faster');
  }
  add(TEMP, 'Temporary files', 'the folder Windows and every installer writes scratch files into');
  if (LOCAL) add(path.join(LOCAL, 'Microsoft', 'Windows', 'INetCache'), 'Internet cache', 'pages and images kept by Windows for old browsing');
  if (LOCAL) add(path.join(LOCAL, 'NVIDIA', 'DXCache'), 'NVIDIA shader cache', 'compiled shaders; rebuilt on demand');
  if (LOCAL) add(path.join(LOCAL, 'NVIDIA', 'GLCache'), 'NVIDIA shader cache', 'compiled shaders; rebuilt on demand');
  if (LOCAL) add(path.join(LOCAL, 'D3DSCache'), 'Direct3D shader cache', 'compiled shaders; rebuilt on demand');
  if (LOCAL) add(path.join(LOCAL, 'npm-cache'), 'npm cache', 'downloaded packages npm keeps to install faster');
  if (ROAMING) add(path.join(ROAMING, 'npm-cache'), 'npm cache', 'downloaded packages npm keeps to install faster');
  if (LOCAL) add(path.join(LOCAL, 'pip', 'Cache'), 'pip cache', 'downloaded Python packages kept for reinstalls');
  if (LOCAL) add(path.join(LOCAL, 'Yarn', 'Cache'), 'Yarn cache', 'downloaded packages Yarn keeps to install faster');
  if (PROFILE) add(path.join(PROFILE, '.gradle', 'caches'), 'Gradle cache', 'build output Gradle keeps between builds');

  const chromium = [
    ['Google', 'Chrome'], ['Microsoft', 'Edge'], ['BraveSoftware', 'Brave-Browser'], ['Vivaldi', 'Vivaldi']
  ];
  for (const [vendor, product] of chromium) {
    if (!LOCAL) break;
    const base = path.join(LOCAL, vendor, product, 'User Data');
    let profiles = [];
    try { profiles = fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch (_) { continue; }
    for (const prof of profiles) {
      for (const sub of ['Cache', 'Code Cache', 'GPUCache', 'Service Worker']) {
        const p = path.join(base, prof, sub);
        if (exists(p)) add(p, product + ' cache', 'browser data kept for speed, rebuilt when you browse again');
      }
    }
  }
  const appCaches = [
    [ROAMING, 'Microsoft', 'Teams', ['Cache', 'Code Cache', 'GPUCache']],
    [ROAMING, 'Slack', null, ['Cache', 'Code Cache', 'GPUCache']],
    [ROAMING, 'discord', null, ['Cache', 'Code Cache', 'GPUCache']],
    [LOCAL, 'Microsoft', 'Teams', ['Cache', 'Code Cache', 'GPUCache']]
  ];
  for (const [rootDir, vendor, product, subs] of appCaches) {
    if (!rootDir) continue;
    const base = product ? path.join(rootDir, vendor, product) : path.join(rootDir, vendor);
    for (const sub of subs) {
      const p = path.join(base, sub);
      if (exists(p)) add(p, (product || vendor) + ' cache', 'chat client cache; it downloads what it needs again');
    }
  }
  if (ROAMING) {
    let ff = [];
    try { ff = fs.readdirSync(path.join(ROAMING, 'Mozilla', 'Firefox', 'Profiles'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch (_) {}
    for (const prof of ff) {
      const p = path.join(ROAMING, 'Mozilla', 'Firefox', 'Profiles', prof, 'cache2');
      if (exists(p)) add(p, 'Firefox cache', 'pages and images kept for speed');
    }
  }
  add(path.join(SYS, 'SoftwareDistribution', 'Download'), 'Windows Update download cache', 'update packages Windows already installed');
  add(path.join(SYS, 'Temp'), 'Windows temporary files', 'scratch files left by installers');
  return list;
};

const INSTALLER_EXT = /\.(exe|msi|msix|appx|appxbundle|msixbundle)$/i;

/** An installer, not merely a program: a bare ShareX.exe is a portable app, not junk. */
/* Which program a leftover belongs to. The sweep found items with a kind and a path but no
 * owner, which is why the list could never say whose leftovers they are. The owner is read off
 * the path under the folders programs actually live in; a path outside those belongs to no
 * single program and says so. */
const APP_ROOTS = [
  /^[A-Za-z]:\\Program Files \(x86\)\\/i,
  /^[A-Za-z]:\\Program Files\\/i,
  /^[A-Za-z]:\\ProgramData\\/i,
  /^[A-Za-z]:\\Users\\[^\\]+\\AppData\\Local\\/i,
  /^[A-Za-z]:\\Users\\[^\\]+\\AppData\\Roaming\\/i,
  /^[A-Za-z]:\\Users\\[^\\]+\\AppData\\LocalLow\\/i
];
function ownerOfPath(p) {
  const s = String(p || '');
  for (const re of APP_ROOTS) {
    if (!re.test(s)) continue;
    const rest = s.replace(re, '');
    const seg = rest.split('\\')[0];
    if (seg) return seg;
  }
  return '';
}

function looksLikeInstaller(name) {
  if (!INSTALLER_EXT.test(name)) return false;
  const base = String(name).replace(INSTALLER_EXT, '');
  if (/(setup|installer|install|unins|redist|vcredist|dotnet|runtime|update|patch|bundle|offline|web-?install)/i.test(base)) return true;
  return /(^|[-_. ])v?\d+(\.\d+){1,3}($|[-_. ])/i.test(base);
}

/* ------------------------------------------------------------------ the sweep */

/**
 * @param {object} opts { minInstallerDays, minOrphanDays, minUnusedDays, apps }
 * @param {(p:object)=>void} onProgress
 * @param {()=>boolean} shouldAbort
 */
/* Folders that are never offered as leftovers, whatever their age and whatever the installed
 * list says. Windows' own profile folders and the shared anti-cheat and game-platform folders
 * are not ours to judge: deleting CrossDevice breaks a Windows feature, deleting EasyAntiCheat
 * breaks a game that ships it. */
const NEVER_OFFER = new Set([
  'crossdevice', 'documents', 'desktop', 'downloads', 'pictures', 'music', 'videos',
  'favorites', 'links', 'contacts', 'saved games', 'searches', 'onedrive', 'appdata',
  'local', 'locallow', 'roaming', 'temporary internet files', 'cookies', 'recent',
  'easyanticheat', 'eaanticheat', 'battleye', 'battleyeanticheat', 'riot vanguard', 'vanguard',
  'steam', 'steamlibrary', 'epic games', 'origin', 'ea games', 'ubisoft', 'ubisoft game launcher',
  'gog galaxy', 'rockstar games', 'docker', 'dockerdesktop', 'wsl', 'windowsapps',
  'microsoft', 'windows', 'packages', 'programs', 'common files', 'modifiablewindowsapps',
  'reference assemblies', 'dotnet', 'msbuild', 'nuget', 'uninstall information', 'application data'
]);

/** Never offered, whoever claims it. OneDrive keeps a folder per account, so that name is a
 * prefix test. */
function neverOffer(name) {
  const n = String(name || '').toLowerCase().trim();
  if (!n) return true;
  if (NEVER_OFFER.has(n)) return true;
  if (n.startsWith('onedrive')) return true;
  return false;
}

/** Does this folder look like an application directory: an executable inside it, or a
 * version-shaped subfolder? A folder that only holds data is not ours to judge. */
function looksLikeAppDir(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return false; }
  for (const e of entries.slice(0, 400)) {
    const name = String((e && e.name) || '');
    if (e.isFile() && /\.exe$/i.test(name)) return true;
    if (e.isDirectory() && /^\d+(\.\d+){1,3}([._-].*)?$/.test(name)) return true;
  }
  return false;
}

/* The stages a sweep walks, in order. Each one is named on the screen while it runs, so a pass
 * that takes hours shows where it is instead of one long silence. */
const STAGES = [
  { id: 'caches', label: 'Caches' },
  { id: 'installers', label: 'Old installers' },
  { id: 'empty', label: 'Empty folders' },
  { id: 'orphans', label: 'Orphaned files' },
  { id: 'vendor-keys', label: 'Vendor keys' },
  { id: 'services', label: 'Services' },
  { id: 'tasks', label: 'Scheduled tasks' },
  { id: 'drivers', label: 'Driver store' },
  { id: 'providers', label: 'Event log' },
  { id: 'packages', label: 'Store packages' },
  { id: 'registry', label: 'Registry' },
  { id: 'drive', label: 'Whole drives' },
  { id: 'unused', label: 'Unused programs' }
];

async function sweep(opts = {}, onProgress = () => {}, shouldAbort = () => false) {
  const started = Date.now();
  const deadline = opts.deadlineMs ? started + opts.deadlineMs : 0;
  const overBudget = () => deadline > 0 && Date.now() > deadline;
  const items = [];
  const seen = new Set();
  const skipped = [];
  const errors = [];
  const limits = {
    minInstallerDays: opts.minInstallerDays != null ? opts.minInstallerDays : 30,
    minOrphanDays: opts.minOrphanDays != null ? opts.minOrphanDays : 120,
    minUnusedDays: opts.minUnusedDays != null ? opts.minUnusedDays : 180
  };

  let apps = opts.apps;
  if (!apps) {
    try {
      const res = await runJson('scan-apps.ps1', ['-IncludeStore'], { timeout: 180000 });
      apps = Array.isArray(res) ? res : [];
    } catch (e) {
      apps = [];
      errors.push('the installed program list could not be read: ' + ((e && e.message) || e));
    }
  }
  const appTokens = new Set();
  const appPaths = new Set();
  for (const a of apps) {
    const t = norm(a.name);
    if (t.length >= 4) appTokens.add(t);
    if (a.installLocation) appPaths.add(safety.norm(String(a.installLocation).replace(/["']/g, '')));
  }
  const matchesInstalled = (name) => {
    const t = norm(name);
    if (!t) return false;
    for (const a of appTokens) {
      if (a === t || a.startsWith(t) || t.startsWith(a)) return true;
    }
    return false;
  };

  let drivesWhy = '';
  let drives = [];
  if (opts.drives && opts.drives.length) {
    drives = opts.drives.map((d) => (typeof d === 'string' ? { letter: d.toUpperCase(), system: d.toUpperCase() === SYSTEM_DRIVE } : d));
  } else {
    const found = await fixedDrives();
    drives = found.drives;
    drivesWhy = found.why;
    if (drivesWhy) errors.push(drivesWhy);
  }
  const driveLetters = drives.map((d) => d.letter);
  // Folders whose contents may live in the cloud are never walked: measuring them can pull
  // the files down over the network.
  const cloudRoots = await cloud.list();
  // One walk per folder per scan, shared by every pass that needs a size.
  const measured = new Map();
  // The scan is one long synchronous walk per folder. Yielding between folders is what lets a
  // cancel arrive while it is still running, instead of after it has finished.
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  let folderNo = 0;
  const maybeYield = async () => { if ((++folderNo & 7) === 0) await tick(); };
  const cloudSkipped = [];
  const noteCloud = (p) => {
    if (!cloud.isCloud(p, cloudRoots)) return false;
    if (!cloudSkipped.some((c) => c.path === p)) cloudSkipped.push({ path: p, why: 'its files may live in the cloud, so it was not measured' });
    return true;
  };
  const totals = { items: 0, bytes: 0, files: 0 };
  let lastEmit = 0;
  let currentDrive = SYSTEM_DRIVE;
  const emit = (phase, current) => {
    const t = Date.now();
    if (t - lastEmit < 120 && current) return;
    lastEmit = t;
    // Which stage of how many: a long sweep has to say where it is, or two silent hours look
    // like a hang and get killed.
    const at = STAGES.findIndex((x) => x.id === phase);
    onProgress({
      phase, items: totals.items, bytes: totals.bytes, files: totals.files,
      current: current || '', elapsed: t - started, drive: currentDrive,
      stage: at === -1 ? null : { index: at + 1, count: STAGES.length, id: STAGES[at].id, label: STAGES[at].label }
    });
  };

  const push = (item) => {
    if (!item) return;
    const key = item.path
      ? 'p:' + safety.norm(item.path)
      : item.key
        ? 'k:' + item.key.toLowerCase() + (item.valueName ? '|v:' + String(item.valueName).toLowerCase() : '')
        : 'a:' + item.appId;
    if (seen.has(key)) return;
    const guard = item.path
      ? safety.assessPath(item.path, { selfDir: opts.selfDir, quarantineDir: opts.quarantineDir })
      : safety.assessRegKey(item.key || '');
    if (guard.level === 'invalid') { skipped.push({ target: item.path || item.key, reason: guard.reason }); return; }
    if (item.path && !withinAllowedRoot(item.path, driveLetters)) { skipped.push({ target: item.path, reason: 'outside the folders Sweep is allowed to touch' }); return; }
    seen.add(key);
    const risk = guard.level === 'ok' ? (item.risk || 'ok') : guard.level;
    const entry = Object.assign({
      id: 'sw-' + (items.length + 1),
      cleanId: cleanId(item),
      risk,
      riskReason: guard.level === 'ok' ? (item.riskReason || '') : guard.reason,
      // The screen translates this; the English above is for the written report.
      riskCode: guard.level === 'ok' ? (item.riskCode || '') : (guard.code || ''),
      riskArgs: guard.level === 'ok' ? (item.riskArgs || null) : (guard.args || null)
    }, item, { risk });
    // Nothing above 'ok' is ever ticked for the user. They can tick it themselves.
    entry.selected = entry.risk === 'ok' && item.selected !== false;
    // Whose leftover this is: the program itself for an unused app, the folder under Program
    // Files or AppData for everything else, and nothing when the path belongs to no program.
    entry.owner = item.owner || (entry.kind === 'unused-app' ? (entry.name || '') : '') || ownerOfPath(entry.path || '');
    // How sure the sweep is that this belongs to that program, with the reasons as codes. The
    // model is BCU's (see core/confidence.js). It is recorded for every path item and shown on
    // the row; it does not decide the tick yet - that comes after it is checked against a real
    // machine, because a wrong subtraction would hide a real leftover instead of protecting one.
    // A service and a task have no path of their own: their evidence is the name of the thing
    // and the binary it points at, so they are scored like everything else.
    // Every row that carries evidence of its own gets a score: the owner names a program, and an
    // item from one of the deeper stages names the file or key it was found by even when no
    // program owns it.
    // A program row has no path and no key of its own: it is the program, and it is scored on its
    // own record like every other row.
    // Every row gets a score for the screen. A row nobody owns is scored too, and the score is
    // marked display-only: it is there to be read, and it never decides what is ticked by itself.
    // That keeps a folder with no owner out of the automatic removal exactly as before.
    const ownsEvidence = !!(entry.owner || entry.evidence || (entry.kind === 'cache' && entry.labelKey));
    if (entry.path || entry.key || entry.serviceName || entry.taskName || entry.kind === 'unused-app' || entry.evidence || entry.store) {
      // Only a program the stage itself named counts as "the program this row is about". An owner
      // inferred from the folder a row sits in is not one: judging an empty folder named .temp
      // against the app that happens to own its parent drops the row's score for a mismatch that
      // was never a mismatch.
      const namedByStage = item.owner || (entry.kind === 'unused-app' ? (entry.name || '') : '') || entry.labelKey || '';
      const ctx = {
        productName: namedByStage,
        publisher: '',
        apps: apps || [],
        otherInstallLocations: (apps || []).map((a) => a && a.installLocation).filter(Boolean)
      };
      // An orphan is not "explicitly named by the program's record": that record is gone. It
      // earns its score from what is left on the disk, which is what partsFor reads.
      const parts = confidence.partsFor(entry, ctx);
      if (parts) {
        entry.confidence = confidence.score(parts);
        if (!ownsEvidence) entry.confidence.displayOnly = true;
      }
    }
    if (entry.selected === false && !entry.riskReason) entry.riskReason = 'nothing matched this program';
    items.push(entry);
    totals.items++;
    totals.bytes += entry.bytes || 0;
    totals.files += entry.files || 0;
    emit('found', entry.path || entry.key || entry.name);
  };

  /* ---- 1. caches ---- */
  emit('caches', '');
  for (const c of CACHE_DIRS()) {
    if (shouldAbort() || overBudget()) return finish('stopped');
    if (!c.path || !exists(c.path)) continue;
    if (isLink(c.path)) continue;
    if (noteCloud(c.path)) { emit('cache', c.path); continue; }
    const m = sizeOf(c.path, { shouldAbort, cloudRoots, cache: measured });
    if (!m.files) continue;
    push({
      kind: 'cache',
      action: 'delete-path',
      path: c.path,
      name: c.label,
      labelKey: c.label,
      detail: c.why,
      bytes: m.bytes,
      files: m.files,
      reason: c.label + ' · ' + m.files.toLocaleString() + ' files · ' + c.why,
      // The screen builds this sentence in the language he picked; the English above stays
      // for the written report, which is a technical record.
      i18n: { k: 'cache', label: c.label, why: c.why, files: m.files, unread: m.unread || 0 },
      evidence: { newest: m.newest ? new Date(m.newest).toISOString() : '', truncated: m.truncated, unread: m.unread || 0 }
    });
    emit('caches', c.path);
  }

  /* ---- 2. old installers ---- */
  emit('installers', '');
  // Downloads and Desktop only. Documents is where he keeps things on purpose.
  const installerDirs = [path.join(PROFILE, 'Downloads'), path.join(PROFILE, 'Desktop')].filter(Boolean);
  for (const dir of installerDirs) {
    if (shouldAbort() || overBudget()) return finish('stopped');
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      if (shouldAbort() || overBudget()) return finish('stopped');
      if (!e.isFile() || !looksLikeInstaller(e.name)) continue;
      const full = path.join(dir, e.name);
      let st;
      try { st = fs.lstatSync(full); } catch (_) { continue; }
      if (daysAgo(st.mtimeMs) < limits.minInstallerDays) continue;
      const base = e.name.replace(INSTALLER_EXT, '').replace(/[-_.]?(setup|installer|x64|x86|win64|win32|full|offline|latest|v?\d[\d.]*)$/gi, '');
      const matched = matchesInstalled(base);
      push({
        kind: 'installer',
        action: 'delete-path',
        path: full,
        name: e.name,
        detail: 'an installer file that is not the program itself',
        bytes: st.size,
        files: 1,
        risk: 'caution',
        riskReason: matched
          ? 'its name matches a program that is installed; you may want to keep it'
          : 'an installer he may want to keep; nothing is removed unless he ticks it',
        selected: false,
        reason: 'installer · last changed ' + humanDays(st.mtimeMs) + (matched ? ' · a program with this name is installed' : ' · no installed program matches its name'),
        i18n: { k: 'installer', ms: st.mtimeMs, matched },
        evidence: { mtime: new Date(st.mtimeMs).toISOString(), matchedInstalled: matched }
      });
      emit('installers', full);
    }
  }

  /* ---- 3. empty folders ---- */
  emit('empty', '');
  const emptyRoots = [PROFILE, PROGRAMDATA, PF, PF86].filter(Boolean);
  for (const root of emptyRoots) {
    if (shouldAbort() || overBudget()) return finish('stopped');
    const stack = [{ dir: root, depth: 0 }];
    while (stack.length) {
      if (shouldAbort() || overBudget()) return finish('stopped');
      const { dir, depth } = stack.pop();
      await maybeYield();
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
      if (!entries.length) {
        if (dir === root) continue;
        if (neverOffer(path.basename(dir))) continue;
        let st;
        try { st = fs.lstatSync(dir); } catch (_) { continue; }
        if (daysAgo(st.mtimeMs) < 7) continue;
        // A folder inside a program that is installed belongs to that program: a game's
        // Saves, an app's plugins, a logs folder it recreates. Never offered.
        const dirNorm = safety.norm(dir);
        const insideApp = [...appPaths].some((ap) => ap && (dirNorm === ap || dirNorm.startsWith(ap + '\\')));
        if (insideApp) continue;
        push({
          kind: 'empty-folder',
          action: 'delete-path',
          path: dir,
          name: path.basename(dir),
          detail: 'a folder with nothing in it',
          bytes: 0,
          files: 0,
          risk: 'caution',
          riskReason: 'an empty folder can be a placeholder an app makes again; tick it only if you know it is junk',
          selected: false,
          reason: 'empty folder · nothing written since ' + humanDays(st.mtimeMs),
          i18n: { k: 'empty', ms: st.mtimeMs },
          evidence: { mtime: new Date(st.mtimeMs).toISOString() }
        });
        emit('empty', dir);
        continue;
      }
      if (depth >= 4) continue;
      for (const e of entries) {
        if (!e.isDirectory() || e.isSymbolicLink()) continue;
        const full = path.join(dir, e.name);
        if (safety.assessPath(full, { selfDir: opts.selfDir }).level === 'invalid') continue;
        stack.push({ dir: full, depth: depth + 1 });
      }
    }
  }

  /* ---- 4. orphans: folders no installed program claims ---- */
  emit('orphans', '');
  const orphanRoots = [PROGRAMDATA, LOCAL, ROAMING, PF, PF86].filter(Boolean);
  const keepNames = new Set(['microsoft', 'windows', 'packages', 'temp', 'common files', 'windowsapps', 'programs', 'desktop', 'documents', 'downloads', 'start menu', 'poof',
    // Windows' own components live here and are not leftovers.
    'windows defender', 'windows defender advanced threat protection', 'windows mail', 'windows media player',
    'windows nt', 'windows portable devices', 'windows security', 'windows sidebar', 'windows kits',
    'internet explorer', 'modifiablewindowsapps', 'reference assemblies', 'dotnet', 'msbuild', 'nuget',
    'uninstall information', 'application data',
    'nvidia corporation', 'intel', 'amd', 'google', 'mozilla', 'adobe', 'apple', 'docker', 'node', 'npm']);
  // Anything an installed program points at, by folder or by uninstaller, is its property.
  const claimedPaths = new Set();
  for (const a of apps) {
    const loc = String(a.installLocation || '').replace(/["']/g, '').trim();
    if (loc.length > 2) claimedPaths.add(safety.norm(loc));
    const un = String(a.uninstallString || '') + ' ' + String(a.quietUninstallString || '');
    const m = un.match(/[A-Za-z]:\\[^"]+?\.exe/i);
    if (m) claimedPaths.add(safety.norm(path.dirname(m[0])));
  }
  const publisherTokens = new Set();
  for (const a of apps) {
    const pub = norm(a.publisher);
    if (pub.length >= 4 && pub.indexOf('microsoft') !== 0) publisherTokens.add(pub);
  }
  const claimed = (dir) => {
    const n = safety.norm(dir);
    for (const c of claimedPaths) {
      if (!c) continue;
      if (n === c || n.startsWith(c + '\\') || c.startsWith(n + '\\')) return true;
    }
    return false;
  };
  for (const root of orphanRoots) {
    if (shouldAbort() || overBudget()) return finish('stopped');
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      if (shouldAbort() || overBudget()) return finish('stopped');
      await maybeYield();
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      const full = path.join(root, e.name);
      const n = safety.norm(full);
      if (appPaths.has(n)) continue;
      if (neverOffer(e.name)) continue;
      if (keepNames.has(e.name.toLowerCase())) continue;
      if (matchesInstalled(e.name)) continue;
      if (publisherTokens.has(norm(e.name))) continue;
      if (claimed(full)) continue;
      if (safety.assessPath(full, { selfDir: opts.selfDir }).level !== 'ok') continue;
      // Freshness has to look deep: a folder's own timestamp does not move when files
      // several levels down change, and a program writing into it keeps it alive.
      if (noteCloud(full)) continue;
      // Only a folder that looks like an application directory is ever an orphan. A folder
      // that holds data, or that Windows or a game platform made, is not ours to judge.
      if (!looksLikeAppDir(full)) continue;
      // One walk for size, file count and freshness together. It used to be three walks over
      // the same folder, which is most of what made a sweep cost so much.
      const m = sizeOf(full, { shouldAbort, ms: 1200, cloudRoots, cache: measured });
      const newest = m.newest || 0;
      if (!newest || daysAgo(newest) < limits.minOrphanDays) continue;
      push({
        kind: 'orphan',
        action: 'delete-path',
        path: full,
        name: e.name,
        detail: 'a folder no installed program claims',
        bytes: m.bytes,
        files: m.files,
        risk: 'caution',
        selected: false,
        reason: 'no installed program matches this folder · nothing written since ' + humanDays(newest),
        i18n: { k: 'orphan', ms: newest },
        evidence: { newest: new Date(newest).toISOString(), matchedInstalled: false }
      });
      emit('orphans', full);
    }
  }

  /* ---- 4b. vendor keys whose program is gone ----
   * The case Revo cannot do and the one that matters here: a program removed behind our back
   * leaves no uninstall entry, but its vendor key often survives with an InstallPath value that
   * still names the folder. HKLM\SOFTWARE\<vendor> is a first-class place to look, next to the
   * same key under HKCU - Revo walks only HKCU, so the machine-wide half is invisible to it. */
  emit('vendor-keys', '');
  try {
    const vendorStats = { keys: 0, withPath: 0, folderGone: 0, skippedInstalled: 0, offered: 0 };
    // A vendor key is excused only by a program that is really on the disk. A leftover uninstall
    // entry whose folder and uninstaller are both gone is a ghost, and a ghost must not hide a
    // key: that is exactly how an orphan hides in the real world, and the case this stage exists
    // for. So the excuse is checked against files, not against a name in the app list.
    const liveNames = (apps || []).filter((a) => {
      const loc = String(a && a.installLocation || '').replace(/["']/g, '').trim();
      const un = String(a && a.uninstallString || '').replace(/^"|"$/g, '').trim();
      const exe = (un.match(/^"?([^"]+?\.exe)"?/i) || [])[1] || '';
      return (loc.length > 2 && exists(loc)) || (exe.length > 2 && exists(exe));
    }).map((a) => String(a.name || '').toLowerCase()).filter(Boolean);
    // One PowerShell pass for all three hives. A call per key took minutes on a real machine and
    // made the stage look like a hang.
    let rows = [];
    try {
      const res = await runJson('vendor-keys.ps1', [], { timeout: 120000 });
      // The script reports how many keys it walked as well as what it found, so a short list can
      // be told apart from a broken enumeration.
      rows = Array.isArray(res) ? res : (res && Array.isArray(res.rows) ? res.rows : []);
      if (res && !Array.isArray(res) && typeof res.scanned === 'number') vendorStats.scanned = res.scanned;
    } catch (e) {
      errors.push('vendor keys: ' + String((e && e.message) || e));
      rows = [];
    }
    vendorStats.keys = rows.length;
    // What Windows itself remembers about programs that are no longer installed. A vendor key
    // that records no folder is only offered when this names a program of that name: otherwise
    // every HKLM\SOFTWARE key with no Path (ODBC, Policies, Classes and the rest) would be a
    // leftover, and the sweep would be guessing.
    let evidence = [];
    try {
      const ev = await runJson('amcache-names.ps1', [], { timeout: 90000 });
      evidence = (ev && Array.isArray(ev.entries)) ? ev.entries : [];
      vendorStats.evidenceEntries = evidence.length;
      vendorStats.evidenceScanned = (ev && typeof ev.scanned === 'number') ? ev.scanned : 0;
      vendorStats.evidenceBranches = (ev && Array.isArray(ev.branches)) ? ev.branches : [];
      if (ev && ev.error) vendorStats.evidenceError = String(ev.error);
    } catch (e) {
      vendorStats.evidenceError = String((e && e.message) || e);
    }
    const squash = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    // The second witness, read only if it is needed: the Windows Installer package cache keeps
    // the product name of every program installed from an MSI, and that file outlives the
    // uninstaller. A machine with thousands of packages is time-boxed by the script itself.
    let msiNames = null;
    const msiEvidenceFor = async (vendor) => {
      const want = squash(vendor);
      if (!want || want.length < 3) return null;
      if (msiNames === null) {
        msiNames = [];
        try {
          const ms = await runJson('msi-names.ps1', ['-Seconds', '8'], { timeout: 30000 });
          msiNames = (ms && Array.isArray(ms.names)) ? ms.names : [];
          vendorStats.msiNames = msiNames.length;
          if (ms && typeof ms.scanned === 'number') vendorStats.msiScanned = ms.scanned;
          if (ms && ms.error) vendorStats.msiError = String(ms.error);
        } catch (e) {
          vendorStats.msiError = String((e && e.message) || e);
        }
      }
      for (const n of msiNames) {
        if (squash(n).indexOf(want) !== -1) return String(n);
      }
      return null;
    };
    const evidenceFor = (vendor) => {
      const want = squash(vendor);
      if (!want || want.length < 3) return null;
      for (const e of evidence) {
        const hay = squash(e.path) + ' ' + squash(e.name);
        if (hay.indexOf(want) !== -1) return String(e.path || e.name || '');
      }
      return null;
    };
    // Why a key was left alone, recorded rather than dropped: a sweep that silently ignores a
    // surviving key is indistinguishable from one that never saw it.
    const vendorSkipped = [];
    for (const row of rows) {
      if (shouldAbort() || overBudget()) return finish('stopped');
      const vendor = String(row.vendor || '');
      const lower = vendor.toLowerCase();
      if (!vendor) continue;
      if (liveNames.some((n) => n === lower || (n.length > 3 && (n.includes(lower) || lower.includes(n))))) {
        vendorStats.skippedInstalled += 1;
        if (vendorSkipped.length < 100) vendorSkipped.push({ key: row.key, why: 'a program with this name is on the disk', recorded: String(row.value || '') });
        continue;
      }
      vendorStats.withPath += 1;
      const recorded = String(row.value || '').replace(/^"|"$/g, '').replace(/\\+$/, '').trim();
      if (!recorded || recorded.length < 4) {
        // No folder recorded, and nothing installed under that name. The machine's own record
        // decides: a program of that name ran here, so the key is a leftover of a program that
        // is gone; no record, and the key is simply a key this stage cannot judge.
        // The key's own shape is the last witness, and the cheapest. Two shapes count: a key
        // that carries an install-path value with nothing in it, and a key that is an empty husk
        // with no values and no subkeys at all. Both are what an uninstaller leaves behind (the
        // 7-Zip key on a real machine is the husk). Nothing installed answers to the name, so
        // the row is a caution: it is offered, never taken without a tick.
        if (row.emptyKey || row.pathValue) {
          if (row.emptyKey) vendorStats.emptyKeys = (vendorStats.emptyKeys || 0) + 1;
          else vendorStats.pathValueEmpty = (vendorStats.pathValueEmpty || 0) + 1;
          emit('vendor-keys', row.key);
          push({
            kind: 'registry',
            action: 'delete-key',
            key: row.key,
            name: vendor,
            owner: vendor,
            detail: row.emptyKey
              ? 'the vendor key is an empty husk - no values and no subkeys - and no program of that name is installed'
              : 'the vendor key records an install path and the path is empty, so the program that wrote it is gone',
            bytes: 0,
            files: 0,
            risk: 'caution',
            selected: false,
            reason: row.emptyKey
              ? 'no uninstall entry, no folder, and this key holds nothing at all'
              : 'no uninstall entry, no folder, and the install path this key records is empty',
            i18n: { k: row.emptyKey ? 'vendor-husk' : 'vendor-orphan' },
            vendorKey: true,
            recordedPath: false,
            evidence: row.emptyKey
              ? { emptyKey: true, hive: row.hive }
              : { emptyPathValue: true, hive: row.hive, valueName: row.valueName }
          });
          vendorStats.offered += 1;
          continue;
        }
        let seen = evidenceFor(vendor);
        let witness = 'its app-compatibility record';
        if (!seen) {
          const msi = await msiEvidenceFor(vendor);
          if (msi) { seen = 'the Windows Installer package for ' + msi; witness = 'its cached installer package'; }
        }
        if (!seen) {
          vendorStats.noEvidence = (vendorStats.noEvidence || 0) + 1;
          if (vendorSkipped.length < 100) vendorSkipped.push({ key: row.key, why: 'no folder recorded, and nothing on the machine says the program was ever here', recorded });
          continue;
        }
        vendorStats.evidenceOnly = (vendorStats.evidenceOnly || 0) + 1;
        emit('vendor-keys', row.key);
        push({
          kind: 'registry',
          action: 'delete-key',
          key: row.key,
          name: vendor,
          owner: vendor,
          detail: 'the vendor key survives, the program is gone, and Windows still keeps ' + witness + ' (' + seen + ')',
          bytes: 0,
          files: 0,
          risk: 'caution',
          selected: false,
          reason: 'no uninstall entry and no folder, and the machine records the program at ' + seen,
          i18n: { k: 'vendor-orphan' },
          vendorKey: true,
          recordedPath: false,
          evidence: { evidencePath: seen, hive: row.hive, amcache: true }
        });
        vendorStats.offered += 1;
        continue;
      }
      if (exists(recorded)) {
        if (vendorSkipped.length < 100) vendorSkipped.push({ key: row.key, why: 'the folder this key records is still on the disk', recorded });
        continue;
      }
      vendorStats.folderGone += 1;
      emit('vendor-keys', row.key);
      push({
        kind: 'registry',
        action: 'delete-key',
        key: row.key,
        name: vendor,
        owner: vendor,
        detail: 'the vendor key survives, and the folder it names is not on the disk',
        bytes: 0,
        files: 0,
        risk: 'caution',
        selected: false,
        reason: 'no uninstall entry, and the folder this key records (' + recorded + ') is gone',
        i18n: { k: 'vendor-orphan' },
        vendorKey: true,
        recordedPath: true,
        evidence: { recordedPath: recorded, hive: row.hive, valueName: row.valueName }
      });
      vendorStats.offered += 1;
    }
    totals.vendorKeys = vendorStats;
    totals.vendorSkipped = vendorSkipped;
    // What the walk actually returned, verbatim. A count with no rows beside it cannot be told
    // apart from a stage that read nothing, and that ambiguity is what kept this in the dark.
    totals.vendorRows = rows.slice(0, 20);
  } catch (e) {
    // A stage that cannot read a hive is a stage that found nothing - but it must say so, or a
    // silent failure looks exactly like a clean machine.
    errors.push('vendor keys: ' + String((e && e.message) || e));
  }

  /* ---- 4c. services whose program is gone ----
   * A service is a registration that outlives its binary: the program is uninstalled, the
   * service entry stays, and Windows keeps trying to start something that is not there. Only a
   * service whose executable is a real path outside the Windows folder counts - a Windows
   * component is never ours to judge. */
  emit('services', '');
  try {
    const list = await runJson('services.ps1', [], { timeout: 90000 });
    const arr = Array.isArray(list) ? list : [];
    const WIN = String(process.env.SystemRoot || 'C:\\Windows').toLowerCase();
    let dead = 0;
    for (const s of arr) {
      if (shouldAbort() || overBudget()) return finish('stopped');
      const raw = String(s.path || '').trim();
      if (!raw) continue;
      const m = raw.match(/^"?([^"]+?\.exe)"?/i);
      if (!m) continue;
      const exe = m[1];
      if (!exe || exe.toLowerCase().startsWith(WIN)) continue;
      if (exists(exe)) continue;
      dead++;
      emit('services', s.name);
      push({
        kind: 'service',
        action: 'delete-service',
        serviceName: s.name,
        name: s.display || s.name,
        detail: 'the service is registered and the program it runs is not on the disk',
        bytes: 0,
        files: 0,
        risk: 'caution',
        selected: false,
        reason: 'the service ' + s.name + ' runs ' + exe + ', which is not on the disk',
        i18n: { k: 'service-orphan', exe, service: s.name },
        evidence: { exe, state: s.state, startMode: s.startMode }
      });
    }
    totals.deadServices = dead;
  } catch (e) {
    errors.push('services: ' + String((e && e.message) || e));
  }

  /* ---- 4d. scheduled tasks whose program is gone ----
   * Same shape as the services: the task stays and its action points at nothing. A task under
   * \Microsoft\ is Windows' own and is never reported. */
  emit('tasks', '');
  try {
    const list = await runJson('tasks.ps1', [], { timeout: 90000 });
    const arr = Array.isArray(list) ? list : [];
    const WIN = String(process.env.SystemRoot || 'C:\\Windows').toLowerCase();
    let dead = 0;
    for (const t of arr) {
      if (shouldAbort() || overBudget()) return finish('stopped');
      const actions = String(t.actions || '');
      const m = actions.match(/([A-Za-z]:\\[^"']*?\.exe)/i);
      if (!m) continue;
      const exe = m[1];
      if (exe.toLowerCase().startsWith(WIN)) continue;
      if (exists(exe)) continue;
      dead++;
      emit('tasks', t.name);
      push({
        kind: 'task',
        action: 'delete-task',
        taskName: t.name,
        taskPath: t.path || '\\',
        name: t.name,
        detail: 'the task is registered and the program it runs is not on the disk',
        bytes: 0,
        files: 0,
        risk: 'caution',
        selected: false,
        reason: 'the task ' + (t.path || '') + t.name + ' runs ' + exe + ', which is not on the disk',
        i18n: { k: 'task-orphan', exe, task: (t.path || '') + t.name },
        evidence: { exe, state: t.state, author: t.author || '' }
      });
    }
    totals.deadTasks = dead;
  } catch (e) {
    errors.push('tasks: ' + String((e && e.message) || e));
  }

  /* ---- 4e. driver packages nothing points at ----
   * The driver store keeps every package it was ever handed. One whose INF pnputil does not
   * publish is not in use by anything Windows knows about, and it is a folder on the disk like
   * any other leftover. */
  emit('drivers', '');
  try {
    const res = await runJson('driver-store.ps1', [], { timeout: 120000 });
    const arr = (res && Array.isArray(res.entries)) ? res.entries : [];
    if (res && res.error) errors.push('driver store: ' + String(res.error));
    let dead = 0;
    for (const d of arr) {
      if (shouldAbort() || overBudget()) return finish('stopped');
      const p = String(d.path || '');
      if (!p || !exists(p)) continue;
      dead++;
      emit('drivers', p);
      push({
        kind: 'orphan',
        action: 'delete-path',
        path: p,
        name: d.name || path.basename(p),
        detail: 'a driver package in the driver store that no installed driver points at',
        bytes: Number(d.bytes) || 0,
        files: 0,
        risk: 'caution',
        selected: false,
        reason: 'the driver package ' + (d.name || p) + ' is in the store and pnputil publishes no driver from it',
        i18n: { k: 'driver-orphan', pkg: d.name || path.basename(p) },
        evidence: { inf: d.inf || '', published: (res && res.published) || 0 }
      });
    }
    totals.deadDrivers = dead;
    totals.driverStoreScanned = (res && res.scanned) || 0;
  } catch (e) {
    errors.push('driver store: ' + String((e && e.message) || e));
  }

  /* ---- 4f. event-log providers whose binary is gone ----
   * The registration outlives the DLL that formatted its messages. Only a provider whose file is
   * a real path outside the Windows folder and is missing counts; a Windows component is never
   * ours to judge. */
  emit('providers', '');
  try {
    const res = await runJson('event-providers.ps1', [], { timeout: 90000 });
    const arr = (res && Array.isArray(res.entries)) ? res.entries : [];
    if (res && res.error) errors.push('event log: ' + String(res.error));
    const WIN = String(process.env.SystemRoot || 'C:\\Windows').toLowerCase();
    let dead = 0;
    for (const e of arr) {
      if (shouldAbort() || overBudget()) return finish('stopped');
      const file = String(e.file || '');
      if (!file || !file.toLowerCase().endsWith('.dll')) continue;
      if (file.toLowerCase().startsWith(WIN)) continue;
      if (e.exists) continue;
      dead++;
      const key = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WINEVT\\Publishers\\' + e.guid;
      emit('providers', e.name || e.guid);
      push({
        kind: 'registry',
        action: 'delete-key',
        key,
        name: e.name || e.guid,
        owner: e.name || e.guid,
        detail: 'the event-log provider is registered and the file it formats its messages from is not on the disk',
        bytes: 0,
        files: 0,
        risk: 'caution',
        selected: false,
        reason: 'the event-log provider ' + (e.name || e.guid) + ' names ' + file + ', which is not on the disk',
        i18n: { k: 'provider-orphan', file, provider: e.name || e.guid },
        evidence: { file, guid: e.guid }
      });
    }
    totals.deadProviders = dead;
    totals.providersScanned = (res && res.scanned) || 0;
  } catch (e) {
    errors.push('event log: ' + String((e && e.message) || e));
  }

  /* ---- 4g. store packages whose folder is gone ----
   * A packaged app registers itself in the AppModel repository, and that registration outlives
   * the package folder when the app is removed badly or its files go under it. Windows then
   * lists a package that cannot start. POOF reports these and does not delete the key: a
   * repository key is not a leftover to remove on a guess. */
  emit('packages', '');
  try {
    const res = await runJson('store-packages.ps1', [], { timeout: 90000 });
    const arr = (res && Array.isArray(res.entries)) ? res.entries : [];
    if (res && res.error) errors.push('store packages: ' + String(res.error));
    let dead = 0;
    for (const p of arr) {
      if (shouldAbort() || overBudget()) return finish('stopped');
      if (p.exists) continue;
      const folder = String(p.folder || '');
      if (!folder) continue;
      dead++;
      emit('packages', p.name);
      push({
        kind: 'registry',
        action: 'report-only',
        key: p.key,
        name: p.name,
        owner: p.name,
        detail: 'the package is registered and the folder it lives in is not on the disk',
        bytes: 0,
        files: 0,
        risk: 'caution',
        selected: false,
        reason: 'the store package ' + p.name + ' is registered and ' + folder + ' is not on the disk',
        i18n: { k: 'package-orphan', pkg: p.name, folder },
        evidence: { folder, guid: p.name }
      });
    }
    totals.deadPackages = dead;
    totals.packagesScanned = (res && res.scanned) || 0;
  } catch (e) {
    errors.push('store packages: ' + String((e && e.message) || e));
  }

  /* ---- 5. dead registry entries ---- */
  emit('registry', '');
  for (const a of apps) {
    if (shouldAbort() || overBudget()) return finish('stopped');
    const loc = String(a.installLocation || '').replace(/["']/g, '').trim();
    const un = String(a.uninstallString || '').replace(/^"|"$/g, '').trim();
    let exe = (un.match(/^"?([^"]+?\.exe)"?/i) || [])[1] || '';
    // MsiExec and rundll32 live in System32 and are never on the working directory. Resolving
    // them the naive way made every MSI look like it pointed at a missing program, and cleaning
    // that entry removes a program from Add/Remove while leaving it on disk.
    const exeBase = path.basename(exe).toLowerCase();
    if (exeBase === 'msiexec.exe' || exeBase === 'rundll32.exe') exe = path.join(SYS, 'System32', path.basename(exe));
    const locMissing = loc.length > 2 && !exists(loc);
    const exeMissing = exe.length > 2 && !exists(exe);
    // Both have to be gone. A stale InstallLocation with a live uninstaller is not proof.
    if (locMissing && exeMissing) {
      push({
        kind: 'registry',
        action: 'delete-key',
        key: a.keyPath,
        name: a.name,
        detail: 'an uninstall entry whose program is not there any more',
        bytes: 0,
        files: 0,
        reason: 'the uninstall entry points at ' + (locMissing ? loc : exe) + ', which does not exist',
        i18n: { k: 'registry', target: locMissing ? loc : exe },
        evidence: { installLocation: loc, uninstallString: un, name: a.name }
      });
      emit('registry', a.keyPath);
    }
  }
  try {
    const startup = await runJson('startup.ps1', [], { timeout: 45000 });
    if (Array.isArray(startup)) {
      for (const s of startup) {
        if (shouldAbort() || overBudget()) return finish('stopped');
        const cmd = String(s.command || '');
        const file = (cmd.match(/^"?([^"]+?\.(exe|dll|bat|cmd|vbs|ps1))"?/i) || [])[1] || '';
        if (file.length > 2 && !exists(file)) {
          push({
            kind: 'startup',
            action: 'delete-startup-value',
            key: s.key || s.path,
            valueName: s.name,
            path: s.path || '',
            name: s.name,
            detail: 'a startup entry whose program is gone',
            bytes: 0,
            files: 0,
            reason: 'it starts ' + file + ', which does not exist',
            i18n: { k: 'startup', file },
            evidence: { command: cmd }
          });
        }
      }
    }
  } catch (e) { errors.push('startup entries could not be read: ' + ((e && e.message) || e)); }

  /* ---- 6. every other fixed drive ---- */
  const otherDrives = drives.filter((d) => String(d.letter).toUpperCase() !== SYSTEM_DRIVE);
  const DRIVE_SKIP = new Set([
    // Windows' own folders, on any drive.
    '$recycle.bin', 'system volume information', 'windows', 'recovery', 'config.msi', 'boot', 'efi',
    'perflogs', 'msocache', 'documents and settings', 'system', '$windows.~bt', '$windows.~ws',
    // Program and user data. These are never "leftovers", whatever their age.
    'program files', 'program files (x86)', 'programdata', 'users', 'onedrivetemp', 'onedrive',
    'pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'dumpstack.log.tmp'
  ]);
  // A folder on a data drive is only offered when its name says it is junk. A folder called
  // Photos or Backups is his, and POOF does not know better.
  const LEFTOVER_NAME = /(^|[\s._-])(cache|caches|log|logs|temp|tmp|dumps?|crash|crashes|shadercache|thumbs|installer|installers|old|bak|backup_old)([\s._-]|$)/i;
  const vendorToken = (name) => {
    const n = norm(name);
    if (n.length < 4) return false;
    for (const a of apps) {
      const pub = norm(a.publisher);
      if (pub.length >= 4 && (pub.startsWith(n) || n.startsWith(pub))) return true;
      const an = norm(a.name);
      if (an.length >= 4 && (an.startsWith(n) || n.startsWith(an))) return true;
    }
    return false;
  };
  const leftoverShaped = (name) => LEFTOVER_NAME.test(name) || vendorToken(name);
  for (const d of otherDrives) {
    if (shouldAbort() || overBudget()) return finish('stopped');
    currentDrive = d.letter;
    emit('drive', d.letter);
    let entries = [];
    try { entries = fs.readdirSync(d.letter + '\\', { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      if (shouldAbort() || overBudget()) return finish('stopped');
      const name = String(e.name || '');
      if (!name || DRIVE_SKIP.has(name.toLowerCase())) continue;
      const full = path.join(d.letter + '\\', name);
      if (safety.assessPath(full, { selfDir: opts.selfDir }).level === 'invalid') continue;
      if (e.isSymbolicLink()) continue;

      // An installer sitting at the top of the drive.
      if (e.isFile() && looksLikeInstaller(name)) {
        let st;
        try { st = fs.lstatSync(full); } catch (_) { continue; }
        if (daysAgo(st.mtimeMs) < limits.minInstallerDays) continue;
        const base = name.replace(INSTALLER_EXT, '').replace(/[-_.]?(setup|installer|x64|x86|win64|win32|full|offline|latest|v?\d[\d.]*)$/gi, '');
        const matched = matchesInstalled(base);
        push({
          kind: 'installer',
          action: 'delete-path',
          path: full,
          name,
          drive: d.letter,
          detail: 'an installer file that is not the program itself',
          bytes: st.size,
          files: 1,
          risk: 'caution',
          riskReason: matched
            ? 'its name matches a program that is installed; you may want to keep it'
            : 'an installer he may want to keep; nothing is removed unless he ticks it',
          selected: false,
          reason: 'installer · last changed ' + humanDays(st.mtimeMs) + (matched ? ' · a program with this name is installed' : ' · no installed program matches its name'),
          i18n: { k: 'installer', ms: st.mtimeMs, matched },
          evidence: { mtime: new Date(st.mtimeMs).toISOString(), matchedInstalled: matched, drive: d.letter }
        });
        emit('drive', full);
        continue;
      }

      if (!e.isDirectory()) continue;
      let inner = [];
      try { inner = fs.readdirSync(full, { withFileTypes: true }); } catch (_) { continue; }

      // An empty folder at the top of a drive that is not a drive root, and only when the
      // name itself says it is junk.
      if (!inner.length) {
        if (!leftoverShaped(name)) continue;
      if (neverOffer(name)) continue;
        let st;
        try { st = fs.lstatSync(full); } catch (_) { continue; }
        if (daysAgo(st.mtimeMs) < 7) continue;
        push({
          kind: 'empty-folder',
          action: 'delete-path',
          path: full,
          name,
          drive: d.letter,
          detail: 'a folder with nothing in it',
          bytes: 0,
          files: 0,
          risk: 'caution',
          riskReason: 'an empty folder can be a placeholder an app makes again; tick it only if you know it is junk',
          selected: false,
          reason: 'empty folder · nothing written since ' + humanDays(st.mtimeMs),
          i18n: { k: 'empty', ms: st.mtimeMs },
          evidence: { mtime: new Date(st.mtimeMs).toISOString(), drive: d.letter }
        });
        emit('drive', full);
        continue;
      }

      // A folder no installed program claims, on another drive, and only when its name says
      // it is a cache, a log, a temp folder or a dump. A plain data folder is never offered.
      if (!leftoverShaped(name)) continue;
      const normName = norm(name);
      const claimed = normName.length >= 4 && ([...appPaths].some((ap) => ap && ap.endsWith('\\' + normName)) || matchesInstalled(name));
      if (claimed) continue;
      const m = sizeOf(full, { shouldAbort, ms: 1200, cloudRoots, cache: measured });
      if (!m.files) continue;
      const newest = m.newest || 0;
      if (newest && daysAgo(newest) < limits.minOrphanDays) continue;
      push({
        kind: 'orphan',
        action: 'delete-path',
        path: full,
        name,
        drive: d.letter,
        detail: 'a folder no installed program claims',
        bytes: m.bytes,
        files: m.files,
        risk: 'caution',
        selected: false,
        reason: 'no installed program matches this folder · nothing written since ' + humanDays(newest),
        i18n: { k: 'orphan', ms: newest },
        evidence: { newest: new Date(newest).toISOString(), matchedInstalled: false, drive: d.letter }
      });
      emit('drive', full);
    }
  }
  currentDrive = SYSTEM_DRIVE;

  /* ---- 7. apps that have sat unused ---- */
  emit('unused', '');
  for (const a of apps) {
    if (shouldAbort() || overBudget()) return finish('stopped');
    const loc = String(a.installLocation || '').replace(/["']/g, '').trim();
    if (loc.length < 4 || !isDir(loc)) continue;
    if (safety.assessPath(loc, { selfDir: opts.selfDir }).level !== 'ok') continue;
    // A running program does not write into its own folder, so folder timestamps alone
    // would call a daily-used app unused. The executable's own access time is the second
    // signal, and the later of the two wins.
    if (noteCloud(loc)) { emit('unused', loc); continue; }
    let newest = Math.max(newestInside(loc, 2), newestDeep(loc, { ms: 300, cloudRoots }));
    const exeHit = String(a.uninstallString || '').match(/[A-Za-z]:\\[^"]+?\.exe/i);
    if (exeHit) {
      try { const st = fs.statSync(exeHit[0]); newest = Math.max(newest, st.atimeMs || 0, st.mtimeMs || 0); } catch (_) {}
    }
    if (!newest || daysAgo(newest) < limits.minUnusedDays) continue;
    const m = sizeOf(loc, { shouldAbort, ms: 1200, cloudRoots, cache: measured });
    push({
      kind: 'unused-app',
      action: 'uninstall',
      path: loc,
      appId: a.id,
      name: a.name,
      detail: 'installed, and nothing in it has been written for a long time',
      bytes: m.bytes,
      files: m.files,
      risk: 'caution',
      selected: false,
      reason: 'nothing written inside this program since ' + humanDays(newest) + ' · removing it is a full uninstall, clearing its cache is not',
      i18n: { k: 'unused', ms: newest },
      evidence: { newest: new Date(newest).toISOString(), version: a.version || '', publisher: a.publisher || '' }
    });
    emit('unused', loc);
  }

  return finish('finished');

  function finish(state) {
    const byKind = {};
    for (const it of items) {
      const k = byKind[it.kind] || (byKind[it.kind] = { items: 0, bytes: 0, files: 0 });
      k.items++;
      k.bytes += it.bytes || 0;
      k.files += it.files || 0;
    }
    onProgress({ phase: state, items: totals.items, bytes: totals.bytes, files: totals.files, current: '', elapsed: Date.now() - started, done: true });
    return {
      state,
      drives: driveLetters,
      drivesWhy,
      cloudSkipped,
      startedAt: new Date(started).toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      items,
      totals: Object.assign({ byKind }, totals),
      skipped,
      errors
    };
  }
}

module.exports = { sweep, STAGES, ownerOfPath, looksLikeInstaller, withinAllowedRoot, fixedDrives, readDrives, sizeOf, newestInside, humanDays, neverOffer, looksLikeAppDir, CACHE_DIRS, SYSTEM_DRIVE };
