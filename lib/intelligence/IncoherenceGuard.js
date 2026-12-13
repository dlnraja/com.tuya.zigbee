'use strict';

/**
 * P3581 IncoherenceGuard - passive observation window + online quarantine of incoherent channels
 * (t1166u: never harm valid IAS / ZCL / DP detections; only the incoherent source is masked).
 *
 * Inspiration: kkossev Hubitat Tuya drivers (Krassimir Kossev) ignore implausible first reports and
 * out-of-range values; Z2M tuya.ts logs "NOT RECOGNIZED DP" instead of guessing; ZHA quirks drop
 * sentinel values (0x8000 / 0xFFFF "invalid measurement" in the ZCL spec).
 * Rules per channel ('dp:N', 'zcl:cluster.attr', 'cap:<id>@<source>'):
 *   - NaN / non-finite / ZCL invalid sentinels (-32768, 0x8000, 0xFFFF, 0x7FFF) -> incoherent sample;
 *   - out of physics for the candidate capability (e.g. humidity 140 %, temp 300 C) -> incoherent;
 *   - two sources of one capability disagreeing beyond tolerance 3 times in a row -> the NON-ZCL source
 *     is quarantined (ZCL measurement clusters are standardised; EF00 scale guesses are not);
 *   - EF00 frames on a node whose interview has no EF00 cluster and only unknown DPs -> 'phantom'
 *     (observe only, never auto-applied);
 *   - QUARANTINE after BAD_N consecutive incoherent samples, AUTO-UNMASK after GOOD_N coherent ones;
 *     user override: 'mask' / 'unmask' (sticky) / 'auto'.
 * Passive window: PASSIVE_MS after attach the engine observes but never auto-applies.
 * Bounded (MAX_CHANNELS), pure, never throws.
 */

const PASSIVE_MS = 60 * 1000;
const BAD_N = 2;
const GOOD_N = 3;
const MAX_CHANNELS = 48;
const SENTINELS = new Set([-32768, 0x8000, 0xFFFF, 0x7FFF]);
const PHYS = Object.freeze({
  measure_temperature: [-50, 125], measure_humidity: [0, 100], measure_battery: [0, 100], measure_luminance: [0, 200000],
  measure_voltage: [0, 500], measure_current: [0, 125], measure_co2: [0, 20000], measure_pm25: [0, 2000], target_temperature: [0, 60],
});
const TOL = Object.freeze({ measure_temperature: 2, measure_humidity: 8, measure_battery: 15, measure_voltage: 15, measure_current: 1, measure_power: 50, measure_luminance: 200 });

class IncoherenceGuard {
  constructor(opts = {}) {
    this.now = opts.now || (() => Date.now());
    this.t0 = this.now();
    this.ch = new Map(); // key -> { bad, good, q, user, reason, n }
    this.cross = new Map(); // cap -> { src -> value, strikes }
  }

  passive() { return this.now() - this.t0 < PASSIVE_MS; }

  _get(key) {
    let c = this.ch.get(key);
    if (!c) {
      if (this.ch.size >= MAX_CHANNELS) { this.ch.delete(this.ch.keys().next().value); }
      c = { bad: 0, good: 0, q: false, user: null, reason: null, n: 0 };
      this.ch.set(key, c);
    }
    return c;
  }

  /** Classify one sample; returns { ok, reason? } and updates the quarantine state. */
  check(key, value, capability, divisor = 1) {
    const c = this._get(key);
    c.n++;
    let reason = null;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) { reason = 'non-finite'; }
      else if (SENTINELS.has(value)) { reason = 'invalid sentinel'; }
      else if (capability && PHYS[capability]) {
        const x = value / (divisor || 1);
        if (x < PHYS[capability][0] || x > PHYS[capability][1]) { reason = `out of physics for ${  capability}`; }
      }
    } else if (value === undefined || (typeof value === 'object' && value === null)) { reason = 'empty'; }
    if (reason) { c.bad++; c.good = 0; c.reason = reason; if (c.bad >= BAD_N) { c.q = true; } }
    else { c.good++; c.bad = 0; if (c.q && c.good >= GOOD_N) { c.q = false; c.reason = 'auto-unmasked'; } }
    return { ok: !reason, reason };
  }

  /** Cross-source coherence for one capability. Returns the key quarantined, or null. */
  crossCheck(capability, source, value) {
    const tol = TOL[capability];
    if (tol === undefined || typeof value !== 'number') { return null; }
    let x = this.cross.get(capability);
    if (!x) { if (this.cross.size >= MAX_CHANNELS) { this.cross.delete(this.cross.keys().next().value); } x = { vals: {}, strikes: 0 }; this.cross.set(capability, x); }
    x.vals[source] = value;
    const srcs = Object.keys(x.vals);
    if (srcs.length < 2) { return null; }
    const zcl = srcs.find((s) => s.startsWith('zcl')) || srcs[0];
    const other = srcs.find((s) => s !== zcl);
    if (Math.abs(x.vals[zcl] - x.vals[other]) > tol) { x.strikes++; } else { x.strikes = 0; const k = this._get(`cap:${  capability  }@${  other}`); if (k.q && k.user === null) { k.good++; if (k.good >= GOOD_N) { k.q = false; k.reason = 'auto-unmasked'; } } }
    if (x.strikes >= 3) {
      const k = this._get(`cap:${  capability  }@${  other}`);
      if (!k.q) { k.q = true; k.reason = `disagrees with ${  zcl}`; k.good = 0; return `cap:${  capability  }@${  other}`; }
    }
    return null;
  }

  markPhantom(key) { const c = this._get(key); c.phantom = true; }

  masked(key) {
    const c = this.ch.get(key);
    if (!c) { return false; }
    if (c.user === 'mask') { return true; }
    if (c.user === 'unmask') { return false; }
    return c.q;
  }

  setUser(key, action) {
    if (!['mask', 'unmask', 'auto'].includes(action)) { return false; }
    const c = this._get(key);
    c.user = action === 'auto' ? null : action;
    return true;
  }

  snapshot() {
    return [...this.ch.entries()].filter(([, c]) => c.q || c.user || c.phantom || c.bad).map(([k, c]) => ({ channel: k, quarantined: this.masked(k), reason: c.reason, user: c.user, phantom: !!c.phantom, samples: c.n }));
  }

  /** Persistable user choices only (automatic state is re-learned). */
  userChoices() { const o = {}; for (const [k, c] of this.ch) { if (c.user) { o[k] = c.user; } } return o; }
}

module.exports = { IncoherenceGuard, PASSIVE_MS, BAD_N, GOOD_N, PHYS };
