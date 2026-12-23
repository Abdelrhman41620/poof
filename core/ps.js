'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

let cachedDir = null;

// Every PowerShell child we spawn is tracked, so a cancel can kill the ones that are
// still running. Killing the worker thread does not kill its children on Windows.
const live = new Set();

function killAll() {
  let n = 0;
  for (const child of live) {
    try { child.kill(); n++; } catch (_) {}
  }
  live.clear();
  return n;
}

function psDir() {
  if (cachedDir) return cachedDir;
  const candidates = [];
  // The app's own ps folder comes first, because that is the one an app update replaces.
  // resources\ps is the copy the installer lays down; it is a fallback for a layout that
  // has no app-local ps, and it can never win over a fresh one.
  candidates.push(path.join(__dirname, '..', 'ps'));
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'ps'));
  // No working-directory candidate on purpose: a ps folder picked up from wherever the
  // process happens to start is what hides a package that never shipped its scripts.
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'admin.ps1'))) { cachedDir = c; return c; }
  }
  cachedDir = candidates[candidates.length - 1];
  return cachedDir;
}

function q(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

function buildCommand(script, args) {
  const head = [
    "$ErrorActionPreference='Continue'",
    "$ProgressPreference='SilentlyContinue'",
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
    '$OutputEncoding=[System.Text.Encoding]::UTF8'
  ];
  let cmd = head.join('; ') + '; & ' + q(path.join(psDir(), script));
  for (const a of args) {
    if (typeof a === 'string' && /^-[A-Za-z]/.test(a)) cmd += ' ' + a;
    else cmd += ' ' + q(a);
  }
  return cmd;
}

function runRaw(script, args = [], opts = {}) {
  return new Promise((resolve) => {
    const exe = process.env.SystemRoot
      ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : 'powershell.exe';
    const argv = [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-WindowStyle', 'Hidden', '-Command', buildCommand(script, args)
    ];
    let out = '';
    let err = '';
    let done = false;
    const child = spawn(exe, argv, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    live.add(child);
    child.on('close', () => live.delete(child));
    child.on('error', () => live.delete(child));
    const timer = setTimeout(() => {
      if (!done) { try { child.kill(); } catch (_) {} }
    }, opts.timeout || 120000);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('error', (e) => {
      if (done) return; done = true; clearTimeout(timer);
      resolve({ ok: false, code: -1, stdout: out, stderr: String(e && e.message), error: String(e && e.message) });
    });
    child.on('close', (code) => {
      if (done) return; done = true; clearTimeout(timer);
      resolve({ ok: code === 0, code, stdout: out, stderr: err, error: code === 0 ? '' : (err || ('exit ' + code)) });
    });
  });
}

function parseJson(text) {
  if (!text) return null;
  let s = text.replace(/^\uFEFF/, '').trim();
  if (!s) return null;
  const start = s.indexOf('{') === -1 ? s.indexOf('[') : Math.min(
    s.indexOf('{') === -1 ? Infinity : s.indexOf('{'),
    s.indexOf('[') === -1 ? Infinity : s.indexOf('[')
  );
  if (start > 0) s = s.slice(start);
  try { return JSON.parse(s); } catch (_) {}
  const lastBrace = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
  if (lastBrace > 0) {
    try { return JSON.parse(s.slice(0, lastBrace + 1)); } catch (_) {}
  }
  return null;
}

async function runJson(script, args = [], opts = {}) {
  const r = await runRaw(script, args, opts);
  const data = parseJson(r.stdout);
  if (data === null && !r.ok) {
    return { __error: r.error || 'script failed', __stderr: r.stderr };
  }
  return data;
}

module.exports = { runRaw, runJson, parseJson, psDir, killAll };
