'use strict';
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const { fsPath } = require('./files');

function slug(s) {
  return String(s).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'item';
}

function newBatchId() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function quarantineItem(target, batchId, label) {
  paths.ensure();
  const destRoot = path.join(paths.quarantine, batchId);
  fs.mkdirSync(destRoot, { recursive: true });
  const base = slug(path.basename(target)) || 'item';
  let dest = path.join(destRoot, base);
  let n = 1;
  while (fs.existsSync(dest)) { dest = path.join(destRoot, base + '-' + (++n)); }
  try {
    fs.renameSync(fsPath(target), fsPath(dest));
  } catch (e) {
    try {
      fs.cpSync(fsPath(target), fsPath(dest), { recursive: true, force: true, errorOnExist: false });
      fs.rmSync(fsPath(target), { recursive: true, force: true });
    } catch (e2) {
      return { ok: false, target, error: String(e2 && e2.message) };
    }
  }
  const manifestFile = path.join(destRoot, 'manifest.json');
  let manifest = { batch: batchId, created: new Date().toISOString(), label: label || '', items: [] };
  try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch (_) {}
  manifest.items.push({ from: target, to: dest, at: new Date().toISOString() });
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2), 'utf8');
  return { ok: true, target, dest };
}

function listBatches() {
  paths.ensure();
  const out = [];
  let names = [];
  try { names = fs.readdirSync(paths.quarantine); } catch (_) { return out; }
  for (const name of names) {
    const dir = path.join(paths.quarantine, name);
    let manifest = null;
    try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch (_) {}
    let bytes = 0;
    try {
      const st = fs.statSync(dir);
      bytes = st.size;
    } catch (_) {}
    out.push({ id: name, dir, label: (manifest && manifest.label) || '', created: (manifest && manifest.created) || '', items: (manifest && manifest.items) || [] });
  }
  return out.sort((a, b) => String(b.id).localeCompare(String(a.id)));
}

function restoreBatch(batchId) {
  const dir = path.join(paths.quarantine, batchId);
  const manifestFile = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const results = [];
  for (const item of manifest.items) {
    try {
      fs.mkdirSync(path.dirname(fsPath(item.from)), { recursive: true });
      fs.renameSync(fsPath(item.to), fsPath(item.from));
      results.push({ ok: true, from: item.to, to: item.from });
    } catch (e) {
      results.push({ ok: false, from: item.to, to: item.from, error: String(e && e.message) });
    }
  }
  const failed = results.filter((r) => !r.ok);
  if (!failed.length) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  return { batchId, restored: results.length - failed.length, failed };
}

// Quarantine is a promise with an end date: after purgeAfterDays the copy goes.
function expireOld(purgeAfterDays) {
  const days = Number(purgeAfterDays);
  if (!days || days <= 0) return { purged: [] };
  const cutoff = Date.now() - days * 86400000;
  const purged = [];
  for (const b of listBatches()) {
    const created = b.created ? Date.parse(b.created) : NaN;
    if (!Number.isFinite(created) || created > cutoff) continue;
    try { purgeBatch(b.id); purged.push(b.id); } catch (_) {}
  }
  return { purged };
}

function purgeBatch(batchId) {
  const dir = path.join(paths.quarantine, batchId);
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true, batchId };
}

module.exports = { quarantineItem, listBatches, restoreBatch, purgeBatch, newBatchId, expireOld };
