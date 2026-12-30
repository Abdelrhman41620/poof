'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('poof', {
  info: () => ipcRenderer.invoke('app:info'),
  // The window is drawn and this is the real UI. The launcher waits for this before it accepts a
  // new version, so a version that opens on a blank window is a version that did not start.
  uiReady: () => ipcRenderer.send('ui:ready'),
  // The real path of a file dragged onto the window. A browser File object carries no path,
  // and a delete tool that cannot name the file it is deleting is no use.
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file) || ''; } catch (_) { return ''; }
  },
  win: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    toggleMax: () => ipcRenderer.invoke('win:toggle-max'),
    close: () => ipcRenderer.invoke('win:close'),
    state: () => ipcRenderer.invoke('win:state')
  },
  files: {
    measure: (paths) => ipcRenderer.invoke('files:measure', paths),
    browse: (dir) => ipcRenderer.invoke('files:browse', dir),
    pick: () => ipcRenderer.invoke('files:pick'),
    remove: (paths) => ipcRenderer.invoke('files:delete', { paths })
  },
  live: { state: () => ipcRenderer.invoke('live:state') },
  shellmenu: {
    state: () => ipcRenderer.invoke('shellmenu:state'),
    apply: () => ipcRenderer.invoke('shellmenu:apply')
  },
  // True only when the app was started by the screenshot rig. The rig drives a real removal
  // through the app's own dialog; nothing in a person's copy can reach the hook that uses this.
  rig: process.env.POOF_RIG === '1',
  // Rig only, and only when the app was started by the rig: the staged install, driven with a
  // payload the rig builds itself so the failure paths can be proved without a release.
  rigInstallApp: (o) => (process.env.POOF_RIG === '1' ? ipcRenderer.invoke('rig:install-app', o) : Promise.resolve({ ok: false, error: 'not a rig run' })),
  admin: {
    check: (force) => ipcRenderer.invoke('admin:check', force),
    relaunch: () => ipcRenderer.invoke('admin:relaunch')
  },
  apps: {
    scan: (opts) => ipcRenderer.invoke('apps:scan', opts),
    icon: (p) => ipcRenderer.invoke('apps:icon', p),
    iconDebug: (p) => ipcRenderer.invoke('apps:icon-debug', p)
  },
  plan: {
    build: (app, opts, apps) => ipcRenderer.invoke('plan:build', { app, opts, apps }),
    execute: (plan, options, apps) => ipcRenderer.invoke('plan:execute', { plan, options, apps }),
    // The one thing left for a record whose program is gone: remove the entry Windows still
    // lists. Built and checked in the main process, where the executor lives.
    removeEntry: (entry) => ipcRenderer.invoke('plan:remove-entry', entry),
    abort: () => ipcRenderer.invoke('plan:abort'),
    cancelJobs: () => ipcRenderer.invoke('jobs:cancel')
  },
  guard: { check: (force) => ipcRenderer.invoke('guard:check', force) },
  restore: {
    status: () => ipcRenderer.invoke('restore:status'),
    enable: () => ipcRenderer.invoke('restore:enable'),
    finish: () => ipcRenderer.invoke('restore:finish'),
    points: () => ipcRenderer.invoke('restore:points'),
    remove: (seq) => ipcRenderer.invoke('restore:remove', seq),
    removeAll: () => ipcRenderer.invoke('restore:remove-all')
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch) => ipcRenderer.invoke('settings:set', patch)
  },
  power: {
    restart: () => ipcRenderer.invoke('power:restart')
  },
  firmware: {
    info: () => ipcRenderer.invoke('firmware:info'),
    reboot: () => ipcRenderer.invoke('firmware:reboot')
  },
  quarantine: {
    list: () => ipcRenderer.invoke('quarantine:list'),
    restore: (id) => ipcRenderer.invoke('quarantine:restore', id),
    purge: (id) => ipcRenderer.invoke('quarantine:purge', id)
  },
  tools: {
    startup: () => ipcRenderer.invoke('tools:startup'),
    services: () => ipcRenderer.invoke('tools:services'),
    tasks: () => ipcRenderer.invoke('tools:tasks'),
    leftovers: (app) => ipcRenderer.invoke('tools:leftovers', app),
    forceDelete: (p) => ipcRenderer.invoke('tools:force-delete', p),
    setStartup: (item, on) => ipcRenderer.invoke('tools:set-startup', { item, on }),
    openPath: (p) => ipcRenderer.invoke('tools:open-path', p),
    report: (r) => ipcRenderer.invoke('tools:report', r),
    pending: () => ipcRenderer.invoke('tools:pending'),
    pendingClear: (opts) => ipcRenderer.invoke('tools:pending-clear', opts || {}),
    exportCsv: (result, plan) => ipcRenderer.invoke('tools:export-csv', { result, plan })
  },
  sweep: {
    start: (opts) => ipcRenderer.invoke('sweep:start', opts),
    cancel: () => ipcRenderer.invoke('sweep:cancel'),
    clean: (items, options, apps) => ipcRenderer.invoke('sweep:clean', { items, options, apps })
  },
  update: {
    state: () => ipcRenderer.invoke('update:state'),
    check: () => ipcRenderer.invoke('update:check'),
    download: (opts) => ipcRenderer.invoke('update:download', opts || {}),
    cancel: () => ipcRenderer.invoke('update:cancel'),
    install: () => ipcRenderer.invoke('update:install')
  },
  downloads: {
    list: () => ipcRenderer.invoke('downloads:list'),
    clear: () => ipcRenderer.invoke('downloads:clear')
  },
  net: {
    summary: () => ipcRenderer.invoke('net:summary'),
    clear: () => ipcRenderer.invoke('net:clear')
  },
  reports: {
    list: () => ipcRenderer.invoke('reports:list')
  },
  on: (channel, cb) => {
    const allowed = ['plan:event', 'admin:changed', 'update:event', 'win:state'];
    if (!allowed.includes(channel)) return () => {};
    const fn = (_e, payload) => cb(payload);
    ipcRenderer.on(channel, fn);
    return () => ipcRenderer.removeListener(channel, fn);
  }
});
