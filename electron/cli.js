'use strict';
/**
 * POOF without a window.
 *
 *   POOF.exe --cli list [--json]
 *   POOF.exe --cli scan "glass" [--json]
 *   POOF.exe --cli plan "GlassWire" [--json]
 *   POOF.exe --cli remove "GlassWire" [--dry-run] [--json]
 *   POOF.exe --cli leftovers "GlassWire" [--json]
 *   POOF.exe --cli pending [--clear] [--json]
 *   POOF.exe --cli update [--json]
 *
 * It runs the same plan builder and the same executor as the window. It is not a second
 * implementation, so a removal from the command line verifies itself the same way.
 */
const fs = require('fs');

const HELP = `POOF 4.2 - command line

  poof --cli list                       installed programs, one per line
  poof --cli scan <text>                programs whose name matches
  poof --cli plan <name>                build the removal plan, change nothing
  poof --cli remove <name> [--dry-run]  remove it (dry-run builds and reports only)
  poof --cli leftovers <name>           what a program left behind
  poof --cli pending [--clear]          what Windows will do at the next restart
  poof --cli update                     is there a newer release
  poof --cli restore-points             the points POOF made

  --json        machine readable output
  --yes         do not ask for confirmation (remove only)
  --help        this text

Exit codes: 0 done, 1 failed, 2 usage, 3 needs admin, 4 nothing matched.`;

function out(obj, asJson) {
  if (asJson) process.stdout.write(JSON.stringify(obj, null, 2) + '\n');
  else process.stdout.write((typeof obj === 'string' ? obj : JSON.stringify(obj)) + '\n');
}

function findApps(apps, query) {
  const q = String(query || '').toLowerCase().trim();
  if (!q) return [];
  const exact = apps.filter((a) => String(a.name).toLowerCase() === q);
  if (exact.length) return exact;
  const starts = apps.filter((a) => String(a.name).toLowerCase().startsWith(q));
  if (starts.length) return starts;
  return apps.filter((a) => String(a.name).toLowerCase().includes(q));
}

async function run(argv) {
  const args = argv.slice();
  const asJson = args.includes('--json');
  const dryRun = args.includes('--dry-run');
  const yes = args.includes('--yes');
  const positional = args.filter((a) => !a.startsWith('--'));
  const cmd = positional[0] || 'help';

  if (cmd === 'help' || args.includes('--help')) { process.stdout.write(HELP + '\n'); return 0; }

  const scanner = require('../core/scanner');
  const planLib = require('../core/plan');
  const execute = require('../core/execute');
  const leftovers = require('../core/leftovers');
  const pending = require('../core/pending');
  const restore = require('../core/restore');
  const update = require('../core/update');

  const needApps = ['list', 'scan', 'plan', 'remove', 'leftovers'];
  let apps = [];
  if (needApps.includes(cmd)) {
    const res = await scanner.scanApps();
    apps = res.apps || [];
    if (res.error) { out({ ok: false, error: res.error }, asJson); return 1; }
  }

  if (cmd === 'list') {
    if (asJson) { out({ ok: true, count: apps.length, apps: apps.map(slim) }, true); return 0; }
    for (const a of apps) process.stdout.write([a.name, a.version || '', a.publisher || '', a.sizeBytes ? String(a.sizeBytes) : ''].join('\t') + '\n');
    return 0;
  }

  if (cmd === 'scan') {
    const hits = findApps(apps, positional[1]);
    if (asJson) { out({ ok: true, count: hits.length, apps: hits.map(slim) }, true); return hits.length ? 0 : 4; }
    if (!hits.length) { process.stdout.write('nothing matched\n'); return 4; }
    for (const a of hits) process.stdout.write(a.name + (a.version ? ' ' + a.version : '') + '\n');
    return 0;
  }

  if (cmd === 'plan' || cmd === 'remove') {
    const hits = findApps(apps, positional[1]);
    if (!hits.length) { out({ ok: false, error: 'nothing matched "' + (positional[1] || '') + '"' }, asJson); return 4; }
    if (hits.length > 1 && !asJson) {
      process.stdout.write('more than one program matches:\n');
      for (const a of hits) process.stdout.write('  ' + a.name + '\n');
      process.stdout.write('run it again with the exact name\n');
      return 2;
    }
    const app = hits[0];
    const scan = await leftovers.scanAll(app);
    const plan = planLib.buildPlan(app, scan, {});
    if (cmd === 'plan' || dryRun) {
      out({ ok: true, dryRun: true, app: slim(app), plan }, asJson);
      return 0;
    }
    if (!yes) {
      const steps = plan.steps.reduce((n, s) => n + ((s.items && s.items.length) || 1), 0);
      process.stdout.write('about to remove ' + app.name + ': ' + steps + ' items\nrun again with --yes to do it\n');
      return 2;
    }
    const report = require('../core/report');
    const result = await execute.executePlan(plan, { selfDir: require('path').join(__dirname, '..'), isAdmin: true, apps: apps.map((a) => ({ name: a.name, installLocation: a.installLocation })) }, () => {});
    const rep = report.writeReport(result, plan);
    result.report = rep;
    out({ ok: true, app: slim(app), counts: result.counts, bytesFreed: result.bytesFreed, verification: result.verification, report: rep }, asJson);
    const left = (result.verification || []).filter((v) => v.state === 'still present').length;
    return left ? 1 : 0;
  }

  if (cmd === 'leftovers') {
    const hits = findApps(apps, positional[1]);
    if (!hits.length) { out({ ok: false, error: 'nothing matched' }, asJson); return 4; }
    const scan = await leftovers.scanAll(hits[0]);
    out({ ok: true, app: slim(hits[0]), scan }, asJson);
    return 0;
  }

  if (cmd === 'pending') {
    if (args.includes('--clear')) {
      const r = await pending.clear([]);
      out(r, asJson);
      return r.ok ? 0 : 1;
    }
    const r = await pending.list();
    if (asJson) { out(r, true); return 0; }
    if (!r.count) { process.stdout.write('nothing is waiting for a restart\n'); return 0; }
    for (const it of r.items) process.stdout.write(it.operation + '\t' + it.path + '\n');
    return 0;
  }

  if (cmd === 'update') {
    const r = await update.check({ force: true });
    out(r, asJson);
    return 0;
  }

  if (cmd === 'restore-points') {
    const r = await restore.points();
    if (asJson) { out(r, true); return 0; }
    if (!r.points.length) { process.stdout.write('POOF has not made any\n'); return 0; }
    for (const p of r.points) process.stdout.write(p.sequence + '\t' + p.description + '\t' + p.created + '\n');
    return 0;
  }

  process.stdout.write(HELP + '\n');
  return 2;
}

function slim(a) {
  return {
    id: a.id, name: a.name, version: a.version || '', publisher: a.publisher || '',
    installLocation: a.installLocation || '', sizeBytes: a.sizeBytes || 0, sizeSource: a.sizeSource || '',
    scope: a.scope || '', keyPath: a.keyPath || '', isStore: !!a.isStore
  };
}

/** Called from main before any window exists. Returns true when it handled the process. */
function maybeRun(argv) {
  const i = argv.indexOf('--cli');
  if (i === -1) return false;
  const rest = argv.slice(i + 1);
  run(rest)
    .then((code) => { process.exitCode = code; setImmediate(() => process.exit(code)); })
    .catch((e) => {
      process.stderr.write('poof: ' + String((e && e.message) || e) + '\n');
      process.exitCode = 1;
      setImmediate(() => process.exit(1));
    });
  return true;
}

module.exports = { run, maybeRun, findApps, HELP };
