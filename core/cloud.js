'use strict';
/**
 * Folders whose contents may not be on this disk.
 *
 * OneDrive with files on demand keeps a placeholder in the profile and pulls the real file
 * down when something touches it. Walking those folders to measure sizes would quietly spend
 * the person's data allowance, and nothing in our own request log would show it, because the
 * transfer happens in the cloud client. So Sweep asks for these roots first and skips them
 * whole: it never opens, stats or lists anything inside them.
 */
const { runJson } = require('./ps');

const ENV_ROOTS = ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial', 'OneDriveForBusiness'];
let cache = { at: 0, roots: [] };
const TTL = 10 * 60 * 1000;

/** The same path, the same way, so a comparison cannot fail on a slash or a trailing one. */
function norm(p) {
  return String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

function fromEnv() {
  const out = [];
  for (const k of ENV_ROOTS) {
    const v = process.env[k];
    if (v) out.push(v);
  }
  return out;
}

function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const p of list) {
    const n = norm(p);
    if (!n || seen.has(n)) continue;
    // A cloud root must be a real folder, not a drive and not a whole profile: skipping
    // C:\Users\him because something under it is a placeholder would hide the machine.
    if (n.split('\\').filter(Boolean).length < 3) continue;
    seen.add(n);
    out.push(n);
  }
  return out.sort((a, b) => a.length - b.length);
}

/** The cloud roots on this machine: the OneDrive environment, plus any folder Windows marks
 * as cloud or offline. Cached for ten minutes; a miss is not fatal, it only skips less. */
async function list(opts = {}) {
  if (!opts.refresh && cache.roots.length && Date.now() - cache.at < TTL) return cache.roots;
  const roots = fromEnv();
  if (process.platform === 'win32') {
    try {
      const res = await runJson('cloud-roots.ps1', [], { timeout: 20000 });
      const arr = Array.isArray(res) ? res : (res && res.path ? [res] : []);
      for (const r of arr) if (r && r.path) roots.push(r.path);
    } catch (_) {}
  }
  cache = { at: Date.now(), roots: dedupe(roots) };
  return cache.roots;
}

/** Is this path inside a folder whose files may live in the cloud? */
function isCloud(p, roots) {
  const n = norm(p);
  if (!n) return false;
  const list = roots || cache.roots || [];
  for (const r of list) {
    if (n === r || n.startsWith(r + '\\')) return true;
  }
  return false;
}

function reset() {
  cache = { at: 0, roots: [] };
}

module.exports = { list, isCloud, norm, reset };
