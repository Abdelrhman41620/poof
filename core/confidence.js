'use strict';
/**
 * How sure POOF is that a leftover belongs to a program.
 *
 * A leftover is never "yes" or "no". Each piece of evidence adds or subtracts a weight, the
 * weights are summed, and the sum decides what the screen offers and what it pre-ticks. The
 * model is taken from Bulk Crap Uninstaller (Apache-2.0, Klocman), which does the same job in
 * C#: signed ConfidenceRecords summed into a level, with the subtraction doing the work of
 * keeping a shared folder out of the list. The weights below are BCU's, kept deliberately
 * rather than re-invented, because they are the product of years of false positives.
 *
 * The reasons are codes, never sentences: the screen translates them.
 */

const RECORDS = {
  // For the item.
  explicit: { change: 4, code: 'explicit' },          // the program's own record named this path
  uninstallKey: { change: 20, code: 'uninstall-key' },
  namePerfect: { change: 2, code: 'name-perfect' },
  publisherMatch: { change: 4, code: 'publisher-match' },
  emptyFolder: { change: 4, code: 'empty-folder' },
  noSubfolders: { change: 2, code: 'no-subfolders' },
  // Against the item.
  nameDodgy: { change: -2, code: 'name-dodgy' },
  dirStillUsed: { change: -7, code: 'dir-still-used' },
  executablesPresent: { change: -4, code: 'executables-present' },
  manyFilesPresent: { change: -2, code: 'many-files' },
  nameStillUsed: { change: -4, code: 'name-still-used' },
  publisherStillUsed: { change: -4, code: 'publisher-still-used' },
  similarApp: { change: -2, code: 'similar-app' },
  storeApp: { change: -10, code: 'store-app' },
  itemIsCompanyName: { change: -2, code: 'item-is-company' },
  insideKnownFolder: { change: -1, code: 'inside-known-folder' },
  // The evidence that survives when the uninstall record is already gone: this is the case the
  // Sweep exists for. A program uninstalled years ago leaves no uninstall key, so the weight has
  // to come from what is still on the disk - a signature, a service that points into the folder,
  // a vendor key, a publisher still installed here.
  signedByPublisher: { change: 4, code: 'signed-by-publisher' },
  serviceInside: { change: 4, code: 'service-inside' },
  vendorKeyMatch: { change: 2, code: 'vendor-key' },
  publisherStillInstalled: { change: 3, code: 'publisher-still-installed' },
  recordedPath: { change: 2, code: 'recorded-path' },
  // A cache directory POOF knows by name is not a guess: it is on the list because it is a cache.
  knownCache: { change: 6, code: 'known-cache' },
  // The evidence the deeper stages bring: a registration that names a program which is not on
  // the disk, an empty vendor key, a driver package nothing publishes. Each is a fact read off
  // the machine, and each earns its own weight rather than riding on the uninstall record.
  binaryMissing: { change: 5, code: 'binary-missing' },
  emptyVendorKey: { change: 3, code: 'empty-vendor-key' },
  unusedDriverPackage: { change: 3, code: 'unused-driver-package' },
  packageFolderGone: { change: 4, code: 'package-folder-gone' }
};

const LEVELS = { bad: 0, questionable: 2, good: 5, veryGood: 12 };

/* The same name match BCU uses, simplified to a bounded edit distance: a name shorter than five
 * characters is never matched (there is nothing distinctive in it), and a difference larger than
 * a third of the shorter name is a miss. Returns -1 for a miss, 0 for a clean match, 2 for a
 * loose one (one name contains the other). */
function editDistance(a, b, max) {
  const s = String(a || '');
  const t = String(b || '');
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  let prev = new Array(t.length + 1);
  let cur = new Array(t.length + 1);
  for (let j = 0; j <= t.length; j++) prev[j] = j;
  for (let i = 1; i <= s.length; i++) {
    cur[0] = i;
    let best = cur[0];
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return max + 1;
    const swap = prev;
    prev = cur;
    cur = swap;
  }
  return prev[t.length];
}

function matchName(productName, candidate) {
  const p = String(productName || '').toLowerCase().replace(/[_-]+/g, ' ').trim();
  const c = String(candidate || '').toLowerCase().replace(/[_-]+/g, ' ').trim();
  if (!p || !c) return -1;
  const shortest = Math.min(p.length, c.length);
  if (shortest <= 4) return -1;            // nothing distinctive in a four-letter name
  const d = editDistance(p, c, Math.ceil(shortest / 3) + 1);
  if (d <= 1) return 0;
  if (p.includes(c) || c.includes(p)) return 2;
  if (d < shortest / 3) return d;
  return -1;
}

