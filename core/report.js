'use strict';
const fs = require('fs');
const path = require('path');
const paths = require('./paths');

function fmtBytes(n) {
  const v = Number(n) || 0;
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let x = v;
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
  return (i === 0 ? x : x.toFixed(x < 10 ? 2 : 1)) + ' ' + u[i];
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function writeReport(result, plan) {
  paths.ensure();
  const id = path.basename(String(Date.now()));
  const base = path.join(paths.reports, id);
  const json = { app: result.app, plan, result };
  fs.writeFileSync(base + '.json', JSON.stringify(json, null, 2), 'utf8');

  const rows = result.steps.map((s) => {
    const label = s.kind + (s.path ? ': ' + s.path : s.key ? ': ' + s.key : s.name ? ': ' + s.name : '');
    const state = s.status || (s.ok === true ? 'ok' : s.ok === false ? 'failed' : s.stopped === true ? 'stopped' : s.stopped === false ? 'kept' : 'info');
    return `<tr><td>${esc(label)}</td><td class="s ${esc(state)}">${esc(state)}</td><td>${esc(s.reason || s.message || s.error || '')}</td></tr>`;
  }).join('');

  const verifyRows = (result.verification || []).map((v) => {
    return `<tr><td>${esc(v.target)}</td><td class="s ${esc(v.state)}">${esc(v.state)}</td><td>${esc(v.kind || '')}</td></tr>`;
  }).join('');

  const html = `<!doctype html><html><head><meta charset="utf-8"><title>POOF report - ${esc(result.app.name)}</title>
<style>
body{font:14px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;margin:0;padding:40px;background:#f7f7f5;color:#222}
h1{font-size:22px;margin:0 0 4px}
.meta{color:#666;margin-bottom:24px}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:28px}
.card{background:#fff;border:1px solid #e6e6e2;border-radius:12px;padding:14px}
.card b{display:block;font-size:20px}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e6e6e2;border-radius:12px;overflow:hidden}
th,td{text-align:left;padding:9px 12px;border-bottom:1px solid #f0f0ec;vertical-align:top}
th{background:#fafaf8;font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#777}
td.s{font-weight:600;white-space:nowrap}
td.s.deleted,td.s.ok,td.s.quarantined{color:#1a7f4b}
td.s.failed,td.s.denied,td.s.locked{color:#b3261e}
td.s.refused{color:#8a6d00}
h2{font-size:16px;margin:28px 0 8px}
.stop{background:#fff6e5;border:1px solid #f0d9a8;color:#7a5b00;border-radius:10px;padding:10px 14px;margin:0 0 18px}
td.s.removed{color:#1a7f4b}
td.s.kept{color:#666}
td.s.still\ present{color:#b3261e}
td.s.after\ restart{color:#8a6d00}
</style></head><body>
<h1>${esc(result.app.name)} ${esc(result.app.version || '')}</h1>
<div class="meta">${esc(result.startedAt)} · POOF ${esc(require('../package.json').version)}</div>
${result.aborted ? '<p class="stop">Stopped by you before it finished. The tables below are what happened, not what was planned: anything not listed here was never reached.</p>' : ''}
<div class="grid">
<div class="card"><b>${fmtBytes(result.bytesFreed)}</b>reclaimed</div>
<div class="card"><b>${result.counts.quarantined}</b>quarantined</div>
<div class="card"><b>${result.counts.deleted}</b>deleted</div>
<div class="card"><b>${result.counts.pending}</b>after restart</div>
<div class="card"><b>${result.counts.keys}</b>registry keys</div>
<div class="card"><b>${result.counts.services}</b>services</div>
<div class="card"><b>${result.counts.tasks}</b>tasks</div>
<div class="card"><b>${result.counts.failed + result.counts.refused}</b>left behind</div>
</div>
<h2>What POOF did</h2>
<table><thead><tr><th>Item</th><th>Result</th><th>Detail</th></tr></thead><tbody>${rows}</tbody></table>
<h2>What is actually there now</h2>
<p class="meta">Every path and key the plan touched, checked again after the run. This is the proof, not the claim.</p>
<table><thead><tr><th>Target</th><th>State</th><th>Kind</th></tr></thead><tbody>${verifyRows || '<tr><td colspan="3">Nothing was checked.</td></tr>'}</tbody></table>
</body></html>`;
  fs.writeFileSync(base + '.html', html, 'utf8');
  return { json: base + '.json', html: base + '.html', id };
}

/**
 * The same rows as the report, as data: a CSV next to the JSON, for a spreadsheet or a
 * support ticket. Written from the result, not from a second opinion about it.
 */
function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function exportCsv(result, plan) {
  paths.ensure();
  const id = path.basename(String(Date.now()));
  const base = path.join(paths.reports, id);
  const lines = [];
  lines.push(['kind', 'item', 'result', 'detail'].join(','));
  for (const st of result.steps || []) {
    const label = st.kind + (st.path ? ': ' + st.path : st.key ? ': ' + st.key : st.name ? ': ' + st.name : '');
    const state = st.status || (st.ok === true ? 'ok' : st.ok === false ? 'failed' : st.stopped === true ? 'stopped' : st.stopped === false ? 'kept' : 'info');
    lines.push(['step', label, state, st.reason || st.message || st.error || ''].map(csvCell).join(','));
  }
  for (const v of result.verification || []) {
    lines.push(['check', v.target, v.state, v.kind || ''].map(csvCell).join(','));
  }
  lines.push('');
  lines.push(['summary', 'app', result.app && result.app.name, '']);
  lines.push(['summary', 'bytes freed', String(result.bytesFreed || 0), '']);
  const c = result.counts || {};
  for (const k of Object.keys(c)) lines.push(['summary', k, String(c[k]), '']);
  const csv = lines.join('\r\n');
  fs.writeFileSync(base + '.csv', csv, 'utf8');
  return { csv: base + '.csv', id };
}

module.exports = { writeReport, exportCsv, fmtBytes };
