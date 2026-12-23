'use strict';
/**
 * The identity of a sweep item, used by the screen to track a row through the clean and by
 * the executor to report it. One function, so the two sides can never build different
 * strings and leave a row stuck at "queued".
 *
 * A path item is its path. A registry key is its key plus the value name. Anything else
 * falls back to its id.
 */
function cleanId(item) {
  if (!item) return '';
  if (item.path) return 'p:' + String(item.path);
  if (item.key) return 'k:' + String(item.key) + '|' + String(item.valueName || item.name || '');
  return 'i:' + String(item.id || item.name || '');
}

module.exports = { cleanId };
