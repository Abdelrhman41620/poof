'use strict';
/**
 * A name that means two things in one file is how a clean died before it started: a local
 * `const count` shadowed the count helper, and the first use above the declaration threw
 * "Cannot access 'count' before initialization" - on the removal path, which no unit test runs.
 * This is the cheap guard that keeps that shape out of the window's source.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'ui', 'app.js'), 'utf8');

test('no local declaration shadows the count helper', () => {
  const bad = [];
  const lines = SOURCE.split('\n');
  lines.forEach((line, i) => {
    const m = /(?:const|let|var)\s+count\s*=/.exec(line);
    if (m) bad.push((i + 1) + ': ' + line.trim());
  });
  assert.deepStrictEqual(bad, [], 'these lines declare a local `count` over the helper:\n' + bad.join('\n'));
});

test('the count helper is defined once', () => {
  const defs = (SOURCE.match(/function count\s*\(/g) || []).length;
  assert.strictEqual(defs, 1, 'the count helper should be defined exactly once');
});
