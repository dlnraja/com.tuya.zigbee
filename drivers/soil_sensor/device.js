'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {
const { includesCI: _includesCI } = require('../../lib/utils/TuyaNormalizer');
const { safeDivide, safeMultiply } = require('../../lib/utils/tuyaUtils.js');

const TuyaUnifiedDevice = require('../../lib/devices/TuyaUnifiedDevice');
const BatteryCalculator = require('../../lib/battery/BatteryCalculator');
const { getAppVersionPrefixed } = require('../../lib/utils/AppVersion');
const { SoilMoistureInference } = require('../../lib/IntelligentSensorInference');

/**
 * 
 *             SOIL SENSOR - v5.5.317 INTELLIGENT INFERENCE                    
 * 
 *    v5.5.317: INTELLIGENT INFERENCE ENGINE                                   
 *   - Validates moisture readings with temperature correlation                 
 *   - Predicts watering needs based on moisture trends                         
 *   - Smooths erratic sensor readings                                          
 *                                                                               
 *   KNOWN MODELS:                                                               
 *   - TS0601 / _TZE284_oitavov2 : QT-07S Soil moisture sensor                   
 *   - TS0601 / _TZE284_aao3yzhs : Soil sensor variant                           
 *   - TS0601 / _TZE284_hdml1aav : Flower Care Fertilizer sensor (EC)          
 *                                                                               
 *   DP MAPPINGS:
 *   - DP1: temperature / 10 (alt)
 *   - DP2: soil_moisture % (alt, Z2M mapping)
 *   - DP3: soil_moisture %
 *   - DP4: fertilizer_ec
 *   - DP5: temperature / 10
 *   - DP14: battery_state enum (0=low, 1=med, 2=high)
 *   - DP15: battery_percent %
 *   - DP20: EC (Electrical Conductivity) - Z2M DP mapping
 *   - DP22: EC (Fertilizer level) - Z2M DP mapping
 *   - DP101: ambient_humidity %
 *   - DP102: illuminance lux
 *   - DP106: fertilizer_ec (advanced variants)
 *   - DP112: soil_fertility_ec (TZE284 specific)
 *
 *   PAIRING (forum 140352 #2101, blutch32): HOBEIAN ZG-303Z units with
 *   swBuild 0129122025 expose only clusters [0,3,61184,1026,1029,1].
 *   The driver manifest previously required clusters [0,4,5,60672,61184],
 *   so these units paired as "unknown zigbee device". Manifest endpoints
 *   were relaxed to [0,61184]; temp/humidity/battery are handled by the
 *   universal ZCL handlers in TuyaUnifiedDevice (hybrid mode).
 */
class SoilSensorDevice extends TuyaUnifiedDevice {

  /** Battery powered */
  get mainsPowered() { return false; }

  get forceActiveTuyaMode() { return true; }

  get hybridModeEnabled() { return true; }

  // P3192: _TZE284_aao3yzhs (AAA) reports DP15 battery 0 % on many units while DP14 battery_state says
  // not-low (ZHA #4288/#4519/#5126, Z2M #26215; ZHA quirk uses DP15 only, deCONZ DP14 = lowbattery).
  get isAao3yzhsVariant() {
    const manufacturer = this.getSetting?.('zb_manufacturer_name') || this.getData?.()?.manufacturerName || '';
    return String(manufacturer).toLowerCase() === '_tze284_aao3yzhs';
  }

  get isSgabhwa6Variant() {
    const manufacturer = this.getSetting?.('zb_manufacturer_name') || '';
    return manufacturer.toLowerCase() === '_tze284_sgabhwa6';
  }

  // P64.10: Detect ZG-303Z (HOBEIAN) family which uses a different DP map:
  //   DP 1 = water_warning, DP 103 = temperature, DP 105 = humidity_calibration,
  //   DP 107 = soil_moisture, DP 108 = battery, DP 109 = humidity.
  // The legacy Z2M `TS0601_soil` map uses DP 3=moisture, DP 5=temperature, DP 15=battery.
  get isZG303ZVariant() {
    const MfrHelper = require('../../lib/helpers/ManufacturerNameHelper');
    const { includesCI } = require('../../lib/utils/CaseInsensitiveMatcher');
    const manufacturer = String(
      MfrHelper.getManufacturerName(this)
      || this.getSetting?.('zb_manufacturer_name')
      || '',
    ).toLowerCase();
    const productId = String(
      this.getSetting?.('zb_product_id') // P3439 real Homey key
      || this.getData?.()?.productId
      || this.getSetting?.('zb_model_id')
      || '',
    ).toUpperCase();
    // WHY(P2339 / EdP forum #2258): HOBEIAN, AOYAN (AY-303Z), COOLO (CS-201Z)
    if (includesCI(['HOBEIAN', 'hobeian', 'AOYAN', 'aoyan', 'COOLO', 'coolo'], manufacturer)) { return true; }
    if (['ZG-303Z', 'ZG-303ZL', 'AY-303Z', 'AY-302Z', 'CS-201Z'].includes(productId)) { return true; }
    // MFRs known to use the ZG-303Z DP map: _TZE200_wqashyqo, _TZE284_awepdiwi,
    // _TZE284_ga1maeof, _TZE284_myd45weu, _TZE284_oitavov2, _TZE284_2nhqasjh,
    // _TZE284_aao3yzhs, _TZE284_tgrzpqf4, _TZE284_0ints6wl, _TZE200_npj9bug3.
    const zg303Mfrs = [
      '_tze200_wqashyqo', '_tze284_awepdiwi', '_tze284_ga1maeof',
      '_tze284_myd45weu', '_tze284_oitavov2', '_tze284_2nhqasjh',
      '_tze284_aao3yzhs', '_tze284_tgrzpqf4', '_tze284_0ints6wl',
      // WHY(P3674 / GH#850): _TZE204_myd45weu|TS0601 is Z2M TS0601_soil / QT-07S (DP3/DP5/DP9/DP14/DP15), not ZG-303Z
      '_tze200_npj9bug3', '_tze200_myd45weu',
      // Weekly upstream 2026-11-16: HYSYIOT HS303Z, same Z2M ZG-303Z definition as _TZE200_wqashyqo
      '_tzd200_7khnomgh',
    ];
    return _includesCI(zg303Mfrs, manufacturer);
  }

