'use strict';
const { runJson } = require('./ps');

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
    sizeBytes: sizeKB * 1024,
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
  apps.sort((a, b) => a.name.localeCompare(b.name));
  cache = { at: Date.now(), apps };
  return { apps, error: '' };
}

function cached() { return cache; }

module.exports = { scanApps, cached, classify };
