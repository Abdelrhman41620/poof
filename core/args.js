'use strict';
/**
 * What the command line is asking for.
 *
 * Three ways POOF starts with a path instead of a window:
 *   POOF.exe --poof "C:\some\file"      from the Explorer right-click entry
 *   POOF.exe --poof "a" "b" "c"         several at once, from one context-menu click
 *   POOF.exe "C:\some\file"             a file dropped straight onto POOF.exe
 *
 * A path is never guessed: it is taken from the arguments after --poof, or from the plain
 * arguments Windows passes when files are dropped on the exe. Flags are never paths, and a
 * path is only accepted when it is rooted, which is what a real Windows path is.
 */

const FLAGS = new Set(['--poof', '--cli', '--selftest', '--tray', '--apply-update', '--apply-app-update', '--cleanup-pending']);

function isPathLike(a) {
  if (!a || typeof a !== 'string') return false;
  if (FLAGS.has(a)) return false;
  if (a.startsWith('--')) return false;
  return /^[a-zA-Z]:[\\/]/.test(a) || /^\\\\[^\\]/.test(a);
}

/** The paths a quick delete should act on, in the order they were given. */
function quickTargets(argv) {
  const args = Array.isArray(argv) ? argv.slice(1) : [];
  const i = args.indexOf('--poof');
  if (i !== -1) {
    const out = [];
    for (let k = i + 1; k < args.length; k++) {
      const a = args[k];
      if (a === '--') continue;
      if (a.startsWith('--')) break;
      if (isPathLike(a)) out.push(a);
    }
    return out;
  }
  return args.filter(isPathLike);
}

/** True when this process was started to delete something rather than to show the window. */
function isQuickDelete(argv) {
  const args = Array.isArray(argv) ? argv : [];
  if (args.includes('--poof')) return true;
  // Dropping files on the exe gives the paths with no flag at all, but only when nothing else
  // was asked for: a normal launch with an argument we do not know is still a normal launch.
  return quickTargets(args).length > 0;
}

module.exports = { quickTargets, isQuickDelete, isPathLike, FLAGS };