  // P3401: Excellux ZS-300TF / ZS-301Z (exact couples _TZE284_hdml1aav|TS0601 and
  // _TZE2841000000_hdml1aav|TS0601, Z2M tuya.ts) has its own DP layout (forum 140352 #2278/#2279).
  get isZs300TfVariant() {
    const { isZs300Tf } = require('../../lib/profiles/ZsSoil300TfProfile');
    const manufacturer = this.getSetting?.('zb_manufacturer_name') || this.getData?.()?.manufacturerName || this.getStoreValue?.('zb_manufacturer_name') || '';
    const productId = this.getSetting?.('zb_product_id') || this.getData?.()?.productId || this.getSetting?.('zb_model_id') || this.getStoreValue?.('zb_model_id') || ''; // P3439 real Homey key first
    return isZs300Tf(manufacturer, productId);
  }

  // P3019: Arteco ZS-SF00 (exact couple A89G12C|Arteco, Z2M tuya.ts) has its own DP layout.
  get isZsSf00Variant() {
    const { isZsSf00 } = require('../../lib/profiles/ZsSf00Profile');
    const manufacturer = this.getSetting?.('zb_manufacturer_name') || this.getStoreValue?.('zb_manufacturer_name') || '';
    const productId = this.getSetting?.('zb_product_id') || this.getData?.()?.productId || this.getSetting?.('zb_model_id') || this.getStoreValue?.('zb_model_id') || ''; // P3439 real Homey key first
    return isZsSf00(manufacturer, productId);
  }

  /** Capabilities for soil sensors */
  get sensorCapabilities() {
    return [
      'measure_humidity.soil', 
      'measure_temperature', 
      'measure_humidity', 
      'measure_luminance', 
      'measure_battery', 
      'alarm_battery',
      'alarm_water', 
      'measure_ec'
    ];
  }

  /**
   * v5.5.47: Battery configuration 
   */
  get batteryConfig() {
    return {
      chemistry: BatteryCalculator.CHEMISTRY.CR2032,
      algorithm: BatteryCalculator.ALGORITHM.DIRECT,  // DP15 = direct %
      dpId: 15,           // DP15 = battery percentage
      dpIdState: 14,      // DP14 = battery_state enum (0=low, 1=med, 2=high)
      voltageMin: 2.0,
      voltageMax: 3.0,
    };
  }

