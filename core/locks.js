'use strict';
const { spawn } = require('child_process');
const { runJson } = require('./ps');

const NEVER_STOP = new Set([
  'system', 'idle', 'registry', 'memory compression', 'csrss', 'wininit',
  'winlogon', 'services', 'lsass', 'smss', 'svchost', 'fontdrvhost',
  'dwm', 'explorer', 'sihost', 'ctfmon', 'taskhostw', 'runtimebroker',
  'msmpeng', 'nissrv', 'securityhealthservice', 'audiodg', 'wudfhost',
  'spoolsv', 'searchindexer', 'poof', 'electron', 'node'
]);

async function findHolders(target) {
  const res = await runJson('restart-manager.ps1', ['-Target', target], { timeout: 45000 });
  if (!Array.isArray(res)) return [];
  return res.map((r) => ({
    pid: Number(r.pid),
    name: String(r.name || r.app || ''),
    path: String(r.path || ''),
    service: String(r.service || ''),
    restartable: !!r.restartable
  })).filter((h) => h.pid > 4);
}

function isStoppable(holder) {
  const name = String(holder.name || '').toLowerCase().replace(/\.exe$/, '');
  if (holder.pid <= 4) return { ok: false, reason: 'system process' };
  if (holder.pid === process.pid) return { ok: false, reason: 'this is POOF itself' };
  if (NEVER_STOP.has(name)) return { ok: false, reason: name + ' is a protected Windows process' };
  return { ok: true, reason: '' };
}

function taskkill(pid, force) {
  return new Promise((resolve) => {
    const args = ['/PID', String(pid)];
    if (force) args.push('/F');
    const c = spawn('taskkill', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d) => { out += d.toString(); });
    c.stderr.on('data', (d) => { out += d.toString(); });
    c.on('close', (code) => resolve({ ok: code === 0, message: out.trim() }));
    c.on('error', (e) => resolve({ ok: false, message: String(e.message) }));
  });
}

function isAlive(pid) {
  return new Promise((resolve) => {
    try { process.kill(pid, 0); resolve(true); } catch (e) { resolve(e.code === 'EPERM'); }
  });
}

async function stopHolder(holder, opts = {}) {
  const guard = isStoppable(holder);
  if (!guard.ok) return { pid: holder.pid, name: holder.name, stopped: false, reason: guard.reason };
  const graceful = await taskkill(holder.pid, false);
  for (let i = 0; i < 6; i++) {
    if (!(await isAlive(holder.pid))) return { pid: holder.pid, name: holder.name, stopped: true, reason: 'closed' };
    await new Promise((r) => setTimeout(r, 250));
  }
  if (opts.force !== false) {
    const forced = await taskkill(holder.pid, true);
    await new Promise((r) => setTimeout(r, 300));
    if (!(await isAlive(holder.pid))) return { pid: holder.pid, name: holder.name, stopped: true, reason: 'force-closed' };
    return { pid: holder.pid, name: holder.name, stopped: false, reason: forced.message || 'still running' };
  }
  return { pid: holder.pid, name: holder.name, stopped: false, reason: graceful.message || 'still running' };
}

module.exports = { findHolders, stopHolder, isStoppable, isAlive, NEVER_STOP };
