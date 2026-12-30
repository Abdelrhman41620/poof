'use strict';
/**
 * Cold launches of the INSTALLED app, twice, with frames.
 *
 * The rig drives `electron .` with POOF_RIG=1, which forces the motion on and takes the
 * developer path. That is not what he runs. This script launches the exe the installer put on
 * the machine, with no rig flag at all, and:
 *
 *   1. captures the frames of the opening, so "the welcome plays" is a set of pictures and not
 *      a class that happens to be present;
 *   2. reads what the window decided for itself (the view, the heading, whether motion is on and
 *      why), so a machine that suppresses it says so;
 *   3. presses a rail item and captures the frames between two screens, so the transition is
 *      proven the same way;
 *   4. does all of it a second time, from a cold start again, because "every launch" is the
 *      claim and one launch cannot show it.
 *
 * It exits non-zero when the welcome is not on screen in either launch, when the frames of the
 * opening do not differ, or when the frames between two screens do not differ.
 */
const fs = require('fs');
const path = require('path');
const { _electron } = require('playwright-core');

const OUT = process.env.POOF_SHOTS || path.join(__dirname, '..', '..', 'shots');
const EXE = process.env.POOF_COLD_EXE || '';
const report = { startedAt: new Date().toISOString(), exe: EXE, launches: [], failures: [] };
const log = [];

const say = (m) => { log.push(String(m)); console.log(String(m)); };

function fail(where, why) {
  report.failures.push({ where, why: String(why) });
  say('FAILED ' + where + ': ' + why);
}

function sameBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

// How many of the frames are different from each other: one distinct frame means nothing moved.
function distinct(frames) {
  const out = [];
  for (const f of frames) {
    if (!out.some((g) => sameBytes(g, f))) out.push(f);
  }
  return out.length;
}

async function oneLaunch(n, extraArgs) {
  const launch = { n, frames: [], transition: [] };
  const env = Object.assign({}, process.env);
  // The rig's own flag is what makes the dev path different from his: it must not be here.
  delete env.POOF_RIG;
  delete env.POOF_RIG_EXE;
  delete env.POOF_RIG_OUT;
  let app = null;
  try {
    app = await _electron.launch({
      executablePath: EXE,
      args: ['--no-sandbox', '--disable-gpu'].concat(extraArgs || []),
      env,
      timeout: 60000
    });
    const page = await app.firstWindow({ timeout: 60000 });
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    // The opening is ~1.7 seconds. Frames every 120ms from the first moment the window exists.
    for (let i = 0; i < 16; i += 1) {
      try { launch.frames.push(await page.screenshot({ type: 'png' })); } catch (_) {}
      await page.waitForTimeout(120);
    }
    launch.state = await page.evaluate(() => {
      const h1 = document.querySelector('#main h1');
      return {
        view: String(S && S.view),
        heading: h1 ? String(h1.textContent || '').trim() : '',
        welcome: !!document.querySelector('#main .welcome'),
        chooseButton: !!document.querySelector('#main .welcome-go'),
        animations: !!(S && S.settings && S.settings.animations),
        motionOn: (typeof motionEnabled === 'function') ? !!motionEnabled() : null,
        reducedMotion: !!(typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches),
        version: (S && S.version) || ''
      };
    }).catch((e) => ({ error: String((e && e.message) || e) }));
    // The transition between two screens: frames while it happens, not a class afterwards.
    const clicked = await page.evaluate(() => {
      const nav = Array.from(document.querySelectorAll('.rail .nav')).find((b) => /all programs|كل البرامج/i.test(b.textContent || ''));
      if (!nav) return false;
      nav.click();
      return true;
    }).catch(() => false);
    launch.clicked = clicked;
    for (let i = 0; i < 8; i += 1) {
      try { launch.transition.push(await page.screenshot({ type: 'png' })); } catch (_) {}
      await page.waitForTimeout(60);
    }
    launch.afterView = await page.evaluate(() => String(S && S.view)).catch(() => '');
    fs.mkdirSync(OUT, { recursive: true });
    const first = launch.frames[Math.min(6, launch.frames.length - 1)];
    const last = launch.frames[launch.frames.length - 1];
    if (first) fs.writeFileSync(path.join(OUT, 'cold-' + n + '-opening-early.png'), first);
    if (last) fs.writeFileSync(path.join(OUT, 'cold-' + n + '-welcome.png'), last);
    if (launch.transition[2]) fs.writeFileSync(path.join(OUT, 'cold-' + n + '-transition.png'), launch.transition[2]);
    launch.distinctOpening = distinct(launch.frames);
    launch.distinctTransition = distinct(launch.transition);
    say('cold launch ' + n + ': ' + JSON.stringify(launch.state) + ' opening frames distinct ' + launch.distinctOpening + ', transition frames distinct ' + launch.distinctTransition + ', clicked ' + clicked + ' -> ' + launch.afterView);
  } catch (e) {
    launch.error = String((e && e.message) || e);
    fail('cold-' + n, launch.error);
  } finally {
    try { if (app) await app.close(); } catch (_) {}
    // A launch that leaves the process behind would make the second one a second instance.
    await new Promise((r) => setTimeout(r, 2500));
  }
  report.launches.push(launch);
  return launch;
}