  /**
   * DP mappings for Soil Sensors
   */
  get dpMappings() {
    return {
      1: { capability: 'measure_temperature', smartDivisor: true },
      // Most soils: DP2 = alt moisture. SGS02Z `_TZE284_nt4pquef`: DP2 = illuminance enum (Z2M).
      2: {
        capability: 'measure_humidity.soil',
        divisor: 1,
        transform: (value) => {
          const mfr = (this.getSetting?.('zb_manufacturer_name') || '').toLowerCase();
          if (mfr.includes('nt4pquef')) {
            const lux = { 0: 10, 1: 50, 2: 200, 3: 500, 4: 1000 }[value];
            if (lux != null && this.hasCapability('measure_luminance')) {
              this.safeSetCapabilityValue('measure_luminance', lux).catch(() => {});
            }
            return null; // do not treat illuminance enum as soil %
          }
          return value;
        },
      },
      3: {
        capability: 'measure_humidity.soil',
        transform: (value) => this.isSgabhwa6Variant ? safeDivide(value, 10) : value,
      },
      4: { capability: 'measure_ec', divisor: 1 }, // EC (Fertilizer level)
      5: {
        capability: 'measure_temperature',
        transform: (v) => {
          const num = safeMultiply(v, 1);
          if (num === null) {return null;}
          // Handle various Tuya temperature formats (x10, x100, or raw)
          if (Math.abs(num) > 1000) {return safeDivide(num, 100);}
          if (Math.abs(num) > 100) {return safeDivide(num, 10);}
          return num;
        }
      },
      // P3536 (diag redacted): DP9 = temperature_unit enum (Z2M TS0601_soil). Known
      // auxiliary, driver-owned: keeps the generic TuyaEF00Manager table from mapping
      // it to target_distance (a capability the soil driver does not have) and silences
      // the "[TUYA] [WARN] Device missing capability target_distance for DP 9" warning.
      // No capability is added; _handleDP already skips DP9 via the P3021c guard.
      9: { cap: null, internal: 'temperature_unit' },
      14: {
        capability: 'measure_battery',
        transform: (v) => {
          if (this.isAao3yzhsVariant) {this._aaoBattState = Number(v);} // P3192
          return { 0: 10, 1: 50, 2: 100 }[v] ?? v;
        }
      },
      15: {
        capability: 'measure_battery',
        divisor: 1,
        // P3192: aao3yzhs firmware sends 0 % while DP14 says not low -> keep the DP14 tier instead of 0
        transform: (v) => this.isAao3yzhsVariant && Number(v) === 0 && this._aaoBattState > 0 ? null : v,
      },
      20: { capability: 'measure_ec', divisor: 1 }, // EC (Electrical Conductivity) - Z2M DP mapping
      22: { capability: 'measure_ec', divisor: 1 }, // EC (Fertilizer level) - Z2M DP mapping
      101: { capability: 'measure_humidity', divisor: 1 },
      102: { capability: 'measure_luminance', divisor: 1 },
      103: { setting: 'report_interval', min: 30, max: 1200 },
      104: { setting: 'soil_calibration', min: -30, max: 30 },
      105: { capability: 'measure_humidity.soil', divisor: 1, transform: (v) => v > 100 ? safeDivide(v, 10) : v },
      106: { capability: 'measure_ec', divisor: 1 },
      107: { setting: 'temperature_calibration', min: -20, max: 20 },
      109: { capability: 'measure_humidity', divisor: 1 },
      110: { setting: 'soil_warning', min: 0, max: 100 },
      111: {
        capability: 'measure_humidity.soil',
        divisor: 1,
        transform: (v) => {
          const mfr = this.getSetting?.('zb_manufacturer_name') || '';
          if (mfr.includes('npj9bug3')) {return v;}
          return v === 1; // Fallback to alarm_water
        }
      },
      112: { capability: 'measure_ec', divisor: 1 }, // Soil Conductivity -> EC
      113: { setting: 'soil_fertility_calibration', min: -1000, max: 1000 },
      114: { setting: 'soil_fertility_warning_setting', min: 0, max: 5000 },
    };
  }

  async onNodeInit({ zclNode }) {
    // v5.5.317: Soil sensors ARE battery-powered - do NOT remove battery capabilities.
    // Only remove if the device is actually mains-powered (some variants may be).
    if (this.mainsPowered) {
      this.log('[SOIL] Mains-powered variant detected, removing battery capabilities');
      await this.removeCapability('measure_battery').catch(() => {});
      await this.removeCapability('alarm_battery').catch(() => {});
    }

    // v5.5.564: Retry init with backoff for pairing failures (e.g. _TZE284_oitavov2)
    let initAttempts = 0;
    const maxInitAttempts = 3;
    while (initAttempts < maxInitAttempts) {
      try {
        await super.onNodeInit({ zclNode });
        break; // Success
      } catch (err) {
        initAttempts++;
        this.log(`[SOIL] Base init attempt ${initAttempts}/${maxInitAttempts} failed: ${err.message}`);
        if (initAttempts < maxInitAttempts) {
          const delay = initAttempts * 1000; // 1s, 2s backoff
          this.log(`[SOIL] Retrying in ${delay}ms...`);
          await new Promise(r => this.homey.setTimeout(r, delay));
        } else {
          this.log('[SOIL] All init attempts exhausted - device may have limited functionality');
        }
      }
    }

    this.log(`[SOIL] Soil Sensor ${getAppVersionPrefixed()} Stabilized`);

    this._soilInference = new SoilMoistureInference(this, {
      maxMoistureJump: 25,
      dryThreshold: 20,
      wetThreshold: 80
    });

    this._initFlowTriggers();

    this._previousMoisture = null;
    this._previousTemperature = null;
    this._previousBattery = null;

    // WHY(EdP forum #2258): on ZG-303Z/AY-303Z white-labels, native cluster 0x0405
    // reports soil moisture (not ambient air humidity). Real air humidity is DP 109.
    if (this.isZG303ZVariant) {
      try {
        const ep1 = zclNode?.endpoints?.[1];
        const humCluster = ep1?.clusters?.msRelativeHumidity || ep1?.clusters?.relativeHumidity;
        if (humCluster && typeof humCluster.on === 'function') {
          humCluster.on('attr.measuredValue', (val) => {
            if (typeof val === 'number') {
              const soilMoisture = Math.max(0, Math.min(100, Math.round(val / 100)));
              this.log(`[SOIL] ZG-303Z/AY-303Z cluster 0x0405 measuredValue reports soil moisture: ${soilMoisture}%`);
              if (this.hasCapability('measure_humidity.soil')) {
                this.safeSetCapabilityValue('measure_humidity.soil', soilMoisture).catch(() => {});
              }
            }
          });
        }
      } catch (_e) { /* soft */ }
    }

    // WHY(P3674 / GH#850): TuyaUnifiedDevice.onNodeInit does not call super.onNodeInit(),
    // so TuyaZigbeeProfileOverlay (ZCL Time server 0x000A + EF00 0x24 time sync) and the
    // Z2M configureMagicPacket (genBasic read incl. 0xFFFE) never ran for soil sensors.
    // Attach the passive overlay and run the 6h-cooled magic packet best-effort here.
    try { require('../../lib/tuya/TuyaZigbeeProfileOverlay').attach(this); } catch (_e) { /* optional */ }
    try {
      const { sendTuyaMagicPacket } = require('../../lib/zigbee/TuyaMagicPacket');
      sendTuyaMagicPacket(this, zclNode, 1, { force: false }).catch(() => {});
    } catch (_e) { /* optional */ }

    // v5.5.564: Schedule a delayed DP query for battery devices that may not
    // report immediately after pairing (fix for _TZE284_oitavov2 binding issues)
    this.homey.setTimeout(() => {
      if (this._destroyed) {return;}
      this.log('[SOIL] Delayed DP query for battery device stabilization...');
      this.requestAllDPs().catch((e) => {
        this.log('[SOIL] Delayed DP query failed:', e.message);
      });
    }, 5000);
  }

