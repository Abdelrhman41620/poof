'use strict';
const fs = require('fs');
const path = require('path');
const { runJson } = require('./ps');
const safety = require('./safety');

function exists(p) {
  try { return fs.existsSync(p); } catch (_) { return false; }
}

function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function nameTokensFor(app) {
  const set = new Set();
  const name = norm(app.name);
  if (name.length >= 4) set.add(name);
  const first = norm(String(app.name || '').split(/[\s\-_ :.,()\[\]]+/).filter(Boolean)[0] || '');
  if (first.length >= 4) set.add(first);
  if (app.installLocation) {
    const b = norm(path.basename(String(app.installLocation).replace(/[\\/]+$/, '')));
    if (b.length >= 4) set.add(b);
  }
  return [...set];
}

function tokensFor(app) {
  const set = new Set();
  const name = norm(app.name);
  if (name.length >= 4) set.add(name);
  const first = norm(String(app.name || '').split(/[\s\-_:.,()\[\]]+/).filter(Boolean)[0] || '');
  if (first.length >= 4) set.add(first);
  const pub = norm(app.publisher);
  if (pub.length >= 4) set.add(pub);
  if (app.installLocation) {
    const b = norm(path.basename(String(app.installLocation).replace(/[\\/]+$/, '')));
    if (b.length >= 4) set.add(b);
  }
  const stop = new Set(['microsoft', 'corporation', 'software', 'windows', 'program', 'files', 'limited', 'inc', 'ltd', 'llc', 'gmbh', 'technologies', 'technology', 'company', 'systems']);
  return [...set].filter((t) => !stop.has(t));
}

function score(name, tokens) {
  const n = norm(name);
  if (!n) return 0;
  let best = 0;
  for (const t of tokens) {
    if (n === t) best = Math.max(best, 100);
    else if (n.startsWith(t) || t.startsWith(n)) best = Math.max(best, 80);
    else if (t.length >= 6 && n.includes(t)) best = Math.max(best, 55);
  }
  return best;
}

