'use strict';
/**
 * Anti-cheat stand-down.
 *
 * POOF is pure user space: no driver, no injection, no hooks, no patching of other
 * processes. But Vanguard watches for tools that terminate or modify processes, so while
 * it is loaded POOF refuses the destructive half of its job instead of risking a ban for
 * the user. Reading is still allowed.
 */
const { runJson } = require('./ps');

let last = { at: 0, result: { running: false, reason: '' } };

async function check(force = false) {
  const now = Date.now();
  if (!force && now - last.at < 15000) return last.result;
  const res = await runJson('vanguard.ps1', [], { timeout: 30000 });
  const result = res && !res.__error
    ? { running: !!res.running, reason: res.reason || '', services: res.services || [], processes: res.processes || [] }
    : { running: false, reason: '', error: (res && res.__error) || '' };
  last = { at: now, result };
  return result;
}

function blockedMessage(g) {
  return 'POOF will not remove anything while Vanguard is running. Close Valorant and exit the Riot client, then try again. ' +
    (g && g.reason ? '' : '');
}

module.exports = { check, blockedMessage };
