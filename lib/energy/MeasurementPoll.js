'use strict';

/**
 * MeasurementPoll - P3595 (issue #559, _TZ3210_w0qqde0g / TS011F, Haozee HT-SP-ZB-01).
 *
 * WHY: the plug's attribute reporting is configured (activePower / rmsCurrent / rmsVoltage min 5 s, max 900 s)
 * but the firmware does not honour it reliably: current arrives minutes late and activePower can stay 0 for hours.
 * Z2M polls such Tuya plugs with tuya.modernExtend.electricityMeasurementPoll (haElectricalMeasurement
 * rmsVoltage + rmsCurrent + activePower, option measurement_poll_interval, default 60 s, zhc lib/tuya.ts);
 * deCONZ's DDF for this couple adds a 360 s read fallback (_TZ3000_TS011F_smart_plug.json) and Z2S (SUPLA) documents
 * a per-channel "refresh (s)" for Tuya plugs that ignore reporting. This is the same idea for Homey.
 *
 * One chained timer per device (no setInterval, no arrays that grow):
 *  - setting measurement_poll_interval (seconds, default 60, 0 = off, 1..9 -> 10, max 3600);
 *  - read order voltage, current, power so the V x A fallback sees fresh inputs (ZclScaleAuthority);
 *  - kick() = one extra poll ~2 s after an on/off command or report (power / current settle right after);
 *  - while OFF the cadence is 5x slower (never below 5 min); failures back off x2 per failure up to 10 min;
 *  - the timer handle is kept on the device (_p3595Timer) so the P3065 owned-timer sweep also catches it;
 *  - the metering counter is read at most every 5 min (it reports itself, min 60 s / max 300 s).
 */

const { clampPollSeconds } = require('./PowerFromCurrent');
const nativeTimer = require('../utils/nativeTimer');

const ATTR_ORDER = ['rmsVoltage', 'rmsCurrent', 'activePower'];
const CAP_OF = { activePower: 'measure_power', rmsVoltage: 'measure_voltage', rmsCurrent: 'measure_current' };
const FIRST_POLL_MS = 15 * 1000;
const KICK_MS = 2 * 1000;
const READ_TIMEOUT_MS = 20 * 1000;
const METER_EVERY_MS = 5 * 60 * 1000;
const MAX_BACKOFF_MS = 10 * 60 * 1000;

function withTimeout(promise, ms) {
  // WHY (P2416 CI bare-timer gate + P3068 raw-timer ratchet): module-level helper with no device/homey, so it goes
  // through the audited native gateway lib/utils/nativeTimer (resolved at call time, same semantics as setTimeout).
  let t;
  const guard = new Promise((_, reject) => { t = nativeTimer.nativeSetTimeout(() => reject(new Error('read timeout')), ms); });
  return Promise.race([promise, guard]).finally(() => nativeTimer.nativeClearTimeout(t));
}

/** delay before the next poll: base, x5 while OFF (>= 5 min), x2 per failure after the 2nd (cap 10 min) */
function nextDelayMs(baseSec, { on = true, fails = 0 } = {}) {
  let ms = baseSec * 1000;
  if (on === false) { ms = Math.max(ms * 5, 5 * 60 * 1000); }
  if (fails >= 3) { ms = Math.min(Math.max(ms, MAX_BACKOFF_MS), ms * Math.pow(2, fails - 2)); }
  return ms;
}

class MeasurementPoll {
  constructor(device, opts = {}) {
    this.device = device;
    this.now = opts.now || (() => Date.now());
    this.timers = opts.timers || (device && device.homey) || { setTimeout, clearTimeout };
    this.timer = null;
    this.stopped = false;
    this.busy = false;
    this.fails = 0;
    this.warned = 0;
    this.lastMeterAt = 0;
    this.sec = 60;
    this.dueAt = 0;
    this.zclNode = null;
  }

  _setting(key, newSettings) {
    if (newSettings && newSettings[key] !== undefined) { return newSettings[key]; }
    try { return this.device.getSetting(key); } catch (_e) { return undefined; }
  }

  _clusters() {
    const eps = (this.zclNode || this.device.zclNode || {}).endpoints || {};
    const c = (eps[1] || {}).clusters || {};
    return {
      elec: c.haElectricalMeasurement || c.electricalMeasurement || c[0x0B04] || null,
      meter: c.seMetering || c.metering || c[0x0702] || null,
    };
  }

  _log(msg) { try { this.device.log('[POLL][P3595] ' + msg); } catch (_e) { /* soft */ } }

  start(zclNode, newSettings) {
    this.zclNode = zclNode || this.zclNode;
    this.stopped = false;
    this.sec = clampPollSeconds(this._setting('measurement_poll_interval', newSettings), 60);
    this._syncAuthority();
    this._clear();
    if (this.sec === 0) { this._log('off (measurement_poll_interval = 0), relying on device reports'); return false; }
    this._schedule(FIRST_POLL_MS);
    this._log('started, every ' + this.sec + ' s (0 = off)');
    return true;
  }

