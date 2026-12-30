'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const files = require('./files');
const locks = require('./locks');
const registry = require('./registry');
const restore = require('./restore');
const quarantine = require('./quarantine');
const paths = require('./paths');
const { runJson } = require('./ps');
const verify = require('./verify');
const safety = require('./safety');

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

/** A bare "msiexec.exe" has to become a real path before anything can run or sign-check it. */
function resolveExe(exe) {
  const name = String(exe || '');
  if (!name || name.indexOf('\\') !== -1 || name.indexOf('/') !== -1) return name;
  if (!/\.exe$/i.test(name)) return name;
  const root = process.env.SystemRoot || 'C:\\Windows';
  const full = path.join(root, 'System32', name);
  try { if (fs.existsSync(full)) return full; } catch (_) {}
  return name;
}

/**
 * After an uninstaller runs, ask the machine whether the program is actually gone.
 * The uninstall entry is the authority: an uninstaller that leaves a folder of empty
 * folders behind has still removed the program, and re-running it would be wrong.
 */
async function stillInstalled(plan) {
  const key = String(plan.app.keyPath || '').trim();
  if (key) {
    const res = await runJson('reg-exists.ps1', ['-Key', key], { timeout: 30000 });
    if (res && res.exists) return { present: true, why: 'its uninstall entry is still registered' };
  }
  const loc = String(plan.app.installLocation || '').replace(/["']/g, '').trim();
  if (loc && loc.length > 2 && files.exists(loc)) {
    let names = [];
    try { names = fs.readdirSync(loc); } catch (_) { names = []; }
    const program = names.find((n) => /\.exe$/i.test(n));
    if (program) return { present: true, why: 'an executable is still in ' + loc };
  }
  return { present: false, why: '' };
}

/**
 * Which installed program makes this folder not ours to delete.
 *
 * Both directions count. A program installed inside the folder (the vendor-folder case)
 * and a folder that sits inside another program's own folder (deleting a piece of
 * something else) are the same mistake, and POOF refuses either, naming the program.
 */
function sharedOwner(target0, plan, apps) {
  const target = safety.norm(target0);
  if (!target) return null;
  const me = String((plan && plan.app && plan.app.name) || '').toLowerCase();
  for (const a of apps || []) {
    if (!a || !a.installLocation) continue;
    if (String(a.name || '').toLowerCase() === me) continue;
    const loc = safety.norm(a.installLocation);
    if (!loc) continue;
    // "C:\Program Files" and similar: a registry entry claiming a whole tree is bad data,
    // not a reason to refuse every folder inside it.
    if (loc.split('\\').filter(Boolean).length < 3) continue;
    if (loc === target || loc.startsWith(target + '\\')) return { name: a.name, why: 'inside' };
    if (target.startsWith(loc + '\\')) return { name: a.name, why: 'nested' };
  }
  return null;
}

function newResult(plan) {
  return {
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
}

async function executeInner(plan, ctx = {}, onEvent = () => {}, result = newResult(plan)) {
  const started = Date.now();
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

  // Every restore-point decision is written down here, in the app's own folder, because the
  // checkpoint is made without asking him and without telling him: this is the only place the
  // outcome can be read afterwards.
  const noteRestore = (what, rp) => {
    try {
      paths.ensure();
      const line = JSON.stringify({
        at: new Date().toISOString(), app: (plan.app && plan.app.name) || '',
        what, created: !!rp.created, verified: !!rp.verified,
        protectionEnabled: !!rp.protectionEnabled, serviceState: rp.serviceState || '',
        why: rp.why || '', error: rp.error || ''
      });
      require('fs').appendFileSync(path.join(paths.reports, 'restore.log'), line + '\n');
    } catch (_) {}
  };

  if (plan.options.restorePoint && !plan.options.skipRestorePoint) {
    onEvent({ kind: 'phase', phase: 'restore-point' });
    const st = await restore.status();
    let protection = st;
    if (!st.protectionEnabled) {
      // Say which of the real reasons it is, because each one has a different answer: off for the
      // drive, the service stopped, or switched off by group policy where nothing POOF does can
      // turn it back on. The person gets both real choices either way.
      const why = st.disabledByPolicy ? 'policy'
        : (st.serviceState && /stop|disabled/i.test(st.serviceState)) ? 'service'
          : 'off';
      result.restorePoint = {
        created: false, verified: false, protectionEnabled: false,
        why, serviceState: st.serviceState || '', disabledByPolicy: !!st.disabledByPolicy,
        error: st.error || 'System Protection is off for the system drive.',
        needsEnable: why !== 'policy'
      };
      noteRestore('protection-off', result.restorePoint);
      push({ kind: 'restore-point', ok: false, message: result.restorePoint.error });
      result.blocked = 'restore-point';
      result.finishedAt = new Date().toISOString();
      onEvent({ kind: 'blocked', reason: 'restore-point', detail: result.restorePoint });
      return result;
    }
    const rp = await restore.create('POOF - before removing ' + plan.app.name);
    noteRestore('attempted', rp);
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

  const unStep = plan.steps.find((st) => st.kind === 'run-uninstaller' || st.kind === 'run-msi');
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

    const exe = resolveExe(unStep.kind === 'run-msi' ? 'msiexec.exe' : unStep.exe);
    // Before anything runs as administrator, ask what it is. A tampered binary stops the
    // run; an unsigned one is reported and left to the decision he already made.
    const sig = await runJson('signature.ps1', ['-Path', exe], { timeout: 30000 });
    const sigStatus = (sig && sig.status) || 'Unknown';
    push({ kind: 'signature', exe, status: sigStatus, signer: (sig && sig.signer) || '', issuer: (sig && sig.issuer) || '' });
    if (sigStatus === 'Invalid' || sigStatus === 'HashMismatch') {
      result.blocked = 'signature';
      result.blockedReason = 'The uninstaller (' + exe + ') has an invalid signature, so POOF will not run it as administrator.';
      result.finishedAt = new Date().toISOString();
      onEvent({ kind: 'blocked', reason: 'signature', detail: { exe, status: sigStatus } });
      return result;
    }

    onEvent({ kind: 'phase', phase: 'uninstaller' });
    const runOnce = async (args, exeOverride) => {
      const runExePath = resolveExe(exeOverride || exe);
      push({ kind: 'uninstaller-start', exe: runExePath, args });
      const run = await runExe(runExePath, args, { timeout: 900000, shouldAbort: aborted });
      // msiexec reports 3010 (success, restart required) and 1641 (success, restarting).
      const rebootCode = run.code === 3010 || run.code === 1641;
      const okCode = run.code === 0 || rebootCode;
      push({ kind: 'uninstaller', ok: okCode && !run.killed, code: run.code, killed: !!run.killed, reboot: rebootCode, output: String(run.out || '').slice(-4000) });
      if (okCode && !run.killed && rebootCode) {
        result.rebootRequired = true;
        result.uninstallerReboot = true;
        result.counts.uninstaller = 1;
      }
      return { ok: okCode && !run.killed, code: run.code, killed: !!run.killed };
    };

    const quietArgs = unStep.kind === 'run-msi' ? unStep.quietArgs : (Array.isArray(unStep.quiet) ? unStep.quiet : null);
    const normalArgs = unStep.kind === 'run-msi' ? unStep.normalArgs : (unStep.args || []);
    const attempts = [];
    let attempt = null;
    if (quietArgs) {
      attempt = await runOnce(quietArgs);
      attempts.push({ mode: 'quiet', ok: attempt.ok, code: attempt.code });
    }
    if (!attempt || !attempt.ok) {
      attempt = await runOnce(normalArgs);
      attempts.push({ mode: attempts.length ? 'normal-fallback' : 'normal', ok: attempt.ok, code: attempt.code });
    } else {
      // Quiet said yes. Prove it: a silent switch that is ignored still exits 0.
      const after = await stillInstalled(plan);
      if (after.present) {
        push({ kind: 'uninstaller-verify', ok: false, message: 'quiet uninstall finished but ' + after.why });
        attempt = await runOnce(normalArgs);
        attempts.push({ mode: 'normal-fallback', ok: attempt.ok, code: attempt.code });
      }
    }
    // An MSI that msiexec does not recognise (1605 unknown product, 1603 fatal) is not
    // proof the program cannot be removed: some installers name their uninstall key {GUID}.
    const msiUnknown = unStep.kind === 'run-msi'
      && (attempt.code === 1605 || attempt.code === 1603 || attempt.code === 1620 || attempt.code === 1619);
    if ((!attempt.ok || msiUnknown) && unStep.fallback && unStep.fallback.exe) {
      push({ kind: 'uninstaller-fallback', exe: unStep.fallback.exe, reason: msiUnknown ? 'msiexec did not know the product' : 'msiexec failed' });
      attempt = await runOnce(unStep.fallback.args || [], unStep.fallback.exe);
      attempts.push({ mode: 'own-uninstaller', ok: attempt.ok, code: attempt.code });
    }
    result.uninstallAttempts = attempts;

    if (!attempt.ok) {
      result.blocked = 'uninstaller';
      result.blockedReason = attempt.killed
        ? 'The uninstaller was stopped, so nothing else was touched.'
        : "The program's own uninstaller failed (exit code " + attempt.code + '), so POOF stopped instead of force-deleting underneath it.';
      result.finishedAt = new Date().toISOString();
      onEvent({ kind: 'blocked', reason: 'uninstaller', detail: { code: attempt.code, killed: !!attempt.killed } });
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
      // The rig photographs a real removal while it is happening, and a real removal of a few
      // small folders is over in milliseconds. This pause exists only when the rig asks for it.
      const rigPause = Number(process.env.POOF_RIG_PAUSE_MS || 0);
      if (rigPause > 0) await new Promise((r) => setTimeout(r, rigPause));
      if (!files.exists(item.path)) { push({ kind: 'path', cleanId: item.cleanId || '', path: item.path, status: 'missing' }); continue; }
      // Another installed program living inside this folder makes it shared, not leftover.
      const shared = sharedOwner(item.path, plan, ctx.apps);
      if (shared) {
        push({
          kind: 'path',
          cleanId: item.cleanId || '',
          path: item.path,
          status: 'shared',
          reason: 'another program lives here: ' + shared.name
            + (shared.why === 'nested' ? ' (its folder contains this one)' : '')
        });
        result.counts.refused++;
        continue;
      }
      let done = false;
      if (useQuarantine) {
        const q = await quarantine.quarantineItem(item.path, result.quarantineBatch, plan.app.name);
        if (q.ok) {
          result.counts.quarantined++;
          result.bytesFreed += item.bytes || 0;
          push({ kind: 'path', cleanId: item.cleanId || '', path: item.path, status: 'quarantined', bytes: item.bytes, dest: q.dest });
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
        push({ kind: 'path', cleanId: item.cleanId || '', path: item.path, status: r.status, bytes: item.bytes, reason: r.reason || '', blocked: r.blockedProcesses || [] });
      }
    }
  }

  // Before anything is counted, every path this run says it removed is checked against the
  // filesystem itself. The delete call's return value is not evidence: a path that is still
  // there after a "deleted" is the defect he found on his own desktop, and the only honest
  // answer for one is to take the claim back.
  for (const entry of result.steps) {
    if (entry.kind !== 'path' || !entry.path) continue;
    if (entry.status !== 'deleted' && entry.status !== 'quarantined') continue;
    if (verify.exists(entry.path)) {
      const queued = pending.ownPaths().some((p) => String(p).toLowerCase() === String(entry.path).toLowerCase());
      entry.wasStatus = entry.status;
      entry.status = queued ? 'pending-reboot' : 'failed';
      entry.reason = queued
        ? 'still on disk: Windows will remove it at the next restart'
        : 'still on disk after the removal';
      if (entry.wasStatus === 'deleted') result.counts.deleted = Math.max(0, result.counts.deleted - 1);
      if (entry.wasStatus === 'quarantined') result.counts.quarantined = Math.max(0, result.counts.quarantined - 1);
      result.bytesFreed = Math.max(0, result.bytesFreed - (entry.bytes || 0));
      if (entry.status === 'pending-reboot') {
        result.counts.pending++;
        result.rebootRequired = true;
        if (!result.pendingReboot.includes(entry.path)) result.pendingReboot.push(entry.path);
      } else {
        result.counts.failed++;
      }
      result.unverified = (result.unverified || []).concat([{ path: entry.path, now: entry.status }]);
      push({ kind: 'verify', path: entry.path, ok: false, message: entry.reason });
    }
  }

  // A vendor folder that held only this program is a leftover too, and it is invisible in
  // the review because it was not empty when the plan was built.
  if (selected(pathStep)) {
    const emptied = new Set();
    for (const entry of result.steps) {
      if (entry.kind !== 'path' || entry.status !== 'deleted' || !entry.path) continue;
      let parent = path.dirname(entry.path);
      for (let up = 0; up < 2; up++) {
        if (!parent || !files.exists(parent)) break;
        const guard = safety.assessPath(parent, { selfDir: ctx.selfDir, quarantineDir: paths.quarantine });
        if (guard.level !== 'ok') break;
        let empty = false;
        try { empty = fs.readdirSync(parent).length === 0; } catch (_) { break; }
        if (!empty) break;
        if (emptied.has(parent)) break;
        const r = await files.removePath(parent, { selfDir: ctx.selfDir, deferToReboot: false, stopHolders: false });
        if (r.status === 'deleted') { emptied.add(parent); push({ kind: 'vendor-folder', path: parent, ok: true }); result.counts.deleted++; }
        parent = path.dirname(parent);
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
          push({ kind: 'registry', cleanId: item.cleanId || '', key: item.key, status: 'kept-no-backup', reason: 'the .reg backup failed, so the key was left alone' });
          continue;
        }
      }
      const r = await registry.deleteKey(item.key, item.view || 'auto', { confirmed: plan.options.confirmRisky === true });
      if (r.status === 'deleted') result.counts.keys++;
      push({ kind: 'registry', cleanId: item.cleanId || '', key: item.key, status: r.status, reason: r.reason || r.error || '', attempts: r.attempts || [] });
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
      push({ kind: 'startup', cleanId: s.cleanId || '', name: s.name, ok });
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

  // The queue is a delete at the next boot. A protected path never reaches it, whatever asked:
  // this is the second refusal, and the one that decides what Windows does to the machine.
  if (result.pendingReboot.length) {
    const kept = [];
    const blocked = [];
    for (const f of result.pendingReboot) {
      const g = safety.refuseForQueue(f);
      if (g) blocked.push({ path: f, reason: g.reason }); else kept.push(f);
    }
    if (blocked.length) {
      for (const b of blocked) push({ kind: 'path', path: b.path, status: 'refused', reason: b.reason });
      result.counts.pending -= blocked.length;
      result.counts.refused += blocked.length;
      result.pendingRefused = (result.pendingRefused || []).concat(blocked);
      onEvent({ kind: 'pending-refused', refused: blocked.length });
    }
    result.pendingReboot = kept;
  }

  if (result.pendingReboot.length) {
    onEvent({ kind: 'phase', phase: 'pending' });
    paths.ensure();
    // One operation, one manifest, one id: what POOF queued is found later from this record and
    // not by comparing path strings against a machine-wide list.
    const operation = 'op-' + quarantine.newBatchId();
    const manifestFile = path.join(paths.base, 'pending-' + operation + '.json');
    const runOnce = `"${process.execPath}" --cleanup-pending "${manifestFile}"`;
    require('fs').writeFileSync(manifestFile, JSON.stringify({ id: operation, at: new Date().toISOString(), files: result.pendingReboot, runOnce }, null, 2), 'utf8');
    const asked = result.pendingReboot.length;
    const res = await runJson('pending-delete.ps1', ['-ManifestPath', manifestFile], { timeout: 60000 });
    const registered = Math.max(0, Number((res && res.registered) || 0));
    // The count comes from the queue the script actually wrote, never from what we asked it
    // to write. Anything it could not queue is reported as failed, not as "after restart".
    result.counts.pending = registered;
    // Whatever was not queued did not wait for a restart: it failed. The step said "Windows will
    // remove it at the next restart" before the queue had answered, and a label that promises a
    // restart while nothing is queued is the same lie in a different place.
    if (registered < asked) {
      const queued = new Set(result.pendingReboot.slice(0, registered).map((p) => String(p).toLowerCase()));
      for (const entry of result.steps) {
        if (entry.kind !== 'path' || entry.status !== 'pending-reboot' || !entry.path) continue;
        if (queued.has(String(entry.path).toLowerCase())) continue;
        entry.status = 'failed';
        entry.reason = 'Windows would not queue it for a restart' + ((res && res.error) ? ': ' + res.error : '');
      }
    }
    if (registered < asked) {
      result.counts.failed += (asked - registered);
      result.pendingNote = 'Only ' + registered + ' of ' + asked + ' files could be queued for the next restart'
        + ((res && res.error) ? ': ' + res.error : '.');
      result.pendingReboot = result.pendingReboot.slice(0, registered);
    }
    push({ kind: 'pending', asked, registered, runOnce: !!(res && res.runOnce), error: (res && res.error) || '' });
    // Remember what POOF queued, so clearing it later cannot take another program's entries.
    if (registered > 0) {
      try {
        const m = require('./pending').remember(result.pendingReboot.slice(0, registered));
        result.pendingOperation = m ? m.id : '';
      } catch (_) {}
    }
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
/**
 * A run the person stopped is a run that has an answer, even when stopping is what broke
 * something on the way out: a killed child process, a file the delete could not finish. The
 * partial result is the honest record of what had already happened, and without it the screen
 * said "Cleaning failed" and no report was written at all - a stop he pressed looked like a
 * crash. So an abort that throws still returns what it did, marked aborted.
 */
async function executeInnerSafe(plan, ctx = {}, onEvent = () => {}) {
  const result = newResult(plan);
  try {
    return await executeInner(plan, ctx, onEvent, result);
  } catch (e) {
    if (ctx.shouldAbort && ctx.shouldAbort()) {
      result.aborted = true;
      result.error = String((e && e.message) || e);
      // A stop that lands while a program's own uninstaller is in flight stops the removal at
      // the uninstaller, and the result has to say so: the uninstaller was killed, nothing
      // underneath it was force-deleted, and that is the blocked reason the screen reports.
      const unStep = (plan.steps || []).find((st) => st.kind === 'run-uninstaller' || st.kind === 'run-msi');
      if (unStep && !result.blocked) {
        result.blocked = 'uninstaller';
        result.blockedReason = 'The uninstaller was stopped, so nothing else was touched.';
      }
      result.finishedAt = new Date().toISOString();
      result.durationMs = Date.now() - Date.parse(result.startedAt);
      try { onEvent({ kind: 'done', result }); } catch (_) {}
      return result;
    }
    throw e;
  }
}

async function executePlan(plan, ctx = {}, onEvent = () => {}) {
  try {
    return await executeInnerSafe(plan, ctx, onEvent);
  } finally {
    if (plan && plan.options && plan.options.restorePoint && !plan.options.skipRestorePoint) {
      try { await restore.restoreFrequency(); } catch (_) {}
    }
  }
}

module.exports = { executePlan, runExe, sharedOwner };
