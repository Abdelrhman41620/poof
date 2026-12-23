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
const { runJson } = require('./ps');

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
  const budget = { files: 0, limit: opts.limit || 250000, deadline: Date.now() + (opts.ms || 2500) };
  const out = { bytes: 0, files: 0, dirs: 0, newest: 0, truncated: false };
  if (!p || !exists(p)) return out;
  const stack = [p];
  while (stack.length) {
    if (opts.shouldAbort && opts.shouldAbort()) { out.truncated = true; return out; }
    if (budget.files > budget.limit || Date.now() > budget.deadline) { out.truncated = true; return out; }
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
          try { const f = fs.lstatSync(full); out.bytes += f.size; out.files++; if (f.mtimeMs > out.newest) out.newest = f.mtimeMs; } catch (_) {}
        }
      }
    } else {
      budget.files++;
      out.files++;
      out.bytes += st.size;
      if (st.mtimeMs > out.newest) out.newest = st.mtimeMs;
    }
  }
  return out;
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

function withinAllowedRoot(target) {
  const n = safety.norm(target);
  if (!n) return false;
  const allowed = roots();
  if (allowed.some((r) => n === r || n.startsWith(r + '\\'))) return true;
  // Explicit cache directories that live outside those roots (Windows Update download cache).
  const explicit = [safety.norm(path.join(SYS, 'SoftwareDistribution', 'Download')), safety.norm(path.join(SYS, 'Temp'))];
  return explicit.some((e) => n === e || n.startsWith(e + '\\'));
}

/* ------------------------------------------------------------------ rules */

