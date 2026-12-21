'use strict';

/**
 * ZclScaleAuthority - P3400 (issue #559, _TZ3210_w0qqde0g / TS011F, Haozee HT-SP-ZB-01).
 *
 * WHY: a TS011F plug reports 0x0B04 rmsVoltage in plain volts (interview: 241), activePower in W and
 * rmsCurrent in mA, and 0x0702 currentSummationDelivered in 1/100 kWh (zhc tuya.ts: seMetering
 * divisor 100, haElectricalMeasurement divisors absent -> 1). Besides the device's own listeners the
 * app still has several generic ZCL writers with hardcoded divisors (hybrid mode /10, universal
 * energy handler TS011F quirk voltage x0.1, raw-cluster fallback, dynamic capability manager). They
 * all write the same report and the last one wins, which showed 22.3 V and ~0 W / ~0 A.
 *
 * This authority sees every raw attribute report first (prependListener), computes the one correct
 * value with the device's own zclEnergyDivisors (the exact-couple override) and
 *   1) writes it itself (so the right value always lands),
 *   2) replaces any other writer's value for the same capability inside the same report window.
 * A plausibility fallback also lifts a mains voltage that is below 50 V by x10 when no report is cached.
 * Pure helpers are exported for tests. No re-pair needed, nothing is removed.
 */

const { PowerFromCurrent } = require('./PowerFromCurrent'); // P3595: W = V x A x PF when activePower is 0 / stale

const WINDOW_MS = 2500;
// P3567 (#559, diag 2026-12-12 @9.0.1693): energy-derived average power window
const ENERGY_MIN_WINDOW_MS = 10 * 60 * 1000;
const ENERGY_MAX_WINDOW_MS = 60 * 60 * 1000;
const ENERGY_AVG_FRESH_MS = 20 * 60 * 1000;
const ENERGY_AVG_MIN_W = 5;
const RAW_LOG_MAX = 5;
// P3663 (#559, _TZ3210_w0qqde0g / TS011F): 11s zero-debounce for isolated 0 A / 0 W firmware spikes
const ZERO_CONFIRM_MS = 11000;
const ZERO_HOLD_MAX_MS = 15 * 60 * 1000;
const STEADY_MIN_SAMPLES = 2;
const FRESH_CURRENT_MIN_A = 0.02;
const ATTRS = {
  activePower: 'measure_power',
  rmsVoltage: 'measure_voltage',
  rmsCurrent: 'measure_current',
  currentSummationDelivered: 'meter_power',
};

