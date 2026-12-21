'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {

const TuyaDpProfileDevice = require('../../lib/devices/TuyaDpProfileDevice');
const { sendEf00DpMaxFallback } = require('../../lib/zigbee/Ef00OnlyInterview');

// DP layout from zigbee-herdsman-converters tuya.ts "ZY-N1" (PR #13332, HACucoo) and
// zha-device-handlers PR #5386 (kgws); own implementation for TS0601 / _TZE204_r6kfl9ta (ZY-N1 / TZ-SC).
// DP1 sound level (dB, raw), DP8 instantaneous noise_status (0 no_noise, 1 noise_normal, 2 noise),
// DP101 debounced noise_state enum: 0 noise, 2 noise_2min, 3 noise_5min count as "noise detected".
// DP12 battery_percentage is meaningless on this USB-powered device and intentionally ignored.
// The firmware only pushes DP1 when DP102 (report_threshold) is not "no_report" or on a dataQuery.
const THRESHOLDS = { '1_db': 0, '3_db': 1, '5_db': 2, '10_db': 3, '20_db': 4, no_report: 5 };
const REPORT_MODES = { collect_noise_floor: 0, realtime: 1, threshold: 2 };
const NUMERIC_SETTINGS = {
  noise_lower_limit: 16,
  collect_time: 18,
  noise_upper_limit: 20,
  noise_hold_time: 22,
  noise_delay: 103,
};
const DP_QUERY_MIN_INTERVAL_MS = 5000;
const NOISE_CAP_MIN_INTERVAL_MS = 5000;
const NOISE_CAP_JUMP_DB = 10;

class SoundSensorTuyaDevice extends TuyaDpProfileDevice {
  get mainsPowered() { return true; }

  profileFor() {
    return {
      capabilities: ['measure_noise', 'alarm_generic'],
      dps: {
        1: { cap: 'measure_noise', kind: 'value', readOnly: true },
        101: { cap: 'alarm_generic', kind: 'inSet', set: [0, 2, 3] },
      },
    };
  }

  // WHY(P3639 / Z2M #13332 & ZHA #5386): ZY-N1/TZ-SC (_TZE204_r6kfl9ta) does not reliably push DP1 (dB)
  // on its own until queried or after report_threshold (DP102) is set. Query on startup and (throttled
  // to 5 s) whenever DP8 or DP101 changes value, without looping on repeated query responses.
  async _querySoundDps(force = false) {
    if (this._destroyed) { return false; }
    const now = Date.now();
    if (!force && this._zyn1LastQueryMs && (now - this._zyn1LastQueryMs) < DP_QUERY_MIN_INTERVAL_MS) {
      return false;
    }
    this._zyn1LastQueryMs = now;
    const mgr = this.tuyaEF00Manager;
    if (!mgr) { return false; }
    if (typeof mgr.requestAllDPs === 'function') {
      return mgr.requestAllDPs({ force }).catch(() => false);
    }
    if (typeof mgr.requestDP === 'function') {
      return mgr.requestDP(1, { force }).catch(() => false);
    }
    return false;
  }

  // WHY(P3658 / diag bc04612a): ZY-N1/TZ-SC pushes changing DP1 (dB) every ~1-2s; writing
  // measure_noise on every frame floods Homey IPC + Insights and triggers CPU Warning Limit crashes.
  // Throttle steady-state updates to >=5s while passing first reading and >=10 dB jumps immediately.
  _shouldThrottleNoiseCap(scalar) {
    if (scalar === null || !Number.isFinite(scalar)) { return false; }
    const now = Date.now();
    const lastVal = this._zyn1LastNoiseVal;
    const isFirst = lastVal === undefined || lastVal === null;
    const isLargeJump = !isFirst && Math.abs(scalar - lastVal) >= NOISE_CAP_JUMP_DB;
    if (!isFirst && !isLargeJump && (now - (this._zyn1LastNoiseMs || 0)) < NOISE_CAP_MIN_INTERVAL_MS) {
      return true;
    }
    this._zyn1LastNoiseMs = now;
    this._zyn1LastNoiseVal = scalar;
    return false;
  }

  _onProfileDP(dp, raw) {
    const dpNum = Number(dp);
    const scalar = Buffer.isBuffer(raw)
      ? raw.length ? raw.readUIntBE(0, Math.min(raw.length, 6)) : null
      : Number(raw);
    if (dpNum === 1 && this._shouldThrottleNoiseCap(scalar)) {
      return;
    }
    if (dpNum === 8 || dpNum === 101) {
      if (!this._zyn1LastState) { this._zyn1LastState = {}; }
      const changed = scalar !== null && Number.isFinite(scalar) && this._zyn1LastState[dpNum] !== scalar;
      if (changed) {
        this._zyn1LastState[dpNum] = scalar;
        this._querySoundDps(false).catch(() => false);
      }
    }
    return super._onProfileDP(dp, raw);
  }

  async onNodeInit({ zclNode }) {
    await super.onNodeInit({ zclNode });
    if (!this.getStoreValue('zyn1_threshold_applied')) {
      const key = this.getSetting('report_threshold') || '3_db';
      const ok = await sendEf00DpMaxFallback(this, 102, THRESHOLDS[key] ?? 1, 'enum').catch(() => false);
      if (ok !== false) { await this.setStoreValue('zyn1_threshold_applied', true).catch(() => false); }
    }
    await this._querySoundDps(true).catch(() => false);
  }

  async onSettings({ oldSettings, newSettings, changedKeys }) {
    if (typeof super.onSettings === 'function') { await super.onSettings({ oldSettings, newSettings, changedKeys }); }
    for (const key of changedKeys || []) {
      if (key === 'report_threshold' && THRESHOLDS[newSettings[key]] !== undefined) {
        await sendEf00DpMaxFallback(this, 102, THRESHOLDS[newSettings[key]], 'enum');
      } else if (key === 'report_mode' && REPORT_MODES[newSettings[key]] !== undefined) {
        await sendEf00DpMaxFallback(this, 13, REPORT_MODES[newSettings[key]], 'enum');
      } else if (NUMERIC_SETTINGS[key]) {
        await sendEf00DpMaxFallback(this, NUMERIC_SETTINGS[key], Math.round(Number(newSettings[key])), 'value');
      } else if (key === 'indicator') {
        await sendEf00DpMaxFallback(this, 23, Boolean(newSettings[key]), 'bool');
      }
    }
  }
}

module.exports = SoundSensorTuyaDevice;
return module.exports;
});
