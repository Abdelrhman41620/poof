'use strict';
/**
 * The two things 4.6 adds to the outside of the app: the Explorer entry and the live probe.
 *
 * Both are tested where they can be tested without Windows or the network - the command line the
 * menu entry runs, and the tag a release page resolves to - and both are exercised for real in
 * the self-test on the Windows runner.
 */
const test = require('node:test');
const assert = require('node:assert');

const shellmenu = require('../core/shellmenu');
const update = require('../core/update');

test('the menu entry runs the app itself, with the one path Windows appends', () => {
  const cmd = shellmenu.commandFor('C:\\Program Files\\POOF\\POOF.exe');
  assert.strictEqual(cmd, '"C:\\Program Files\\POOF\\POOF.exe" --poof "%1"');
});

test('a quote in the exe path cannot break the command line', () => {
  const cmd = shellmenu.commandFor('C:\\odd"path\\POOF.exe');
  assert.strictEqual((cmd.match(/"/g) || []).length, 4);
  assert.ok(cmd.endsWith(' --poof "%1"'));
});

test('both verbs are registered: files and folders', () => {
  const keys = shellmenu.ROOTS.map((r) => r.key);
  assert.ok(keys.includes('HKCU\\Software\\Classes\\*\\shell\\POOF'));
  assert.ok(keys.includes('HKCU\\Software\\Classes\\Directory\\shell\\POOF'));
  // Under HKCU, so nothing here needs administrator rights.
  assert.ok(keys.every((k) => k.startsWith('HKCU\\')));
});

test('the release page URL resolves to a version', () => {
  assert.strictEqual(update.tagFromUrl('https://github.com/Abdelrhman41620/poof/releases/tag/v4.6.0'), 'v4.6.0');
  assert.strictEqual(update.tagFromUrl('https://github.com/Abdelrhman41620/poof/releases/tag/4.6.0'), '4.6.0');
  assert.strictEqual(update.tagFromUrl('https://github.com/Abdelrhman41620/poof/releases'), '');
  assert.strictEqual(update.tagFromUrl(''), '');
});

test('a live probe compares versions the same way the updater does', () => {
  assert.strictEqual(update.isNewer('v4.6.0', '4.5.1'), true);
  assert.strictEqual(update.isNewer('v4.5.1', '4.5.1'), false);
  assert.strictEqual(update.isNewer('v4.5.0', '4.5.1'), false);
});

test('the live probe only ever talks to the release hosts', () => {
  assert.ok(update.LATEST_PAGE.startsWith('https://github.com/'));
  assert.ok(update.HOSTS.has(new URL(update.LATEST_PAGE).hostname));
});

test('a named value and the default value are read apart', () => {
  // Exactly what reg query prints for the key this app writes.
  const out = [
    '',
    'HKEY_CURRENT_USER\\Software\\Classes\\*\\shell\\POOF',
    '    (Default)    REG_SZ    Delete forever with POOF',
    '    Icon    REG_SZ    C:\\Program Files\\POOF\\POOF.exe',
    ''
  ].join('\r\n');
  assert.strictEqual(shellmenu.parseValue(out, null), 'Delete forever with POOF');
  assert.strictEqual(shellmenu.parseValue(out, 'Icon'), 'C:\\Program Files\\POOF\\POOF.exe');
  // A value that is not there is empty, not the default value standing in for it.
  assert.strictEqual(shellmenu.parseValue(out, 'Missing'), '');
  assert.strictEqual(shellmenu.parseValue('', 'Icon'), '');
});

test('the command the entry runs is read from the command subkey, quoted', () => {
  const out = [
    'HKEY_CURRENT_USER\\Software\\Classes\\*\\shell\\POOF\\command',
    '    (Default)    REG_SZ    "C:\\Program Files\\POOF\\POOF.exe" --poof "%1"',
    ''
  ].join('\r\n');
  assert.strictEqual(shellmenu.parseValue(out, null), '"C:\\Program Files\\POOF\\POOF.exe" --poof "%1"');
});
