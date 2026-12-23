'use strict';
/**
 * End to end: a plan and a real removal, through the same code the window calls.
 *
 * Every other test stops at the edge of the machine. This one does not: it builds a folder on
 * disk, plans its removal with the plan builder, runs the executor, and then checks the three
 * things a person actually cares about - the files are gone, the report says so, and every row
 * the executor reported can be matched to a row the screen keyed.
 *
 * It needs Windows: the executor calls PowerShell and the registry.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { buildPlan } = require('../core/plan');
const { executePlan } = require('../core/execute');
const { writeReport } = require('../core/report');

test('clean: a planned folder is really removed, the report says so, and every id matches a row', { skip: process.platform !== 'win32' && 'needs Windows: the executor calls PowerShell and the registry' }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-e2e-'));
  const appDir = path.join(root, 'Demo App');
  fs.mkdirSync(path.join(appDir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(appDir, 'demo.exe'), 'x');
  fs.writeFileSync(path.join(appDir, 'sub', 'data.bin'), Buffer.alloc(2048));

  const app = {
    id: 'demo', name: 'POOF E2E Demo', version: '1.0.0', publisher: 'Test Publisher',
    installLocation: appDir, keyPath: '', uninstallString: ''
  };
  const scan = { paths: [{ path: appDir, reason: 'install' }], keys: [], services: [], tasks: [], startup: [], shortcuts: [] };
  const plan = buildPlan(app, scan, { selfDir: path.join(__dirname, '..'), quarantineDir: path.join(root, 'q') });
  plan.options.restorePoint = false;
  plan.options.quarantine = false;
  plan.options.confirmRisky = false;

  const pathItems = plan.steps.flatMap((s) => s.items || []).filter((i) => i.path);
  assert.ok(pathItems.length >= 1, 'the plan carries the folder');
  const plannedIds = new Set(plan.steps.flatMap((s) => s.items || []).map((i) => i.cleanId).filter(Boolean));
  assert.ok(plannedIds.size >= 1, 'every planned row has a clean id');

  const result = await executePlan(plan, { selfDir: path.join(__dirname, '..'), isAdmin: true, apps: [], shouldAbort: () => false }, () => {});
  assert.strictEqual(fs.existsSync(appDir), false, 'the folder is gone from disk');
  assert.ok((result.counts.deleted + result.counts.quarantined) >= 1, 'the executor counted it as removed');
  assert.strictEqual(result.counts.failed, 0, 'nothing failed');

  const rep = writeReport(result, plan);
  const saved = JSON.parse(fs.readFileSync(rep.json, 'utf8'));
  const statuses = (saved.result.steps || []).map((s) => s.status);
  assert.ok(statuses.some((s) => s === 'deleted' || s === 'quarantined'), 'the report says it was removed: ' + statuses.join(','));
  assert.ok((saved.result.verification || []).length >= 1, 'the report says what is there now');

  for (const step of saved.result.steps || []) {
    if (!step.cleanId) continue;
    assert.ok(plannedIds.has(step.cleanId), 'the executor reported a row the screen knows: ' + step.cleanId);
  }
});
