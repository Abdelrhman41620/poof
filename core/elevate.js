'use strict';
const { spawn } = require('child_process');
const path = require('path');
const { runJson } = require('./ps');

let state = { checked: false, isAdmin: false, info: null };

async function detect(force = false) {
  if (state.checked && !force) return state;
  const res = await runJson('admin.ps1', [], { timeout: 30000 });
  if (!res || res.__error) {
    state = { checked: true, isAdmin: false, info: null, error: (res && res.__error) || 'could not check' };
    return state;
  }
  state = { checked: true, isAdmin: !!res.isAdmin, info: res, error: '' };
  return state;
}

function relaunchElevated(extraArgs = []) {
  return new Promise((resolve) => {
    const exe = process.execPath;
    const args = process.argv.slice(1).filter((a) => a !== '--no-elevate');
    const all = [...args, ...extraArgs];
    const argList = all.map((a) => `'${String(a).replace(/'/g, "''")}'`).join(',');
    const cmd = `try { Start-Process -FilePath '${exe.replace(/'/g, "''")}' -ArgumentList @(${argList}) -Verb RunAs -ErrorAction Stop | Out-Null; 'launched' } catch { 'error:' + $_.Exception.Message }`;
    const ps = process.env.SystemRoot
      ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : 'powershell.exe';
    const child = spawn(ps, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', cmd], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { out += d.toString('utf8'); });
    child.on('error', (e) => resolve({ launched: false, declined: false, error: String(e.message) }));
    child.on('close', () => {
      const text = out.trim();
      if (text.startsWith('launched')) return resolve({ launched: true, declined: false, error: '' });
      const declined = /canceled|cancelled|1223|0x800704C7/i.test(text);
      resolve({ launched: false, declined, error: text.replace(/^error:/, '') || 'elevation failed' });
    });
  });
}

module.exports = { detect, relaunchElevated, getState: () => state };