  // WHY(P3687 / GH #850 @gorper): soil_warning_threshold min is 0 in driver.compose.json.
  // Previous `|| 30` turned explicit 0 into 30, making it impossible to disable the red
  // alarm_water tile warning. Treat explicit 0 as disabled (alarm = false) and accept
  // thresholdOverride for immediate onSettings recalculation.
  _updateWaterAlarm(moistureOverride = null, thresholdOverride = undefined) {
    if (this._destroyed) {return;}
    const moisture = typeof moistureOverride === 'number' && Number.isFinite(moistureOverride)
      ? moistureOverride
      : this.getCapabilityValue('measure_humidity.soil');
    const rawThreshold = thresholdOverride !== undefined
      ? thresholdOverride
      : this.getSetting('soil_warning_threshold');
    const numThreshold = Number(rawThreshold);
    const threshold = rawThreshold !== null && rawThreshold !== undefined && rawThreshold !== '' && Number.isFinite(numThreshold)
      ? numThreshold
      : 30;
    if (moisture !== null && this.hasCapability('alarm_water')) {
      const alarm = threshold > 0 && moisture < threshold;
      this.safeSetCapabilityValue('alarm_water', alarm).catch(() => { });
    }
  }

  async onSettings({ oldSettings, newSettings, changedKeys }) {
    if (typeof super.onSettings === 'function') {
      await super.onSettings({ oldSettings, newSettings, changedKeys });
    }
    if (Array.isArray(changedKeys) && changedKeys.includes('soil_warning_threshold')) {
      this._updateWaterAlarm(null, newSettings?.soil_warning_threshold);
    }
  }

  _normalizeSoilMoisture(value, dpId = 'unknown') {
    const moisture = Number(value);
    if (!Number.isFinite(moisture)) {
      this.log(`[SOIL] Ignoring non-numeric soil moisture DP${dpId}: ${String(value)}`);
      return null;
    }
    return Math.max(0, Math.min(100, moisture));
  }

  _setAmbientHumidity(dpId, value) {
    const humidity = Number(value);
    if (!Number.isFinite(humidity)) {
      this.log(`[SOIL] Ignoring non-numeric ambient humidity DP${dpId}: ${String(value)}`);
      return;
    }
    if (this.hasCapability('measure_humidity')) {
      this.safeSetCapabilityValue('measure_humidity', Math.max(0, Math.min(100, humidity))).catch(() => { });
    }
  }

  get _soilGuards() {
    return require('../../lib/sensors/SoilDpGuards');
  }

  _soilGuardState() {
    if (!this.__soilGuard) {
      const mfr = this.getSetting?.('zb_manufacturer_name') || this.getStoreValue?.('zb_manufacturer_name') || '';
      const stored = this.getStoreValue?.('p3021c_soil_guard') || {};
      this.__soilGuard = this._soilGuards.newState(mfr, stored);
    }
    return this.__soilGuard;
  }

  _persistSoilGuard() {
    const st = this.__soilGuard;
    if (!st) {return;}
    // WHY(P3691 / GH#850): persist lastDp15At too, so after an app restart a DP14
    // battery-state enum arriving before the next DP15 % cannot overwrite the
    // true percentage (the read side in SoilDpGuards.newState already reloads it).
    Promise.resolve(this.setStoreValue?.('p3021c_soil_guard', { scale10: st.scale10, lastDp15At: st.lastDp15At || 0 })).catch(() => { });
  }

