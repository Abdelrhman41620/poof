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

/** Why Windows would not let go, in a sentence a person can act on. "Locked" is not one. */
function explainFailure(last, holders, target) {
  const fails = (last && last.failures) || [];
  const codes = fails.map((f) => String((f && (f.code || f.error || f.message)) || f || '')).join(' ').slice(0, 300);
  const held = (holders || []).filter((h) => h && (h.name || h.pid));
  if (held.length) {
    return {
      reason: 'It is open in ' + held.map((h) => String(h.name || 'a process') + (h.pid ? ' (' + h.pid + ')' : '')).join(', ')
        + ', and Windows will not delete a file that is open. POOF tried to stop it and Windows kept it open.',
      blockedBy: 'process'
    };
  }
  if (/denied|access is denied|EACCES|EPERM/i.test(codes)) {
    return { reason: 'Windows refused with access denied, even after POOF took ownership and cleared the attributes.', blockedBy: 'permission' };
  }
  if (/readonly|read-only|attribute|EPERM/i.test(codes)) {
    return { reason: 'The read-only or system attribute is set on it and Windows would not clear it.', blockedBy: 'attribute' };
  }
  if (/reparse|placeholder|cloud|not on disk|offline/i.test(codes)) {
    return { reason: 'It is a Windows placeholder (a reparse point), and it cannot be deleted while the file itself is not on the disk.', blockedBy: 'reparse' };
  }
  return {
    reason: fails.length ? 'Windows would not delete it: ' + codes : 'Windows would not delete it and did not say why.',
    blockedBy: 'unknown'
  };
}

async function deleteOnce(target, escalate) {
  const args = ['-Path', target];
  if (escalate) args.push('-Escalate');
  const res = await runJson('force-delete.ps1', args, { timeout: 180000 });
  if (!res || res.__error) return { status: 'error', error: (res && res.__error) || 'delete script failed', deleted: 0 };
  return res;
}

/**
 * Runs the ladder that core/delete-plan.js plans, one step at a time, and stops the moment
 * core/verify.js says the path is gone. The order lives in the planner, so the tests and the
 * executor cannot drift apart.
 */
