'use strict';
/**
 * Risk assessment, not a veto.
 *
 * POOF never silently refuses something the user asked for. It works out how
 * dangerous a target is, tells the user in plain words, and lets them decide.
 * `level` drives the warning dialog: ok = no dialog, caution = a warning,
 * danger = a warning that has to be acknowledged explicitly.
 */
const path = require('path');

const SYS = process.env.SystemRoot || 'C:\\Windows';
const DRIVE = process.env.SystemDrive || 'C:';
const PF = process.env.ProgramFiles || 'C:\\Program Files';
const PF86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
const PD = process.env.ProgramData || 'C:\\ProgramData';
const USERS = path.join((process.env.SystemDrive || 'C:') + '\\', 'Users');

function norm(p) {
  if (!p) return '';
  let s = String(p).trim().replace(/\//g, '\\');
  s = s.replace(/^\\\\\?\\UNC\\/, '\\\\').replace(/^\\\\\?\\/, '');
  // Windows strips trailing dots and spaces from every segment, so "C:\Windows." is "C:\Windows".
  s = s.split('\\').map((seg) => seg.replace(/[. ]+$/, '')).join('\\');
  if (s.length > 3) s = s.replace(/\\+$/, '');
  return s.toLowerCase();
}

function isInside(child, parent) {
  if (!child || !parent) return false;
  return child === parent || child.startsWith(parent + '\\');
}

const CRITICAL_ROOTS = [
  { p: SYS, label: 'the Windows folder' },
  { p: PF, label: 'the Program Files folder itself' },
  { p: PF86, label: 'the Program Files (x86) folder itself' },
  { p: PD, label: 'the ProgramData folder itself' },
  { p: USERS, label: 'the Users folder' },
  { p: path.join(DRIVE + '\\', '$Recycle.Bin'), label: 'the Recycle Bin store' },
  { p: path.join(DRIVE + '\\', 'System Volume Information'), label: 'System Volume Information' },
  { p: path.join(DRIVE + '\\', 'Recovery'), label: 'the recovery partition folder' },
  { p: path.join(DRIVE + '\\', 'Boot'), label: 'the boot folder' },
  { p: path.join(DRIVE + '\\', 'Config.Msi'), label: 'Config.Msi' }
].map((x) => ({ p: norm(x.p), label: x.label }));

/* Folders Windows shares with everything else. Nothing inside them belongs to one program, so
 * they are never offered for removal - not as a risky item, not at all. The list is deliberately
 * narrow: a normal program folder under Program Files is still planned and still removable. */
const SHARED_FOLDERS = [
  { p: path.join(PF, 'Common Files'), label: 'the shared Program Files folder' },
  { p: path.join(PF86, 'Common Files'), label: 'the shared Program Files (x86) folder' },
  { p: path.join(PF, 'WindowsApps'), label: 'the Windows apps folder' },
  { p: path.join(PF86, 'WindowsApps'), label: 'the Windows apps folder' },
  { p: path.join(PD, 'Package Cache'), label: 'the installer package cache' },
  { p: path.join(PD, 'Microsoft'), label: 'the Microsoft folder in ProgramData' }
].map((x) => ({ p: norm(x.p), label: x.label }));

const BOOT_FILES = new Set([
  'pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'bootmgr', 'bootnxt',
  'ntldr', 'ntdetect.com', 'boot.ini'
]);

/**
 * @returns {{level:'ok'|'caution'|'danger'|'invalid', reason:string, path:string}}
 */
function assessPath(target, opts = {}) {
  const raw = String(target || '').trim();
  const out = { level: 'ok', reason: '', path: raw };
  if (!raw) return { ...out, level: 'invalid', reason: 'nothing to remove', code: 'nothing' };
  if (/[*?]/.test(raw)) return { ...out, level: 'invalid', reason: 'wildcards are not a path', code: 'wildcard' };
  // Device paths and the DOS device namespace resolve to something other than what they say.
  const lowered = raw.toLowerCase();
  if (lowered.startsWith('\\\\.\\') || lowered.indexOf('globalroot') !== -1) {
    return { ...out, level: 'invalid', reason: 'device paths are not accepted', code: 'device' };
  }
  if (!/^[a-zA-Z]:\\/.test(raw) && !/^\\\\/.test(raw)) return { ...out, level: 'invalid', reason: 'not an absolute path', code: 'notabsolute' };

  const n = norm(raw);
  const parts = n.replace(/^[a-z]:\\/, '').split('\\').filter(Boolean);
  const base = parts.length ? parts[parts.length - 1] : '';

  if (/^[a-zA-Z]:\\?$/.test(raw)) {
    return { ...out, level: 'danger', reason: 'This is an entire drive. Everything on it goes.', code: 'drive' };
  }
  if (/^\\\\[^\\]+\\?$/.test(raw)) {
    return { ...out, level: 'danger', reason: 'This is a whole network share.', code: 'network' };
  }
  if (BOOT_FILES.has(base)) {
    return { ...out, level: 'danger', reason: 'Windows needs this file to start.', code: 'bootfile' };
  }
  for (const root of CRITICAL_ROOTS) {
    if (n === root.p) return { ...out, level: 'danger', reason: 'This is ' + root.label + '. Windows lives there.', code: 'rootlabel', args: { label: root.label } };
    if (isInside(root.p, n)) return { ...out, level: 'danger', reason: 'Removing this would remove ' + root.label + ' as well.', code: 'insideroot', args: { label: root.label } };
  }
  if (isInside(n, norm(SYS))) {
    return { ...out, level: 'danger', reason: 'This is inside the Windows folder. Windows may stop starting.', code: 'windows' };
  }
  for (const f of SHARED_FOLDERS) {
    if (n === f.p || isInside(n, f.p)) {
      return {
        ...out, level: 'danger', system: true,
        reason: 'This is inside ' + f.label + '. It is shared with Windows and other programs, so POOF leaves it alone.',
        code: 'systemfolder', args: { label: f.label }
      };
    }
  }
  if (opts.selfDir && isInside(n, norm(opts.selfDir))) {
    return { ...out, level: 'danger', reason: 'This is where POOF itself is installed.', code: 'poof' };
  }
  if (opts.quarantineDir && isInside(n, norm(opts.quarantineDir))) {
    return { ...out, level: 'caution', reason: 'This is POOF\'s quarantine folder. Anything in it is your only copy.', code: 'quarantine' };
  }
  if (parts.length <= 1) {
    return { ...out, level: 'caution', reason: 'This is a top-level folder on the drive.', code: 'toplevel' };
  }
  return out;
}

const CRITICAL_KEYS = [
  { k: 'hklm', label: 'the whole machine registry' },
  { k: 'hklm\\software', label: 'HKLM\\SOFTWARE' },
  { k: 'hklm\\system', label: 'HKLM\\SYSTEM' },
  { k: 'hklm\\sam', label: 'the account database' },
  { k: 'hklm\\security', label: 'the security database' },
  { k: 'hklm\\hardware', label: 'HKLM\\HARDWARE' },
  { k: 'hklm\\bcd00000000', label: 'the boot configuration' },
  { k: 'hklm\\software\\microsoft', label: 'the Microsoft key' },
  { k: 'hklm\\software\\classes', label: 'the file associations' },
  { k: 'hklm\\software\\policies', label: 'group policy' },
  { k: 'hklm\\software\\wow6432node', label: 'the 32-bit view of HKLM\\SOFTWARE' },
  { k: 'hklm\\system\\currentcontrolset', label: 'the current control set' },
  { k: 'hklm\\system\\currentcontrolset\\services', label: 'the service list' },
  { k: 'hklm\\system\\currentcontrolset\\control', label: 'the system control keys' },
  { k: 'hklm\\software\\microsoft\\windows', label: 'the Windows configuration keys' },
  { k: 'hklm\\software\\microsoft\\windows nt', label: 'the Windows NT keys' },
  { k: 'hkcu', label: 'the whole user registry' },
  { k: 'hkcu\\software', label: 'HKCU\\SOFTWARE' },
  { k: 'hkcu\\software\\microsoft', label: 'the user Microsoft key' },
  { k: 'hkcr', label: 'the merged file association database' },
  { k: 'hkcr\\clsid', label: 'the COM registration database' },
  { k: 'hkcr\\installer', label: 'the Windows Installer registrations' }
];

function assessRegKey(key) {
  const raw = String(key || '').trim().replace(/\\+$/, '');
  const out = { level: 'ok', reason: '', key: raw };
  if (!raw) return { ...out, level: 'invalid', reason: 'nothing to remove', code: 'nothing' };
  const n = raw.toLowerCase().replace(/^hkey_local_machine/, 'hklm').replace(/^hkey_current_user/, 'hkcu');
  if (!/^(hklm|hkcu|hkcr)(\\|$)/.test(n)) return { ...out, level: 'invalid', reason: 'only HKLM, HKCU and HKCR keys can be removed', code: 'regonly' };

  for (const c of CRITICAL_KEYS) {
    if (n === c.k) return { ...out, level: 'danger', reason: 'This is ' + c.label + '.', code: 'regroot', args: { label: c.label } };
    if (c.k.startsWith(n + '\\')) {
      return { ...out, level: 'danger', reason: 'This key contains ' + c.label + '.', code: 'regcontains', args: { label: c.label } };
    }
  }
  const parts = n.split('\\');
  if (parts.length < 3) return { ...out, level: 'danger', reason: 'This is a top-level registry key.', code: 'regtop' };
  return out;
}

module.exports = { assessPath, assessRegKey, norm, isInside, CRITICAL_ROOTS };
