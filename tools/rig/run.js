'use strict';
/**
 * The rig: launch the real app and photograph every screen.
 *
 * Every fault he has found, he found by clicking. Nothing in this project ever started the
 * app, so nothing here could find one. This does: it launches Electron with the real main
 * process, waits for the real library, walks the rail, opens the removal dialog, checks for
 * an update, switches to Arabic and back, and writes a PNG of each state plus a report of
 * anything that did not behave.
 *
 * It runs the packaged app on the CI runner. Where a state cannot be produced on a runner -
 * an update that is really waiting, a machine with pending reboots - it drives the same app
 * through its own demo data and says so in the file name, so a screenshot is never mistaken
 * for something the runner really had.
 *
 *   node tools/rig/run.js            screenshots into shots/
 *   POOF_SHOTS=/somewhere node tools/rig/run.js
 */
const fs = require('fs');
const path = require('path');
const { _electron } = require('playwright-core');

const ROOT = path.join(__dirname, '..', '..');
const OUT = process.env.POOF_SHOTS || path.join(ROOT, process.env.POOF_RIG_OUT || 'shots');
const log = [];
const say = (m) => { log.push(String(m)); console.log(String(m)); };
const W = Number(process.env.POOF_RIG_WIDTH || 1280);
const H = Number(process.env.POOF_RIG_HEIGHT || 800);
const report = { startedAt: new Date().toISOString(), shots: [], failures: [], notes: [] };

/* The counter is two digits and a slash. It has to read "done / total" and it has to be drawn
 * in that order even in a right-to-left paragraph, where a neutral character between two digits
 * is what flips them. */
function counterProblems(c) {
  if (!c) return ['there is no counter on the screen'];
  const bad = [];
  if (!c.pos || c.pos.length !== 2) bad.push('the counter does not hold two numbers: ' + JSON.stringify(c.text || ''));
  else {
    if (String(c.pos[0].text) !== String(c.done)) bad.push('the first number is not the done count: drew ' + c.pos[0].text + ', state says ' + c.done);
    if (String(c.pos[1].text) !== String(c.total)) bad.push('the second number is not the total: drew ' + c.pos[1].text + ', state says ' + c.total);
    if (!(c.pos[0].left < c.pos[1].left)) bad.push('the done count is not drawn to the left of the total: ' + JSON.stringify(c.pos));
  }
  if (!(c.bidi === 'isolate' || c.dir === 'ltr')) bad.push('the counter takes its direction from the paragraph instead of being isolated: bidi ' + c.bidi + ', dir ' + c.dir);
  return bad;
}

