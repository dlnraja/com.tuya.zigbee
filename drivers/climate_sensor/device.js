'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {

const UnifiedSensorBase = require('../../lib/devices/UnifiedSensorBase');
const { ClimateInference, BatteryInference } = require('../../lib/IntelligentSensorInference');
const { containsCI } = require('../../lib/utils/CaseInsensitiveMatcher');
const { scaleHumidity } = require('../../lib/utils/scaleHumidity');
const { signed16Tenths } = require('../../lib/tuya/SignedTemperature');

const BATTERY_STATE_ENUM = { 0: 10, 1: 50, 2: 100 };

/**
 * Climate Sensor Device - v8.0.0 MODERNIZED + P2631 Bastien eWeLink TH
 * High-precision temperature and humidity tracking with psychrometric validation.
 */
class ClimateSensorDevice extends UnifiedSensorBase {

  /**
   * WHY(P2631): Bastien eWeLink CK-TLSR8656-SS5-01(7014) is ZCL TH only
   * (clusters 0/1/3/4/32/1026/1029/FC11) - never EF00 TX, never phantom button.
   */
  getDeviceProfile() {
    const base = (typeof super.getDeviceProfile === 'function' && super.getDeviceProfile()) || {};
    let mfr = '';
    let pid = '';
    try {
      mfr = this._manufacturerName?.() || this.getSetting?.('zb_manufacturer_name') || '';
      pid = this.getSetting?.('zb_model_id') || this.getData?.()?.productId || '';
    } catch (_e) { /* soft */ }
    const eweTh = /ewelink/i.test(String(mfr)) || /CK-TLSR8656-SS5-0[12]\(7014\)/i.test(String(pid));
    // WHY(P3178 / ZHA #2694, #4260): exact couple _TZE204_upagmta9|TS0601 (ZTH05) drains a fresh battery
    // in 12-24 h when the host polls/binds ZCL PowerConfiguration instead of using the Tuya DP stream.
    // Battery stays on DP4. Additive: only this couple, only if the base profile did not decide.
    if (!eweTh) {
      if (String(mfr).trim().toLowerCase() === '_tze204_upagmta9' && String(pid).toUpperCase() === 'TS0601'
        && base.skipBatteryReporting == null) {
        return Object.assign({}, base, { skipBatteryReporting: true });
      }
      return base;
    }
    return Object.assign({}, base, {
      noEf00: true,
      skipEf00Tx: true,
      protocol: 'zcl_th',
      zclClusters: [0, 1, 3, 4, 32, 1026, 1029, 64529],
      stripPhantomButton: true,
    });
  }

  async onNodeInit({ zclNode }) {
    this.log('[CLIMATE] [GO] v8.0.0 Modernizing...');

    // Initialize specialized climate inference (psychrometric validation)
    this._climateInference = new ClimateInference(this, {
      maxTempJump: 5,
      maxHumidityJump: 15,
      minTemp: -40,
      maxTemp: 100
    });

    this._batteryInference = new BatteryInference(this);

    // WHY(P2250): HOBEIAN ZG-227Z/ZL is pure ZCL climate - brand also owns soil/presence
    // couples; log couple so diags never confuse with ZG-303Z / ZG-204*.
    // WHY(P2622): eWeLink+CK-TLSR8656-SS5-01(7014) is ZCL sleepy TH (not virtual socket).
    try {
      const mfr = this._manufacturerName();
      const pid = this.getSetting?.('zb_model_id')
        || this.getSetting?.('zb_product_id')
        || this.getStoreValue?.('modelId')
        || this.getData?.()?.productId
        || '';
      if (containsCI(mfr, 'HOBEIAN') || /ZG-227/i.test(String(pid))) {
        this.log(`[CLIMATE-HOBEIAN] couple mfr=${mfr || '?'} pid=${pid || '?'} (ZCL temp/humidity; hybrid wrappers still active)`);
      }
      if (containsCI(mfr, 'eWeLink') || /CK-TLSR8656-SS5-0[12]\(7014\)/i.test(String(pid))) {
        this.log(`[CLIMATE-EWELINK] couple mfr=${mfr || '?'} pid=${pid || '?'} (ZCL 0x0402/0x0405/0x0001 sleepy; never socket)`);
        // WHY(P2631): compose historically had button.1 - strip on eWeLink TH
        try {
          if (this.hasCapability?.('button.1')) {
            await this.removeCapability('button.1').catch(() => {});
            this.log('[CLIMATE-EWELINK] P2631 strip phantom button.1');
          }
          this._skipEf00Tx = true;
          this._noEf00 = true;
        } catch (_e2) { /* soft */ }
      }
    } catch (_e) { /* non-fatal */ }

    // P3703: fan + light wall switches wrongly hosted on this sensor driver (see _fanLightProfile).
    const fanLightProfile = typeof this._fanLightProfile === 'function' ? this._fanLightProfile() : null;
    if (fanLightProfile) { await this._setupFanLightSwitch(fanLightProfile); }

    // Parent handles standard sensor logic and v8 discovery initialization
    // (IntelligentProtocolDetect HYBRID + HomeyCompensationLayer parallel RX/TX)
    await super.onNodeInit({ zclNode });

    this.log('[CLIMATE] [OK] Ready');
  }