  // WHY(P3674 / GH#850): TuyaEF00Manager calls _forwardToBatteryManager(14, 1) even
  // after _handleDP skipped DP14 via SoilDpGuards while DP15 % is live, emitting raw
  // enum 1 as a batteryDP event. Honor the same P3021c guard before forwarding.
  _shouldSkipBatteryForward(dp, value) {
    if (Number(dp) !== 14) { return false; }
    try {
      const g = this._soilGuards.guardAux(14, value, this._soilGuardState());
      return !!(g && g.action === 'skip');
    } catch (_e) {
      return false;
    }
  }

  _handleDP(dpId, value) {
    const dp = Number(dpId);
    let parsedValue = value;
    
    if (Buffer.isBuffer(value)) {
      if (value.length === 4) {parsedValue = value.readInt32BE(0);}
      else if (value.length === 2) {parsedValue = value.readInt16BE(0);}
      else if (value.length === 1) {parsedValue = value.readUInt8(0);}
    }

    // Forum 140352 FIX: ignore Tuya overflow/sentinel readings (e.g. 67109120
    // = 0x04000000) reported by some soil sensors for temperature/humidity.
    // They surfaced as absurd values (67109120 °C / %) in Homey. Legitimate
    // soil readings never reach this magnitude, so drop the report.
    if (typeof parsedValue === 'number' && Number.isFinite(parsedValue) && Math.abs(parsedValue) >= 0x04000000) {
      this.log(`[SOIL] Ignoring overflow/sentinel value DP${dp} = ${parsedValue} (0x${(parsedValue >>> 0).toString(16).toUpperCase()})`);
      return;
    }

    // WHY(P3556 / diag redacted, scenario D): one EF00 frame can reach
    // _handleDP several times (P0/P1/P3/P4 paths, no shared dedupe). The
    // inference ratchets +10 per duplicate delivery of the same DP3 value
    // while the tile stays put. Ignore an identical moisture DP < 1000 ms
    // after the previous one; distinct values always pass.
    if (dp === 2 || dp === 3 || dp === 107) {
      const now = Date.now();
      const prev = this._lastMoistureDp;
      if (prev && prev.dp === dp && prev.value === parsedValue && (now - prev.at) < 1000) {
        return;
      }
      this._lastMoistureDp = { dp, value: parsedValue, at: now };
    }

    // WHY(P3021c / forum #2093 blutch32, diag 3690dfdb): DP9 = temperature_unit, DP14 = battery_state
    // enum while DP15 = battery %, DP5 = °C×10 learned stickily (see lib/sensors/SoilDpGuards.js).
    try {
      const st = this._soilGuardState();
      const prevDp15At = st.lastDp15At;
      const g = this._soilGuards.guardAux(dp, parsedValue, st);
      // WHY(P3691 / GH#850): a valid DP15 % stamps lastDp15At in guardAux; persist it
      // immediately so the DP14-enum guard survives an app restart.
      if (dp === 15 && st.lastDp15At && st.lastDp15At !== prevDp15At) {this._persistSoilGuard();}
      if (g && g.action === 'skip') {
        // WHY(P3536 / diag redacted): P3021c skips DP14 while DP15 is live, but the
        // P3192 workaround reads _aaoBattState, which is written only by the DP14
        // transform. Record the state here so P3192 can still ignore a bogus DP15
        // = 0 % later; measure_battery itself is untouched, DP15 % keeps winning
        // (P3021c intent preserved).
        if (dp === 14 && this.isAao3yzhsVariant) {
          const n = Number(parsedValue);
          if (Number.isFinite(n) && n >= 0 && n <= 2) {this._aaoBattState = n;}
        }
        this.log(`[SOIL] DP${dp} = ${parsedValue} not mapped (${g.reason})`);
        return;
      }
    } catch (_e) { /* fail-open: keep the existing path */ }

    // WHY(P3401): ZS-300TF / ZS-301Z: DP102 = illuminance, DP107 = temperature calibration,
    // DP111 = water warning, DP115/116 = fertility threshold/warning. DPs outside the Z2M map
    // are dropped instead of reaching the universal auto-temp guess (0 / 0.1 C overwrite).
    if (this.isZs300TfVariant) {
      const { decode } = require('../../lib/profiles/ZsSoil300TfProfile');
      const r = decode(dp, parsedValue);
      if (r) {
        if (r.skip) {
          this.log(`[SOIL] ZS-300TF DP${dp} = ${parsedValue} not mapped (outside Z2M map)`);
          return;
        }
        this.log(`[SOIL] ZS-300TF DP${dp} -> ${r.capability || r.store} = ${r.value}`);
        if (r.capability) {
          if (this.hasCapability(r.capability)) { this.safeSetCapabilityValue(r.capability, r.value).catch(() => { }); }
          if (r.capability === 'measure_ec' && this.hasCapability('measure_conductivity')) {
            this.safeSetCapabilityValue('measure_conductivity', r.value).catch(() => { });
          }
          if (r.capability === 'measure_humidity.soil') { this._triggerMoistureFlows?.(r.value); }
          if (r.capability === 'measure_temperature') { this._triggerTemperatureFlows?.(r.value); }
          if (r.capability === 'measure_ec') { this._triggerECFlows?.(r.value); }
        } else if (r.store) {
          // Read inside the microtask so back-to-back DPs of one frame do not overwrite each other.
          Promise.resolve().then(() => {
            const cur = Object.assign({}, (this.getStoreValue && this.getStoreValue('device_reported')) || {});
            cur[r.store] = r.value;
            return this.setStoreValue && this.setStoreValue('device_reported', cur);
          }).catch(() => { });
        }
        return;
      }
    }

    // WHY(P3019): ZS-SF00 reuses DP102/103/106/107/111 with other meanings than the generic
    // soil map (Z2M tuya.ts ZS-SF00). Couple-locked; unknown DPs fall through to the generic path.
    if (this.isZsSf00Variant) {
      const { decode } = require('../../lib/profiles/ZsSf00Profile');
      const r = decode(dp, parsedValue);
      if (r) {
        this.log(`[SOIL] ZS-SF00 DP${dp} -> ${r.capability || r.store} = ${r.value}`);
        if (r.capability) {
          if (this.hasCapability(r.capability)) { this.safeSetCapabilityValue(r.capability, r.value).catch(() => { }); }
          if (r.capability === 'measure_ec' && this.hasCapability('measure_conductivity')) {
            this.safeSetCapabilityValue('measure_conductivity', r.value).catch(() => { });
          }
          // alarm_water comes from the device itself (DP111), not from the Homey-side threshold.
          if (r.capability === 'measure_humidity.soil') { this._triggerMoistureFlows?.(r.value); }
          if (r.capability === 'measure_ec') { this._triggerECFlows?.(r.value); }
        } else if (r.store) {
          Promise.resolve(this.setStoreValue?.(r.store, r.value)).catch(() => { });
        }
        return;
      }
    }

    // Conductivity / EC (DP 4, 20, 22, 106, 112)
    if (dp === 4 || dp === 20 || dp === 22 || dp === 106 || dp === 112) {
      if (this.isZG303ZVariant && dp === 106) {
        // ZG-303Z uses DP 106 as dry/water shortage alarm boolean
        const alarm = Boolean(parsedValue);
        this.log(`[SOIL] ZG-303Z DP106 dry alarm = ${alarm}`);
        if (this.hasCapability('alarm_water')) {
          this.safeSetCapabilityValue('alarm_water', alarm).catch(() => {});
        }
        return;
      }
      this.log(`[SOIL] EC/Conductivity DP${dp} = ${parsedValue}`);
      this.safeSetCapabilityValue('measure_ec', parseFloat(parsedValue)).catch(() => { });
      this._triggerECFlows(parsedValue);
      return;
    }

    if (dp === 101 || dp === 109) {
      this.log(`[SOIL] Ambient humidity DP${dp} = ${parsedValue}%`);
      this._setAmbientHumidity(dp, parsedValue);
      return;
    }

    // P64.10 FIX: DP 105 is humidity_calibration on ZG-303Z (not moisture).
    // DP 107 is soil_moisture on ZG-303Z - we now also accept it here.
    // This prevents calibration values from firing the moisture flow trigger
    // (which caused "Invalid value" errors in user reports).
    if (dp === 2 || dp === 3 || dp === 107) {
      this.log(`[SOIL] Moisture DP${dp} = ${parsedValue}%`);
      let moisture = parsedValue;
      if (dp === 3 && this.isSgabhwa6Variant) {moisture = safeDivide(moisture, 10);}
      const normalizedMoisture = this._normalizeSoilMoisture(moisture, dp);
      if (normalizedMoisture === null) {return;}

      // WHY(P3537 / diag redacted): the device itself sent DP3 = 97 % only 66 s
      // after DP3 = 18 % (frame bytes verified: 0x61 vs 0x12, temp 22.7 -> 23.1 C),
      // a jump no soil makes without watering. The SoilMoistureInference engine
      // (maxMoistureJump 25, created in onNodeInit) exists exactly for this, but
      // was never called here - unlike the sibling soil drivers, which validate
      // DP3 through it. Wire it up: a jump > 40 with no recent temperature
      // activity is smoothed to last +/- 10 instead of hitting the capability
      // and the soil_wet flow. First reading passes through unchanged.
      // WHY(P3681 / GH #850 @gorper, _TZE204_myd45weu diag 295f3f9f):
      // Scope SoilMoistureInference jump-clamping strictly to _TZE284_aao3yzhs (SGS01Z, P3537/P3556).
      // Other soil probes (e.g. _TZE204_myd45weu QT-07S) report genuine 0% <-> 97% step changes
      // at constant temperature and must pass DP3 straight through (matches Z2M TS0601_soil & ZHA).
      let validatedMoisture = normalizedMoisture;
      if (this._soilInference && this.isAao3yzhsVariant) {
        const currentTemp = this.getCapabilityValue?.('measure_temperature') ?? null;
        const v = this._soilInference.validateMoisture(normalizedMoisture, currentTemp);
        if (v !== null && Number.isFinite(v)) {validatedMoisture = v;}
      }

      const targetCap = this.hasCapability('measure_humidity.soil') ? 'measure_humidity.soil' : 'measure_humidity';
      // WHY(P3556): _lastValidMoisture advances even when the tile write is
      // rejected downstream (SanityFilter gel, throttle) - the inference then
      // ratchets +10/report invisibly while the tile stays frozen. The write
      // lands (or is dropped) before the promise resolves, so resync the
      // inference on the value actually displayed once it has settled.
      // WHY(P3684 / GH#850): _normalizeSoilMoisture already enforces [0, 100];
      // bypass L14 SanityFilter median-outlier rejection on non-SGS01Z probes so a
      // single watering/water-cup step (0% -> 97% or 97% -> 0%) lands immediately.
      this.safeSetCapabilityValue(targetCap, validatedMoisture, { skipSanityFilter: !this.isAao3yzhsVariant }).then(() => {
        try {
          if (this.isAao3yzhsVariant) {
            const displayed = this.getCapabilityValue?.(targetCap);
            if (typeof displayed === 'number' && Number.isFinite(displayed)
              && Math.abs(displayed - validatedMoisture) > 2) {
              this._soilInference?.resyncMoisture(displayed);
            }
          }
        } catch (_e) { /* fail-open: inference keeps its own value */ }
      }).catch(() => { });
      this._updateWaterAlarm(validatedMoisture);
      this._triggerMoistureFlows(validatedMoisture);
      return;
    }

    // P64.10 ADD: ZG-303Z humidity_calibration (DP 105) - apply offset to humidity reading
    // and store in setting; do NOT trigger any flow (calibration is not a moisture event).
    if (dp === 105) {
      this.log(`[SOIL] Humidity calibration DP${dp} = ${parsedValue}`);
      this._storeDeviceCalibration('humidity_calibration', parsedValue, 1);
      return;
    }

    // P64.10 ADD: ZG-303Z temperature (DP 103) - raw, divide by 10
    if (dp === 103) {
      let temp = parsedValue;
      if (Math.abs(temp) > 1000) {temp = safeDivide(temp, 100);}
      else if (Math.abs(temp) > 100) {temp = safeDivide(temp, 10);}
      this.log(`[SOIL] Temp DP${dp} = ${temp}°C`);
      this.safeSetCapabilityValue('measure_temperature', parseFloat(temp)).catch(() => { });
      this._triggerTemperatureFlows(temp);
      return;
    }

    // P64.10 ADD: ZG-303Z water_warning (DP 1) - set alarm_water.
    // For ZG-303Z family, DP 1 is water_warning (enum) - NOT temperature.
    // Legacy devices still treat DP 1 as temperature.
    if (dp === 1 && this.isZG303ZVariant) {
      const v = Number(parsedValue);
      this.log(`[SOIL] Water warning DP${dp} = ${v}`);
      if (Number.isFinite(v) && this.hasCapability('alarm_water')) {
        this.safeSetCapabilityValue('alarm_water', v >= 1).catch(() => { });
      }
      return;
    }

    // P64.10 ADD: ZG-303Z battery (DP 108) - read raw %
    if (dp === 108) {
      this.log(`[SOIL] Battery DP${dp} = ${parsedValue}%`);
      const v = Number(parsedValue);
      if (Number.isFinite(v) && this.hasCapability('measure_battery')) {
        this.safeSetCapabilityValue('measure_battery', Math.max(0, Math.min(100, v))).catch(() => { });
      }
      return;
    }

    // P64.10 ADD: ZG-303Z soil_calibration (DP 102), temp_calibration (DP 104),
    // temp_unit (DP 106) - store as settings, do NOT fire flows.
    if (dp === 102 || dp === 104 || dp === 106) {
      const settingName = dp === 102 ? 'soil_calibration'
                        : dp === 104 ? 'temperature_calibration'
                        : 'temperature_unit';
      this.log(`[SOIL] Calibration DP${dp} (${settingName}) = ${parsedValue}`);
      // Z2M hobeian.ts CS-201Z / ZG-303Z: DP104 temperature_calibration is divideBy10.
      this._storeDeviceCalibration(settingName, parsedValue, dp === 104 ? 10 : 1);
      return;
    }

    // P64.10 ADD: ZG-303Z soil_warning (DP 110), temp_sampling (DP 111), soil_sampling (DP 112)
    if (dp === 110 || dp === 111 || dp === 112) {
      const settingName = dp === 110 ? 'soil_warning'
                        : dp === 111 ? 'temperature_sampling'
                        : 'soil_sampling';
      this.log(`[SOIL] Setting DP${dp} (${settingName}) = ${parsedValue}`);
      this._storeDeviceCalibration(settingName, parsedValue, 1);
      return;
    }

    if (dp === 5 || dp === 1) {
      let temp = parsedValue;
      if (Math.abs(temp) > 1000) {temp = safeDivide(temp, 100);}
      else if (Math.abs(temp) > 100) {temp = safeDivide(temp, 10);}
      if (dp === 5) {
        // WHY(P3021c / forum #2093): sticky ÷10 once proven, so 9.5 °C (raw 95) is not shown as 95 °C.
        try {
          const st = this._soilGuardState();
          const r = this._soilGuards.scaleDp5(parsedValue, st);
          if (r.value !== null) {
            temp = r.value;
            if (r.learned) {this._persistSoilGuard();}
          }
        } catch (_e) { /* fail-open */ }
      }
      this.log(`[SOIL] Temp DP${dp} = ${temp}°C`);
      // WHY(P3556): validateMoisture's "temperature activity" escape hatch
      // reads the 'temperature' history, which was only ever recorded inside
      // validateMoisture itself - the DP5 branch never fed it, so the hatch
      // was dead. Record every real temperature report so a watering
      // accompanied by a temperature move is accepted instead of smoothed.
      this._soilInference?.recordValue('temperature', temp);
      // WHY(GH#850): Z2M, ZHA and deCONZ forward the probe temperature as reported.
      // The relative SanityFilter band shrinks near 0 C and replaces real cold
      // readings with an older median. _blockBizarreValue still enforces -40..85 C.
      this.safeSetCapabilityValue('measure_temperature', parseFloat(temp), { skipSanityFilter: !this.isAao3yzhsVariant }).catch(() => { });
      this._triggerTemperatureFlows(temp);
      return;
    }

    super._handleDP(dpId, value);
  }

