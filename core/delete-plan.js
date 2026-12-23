'use strict';
/**
 * Pure planner for removing one path. No filesystem, no PowerShell, no Electron.
 * The executor walks the steps this returns, and every step is asserted afterwards
 * by core/verify.js — the message comes from the check, never from the call returning.
 */

const STEP = {
  CONFIRM: 'confirm',
  ELEVATE: 'elevate',
  DELETE: 'delete',
  TAKE_OWNERSHIP: 'take-ownership',
  CLEAR_ATTRIBUTES: 'clear-attributes',
  POSIX_UNLINK: 'posix-unlink',
  CLOSE_HOLDERS: 'close-holders',
  RETRY_DELETE: 'retry-delete',
  SCHEDULE_REBOOT: 'schedule-reboot',
  VERIFY: 'verify'
};

const LABEL = {
  confirm: 'Ask before touching this one',
  elevate: 'Restart with administrator rights',
  delete: 'Delete with normal permissions',
  'take-ownership': 'Take ownership and grant Administrators full control',
  'clear-attributes': 'Clear read-only, hidden and system',
  'posix-unlink': 'Unlink the name now, free the bytes when the handle closes',
  'close-holders': 'Close the process holding it',
  'retry-delete': 'Delete again',
  'schedule-reboot': 'Delete on the next restart',
  verify: 'Check that it is actually gone'
};

/**
 * @param {string} target
 * @param {object} ctx { exists, risk, confirmed, isAdmin, hasHolders, isDir }
 * @returns {{target:string, steps:Array<{id:string,label:string,why:string}>, outcome:string}}
 */
function planDelete(target, ctx = {}) {
  const exists = ctx.exists !== false;
  const risk = ctx.risk || 'ok';
  const steps = [];
  const add = (id, why) => steps.push({ id, label: LABEL[id], why });

  if (!exists) return { target, steps: [{ id: STEP.VERIFY, label: LABEL.verify, why: 'nothing there to remove' }], outcome: 'missing' };

  if (risk === 'danger' && !ctx.confirmed) {
    add(STEP.CONFIRM, 'this path is dangerous and has not been acknowledged');
    return { target, steps, outcome: 'needs-confirmation' };
  }
  if (risk === 'invalid') {
    return { target, steps: [], outcome: 'invalid' };
  }
  if (ctx.isAdmin === false) {
    add(STEP.ELEVATE, 'without administrator rights Windows will refuse most of the ladder');
  }

  add(STEP.DELETE, 'the cheap attempt first; most files go here');
  add(STEP.TAKE_OWNERSHIP, 'access denied usually means the ACL, not the lock');
  add(STEP.CLEAR_ATTRIBUTES, 'read-only, hidden and system all block deletion');
  add(STEP.POSIX_UNLINK, 'deletes a file that is still open, without killing anything');
  if (ctx.hasHolders) add(STEP.CLOSE_HOLDERS, 'a process is holding it; nothing else will free the name');
  add(STEP.RETRY_DELETE, 'after the escalations, try the plain delete again');
  add(STEP.SCHEDULE_REBOOT, 'last resort: PendingFileRenameOperations and a RunOnce cleanup');
  add(STEP.VERIFY, 'stat the path; the result comes from the check');

  return { target, steps, outcome: 'planned' };
}

module.exports = { planDelete, STEP, LABEL };
