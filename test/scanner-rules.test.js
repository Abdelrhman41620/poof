'use strict';
/**
 * Which uninstall entries are programs a person opens, and which are components that registered
 * themselves. The three names he flagged are the second kind: a driver or a service with a name
 * that is its own key name, no icon, no recorded size and no link.
 */
const test = require('node:test');
const assert = require('node:assert');

const { classify } = require('../core/scanner');

const KEY = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\';

test('CrossDevice, DockerDesktop and eaanticheat are components, not programs', () => {
  for (const name of ['CrossDevice', 'DockerDesktop', 'eaanticheat']) {
    const app = { name, keyPath: KEY + name, sizeKB: 0, icon: '', urlInfo: '', publisher: 'Something Inc.', installLocation: '' };
    assert.strictEqual(classify(app), 'system', name + ' should not be listed as a program');
  }
});

test('a program with a real name, a size and an icon stays a program', () => {
  const docker = { name: 'Docker Desktop', keyPath: KEY + 'Docker Desktop', sizeKB: 512000, icon: 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe', urlInfo: '', publisher: 'Docker Inc.', installLocation: 'C:\\Program Files\\Docker\\Docker' };
  assert.strictEqual(classify(docker), 'apps');
  const steam = { name: 'Steam', keyPath: KEY + 'Steam', sizeKB: 1024, icon: 'C:\\Program Files (x86)\\Steam\\steam.exe', urlInfo: '', publisher: 'Valve Corporation', installLocation: 'C:\\Program Files (x86)\\Steam' };
  assert.strictEqual(classify(steam), 'apps');
});

test('a component-shaped entry that does record a size is not hidden by the rule', () => {
  const app = { name: 'SomeDriver', keyPath: KEY + 'SomeDriver', sizeKB: 40000, icon: '', urlInfo: '', publisher: 'Vendor', installLocation: '' };
  assert.notStrictEqual(classify(app), 'system');
});
