'use strict';
const path = require('path');
const { measure, exists } = require('./files');
const safety = require('./safety');
const { cleanId } = require('./cleanid');

/** Split a Windows command line into arguments, honouring quotes. */
function splitArgs(text) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(String(text || '')))) out.push(m[1] != null ? m[1] : m[2]);
  return out;
}

/** The ProductCode of an MSI product, from its uninstall key or its command line. */
function msiProductCode(app) {
  const key = String((app && app.keyPath) || '');
  const fromKey = key.match(/\{([0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})\}/);
  if (fromKey) return '{' + fromKey[1].toUpperCase() + '}';
  const line = String((app && app.uninstallString) || '') + ' ' + String((app && app.quietUninstallString) || '');
  const m = line.match(/\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}/);
  if (m && /msiexec/i.test(line)) return m[0].toUpperCase();
  return '';
}

function parseUninstall(cmd) {
  const raw = String(cmd || '').trim();
  if (!raw) return null;
  // Arguments are always an array. A string would reach the child as one token, which is
  // how "/SILENT /SUPPRESSMSGBOXES" became a single argument the uninstaller ignored.
  const quoted = raw.match(/^\s*"([^"]+)"\s*(.*)$/);
  if (quoted) return { exe: quoted[1], args: splitArgs(quoted[2]) };
  const idx = raw.toLowerCase().indexOf('.exe');
  if (idx > 0) return { exe: raw.slice(0, idx + 4).trim(), args: splitArgs(raw.slice(idx + 4)) };
  const sp = splitArgs(raw);
  return { exe: sp[0], args: sp.slice(1) };
}

/**
 * What a record points at, when it never said where it lives.
 *
 * The list shows a row, so pressing remove on it has to do something real. A record with no
 * InstallLocation still carries paths: its uninstaller, its modify command, or its icon is the
 * program's own exe. That exe is the target, and the folder it sits in is the program's folder -
 * unless that folder is one of the shared or protected trees, in which case the exe alone is.
 * A folder found only by name is a guess, and a guess is shown, never acted on by itself.
 */
function exeFromCommand(cmd) {
  const parsed = parseUninstall(cmd);
  const raw = parsed && parsed.exe ? String(parsed.exe).trim() : '';
  const clean = raw.replace(/^"|"$/g, '').replace(/,\s*-?\d+$/, '').trim();
  if (!clean || !/^[a-zA-Z]:\\/.test(clean)) return '';
  if (/msiexec(\.exe)?$/i.test(clean)) return '';
  return clean;
}

function resolveTarget(app) {
  const loc = String((app && app.installLocation) || '').trim().replace(/^"|"$/g, '');
  if (loc) return { path: loc, kind: 'folder', from: 'install folder' };
  const fields = [
    ['uninstallString', "the program's own uninstaller"],
    ['quietUninstallString', "the program's own uninstaller"],
    ['modifyPath', 'its modify command'],
    ['icon', 'its own icon']
  ];
  for (const [field, from] of fields) {
    const exe = exeFromCommand(app && app[field]);
    if (!exe || !exists(exe)) continue;
    const dir = path.dirname(exe);
    const guard = safety.assessPath(dir);
    const parts = safety.norm(dir).replace(/^[a-z]:\\/, '').split('\\').filter(Boolean);
    // A shared or protected folder, or the root of a drive, is not this program's to delete.
    if (guard.refuse || guard.level === 'invalid' || parts.length <= 1) {
      return { path: exe, kind: 'file', from };
    }
    return { path: dir, kind: 'folder', from };
  }
  const guess = String((app && app.locationGuess) || '').trim().replace(/^"|"$/g, '');
  if (guess && exists(guess)) return { path: guess, kind: 'folder', from: 'its folder, found by name', guess: true };
  return null;
}

