'use strict';
/**
 * Drives the *installed* POOF updater from the outside, so the upgrade test can see the exact
 * reason a step failed instead of reading an exit code. It loads the update module that is on
 * disk under Program Files - the same code the app runs - and prints what that code returns.
 *
 *   node tools/upgrade/call.js install   the app-files swap, as the helper does it
 *   node tools/upgrade/call.js spawn     the launcher the app uses to start the helper
 *   node tools/upgrade/call.js upgrade <pid>  the whole press-Install path, helper and swap
 *   node tools/upgrade/call.js command   the PowerShell the launcher builds, printed as text
 */
const path = require('path');

const APP = process.env.POOF_APP_DIR || 'C:/Program Files/POOF/resources/app';
const update = require(path.join(APP, 'core', 'update.js'));

function state() {
  const st = update.readState();
  return { file: st.downloadedFile, sha: st.downloadedSha256, kind: st.downloadedKind };
}

function say(tag, value) {
  process.stdout.write(tag + ' ' + JSON.stringify(value) + '\n');
}

const mode = process.argv[2] || 'install';

(async () => {
  const st = state();
  say('STATE', st);
  if (mode === 'command') {
    // The exact string core/update.js hands to powershell.exe. Printed, not run, so a quoting
    // fault is visible as text.
    const src = require('fs').readFileSync(path.join(APP, 'core', 'update.js'), 'utf8');
    const at = src.indexOf('function spawnElevated');
    say('SPAWNELEVATED_SOURCE', src.slice(at, src.indexOf('function cancel', at)));
    return;
  }
  if (mode === 'upgrade') {
    // What the window does when he presses Install, without the window: the request goes in a
    // file, the helper is started as administrator with one flag, and the swap is its job.
    const pid = Number(process.argv[3]) || 0;
    const exe = process.env.POOF_EXE || 'C:\\Program Files\\POOF\\POOF.exe';
    update.writeRequest({ file: st.file, appDir: APP.replace(/\//g, '\\'), sha256: st.sha, pid });
    const r = await update.spawnElevated(exe, ['--apply-app-update']);
    say('SPAWN_RESULT', r);
    return;
  }
  if (mode === 'spawn') {
    const r = await update.spawnElevated('C:\\Program Files\\POOF\\POOF.exe',
      ['--apply-app-update', st.file, APP.replace(/\//g, '\\')]);
    say('SPAWN_RESULT', r);
    return;
  }
  try {
    const r = await update.installApp(st.file, APP);
    say('INSTALLAPP_RESULT', r);
  } catch (e) {
    say('INSTALLAPP_THREW', String((e && e.stack) || e));
  }
})().catch((e) => say('FAILED', String((e && e.stack) || e)));