/* The pieces for one candidate, given what is known about it. */
function partsFor(item, ctx) {
  const parts = [];
  const name = String((item && item.name) || '');
  const apps = (ctx && ctx.apps) || [];
  const otherLocations = (ctx && ctx.otherInstallLocations) || [];
  if (item && item.explicit) parts.push(RECORDS.explicit);
  // Evidence that survives an uninstall, each of it its own piece.
  if (item && item.signedBy) {
    const signer = String(item.signedBy).toLowerCase();
    const pub = String((ctx && ctx.publisher) || '').toLowerCase();
    if (signer && (!pub || signer.includes(pub) || pub.includes(signer))) parts.push(RECORDS.signedByPublisher);
  }
  if (item && item.serviceInside) parts.push(RECORDS.serviceInside);
  if (item && item.vendorKey) parts.push(RECORDS.vendorKeyMatch);
  if (item && item.recordedPath) parts.push(RECORDS.recordedPath);
  if (item && item.publisherStillInstalled) parts.push(RECORDS.publisherStillInstalled);
  if (item && item.kind === 'registry' && /uninstall/i.test(String(item.key || ''))) parts.push(RECORDS.uninstallKey);
  if (item && item.kind === 'empty-folder') parts.push(RECORDS.emptyFolder);
  if (item && item.empty && !(item.subfolders > 0)) parts.push(RECORDS.noSubfolders);
  if (item && item.kind === 'cache' && item.labelKey) parts.push(RECORDS.knownCache);
  const product = String((ctx && ctx.productName) || '');
  // A vendor key matching its own name proves nothing: the key is the record being judged, not
  // evidence about it. Its weight comes from surviving values and signatures instead.
  // The name gate compares a candidate folder against the program the row is about. It only
  // applies when the name is all that ties the two together: a row that says what it is by
  // itself - an empty folder, a registration naming a binary that is gone, a cache POOF knows by
  // name - is on the list because of that record, not because its name resembles a program. Such
  // a row is never dropped for a name that does not match, or it would reach the screen with no
  // score at all and nothing to say for itself.
  const ownRecord = !!(item && (item.kind === 'empty-folder'
    || (item.evidence && Object.keys(item.evidence).length)
    || (item.kind === 'registry' && /uninstall/i.test(String(item.key || '')))
    || (item.kind === 'cache' && item.labelKey)));
  if (product && name && !item.vendorKey) {
    const m = matchName(product, name);
    if (m === -1 && !ownRecord) return null;   // the name does not match: this is not a candidate
    if (m !== -1) parts.push(m <= 1 ? RECORDS.namePerfect : RECORDS.nameDodgy);
  }
  const publisher = String((ctx && ctx.publisher) || '').toLowerCase();
  if (publisher && name && publisher.length > 4 && publisher.includes(name.toLowerCase())) {
    parts.push(RECORDS.publisherMatch);
  }
  if (publisher && name && name.toLowerCase().includes(publisher)) parts.push(RECORDS.itemIsCompanyName);
  // Another installed program lives inside this folder: taking it would take that program too.
  const path = String((item && item.path) || '');
  if (path && otherLocations.some((l) => String(l).trim().replace(/\\+$/, '').toLowerCase().startsWith(path.replace(/\\+$/, '').toLowerCase()))) {
    parts.push(RECORDS.dirStillUsed);
  }
  if (item && item.hasExecutables) parts.push(RECORDS.executablesPresent);
  if (item && (item.files || 0) > 20) parts.push(RECORDS.manyFilesPresent);
  if (name && apps.some((a) => a && a.name && a.name !== (ctx && ctx.productName) && matchName(a.name, name) === 0)) {
    parts.push(RECORDS.nameStillUsed);
  }
  if (publisher && apps.some((a) => a && String(a.publisher || '').toLowerCase() === publisher && a.name !== (ctx && ctx.productName))) {
    parts.push(RECORDS.publisherStillUsed);
  }
  const ev = (item && item.evidence) || {};
  if (ev.exe || ev.file) parts.push(RECORDS.binaryMissing);
  if (ev.emptyKey) parts.push(RECORDS.emptyVendorKey);
  if (ev.inf) parts.push(RECORDS.unusedDriverPackage);
  if (ev.folder && item && item.action === 'report-only') parts.push(RECORDS.packageFolderGone);
  if (item && item.store) parts.push(RECORDS.storeApp);
  if (item && item.knownFolder) parts.push(RECORDS.insideKnownFolder);
  return parts;
}

function score(parts) {
  const list = parts || [];
  const raw = list.reduce((sum, p) => sum + (p && p.change ? p.change : 0), 0);
  let level = 'bad';
  if (raw >= LEVELS.veryGood) level = 'veryGood';
  else if (raw >= LEVELS.good) level = 'good';
  else if (raw >= LEVELS.questionable) level = 'questionable';
  return { raw, level, codes: list.map((p) => p.code) };
}

/* The rule the screen follows: only a Good candidate or better is ticked by itself, and a
 * candidate that scores below zero is not offered at all. */
const PRE_TICK_LEVELS = ['good', 'veryGood'];
// A weight can be outvoted; these cannot. Another installed program living inside the folder is
// a veto, whatever else is true of it: on his machine a wrong delete costs more than a missed
// leftover, and the folder that holds another program is exactly how that happens.
const VETO = ['dir-still-used'];
// Ticked by itself only when nothing says a program still uses it.
const NO_PRE_TICK = ['executables-present', 'name-still-used', 'publisher-still-used', 'similar-app'];

function preTicked(confidence) {
  if (!confidence) return false;
  if (PRE_TICK_LEVELS.indexOf(confidence.level) === -1) return false;
  const codes = confidence.codes || [];
  if (codes.some((c) => VETO.indexOf(c) !== -1)) return false;
  return !codes.some((c) => NO_PRE_TICK.indexOf(c) !== -1);
}
function offered(confidence) {
  if (!confidence || confidence.raw <= 0) return false;
  return !(confidence.codes || []).some((c) => VETO.indexOf(c) !== -1);
}

module.exports = { RECORDS, LEVELS, matchName, editDistance, partsFor, score, preTicked, offered };
