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
  try { fs.lstatSync(fsPath(p)); return true; } catch (e) {
    // Gone means Windows said there is nothing there. Every other answer - refused, in use, or a
    // failure with no code at all - means the question could not be answered, and answering
    // "gone" to a question that was refused is how POOF once told him a file was removed while
    // it sat on his desktop. Only "not found" counts.
    const code = String((e && e.code) || '');
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    return true;
  }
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

/**
 * One PowerShell call for every key. The old version spawned a process per key, which on a
 * machine with a dozen uninstall entries cost a dozen process starts after every removal.
 * @returns {Promise<Set<string>>} lowercase keys that still exist
 */
async function checkRegKeys(keys) {
  const list = (keys || []).filter(Boolean);
  const present = new Set();
  if (!list.length) return present;
  const res = await runJson('reg-exists-many.ps1', ['-KeysJson', JSON.stringify(list)], { timeout: 60000 });
  if (res && Array.isArray(res.present)) {
    for (const k of res.present) present.add(String(k).toLowerCase());
  } else {
    // The batch failed: fall back to the single-key check so verification never reports
    // "removed" because the check itself broke.
    for (const k of list) {
      const one = await runJson('reg-exists.ps1', ['-Key', k], { timeout: 30000 });
      if (one && one.exists) present.add(String(k).toLowerCase());
    }
  }
  return present;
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
  const keyItems = [];
  for (const step of (plan.steps || [])) {
    if (step.selected === false) continue;
    for (const item of (step.items || [])) {
      if (!item.path && item.key) keyItems.push(item);
    }
  }
  const stillPresent = await checkRegKeys(keyItems.filter((i) => i.selected !== false).map((i) => i.key));

  for (const step of (plan.steps || [])) {
    if (step.selected === false) continue;
    for (const item of (step.items || [])) {
      const done = outcomes.get(String(item.path || item.key || '').toLowerCase());
      const kept = item.selected === false;
      const deferred = done && done.status === 'pending-reboot';
      if (item.path) out.push(checkPath(item.path, { kept, deferred, wasPresent: item.exists }));
      else if (item.key) {
        const really = stillPresent.has(String(item.key).toLowerCase());
        let state;
        if (!really) state = 'removed';
        else if (kept) state = 'kept';
        else state = 'still present';
        out.push({ target: item.key, kind: 'registry', state, checkedAt: new Date().toISOString() });
      }
    }
  }
  return out;
}

module.exports = { checkPath, checkRegKey, checkRegKeys, verifyPlan, exists };
