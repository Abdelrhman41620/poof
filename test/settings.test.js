'use strict';
/**
 * The settings 4.6 adds. Two of them decide whether POOF is allowed to touch anything on its
 * own - the network and the Explorer menu - so their defaults are pinned here, and so is the
 * rule that a language he chose is never overwritten by the one Windows is in.
 */
const os = require('os');
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

// A private data folder for this file: settings are written to disk, and the test must not
// touch a real install.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-settings-'));
process.env.LOCALAPPDATA = dir;

const settings = require('../core/settings');

test('the app still makes no request on its own until he turns live update on', () => {
  assert.strictEqual(settings.DEFAULTS.liveUpdate, false);
  assert.strictEqual(settings.DEFAULTS.liveMinutes, 2);
});

test('the Explorer entry is on by default and needs no administrator rights', () => {
  assert.strictEqual(settings.DEFAULTS.shellMenu, true);
});

test('live minutes are clamped to something that is not a denial of service', () => {
  assert.strictEqual(settings.set({ liveMinutes: 999 }).liveMinutes, 60);
  assert.strictEqual(settings.set({ liveMinutes: 0 }).liveMinutes, 1);
  assert.strictEqual(settings.set({ liveMinutes: 'nonsense' }).liveMinutes, 2);
});

test('choosing a language is remembered as a choice', () => {
  const s = settings.set({ language: 'ar' });
  assert.strictEqual(s.language, 'ar');
  assert.strictEqual(s.languageChosen, true);
  // And once it is a choice, Windows no longer decides it.
  const after = settings.adoptSystemLanguage('en-US');
  assert.strictEqual(after.language, 'ar');
});

test('until he chooses, POOF speaks the language Windows is in', () => {
  // A fresh folder, so nothing has been chosen yet.
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'poof-settings2-'));
  const saved = process.env.LOCALAPPDATA;
  delete require.cache[require.resolve('../core/paths')];
  delete require.cache[require.resolve('../core/settings')];
  process.env.LOCALAPPDATA = dir2;
  const fresh = require('../core/settings');
  assert.strictEqual(fresh.get().languageChosen, false);
  assert.strictEqual(fresh.adoptSystemLanguage('ar-EG').language, 'ar');
  assert.strictEqual(fresh.get().languageChosen, false, 'adopting is not choosing');
  assert.strictEqual(fresh.adoptSystemLanguage('de-DE').language, 'en');
  process.env.LOCALAPPDATA = saved;
});
