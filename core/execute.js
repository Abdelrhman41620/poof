'use strict';
const { spawn } = require('child_process');
const path = require('path');
const files = require('./files');
const locks = require('./locks');
const registry = require('./registry');
const restore = require('./restore');
const quarantine = require('./quarantine');
const paths = require('./paths');
const { runJson } = require('./ps');
const verify = require('./verify');

// Arguments are always passed as an array. Windows quoting is the child's problem, not
// ours: a name with a space must reach the program as one argument, not as a literal quote.
function runExe(exe, args, opts = {}) {
  return new Promise((resolve) => {
    const argv = Array.isArray(args) ? args.map(String) : (args ? [String(args)] : []);
    const child = spawn(exe, argv, { windowsHide: true, detached: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let killed = false;
    const timer = setTimeout(() => { killed = true; try { child.kill(); } catch (_) {} }, opts.timeout || 900000);
    const poll = opts.shouldAbort ? setInterval(() => {
      if (opts.shouldAbort() && !killed) { killed = true; try { child.kill(); } catch (_) {} }
    }, 400) : null;
    const done = (code) => { clearTimeout(timer); if (poll) clearInterval(poll); resolve({ code, out, killed }); };
    child.stdout && child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr && child.stderr.on('data', (d) => { out += d.toString(); });
    child.on('error', () => done(-1));
    child.on('close', (code) => done(code));
  });
}

async function executeInner(plan, ctx = {}, onEvent = () => {}) {
  const started = Date.now();
  const result = {
    app: plan.app,
    startedAt: new Date().toISOString(),
    finishedAt: '',
    restorePoint: null,
    registryBackups: [],
    quarantineBatch: null,
    steps: [],
    pendingReboot: [],
    rebootRequired: false,
    counts: { deleted: 0, quarantined: 0, pending: 0, refused: 0, failed: 0, keys: 0, processes: 0, services: 0, tasks: 0, startup: 0, shortcuts: 0 },
    bytesFreed: 0,
    aborted: false
  };
  const stepOf = (id, kind) => plan.steps.find((s) => s.kind === kind && (id === undefined || s.id === id));
  const selected = (step) => step && step.selected !== false;
  const push = (entry) => { result.steps.push(entry); onEvent({ kind: 'step', entry }); };
  const aborted = () => ctx.shouldAbort && ctx.shouldAbort();

  // Dry run: walk the same plan, touch nothing, report what would happen.
  if (plan.options.dryRun) {
    const would = [];
    for (const step of plan.steps) {
      if (step.selected === false) continue;
      for (const item of (step.items || [])) {
        if (item.selected === false) continue;
        would.push({ target: item.path || item.key || item.name || step.detail, kind: step.kind, state: 'would remove' });
      }
    }
    result.steps = would.map((w) => ({ kind: w.kind, path: w.target, status: 'would-remove' }));
    result.verification = would.map((w) => ({ target: w.target, kind: w.kind, state: 'kept' }));
    result.dryRun = true;
    result.finishedAt = new Date().toISOString();
    result.durationMs = Date.now() - started;
    onEvent({ kind: 'done', result });
    return result;
  }

  if (plan.options.restorePoint && !plan.options.skipRestorePoint) {
    onEvent({ kind: 'phase', phase: 'restore-point' });
    const st = await restore.status();
    let protection = st;
    if (!st.protectionEnabled) {
      result.restorePoint = { created: false, verified: false, protectionEnabled: false, error: st.error || 'System Protection is off for the system drive.', needsEnable: true };
      push({ kind: 'restore-point', ok: false, message: result.restorePoint.error });
      result.blocked = 'restore-point';
      result.finishedAt = new Date().toISOString();
      onEvent({ kind: 'blocked', reason: 'restore-point', detail: result.restorePoint });
      return result;
    }
    const rp = await restore.create('POOF - before removing ' + plan.app.name);
    result.restorePoint = rp;
    push({
      kind: 'restore-point',
      ok: !!rp.verified,
      message: rp.verified ? ('Restore point verified in the list (' + (rp.latest || 'just now') + ')') : ('Restore point not verified: ' + (rp.error || 'unknown reason'))
    });
    if (!rp.verified) {
      result.blocked = 'restore-point';
      result.finishedAt = new Date().toISOString();
      onEvent({ kind: 'blocked', reason: 'restore-point', detail: rp });
      return result;
    }
  }

  const regStep = stepOf(undefined, 'delete-registry');
  if (plan.options.registryBackup && regStep) {
    onEvent({ kind: 'phase', phase: 'backup' });
    paths.ensure();
    const dir = path.join(paths.backups, 'registry', quarantine.newBatchId());
    registry.backupDir(dir);
    for (const item of regStep.items) {
      if (item.selected === false) continue;
      const b = await registry.backupKey(item.key, dir, item.view || 'auto');
      result.registryBackups.push(b);
      push({ kind: 'registry-backup', key: item.key, ok: b.ok, file: b.file, error: b.error || '' });
      if (aborted()) break;
    }
  }

  const unStep = stepOf('uninstaller', 'run-uninstaller');
  if (selected(unStep)) {
    onEvent({ kind: 'phase', phase: 'stop-processes' });
    const loc = plan.app.installLocation;
    if (loc && files.exists(loc)) {
      const holders = await locks.findHolders(loc);
      for (const h of holders) {
        const g = locks.isStoppable(h);
        if (!g.ok) { push({ kind: 'process', pid: h.pid, name: h.name, stopped: false, reason: g.reason }); continue; }
        const r = await locks.stopHolder(h);
        result.counts.processes += r.stopped ? 1 : 0;
        push({ kind: 'process', pid: h.pid, name: h.name, stopped: r.stopped, reason: r.reason });
      }
    }
    onEvent({ kind: 'phase', phase: 'uninstaller' });
    push({ kind: 'uninstaller-start', exe: unStep.exe, args: unStep.args });
    const run = await runExe(unStep.exe, unStep.args, { timeout: 900000, shouldAbort: aborted });
    // msiexec reports 3010 (success, restart required) and 1641 (success, restarting).
    // Both are a successful removal; treating them as failure would block every MSI.
    const rebootCode = run.code === 3010 || run.code === 1641;
    const okCode = run.code === 0 || rebootCode;
    push({ kind: 'uninstaller', ok: okCode && !run.killed, code: run.code, killed: !!run.killed, reboot: rebootCode, output: String(run.out || '').slice(-4000) });
    if (okCode && !run.killed && rebootCode) {
      result.rebootRequired = true;
      result.uninstallerReboot = true;
      result.counts.uninstaller = 1;
    }
    if (run.killed || !okCode) {
      result.blocked = 'uninstaller';
      result.blockedReason = run.killed
        ? 'The uninstaller was stopped, so nothing else was touched.'
        : "The program's own uninstaller failed (exit code " + run.code + '), so POOF stopped instead of force-deleting underneath it.';
      result.finishedAt = new Date().toISOString();
      onEvent({ kind: 'blocked', reason: 'uninstaller', detail: { code: run.code, killed: !!run.killed } });
      return result;
    }
    await new Promise((r) => setTimeout(r, 1200));
  }

  const appxStep = plan.steps.find((st) => st.kind === 'remove-appx');
  if (appxStep && appxStep.selected !== false) {
    onEvent({ kind: 'phase', phase: 'package' });
    const res = await runJson('remove-appx.ps1', ['-Package', appxStep.package], { timeout: 300000 });
    const ok = !!(res && res.ok);
    if (ok) result.counts.deleted++;
    push({ kind: 'appx', ok, package: appxStep.package, message: (res && (res.message || res.error)) || '' });
    if (!ok) result.counts.failed++;
  }

  const pathStep = stepOf('paths', 'delete-path');
  if (selected(pathStep)) {
    onEvent({ kind: 'phase', phase: 'files' });
    const useQuarantine = plan.options.quarantine !== false;
    if (useQuarantine) result.quarantineBatch = quarantine.newBatchId();
    for (const item of pathStep.items) {
      if (item.selected === false) continue;
      if (aborted()) { result.aborted = true; break; }
      if (!files.exists(item.path)) { push({ kind: 'path', path: item.path, status: 'missing' }); continue; }
      let done = false;
      if (useQuarantine) {
        const q = await quarantine.quarantineItem(item.path, result.quarantineBatch, plan.app.name);
        if (q.ok) {
          result.counts.quarantined++;
          result.bytesFreed += item.bytes || 0;
          push({ kind: 'path', path: item.path, status: 'quarantined', bytes: item.bytes, dest: q.dest });
          done = true;
        }
      }
      if (!done) {
        const r = await files.removePath(item.path, {
          selfDir: ctx.selfDir,
          quarantineDir: paths.quarantine,
          confirmed: plan.options.confirmRisky === true,
          stopHolders: plan.options.stopProcesses !== false,
          deferToReboot: plan.options.deferToReboot !== false,
          // The plan measured these; the executor must not walk the tree again.
          bytesHint: item.bytes || 0,
          filesHint: item.files || 0,
          isAdmin: ctx.isAdmin !== false,
          hasHolders: item.hasHolders === true,
          shouldAbort: aborted,
          onEvent
        });
        if (r.status === 'deleted') { result.counts.deleted++; result.bytesFreed += item.bytes || 0; }
        else if (r.status === 'pending-reboot') { result.counts.pending++; result.rebootRequired = true; result.pendingReboot.push(...(r.pendingFiles || [])); }
        else if (r.status === 'refused' || r.status === 'needs-confirmation' || r.status === 'invalid') result.counts.refused++;
        else result.counts.failed++;
        push({ kind: 'path', path: item.path, status: r.status, bytes: item.bytes, reason: r.reason || '', blocked: r.blockedProcesses || [] });
      }
    }
  }

  if (selected(regStep)) {
    onEvent({ kind: 'phase', phase: 'registry' });
    for (const item of regStep.items) {
      if (item.selected === false) continue;
      if (aborted()) { result.aborted = true; break; }
      if (plan.options.registryBackup !== false) {
        const b = result.registryBackups.find((x) => x.key === item.key);
        if (!b || !b.ok) {
          push({ kind: 'registry', key: item.key, status: 'kept-no-backup', reason: 'the .reg backup failed, so the key was left alone' });
          continue;
        }
      }
      const r = await registry.deleteKey(item.key, item.view || 'auto', { confirmed: plan.options.confirmRisky === true });
      if (r.status === 'deleted') result.counts.keys++;
      push({ kind: 'registry', key: item.key, status: r.status, reason: r.reason || r.error || '', attempts: r.attempts || [] });
    }
  }

  const svcStep = stepOf('services', 'delete-service');
  if (selected(svcStep)) {
    onEvent({ kind: 'phase', phase: 'services' });
    for (const s of svcStep.items) {
      if (s.selected === false) continue;
      await runExe('sc.exe', ['stop', s.name], { timeout: 60000 });
      const del = await runExe('sc.exe', ['delete', s.name], { timeout: 60000 });
      const ok = del.code === 0;
      if (ok) result.counts.services++;
      push({ kind: 'service', name: s.name, ok, output: String(del.out || '').trim() });
    }
  }

  const taskStep = stepOf('tasks', 'delete-task');
  if (selected(taskStep)) {
    onEvent({ kind: 'phase', phase: 'tasks' });
    for (const t of taskStep.items) {
      if (t.selected === false) continue;
      const full = (t.path.endsWith('\\') ? t.path : t.path + '\\') + t.name;
      const del = await runExe('schtasks.exe', ['/Delete', '/TN', full, '/F'], { timeout: 60000 });
      const ok = del.code === 0;
      if (ok) result.counts.tasks++;
      push({ kind: 'task', name: full, ok, output: String(del.out || '').trim() });
    }
  }

  const startStep = stepOf('startup', 'delete-startup');
  if (selected(startStep)) {
    onEvent({ kind: 'phase', phase: 'startup' });
    for (const s of startStep.items) {
      if (s.selected === false) continue;
      let ok = false;
      if (s.kind === 'startup-folder') {
        const r = await files.removePath(s.command, { selfDir: ctx.selfDir });
        ok = r.status === 'deleted' || r.status === 'missing';
      } else {
        const del = await runExe('reg.exe', ['delete', s.key, '/v', s.name, '/f'], { timeout: 30000 });
        ok = del.code === 0;
      }
      if (ok) result.counts.startup++;
      push({ kind: 'startup', name: s.name, ok });
    }
  }

  const shortStep = stepOf('shortcuts', 'delete-shortcut');
  if (selected(shortStep)) {
    onEvent({ kind: 'phase', phase: 'shortcuts' });
    for (const s of shortStep.items) {
      if (s.selected === false) continue;
      const r = await files.removePath(s.path, { selfDir: ctx.selfDir });
      const ok = r.status === 'deleted' || r.status === 'missing';
      if (ok) result.counts.shortcuts++;
      push({ kind: 'shortcut', path: s.path, ok });
    }
  }

  if (result.pendingReboot.length) {
    onEvent({ kind: 'phase', phase: 'pending' });
    paths.ensure();
    const manifestFile = path.join(paths.base, 'pending-' + quarantine.newBatchId() + '.json');
    const runOnce = `"${process.execPath}" --cleanup-pending "${manifestFile}"`;
    require('fs').writeFileSync(manifestFile, JSON.stringify({ files: result.pendingReboot, runOnce }, null, 2), 'utf8');
    const asked = result.pendingReboot.length;
    const res = await runJson('pending-delete.ps1', ['-ManifestPath', manifestFile], { timeout: 60000 });
    const registered = Math.max(0, Number((res && res.registered) || 0));
    // The count comes from the queue the script actually wrote, never from what we asked it
    // to write. Anything it could not queue is reported as failed, not as "after restart".
    result.counts.pending = registered;
    if (registered < asked) {
      result.counts.failed += (asked - registered);
      result.pendingNote = 'Only ' + registered + ' of ' + asked + ' files could be queued for the next restart'
        + ((res && res.error) ? ': ' + res.error : '.');
      result.pendingReboot = result.pendingReboot.slice(0, registered);
    }
    push({ kind: 'pending', asked, registered, runOnce: !!(res && res.runOnce), error: (res && res.error) || '' });
  }

  onEvent({ kind: 'phase', phase: 'verify' });
  try {
    result.verification = await verify.verifyPlan(plan, result);
  } catch (e) {
    result.verification = [];
    push({ kind: 'verify', ok: false, message: String(e && e.message) });
  }
  const stillThere = (result.verification || []).filter((v) => v.state === 'still present').length;
  if (stillThere) {
    result.counts.failed += stillThere;
    push({ kind: 'verify', ok: false, message: stillThere + ' item(s) are still present after removal' });
  }

  result.finishedAt = new Date().toISOString();
  result.durationMs = Date.now() - started;
  onEvent({ kind: 'done', result });
  return result;
}

/**
 * The executor always leaves the machine's restore-point frequency as it found it, however
 * it ends: finished, blocked by the uninstaller, stopped by the user, or thrown. The early
 * returns used to skip this, which left the 24-hour limit at 0 after a blocked run.
 */
async function executePlan(plan, ctx = {}, onEvent = () => {}) {
  try {
    return await executeInner(plan, ctx, onEvent);
  } finally {
    if (plan && plan.options && plan.options.restorePoint && !plan.options.skipRestorePoint) {
      try { await restore.restoreFrequency(); } catch (_) {}
    }
  }
}

module.exports = { executePlan, runExe };
