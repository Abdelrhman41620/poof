'use strict';
/**
 * One order for every list a person reads.
 *
 * Names are compared the way a person reads them: case does not matter, and a number is
 * compared as a number, so "Node.js 9" comes before "Node.js 22" instead of after it.
 * Two equal names fall back to the id, so a list keeps the same order every time it is
 * drawn and a selected row cannot jump while the screen repaints.
 */
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function idOf(o) {
  if (!o) return '';
  return String(o.id || o.key || o.name || '');
}

function byName(a, b, key) {
  const k = key || 'name';
  const d = collator.compare(String((a && a[k]) || ''), String((b && b[k]) || ''));
  if (d) return d;
  const ia = idOf(a);
  const ib = idOf(b);
  if (ia === ib) return 0;
  return ia < ib ? -1 : 1;
}

function sortByName(list, key) {
  return (Array.isArray(list) ? list.slice() : []).sort((a, b) => byName(a, b, key));
}

module.exports = { byName, sortByName };