  /**
   * WHY(P3067 family 9): the sensor applies its own calibration (DP102/104/105) before it reports, so its
   * values are kept in the store, never copied into the Homey offset settings (temperature_calibration /
   * humidity_calibration are added again by _applyCalibration: double offset, and DP104 is tenths, so a
   * device offset of 1.5 °C showed as +15 °C). Sampling / warning DPs had no declared setting either.
   */
  _storeDeviceCalibration(name, raw, divisor) {
    const v = Number(raw);
    if (!Number.isFinite(v)) { return; }
    const cur = (this.getStoreValue && this.getStoreValue('device_reported')) || {};
    cur[name] = Math.round((v / divisor) * 10) / 10;
    Promise.resolve().then(() => this.setStoreValue && this.setStoreValue('device_reported', cur)).catch(() => {});
  }

  _initFlowTriggers() {
    this._flowTriggerMoistureChanged = this._getFlowCardSafe('soil_sensor_moisture_changed');
    this._flowTriggerSoilDry = this._getFlowCardSafe('soil_sensor_soil_dry');
    this._flowTriggerSoilWet = this._getFlowCardSafe('soil_sensor_soil_wet');
    this._flowTriggerECChanged = this._getFlowCardSafe('soil_sensor_ec_changed');
  }

  _getFlowCardSafe(id) {
    try { return this.homey.flow.getDeviceTriggerCard(id); } catch(e) { return null; }
  }

