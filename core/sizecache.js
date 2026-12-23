'use strict';
/**
 * Measured program sizes. The registry's EstimatedSize is often missing, often wrong, and
 * never reflects what is actually on disk. This walks the install folder once, keeps the
 * answer in a small cache keyed by path and modification time, and is called from the
 * worker, so a slow disk never touches the window.
 */
const fs = require('fs');
const path = require('path');
const paths = require('./paths');

const WEEK = 7 * 86400000;

function file() {
  return path.join(paths.cache, 'sizes.json');
}

function read() {
  try { return JSON.parse(fs.readFileSync(file(), 'utf8')) || {}; } catch (_) { return {}; }
}

function write(map) {
  try {
    paths.ensure();
    fs.writeFileSync(file(), JSON.stringify(map), 'utf8');
  } catch (_) {}
}

function walk(target, deadline) {
  const out = { bytes: 0, files: 0, truncated: false };
  const stack = [target];
  while (stack.length) {
    if (Date.now() > deadline) { out.truncated = true; break; }
    const cur = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { stack.push(full); continue; }
      try {
        const st = fs.lstatSync(full);
        out.bytes += st.size;
        out.files++;
      } catch (_) {}
    }
  }
  return out;
}

function key(loc) {
  return String(loc || '').replace(/[\\/]+$/, '').toLowerCase();
}

/** A cached measurement, or null when it is missing or older than a week. */
function get(loc) {
  if (!loc) return null;
  const entry = read()[key(loc)];
  if (!entry) return null;
  if (Date.now() - (entry.at || 0) > WEEK) return null;
  return entry;
}

function put(loc, measured) {
  if (!loc) return;
  const map = read();
  map[key(loc)] = { bytes: measured.bytes, files: measured.files, at: Date.now(), truncated: !!measured.truncated };
  write(map);
}

/** Measure now, with a budget, and remember it. */
function measure(loc, budgetMs = 400) {
  if (!loc) return null;
  let st;
  try { st = fs.statSync(loc); } catch (_) { return null; }
  if (!st.isDirectory()) return null;
  const m = walk(loc, Date.now() + budgetMs);
  put(loc, m);
  return m;
}

module.exports = { get, put, measure, key, walk };
