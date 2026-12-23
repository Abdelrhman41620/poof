'use strict';
const fs = require('fs');
const path = require('path');
const { runJson } = require('./ps');
const safety = require('./safety');
const locks = require('./locks');
const verify = require('./verify');
const { planDelete } = require('./delete-plan');

function fsPath(p) {
  if (process.platform !== 'win32') return p;
  if (p.startsWith('\\\\?\\')) return p;
  if (p.length > 240) return p.startsWith('\\\\') ? '\\\\?\\UNC\\' + p.slice(2) : '\\\\?\\' + p;
  return p;
}

function exists(p) {
  try { fs.lstatSync(fsPath(p)); return true; } catch (_) { return false; }
}

function isDir(p) {
  try { return fs.lstatSync(fsPath(p)).isDirectory(); } catch (_) { return false; }
}

function measure(p, budget = { files: 0, limit: 250000 }) {
  const out = { bytes: 0, files: 0, dirs: 0, truncated: false };
  if (!exists(p)) return out;
  const stack = [p];
  while (stack.length) {
    const cur = stack.pop();
    let st;
    try { st = fs.lstatSync(fsPath(cur)); } catch (_) { continue; }
    if (st.isSymbolicLink()) { out.files++; continue; }
    if (st.isDirectory()) {
      out.dirs++;
      let entries = [];
      try { entries = fs.readdirSync(fsPath(cur)); } catch (_) { continue; }
      for (const e of entries) stack.push(path.join(cur, e));
    } else {
      out.files++; out.bytes += st.size; budget.files++;
      if (budget.files > budget.limit) { out.truncated = true; return out; }
    }
  }
  return out;
}

async function posixDelete(target) {
  const res = await runJson('posix-delete.ps1', ['-Path', target, '-Privileges'], { timeout: 180000 });
  if (!res || res.__error) return { ok: false, error: (res && res.__error) || 'posix delete failed' };
  return res;
}

async function deleteOnce(target, escalate) {
  const args = ['-Path', target];
  if (escalate) args.push('-Escalate');
  const res = await runJson('force-delete.ps1', args, { timeout: 180000 });
  if (!res || res.__error) return { status: 'error', error: (res && res.__error) || 'delete script failed', deleted: 0 };
  return res;
}

async function removePath(target, opts = {}) {
  const events = opts.onEvent || (() => {});
  const guard = safety.assessPath(target, { selfDir: opts.selfDir, quarantineDir: opts.quarantineDir });
  if (guard.level === 'invalid') {
    return { path: target, status: 'invalid', reason: guard.reason, deleted: 0 };
  }
  if (guard.level === 'danger' && !opts.confirmed) {
    return { path: target, status: 'needs-confirmation', reason: guard.reason, risk: guard, deleted: 0 };
  }
  if (!exists(target)) return { path: target, status: 'missing', deleted: 0 };

  const size = measure(target);
  events({ kind: 'file-start', path: target, bytes: size.bytes, files: size.files });

  const plan = planDelete(target, {
    exists: true, risk: guard.level, confirmed: !!opts.confirmed,
    isAdmin: opts.isAdmin !== false, hasHolders: !!opts.hasHolders, isDir: isDir(target)
  });
  events({ kind: 'delete-plan', path: target, steps: plan.steps.map((x) => x.id) });

  let result = await deleteOnce(target, true);
  if (result.status === 'deleted' || result.status === 'missing') {
    const check = verify.checkPath(target);
    if (check.state === 'removed') {
      events({ kind: 'file-done', path: target, status: 'deleted', bytes: size.bytes });
      return { path: target, status: 'deleted', deleted: result.deleted || size.files, bytes: size.bytes, escalations: result.escalations || [], verified: check };
    }
    // The call said deleted and the path is still there. Trust the check.
    events({ kind: 'verify-failed', path: target, state: check.state });
    result = { status: 'locked', deleted: result.deleted || 0 };
  }

  // POSIX unlink: the name goes now even while a process still holds the file open,
  // and the bytes go when that last handle closes. Nothing has to be killed for this.
  const posix = await posixDelete(target);
  if (posix.ok && verify.checkPath(target).state === 'removed') {
    events({ kind: 'file-done', path: target, status: 'deleted', bytes: size.bytes, method: 'posix' });
    return {
      path: target, status: 'deleted', deleted: posix.deleted || size.files, bytes: size.bytes,
      escalations: [...(result.escalations || []), 'posix-unlink'],
      note: 'Unlinked while still open; the space returns when the holding process closes it.'
    };
  }
  events({ kind: 'posix-failed', path: target, failed: posix.failed });

  const holders = await locks.findHolders(target);
  const stoppable = holders.filter((h) => locks.isStoppable(h).ok);
  const blocked = holders.filter((h) => !locks.isStoppable(h).ok);
  events({ kind: 'file-locked', path: target, holders, stoppable: stoppable.length });

  if (stoppable.length && opts.stopHolders !== false) {
    for (const h of stoppable) {
      const r = await locks.stopHolder(h, { force: opts.forceKill !== false });
      events({ kind: 'process-stop', pid: h.pid, name: h.name, stopped: r.stopped, reason: r.reason });
    }
    await new Promise((r) => setTimeout(r, 600));
    result = await deleteOnce(target, true);
    if ((result.status === 'deleted' || result.status === 'missing') && verify.checkPath(target).state === 'removed') {
      events({ kind: 'file-done', path: target, status: 'deleted', bytes: size.bytes });
      return { path: target, status: 'deleted', deleted: result.deleted || size.files, bytes: size.bytes, escalations: [...(result.escalations || []), 'stopped-holders'] };
    }
  }

  if (opts.deferToReboot !== false) {
    const remaining = [];
    const stack = [target];
    while (stack.length) {
      const cur = stack.pop();
      let st;
      try { st = fs.lstatSync(fsPath(cur)); } catch (_) { continue; }
      if (st.isDirectory()) {
        let entries = [];
        try { entries = fs.readdirSync(fsPath(cur)); } catch (_) { continue; }
        if (!entries.length) remaining.push(cur);
        for (const e of entries) stack.push(path.join(cur, e));
      } else remaining.push(cur);
    }
    events({ kind: 'file-deferred', path: target, count: remaining.length });
    return {
      path: target, status: 'pending-reboot', deleted: result.deleted || 0, bytes: size.bytes,
      pendingFiles: remaining.slice(0, 5000),
      blockedProcesses: blocked.map((b) => ({ name: b.name, reason: locks.isStoppable(b).reason }))
    };
  }

  events({ kind: 'file-done', path: target, status: 'locked', bytes: size.bytes });
  return {
    path: target, status: 'locked', deleted: result.deleted || 0, bytes: size.bytes,
    failures: result.failures || [],
    blockedProcesses: blocked.map((b) => ({ name: b.name, reason: locks.isStoppable(b).reason }))
  };
}

module.exports = { removePath, measure, exists, isDir, fsPath };
