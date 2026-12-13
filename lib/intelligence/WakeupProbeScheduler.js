'use strict';

/**
 * P3578 WakeupProbeScheduler - rate-limited, deduplicated probes flushed only when a sleepy
 * device is awake (any RX frame). Sleepy end devices keep their radio off; a TX sent while they
 * sleep is buffered by the parent for ~7.5 s at best (Zigbee indirect transmission), so probes
 * are queued and sent right after a frame arrives (same pattern as P3573 / deCONZ "on wake").
 *
 * Limits: <= MAX_PER_WAKE probes per wake, >= MIN_WAKE_GAP_MS between flushes, per-key exponential
 * backoff (BASE_GAP_MS x 2^attempts, cap MAX_GAP_MS), <= MAX_ATTEMPTS per key, queue <= MAX_QUEUE.
 * Never floods the mesh, never throws.
 */

const MAX_PER_WAKE = 2;
const MIN_WAKE_GAP_MS = 30 * 1000;
const BASE_GAP_MS = 10 * 60 * 1000;
const MAX_GAP_MS = 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 4;
const MAX_QUEUE = 8;

class WakeupProbeScheduler {
  constructor(opts = {}) {
    this.now = opts.now || (() => Date.now());
    this.log = opts.log || (() => {});
    this.queue = new Map(); // key -> { run, attempts, last, done, result, priority }
    this.lastFlush = -Infinity;
  }

  /** Queue (dedup by key). run(ep) -> Promise<boolean> (true = probe satisfied, stop retrying). */
  add(key, run, priority = 5) {
    if (typeof run !== 'function') { return false; }
    const q = this.queue.get(key);
    if (q) { if (!q.done) { q.run = run; } return false; }
    if (this.queue.size >= MAX_QUEUE) { return false; }
    this.queue.set(key, { run, attempts: 0, last: 0, done: false, result: null, priority });
    return true;
  }

  complete(key) { const q = this.queue.get(key); if (q) { q.done = true; q.result = 'satisfied'; } }

  due(q, now) {
    if (q.done || q.attempts >= MAX_ATTEMPTS) { return false; }
    if (q.attempts === 0) { return true; }
    return now - q.last >= Math.min(MAX_GAP_MS, BASE_GAP_MS * 2 ** (q.attempts - 1));
  }

  /** Call on every RX frame. Returns the keys sent. */
  onWake(ep = 1) {
    const now = this.now();
    if (now - this.lastFlush < MIN_WAKE_GAP_MS) { return []; }
    const ready = [...this.queue.entries()].filter(([, q]) => this.due(q, now)).sort((a, b) => a[1].priority - b[1].priority).slice(0, MAX_PER_WAKE);
    if (!ready.length) { return []; }
    this.lastFlush = now;
    const sent = [];
    for (const [key, q] of ready) {
      q.attempts++; q.last = now; sent.push(key);
      try {
        Promise.resolve(q.run(ep)).then((ok) => {
          q.result = ok ? 'ok' : 'sent';
          if (ok === true) { q.done = true; }
        }).catch((e) => { q.result = `error: ${  String(e && e.message || e).slice(0, 60)}`; });
      } catch (e) { q.result = `error: ${  String(e && e.message || e).slice(0, 60)}`; }
    }
    this.log(`wake probes sent: ${  sent.join(', ')}`);
    return sent;
  }

  snapshot() {
    return [...this.queue.entries()].map(([key, q]) => ({ key, attempts: q.attempts, done: q.done, result: q.result }));
  }
}

module.exports = { WakeupProbeScheduler, MAX_PER_WAKE, MIN_WAKE_GAP_MS, BASE_GAP_MS, MAX_ATTEMPTS, MAX_QUEUE };
