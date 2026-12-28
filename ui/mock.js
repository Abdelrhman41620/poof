'use strict';
/* Demo data for rendering the interface outside Electron. Never shipped enabled. */

const APPS = [
  { name: 'GlassWire 3.9', publisher: 'GlassWire', version: '3.9.763', sizeBytes: 82300000, installDate: '20260312', category: 'apps', scope: 'machine', arch: 'x64', installLocation: 'C:\\Program Files\\GlassWire', folderCount: 4, keyCount: 4 },
  { name: 'Microsoft Office LTSC Professional Plus 2021', publisher: 'Microsoft Corporation', version: '16.0.14332', sizeBytes: 2585000000, installDate: '20260204', category: 'system', scope: 'machine', arch: 'x64', installLocation: 'C:\\Program Files\\Microsoft Office', folderCount: 9, keyCount: 22 },
  { name: 'Vanguard', publisher: 'Riot Games, Inc.', version: '1.15.2', sizeBytes: 77800000, installDate: '20260128', category: 'apps', scope: 'machine', arch: 'x64', installLocation: 'C:\\Program Files\\Riot Vanguard', folderCount: 2, keyCount: 3 },
  { name: 'BlueStacks 5', publisher: 'now.gg, Inc.', version: '5.21.150', sizeBytes: 5170000000, installDate: '20260117', category: 'apps', scope: 'machine', arch: 'x64', installLocation: 'C:\\Program Files\\BlueStacks_nxt', folderCount: 7, keyCount: 12 },
  { name: 'Battlefield 1', publisher: 'Electronic Arts', version: '1.0.0.0', sizeBytes: 66900000000, installDate: '20260111', category: 'apps', scope: 'machine', arch: 'x64', installLocation: 'D:\\Games\\Battlefield 1', folderCount: 3, keyCount: 6 },
  { name: 'Minecraft Launcher', publisher: 'Mojang Studios', version: '2.1.1', sizeBytes: 432000000, installDate: '20260109', category: 'apps', scope: 'user', arch: 'x64', installLocation: 'C:\\Users\\Abdelrhman\\AppData\\Roaming\\.minecraft', folderCount: 5, keyCount: 2 },
  { name: 'Node.js 22.12.0', publisher: 'OpenJS Foundation', version: '22.12.0', sizeBytes: 97100000, installDate: '20260102', category: 'apps', scope: 'machine', arch: 'x64', installLocation: 'C:\\Program Files\\nodejs', folderCount: 2, keyCount: 3 },
  { name: 'GameSir Connect', publisher: 'GameSir', version: '2.4.0', sizeBytes: 134000000, installDate: '20251222', category: 'apps', scope: 'machine', arch: 'x64', installLocation: 'C:\\Program Files\\GameSir', folderCount: 2, keyCount: 4 },
  { name: 'Metro 2033 Redux', publisher: '4A Games', version: '1.0', sizeBytes: 8740000000, installDate: '20251219', category: 'apps', scope: 'machine', arch: 'x64', installLocation: 'D:\\Games\\Metro 2033', folderCount: 2, keyCount: 2 },
  { name: 'Discord', publisher: 'Discord Inc.', version: '1.0.9180', sizeBytes: 1520000000, installDate: '20251214', category: 'apps', scope: 'user', arch: 'x64', installLocation: 'C:\\Users\\Abdelrhman\\AppData\\Local\\Discord', folderCount: 3, keyCount: 5 },
  { name: 'VLC media player', publisher: 'VideoLAN', version: '3.0.21', sizeBytes: 149000000, installDate: '20251208', category: 'apps', scope: 'machine', arch: 'x64', installLocation: 'C:\\Program Files\\VideoLAN\\VLC', folderCount: 2, keyCount: 3 },
  { name: 'WhatsApp', publisher: 'WhatsApp LLC', version: '2.2440', sizeBytes: 289000000, installDate: '20251202', category: 'store', scope: 'store', arch: 'store', installLocation: '', folderCount: 1, keyCount: 0 }
].map((a, i) => Object.assign({ id: 'app-' + i, iconUrl: null, locationExists: true, isStore: a.category === 'store' }, a));