function buildPlan(app, scan, opts = {}) {
  const steps = [];
  const warnings = [];

  const productCode = msiProductCode(app);
  const normal = parseUninstall(app.uninstallString);
  const quiet = parseUninstall(app.quietUninstallString);
  const ownCmd = [normal, quiet].find((c) => c && c.exe && !/msiexec(\.exe)?$/i.test(c.exe)) || null;
  if (productCode) {
    // An MSI is removed by the installer service, with the product code, not by guessing at
    // a command line. /qn is quiet, /norestart leaves the restart to us.
    steps.push({
      id: 'uninstaller',
      kind: 'run-msi',
      label: 'Remove the MSI package',
      detail: 'msiexec /x ' + productCode + ' /qn /norestart',
      productCode,
      exe: 'msiexec.exe',
      quietArgs: ['/x', productCode, '/qn', '/norestart'],
      // If the quiet pass fails, the fallback still shows progress but asks for nothing: basic UI.
      normalArgs: ['/x', productCode, '/qb', '/norestart'],
      // A product key named {GUID} is not proof of an MSI: some installers name their key
      // that way. If msiexec does not know the product, the program's own uninstaller is
      // tried, whether that was declared as its normal or its quiet command.
      fallback: ownCmd ? { exe: ownCmd.exe, args: ownCmd.args } : null,
      selected: opts.runUninstaller !== false
    });
  } else if (normal) {
    steps.push({
      id: 'uninstaller',
      kind: 'run-uninstaller',
      label: 'Run the program\'s own uninstaller',
      detail: normal.exe + (normal.args.length ? ' ' + normal.args.join(' ') : ''),
      exe: normal.exe,
      args: normal.args,
      // A documented silent switch first, the normal uninstaller as the fallback.
      quiet: quiet && quiet.exe.toLowerCase() === normal.exe.toLowerCase() ? quiet.args : null,
      selected: opts.runUninstaller !== false
    });
  }

  if (app.isStore) {
    steps.push({
      id: 'appx',
      kind: 'remove-appx',
      label: 'Remove the Microsoft Store package',
      detail: app.keyPath || app.name,
      package: app.keyPath,
      selected: true
    });
  }

  const pathItems = [];
  const seen = new Set();
  const addPath = (p, reason, weak) => {
    if (!p) return;
    const clean = String(p).trim().replace(/^"|"$/g, '');
    if (!clean) return;
    // WindowsApps is owned by TrustedInstaller and is removed by the Appx API, never by hand.
    if (clean.toLowerCase().indexOf('\\windowsapps') !== -1) return;
    const n = safety.norm(clean);
    if (seen.has(n)) return;
    seen.add(n);
    const guard = safety.assessPath(clean, { selfDir: opts.selfDir, quarantineDir: opts.quarantineDir });
    if (guard.level === 'invalid') { warnings.push({ target: clean, reason: guard.reason }); return; }
    // A folder Windows shares with everything else never reaches a step, not even as a risky
    // item the user could tick: a plan that names a system folder is the one thing this app
    // must never do. It is reported as a warning instead, so the person knows why it stayed.
    if (guard.system) { warnings.push({ target: clean, reason: guard.reason }); return; }
    if (!exists(clean)) return;
    const m = measure(clean);
    const risk = weak && guard.level === 'ok' ? 'caution' : guard.level;
    pathItems.push({
      cleanId: cleanId({ path: clean }),
      path: clean, reason, bytes: m.bytes, files: m.files, exists: true,
      risk, riskReason: weak ? 'matched the publisher, not this program' : guard.reason,
      selected: risk === 'ok'
    });
  };

  // The target comes from the record itself, not only from an InstallLocation: a row the list
  // shows has to be something the app can act on. A folder found by name is marked as a guess
  // and starts unticked.
  const target = resolveTarget(app);
  if (target) addPath(target.path, target.from, !!target.guess);
  for (const p of (scan && scan.paths) || []) addPath(p.path, p.reason, p.weak);

  if (pathItems.length) {
    steps.push({ id: 'paths', kind: 'delete-path', label: 'Remove files and folders', items: pathItems, selected: true });
  }

  const keyItems = [];
  const seenKeys = new Set();
  const addKey = (k, reason, weak, forceUntick) => {
    if (!k) return;
    const n = k.toLowerCase();
    if (seenKeys.has(n)) return;
    seenKeys.add(n);
    const guard = safety.assessRegKey(k);
    if (guard.level === 'invalid') { warnings.push({ target: k, reason: guard.reason }); return; }
    const risk = weak && guard.level === 'ok' ? 'caution' : guard.level;
    keyItems.push({
      cleanId: cleanId({ key: k }),
      key: k, reason, view: k.toLowerCase().includes('wow6432node') ? '32' : 'auto',
      risk: forceUntick ? 'caution' : risk,
      riskReason: forceUntick
        ? 'another program\'s uninstall entry; it stays unless you tick it'
        : (weak ? 'matched the publisher, not this program' : guard.reason),
      selected: risk === 'ok' && !forceUntick
    });
  };
  addKey(app.keyPath, 'uninstall entry');
  for (const k of (scan && scan.keys) || []) {
    // A dead entry that is not this program's own key belongs to something else, even when
    // the name matches. It is shown, never pre-ticked.
    const own = String(k.key || '').toLowerCase() === String(app.keyPath || '').toLowerCase();
    addKey(k.key, k.reason, k.weak, !!k.dead && !own);
  }

  if (keyItems.length) {
    steps.push({ id: 'registry', kind: 'delete-registry', label: 'Clean registry keys', items: keyItems, selected: true });
  }

  if (scan && scan.services && scan.services.length) {
    // A service is never pre-ticked: sc delete takes the whole service, and a display-name
    // match can point at a driver or a shared component that is not this program's.
    steps.push({
      id: 'services',
      kind: 'delete-service',
      label: 'Remove background services',
      items: scan.services.map((s) => ({
        ...s,
        risk: 'caution',
        riskReason: s.why || 'a service that names this program; check it is not shared',
        selected: false
      })),
      selected: true
    });
  }
  if (scan && scan.tasks && scan.tasks.length) {
    steps.push({ id: 'tasks', kind: 'delete-task', label: 'Remove scheduled tasks', items: scan.tasks.map((t) => ({ ...t, selected: true })), selected: true });
  }
  if (scan && scan.startup && scan.startup.length) {
    steps.push({
      id: 'startup',
      kind: 'delete-startup',
      label: 'Remove startup entries',
      items: scan.startup.map((s) => Object.assign({}, s, { cleanId: cleanId(s), selected: true })),
      selected: true
    });
  }
  if (scan && scan.shortcuts && scan.shortcuts.length) {
    steps.push({
      id: 'shortcuts',
      kind: 'delete-shortcut',
      label: 'Remove shortcuts',
      items: scan.shortcuts.map((s) => ({
        ...s,
        risk: s.weak ? 'caution' : 'ok',
        riskReason: s.weak ? 'matched the publisher, not this program' : 'points at this program',
        selected: !s.weak
      })),
      selected: true
    });
  }

  const risky = pathItems.filter((i) => i.risk === 'danger').length + keyItems.filter((i) => i.risk === 'danger').length;
  const totals = {
    risky,
    bytes: pathItems.reduce((a, b) => a + (b.bytes || 0), 0),
    files: pathItems.reduce((a, b) => a + (b.files || 0), 0),
    paths: pathItems.length,
    keys: keyItems.length,
    services: (scan && scan.services ? scan.services.length : 0),
    tasks: (scan && scan.tasks ? scan.tasks.length : 0),
    startup: (scan && scan.startup ? scan.startup.length : 0),
    shortcuts: (scan && scan.shortcuts ? scan.shortcuts.length : 0)
  };

  // Would pressing Remove do anything? A plan that cannot act is not a plan, and the screen
  // must not offer a button that ends in "Nothing was removed". It says what the entry is and
  // what the person can do instead.
  const actionable = steps.filter((step) => step.selected !== false && (!step.items || step.items.some((i) => i.selected !== false)));
  const nothingToDo = actionable.length === 0;
  // Why, in a word the screen can translate: no uninstaller at all, an uninstaller but no folder,
  // or a record whose folder is gone from the disk (a ghost).
  let noTargetReason = '';
  if (nothingToDo) {
    const hasUninstaller = !!(app.uninstallString || app.quietUninstallString || msiProductCode(app));
    const saidWhere = String(app.installLocation || '').trim();
    if (!hasUninstaller && !saidWhere) noTargetReason = 'no-uninstaller';
    else if (!hasUninstaller) noTargetReason = 'no-uninstaller';
    else if (!saidWhere) noTargetReason = 'no-folder';
    else noTargetReason = 'ghost';
  }

  return {
    nothingToDo,
    noTargetReason,
    target: target ? { path: target.path, kind: target.kind, from: target.from, guess: !!target.guess } : null,
    app: Object.assign(require('./identity').snapshot(app), {
      id: app.id, name: app.name, version: app.version, publisher: app.publisher,
      installLocation: app.installLocation, keyPath: app.keyPath, icon: app.icon,
      sizeKB: app.sizeKB, scope: app.scope, isStore: app.isStore
    }),
    createdAt: new Date().toISOString(),
    steps,
    totals,
    warnings,
    options: {
      restorePoint: opts.restorePoint !== false,
      registryBackup: opts.registryBackup !== false,
      quarantine: opts.quarantine !== false,
      stopProcesses: opts.stopProcesses !== false,
      deferToReboot: opts.deferToReboot !== false,
      runUninstaller: opts.runUninstaller !== false
    }
  };
}

module.exports = { buildPlan, parseUninstall, splitArgs, msiProductCode };