  _triggerMoistureFlows(moisture) {
    const normalizedMoisture = this._normalizeSoilMoisture(moisture, 'flow');
    if (normalizedMoisture === null) {return;}
    if (this._flowTriggerMoistureChanged) {
      this._flowTriggerMoistureChanged.trigger(this, { moisture: normalizedMoisture }).catch(this._boundError || ((e) => { try { this.error(e); } catch (_) { /* logging must never throw */ } }));
    }
    if (this._previousMoisture !== null) {
      if (normalizedMoisture < 30 && this._previousMoisture >= 30 && this._flowTriggerSoilDry) {
        this._flowTriggerSoilDry.trigger(this, {}).catch(this._boundError || ((e) => { try { this.error(e); } catch (_) { /* logging must never throw */ } }));
      }
      if (normalizedMoisture > 70 && this._previousMoisture <= 70 && this._flowTriggerSoilWet) {
        this._flowTriggerSoilWet.trigger(this, {}).catch(this._boundError || ((e) => { try { this.error(e); } catch (_) { /* logging must never throw */ } }));
      }
    }
    this._previousMoisture = normalizedMoisture;
  }

  _triggerTemperatureFlows(temperature) {
    this._previousTemperature = temperature;
  }

  _triggerECFlows(ecValue) {
    if (this._flowTriggerECChanged) {
      this._flowTriggerECChanged.trigger(this, { ec: ecValue }).catch(this._boundError || ((e) => { try { this.error(e); } catch (_) { /* logging must never throw */ } }));
    }
  }

  async onEndDeviceAnnounce() {
    this.log('[REJOIN] Device announced itself');
    // WHY(P3674 / GH#850): SoilSensorDevice previously overrode onEndDeviceAnnounce()
    // without calling super, skipping TuyaUnifiedDevice._sendDataQueryOnWake() and
    // TuyaZigbeeDevice's 0xFFFE magic packet re-enchant + overlay onRejoin + re-bind.
    if (typeof super.onEndDeviceAnnounce === 'function') {
      await super.onEndDeviceAnnounce().catch(() => {});
    }
    await this.requestAllDPs({ awake: true }).catch(() => {});
  }
}

module.exports = SoilSensorDevice;
return module.exports;
});
