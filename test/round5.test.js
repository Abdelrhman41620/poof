'use strict';
/**
 * The pieces this round added: the drive list, the cloud folders Sweep must not walk, the
 * request counter and the run log. No Electron, no Windows, no admin.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-r5-'));
process.env.LOCALAPPDATA = root;

const { readDrives } = require('../core/sweep');
const cloud = require('../core/cloud');
const netcount = require('../core/netcount');
const runlog = require('../core/runlog');
const paths = require('../core/paths');

test('drives: several come back as a list, one comes back as an object, none says so', () => {
  const many = readDrives([
    { letter: 'C:', label: 'System', size: 100, free: 40, system: true },
    { letter: 'D:', label: 'Games', size: 200, free: 90, system: false },
    { letter: 'E:', label: 'Backup', size: 300, free: 10, system: false }
  ]);
  assert.deepStrictEqual(many.map((d) => d.letter), ['C:', 'D:', 'E:']);

  // ConvertTo-Json on a single volume hands back an object, and that used to be thrown away.
  const one = readDrives({ letter: 'D:', label: 'Games', size: 200, free: 90, system: false });
  assert.deepStrictEqual(one.map((d) => d.letter), ['D:']);

  assert.deepStrictEqual(readDrives([]), []);
  assert.deepStrictEqual(readDrives(null), []);
  assert.deepStrictEqual(readDrives({ __error: 'boom' }), []);
  assert.deepStrictEqual(readDrives([{ letter: 'a:' }, { letter: 'C:' }]).map((d) => d.letter), ['C:']);
});

test('cloud: a folder whose files may live in the cloud is recognised, and so is anything inside it', async () => {
  process.env.OneDrive = 'C:\\Users\\Abdelrhman\\OneDrive';
  cloud.reset();
  const roots = await cloud.list();
  assert.ok(roots.length >= 1, 'the OneDrive root is there');
  assert.strictEqual(cloud.isCloud('C:\\Users\\Abdelrhman\\OneDrive', roots), true);
  assert.strictEqual(cloud.isCloud('C:\\Users\\Abdelrhman\\OneDrive\\Documents\\cv.docx', roots), true);
  assert.strictEqual(cloud.isCloud('C:\\Users\\Abdelrhman\\OneDriveBackup\\x', roots), false, 'a name that only starts the same is not inside it');
  assert.strictEqual(cloud.isCloud('C:\\Program Files\\GlassWire', roots), false);
  delete process.env.OneDrive;
});

test('network: every request is counted, by host, with its bytes, and can be cleared', () => {
  netcount.clear();
  netcount.add('api.github.com', 1200, true);
  netcount.add('api.github.com', 800, true);
  netcount.bytes('github.com', 5000);
  netcount.add('api.github.com', 0, false);
  const s = netcount.summary();
  assert.strictEqual(s.requests, 3, 'three requests; download chunks are not extra requests');
  assert.strictEqual(s.bytes, 7000);
  const api = s.hosts.find((h) => h.host === 'api.github.com');
  assert.strictEqual(api.requests, 3);
  assert.strictEqual(api.failed, 1);
  assert.strictEqual(s.hosts.find((h) => h.host === 'github.com').bytes, 5000);
  netcount.clear();
  assert.strictEqual(netcount.summary().requests, 0);
});

test('run log: the plan, every step, the reason and what is there now, in one readable file', () => {
  paths.ensure();
  const plan = {
    app: { name: 'GlassWire 3.9' },
    steps: [{ id: 'paths', kind: 'delete-path', items: [{ path: 'C:\\Program Files\\GlassWire', risk: 'ok' }] }]
  };
  const result = {
    counts: { deleted: 1, quarantined: 0, pending: 0, refused: 1, failed: 1, keys: 0, services: 0, tasks: 0 },
    bytesFreed: 78400000,
    steps: [
      { kind: 'path', path: 'C:\\Program Files\\GlassWire', status: 'deleted' },
      { kind: 'path', path: 'C:\\ProgramData\\GlassWire', status: 'shared', reason: 'another program lives here: GlassWire Lite' },
      { kind: 'path', path: 'C:\\Temp\\gw', status: 'failed', reason: 'access denied' }
    ],
    verification: [{ target: 'C:\\Program Files\\GlassWire', state: 'removed', kind: 'path' }]
  };
  const file = runlog.writeRun('sweep-clean', plan, result);
  assert.ok(file && fs.existsSync(file), 'a file was written');
  assert.ok(file.startsWith(paths.logs), 'it lives in the logs folder, not the install folder');
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /PLAN/);
  assert.match(text, /C:\\Program Files\\GlassWire/);
  assert.match(text, /\[shared\] .*another program lives here: GlassWire Lite/, 'a refused step carries its reason');
  assert.match(text, /\[failed\] .*access denied/, 'a failed step carries its reason');
  assert.match(text, /WHAT IS THERE NOW/);
  assert.match(text, /\[removed\]/);
});
