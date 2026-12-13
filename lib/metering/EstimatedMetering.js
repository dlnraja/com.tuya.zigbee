'use strict';

/**
 * P3591 - EstimatedMetering: driver-agnostic estimate fallback for metering capabilities.
 *
 * WHY (dlnraja, 13/12/2026): after re-pairing into our apps, a device must show at least what
 * Homey's generic Zigbee driver showed. Metering tiles that stay at 0 (or empty) while the load
 * is ON are replaced by an intelligent estimate, clearly marked [EST]. Real readings always win.
 *
 * Reuses the repo conventions of the existing estimators (VirtualEnergyMeterMixin,
 * EstimatedEnergyCaps P3130): setting "enable_power_estimation" (default on) disables estimates,
 * nominal voltage "virtual_voltage" (default 230 V EU), provenance 'estimated' / 'calculated'
 * passed as meta to safeSetCapabilityValue. P3464 DerivedTelemetry computes from REAL inputs only,
 * so it is not used for estimates.
 *
 * Model (pure, testable, no Homey dependency):
 *   measure_power   = sum over channels that are ON of their load (W)
 *   measure_voltage = nominal voltage (V)
 *   measure_current = P / V (A)
 *   meter_power     = integral of estimated power over time (kWh), persisted in the device store
 *
 * Hysteresis:
 *   - a non-zero real activePower switches back to real immediately;
 *   - once real was seen, the estimate comes back only after zeroThreshold consecutive
 *     zero/absent real readings while at least one channel is ON (default 3);
 *   - before any real reading, zero/absent readings while ON use the estimate directly;
 *   - all channels OFF: 0 W is the truth, real zeros are kept, estimate shows 0.
 *
 * Rules: never removes or adds capabilities (they must be declared by the driver), bounded
 * periodic timer cleared on stop, store writes throttled.
 *
 * API: see docs/knowledge/KB/P3591_ESTIMATED_METERING.md and p3591/STATUS.md.
 */

const DEFAULTS = Object.freeze({
  defaultLoadW: 10,
  defaultVoltage: 230,
  zeroThreshold: 3,
  tickMs: 60 * 1000,
  persistEveryMs: 10 * 60 * 1000,
  storeKey: 'estimated_metering_kwh',
  enableSetting: 'enable_power_estimation',
  voltageSetting: 'virtual_voltage',
  loadSettingPrefix: 'est_load_',
  maxGapMs: 24 * 3600 * 1000,
});

const CAPS = Object.freeze({
  power: 'measure_power',
  voltage: 'measure_voltage',
  current: 'measure_current',
  energy: 'meter_power',
});

const EST_SUFFIX = ' [EST]';