const ROOTS = [
  { p: process.env.ProgramData || 'C:\\ProgramData', label: 'ProgramData' },
  { p: process.env.LOCALAPPDATA || '', label: 'AppData\\Local' },
  { p: process.env.APPDATA || '', label: 'AppData\\Roaming' },
  { p: process.env.ProgramFiles || 'C:\\Program Files', label: 'Program Files' },
  { p: process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', label: 'Program Files (x86)' },
  { p: process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Temp') : '', label: 'Temp' }
].filter((r) => r.p);

const SKIP_DIRS = new Set(['microsoft', 'windows', 'packages', 'temp', 'common files', 'windowsapps', 'programs', 'desktop', 'documents', 'downloads', 'start menu', 'poof']);

async function scanFolders(app) {
  const tokens = tokensFor(app);
  const found = [];
  const skip = new Set();
  if (app.installLocation) skip.add(safety.norm(String(app.installLocation).replace(/[\\/]+$/, '')));
  for (const root of ROOTS) {
    let entries = [];
    try { entries = fs.readdirSync(root.p, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const full = path.join(root.p, e.name);
      if (skip.has(safety.norm(full))) continue;
      if (SKIP_DIRS.has(e.name.toLowerCase())) continue;
      const s = score(e.name, tokens);
      if (s >= 80) {
        // A folder that only matches the publisher belongs to a sibling product, not this one.
        const weak = score(e.name, nameTokensFor(app)) < 80;
        found.push({ path: full, label: root.label, score: s, weak, reason: (weak ? 'same publisher, different product: ' : 'folder name matches ') + '"' + e.name + '"' });
        skip.add(safety.norm(full));
      }
    }
  }
  return { paths: found, tokens };
}

async function scanRegistry(app) {
  const tokens = tokensFor(app);
  const out = [];
  const list = async (p) => {
    const res = await runJson('reg-list.ps1', ['-Path', p], { timeout: 30000 });
    return Array.isArray(res) ? res.map((r) => r.name) : [];
  };
  const hives = [
    { reg: 'HKCU\\SOFTWARE', ps: 'HKCU:\\SOFTWARE' },
    { reg: 'HKLM\\SOFTWARE', ps: 'HKLM:\\SOFTWARE' },
    { reg: 'HKLM\\SOFTWARE\\WOW6432Node', ps: 'HKLM:\\SOFTWARE\\WOW6432Node' }
  ];
  for (const h of hives) {
    const names = await list(h.ps);
    for (const name of names) {
      if (SKIP_DIRS.has(name.toLowerCase())) continue;
      const s = score(name, tokens);
      if (s >= 80) {
        const weak = score(name, nameTokensFor(app)) < 80;
        out.push({ key: h.reg + '\\' + name, score: s, weak, reason: (weak ? 'vendor key, different product: ' : 'vendor key ') + '"' + name + '"' });
      }
    }
  }
  // HKCR is a merged view: what matters for an app is its registration under Applications,
  // and that exists in the 64-bit tree, the WOW6432Node tree and the per-user classes tree.
  const appRoots = [
    { reg: 'HKCR\\Applications', ps: 'Registry::HKEY_CLASSES_ROOT\\Applications' },
    { reg: 'HKCU\\SOFTWARE\\Classes\\Applications', ps: 'HKCU:\\SOFTWARE\\Classes\\Applications' },
    { reg: 'HKLM\\SOFTWARE\\Classes\\Applications', ps: 'HKLM:\\SOFTWARE\\Classes\\Applications' },
    { reg: 'HKLM\\SOFTWARE\\WOW6432Node\\Classes\\Applications', ps: 'HKLM:\\SOFTWARE\\WOW6432Node\\Classes\\Applications' }
  ];
  for (const a of appRoots) {
    const names = await list(a.ps);
    for (const name of names) {
      if (score(name, tokens) >= 80) {
        out.push({ key: a.reg + '\\' + name, score: 100, reason: 'file association registration "' + name + '"' });
      }
    }
  }

  const uninstallRoots = [
    { reg: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall', ps: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall' },
    { reg: 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall', ps: 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall' },
    { reg: 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall', ps: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall' }
  ];
  for (const u of uninstallRoots) {
    const names = await list(u.ps);
    for (const name of names) {
      const s = score(name, tokens);
      if (s >= 80) out.push({ key: u.reg + '\\' + name, score: s, reason: 'uninstall entry "' + name + '"' });
    }
  }
  return out;
}

async function scanShortcuts(app) {
  const tokens = tokensFor(app);
  const dirs = [
    path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft\\Windows\\Start Menu\\Programs'),
    path.join(process.env.APPDATA || '', 'Microsoft\\Windows\\Start Menu\\Programs'),
    path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop'),
    path.join(process.env.USERPROFILE || '', 'Desktop')
  ].filter(Boolean);
  const out = [];
  const walk = (dir, depth) => {
    if (depth > 2) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full, depth + 1); continue; }
      const base = e.name.replace(/\.lnk$/i, '');
      if (score(base, tokens) >= 80) {
        const weak = score(base, nameTokensFor(app)) < 80;
        out.push({ path: full, weak, reason: (weak ? 'shortcut for a sibling product: ' : 'shortcut ') + '"' + e.name + '"' });
      }
    }
  };
  for (const d of dirs) walk(d, 0);
  return out;
}

async function scanServicesAndTasks(app) {
  const tokens = tokensFor(app);
  const needle = tokens[0] || String(app.name || '');
  const services = [];
  const tasks = [];
  if (needle.length >= 4) {
    const sres = await runJson('services.ps1', ['-Filter', needle], { timeout: 60000 });
    if (Array.isArray(sres)) {
      for (const s of sres) {
        if (score(s.name, tokens) >= 80 || score(s.display, tokens) >= 80 || (app.installLocation && String(s.path || '').toLowerCase().includes(String(app.installLocation).toLowerCase()))) {
          services.push({ name: s.name, display: s.display, state: s.state, path: s.path });
        }
      }
    }
    const tres = await runJson('tasks.ps1', ['-Filter', needle], { timeout: 60000 });
    if (Array.isArray(tres)) {
      for (const t of tres) {
        if (score(t.name, tokens) >= 80 || (app.installLocation && String(t.actions || '').toLowerCase().includes(String(app.installLocation).toLowerCase()))) {
          tasks.push({ name: t.name, path: t.path, actions: t.actions });
        }
      }
    }
  }
  return { services, tasks };
}

async function scanStartup(app) {
  const tokens = tokensFor(app);
  const res = await runJson('startup.ps1', [], { timeout: 45000 });
  const out = [];
  if (Array.isArray(res)) {
    for (const s of res) {
      if (score(s.name, tokens) >= 80 || (app.installLocation && String(s.command || '').toLowerCase().includes(String(app.installLocation).toLowerCase()))) {
        out.push(s);
      }
    }
  }
  return out;
}