const CACHE_DIRS = () => {
  const list = [];
  const add = (p, label, why) => { if (p) list.push({ path: p, label, why }); };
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

function looksLikeInstaller(name) {
  return INSTALLER_EXT.test(name);
}

/* ------------------------------------------------------------------ the sweep */

/**
 * @param {object} opts { minInstallerDays, minOrphanDays, minUnusedDays, apps }
 * @param {(p:object)=>void} onProgress
 * @param {()=>boolean} shouldAbort
 */
async function sweep(opts = {}, onProgress = () => {}, shouldAbort = () => false) {
  const started = Date.now();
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

  const totals = { items: 0, bytes: 0, files: 0 };
  let lastEmit = 0;
  const emit = (phase, current) => {
    const t = Date.now();
    if (t - lastEmit < 120 && current) return;
    lastEmit = t;
    onProgress({ phase, items: totals.items, bytes: totals.bytes, files: totals.files, current: current || '', elapsed: t - started });
  };

  const push = (item) => {
    if (!item) return;
    const key = item.path ? 'p:' + safety.norm(item.path) : item.key ? 'k:' + item.key.toLowerCase() : 'a:' + item.appId;
    if (seen.has(key)) return;
    const guard = item.path
      ? safety.assessPath(item.path, { selfDir: opts.selfDir, quarantineDir: opts.quarantineDir })
      : safety.assessRegKey(item.key || '');
    if (guard.level === 'invalid') { skipped.push({ target: item.path || item.key, reason: guard.reason }); return; }
    if (item.path && !withinAllowedRoot(item.path)) { skipped.push({ target: item.path, reason: 'outside the folders Sweep is allowed to touch' }); return; }
    seen.add(key);
    const risk = guard.level === 'ok' ? (item.risk || 'ok') : guard.level;
    const entry = Object.assign({
      id: 'sw-' + (items.length + 1),
      risk,
      riskReason: guard.level === 'ok' ? (item.riskReason || '') : guard.reason
    }, item, { risk });
    // Nothing above 'ok' is ever ticked for the user. They can tick it themselves.
    entry.selected = entry.risk === 'ok' && item.selected !== false;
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
    if (shouldAbort()) return finish('stopped');
    if (!c.path || !exists(c.path)) continue;
    if (isLink(c.path)) continue;
    const m = sizeOf(c.path, { shouldAbort });
    if (!m.files) continue;
    push({
      kind: 'cache',
      action: 'delete-path',
      path: c.path,
      name: c.label,
      detail: c.why,
      bytes: m.bytes,
      files: m.files,
      reason: c.label + ' · ' + m.files.toLocaleString() + ' files · ' + c.why,
      evidence: { newest: m.newest ? new Date(m.newest).toISOString() : '', truncated: m.truncated }
    });
    emit('caches', c.path);
  }

  /* ---- 2. old installers ---- */
  emit('installers', '');
  const installerDirs = [path.join(PROFILE, 'Downloads'), path.join(PROFILE, 'Desktop'), path.join(PROFILE, 'Documents')].filter(Boolean);
  for (const dir of installerDirs) {
    if (shouldAbort()) return finish('stopped');
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      if (shouldAbort()) return finish('stopped');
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
        risk: matched ? 'caution' : 'ok',
        riskReason: matched ? 'its name matches a program that is installed; you may want to keep it' : '',
        selected: !matched,
        reason: 'installer · last changed ' + humanDays(st.mtimeMs) + (matched ? ' · a program with this name is installed' : ' · no installed program matches its name'),
        evidence: { mtime: new Date(st.mtimeMs).toISOString(), matchedInstalled: matched }
      });
      emit('installers', full);
    }
  }

  /* ---- 3. empty folders ---- */
  emit('empty', '');
  const emptyRoots = [PROFILE, PROGRAMDATA, PF, PF86].filter(Boolean);
  for (const root of emptyRoots) {
    if (shouldAbort()) return finish('stopped');
    const stack = [{ dir: root, depth: 0 }];
    while (stack.length) {
      if (shouldAbort()) return finish('stopped');
      const { dir, depth } = stack.pop();
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
      if (!entries.length) {
        if (dir === root) continue;
        let st;
        try { st = fs.lstatSync(dir); } catch (_) { continue; }
        if (daysAgo(st.mtimeMs) < 7) continue;
        push({
          kind: 'empty-folder',
          action: 'delete-path',
          path: dir,
          name: path.basename(dir),
          detail: 'a folder with nothing in it',
          bytes: 0,
          files: 0,
          reason: 'empty folder · nothing written since ' + humanDays(st.mtimeMs),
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
  const keepNames = new Set(['microsoft', 'windows', 'packages', 'temp', 'common files', 'windowsapps', 'programs', 'desktop', 'documents', 'downloads', 'start menu', 'poof', 'nvidia corporation', 'intel', 'amd', 'google', 'mozilla', 'adobe', 'apple', 'docker', 'package cache', 'nuget', 'node', 'npm']);
  for (const root of orphanRoots) {
    if (shouldAbort()) return finish('stopped');
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      if (shouldAbort()) return finish('stopped');
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      const full = path.join(root, e.name);
      const n = safety.norm(full);
      if (appPaths.has(n)) continue;
      if (keepNames.has(e.name.toLowerCase())) continue;
      if (matchesInstalled(e.name)) continue;
      if (safety.assessPath(full, { selfDir: opts.selfDir }).level !== 'ok') continue;
      const newest = newestInside(full, 1);
      if (!newest || daysAgo(newest) < limits.minOrphanDays) continue;
      const m = sizeOf(full, { shouldAbort, ms: 1500 });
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
        evidence: { newest: new Date(newest).toISOString(), matchedInstalled: false }
      });
      emit('orphans', full);
    }
  }

  /* ---- 5. dead registry entries ---- */
  emit('registry', '');
  for (const a of apps) {
    if (shouldAbort()) return finish('stopped');
    const loc = String(a.installLocation || '').replace(/["']/g, '').trim();
    const un = String(a.uninstallString || '').replace(/^"|"$/g, '').trim();
    const exe = (un.match(/^"?([^"]+?\.exe)"?/i) || [])[1] || '';
    const locMissing = loc.length > 2 && !exists(loc);
    const exeMissing = exe.length > 2 && !exists(exe);
    if (locMissing && (exeMissing || !exe)) {
      push({
        kind: 'registry',
        action: 'delete-key',
        key: a.keyPath,
        name: a.name,
        detail: 'an uninstall entry whose program is not there any more',
        bytes: 0,
        files: 0,
        reason: 'the uninstall entry points at ' + (locMissing ? loc : exe) + ', which does not exist',
        evidence: { installLocation: loc, uninstallString: un, name: a.name }
      });
      emit('registry', a.keyPath);
    }
  }
  try {
    const startup = await runJson('startup.ps1', [], { timeout: 45000 });
    if (Array.isArray(startup)) {
      for (const s of startup) {
        if (shouldAbort()) return finish('stopped');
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
            evidence: { command: cmd }
          });
        }
      }
    }
  } catch (e) { errors.push('startup entries could not be read: ' + ((e && e.message) || e)); }

  /* ---- 6. apps that have sat unused ---- */
  emit('unused', '');
  for (const a of apps) {
    if (shouldAbort()) return finish('stopped');
    const loc = String(a.installLocation || '').replace(/["']/g, '').trim();
    if (loc.length < 4 || !isDir(loc)) continue;
    if (safety.assessPath(loc, { selfDir: opts.selfDir }).level !== 'ok') continue;
    const newest = newestInside(loc, 2);
    if (!newest || daysAgo(newest) < limits.minUnusedDays) continue;
    const m = sizeOf(loc, { shouldAbort, ms: 1500 });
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

module.exports = { sweep, looksLikeInstaller, withinAllowedRoot, sizeOf, newestInside, humanDays, CACHE_DIRS };
