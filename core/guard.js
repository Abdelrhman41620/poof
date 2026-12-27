'use strict';
/**
 * Anti-cheat stand-down.
 *
 * POOF is pure user space: no driver, no injection, no hooks, no patching of other
 * processes. But Vanguard watches for tools that terminate or modify processes, so while
 * the game is actually open POOF refuses the part of its job that would collide with it:
 * stopping processes, and touching Riot's own files. Reading is always allowed, and so is
 * removing something that has nothing to do with the game.
 *
 * "The game is open" is not "Vanguard is installed". vgc and vgk are boot-start: their
 * services are Running on any machine with Valorant installed, whether the game is open or
 * not, so their state answers the wrong question. Only the game and the Riot client are
 * activity, and only those stand POOF down.
 */
const path = require('path');
const { runJson } = require('./ps');

const PF = process.env.ProgramFiles || 'C:\\Program Files';
const PF86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
const PD = process.env.ProgramData || 'C:\\ProgramData';
const LA = process.env.LOCALAPPDATA || '';
const DRIVE = process.env.SystemDrive || 'C:';

/** Trees that belong to Riot, the game and its anti-cheat: the only ones the guard protects. */
// Built by concatenation, not path.join: these are Windows paths whatever platform the tests run
// on, and path.join would turn the separator into a slash on anything else.
const under = (a, b) => String(a || '').replace(/[\\/]+$/, '') + '\\' + b;
const RIOT_TREES = [
  under(PF, 'Riot Games'),
  under(PF, 'Riot Vanguard'),
  under(PF86, 'Riot Games'),
  under(PF86, 'Riot Vanguard'),
  under(PD, 'Riot Games'),
  under(DRIVE, 'Riot Games'),
  LA ? under(LA, 'Riot Games') : '',
  LA ? under(LA, 'VALORANT') : ''
].filter(Boolean).map((p) => String(p).toLowerCase().replace(/\\+$/, ''));

let last = { at: 0, result: { active: false, loaded: false, running: false, reason: '' } };

async function check(force = false) {
  const now = Date.now();
  if (!force && now - last.at < 15000) return last.result;
  const res = await runJson('vanguard.ps1', [], { timeout: 30000 });
  const result = res && !res.__error
    ? {
      // running is kept as the name every caller already uses; it now means the game is open.
      active: !!res.active,
      running: !!res.active,
      loaded: !!res.loaded,
      reason: res.reason || '',
      services: res.services || [],
      processes: res.processes || []
    }
    : { active: false, running: false, loaded: false, reason: '', error: (res && res.__error) || '' };
  last = { at: now, result };
  return result;
}

/** Is this path something the game or its anti-cheat owns? */
function isRiotPath(p) {
  const n = String(p || '').toLowerCase().replace(/\//g, '\\').replace(/\\+$/, '');
  if (!n) return false;
  return RIOT_TREES.some((root) => n === root || n.startsWith(root + '\\'));
}

/**
 * Would this work collide with the game? Only two things do: stopping processes, and touching
 * Riot's own files. Deleting an unrelated folder while Valorant is open is none of its business.
 */
function conflicts(paths) {
  const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
  return list.some((p) => isRiotPath(p));
}

function blockedMessage(g) {
  if (g && g.active) {
    return 'Valorant or the Riot client is open, so POOF will not stop processes or touch Riot\'s own files right now. Close the game, then try again. Everything else still works.';
  }
  return '';
}

/** The line the app shows up front, so the stand-down is never a surprise after a click. */
function stateLine(g) {
  if (!g) return '';
  if (g.active) return blockedMessage(g);
  if (g.loaded) return 'Vanguard is installed and loaded, but the game is not open: POOF is not standing down.';
  return '';
}

module.exports = { check, blockedMessage, stateLine, conflicts, isRiotPath, RIOT_TREES };
