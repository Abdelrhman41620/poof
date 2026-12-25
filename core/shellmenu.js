'use strict';
/**
 * "Delete forever with POOF" in the Explorer right-click menu.
 *
 * Two verbs, both under HKCU, so nothing here needs administrator rights and nothing here
 * writes to a machine-wide key:
 *
 *   HKCU\Software\Classes\*\shell\POOF            any file
 *   HKCU\Software\Classes\Directory\shell\POOF    any folder
 *
 * The command is the app's own exe with the path appended, and the app answers it with a small
 * window that deletes that one thing. The entry is only written when what is there is not
 * already right, and every write is read back: a menu entry that does not work is worse than
 * no entry, because it is a promise the app then breaks.
 */
const { execFile } = require('child_process');

const LABEL = 'Delete forever with POOF';
const ROOTS = [
  { key: 'HKCU\\Software\\Classes\\*\\shell\\POOF', what: 'file' },
  { key: 'HKCU\\Software\\Classes\\Directory\\shell\\POOF', what: 'folder' }
];

function reg(args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile('reg', args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? (err.code || 1) : 0, out: String(stdout || ''), err: String(stderr || '') });
    });
  });
}

/** The command line a menu click runs: the exe, quoted, then the one path Windows appends. */
function commandFor(exe) {
  return '"' + String(exe).replace(/"/g, '') + '" --poof "%1"';
}

/**
 * Read one value out of `reg query` output.
 *
 * reg query prints a header, the key, then one line per value:
 *     (Default)    REG_SZ    Delete forever with POOF
 *     Icon    REG_SZ    C:\Program Files\POOF\POOF.exe
 * The name is matched exactly, because `Icon` and the default value are two different things
 * and reading one where the other was meant is how the entry looked missing when it was there.
 */
function parseValue(out, name) {
  const want = name == null ? null : String(name).toLowerCase();
  for (const line of String(out || '').split(/\r?\n/)) {
    const m = line.match(/^\s+(.+?)\s+REG_[A-Z_]+\s+(.*)$/i);
    if (!m) continue;
    const label = m[1].trim().toLowerCase();
    if (want == null) {
      if (label !== '(default)') continue;
    } else if (label !== want) {
      continue;
    }
    return m[2].trim();
  }
  return '';
}

/** One value of a key: name === null reads the default value. */
async function queryValue(key, name) {
  const r = name == null ? await reg(['query', key, '/ve']) : await reg(['query', key, '/v', name]);
  if (!r.ok) return '';
  return parseValue(r.out, name);
}

/** The default value of a key, or '' when the key or the value is not there. */
function queryDefault(key) {
  return queryValue(key, null);
}

/** What the two verbs currently say, compared with what they should say. */
async function status(exe) {
  const want = commandFor(exe);
  const keys = [];
  for (const root of ROOTS) {
    const label = await queryValue(root.key, null);
    const icon = await queryValue(root.key, 'Icon');
    const command = await queryValue(root.key + '\\command', null);
    keys.push({
      key: root.key,
      what: root.what,
      present: !!label,
      label,
      icon,
      command,
      correct: label === LABEL && command === want && icon.toLowerCase() === String(exe).toLowerCase()
    });
  }
  return { ok: keys.every((k) => k.correct), keys };
}

/** Write or remove both verbs. Only what differs is touched. */
async function apply(exe, on) {
  const changed = [];
  const errors = [];
  const want = commandFor(exe);
  for (const root of ROOTS) {
    const label = await queryDefault(root.key);
    if (!on) {
      if (!label) continue;
      const r = await reg(['delete', root.key, '/f']);
      if (r.ok) changed.push('removed ' + root.what);
      else errors.push('could not remove the ' + root.what + ' entry: ' + (r.err || r.out).trim());
      continue;
    }
    const icon = await queryValue(root.key, 'Icon');
    const command = await queryValue(root.key + '\\command', null);
    if (label !== LABEL) {
      const r = await reg(['add', root.key, '/ve', '/t', 'REG_SZ', '/d', LABEL, '/f']);
      if (!r.ok) { errors.push('could not write the ' + root.what + ' label: ' + (r.err || r.out).trim()); continue; }
    }
    if (icon.toLowerCase() !== String(exe).toLowerCase()) {
      const r = await reg(['add', root.key, '/v', 'Icon', '/t', 'REG_SZ', '/d', String(exe), '/f']);
      if (!r.ok) errors.push('could not write the ' + root.what + ' icon: ' + (r.err || r.out).trim());
    }
    if (command !== want) {
      const r = await reg(['add', root.key + '\\command', '/ve', '/t', 'REG_SZ', '/d', want, '/f']);
      if (!r.ok) errors.push('could not write the ' + root.what + ' command: ' + (r.err || r.out).trim());
    }
    if (label !== LABEL || icon.toLowerCase() !== String(exe).toLowerCase() || command !== want) changed.push('wrote the ' + root.what + ' entry');
  }
  const after = await status(exe);
  return {
    ok: on ? (after.ok && errors.length === 0) : (errors.length === 0),
    changed,
    errors,
    status: after
  };
}

module.exports = { apply, status, commandFor, queryDefault, queryValue, parseValue, LABEL, ROOTS };
