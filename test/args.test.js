'use strict';
/**
 * The three ways a path reaches POOF without a window: the Explorer entry, a multi-selection in
 * Explorer, and files dropped straight onto the exe. Getting this wrong is not a small bug: a
 * path that is guessed is a path that is deleted, so every case is pinned here.
 */
const test = require('node:test');
const assert = require('node:assert');

const args = require('../core/args');

const EXE = 'C:\\Program Files\\POOF\\POOF.exe';

test('the Explorer entry hands over the one path after --poof', () => {
  const argv = [EXE, '--poof', 'C:\\Users\\him\\Downloads\\setup.tmp'];
  assert.deepStrictEqual(args.quickTargets(argv), ['C:\\Users\\him\\Downloads\\setup.tmp']);
  assert.strictEqual(args.isQuickDelete(argv), true);
});

test('a multi-selection in Explorer gives every path, in the order Windows passed them', () => {
  const argv = [EXE, '--poof', 'C:\\a\\one.txt', 'C:\\a\\two.txt', 'D:\\three.iso'];
  assert.deepStrictEqual(args.quickTargets(argv), ['C:\\a\\one.txt', 'C:\\a\\two.txt', 'D:\\three.iso']);
});

test('files dropped on the exe are paths with no flag at all', () => {
  const argv = [EXE, 'C:\\Users\\him\\Desktop\\old.zip'];
  assert.deepStrictEqual(args.quickTargets(argv), ['C:\\Users\\him\\Desktop\\old.zip']);
  assert.strictEqual(args.isQuickDelete(argv), true);
});

test('a normal launch asks for nothing', () => {
  assert.deepStrictEqual(args.quickTargets([EXE]), []);
  assert.strictEqual(args.isQuickDelete([EXE]), false);
  assert.strictEqual(args.isQuickDelete([EXE, '--tray']), false);
  assert.strictEqual(args.isQuickDelete([EXE, '--selftest']), false);
  assert.strictEqual(args.isQuickDelete([EXE, '--cli', 'list']), false);
});

test('a flag is never taken for a path', () => {
  const argv = [EXE, '--poof', '--tray', 'C:\\real\\file.txt'];
  // --tray ends the list: everything after it belongs to something else.
  assert.deepStrictEqual(args.quickTargets(argv), []);
});

test('relative words are not paths', () => {
  assert.deepStrictEqual(args.quickTargets([EXE, '--poof', 'setup.tmp']), []);
  assert.deepStrictEqual(args.quickTargets([EXE, '--poof', '%1']), []);
});

test('a UNC path is a path', () => {
  assert.deepStrictEqual(args.quickTargets([EXE, '--poof', '\\\\server\\share\\file.txt']), ['\\\\server\\share\\file.txt']);
});