function rawNumber(value) {
  if (value === null || value === undefined) { return null; }
  if (Buffer.isBuffer(value)) { try { return value.readUIntBE(0, Math.min(6, value.length)); } catch (_e) { return null; } }
  if (Array.isArray(value)) { return rawNumber(value.length > 1 && value[0] === 0 ? value[1] : value[0]); }
  if (typeof value === 'object') { return rawNumber(value.value ?? value.raw ?? null); }
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** authoritative display value for one raw ZCL report */
function scaleRaw(capability, raw, divisors) {
  const n = rawNumber(raw);
  if (n === null || !divisors) { return null; }
  const key = { measure_power: 'power', measure_voltage: 'voltage', measure_current: 'current', meter_power: 'energy' }[capability];
  const div = Number(divisors[key]);
  if (!key || !Number.isFinite(div) || div <= 0) { return null; }
  const v = n / div;
  if (capability === 'measure_power') { return Math.max(0, v); }
  if (capability === 'measure_voltage' && (v < 50 || v > 300)) { return null; }
  if (capability === 'measure_current' && (v < 0 || v > 100)) { return null; }
  return v;
}

/** mains voltage plausibility: repairs both /10 mistakes (9..30 V) and x10 mistakes (900..3000 V) */
function repairVoltage(value) {
  const v = Number(value);
  if (!Number.isFinite(v)) { return value; }
  if (v < 50) {
    const x = v * 10;
    return x >= 90 && x <= 300 ? Number(x.toFixed(1)) : value;
  }
  if (v > 300) {
    const d = v / 10;
    return d >= 90 && d <= 300 ? Number(d.toFixed(1)) : value;
  }
  return value;
}

class ZclScaleAuthority {
  constructor(device, now = () => Date.now()) {
    this.device = device;
    this.now = now;
    this.last = {};
    this._writing = false;
    this._attached = false;
    this._energyAnchor = null;
    this._energyAvg = null;
    this._rawLogged = {};
    this._measuredStamped = {};
    this._pfc = null; // P3595 PowerFromCurrent (lazy)
    this._calcSource = false; // P3595: the W on screen is calculated, not reported
    this._calcLogged = 0;
    this._labelSrc = null;
    this._provenStamped = false;
    this._nz = {};
    this._zeroSince = {};
  }

  // ---- P3595 (#559): calculated power (W = V x A x PF) -------------------------------------------------------
  // The plug's activePower stays 0 under load while rmsCurrent / rmsVoltage move (zhc TS011F_electrical_measurement,
  // Koenkk/zigbee2mqtt#16709 + #13222). Priority: real non-zero W > calculated > energy-derived average > [EST].
  // Opt-out: setting calc_power_from_current = false. No import of the P3593 estimator: the shared store key
  // p3593_real_power_seen is the only contract (a plug that reports real V and A is a proven meter).
  _calcEnabled() {
    try {
      const d = this.device;
      return !(d && typeof d.getSetting === 'function' && d.getSetting('calc_power_from_current') === false);
    } catch (_e) { return true; }
  }

  _calc() {
    if (!this._calcEnabled()) { return null; }
    if (!this._pfc) { this._pfc = new PowerFromCurrent(this.now); }
    const pfc = this._pfc;
    try {
      const d = this.device;
      if (d && typeof d.getCapabilityValue === 'function') { pfc.noteOnOff(d.getCapabilityValue('onoff')); }
    } catch (_e) { /* soft */ }
    return pfc;
  }

  /** fresh window follows the poll interval (about 2 x) */
  setPollSeconds(sec) { try { (this._pfc || (this._pfc = new PowerFromCurrent(this.now))).setPollSeconds(sec); } catch (_e) { /* soft */ } }

  /** device on/off changed: calculated W is only valid while ON */
  noteOnOff(on) {
    if (on === false) {
      this._nz = {};
      this._zeroSince = {};
    }
    const pfc = this._pfc;
    if (!pfc) { return; }
    pfc.noteOnOff(on);
    if (on === false && this._calcSource) { this._emitPower(0, 'off'); }
  }

  _isOff() {
    try {
      const dev = this.device;
      return !!(dev && typeof dev.getCapabilityValue === 'function' && dev.getCapabilityValue('onoff') === false);
    } catch (_e) { return false; }
  }

  _noteNonZero(capability, value) {
    if ((capability !== 'measure_current' && capability !== 'measure_power') || !(value > 0)) { return; }
    const t = this.now();
    const prev = this._nz[capability];
    const count = prev && (t - prev.at <= ZERO_HOLD_MAX_MS) ? prev.count + 1 : 1;
    this._nz[capability] = { value, at: t, count };
    this._zeroSince[capability] = null;
  }

  _holdZero(capability) {
    if (capability !== 'measure_current' && capability !== 'measure_power') { return null; }
    if (this._isOff()) {
      this._nz[capability] = null;
      this._zeroSince[capability] = null;
      return null;
    }
    const nz = this._nz[capability];
    if (!nz || nz.count < STEADY_MIN_SAMPLES) { return null; }
    const t = this.now();
    if (t - nz.at > ZERO_HOLD_MAX_MS) {
      this._nz[capability] = null;
      this._zeroSince[capability] = null;
      return null;
    }
    if (this._zeroSince[capability] === null || this._zeroSince[capability] === undefined) {
      this._zeroSince[capability] = t;
      return nz.value;
    }
    if (t - this._zeroSince[capability] < ZERO_CONFIRM_MS) {
      return nz.value;
    }
    this._nz[capability] = null;
    this._zeroSince[capability] = null;
    return null;
  }

  _peekHoldZero(capability) {
    if (capability !== 'measure_current' && capability !== 'measure_power') { return null; }
    if (this._isOff()) { return null; }
    const nz = this._nz[capability];
    if (!nz || nz.count < STEADY_MIN_SAMPLES) { return null; }
    const t = this.now();
    if (t - nz.at > ZERO_HOLD_MAX_MS) { return null; }
    const zs = this._zeroSince[capability];
    if (zs !== null && zs !== undefined && t - zs >= ZERO_CONFIRM_MS) { return null; }
    return nz.value;
  }

  _label(src) {
    if (this._labelSrc === src) { return; }
    this._labelSrc = src;
    try {
      const d = this.device;
      if (!d || typeof d.getSetting !== 'function' || typeof d.setSettings !== 'function') { return; }
      if (d.getSetting('tuya_energy_source') === undefined || d.getSetting('tuya_energy_source') === src) { return; }
      const p = d.setSettings({ tuya_energy_source: src });
      if (p && typeof p.catch === 'function') { p.catch(() => {}); }
    } catch (_e) { /* label only */ }
  }

  _stampOrigin(origin) {
    try {
      const d = this.device;
      if (!d || typeof d.setStoreValue !== 'function') { return; }
      const a = d.setStoreValue('telemetry_measure_power_origin', origin);
      const b = d.setStoreValue('telemetry_measure_power_source', origin === 'measured' ? 'direct' : origin);
      for (const q of [a, b]) { if (q && typeof q.catch === 'function') { q.catch(() => {}); } }
    } catch (_e) { /* soft */ }
  }

  /** a plug that reports real V and A is a working meter: tell the P3593 estimator (store contract only) */
  _stampProven(pfc) {
    if (pfc.volts === null || pfc.amps === null) { return; }
    const d = this.device;
    if (!this._provenStamped) {
      this._provenStamped = true;
      try {
        if (d && typeof d.setStoreValue === 'function') {
          const q = d.setStoreValue('p3593_real_power_seen', true);
          if (q && typeof q.catch === 'function') { q.catch(() => {}); }
        }
      } catch (_e) { /* soft */ }
    }
    try { // already installed P3593 estimator loaded its store at install time: tell it too (duck-typed, no import)
      const f = d && d.__p3593Fleet;
      if (f && typeof f === 'object') {
        if (f.proven === false) { f.proven = true; }
        if (f.estimating === true && typeof f.leave === 'function') {
          const q = f.leave('real V and A reported (P3595)');
          if (q && typeof q.catch === 'function') { q.catch(() => {}); }
        }
      }
    } catch (_e) { /* soft */ }
  }

  /** write W on behalf of the calculation (kind: calc | idle | off) */
  _emitPower(w, kind) {
    const dev = this.device;
    if (!dev) { return null; }
    const prev = this.last.measure_power;
    if (prev && prev.value === w && (kind === 'calc') === this._calcSource && this.now() - prev.at < WINDOW_MS) { return w; }
    const wasCalc = this._calcSource;
    this._calcSource = kind === 'calc';
    this.last.measure_power = { value: w, at: this.now() };
    if (kind === 'calc') {
      this._measuredStamped.measure_power = false;
      try { // derived from real V and A: audit + estimator must not refill W over it
        if (dev.smartEnergy && typeof dev.smartEnergy._markReported === 'function') { dev.smartEnergy._markReported('measure_power'); }
        if (!(dev._energyRealCaps instanceof Set)) { dev._energyRealCaps = new Set(); }
        dev._energyRealCaps.add('measure_power');
      } catch (_e) { /* soft */ }
      if (!wasCalc) { this._stampOrigin('calculated'); this._label('calculated'); }
      this._calcLogged += 1;
      if (this._calcLogged <= 5 || !wasCalc) {
        const p = this._pfc;
        try { if (typeof dev.log === 'function') { dev.log('[CALC][P3595] power ' + w + ' W = ' + (p && p.volts) + ' V x ' + (p && p.amps) + ' A x PF ' + ((p && p.pf) || 1) + ' (activePower 0/stale, plug ON)'); } } catch (_e) { /* soft */ }
      }
    } else {
      this._measuredStamped.measure_power = false;
      if (wasCalc) {
        this._label('measured');
        try { if (typeof dev.log === 'function') { dev.log('[CALC][P3595] power -> ' + w + ' W (' + kind + ')'); } } catch (_e) { /* soft */ }
      }
    }
    if (typeof dev.hasCapability === 'function' && !dev.hasCapability('measure_power')) { return w; }
    this._writing = true;
    try {
      const p = dev.safeSetCapabilityValue('measure_power', w);
      if (p && typeof p.catch === 'function') { p.catch(() => {}); }
    } catch (_e) { /* soft */ } finally { this._writing = false; }
    return w;
  }

  /** after a current report: derive W when the real W is 0 / stale, or show 0 W again when the load is gone */
  _afterCurrent(pfc) {
    if (pfc.realPowerWins()) { return; }
    if (pfc.currentIdle()) {
      if (this._calcSource || (pfc.realW !== null && pfc.realW > 0 && !pfc.realPowerFresh())) { this._emitPower(0, 'idle'); }
      return;
    }
    const c = pfc.derive();
    if (c !== null) { this._emitPower(c, 'calc'); }
  }

  /**
   * P3567 (#559): the user's plug kept counting energy (+0.07 kWh in 12 min, i.e. ~350 W) while W and A
   * stayed 0. Two independent causes are covered here:
   *  1) these ZCL writes never reached SmartEnergyManager, so its 5-min audit flagged all four energy caps
   *     "silent" and stamped them estimated; the estimator could then refill W/A over the real reports.
   *     Every real report now marks the capability measured (audit + estimator see it as real).
   *  2) Z2M tuya.fz.TS011F_electrical_measurement treats a 0 W/0 A report as a possibly invalid measurement
   *     (Koenkk/zigbee2mqtt#16709). When the plug is on and its own energy counter rises, a 0 W/0 A write
   *     is replaced by the energy-derived average (calculated, never stamped measured).
   */
  _markMeasured(capability) {
    const dev = this.device;
    if (!dev) { return; }
    try {
      const smart = dev.smartEnergy;
      if (smart && typeof smart._markReported === 'function') { smart._markReported(capability); }
    } catch (_e) { /* soft */ }
    try {
      if (!(dev._energyRealCaps instanceof Set)) { dev._energyRealCaps = new Set(); }
      dev._energyRealCaps.add(capability);
    } catch (_e) { /* soft */ }
    if (this._measuredStamped[capability]) { return; }
    this._measuredStamped[capability] = true;
    try {
      if (typeof dev.setStoreValue === 'function') {
        const p1 = dev.setStoreValue('telemetry_' + capability + '_origin', 'measured');
        const p2 = dev.setStoreValue('telemetry_' + capability + '_source', 'direct');
        for (const p of [p1, p2]) { if (p && typeof p.catch === 'function') { p.catch(() => {}); } }
      }
    } catch (_e) { /* soft */ }
  }

  _logRaw(attr, raw) {
    const n = (this._rawLogged[attr] || 0) + 1;
    this._rawLogged[attr] = n;
    if (n > RAW_LOG_MAX || !this.device || typeof this.device.log !== 'function') { return; }
    try { this.device.log('[ENERGY] P3567 raw ' + attr + '=' + rawNumber(raw) + ' (#' + n + ')'); } catch (_e) { /* soft */ }
  }

  /** P3567: average W from the device's own energy counter (kWh), over 10..60 min windows */
  noteEnergy(kWh) {
    const v = Number(kWh);
    if (!Number.isFinite(v) || v < 0) { return null; }
    const t = this.now();
    const a = this._energyAnchor;
    if (!a || v < a.kWh || t - a.t > ENERGY_MAX_WINDOW_MS) {
      this._energyAnchor = { kWh: v, t };
      return null;
    }
    const dt = t - a.t;
    if (dt < ENERGY_MIN_WINDOW_MS) { return null; }
    const w = ((v - a.kWh) * 1000 * 3600) / (dt / 1000);
    this._energyAnchor = { kWh: v, t };
    this._energyAvg = { w: Math.round(w * 10) / 10, at: t };
    return this._energyAvg.w;
  }

  /** P3567: energy-derived W when it is fresh, the plug is not off, and it is meaningful */
  energyAverageW() {
    const e = this._energyAvg;
    if (!e || this.now() - e.at > ENERGY_AVG_FRESH_MS || !(e.w >= ENERGY_AVG_MIN_W)) { return null; }
    try {
      const dev = this.device;
      if (dev && typeof dev.getCapabilityValue === 'function' && dev.getCapabilityValue('onoff') === false) { return null; }
    } catch (_e) { /* soft */ }
    return e.w;
  }

  _voltageForCurrent() {
    const rec = this.last.measure_voltage;
    let v = rec ? Number(rec.value) : NaN;
    if (!(v >= 50 && v <= 300)) {
      try { v = Number(this.device && this.device.getCapabilityValue && this.device.getCapabilityValue('measure_voltage')); } catch (_e) { v = NaN; }
    }
    return v >= 50 && v <= 300 ? v : 230;
  }

  /** P3567: replacement for an implausible 0 W / 0 A, or null */
  zeroSubstitute(capability) {
    // P3663: prefer fresh measured current over energy-derived average
    if (capability === 'measure_current' && !this._isOff() && this._pfc && this._pfc.currentFresh() && this._pfc.amps >= FRESH_CURRENT_MIN_A) {
      return this._pfc.amps;
    }
    const w = this.energyAverageW();
    if (w === null) { return null; }
    if (capability === 'measure_power') { return w; }
    if (capability === 'measure_current') { return Math.round((w / this._voltageForCurrent()) * 1000) / 1000; }
    return null;
  }

  _clusters(zclNode) {
    const ep = zclNode?.endpoints?.[1];
    const c = ep?.clusters || {};
    return {
      elec: c.haElectricalMeasurement || c.electricalMeasurement || c[0x0B04] || c[2820] || null,
      meter: c.seMetering || c.metering || c[0x0702] || c[1794] || null,
    };
  }

  attach(zclNode) {
    if (this._attached) { return false; }
    const { elec, meter } = this._clusters(zclNode);
    let n = 0;
    const hook = (cluster, attr) => {
      if (!cluster || typeof cluster.on !== 'function') { return; }
      const fn = (value) => this.onReport(attr, value);
      // prepend: the cache must be filled before the other (wrong-scale) writers run
      (typeof cluster.prependListener === 'function' ? cluster.prependListener : cluster.on).call(cluster, `attr.${attr}`, fn);
      n += 1;
    };
    for (const attr of ['activePower', 'rmsVoltage', 'rmsCurrent', 'powerFactor']) { hook(elec, attr); }
    hook(meter, 'currentSummationDelivered');
    this._attached = n > 0;
    return this._attached;
  }

  onReport(attr, value) {
    if (attr === 'powerFactor') { const q = this._calc(); if (q) { q.notePf(rawNumber(value)); } return null; } // P3595
    const capability = ATTRS[attr];
    if (!capability) { return null; }
    const dev = this.device;
    let divisors = null;
    try { divisors = dev.zclEnergyDivisors; } catch (_e) { divisors = null; }
    this._logRaw(attr, value);
    let scaled = scaleRaw(capability, value, divisors);
    if (scaled === null) { return null; }
    if (capability === 'meter_power') { this.noteEnergy(scaled); }
    // P3663: hold isolated 0 A / 0 W spikes under steady load for ZERO_CONFIRM_MS before updating PowerFromCurrent
    if (capability === 'measure_current' || capability === 'measure_power') {
      if (scaled > 0) {
        this._noteNonZero(capability, scaled);
      } else if (scaled === 0) {
        const held = this._holdZero(capability);
        if (held !== null) {
          this.last[capability] = { value: held, at: this.now() };
          return held;
        }
      }
    }
    const pfc = this._calc(); // P3595
    if (pfc) {
      if (capability === 'measure_voltage') { pfc.noteVoltage(scaled); } else if (capability === 'measure_current') { pfc.noteCurrent(scaled); } else if (capability === 'measure_power') { pfc.noteRealPower(scaled); }
      if (capability !== 'meter_power') { this._stampProven(pfc); }
    }
    let sub = null;
    let viaCalc = false;
    if (scaled === 0) {
      if (pfc && capability === 'measure_power') {
        const c = pfc.derive(); // real 0 W while the fresh current says the plug is loaded
        if (c !== null) { sub = c; viaCalc = true; }
      }
      if (sub === null) { sub = this.zeroSubstitute(capability); }
    }
    if (viaCalc) {
      scaled = sub;
      this._calcSource = false; // _emitPower sees the transition and logs / labels it
      return this._emitPower(scaled, 'calc');
    }
    if (sub !== null) {
      scaled = sub;
    } else {
      this._markMeasured(capability);
      if (capability === 'measure_power') {
        if (this._calcSource) { this._label('measured'); }
        this._calcSource = false;
      }
    }
    this.last[capability] = { value: scaled, at: this.now() };
    if (typeof dev.hasCapability === 'function' && !dev.hasCapability(capability)) { return scaled; }
    this._writing = true;
    try {
      const p = dev.safeSetCapabilityValue(capability, scaled);
      if (p && typeof p.catch === 'function') { p.catch(() => {}); }
    } catch (_e) { /* soft */ } finally { this._writing = false; }
    if (pfc && capability === 'measure_current') { this._afterCurrent(pfc); }
    return scaled;
  }

  /** called by the device's safeSetCapabilityValue for every write */
  correct(capability, value) {
    if (this._writing || typeof value !== 'number') { return value; }
    if (value === 0 && (capability === 'measure_current' || capability === 'measure_power')) {
      const held = this._peekHoldZero(capability);
      if (held !== null) { return held; }
    }
    if (value === 0 && capability === 'measure_power') { // P3595: calculated W beats the energy average and [EST]
      const pfc = this._calc();
      const c = pfc ? pfc.derive() : null;
      if (c !== null) { this._calcSource = true; this.last.measure_power = { value: c, at: this.now() }; return c; }
    }
    if (value === 0 && (capability === 'measure_power' || capability === 'measure_current')) {
      const sub = this.zeroSubstitute(capability);
      if (sub !== null) { return sub; }
    }
    const rec = this.last[capability];
    if (rec && this.now() - rec.at <= WINDOW_MS) {
      const tol = Math.max(Math.abs(rec.value) * 0.02, 1e-9);
      return Math.abs(value - rec.value) <= tol ? value : rec.value;
    }
    return capability === 'measure_voltage' ? repairVoltage(value) : value;
  }
}

module.exports = { ZclScaleAuthority, scaleRaw, repairVoltage, rawNumber, WINDOW_MS, ENERGY_MIN_WINDOW_MS, ENERGY_AVG_FRESH_MS, ZERO_CONFIRM_MS, ZERO_HOLD_MAX_MS, STEADY_MIN_SAMPLES };