  reconfigure(newSettings) { return this.start(this.zclNode, newSettings); }

  stop() {
    this.stopped = true;
    this._clear();
  }

  _clear() {
    if (this.timer) {
      try { this.timers.clearTimeout(this.timer); } catch (_e) { /* soft */ }
      this.timer = null;
    }
    try { if (this.device._p3595Timer) { this.device._p3595Timer = null; } } catch (_e) { /* soft */ }
    this.dueAt = 0;
  }

  _schedule(ms) {
    if (this.stopped || this.sec === 0) { return; }
    this._clear();
    this.dueAt = this.now() + ms;
    this.timer = this.timers.setTimeout(() => { this.timer = null; this._tick().catch(() => {}); }, ms);
    try { this.device._p3595Timer = this.timer; } catch (_e) { /* soft */ }
  }

  /** extra poll soon (on/off command or report); never delays an earlier pending poll */
  kick(ms = KICK_MS) {
    if (this.stopped || this.sec === 0) { return false; }
    if (this.timer && this.dueAt && this.dueAt - this.now() <= ms) { return false; }
    this._schedule(ms);
    return true;
  }

  _syncAuthority() {
    try { const a = this.device._zclAuthority; if (a && typeof a.setPollSeconds === 'function') { a.setPollSeconds(this.sec); } } catch (_e) { /* soft */ }
  }

  _isOn() {
    try { return this.device.getCapabilityValue('onoff') !== false; } catch (_e) { return true; }
  }

  async _tick() {
    if (this.stopped || this.device._destroyed) { return; }
    if (this.busy) { this._schedule(nextDelayMs(this.sec, { on: this._isOn(), fails: this.fails })); return; }
    this.busy = true;
    try {
      let available = true;
      try { available = typeof this.device.getAvailable === 'function' ? this.device.getAvailable() !== false : true; } catch (_e) { available = true; }
      if (available) { await this.pollOnce(); } else { this.fails += 1; }
    } catch (_e) {
      this.fails += 1;
    } finally {
      this.busy = false;
    }
    if (this.stopped || this.device._destroyed) { return; }
    this._schedule(nextDelayMs(this.sec, { on: this._isOn(), fails: this.fails }));
  }

  _warn(where, e) {
    this.warned += 1;
    if (this.warned <= 3) { this._log('WARN ' + where + ': ' + ((e && e.message) || e) + (this.warned === 3 ? ' (further warnings muted)' : '')); }
  }

  /** one read of rmsVoltage + rmsCurrent + activePower; returns true on success */
  async pollOnce() {
    const { elec, meter } = this._clusters();
    const d = this.device;
    this._syncAuthority();
    if (!elec || typeof elec.readAttributes !== 'function') { this.fails += 1; return false; }
    let attrs = null;
    try { attrs = await withTimeout(elec.readAttributes(ATTR_ORDER), READ_TIMEOUT_MS); } catch (e) { this._warn('read electricalMeasurement', e); }
    if (!attrs) { this.fails += 1; return false; }
    this.fails = 0;
    this.apply(attrs);
    if (meter && typeof d._p3294PollMeter === 'function' && this.now() - this.lastMeterAt >= METER_EVERY_MS) {
      this.lastMeterAt = this.now();
      try { await d._p3294PollMeter(meter); } catch (e) { this._warn('read metering', e); }
    }
    return true;
  }

  /** route one attribute map through the scale authority (when present) or the plain divisors */
  apply(attrs) {
    const d = this.device;
    const auth = d._zclAuthority;
    let div = null;
    for (const attr of ATTR_ORDER) {
      const raw = attrs[attr];
      if (raw === undefined || raw === null) { continue; }
      const cap = CAP_OF[attr];
      try {
        d._energyCapReceived = d._energyCapReceived || {};
        d._energyCapReceived[cap] = true;
        if (auth && typeof auth.onReport === 'function') { auth.onReport(attr, raw); continue; }
        if (typeof d.hasCapability === 'function' && !d.hasCapability(cap)) { continue; }
        if (!div) { div = d.zclEnergyDivisors; }
        const n = Number(raw);
        if (!Number.isFinite(n)) { continue; }
        const v = attr === 'activePower' ? Math.max(0, n / div.power) : n / (attr === 'rmsVoltage' ? div.voltage : div.current);
        const p = d.safeSetCapabilityValue(cap, v);
        if (p && typeof p.catch === 'function') { p.catch(() => {}); }
      } catch (e) { this._warn('apply ' + attr, e); }
    }
  }
}

module.exports = { MeasurementPoll, nextDelayMs, ATTR_ORDER, KICK_MS };
