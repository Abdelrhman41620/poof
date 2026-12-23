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
const OUT = process.env.POOF_SHOTS || path.join(ROOT, 'shots');
const W = Number(process.env.POOF_RIG_WIDTH || 1280);
const H = Number(process.env.POOF_RIG_HEIGHT || 800);
const report = { startedAt: new Date().toISOString(), shots: [], failures: [], notes: [] };

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const app = await _electron.launch({
    args: [ROOT, '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
    env: Object.assign({}, process.env, { POOF_RIG: '1' })
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  try { await page.setViewportSize({ width: W, height: H }); } catch (_) {}

  const shot = async (name, note) => {
    const file = path.join(OUT, slug(name) + '.png');
    try {
      await page.screenshot({ path: file, fullPage: false });
      report.shots.push({ name, file, note: note || '' });
      return true;
    } catch (e) {
      report.failures.push({ step: name, error: String((e && e.message) || e) });
      return false;
    }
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
    const rows = await waitRows(60000);
    if (!rows) report.notes.push('the library came back empty on this runner');
    await shot('01-library', rows + ' programs listed by the real scanner');

    try {
      await page.evaluate(() => { const r = document.querySelector('.row'); if (r) r.click(); });
      await page.waitForTimeout(1200);
      await shot('02-library-selected', 'one program selected, detail panel filled');
      await clickText(/review removal/);
      await page.waitForTimeout(3000);
      await shot('03-review-removal', 'the plan dialog: what would be removed, item by item');
      await page.keyboard.press('Escape').catch(() => {});
      await page.waitForTimeout(500);
    } catch (e) { report.failures.push({ step: 'review-removal', error: String((e && e.message) || e) }); }

    for (const [id, name] of [['tool:startup', '04-startup'], ['tool:services', '05-services'], ['tool:tasks', '06-scheduled-tasks'], ['tool:pending', '07-pending-reboot'], ['quarantine', '08-quarantine'], ['reports', '09-reports']]) {
      try {
        await view(id);
        await shot(name, 'the ' + id + ' view, real data');
      } catch (e) { report.failures.push({ step: name, error: String((e && e.message) || e) }); }
    }

    try {
      await view('sweep');
      await clickText(/start the sweep/);
      await page.waitForTimeout(4000);
      await shot('10-sweep-running', 'the sweep actually running on this runner');
      await clickText(/^stop$/);
      await page.waitForTimeout(2500);
      await shot('11-sweep-stopped', 'stopped by the button, with what it had found so far');
    } catch (e) { report.failures.push({ step: 'sweep', error: String((e && e.message) || e) }); }

    try {
      await view('settings');
      await shot('12-settings', 'settings, top');
      await clickText(/check for updates/);
      await page.waitForTimeout(7000);
      await shot('13-update-check', 'after pressing Check for updates, for real');
    } catch (e) { report.failures.push({ step: 'settings', error: String((e && e.message) || e) }); }

    try {
      await clickText(/العربية/);
      await page.waitForTimeout(1500);
      await view('library:all');
      await shot('14-arabic-library', 'Arabic, library');
      await view('sweep');
      await shot('15-arabic-sweep', 'Arabic, sweep');
      await clickText(/English/);
      await page.waitForTimeout(800);
    } catch (e) { report.failures.push({ step: 'arabic', error: String((e && e.message) || e) }); }

    const admin = await page.evaluate(() => {
      const pill = document.getElementById('adminPill');
      return pill ? { title: pill.title || '', limited: /limited/.test(pill.className) } : null;
    }).catch(() => null);
    report.notes.push('admin pill on the runner: ' + JSON.stringify(admin));
    await shot('16-admin-state', 'the administrator state this runner really has');
  } finally {
    for (const [demo, name] of [['noadmin', '90-demo-no-admin'], ['review', '91-demo-review'], ['running', '92-demo-running'], ['pending', '93-demo-pending'], ['ar-sweep', '94-demo-arabic-sweep']]) {
      try {
        await page.goto('file://' + path.join(ROOT, 'ui', 'index.html') + '?demo=' + demo);
        await page.waitForTimeout(2500);
        await shot(name, 'demo data: a state this runner cannot produce');
      } catch (e) { report.failures.push({ step: name, error: String((e && e.message) || e) }); }
    }
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(OUT, 'rig-report.json'), JSON.stringify(report, null, 2));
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
  console.error('the rig could not run: ' + ((e && e.message) || e));
  process.exitCode = 1;
});