async function removePath(target, opts = {}) {
  const events = opts.onEvent || (() => {});
  const guard = safety.assessPath(target, { selfDir: opts.selfDir, quarantineDir: opts.quarantineDir });
  if (guard.level === 'invalid') return { path: target, status: 'invalid', reason: guard.reason, deleted: 0 };
  if (guard.level === 'danger' && !opts.confirmed) {
    return { path: target, status: 'needs-confirmation', reason: guard.reason, risk: guard, deleted: 0 };
  }
  if (!exists(target)) {
    // Before calling it missing, look once more and listen to why: a path whose attributes cannot
    // be read is a permission problem for the ladder to take on, not a path that has gone. A
    // caller that measured this path a moment ago also says so, and that is enough to make the
    // ladder run: one failed look is not a verdict.
    let code = '';
    try { fs.lstatSync(fsPath(target)); } catch (e) { code = String((e && e.code) || 'unknown'); }
    if (code && code !== 'ENOENT' && code !== 'ENOTDIR') {
      if (!opts.wasPresent) return { path: target, status: 'missing', deleted: 0, lookError: code };
    }
    if (!exists(target) && !opts.wasPresent) return { path: target, status: 'missing', deleted: 0, lookError: code };
  }

  // Sizes arrive from the plan, which measured them in the worker. Measuring here would
  // block the process that owns the window for as long as the walk takes.
  const size = opts.bytesHint != null
    ? { bytes: opts.bytesHint, files: opts.filesHint || 0 }
    : { bytes: 0, files: 0 };
  events({ kind: 'file-start', path: target, bytes: size.bytes, files: size.files });

  const holders = opts.hasHolders ? await locks.findHolders(target) : [];
  const plan = planDelete(target, {
    exists: true,
    risk: guard.level,
    confirmed: !!opts.confirmed,
    // The real answer comes from the executor, which got it from the elevation check.
    isAdmin: opts.isAdmin !== false,
    hasHolders: holders.length > 0,
    isDir: isDir(target)
  });
  events({ kind: 'delete-plan', path: target, steps: plan.steps.map((x) => x.id) });

  const done = (status, extra) => Object.assign({
    path: target,
    status,
    bytes: size.bytes,
    deleted: size.files,
    escalations: [],
    ladder: plan.steps.map((x) => x.id)
  }, extra || {});

  let last = null;
  for (const step of plan.steps) {
    if (opts.shouldAbort && opts.shouldAbort()) return done('aborted', { reason: 'stopped by the user' });

    if (step.id === 'delete' || step.id === 'take-ownership' || step.id === 'clear-attributes' || step.id === 'retry-delete') {
      last = await deleteOnce(target, step.id !== 'delete');
      if (verify.checkPath(target).state === 'removed') {
        events({ kind: 'file-done', path: target, status: 'deleted', bytes: size.bytes, method: step.id });
        return done('deleted', { escalations: (last && last.escalations) || [], method: step.id });
      }
      continue;
    }

    if (step.id === 'posix-unlink') {
      const posix = await posixDelete(target);
      if (posix.ok && verify.checkPath(target).state === 'removed') {
        events({ kind: 'file-done', path: target, status: 'deleted', bytes: size.bytes, method: 'posix' });
        return done('deleted', { escalations: ['posix-unlink'], method: 'posix', note: 'Unlinked while still open; the space returns when the holding process closes it.' });
      }
      events({ kind: 'posix-failed', path: target, failed: posix.failed });
      continue;
    }

    if (step.id === 'close-holders') {
      const stoppable = holders.filter((h) => locks.isStoppable(h).ok);
      const blocked = holders.filter((h) => !locks.isStoppable(h).ok);
      events({ kind: 'file-locked', path: target, holders, stoppable: stoppable.length });
      if (opts.stopHolders === false) continue;
      for (const h of stoppable) {
        const r = await locks.stopHolder(h, { force: opts.forceKill !== false });
        events({ kind: 'process-stop', pid: h.pid, name: h.name, stopped: r.stopped, reason: r.reason });
      }
      if (blocked.length) events({ kind: 'holders-protected', path: target, names: blocked.map((b) => b.name) });
      await new Promise((r) => setTimeout(r, 500));
      last = await deleteOnce(target, true);
      if (verify.checkPath(target).state === 'removed') {
        events({ kind: 'file-done', path: target, status: 'deleted', bytes: size.bytes, method: 'stopped-holders' });
        return done('deleted', { escalations: ['stopped-holders'], method: 'stopped-holders' });
      }
      continue;
    }

    if (step.id === 'schedule-reboot') {
      if (opts.deferToReboot === false) continue;
      // Before saying "after restart", find out whether a process is holding it. That is
      // the step the ladder only has when the caller already knew, and it usually does not.
      if (opts.stopHolders !== false) {
        const held = await locks.findHolders(target);
        const stoppableNow = held.filter((h) => locks.isStoppable(h).ok);
        if (stoppableNow.length) {
          events({ kind: 'file-locked', path: target, holders: held, stoppable: stoppableNow.length });
          for (const h of stoppableNow) {
            const r = await locks.stopHolder(h, { force: opts.forceKill !== false });
            events({ kind: 'process-stop', pid: h.pid, name: h.name, stopped: r.stopped, reason: r.reason });
          }
          await new Promise((r) => setTimeout(r, 500));
          last = await deleteOnce(target, true);
          if (verify.checkPath(target).state === 'removed') {
            events({ kind: 'file-done', path: target, status: 'deleted', bytes: size.bytes, method: 'stopped-holders' });
            return done('deleted', { escalations: ['stopped-holders'], method: 'stopped-holders' });
          }
        }
      }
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
      // Nothing under Windows or in a protected system folder is ever handed to the boot queue,
      // however it got this far. The refusal is repeated in execute.js and in the plan, because
      // this is the last place before Windows acts on it at the next start.
      const allowed = [];
      const refused = [];
      for (const p of remaining) {
        const g = safety.refuseForQueue(p);
        if (g) refused.push({ path: p, reason: g.reason }); else allowed.push(p);
      }
      if (refused.length) events({ kind: 'pending-refused', path: target, refused: refused.length });
      events({ kind: 'file-deferred', path: target, count: allowed.length });
      if (!allowed.length) {
        return done('refused', {
          reason: 'this is inside Windows or a protected system folder, so POOF will not queue it for a restart',
          pendingRefused: refused.slice(0, 50)
        });
      }
      return done('pending-reboot', {
        pendingFiles: allowed.slice(0, 5000),
        // Who is holding it: a queued removal that cannot say why is a label, not an answer.
        holders: holders.map((h) => ({ name: h.name || '', pid: h.pid || 0 })).slice(0, 10),
        reason: holders.length ? 'held open by ' + holders.map((h) => h.name || ('pid ' + h.pid)).join(', ') : 'locked, so Windows will remove it at the next restart'
      });
    }

    if (step.id === 'verify') {
      const check = verify.checkPath(target);
      if (check.state === 'removed') return done('deleted');
      return done('locked', Object.assign({ failures: (last && last.failures) || [] }, explainFailure(last, holders, target)));
    }
  }

  // The ladder only carries a close-holders step when the caller already knew a process was
  // holding the path. When it did not, the holder is found here, once, after the cheap
  // attempts failed. Without this, "close the app that is holding it" had left the product.
  if (opts.stopHolders !== false && verify.checkPath(target).state !== 'removed') {
    const found = await locks.findHolders(target);
    const stoppable = found.filter((h) => locks.isStoppable(h).ok);
    if (stoppable.length) {
      events({ kind: 'file-locked', path: target, holders: found, stoppable: stoppable.length });
      for (const h of stoppable) {
        const r = await locks.stopHolder(h, { force: opts.forceKill !== false });
        events({ kind: 'process-stop', pid: h.pid, name: h.name, stopped: r.stopped, reason: r.reason });
      }
      await new Promise((r) => setTimeout(r, 500));
      last = await deleteOnce(target, true);
      if (verify.checkPath(target).state === 'removed') {
        events({ kind: 'file-done', path: target, status: 'deleted', bytes: size.bytes, method: 'stopped-holders' });
        return done('deleted', { escalations: ['stopped-holders'], method: 'stopped-holders' });
      }
    }
  }

  if (verify.checkPath(target).state === 'removed') return done('deleted');
  events({ kind: 'file-done', path: target, status: 'locked', bytes: size.bytes });
  return done('locked', Object.assign({ failures: (last && last.failures) || [] }, explainFailure(last, holders, target)));
}

module.exports = { removePath, measure, exists, isDir, fsPath };
