'use strict';

/**
 * P3593 - fleet-wide estimated metering fallback (all drivers, all 3 apps).
 *
 * WHY (dlnraja 13/12/2026, t1185u/t1186u): when a driver declares measure_power / measure_voltage /
 * measure_current / meter_power but the device's real readings are absent or stay at 0 while a
 * channel is ON, show an intelligent estimate instead of 0, clearly marked [EST].
 *
 * Same conventions as P3591 lib/metering/EstimatedMetering.js (TS0004 switch_4gang, explicit
 * reportReal feed): settings enable_power_estimation / virtual_voltage / est_load_*, store key
 * estimated_metering_kwh. A device that already has the P3591 estimator (_estimatedMetering) is
 * skipped here, so both never write the same tiles.
 *
 * Wiring: install(device) wraps the INSTANCE setCapabilityValue / safeSetCapabilityValue once
 * (works for TuyaZigbeeDevice, UniversalZigbeeDevice, TuyaLocalDevice, EweLinkLocalDevice and every
 * subclass, whatever override chain they use). Real writes are observed; only a real 0 / negative
 * metering value written WHILE the estimate is active is swallowed (no 0 <-> estimate flicker).
 *
 * Rules:
 *  - real non-zero power always wins immediately (estimate left on the same write);
 *  - hysteresis: zeroThreshold (3) consecutive zero reports / silent ticks while ON before estimating;
 *  - a device that has EVER measured a real non-zero power ("proven" meter) keeps a real 0 W while
 *    ON: on a working meter 0 W means nothing is plugged in, estimating would invent a load;
 *  - all channels OFF -> 0 W (never a fake load); thermostats count as ON only with heating demand;
 *  - battery devices and classes without a known load (sensor, button, lock...) never estimate;
 *  - never adds or removes capabilities; per-device opt-out enable_power_estimation=false.
 *
 * Defaults per class: same table as P3067 data/energy/default-power.json (master), embedded here
 * because stable-v5 / bastien-home do not ship that file.
 */

const POWER = 'measure_power';
const VOLT = 'measure_voltage';
const CURR = 'measure_current';
const ENERGY = 'meter_power';
const METER_CAPS = [POWER, VOLT, CURR, ENERGY];
const STORE_KWH = 'estimated_metering_kwh';
const STORE_PROVEN = 'p3593_real_power_seen';
const STORE_REAL_KWH = 'p3593_real_energy_seen';
const LABEL_SETTING = 'tuya_energy_source';
const LABEL_EST = 'estimated [EST] - Valeurs estimees';

const DEFAULTS = Object.freeze({
  zeroThreshold: 3,
  tickMs: 60 * 1000,
  persistEveryMs: 10 * 60 * 1000,
  maxGapMs: 15 * 60 * 1000,
  realVoltageTtlMs: 60 * 60 * 1000,
  defaultVoltage: 230,
});

// W per channel when ON. Sources: P3067 default-power.json (EU energy label LED ~8 W, unknown relay
// load 40 W, heater 1000 W, kettle 2000 W, fan 30 W, LED strip 12 W/m); wall switch gang 10 W = P3591
// switch_4gang default (LED lighting circuit). null = no estimate (truth over a misleading number).
const DRIVER_RULES = [
  [/led_strip|led_controller|light_strip|rgb_.*strip/, 12, true, 'LED strip ~12 W/m, 1 m assumed'],
  [/dimmer/, 40, true, 'dimmer: unknown load, 40 W conservative, scaled by dim'],
  [/radiator_valve|trv|sensor|siren|scene_panel|presence|heat_pump|button|remote|lock/, null, false, 'battery/unknown load'],
  [/valve|irrigation/, 0.5, false, 'motorised/solenoid valve: holding ~0.5 W (motor only while moving)'],
  [/kettle/, 2000, false, 'kettle 2000 W'],
  [/heater|heating|boiler/, 1000, false, 'heater 1000 W (set the real load)'],
  [/purifier|humidifier/, 25, false, 'purifier/humidifier 15-40 W'],
  [/fan/, 30, false, 'fan 20-40 W'],
  [/usb/, 10, false, 'USB output ~10 W'],
  [/(^|_)ir(_|$)|infrared|blaster/, 1, false, 'IR blaster ~1 W'],
  [/^switch_|wall_switch|light_switch|_gang|relay|module/, 10, false, 'wall switch / relay gang: LED lighting circuit 10 W (P3591)'],
  [/bulb|light|lamp|spot|ceiling/, 8, true, 'LED bulb ~8 W (806 lm), scaled by dim'],
  [/ev_charger|wallbox/, null, false, 'EV charger: 1.4-22 kW, a default would mislead'],
  [/energy_meter|power_meter|clamp|rcbo|breaker|din_rail_meter|heat_meter/, null, false, 'dedicated meter / breaker: its 0 W is the measurement itself'],
  [/plug|socket|outlet|gpo|power_strip|charger/, 40, false, 'socket: unknown load, 40 W conservative'],
];
const CLASS_RULES = {
  light: [8, true], socket: [40, false], fan: [30, false], heater: [1000, false], thermostat: [1000, false],
  kettle: [2000, false], other: [40, false], speaker: [5, false], camera: [3, false],
};

