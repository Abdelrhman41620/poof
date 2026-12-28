'use strict';
/* The delete tool's own browser.
 *
 * The Windows open dialog cannot name a file whose name it truncates, and it refuses with
 * "File not found. Check the file name and try again" before POOF ever sees a path - which is what
 * happened to him on a file he could see on the screen. This lists the disk itself: full names,
 * never truncated in the data, and paths longer than Windows normally accepts. */
const fs = require('fs');
const path = require('path');

/** The \\?\ form of a path, for the ones Windows' own API refuses at 260 characters. */
function winLong(p) {
  const s = String(p || '');
  if (process.platform !== 'win32' || !s) return s;
  if (s.startsWith('\\\\?\\')) return s;
  if (s.length < 240) return s;
  if (s.startsWith('\\\\')) return '\\\\?\\UNC\\' + s.slice(2);
  return '\\\\?\\' + s;
}

function drives() {
  const out = [];
  if (process.platform !== 'win32') return ['/'];
  for (let i = 65; i <= 90; i++) {
    const letter = String.fromCharCode(i) + ':\\';
    try { if (fs.existsSync(letter)) out.push(letter); } catch (_) {}
  }
  return out;
}

/** One folder, listed. No folder means the drive list. */
function entries(dir) {
  const target = String(dir || '');
  if (!target) return { dir: '', parent: '', drives: drives(), entries: [] };
  let names = [];
  try {
    names = fs.readdirSync(winLong(target), { withFileTypes: true });
  } catch (e) {
    const code = String((e && e.code) || e);
    return { dir: target, parent: path.dirname(target), drives: drives(), entries: [], error: code };
  }
  const list = [];
  for (const d of names) {
    const full = path.join(target, d.name);
    let isDir = d.isDirectory();
    let bytes = 0;
    const flags = [];
    try {
      const st = fs.lstatSync(winLong(full));
      isDir = st.isDirectory();
      bytes = st.size;
      if (st.isSymbolicLink()) flags.push('link');
      if (st.size === 0 && !isDir) flags.push('empty');
      if ((st.mode & 0o200) === 0) flags.push('readonly');
    } catch (_) {}
    list.push({ name: d.name, path: full, isDir, bytes, flags });
  }
  list.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
  const parent = path.dirname(target);
  return { dir: target, parent: parent && parent !== target ? parent : '', drives: drives(), entries: list.slice(0, 3000) };
}

module.exports = { entries, drives, winLong };