/**
 * A version that never says it is ready is put back.
 *
 * The launcher only keeps a new version once its window has drawn and the renderer has said so.
 * This plants a version whose main process starts and does nothing - no window, no ready signal -
 * marks it as a trial, points the install at it, and starts the installed exe exactly as he would.
 * What has to be true afterwards: the pointer is back on the version it replaced, the trial mark
 * is gone, the reason is written down, and a POOF window is on the screen.
 */
async function rollbackProof() {
  const appDir = path.join(path.dirname(EXE), 'resources', 'app');
  const versionsDir = path.join(appDir, 'versions');
  const pointerFile = path.join(appDir, 'current.json');
  const failedFile = path.join(process.env.LOCALAPPDATA || '', 'POOF', 'update-failed.json');
  const bad = '9.9.8';
  const badDir = path.join(versionsDir, bad);
  let pointerBefore = null;
  const out = { where: 'rollback', ok: false };
  try {
    pointerBefore = JSON.parse(fs.readFileSync(pointerFile, 'utf8'));
    const good = String(pointerBefore.version || '');
    if (!good) throw new Error('the pointer names no version');
    fs.rmSync(badDir, { recursive: true, force: true });
    fs.cpSync(path.join(versionsDir, good), badDir, { recursive: true });
    // A main process that starts, opens no window and never reports itself ready.
    fs.writeFileSync(path.join(badDir, 'electron', 'main.js'),
      "'use strict';\nconst { app } = require('electron');\napp.whenReady().then(() => { /* never ready */ });\n", 'utf8');
    // The mark the updater writes, with no startedAt: this version has never been started. The
    // launcher must therefore try it, wait for the window that never comes, and put it back.
    fs.writeFileSync(path.join(badDir, '.trial'), JSON.stringify({ at: new Date().toISOString(), from: good }), 'utf8');
    fs.writeFileSync(pointerFile, JSON.stringify({ version: bad, previous: good }, null, 2), 'utf8');
    try { fs.rmSync(failedFile, { force: true }); } catch (_) {}
    say('rollback: pointed at ' + bad + ' with a trial mark, previous ' + good);

    // Nothing of POOF's may be running first: the app takes a single-instance lock, so a launch
    // while another copy is alive hands over to it and exits - which looks exactly like "the
    // launcher did nothing" and was how this step failed twice for the wrong reason.
    try {
      require('child_process').execFileSync('powershell.exe', ['-NoProfile', '-Command',
        "Get-Process -Name POOF -ErrorAction SilentlyContinue | Stop-Process -Force"],
        { encoding: 'utf8', timeout: 30000, windowsHide: true });
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 2000));

    // The real exe, no rig flag, the way he starts it.
    const env = Object.assign({}, process.env);
    delete env.POOF_RIG; delete env.POOF_RIG_EXE; delete env.POOF_RIG_OUT;
    const { spawn } = require('child_process');
    // The same two flags the cold launches pass: on a runner without them the Electron process
    // starts and dies with 0x80000003, which is the machine, not the app.
    const child = spawn(EXE, ['--no-sandbox', '--disable-gpu'], { env, detached: true, stdio: 'ignore' });
    child.unref();
    let exitCode = null;
    child.on('exit', (code) => { exitCode = code; });
    child.on('error', (e) => { exitCode = 'spawn failed: ' + ((e && e.message) || e); });
    await new Promise((r) => setTimeout(r, 3000));
    out.aliveAfter3s = exitCode === null;
    out.exitCode = exitCode;
    if (exitCode !== null) fail('rollback', 'the installed app did not stay running after the launch: ' + JSON.stringify(exitCode));

    // Twelve seconds to give up, then the relaunch: twenty-five is enough to see both.
    const started = Date.now();
    let pointerNow = null;
    while (Date.now() - started < 30000) {
      await new Promise((r) => setTimeout(r, 1000));
      try { pointerNow = JSON.parse(fs.readFileSync(pointerFile, 'utf8')); } catch (_) { pointerNow = null; }
      if (pointerNow && pointerNow.version === good) break;
    }
    out.pointer = pointerNow;
    out.waited = Date.now() - started;
    out.trialGone = !fs.existsSync(path.join(badDir, '.trial'));
    // The app takes update-failed.json away when it shows the line, so the durable record is the
    // launcher's own log: what happened to an update is not something that disappears when read.
    try {
      const logFile = path.join(process.env.LOCALAPPDATA || '', 'POOF', 'Logs', 'updates.log');
      const lines = fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean);
      out.reason = lines.filter((l) => l.indexOf(bad) !== -1).pop() || '';
    } catch (_) { out.reason = ''; }
    // A window on the screen, not just a pointer that moved: the relaunched version has to open.
    let titles = '';
    try {
      titles = require('child_process').execFileSync('powershell.exe', ['-NoProfile', '-Command',
        "Get-Process -Name POOF -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.MainWindowTitle }"],
        { encoding: 'utf8', timeout: 30000, windowsHide: true }) || '';
    } catch (_) { titles = ''; }
    out.windows = titles.trim().split(/\r?\n/).filter(Boolean);
    say('rollback: pointer ' + JSON.stringify(out.pointer) + ', trial mark gone ' + out.trialGone + ', reason "' + out.reason + '", windows ' + JSON.stringify(out.windows));

    if (!pointerNow || pointerNow.version !== good) fail('rollback', 'the pointer still names ' + (pointerNow && pointerNow.version) + ' after a version that never reported ready');
    if (!out.trialGone) fail('rollback', 'the trial mark was left on a version that did not start');
    if (!out.reason) fail('rollback', 'nothing was written down about the version that did not start');
    else if (!/9\.9\.8/.test(out.reason)) fail('rollback', 'the record of the failed update does not name the version: ' + JSON.stringify(out.reason));
    else report.notes.push('rollback: ' + out.reason.slice(0, 200));
    if (!out.windows.length) fail('rollback', 'no POOF window came back after the rollback');
    out.ok = report.failures.every((f) => f.where !== 'rollback');
  } catch (e) {
    fail('rollback', (e && e.message) || e);
  } finally {
    // Whatever happened, the machine is left exactly as it was found.
    try { fs.rmSync(badDir, { recursive: true, force: true }); } catch (_) {}
    if (pointerBefore) { try { fs.writeFileSync(pointerFile, JSON.stringify(pointerBefore, null, 2), 'utf8'); } catch (_) {} }
    try { fs.rmSync(failedFile, { force: true }); } catch (_) {}
    try {
      require('child_process').execFileSync('powershell.exe', ['-NoProfile', '-Command',
        "Get-Process -Name POOF -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | Stop-Process -Force"],
        { encoding: 'utf8', timeout: 30000, windowsHide: true });
    } catch (_) {}
  }
  report.rollback = out;
  return out;
}

