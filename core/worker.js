'use strict';
/**
 * Everything heavy runs here, never on the UI thread and never on the process that
 * owns the window. One job at a time, cancellable: cancelling terminates the worker,
 * which stops the PowerShell children it spawned.
 */
const { parentPort } = require('worker_threads');

const scanner = require('./scanner');
const leftovers = require('./leftovers');
const { buildPlan } = require('./plan');

parentPort.on('message', async (msg) => {
  const { id, type } = msg;
  const reply = (payload) => parentPort.postMessage(Object.assign({ id }, payload));
  try {
    if (type === 'scan-apps') {
      reply({ progress: { phase: 'apps' } });
      const res = await scanner.scanApps(msg.opts || {});
      return reply({ ok: true, result: res });
    }
    if (type === 'build-plan') {
      const scan = await leftovers.scanAll(msg.app, (phase) => reply({ progress: { phase } }));
      const plan = buildPlan(msg.app, scan, msg.opts || {});
      return reply({ ok: true, result: plan });
    }
    if (type === 'scan-leftovers') {
      const scan = await leftovers.scanAll(msg.app, (phase) => reply({ progress: { phase } }));
      return reply({ ok: true, result: scan });
    }
    reply({ ok: false, error: 'unknown job ' + type });
  } catch (e) {
    reply({ ok: false, error: String((e && e.message) || e) });
  }
});
