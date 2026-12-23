'use strict';
/**
 * Post-action verification. Nothing POOF says "removed" unless this says so.
 * `state` is one of: removed | still present | after restart | kept | missing at start.
 */
const fs = require('fs');
const path = require('path');
const { runJson } = require('./ps');

function fsPath(p) {
  if (process.platform !== 'win32') return p;
  if (p.startsWith('\\\\?\\')) return p;
  return p.length > 240 ? (p.startsWith('\\\\') ? '\\\\?\\UNC\\' + p.slice(2) : '\\\\?\\' + p) : p;
}

function exists(p) {
  try { fs.lstatSync(fsPath(p)); return true; } catch (_) { return false; }
}

/** @returns {{target:string, kind:string, state:string, checkedAt:string}} */
function checkPath(target, opts = {}) {
  const present = exists(target);
  let state;
  if (!present) state = opts.wasPresent === false ? 'missing at start' : 'removed';
  else if (opts.deferred) state = 'after restart';
  else if (opts.kept) state = 'kept';
  else state = 'still present';
  return { target, kind: 'path', state, checkedAt: new Date().toISOString() };
}

async function checkRegKey(key, opts = {}) {
  const existsRes = await runJson('reg-exists.ps1', ['-Key', key], { timeout: 30000 });
  const reallyPresent = !!(existsRes && existsRes.exists);
  let state;
  if (!reallyPresent) state = opts.wasPresent === false ? 'missing at start' : 'removed';
  else if (opts.kept) state = 'kept';
  else state = 'still present';
  return { target: key, kind: 'registry', state, checkedAt: new Date().toISOString() };
}

function toPsPath(key) {
  const k = String(key || '');
  if (/^HKLM\\/i.test(k)) return 'HKLM:\\' + k.slice(5);
  if (/^HKCU\\/i.test(k)) return 'HKCU:\\' + k.slice(5);
  return k;
}

/**
 * Verify a whole removal result: every path and key the plan touched.
 * @param {object} plan
 * @param {object} result
 */
async function verifyPlan(plan, result) {
  const out = [];
  const outcomes = new Map();
  for (const s of (result.steps || [])) {
    if (s.path) outcomes.set(s.path.toLowerCase(), s);
    if (s.key) outcomes.set(s.key.toLowerCase(), s);
  }
  for (const step of (plan.steps || [])) {
    if (step.selected === false) continue;
    for (const item of (step.items || [])) {
      const done = outcomes.get(String(item.path || item.key || '').toLowerCase());
      const kept = item.selected === false;
      const deferred = done && done.status === 'pending-reboot';
      if (item.path) out.push(checkPath(item.path, { kept, deferred, wasPresent: item.exists }));
      else if (item.key) {
        const v = await checkRegKey(item.key, { kept });
        out.push(v);
      }
    }
  }
  return out;
}

module.exports = { checkPath, checkRegKey, verifyPlan, exists };
