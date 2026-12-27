'use strict';
/**
 * Everything heavy runs here, never on the UI thread and never on the process that
 * owns the window: scanning, plan building, and the executor itself. One job at a
 * time, cancellable in two ways.
 *
 * Cancel comes in as a message, not as a thread kill, so the executor can unwind:
 * it stops between items and reports what it had already done. If the executor does
 * not reach a safe point within the grace period, the main process terminates this
 * thread and that takes the PowerShell children with it.
 */
const { parentPort } = require('worker_threads');

const scanner = require('./scanner');
const leftovers = require('./leftovers');
const { buildPlan } = require('./plan');

// The job currently allowed to be interrupted. Only the executor registers here;
// scans are cancelled by terminating the thread.
let cancellable = null;
// Which job the cancellable belongs to: a stop is for the run it was pressed on, never for the
// next one.
let cancellableId = null;

parentPort.on('message', async (msg) => {
  const { id, type } = msg;
  const reply = (payload) => parentPort.postMessage(Object.assign({ id }, payload));

  if (type === 'cancel') {
    const forThis = !msg.id || msg.id === cancellableId;
    if (cancellable && forThis) cancellable.aborted = true;
    // Kill the PowerShell children first: an aborted thread would leave them running,
    // and on Windows a child outlives the thread that spawned it.
    const killed = require('./ps').killAll();
    // The acknowledgement is marked as such. It carries the job id so it reaches the right place,
    // and without this mark the window took it for the job's own answer: the job resolved with
    // nothing, the removal reported a TypeError instead of a report, and the selftest that
    // presses stop got an empty result back.
    return reply({ cancelAck: true, cancelled: !!cancellable, killed });
  }

  try {
    if (type === 'scan-apps') {
      reply({ progress: { phase: 'apps' } });
      const res = await scanner.scanApps(msg.opts || {});
      return reply({ ok: true, result: res });
    }
    if (type === 'build-plan') {
      const scan = await leftovers.scanAll(msg.app, (phase) => reply({ progress: { phase } }), { apps: msg.apps || [] });
      const plan = buildPlan(msg.app, scan, msg.opts || {});
      return reply({ ok: true, result: plan });
    }
    if (type === 'scan-leftovers') {
      const scan = await leftovers.scanAll(msg.app, (phase) => reply({ progress: { phase } }));
      return reply({ ok: true, result: scan });
    }
    if (type === 'sweep') {
      const { sweep } = require('./sweep');
      const ctl = { aborted: false };
      cancellable = ctl;
      cancellableId = id;
      try {
        const result = await sweep(
          msg.opts || {},
          (p) => reply({ sweepProgress: p }),
          () => ctl.aborted
        );
        return reply({ ok: true, result });
      } finally {
        if (cancellable === ctl) cancellable = null;
      }
    }
    if (type === 'execute-plan') {
      const { executePlan } = require('./execute');
      const ctl = { aborted: false };
      cancellable = ctl;
      // The removal is a cancellable like the sweep, and it has to say which job it belongs to.
      // Without the id every stop that carries one (the window always sends the id it pressed
      // for) failed the match and the removal ran on to the end - the stop simply did nothing.
      cancellableId = id;
      try {
        const result = await executePlan(
          msg.plan,
          { selfDir: msg.selfDir, isAdmin: msg.isAdmin !== false, apps: msg.apps || [], shouldAbort: () => ctl.aborted },
          (event) => reply({ event })
        );
        // A run that answers with nothing is not a run that did nothing, and it is not allowed to
        // look like one: an undefined result used to reach the window as a TypeError about a
        // property of nothing, and the report was never written. Say what is known instead.
        if (!result || typeof result !== 'object') {
          return reply({
            ok: true,
            result: {
              app: msg.plan.app,
              startedAt: new Date().toISOString(),
              finishedAt: new Date().toISOString(),
              steps: [],
              counts: { deleted: 0, quarantined: 0, pending: 0, refused: 0, failed: 0, keys: 0, processes: 0, services: 0, tasks: 0, startup: 0, shortcuts: 0 },
              bytesFreed: 0,
              aborted: ctl.aborted === true,
              executorReturnedNothing: true
            }
          });
        }
        return reply({ ok: true, result });
      } finally {
        if (cancellable === ctl) { cancellable = null; cancellableId = null; }
      }
    }
    reply({ ok: false, error: 'unknown job ' + type });
  } catch (e) {
    reply({ ok: false, error: String((e && e.message) || e) });
  }
});