function num(v) {
  if (v === null || v === undefined || v === '') { return null; }
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function round(v, d) { const f = Math.pow(10, d); return Math.round(v * f) / f; }

// P3607: parse compact est_cfg setting ("on=40,idle=0,imin=0.02,vmin=50,vmax=300,wmax=4000,pf=1,est=1,calc=1")
const EST_CFG_KEYS = new Set(['on', 'idle', 'imin', 'vmin', 'vmax', 'wmax', 'pf', 'est', 'calc']);
function parseEstCfg(raw) {
  const out = {};
  if (typeof raw !== 'string' || !raw.trim()) { return out; }
  for (const part of raw.split(',')) {
    const eq = part.indexOf('=');
    if (eq <= 0) { continue; }
    const k = part.slice(0, eq).trim().toLowerCase();
    if (!EST_CFG_KEYS.has(k)) { continue; }
    const n = num(part.slice(eq + 1).trim());
    if (n !== null) { out[k] = n; }
  }
  return out;
}

// P3607: compute real W = V x A (x pf) when activePower stays 0/absent while V and A exist
function computeCalculatedPower(voltage, current, powerFactor, limits = {}) {
  const v = num(voltage);
  const i = num(current);
  if (v === null || i === null) { return null; }
  const imin = num(limits.imin) ?? 0.02;
  const vmin = num(limits.vmin) ?? 50;
  const vmax = num(limits.vmax) ?? 300;
  const wmax = num(limits.wmax) ?? 4000;
  if (v < vmin || v > vmax || i < imin) { return null; }
  const pfRaw = num(powerFactor);
  const pf = pfRaw !== null && pfRaw > 0 && pfRaw <= 1 ? pfRaw : 1;
  const w = Math.round(v * i * pf * 10) / 10;
  return w > 0 && w <= wmax ? w : null;
}

/** Pure: default per-channel load for a driver id / class. -> { w: number|null, dim: boolean, why } */
function defaultLoad(driverId, deviceClass) {
  const id = String(driverId || '').toLowerCase();
  for (const [re, w, dim, why] of DRIVER_RULES) { if (re.test(id)) { return { w, dim, why }; } }
  const c = CLASS_RULES[String(deviceClass || 'other')];
  if (c) { return { w: c[0], dim: c[1], why: 'class ' + deviceClass }; }
  return { w: null, dim: false, why: 'no known load for class ' + deviceClass };
}

/** Pure: switchable channels of a capability list (onoff, onoff.gangN, onoff.N, onoff.lN, onoff.socketN...). */
const NON_LOAD = /backlight|child|lock|led|indicator|light_mode|relay_status|power_on|countdown|buzzer|alarm|eco|boost|window|frost|calibrat/i;
function channelsOf(caps) {
  const out = [];
  for (const c of caps || []) {
    if (c === 'onoff') { out.push({ cap: c, dim: 'dim' }); continue; }
    const m = /^onoff\.(.+)$/.exec(String(c));
    if (m && !NON_LOAD.test(m[1])) {
      const dimCap = (caps || []).includes('dim.' + m[1]) ? 'dim.' + m[1] : null;
      out.push({ cap: c, dim: dimCap });
    }
  }
  return out;
}

class FleetEstimatedMetering {
  constructor(device, opts = {}) {
    this.device = device;
    this.opts = Object.assign({}, DEFAULTS, opts);
    this.now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    this.estimating = false;
    this.realActive = false;
    this.zeroStreak = 0;
    this.realSinceTick = false;
    this.realVoltage = null;
    this.realVoltageAt = 0;
    this.realCurrent = null;
    this.realCurrentAt = 0;
    this.kwh = 0;
    this.lastIntegrate = null;
    this.lastPowerW = 0;
    this.lastPersist = 0;
    this.own = new Map();
    this.depth = new Map();
    this.timer = null;
    this.proven = false;
    this.realKwhSeen = false;
    this._loaded = false;
  }

  _caps() { try { return this.device.getCapabilities?.() || []; } catch (_e) { return []; } }
  _has(c) { try { return this.device.hasCapability?.(c) === true; } catch (_e) { return false; } }
  _val(c) { try { return this.device.getCapabilityValue?.(c); } catch (_e) { return undefined; } }
  _setting(k) { try { return this.device.getSetting?.(k); } catch (_e) { return undefined; } }
  _store(k) { try { return this.device.getStoreValue?.(k); } catch (_e) { return undefined; } }
  _driverId() { try { return this.device.driver?.id || this.device.driver?.manifest?.id || ''; } catch (_e) { return ''; } }
  _class() { try { return this.device.getClass?.() || this.device.driver?.manifest?.class || 'other'; } catch (_e) { return 'other'; } }

  /** Device eligible at all: declares a metering cap, has a switchable channel, mains, known load. */
  eligible() {
    const caps = this._caps();
    if (!METER_CAPS.some((c) => caps.includes(c))) { return false; }
    if (!channelsOf(caps).length) { return false; }
    if (caps.includes('measure_battery') || this.device.mainsPowered === false) { return false; }
    return defaultLoad(this._driverId(), this._class()).w !== null;
  }

  _estCfg() {
    return parseEstCfg(this._setting('est_cfg'));
  }

  isEnabled() {
    if (this._setting('enable_power_estimation') === false) { return false; }
    const cfg = this._estCfg();
    if (cfg.est === 0) { return false; }
    const l = num(this._setting('est_load_w'));
    return !(l !== null && l < 0); // est_load_w = -1 : estimation off (compact master setting)
  }

  load() {
    if (this._loaded) { return; }
    this._loaded = true;
    const k = num(this._store(STORE_KWH));
    if (k !== null && k >= 0) { this.kwh = k; }
    this.proven = this._store(STORE_PROVEN) === true;
    this.realKwhSeen = this._store(STORE_REAL_KWH) === true;
  }

  _thermostatDemand() {
    const cls = this._class();
    if (cls !== 'thermostat' && cls !== 'heater') { return true; }
    const t = num(this._val('measure_temperature'));
    const sp = num(this._val('target_temperature'));
    if (t === null || sp === null) { return true; }
    return sp - t > 0.2; // heating_only curve (P3067): heats only below the setpoint
  }

  channelLoadW(index) {
    const own = num(this._setting('est_load_gang' + (index + 1)));
    if (own !== null && own >= 0) { return own; }
    const all = num(this._setting('est_load_w'));
    if (all !== null && all > 0) { return all; }
    const cfg = this._estCfg();
    if (typeof cfg.on === 'number' && cfg.on >= 0) { return cfg.on; }
    const d = defaultLoad(this._driverId(), this._class());
    return d.w || 0;
  }

  /** Pure-ish: estimated W from the current channel states (dimmer scaled). */
  estimatedPowerW() {
    const cfg = this._estCfg();
    if (!this._thermostatDemand()) { return typeof cfg.idle === 'number' && cfg.idle >= 0 ? cfg.idle : 0; }
    const dimScale = defaultLoad(this._driverId(), this._class()).dim;
    let p = 0;
    let any = false;
    channelsOf(this._caps()).forEach((ch, i) => {
      if (this._val(ch.cap) !== true) { return; }
      any = true;
      let w = this.channelLoadW(i);
      if (dimScale && ch.dim) {
        const d = num(this._val(ch.dim));
        if (d !== null) { w *= Math.min(1, Math.max(0, d)); }
      }
      p += w;
    });
    if (!any && typeof cfg.idle === 'number' && cfg.idle > 0) { return cfg.idle; }
    return p;
  }

  anyOn() { return channelsOf(this._caps()).some((ch) => this._val(ch.cap) === true); }

  voltage() {
    if (this.realVoltage !== null && this.now() - this.realVoltageAt < this.opts.realVoltageTtlMs) { return this.realVoltage; }
    const v = num(this._setting('virtual_voltage'));
    return v !== null && v > 0 ? v : this.opts.defaultVoltage;
  }

  integrate(now = this.now()) {
    if (this.lastIntegrate !== null && now > this.lastIntegrate && this.estimating) {
      const ms = Math.min(now - this.lastIntegrate, this.opts.maxGapMs);
      this.kwh += (this.lastPowerW * ms) / 3.6e9;
    }
    this.lastIntegrate = now;
    const calcInt = this.anyOn() ? this._calculatedPowerW() : null;
    const activeW = calcInt !== null ? calcInt : this.estimatedPowerW();
    this.lastPowerW = this.estimating ? activeW : 0;
  }

  async _persist(force) {
    const now = this.now();
    if (!force && now - this.lastPersist < this.opts.persistEveryMs) { return; }
    this.lastPersist = now;
    try { await this.device.setStoreValue?.(STORE_KWH, round(this.kwh, 6)); } catch (_e) { /* soft */ }
  }

  async _write(cap, value) {
    if (!this._has(cap)) { return; }
    this.own.set(cap, value);
    try {
      const d = this.device;
      const fn = d.__p3593Orig && (d.__p3593Orig.safe || d.__p3593Orig.set);
      if (fn) { await fn(cap, value, { source: 'estimated', origin: 'estimated' }); }
    } catch (_e) { /* soft */ } finally { this.own.delete(cap); }
  }

  async _label(est) {
    const d = this.device;
    try {
      if (d.getSetting?.(LABEL_SETTING) === undefined || typeof d.setSettings !== 'function') { return; }
      const want = est ? LABEL_EST : 'measured';
      if (d.getSetting(LABEL_SETTING) !== want) { await d.setSettings({ [LABEL_SETTING]: want }); }
    } catch (_e) { /* label only */ }
  }

  _isSinglePhaseMeter() {
    const id = String(this._driverId() || '').toLowerCase();
    if (/3phase|three_phase|bidirectional/.test(id)) { return false; }
    return !this._has('measure_power.phase_b') && !this._has('measure_power.phase_c');
  }

  _calculatedPowerW() {
    if (!this._isSinglePhaseMeter()) { return null; }
    const cfg = this._estCfg();
    if (cfg.calc === 0) { return null; }
    const vCap = num(this._val(VOLT));
    let v = null;
    if (vCap !== null && vCap > 0) { v = vCap; }
    else if (this.realVoltage !== null && this.now() - this.realVoltageAt < this.opts.realVoltageTtlMs) { v = this.realVoltage; }
    const iCap = num(this._val(CURR));
    let i = null;
    if (iCap !== null && iCap > 0) { i = iCap; }
    else if (this.realCurrent !== null && this.now() - this.realCurrentAt < this.opts.realVoltageTtlMs) { i = this.realCurrent; }
    const pfSetting = num(this._setting('power_factor'));
    let pf = pfSetting;
    if (pf === null) { pf = cfg.pf !== undefined ? cfg.pf : num(this._setting('est_pf')); }
    return computeCalculatedPower(v, i, pf, cfg);
  }

  async applyEstimate(reason) {
    if (!this.isEnabled()) { return this.leave('disabled'); }
    const was = this.estimating;
    this.estimating = true;
    this.integrate();
    const calcW = this.anyOn() ? this._calculatedPowerW() : null;
    const p = calcW !== null ? calcW : round(this.estimatedPowerW(), 1);
    const v = this.voltage();
    await this._write(POWER, p);
    if (this.realVoltage === null) { await this._write(VOLT, v); }
    if (calcW === null && this.realCurrent === null) {
      await this._write(CURR, round(p / v, 3));
    }
    if (!this.realKwhSeen) { await this._write(ENERGY, round(this.kwh, 3)); }
    if (!was) {
      const tag = calcW !== null ? '[EST][P3607] calculated V x A' : '[EST][P3593] estimate ON';
      this.device.log?.(tag + ' (' + reason + '): P=' + p + 'W V=' + v + ' I=' + round(p / v, 3) + 'A');
      await this._label(true);
    }
    await this._persist(false);
    return true;
  }

  async leave(reason) {
    if (!this.estimating) { return false; }
    this.integrate();
    this.estimating = false;
    this.lastPowerW = 0;
    this.device.log?.('[EST][P3593] estimate OFF (' + reason + ')');
    await this._label(false);
    await this._persist(true);
    return false;
  }

  /**
   * Observe a REAL write. Returns true when the write must be swallowed (real 0 under an active
   * estimate), false to let it through unchanged.
   */
  observe(cap, value) {
    if (this.device._estimatedMetering) { return false; } // P3591 owns it
    this.load();
    const v = num(value);
    if (v === null) { return false; }
    if (cap === VOLT) {
      if (v > 0) { this.realVoltage = v; this.realVoltageAt = this.now(); }
      return false;
    }
    if (cap === ENERGY) {
      if (v > 0 && !this.realKwhSeen) {
        this.realKwhSeen = true;
        Promise.resolve(this.device.setStoreValue?.(STORE_REAL_KWH, true)).catch(() => {});
      }
      return this.estimating && v <= 0 && !this.realKwhSeen;
    }
    if (cap === CURR) {
      if (v > 0) { this.realCurrent = v; this.realCurrentAt = this.now(); }
      return this.estimating && v <= 0;
    }
    if (cap !== POWER) { return false; }
    this.realSinceTick = true;
    if (v > 0) {
      this.zeroStreak = 0;
      this.realActive = true;
      if (!this.proven) {
        this.proven = true;
        Promise.resolve(this.device.setStoreValue?.(STORE_PROVEN, true)).catch(() => {});
      }
      if (this.estimating) { this.leave('real ' + v + ' W').catch(() => {}); }
      return false;
    }
    // zero (or negative) real power
    if (!this.anyOn()) {
      this.zeroStreak = 0;
      if (this.estimating) { this.leave('all channels OFF').catch(() => {}); }
      return false;
    }
    if (this.proven || !this.isEnabled()) { this.zeroStreak = 0; return false; }
    this.zeroStreak += 1;
    if (this.estimating) { return true; }
    if (this.zeroStreak >= this.opts.zeroThreshold) {
      this.realActive = false;
      this.applyEstimate('real 0 W x' + this.zeroStreak + ' while ON').catch(() => {});
      return true;
    }
    return false;
  }

  /** Channel (onoff / dim) changed: follow at once when estimating, leave when all OFF. */
  async onChannelsChanged() {
    if (this.device._destroyed) { return; }
    this.load();
    if (!this.estimating) { return; }
    if (!this.isEnabled()) { await this.leave('disabled'); return; }
    await this.applyEstimate('channel changed');
    if (!this.anyOn()) { this.zeroStreak = 0; }
  }

  /** Periodic tick: a silent tick while ON counts as an absent reading (same hysteresis). */
  async tick() {
    if (this.device._destroyed) { this.stop(false); return; }
    if (this.device._estimatedMetering) { this.stop(false); await this.leave('P3591 estimator attached'); return; }
    this.load();
    const silent = !this.realSinceTick;
    this.realSinceTick = false;
    if (!this.isEnabled()) { await this.leave('disabled'); return; }
    if (this.estimating) { await this.applyEstimate('tick'); return; }
    if (!silent || this.proven || !this.anyOn()) { if (!this.anyOn()) { this.zeroStreak = 0; } return; }
    this.zeroStreak += 1;
    if (this.zeroStreak >= this.opts.zeroThreshold) { await this.applyEstimate('no real reading x' + this.zeroStreak + ' while ON'); }
  }

  start() {
    this.load();
    this.lastIntegrate = this.now();
    this.stop(false);
    const h = this.device.homey;
    const si = h && typeof h.setInterval === 'function' ? h.setInterval.bind(h) : setInterval;
    this._ci = h && typeof h.clearInterval === 'function' ? h.clearInterval.bind(h) : clearInterval;
    this.timer = si(() => { this.tick().catch(() => {}); }, this.opts.tickMs);
    if (this.timer && typeof this.timer.unref === 'function') { this.timer.unref(); }
    return this;
  }

  stop(persist = true) {
    if (this.timer) { try { (this._ci || clearInterval)(this.timer); } catch (_e) { /* soft */ } this.timer = null; }
    if (persist && this.estimating) { this.integrate(); this._persist(true).catch(() => {}); }
  }

  snapshot() {
    return { estimating: this.estimating, realActive: this.realActive, zeroStreak: this.zeroStreak, proven: this.proven, kwh: round(this.kwh, 4), enabled: this.isEnabled() };
  }
}

function _wrap(device, m, name) {
  const orig = device[name];
  if (typeof orig !== 'function') { return null; }
  const bound = orig.bind(device);
  device[name] = async function p3593Wrapped(cap, value, meta) {
    const c = String(cap || '');
    const isMeter = METER_CAPS.includes(c);
    const isChannel = /^(onoff|dim)(\.|$)/.test(c);
    if (!isMeter && !isChannel) { return bound(cap, value, meta); }
    const depth = m.depth.get(c) || 0;
    if (depth > 0 || (m.own.has(c) && m.own.get(c) === value)) { return bound(cap, value, meta); }
    m.depth.set(c, depth + 1);
    try {
      if (isMeter && m.observe(c, value)) { return true; }
      const r = await bound(cap, value, meta);
      if (isChannel) { m.onChannelsChanged().catch(() => {}); }
      return r;
    } finally {
      const d = (m.depth.get(c) || 1) - 1;
      if (d <= 0) { m.depth.delete(c); } else { m.depth.set(c, d); }
    }
  };
  return bound;
}

/**
 * Install on a device (idempotent). Returns the estimator, or null when not eligible / already
 * served by the P3591 estimator.
 */
function install(device, opts = {}) {
  try {
    if (!device || device.__p3593Fleet) { return device ? device.__p3593Fleet || null : null; }
    if (device._estimatedMetering) { return null; } // P3591 TS0004 estimator owns this device
    const m = new FleetEstimatedMetering(device, opts);
    if (!m.eligible()) { return null; }
    device.__p3593Orig = {};
    device.__p3593Orig.safe = _wrap(device, m, 'safeSetCapabilityValue');
    device.__p3593Orig.set = _wrap(device, m, 'setCapabilityValue');
    device.__p3593Fleet = m;
    if (opts.noTimer !== true) { m.start(); }
    return m;
  } catch (_e) { return null; }
}

function uninstall(device) {
  try { const m = device && device.__p3593Fleet; if (m) { m.stop(true); } } catch (_e) { /* soft */ }
}

/** Deferred install (capabilities and the P3591 estimator are settled after init). */
function installLater(device, ms = 30000) {
  try {
    const h = device && device.homey;
    const st = h && typeof h.setTimeout === 'function' ? h.setTimeout.bind(h) : setTimeout;
    const t = st(() => { if (!device._destroyed) { install(device); } }, ms);
    if (t && typeof t.unref === 'function') { t.unref(); }
    return true;
  } catch (_e) { return false; }
}

/**
 * P3593b: drivers that extend the bare ZigBeeDevice (e.g. P3594 pilot_wire_nodon) never reach the 4 hooked
 * roots. Wrap ZigBeeDevice.prototype.onInit once (app.js, app load): ZigBeeDevice.onInit always calls the
 * subclass onNodeInit, so every ZigBee subclass is covered. install() is idempotent, so devices already
 * installed by a root hook are untouched.
 */
function installZigBeePrototypeHook() {
  try {
    const { ZigBeeDevice } = require('homey-zigbeedriver');
    const proto = ZigBeeDevice && ZigBeeDevice.prototype;
    if (!proto || typeof proto.onInit !== 'function' || proto.__p3593Hooked) { return false; }
    const orig = proto.onInit;
    proto.onInit = async function p3593OnInit(...args) {
      try { installLater(this); } catch (_e) { /* optional */ }
      return orig.apply(this, args);
    };
    Object.defineProperty(proto, '__p3593Hooked', { value: true, enumerable: false });
    return true;
  } catch (_e) { return false; }
}

/** Estimate currently active on this device (used by DeviceTelemetryEstimator to stand back). */
function isEstimating(device) {
  try { return !!(device && device.__p3593Fleet && device.__p3593Fleet.estimating); } catch (_e) { return false; }
}

module.exports = { FleetEstimatedMetering, computeCalculatedPower, parseEstCfg, install, installLater, installZigBeePrototypeHook, uninstall, isEstimating, defaultLoad, channelsOf, DEFAULTS, METER_CAPS, LABEL_EST };
