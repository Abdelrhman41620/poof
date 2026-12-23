'use strict';
const { runJson } = require('./ps');
const sizes = require('./sizecache');

let cache = { at: 0, apps: [] };

function classify(app) {
  if (app.isStore) return 'store';
  const pub = String(app.publisher || '').toLowerCase();
  const name = String(app.name || '').toLowerCase();
  const msPublishers = ['microsoft corporation', 'microsoft', 'windows'];
  const sysNames = ['microsoft visual c++', 'microsoft .net', 'windows sdk', 'windows software development kit',
    'microsoft edge', 'microsoft update', 'windows driver', 'microsoft windows desktop runtime',
    'microsoft asp.net', 'microsoft visual studio installer', 'windows app runtime'];
  if (msPublishers.some((p) => pub === p || pub.startsWith(p))) return 'system';
  if (sysNames.some((s) => name.startsWith(s))) return 'system';
  if (!app.publisher && !app.installLocation) return 'system';
  return 'apps';
}

function normalise(a) {
  const sizeKB = Number(a.sizeKB) || 0;
  const measured = a.installLocation ? sizes.get(a.installLocation) : null;
  return {
    id: a.id,
    name: a.name || '(unnamed)',
    version: a.version || '',
    publisher: a.publisher || '',
    installLocation: a.installLocation || '',
    uninstallString: a.uninstallString || '',
    quietUninstallString: a.quietUninstallString || '',
    modifyPath: a.modifyPath || '',
    icon: a.icon || '',
    sizeKB,
    // What is actually on disk when we have measured it; the registry figure otherwise.
    sizeBytes: measured ? measured.bytes : sizeKB * 1024,
    sizeSource: measured ? 'measured' : 'reported',
    measuredFiles: measured ? measured.files : 0,
    installDate: a.installDate || '',
    scope: a.scope,
    arch: a.arch,
    view: a.view,
    keyPath: a.keyPath,
    locationExists: !!a.locationExists,
    isStore: !!a.isStore,
    noRemove: !!a.noRemove,
    url: a.urlInfo || '',
    category: classify(a)
  };
}

async function scanApps(opts = {}) {
  const args = [];
  if (opts.includeStore !== false) args.push('-IncludeStore');
  const res = await runJson('scan-apps.ps1', args, { timeout: 180000 });
  if (!Array.isArray(res)) return { apps: [], error: (res && res.__error) || 'scan failed' };
  const apps = res.map(normalise);
  // Measure what has not been measured this week. It runs in the worker, with a budget for
  // the whole pass, so a slow disk costs freshness rather than responsiveness.
  const deadline = Date.now() + (opts.measureBudgetMs || 20000);
  for (const a of apps) {
    if (Date.now() > deadline) break;
    if (!a.installLocation || !a.locationExists) continue;
    if (sizes.get(a.installLocation)) continue;
    const m = sizes.measure(a.installLocation, opts.perAppMs || 300);
    if (m) {
      a.sizeBytes = m.bytes;
      a.sizeKB = Math.round(m.bytes / 1024);
      a.sizeSource = 'measured';
      a.measuredFiles = m.files;
    }
  }
  apps.sort((a, b) => a.name.localeCompare(b.name));
  cache = { at: Date.now(), apps };
  return { apps, error: '' };
}

function cached() { return cache; }

module.exports = { scanApps, cached, classify };
