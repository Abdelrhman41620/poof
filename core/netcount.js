'use strict';
/**
 * Every outbound request POOF makes, counted.
 *
 * He asked how much data the app uses, and a number he can look at is a better answer than a
 * claim. The only network code in POOF is the update check and its download, so this counts
 * those: the host, how many requests, how many bytes came back, and when the last one was.
 * It is written to %LOCALAPPDATA%\POOF\net.json, never inside the install folder.
 */
const fs = require('fs');
const path = require('path');
const paths = require('./paths');

function file() {
  return path.join(paths.base, 'net.json');
}

function read() {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    if (raw && typeof raw === 'object') return raw;
  } catch (_) {}
  return { requests: 0, bytes: 0, hosts: {}, firstAt: '', lastAt: '' };
}

function write(state) {
  paths.ensure();
  try { fs.writeFileSync(file(), JSON.stringify(state, null, 2), 'utf8'); } catch (_) {}
  return state;
}

/** One request finished: the host, the bytes that came back, and whether it worked. */
function add(host, bytes, ok) {
  const state = read();
  const h = String(host || 'unknown').toLowerCase();
  const n = Number(bytes) || 0;
  const now = new Date().toISOString();
  state.requests = (Number(state.requests) || 0) + 1;
  state.bytes = (Number(state.bytes) || 0) + n;
  state.hosts = state.hosts && typeof state.hosts === 'object' ? state.hosts : {};
  const rec = state.hosts[h] || { requests: 0, bytes: 0, failed: 0, lastAt: '' };
  rec.requests += 1;
  rec.bytes += n;
  if (ok === false) rec.failed = (Number(rec.failed) || 0) + 1;
  rec.lastAt = now;
  state.hosts[h] = rec;
  if (!state.firstAt) state.firstAt = now;
  state.lastAt = now;
  return write(state);
}

/** Bytes that arrived as part of a request already counted (a download's chunks). */
function bytes(host, n) {
  const state = read();
  const h = String(host || 'unknown').toLowerCase();
  const amount = Number(n) || 0;
  if (!amount) return state;
  const now = new Date().toISOString();
  state.bytes = (Number(state.bytes) || 0) + amount;
  state.hosts = state.hosts && typeof state.hosts === 'object' ? state.hosts : {};
  const rec = state.hosts[h] || { requests: 1, bytes: 0, failed: 0, lastAt: '' };
  rec.bytes = (Number(rec.bytes) || 0) + amount;
  rec.lastAt = now;
  state.hosts[h] = rec;
  state.lastAt = now;
  return write(state);
}

/** The whole picture, in the shape the screen prints. */
function summary() {
  const state = read();
  const hosts = Object.keys(state.hosts || {}).map((h) => ({
    host: h,
    requests: Number(state.hosts[h].requests) || 0,
    bytes: Number(state.hosts[h].bytes) || 0,
    failed: Number(state.hosts[h].failed) || 0,
    lastAt: state.hosts[h].lastAt || ''
  })).sort((a, b) => b.bytes - a.bytes);
  return {
    requests: Number(state.requests) || 0,
    bytes: Number(state.bytes) || 0,
    firstAt: state.firstAt || '',
    lastAt: state.lastAt || '',
    hosts
  };
}

function clear() {
  write({ requests: 0, bytes: 0, hosts: {}, firstAt: '', lastAt: '' });
  return { ok: true };
}

module.exports = { add, bytes, summary, clear, file };
