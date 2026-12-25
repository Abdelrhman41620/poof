'use strict';
const fs = require('fs');
const path = require('path');
const { runJson } = require('./ps');
const sizes = require('./sizecache');
const { sortByName } = require('./namesort');

let cache = { at: 0, apps: [] };

/* ---- what kind of thing is this ----
 * Store packages are their own category. Windows is Microsoft and the Windows components
 * that name themselves, plus the drivers, runtimes, updaters and support tools every vendor
 * ships: those are not programs a person installed to use, and mixing them in with his games
 * and browsers is what he noticed. A real application from one of those vendors stays a
 * Default app, so the application shapes are tested before the vendor shapes.
 */
const MS_PUBLISHERS = ['microsoft corporation', 'microsoft', 'windows'];
const SYS_NAMES = ['microsoft visual c++', 'microsoft .net', 'windows sdk', 'windows software development kit',
  'microsoft edge', 'microsoft update', 'windows driver', 'microsoft windows desktop runtime',
  'microsoft asp.net', 'microsoft visual studio installer', 'windows app runtime'];

/* Names that are unmistakably a program somebody opens, whoever publishes it. */
const APP_SHAPES = [
  /geforce now/, /virtualbox/, /\bsteam\b/, /epic games/,
  /browser/, /chrome|firefox|opera|vivaldi|brave/,
  /media player|\bvlc\b|spotify|itunes|winamp/,
  /\boffice\b|libreoffice|word|excel|powerpoint/,
  /discord|slack|teams|zoom/,
  /photoshop|lightroom|acrobat/,
  /antivirus|internet security|norton|mcafee|kaspersky|eset|bitdefender/,
  /winrar|7-zip/,
  /\bunison\b/
];

/* Runtimes, redistributables and updaters are the same thing whatever name is on them. */
const COMMON_PLUMBING = [
  /redistributable/, /visual c\+\+/, /\.net (framework|runtime|host)/,
  /^java\b/, /\bjre\b/, /\bjdk\b/, /webview2/, /directx/, /vulkan/, /physx/,
  /\bupdate\b|\bupdater\b|\bupgrade\b/,
  /\b(installer|installation)\b/
];

/* Vendors whose installs are mostly drivers, control panels and support tools. */
const VENDOR = /nvidia|advanced micro devices|\bamd\b|\bintel\b|realtek|qualcomm|broadcom|mediatek|\boracle\b|sun microsystems|\bdell\b|hewlett|\bhp\b|\blenovo\b|asustek|\basus\b|micro-star|\bmsi\b|gigabyte|\bacer\b|synaptics|conexant|cirrus logic|dolby|waves audio|\belan\b|\bvia\b|\bvmware\b/;

/* The shapes those vendors ship: a driver, a control panel, a support tool, an updater. */
const PLUMBING = [
  /driver/, /chipset/, /bluetooth/, /wireless/, /wi-?fi/, /ethernet/, /network adapter/,
  /graphics/, /display/, /\baudio\b/, /\bsound\b/, /\bhdmi\b/, /\busb\b/, /thunderbolt/,
  /serial io/, /management engine/, /touchpad/, /printer/, /scanner/, /card reader/,
  /\bcontrol panel\b/, /command center/, /\bamd software\b|adrenalin/, /geforce experience/,
  /nvidia app/, /vantage/, /supportassist/, /support assistant/, /\bsupport\b/, /\bassistant\b/,
  /\bservice\b/, /\bhelper\b/, /smart (audio|sound)/, /realtek/, /synaptics/
];

/**
 * An uninstall entry is not a program just because Windows lists it.
 *
 * Drivers, services and components register one under a name that is the key's own name, with
 * no icon, no recorded size and no link: CrossDevice, DockerDesktop and eaanticheat are that
 * shape. A program a person opens has words in its name, and an installer that puts a program
 * on a machine records a size or an icon. Both have to be absent before this says component.
 */
