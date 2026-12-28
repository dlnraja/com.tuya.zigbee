'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {
const TuyaLocalDevice = require('../../lib/tuya-local/TuyaLocalDevice');
const { safeSetTimeout } = require('../../lib/utils/safe-timers');
const FanLightProfile = require('../../lib/tuya-local/FanLightProfile');

// WHY(P3721b / forum 140352 #2388-#2389 @Seba): Tuya ceiling fan lights use 3 common
// DP families (9/10/11, 15/16/17 Calibo/fsd, 20/22/23 switch_led/bright_v2/temp_v2).
const FAN_LIGHT_SWITCH_DPS = Object.freeze([9, 15, 20]);
const FAN_LIGHT_DIM_DPS = Object.freeze([10, 16, 22]);
const FAN_LIGHT_TEMP_DPS = Object.freeze([11, 17, 23]);
const FAN_CCT_LADDERS = Object.freeze([
  ['cool', 'neutral', 'warm'],
  ['cold', 'white', 'warm'],
  ['cw', 'nw', 'ww'],
  ['white', 'mix', 'yellow'],
  ['cool_white', 'natural_white', 'warm_white'],
]);
function cctLadderFor(token) {
  const t = String(token || '').toLowerCase();
  return FAN_CCT_LADDERS.find((l) => l.includes(t)) || null;
}
function cctTokenToHomey(token, ladder) {
  const idx = ladder.indexOf(String(token || '').toLowerCase());
  if (idx < 0 || ladder.length < 2) {return 0.5;}
  return idx / (ladder.length - 1);
}
function homeyToCctToken(val, ladder) {
  const v = Math.max(0, Math.min(1, Number(val)));
  const idx = Math.max(0, Math.min(ladder.length - 1, Math.round(v * (ladder.length - 1))));
  return ladder[idx];
}
class WiFiFanDevice extends TuyaLocalDevice {

  // v9.0.74: This device is mains-powered. Declare it so UnifiedBatteryHandler
  // does not add a false measure_battery capability (fixes false-battery reports).
  get mainsPowered() { return true; }

  _getFanSpeedRange() {
    const min = Number(this.getSetting?.('fan_speed_min'));
    const max = Number(this.getSetting?.('fan_speed_max'));
    const isDefault = min === 0 && max === 100;
    if (Number.isFinite(min) && Number.isFinite(max) && max > min && !isDefault) {
      return { min, max };
    }
    const learned = FanLightProfile.speedRange(this);
    if (learned && Number.isFinite(learned.min) && Number.isFinite(learned.max) && learned.max > learned.min) {
      return { min: learned.min, max: learned.max };
    }
    return { min: 0, max: 100 };
  }

  get dpMappings() {
    return {
      '1':  { capability: 'onoff', writable: true, transform: (v) => !!v, reverseTransform: (v) => !!v },
      '2':  { capability: null },
      '3':  { capability: 'dim', writable: true,
        transform: (v) => {
          const val = Number(v);
          if (!Number.isFinite(val)) {return 0;}
          const { min, max } = this._getFanSpeedRange();
          return Math.max(0, Math.min(1, (val - min) / (max - min)));
        },
        reverseTransform: (v) => {
          const val = Number(v);
          const { min, max } = this._getFanSpeedRange();
          if (!Number.isFinite(val)) {return min;}
          return Math.round(min + (Math.max(0, Math.min(1, val)) * (max - min)));
        } },
      '4':  { capability: null },
      '6':  { capability: null },
      '8':  { capability: null },
      '9':  { capability: 'onoff.light', writable: true, transform: (v) => !!v, reverseTransform: (v) => !!v },
      '10': { capability: null },
      '11': { capability: null },
      '12': { capability: null },
    };
  }

