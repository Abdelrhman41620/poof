'use strict';
/**
 * The updates POOF has already downloaded.
 *
 * A downloaded update is a real file whose hash was checked against the published sums.
 * Keeping it means the same version is never fetched twice, and the record of what came
 * down - version, asset name, size, hash and when - is what lets the screen say "you
 * already have this" instead of starting the download again.
 *
 * Everything lives in %LOCALAPPDATA%\POOF\Updates, beside the app's other data and outside
 * the install folder, so installing a new version never wipes it.
 */
const fs = require('fs');
const path = require('path');
const paths = require('./paths');

function dir() {
  return path.join(paths.base, 'Updates');
}

function indexFile() {
  return path.join(dir(), 'history.json');
}

function clean(v) {
  return String(v || '').replace(/^v/i, '').trim();
}

/** A path this module is allowed to delete: inside the Updates folder, nothing else. */
function inside(file) {
  try {
    const root = path.resolve(dir()) + path.sep;
    return path.resolve(String(file || '')).startsWith(root);
  } catch (_) {
    return false;
  }
}

function read() {
  let list;
  try { list = JSON.parse(fs.readFileSync(indexFile(), 'utf8')); } catch (_) { return []; }
  if (!Array.isArray(list)) return [];
  return list.filter((e) => e && e.version && e.path);
}

function write(list) {
  try { fs.mkdirSync(dir(), { recursive: true }); } catch (_) {}
  try {
    fs.writeFileSync(indexFile(), JSON.stringify(list, null, 2), 'utf8');
    return true;
  } catch (_) {
    return false;
  }
}

/** What is on disk right now. An entry whose file has gone is dropped, not shown. */
function list() {
  const all = read();
  const kept = all.filter((e) => fs.existsSync(e.path));
  if (kept.length !== all.length) write(kept);
  return kept.map((e) => ({
    version: clean(e.version),
    name: String(e.name || path.basename(e.path)),
    size: Number(e.size) || 0,
    sha256: String(e.sha256 || ''),
    at: String(e.at || ''),
    path: e.path
  }));
}

function find(version) {
  const want = clean(version);
  if (!want) return null;
  return list().find((e) => e.version === want) || null;
}

/** Remember a file that came down and passed its hash. One entry per version. */
function record(entry) {
  const want = clean(entry && entry.version);
  if (!want || !entry || !entry.path) return null;
  const next = read().filter((e) => clean(e.version) !== want);
  const saved = {
    version: want,
    name: String(entry.name || path.basename(entry.path)),
    size: Number(entry.size) || 0,
    sha256: String(entry.sha256 || ''),
    at: String(entry.at || new Date().toISOString()),
    path: entry.path
  };
  next.push(saved);
  write(next);
  return saved;
}

/** Forget one version, and delete its file. */
function remove(version) {
  const want = clean(version);
  const kept = [];
  let removed = null;
  for (const e of read()) {
    if (clean(e.version) === want) { removed = e; continue; }
    kept.push(e);
  }
  if (removed && inside(removed.path)) {
    try { fs.rmSync(removed.path, { force: true }); } catch (_) {}
  }
  write(kept);
  return !!removed;
}

/** Keep one file and delete every other download. Used when a version is installed. */
function pruneExcept(file) {
  const keep = path.resolve(String(file || ''));
  const kept = [];
  for (const e of read()) {
    if (path.resolve(e.path) === keep) { kept.push(e); continue; }
    if (inside(e.path)) {
      try { fs.rmSync(e.path, { force: true }); } catch (_) {}
    }
  }
  write(kept);
  return kept.length;
}

/** Clear the history and delete the files it names. */
function clear() {
  const entries = read();
  for (const e of entries) {
    if (inside(e.path)) {
      try { fs.rmSync(e.path, { force: true }); } catch (_) {}
    }
  }
  write([]);
  return entries.length;
}

module.exports = { dir, indexFile, list, find, record, remove, pruneExcept, clear, inside };