  _manufacturerName() {
    try {
      const MfrHelper = require('../../lib/helpers/ManufacturerNameHelper');
      const m = MfrHelper.getManufacturerName(this);
      if (m) {return m;}
    } catch (_) { /* optional */ }
    return this.getManufacturerName?.()
      || this.getSetting?.('zb_manufacturer_name')
      || this.getStoreValue?.('manufacturerName')
      || '';
  }

  get sensorCapabilities() {
    return ['measure_temperature', 'measure_humidity', 'measure_battery', 'measure_voltage', 'measure_luminance'];
  }

  get dpMappings() {
    const mfr = this._manufacturerName();
    // P3703: fan + light switches - never decode DP1 (fan on/off) as a temperature.
    const fanLight = typeof this._fanLightProfile === 'function' ? this._fanLightProfile() : null;
    if (fanLight) { return fanLight.kind === 'enum3' ? { 1: { internal: true }, 101: { internal: true }, 5: { internal: true } } : { 1: { internal: true }, 4: { internal: true }, 5: { internal: true } }; }
    // P3067: _TZE204/_TZE284_vawy74yh is the Moes ZSS-HM-SSD01 smoke detector (Z2M moes.ts, ZHA
    // tuya_smoke.py, blakadder), not a climate sensor. New pairings go to smoke_sensor; a device already
    // paired here gets DP1 0 = smoke on alarm_smoke (added on first report), never a temperature.
    if (/^_tze2(00|04|84)_vawy74yh$/i.test(String(mfr))) {
      return {
        1: { capability: 'alarm_smoke', transform: (v) => Number(v) === 0, dynamicAdd: true },
        15: { capability: 'measure_battery', divisor: 1 },
      };
    }
    if (containsCI(mfr, 'AAEASOLL')) {
      return {
        2: { capability: 'measure_luminance', divisor: 1 },
        3: { capability: 'measure_battery', divisor: 1 },
        4: { capability: 'measure_battery', divisor: 1 }
      };
    }

    // ZT08 / _TZE284_hodyryli (GH #513): Z2M datapoints
    // DP1 temp×10, DP2 humidity raw 0-100, DP3 battery_state 0/1/2 -> 10/50/100, DP38 probe×10
    // TZ-ZT01_GA4 / _TZE284_8se38w3c and its long-name twin _TZE2841000000_8se38w3c
    // (forum 140352#2265, okidoki; DP layout per Z2M tuya.ts TZ-ZT01_GA4): same DP3 battery_state enum.
    // P3660 (forum 140352#2346, Stian_Bjorno): _TZE284_1wnh8bqp / _TZE204_1wnh8bqp
    // (Z2M TS0601_temperature_humidity_sensor_2, ZHA tuya_sensor.py): DP1 temp/10, DP2 hum raw, DP3 battery_state enum.
    if (containsCI(mfr, 'hodyryli') || containsCI(mfr, '8se38w3c') || containsCI(mfr, '1wnh8bqp')) {
      // P3445: ZT08 temperature DPs are signed 16-bit tenths (zhc b0a32b0/16cc40a); TZ-ZT01_GA4 stays divideBy10 upstream
      const zt08 = containsCI(mfr, 'hodyryli');
      return {
        1: zt08 ? { capability: 'measure_temperature', transform: signed16Tenths, useInference: true } : { capability: 'measure_temperature', smartDivisor: true, useInference: true },
        2: { capability: 'measure_humidity', smartDivisor: true, useInference: true },
        3: { capability: 'measure_battery', transform: (v) => BATTERY_STATE_ENUM[Number(v)] ?? v },
        38: zt08 ? { capability: 'measure_temperature.probe', transform: signed16Tenths, dynamicAdd: true } : { capability: 'measure_temperature.probe', smartDivisor: true, dynamicAdd: true }
      };
    }

    return {
      1: { capability: 'measure_temperature', smartDivisor: true, useInference: true },
      2: { capability: 'measure_humidity', smartDivisor: true, useInference: true },
      3: { capability: 'measure_battery', divisor: 1 },
      4: { capability: 'measure_battery', divisor: 1 },
      5: { capability: 'measure_luminance', divisor: 1 },
      12: { capability: 'measure_luminance', divisor: 1 },
      38: { capability: 'measure_temperature.probe', smartDivisor: true, dynamicAdd: true }
    };
  }