  async onInit() {
    await super.onInit();
    // P3718: pre-P3714 pairings may carry an orphan target_temperature; ack it
    // instead of "Missing Capability Listener" (capability is never removed).
    try {
      // Forum #2389: the leftover slider is relabeled and now controls fan speed.
      await FanLightProfile.migrateLegacySlider(this);
    } catch (_e) {
      try { require('../../lib/utils/OnoffAndSetpointGuard').ensureOrphanSetpointAckListener(this); } catch (_e2) { /* soft */ }
    }
    await FanLightProfile.queueSync(this, null);
    this._fanQuirkState = { lightUserOn: false };
    this._fanLightListeners = new Set();
    this._initFanLightCapabilities();
    this.log('[WIFI-FAN] Ready');
  }

  async _onData(data) {
    if (!this._destroyed && data && data.dps) {
      await FanLightProfile.queueSync(this, data.dps);
    }
    await super._onData(data);
    await this._handleFanLightDps(data && data.dps);
    // WHY(P3721 port): P3721b reads a DP17 value in 101..255 on the 0-255 scale, while
    // the DP15 profile learned by FanLightProfile uses 0-1000 once a value exceeds 100.
    // Re-apply that profile so the learned scale wins for DP15 fans.
    if (!this._destroyed && data && data.dps && this._fanLight && this._fanLight.light === 15
        && typeof data.dps['17'] !== 'string') {
      await FanLightProfile.queueSync(this, data.dps);
      await super._onData(data);
    }
    this._applyFanCourtesyQuirks(data && data.dps);
    await FanLightProfile.mirrorLegacySlider(this, data && data.dps);
  }

  async _setDP(dp, value, opts) {
    const settings = (typeof this.getSettings === 'function' ? this.getSettings() : null) || {};
    const FanCourtesyQuirks = require('../../lib/tuya-local/FanCourtesyQuirks');
    if (Number(dp) === 9 || (Number(dp) === 15 && FanLightProfile.lightDp(this) === 15)) {
      // WHY(#2388): DP15 fans reject or ignore writes to the legacy light DP9.
      dp = FanLightProfile.lightDp(this);
      this._fanQuirkState = FanCourtesyQuirks.markUserLight(this._fanQuirkState, !!value);
    }
    if (Number(dp) === 1 && value === true && settings.remember_direction_off === true) {
      const plan = FanCourtesyQuirks.planFanOn(this._fanQuirkState, {
        rememberDirection: true,
        fanDp: 1,
        directionDp: 101,
      });
      this._fanQuirkState = plan.state;
      if (plan.dps['101'] != null && typeof this._setMultipleDPs === 'function') {
        await this._setMultipleDPs(plan.dps);
        return;
      }
    }
    if (Number(dp) === 3 && typeof value === 'number' && (settings.speed_as_text === true || FanLightProfile.speedAsText(this))) {
      value = FanCourtesyQuirks.coerceSpeed(value, { asText: true });
    }
    return super._setDP(dp, value, opts);
  }

  _applyFanCourtesyQuirks(dps) {
    if (!dps || typeof dps !== 'object') {return;}
    const settings = (typeof this.getSettings === 'function' ? this.getSettings() : null) || {};
    const FanCourtesyQuirks = require('../../lib/tuya-local/FanCourtesyQuirks');
    if (Object.prototype.hasOwnProperty.call(dps, '101')) {
      const dir = FanCourtesyQuirks.coerceDirection(dps['101']);
      if (dir != null) {
        this._fanQuirkState = this._fanQuirkState || {};
        this._fanQuirkState.pendingDirection = dir;
      }
    }
    const fanOff = Object.prototype.hasOwnProperty.call(dps, '1') && dps['1'] === false;
    if (fanOff && settings.keep_light_off_when_fan_off === true) {
      const plan = FanCourtesyQuirks.planFanOff(this._fanQuirkState, { keepLightOff: true, rememberDirection: settings.remember_direction_off === true });
      this._fanQuirkState = plan.state;
      for (const action of plan.actions) {
        safeSetTimeout(this, () => {
          this._setDP(9, false, { capability: 'onoff.light', userAction: false }).catch(() => {});
        }, action.atMs);
      }
    }
    const lightKey = String(FanLightProfile.lightDp(this));
    if (Object.prototype.hasOwnProperty.call(dps, lightKey) && dps[lightKey] === true && FanCourtesyQuirks.shouldOverrideLightOn(this._fanQuirkState)) {
      this._setDP(9, false, { capability: 'onoff.light', userAction: false }).catch(() => {});
    }
  }