function looksLikeComponent(app) {
  const name = String(app.name || '').trim();
  if (!name || /\s/.test(name)) return false;
  const key = String(app.keyPath || '').split('\\').pop().toLowerCase();
  if (!key || key !== name.toLowerCase()) return false;
  const noSize = !(Number(app.sizeKB) > 0);
  return noSize && !app.icon && !app.urlInfo;
}

function classify(app) {
  if (app.isStore) return 'store';
  const pub = String(app.publisher || '').toLowerCase();
  const name = String(app.name || '').toLowerCase();

  // Microsoft, and the Windows components that name themselves.
  if (MS_PUBLISHERS.some((p) => pub === p || pub.startsWith(p))) return 'system';
  if (SYS_NAMES.some((s) => name.startsWith(s))) return 'system';
  if (looksLikeComponent(app)) return 'system';
  if (!app.publisher && !app.installLocation) return 'system';

  // A game, a browser, a media player, an office suite: his, whoever publishes it.
  if (APP_SHAPES.some((re) => re.test(name))) return 'apps';

  // A runtime or an updater is Windows plumbing from any vendor.
  if (COMMON_PLUMBING.some((re) => re.test(name))) return 'system';

  // A driver, control panel or support tool from a hardware vendor.
  if (VENDOR.test(pub) && PLUMBING.some((re) => re.test(name))) return 'system';

  return 'apps';
}

const GUIDISH = /^[\s{}\[\]()]*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[\s}\])(]*$/i;

/**
 * A readable name for a program.
 *
 * Some packages register themselves under a GUID: the registry key becomes the display name
 * and the person is shown an identifier. That is not a name, it is garbage on his screen. When
 * the name is only a GUID, fall back to the folder it is installed in, then the publisher, and
 * only then say plainly that the name is missing.
 */