  /**
   * Main DP handler using v8 libraries
   */
  onTuyaDP(dpId, value, dpType) {
    this.log(`[CLIMATE] [IN] DP${dpId} = ${value}`);
    const fanLightRx = typeof this._fanLightProfile === 'function' ? this._fanLightProfile() : null;
    if (fanLightRx) { return this._onFanLightDP(fanLightRx, Number(dpId), value); }

    const mapping = this.dpMappings[dpId];
    if (mapping) {
      // Dynamic capability addition (e.g. measure_temperature.probe for DP38
      // external probe, ZY-ZTH03PRO/ZT08) - mirrors UnifiedSensorBase handler
      // which this method overrides.
      if (mapping.dynamicAdd && mapping.capability && !this.hasCapability(mapping.capability)) {
        this.addCapability(mapping.capability)
          .then(() => this.log(`[CLIMATE] * DYNAMIC ADD: ${mapping.capability} (from DP${dpId})`))
          .catch((e) => this.log(`[CLIMATE] [WARN] Could not add ${mapping.capability}: ${e.message}`));
      }
      let val;
      if (typeof mapping.transform === 'function') {
        val = mapping.transform(value);
      } else if (mapping.smartDivisor === true) {
        const { smartParse } = require('../../lib/managers/SmartDivisorManager');
        val = smartParse(value, dpId, {
          manufacturerName: this.getSetting('zb_manufacturer_name') || this._manufacturerName() || '',
          capability: mapping.capability,
          deviceId: this.getData()?.id || '',
        });
      } else {
        val = value / (mapping.divisor || 1);
      }

      if (mapping.capability === 'measure_temperature' || mapping.capability === 'measure_temperature.probe') {
        val = this._climateInference.validateTemperature(val);
      } else if (mapping.capability === 'measure_humidity') {
        // Forum 26439/5540: _TZE200_bjawzodf humidity is often x10. Adaptive scale
        // (values >100 -> /10) before inference, so the tile is not 450%.
        if (/bjawzodf/i.test(String(this._manufacturerName() || ''))) {
          const scaled = scaleHumidity(val);
          if (scaled != null) {val = scaled;}
        }
        val = this._climateInference.validateHumidity(val);
      } else if (mapping.capability === 'measure_battery') {
        val = this._batteryInference.validateBattery(val);
      }

      if (val !== null) {
        val = this._applyCalibration(mapping.capability, val);
        return this.safeSetCapabilityValue(mapping.capability, val).catch(() => {});
      }
      return;
    }

    // Fallback to heuristic discovery
    return super.onTuyaDP(dpId, value, dpType);
  }