  _initFanLightCapabilities() {
    const getS = (k, d) => {
      try { const v = this.getStoreValue?.(k); return v != null ? v : d; } catch (_e) { return d; }
    };
    this._fanLightSwitchDp = Number(getS('fan_light_switch_dp', 0)) || null;
    this._fanLightDimDp = Number(getS('fan_light_dim_dp', 0)) || null;
    this._fanLightDimMax = Number(getS('fan_light_dim_max', 100)) || 100;
    this._fanLightTempDp = Number(getS('fan_light_temp_dp', 0)) || null;
    this._fanLightTempMax = Number(getS('fan_light_temp_max', 100)) || 100;
    this._fanLightTempLadder = getS('fan_light_temp_ladder', null);
    if (typeof this.hasCapability === 'function') {
      if (this.hasCapability('onoff.light')) {
        this._registerFanLightListener('onoff.light', async (v) => {
          await this._setDP(this._fanLightSwitchDp || 9, !!v, { capability: 'onoff.light', userAction: true });
        });
      }
      if (this.hasCapability('dim.light')) {
        this._registerFanLightListener('dim.light', async (v) => {
          const max = this._fanLightDimMax || 100;
          const raw = Math.round(Math.max(0, Math.min(1, Number(v))) * max);
          await this._setDP(this._fanLightDimDp || 10, raw, { capability: 'dim.light', userAction: true });
        });
      }
      if (this.hasCapability('light_temperature')) {
        this._registerFanLightListener('light_temperature', async (v) => {
          await this._writeFanLightTemp(v);
        });
      }
    }
  }

  _registerFanLightListener(cap, writer) {
    if (!this._fanLightListeners) {this._fanLightListeners = new Set();}
    if (this._fanLightListeners.has(cap) || typeof this.registerCapabilityListener !== 'function') {return;}
    try {
      this.registerCapabilityListener(cap, writer);
      this._fanLightListeners.add(cap);
    } catch (e) {
      if (/already been registered/i.test(String(e && e.message))) {
        this._fanLightListeners.add(cap);
      }
    }
  }

  async _ensureFanLightCapability(cap, writer, titleObj) {
    if (typeof this.hasCapability === 'function' && !this.hasCapability(cap)) {
      if (typeof this.addCapability === 'function') {
        try { await this.addCapability(cap); } catch (_e) { return false; }
      }
      if (titleObj && typeof this.setCapabilityOptions === 'function') {
        try { await this.setCapabilityOptions(cap, { title: titleObj }); } catch (_e) { /* cosmetic */ }
      }
    }
    this._registerFanLightListener(cap, writer);
    return true;
  }

  async _writeFanLightTemp(value) {
    const dp = this._fanLightTempDp || 11;
    const v = Math.max(0, Math.min(1, Number(value)));
    if (Array.isArray(this._fanLightTempLadder) && this._fanLightTempLadder.length >= 2) {
      const tok = homeyToCctToken(v, this._fanLightTempLadder);
      return this._setDP(dp, tok, { capability: 'light_temperature', userAction: true });
    }
    const max = this._fanLightTempMax || 100;
    const raw = Math.round((1 - v) * max);
    return this._setDP(dp, raw, { capability: 'light_temperature', userAction: true });
  }