/**
 * The Windows Installer's own leftovers for an MSI product: its registration keys, the cached
 * .msi and the cached patches in C:\Windows\Installer. They are invisible in Explorer and a
 * plain uninstall leaves them behind.
 */
async function scanMsi(app) {
  const keyPath = String(app.keyPath || '');
  const m = keyPath.match(/\{([0-9A-Fa-f-]{36})\}/) || keyPath.match(/([0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})/);
  const fromString = String(app.uninstallString || '') + ' ' + String(app.quietUninstallString || '');
  const m2 = fromString.match(/\{([0-9A-Fa-f-]{36})\}/);
  const code = (m && m[1]) || (m2 && m2[1]) || '';
  if (!code) return { paths: [], keys: [], patches: [], productCode: '' };
  const res = await runJson('msi-info.ps1', ['-ProductCode', '{' + code + '}'], { timeout: 45000 });
  if (!res || res.__error || !res.ok) return { paths: [], keys: [], patches: [], productCode: code, error: (res && (res.__error || res.error)) || 'msi lookup failed' };
  const paths = (res.cachedFiles || []).map((f) => ({ path: f, reason: 'MSI cache file for this product' }));
  const keys = (res.keys || []).map((k) => ({ key: k, reason: 'Windows Installer registration for this product' }));
  return { paths, keys, patches: res.patches || [], productCode: code };
}

/**
 * Uninstall entries that point at nothing: the program was deleted by hand, or by a tool
 * that took the folder and left the entry behind. These are safe to offer because the
 * folder AND the uninstaller are both gone.
 */
async function scanDeadEntries(target, appsIn) {
  const scanner = require('./scanner');
  // The window's copy of the list, when it has one. The worker's cache is the fallback:
  // it only exists in a process that has scanned in this session.
  const apps = (appsIn && appsIn.length ? appsIn : ((scanner.cached() || {}).apps || []));
  const out = [];
  // Only the program being removed. Every other account's per-user install looks dead from
  // here (its folder is under C:\Users\<someone else>), and removing their uninstall entry
  // because it "does not exist" is exactly the mistake this feature must not make.
  const wantKey = String((target && target.keyPath) || '').toLowerCase();
  const wantName = norm(target && target.name);
  for (const a of apps) {
    if (!target) break;
    const sameKey = wantKey && String(a.keyPath || '').toLowerCase() === wantKey;
    const sameName = wantName && norm(a.name) === wantName;
    if (!sameKey && !sameName) continue;
    const loc = String(a.installLocation || '').replace(/["']/g, '').trim();
    if (loc.length < 3) continue;
    if (exists(loc)) continue;
    let un = String(a.uninstallString || '').replace(/^"|"$/g, '').trim();
    const exe = (un.match(/^"?([^"]+?\.exe)"?/i) || [])[1] || '';
    let exePath = exe;
    const base = path.basename(exe).toLowerCase();
    if (base === 'msiexec.exe' || base === 'rundll32.exe') exePath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', path.basename(exe));
    if (exePath && exists(exePath)) continue;
    out.push({ key: a.keyPath, reason: 'the program is gone: ' + loc + ' does not exist', name: a.name, i18n: { k: 'dead', loc } });
  }
  return out;
}

async function scanAll(app, onProgress, opts = {}) {
  const report = (k) => { if (onProgress) onProgress(k); };
  report('folders');
  const folders = await scanFolders(app);
  report('registry');
  const reg = await scanRegistry(app);
  report('shortcuts');
  const shortcuts = await scanShortcuts(app);
  report('services');
  const st = await scanServicesAndTasks(app);
  report('startup');
  const startup = await scanStartup(app);
  report('dead-entries');
  const dead = await scanDeadEntries(app, opts.apps);
  report('msi');
  const msi = await scanMsi(app);
  return {
    tokens: folders.tokens,
    paths: folders.paths.concat(msi.paths),
    keys: reg.concat(msi.keys).concat(dead.map((d) => ({ key: d.key, reason: d.reason, weak: false, dead: true }))),
    msi,
    shortcuts,
    services: st.services,
    tasks: st.tasks,
    startup
  };
}

module.exports = { scanAll, scanMsi, scanDeadEntries, tokensFor, score, norm };