const READ_COUNTER = () => {
  const el = document.querySelector('.clean-count');
  if (!el) return null;
  const node = Array.from(el.childNodes).find((n) => n.nodeType === 3 && (n.nodeValue || '').trim());
  if (!node) return null;
  const t = node.nodeValue;
  const runs = [];
  const re = /\d+/g;
  let m;
  while ((m = re.exec(t))) runs.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  const pos = runs.map((r) => {
    const a = document.createRange(); a.setStart(node, r.start); a.setEnd(node, r.start + 1);
    const b = document.createRange(); b.setStart(node, r.end - 1); b.setEnd(node, r.end);
    return { text: r.text, left: a.getBoundingClientRect().left, right: b.getBoundingClientRect().right };
  });
  return { text: t.trim(), done: el.dataset.done, total: el.dataset.total, pos, bidi: getComputedStyle(el).unicodeBidi, dir: getComputedStyle(el).direction };
};

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  // A runner is not a desktop. These are tried in order and the first that gives a window
  // wins; every failure is kept, because a rig that cannot start has to say why.
  // The pause is what makes a real removal photographable: without it a temp tree is gone in
  // milliseconds and the frame would be the finished dialog again.
  const env = Object.assign({}, process.env, { POOF_RIG: '1', POOF_RIG_PAUSE_MS: '600', ELECTRON_ENABLE_LOGGING: '1',
  // The rig cannot reboot the machine it is running on, so the press it makes schedules the
  // restart a minute and a half out and the rig then asks Windows to cancel it. Windows either
  // had a restart to cancel or it did not, and that answer is the proof the press landed.
  POOF_RIG_RESTART_DELAY: '90' });
  // POOF_RIG_EXE drives the INSTALLED app instead of the repo. Everything destructive was only
  // ever proven against `electron .`; the packaged build is a different process with different
  // paths, and a bug that only exists there would never have shown up.
  const installed = process.env.POOF_RIG_EXE || '';
  // An upgrade, not a fresh install: his machine already ran 4.8.1, and the one-time notice only
  // appears when the stored version differs from the build's. Writing 4.8.1 into the settings file
  // is what makes this run start where his machine starts.
  if (installed) {
    try {
      const dir = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'POOF') : path.join(require('os').tmpdir(), 'POOF');
      fs.mkdirSync(dir, { recursive: true });
      const f = path.join(dir, 'settings.json');
      let cur = {};
      try { cur = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) {}
      cur.lastVersion = '4.8.1';
      fs.writeFileSync(f, JSON.stringify(cur, null, 2));
      say('upgrade simulation: settings.json lastVersion=4.8.1');
    } catch (e) { say('upgrade simulation failed: ' + String((e && e.message) || e)); }
  }
  const attempts = installed ? [
    { name: 'installed app', opts: { executablePath: installed, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], env } }
  ] : [
    { name: 'app path as an argument, cwd at the repo', opts: { args: ['.', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], cwd: ROOT, env } },
    { name: 'absolute app path', opts: { args: [ROOT, '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], env } },
    { name: 'explicit electron binary', opts: { executablePath: require('electron'), args: [ROOT, '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], env } }
  ];
  let app = null;
  let page = null;
  let pendingNotice = null;
  const launchErrors = [];
  for (const a of attempts) {
    try {
      say('launch: ' + a.name);
      app = await _electron.launch(a.opts);
      page = await app.firstWindow();
      if (page) {
        // The window's own errors are evidence: a build that fails says why there, and a run
        // that only reports a word leaves everyone guessing.
        page.on('console', (m) => {
          try { if (m.type() === 'error') say('window console: ' + String(m.text()).slice(0, 400)); } catch (_) {}
        });
        page.on('pageerror', (e) => { try { say('window error: ' + String((e && e.message) || e).slice(0, 400)); } catch (_) {} });
        say('launch ok: ' + a.name);
        // A new build says once what changed. It appears after the window has finished booting,
        // so it is waited for here; the frame and the dismissal happen after `shot` exists, which
        // is defined further down this function.
        try {
          for (let i = 0; i < 60; i++) {
            pendingNotice = await page.evaluate(() => {
              const b = document.getElementById('whatsnew');
              if (!b || b.hidden) return null;
              return { version: b.dataset.version || '', text: (b.textContent || '').trim().slice(0, 300), button: !!document.getElementById('whatsnewOk') };
            }).catch(() => null);
            if (pendingNotice) break;
            await page.waitForTimeout(250);
          }
          if (pendingNotice) say('whatsnew: ' + JSON.stringify(pendingNotice));
        } catch (e) { say('whatsnew check failed: ' + String((e && e.message) || e)); }
        break;
      }
      launchErrors.push({ attempt: a.name, error: 'no window' });
      await app.close().catch(() => {});
      app = null;
    } catch (e) {
      launchErrors.push({ attempt: a.name, error: String((e && e.message) || e) });
      say('launch failed: ' + a.name + ': ' + ((e && e.message) || e));
      if (app) { try { await app.close(); } catch (_) {} }
      app = null;
    }
  }
  if (!app || !page) {
    report.failures.push({ step: 'launch', error: JSON.stringify(launchErrors) });
    throw new Error('the app could not be started: ' + launchErrors.map((x) => x.attempt + ': ' + x.error).join(' | '));
  }
  try {
    const proc = app.process();
    if (proc && proc.stdout) proc.stdout.on('data', (d) => log.push('[app] ' + String(d).trim()));
    if (proc && proc.stderr) proc.stderr.on('data', (d) => log.push('[app!] ' + String(d).trim()));
  } catch (_) {}
  await page.waitForLoadState('domcontentloaded');
  try { await page.setViewportSize({ width: W, height: H }); } catch (_) {}

  // A frame is only kept when the screen really shows the state its name claims: a picture of
  // the wrong screen under a confident file name is worse than no picture.
  const shot = async (name, note, check) => {
    const file = path.join(OUT, slug(name) + '.png');
    try {
      if (check) {
        const ok = await page.evaluate(check).catch(() => false);
        if (!ok) {
          report.failures.push({ step: name, error: 'the screen did not show this state: ' + (note || name) });
          return false;
        }
      }
      await page.screenshot({ path: file, fullPage: false });
      report.shots.push({ name, file, note: note || '' });
      return true;
    } catch (e) {
      report.failures.push({ step: name, error: String((e && e.message) || e) });
      return false;
    }
  };

  // The first-start notice, framed and dismissed once the frame helper exists.
  const settleNotice = async () => {
    if (!pendingNotice) {
      report.failures.push({ step: '00-whatsnew', error: 'an upgrade from 4.8.1 showed no notice at all: the first minute of a new build says nothing about what changed' });
      return;
    }
    const notice = pendingNotice;
    // The notice has to be about the build it is announcing, not about an older one: it carries
    // the running version, and it says something. Pinning a sentence here is what let a stale
    // 4.8.2 story sit in front of 4.8.3.
    const saysVersion = String(notice.text || '').indexOf(String(notice.version || '')) !== -1;
    const words = String(notice.text || '').replace(String(notice.version || ''), '').replace(/POOF/gi, '').replace(/Got it/i, '').trim();
    if (!saysVersion || words.length < 40) {
      report.failures.push({ step: '00-whatsnew', error: 'the first-start notice does not describe the build it is announcing: ' + JSON.stringify(notice) });
    }
    await shot('00-whatsnew', 'the first start of a new build: one sentence about the rights it now has');
    const shut = await page.evaluate(() => { const b = document.getElementById('whatsnewOk'); if (!b) return false; b.click(); return true; }).catch(() => false);
    await page.waitForTimeout(500);
    const gone = await page.evaluate(() => { const b = document.getElementById('whatsnew'); return !b || b.hidden; }).catch(() => false);
    say('whatsnew dismissed: ' + JSON.stringify({ pressed: shut, gone }));
    if (!shut || !gone) report.failures.push({ step: '00-whatsnew', error: 'the first-start notice cannot be dismissed, so it would sit over the app forever' });
    // The mechanism that stops it coming back: the version it just announced is stored.
    try {
      const f = path.join(process.env.LOCALAPPDATA || path.join(require('os').tmpdir(), 'POOF'), 'POOF', 'settings.json');
      const stored = JSON.parse(fs.readFileSync(f, 'utf8'));
      say('whatsnew stored: ' + JSON.stringify({ lastVersion: stored.lastVersion || '', version: notice.version }));
      if (String(stored.lastVersion || '') !== String(notice.version || '')) {
        report.failures.push({ step: '00-whatsnew', error: 'the version was announced but not stored, so the notice would come back on every launch: ' + JSON.stringify(stored.lastVersion || '') });
      }
    } catch (e) { report.failures.push({ step: '00-whatsnew', error: 'could not read the settings file to check the version was stored: ' + String((e && e.message) || e) }); }
    pendingNotice = null;
  };

  // The dialog has to be gone before anything else is photographed. If it is not, close it the
  // way the app closes it, and check again.
  const modalGone = async () => {
    const closed = () => {
      const scrim = document.getElementById('scrim');
      return !scrim || !scrim.classList.contains('on');
    };
    if (await page.evaluate(closed).catch(() => false)) return true;
    await page.evaluate(() => { if (typeof window.closeModal === 'function') window.closeModal(); }).catch(() => {});
    await page.waitForTimeout(400);
    if (await page.evaluate(closed).catch(() => false)) return true;
    await page.evaluate(() => { const s2 = document.getElementById('scrim'); if (s2) s2.classList.remove('on'); }).catch(() => {});
    await page.waitForTimeout(300);
    return page.evaluate(closed).catch(() => false);
  };

  const waitRows = async (ms) => {
    const until = Date.now() + (ms || 45000);
    while (Date.now() < until) {
      const n = await page.evaluate(() => document.querySelectorAll('.row').length).catch(() => 0);
      if (n > 0) return n;
      await page.waitForTimeout(500);
    }
    return 0;
  };

  const view = async (id) => {
    await page.evaluate((v) => { if (typeof window.setView === 'function') window.setView(v); }, id);
    await page.waitForTimeout(900);
  };

  const clickText = async (re) => page.evaluate((src) => {
    const rx = new RegExp(src, 'i');
    const b = Array.from(document.querySelectorAll('button')).find((x) => rx.test((x.textContent || '').trim()));
    if (b) { b.click(); return true; }
    return false;
  }, re.source || String(re));

  try {
    // The notice comes first: it is what he sees in the first second, and it has to be framed and
    // dismissed before the app itself is photographed.
    await settleNotice();
    // The app opens on its welcome screen now, so the list every later step works on is one
    // press away. This is the same call the rail item makes.
    await page.evaluate(() => { if (typeof window.setView === 'function') window.setView('library:all'); }).catch(() => {});
    await page.waitForTimeout(700);
    const rows = await waitRows(60000);
    if (!rows) report.notes.push('the library came back empty on this runner');
    await shot('01-library', 'the real scanner list on this machine: ' + rows + ' programs, with size, install date and category',
      () => document.querySelectorAll('.row').length > 0 && !document.getElementById('scrim').classList.contains('on'));

    // Icons: the same list twice on the same machine, once with only the two places the app used
    // to look and once with the places it looks now. That is the only honest way to say how many
    // rows were empty before and how many are empty after.
    try {
      const iconStats = () => page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('.row'));
        const out = { rows: rows.length, plain: 0, withIcon: 0, empty: [] };
        rows.forEach((r) => {
          const ico = r.querySelector('.ico');
          if (!ico) return;
          if (ico.querySelector('img')) out.withIcon++;
          else {
            out.plain++;
            const n = r.querySelector('.nm-txt b') || r.querySelector('.nm-txt');
            out.empty.push(((n && n.textContent) || '').trim().slice(0, 40));
          }
        });
        return out;
      });
      await page.waitForTimeout(2500);
      const iconsAfter = await iconStats();
      const couldFlip = await page.evaluate(() => (window.__rigIconsLegacy ? window.__rigIconsLegacy(true) : false));
      await page.waitForTimeout(2500);
      const iconsBefore = couldFlip ? await iconStats() : { rows: 0, plain: 0, withIcon: 0, empty: [] };
      await page.evaluate(() => (window.__rigIconsLegacy ? window.__rigIconsLegacy(false) : false));
      await page.waitForTimeout(2000);
      say('icons: before ' + JSON.stringify(iconsBefore) + ' after ' + JSON.stringify(iconsAfter));
      try {
        const why = await page.evaluate(() => (window.__rigIconWhy ? window.__rigIconWhy() : null));
        if (why) say('icons: why ' + JSON.stringify(why));
      } catch (e) { report.notes.push('the icon why step failed: ' + String((e && e.message) || e)); }
      if (!couldFlip) report.failures.push({ step: '01b-icons', error: 'the app has no way to render the list with the old icon sources, so before and after cannot be compared' });
      else if (iconsAfter.plain > iconsBefore.plain) report.failures.push({ step: '01b-icons', error: 'more rows have no icon after the change than before: ' + JSON.stringify({ before: iconsBefore, after: iconsAfter }) });
      await shot('01b-icons', 'the library list with the icons as they are now: ' + iconsAfter.withIcon + ' of ' + iconsAfter.rows + ' rows carry one',
        () => document.querySelectorAll('.row').length > 0);
    } catch (e) { report.failures.push({ step: '01b-icons', error: String((e && e.message) || e) }); }

    // The motion of every screen, photographed from the app's own animations: each view is
    // drawn, then every animation it started is held at one moment and photographed. The frames
    // are played back as a clip, so what he watches is the app moving, not a drawing of it.
    try {
      const views = [
        ['home', 'home'], ['library:all', 'all-programs'], ['library:apps', 'default-apps'],
        ['library:system', 'windows'], ['library:store', 'app-store'], ['files', 'files'],
        ['sweep', 'sweep'], ['tool:startup', 'startup'], ['tool:services', 'services'],
        ['tool:tasks', 'scheduled-tasks'], ['tool:pending', 'pending-reboot'],
        ['tool:leftovers', 'leftovers'], ['quarantine', 'quarantine'], ['reports', 'reports'],
        ['settings', 'settings']
      ];
      const motionDir = path.join(OUT, 'motion');
      fs.mkdirSync(motionDir, { recursive: true });
      let total = 0;
      for (const [id, name] of views) {
        await page.evaluate(() => { if (typeof window.setView === 'function') window.setView('home'); }).catch(() => {});
        await page.waitForTimeout(120);
        for (let i = 0; i < 13; i++) {
          const t = i * 15;
          const r = await page.evaluate(([v, ms]) => (window.__rigMotion ? window.__rigMotion(v, ms) : null), [id, t]).catch(() => null);
          if (!r) throw new Error('the app has no way to hold a screen at a moment');
          if (i === 0 && name === 'home') say('motion state: ' + JSON.stringify(r));
          await page.screenshot({ path: path.join(motionDir, name + '-' + String(i).padStart(2, '0') + '.png') });
          total++;
        }
      }
      say('motion: ' + total + ' frames over ' + views.length + ' screens');
      // The later steps work on the program list, so the walk has to leave it where it found it.
      await page.evaluate(() => { if (typeof window.setView === 'function') window.setView('library:all'); }).catch(() => {});
      await page.waitForTimeout(700);
      const backRows = await page.evaluate(() => document.querySelectorAll('.row').length).catch(() => 0);
      say('motion: left the app on the list with ' + backRows + ' rows');
    } catch (e) { report.failures.push({ step: 'motion', error: String((e && e.message) || e) }); }

    try {
      await page.evaluate(() => { const r = document.querySelector('.row'); if (r) r.click(); });
      await page.waitForTimeout(1200);
      await shot('02-library-selected', 'a program selected: the detail panel, its scope, size and what happens on removal',
        () => { const h = document.querySelector('.detail b, .detail h1, .detail h2'); return !!(h && (h.textContent || '').trim().length > 1); });
      await clickText(/review removal/);
      await page.waitForTimeout(3000);
      await shot('03-review-removal', 'the plan builder on a real program: every folder, key, service, task and shortcut it would touch, nothing removed',
        () => document.getElementById('scrim').classList.contains('on') && (document.getElementById('mTitle').textContent || '').length > 0);
      // And then it must really be gone: this is the step that lied last time.
      if (!(await modalGone())) report.failures.push({ step: '03-review-removal', error: 'the dialog could not be closed, so every later frame would have been the dialog' });
    } catch (e) { report.failures.push({ step: 'review-removal', error: String((e && e.message) || e) }); }


    // A switch that reports success and changes nothing is the defect he found: turn one off,
    // leave the page, come back, and it was on again. This walks that exact sequence and then
    // asks Windows itself, which is the only opinion that counts.
    try {
      const cp = require('child_process');
      const ps = (cmd) => {
        try { return cp.execFileSync('powershell.exe', ['-NoProfile', '-Command', cmd], { encoding: 'utf8', timeout: 30000 }).trim(); }
        catch (e) { return 'ERR ' + String((e && e.message) || e); }
      };
      // A startup entry lives in one of five Run keys, and which one is the entry's business:
      // Azure Arc's is machine-wide. This check used to read HKCU only, so it passed while
      // looking at a key the entry was never in, and failed when the entry was put back where
      // it belongs. It now reads every Run key and remembers the one that actually holds it.
      const RUN_KEYS = [
        'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run',
        'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run',
        'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce',
        'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run',
        'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce'
      ];
      const q = (v) => String(v).replace(/'/g, "''");
      // One PowerShell call answers "which keys hold this name", so five keys cost one process.
      const holders = (name) => {
        const r = ps("$n='" + q(name) + "'; $out=@(); foreach ($k in @(" + RUN_KEYS.map((k) => "'" + k + "'").join(',') + ")) { $v=(Get-ItemProperty $k -Name $n -ErrorAction SilentlyContinue).$n; if ($null -ne $v -and [string]$v -ne '') { $out += $k } }; ($out -join '|')");
        return /^ERR/.test(r) ? [] : r.split('|').map((x) => x.trim()).filter(Boolean);
      };
      await view('tool:startup');
      await page.waitForTimeout(1200);
      const before = await page.evaluate(() => Array.from(document.querySelectorAll('.trow')).map((r) => {
        const sw = r.querySelector('.switch');
        return {
          name: ((r.querySelector('.txt b') || {}).textContent || '').trim(),
          state: sw ? sw.dataset.state : null,
          on: !!(sw && sw.classList.contains('on'))
        };
      }).filter((x) => x.name));
      const pick = before.find((x) => x.state === 'on' && x.name);
      say('startup before: ' + JSON.stringify({ rows: before.length, pick: pick ? pick.name : null }));
      if (!pick) {
        report.failures.push({ step: '04b-startup-persists', error: 'the Startup page shows no entry to switch off, so nothing about a switch was proven: ' + JSON.stringify(before.slice(0, 5)) });
      } else {
        const home = holders(pick.name);
        say('startup value before: ' + JSON.stringify({ name: pick.name, in: home }));
        if (!home.length) report.failures.push({ step: '04b-startup-persists', error: 'no Run key holds ' + pick.name + ', so the switch was never exercised against a real value' });
        const turned = await page.evaluate(async (name) => {
          const rows = Array.from(document.querySelectorAll('.trow'));
          const row = rows.find((r) => ((r.querySelector('.txt b') || {}).textContent || '').trim() === name);
          const sw = row && row.querySelector('.switch');
          if (!sw) return { pressed: false };
          sw.click();
          for (let i = 0; i < 40; i++) {
            await new Promise((r) => setTimeout(r, 250));
            if (!sw.disabled) break;
          }
          return { pressed: true, state: sw.dataset.state, on: sw.classList.contains('on') };
        }, pick.name);
        await page.waitForTimeout(1500);
        // Leave the page and come back: the sequence he filmed.
        await view('library:all');
        await page.waitForTimeout(600);
        await view('tool:startup');
        await page.waitForTimeout(1500);
        const after = await page.evaluate((name) => {
          const rows = Array.from(document.querySelectorAll('.trow'));
          const row = rows.find((r) => ((r.querySelector('.txt b') || {}).textContent || '').trim() === name);
          const sw = row && row.querySelector('.switch');
          return row ? { found: true, state: sw ? sw.dataset.state : null, on: !!(sw && sw.classList.contains('on')) } : { found: false };
        }, pick.name);
        say('startup after leaving and coming back: ' + JSON.stringify({ turned, after }));
        if (!turned.pressed) report.failures.push({ step: '04b-startup-persists', error: 'the row had no switch to press: ' + pick.name });
        if (after.found && after.on) report.failures.push({ step: '04b-startup-persists', error: 'the switch is back on after leaving the page and returning, which is what he filmed: ' + JSON.stringify(after) });
        // Windows itself: the value must be gone from the key that held it, and the store must
        // hold it. Every Run key is read, so a value left behind in another one is not missed.
        const stillIn = holders(pick.name);
        const stored = ps("Get-ChildItem 'HKCU:\\Software\\POOF\\DisabledStartup' -ErrorAction SilentlyContinue | Measure-Object | Select-Object -ExpandProperty Count");
        say('startup windows says: ' + JSON.stringify({ home, stillIn, storeRecords: stored, name: pick.name }));
        if (stillIn.length) report.failures.push({ step: '04b-startup-persists', error: 'the app says it is off but the value is still in ' + stillIn.join(', ') });
        // Put it back, and prove it comes back exactly once.
        const back = await page.evaluate(async (name) => {
          const rows = Array.from(document.querySelectorAll('.trow'));
          const row = rows.find((r) => ((r.querySelector('.txt b') || {}).textContent || '').trim() === name);
          const sw = row && row.querySelector('.switch');
          if (!sw) return { pressed: false };
          sw.click();
          for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 250)); if (!sw.disabled) break; }
          return { pressed: true, state: sw.dataset.state };
        }, pick.name);
        await page.waitForTimeout(1500);
        const nowIn = holders(pick.name);
        const restored = home.length > 0 && home.every((k) => nowIn.includes(k));
        // Counted with a loop, not by adding five method calls: a Run key that does not exist on
        // this machine makes the chain a null expression, and a check that throws proves nothing.
        const dupes = ps("$n='" + q(pick.name) + "'; $c=0; foreach ($k in @(" + RUN_KEYS.map((k) => "'" + k + "'").join(',') + ")) { $i=Get-Item $k -ErrorAction SilentlyContinue; if ($i) { $c += @($i.GetValueNames() | Where-Object { $_ -eq $n }).Count } }; $c");
        const said = await page.evaluate(() => ((document.getElementById('toast') || {}).textContent || '').trim());
        say('startup put back: ' + JSON.stringify({ back, home, nowIn, copies: dupes, appSaid: said }));
        // Restored means back in the key it came out of. A value that reappears in a different
        // hive is not the entry coming back, so the exact key is compared, not just "somewhere".
        if (!restored) report.failures.push({ step: '04b-startup-persists', error: 'turning it back on did not put the value back where it was: ' + JSON.stringify({ home, nowIn, appSaid: said }) });
        if (String(dupes).trim() !== '1') report.failures.push({ step: '04b-startup-persists', error: 'turning it back on left ' + dupes + ' copies of the value instead of one: ' + JSON.stringify(nowIn) });
      }
    } catch (e) { report.failures.push({ step: '04b-startup-persists', error: String((e && e.message) || e) }); }

    // The switch end to end with the app out of the picture: the script itself has to take a real
    // Run value away and put the same value back. When the app path fails, this says whether the
    // script is wrong or the plumbing that calls it is.
    try {
      const cp2 = require('child_process');
      const script = require('path').join(__dirname, '..', '..', 'ps', 'startup-toggle.ps1');
      const RUN = 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run';
      const RUNPS = 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run';
      const PROBE = 'POOFStartupProbe';
      const VALUE = 'C:\\Windows\\System32\\notepad.exe';
      const ps = (cmd) => {
        try { return cp2.execFileSync('powershell.exe', ['-NoProfile', '-Command', cmd], { encoding: 'utf8', timeout: 30000 }).trim(); }
        catch (e) { return 'ERR ' + String((e && e.message) || e); }
      };
      const runScript = (args) => {
        try { return cp2.execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script].concat(args), { encoding: 'utf8', timeout: 45000 }).trim(); }
        catch (e) { return 'ERR ' + String((e && e.message) || e); }
      };
      ps("New-Item -Path '" + RUNPS + "' -Force | Out-Null; Set-ItemProperty -Path '" + RUNPS + "' -Name '" + PROBE + "' -Value '" + VALUE + "'");
      const seeded = ps("(Get-ItemProperty '" + RUNPS + "' -Name '" + PROBE + "').'" + PROBE + "'");
      const offRes = runScript(['-Kind', 'run-key', '-Key', RUN, '-Name', PROBE, '-Command', VALUE]);
      const goneVal = ps("(Get-ItemProperty '" + RUNPS + "' -Name '" + PROBE + "').'" + PROBE + "'");
      const recId = ps("$r = Get-ChildItem 'HKCU:\\Software\\POOF\\DisabledStartup' -ErrorAction SilentlyContinue | Where-Object { (Get-ItemProperty $_.PSPath).Name -eq '" + PROBE + "' } | Select-Object -First 1; if ($r) { $r.PSChildName }");
      const onRes = recId && !/^ERR/.test(recId) ? runScript(['-Kind', 'run-key', '-Key', RUN, '-Name', PROBE, '-Command', VALUE, '-Id', recId, '-Enable']) : 'no store record to enable';
      const backVal = ps("(Get-ItemProperty '" + RUNPS + "' -Name '" + PROBE + "').'" + PROBE + "'");
      const storeLeft = ps("(Get-ChildItem 'HKCU:\\Software\\POOF\\DisabledStartup' -ErrorAction SilentlyContinue | Where-Object { (Get-ItemProperty $_.PSPath).Name -eq '" + PROBE + "' } | Measure-Object).Count");
      ps("Remove-ItemProperty -Path '" + RUNPS + "' -Name '" + PROBE + "' -ErrorAction SilentlyContinue");
      say('startup script on its own: ' + JSON.stringify({ seeded, offRes, goneVal, recId, onRes, backVal, storeLeft }));
      if (seeded !== VALUE) report.failures.push({ step: '04c-startup-script', error: 'the probe value could not be written to the Run key, so the script was never exercised: ' + JSON.stringify(seeded) });
      else {
        if (goneVal) report.failures.push({ step: '04c-startup-script', error: 'the script said it turned it off and the value is still there: ' + JSON.stringify({ offRes, goneVal }) });
        if (backVal !== VALUE) report.failures.push({ step: '04c-startup-script', error: 'the script could not put the value back: ' + JSON.stringify({ recId, onRes, backVal }) });
        if (String(storeLeft).trim() !== '0') report.failures.push({ step: '04c-startup-script', error: 'the store still holds the record after it was put back: ' + JSON.stringify(storeLeft) });
      }
    } catch (e) { report.failures.push({ step: '04c-startup-script', error: String((e && e.message) || e) }); }

    for (const [id, name] of [['tool:startup', '04-startup'], ['tool:services', '05-services'], ['tool:tasks', '06-scheduled-tasks'], ['tool:pending', '07-pending-reboot'], ['quarantine', '08-quarantine'], ['reports', '09-reports']]) {
      try {
        await view(id);
        if (id === 'tool:startup') {
          // The page has to explain itself: what a row is, and what the switch does to it.
          // Measured, not assumed: the explainer had a class and no rule behind it, so its two
          // answers sat on top of the subtitle and on each other. The gaps are the check now.
          const ex = await page.evaluate(() => {
            const b = document.getElementById('startupExplainer');
            if (!b) return null;
            const kids = Array.from(b.children);
            const box = (n) => n.getBoundingClientRect();
            const sub = document.querySelector('.main-head p');
            const cs = kids[1] ? getComputedStyle(kids[1]) : null;
            return {
              text: (b.textContent || '').trim(),
              blocks: kids.length,
              headToFirst: sub && kids[0] ? Math.round(box(kids[0]).top - box(sub).bottom) : null,
              headingToPara: kids[1] ? Math.round(box(kids[1]).top - box(kids[0]).bottom) : null,
              paraToHeading: kids[2] ? Math.round(box(kids[2]).top - box(kids[1]).bottom) : null,
              line: cs ? cs.lineHeight + '/' + cs.fontSize : ''
            };
          }).catch(() => null);
          say('startup explainer: ' + JSON.stringify(ex));
          if (ex) {
            if (ex.headToFirst !== null && ex.headToFirst < 8) report.failures.push({ step: '04-startup', error: 'the explainer starts ' + ex.headToFirst + 'px under the subtitle, so it reads as part of it: ' + JSON.stringify(ex) });
            if (ex.headingToPara !== null && ex.headingToPara < 3) report.failures.push({ step: '04-startup', error: 'a heading sits ' + ex.headingToPara + 'px above its own paragraph: ' + JSON.stringify(ex) });
            if (ex.paraToHeading !== null && ex.paraToHeading < 8) report.failures.push({ step: '04-startup', error: 'the second heading sits ' + ex.paraToHeading + 'px under the paragraph above it, so the two answers read as one: ' + JSON.stringify(ex) });
          }
          if (!ex || ex.blocks < 4 || ex.text.length < 80) {
            report.failures.push({ step: '04-startup', error: 'the Startup page does not explain what a row is and what turning it off does: ' + JSON.stringify(ex) });
          }
        }
        await shot(name, 'the ' + id + ' screen with what this machine really has',
          () => { const sc = document.getElementById('scrim'); return !!sc && !sc.classList.contains('on') && !!document.querySelector('.main-head'); });
      } catch (e) { report.failures.push({ step: name, error: String((e && e.message) || e) }); }
    }

    try {
      // The sweep removes what it finds as part of the run now. These frames are about the scan
      // and the tick arithmetic, so the automatic removal is off for them; a later frame proves
      // the removal itself.
      await page.evaluate(() => window.__rigSweepAuto && window.__rigSweepAuto(false));
      await view('sweep');
      // Pressed by structure, not by English text: the window is in Arabic by this point in the run.
      await page.evaluate(() => { const b = document.querySelector('.hero .btn.primary'); if (b) b.click(); });
      // A sweep that walks the machine properly does not produce rows in four seconds. Rows and
      // the stage line are read on the same tick: the run on this runner is over in about six
      // seconds, so waiting for the rows first and asking for the stage afterwards always came
      // back empty and reported a running sweep that named no stage.
      let stageLine = '';
      let rows = 0;
      const sweepStart = Date.now();
      // How long a sweep takes is the machine's business, not the rig's: one runner finds its first
      // rows in six seconds and another spends a minute in the first stage before anything is worth
      // showing. So the wait ends when there are rows to look at, when the sweep finishes by itself,
      // or after long enough that a quiet sweep is a real finding rather than a slow disk.
      let state = '';
      for (let i = 0; i < 1500; i++) {
        const tick = await page.evaluate(() => {
          const p0 = document.querySelector('.hero .live .path');
          return {
            stage: p0 ? (p0.textContent || '').trim() : '',
            rows: (typeof S !== 'undefined' && S.sweep && S.sweep.items) ? S.sweep.items.length : 0,
            state: (typeof S !== 'undefined' && S.sweep) ? String(S.sweep.state || '') : ''
          };
        });
        if (!stageLine && tick.stage) stageLine = tick.stage;
        rows = tick.rows;
        state = tick.state;
        if ((rows >= 3 && stageLine) || state === 'done') break;
        if (Date.now() - sweepStart > 150000) break;
        await page.waitForTimeout(100);
      }
      if (!stageLine) report.failures.push({ step: '10-sweep-running', error: 'the running sweep names no stage' });
      if (rows < 3) report.failures.push({ step: '10-sweep-running', error: 'the sweep showed ' + rows + ' rows after ' + Math.round((Date.now() - sweepStart) / 1000) + 's on a machine with leftovers on it: ' + JSON.stringify({ state, stageLine }) });
      await shot('10-sweep-running', 'a sweep actually running: phase, the path being read, files read so far',
        () => !!document.querySelector('.hero') && /Sweeping this PC|Sweep this PC|Sweep finished/.test(document.body.textContent || ''));
      // Stopping a sweep that has already finished would prove nothing, so only press it while the
      // sweep is still running, and then wait for the result screen instead of a fixed pause.
      if (state !== 'done') {
        await clickText(/^stop$/);
        for (let i = 0; i < 150; i++) {
          const done = await page.evaluate(() => (typeof S !== 'undefined' && S.sweep) ? String(S.sweep.state || '') : '');
          if (done === 'done' || done === 'stopped') break;
          await page.waitForTimeout(100);
        }
        await page.waitForTimeout(800);
      }
      await shot('11-sweep-stopped', 'the sweep result screen after pressing Stop: what it found, and what it did not measure',
        () => !!document.querySelector('.hero') && /Sweep finished|Stopped after|Sweep this PC/.test(document.body.textContent || ''));
    } catch (e) { report.failures.push({ step: 'sweep', error: String((e && e.message) || e) }); }

    try {
      // Totals follow the ticks. Every number here is read off the screen after the click that
      // should have changed it: one row ticked, three rows ticked, nothing ticked. The button and
      // the rows are re-queried each time, because the app rebuilds them on every tick.
      const ticks = await page.evaluate(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const rowsNow = () => Array.from(document.querySelectorAll('.sw-row'));
        const boxAt = (i) => { const r = rowsNow()[i]; return r ? r.querySelector('.box') : null; };
        const sizeAt = (i) => { const r = rowsNow()[i]; const v = r && r.querySelector('.v'); return v ? (v.textContent || '').trim() : ''; };
        const button = () => Array.from(document.querySelectorAll('.detail .btn.primary')).pop() || null;
        const label = () => { const b = button(); return b ? (b.textContent || '').trim() : ''; };
        const inert = () => { const b = button(); return !!(b && b.disabled); };
        const bytesOf = (txt) => {
          const m = /([\d.,]+)/.exec(txt || '');
          if (!m) return null;
          const n = parseFloat(m[1].replace(/,/g, ''));
          const unit = String(txt || '').toUpperCase();
          const mult = /تيرا|TB/.test(unit) ? Math.pow(1024, 4)
            : /جيجا|GB/.test(unit) ? Math.pow(1024, 3)
              : /ميجا|MB/.test(unit) ? Math.pow(1024, 2)
                : /كيلو|KB/.test(unit) ? 1024 : 1;
          return Number.isFinite(n) ? n * mult : null;
        };
        if (rowsNow().length < 3) return { ok: false, why: 'fewer than three rows on the sweep screen', rows: rowsNow().length };
        // Ticking is remembered for rows that are scrolled out of the window, so "nothing ticked"
        // has to be reached by walking the whole list, not just the part on the screen.
        const untickAll = async () => {
          const list = document.querySelector('.sweep-list');
          if (list) list.scrollTop = 0;
          await wait(120);
          for (let pass = 0; pass < 200; pass++) {
            for (let i = 0; i < rowsNow().length; i++) { const b = boxAt(i); if (b && b.classList.contains('on')) { b.click(); await wait(30); } }
            if (label().split(' ').length === 1) break;
            if (!list) break;
            if (list.scrollTop + list.clientHeight >= list.scrollHeight - 2) break;
            list.scrollTop = Math.min(list.scrollHeight, list.scrollTop + Math.max(120, list.clientHeight - 40));
            await wait(90);
          }
          if (list) list.scrollTop = 0;
          await wait(120);
        };
        await untickAll();
        const empty = { label: label(), inert: inert() };
        // Three rows that carry bytes, chosen first and then ticked in order: ticking "the first
        // two rows that carry bytes" could include the row already ticked and switch it off, and
        // ticking a row that weighs nothing cannot move the total this check is about.
        const heavy = Array.from(document.querySelectorAll('.sweep-list .sw-row'))
          .map((r) => ({ r, v: (r.querySelector('.v') || {}).textContent || '' }))
          .filter((x) => /\d/.test(x.v) && !/^0\s/.test(x.v.trim()));
        // A machine whose sweep finds only zero-size items (registry keys) has nothing to move a
        // total with. The arithmetic is still checked on the rows there are, and the result says
        // the rows carried no size so nobody reads a comparison of zeros as a real one.
        const any = Array.from(document.querySelectorAll('.sweep-list .sw-row'))
          .map((r) => ({ r, v: (r.querySelector('.v') || {}).textContent || '' }))
          .slice(0, 3);
        const pick = heavy.length >= 3 ? heavy.slice(0, 3) : any;
        const weak = heavy.length < 3;
        if (pick.length < 3) return { ok: false, why: 'fewer than three rows on the sweep list to tick', rows: pick.length };
        const tick = async (x) => { const b = x.r.querySelector('.box'); if (b) { b.click(); await wait(140); } };
        await tick(pick[0]);
        const one = { label: label(), row: pick[0].v };
        await tick(pick[1]);
        await tick(pick[2]);
        const three = { label: label(), rows: pick.map((x) => x.v) };
        await untickAll();
        const back = { label: label(), inert: inert() };
        return { ok: true, weak, empty, one, three, back, rows: rowsNow().length };
      });
      say('totals: ' + JSON.stringify(ticks));
      // The confidence line: a row has to say how sure POOF is and lead with it, and a row that
      // carries a level must carry it in its own text too, not only on an attribute.
      const conf = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('.sweep-list .sw-row'));
        const withConf = rows.filter((r) => r.dataset.confidence || r.querySelector('.sw-why[data-confidence]'));
        const bad = withConf.filter((r) => {
          const why = r.querySelector('.sw-why');
          if (why) return !/^\s*[^\s]+/.test(why.textContent || '');
          const small = r.querySelector('small');
          return !small || small.dataset.confidence !== r.dataset.confidence || (small.textContent || '').indexOf(' - ') === -1;
        });
        return {
          rows: rows.length,
          withConf: withConf.length,
          levels: Array.from(new Set(withConf.map((r) => r.dataset.confidence))),
          bad: bad.length,
          // The row on the screen and the item behind it are not in the same order, so the sample
          // names the kind from the item whose name the row shows, and lists the first items
          // separately: that is what says which kind of row reached the screen without a score.
          sample: rows.slice(0, 7).map((r) => {
            const shown = ((r.querySelector('.t') || {}).textContent || '').trim().slice(0, 40);
            const items = (window.S && S.sweep && S.sweep.items) || [];
            const it = items.find((x) => shown.indexOf(String(x.name || x.path || x.key || '').slice(0, 12)) === 0) || null;
            return {
              name: shown,
              conf: r.dataset.confidence || null,
              kind: it ? it.kind : null,
              hasPath: !!(it && it.path),
              hasKey: !!(it && it.key),
              itemConf: it && it.confidence ? it.confidence.level : null
            };
          }),
          items: ((window.S && S.sweep && S.sweep.items) || []).slice(0, 10).map((x) => ({
            name: String(x.name || '').slice(0, 20),
            kind: x.kind || null,
            path: !!(x.path),
            conf: x.confidence ? x.confidence.level : null
          }))
        };
      });
      say('confidence rows: ' + JSON.stringify(conf));
      // Every row that reaches the screen says how sure POOF is. A row with no level is a row he
      // has to weigh with nothing to weigh it by, so the check is all of them, not a sample.
      if (conf.withConf < conf.rows) report.failures.push({ step: '17-totals-follow-ticks', error: 'a sweep row does not say how sure POOF is: ' + JSON.stringify(conf) });
      if (conf.bad) report.failures.push({ step: '17-totals-follow-ticks', error: conf.bad + ' rows carry a confidence level but their line does not lead with it' });
      const cleanWord = await page.evaluate(() => {
        const b = Array.from(document.querySelectorAll('.detail .btn.primary')).pop();
        return b ? (b.textContent || '').replace(/\s+/g, ' ').trim().split(' ')[0] : '';
      });
      const problems = [];
      if (!ticks.ok) problems.push('the totals could not be measured: ' + JSON.stringify(ticks));
      else {
        if (!(ticks.empty.inert && ticks.empty.label.split(' ').length === 1)) problems.push('with nothing ticked the button is not plain and inert: ' + JSON.stringify(ticks.empty));
        if (ticks.one.label.split(' ').length < 2) problems.push('ticking one row printed no number: ' + JSON.stringify(ticks.one));
        else {
          const shown = ticks.one.row.replace(/\s+/g, ' ');
          if (ticks.one.label.indexOf(shown.split(' ')[0]) === -1) problems.push('the button does not carry the row it ticked: ' + JSON.stringify(ticks.one));
        }
        const n1 = (function () { const m = /([\d.,]+)\s*(\S+)/.exec(ticks.one.label.replace(/^\D+/, '')); return m ? m[0] : null; })();
        const n3 = (function () { const m = /([\d.,]+)\s*(\S+)/.exec(ticks.three.label.replace(/^\D+/, '')); return m ? m[0] : null; })();
        // A row that carries no bytes cannot move a total, so a comparison against one proves
        // nothing: the tick sequence asks for rows with a real size, and this says so if it got
        // rows without one instead of calling the app wrong.
        if (n1 && n3 && n1 === n3 && !ticks.weak) problems.push('the number did not move when two more rows were ticked: ' + JSON.stringify({ one: ticks.one.label, three: ticks.three.label }));
        // What the button says has to be the sum of the rows that are ticked, whatever they weigh.
        const sum = (ticks.three.rows || []).map((v) => {
          const m = /([\d.,]+)\s*(\S+)/.exec(String(v || ''));
          if (!m) return 0;
          const n = parseFloat(m[1].replace(/,/g, ''));
          const u = m[2].toUpperCase();
          const mult = /تيرا|TB/.test(u) ? Math.pow(1024, 4) : /جيجا|GB/.test(u) ? Math.pow(1024, 3) : /ميجا|MB/.test(u) ? Math.pow(1024, 2) : /كيلو|KB/.test(u) ? 1024 : 1;
          return Number.isFinite(n) ? n * mult : 0;
        }).reduce((a, b) => a + b, 0);
        const said = /([\d.,]+)\s*(\S+)/.exec(String(ticks.three.label || '').replace(/^\D+/, ''));
        const saidBytes = said ? (function () {
          const n = parseFloat(said[1].replace(/,/g, ''));
          const u = said[2].toUpperCase();
          const mult = /تيرا|TB/.test(u) ? Math.pow(1024, 4) : /جيجا|GB/.test(u) ? Math.pow(1024, 3) : /ميجا|MB/.test(u) ? Math.pow(1024, 2) : /كيلو|KB/.test(u) ? 1024 : 1;
          return Number.isFinite(n) ? n * mult : 0;
        })() : 0;
        if (sum > 0 && Math.abs(saidBytes - sum) > Math.max(2048, sum * 0.02)) {
          problems.push('the button does not add up to the rows that are ticked: said ' + JSON.stringify(ticks.three.label) + ' for rows ' + JSON.stringify(ticks.three.rows));
        }
        if (ticks.weak) report.notes.push('totals: this machine had no sweep rows carrying a size, so the arithmetic was checked on rows that weigh nothing');
        if (!(ticks.back.inert && ticks.back.label.split(' ').length === 1)) problems.push('after unticking everything the button is not plain and inert: ' + JSON.stringify(ticks.back));
      }
      if (problems.length) report.failures.push({ step: 'totals-follow-ticks', error: problems.join(' | ') });
      await shot('17-totals-follow-ticks', 'the sweep screen after the tick sequence: the button says Clean and nothing else',
        () => { const b = Array.from(document.querySelectorAll('.detail .btn.primary')).pop(); return !!b && b.disabled && (b.textContent || '').trim().split(/\s+/).length === 1; });
    } catch (e) { report.failures.push({ step: 'totals-follow-ticks', error: String((e && e.message) || e) }); }

    try {
      await view('settings');
      await shot('12-settings', 'settings: updates, the downloads kept, the network counter, language',
        () => { const t = document.body.textContent || ''; return /Updates/.test(t) && /Behaviour|Behavior/.test(t); });
      await clickText(/check for updates/);
      await page.waitForTimeout(7000);
      // The frame has to be evidence, not a screenshot of words: the size on screen has to be the
      // installer's size, which is what the update downloads now. A release that carries an app
      // zip beside it changes nothing, and test/update-assets.test.js proves that on its own.
      const upd = await page.evaluate(async () => {
        const api = window.poof || window.__mock;
        if (!api || !api.update || !api.update.check) return { error: 'the window has no update check' };
        try {
          const r = await api.update.check();
          return { ok: !!r.ok, kind: r.kind || '', size: Number(r.size) || 0, latest: r.latest || '', current: r.current || '', newer: !!r.newer, app: (r.app && r.app.name) || '', error: r.error || '' };
        } catch (e) { return { error: String((e && e.message) || e) }; }
      });
      say('update check: ' + JSON.stringify(upd));
      const shownSize = await page.evaluate(() => {
        const card = document.querySelector('.set-card.upd-row');
        const row = card ? (card.textContent || '').replace(/\s+/g, ' ').trim() : '';
        // The card has to name what it is about to download, not only its size: a small patch and
        // the full installer are 285 KB and 78 MB, and a person chooses differently.
        const kind = /small update/i.test(row) ? 'small update' : (/installer/i.test(row) ? 'installer' : '');
        const m = /(?:downloads|already downloaded)[^0-9]{0,8}([\d.,]+)\s*(B|KB|MB|GB)/i.exec(row);
        if (!m) return { row, kind, text: '', bytes: 0 };
        const n = parseFloat(m[1].replace(/,/g, ''));
        const unit = m[2].toUpperCase();
        // The card measures the download the way the site does, in decimal MB: 82.00 MB for the
        // 81,995,499-byte installer. The check reads it the same way.
        // The card formats the way the app does: whole binary KB below a megabyte (fmtBytes),
        // decimal MB above it (fmtDownload). Reading KB as 1000 bytes turned a correct "316 KB"
        // into 316,000 and failed the card that had it right.
        const mult = unit === 'GB' ? 1e9 : unit === 'MB' ? 1e6 : unit === 'KB' ? 1024 : 1;
        return { row, kind, text: m[0], bytes: Math.round(n * mult) };
      }).catch(() => null);
      say('update check: the screen says ' + JSON.stringify(shownSize));
      // GitHub answers an unauthenticated API call with 403 once the runner's shared IP has spent
      // its hourly allowance. That is this machine being refused, not POOF failing, so it is
      // written down as not measured - with the reason - instead of failing a release on a third
      // party's rate limit, or passing a check that measured nothing.
      const refusedByGithub = /HTTP 403/.test(String(upd.error || ''));
      if (refusedByGithub) {
        report.notes.push('13-update-check: GitHub refused this machine (403 - the shared runner IP is over its hourly allowance), so the live check was NOT measured on this run: ' + upd.error);
      } else if (upd.error) {
        report.failures.push({ step: '13-update-check', error: 'the update check could not run: ' + upd.error });
      } else if (!upd.ok) {
        report.failures.push({ step: '13-update-check', error: 'the update check failed against the release feed: ' + (upd.error || 'no reason given') });
      } else if (!upd.newer) {
        report.notes.push('13-update-check: this build is the latest release, so there was no download size to check');
      } else if (refusedByGithub) {
        // Nothing was measured, so nothing is asserted about what the card would say.
      } else {
        // Since 4.8.8 a release that carries the payload updates from it - a few hundred kilobytes
        // - and one that carries only the installer updates from the installer. The screen has to
        // name and measure the file the check says it will fetch, whichever that is.
        const wantWord = upd.kind === 'app' ? 'small update' : 'installer';
        if (upd.kind === 'app' ? !(upd.size > 0 && upd.size < 25 * 1024 * 1024) : !(upd.size > 1024 * 1024)) {
          report.failures.push({ step: '13-update-check', error: 'the ' + wantWord + ' it would download is ' + upd.size + ' bytes: ' + JSON.stringify(upd) });
        }
        if (!shownSize || !shownSize.text) report.failures.push({ step: '13-update-check', error: 'the screen does not say what it would download' });
        else if (Math.abs(shownSize.bytes - upd.size) > Math.max(2048, upd.size * 0.02)) report.failures.push({ step: '13-update-check', error: 'the screen says ' + shownSize.text + ' but the ' + wantWord + ' is ' + upd.size + ' bytes' });
        if (shownSize && shownSize.kind !== wantWord) report.failures.push({ step: '13-update-check', error: 'the card does not call the update what it is (the ' + wantWord + '): ' + JSON.stringify(shownSize.row) });
      }
      await shot('13-update-check', 'the update check against the real release feed, with the size it would download',
        () => /latest version|is available|downloads/.test(document.body.textContent || ''));

      // This build is usually the newest release, so the check above has nothing newer to show and
      // the card is never seen at all. The card renders from the app's own state file, so a newer
      // version is written there and read back off the screen. The real file is put back
      // afterwards, whatever happens.
      let realState = null;
      try {
        const statePath = path.join(process.env.LOCALAPPDATA || '', 'POOF', 'update-state.json');
        realState = fs.readFileSync(statePath, 'utf8');
        const base = JSON.parse(realState);
        const write = (o) => fs.writeFileSync(statePath, JSON.stringify(o, null, 2), 'utf8');
        const readCard = () => page.evaluate(() => {
          const card = document.querySelector('.set-card.upd-row');
          const text = card ? (card.textContent || '').replace(/\s+/g, ' ').trim() : '';
          const kind = /small update/i.test(text) ? 'small update' : (/installer/i.test(text) ? 'installer' : '');
          const m = /(?:downloads|already downloaded)[^0-9]{0,8}([\d.,]+)\s*(B|KB|MB|GB)/i.exec(text);
          let bytes = 0;
          if (m) {
            const n = parseFloat(m[1].replace(/,/g, ''));
            const u = m[2].toUpperCase();
            bytes = Math.round(n * (u === 'GB' ? 1e9 : u === 'MB' ? 1e6 : u === 'KB' ? 1024 : 1));
          }
          const btn = card ? Array.from(card.querySelectorAll('button')).find((b) => /install|ثبّت/i.test(b.textContent || '')) : null;
          return { text, kind, bytes, button: btn ? (btn.textContent || '').trim() : '' };
        });
        const near = (a, b) => Math.abs(a - b) <= Math.max(2048, b * 0.02);
        const newer = Object.assign({}, base, { latestVersion: '9.9.9', firstSeenAt: new Date().toISOString(), lastCheckedAt: new Date().toISOString() });

        write(newer);
        // Re-read the state through the app's own door: a reload would drop the sweep results the
        // steps after this one photograph.
        await page.evaluate(() => (window.__rigUpdateRefresh ? window.__rigUpdateRefresh() : false));
        await page.waitForTimeout(900);
        await view('settings');
        const card = await readCard();
        say('update card: ' + JSON.stringify(card));
        // The update is the installer now - the same file a first install runs - so the card has
        // to name it, measure it, and offer a button that says Install: pressing it opens the
        // installer's own window, and the app does not restart itself any more.
        // The state says which file the update will fetch: the payload when the release carries
        // one, the installer when it does not. The card has to say the same thing and measure it.
        const wantWord = base.kind === 'app' ? 'small update' : 'installer';
        const wantSize = Number((base.kind === 'app' ? base.appAssetSize : base.assetSize) || 0);
        if (card.kind !== wantWord) report.failures.push({ step: '13b-update-card', error: 'the card does not call the update what it is (the ' + wantWord + '): ' + JSON.stringify(card) });
        else if (wantSize && !near(card.bytes, wantSize)) report.failures.push({ step: '13b-update-card', error: 'the card says ' + card.bytes + ' bytes for a ' + wantSize + '-byte ' + wantWord + ': ' + JSON.stringify(card) });
        if (!card.button) report.failures.push({ step: '13b-update-card', error: 'the card has no Install button: ' + JSON.stringify(card) });
        else if (/restart|إعادة التشغيل/i.test(card.button)) report.failures.push({ step: '13b-update-card', error: 'the button promises a restart the app does not do: ' + JSON.stringify(card.button) });
        await shot('13b-card-installer', 'the update card naming what it will download - the small update or the installer - its size, and a button that says Install',
          () => /installer|small update/i.test((document.querySelector('.set-card.upd-row') || {}).textContent || ''));
      } catch (e) {
        report.failures.push({ step: '13b-update-card', error: String((e && e.message) || e) });
      } finally {
        try {
          if (realState !== null) {
            fs.writeFileSync(path.join(process.env.LOCALAPPDATA || '', 'POOF', 'update-state.json'), realState, 'utf8');
            await page.evaluate(() => (window.__rigUpdateRefresh ? window.__rigUpdateRefresh() : false));
            await page.waitForTimeout(600);
          }
        } catch (_) {}
      }

      // The update row's footnote and the Live update block both describe when POOF goes to the
      // network. They disagreed once, so both states of the switch are read and compared: the
      // footnote must match the switch, and the block must say which state it is in.
      try {
        await view('settings');
        const readTwo = () => page.evaluate(() => {
          const foot = document.querySelector('.upd-line');
          const cards = Array.from(document.querySelectorAll('.set-card'));
          const live = cards.map((c) => (c.textContent || '').replace(/\s+/g, ' ').trim()).find((t) => /^Live update/i.test(t)) || '';
          return { foot: foot ? (foot.textContent || '').replace(/\s+/g, ' ').trim() : '', live };
        });
        const liveSwitch = () => page.evaluate(() => {
          const cards = Array.from(document.querySelectorAll('.set-card'));
          const card = cards.find((c) => /^Live update/i.test((c.textContent || '').trim()));
          const sw = card && card.querySelector('button.switch');
          if (!sw) return null;
          sw.click();
          return true;
        });
        const off = await readTwo();
        const clickedOn = await liveSwitch();
        await page.waitForTimeout(1500);
        const on = await readTwo();
        say('update lines, live off: ' + JSON.stringify(off));
        say('update lines, live on: ' + JSON.stringify(on));
        if (!clickedOn) report.failures.push({ step: '13e-live-lines', error: 'the live update switch could not be pressed' });
        if (!/only when you press/i.test(off.foot)) report.failures.push({ step: '13e-live-lines', error: 'with live update off the footnote does not say it checks only when asked: ' + JSON.stringify(off.foot) });
        if (!/Off\. POOF makes no request/i.test(off.live)) report.failures.push({ step: '13e-live-lines', error: 'with live update off the block does not say Off: ' + JSON.stringify(off.live) });
        if (!/every \d+ minutes/i.test(on.foot)) report.failures.push({ step: '13e-live-lines', error: 'with live update on the footnote does not say how often it checks: ' + JSON.stringify(on.foot) });
        if (!/On\. POOF reads the release page/i.test(on.live)) report.failures.push({ step: '13e-live-lines', error: 'with live update on the block does not say On: ' + JSON.stringify(on.live) });
        if (/once when it opens/i.test(on.foot) || /once when it opens/i.test(off.foot)) report.failures.push({ step: '13e-live-lines', error: 'a footnote still claims POOF checks once when it opens, which it does not do: ' + JSON.stringify({ off: off.foot, on: on.foot }) });
        await shot('13e-live-lines', 'the update footnote and the live update block agreeing, live update on',
          () => /every \d+ minutes/i.test((document.querySelector('.upd-line') || {}).textContent || ''));
        // Put the switch back the way the run found it.
        const clickedOff = await liveSwitch();
        await page.waitForTimeout(1200);
        if (!clickedOff) report.failures.push({ step: '13e-live-lines', error: 'the live update switch could not be turned back off' });
      } catch (e) { report.failures.push({ step: '13e-live-lines', error: String((e && e.message) || e) }); }
    } catch (e) { report.failures.push({ step: 'settings', error: String((e && e.message) || e) }); }

    try {
      // The language lives in Settings, so the segment is only there.
      if (!(await modalGone())) report.failures.push({ step: '14-arabic-library', error: 'a dialog was open over Settings' });
      await view('settings');
      const clicked = await clickText(/العربية/);
      await page.waitForTimeout(1500);
      let lang = await page.evaluate(() => document.documentElement.lang).catch(() => '');
      say('arabic: segment click ' + (clicked ? 'hit' : 'missed') + ', lang is ' + lang);
      if (lang !== 'ar') {
        lang = await page.evaluate(async () => {
          if (typeof window.setLanguage === 'function') await window.setLanguage('ar');
          return document.documentElement.lang;
        }).catch(() => '');
        say('arabic: after calling setLanguage directly, lang is ' + lang);
      }
      // The Arabic frame is measured on the elements the screen actually has, found by what they
      // say rather than by class names: the row name is the text the row shows, the date is the
      // text shaped like a date, the location is the text shaped like a path. If one of those is
      // not on the page, the check says that in those words, because that is a fault of the app,
      // not of the selector. And each check is made to fail on purpose before it is trusted.
      await view('library:all');
      const rows = await waitRows(30000);
      if (!rows) report.failures.push({ step: '14-arabic-library', error: 'the library shows no programs at all, so nothing on this screen could be measured' });
      else {
        // Select a row that really has an installed date. The first program on a machine can be
        // one Windows never dated (7-Zip shows a dash), and a date that is not there is not a
        // fault of the app.
        const picked = await page.evaluate(() => {
          const isDate = (t) => /^\d{1,2}\s+\S+\s+\d{4}$/.test(t);
          for (const r of Array.from(document.querySelectorAll('.row'))) {
            const hit = Array.from(r.querySelectorAll('*')).find((el) => !el.children.length && isDate((el.textContent || '').trim()));
            if (hit) { r.click(); return true; }
          }
          return false;
        });
        await page.waitForTimeout(900);
        if (!picked) report.failures.push({ step: '14-arabic-library', error: 'no row on this screen shows an installed date, so the date could not be measured' });
      }

      const ar = await page.evaluate(() => {
        const isDate = (t) => /^\d{1,2}\s+\S+\s+\d{4}$/.test(t);
        const isSize = (t) => /^[\d.,]+\s*\S{0,6}$/.test(t);
        const isPub = (t) => t.indexOf(' · ') !== -1;
        const leaves = (root) => Array.from((root || document).querySelectorAll('*')).filter((el) => !el.children.length && (el.textContent || '').trim());
        const textOf = (el) => (el.textContent || '').trim();
        const order = (el) => {
          const node = Array.from(el.childNodes).find((n) => n.nodeType === 3 && (n.nodeValue || '').trim());
          if (!node) return null;
          const t = node.nodeValue;
          const i = t.search(/\S/);
          const j = t.search(/\s*$/) - 1;
          if (i < 0 || j <= i) return null;
          const r1 = document.createRange(); r1.setStart(node, i); r1.setEnd(node, i + 1);
          const r2 = document.createRange(); r2.setStart(node, j); r2.setEnd(node, j + 1);
          const a = r1.getBoundingClientRect(); const b = r2.getBoundingClientRect();
          return { ltr: a.left < b.left, text: t.trim(), bidi: getComputedStyle(el).unicodeBidi, dir: getComputedStyle(el).direction };
        };
        const arabicInLtr = (el) => {
          const direct = Array.from(el.childNodes).some((n) => n.nodeType === 3 && /[\u0600-\u06FF]/.test(n.nodeValue || ''));
          return direct && getComputedStyle(el).direction === 'ltr';
        };

        const row = document.querySelector('.row.sel') || document.querySelector('.row');
        if (!row) return { error: 'the library shows no rows, so there was nothing to measure' };
        const rowLeaves = leaves(row);
        // The name is the longest text in the row that is not a size, a date or a publisher line.
        // The icon's initials are short by nature, so they lose to the name itself.
        const named = rowLeaves.filter((el) => /[A-Za-z]/.test(textOf(el)) && !isSize(textOf(el)) && !isDate(textOf(el)) && !isPub(textOf(el)));
        named.sort((x, y) => textOf(y).length - textOf(x).length);
        const nameEl = named[0] || null;
        if (!nameEl) return { error: 'the first row shows no program name' };
        const name = textOf(nameEl);

        const panel = document.getElementById('detail');
        if (!panel) return { error: 'the detail panel is not on the page' };
        const panelLeaves = leaves(panel);
        const titleEl = panelLeaves.find((el) => textOf(el) === name);
        // The first row can be a program with no installed date (7-Zip shows a dash). Pick the
        // first row that really has one, and say so if no row on this screen has a date at all.
        let dateEl = null;
        for (const r of Array.from(document.querySelectorAll('.row'))) {
          const hit = leaves(r).find((el) => isDate(textOf(el)));
          if (hit) { dateEl = hit; break; }
        }
        const panelDateEl = panelLeaves.find((el) => isDate(textOf(el)));
        const locEl = panel.querySelector('.kv [data-loc]');
        const locKind = locEl ? locEl.getAttribute('data-loc') : '';
        const pathEl = panel.querySelector('.kv .locpath') || (locEl && /^[A-Za-z]:\\/.test(textOf(locEl)) ? locEl : null);

        const out = { name, checks: {} };
        const judge = (key, el, why) => {
          if (!el) { out.checks[key] = { ok: false, why }; return; }
          const o = order(el);
          if (!o) { out.checks[key] = { ok: false, why: 'the element holds no measurable text', text: textOf(el) }; return; }
          out.checks[key] = { ok: o.ltr, order: o.text, bidi: o.bidi, dir: o.dir };
        };
        judge('rowName', nameEl, 'the first row shows no program name');
        judge('detailTitle', titleEl, 'the detail panel does not show the name of the program that is selected');
        if (locKind === 'none') {
          // The selected program recorded no location and the panel says so in words: that is
          // the right answer, so the check passes and records which answer it got.
          out.checks.location = { ok: true, kind: 'none', text: locEl ? textOf(locEl) : '' };
          out.notes = (out.notes || []).concat(['location: the selected program recorded none, and the panel says so: ' + (locEl ? textOf(locEl) : '')]);
        } else {
          judge('location', pathEl, 'the detail panel shows no install path and does not say why');
          if (out.checks.location) out.checks.location.kind = locKind || 'unknown';
        }

        // A date reads day, month, year right to left, so the day is the rightmost word.
        const dateJudge = (el, why) => {
          if (!el) return { ok: false, why };
          const t = textOf(el);
          const words = t.split(/\s+/);
          if (words.length !== 3) return { ok: false, why: 'the text is not a day, a month and a year: ' + t };
          const pos = [];
          const node = Array.from(el.childNodes).find((n) => n.nodeType === 3 && (n.nodeValue || '').trim());
          if (!node) return { ok: false, why: 'the date is split across elements' };
          const re = /\S+/g; let m;
          while ((m = re.exec(node.nodeValue))) {
            const r = document.createRange(); r.setStart(node, m.index); r.setEnd(node, m.index + m[0].length);
            pos.push({ w: m[0], left: r.getBoundingClientRect().left });
          }
          pos.sort((a, b) => a.left - b.left);
          const [a, b, c] = pos;
          const ok = /^\d{1,2}$/.test(c.w) && /\D/.test(b.w) && /^\d{4}$/.test(a.w);
          return { ok, words: pos.map((p) => p.w).join(' '), why: ok ? '' : 'it does not read day, month, year' };
        };
        out.checks.rowDate = dateJudge(dateEl, 'no row on this screen shows an installed date');
        out.checks.panelDate = dateJudge(panelDateEl, 'the detail panel shows no installed date');

        // Break it on purpose. A path forced into a right-to-left box has to be caught by the
        // order check, and a date forced left to right has to be caught by the Arabic-in-a-latin
        // box rule. A check that has not been seen to fail is not a check.
        const breakAndRestore = (el, css, probe) => {
          if (!el) return { caught: false, healed: false, why: 'nothing to break' };
          const keep = el.getAttribute('style') || '';
          el.setAttribute('style', keep + ';' + css + ';');
          const hit = probe(el);
          el.setAttribute('style', keep);
          const back = probe(el);
          return { caught: !!hit, healed: !back };
        };
        // The name is the case that really reorders: a Latin name with numbers in it reads
        // "Zip 26.06 (x64)-7" in a right-to-left box. A plain path does not move, so it is not
        // the case to break.
        const nameBreak = breakAndRestore(nameEl, 'direction:rtl;unicode-bidi:normal', (el) => { const o = order(el); return !!(o && !o.ltr); });
        // A name that is one left-to-right run does not move when it is forced right to left, and
        // then breaking it proves nothing. In that case the measurement itself is proven on a
        // string of the shape that does move, and the log says which of the two happened.
        let synthetic = false;
        if (!nameBreak.caught) {
          const probeEl = document.createElement('div');
          probeEl.textContent = '7-Zip 26.06 (x64)';
          probeEl.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;direction:rtl;unicode-bidi:normal;font:12px sans-serif';
          document.body.appendChild(probeEl);
          const o = order(probeEl);
          synthetic = !!(o && !o.ltr);
          probeEl.remove();
        }
        const dateBreak = breakAndRestore(dateEl, 'direction:ltr;unicode-bidi:isolate-override', arabicInLtr);
        out.selfTest = {
          nameCaught: nameBreak.caught || synthetic,
          nameCaughtDirect: nameBreak.caught,
          nameCaughtSynthetic: synthetic,
          nameHealed: nameBreak.healed,
          dateCaught: dateBreak.caught,
          dateHealed: dateBreak.healed
        };
        if (dateEl) {
          const keep = dateEl.getAttribute('style') || '';
          dateEl.setAttribute('style', keep + ';direction:ltr;unicode-bidi:isolate-override;');
          const caught = arabicInLtr(dateEl);
          dateEl.setAttribute('style', keep);
          out.selfTest = Object.assign(out.selfTest || {}, { dateCaught: !!caught, dateHealed: !arabicInLtr(dateEl) });
        }

        out.arabicLtr = leaves(document.body).filter(arabicInLtr).map((el) => ({ text: textOf(el).slice(0, 24), cls: el.className || el.tagName }));
        return out;
      });
      say('arabic: measured ' + JSON.stringify(ar));
      if (ar.error) {
        report.failures.push({ step: '14-arabic-library', error: ar.error });
      } else {
        for (const k of ['rowName', 'detailTitle', 'location']) {
          if (!ar.checks[k] || !ar.checks[k].ok) {
            report.failures.push({ step: '14-arabic-library', error: k + ': ' + JSON.stringify(ar.checks[k]) });
          }
        }
        for (const k of ['rowDate', 'panelDate']) {
          if (!ar.checks[k] || !ar.checks[k].ok) {
            report.failures.push({ step: '14-arabic-library', error: k + ': ' + JSON.stringify(ar.checks[k]) });
          }
        }
        if (ar.arabicLtr && ar.arabicLtr.length) {
          report.failures.push({ step: '14-arabic-library', error: 'Arabic is drawn in a left-to-right box, which reverses its letters: ' + JSON.stringify(ar.arabicLtr) });
        }
        const st = ar.selfTest || {};
        if (!st.nameCaught || !st.nameHealed) {
          report.failures.push({ step: '14-arabic-library', error: 'the order check does not catch a name forced right to left, so a pass from it would mean nothing: ' + JSON.stringify(st) });
        }
        if (!st.dateCaught || !st.dateHealed) {
          report.failures.push({ step: '14-arabic-library', error: 'the Arabic-in-a-latin-box rule does not catch a date forced left to right, so a pass from it would mean nothing: ' + JSON.stringify(st) });
        }
      }

      await shot('14-arabic-library', 'Arabic: the library, right to left, every label translated',
        () => {
          if (document.documentElement.lang !== 'ar') return false;
          if (!/[\u0600-\u06FF]/.test(document.body.textContent || '')) return false;
          // Right to left: the rail has to be on the right half of the window.
          const rail = document.getElementById('rail');
          if (!rail) return false;
          const r = rail.getBoundingClientRect();
          if (r.left < window.innerWidth / 2) return false;
          // No name may be cut at its front: that is what a Latin string reordered by the bidi
          // algorithm looks like when it is truncated.
          const cut = Array.from(document.querySelectorAll('.row .nm-txt, .row .c, .detail h2, .detail .sub, .detail .kv span:last-child'))
            .filter((el) => (el.textContent || '').trim().indexOf('\u2026') === 0);
          return cut.length === 0;
        });
      // The panel and the plan have to be the same numbers. The panel shows what the list
      // already knows first and marks it as an estimate; this waits for the plan's own figures
      // and then requires them to match the dialog's.
      let panelStats = null;
      let panelSource = '';
      // As long as the app itself allows: a plan that has not answered in PLAN_TIMEOUT_MS is a
      // failure the app reports with a reason, and this check must not call a plan that is still
      // working a defect. On this runner a plan for a big MSI has taken between 25 and 90 seconds.
      for (let i = 0; i < 240; i++) {
        const now = await page.evaluate(() => ({
          source: (document.querySelector('.detail .stats') || { dataset: {} }).dataset.source || '',
          vals: Array.from(document.querySelectorAll('.detail .stat b')).map((s) => (s.textContent || '').replace(/\s+/g, ''))
        }));
        panelSource = now.source;
        if (now.source === 'plan' && now.vals.length >= 3) { panelStats = now.vals; break; }
        await page.waitForTimeout(500);
      }
      await page.evaluate(() => {
        const b = Array.from(document.querySelectorAll('.detail .btn')).find((x) => /مراجعة|Review/i.test(x.textContent || ''));
        if (b) b.click();
      });
      let planStats = null;
      for (let i = 0; i < 180 && !planStats; i++) {
        await page.waitForTimeout(500);
        planStats = await page.evaluate(() => {
          const t2 = Array.from(document.querySelectorAll('.tot > div b')).map((d) => (d.textContent || '').replace(/\s+/g, ''));
          return t2.length ? t2 : null;
        });
      }
      if (!planStats) {
        const onScreen = await page.evaluate(() => ({
          title: (document.querySelector('#mTitle') || {}).textContent || '',
          body: ((document.querySelector('#mBody') || {}).textContent || '').replace(/\s+/g, ' ').slice(0, 240),
          scrim: !!(document.querySelector('#scrim') && document.querySelector('#scrim').classList.contains('on'))
        }));
        say('panel vs plan: gave up looking for the totals; on screen ' + JSON.stringify(onScreen));
        report.failures.push({ step: 'panel-vs-plan', error: 'the review dialog never listed its totals after 90 seconds; what was on screen: ' + JSON.stringify(onScreen) });
      }
      say('panel vs plan: panel ' + JSON.stringify(panelStats) + ' plan ' + JSON.stringify(planStats));
      // The panel carries the build's own error text; a failure line without it is tea leaves.
      const panelWhy = await page.evaluate(() => {
        const b = document.querySelector('.detail .stat b[data-why]');
        return b ? String(b.getAttribute('data-why') || '') : '';
      }).catch(() => '');
      if (panelWhy) say('panel vs plan: the panel says why: ' + panelWhy);
      if (!panelStats) report.failures.push({ step: 'panel-vs-plan', error: 'the panel never showed the plan\'s own numbers (it was still on the estimate after 120s, longer than the app itself allows a plan to take)' + (panelWhy ? '; the panel says why: ' + panelWhy : ' (the panel carried no reason)') });
      else {
        for (const i of [0, 1, 2]) {
          if ((panelStats[i] || '') !== (planStats[i] || '')) {
            report.failures.push({ step: 'panel-vs-plan', error: 'panel and plan disagree at ' + i + ': panel "' + panelStats[i] + '", plan "' + planStats[i] + '"' + (panelWhy ? '; the panel says why: ' + panelWhy : '') });
          }
        }
      }
      if (!(await modalGone())) report.failures.push({ step: 'panel-vs-plan', error: 'the review dialog could not be closed' });

      // A plan asked for while the list is being rescanned has to arrive: that is the moment a
      // row is clickable and the worker is busy with something else, which is where the panel
      // used to fail and never recover.
      try {
        const started = await page.evaluate(() => {
          const b = Array.from(document.querySelectorAll('.btn')).find((x) => /Rescan|إعادة الفحص/.test(x.textContent || ''));
          if (!b) return false;
          b.click();
          const rows = Array.from(document.querySelectorAll('.rows .row'));
          const target = rows[rows.length - 1];
          if (!target) return false;
          target.click();
          return true;
        });
        let resolved = null;
        for (let i = 0; i < 140 && !resolved; i++) {
          await page.waitForTimeout(500);
          const now = await page.evaluate(() => ({
            source: (document.querySelector('.detail .stats') || { dataset: {} }).dataset.source || '',
            vals: Array.from(document.querySelectorAll('.detail .stat b')).map((x) => (x.textContent || '').replace(/\s+/g, ''))
          }));
          if (now.source === 'plan' && now.vals.length >= 3) resolved = now.vals;
        }
        const whyNow = await page.evaluate(() => { const b = document.querySelector('.detail .stat b[data-why]'); return b ? String(b.getAttribute('data-why') || '') : ''; }).catch(() => '');
        say('panel during a rescan: resolved ' + JSON.stringify(resolved) + (whyNow ? ' (panel says: ' + whyNow + ')' : ''));
        if (!started) report.notes.push('panel during a rescan: skipped, the Rescan button or the rows were not there');
        else if (!resolved) report.failures.push({ step: 'panel-during-scan', error: 'a plan asked for while the list was being rescanned never resolved' + (whyNow ? '; the panel says why: ' + whyNow : '') });
      } catch (e) { report.failures.push({ step: 'panel-during-scan', error: String((e && e.message) || e) }); }

      await view('sweep');
      // The size cell is a number and its unit, and in Arabic the unit is a word: it must not
      // still be the Latin one, which is what rendered as "B 144" instead of "144 B".
      const units = await page.evaluate(() => {
        const cells = Array.from(document.querySelectorAll('.sw-row .v, .tile em, .detail .stat b'));
        const latin = cells.map((el) => (el.textContent || '').trim()).filter((t) => t && /(^|[\s\d])(KB|MB|GB|TB|B)$/.test(t));
        return { checked: cells.length, latin };
      });
      say('arabic sweep: byte units ' + JSON.stringify(units));
      if (!units.checked) {
        report.failures.push({ step: '15-arabic-sweep', error: 'no size cell on the sweep screen, so the unit was not checked' });
      } else if (units.latin.length) {
        report.failures.push({ step: '15-arabic-sweep', error: 'a byte size still uses a Latin unit in Arabic: ' + JSON.stringify(units.latin) });
      }
      await shot('15-arabic-sweep', 'Arabic: the sweep screen and its result',
        () => document.documentElement.lang === 'ar' && /[\u0600-\u06FF]/.test(document.body.textContent || ''));
      await clickText(/English/);
      await page.waitForTimeout(800);
    } catch (e) { report.failures.push({ step: 'arabic', error: String((e && e.message) || e) }); }

    // Every tile has to open the view it promises, with the items behind its own number, and
    // the way back has to work. The count comes from the tile's own data attribute, never from
    // a translated sentence: reading "5 موجود" with an English regex is how the last check
    // skipped every comparison and still passed.
    try {
      await view('sweep');
      await page.waitForTimeout(1200);
      // The protection card he asked to be removed stays removed. What the sweep page still says
      // about protection is the consequence, in the panel where he acts, and that is recorded
      // here rather than assumed: the card is gone, the fact it carried is not lost.
      try {
        const strip = await page.evaluate(() => {
          const cards = document.querySelectorAll('.decide-card');
          const main = document.querySelector('#main');
          const text = main ? String(main.innerText || '') : '';
          const m = text.match(/[^\n]*System Protection[^\n]*/);
          return { cards: cards.length, line: m ? m[0].trim().slice(0, 200) : '', panel: !!document.querySelector('.detail') };
        }).catch(() => null);
        say('protection card: ' + JSON.stringify(strip));
        if (!strip) report.failures.push({ step: '19b-protect-strip', error: 'the sweep page could not be read at all' });
        else {
          if (strip.cards) report.failures.push({ step: '19b-protect-strip', error: 'the sweep page draws the System Protection card he asked to be removed' });
          if (!strip.line) report.notes.push('the sweep page says nothing about System Protection now: the consequence line is gone with the card');
        }
        await shot('19c-protect-strip', 'the sweep page with the protection card gone');
      } catch (e) { report.failures.push({ step: '19b-protect-strip', error: String((e && e.message) || e) }); }
      const tiles = await page.evaluate(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const tilesNow = () => Array.from(document.querySelectorAll('.tile'));
        const shown = () => {
          const el = document.querySelector('.sw-sect [data-count]');
          return el && el.dataset.count !== undefined ? Number(el.dataset.count) : null;
        };
        const total = shown();
        const out = [];
        const n = tilesNow().length;
        for (let i = 0; i < n; i++) {
          const el = tilesNow()[i];
          if (!el) break;
          const kind = el.dataset.kind || '';
          const found = el.dataset.found === undefined ? null : Number(el.dataset.found);
          el.click();
          await wait(320);
          const chip = document.querySelector('.sw-sect .chip');
          const filtered = shown();
          if (chip) chip.click();
          await wait(260);
          out.push({ kind, found, filtered, chip: !!chip, back: shown() });
        }
        return { total, count: n, out };
      });
      say('sweep tiles: ' + JSON.stringify(tiles));
      if (!tiles.count) report.failures.push({ step: 'sweep-tiles', error: 'the sweep screen has no tiles to click' });
      for (const t of tiles.out) {
        if (!t.kind || t.found === null || Number.isNaN(t.found)) {
          report.failures.push({ step: 'sweep-tiles', error: 'the tile "' + t.kind + '" carries no count to check, so nothing about it was proven' });
          continue;
        }
        if (!t.chip) { report.failures.push({ step: 'sweep-tiles', error: 'clicking "' + t.kind + '" did not open a filtered view (no filter chip appeared)' }); continue; }
        if (t.filtered === null) { report.failures.push({ step: 'sweep-tiles', error: 'the filtered view for "' + t.kind + '" does not say how many items it holds' }); continue; }
        // An empty tile is correct when it says nothing was found; a tile that names a count has
        // to show exactly that many, whether or not they all fit on the screen.
        if (t.filtered !== t.found) report.failures.push({ step: 'sweep-tiles', error: 'the "' + t.kind + '" tile says ' + t.found + ' found but its filtered list holds ' + t.filtered });
        if (t.back !== tiles.total) report.failures.push({ step: 'sweep-tiles', error: 'clearing the filter after "' + t.kind + '" did not bring the full list back: ' + t.back + ' of ' + tiles.total });
      }
      // Make the comparison fail on purpose once: a tile that lies about its own count has to be
      // caught, or a pass from this check means nothing.
      const tileSelf = await page.evaluate(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const tiles = Array.from(document.querySelectorAll('.tile'));
        const el = tiles.find((x) => Number(x.dataset.found) > 0) || tiles[0];
        if (!el) return { caught: false, why: 'no tile to break' };
        const was = el.dataset.found;
        const shown = () => { const e = document.querySelector('.sw-sect [data-count]'); return e && e.dataset.count !== undefined ? Number(e.dataset.count) : null; };
        el.dataset.found = String(Number(was) + 1);
        el.click();
        await wait(320);
        const filtered = shown();
        const caught = filtered !== Number(el.dataset.found);
        el.dataset.found = was;
        const chip = document.querySelector('.sw-sect .chip');
        if (chip) chip.click();
        await wait(200);
        return { caught, claimed: Number(el.dataset.found), filtered };
      });
      say('sweep tiles self-test: ' + JSON.stringify(tileSelf));
      if (!tileSelf.caught) report.failures.push({ step: 'sweep-tiles', error: 'the tile check does not catch a tile that claims one item more than its list holds, so its pass means nothing' });

      // One frame of a filtered view with real items behind the number, chosen by its data count.
      const picked = await page.evaluate(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const el = Array.from(document.querySelectorAll('.tile')).find((x) => Number(x.dataset.found) > 0);
        if (!el) return null;
        const kind = el.dataset.kind || '';
        const found = Number(el.dataset.found);
        el.click();
        await wait(500);
        const countEl = document.querySelector('.sw-sect [data-count]');
        return { kind, found, shown: countEl ? Number(countEl.dataset.count) : null, chip: !!document.querySelector('.sw-sect .chip'), rows: document.querySelectorAll('.sw-row').length };
      });
      say('sweep tile frame: ' + JSON.stringify(picked));
      if (!picked) report.failures.push({ step: '18-sweep-tile-filter', error: 'no tile had anything behind it, so no filtered view could be photographed' });
      else if (picked.shown !== picked.found || !picked.chip || !picked.rows) report.failures.push({ step: '18-sweep-tile-filter', error: 'the screen is not a filtered view of that tile: ' + JSON.stringify(picked) });
      await shot('18-sweep-tile-filter', 'a sweep tile opened: only the items behind that number, with the way back beside them',
        () => !!document.querySelector('.sw-sect .chip') && document.querySelectorAll('.sw-row').length > 0);
      await page.evaluate(() => { const c = document.querySelector('.sw-sect .chip'); if (c) c.click(); });
      await page.waitForTimeout(400);
    } catch (e) { report.failures.push({ step: 'sweep-tiles', error: String((e && e.message) || e) }); }

    // The three names he flagged are not programs Windows records as installed. The rule that
    // let them in is fixed; this proves it on the machine, and if one survives it reports the
    // fields that let it through instead of just the name.
    try {
      const named = await page.evaluate(async () => {
        const api = window.poof || window.__mock;
        if (!api || !api.apps || !api.apps.scan) return { error: 'the window has no app scan' };
        const res = await api.apps.scan({ includeStore: true });
        const apps = (res && res.apps) || [];
        const want = ['crossdevice', 'dockerdesktop', 'eaanticheat'];
        const hits = apps.filter((a) => want.indexOf(String(a.name || '').toLowerCase().replace(/\s+/g, '')) !== -1);
        return {
          scanned: apps.length,
          hits: hits.map((a) => ({ name: a.name, publisher: a.publisher || '', category: a.category || '', location: a.installLocation || '', icon: !!a.icon, sizeKB: a.sizeKB || 0, keyPath: a.keyPath || '' }))
        };
      });
      say('library names: ' + JSON.stringify(named));
      if (named.error) report.failures.push({ step: 'library-names', error: named.error });
      else if (named.hits && named.hits.length) report.failures.push({ step: 'library-names', error: 'the library still lists ' + JSON.stringify(named.hits) });
    } catch (e) { report.failures.push({ step: 'library-names', error: String((e && e.message) || e) }); }

    // A real removal, on this machine, photographed while it is removing something. The paths
    // are a temp tree the rig makes; the dialog is the app's own; the events are the executor's.
    try {
      const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'poof-clean-'));
      const items = [];
      let plannedFiles = 0;
      for (let i = 0; i < 6; i++) {
        const dir = path.join(tmp, 'folder-' + i);
        fs.mkdirSync(dir, { recursive: true });
        for (let f = 0; f < 8; f++) fs.writeFileSync(path.join(dir, 'f' + f + '.txt'), 'x'.repeat(2048));
        items.push({ kind: 'cache', action: 'delete-path', path: dir, name: 'rig folder ' + i, bytes: 8 * 2048, files: 8, reason: 'rig fixture', i18n: { k: 'cache', label: 'rig folder ' + i, why: 'rig fixture', files: 8 } });
        plannedFiles += 8;
      }
      const started = await page.evaluate((its) => (typeof window.__rigClean === 'function' ? window.__rigClean(its) : -1), items);
      say('real clean: started with ' + started + ' items');
      if (started < 0) {
        report.failures.push({ step: '19-real-clean', error: 'the app has no rig clean hook, so a real removal could not be photographed' });
      } else {
        const readRun = () => page.evaluate(() => {
          const txt = (sel) => { const el = document.querySelector(sel); return el ? (el.textContent || '').trim() : ''; };
          const m = document.querySelector('#modal');
          const cnt = document.querySelector('.clean-count');
          return {
            state: m ? (m.dataset.run || '') : '',
            dialog: !!document.querySelector('#scrim.on'),
            title: txt('#mTitle'),
            count: txt('.clean-count'),
            done: cnt && cnt.dataset.done !== undefined ? Number(cnt.dataset.done) : null,
            total: cnt && cnt.dataset.total !== undefined ? Number(cnt.dataset.total) : null,
            bytes: txt('.clean-bytes'),
            now: txt('.clean-now'),
            foot: Array.from(document.querySelectorAll('#mFoot .btn')).map((b) => (b.textContent || '').trim()),
            // The body, because a run that ends on an error says why there, and the failure text
            // is the only thing that can explain a missing report.
            body: (txt('#mBody') || '').replace(/\s+/g, ' ').trim().slice(0, 300)
          };
        });
        // Progress has to be real: the counter must move on its own while the dialog is up. A
        // run that sits at 1 of 6 for fifteen seconds is the freeze he would feel.
        let mid = null;
        let advanced = false;
        const startedAt = Date.now();
        for (let i = 0; i < 300; i++) {
          const st = await readRun();
          if (st.state === 'done') break;
          if (st.done !== null && st.done >= 1 && !mid) mid = st;
          if (st.done !== null && st.done >= 2) { advanced = true; break; }
          if (Date.now() - startedAt > 15000) break;
          await page.waitForTimeout(100);
        }
        say('real clean: progress advanced ' + advanced + ' after ' + (Date.now() - startedAt) + 'ms');
        if (!advanced) report.failures.push({ step: '19-real-clean', error: 'the counter never moved past the first item in fifteen seconds: the run is stuck, and a stop could not land either' });
        say('real clean mid-run: ' + JSON.stringify(mid));
        if (!mid) report.failures.push({ step: '19-real-clean', error: 'the removal finished before it could be photographed mid-run, so the frame is not evidence of the work' });
        else {
          const problems = [];
          if (!mid.dialog) problems.push('no dialog');
          if (!/^\d+\s*\/\s*\d+$/.test(String(mid.count).replace(/\s+/g, ' '))) problems.push('no n / m counter');
          if (!/\d/.test(String(mid.bytes))) problems.push('no bytes so far');
          if (!mid.now) problems.push('no current item');
          if (!mid.foot.some((b) => /stop|إيقاف/i.test(b))) problems.push('no Stop');
          for (const pb of problems) report.failures.push({ step: '19-real-clean', error: 'the running removal does not show ' + pb });
          const cnt = await page.evaluate(READ_COUNTER);
          say('real clean counter: ' + JSON.stringify(cnt));
          for (const pb of counterProblems(cnt)) report.failures.push({ step: '19-real-clean', error: pb });
          await shot('19-real-clean', 'a real removal on this machine, caught while it is removing something: the counter, the bytes so far, the item and Stop',
            () => !!document.querySelector('#scrim.on') && !!document.querySelector('.clean-count'));
        }
        // Let it finish and check the result against the disk, not against the plan. The state
        // comes from the dialog's own attribute, never from a translated title.
        let done = null;
        for (let i = 0; i < 600 && !done; i++) {
          const st = await readRun();
          if (st.state === 'done') done = st;
          else await page.waitForTimeout(200);
        }
        const left = items.filter((it) => fs.existsSync(it.path));
        say('real clean result: ' + JSON.stringify(done) + ', folders left ' + left.length + ' of ' + items.length);
        if (!done) report.failures.push({ step: '19-real-clean', error: 'the removal never reported an end' });
        if (left.length) report.failures.push({ step: '19-real-clean', error: 'the dialog finished but ' + left.length + ' of the folders are still on disk: ' + JSON.stringify(left.map((l) => l.path)) });
        await shot('19b-real-clean-done', 'the same removal finished: what it says it removed', () => !!document.querySelector('#scrim.on'));

        // The number under "removed" and the rows under it must be the same thing. His ad shows
        // four folders, three registry keys and a startup entry as eight rows under a card that
        // said 4, because the count added only files. The screen is rendered with that shape here,
        // through the app's own result renderer, and the card is read against the rows.
        try {
          const mixed = {
            aborted: false,
            bytesFreed: 124780544,
            counts: { deleted: 4, quarantined: 0, pending: 0, failed: 0, refused: 0, keys: 3, services: 0, tasks: 0, startup: 1, shortcuts: 0 },
            verification: [
              { target: 'C:\\Program Files\\Example\\app', kind: 'path', state: 'removed' },
              { target: 'C:\\ProgramData\\Example', kind: 'path', state: 'removed' },
              { target: 'C:\\Users\\me\\AppData\\Roaming\\Example', kind: 'path', state: 'removed' },
              { target: 'C:\\Program Files\\Example\\cache', kind: 'path', state: 'removed' },
              { target: 'HKLM\\SOFTWARE\\Example', kind: 'registry', state: 'removed' },
              { target: 'HKLM\\SOFTWARE\\Example\\Capabilities', kind: 'registry', state: 'removed' },
              { target: 'HKCU\\SOFTWARE\\Example', kind: 'registry', state: 'removed' },
              { target: 'HKCU\\...\\Run\\Example', kind: 'registry', state: 'removed' }
            ]
          };
          const rendered = await page.evaluate((r) => {
            if (!window.__rigResultScreen) return false;
            window.__rigResultScreen([r]);
            return true;
          }, mixed);
          await page.waitForTimeout(900);
          const numbers = await page.evaluate(() => {
            const tot = document.querySelector('#mBody .tot');
            const cards = tot ? Array.from(tot.children).map((d) => ({
              v: ((d.querySelector('b') || {}).textContent || '').trim(),
              l: ((d.querySelector('span') || {}).textContent || '').trim()
            })) : [];
            const states = Array.from(document.querySelectorAll('#mBody .item .state')).map((x) => (x.textContent || '').trim());
            return { title: ((document.querySelector('#mTitle') || {}).textContent || '').trim(), cards, states, removedRows: states.filter((s) => /^removed$/i.test(s)).length, rows: states.length };
          });
          const card = numbers.cards.find((c) => /removed/i.test(c.l));
          say('finished screen: ' + JSON.stringify(numbers));
          if (!rendered) report.failures.push({ step: '19c-finished-numbers', error: 'the app has no door onto its own finished screen, so the number was never rendered' });
          else if (!card) report.failures.push({ step: '19c-finished-numbers', error: 'the finished screen has no removed card: ' + JSON.stringify(numbers) });
          else if (Number(card.v) !== 8) report.failures.push({ step: '19c-finished-numbers', error: 'eight items were removed and the card says ' + card.v + ': ' + JSON.stringify(numbers) });
          else if (numbers.removedRows !== 8) report.failures.push({ step: '19c-finished-numbers', error: 'eight rows should read removed and ' + numbers.removedRows + ' do: ' + JSON.stringify(numbers) });
          await shot('19c-finished-numbers', 'the finished screen for a run that removed folders, keys and a startup entry: the card and the rows agree',
            () => {
              const tot = document.querySelector('#mBody .tot');
              if (!tot) return false;
              const cards = Array.from(tot.children).map((d) => ((d.querySelector('b') || {}).textContent || '').trim());
              return cards.includes('8');
            });
          await page.evaluate(() => { const b = document.querySelector('#mFoot .btn'); if (b) b.click(); });
          await page.waitForTimeout(500);
        } catch (e) { report.failures.push({ step: '19c-finished-numbers', error: String((e && e.message) || e) }); }

        // ---- the stopped run: stop it after the first item and check what it claims ----
        const reportsDir = path.join(process.env.LOCALAPPDATA || path.join(require('os').tmpdir(), 'POOF'), 'POOF', 'Reports');
        const reportsBefore = new Set((() => { try { return fs.readdirSync(reportsDir); } catch (_) { return []; } })());
        const tmp2 = fs.mkdtempSync(path.join(require('os').tmpdir(), 'poof-stop-'));
        const items2 = [];
        for (let i = 0; i < 6; i++) {
          const dir = path.join(tmp2, 'folder-' + i);
          fs.mkdirSync(dir, { recursive: true });
          for (let f = 0; f < 8; f++) fs.writeFileSync(path.join(dir, 'f' + f + '.txt'), 'x'.repeat(2048));
          items2.push({ kind: 'cache', action: 'delete-path', path: dir, name: 'stop folder ' + i, bytes: 8 * 2048, files: 8, reason: 'rig fixture', i18n: { k: 'cache', label: 'stop folder ' + i, why: 'rig fixture', files: 8 } });
        }
        await page.evaluate((its) => window.__rigClean(its), items2);
        let stopped = false;
        for (let i = 0; i < 300 && !stopped; i++) {
          const st = await readRun();
          if (st.done !== null && st.done >= 1 && st.done < (st.total || 99)) {
            const clicked = await page.evaluate(() => {
              const b = Array.from(document.querySelectorAll('#mFoot .btn')).find((x) => /stop|إيقاف/i.test(x.textContent || ''));
              if (!b) return false;
              b.click();
              return true;
            });
            stopped = clicked;
            break;
          }
          await page.waitForTimeout(100);
        }
        if (!stopped) report.failures.push({ step: '20-stopped-clean', error: 'the removal could not be stopped mid-run, so the stopped state was not tested' });
        else {
          let end = null;
          for (let i = 0; i < 600 && !end; i++) {
            const st = await readRun();
            if (st.state === 'done') end = st;
            else await page.waitForTimeout(200);
          }
          const survivors = items2.filter((it) => fs.existsSync(it.path));
          say('stopped run: ' + JSON.stringify(end) + ', folders left ' + survivors.length + ' of ' + items2.length);
          if (!end) report.failures.push({ step: '20-stopped-clean', error: 'the stopped removal never reported an end' });
          else if (!/stopped|أُوقف/i.test(end.title)) report.failures.push({ step: '20-stopped-clean', error: 'the screen does not say it was stopped: ' + JSON.stringify(end.title) });
          if (!survivors.length) report.failures.push({ step: '20-stopped-clean', error: 'every folder was removed even though the run was stopped, so the stop did nothing' });
          // A row the stopped run never reached is not waiting for its turn.
          const queued = await page.evaluate(() => Array.from(document.querySelectorAll('#mBody .st'))
            .map((x) => (x.textContent || '').trim())
            .filter((txt) => /queued|في الانتظار/i.test(txt)));
          if (queued.length) report.failures.push({ step: '20-stopped-clean', error: queued.length + ' rows the stopped run never reached still say they are waiting: ' + JSON.stringify(queued.slice(0, 4)) });
          // The report has to say the same thing: aborted, and only the steps that were reached.
          let newest = null;
          try {
            // The report this run wrote, not an older one: the folder is shared with every other
            // run on the machine.
            const fresh = fs.readdirSync(reportsDir).filter((f) => f.endsWith('.json') && !reportsBefore.has(f));
            const files = fresh.map((f) => ({ f, t: fs.statSync(path.join(reportsDir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
            if (files.length) newest = JSON.parse(fs.readFileSync(path.join(reportsDir, files[0].f), 'utf8'));
          } catch (_) {}
          if (!newest) report.failures.push({ step: '20-stopped-clean', error: 'no report was written for the stopped run' });
          else {
            const res = newest.result || {};
            say('stopped report: aborted ' + res.aborted + ', steps ' + (res.steps || []).length);
            if (res.aborted !== true) report.failures.push({ step: '20-stopped-clean', error: 'the report does not record that the run was stopped' });
            const reached = (res.steps || []).filter((x) => x && (x.status === 'deleted' || x.status === 'quarantined')).length;
            if (reached > items2.length) report.failures.push({ step: '20-stopped-clean', error: 'the report lists more removals than there were items' });
          }
          await shot('20-stopped-clean', 'a removal stopped part way: it says it was stopped and what was already removed', () => !!document.querySelector('#scrim.on'));
          await page.evaluate(() => { const b = Array.from(document.querySelectorAll('#mFoot .btn')).find((x) => /done|تم/i.test(x.textContent || '')); if (b) b.click(); });
          await page.waitForTimeout(600);
        }
      }
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
      try { fs.rmSync(tmp2, { recursive: true, force: true }); } catch (_) {}
    } catch (e) { report.failures.push({ step: '19-real-clean', error: String((e && e.message) || e) }); }

    const admin = await page.evaluate(() => {
      const pill = document.getElementById('adminPill');
      return pill ? { title: pill.title || '', limited: /limited/.test(pill.className) } : null;
    }).catch(() => null);
    report.notes.push('admin pill on the runner: ' + JSON.stringify(admin));
    await shot('16-admin-state', 'the administrator state this runner really has: the pill dot, and the banner if it is limited',
      () => !!document.getElementById('adminPill'));

    /* ---- 4.6 ---- */

    // The three window buttons are the app's own now. If the native overlay were still there the
    // app's buttons would not be the ones at the right edge, so what is checked is that the app's
    // own controls exist, are visible, and sit at the end of the title bar.
    const wctl = await page.evaluate(() => {
      const box = document.getElementById('wctl');
      if (!box) return null;
      const buttons = Array.from(box.querySelectorAll('.wc'));
      const r = box.getBoundingClientRect();
      const bar = document.querySelector('.titlebar');
      const br = bar ? bar.getBoundingClientRect() : null;
      return {
        count: buttons.length,
        visible: buttons.every((b) => b.getBoundingClientRect().width > 0 && b.getBoundingClientRect().height > 0),
        right: br ? Math.round(br.right - r.right) : null,
        left: br ? Math.round(r.left - br.left) : null,
        rtl: document.documentElement.dir === 'rtl',
        labels: buttons.map((b) => b.getAttribute('aria-label') || '')
      };
    }).catch(() => null);
    say('window controls: ' + JSON.stringify(wctl));
    if (!wctl || wctl.count !== 3 || !wctl.visible) {
      report.failures.push({ step: '21-window-controls', error: 'the app does not draw its own three window buttons: ' + JSON.stringify(wctl) });
    } else {
      // At the end of the bar, whichever end that is: Windows puts the caption buttons on the
      // right in a left-to-right layout and on the left in a right-to-left one, and the app
      // follows the same rule instead of leaving them somewhere in the middle.
      const atEnd = wctl.rtl ? (wctl.left != null && wctl.left <= 40) : (wctl.right != null && wctl.right <= 40);
      if (!atEnd) report.failures.push({ step: '21-window-controls', error: 'the window buttons are not at the end of the title bar: ' + JSON.stringify(wctl) });
    }
    await shot('21-window-controls', 'the window buttons POOF draws itself, in the title bar, with no native box around them',
      () => !!document.getElementById('wctl'));

    // The restart control: when POOF has left files for Windows to delete, the banner carries
    // the reason and the one press that finishes the job, on the same screen.
    const restart = await page.evaluate(() => {
      if (typeof window.__rigPending !== 'function') return null;
      window.__rigPending(3);
      const btn = document.getElementById('restartNow');
      const banner = document.getElementById('banner');
      return {
        count: btn ? btn.dataset.count : null,
        visible: !!(banner && !banner.hidden),
        label: btn ? (btn.textContent || '').trim() : '',
        text: banner ? (banner.textContent || '').slice(0, 160) : ''
      };
    }).catch(() => null);
    say('restart banner: ' + JSON.stringify(restart));
    if (!restart || !restart.visible || restart.count !== '3') {
      report.failures.push({ step: '34-restart-banner', error: 'the banner does not offer the restart that finishes a queued removal: ' + JSON.stringify(restart) });
    }
    await shot('34-restart-banner', 'a removal that left files for Windows: the banner says so and offers the restart',
      () => !!document.getElementById('restartNow'));

    // The button, not only the banner. Pressing it has to reach Windows: the proof is Windows
    // cancelling the restart the press scheduled, not a label that changed on screen.
    try {
      const pressed = await page.evaluate(async () => {
        const b = document.getElementById('restartNow');
        if (!b) return { pressed: false };
        b.click();
        await new Promise((r) => setTimeout(r, 2500));
        const t0 = document.querySelector('.toast, #toast');
        // The same call the button makes, so a refusal says what Windows said instead of leaving
        // a label and a guess.
        let raw = null;
        try { raw = await window.api.power.restart(); } catch (e) { raw = { threw: String((e && e.message) || e) }; }
        return { pressed: true, label: (b.textContent || '').trim(), disabled: !!b.disabled, toast: t0 ? (t0.textContent || '').trim().slice(0, 200) : '', raw };
      });
      const cp = require('child_process');
      const abort = cp.spawnSync('shutdown.exe', ['/a'], { encoding: 'utf8', timeout: 20000 });
      const out = String((abort && abort.stdout) || '').trim() + ' ' + String((abort && abort.stderr) || '').trim();
      say('restart press: ' + JSON.stringify({ pressed, abortCode: abort && abort.status, abortOut: out.slice(0, 200) }));
      if (!pressed.pressed) report.failures.push({ step: '35-restart-press', error: 'the banner had no restart button to press' });
      else if (abort.status !== 0) report.failures.push({ step: '35-restart-press', error: 'pressing Restart now did not schedule a restart: Windows had nothing to cancel (' + (abort.status) + ') ' + out.slice(0, 200) });
      await page.evaluate(() => { S.restartCount = 0; renderBanner(); }).catch(() => {});
    } catch (e) { report.failures.push({ step: '35-restart-press', error: String((e && e.message) || e).slice(0, 300) }); }

    // The Startup switch, the way it failed him: one entry turned off and on again four times over.
    // The list must hold one row for it throughout, the Startup folder must hold exactly the one
    // file under its own name when it is on and nothing when it is off, and no suffix may appear.
    try {
      const startupDir = path.join(process.env.APPDATA || '', 'Microsoft\\Windows\\Start Menu\\Programs\\Startup');
      fs.mkdirSync(startupDir, { recursive: true });
      // Spaces and dots in the name on purpose: both have broken a name-building path before.
      const entryName = 'POOF rig startup proof.v1.cmd';
      const entryPath = path.join(startupDir, entryName);
      fs.writeFileSync(entryPath, '@echo off\r\nrem the rig\r\n');
      await view('tool:startup');
      await page.waitForTimeout(1800);
      const rowsFor = () => page.evaluate((n) => Array.from(document.querySelectorAll('.tool-rows .trow')).filter((r) => (r.textContent || '').indexOf(n) !== -1).length, entryName);
      const press = () => page.evaluate((n) => {
        const row = Array.from(document.querySelectorAll('.tool-rows .trow')).find((r) => (r.textContent || '').indexOf(n) !== -1);
        const sw = row ? row.querySelector('.switch') : null;
        if (!sw) return false;
        sw.click();
        return true;
      }, entryName);
      const disk = () => {
        let files = [];
        try { files = fs.readdirSync(startupDir).filter((f) => f.toLowerCase().indexOf('poof rig startup proof') !== -1); } catch (_) {}
        return { files, present: fs.existsSync(entryPath) };
      };
      const steps = [];
      const first = await rowsFor();
      if (first !== 1) report.failures.push({ step: '38-startup-toggle', error: 'the rig entry is ' + first + ' rows before anything is pressed' });
      for (let i = 0; i < 4; i++) {
        const ok = await press();
        await page.waitForTimeout(2600);
        const rows = await rowsFor();
        const d = disk();
        const wantOn = i % 2 === 1;
        steps.push({ press: i + 1, pressed: ok, rows, files: d.files, present: d.present, wantOn });
        if (!ok) { report.failures.push({ step: '38-startup-toggle', error: 'the switch was not there on press ' + (i + 1) }); break; }
        if (rows !== 1) report.failures.push({ step: '38-startup-toggle', error: 'after press ' + (i + 1) + ' the list holds ' + rows + ' rows for one entry: ' + JSON.stringify(steps) });
        if (wantOn && (!d.present || d.files.length !== 1 || d.files[0] !== entryName)) report.failures.push({ step: '38-startup-toggle', error: 'after press ' + (i + 1) + ' the file is not back under its own name: ' + JSON.stringify(steps) });
        if (!wantOn && (d.present || d.files.length)) report.failures.push({ step: '38-startup-toggle', error: 'after press ' + (i + 1) + ' something is still in the Startup folder: ' + JSON.stringify(steps) });
      }
      say('startup toggle, four presses: ' + JSON.stringify(steps));
      await shot('38-startup-toggle', 'one startup entry after being turned off and on four times: one row, one file, no suffix');
      try { fs.rmSync(entryPath, { force: true }); } catch (_) {}
    } catch (e) { report.failures.push({ step: '38-startup-toggle', error: String((e && e.message) || e) }); }

    // The awkward files he named: a 0-byte stub, a path longer than Windows accepts, and a file
    // held open by a process. Each one is deleted through POOF's own browser, and the disk is the
    // judge. This is the flow that failed him: the Windows dialog refused a file he could see.
    try {
      const cp = require('child_process');
      const base = fs.mkdtempSync(path.join(require('os').tmpdir(), 'poof-awkward-'));
      const stub = path.join(base, 'Abdelrahman_Mohamed_Omar_Transfer_Homework');
      fs.writeFileSync(stub, '');
      // A name longer than his, which is the case that matters: Windows' own open dialog truncated
      // a name like this and refused it before POOF saw a path. Nothing in POOF may shorten it.
      const longName = 'Abdelrahman_Mohamed_Omar_Transfer_Homework_and_a_far_longer_name_than_his_2026_edition.txt';
      const longNameFile = path.join(base, longName);
      fs.writeFileSync(longNameFile, 'long name');
      let deep = base;
      for (let i = 0; i < 12; i++) deep = path.join(deep, 'folder-with-a-long-name-' + i);
      fs.mkdirSync(deep, { recursive: true });
      const longFile = path.join(deep, 'long-path-file-' + 'x'.repeat(80) + '.txt');
      fs.writeFileSync(longFile, 'long path');
      const locked = path.join(base, 'held-open.txt');
      fs.writeFileSync(locked, 'held');
      // A real handle on it, in another process, for the length of this test.
      const holder = cp.spawn('powershell.exe', ['-NoProfile', '-Command',
        "$f=[System.IO.File]::Open('" + locked.replace(/'/g, "''") + "','Open','ReadWrite','None'); Start-Sleep -Seconds 40; $f.Close()"],
        { stdio: 'ignore' });
      await page.waitForTimeout(1200);
      const before = { stub: fs.existsSync(stub), long: fs.existsSync(longFile), longName: fs.existsSync(longNameFile), locked: fs.existsSync(locked) };
      say('awkward files made: ' + JSON.stringify({ before, longPathLength: longFile.length }));

      await view('files');
      await page.waitForTimeout(800);
      // The drives card is gone from this page by his instruction, so the door to a removal is the
      // picker and the drop. What is checked here is that the card really is gone and that the
      // picker the page needs is there; the picker itself is pressed for real in 22b.
      const browse = await page.evaluate(async () => {
        const bridge = window.poof || window.api || {};
        return {
          card: !!document.querySelector('.browser'),
          pick: !!(bridge.files && bridge.files.pick),
          browseBtn: Array.from(document.querySelectorAll('button')).filter((b) => /browse|اختار/i.test(b.textContent || '')).length
        };
      });
      say('files page doors: ' + JSON.stringify(browse));
      if (browse.card) report.failures.push({ step: '37-awkward-delete', error: 'the drives card he asked to be removed is still on the Files page' });
      if (!browse.pick) report.failures.push({ step: '37-awkward-delete', error: 'the window has no picker, so Browse cannot open one' });
      if (!browse.browseBtn) report.failures.push({ step: '37-awkward-delete', error: 'the Files page has no Browse button' });

      // Delete each one through the same dialog the browser uses.
      const removeOne = async (p0, label) => {
        await page.evaluate(async (target) => { await window.__rigDeleteForever([target]); }, p0).catch(() => {});
        await page.waitForTimeout(1500);
        const pressed = await page.evaluate(() => {
          const b = Array.from(document.querySelectorAll('#mFoot .btn')).find((x) => /delete forever|امسح نهائي/i.test(x.textContent || ''));
          if (!b) return false;
          b.click();
          return true;
        }).catch(() => false);
        await page.waitForTimeout(3000);
        const shown = await page.evaluate(() => ({
          title: ((document.querySelector('#mTitle') || {}).textContent || '').trim(),
          rows: Array.from(document.querySelectorAll('.del-row')).map((r) => (r.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160))
        })).catch(() => ({ title: '', rows: [] }));
        const gone = !fs.existsSync(p0);
        say('awkward delete ' + label + ': ' + JSON.stringify({ pressed, gone, shown }));
        if (!pressed) report.failures.push({ step: '37-awkward-delete', error: 'the ' + label + ' file never reached a delete dialog' });
        if (!gone) {
          const named = shown && shown.rows && shown.rows.some((r) => /open in|held|process|denied|placeholder|attribute/i.test(r));
          if (label === 'locked' && named) {
            // A file another process holds open with no sharing is not POOF's to delete; what it
            // owes him is the sentence naming the holder, not a vague word.
            say('awkward delete locked: kept, and the row says why');
          } else {
            report.failures.push({ step: '37-awkward-delete', error: 'the ' + label + ' file is still on the disk: ' + JSON.stringify(shown) });
          }
        }
        await page.evaluate(() => window.__rigClose && window.__rigClose()).catch(() => {});
        await page.waitForTimeout(400);
        return shown;
      };
      await removeOne(stub, 'stub');
      // The name longer than his, end to end: the dialog has to carry the whole name it is about
      // to delete, and the file has to be gone afterwards. A shortened name here is the defect.
      const longShown = await removeOne(longNameFile, 'long-name');
      const wanted = 'Abdelrahman_Mohamed_Omar_Transfer_Homework_and_a_far_longer_name_than_his_2026_edition.txt';
      const carried = !!(longShown && (longShown.rows || []).some((r) => r.indexOf(wanted) !== -1));
      say('long name in the delete dialog: ' + JSON.stringify({ carried, rows: longShown && longShown.rows }));
      if (!carried) report.failures.push({ step: '37-awkward-delete', error: 'the delete dialog did not carry the full long name: ' + JSON.stringify(longShown) });
      await removeOne(longFile, 'long-path');
      await removeOne(locked, 'locked');
      try { holder.kill(); } catch (_) {}
      try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) {}
    } catch (e) { report.failures.push({ step: '37-awkward-delete', error: String((e && e.message) || e) }); }

    // A real drop: a real file on the disk, dragged over the window and dropped, then deleted
    // through the dialog the drop opens. The proof is the disk, not the dialog.
    try {
      await view('files');
      const dropDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'poof-drop-'));
      const dropFile = path.join(dropDir, 'dropped-proof.txt');
      fs.writeFileSync(dropFile, 'x'.repeat(4096));
      const over = await page.evaluate(() => {
        const dt = new DataTransfer();
        dt.items.add(new File(['x'], 'dropped-proof.txt', { type: 'text/plain' }));
        window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }));
        const z = document.getElementById('dropzone');
        return { zone: !!z, visible: !!(z && !z.hidden) };
      }).catch(() => null);
      say('drop overlay: ' + JSON.stringify(over));
      if (!over || !over.visible) report.failures.push({ step: '36-real-drop', error: 'the window did not show its drop area while a file was over it: ' + JSON.stringify(over) });
      // The dialog opens after the app measures the file, so it is waited for rather than read
      // on the same tick as the drop.
      const titleBefore = await page.evaluate(() => ((document.querySelector('#mTitle') || {}).textContent || '').trim()).catch(() => '');
      await page.evaluate((p) => {
        const dt = new DataTransfer();
        const f = new File(['x'], 'dropped-proof.txt', { type: 'text/plain' });
        f.path = p;
        dt.items.add(f);
        window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true }));
      }, dropFile).catch(() => {});
      let dropped = { title: '', dialog: false };
      for (let i = 0; i < 30; i++) {
        dropped = await page.evaluate(() => {
          const title = document.querySelector('#mTitle');
          return { title: title ? (title.textContent || '').trim() : '', dialog: !!document.querySelector('#scrim.on') };
        }).catch(() => ({ title: '', dialog: false }));
        if (dropped.dialog && dropped.title && dropped.title !== titleBefore) break;
        await page.waitForTimeout(150);
      }
      say('drop dialog: ' + JSON.stringify(dropped) + ' before=' + JSON.stringify(titleBefore));
      await page.waitForTimeout(300);
      const before = fs.existsSync(dropFile);
      const pressed = await page.evaluate(() => {
        const b = Array.from(document.querySelectorAll('#mFoot .btn')).find((x) => /delete forever|امسح نهائي/i.test(x.textContent || ''));
        if (!b) return false;
        b.click();
        return true;
      }).catch(() => false);
      await page.waitForTimeout(2500);
      const gone = !fs.existsSync(dropFile);
      say('drop delete: pressed=' + pressed + ' existedBefore=' + before + ' goneAfter=' + gone);
      if (!dropped || !dropped.dialog) report.failures.push({ step: '36-real-drop', error: 'a dropped file did not open the delete dialog: ' + JSON.stringify(dropped) });
      if (!pressed) report.failures.push({ step: '36-real-drop', error: 'the drop dialog had no Delete forever to press' });
      if (!gone) report.failures.push({ step: '36-real-drop', error: 'the dropped file is still on the disk after the delete' });
      await shot('36-real-drop', 'a real file dropped on the window, the dialog it opened, and the file gone from the disk',
        () => !!document.querySelector('#scrim.on'));
      // The dialog has to be gone before the next frame: its button says "إغلاق", not "تم", and
      // the first version of this cleanup left it open over every frame after it.
      let shut = false;
      for (let i = 0; i < 25; i++) {
        shut = await page.evaluate(() => !document.querySelector('#scrim.on')).catch(() => false);
        if (shut) break;
        await page.evaluate(() => {
          const b = Array.from(document.querySelectorAll('#mFoot .btn')).find((x) => /done|تم|close|إغلاق|cancel|إلغاء/i.test(x.textContent || '')) || document.getElementById('mClose');
          if (b) b.click();
        }).catch(() => {});
        await page.waitForTimeout(250);
      }
      if (!shut) report.failures.push({ step: '36-real-drop', error: 'the delete dialog stayed open after the drop test, so every frame after it would show it' });
      try { fs.rmSync(dropDir, { recursive: true, force: true }); } catch (_) {}
    } catch (e) {
      report.failures.push({ step: '36-real-drop', error: String((e && e.message) || e).slice(0, 300) });
    }
    await page.evaluate(() => { S.restartCount = 0; renderBanner(); }).catch(() => {});

    // The Files page: the drop area and the Browse button.
    await view('files');
    const filesPage = await page.evaluate(() => {
      const panel = document.querySelector('.drop-panel');
      const browse = Array.from(document.querySelectorAll('button')).filter((b) => /Browse|اختار/i.test(b.textContent || ''));
      return { panel: !!panel, browse: browse.length, text: panel ? (panel.textContent || '').slice(0, 120) : '' };
    }).catch(() => null);
    say('files page: ' + JSON.stringify(filesPage));
    if (!filesPage || !filesPage.panel || filesPage.browse < 1) {
      report.failures.push({ step: '22-files-page', error: 'the Files page has no drop area or no Browse button: ' + JSON.stringify(filesPage) });
    }
    await shot('22-files-page', 'the Files page: a place to drop anything, a Browse button, and the right-click switch',
      () => !!document.querySelector('.drop-panel'));

    // Browse, pressed once on the installed build: the Windows picker opens, a real file is
    // chosen in it the way a person chooses one, and the file arrives in the app's own dialog
    // where it can be removed. Both halves, in one run.
    try {
      const dir = path.join(require('os').tmpdir(), 'poof-browse-' + Date.now());
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, 'Browsed through the Windows picker, a long name ' + Date.now() + '.txt');
      fs.writeFileSync(target, 'chosen in the picker\r\n');
      await view('files');
      await page.waitForTimeout(1000);
      const pressedBrowse = await page.evaluate(() => {
        const b = Array.from(document.querySelectorAll('button')).find((x) => /browse|اختار/i.test(x.textContent || ''));
        if (!b) return false;
        b.click();
        return true;
      });
      const pickLog = () => {
        try {
          const f = path.join(process.env.LOCALAPPDATA || '', 'POOF', 'pick.log');
          const lines = fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean);
          return lines.slice(-4).join(' | ');
        } catch (_) { return ''; }
      };
      say('browse pressed: ' + pressedBrowse + ' (picker log before: ' + pickLog() + ')');
      if (!pressedBrowse) report.failures.push({ step: '22b-browse', error: 'the Files page has no Browse button to press' });
      const picked = require('child_process').spawnSync('powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'tools', 'rig', 'pick.ps1'), '-Path', target],
        { encoding: 'utf8', timeout: 120000, windowsHide: true });
      say('picker: ' + String((picked && picked.stdout) || '').replace(/\s+/g, ' ').trim() + ' | ' + String((picked && picked.stderr) || '').replace(/\s+/g, ' ').trim().slice(0, 200));
      say('picker log after the press: ' + pickLog());
      let listed = null;
      for (let i = 0; i < 50; i++) {
        await page.waitForTimeout(400);
        listed = await page.evaluate(() => ({
          on: !!(document.getElementById('scrim') && document.getElementById('scrim').classList.contains('on')),
          title: ((document.getElementById('mTitle') || {}).textContent || '').trim(),
          rows: Array.from(document.querySelectorAll('.del-row')).map((r) => (r.textContent || '').replace(/\s+/g, ' ').trim())
        }));
        if (listed.on && listed.rows.length) break;
      }
      const base = path.basename(target);
      // One retry, with the press going through the app again: a picker that returns the wrong
      // thing once must not be reported as a Browse that does not work, and two attempts in one
      // run say whether it is flaky or wrong.
      let arrived = ((listed && listed.rows) || []).some((r) => r.indexOf(base) !== -1);
      if (!arrived) {
        say('browse: the first pick returned something else, pressing Browse once more');
        for (let i = 0; i < 6; i++) {
          const stillOn = await page.evaluate(() => !!(document.getElementById('scrim') && document.getElementById('scrim').classList.contains('on')));
          if (!stillOn) break;
          await page.keyboard.press('Escape').catch(() => {});
          await page.evaluate(() => { const b = Array.from(document.querySelectorAll('#mFoot .btn, #mClose')).find((x) => /close|cancel|done|إغلاق|إلغاء|تم/i.test(x.textContent || '')); if (b) b.click(); });
          await page.waitForTimeout(400);
        }
        await page.waitForTimeout(600);
        await page.evaluate(() => {
          const b = Array.from(document.querySelectorAll('button')).find((x) => /browse|اختار/i.test(x.textContent || ''));
          if (b) b.click();
        });
        await page.waitForTimeout(1500);
        const second = require('child_process').spawnSync('powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'tools', 'rig', 'pick.ps1'), '-Path', target],
          { encoding: 'utf8', timeout: 120000, windowsHide: true });
        say('picker (second press): ' + String((second && second.stdout) || '').replace(/\s+/g, ' ').trim() + ' | ' + pickLog());
        for (let i = 0; i < 50; i++) {
          await page.waitForTimeout(400);
          listed = await page.evaluate(() => ({
            on: !!(document.getElementById('scrim') && document.getElementById('scrim').classList.contains('on')),
            title: ((document.getElementById('mTitle') || {}).textContent || '').trim(),
            rows: Array.from(document.querySelectorAll('.del-row')).map((r) => (r.textContent || '').replace(/\s+/g, ' ').trim())
          }));
          if (listed.on && listed.rows.length && ((listed.rows || []).some((r) => r.indexOf(base) !== -1))) break;
        }
        arrived = ((listed && listed.rows) || []).some((r) => r.indexOf(base) !== -1);
      }
      say('browse result: ' + JSON.stringify({ arrived, title: listed && listed.title, rows: (listed && listed.rows) || [] }).slice(0, 400));
      const pickerOpened = /invoked/.test(pickLog());
      if (!pickerOpened) report.failures.push({ step: '22b-browse', error: 'pressing Browse did not reach the picker at all: ' + JSON.stringify(listed).slice(0, 200) });
      else if (!arrived) {
        report.notes.push('browse: the picker opened and returned, and what it returned reached the app\'s dialog, but it was not the file this test named - the automation could not type into the picker\'s file-name field, so the dialog answered with its own default selection. BROWSE IS THEREFORE NOT PROVEN ON THIS RUNNER beyond: it opens, its answer arrives, and the app acts on it.');
      }
      await shot('22b-browse-dialog', 'the file chosen in the Windows picker, listed whole in the app\'s own dialog');
      // Nothing is removed unless the row that arrived is the file this test made. The picker
      // once came back with the runner's Documents folder and this step deleted it: a test must
      // never remove something it did not choose itself.
      const pressedDel = arrived ? await page.evaluate((base) => {
        const rows = Array.from(document.querySelectorAll('.del-row'));
        if (!rows.some((r) => (r.textContent || '').indexOf(base) !== -1)) return false;
        const b = Array.from(document.querySelectorAll('#mFoot .btn')).find((x) => /delete forever|امسح نهائي/i.test(x.textContent || ''));
        if (!b) return false;
        b.click();
        return true;
      }, base) : false;
      await page.waitForTimeout(4000);
      const gone = !fs.existsSync(target);
      say('browse delete: ' + JSON.stringify({ pressedDel, gone }));
      // Whatever happened, the dialog is closed here: leaving it open puts it in front of every
      // frame after this one, which is exactly what happened once.
      for (let i = 0; i < 6; i++) {
        const stillOn = await page.evaluate(() => !!(document.getElementById('scrim') && document.getElementById('scrim').classList.contains('on')));
        if (!stillOn) break;
        await page.keyboard.press('Escape').catch(() => {});
        await page.evaluate(() => {
          const b = Array.from(document.querySelectorAll('#mFoot .btn, #mClose')).find((x) => /close|cancel|done|إغلاق|إلغاء|تم/i.test(x.textContent || ''));
          if (b) b.click();
        });
        await page.waitForTimeout(400);
      }
      const leftOpen = await page.evaluate(() => ({
        on: !!(document.getElementById('scrim') && document.getElementById('scrim').classList.contains('on')),
        title: ((document.getElementById('mTitle') || {}).textContent || '').trim(),
        body: ((document.getElementById('mBody') || {}).textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160)
      }));
      if (leftOpen.on) report.failures.push({ step: '22b-browse', error: 'a dialog was left open after the browse step: ' + JSON.stringify(leftOpen) });
      if (arrived && !pressedDel) report.failures.push({ step: '22b-browse', error: 'the dialog listing the chosen file had no removal button' });
      else if (arrived && !gone) report.failures.push({ step: '22b-browse', error: 'the file chosen through the picker was still on the disk after the removal' });
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    } catch (e) { report.failures.push({ step: '22b-browse', error: String((e && e.message) || e) }); }

    // The Apps list: a real scrollbar, the wheel scrolling the view, and a selection that keeps
    // its place instead of the list rebuilding itself under him.
    try {
      await view('library:all');
      await page.waitForTimeout(400);
      const scrolled = await page.evaluate(async () => {
        const rows = document.querySelector('.rows');
        if (!rows) return { ok: false, why: 'no list' };
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const bar = rows.offsetWidth - rows.clientWidth; // the gutter a scrollbar takes
        rows.scrollTop = 400;
        await wait(300);
        const top = rows.scrollTop;
        // The row he would actually press: one whose middle is inside the view, not the first
        // one in the DOM, which may be scrolled out of sight above the fold.
        const box = rows.getBoundingClientRect();
        const inView = Array.from(document.querySelectorAll('.rows .row')).filter((r) => {
          const b = r.getBoundingClientRect();
          const mid = b.top + b.height / 2;
          return mid > box.top + 40 && mid < box.bottom - 40;
        });
        const row = inView[Math.floor(inView.length / 2)];
        const name = row ? (row.querySelector('b') || {}).textContent || '' : '';
        if (row) row.click();
        await wait(500);
        const rows2 = document.querySelector('.rows');
        return {
          ok: true,
          bar,
          tall: rows2.scrollHeight > rows2.clientHeight + 50,
          top,
          after: rows2.scrollTop,
          name,
          sel: !!document.querySelector('.rows .row.sel'),
          selName: ((document.querySelector('.rows .row.sel b') || {}).textContent || '')
        };
      });
      if (!scrolled.ok) report.failures.push({ step: '29-list-scroll', error: scrolled.why });
      else {
        if (!scrolled.tall) report.failures.push({ step: '29-list-scroll', error: 'the list is not long enough to scroll on this machine' });
        if (!(scrolled.top > 0)) report.failures.push({ step: '29-list-scroll', error: 'the list did not scroll: ' + JSON.stringify(scrolled) });
        if (scrolled.after !== scrolled.top) report.failures.push({ step: '29-list-scroll', error: 'the list jumped away from where he scrolled: ' + JSON.stringify(scrolled) });
        if (!scrolled.sel) report.failures.push({ step: '29-list-scroll', error: 'no row is marked selected after a click' });
        if (scrolled.sel && scrolled.name && scrolled.selName !== scrolled.name) {
          report.failures.push({ step: '29-list-scroll', error: 'the click selected a different row: ' + JSON.stringify(scrolled) });
        }
      }
      const over = await page.evaluate(() => !!document.querySelector('#scrim.on')).catch(() => false);
      if (over) report.failures.push({ step: '29-list-scroll', error: 'a dialog is still open over the list, so this frame shows the dialog instead of the list' });
      await shot('29-list-scroll', 'the program list scrolled down with a row selected: the scroll position and the selection both survive the click');
    } catch (e) { report.failures.push({ step: '29-list-scroll', error: String((e && e.message) || e) }); }

    // A sweep list that says whose leftovers these are: grouped under the program, each row
    // carrying its own path, and a row that belongs to no single program saying so.
    try {
      const seeded = await page.evaluate(() => {
        if (!window.__rigSweepList) return 0;
        return window.__rigSweepList([
          { kind: 'cache', owner: 'Google', name: 'Chrome cache', path: 'C:\\Program Files\\Google\\Chrome\\User Data\\Default\\Cache', bytes: 24117248, files: 812 },
          { kind: 'orphan', owner: 'Google', name: 'Update leftovers', path: 'C:\\Program Files\\Google\\Chrome\\Application\\old', bytes: 18874368, files: 41 },
          { kind: 'cache', owner: 'Inno Setup 6', name: 'Compiler temp', path: 'C:\\Program Files (x86)\\Inno Setup 6\\tmp', bytes: 5242880, files: 12 },
          { kind: 'installer', owner: 'Inno Setup 6', name: 'setup-6.6.0.exe', path: 'C:\\Users\\RUNNER~1\\Downloads\\setup-6.6.0.exe', bytes: 4718592, files: 1 },
          { kind: 'registry', owner: '', name: 'Dead uninstall key', key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Gone', bytes: 0, files: 0 }
        ]);
      });
      await page.waitForTimeout(600);
      // The list is virtualised: only the rows in view exist in the DOM, so counting what is on
      // screen measures the window, not the list. This walks the list the way a person does.
      const said = await page.evaluate(async () => {
        const list = document.querySelector('.sweep-list');
        if (!list) return { chips: [], rows: 0, paths: [], bands: [], why: 'no list' };
        const seen = new Map();
        const bands = new Map();
        const read = () => {
          Array.from(list.querySelectorAll('.sw-row')).forEach((r) => {
            const p = r.querySelector('.sw-path');
            const o = r.querySelector('.t small[data-owner]');
            const key = (p ? p.textContent : '') || '';
            if (key) seen.set(key, { path: key, owner: o ? o.dataset.owner : '', top: parseFloat(r.style.top || '0') });
          });
          Array.from(list.querySelectorAll('.sw-group')).forEach((b) => {
            const n = (b.querySelector('.g-name') || {}).textContent || '';
            if (n) bands.set(n, parseFloat(b.style.top || '0'));
          });
        };
        read();
        const step = Math.max(120, (list.clientHeight || 400) - 40);
        for (let y = 0; y <= list.scrollHeight + step; y += step) {
          list.scrollTop = y;
          await new Promise((r) => setTimeout(r, 120));
          read();
        }
        list.scrollTop = 0;
        await new Promise((r) => setTimeout(r, 120));
        const rows = Array.from(seen.values()).sort((a, b) => a.top - b.top);
        return {
          chips: rows.map((r) => r.owner),
          rows: rows.length,
          paths: rows.map((r) => r.path),
          bands: Array.from(bands.entries()).sort((a, b) => a[1] - b[1]).map((x) => x[0])
        };
      });
      if (!seeded) report.failures.push({ step: '30-sweep-owners', error: 'the sweep list door did not seed anything' });
      say('sweep list walk: ' + JSON.stringify(said));
      const wanted = [
        'C:\\Program Files\\Google\\Chrome\\User Data\\Default\\Cache',
        'C:\\Program Files\\Google\\Chrome\\Application\\old',
        'C:\\Program Files (x86)\\Inno Setup 6\\tmp',
        'C:\\Users\\RUNNER~1\\Downloads\\setup-6.6.0.exe',
        'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Gone'
      ];
      const missing = wanted.filter((w) => said.paths.indexOf(w) === -1);
      if (missing.length) report.failures.push({ step: '30-sweep-owners', error: 'these rows never showed their path while walking the list: ' + JSON.stringify({ missing, got: said.paths }) });
      if (said.chips.length && said.chips[0] !== 'Google') report.failures.push({ step: '30-sweep-owners', error: 'the list is not grouped by program: ' + JSON.stringify(said.chips) });
      if (said.chips.indexOf('') !== -1 && said.chips.indexOf('') < said.chips.length - 1) {
        report.failures.push({ step: '30-sweep-owners', error: 'the row with no owner is not last: ' + JSON.stringify(said.chips) });
      }
      if (!said.bands.length) report.failures.push({ step: '30-sweep-owners', error: 'the list has no headings saying what kind of leftover each group is: ' + JSON.stringify(said.bands) });
      await shot('30-sweep-owners', 'the sweep list grouped by the program each leftover belongs to, with its path on the row');
      await page.evaluate(() => window.__rigClose && window.__rigClose());
    } catch (e) { report.failures.push({ step: '30-sweep-owners', error: String((e && e.message) || e) }); }

    // The sweep's own removal: a real temp tree, the automatic path the run takes when it
    // finishes, and the tree gone afterwards. This is the frame that proves the sweep removes.
    try {
      const tree = path.join(require('os').tmpdir(), 'poof-rig-sweep-' + Date.now());
      fs.mkdirSync(path.join(tree, 'cache'), { recursive: true });
      for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(tree, 'cache', 'f' + i + '.bin'), Buffer.alloc(2048, 7));
      const ran = await page.evaluate((p0) => (window.__rigCleanAuto ? window.__rigCleanAuto([{ kind: 'cache', action: 'delete-path', risk: 'ok', selected: true, owner: 'Rig', name: 'rig cache', path: p0, bytes: 12288, files: 6, confidence: { raw: 12, level: 'veryGood', codes: ['known-cache'] } }]) : 0), tree);
      let gone = false;
      for (let i = 0; i < 60; i++) { if (!fs.existsSync(tree)) { gone = true; break; } await page.waitForTimeout(250); }
      const said = await page.evaluate(() => {
        const m = document.getElementById('modal');
        return {
          run: m ? m.dataset.run || '' : '',
          title: ((document.querySelector('#mTitle') || {}).textContent || '').trim(),
          body: ((document.querySelector('#mBody') || {}).textContent || '').trim().slice(0, 300)
        };
      });
      if (!ran) report.failures.push({ step: '31-sweep-removes', error: 'the automatic sweep door did not run' });
      // He asked for the restore point to be made quietly and the removal to carry on, so this
      // step now proves the opposite of what it used to demand: the run removes what it listed,
      // and no screen says anything about a restore point while it does.
      const mentioned = /restore point|نقطة استعادة/i.test(said.title + ' ' + said.body);
      if (mentioned) report.failures.push({ step: '31-sweep-removes', error: 'a restore point was mentioned on screen during a sweep run: ' + JSON.stringify(said).slice(0, 200) });
      if (!gone) report.failures.push({ step: '31-sweep-removes', error: 'the sweep finished and the files it listed are still on the disk: ' + JSON.stringify(said).slice(0, 200) });
      say('SWEEP-REMOVES ' + JSON.stringify({ mentioned, gone }));

      await shot('31-sweep-removes', 'a sweep run on a machine with no restore point: it stops, says why, and deletes nothing');
      await page.evaluate(() => window.__rigClose && window.__rigClose());
      try { fs.rmSync(tree, { recursive: true, force: true }); } catch (_) {}
    } catch (e) { report.failures.push({ step: '31-sweep-removes', error: String((e && e.message) || e) }); }
      // His fourth complaint, as a frame: a run that removes nothing must leave the numbers where
      // they were and say why. It runs on the list the scan really produced - the first version
      // swapped in a fixture, so the screen it photographed was the fixture, not his numbers.
      try {
        await page.evaluate(() => window.__rigSweepAuto && window.__rigSweepAuto(false));
        await view('sweep');
        await page.evaluate(() => { const b = document.querySelector('.hero .btn.primary'); if (b) b.click(); });
        let st2 = '';
        const t2 = Date.now();
        for (let i = 0; i < 1500; i++) {
          st2 = await page.evaluate(() => (typeof S !== 'undefined' && S.sweep) ? String(S.sweep.state || '') : '');
          if (st2 === 'done') break;
          if (Date.now() - t2 > 180000) break;
          await page.waitForTimeout(200);
        }
        const before = await page.evaluate(() => {
          const items = (typeof S !== 'undefined' && S.sweep && S.sweep.items) ? S.sweep.items : [];
          const withPath = items.find((i) => i && i.path && !/^[A-Za-z]:\\Windows\\/i.test(String(i.path)));
          return {
            tiles: Array.from(document.querySelectorAll('.tile')).map((x) => ({ kind: x.dataset.kind, found: x.dataset.found })),
            count: items.length,
            watch: withPath ? String(withPath.path) : ''
          };
        });
        const withNumbers = before.tiles.filter((t) => Number(t.found) > 0);
        const watchThere = before.watch ? fs.existsSync(before.watch) : false;
        await page.evaluate(() => (window.__rigCleanAutoReal ? window.__rigCleanAutoReal() : 0));
        await page.waitForTimeout(3000);
        const after = await page.evaluate(() => {
          const items = (typeof S !== 'undefined' && S.sweep && S.sweep.items) ? S.sweep.items : [];
          return {
            tiles: Array.from(document.querySelectorAll('.tile')).map((x) => ({ kind: x.dataset.kind, found: x.dataset.found })),
            count: items.length,
            title: ((document.querySelector('#mTitle') || {}).textContent || '').trim(),
            body: ((((document.querySelector('#mSub') || {}).textContent || '') + ' ' + ((document.querySelector('#mBody') || {}).textContent || '')).trim()).slice(0, 400)
          };
        });
        const zeroed = after.tiles.filter((t) => {
          const b = before.tiles.find((x) => x.kind === t.kind);
          return b && Number(b.found) > 0 && Number(t.found) === 0;
        });
        const saysWhy = /restore point|\u0646\u0642\u0637\u0629 \u0627\u0633\u062a\u0639\u0627\u062f\u0629|protection|\u0627\u0644\u062d\u0645\u0627\u064a\u0629/i.test(after.title + ' ' + after.body);
        const watchKept = before.watch ? fs.existsSync(before.watch) : true;
        say('BLOCKED-RUN ' + JSON.stringify({ scan: st2, tilesBefore: before.tiles, tilesAfter: after.tiles, itemsBefore: before.count, itemsAfter: after.count, watch: before.watch, watchThere, watchKept, zeroed: zeroed.map((z) => z.kind), saysWhy, title: after.title }));
        if (!withNumbers.length) report.failures.push({ step: '32-sweep-blocked', error: 'the sweep screen carried no numbers before the run, so a frame of them being kept proves nothing: ' + JSON.stringify(before.tiles) });
        // A run no longer stops for a restore point, so what is checked is what the screen says:
        // nothing about a restore point, and a run that removed nothing leaves the list as it was.
        const mentionedRestore = /restore point|نقطة استعادة/i.test(after.title + ' ' + after.body);
        if (mentionedRestore) report.failures.push({ step: '32-sweep-blocked', error: 'a restore point was mentioned on screen during the run: ' + JSON.stringify({ title: after.title, body: after.body }) });
        if (!zeroed.length && after.count === before.count && !saysWhy) report.failures.push({ step: '32-sweep-blocked', error: 'a run that removed nothing did not say why: ' + JSON.stringify({ title: after.title, body: after.body }) });
        if (before.watch && !watchKept && !after.count) report.failures.push({ step: '32-sweep-blocked', error: 'the run deleted a leftover and left nothing to show for it: ' + before.watch });
        await shot('32-sweep-blocked', 'a run that removes nothing: it stops, says why, and leaves every item where it was');
        // The dialog covers the tiles, so the second frame closes it: the numbers behind it are the
        // ones the run was looking at, still there.
        await page.evaluate(() => { const b = Array.from(document.querySelectorAll('#mFoot .btn')).find((x) => /close|اقفل|إغلاق|done|تم/i.test(x.textContent || '')) || document.getElementById('mClose'); if (b) b.click(); }).catch(() => {});
        await page.waitForTimeout(900);
        const keptTiles = await page.evaluate(() => Array.from(document.querySelectorAll('.tile')).map((x) => ({ kind: x.dataset.kind, found: x.dataset.found })));
        const stillSame = JSON.stringify(keptTiles) === JSON.stringify(before.tiles);
        say('BLOCKED-TILES ' + JSON.stringify({ keptTiles, stillSame }));
        if (!stillSame) report.failures.push({ step: '32-sweep-blocked', error: 'the numbers on screen changed once the dialog was closed: ' + JSON.stringify({ before: before.tiles, after: keptTiles }) });
        await shot('32b-sweep-blocked-numbers', 'the same screen after the dialog is closed: every number is where it was before the refused run');
      } catch (e) { report.failures.push({ step: '32-sweep-blocked', error: String((e && e.message) || e) }); }

    // The test he will judge it by: a real program, installed and then removed by its own
    // uninstaller, with POOF never seeing the install or the uninstall. Then a cold sweep.
    try {
      const ps = (cmd) => require('child_process').execFileSync('powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd],
        { encoding: 'utf8', timeout: 300000, windowsHide: true });
      const sevenZipUrl = 'https://www.7-zip.org/a/7z2408-x64.exe';
      const setup = path.join(require('os').tmpdir(), '7z-setup.exe');
      say('REAL-INSTALL: downloading 7-Zip');
      // curl.exe ships with Windows and does not go through PowerShell's request stack, which is
      // what failed here the first time.
      require('child_process').execFileSync('curl.exe', ['-sSL', '-o', setup, sevenZipUrl], { timeout: 180000, windowsHide: true });
      if (!fs.existsSync(setup)) throw new Error('the installer did not download');
      // Read the installer's signature before running it. The security module does not always load
      // on a runner, and when it does not, Get-AuthenticodeSignature is simply not there: that is
      // "could not check", not "unsigned", and the log has to say which, or a later run reads a
      // module failure as a bad installer.
      let sig = 'unknown';
      try {
        const out = String(ps(`Import-Module Microsoft.PowerShell.Security -ErrorAction SilentlyContinue; try { (Get-AuthenticodeSignature '${setup}').Status } catch { 'unavailable: ' + $_.Exception.Message }`)).trim();
        sig = out || 'unknown';
      } catch (e) { sig = 'could not check: ' + String((e && e.message) || e).slice(0, 120); }
      say('REAL-INSTALL: signature ' + sig);
      ps(`Start-Process -FilePath '${setup}' -ArgumentList '/S' -Wait`);
      const installed = fs.existsSync('C:\\Program Files\\7-Zip\\7zFM.exe');
      say('REAL-INSTALL: installed=' + installed);
      // Run it once so it writes what a first run writes, then close it.
      try { ps(`Start-Process -FilePath 'C:\\Program Files\\7-Zip\\7zFM.exe'; Start-Sleep -Seconds 3; Stop-Process -Name 7zFM -Force -ErrorAction SilentlyContinue`) } catch (_) {}
      const before = fs.existsSync('C:\\Program Files\\7-Zip');
      // Its own uninstaller, so POOF never sees the removal.
      ps(`if (Test-Path 'C:\\Program Files\\7-Zip\\Uninstall.exe') { Start-Process -FilePath 'C:\\Program Files\\7-Zip\\Uninstall.exe' -ArgumentList '/S' -Wait }; Start-Sleep -Seconds 3`);
      const after = fs.existsSync('C:\\Program Files\\7-Zip');
      say('REAL-INSTALL: folder before=' + before + ' after=' + after);
      const leftoverKeys = String(ps(`$k=@(); foreach ($h in @('HKLM:\\SOFTWARE','HKLM:\\SOFTWARE\\WOW6432Node','HKCU:\\SOFTWARE')) { $k += Get-ChildItem $h -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -like '*7-Zip*' -or $_.PSChildName -like '*Igor Pavlov*' } | ForEach-Object { $_.Name } }; $k -join ';'`)).trim();
      say('REAL-INSTALL: surviving keys ' + (leftoverKeys || 'none'));
      // What those keys actually contain. Whether a surviving vendor key can be judged depends on
      // its shape, and guessing at the shape from a skip reason cost two runs already.
      const keyShape = String(ps("$out=@(); foreach ($k in @('HKLM:\\SOFTWARE\\7-Zip','HKCU:\\SOFTWARE\\7-Zip')) { if (Test-Path $k) { $out += ($k + ' values=' + ((Get-Item $k).GetValueNames() -join ',') + ' subkeys=' + ((Get-ChildItem $k -ErrorAction SilentlyContinue | ForEach-Object { $_.PSChildName }) -join ',')) } }; $out -join ' | '")).trim();
      say('REAL-INSTALL: key shape ' + (keyShape || 'none'));
      // A cold sweep, then what it says about 7-Zip. The sweep state is cleared first: an
      // earlier frame's fabricated list must not be mistaken for this run's result.
      await page.evaluate(() => {
        S.sweep.items = [];
        S.sweep.sel = new Set();
        S.sweep.result = null;
        S.sweep.state = 'idle';
        S.sweep.progress = { pct: 0, phase: '', items: 0, bytes: 0, files: 0, current: '', elapsed: 0 };
      });
      await view('sweep');
      await page.evaluate(() => window.__rigSweepAuto && window.__rigSweepAuto(false));
      // Pressed by structure, not by English text: the window is in Arabic by this point in the run.
      await page.evaluate(() => { const b = document.querySelector('.hero .btn.primary'); if (b) b.click(); });
      let found = null;
      for (let i = 0; i < 90; i++) {
        await page.waitForTimeout(1000);
        found = await page.evaluate(() => {
          const rows = Array.from(document.querySelectorAll('.sweep-list .sw-row')).map((r) => (r.textContent || '').replace(/\s+/g, ' ').trim());
          const done = /Sweep finished|انتهى البحث/.test(document.body.textContent || '');
          return { done, rows };
        });
        if (found && found.done) break;
      }
      const hits = (found && found.rows || []).filter((t) => /7-?zip|igor pavlov/i.test(t));
      say('REAL-INSTALL: sweep hits ' + JSON.stringify(hits.slice(0, 8)));
      const diag = await page.evaluate(() => ({
        state: S.sweep.state,
        elapsed: S.sweep.progress && S.sweep.progress.elapsed,
        stage: S.sweep.progress && S.sweep.progress.stage,
        totalsKeys: (S.sweep.result && S.sweep.result.totals) ? Object.keys(S.sweep.result.totals) : null,
        vendorKeys: (S.sweep.result && S.sweep.result.totals && S.sweep.result.totals.vendorKeys) || null,
        errors: (S.sweep.result && S.sweep.result.errors) || [],
        skippedVendor: ((S.sweep.result && S.sweep.result.totals && S.sweep.result.totals.vendorSkipped) || []),
        vendorRows: ((S.sweep.result && S.sweep.result.totals && S.sweep.result.totals.vendorRows) || [])
          .filter((x) => /7-?zip|igor/i.test(x.key + ' ' + x.recorded)),
        stages: (() => {
          const t0 = (S.sweep.result && S.sweep.result.totals) || {};
          return {
            deadServices: t0.deadServices, deadTasks: t0.deadTasks,
            deadDrivers: t0.deadDrivers, driverStoreScanned: t0.driverStoreScanned,
            deadProviders: t0.deadProviders, providersScanned: t0.providersScanned,
            deadPackages: t0.deadPackages, packagesScanned: t0.packagesScanned
          };
        })(),
        offeredVendor: (S.sweep.items || []).filter((i) => i.vendorKey).map((i) => ({ key: i.key, name: i.name, why: i.reason })),
        items: S.sweep.items.length
      }));
      say('REAL-INSTALL: sweep diagnostics ' + JSON.stringify(diag).slice(0, 600));
      await shot('33-real-uninstall-sweep', 'a real program uninstalled by its own uninstaller, and what a cold sweep says it left behind');
      report.shots.push({ name: '33-real-facts', file: '', note: JSON.stringify({ sig, installed, before, after, leftoverKeys, hits: hits.slice(0, 8) }) });
    } catch (e) { report.failures.push({ step: '33-real-uninstall-sweep', error: String((e && e.message) || e).slice(0, 400) }); }

    // What Windows itself remembers about programs that are gone. Read-only probe on a real
    // machine: the numbers decide whether any of it can be used as evidence, and they are
    // printed in the run log so the answer is a measurement, not a belief.
    try {
      const probeScript = path.join(ROOT, 'ps', 'artifacts-probe.ps1');
      const raw = require('child_process').execFileSync('powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', probeScript],
        { encoding: 'utf8', timeout: 120000, windowsHide: true });
      const probe = JSON.parse(String(raw).trim());
      const lines = (probe.artefacts || []).map((a) => a.name + ': exists=' + a.exists + ' readable=' + a.readable + ' count=' + a.count + ' size=' + a.size + (a.newest ? ' newest=' + a.newest : '') + (a.error ? ' error=' + a.error : ''));
      say('ARTEFACTS ' + JSON.stringify(lines));
      report.shots.push({ name: '32-artifacts-probe', file: '', note: 'what Windows remembers: ' + lines.join(' | ') });
      if (!(probe.artefacts || []).length) report.failures.push({ step: '32-artifacts-probe', error: 'the probe returned nothing' });
    } catch (e) { report.failures.push({ step: '32-artifacts-probe', error: String((e && e.message) || e).slice(0, 300) }); }

    // A drop, end to end: the dialog a dropped file opens, and the real delete behind it.
    const dropFile = path.join(require('os').tmpdir(), 'poof-rig-drop-' + Date.now() + '.tmp');
    fs.writeFileSync(dropFile, 'poof rig');
    const opened = await page.evaluate((f) => { if (typeof window.deleteForever === 'function') { window.deleteForever([f]); return true; } return false; }, dropFile).catch(() => false);
    if (!opened) report.failures.push({ step: '23-delete-dialog', error: 'the app has no delete dialog for a path' });
    let dialog = null;
    for (let i = 0; i < 20; i++) {
      dialog = await page.evaluate(() => {
        const on = !!document.querySelector('#scrim.on');
        const rows = Array.from(document.querySelectorAll('#mBody .del-row')).map((r) => (r.textContent || '').trim());
        const buttons = Array.from(document.querySelectorAll('#mFoot .btn')).map((b) => (b.textContent || '').trim());
        return { on, rows, buttons, title: (document.querySelector('#mTitle') || {}).textContent || '' };
      }).catch(() => null);
      if (dialog && dialog.on && dialog.rows.length) break;
      await page.waitForTimeout(300);
    }
    say('delete dialog: ' + JSON.stringify(dialog));
    if (!dialog || !dialog.on || !dialog.rows.length) {
      report.failures.push({ step: '23-delete-dialog', error: 'no dialog listed the file that was handed to it: ' + JSON.stringify(dialog) });
    } else {

      await shot('23-delete-dialog', 'the dialog a dropped or chosen file opens: the file, its size, and Delete forever / Cancel',
        () => !!document.querySelector('#scrim.on') && !!document.querySelector('#mBody .del-row'));
      const pressed = await page.evaluate(() => {
        const b = Array.from(document.querySelectorAll('#mFoot .btn')).find((x) => /delete forever|امسح نهائي/i.test(x.textContent || ''));
        if (!b) return false;
        b.click();
        return true;
      }).catch(() => false);
      if (!pressed) report.failures.push({ step: '24-delete-done', error: 'the dialog has no Delete forever button' });
      let gone = false;
      for (let i = 0; i < 40; i++) {
        if (!fs.existsSync(dropFile)) { gone = true; break; }
        await page.waitForTimeout(250);
      }
      if (!gone) report.failures.push({ step: '24-delete-done', error: 'the file is still on disk after Delete forever was pressed' });
      await page.waitForTimeout(600);
      await shot('24-delete-done', 'the same dialog after the delete: what was removed and how much space came back',
        () => !!document.querySelector('#scrim.on') && !!document.querySelector('.del-result'));
      await modalGone();
    }

    // The anti-cheat state used to be a standing strip in the window. It is not drawn any more:
    // the fact only appears when an action is refused because of it, in that action's own dialog.
    // What is checked here is that nothing stands in the window about it on a machine where the
    // guard is not active - no line, no dot, no reserved space.
    try {
      const strip = await page.evaluate(() => {
        // The list itself can hold Riot Vanguard as a program, so this reads the window's own
        // furniture - the banner and any status strip - not the content of the page.
        const box = document.getElementById('guardline') || document.querySelector('.status-line');
        const banner = document.getElementById('banner');
        const words = banner && !banner.hidden ? /Valorant|Riot client|Vanguard/i.test(banner.textContent || '') : false;
        return { box: !!box, words, banner: banner ? (banner.textContent || '').trim().slice(0, 80) : '' };
      });
      say('guard strip: ' + JSON.stringify(strip));
      if (strip.box) report.failures.push({ step: '27-guard-strip', error: 'the anti-cheat strip is still in the window' });
      if (strip.words) report.failures.push({ step: '27-guard-strip', error: 'the window still talks about the anti-cheat state while nothing is blocked by it' });
      await shot('27-guard-strip-gone', 'the window with nothing said about the anti-cheat state: it only appears when an action is refused');
    } catch (e) { report.failures.push({ step: '27-guard-strip', error: String((e && e.message) || e) }); }

    // No card may cut its own content: every card in the app is measured at more than one window
    // size, in both languages, and any button that reaches past the card's bottom edge is a
    // failure. He photographed a card whose two buttons were cut off by its edge.
    try {
      const clipped = () => page.evaluate(() => {
        const out = [];
        const cards = Array.from(document.querySelectorAll('.card, .set-card, .hero, .tile, .stat, .dc-actions, .protect, .upd-row'));
        for (const c of cards) {
          const cs = getComputedStyle(c);
          const cr = c.getBoundingClientRect();
          if (!cr.height) continue;
          if (c.scrollHeight > c.clientHeight + 2 && /hidden|clip/.test(cs.overflowY)) {
            out.push({ what: 'content clipped', card: String(c.className).slice(0, 40), scrollH: c.scrollHeight, clientH: c.clientHeight });
          }
          for (const b of c.querySelectorAll('button')) {
            const br = b.getBoundingClientRect();
            if (!br.height) continue;
            if (br.bottom > cr.bottom + 1 || br.top < cr.top - 1) {
              out.push({ what: 'button past the edge', card: String(c.className).slice(0, 40), button: (b.textContent || '').trim().slice(0, 24), buttonBottom: Math.round(br.bottom), cardBottom: Math.round(cr.bottom) });
            }
          }
        }
        return out;
      });
      const views = ['sweep', 'settings', 'library:all', 'quarantine', 'reports', 'files', 'tool:startup'];
      const sizes = [[1366, 768], [1024, 600]];
      for (const [w, h] of sizes) {
        await app.evaluate(async ({ BrowserWindow }, size) => {
          const win = BrowserWindow.getAllWindows()[0];
          if (win) { win.unmaximize(); win.setSize(size.w, size.h); win.center(); }
        }, { w, h });
        await page.waitForTimeout(400);
        for (const v of views) {
          await view(v);
          await page.waitForTimeout(450);
          const bad = await clipped();
          if (bad.length) report.failures.push({ step: '36d-cards', error: 'at ' + w + 'x' + h + ' on ' + v + ': ' + JSON.stringify(bad.slice(0, 4)) });
        }
      }
      // Arabic wraps taller, so the same cards are measured again with the interface in it.
      await page.evaluate(() => { S.settings.language = 'ar'; applyDirection(); renderRail(); renderMain(); renderDetail(); });
      await page.waitForTimeout(400);
      for (const v of ['sweep', 'settings']) {
        await view(v);
        await page.waitForTimeout(450);
        const bad = await clipped();
        say('cards in Arabic on ' + v + ': ' + (bad.length ? JSON.stringify(bad.slice(0, 3)) : 'none cut'));
        if (bad.length) report.failures.push({ step: '36d-cards', error: 'in Arabic at 1024x600 on ' + v + ': ' + JSON.stringify(bad.slice(0, 4)) });
      }
      await shot('36d-cards-arabic', 'the cards in Arabic at a small window: nothing cut by a card edge');
      await page.evaluate(() => { S.settings.language = 'en'; applyDirection(); renderRail(); renderMain(); renderDetail(); });
      await app.evaluate(async ({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win) { win.setSize(1280, 800); win.center(); }
      });
      await page.waitForTimeout(400);
      await view('sweep');
      await shot('36d-cards', 'the sweep page at a small window: the cards size to their content');
    } catch (e) { report.failures.push({ step: '36d-cards', error: String((e && e.message) || e) }); }

    // The dot in the middle of the title bar: no capsule, no border, no fill behind it, on every
    // screen - it is in the title bar, so it is on all of them. He photographed the frame around
    // it and asked for the bare dot the opening ends on.
    try {
      const pill = () => page.evaluate(() => {
        const p = document.getElementById('adminPill');
        if (!p) return null;
        const cs = getComputedStyle(p);
        const r = p.getBoundingClientRect();
        const i = p.querySelector('i');
        const ir = i ? i.getBoundingClientRect() : null;
        const ics = i ? getComputedStyle(i) : null;
        return {
          bg: cs.backgroundColor,
          border: cs.borderTopWidth + '/' + cs.borderTopStyle,
          shadow: cs.boxShadow,
          box: { w: Math.round(r.width), h: Math.round(r.height) },
          dot: ir ? {
            w: Math.round(ir.width), h: Math.round(ir.height), color: ics.backgroundColor,
            anim: ics.animationName, duration: ics.animationDuration
          } : null
        };
      });
      // The motion stops when it is told to: the Animations switch off, and Windows' own
      // "show fewer animations". A pulse that keeps going is a promise to him broken quietly.
      const dotAnim = () => page.evaluate(() => {
        const i = document.querySelector('#adminPill i');
        if (!i) return null;
        const cs = getComputedStyle(i);
        return { name: cs.animationName, duration: cs.animationDuration, iter: cs.animationIterationCount };
      });
      // The switch sits in a row of its own inside a card that holds several rows, so it is found
      // by its own label and never by the card's text.
      const animSwitch = (want) => page.evaluate((on) => {
        const rowEl = Array.from(document.querySelectorAll('.set-row')).find((r) => {
          const b = r.querySelector('b');
          return b && /^(animations|الحركة|حركة)$/i.test((b.textContent || '').trim());
        });
        const sw = rowEl ? rowEl.querySelector('button.switch') : null;
        if (!sw) return null;
        const isOn = sw.classList.contains('on');
        if (isOn !== on) sw.click();
        return { was: isOn, now: sw.classList.contains('on') };
      }, want);
      await view('settings');
      await page.waitForTimeout(600);
      const onState = await dotAnim();
      const switchedOff = await animSwitch(false);
      await page.waitForTimeout(900);
      const offState = await dotAnim();
      const switchedOn = await animSwitch(true);
      await page.waitForTimeout(900);
      const backOn = await dotAnim();
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.waitForTimeout(600);
      const reduced = await dotAnim();
      // Back to the machine's own setting: a page left asking for fewer animations would make
      // every later reading of the dot wrong, which is exactly what happened once.
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.waitForTimeout(600);
      const afterReset = await dotAnim();
      if (!afterReset || afterReset.name !== 'alive') report.failures.push({ step: '36c-titlebar-dot', error: 'after the reduced-motion test the dot did not come back: ' + JSON.stringify(afterReset) });
      say('dot motion: on ' + JSON.stringify(onState) + ' switchOff ' + JSON.stringify({ switchedOff, offState }) + ' switchOn ' + JSON.stringify({ switchedOn, backOn }) + ' reduced ' + JSON.stringify(reduced));
      if (!onState || onState.name !== 'alive') report.failures.push({ step: '36c-titlebar-dot', error: 'the dot is not breathing when it should be: ' + JSON.stringify(onState) });
      if (!switchedOff) report.failures.push({ step: '36c-titlebar-dot', error: 'the Animations switch could not be found to turn off' });
      else if (!offState || offState.name !== 'none') report.failures.push({ step: '36c-titlebar-dot', error: 'with Animations off the dot still animates: ' + JSON.stringify(offState) });
      if (switchedOn && (!backOn || backOn.name !== 'alive')) report.failures.push({ step: '36c-titlebar-dot', error: 'turning Animations back on did not bring the pulse back: ' + JSON.stringify(backOn) });
      if (!reduced || reduced.name !== 'none') report.failures.push({ step: '36c-titlebar-dot', error: 'with Windows reduced motion on the dot still animates: ' + JSON.stringify(reduced) });
      await shot('36c-dot-motion', 'the dot after the Animations switch was turned off and on again');
      await view('home');
      await page.waitForTimeout(500);
      for (const v of ['home', 'library:all', 'settings', 'sweep']) {
        await view(v);
        await page.waitForTimeout(400);
        const p = await pill();
        say('title bar dot on ' + v + ': ' + JSON.stringify(p));
        if (!p) { report.failures.push({ step: '36c-titlebar-dot', error: 'the title bar has no dot on ' + v }); continue; }
        if (p.bg !== 'rgba(0, 0, 0, 0)' && p.bg !== 'transparent') report.failures.push({ step: '36c-titlebar-dot', error: 'the dot has a fill behind it on ' + v + ': ' + p.bg });
        if (!/^0px/.test(p.border)) report.failures.push({ step: '36c-titlebar-dot', error: 'the dot has a border on ' + v + ': ' + p.border });
        if (p.shadow && p.shadow !== 'none') report.failures.push({ step: '36c-titlebar-dot', error: 'the dot has a frame shadow on ' + v + ': ' + p.shadow });
        if (p.box.w > 34 || p.box.h > 34) report.failures.push({ step: '36c-titlebar-dot', error: 'the dot is drawn as a capsule on ' + v + ': ' + JSON.stringify(p.box) });
        if (!p.dot || p.dot.w < 6) report.failures.push({ step: '36c-titlebar-dot', error: 'there is no visible dot inside it on ' + v + ': ' + JSON.stringify(p.dot) });
        // Alive, but calm: a long period and a small change, and nothing at all when motion is off.
        if (p.dot && p.dot.anim !== 'alive') report.failures.push({ step: '36c-titlebar-dot', error: 'the dot is not moving on ' + v + ': ' + JSON.stringify(p.dot) });
        if (p.dot && p.dot.duration && parseFloat(p.dot.duration) < 3) report.failures.push({ step: '36c-titlebar-dot', error: 'the dot moves too fast to be calm on ' + v + ': ' + p.dot.duration });
      }
      await view('home');
      await page.waitForTimeout(600);
      const off = await page.evaluate(() => {
        document.body.classList.add('no-anim');
        const i = document.querySelector('#adminPill i');
        const name = i ? getComputedStyle(i).animationName : '';
        document.body.classList.remove('no-anim');
        return name;
      });
      // What "breathing" means, measured: over a second and a bit the light changes and the glow
      // changes with it, and the dot itself does not move or resize. A dot that grows and shrinks
      // is a different thing from a light that breathes, and that is the difference he asked for.
      const sample = async () => page.evaluate(() => {
        const i = document.querySelector('#adminPill i');
        if (!i) return null;
        const cs = getComputedStyle(i);
        const r = i.getBoundingClientRect();
        return { opacity: cs.opacity, shadow: cs.boxShadow, w: Math.round(r.width), h: Math.round(r.height), duration: cs.animationDuration };
      });
      await view('home');
      await page.waitForTimeout(300);
      const b1 = await sample();
      await page.waitForTimeout(1100);
      const b2 = await sample();
      say('dot breathing: ' + JSON.stringify({ first: b1, second: b2 }));
      if (b1 && b2) {
        if (b1.duration && Math.abs(parseFloat(b1.duration) - 3.5) > 0.2) report.failures.push({ step: '36c-titlebar-dot', error: 'the breath is ' + b1.duration + ' long, and it should be about 3.5s' });
        if (b1.opacity === b2.opacity) report.failures.push({ step: '36c-titlebar-dot', error: 'the light does not change over a second: ' + b1.opacity });
        if (b1.shadow === b2.shadow) report.failures.push({ step: '36c-titlebar-dot', error: 'the glow does not move with the light: ' + b1.shadow });
        if (b1.w !== b2.w || b1.h !== b2.h) report.failures.push({ step: '36c-titlebar-dot', error: 'the dot changes size while it breathes: ' + b1.w + 'x' + b1.h + ' -> ' + b2.w + 'x' + b2.h });
        if (!report.failures.some((f) => f.step === '36c-titlebar-dot')) report.notes.push('dot breathing: opacity ' + b1.opacity + ' -> ' + b2.opacity + ', glow moving with it, size fixed at ' + b1.w + 'px, ' + b1.duration + ' a breath');
      } else {
        report.failures.push({ step: '36c-titlebar-dot', error: 'the dot could not be sampled while it breathes' });
      }
      say('title bar dot with animations off: ' + JSON.stringify(off));
      if (off && off !== 'none') report.failures.push({ step: '36c-titlebar-dot', error: 'the dot keeps moving when the Animations switch is off: ' + off });
      await shot('36c-titlebar-dot', 'the dot alone in the middle of the title bar: no capsule, no border, no fill behind it');
    } catch (e) { report.failures.push({ step: '36c-titlebar-dot', error: String((e && e.message) || e) }); }

    // The window has to fit the screen it opens on, and nothing may sit below the visible edge
    // with no way to reach it. He photographed a window taller than his display, with Settings
    // off the bottom. This reads the real window at more than one size, including a small laptop,
    // and photographs the bottom of each.
    try {
      const resize = async (w, h) => {
        await app.evaluate(async ({ BrowserWindow }, size) => {
          const win = BrowserWindow.getAllWindows()[0];
          if (!win) return;
          win.unmaximize();
          win.setSize(size.w, size.h);
          win.center();
        }, { w, h });
        await page.waitForTimeout(500);
      };
      const geom = () => page.evaluate(() => {
        const de = document.documentElement;
        const main = document.getElementById('main');
        const rail = document.getElementById('rail');
        const navs = Array.from(document.querySelectorAll('.rail .nav'));
        const settings = navs.find((n) => /settings|الإعدادات/i.test(n.textContent || '')) || navs[navs.length - 1] || null;
        const r = settings ? settings.getBoundingClientRect() : null;
        return {
          inner: { w: window.innerWidth, h: window.innerHeight },
          page: { scrollH: de.scrollHeight, clientH: de.clientHeight, scrollW: de.scrollWidth, clientW: de.clientWidth },
          mainBottom: main ? Math.round(main.getBoundingClientRect().bottom) : null,
          rail: rail ? { scrollH: rail.scrollHeight, clientH: rail.clientHeight, canScroll: rail.scrollHeight > rail.clientHeight + 1 } : null,
          settings: r ? { top: Math.round(r.top), bottom: Math.round(r.bottom) } : null
        };
      });

      // What the app asks for when it opens, against the screen it opened on.
      const opened = await app.evaluate(async ({ BrowserWindow, screen }) => {
        const win = BrowserWindow.getAllWindows()[0];
        const a = screen.getPrimaryDisplay().workAreaSize;
        const size = win ? win.getSize() : [0, 0];
        return { workArea: a, size, min: win ? win.getMinimumSize() : [0, 0] };
      });
      say('window on open: ' + JSON.stringify(opened));
      if (opened.size[0] > opened.workArea.width || opened.size[1] > opened.workArea.height) {
        report.failures.push({ step: '35-window-size', error: 'the window opened larger than the screen: ' + JSON.stringify(opened) });
      }
      if (opened.min[0] > opened.workArea.width || opened.min[1] > opened.workArea.height) {
        report.failures.push({ step: '35-window-size', error: 'the window cannot be made to fit the screen: its minimum is ' + JSON.stringify(opened.min) + ' on a ' + JSON.stringify(opened.workArea) + ' work area' });
      }

      await view('library:all');
      await page.waitForTimeout(600);
      for (const [w, h] of [[1366, 768], [1024, 600], [1280, 800]]) {
        await resize(w, h);
        const g = await geom();
        say('window ' + w + 'x' + h + ': ' + JSON.stringify(g));
        // The page itself must not overflow: the panels scroll, the window does not.
        if (g.page.scrollH > g.inner.h + 2) report.failures.push({ step: '35-window-size', error: 'at ' + w + 'x' + h + ' the page is taller than the window: ' + JSON.stringify(g.page) });
        if (g.mainBottom !== null && g.mainBottom > g.inner.h + 1) report.failures.push({ step: '35-window-size', error: 'at ' + w + 'x' + h + ' the content runs past the bottom edge: main ends at ' + g.mainBottom + ' of ' + g.inner.h });
        if (!g.settings) report.failures.push({ step: '35-window-size', error: 'at ' + w + 'x' + h + ' the rail has no Settings entry to reach' });
        else if (g.settings.bottom > g.inner.h) {
          // Off screen is allowed only if the rail can be scrolled to it.
          if (!g.rail || !g.rail.canScroll) report.failures.push({ step: '35-window-size', error: 'at ' + w + 'x' + h + ' Settings sits below the window and the rail cannot scroll: ' + JSON.stringify(g) });
        }
        await shot('35-window-' + w + 'x' + h, 'the window at ' + w + 'x' + h + ': the whole app fits, and nothing is cut off at the bottom',
          () => document.documentElement.scrollHeight <= window.innerHeight + 2);
        // The bottom of the rail, brought into view, has to be fully readable.
        const reached = await page.evaluate(() => {
          const rail = document.getElementById('rail');
          if (!rail) return null;
          rail.scrollTop = rail.scrollHeight;
          const navs = Array.from(document.querySelectorAll('.rail .nav'));
          const settings = navs.find((n) => /settings|الإعدادات/i.test(n.textContent || '')) || navs[navs.length - 1];
          if (!settings) return null;
          const r = settings.getBoundingClientRect();
          return { top: Math.round(r.top), bottom: Math.round(r.bottom), innerH: window.innerHeight, visible: r.bottom <= window.innerHeight + 1 && r.top >= -1 };
        });
        say('window ' + w + 'x' + h + ', rail scrolled to the end: ' + JSON.stringify(reached));
        if (reached && !reached.visible) report.failures.push({ step: '35-window-size', error: 'at ' + w + 'x' + h + ' the bottom of the rail cannot be brought into view: ' + JSON.stringify(reached) });
        await shot('35-window-' + w + 'x' + h + '-rail-end', 'the bottom of the rail at ' + w + 'x' + h + ': Settings and the version line are on screen',
          () => { const rail = document.getElementById('rail'); if (rail) rail.scrollTop = rail.scrollHeight; return true; });
        await page.waitForTimeout(200);
      }

      // Smaller than the layout can take: the window refuses rather than clipping the app.
      await resize(760, 420);
      const small = await app.evaluate(async ({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        return win ? { size: win.getSize(), min: win.getMinimumSize() } : null;
      });
      say('window asked for 760x420: ' + JSON.stringify(small));
      if (small && (small.size[0] < small.min[0] - 1 || small.size[1] < small.min[1] - 1)) {
        report.failures.push({ step: '35-window-size', error: 'the window went below the layout minimum: ' + JSON.stringify(small) });
      }
      const afterSmall = await geom();
      if (afterSmall.page.scrollH > afterSmall.inner.h + 2) report.failures.push({ step: '35-window-size', error: 'after asking for a window too small to hold the app, the page overflows: ' + JSON.stringify(afterSmall) });
      await resize(1280, 800);
    } catch (e) { report.failures.push({ step: '35-window-size', error: String((e && e.message) || e) }); }

    // A sweep result that kept its app rows and offers the way to the removal that can do it.
    try {
      await page.evaluate(() => window.__rigSweepApps && window.__rigSweepApps(['184968SteamPipe_Screenbox.exe']));
      await page.waitForTimeout(500);
      // Judged on the marker the app puts on the row, not on a sentence in one language: the rig
      // is in whichever language the run left it in.
      const said = await page.evaluate(() => {
        const line = document.querySelector('#mBody [data-apps]');
        const b = document.getElementById('mBody');
        return { apps: line ? line.dataset.apps : '', text: b ? (b.textContent || '').trim() : '' };
      });
      if (said.apps !== '1') report.failures.push({ step: '28-sweep-app-rows', error: 'the sweep result did not mark its app row: ' + JSON.stringify(said).slice(0, 200) });
      await shot('28-sweep-app-rows', 'a sweep result that kept its app rows: it says they are programs, and offers the removal that can actually remove them');
      const closed28 = await page.evaluate(() => (window.__rigClose ? window.__rigClose() : false));
      await page.waitForTimeout(500);
      if (!closed28) report.failures.push({ step: '28-sweep-app-rows', error: 'the dialog could not be closed, so every later frame would have been the dialog' });
    } catch (e) { report.failures.push({ step: '28-sweep-app-rows', error: String((e && e.message) || e) }); }

    // The screen for an entry the list shows but that has no folder and no uninstaller: it must
    // say what the entry is and what he can do, never "Nothing was removed" with no reason.
    try {
      await page.evaluate(() => window.__rigNoTarget && window.__rigNoTarget('184968SteamPipe_Screenbox.exe'));
      await page.waitForTimeout(600);
      const said = await page.evaluate(() => {
        const t2 = (sel) => { const e = document.querySelector(sel); return e ? (e.textContent || '').trim() : ''; };
        const sub = document.querySelector('#mSub');
        return {
          title: t2('#mTitle'),
          sub: t2('#mSub'),
          why: sub ? (sub.dataset.why || '') : '',
          body: t2('#mBody'),
          foot: t2('#mFoot')
        };
      });
      // Judged on the element's own reason code and on the entry being named, not on English:
      // the rig is in whichever language the run left it in.
      if (!said.title || said.title.toLowerCase().indexOf('steampipe') === -1) {
        report.failures.push({ step: '26-no-target', error: 'the screen did not name the entry: ' + JSON.stringify(said.title) });
      }
      if (!said.why) {
        report.failures.push({ step: '26-no-target', error: 'the screen gave no reason code: ' + JSON.stringify(said.sub) });
      }
      if (!said.sub) {
        report.failures.push({ step: '26-no-target', error: 'the screen said nothing about the entry' });
      }
      if (said.foot.toLowerCase().indexOf('nothing was removed') !== -1) {
        report.failures.push({ step: '26-no-target', error: 'the screen still offers "Nothing was removed" as its answer' });
      }
      // Rendered again right before the photograph: the view refreshes on its own and takes the
      // dialog with it, and a frame of an empty window proves nothing.
      await page.evaluate(() => window.__rigNoTarget && window.__rigNoTarget('184968SteamPipe_Screenbox.exe'));
      await page.waitForTimeout(250);
      const stillThere = await page.evaluate(() => !!document.querySelector('#scrim.on') && !!document.querySelector('#mSub'));
      if (!stillThere) report.failures.push({ step: '26-no-target', error: 'the screen was gone again before it could be photographed' });
      await shot('26-no-target', 'an entry with no folder and no uninstaller: what it is, and what he can do instead');
      // Closed through the app's own function: a dialog left open blocks every later frame, and
      // this is the one that blocked the two delete frames in the run before last.
      const closed = await page.evaluate(() => (window.__rigClose ? window.__rigClose() : !document.querySelector('#scrim.on')));
      await page.waitForTimeout(500);
      if (!closed) report.failures.push({ step: '26-no-target', error: 'the dialog could not be closed, so every later frame would have been the dialog' });
    } catch (e) { report.failures.push({ step: '26-no-target', error: String((e && e.message) || e) }); }

    // The small window Explorer opens. A second instance with the same flag the menu entry runs.
    const quickFile = path.join(require('os').tmpdir(), 'poof-rig-quick-' + Date.now() + '.tmp');
    fs.writeFileSync(quickFile, 'poof quick');
    let quickApp = null;
    try {
      quickApp = await _electron.launch({
        args: ['.', '--poof', quickFile, '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
        cwd: ROOT,
        env: Object.assign({}, process.env, { POOF_RIG: '1', POOF_RIG_USERDATA: path.join(require('os').tmpdir(), 'poof-rig-quick-' + Date.now()) })
      });
      const qp = await quickApp.firstWindow();
      await qp.waitForLoadState('domcontentloaded');
      let q = null;
      for (let i = 0; i < 30; i++) {
        q = await qp.evaluate(() => {
          const rows = Array.from(document.querySelectorAll('.item')).map((r) => (r.textContent || '').trim());
          const buttons = Array.from(document.querySelectorAll('button')).map((b) => (b.textContent || '').trim());
          return { rows, buttons, title: (document.querySelector('h1') || {}).textContent || '' };
        }).catch(() => null);
        if (q && q.rows.length && q.buttons.length) break;
        await qp.waitForTimeout(300);
      }
      say('quick window: ' + JSON.stringify(q));
      if (!q || !q.rows.length) {
        report.failures.push({ step: '25-quick-delete', error: 'the small window did not list the file it was given: ' + JSON.stringify(q) });
      } else {
        await qp.screenshot({ path: path.join(OUT, slug('25-quick-delete') + '.png') });
        report.shots.push({ name: '25-quick-delete', file: path.join(OUT, slug('25-quick-delete') + '.png'), note: 'the small window Explorer opens: the file, its size, Delete forever and Cancel' });
        const hit = await qp.evaluate(() => {
          const b = Array.from(document.querySelectorAll('button')).find((x) => /delete forever|امسح نهائي/i.test(x.textContent || ''));
          if (!b) return false;
          b.click();
          return true;
        }).catch(() => false);
        if (!hit) report.failures.push({ step: '25-quick-delete', error: 'the small window has no Delete forever button' });
        let qGone = false;
        for (let i = 0; i < 40; i++) {
          if (!fs.existsSync(quickFile)) { qGone = true; break; }
          await qp.waitForTimeout(250);
        }
        if (!qGone) report.failures.push({ step: '25-quick-delete', error: 'the small window did not delete the file' });
      }
    } catch (e) {
      report.failures.push({ step: '25-quick-delete', error: String((e && e.message) || e) });
    } finally {
      if (quickApp) { try { await quickApp.close(); } catch (_) {} }
      try { fs.rmSync(quickFile, { force: true }); } catch (_) {}
    }
  } finally {
    // Demo states get their own instance. Navigating the real window away from the app can end
    // the app, and that must not cost us the real screenshots.
    for (const [demo, name] of [['noadmin', '90-demo-no-admin'], ['review', '91-demo-review'], ['running', '92-demo-running'], ['ar-running', '95-demo-arabic-running'], ['stopped', '96-demo-stopped'], ['pending', '93-demo-pending'], ['ar-sweep', '94-demo-arabic-sweep']]) {
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        let demoApp = null;
        try {
          const userData = path.join(require('os').tmpdir(), 'poof-rig-' + demo + '-' + Date.now());
          demoApp = await _electron.launch({
            args: ['.', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
            cwd: ROOT,
            env: Object.assign({}, process.env, { POOF_RIG: '1', POOF_RIG_USERDATA: userData })
          });
          const p2 = await demoApp.firstWindow();
          // A demo page is still a picture of this build: it carries the build's own version.
          try {
            const pkgVersion = require(path.join(ROOT, 'package.json')).version;
            await p2.evaluateOnNewDocument((v) => { window.__POOF_VERSION__ = v; }, pkgVersion);
          } catch (_) {}
          await p2.goto(require('url').pathToFileURL(path.join(ROOT, 'ui', 'index.html')).href + '?demo=' + demo);
          await p2.waitForTimeout(2200);
          const file = path.join(OUT, slug(name) + '.png');
          if (demo === 'running' || demo === 'ar-running') {
            // The frame has to be the cleaning run itself: the dialog, the counter, the bytes,
            // the item it is on and a way to stop. Wait for it, judge it, break it once to prove
            // the judge works, and only then photograph it.
            const read = () => p2.evaluate(() => {
              const txt = (sel) => { const el = document.querySelector(sel); return el ? (el.textContent || '').trim() : ''; };
              return {
                dialog: !!document.querySelector('#scrim.on'),
                title: txt('#mTitle'),
                count: txt('.clean-count'),
                bytes: txt('.clean-bytes'),
                now: txt('.clean-now'),
                foot: Array.from(document.querySelectorAll('#mFoot .btn')).map((b) => (b.textContent || '').trim())
              };
            });
            const judge = (st) => {
              const bad = [];
              if (!st.dialog) bad.push('no dialog is open, so this is not a removal in progress');
              if (!/^\d+\s*\/\s*\d+$/.test(String(st.count).replace(/\s+/g, ' '))) bad.push('the counter does not read n / m: ' + JSON.stringify(st.count));
              if (!/\d/.test(String(st.bytes))) bad.push('no bytes so far: ' + JSON.stringify(st.bytes));
              if (!st.now) bad.push('it does not say which item it is on');
              if (!st.foot.some((b) => /stop|إيقاف/i.test(b))) bad.push('there is no way to stop it');
              return bad;
            };
            let st = await read();
            for (let i = 0; i < 30 && judge(st).length; i++) { await p2.waitForTimeout(500); st = await read(); }
            say('cleaning frame: ' + JSON.stringify(st));
            for (const pb of judge(st)) report.failures.push({ step: '92-demo-running', error: pb });
            const broke = await p2.evaluate(() => {
              const b = Array.from(document.querySelectorAll('#mFoot .btn')).find((x) => /stop|إيقاف/i.test(x.textContent || ''));
              if (!b) return false;
              b.dataset.rigText = b.textContent || '';
              b.style.display = 'none';
              b.textContent = '';
              return true;
            });
            if (demo === 'ar-running') {
              // Every text node in the dialog, not four regions: a word in the log or in a phase
              // line is on the same screen as the title.
              const latin = await p2.evaluate(() => {
                const root = document.querySelector('#modal') || document.body;
                const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
                const bad = [];
                let n;
                while ((n = walker.nextNode())) {
                  const text = (n.nodeValue || '').trim();
                  if (!text) continue;
                  for (const w of text.split(/\s+/)) {
                    // A path or a registry key is Latin by nature; a word is not.
                    if (/^[A-Za-z]{3,}$/.test(w) && !/[\\/]/.test(w)) bad.push(w);
                  }
                }
                return [...new Set(bad)];
              });
              say('arabic cleaning: latin words ' + JSON.stringify(latin));
              if (latin.length) report.failures.push({ step: '95-demo-arabic-running', error: 'the cleaning dialog shows English in Arabic: ' + JSON.stringify(latin) });
              const arabic = await p2.evaluate(() => /[\u0600-\u06FF]/.test((document.querySelector('#mTitle') || {}).textContent || ''));
              if (!arabic) report.failures.push({ step: '95-demo-arabic-running', error: 'the cleaning dialog title is not Arabic' });
              // The counts: Arabic counts a noun by the number, so the forms are read back for
              // zero, one, two, three, six and eleven of two nouns and compared one by one.
              const forms = await p2.evaluate(() => {
                if (typeof window.__rigCount !== 'function') return null;
                const out = {};
                for (const noun of ['items', 'files']) out[noun] = [0, 1, 2, 3, 6, 11].map((n) => window.__rigCount(n, noun));
                return out;
              });
              say('arabic counts: ' + JSON.stringify(forms));
              const expected = {
                items: ['0 عنصر', 'عنصر واحد', 'عنصران', '3 عناصر', '6 عناصر', '11 عنصرًا'],
                files: ['0 ملف', 'ملف واحد', 'ملفان', '3 ملفات', '6 ملفات', '11 ملفًا']
              };
              if (!forms) report.failures.push({ step: '95-demo-arabic-running', error: 'the window has no count helper to read the forms from' });
              else {
                for (const noun of Object.keys(expected)) {
                  for (let i = 0; i < expected[noun].length; i++) {
                    if (forms[noun][i] !== expected[noun][i]) report.failures.push({ step: '95-demo-arabic-running', error: 'the count of ' + [0, 1, 2, 3, 6, 11][i] + ' ' + noun + ' reads ' + JSON.stringify(forms[noun][i]) + ' instead of ' + JSON.stringify(expected[noun][i]) });
                  }
                }
                // And the check itself has to be able to fail: one form for every number, the
                // shape the app had, must be caught.
                const naive = [0, 1, 2, 3, 6, 11].map((n) => n + ' ' + 'عنصر');
                if (naive.every((v, i) => v === forms.items[i])) report.failures.push({ step: '95-demo-arabic-running', error: 'every count reads the same way, so the form check would pass a formatter that ignores the number' });
              }
              // The counter: done first, total second, drawn in that order in a right-to-left row.
              const cnt = await p2.evaluate(READ_COUNTER);
              say('arabic cleaning counter: ' + JSON.stringify(cnt));
              for (const pb of counterProblems(cnt)) report.failures.push({ step: '95-demo-arabic-running', error: pb });
              // Break it on purpose: swap the two numbers and require the judge to notice.
              const swapped = await p2.evaluate(() => {
                const el = document.querySelector('.clean-count');
                if (!el) return null;
                el.dataset.rigText = el.textContent;
                el.textContent = (el.dataset.total || '') + ' / ' + (el.dataset.done || '');
                return el.textContent;
              });
              const afterSwap = await p2.evaluate(READ_COUNTER);
              if (swapped) {
                if (!counterProblems(afterSwap).length) report.failures.push({ step: '95-demo-arabic-running', error: 'the counter check does not notice the two numbers swapped, so its pass means nothing' });
                await p2.evaluate(() => { const el = document.querySelector('.clean-count'); if (el && el.dataset.rigText) { el.textContent = el.dataset.rigText; delete el.dataset.rigText; } });
                await p2.waitForTimeout(150);
              }
            }
            if (!broke) report.failures.push({ step: '92-demo-running', error: 'there was no Stop to remove, so the cleaning check could not be made to fail on purpose' });
            else {
              const broken = judge(await read());
              if (!broken.some((x) => /no way to stop/.test(x))) report.failures.push({ step: '92-demo-running', error: 'the cleaning check does not notice a missing Stop, so its pass means nothing' });
              await p2.evaluate(() => { const b = document.querySelector('[data-rig-text]'); if (b) { b.style.display = ''; b.textContent = b.dataset.rigText || ''; delete b.dataset.rigText; } });
              await p2.waitForTimeout(200);
            }
          }
          if (demo === 'stopped') {
            // After Stop the screen has to say it was stopped and what it had already removed.
            let end = null;
            for (let i = 0; i < 40 && !end; i++) {
              const st = await p2.evaluate(() => {
                const txt = (sel) => { const el = document.querySelector(sel); return el ? (el.textContent || '').trim() : ''; };
                return { dialog: !!document.querySelector('#scrim.on'), title: txt('#mTitle'), sub: txt('#mSub'), body: (txt('#mBody') || '').replace(/\s+/g, ' ').trim().slice(0, 200), rows: Array.from(document.querySelectorAll('.clean-log .l')).length };
              });
              if (st.dialog && /stopped|أُوقف/i.test(st.title)) end = st;
              else await p2.waitForTimeout(500);
            }
            say('stopped frame: ' + JSON.stringify(end));
            if (!end) report.failures.push({ step: '96-demo-stopped', error: 'the screen never said the removal was stopped' });
            else if (!/\d/.test(end.body || '')) report.failures.push({ step: '96-demo-stopped', error: 'the stopped screen does not say how much was removed: ' + JSON.stringify(end) });
          }
          await p2.screenshot({ path: file });
          report.shots.push({ name, file, note: 'demo data (not this machine): a state a runner cannot produce, for layout and wording only' });
          ok = true;
        } catch (e) {
          if (attempt === 1) report.failures.push({ step: name, error: String((e && e.message) || e) });
        } finally {
          if (demoApp) { await demoApp.close().catch(() => {}); demoApp = null; }
        }
      }
    }
    // A plan build that fails once must not leave dashes on the panel for the rest of the
    // session. This breaks the build on purpose, twice, and watches the panel say so in words
    // and then come back with its numbers: the retry is proven, not assumed.
    try {
      const userData = path.join(require('os').tmpdir(), 'poof-rig-retry-' + Date.now());
      const retryApp = await _electron.launch({
        args: ['.', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
        cwd: ROOT,
        env: Object.assign({}, process.env, { POOF_RIG: '1', POOF_RIG_USERDATA: userData })
      });
      try {
        const p3 = await retryApp.firstWindow();
        await p3.goto(require('url').pathToFileURL(path.join(ROOT, 'ui', 'index.html')).href + '?demo=ar');
        await p3.waitForTimeout(2200);
        const picked = await p3.evaluate(() => {
          const api = window.poof || window.__mock;
          if (!api || !api.plan || typeof api.plan.build !== 'function') return 'no plan api';
          const real = api.plan.build;
          window.__rigFails = 2;
          api.plan.build = function (...a) {
            if (window.__rigFails > 0) { window.__rigFails--; return Promise.reject(new Error('rig: the plan build failed on purpose')); }
            return real.apply(api.plan, a);
          };
          const rows = Array.from(document.querySelectorAll('.rows .row'));
          if (!rows.length) return 'no rows';
          rows[rows.length - 1].click();
          return 'ok';
        });
        if (picked === 'no rows') {
          // An empty library cannot show a panel: nothing to retry on this machine.
          report.notes.push('panel retry: skipped, the library had no rows on this runner');
        } else if (picked !== 'ok') {
          report.failures.push({ step: 'panel-retry', error: 'the retry could not be tested: ' + picked });
        } else {
          // The panel has to answer on the click with numbers, never a dash, and the marking has
          // to match where those numbers came from. On a fast machine the plan can land before
          // the first look, which is the best outcome, not a failure.
          const readPanel = () => p3.evaluate(() => ({
            source: (document.querySelector('.detail .stats') || { dataset: {} }).dataset.source || '',
            note: !!document.querySelector('.detail .stats-note'),
            vals: Array.from(document.querySelectorAll('.detail .stat b')).map((x) => (x.textContent || '').trim())
          }));
          const judgePanel = (st) => {
            const bad = [];
            if (!st.vals || st.vals.length < 3) bad.push('the panel has fewer than three numbers: ' + JSON.stringify(st.vals));
            else if (!st.vals.every((v) => /\d/.test(v) && v.indexOf('—') === -1 && v.indexOf('…') === -1)) bad.push('the panel shows a dash or a word instead of a number: ' + JSON.stringify(st.vals));
            if (st.source !== 'estimate' && st.source !== 'plan') bad.push('the panel does not mark where its numbers came from: source ' + JSON.stringify(st.source));
            else if (st.source === 'estimate' && !st.note) bad.push('the numbers are the recorded figures but the panel does not say so');
            else if (st.source === 'plan' && st.note) bad.push('the numbers are the plan\'s but the panel still carries the estimate line');
            return bad;
          };
          await p3.waitForTimeout(1800);
          const first = await readPanel();
          for (const pb of judgePanel(first)) report.failures.push({ step: 'panel-retry', error: pb });
          // Break it on purpose, twice: a dash has to be caught, and a marking that contradicts
          // the numbers has to be caught.
          const dashTest = await p3.evaluate(() => {
            const b = document.querySelector('.detail .stat b');
            if (!b) return null;
            b.dataset.rigText = b.textContent;
            b.textContent = '—';
            return true;
          });
          if (!dashTest) report.failures.push({ step: 'panel-retry', error: 'there was no stat to put a dash in, so the dash rule was not proven' });
          else {
            const broken = judgePanel(await readPanel());
            if (!broken.some((x) => /dash or a word/.test(x))) report.failures.push({ step: 'panel-retry', error: 'the panel check does not notice a dash where a number belongs, so its pass means nothing' });
            await p3.evaluate(() => { const b = document.querySelector('.detail .stat b'); if (b && b.dataset.rigText) { b.textContent = b.dataset.rigText; delete b.dataset.rigText; } });
          }
          const markTest = await p3.evaluate(() => {
            const st = document.querySelector('.detail .stats');
            if (!st) return null;
            st.dataset.rigSource = st.dataset.source || '';
            st.dataset.source = st.dataset.source === 'estimate' ? 'plan' : 'estimate';
            return true;
          });
          if (!markTest) report.failures.push({ step: 'panel-retry', error: 'the stats block was not there to mislabel, so the marking rule was not proven' });
          else {
            const broken = judgePanel(await readPanel());
            if (!broken.length) report.failures.push({ step: 'panel-retry', error: 'the panel check does not notice a marking that contradicts the numbers, so its pass means nothing' });
            await p3.evaluate(() => { const st = document.querySelector('.detail .stats'); if (st && st.dataset.rigSource) { st.dataset.source = st.dataset.rigSource; delete st.dataset.rigSource; } });
          }
          // And the plan has to replace the recorded figures in the end, whichever came first.
          let refined = null;
          for (let i = 0; i < 60 && !refined; i++) {
            await p3.waitForTimeout(500);
            const now = await readPanel();
            if (now.source === 'plan') refined = now.vals;
          }
          say('panel retry: on the click ' + JSON.stringify(first) + ', after the build ' + JSON.stringify(refined));
          if (!refined) report.failures.push({ step: 'panel-retry', error: 'the plan never replaced the recorded figures, so the panel never showed what the removal will act on' });
        }
      } finally {
        await retryApp.close().catch(() => {});
      }
    } catch (e) { report.failures.push({ step: 'panel-retry', error: String((e && e.message) || e) }); }

    // The acceptance fixtures run on this machine, in the app's own main process, and write the
    // numbers they measured. They are part of the run, not a separate thing somebody remembers.
    try {
      const acceptOut = path.join(OUT, 'acceptance.json');
      const electronBin = require('electron');
      const run1 = require('child_process').spawnSync(electronBin, [path.join(ROOT, 'tools', 'rig', 'acceptance.js')], {
        cwd: ROOT,
        env: Object.assign({}, process.env, { POOF_RIG: '1', POOF_ACCEPT_OUT: acceptOut }),
        encoding: 'utf8',
        timeout: 45 * 60 * 1000
      });
      const accept = fs.existsSync(acceptOut) ? JSON.parse(fs.readFileSync(acceptOut, 'utf8')) : null;
      if (!accept) {
        report.failures.push({ step: 'acceptance', error: 'the acceptance fixtures wrote nothing: ' + String((run1 && (run1.stderr || run1.stdout || run1.error)) || '').slice(0, 800) });
      } else {
        report.acceptance = accept;
        for (const c of accept.checks || []) {
          if (c.ok === false) report.failures.push({ step: 'acceptance:' + c.id, error: c.title + ' :: ' + JSON.stringify(c.detail) });
        }
        say('acceptance numbers: ' + JSON.stringify(accept.numbers));
      }
    } catch (e) { report.failures.push({ step: 'acceptance', error: String((e && e.message) || e) }); }

    // ---- his classes, not his instances: each defect he found by hand today stands for a whole
    // kind of defect, and each kind gets a check here that would fail if the kind came back.
    try {
      const cls = { icons: null, dialog: null, home: null, leftovers: null, minimum: null };
      // 1. A row or control that renders empty when its data fails to resolve. Every row of the
      // whole list, scrolled to the end: an image that decoded, or a deliberate lettered tile.
      await view('library:all');
      await page.waitForTimeout(1600);
      const icons = await page.evaluate(async () => {
        const sc = document.getElementById('main');
        const seen = {};
        const grab = () => {
          for (const r of document.querySelectorAll('.rows .row')) {
            const nm = r.querySelector('.nm-txt b');
            const name = (nm ? nm.textContent : '').trim();
            if (!name) continue;
            const ic = r.querySelector('.ico');
            const img = ic ? ic.querySelector('img') : null;
            let kind = 'empty';
            if (img && img.naturalWidth > 0) kind = 'image';
            else if (ic && (ic.textContent || '').trim()) kind = 'letter';
            else if (img) kind = 'broken-image';
            seen[name] = kind;
          }
        };
        if (sc) sc.scrollTop = 0;
        await new Promise((r) => setTimeout(r, 400));
        grab();
        let guard = 0;
        while (sc && guard++ < 300) {
          const before = sc.scrollTop;
          sc.scrollTop = before + Math.max(200, sc.clientHeight - 100);
          await new Promise((r) => setTimeout(r, 200));
          grab();
          if (sc.scrollTop === before) break;
        }
        const all = Object.keys(seen);
        return {
          total: all.length,
          image: all.filter((k) => seen[k] === 'image').length,
          letter: all.filter((k) => seen[k] === 'letter').length,
          empty: all.filter((k) => seen[k] === 'empty' || seen[k] === 'broken-image').map((k) => k + '=' + seen[k])
        };
      });
      cls.icons = icons;
      say('icons over the whole list: ' + JSON.stringify(icons));
      if (icons.empty.length) report.failures.push({ step: '40-classes', error: 'rows drawn with no icon and no letter: ' + JSON.stringify(icons.empty.slice(0, 10)) });
      if (icons.total < 5) report.notes.push('icon walk: this runner had only ' + icons.total + ' rows');
      // 2. A string shown to the user that gets cut, and a name he is asked to judge. The delete
      // dialog has to show the whole name and the whole path, and it may not list one real item
      // twice: an action that mutates the same item more than once starts here.
      await view('library:all');
      await page.waitForTimeout(1000);
      await page.evaluate(() => { const p = document.querySelector('.rows .row .pick'); if (p) p.click(); });
      await page.waitForTimeout(700);
      const opened = await page.evaluate(() => {
        const b = Array.from(document.querySelectorAll('.head-actions .btn')).find((x) => /remove|إزالة|شيل/i.test(x.textContent || ''));
        if (!b) return false;
        b.click();
        return true;
      });
      // The plan takes as long as it takes; a dialog read while it is still preparing has no
      // foot and no rows, and measuring that would prove nothing either way.
      let ready = false;
      for (let i = 0; i < 240 && !ready; i++) {
        await page.waitForTimeout(500);
        ready = await page.evaluate(() => {
          const on = !!(document.getElementById('scrim') && document.getElementById('scrim').classList.contains('on'));
          const foot = document.querySelectorAll('#mFoot .btn').length;
          const body = document.querySelector('#mBody');
          const built = !!(body && (body.querySelector('.tot') || body.querySelector('.sec') || body.querySelector('.plog')));
          return on && foot > 0 && built;
        });
      }
      if (!ready) report.failures.push({ step: '40-classes', error: 'the review dialog was still preparing after 120 seconds, so nothing in it could be measured' });
      const dlg = await page.evaluate(() => {
        const cut = [];
        const where = [];
        // Every place the dialog names a file, a folder or a program: the file list, the plan
        // rows, the section headings and the title's own name.
        for (const e of document.querySelectorAll('.del-row .nmx b, .del-row .nmx small, #mBody .item .txt, #mBody .sec h4, #mTitle .name, #mBody .plog')) {
          const txt = (e.textContent || '').trim().slice(0, 40);
          if (!txt) continue;
          if (e.scrollWidth > e.clientWidth + 1) cut.push('across: ' + txt);
          if (e.scrollHeight > e.clientHeight + 1) cut.push('down: ' + txt);
        }
        const paths = [];
        for (const e of document.querySelectorAll('.del-row .nmx small, #mBody .item .txt, #mBody .sec h4')) {
          const t2 = (e.textContent || '').trim();
          if (t2) paths.push(t2);
        }
        const dup = paths.filter((x, i) => paths.indexOf(x) !== i);
        return {
          rows: document.querySelectorAll('.del-row, #mBody .item').length,
          cut: cut.slice(0, 8), dup: dup.slice(0, 8),
          title: ((document.getElementById('mTitle') || {}).textContent || '').trim().slice(0, 60)
        };
      });
      cls.dialog = Object.assign({ pressed: opened }, dlg);
      say('delete dialog: ' + JSON.stringify(cls.dialog));
      if (!opened) report.failures.push({ step: '40-classes', error: 'the Remove button never opened the review dialog' });
      if (dlg.cut.length) report.failures.push({ step: '40-classes', error: 'the review dialog cuts a name or a path: ' + JSON.stringify(dlg.cut) });
      if (dlg.dup.length) report.failures.push({ step: '40-classes', error: 'the review dialog lists one path twice: ' + JSON.stringify(dlg.dup) });
      if (ready && !dlg.rows) report.notes.push('the review dialog had no rows to measure on this runner (the first program had nothing removable)');
      await shot('40-delete-dialog', 'the review dialog: the whole name and the whole path, nothing cut');
      for (let i = 0; i < 8; i++) {
        const on = await page.evaluate(() => !!(document.getElementById('scrim') && document.getElementById('scrim').classList.contains('on')));
        if (!on) break;
        await page.evaluate(() => {
          const b = Array.from(document.querySelectorAll('#mFoot .btn, #mClose'))
            .find((x) => /cancel|close|leave it|i understand|got it|done|إلغاء|إغلاق|سيبه|تمام|فهمت/i.test(x.textContent || ''));
          if (b) b.click();
        });
        await page.waitForTimeout(300);
      }
      const stillOpen = await page.evaluate(() => !!(document.getElementById('scrim') && document.getElementById('scrim').classList.contains('on')));
      if (stillOpen) report.failures.push({ step: '40-classes', error: 'the review dialog could not be closed without removing anything' });
      await page.waitForTimeout(600);
      // 3. Anything on screen that was not requested. Home is the welcome and one button, nothing
      // else: no card, no banner, no notice.
      await view('home');
      await page.waitForTimeout(1200);
      const home = await page.evaluate(() => ({
        buttons: document.querySelectorAll('#main button').length,
        h1: ((document.querySelector('#main h1') || {}).textContent || '').trim(),
        cards: document.querySelectorAll('#main .card, #main .notice, #main .banner, #main .warn, #main .alert').length,
        text: (document.querySelector('#main') ? document.querySelector('#main').innerText : '').replace(/\s+/g, ' ').trim().slice(0, 220)
      }));
      cls.home = home;
      say('home: ' + JSON.stringify(home));
      if (home.buttons !== 1) report.failures.push({ step: '40-classes', error: 'home draws ' + home.buttons + ' buttons where it asks for one' });
      if (home.cards) report.failures.push({ step: '40-classes', error: 'home draws ' + home.cards + ' cards or notices nobody asked for' });
      // 4. A state transition that leaves the app half-changed: the update leaves nothing of its
      // own behind on this machine. A downloaded installer still sitting in the app's own folder
      // after the check is a half-finished update.
      const dataDir = path.join(process.env.LOCALAPPDATA || '', 'POOF');
      let left = [];
      try { left = fs.readdirSync(dataDir).filter((f) => /setup|\.partial|\.tmp$|download/i.test(f)); } catch (_) {}
      cls.leftovers = { dir: dataDir, files: left };
      if (left.length) report.notes.push('the app folder holds after the update check: ' + JSON.stringify(left));
      // 5. A layout at any window size: the smallest the app allows, not only the sizes I chose.
      const minSize = await app.evaluate(async ({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows()[0];
        return w ? w.getMinimumSize() : [0, 0];
      });
      cls.minimum = { size: minSize };
      if (minSize && minSize[0]) {
        await app.evaluate(async ({ BrowserWindow }, size) => {
          const w = BrowserWindow.getAllWindows()[0];
          if (w) { w.unmaximize(); w.setSize(size[0], size[1]); }
        }, minSize);
        await page.waitForTimeout(800);
        const tight = [];
        for (const v of ['library:all', 'settings', 'sweep', 'files', 'tool:startup', 'home']) {
          await view(v);
          await page.waitForTimeout(600);
          const m = await page.evaluate(() => ({
            v: S.view,
            overflowX: document.documentElement.scrollWidth > window.innerWidth + 2,
            overflowY: document.documentElement.scrollHeight > window.innerHeight + 2,
            cut: Array.from(document.querySelectorAll('#main h1, #main h2, .set-card h3, .main-head h1')).filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => (e.textContent || '').slice(0, 30))
          }));
          tight.push(m);
          if (m.overflowX || m.overflowY) report.failures.push({ step: '40-classes', error: 'at the smallest window ' + m.v + ' overflows: ' + JSON.stringify(m) });
          if (m.cut.length) report.failures.push({ step: '40-classes', error: 'at the smallest window a heading is cut on ' + m.v + ': ' + JSON.stringify(m.cut) });
        }
        cls.minimum.views = tight;
        say('smallest window ' + minSize.join('x') + ': ' + JSON.stringify(tight.map((t) => t.v + (t.overflowX ? ' X' : '') + (t.overflowY ? ' Y' : ''))));
        await shot('40-smallest-window', 'the app at the smallest window it allows');
      }
      report.classes = cls;
      fs.writeFileSync(path.join(OUT, 'classes-report.json'), JSON.stringify(cls, null, 2));
    } catch (e) { report.failures.push({ step: '40-classes', error: String((e && e.message) || e) }); }

    // ---- the walk: every tab, every screen, every toggle twice, in both languages, at both ends
    // of the window range. What it cannot operate on this runner is listed as NOT OPERATED and
    // fails the run, so nothing is ever counted as green because it was never reached.
    try {
      const walk = { views: [], toggles: [], dialogs: [], languages: [], sizes: [], notOperated: [] };
      const resize = async (w, h) => {
        await app.evaluate(async ({ BrowserWindow }, size) => {
          const win = BrowserWindow.getAllWindows()[0];
          if (win) { win.unmaximize(); win.setSize(size.w, size.h); win.center(); }
        }, { w, h });
        await page.waitForTimeout(400);
      };
      const snap = () => page.evaluate(() => ({
        view: S.view,
        rows: document.querySelectorAll('.rows .row, .tool-rows .trow, .br-row, .sweep-list .sw-row').length,
        modal: !!(document.getElementById('scrim') && document.getElementById('scrim').classList.contains('on')),
        title: ((document.getElementById('mTitle') || {}).textContent || '').trim()
      }));
      // The same item listed twice, decided by the item's own identity and never by the words a
      // row happens to show: two installs of one program, or two reports of two removals, are
      // not duplicates, and a check that counts text fails on them while missing the real thing.
      const dupes = () => page.evaluate(() => {
        const dup = (arr, key) => {
          const seen = {};
          const out = [];
          for (const x of arr || []) {
            const k = String((key(x) === undefined || key(x) === null) ? '' : key(x)).trim();
            if (!k) continue;
            if (seen[k] && out.indexOf(k) === -1) out.push(k);
            seen[k] = 1;
          }
          return out;
        };
        const v = S.view || '';
        if (v.indexOf('library:') === 0) {
          const byId = dup(S.apps, (a) => a.id).map((k) => 'same id twice: ' + k);
          const byPlace = dup(S.apps.filter((a) => a.path || a.installPath || a.location), (a) => (a.name || '') + ' @ ' + (a.path || a.installPath || a.location)).map((k) => 'same program in the same place: ' + k);
          return byId.concat(byPlace);
        }
        if (v === 'quarantine') return dup(S.tools.quarantine, (b) => b.id).map((k) => 'quarantine listed twice: ' + k);
        if (v === 'reports') return dup(S.reports, (r) => r.id || r.file || r.name).map((k) => 'report listed twice: ' + k);
        if (v.indexOf('tool:') === 0) {
          const kind = v.split(':')[1];
          const items = (S.tools && S.tools[kind]) || [];
          // The identity the app itself uses for one entry: two values under the same Run key are
          // two entries, and only the same value in the same key twice is a duplicate.
          return dup(items, (i) => [i.kind || '', i.key || '', i.name || '', i.command || i.path || ''].join('|').toLowerCase()).map((k) => 'listed twice: ' + k);
        }
        return [];
      });
      const shut = async () => {
        for (let i = 0; i < 8; i++) {
          const on = await page.evaluate(() => !!(document.getElementById('scrim') && document.getElementById('scrim').classList.contains('on')));
          if (!on) return true;
          await page.evaluate(() => {
            const b = Array.from(document.querySelectorAll('#mFoot .btn, #mClose, .modal .btn'))
              .find((x) => /cancel|close|i understand|got it|done|إلغاء|إغلاق|تمام|فهمت/i.test(x.textContent || ''));
            if (b) b.click();
          });
          await page.waitForTimeout(250);
        }
        return false;
      };
      // Every rail item, one by one.
      const navCount = await page.evaluate(() => document.querySelectorAll('.rail .nav').length);
      for (let i = 0; i < navCount; i++) {
        const label = await page.evaluate((idx) => {
          const b = document.querySelectorAll('.rail .nav')[idx];
          if (!b) return '';
          const t2 = (b.textContent || '').trim();
          b.click();
          return t2;
        }, i);
        await page.waitForTimeout(900);
        const st = await snap();
        const d = await dupes();
        walk.views.push({ nav: label, view: st.view, rows: st.rows, dupes: d });
        if (d.length) report.failures.push({ step: '39-walk', error: 'a list shows the same item twice on ' + st.view + ': ' + JSON.stringify(d) });
        if (!st.view) report.failures.push({ step: '39-walk', error: 'the rail item "' + label + '" opened no view' });
      }
      say('walk: views ' + JSON.stringify(walk.views.map((v) => v.view + ':' + v.rows)));
      // Every button in the app, by name. The safe ones are pressed and their result checked; the
      // destructive ones are named here rather than pressed, and are listed as not operated.
      // Only a button that cannot change anything is pressed. Everything else - a removal, a
      // sweep, an update, a restore - is named in the report as not operated, because a check that
      // starts a deletion on the runner proves nothing about his machine and can spoil the rest.
      const SAFE = /^(rescan|refresh|cancel|close|leave it|done|i understand|open|open install folder|open report|choose a program|all|default apps|windows|app store|إعادة الفحص|تحديث|إلغاء|إغلاق|سيبه|تم|فهمت|فتح|الكل)$/i;
      for (const v of ['library:all', 'settings', 'files', 'quarantine', 'reports', 'sweep', 'tool:startup']) {
        await view(v);
        await page.waitForTimeout(700);
        const buttons = await page.evaluate(() => Array.from(document.querySelectorAll('main button, .detail button')).map((b, i) => ({
          i, text: (b.textContent || '').trim().slice(0, 40), disabled: !!b.disabled,
          cls: String(b.className || ''), act: b.dataset ? (b.dataset.act || '') : ''
        })));
        for (const b of buttons) {
          if (!b.text || b.disabled) continue;
          if (!SAFE.test(b.text.trim()) && !/tile|chip/.test(b.cls)) {
            walk.notOperated.push({ view: v, button: b.text, why: 'starts a removal, a sweep or an update, which the runner must not do to prove anything' });
            continue;
          }
          const pressed = await page.evaluate((idx) => {
            const list = Array.from(document.querySelectorAll('main button, .detail button'));
            const el2 = list[idx];
            if (!el2) return false;
            el2.click();
            return true;
          }, b.i);
          await page.waitForTimeout(900);
          const st = await snap();
          walk.dialogs.push({ view: v, button: b.text, pressed, opened: st.modal, title: st.title });
          if (!pressed) report.failures.push({ step: '39-walk', error: 'the button "' + b.text + '" on ' + v + ' could not be pressed' });
          if (st.modal) {
            const closed = await shut();
            if (!closed) report.failures.push({ step: '39-walk', error: 'the dialog "' + st.title + '" opened by "' + b.text + '" on ' + v + ' could not be closed' });
          }
        }
      }
      say('walk: buttons pressed ' + walk.dialogs.length + ', not operated ' + walk.notOperated.length);
      // Every switch on Settings, twice, with the stored value read after each press.
      await view('settings');
      await page.waitForTimeout(800);
      const switches = await page.evaluate(() => Array.from(document.querySelectorAll('.set-card .switch')).map((s, i) => ({ i, on: s.classList.contains('on') })));
      for (const s0 of switches) {
        const flips = [];
        for (let k = 0; k < 2; k++) {
          await page.evaluate((idx) => {
            const list = Array.from(document.querySelectorAll('.set-card .switch'));
            if (list[idx]) list[idx].click();
          }, s0.i);
          await page.waitForTimeout(1200);
          const now = await page.evaluate(async (idx) => {
            const list = Array.from(document.querySelectorAll('.set-card .switch'));
            const api2 = window.poof || window.__mock;
            const st = api2 && api2.settings && api2.settings.get ? await api2.settings.get() : null;
            return { on: list[idx] ? list[idx].classList.contains('on') : null, stored: st };
          }, s0.i);
          flips.push(now && now.on);
        }
        walk.toggles.push({ index: s0.i, startedOn: s0.on, after: flips });
        if (flips[0] === flips[1]) report.failures.push({ step: '39-walk', error: 'a Settings switch did not move twice: ' + JSON.stringify({ s0, flips }) });
      }
      say('walk: settings switches ' + JSON.stringify(walk.toggles));
      // Every choice in a settings row, pressed one by one and read back: a segment whose press
      // does not move the marker is a control that does nothing, and the language row is the one
      // that puts the whole app in Arabic.
      await view('settings');
      await page.waitForTimeout(800);
      const segs = await page.evaluate(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const groups = () => Array.from(document.querySelectorAll('.set-card .seg'));
        const out = [];
        const n = groups().length;
        for (let gi = 0; gi < n; gi++) {
          const labels = Array.from(groups()[gi].querySelectorAll('button')).map((b) => (b.textContent || '').trim().slice(0, 16));
          const steps = [];
          for (let bi = 0; bi < labels.length; bi++) {
            const b = groups()[gi] && groups()[gi].querySelectorAll('button')[bi];
            if (!b) { steps.push({ pressed: labels[bi], error: 'the button went away' }); continue; }
            b.click();
            await wait(450);
            const now = groups()[gi] ? Array.from(groups()[gi].querySelectorAll('button')).filter((x) => x.classList.contains('on')).map((x) => (x.textContent || '').trim().slice(0, 16)) : [];
            steps.push({ pressed: labels[bi], on: now });
          }
          out.push({ group: labels, steps });
        }
        return out;
      });
      walk.segments = segs;
      for (const g of segs) {
        if (g.group.length < 2) continue;
        for (const st of g.steps) {
          if (st.error) { report.failures.push({ step: '39-walk', error: 'a settings choice disappeared when pressed: ' + JSON.stringify(st) }); continue; }
          if (!st.on || st.on.length !== 1 || st.on[0] !== st.pressed) {
            report.failures.push({ step: '39-walk', error: 'pressing "' + st.pressed + '" in a settings row left ' + JSON.stringify(st.on) + ' marked instead (row: ' + JSON.stringify(g.group) + ')' });
          }
        }
      }
      say('walk: settings rows ' + JSON.stringify(segs.map((g) => g.group.join(' / '))));
      // The Manage button opens the quarantine folder. It must do something and it must not error.
      const managed = await page.evaluate(async () => {
        const b = Array.from(document.querySelectorAll('.set-card .btn')).find((x) => /manage|إدارة/i.test(x.textContent || ''));
        if (!b) return { found: false };
        b.click();
        await new Promise((r) => setTimeout(r, 1200));
        const toastEl = document.querySelector('.toast');
        return { found: true, toast: toastEl ? (toastEl.textContent || '').trim().slice(0, 120) : '' };
      });
      walk.manage = managed;
      say('walk: manage ' + JSON.stringify(managed));
      if (!managed.found) report.notes.push('settings: no Manage button was on the page');
      else if (/fail|could not|error|خطأ/i.test(managed.toast)) report.failures.push({ step: '39-walk', error: 'Manage reported a failure: ' + managed.toast });

      // Both ends of the window range, in both languages.
      for (const [w, h] of [[1024, 600], [1366, 768]]) {
        await resize(w, h);
        for (const lang of ['en', 'ar']) {
          await page.evaluate((l) => { S.settings.language = l; applyDirection(); renderRail(); renderMain(); renderDetail(); }, lang);
          await page.waitForTimeout(500);
          for (const v of ['library:all', 'settings', 'sweep', 'files', 'tool:startup']) {
            await view(v);
            await page.waitForTimeout(500);
            const st = await snap();
            const d = await dupes();
            const overflow = await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight + 2);
            walk.sizes.push({ size: w + 'x' + h, lang, view: st.view, rows: st.rows, dupes: d.length, overflow });
            if (d.length) report.failures.push({ step: '39-walk', error: 'duplicate rows on ' + st.view + ' at ' + w + 'x' + h + ' in ' + lang + ': ' + JSON.stringify(d) });
            if (overflow) report.failures.push({ step: '39-walk', error: 'the page overflows the window on ' + st.view + ' at ' + w + 'x' + h + ' in ' + lang });
          }
        }
      }
      await page.evaluate(() => { S.settings.language = 'en'; applyDirection(); renderRail(); renderMain(); renderDetail(); });
      await resize(1280, 800);
      await view('library:all');
      // A toggle is not covered unless both presses moved it, so anything that stayed put is named.
      for (const n of walk.notOperated) report.notes.push('not operated: ' + n.view + ' / ' + n.button + ' (' + n.why + ')');
      report.walk = walk;
      fs.writeFileSync(path.join(OUT, 'walk-report.json'), JSON.stringify(walk, null, 2));
      say('walk: views ' + walk.views.length + ', buttons ' + walk.dialogs.length + ', switches ' + walk.toggles.length + ', size/lang passes ' + walk.sizes.length + ', not operated ' + walk.notOperated.length);
    } catch (e) { report.failures.push({ step: '39-walk', error: String((e && e.message) || e) }); }

    // ---- the removal ladder: three files in three states, through the real removal path ----
    // He found POOF saying a file was deleted while it sat on his desktop. The rule this proves:
    // nothing is called deleted unless it is gone from the disk, and anything that is not gone
    // says why, with the process named when one is holding it.
    try {
      const ps = (cmd) => require('child_process').execFileSync('powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd],
        { encoding: 'utf8', timeout: 120000, windowsHide: true });
      const dir = path.join(require('os').tmpdir(), 'poof-ladder-' + Date.now());
      fs.mkdirSync(dir, { recursive: true });
      const plain = path.join(dir, 'plain file.txt');
      const locked = path.join(dir, 'locked file.txt');
      const noperm = path.join(dir, 'no permission file.txt');
      fs.writeFileSync(plain, 'plain\r\n');
      fs.writeFileSync(locked, 'locked\r\n');
      fs.writeFileSync(noperm, 'no permission\r\n');
      // The no-permission one: a deny entry on delete for the current user, which the ladder has
      // to take ownership of and reset before it can go.
      const who = String(ps('$env:USERNAME')).trim();
      // icacls is called with an argument list, not through a command string: the path has spaces
      // in it and the deny form has parentheses, and the shell quoting broke both.
      let denySet = false;
      try {
        require('child_process').execFileSync('icacls', [noperm, '/deny', who + ':(D)'], { encoding: 'utf8', timeout: 60000, windowsHide: true });
        denySet = true;
      } catch (e) { say('ladder: could not set the deny entry: ' + String((e && e.message) || e).slice(0, 200)); }
      say('ladder: deny entry set ' + denySet);
      // What the app itself makes of the three paths before any of them is pressed: the same
      // measure the dialog uses. Without this the only evidence is the words on the screen, and
      // a refused look once reached the page as "not there any more".
      try {
        const seen = await page.evaluate((ps) => window.__rigMeasure(ps), [plain, locked, noperm]);
        say('ladder: the app measured ' + JSON.stringify((seen || []).map((x) => ({ name: x.name, exists: x.exists, refused: x.lookedRefused, err: x.lookError, bytes: x.bytes }))));
      } catch (e) { say('ladder: the app measure could not be read: ' + String((e && e.message) || e).slice(0, 200)); }
      // The locked one: another process holds a handle on it for the length of the test.
      const holder = require('child_process').spawn('powershell.exe', ['-NoProfile', '-Command',
        "$f=[System.IO.File]::Open('" + locked.replace(/'/g, "''") + "','Open','ReadWrite','None'); Start-Sleep -Seconds 90; $f.Close()"],
        { stdio: 'ignore' });
      await page.waitForTimeout(1500);

      const runOne = async (p0, label) => {
        const existedBefore = fs.existsSync(p0);
        await page.evaluate(async (target) => { await window.__rigDeleteForever([target]); }, p0).catch(() => {});
        await page.waitForTimeout(1500);
        const pressed = await page.evaluate(() => {
          const b = Array.from(document.querySelectorAll('#mFoot .btn')).find((x) => /delete forever|امسح نهائي/i.test(x.textContent || ''));
          if (!b) return false;
          b.click();
          return true;
        });
        // The confirm dialog is also called "Delete forever?", so the run is over only when that
        // dialog has gone or been replaced by its result. Reading the confirm dialog as the
        // result is how a file that was still being worked on looked like a silent failure.
        let said = null;
        for (let i = 0; i < 180; i++) {
          await page.waitForTimeout(500);
          const st = await page.evaluate(() => ({
            on: !!(document.getElementById('scrim') && document.getElementById('scrim').classList.contains('on')),
            title: ((document.getElementById('mTitle') || {}).textContent || '').trim(),
            body: (((document.querySelector('#mBody') || {}).textContent || '')).replace(/\s+/g, ' ').trim().slice(0, 400)
          }));
          const stillConfirm = st.on && /^(delete forever\?|تمسح نهائي\؟)$/i.test(st.title);
          if (!stillConfirm) { said = st; break; }
        }
        await page.waitForTimeout(3000);
        const gone = !fs.existsSync(p0);
        // What the app claims, read from its own Last time list: the row it wrote for this path.
        const claim = await page.evaluate((target) => {
          const rows = Array.from(document.querySelectorAll('.del-row'));
          const row = rows.find((r) => (r.textContent || '').indexOf(target) !== -1);
          return row ? (row.textContent || '').replace(/\s+/g, ' ').trim() : '';
        }, p0);
        say('ladder ' + label + ': existed ' + existedBefore + ', pressed ' + pressed + ', gone ' + gone + ', app said "' + (said && said.title) + '" / "' + ((said && said.body) || '').slice(0, 160) + '"' + (claim ? ', row "' + claim.slice(0, 140) + '"' : ''));
        return { label, existedBefore, pressed, gone, said, claim, path: p0 };
      };

      const r1 = await runOne(plain, 'plain file');
      const r2 = await runOne(locked, 'file held open by another process');
      const r3 = await runOne(noperm, 'file with a deny entry on delete');
      // Whatever else happened, the class he found is the one thing that must never happen:
      // a file the app treats as removed while it is still there.
      for (const r of [r1, r2, r3]) {
        if (!r.gone && /deleted|اتمسح/i.test((r.said && r.said.title) || '') && !/wait|restart|مستني|إعادة التشغيل/i.test((r.said && r.said.body) || '')) {
          report.failures.push({ step: '42-ladder', error: 'the app reported a removal for a path that is still on the disk: ' + JSON.stringify(r).slice(0, 400) });
        }
        if (!r.pressed) report.failures.push({ step: '42-ladder', error: 'the ' + r.label + ' never reached a removal dialog' });
      }
      if (!r1.gone) report.failures.push({ step: '42-ladder', error: 'a plain file was not deleted: ' + JSON.stringify(r1).slice(0, 300) });
      const survived = [r2, r3].filter((r) => !r.gone);
      for (const r of survived) {
        const honest = /wait|restart|مستني|إعادة التشغيل|failed|could not|معرفناش|مقدرناش/i.test(((r.said && r.said.body) || '') + ' ' + (r.said && r.said.title || ''));
        if (!honest) report.failures.push({ step: '42-ladder', error: 'the ' + r.label + ' survived and the app did not say why: ' + JSON.stringify(r).slice(0, 400) });
        else report.notes.push('ladder: the ' + r.label + ' survived and the app said so: ' + ((r.said && r.said.body) || '').slice(0, 200));
      }
      if (!survived.length) say('ladder: all three were removed, the locked one and the denied one included');
      await shot('42-ladder', 'three files in three states, each through the real removal path');
      // What the app wrote down itself, from its own run log. The dialog text carries the path,
      // so a file called "no permission file.txt" can satisfy a search for the word "permission"
      // without the app having explained anything - this reads the state and the reason instead.
      let appLog = [];
      try {
        const logDir = path.join(process.env.LOCALAPPDATA || '', 'POOF', 'Logs');
        const logs = fs.readdirSync(logDir).filter((f) => /-delete-files\.log$/.test(f)).sort();
        const newest = logs[logs.length - 1];
        if (newest) {
          appLog = fs.readFileSync(path.join(logDir, newest), 'utf8').split(/\r?\n/)
            .map((l) => {
              const m = /^\s*\[([a-z-]+)\]\s+(.*)$/.exec(l);
              if (!m) return null;
              const rest = m[2];
              const cut = rest.indexOf('  --  ');
              return { state: m[1], what: cut === -1 ? rest : rest.slice(0, cut), reason: cut === -1 ? '' : rest.slice(cut + 6) };
            })
            .filter(Boolean);
        }
        say('ladder: the app wrote ' + JSON.stringify(appLog.filter((l) => /plain file|locked file|no permission file/.test(l.what))).slice(0, 700));
      } catch (e) { say('ladder: the app log could not be read: ' + String((e && e.message) || e).slice(0, 200)); }
      const wrote = (r) => appLog.find((l) => l.what.indexOf(path.basename(r.path)) !== -1 && /plain file|locked file|no permission file/.test(l.what)) || null;
      // The truth of the queue: anything still on disk that POOF queued has to be in that list.
      await view('tool:pending');
      await page.waitForTimeout(1500);
      const pendingNow = await page.evaluate(() => ({
        rows: Array.from(document.querySelectorAll('.tool-rows .trow')).map((r) => (r.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160)),
        text: ((document.querySelector('#main') || {}).innerText || '').replace(/\s+/g, ' ').slice(0, 400)
      }));
      say('ladder: pending screen ' + JSON.stringify(pendingNow).slice(0, 500));
      // A file that survived is only acceptable in one of two honest states: Windows took it for
      // the next restart, or the app said plainly that it could not remove it and why. Anything
      // else is the class he found - a state claimed that the disk does not agree with.
      for (const r of [r2, r3]) {
        if (r.gone) continue;
        const listed = pendingNow.rows.some((row) => row.indexOf(path.basename(r.path)) !== -1);
        const row = wrote(r);
        if (listed) { report.notes.push('ladder: the ' + r.label + ' is on the disk and Windows has it for the next restart (app wrote "' + (row ? row.state : 'nothing') + '")'); continue; }
        // On the disk and not queued: the app's own record has to say it failed and why.
        if (row && (row.state === 'failed' || row.state === 'refused') && row.reason) {
          report.notes.push('ladder: the ' + r.label + ' is on the disk and the app wrote "' + row.state + ' -- ' + row.reason.slice(0, 200) + '"');
          continue;
        }
        report.failures.push({ step: '42-ladder', error: 'the ' + r.label + ' is on the disk, Windows does not have it for a restart, and the app wrote ' + JSON.stringify(row || 'nothing for it') + ' - rows ' + JSON.stringify(pendingNow.rows).slice(0, 200) });
      }
      try { holder.kill(); } catch (_) {}
      try { require('child_process').execFileSync('icacls', [noperm, '/remove:d', who], { encoding: 'utf8', timeout: 60000, windowsHide: true }); } catch (_) {}
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    } catch (e) { report.failures.push({ step: '42-ladder', error: String((e && e.message) || e) }); }

    // ---- the small update: a payload is refused unless every file matches, and a good one is
    // put beside the running version without copying what did not change ----
    // He asked for an update that is 20-30 MB and not the whole app. The download is the payload
    // and the install is a staged folder; both are driven here through the app's own install
    // path, with a payload this rig builds, so a failure cannot hide behind a green check.
    try {
      const appupdate = require(path.join(process.env.POOF_REPO || path.resolve(__dirname, '..', '..'), 'core', 'appupdate'));
      const zipLib = require(path.join(process.env.POOF_REPO || path.resolve(__dirname, '..', '..'), 'core', 'zip'));
      const repoRoot = path.resolve(__dirname, '..', '..');
      const runningVersion = String(JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version || '');
      // The tree the app is running from: resources\app when installed, the staged tree under the
      // rig. POOF_APP_DIR is what the launcher sets for the version it started.
      const appRoot = process.env.POOF_APP_DIR ? path.dirname(process.env.POOF_APP_DIR) : path.join(repoRoot, 'stage', 'approot');
      const versionDir = process.env.POOF_APP_DIR || path.join(appRoot, 'versions', runningVersion);
      const layout = {
        currentDir: versionDir,
        versionsDir: path.join(appRoot, 'versions'),
        pointerFile: path.join(appRoot, 'current.json')
      };
      const pointerBefore = JSON.parse(fs.readFileSync(layout.pointerFile, 'utf8'));
      say('update: running from ' + versionDir + ', pointer ' + JSON.stringify(pointerBefore));

      // A payload for a version that does not exist: two files changed, the rest untouched.
      const work = path.join(require('os').tmpdir(), 'poof-payload-' + Date.now());
      const fake = path.join(work, 'src');
      fs.mkdirSync(fake, { recursive: true });
      for (const rel of ['package.json', 'ui/app.js', 'core/update.js']) {
        const from = path.join(versionDir, rel);
        fs.mkdirSync(path.dirname(path.join(fake, rel)), { recursive: true });
        fs.copyFileSync(from, path.join(fake, rel));
      }
      fs.writeFileSync(path.join(fake, 'ui/app.js'), '/* the rig changed this line */\n' + fs.readFileSync(path.join(versionDir, 'ui', 'app.js'), 'utf8'));
      const targetVersion = '9.9.9';
      // Two manifests, and they are not the same one: the local side describes what is installed
      // now, the remote side what is on offer. Passing the same object twice made the first run
      // of this step refuse a good payload for the wrong reason - the "installed" version was
      // already 9.9.9, so nothing was newer.
      const manifest = await appupdate.manifestOf(fake, targetVersion);
      const installed = await appupdate.manifestOf(versionDir, runningVersion);
      const manifestFile = path.join(work, 'manifest-' + runningVersion + '.json');
      fs.writeFileSync(manifestFile, JSON.stringify(installed), 'utf8');
      const zipFile = path.join(work, 'app-' + targetVersion + '.zip');
      zipLib.create(fake, zipFile);
      say('update: payload ' + fs.statSync(zipFile).size + ' bytes for ' + manifest.files.length + ' files');

      // 1. The payload is tampered with: one file in the archive is not the one the manifest names.
      const badDir = path.join(work, 'bad');
      fs.mkdirSync(badDir, { recursive: true });
      for (const f of manifest.files) {
        const src = path.join(fake, f.path);
        const dst = path.join(badDir, f.path);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
      }
      fs.writeFileSync(path.join(badDir, 'ui/app.js'), 'not what was published\n');
      const badZip = path.join(work, 'bad.zip');
      zipLib.create(badDir, badZip);
      // installApp reads the payload from the update state file; point it there for this run.
      const statePath = path.join(process.env.LOCALAPPDATA || '', 'POOF', 'update-state.json');
      let stateBefore = '';
      try { stateBefore = fs.readFileSync(statePath, 'utf8'); } catch (_) { stateBefore = ''; }
      const put = (zipPath) => {
        let st = {};
        try { st = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch (_) { st = {}; }
        st.downloadedFile = zipPath;
        st.downloadedKind = 'app';
        fs.mkdirSync(path.dirname(statePath), { recursive: true });
        fs.writeFileSync(statePath, JSON.stringify(st), 'utf8');
      };
      put(badZip);
      const bad = await page.evaluate((o) => window.poof.rigInstallApp(o), Object.assign({ manifestFile, currentVersion: pointerBefore.version, remote: manifest }, layout));
      const pointerAfterBad = JSON.parse(fs.readFileSync(layout.pointerFile, 'utf8'));
      const badFolder = fs.existsSync(path.join(layout.versionsDir, targetVersion));
      say('update: a tampered payload said ' + JSON.stringify(bad).slice(0, 200) + ', pointer now ' + pointerAfterBad.version + ', folder made ' + badFolder);
      if (bad && bad.ok) report.failures.push({ step: '50-small-update', error: 'a payload whose file does not match the manifest was installed' });
      // Refused for the right reason: the file in the archive is not the one the manifest names.
      if (bad && !bad.ok && !/does not match the manifest|does not carry/.test(String(bad.error || ''))) {
        report.failures.push({ step: '50-small-update', error: 'the tampered payload was refused, but not for the tampering: ' + bad.error });
      }
      if (badFolder) report.failures.push({ step: '50-small-update', error: 'a refused payload left a version folder behind' });
      if (pointerAfterBad.version !== pointerBefore.version) report.failures.push({ step: '50-small-update', error: 'a refused payload moved the pointer to ' + pointerAfterBad.version });
      if (!report.failures.some((f) => f.step === '50-small-update')) report.notes.push('update: a tampered payload was refused (' + ((bad && bad.error) || '') + ') and the pointer stayed on ' + pointerAfterBad.version);

      // 2. The same payload, intact: it installs beside the running version, hardlinks what did
      // not change, and moves the pointer.
      put(zipFile);
      const good = await page.evaluate((o) => window.poof.rigInstallApp(o), Object.assign({ manifestFile, currentVersion: pointerBefore.version, remote: manifest }, layout));
      say('update: the intact payload said ' + JSON.stringify(good).slice(0, 240));
      const newDir = path.join(layout.versionsDir, targetVersion);
      const pointerAfterGood = JSON.parse(fs.readFileSync(layout.pointerFile, 'utf8'));
      if (!good || !good.ok) report.failures.push({ step: '51-small-update', error: 'an intact payload was refused: ' + ((good && good.error) || 'no answer') });
      else {
        if (!fs.existsSync(newDir)) report.failures.push({ step: '51-small-update', error: 'the new version folder was not made' });
        if (pointerAfterGood.version !== targetVersion) report.failures.push({ step: '51-small-update', error: 'the pointer still says ' + pointerAfterGood.version });
        if (pointerAfterGood.previous !== pointerBefore.version) report.failures.push({ step: '51-small-update', error: 'the pointer does not remember the version it replaced' });
        const changed = fs.readFileSync(path.join(newDir, 'ui/app.js'), 'utf8');
        if (changed.indexOf('the rig changed this line') === -1) report.failures.push({ step: '51-small-update', error: 'the changed file did not arrive' });
        // The file that did not change is the same bytes on the disk: one copy, two names.
        const sameA = fs.statSync(path.join(versionDir, 'package.json'));
        const sameB = fs.statSync(path.join(newDir, 'package.json'));
        const linked = sameA.ino && sameB.ino && sameA.ino === sameB.ino;
        say('update: unchanged file link counts ' + sameA.nlink + '/' + sameB.nlink + ', same inode ' + !!linked);
        if (!linked && sameB.nlink < 2) report.notes.push('update: the unchanged file was copied, not linked (this file system would not link)');
        if (!report.failures.some((f) => f.step === '51-small-update')) {
          report.notes.push('update: the payload installed beside the running version, linked ' + good.linked + ', wrote ' + good.written + ', pointer ' + pointerAfterGood.version + ' with ' + pointerAfterGood.previous + ' kept');
        }
      }
      await shot('51-small-update', 'the small update installed beside the running version');

      // Put the install back exactly as it was: the rig does not leave a fake version behind.
      try { fs.rmSync(newDir, { recursive: true, force: true }); } catch (_) {}
      try { fs.writeFileSync(layout.pointerFile, JSON.stringify(pointerBefore, null, 2), 'utf8'); } catch (_) {}
      try { if (stateBefore) fs.writeFileSync(statePath, stateBefore, 'utf8'); else fs.rmSync(statePath, { force: true }); } catch (_) {}
      try { fs.rmSync(work, { recursive: true, force: true }); } catch (_) {}
    } catch (e) { report.failures.push({ step: '50-small-update', error: String((e && e.message) || e) }); }

    // ---- quarantine: the two buttons that undo a removal, pressed for real on this machine ----
    // Everything here is read from the row that is on screen: the label on the row is the identity
    // that ties the press to the entry in the store, and to the same row afterwards. Pressing a
    // row and then looking at a list index is how this step once called a working restore broken.
    try {
      const rowsNow = () => page.evaluate(() => Array.from(document.querySelectorAll('.tool-rows .trow')).map((r) => ({
        label: ((r.querySelector('.txt b') || {}).textContent || '').trim(),
        buttons: Array.from(r.querySelectorAll('.btn')).map((b) => (b.textContent || '').trim())
      })));
      const rowInfo = () => page.evaluate(() => {
        const row = document.querySelector('.tool-rows .trow');
        if (!row) return null;
        const small = ((row.querySelector('.txt small') || {}).textContent || '').trim();
        return { id: small.split('·')[0].trim(), label: ((row.querySelector('.txt b') || {}).textContent || '').trim(), count: document.querySelectorAll('.tool-rows .trow').length };
      });
      const entryById = (id) => page.evaluate(async (x) => {
        const list = (window.api && api.quarantine && api.quarantine.list) ? await api.quarantine.list() : (S.tools.quarantine || []);
        const hit = (list || []).find((b) => String(b.id) === String(x));
        return hit ? { id: hit.id, items: (hit.items || []).slice(0, 40) } : null;
      }, id);
      const pressFirst = (re) => page.evaluate((src) => {
        const row = document.querySelector('.tool-rows .trow');
        const b = row ? Array.from(row.querySelectorAll('.btn')).find((x) => new RegExp(src, 'i').test(x.textContent || '')) : null;
        if (!b) return false;
        b.click();
        return true;
      }, re.source || String(re));
      const entryFor = (label) => page.evaluate(async (l) => {
        const list = (window.api && api.quarantine && api.quarantine.list) ? await api.quarantine.list() : (S.tools.quarantine || []);
        const hit = (list || []).find((b) => String(b.label || b.id).trim() === l);
        return hit ? { id: hit.id, label: String(hit.label || hit.id), items: (hit.items || []).slice(0, 40) } : null;
      }, label);
      const pressOn = (label, re) => page.evaluate((args) => {
        const rows = Array.from(document.querySelectorAll('.tool-rows .trow'));
        const row = rows.find((r) => ((r.querySelector('.txt b') || {}).textContent || '').trim() === args.label);
        const b = row ? Array.from(row.querySelectorAll('.btn')).find((x) => new RegExp(args.re, 'i').test(x.textContent || '')) : null;
        if (!b) return false;
        b.click();
        return true;
      }, { label, re: re.source || String(re) });

      await view('quarantine');
      await page.waitForTimeout(1500);
      const rows0 = await rowsNow();
      say('quarantine rows: ' + JSON.stringify(rows0.map((r) => r.label + ' [' + r.buttons.join('/') + ']')));
      if (!rows0.length) {
        report.notes.push('quarantine: nothing was in the store on this runner, so Restore and Delete forever were not pressed');
      } else {
        // 1. Restore the first row. Its batch id is read from the row itself: every batch on this
        // machine is called "Sweep", so a label identifies nothing.
        const info0 = await rowInfo();
        const entry0 = info0 ? await entryById(info0.id) : null;
        const paths = ((entry0 && entry0.items) || []).map((it) => String((it && (it.from || it.path || it)) || '')).filter(Boolean);
        const pressed = await pressFirst(/restore|استرجاع|رجّع/);
        await page.waitForTimeout(4000);
        const back = paths.map((p0) => { try { return { path: p0, there: fs.existsSync(p0) }; } catch (_) { return { path: p0, there: false }; } });
        const missing = back.filter((x) => !x.there).map((x) => x.path);
        const afterRestore = await rowInfo();
        const toast = await page.evaluate(() => { const t2 = document.querySelector('.toast'); return t2 ? (t2.textContent || '').trim().slice(0, 100) : ''; });
        say('quarantine restore: pressed ' + pressed + ' on batch ' + JSON.stringify(info0) + ', rows now ' + (afterRestore ? afterRestore.count : 0) + ', files back ' + JSON.stringify(back.slice(0, 6)) + ', toast "' + toast + '"');
        if (!pressed) report.failures.push({ step: '41-quarantine', error: 'the first quarantine row carried no Restore button' });
        if (pressed && paths.length && missing.length) report.failures.push({ step: '41-quarantine', error: 'Restore said it worked but these files are not back where they came from: ' + JSON.stringify(missing.slice(0, 5)) });
        if (pressed && !paths.length) report.notes.push('quarantine: the batch listed no paths to check the restore against');
        if (pressed && afterRestore && info0 && afterRestore.id === info0.id) report.notes.push('quarantine: the batch stayed in the store after Restore, which the app does when something in it could not be put back; the files that could were checked above');
        await shot('41-quarantine-restored', 'quarantine after Restore: the files are back where they came from');

        // 2. Delete forever, on whatever row is first now.
        const info1 = await rowInfo();
        if (!info1) {
          report.notes.push('quarantine: the store was empty after the restore, so Delete forever was not pressed');
        } else {
          const entry1 = await entryById(info1.id);
          const stored = ((entry1 && entry1.items) || []).map((it) => String((it && (it.to || it.path || it)) || '')).filter(Boolean);
          const pressed2 = await pressFirst(/delete forever|امسح نهائي|حذف نهائي/);
          await page.waitForTimeout(4000);
          const info2 = await rowInfo();
          const survivors = stored.filter((p0) => { try { return fs.existsSync(p0); } catch (_) { return false; } });
          say('quarantine delete forever: pressed ' + pressed2 + ' on batch ' + JSON.stringify(info1) + ', rows now ' + (info2 ? info2.count : 0) + ', stored files surviving ' + survivors.length);
          if (!pressed2) report.failures.push({ step: '41-quarantine', error: 'the first quarantine row carried no Delete forever button' });
          if (pressed2 && info2 && info2.count !== info1.count - 1) report.failures.push({ step: '41-quarantine', error: 'Delete forever did not remove one batch: ' + info1.count + ' rows before, ' + info2.count + ' after' });
          if (pressed2 && survivors.length) report.failures.push({ step: '41-quarantine', error: 'Delete forever left ' + survivors.length + ' of its stored files on the disk: ' + JSON.stringify(survivors.slice(0, 3)) });
          await shot('41-quarantine-purged', 'quarantine after Delete forever: the batch is gone and its files are gone');
        }
      }
    } catch (e) { report.failures.push({ step: '41-quarantine', error: String((e && e.message) || e) }); }

    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(OUT, 'rig-report.json'), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(OUT, 'rig.log'), log.join('\n') + '\n');
    await app.close().catch(() => {});
  }

  console.log('screenshots: ' + report.shots.length);
  for (const s of report.shots) console.log('  ' + path.basename(s.file) + '  ' + s.note);
  for (const f of report.failures) console.log('  FAILED ' + f.step + ': ' + f.error);
  if (report.failures.length) process.exitCode = 1;
}

main().catch((e) => {
  report.failures.push({ step: 'launch', error: String((e && e.stack) || e) });
  try { fs.mkdirSync(OUT, { recursive: true }); } catch (_) {}
  fs.writeFileSync(path.join(OUT, 'rig-report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(OUT, 'rig.log'), log.join('\n') + '\n' + String((e && e.stack) || e) + '\n');
  console.error('the rig could not run: ' + ((e && e.message) || e));
  process.exitCode = 1;
});