  async _handleFanLightDps(dps) {
    if (!dps || typeof dps !== 'object') {return;}
    const saveStore = (k, val) => {
      try { if (typeof this.setStoreValue === 'function') { Promise.resolve(this.setStoreValue(k, val)).catch(() => {}); } } catch (_e) { /* soft */ }
    };
    // 1. Light switch (boolean only; ignores countdown ints on DP9)
    for (const dp of FAN_LIGHT_SWITCH_DPS) {
      const key = String(dp);
      if (!Object.prototype.hasOwnProperty.call(dps, key)) {continue;}
      if (typeof dps[key] !== 'boolean') {continue;}
      if (this._fanLightSwitchDp !== dp) {
        this._fanLightSwitchDp = dp;
        saveStore('fan_light_switch_dp', dp);
      }
      await this._ensureFanLightCapability('onoff.light', async (v) => {
        await this._setDP(this._fanLightSwitchDp || dp, !!v, { capability: 'onoff.light', userAction: true });
      }, { en: 'Light', fr: 'Lumi\u00e8re', nl: 'Licht', de: 'Licht' });
      if (typeof this._setLocalCapabilityValue === 'function') {
        await this._setLocalCapabilityValue('onoff.light', !!dps[key]).catch(() => {});
      }
      break;
    }
    // 2. Light brightness (10/16/22)
    for (const dp of FAN_LIGHT_DIM_DPS) {
      const key = String(dp);
      if (!Object.prototype.hasOwnProperty.call(dps, key)) {continue;}
      if (dp === 10 && this._fanLightSwitchDp !== 9) {continue;}
      const num = Number(dps[key]);
      if (!Number.isFinite(num) || typeof dps[key] === 'boolean') {continue;}
      const max = num > 100 || dp === 22 ? 1000 : this._fanLightDimMax || 100;
      if (this._fanLightDimDp !== dp || this._fanLightDimMax !== max) {
        this._fanLightDimDp = dp;
        this._fanLightDimMax = max;
        saveStore('fan_light_dim_dp', dp);
        saveStore('fan_light_dim_max', max);
      }
      await this._ensureFanLightCapability('dim.light', async (v) => {
        const raw = Math.round(Math.max(0, Math.min(1, Number(v))) * (this._fanLightDimMax || 100));
        await this._setDP(this._fanLightDimDp || dp, raw, { capability: 'dim.light', userAction: true });
      }, { en: 'Light brightness', fr: 'Luminosit\u00e9 lumi\u00e8re', nl: 'Helderheid licht', de: 'Lichthelligkeit' });
      const pct = Math.max(0, Math.min(1, num / max));
      if (typeof this._setLocalCapabilityValue === 'function') {
        await this._setLocalCapabilityValue('dim.light', pct).catch(() => {});
      }
      break;
    }
    // 3. Light color temperature (11/17/23, numeric or enum CCT)
    for (const dp of FAN_LIGHT_TEMP_DPS) {
      const key = String(dp);
      if (!Object.prototype.hasOwnProperty.call(dps, key)) {continue;}
      if (dp === 11 && this._fanLightSwitchDp !== 9) {continue;}
      const raw = dps[key];
      if (typeof raw === 'boolean') {continue;}
      let homeyVal = null;
      if (typeof raw === 'string' && !Number.isFinite(Number(raw))) {
        const ladder = cctLadderFor(raw);
        if (!ladder) {continue;}
        this._fanLightTempDp = dp;
        this._fanLightTempLadder = ladder;
        saveStore('fan_light_temp_dp', dp);
        saveStore('fan_light_temp_ladder', ladder);
        homeyVal = cctTokenToHomey(raw, ladder);
      } else {
        const num = Number(raw);
        if (!Number.isFinite(num)) {continue;}
        const max = num > 255 ? 1000 : num > 100 ? 255 : dp === 23 ? 1000 : this._fanLightTempMax || 100;
        this._fanLightTempDp = dp;
        this._fanLightTempMax = max;
        this._fanLightTempLadder = null;
        saveStore('fan_light_temp_dp', dp);
        saveStore('fan_light_temp_max', max);
        saveStore('fan_light_temp_ladder', null);
        homeyVal = Math.max(0, Math.min(1, 1 - (num / max)));
      }
      await this._ensureFanLightCapability('light_temperature', async (v) => {
        await this._writeFanLightTemp(v);
      });
      if (typeof this._setLocalCapabilityValue === 'function') {
        await this._setLocalCapabilityValue('light_temperature', homeyVal).catch(() => {});
      }
      break;
    }
  }
  async onDeleted() {
    if (this._destroyed) {return;}
    this._destroyed = true;
    this.log('Device deleted, cleaning up');
    await super.onDeleted();
  }
}

module.exports = WiFiFanDevice;
return module.exports;
});