async function main() {
  if (!EXE || !fs.existsSync(EXE)) {
    fail('cold', 'no installed exe to launch: POOF_COLD_EXE=' + JSON.stringify(EXE));
  } else {
    report.exeVersion = (() => {
      try {
        const dir = path.join(path.dirname(EXE), 'resources', 'app', 'versions');
        const versions = fs.readdirSync(dir).filter((v) => /^\d+\.\d+\.\d+$/.test(v)).sort();
        return versions[versions.length - 1] || '';
      } catch (_) { return ''; }
    })();
    say('installed exe: ' + EXE + ' (app tree ' + report.exeVersion + ')');
    const a = await oneLaunch(1);
    const b = await oneLaunch(2);
    // And a third launch with the engine told to prefer fewer animations, which is what his
    // Windows may be saying: the screens he asked to move must still move, and the report says
    // what the window itself decided.
    const c = await oneLaunch(3, ['--force-prefers-reduced-motion']);
    // A bad update must cost a restart, not the install: the last thing this script proves.
    await rollbackProof();
    for (const l of [a, b, c]) {
      if (l.error) continue;
      if (!l.state || l.state.error) { fail('cold-' + l.n, 'the window could not be read: ' + JSON.stringify(l.state)); continue; }
      if (l.state.view !== 'home') fail('cold-' + l.n, 'the app did not open on the welcome screen: it opened on ' + l.state.view);
      if (!l.state.welcome || !l.state.chooseButton) fail('cold-' + l.n, 'the welcome screen is not drawn: ' + JSON.stringify(l.state));
      if (!/^(Welcome\.|أهلاً\.)$/.test(l.state.heading)) fail('cold-' + l.n, 'the heading on the first screen is "' + l.state.heading + '", not the welcome');
      if (!(l.distinctOpening >= 3)) fail('cold-' + l.n, 'the opening did not play: ' + l.distinctOpening + ' distinct frames out of ' + l.frames.length + ' (motion ' + JSON.stringify({ on: l.state.motionOn, animations: l.state.animations, reduced: l.state.reducedMotion }) + ')');
      if (!l.clicked) fail('cold-' + l.n, 'there was no All programs item to press');
      else if (!(l.distinctTransition >= 2)) fail('cold-' + l.n, 'the screen did not move between two screens: ' + l.distinctTransition + ' distinct frames');
    }
  }
  report.finishedAt = new Date().toISOString();
  try {
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'cold-report.json'), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(OUT, 'cold.log'), log.join('\n') + '\n');
  } catch (e) { say('could not write the report: ' + String((e && e.message) || e)); }
  say('cold launches: ' + report.launches.length + ', failures: ' + report.failures.length);
  if (report.failures.length) process.exitCode = 1;
}

main().catch((e) => {
  fail('cold', (e && e.stack) || e);
  process.exitCode = 1;
});