  /**
   * P3703: three Tuya fan + light wall switches are listed on this sensor driver
   * (climate_sensor/driver.compose.json), so paired devices live here and cannot be moved
   * without breaking couple-removal-guard / existing pairings. Sources:
   *  - zigbee-herdsman-converters src/devices/tuya.ts TS0601_fan_and_light_switch
   *    (_TZE200_hmqzfqml, _TZE200_qanl25yu): DP1 state (fan on/off), DP101 fan_speed enum
   *    0=minimum 1=medium 2=maximum, DP5 status_indication (light switch), DP11 power_on_behavior.
   *  - same file TS0601_fan_dimmer_and_light_switch (_TZE204_bql5khqx, sibling _TZE204_2jnoy8dj
   *    already on fan_controller): DP1 state, DP4 fan_speed 0-100 %, DP5 light_switch.
   * Without this profile DP1 was decoded as measure_temperature and no control reached the device.
   */
  _fanLightProfile() {
    const mfr = String(this._manufacturerName() || '');
    if (/^_tze200_(hmqzfqml|qanl25yu)$/i.test(mfr)) { return { kind: 'enum3', speedDp: 101 }; }
    if (/^_tze204_bql5khqx$/i.test(mfr)) { return { kind: 'pct', speedDp: 4 }; }
    return null;
  }

  async _setupFanLightSwitch(profile) {
    for (const cap of ['onoff', 'dim', 'onoff.light']) {
      if (this.hasCapability(cap)) { continue; }
      try {
        await this.addCapability(cap);
      } catch (e) {
        this.log(`[CLIMATE-FAN] P3703 could not add ${cap}: ${e.message}`);
      }
    }
    const send = async (dp, value, type) => {
      const mgr = this.tuyaEF00Manager;
      if (!mgr || typeof mgr.sendDP !== 'function') {
        this.log('[CLIMATE-FAN] P3703 no Tuya EF00 manager, TX skipped');
        return false;
      }
      return mgr.sendDP(dp, value, type);
    };
    if (this.hasCapability('onoff')) {
      this.registerCapabilityListener('onoff', async (value) => {
        await send(1, !!value, 'bool');
      });
    }
    if (this.hasCapability('dim')) {
      this.registerCapabilityListener('dim', async (value) => {
        const pct = Math.max(0, Math.min(100, Math.round(Number(value) * 100)));
        if (profile.kind === 'enum3') {
          // 1-33 % -> minimum, 34-66 % -> medium, 67-100 % -> maximum; 0 % turns the fan off.
          if (pct === 0) { await send(1, false, 'bool'); return; }
          const level = pct <= 33 ? 0 : pct <= 66 ? 1 : 2;
          await send(profile.speedDp, level, 'enum');
        } else {
          await send(profile.speedDp, pct, 'value');
        }
        if (pct > 0 && this.hasCapability('onoff') && this.getCapabilityValue('onoff') !== true) {
          await this.safeSetCapabilityValue('onoff', true).catch(() => {});
        }
      });
    }
    if (this.hasCapability('onoff.light')) {
      this.registerCapabilityListener('onoff.light', async (value) => {
        await send(5, !!value, 'bool');
      });
    }
    this.log(`[CLIMATE-FAN] P3703 fan + light switch profile active (${profile.kind})`);
  }

  _onFanLightDP(profile, dpId, value) {
    const asBool = (v) => v === true || v === 1 || v === 'on' || v === 'true';
    if (dpId === 1) {
      if (this.hasCapability('onoff')) { return this.safeSetCapabilityValue('onoff', asBool(value)).catch(() => {}); }
      return undefined;
    }
    if (dpId === 5) {
      if (this.hasCapability('onoff.light')) { return this.safeSetCapabilityValue('onoff.light', asBool(value)).catch(() => {}); }
      return undefined;
    }
    if (dpId === profile.speedDp) {
      const n = Number(value);
      if (!Number.isFinite(n)) { return undefined; }
      let dim;
      if (profile.kind === 'enum3') {
        dim = [0.33, 0.66, 1][Math.max(0, Math.min(2, Math.round(n)))];
      } else {
        dim = Math.max(0, Math.min(1, n / 100));
      }
      if (this.hasCapability('dim')) { return this.safeSetCapabilityValue('dim', dim).catch(() => {}); }
    }
    return undefined;
  }
}

module.exports = ClimateSensorDevice;
return module.exports;
});
