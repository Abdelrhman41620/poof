/* POOF's own sounds, made in the app.
 *
 * Three of them, and no audio files: a quiet tick on a press, two short notes when a switch
 * moves, and a warm two-note chime when a scan or a clean finishes. They are synthesised here
 * because a bundled wav is a file to ship, to load and to go missing, and none of these needs
 * to be more than a sine wave and an envelope.
 *
 * Everything is deliberately quiet: the tick sits around -26dB, which is audible in a quiet
 * room and gone in a loud one. Nothing here ever plays on hover, on scroll or on typing - only
 * on a real press - and the whole module is inert when the Sound switch is off.
 */
(function () {
  'use strict';

  let ctx = null;
  let enabled = true;
  let lastClick = 0;

  function audio() {
    if (!enabled) return null;
    try {
      if (!ctx) {
        const C = window.AudioContext || window.webkitAudioContext;
        if (!C) return null;
        ctx = new C();
      }
      // Chromium starts the context suspended until a real gesture; every sound here is caused
      // by one, so this is the moment it is allowed to wake.
      if (ctx.state === 'suspended' && ctx.resume) ctx.resume().catch(() => {});
      return ctx;
    } catch (_) { return null; }
  }

  /* One note: a frequency, a length, and how loud. The envelope is what keeps it soft - a
   * straight cut at either end is what makes a click sound harsh. */
  function note(freq, at, dur, gain, type) {
    const c = audio();
    if (!c) return;
    try {
      const t0 = c.currentTime + at;
      const osc = c.createOscillator();
      const amp = c.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      amp.gain.setValueAtTime(0.0001, t0);
      amp.gain.exponentialRampToValueAtTime(gain, t0 + 0.006);
      amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(amp);
      amp.connect(c.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    } catch (_) {}
  }

  const sfx = {
    setEnabled(on) {
      enabled = !!on;
      if (!enabled && ctx && ctx.suspend) ctx.suspend().catch(() => {});
    },
    enabled() { return enabled; },

    /* A press. Rate limited, so a fast double press cannot machine-gun it. */
    click() {
      if (!enabled) return;
      const now = Date.now();
      if (now - lastClick < 40) return;
      lastClick = now;
      note(1046, 0, 0.055, 0.05, 'triangle');
    },

    /* A switch moving: up when it comes on, down when it goes off. */
    toggle(on) {
      if (!enabled) return;
      const a = on ? 880 : 1174;
      const b = on ? 1174 : 880;
      note(a, 0, 0.07, 0.045, 'sine');
      note(b, 0.055, 0.09, 0.04, 'sine');
    },

    /* Finished: a scan or a clean. Warmer and longer than a click, one chime only. */
    done() {
      if (!enabled) return;
      note(523.25, 0, 0.42, 0.06, 'sine');
      note(783.99, 0.11, 0.5, 0.055, 'sine');
      note(1046.5, 0.22, 0.36, 0.022, 'sine');
    }
  };

  window.sfx = sfx;
})();