function readableName(a) {
  const name = String((a && a.name) || '').trim();
  if (name && !GUIDISH.test(name)) return name;
  const loc = String((a && a.installLocation) || '').replace(/["']/g, '').trim().replace(/[\\/]+$/, '');
  const folder = loc ? loc.split(/[\\/]/).filter(Boolean).pop() : '';
  if (folder && !GUIDISH.test(folder) && !/^(program files|program files \(x86\)|programdata|windows|apps)$/i.test(folder)) return folder;
  const pub = String((a && a.publisher) || '').trim();
  if (pub && !GUIDISH.test(pub)) return pub + ' program';
  return '(name missing)';
}

/**
 * A readable publisher.
 *
 * Some entries carry the certificate's distinguished name - "CN=Microsoft Windows, O=Microsoft
 * Corporation, L=Redmond, S=Washington, C=US" - and that is not something a person reads. The
 * organisation is the publisher; if there is none, the common name.
 */
function readablePublisher(a) {
  const raw = String((a && a.publisher) || '').trim();
  if (!raw) return '';
  if (!/\b(CN|O|OU|L|S|C)=/i.test(raw)) return raw;
  const pick = (k) => {
    const m = new RegExp('(?:^|[,;]\\s*)' + k + '=([^,;]+)', 'i').exec(raw);
    return m ? m[1].trim().replace(/^"|"$/g, '') : '';
  };
  const org = pick('O') || pick('OU');
  const cn = pick('CN');
  const name = org || cn;
  if (!name) return raw;
  return GUIDISH.test(name) ? raw : name;
}

function normalise(a) {
  const sizeKB = Number(a.sizeKB) || 0;
  const measured = a.installLocation ? sizes.get(a.installLocation) : null;
  return {
    id: a.id,
    name: readableName(a),
    version: a.version || '',
    publisher: readablePublisher(a),
    installLocation: a.installLocation || '',
    // How that location was found: '' when the program recorded it, otherwise the thing that
    // pointed at the folder. A guess by name is kept apart from both, because a guess must
    // never be what a removal acts on.
    locationFrom: a.locationFrom || '',
    locationGuess: a.locationGuess || '',
    installSource: a.installSource || '',
    uninstallString: a.uninstallString || '',
    quietUninstallString: a.quietUninstallString || '',
    modifyPath: a.modifyPath || '',
    icon: a.icon || '',
    sizeKB,
    // What is actually on disk when we have measured it; the registry figure otherwise.
    sizeBytes: measured ? measured.bytes : sizeKB * 1024,
    sizeSource: measured ? 'measured' : 'reported',
    measuredFiles: measured ? measured.files : 0,
    installDate: a.installDate || '',
    scope: a.scope,
    arch: a.arch,
    view: a.view,
    keyPath: a.keyPath,
    // The stable tuple this record is, so the removal acts on this record and not on a name that
    // a rescan could hand to a different program.
    identity: require('./identity').forApp(a),
    locationExists: !!a.locationExists,
    isStore: !!a.isStore,
    noRemove: !!a.noRemove,
    url: a.urlInfo || '',
    category: classify(a)
  };
}

/* ---- where a program lives, when it never said ----
 * MSI installs routinely record no InstallLocation. The PowerShell pass derives the folder from
 * the icon, the uninstaller path or the install source; when none of those exist the last resort
 * is the program's own name against the folders under Program Files, which is how a person would
 * find it. That answer is marked as a guess and is never treated as a recorded location.
 */
function normName(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

let folderIndex = { at: 0, byName: new Map() };
function programFolders() {
  if (folderIndex.byName.size && Date.now() - folderIndex.at < 300000) return folderIndex.byName;
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramW6432].filter(Boolean);
  const byName = new Map();
  const seen = new Set();
  for (const root of roots) {
    if (seen.has(root.toLowerCase())) continue;
    seen.add(root.toLowerCase());
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const key = normName(e.name);
      if (!key || key.length < 4 || byName.has(key)) continue;
      byName.set(key, path.join(root, e.name));
    }
  }
  folderIndex = { at: Date.now(), byName };
  return byName;
}

function guessFolder(name) {
  const key = normName(name);
  if (key.length < 4) return '';
  const byName = programFolders();
  if (!byName.size) return '';
  if (byName.has(key)) return byName.get(key);
  // The folder name has to be the whole start of the display name and long enough that it
  // cannot be a coincidence: "AWS Command Line Interface" must not become a folder called AWS.
  let best = '';
  for (const k of byName.keys()) {
    if (k.length < 5) continue;
    if (key.startsWith(k) && k.length > best.length) best = k;
  }
  return best ? byName.get(best) : '';
}

async function scanApps(opts = {}) {
  const args = [];
  if (opts.includeStore !== false) args.push('-IncludeStore');
  const res = await runJson('scan-apps.ps1', args, { timeout: 180000 });
  if (!Array.isArray(res)) return { apps: [], error: (res && res.__error) || 'scan failed' };
  const apps = res.map(normalise);
  for (const a of apps) {
    if (a.installLocation || a.isStore) continue;
    const g = guessFolder(a.name);
    if (g) a.locationGuess = g;
  }
  // Measure what has not been measured this week. It runs in the worker, with a budget for
  // the whole pass, so a slow disk costs freshness rather than responsiveness.
  const deadline = Date.now() + (opts.measureBudgetMs || 20000);
  for (const a of apps) {
    if (Date.now() > deadline) break;
    if (!a.installLocation || !a.locationExists) continue;
    if (sizes.get(a.installLocation)) continue;
    const m = sizes.measure(a.installLocation, opts.perAppMs || 300);
    if (m) {
      a.sizeBytes = m.bytes;
      a.sizeKB = Math.round(m.bytes / 1024);
      a.sizeSource = 'measured';
      a.measuredFiles = m.files;
    }
  }
  // Natural order by name, so "Node.js 22" lands after "Node.js 9" and never before it.
  const ordered = sortByName(apps);
  apps.length = 0;
  apps.push(...ordered);
  cache = { at: Date.now(), apps };
  return { apps, error: '' };
}

function cached() { return cache; }

module.exports = { scanApps, cached, classify, readableName, readablePublisher };
