'use strict';
/**
 * One readable file per run.
 *
 * A step that fails silently is worse than a step that fails: the person is left looking at a
 * screen that says nothing happened. Every run now writes its plan, each step with its result
 * and its reason, and where the file is, so it can be sent on. Plain text, in the order it
 * happened, and never inside the install folder.
 */
const fs = require('fs');
const path = require('path');
const paths = require('./paths');

function stamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function line(step) {
  const what = step.path || step.key || step.name || step.package || step.kind || 'step';
  const state = step.status || (step.ok === true ? 'ok' : step.ok === false ? 'failed' : step.stopped === true ? 'stopped' : step.stopped === false ? 'kept' : 'info');
  const why = step.reason || step.message || step.error || '';
  return '  [' + state + '] ' + what + (why ? '  --  ' + why : '');
}

/** Write the whole run: what was planned, what each step did, and what is there now. */
function writeRun(kind, plan, result) {
  paths.ensure();
  const at = new Date();
  const name = 'run-' + stamp(at) + '-' + String(kind || 'run').replace(/[^a-z0-9-]+/gi, '-') + '.log';
  const file = path.join(paths.logs, name);
  const out = [];
  out.push('POOF run log');
  out.push('what:    ' + (kind || 'run'));
  out.push('when:    ' + at.toISOString());
  out.push('target:  ' + ((plan && plan.app && plan.app.name) || 'unknown'));
  out.push('');
  out.push('PLAN');
  for (const step of ((plan && plan.steps) || [])) {
    out.push('- ' + (step.id || step.kind) + ' (' + step.kind + '), ' + ((step.items || []).length) + ' item(s)' + (step.selected === false ? ', not selected' : ''));
    for (const item of (step.items || []).slice(0, 200)) {
      out.push('    ' + (item.path || item.key || item.name || item.package || '') + (item.selected === false ? '  (unticked)' : '') + (item.risk && item.risk !== 'ok' ? '  [' + item.risk + ']' : ''));
    }
  }
  out.push('');
  out.push('RESULT');
  if (result) {
    const c = result.counts || {};
    out.push('deleted ' + (c.deleted || 0) + ', quarantined ' + (c.quarantined || 0) + ', after restart ' + (c.pending || 0)
      + ', left behind ' + ((c.failed || 0) + (c.refused || 0)) + ', keys ' + (c.keys || 0) + ', services ' + (c.services || 0)
      + ', tasks ' + (c.tasks || 0) + ', bytes freed ' + (result.bytesFreed || 0));
    if (result.error) out.push('error: ' + result.error);
    out.push('');
    for (const step of (result.steps || [])) out.push(line(step));
    if ((result.verification || []).length) {
      out.push('');
      out.push('WHAT IS THERE NOW');
      for (const v of result.verification) out.push('  [' + v.state + '] ' + v.target + (v.kind ? '  (' + v.kind + ')' : ''));
    }
    if ((result.skipped || []).length) {
      out.push('');
      out.push('SKIPPED');
      for (const s of result.skipped) out.push('  ' + (s.target || s.path || '') + (s.reason ? '  --  ' + s.reason : ''));
    }
  } else {
    out.push('no result: the run did not finish');
  }
  try {
    fs.writeFileSync(file, out.join('\n') + '\n', 'utf8');
    return file;
  } catch (_) {
    return '';
  }
}

module.exports = { writeRun };