function toNum(v) {
  if (v === null || v === undefined || v === '') { return null; }
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function round(v, d) {
  const f = Math.pow(10, d);
  return Math.round(v * f) / f;
}

class EstimatedMetering {
  /**
   * @param {object} device Homey device (duck typed)
   * @param {object} [opts]
   * @param {Array<{id:string,capability?:string,isOn?:Function,loadSetting?:string,defaultLoadW?:number}>} [opts.channels]
   *        Channels (gangs, sockets...). Default: onoff + onoff.gang2..N / onoff.N present on the device.
   * @param {Function} [opts.poll] optional async hook called at each tick (e.g. read real clusters)
   * @param {Function} [opts.now] clock (tests)
   */
  constructor(device, opts = {}) {
    this.device = device;
    this.opts = Object.assign({}, DEFAULTS, opts);
    this.now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    this.channels = Array.isArray(opts.channels) && opts.channels.length ? opts.channels : this._defaultChannels();
    this.realActive = false;
    this.zeroStreak = 0;
    this.estimating = false;
    this.realMeterSeen = false;
    this.lastTick = null;
    this.lastPowerW = 0;
    this.lastPersist = 0;
    this.kwh = 0;
    this.timer = null;
    this.titles = {};
    this._loaded = false;
  }

  _defaultChannels() {
    const d = this.device;
    const out = [];
    const caps = (() => { try { return d.getCapabilities?.() || []; } catch (_e) { return []; } })();
    if (caps.includes('onoff')) { out.push({ id: 'gang1', capability: 'onoff' }); }
    for (const c of caps) {
      const m = /^onoff\.(?:gang)?(\d+)$/.exec(c);
      if (m) { out.push({ id: 'gang' + m[1], capability: c }); }
    }
    if (!out.length) { out.push({ id: 'gang1', capability: 'onoff' }); }
    return out;
  }

  _setting(key) {
    try { return this.device.getSetting?.(key); } catch (_e) { return undefined; }
  }

  isEnabled() {
    return this._setting(this.opts.enableSetting) !== false;
  }

  channelLoadW(ch) {
    const key = ch.loadSetting || (this.opts.loadSettingPrefix + ch.id);
    const v = toNum(this._setting(key));
    if (v !== null && v >= 0) { return v; }
    const d = toNum(ch.defaultLoadW);
    return d !== null && d >= 0 ? d : this.opts.defaultLoadW;
  }

  channelOn(ch) {
    try {
      if (typeof ch.isOn === 'function') { return ch.isOn(this.device) === true; }
      return this.device.getCapabilityValue?.(ch.capability || 'onoff') === true;
    } catch (_e) { return false; }
  }

  anyOn() {
    return this.channels.some((ch) => this.channelOn(ch));
  }

  estimatedPowerW() {
    let p = 0;
    for (const ch of this.channels) { if (this.channelOn(ch)) { p += this.channelLoadW(ch); } }
    return p;
  }

  nominalVoltage() {
    const v = toNum(this._setting(this.opts.voltageSetting));
    return v !== null && v > 0 ? v : this.opts.defaultVoltage;
  }

  async load() {
    if (this._loaded) { return; }
    this._loaded = true;
    try {
      const saved = toNum(await this.device.getStoreValue?.(this.opts.storeKey));
      if (saved !== null && saved >= 0) { this.kwh = saved; }
    } catch (_e) { /* soft */ }
  }

  /**
   * Integrate estimated energy since the previous integration point, using the power that was
   * estimated THEN (lastPowerW), so a channel change integrates the interval before the change
   * with the old loads.
   */
  integrate(now = this.now()) {
    if (this.lastTick !== null && now > this.lastTick) {
      const ms = Math.min(now - this.lastTick, this.opts.maxGapMs);
      this.kwh += (this.lastPowerW * ms) / 3600000 / 1000;
    }
    this.lastTick = now;
    this.lastPowerW = this.isEnabled() ? this.estimatedPowerW() : 0;
  }

  async persist(force = false) {
    const now = this.now();
    if (!force && now - this.lastPersist < this.opts.persistEveryMs) { return false; }
    this.lastPersist = now;
    try {
      await this.device.setStoreValue?.(this.opts.storeKey, round(this.kwh, 6));
      return true;
    } catch (_e) { return false; }
  }

  async _set(cap, value, source) {
    const d = this.device;
    if (typeof d.hasCapability === 'function' && !d.hasCapability(cap)) { return; }
    try {
      if (typeof d.safeSetCapabilityValue === 'function') {
        await d.safeSetCapabilityValue(cap, value, { source, origin: source });
      } else if (typeof d.setCapabilityValue === 'function') {
        await d.setCapabilityValue(cap, value);
      }
    } catch (_e) { /* soft */ }
  }

  async _mark(cap, est) {
    const d = this.device;
    if (typeof d.setCapabilityOptions !== 'function') { return; }
    if (typeof d.hasCapability === 'function' && !d.hasCapability(cap)) { return; }
    try {
      let cur = {};
      try { cur = d.getCapabilityOptions?.(cap) || {}; } catch (_e) { cur = {}; }
      const title = cur.title;
      if (est) {
        if (this.titles[cap] === undefined) { this.titles[cap] = title === undefined ? null : title; }
        const base = this.titles[cap];
        if (!base || typeof base !== 'object') { return; } // default titles stay; provenance + log mark it
        const next = {};
        for (const [k, v] of Object.entries(base)) {
          next[k] = String(v).endsWith(EST_SUFFIX) ? String(v) : String(v) + EST_SUFFIX;
        }
        if (JSON.stringify(title) !== JSON.stringify(next)) {
          await d.setCapabilityOptions(cap, Object.assign({}, cur, { title: next }));
        }
      } else if (this.titles[cap] !== undefined) {
        const base = this.titles[cap];
        const o = Object.assign({}, cur);
        if (base === null) { delete o.title; } else { o.title = base; }
        await d.setCapabilityOptions(cap, o);
        delete this.titles[cap];
      }
    } catch (_e) { /* cosmetic */ }
  }

  /** Write the estimate to the capabilities (integrates first). */
  async applyEstimate(reason = 'estimate') {
    if (!this.isEnabled()) {
      if (this.estimating) { await this.leaveEstimate(); }
      return false;
    }
    this.integrate();
    const p = this.estimatedPowerW();
    const v = this.nominalVoltage();
    const was = this.estimating;
    this.estimating = true;
    await this._set(CAPS.power, round(p, 1), 'estimated');
    await this._set(CAPS.voltage, v, 'estimated');
    await this._set(CAPS.current, round(p / v, 3), 'calculated');
    if (!this.realMeterSeen) { await this._set(CAPS.energy, round(this.kwh, 3), 'calculated'); }
    for (const c of Object.values(CAPS)) { await this._mark(c, true); }
    if (!was) {
      this.device.log?.('[EST][EstimatedMetering] estimate active (' + reason + '): P=' + round(p, 1) + 'W V=' + v);
    }
    return true;
  }

  async leaveEstimate() {
    if (!this.estimating) { return; }
    this.estimating = false;
    for (const c of Object.values(CAPS)) { await this._mark(c, false); }
    this.device.log?.('[EstimatedMetering] real readings back - estimate off');
  }

  /**
   * Feed a real reading. Any subset of {power (W), voltage (V), current (A), energy (kWh), absent}.
   * Returns the mode after this sample: 'real' | 'estimated' | 'idle'.
   */
  async reportReal(sample = {}) {
    await this.load();
    const p = toNum(sample.power);
    const on = this.anyOn();

    if (p !== null && p > 0) {
      this.zeroStreak = 0;
      this.realActive = true;
      await this.leaveEstimate();
      await this._set(CAPS.power, round(p, 1), 'zcl');
    } else if (p !== null || sample.absent) {
      // zero or absent
      if (!on) {
        this.zeroStreak = 0;
        if (p !== null && !this.estimating) { await this._set(CAPS.power, 0, 'zcl'); }
      } else {
        this.zeroStreak += 1;
        const need = this.realActive ? this.opts.zeroThreshold : 1;
        if (this.zeroStreak >= need) {
          this.realActive = false;
          await this.applyEstimate(p !== null ? 'zero real power while ON' : 'no real power reading');
        } else if (p !== null && !this.estimating) {
          await this._set(CAPS.power, 0, 'zcl');
        }
      }
    }

    const v = toNum(sample.voltage);
    if (v !== null && v > 0 && !this.estimating) { await this._set(CAPS.voltage, round(v, 1), 'zcl'); }
    const i = toNum(sample.current);
    if (i !== null && !this.estimating && !(i <= 0 && on && !this.realActive)) {
      await this._set(CAPS.current, round(i, 3), 'zcl');
    }
    const e = toNum(sample.energy);
    if (e !== null && e > 0) {
      this.realMeterSeen = true;
      await this._set(CAPS.energy, round(e, 3), 'zcl');
    }

    if (!this.realActive && !this.estimating && this.isEnabled() && !this.anyOn()) {
      // nothing ON and no real data yet: show 0 rather than an empty tile
      await this.applyEstimate('idle');
    }
    return this.realActive ? 'real' : (this.estimating ? 'estimated' : 'idle');
  }

  /** Periodic tick: poll hook (optional), integration, estimate refresh, throttled persist. */
  async tick() {
    if (this.device._destroyed) { return; }
    await this.load();
    if (typeof this.opts.poll === 'function') {
      try { await this.opts.poll(this); } catch (_e) { /* soft */ }
    }
    if (this.realActive) {
      this.lastTick = this.now();
      return;
    }
    if (this.isEnabled()) { await this.applyEstimate('tick'); } else { this.integrate(); }
    await this.persist(false);
  }

  /** Call AFTER a channel changed state, so the estimate follows at once. */
  async onChannelsChanged() {
    if (this.device._destroyed) { return; }
    await this.load();
    if (this.realActive) { return; }
    if (!this.isEnabled()) { this.integrate(); return; }
    await this.applyEstimate('channel changed');
  }

  async start() {
    await this.load();
    this.lastTick = this.now();
    if (!this.realActive && this.isEnabled()) { await this.applyEstimate('startup'); }
    this.stopTimer();
    try {
      const t = require('../utils/safe-timers');
      this.timer = t.safeSetInterval(this.device, () => { this.tick().catch(() => {}); }, this.opts.tickMs);
      this._clear = () => t.safeClearInterval(this.device, this.timer);
    } catch (_e) {
      // WHY (P3068): the only native-timer gateway in lib/ is nativeTimer (memory-hazard ratchet raw-timer); a raw
      // setInterval here was the single new hit of P3591. Same semantics: resolved at call time, unref'd, cleared once.
      const nt = require('../utils/nativeTimer');
      this.timer = nt.nativeSetInterval(() => { this.tick().catch(() => {}); }, this.opts.tickMs);
      if (this.timer && typeof this.timer.unref === 'function') { this.timer.unref(); }
      this._clear = () => nt.nativeClearInterval(this.timer);
    }
    return this;
  }

  stopTimer() {
    if (this.timer) {
      try { if (this._clear) { this._clear(); } } catch (_e) { /* soft */ }
      this.timer = null;
    }
  }

  async stop() {
    this.stopTimer();
    if (!this.realActive) { this.integrate(); }
    await this.persist(true);
  }

  snapshot() {
    return {
      realActive: this.realActive,
      estimating: this.estimating,
      zeroStreak: this.zeroStreak,
      kwh: this.kwh,
      enabled: this.isEnabled(),
    };
  }
}

/**
 * Attach one estimator per device (idempotent). Does not start the timer.
 * @returns {EstimatedMetering}
 */
function attach(device, opts = {}) {
  if (device && device._estimatedMetering instanceof EstimatedMetering) { return device._estimatedMetering; }
  const m = new EstimatedMetering(device, opts);
  try { device._estimatedMetering = m; } catch (_e) { /* frozen */ }
  return m;
}

module.exports = { EstimatedMetering, attach, DEFAULTS, CAPS, EST_SUFFIX };