const PLAN_STEPS = [
  { id: 'uninstaller', kind: 'run-uninstaller', label: "Run the program's own uninstaller", detail: '"C:\\Program Files\\GlassWire\\uninstall.exe" /S', selected: true },
  { id: 'paths', kind: 'delete-path', label: 'Remove files and folders', selected: true, items: [
    { path: 'C:\\Program Files\\GlassWire', bytes: 78400000, files: 1204, risk: 'ok', selected: true },
    { path: 'C:\\ProgramData\\GlassWire', bytes: 12600000, files: 96, risk: 'ok', selected: true },
    { path: 'C:\\Users\\Abdelrhman\\AppData\\Local\\GlassWire', bytes: 34100000, files: 412, risk: 'ok', selected: true },
    { path: 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\GlassWire\\GlassWire.lnk', bytes: 2048, files: 1, risk: 'ok', selected: true }
  ] },
  { id: 'registry', kind: 'delete-registry', label: 'Clean registry keys', selected: true, items: [
    { key: 'HKLM\\SOFTWARE\\GlassWire', risk: 'ok', selected: true },
    { key: 'HKLM\\SOFTWARE\\WOW6432Node\\GlassWire', risk: 'ok', selected: true },
    { key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\GlassWire 3.9', risk: 'ok', selected: true },
    { key: 'HKCU\\SOFTWARE\\GlassWire', risk: 'ok', selected: true }
  ] },
  { id: 'services', kind: 'delete-service', label: 'Remove background services', selected: true, items: [
    { name: 'GlassWire Control Service', state: 'Running', risk: 'caution', riskReason: 'a service that names this program; check it is not shared', selected: false }
  ] },
  { id: 'startup', kind: 'delete-startup', label: 'Remove startup entries', selected: true, items: [
    { name: 'GlassWire', command: 'C:\\Program Files\\GlassWire\\GlassWire.exe -hide', risk: 'ok', selected: true }
  ] }
];

const STARTUP = [
  { kind: 'run-key', name: 'GlassWire', command: 'C:\\Program Files\\GlassWire\\GlassWire.exe -hide', scope: 'machine', key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', state: 'on' },
  { kind: 'run-key', name: 'Discord', command: 'C:\\Users\\Abdelrhman\\AppData\\Local\\Discord\\Update.exe --processStart Discord.exe', scope: 'user', key: 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', state: 'on' },
  { kind: 'run-key', name: 'Steam', command: '"C:\\Program Files (x86)\\Steam\\steam.exe" -silent', scope: 'machine', key: 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run', state: 'on' },
  { kind: 'startup-folder', name: 'GameSir Connect.lnk', command: 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\StartUp\\GameSir Connect.lnk', scope: 'machine', state: 'on' },
  { kind: 'run-key', name: 'BlueStacks', command: 'C:\\Program Files\\BlueStacks_nxt\\HD-Player.exe --minimized', scope: 'machine', key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', state: 'on' }
];

const SERVICES = [
  { name: 'GlassWire Control Service', display: 'GlassWire Control Service', state: 'Running', startMode: 'Auto', path: 'C:\\Program Files\\GlassWire\\GWCtlSrv.exe' },
  { name: 'vgc', display: 'Riot Vanguard', state: 'Running', startMode: 'Auto', path: 'C:\\Program Files\\Riot Vanguard\\vgc.exe' },
  { name: 'BstHdAndroidSvc', display: 'BlueStacks Android Service', state: 'Stopped', startMode: 'Manual', path: 'C:\\Program Files\\BlueStacks_nxt\\HD-Service.exe' },
  { name: 'DiscordUpdate', display: 'Discord Update Service', state: 'Running', startMode: 'Auto', path: 'C:\\Users\\Abdelrhman\\AppData\\Local\\Discord\\Update.exe' }
];

const TASKS = [
  { name: 'GlassWire Update', path: '\\GlassWire\\', state: 'Ready', actions: 'C:\\Program Files\\GlassWire\\GWCtlSrv.exe /update' },
  { name: 'BlueStacks Check', path: '\\BlueStacks\\', state: 'Ready', actions: 'C:\\Program Files\\BlueStacks_nxt\\HD-Check.exe' }
];

const QUAR = [
  { id: '20261223-020411', label: 'GlassWire 3.9', items: new Array(6).fill(0) },
  { id: '20261222-231507', label: 'Metro 2033 Redux', items: new Array(3).fill(0) }
];

const listeners = {};

function emit(e) { (listeners['plan:event'] || []).forEach((cb) => cb(e)); }

const MOCK = {
  info: async () => ({ version: ((typeof window !== 'undefined' && window.__POOF_VERSION__) || '4.8.1'), platform: 'win32', isWin: true, dataDir: 'C:\\Users\\Abdelrhman\\AppData\\Local\\POOF' }),
  admin: { check: async () => ({ isAdmin: true, info: { user: 'DESKTOP\\Abdelrhman' } }), relaunch: async () => ({ launched: true }) },
  apps: { scan: async () => ({ apps: APPS }), icon: async () => null },
  settings: {
    get: async () => ({ language: 'en', animations: true, deleteMode: 'quarantine7', restorePoint: true, registryBackup: true, confirmRisky: true, startWithWindows: false, tray: true, quarantineDir: 'C:\\Users\\Abdelrhman\\AppData\\Local\\POOF\\Quarantine' }),
    set: async () => ({ ok: true })
  },
  plan: {
    build: async (app) => ({
      app: { id: app.id, name: app.name, version: app.version, publisher: app.publisher, installLocation: app.installLocation, sizeKB: app.sizeBytes / 1024, scope: app.scope },
      steps: PLAN_STEPS,
      totals: { bytes: 125102848, files: 1713, paths: 4, keys: 4, services: 1, tasks: 0, startup: 1, shortcuts: 1, risky: 0 },
      warnings: [],
      options: { restorePoint: true, registryBackup: true, quarantine: true }
    }),
    execute: async (plan, opts) => {
      if (opts && opts.dryRun) {
        return { app: plan.app, counts: { deleted: 0, quarantined: 0, pending: 0, refused: 0, failed: 0, keys: 0, processes: 0, services: 0, tasks: 0, startup: 0, shortcuts: 0 }, bytesFreed: 0, steps: [], verification: PLAN_STEPS.filter((s) => s.items).flatMap((s) => s.items.map((i) => ({ target: i.path || i.key, state: 'kept' }))), report: null };
      }
      // The demo drives the same events the executor sends, with the plan's own items: the
      // counter, the bytes and the current line are then the real thing, not a script of text.
      const items = [];
      for (const stp of plan.steps || []) for (const it of stp.items || []) items.push(it);
      emit({ kind: 'phase', phase: 'restore-point' });
      await new Promise((r) => setTimeout(r, 300));
      emit({ kind: 'phase', phase: 'backup' });
      await new Promise((r) => setTimeout(r, 300));
      MOCK_ABORT = false;
      for (let i = 0; i < items.length; i++) {
        if (MOCK_ABORT) {
          // A stopped run says so and reports only what it reached.
          return {
            app: plan.app,
            counts: { deleted: i, quarantined: 0, pending: 0, refused: 0, failed: 0, keys: 0, processes: 0, services: 0, tasks: 0, startup: 0, shortcuts: 0 },
            bytesFreed: items.slice(0, i).reduce((a, b) => a + (b.bytes || 0), 0),
            steps: items.slice(0, i).map((x) => ({ kind: 'path', path: x.path, status: 'deleted' })),
            verification: [],
            report: { html: '' },
            aborted: true
          };
        }
        const it = items[i];
        const target = it.path || it.key || it.name || '';
        emit({ kind: 'file-start', path: target });
        // Slow enough that the cleaning screen is still on the screen when it is photographed:
        // a demo that finishes in a blink shows a finished dialog, not the work.
        await new Promise((r) => setTimeout(r, 700));
        emit({ kind: 'step', entry: { kind: it.path ? 'path' : 'key', status: it.path ? 'deleted' : 'deleted', path: it.path || '', key: it.key || '', message: target } });
      }
      await new Promise((r) => setTimeout(r, 400));
      return {
        app: plan.app,
        counts: { deleted: 3, quarantined: 1, pending: 0, refused: 0, failed: 0, keys: 4, processes: 1, services: 1, tasks: 0, startup: 1, shortcuts: 1 },
        bytesFreed: 125102848,
        steps: [],
        verification: [
          { target: 'C:\\Program Files\\GlassWire', state: 'removed' },
          { target: 'C:\\ProgramData\\GlassWire', state: 'removed' },
          { target: 'C:\\Users\\Abdelrhman\\AppData\\Local\\GlassWire', state: 'removed' },
          { target: 'HKLM\\SOFTWARE\\GlassWire', state: 'removed' },
          { target: 'HKLM\\SOFTWARE\\WOW6432Node\\GlassWire', state: 'removed' },
          { target: 'HKLM\\...\\Uninstall\\GlassWire 3.9', state: 'removed' },
          { target: 'GlassWire Control Service', state: 'removed' },
          { target: 'Startup entry - GlassWire', state: 'removed' }
        ],
        report: { html: '' }
      };
    },
    abort: async () => { MOCK_ABORT = true; return { ok: true }; }
  },
  tools: {
    startup: async () => STARTUP,
    services: async () => SERVICES,
    tasks: async () => TASKS,
    setStartup: async () => ({ ok: true }),
    openPath: async () => ({ ok: true }),
    report: async () => ({ ok: true }),
    pending: async () => ({ count: 3, ownCount: 2, items: [
      { path: 'C:\\Program Files\\GlassWire\\GlassWire.exe', raw: '\\??\\C:\\Program Files\\GlassWire\\GlassWire.exe', operation: 'delete at reboot', source: 'pending-file-rename', own: true },
      { path: 'C:\\ProgramData\\GlassWire\\gw.db', raw: '\\??\\C:\\ProgramData\\GlassWire\\gw.db', operation: 'delete at reboot', source: 'pending-file-rename', own: true },
      { path: 'C:\\Program Files\\Updater\\new.dll -> old.dll', raw: '\\??\\C:\\Program Files\\Updater\\new.dll', operation: 'replace at reboot', source: 'pending-file-rename', own: false }
    ], error: '' }),
    pendingClear: async () => ({ ok: true, removed: 2, kept: 1, error: '' }),
    exportCsv: async () => ({ ok: true, path: 'C:\\Users\\Abdelrhman\\AppData\\Local\\POOF\\reports\\1700000000000.csv' })
  },
  restore: {
    status: async () => ({ protectionEnabled: true, points: 4, latest: 'POOF - before removal' }),
    enable: async () => ({ ok: true, protectionEnabled: true }),
    finish: async () => ({ ok: true }),
    points: async () => ({ ok: true, points: [
      { sequence: 412, description: 'POOF - before removal', created: '2026-12-22T21:14:07', type: '0' },
      { sequence: 407, description: 'POOF - before removal', created: '2026-12-19T10:02:44', type: '0' }
    ], error: '' }),
    remove: async () => ({ ok: true, deleted: 1, error: '' }),
    removeAll: async () => ({ ok: true, deleted: 2, error: '' })
  },
  quarantine: { list: async () => QUAR, restore: async () => ({ ok: true }), purge: async () => ({ ok: true }) },
  on: (channel, cb) => { (listeners[channel] = listeners[channel] || []).push(cb); return () => { listeners[channel] = listeners[channel].filter((f) => f !== cb); }; }
};

if (location.search.indexOf('demo=') !== -1) { window.__mock = MOCK; }

/* Demo routing for screenshots: ?demo=review | running | settings | startup */
/* Perf harness: 300 programs, then report what actually got rendered. */
window.addEventListener('load', () => {
  const demo0 = new URLSearchParams(location.search).get('demo');
  if (demo0 === 'perf') {
    document.body.classList.add('no-anim');
    const t0 = performance.now();
    const many = [];
    for (let i = 0; i < 300; i++) {
      const base = APPS[i % APPS.length];
      many.push(Object.assign({}, base, { id: 'perf-' + i, name: base.name + ' ' + (i + 1) }));
    }
    setTimeout(async () => {
      const shellAt = performance.now();
      S.apps = many;
      S.selected = many[0];
      renderRail(); renderMain(); renderDetail();
      await new Promise((r) => setTimeout(r, 60));
      const rowsAt = performance.now();
      const panel = document.createElement('div');
      panel.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#1b1830;border:1px solid rgba(255,255,255,.14);border-radius:14px;padding:16px 22px;font:600 12px Manrope;color:#efeaf6;z-index:99;line-height:1.9';
      const heap = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : 0;
      panel.innerHTML =
        'programs: ' + many.length + '<br>' +
        'rows in the DOM: ' + S.rendered + ' of ' + many.length + '<br>' +
        'total DOM nodes: ' + document.getElementsByTagName('*').length + '<br>' +
        'shell drawn: ' + Math.round(shellAt) + ' ms<br>' +
        'list filled: ' + Math.round(rowsAt) + ' ms<br>' +
        'JS heap: ' + heap + ' MB';
      document.body.appendChild(panel);
      window.__perf = { shellMs: Math.round(shellAt), rowsMs: Math.round(rowsAt), rendered: S.rendered, nodes: document.getElementsByTagName('*').length, heapMB: heap };
    }, 120);
    return;
  }
  const demo = new URLSearchParams(location.search).get('demo');
  if (!demo) return;
  document.body.classList.add('no-anim');
  setTimeout(() => {
    if (demo === 'reports') {
      S.view = 'reports';
      renderRail();
      renderMain();
    } else if (demo === 'settings') {
      document.querySelectorAll('.rail .nav')[document.querySelectorAll('.rail .nav').length - 1].click();
    } else if (demo === 'startup') {
      const navs = Array.from(document.querySelectorAll('.rail .nav'));
      const n = navs.find((x) => x.textContent.trim().startsWith('Startup'));
      if (n) n.click();
    } else if (demo === 'noadmin') {
      setAdmin(false);
      renderRail(); renderMain(); renderDetail();
    } else if (demo === 'ar' || demo === 'ar-sweep') {
      S.settings.language = 'ar';
      applyDirection();
      renderRail(); renderMain(); renderDetail();
      if (demo === 'ar-sweep') {
        const navs = Array.from(document.querySelectorAll('.rail .nav'));
        const n = navs.find((x) => x.textContent.trim().startsWith('البواقي'));
        if (n) n.click();
        setTimeout(() => { const go = document.querySelector('.hero .btn.primary'); if (go) go.click(); }, 400);
      }
    } else if (demo === 'guard' || demo === 'ar-guard') {
      // Both quiet pieces on the page they belong to: the anti-cheat status line at the top of
      // the window, and the protection card above the sweep tiles.
      if (demo === 'ar-guard') { S.settings.language = 'ar'; applyDirection(); }
      S.guard = { active: true, loaded: true, running: true };
      S.restoreStatus = { protectionEnabled: false };
      S.view = 'sweep';
      renderRail(); renderMain(); renderDetail();
      setTimeout(() => { const go = document.querySelector('.hero .btn.primary'); if (go) go.click(); }, 400);
    } else if (demo === 'pending') {
      const navs = Array.from(document.querySelectorAll('.rail .nav'));
      const n = navs.find((x) => x.textContent.trim().startsWith('Pending'));
      if (n) n.click();
    } else if (demo === 'restore-points') {
      document.querySelectorAll('.rail .nav')[document.querySelectorAll('.rail .nav').length - 1].click();
      setTimeout(() => {
        const btn = Array.from(document.querySelectorAll('.set-card .btn')).find((b) => b.textContent.trim() === 'Manage');
        if (btn) btn.click();
      }, 350);
    } else if (demo === 'sweep') {
      const navs = Array.from(document.querySelectorAll('.rail .nav'));
      const n = navs.find((x) => x.textContent.trim().startsWith('Sweep'));
      if (n) n.click();
      setTimeout(() => { const go = document.querySelector('.hero .btn.primary'); if (go) go.click(); }, 400);
    } else if (demo === 'updating') {
      document.querySelectorAll('.rail .nav')[document.querySelectorAll('.rail .nav').length - 1].click();
      setTimeout(() => {
        const btns = Array.from(document.querySelectorAll('.set-card .btn.primary'));
        if (btns[0]) btns[0].click();
      }, 300);
    } else if (demo === 'ar-stopped') {
      if (typeof window.setLanguage === 'function') window.setLanguage('ar');
      setTimeout(() => {
        const row = document.querySelector('.row');
        if (row) row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        setTimeout(() => { const go = document.querySelector('#mGo'); if (go) go.click(); }, 900);
        setTimeout(() => {
          const b = Array.from(document.querySelectorAll('#mFoot .btn')).find((x) => /Stop|إيقاف/.test(x.textContent || ''));
          if (b) b.click();
        }, 3200);
      }, 700);
    } else if (demo === 'stopped') {
      // The same run, stopped part way: what he sees when he presses Stop.
      setTimeout(() => {
        const row = document.querySelector('.row');
        if (row) row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        setTimeout(() => { const go = document.querySelector('#mGo'); if (go) go.click(); }, 900);
        setTimeout(() => {
          const b = Array.from(document.querySelectorAll('#mFoot .btn')).find((x) => /Stop|إيقاف/.test(x.textContent || ''));
          if (b) b.click();
        }, 3200);
      }, 700);
    } else if (demo === 'ar-running') {
      // The cleaning screen in Arabic: the same run, in the language he uses.
      if (typeof window.setLanguage === 'function') window.setLanguage('ar');
      setTimeout(() => {
        const row = document.querySelector('.row');
        if (row) row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        setTimeout(() => { const go = document.querySelector('#mGo'); if (go) go.click(); }, 900);
      }, 700);
    } else if (demo === 'review' || demo === 'running') {
      const row = document.querySelector('.row');
      if (row) row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      if (demo === 'running') {
        setTimeout(() => { const go = document.querySelector('#mGo'); if (go) go.click(); }, 700);
      }
    }
  }, 500);
});

/* ---------------- sweep demo data ---------------- */
const SWEEP_ITEMS = [
  { id: 'sw-1', kind: 'cache', action: 'delete-path', name: 'NVIDIA shader cache', path: 'C:\\Users\\Abdelrhman\\AppData\\Local\\NVIDIA\\DXCache', bytes: 2040109466, files: 8421, risk: 'ok', selected: true, i18n: { k: 'cache', label: 'NVIDIA shader cache', why: 'compiled shaders; rebuilt on demand', files: 8421 }, reason: 'NVIDIA shader cache · 8,421 files · compiled shaders; rebuilt on demand' },
  { id: 'sw-2', kind: 'cache', action: 'delete-path', name: 'Chrome cache', path: 'C:\\Users\\Abdelrhman\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cache', bytes: 642000000, files: 3120, risk: 'ok', selected: true, i18n: { k: 'cache', label: 'Chrome cache', why: 'browser data kept for speed, rebuilt when you browse again', files: 3120 }, reason: 'Chrome cache · 3,120 files · browser data kept for speed, rebuilt when you browse again' },
  { id: 'sw-3', kind: 'cache', action: 'delete-path', name: 'Temporary files', path: 'C:\\Users\\Abdelrhman\\AppData\\Local\\Temp', bytes: 1289000000, files: 2044, risk: 'ok', selected: true, i18n: { k: 'cache', label: 'Temporary files', why: 'the folder Windows and every installer writes scratch files into', files: 2044 }, reason: 'Temporary files · 2,044 files · the folder Windows and every installer writes scratch files into' },
  { id: 'sw-4', kind: 'installer', action: 'delete-path', name: 'GlassWire-setup-3.3.9.exe', path: 'C:\\Users\\Abdelrhman\\Downloads\\GlassWire-setup-3.3.9.exe', bytes: 1288490188, files: 1, risk: 'ok', selected: true, i18n: { k: 'installer', ms: Date.now() - 420 * 86400000, matched: false }, reason: 'installer · last changed 14 months ago · no installed program matches its name' },
  { id: 'sw-5', kind: 'installer', action: 'delete-path', name: 'dotnet-sdk-8.0.204-win-x64.exe', path: 'C:\\Users\\Abdelrhman\\Downloads\\dotnet-sdk-8.0.204-win-x64.exe', bytes: 671000000, files: 1, risk: 'caution', selected: false, i18n: { k: 'installer', ms: Date.now() - 240 * 86400000, matched: true }, riskReason: 'its name matches a program that is installed; you may want to keep it', reason: 'installer · last changed 8 months ago · a program with this name is installed' },
  { id: 'sw-6', kind: 'empty-folder', action: 'delete-path', name: 'logs', path: 'C:\\ProgramData\\GlassWire\\logs', bytes: 0, files: 0, risk: 'ok', selected: true, i18n: { k: 'empty', ms: Date.now() - 730 * 86400000 }, reason: 'empty folder · nothing written since 2 years ago' },
  { id: 'sw-7', kind: 'orphan', action: 'delete-path', name: 'BlueStacks_nxt', path: 'C:\\ProgramData\\BlueStacks_nxt', bytes: 3100000000, files: 640, risk: 'caution', selected: false, i18n: { k: 'orphan', ms: Date.now() - 210 * 86400000 }, riskReason: 'no installed program matches this folder', reason: 'no installed program matches this folder · nothing written since 7 months ago' },
  { id: 'sw-8', kind: 'registry', action: 'delete-key', name: 'GlassWire 3.9', key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\GlassWire 3.9', bytes: 0, files: 0, risk: 'ok', selected: true, i18n: { k: 'registry', target: 'C:\\Program Files\\GlassWire' }, reason: 'the uninstall entry points at C:\\Program Files\\GlassWire, which does not exist' },
  { id: 'sw-9', kind: 'unused-app', action: 'uninstall', name: 'Adobe Creative Cloud', path: 'C:\\Program Files\\Adobe\\Adobe Creative Cloud', bytes: 2580000000, files: 4102, risk: 'caution', selected: false, i18n: { k: 'unused', ms: Date.now() - 240 * 86400000 }, riskReason: 'nothing written inside this program since 8 months ago', reason: 'nothing written inside this program since 8 months ago · removing it is a full uninstall, clearing its cache is not' },
  { id: 'sw-10', kind: 'startup', action: 'delete-startup-value', name: 'GameSirConnect', key: 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', valueName: 'GameSirConnect', bytes: 0, files: 0, risk: 'ok', selected: true, i18n: { k: 'startup', file: 'C:\\Program Files\\GameSir\\connect.exe' }, reason: 'it starts C:\\Program Files\\GameSir\\connect.exe, which does not exist' }
];

let MOCK_ABORT = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

MOCK.sweep = {
  start: async () => {
    let items = 0;
    let bytes = 0;
    for (const it of SWEEP_ITEMS) {
      items++; bytes += it.bytes || 0;
      emit({ kind: 'sweep-progress', phase: 'found', item: it, items, bytes, files: 24000, elapsed: 30000 + items * 4000 });
      await sleep(10);
    }
    const byKind = {};
    for (const it of SWEEP_ITEMS) {
      const k = byKind[it.kind] || (byKind[it.kind] = { items: 0, bytes: 0, files: 0 });
      k.items++; k.bytes += it.bytes || 0; k.files += it.files || 0;
    }
    const total = SWEEP_ITEMS.reduce((a, i) => a + (i.bytes || 0), 0);
    emit({ kind: 'sweep-progress', phase: 'finished', items: SWEEP_ITEMS.length, bytes: total, files: 24188, elapsed: 84000, done: true });
    return {
      state: 'finished',
      items: SWEEP_ITEMS,
      totals: { items: SWEEP_ITEMS.length, bytes: total, files: 24188, byKind },
      skipped: [],
      errors: [],
      durationMs: 84000,
      drives: ['C:', 'D:', 'E:'],
      drivesWhy: '',
      cloudSkipped: [
        { path: 'C:\\Users\\Abdelrhman\\OneDrive\\Documents', why: 'its files may live in the cloud, so it was not measured' },
        { path: 'C:\\Users\\Abdelrhman\\OneDrive\\Pictures', why: 'its files may live in the cloud, so it was not measured' }
      ]
    };
  },
  cancel: async () => ({ ok: true }),
  clean: async () => ({ counts: { deleted: 6, quarantined: 0, failed: 0 }, bytesFreed: 5900000000 })
};

const DL = {
  version: '4.3.2',
  name: 'POOF-App-4.3.2.zip',
  size: 186602,
  sha256: '4f'.repeat(32),
  at: new Date(Date.now() - 7200e3).toISOString(),
  path: 'C:\\Users\\Abdelrhman\\AppData\\Local\\POOF\\Updates\\POOF-App-4.3.2.zip'
};
MOCK.net = {
  summary: async () => ({
    requests: 3,
    bytes: 190600,
    firstAt: new Date(Date.now() - 86400e3).toISOString(),
    lastAt: new Date(Date.now() - 3600e3).toISOString(),
    hosts: [
      { host: 'api.github.com', requests: 2, bytes: 4200, failed: 0, lastAt: new Date(Date.now() - 3600e3).toISOString() },
      { host: 'objects.githubusercontent.com', requests: 1, bytes: 186400, failed: 0, lastAt: new Date(Date.now() - 3600e3).toISOString() }
    ]
  }),
  clear: async () => ({ ok: true })
};
MOCK.reports = {
  list: async () => ([
    { id: '1797995225098', at: new Date(Date.now() - 1800e3).toISOString(), size: 41200, app: 'GlassWire 3.9', version: '3.9.763', counts: { deleted: 6, quarantined: 2, failed: 1, refused: 1 }, bytesFreed: 412000000, json: 'C:\\Reports\\a.json', html: 'C:\\Reports\\a.html' },
    { id: '1797991225098', at: new Date(Date.now() - 86400e3).toISOString(), size: 31800, app: 'BlueStacks 5', version: '5.21.150', counts: { deleted: 4, quarantined: 0, failed: 0, refused: 0 }, bytesFreed: 5170000000, json: 'C:\\Reports\\b.json', html: 'C:\\Reports\\b.html' }
  ])
};
MOCK.downloads = {
  list: async () => [DL],
  clear: async () => ({ ok: true, removed: 1 })
};
MOCK.update = {
  state: async () => ({ version: ((typeof window !== 'undefined' && window.__POOF_VERSION__) || '4.8.1'), dot: 'green', state: { latestVersion: '4.3.2', firstSeenAt: new Date(Date.now() - 3600e3).toISOString(), lastCheckedAt: new Date(Date.now() - 600e3).toISOString(), assetSize: 83273600, assetName: 'POOF-Setup-4.3.2.exe', appAssetSize: 186602, appAssetName: 'POOF-App-4.3.2.zip', size: 186602, downloaded: DL } }),
  check: async () => ({ ok: true, current: '4.3.1', latest: '4.3.2', newer: true, dot: 'green', kind: 'app', size: 186602, downloaded: DL, app: { name: 'POOF-App-4.3.2.zip', size: 186602 }, asset: { name: 'POOF-Setup-4.3.2.exe', size: 83273600 }, firstSeenAt: new Date(Date.now() - 3600e3).toISOString() }),
  download: async () => {
    for (let i = 1; i <= 20; i++) { emit({ type: 'progress', received: Math.round(11600000 * i / 20), total: 11600000 }); await sleep(15); }
    return { ok: true, file: 'C:\\x', bytes: 11600000 };
  },
  cancel: async () => ({ ok: true }),
  install: async () => ({ ok: true })
};
MOCK.on = MOCK.on || ((channel, cb) => { (listeners[channel] = listeners[channel] || []).push(cb); return () => { listeners[channel] = (listeners[channel] || []).filter((f) => f !== cb); }; });
