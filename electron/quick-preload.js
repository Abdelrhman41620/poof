'use strict';
/**
 * The preload for the small window Explorer opens. It exposes four things and nothing else:
 * what is being deleted, delete it, restart as administrator, close. The rest of POOF's surface
 * (the program list, the executor, the reports) is not reachable from this window at all.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('quick', {
  targets: () => ipcRenderer.invoke('quick:targets'),
  remove: () => ipcRenderer.invoke('quick:delete'),
  elevate: () => ipcRenderer.invoke('quick:elevate'),
  close: () => ipcRenderer.invoke('quick:close'),
  onTargets: (cb) => {
    ipcRenderer.on('quick:targets', (_e, payload) => { try { cb(payload); } catch (_) {} });
  }
});
