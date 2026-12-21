'use strict';
const { localMsg } = require('../utils/LocalizedMessage');

const TuyaZigbeeDevice = require('../tuya/TuyaZigbeeDevice');
const ManufacturerVariationManager = require('../ManufacturerVariationManager');
const { ProductValueValidator } = require('../ProductValueValidator');
const { ensureManufacturerSettings } = require('../helpers/ManufacturerNameHelper');
const { tuyaDataQuery } = require('../tuya/TuyaDataQuery');
const { syncDeviceTime } = require('../tuya/TuyaTimeSync');
const { normalize: normalizeCI } = require('../utils/CaseInsensitiveMatcher');

/**
 * +==============================================================================+
 * |     HYBRID THERMOSTAT BASE - v5.5.130 ENRICHED (Zigbee2MQTT features)       |
 * +==============================================================================+
 * |  Base for thermostats, radiator valves, heaters                              |
 * |  Features: child_lock, window_detection, presets, calibration, schedules    |
 * |  Source: https://www.zigbee2mqtt.io/devices/TS0601_thermostat.html          |
 * +==============================================================================+
 */
class UnifiedThermostatBase extends TuyaZigbeeDevice {
  /** P3001 guard, extracted in P3002d to keep _applyManufacturerConfig complexity flat. */
  static _dropWaterValveConfig(config) {
    if (config && config.specialHandling === 'tuya_dp_water_valve') {
      config.dpMappings = {};
      config.specialHandling = null;
    }
    return config;
  }


  get mainsPowered() { return false; } // Most are battery
  get maxListeners() { return 50; }

  get thermostatCapabilities() {
    return ['target_temperature', 'measure_temperature', 'measure_battery'];
  }

  /**
   * v5.5.130: ENRICHED dpMappings from Zigbee2MQTT TS0601_thermostat documentation
   * https://www.zigbee2mqtt.io/devices/TS0601_thermostat.html
   */
  get dpMappings() {
    return {
      // ===========================================================================
      // CORE CLIMATE CONTROL
      // ===========================================================================
      1: { capability: 'onoff', transform: (v) => v === 1 || v === true }, // System on/off
      2: { capability: 'target_temperature', divisor: 10 }, // Setpoint (°C * 10)
      3: { capability: 'measure_temperature', divisor: 10 }, // Local temp (°C * 10)
      16: { capability: 'target_temperature', divisor: 10 }, // Alternative setpoint
      24: { capability: 'measure_temperature', divisor: 10 }, // Alternative temp

      // ===========================================================================
      // BATTERY & POWER
      // ===========================================================================
      13: { capability: 'alarm_battery', transform: (v) => v === 1 || v === true }, // Battery low
      15: { capability: 'measure_battery', divisor: 1 }, // Alternative battery

      // ===========================================================================
      // SYSTEM MODE & PRESET
      // ===========================================================================
      // Mode: 0=schedule, 1=manual, 2=away, 3=boost (varies by device)
      4: { capability: null, internal: 'system_mode' },
      6: { capability: null, internal: 'preset' }, // schedule/manual/boost/comfort/eco/away

      // ===========================================================================
      // RUNNING STATE & VALVE
      // ===========================================================================
      // running_state: idle=0, heat=1
      5: { capability: null, internal: 'running_state' },
      // Valve position (0-100%)
      7: { capability: 'dim.valve', divisor: 1 },
      36: { capability: 'dim.valve', divisor: 1 }, // Alternative

      // ===========================================================================
      // CHILD LOCK & WINDOW DETECTION
      // ===========================================================================
      40: { capability: null, setting: 'child_lock' }, // LOCK/UNLOCK
      8: { capability: null, setting: 'window_detection' }, // ON/OFF
      14: { capability: 'alarm_contact', transform: (v) => v === 1 || v === true }, // window_open

      // ===========================================================================
      // CALIBRATION & LIMITS
      // ===========================================================================
      // local_temperature_calibration: -9 to +9 °C
      // WHY: Homey setting id is temperature_calibration (matches _applyTrvTemperatureCalibration)
      27: { capability: null, setting: 'temperature_calibration', divisor: 10 },
      47: { capability: null, setting: 'temperature_calibration', divisor: 10 }, // Alternative
      // Min/Max temp limits
      26: { capability: null, setting: 'max_temperature', divisor: 10 },
      28: { capability: null, setting: 'min_temperature', divisor: 10 },

      // ===========================================================================
      // COMFORT/ECO/AWAY TEMPERATURES
      // ===========================================================================
      21: { capability: null, setting: 'comfort_temperature', divisor: 10 },
      22: { capability: null, setting: 'eco_temperature', divisor: 10 },
      32: { capability: null, setting: 'away_preset_temperature', divisor: 10 },

      // ===========================================================================
      // BOOST & SCHEDULES
      // ===========================================================================
      9: { capability: null, setting: 'boost_time' }, // Seconds
      10: { capability: null, internal: 'valve_detection' }, // ON/OFF
      35: { capability: null, internal: 'away_preset_days' }, // 0-100
      65: { capability: null, internal: 'workdays_schedule' }, // Complex format
      66: { capability: null, internal: 'holidays_schedule' }, // Complex format
    };
  }

  async onNodeInit({ zclNode }) {
    if (this.ThermostatInited) {return;}
    this.ThermostatInited = true;
    // WHY(P2596 / Michaelp 6eabd9c4): battery TRV must still query DPs after pair
    this.forceActiveTuyaMode = true;
    this._deviceInitTime = Date.now();
    this._trvInitAt = this._deviceInitTime;

    // v5.8.57: Ensure zb_manufacturer_name / zb_model_id settings populated
    await ensureManufacturerSettings(this).catch(() => {});

    const data = this.getData();
    if (data.subDeviceId !== undefined) {
      await this.setUnavailable(`[WARN] ${localMsg(this, 'phantom', 'Phantom device. Please delete it manually.')}`).catch(() => { });
      return;
    }

    // v5.6.0: Apply dynamic manufacturerName configuration
    await this._applyManufacturerConfig();

    // v5.6.2: Initialize intelligent value validator
    const driverType = this.driver?.id || 'thermostat';
    const productType = ProductValueValidator.detectProductType(driverType);
    this._valueValidator = ProductValueValidator.createDeviceValidator(this, productType);
    this.log(`[VALIDATOR] [GOAL] Initialized for productType: ${productType}`);

    this.zclNode = zclNode;
    // [AC] P102: I/O façade (this base does not always chain super.onNodeInit)
    if (typeof this._initDeviceIO === 'function') {
      await this._initDeviceIO(zclNode).catch(() => {});
    }
    this._protocolInfo = this._detectProtocol();

    this.log(`[THERMOSTAT] Model: ${this._protocolInfo.modelId} | Mode: ${this._protocolInfo.protocol}`);

    await this._migrateCapabilities();
    this._bumpMaxListeners(zclNode);

    // v9.0.420 (P92.128): setup crashes must never skip listener
    // registration - partial init must stay controllable.
    try {
      if (this._protocolInfo.isTuyaDP || this._isPureTuyaDP || this._forcePureTuyaDp) {
        this._isPureTuyaDP = true;
        await this._setupTuyaDPMode();
        this._scheduleThermostatInitCommands();
      } else {
        this._setupZCLMode(zclNode);
      }
    } catch (e) {
      this.error(`[THERMOSTAT] [WARN] mode setup error (continuing): ${e.message}`);
    }

    try {
      this._registerCapabilityListeners();
    } catch (e) {
      this.error(`[THERMOSTAT] [ERR] Capability listeners: ${e.message}`);
    }
    this.log('[THERMOSTAT] [OK] Ready');
  }

  /**
   * v5.6.0: Applique la configuration dynamique basée sur manufacturerName
   */
  async _applyManufacturerConfig() {
    // v5.5.916: Fixed manufacturer/model retrieval - use settings/store like other drivers
    const settings = this.getSettings?.() || {};
    const store = this.getStore?.() || {};
    const data = this.getData() || {};
    
    const manufacturerName = settings.zb_manufacturer_name || 
                             store.manufacturerName || 
                             data.manufacturerName || 
                             'unknown';
    const productId = settings.zb_model_id || 
                      store.modelId || 
                      data.productId || 
                      'unknown';
    const driverType = this.driver?.id || 'unknown_thermostat';

    this.log(`[THERMOSTAT] [SCAN] Config: ${manufacturerName} / ${productId} (${driverType})`);

    // v5.8.80: Apply registry profile if available
    const profile = this.getDeviceProfile?.() || this._deviceProfile;
    if (profile && profile.dpMappings) {
      this._dynamicDpMappings = { ...this.dpMappings, ...profile.dpMappings };
      this.log(`[THERMOSTAT] [LIST] Registry profile: ${profile.id}`);
    }
    if (profile?.quirks) {this._profileQuirks = profile.quirks;}

    // v5.12.8: Avatto WT198 (_TZE284_xnbkhhdr / _TZE204_xnbkhhdr) specific DP mappings
    // DP2=Mode (NOT target_temp), DP16=TargetTemp÷10, DP24=LocalTemp÷10
    // Source: Z2M converters, user reports
    const mfrLower = normalizeCI(manufacturerName);
    if (mfrLower === '_tze284_xnbkhhdr' || mfrLower === '_tze204_xnbkhhdr') {
      this._dynamicDpMappings = {
        1: { capability: 'onoff', transform: (v) => v === true || v === 1 },
        2: { capability: 'thermostat_mode', transform: (v) => ({ 0: 'auto', 1: 'heat', 2: 'off' }[v] || 'auto') },
        16: { capability: 'target_temperature', divisor: 10 },
        24: { capability: 'measure_temperature', divisor: 10 },
        35: { capability: 'measure_humidity', divisor: 1 },
        36: { capability: 'heating', transform: (v) => v === 1 || v === true },
      };
      this.log('[THERMOSTAT] [GOAL] Avatto WT198 DP profile applied (DP2=mode, DP16=target÷10, DP24=local÷10)');
    }

    // Get dynamic configuration
    const config = ManufacturerVariationManager.getManufacturerConfig(
      manufacturerName,
      productId,
      driverType
    );

    // WHY(P3001 / #560): a thermostat is never a water valve - drop any
    // water-valve variation map before it can shadow the driver DP map.
    UnifiedThermostatBase._dropWaterValveConfig(config);

    // Apply configuration
    ManufacturerVariationManager.applyManufacturerConfig(this, config);

    // Override DP mappings if dynamic ones are provided
    // WHY(P2594 / Michaelp #2253): never wipe driver me167/ogx8u5z6 sacred map -
    // ManufacturerVariationManager generic maps made all caps stay null.
    if (config.dpMappings && Object.keys(config.dpMappings).length > 0) {
      const driverMaps = typeof this.dpMappings === 'object' && this.dpMappings ? this.dpMappings : {};
      const me167Family = /ogx8u5z6|o3x45p96|p3dbf6qs|rv6iuyxb|c6wv4xyo|hvaxb2tc/i.test(manufacturerName);
      // WHY(GH#632): TRV602Z driver maps must win over generic variation, same as me167.
      if (me167Family || this.dpProfile === 'me167' || this.dpProfile === 'trv602z') {
        this._dynamicDpMappings = { ...config.dpMappings, ...driverMaps };
        this.log('[THERMOSTAT] [SYNC] me167/driver DP maps win over variation (P2594)');
      } else {
        this._dynamicDpMappings = config.dpMappings;
        this.log(`[THERMOSTAT] [SYNC] Using dynamic DP mappings: ${Object.keys(config.dpMappings).join(', ')}`);
      }
    }

    this.log(`[THERMOSTAT] [CFG] Protocol: ${config.protocol}`);
    this.log(`[THERMOSTAT] [AC] Endpoints: ${Object.keys(config.endpoints).join(', ')}`);
    this.log(`[THERMOSTAT] [ZB] ZCL Clusters: ${config.zclClusters.join(', ')}`);

    if (config.specialHandling) {
      this.log(`[THERMOSTAT] * Special handling: ${config.specialHandling}`);
    }
  }

  _detectProtocol() {
    const { applyIntelligentProtocol } = require('../protocol/IntelligentProtocolDetect');
    return applyIntelligentProtocol(this, this.zclNode);
  }

  async _migrateCapabilities() {
    for (const cap of this.thermostatCapabilities) {
      if (!this.hasCapability(cap)) {
        await this.addCapability(cap).catch(() => { });
      }
    }
  }

  _bumpMaxListeners(zclNode) {
    try {
      if (!zclNode?.endpoints) {return;}
      for (const ep of Object.values(zclNode.endpoints)) {
        if (typeof ep.setMaxListeners === 'function') {ep.setMaxListeners(50);}
        for (const c of Object.values(ep?.clusters || {})) {
          if (typeof c?.setMaxListeners === 'function') {c.setMaxListeners(50);}
        }
      }
    } catch (e) { this.log('[MAX-LISTENERS] Failed to bump:', e.message); }
  }

  /**
   * WHY(P2594 / Michaelp #2253): same Contre quoi as Cover P2363 -
   * UnifiedThermostatBase skips TuyaZigbeeDevice super.onNodeInit, so
   * tuyaEF00Manager was never created -> dpReport never hooked -> all caps null.
   * Soft-create + launchOnce + cluster fallback (Cover pattern).
   */
  async _setupTuyaDPMode() {
    if (!this.tuyaEF00Manager) {
      try {
        const TuyaEF00Manager = require('../tuya/TuyaEF00Manager');
        this.tuyaEF00Manager = TuyaEF00Manager.attachPrimary(this);
        this.log('[THERMOSTAT] [OK] TuyaEF00Manager created (P2594)');
      } catch (e) {
        this.log(`[THERMOSTAT] [WARN] TuyaEF00Manager create failed: ${e.message}`);
      }
    }
    if (this.tuyaEF00Manager) {
      if (typeof this.tuyaEF00Manager.on === 'function' && !this._thermoEf00DpHooked) {
        this._thermoEf00DpHooked = true;
        this.tuyaEF00Manager.on('dpReport', ({ dpId, value }) => this._handleDP(dpId, value));
      }
      const zcl = this.zclNode;
      if (zcl) {
        try {
          const TuyaEF00Manager = require('../tuya/TuyaEF00Manager');
          await TuyaEF00Manager.launchOnce(this, zcl);
          this.log('[THERMOSTAT] [OK] TuyaEF00Manager.launchOnce (P2594)');
        } catch (e) {
          this.log(`[THERMOSTAT] [WARN] TuyaEF00Manager.launchOnce failed: ${e.message}`);
        }
      }
      return;
    }
    // Direct cluster fallback when manager unavailable
    const ep = this.zclNode?.endpoints?.[1]?.clusters;
    const tc = ep?.tuya || ep?.[61184] || ep?.['61184'];
    if (!tc?.on || this._thermoClusterDpHooked) {return;}
    this._thermoClusterDpHooked = true;
    const h = (d) => {
      if (d?.dp === undefined) {return;}
      const r = Buffer.isBuffer(d.data)
        ? d.data.length === 1 ? d.data[0] : d.data.readUIntBE(0, Math.min(d.data.length, 4))
        : d.value ?? d.data;
      this._handleDP(d.dp, r);
    };
    try {
      tc.on('response', (_s, _t, d) => h(d));
      tc.on('dataReport', h);
      tc.on('reporting', h);
      this.log('[THERMOSTAT] Direct Tuya cluster listener (no manager)');
    } catch (_e) { /* soft */ }
  }

  _scheduleThermostatInitCommands() {
    (this.homey?.setTimeout ? this.homey.setTimeout.bind(this.homey) : globalThis.setTimeout)(async () => {
      if (this._destroyed) {return;}
      try {
        // Prefer live driver maps (me167) over stale variation wipe
        const maps = (this.dpProfile === 'me167' || this.dpProfile === 'trv602z') && this.dpMappings
          ? this.dpMappings
          : this._dynamicDpMappings || this.dpMappings || {};
        let dps = Object.keys(maps)
          .map(Number)
          .filter((d) => d > 0 && d < 200)
          .slice(0, 12);
        // WHY(P2596): me167 sacred DPs if maps empty/wrong at first fire
        // WHY(GH#632): TRV602Z queries setpoint/temp/battery, not DP15 (window).
        if ((this.dpProfile === 'me167' || this.dpProfile === 'trv602z') && !dps.includes(4)) {
          dps = this.dpProfile === 'trv602z' ? [2, 3, 4, 5, 6, 7] : [2, 3, 4, 5, 7, 13, 15, 35];
        }
        if (dps.length === 0) {return;}
        await tuyaDataQuery(this, dps, { logPrefix: '[THERMOSTAT-INIT]', silent: false, force: true });
        await new Promise((r) => this.homey.setTimeout(r, 500));
        await syncDeviceTime(this, { logPrefix: '[THERMOSTAT-TIME]' });
      } catch (e) {
        this.log('[THERMOSTAT-INIT] Init commands failed (non-critical):', e.message);
      }
    }, 3000);
  }

  async onEndDeviceAnnounce() {
    if (typeof super.onEndDeviceAnnounce === 'function') {await super.onEndDeviceAnnounce();}
    if (!this._isPureTuyaDP) {return;}
    const now = Date.now();
    const lastSync = this._lastTimeSyncAttempt || 0;
    if (now - lastSync < 5 * 60 * 1000) {return;}
    this._lastTimeSyncAttempt = now;
    syncDeviceTime(this, { logPrefix: '[THERMOSTAT-WAKE]', silent: true }).catch(() => {});
  }

  _setupZCLMode(zclNode) {
    const ep = zclNode?.endpoints?.[1];
    const thermostat = ep?.clusters?.thermostat || ep?.clusters?.hvacThermostat;
    if (thermostat) {
      thermostat.on('attr.localTemperature', async (v) => {
        if (this._destroyed) {return;}
        const temp = parseFloat(v) / 100;
        const prev = this.getCapabilityValue('measure_temperature');
        if (prev === temp) {return;}
        await this.safeSetCapabilityValue('measure_temperature', temp).catch(() => { });
      });
      thermostat.on('attr.occupiedHeatingSetpoint', async (v) => {
        const target = v / 100;
        const prev = this.getCapabilityValue('target_temperature');
        if (prev === target) {return;}
        await this.safeSetCapabilityValue('target_temperature', target).catch(() => { });
      });
    }
  }

  _handleDP(dpId, raw) {
    // P3656: Moes BHT-002 / ME81H.16 (_TZE284_ye5jkfsb) DP101 internal floor temperature
    try {
      const _rawVal = typeof raw === 'number' ? raw : Buffer.isBuffer(raw) ? raw.readIntBE(0, raw.length) : raw;
      if (Number(dpId) === 101 && require('../helpers/P3656Upstream').handleMoesBht002FloorDp(this, dpId, _rawVal)) {
        return;
      }
    } catch (_e) { /* soft */ }
    const mappings = this._dynamicDpMappings || this.dpMappings;
    const mapping = mappings[dpId];
    if (!mapping) {return;}

    let value = typeof raw === 'number' ? raw : Buffer.isBuffer(raw) ? raw.readIntBE(0, raw.length) : raw;
    // WHY P2278: Tuya VALUE often packs signed cal as unsigned 32-bit
    if (typeof value === 'number' && value > 0x7fffffff) {
      value -= 0x100000000;
    }
    if (mapping.smartDivisor === true && mapping.capability) {
      const { smartParse } = require('../managers/SmartDivisorManager');
      value = smartParse(value, dpId, {
        manufacturerName: this.getSetting('zb_manufacturer_name') || '',
        capability: mapping.capability,
        deviceId: this.getData()?.id || '',
      });
    } else if (mapping.divisor && typeof value === 'number') {
      value = value / mapping.divisor;
    }
    if (mapping.transform) {
      const _xf = typeof mapping.transform === 'object' && typeof mapping.transform.fromDevice === 'function'
        ? mapping.transform.fromDevice : mapping.transform;
      value = _xf(value);
    }

    // WHY: settings-only DPs (cal, min/max) must update Homey settings - not only capabilities
    if (mapping.setting && !mapping.capability) {
      if (value === null || value === undefined) {return;}
      // WHY(P3002): the TRV reported its own calibration register -> firmware applies the offset
      // to local temperature (Z2M TRV06/ME167: DP47 local_temperature_calibration is written
      // raw to the device, DP5 local_temperature is only ÷10) -> never add it again in the app.
      if (mapping.setting === 'temperature_calibration' || mapping.setting === 'temp_calibration') {
        this._markTrvCalibrationDeviceSide(`DP${dpId} echo`);
      }
      this.log(`[THERMOSTAT] DP${dpId} -> setting ${mapping.setting} = ${value}`);
      this.setSettings({ [mapping.setting]: value }).catch(() => {});
      return;
    }
    if (!mapping.capability) {return;}

    // Idea #4: Apply thermostat mode mapping
    if (mapping.capability === 'thermostat_mode' && typeof value === 'number') {
      const mappedMode = UnifiedThermostatBase.tuyaToHomeyMode(value);
      this.log(`[THERMOSTAT] Mode DP${dpId}: ${value} -> ${mappedMode}`);
      value = mappedMode;
    }

    // v5.6.2: Use intelligent validator for auto-correction
    if (value === null || value === undefined) {return;}

    if (this._valueValidator && mapping.capability) {
      const validation = this._valueValidator.validate(value, mapping.capability);

      if (!validation.isValid) {
        this.log(`[VALIDATOR] [ERR] ${mapping.capability}: ${validation.message}`);
        return;
      }

      if (validation.correction) {
        this.log(`[VALIDATOR] [FIX] ${mapping.capability}: ${validation.message}`);
        value = validation.correctedValue;
      }
    }

    // WHY(P3002): TRV calibration is applied exactly once, inside safeSetCapabilityValue via the
    // _applyCalibration override below (was: here AND again in safeSet -> offset doubled).

    // v5.5.118: Use safe setter with dynamic capability addition
    this.safeSetCapabilityValue(mapping.capability, value);
  }

  /**
   * WHY P2278: TX for writable setting DPs (temp_calibration / temperature_calibration)
   * Uses mapping.divisor so ogx8u5z6 tenths (÷10) and ME167 whole-degrees (÷1) both work.
   */
  async onSettings({ oldSettings, newSettings, changedKeys }) {
    if (typeof super.onSettings === 'function') {
      await super.onSettings({ oldSettings, newSettings, changedKeys });
    }
    const mappings = this._dynamicDpMappings || this.dpMappings || {};
    const calKeys = ['temperature_calibration', 'temp_calibration'];
    for (const key of changedKeys || []) {
      if (!calKeys.includes(key)) {continue;}
      const candidates = Object.entries(mappings)
        .filter(([, m]) => m.setting === key || (calKeys.includes(m.setting) && calKeys.includes(key)))
        .sort((a, b) => Number(a[0]) - Number(b[0]));
      // Prefer highest DP id (47 over 27) when both map to calibration
      const pick = candidates[candidates.length - 1];
      if (!pick) {continue;}
      const targetDp = Number(pick[0]);
      const divisor = pick[1].divisor || 1;
      const human = Number(newSettings[key]);
      if (!Number.isFinite(human)) {continue;}
      const dpValue = Math.round(human * divisor);
      let calTxOk = false;
      if (this.tuyaEF00Manager?.sendDP) {
        await this.tuyaEF00Manager.sendDP(targetDp, dpValue, 'value').then(() => { calTxOk = true; }).catch((e) => {
          this.log(`[THERMOSTAT] cal TX DP${targetDp} failed:`, e.message);
        });
      } else if (typeof this._sendTuyaDP === 'function') {
        await this._sendTuyaDP(targetDp, dpValue, 'value').then(() => { calTxOk = true; }).catch(() => {});
      }
      // WHY(P3002): accepted by the TRV -> the firmware owns the offset (see _handleDP echo).
      if (calTxOk) {this._markTrvCalibrationDeviceSide(`DP${targetDp} TX`);}
      this.log(`[THERMOSTAT] cal TX DP${targetDp}=${dpValue} (human=${human}, ×${divisor})`);
    }
    return true;
  }

  /**
   * v5.5.118: Capabilities that can be dynamically added for thermostats
   */
  static get DYNAMIC_CAPABILITIES() {
    return [
      'target_temperature', 'measure_temperature', 'measure_humidity',
      'thermostat_mode'
    ];
  }

  // ===============================================================================
  // Idea #4: THERMOSTAT MODE MAPPING
  // ===============================================================================
  // Comprehensive mapping of Tuya thermostat modes to ZCL HVAC modes
  // Based on Zigbee2MQTT converters and Tuya developer documentation

  /**
   * Tuya thermostat mode mappings
   * Maps Tuya DP values to Homey thermostat_mode values
   * and provides reverse mapping for sending commands
   */
  static THERMOSTAT_MODE_MAP = {
    // Standard Tuya modes (DP4 or DP6)
    0: 'auto',           // Schedule/Program mode
    1: 'manual',         // Manual mode
    2: 'off',            // Away/Off mode
    3: 'heat',           // Boost/Comfort mode
    4: 'cool',           // Eco mode (some devices)
    5: 'dry',            // Dry mode (dehumidifier)
    6: 'fan_only',       // Fan only mode
    7: 'sleep',          // Sleep mode
    8: 'turbo',          // Turbo mode
    9: 'eco',            // Eco mode (alternative)
    10: 'auto',          // Alternative auto
    11: 'heat',          // Alternative heat
    12: 'cool',          // Alternative cool
    13: 'dry',           // Alternative dry
    14: 'fan_only',      // Alternative fan_only
    15: 'sleep',         // Alternative sleep
  };

  /**
   * Reverse mapping: Homey mode -> Tuya DP value
   * Used when sending mode commands to device
   */
  static HOMEY_TO_TUYA_MODE = {
    'auto': 0,
    'heat': 3,
    'cool': 4,
    'off': 2,
    'dry': 5,
    'fan_only': 6,
    'sleep': 7,
    'turbo': 8,
    'eco': 9,
    'manual': 1,
  };

  /**
   * Convert Tuya DP value to Homey thermostat mode
   * @param {number} tuyaValue - Tuya DP value
   * @returns {string} Homey thermostat mode
   */
  static tuyaToHomeyMode(tuyaValue) {
    return UnifiedThermostatBase.THERMOSTAT_MODE_MAP[tuyaValue] || 'auto';
  }

  /**
   * Convert Homey thermostat mode to Tuya DP value
   * @param {string} homeyMode - Homey thermostat mode
   * @returns {number} Tuya DP value
   */
  static homeyToTuyaMode(homeyMode) {
    return UnifiedThermostatBase.HOMEY_TO_TUYA_MODE[homeyMode] ?? 0;
  }


  _registerCapabilityListeners() {
    if (this.hasCapability('target_temperature')) {
      this.registerCapabilityListener('target_temperature', async (value) => {
        if (typeof this.markAppCommand === 'function') {this.markAppCommand(1, value);}
        if (this._isPureTuyaDP && this.tuyaEF00Manager) {
          const mappings = this._dynamicDpMappings || this.dpMappings;
          let targetDP = 2;
          let divisor = 10;
          for (const [dp, m] of Object.entries(mappings)) {
            if (m.capability === 'target_temperature') {
              targetDP = Number(dp);
              divisor = m.divisor || 1;
              break;
            }
          }
          await this.tuyaEF00Manager.sendDP(targetDP, Math.round(value * divisor), 'value');
        }
      });
    }

    // Idea #4: Thermostat mode listener
    if (this.hasCapability('thermostat_mode')) {
      this.registerCapabilityListener('thermostat_mode', async (value) => {
        this.log(`[THERMOSTAT] Mode command: ${value}`);
        if (typeof this.markAppCommand === 'function') {this.markAppCommand(2, value);}

        if (this._isPureTuyaDP && this.tuyaEF00Manager) {
          const mappings = this._dynamicDpMappings || this.dpMappings;
          let modeDP = 4; // Default mode DP
          let divisor = 1;

          for (const [dp, m] of Object.entries(mappings)) {
            if (m.capability === 'thermostat_mode' || m.internal === 'system_mode') {
              modeDP = Number(dp);
              divisor = m.divisor || 1;
              break;
            }
          }

          // Convert Homey mode to Tuya value
          const tuyaValue = UnifiedThermostatBase.homeyToTuyaMode(value);
          this.log(`[THERMOSTAT] Sending mode DP${modeDP}: ${value} -> ${tuyaValue}`);

          await this.tuyaEF00Manager.sendDP(modeDP, Math.round(tuyaValue * divisor), 'value');
        }
      });
    }
  }

  async registerCapability(cap, cluster, opts) {
    if (this._isPureTuyaDP) {return;}
    return super.registerCapability(cap, cluster, opts);
  }

  /**
   * v9.1.2: Cleanup pending valve retry timers on device deletion
   */
  async onDeleted() {
    // Clear pending valve retry timer to prevent post-deletion callbacks
    if (this._valveState?.pendingRetry) {
      clearTimeout(this._valveState.pendingRetry);
      this._valveState.pendingRetry = null;
    }
    try {
      if (this.tuyaEF00Manager && typeof this.tuyaEF00Manager.removeAllListeners === 'function') {
        this.tuyaEF00Manager.removeAllListeners('dpReport');
      }
    } catch (_e) { /* soft */ }
    if (super.onDeleted) { await super.onDeleted(); }
  }

  // ===============================================================================
  // v9.1.0: VALVE POSITION VALIDATION & RETRY LOGIC (Issue #6)
  // Fixes TRV valves not fully opening/closing or responding slowly
  // ===============================================================================

  /**
   * Valve position validation state
   */
  _valveState = {
    currentPosition: null,
    targetPosition: null,
    lastCommandTime: 0,
    retryCount: 0,
    maxRetries: 3,
    retryDelayMs: 2000,
    pendingRetry: null
  };

  /**
   * Validate valve position value
   * Returns true if valid, false if suspicious
   */
  _validateValvePosition(position) {
    if (typeof position !== 'number') {return false;}

    // Valve position must be 0-100
    if (position < 0 || position > 100) {
      this.log(`[VALVE] Invalid position: ${position} (out of range)`);
      return false;
    }

    // Check for NaN or infinite
    if (isNaN(position) || !isFinite(position)) {
      this.log(`[VALVE] Invalid position: ${position} (NaN/Infinity)`);
      return false;
    }

    return true;
  }

  /**
   * Set valve position with validation and retry logic
   * Called when setting dim.valve capability
   */
  async _setValvePosition(position) {
    if (!this._validateValvePosition(position)) {
      return false;
    }

    const now = Date.now();
    const state = this._valveState;

    // Debounce rapid commands (minimum 500ms between commands)
    if (now - state.lastCommandTime < 500) {
      this.log(`[VALVE] Command debounced (${now - state.lastCommandTime}ms since last)`);
      return false;
    }

    state.targetPosition = position;
    state.lastCommandTime = now;
    state.retryCount = 0;

    return await this._executeValveCommand(position);
  }

  /**
   * Execute valve command with retry logic
   */
  async _executeValveCommand(position) {
    const state = this._valveState;

    try {
      // Send command via Tuya DP
      if (this._isPureTuyaDP && this.tuyaEF00Manager) {
        // Find valve DP mapping
        const mappings = this._dynamicDpMappings || this.dpMappings;
        let valveDP = 7; // Default valve DP
        let divisor = 1;

        for (const [dp, m] of Object.entries(mappings)) {
          if (m.capability === 'dim.valve') {
            valveDP = Number(dp);
            divisor = m.divisor || 1;
            break;
          }
        }

        // Send valve position command
        const dpValue = Math.round(position * divisor);
        await this.tuyaEF00Manager.sendDP(valveDP, dpValue, 'value');

        this.log(`[VALVE] Command sent: DP${valveDP} = ${dpValue} (${position}%)`);
        state.currentPosition = position;
        state.retryCount = 0;

        // Schedule verification after delay
        (this.homey?.setTimeout ? this.homey.setTimeout.bind(this.homey) : globalThis.setTimeout)(() => {
          if (this._destroyed) {return;}
          this._verifyValvePosition();
        }, 3000);

        return true;
      }

      // For ZCL mode, use standard dimmer control
      if (this.hasCapability('dim')) {
        await this.safeSetCapabilityValue('dim', position / 100);
        state.currentPosition = position;
        return true;
      }

      return false;
    } catch (err) {
      this.log(`[VALVE] Command failed: ${err.message}`);

      // Retry logic
      state.retryCount++;
      if (state.retryCount <= state.maxRetries) {
        this.log(`[VALVE] Retrying (${state.retryCount}/${state.maxRetries}) in ${state.retryDelayMs}ms`);

        state.pendingRetry = (this.homey?.setTimeout ? this.homey.setTimeout.bind(this.homey) : globalThis.setTimeout)(async () => {
          if (this._destroyed) {return;}
          await this._executeValveCommand(position);
        }, state.retryDelayMs);

        return false;
      } else {
        this.log(`[VALVE] Max retries exceeded (${state.maxRetries})`);
        state.retryCount = 0;
        return false;
      }
    }
  }

  /**
   * Verify valve position after command
   */
  async _verifyValvePosition() {
    try {
      // Request current valve position
      if (this._isPureTuyaDP && this.tuyaEF00Manager) {
        const mappings = this._dynamicDpMappings || this.dpMappings;
        let valveDP = 7;

        for (const [dp, m] of Object.entries(mappings)) {
          if (m.capability === 'dim.valve') {
            valveDP = Number(dp);
            break;
          }
        }

        await this.tuyaEF00Manager.requestDP(valveDP);
      }
    } catch (err) {
      this.log(`[VALVE] Verification failed: ${err.message}`);
    }
  }

  /**
   * Get valve diagnostics
   */
  getValveDiagnostics() {
    return {
      currentPosition: this._valveState.currentPosition,
      targetPosition: this._valveState.targetPosition,
      lastCommandTime: this._valveState.lastCommandTime,
      retryCount: this._valveState.retryCount,
      timeSinceLastCommand: Date.now() - this._valveState.lastCommandTime
    };
  }

  // ===============================================================================
  // v9.1.0: AUTOMATIC TEMPERATURE CALIBRATION (Issue #3)
  // Fixes TRVs reporting temperatures off by 1-3C
  // ===============================================================================

  /**
   * Known TRV temperature offsets based on community reports and Z2M quirks
   * These are manufacturer-specific calibration values
   */
  static TRV_TEMPERATURE_OFFSETS = {
    // Moes TRVs - known to report ~1.5C high
    '_TZE200_aoclfnxz': { offset: -1.5, notes: 'Moes BRT-100 TRV' },
    '_TZE200_b6wax7g': { offset: -1.0, notes: 'Moes TRV variant' },
    '_TZE200_cylmjbpy': { offset: -1.2, notes: 'Moes TRV' },
    '_TZE200_9hapitdz': { offset: -1.5, notes: 'Moes TRV' },

    // Tuya TRVs - known to report ~0.5-1C low
    '_TZE200_zArcvqc4': { offset: 0.8, notes: 'Tuya TRV' },
    '_TZE200_mw1izcrm': { offset: 0.5, notes: 'Tuya TRV' },

    // TuYa variants
    '_TZE204_xbgoqnz': { offset: -0.8, notes: 'TuYa TRV variant' },
    '_TZE200_bop2baxg': { offset: 1.0, notes: 'TuYa TRV' },

    // SEA801 - known to report ~2C high
    '_TZE200_c2tem7de': { offset: -2.0, notes: 'SEA801 TRV' },
    '_TZE200_6sc3mycf': { offset: -2.0, notes: 'SEA801 variant' },

    // Danfoss - known to report ~0.5C low
    '_TZE200_p3dbf6xi': { offset: 0.5, notes: 'Danfoss TRV' },

    // Eurotronic - known accurate but slight offset
    '_TZE200_vhybridi': { offset: 0.3, notes: 'Eurotronic Spirit TRV' },

    // GTZ06 - known to report ~1C high
    '_TZE200_gdxfmkkp': { offset: -1.0, notes: 'GTZ06 TRV' },
    '_TZE200_z6larmhs': { offset: -1.0, notes: 'GTZ06 variant' },
  };

  /**
   * Apply automatic temperature calibration based on known TRV quirks
   * Called when setting measure_temperature capability
   */
  _applyTrvTemperatureCalibration(temperature) {
    if (typeof temperature !== 'number') {return temperature;}

    const settings = this.getSettings?.() || {};
    const store = this.getStore?.() || {};
    const data = this.getData?.() || {};

    const manufacturerName = settings.zb_manufacturer_name ||
                             store.manufacturerName ||
                             data.manufacturerName || '';

    // Check for user-configured manual offset first (takes precedence)
    const manualOffset = parseFloat(settings.temperature_calibration) || 0;
    if (manualOffset !== 0) {
      // WHY(P3002): offset already applied by the TRV firmware -> app adds nothing.
      if (this._isTrvCalibrationDeviceSide()) {return temperature;}
      return Math.round((temperature + manualOffset) * 10) / 10;
    }

    // Check for known TRV quirks offset
    const mfrLower = normalizeCI(manufacturerName);
    const trvQuirk = UnifiedThermostatBase.TRV_TEMPERATURE_OFFSETS[mfrLower];

    if (trvQuirk) {
      const calibrated = Math.round((temperature + trvQuirk.offset) * 10) / 10;
      this.log(`[THERMOSTAT-CAL] Applied ${trvQuirk.notes} offset: ${trvQuirk.offset}C (${temperature} -> ${calibrated})`);
      return calibrated;
    }

    return temperature;
  }

  /**
   * P3002: single calibration point for thermostats/TRVs. safeSetCapabilityValue calls this.
   * - measure_temperature -> TRV calibration (manual offset, or known TRV quirk) once
   * - target_temperature / other setpoints -> never offset
   * - everything else (measure_temperature.*, humidity...) -> base behaviour
   */
  _applyCalibration(capability, value, opts) {
    if (typeof value !== 'number') {return value;}
    if (capability === 'measure_temperature') {
      const out = this._applyTrvTemperatureCalibration(value);
      if (!(opts && opts.forSet)) {
        try { require('../helpers/CalibrationLedger').mark(this, capability, value, out); } catch (_e) { /* optional */ }
      }
      return out;
    }
    if (typeof capability === 'string' && capability.startsWith('target_')) {return value;}
    return super._applyCalibration(capability, value, opts);
  }

  _isTrvCalibrationDeviceSide() {
    if (this._trvCalDeviceSide === true) {return true;}
    try {
      if (this.getStoreValue?.('trv_cal_device_side') === true) {
        this._trvCalDeviceSide = true;
        return true;
      }
    } catch (_e) { /* store optional */ }
    return false;
  }

  _markTrvCalibrationDeviceSide(reason) {
    if (this._trvCalDeviceSide === true) {return;}
    this._trvCalDeviceSide = true;
    this.log?.(`[THERMOSTAT-CAL] P3002 device-side calibration (${reason}) -> app offset off`);
    try { Promise.resolve(this.setStoreValue?.('trv_cal_device_side', true)).catch(() => {}); } catch (_e) { /* optional */ }
  }

  /**
   * Get current temperature calibration info for diagnostics
   */
  getTemperatureCalibrationInfo() {
    const settings = this.getSettings?.() || {};
    const store = this.getStore?.() || {};
    const data = this.getData?.() || {};

    const manufacturerName = settings.zb_manufacturer_name ||
                             store.manufacturerName ||
                             data.manufacturerName || '';

    const mfrLower = normalizeCI(manufacturerName);
    const trvQuirk = UnifiedThermostatBase.TRV_TEMPERATURE_OFFSETS[mfrLower];
    const manualOffset = parseFloat(settings.temperature_calibration) || 0;

    return {
      manufacturerName,
      hasManualOffset: manualOffset !== 0,
      manualOffset,
      hasKnownQuirk: !!trvQuirk,
      quirkOffset: trvQuirk?.offset || 0,
      quirkNotes: trvQuirk?.notes || null,
      activeOffset: manualOffset !== 0 ? manualOffset : trvQuirk?.offset || 0
    };
  }

  // ===============================================================================
  // v9.1.0: CHILD LOCK & WINDOW DETECTION (Issue #7)
  // Fixes TRV features that cannot be toggled via external control
  // ===============================================================================

  /**
   * Known child lock DP mappings by manufacturer
   * Based on Z2M device definitions and community reports
   */
  static CHILD_LOCK_DP_MAP = {
    // Moes TRVs - DP101 for child lock
    '_TZE200_aoclfnxz': { dp: 101, type: 'boolean', notes: 'Moes BRT-100' },
    '_TZE200_b6wax7g': { dp: 101, type: 'boolean', notes: 'Moes variant' },

    // Tuya TRVs - DP40 for child lock
    '_TZE200_zArcvqc4': { dp: 40, type: 'lock', notes: 'Tuya TRV' },
    '_TZE200_mw1izcrm': { dp: 40, type: 'lock', notes: 'Tuya TRV' },

    // Danfoss - DP40 for child lock
    '_TZE200_p3dbf6xi': { dp: 40, type: 'lock', notes: 'Danfoss TRV' },

    // Eurotronic - DP40 for child lock
    '_TZE200_vhybridi': { dp: 40, type: 'lock', notes: 'Eurotronic Spirit' },

    // GTZ06 - DP101 for child lock
    '_TZE200_gdxfmkkp': { dp: 101, type: 'boolean', notes: 'GTZ06 TRV' },
    '_TZE200_z6larmhs': { dp: 101, type: 'boolean', notes: 'GTZ06 variant' },
  };

  /**
   * Known window detection DP mappings by manufacturer
   */
  static WINDOW_DETECTION_DP_MAP = {
    // Moes TRVs - DP102 for window detection
    '_TZE200_aoclfnxz': { dp: 102, type: 'boolean', notes: 'Moes BRT-100' },
    '_TZE200_b6wax7g': { dp: 102, type: 'boolean', notes: 'Moes variant' },

    // Tuya TRVs - DP8 for window detection
    '_TZE200_zArcvqc4': { dp: 8, type: 'boolean', notes: 'Tuya TRV' },
    '_TZE200_mw1izcrm': { dp: 8, type: 'boolean', notes: 'Tuya TRV' },

    // Danfoss - DP8 for window detection
    '_TZE200_p3dbf6xi': { dp: 8, type: 'boolean', notes: 'Danfoss TRV' },

    // Eurotronic - DP8 for window detection
    '_TZE200_vhybridi': { dp: 8, type: 'boolean', notes: 'Eurotronic Spirit' },

    // GTZ06 - DP102 for window detection
    '_TZE200_gdxfmkkp': { dp: 102, type: 'boolean', notes: 'GTZ06 TRV' },
    '_TZE200_z6larmhs': { dp: 102, type: 'boolean', notes: 'GTZ06 variant' },
  };

  /**
   * Set child lock state
   * @param {boolean} locked - true to lock, false to unlock
   */
  async setChildLock(locked) {
    try {
      const settings = this.getSettings?.() || {};
      const store = this.getStore?.() || {};
      const data = this.getData?.() || {};

      const manufacturerName = settings.zb_manufacturer_name ||
                               store.manufacturerName ||
                               data.manufacturerName || '';

      const mfrLower = normalizeCI(manufacturerName);
      const lockConfig = UnifiedThermostatBase.CHILD_LOCK_DP_MAP[mfrLower];

      if (lockConfig && this._isPureTuyaDP && this.tuyaEF00Manager) {
        let dpValue;
        if (lockConfig.type === 'lock') {
          // Lock/Unlock type: 0=unlocked, 1=locked
          dpValue = locked ? 1 : 0;
        } else {
          // Boolean type: true=locked, false=unlocked
          dpValue = locked ? 1 : 0;
        }

        await this.tuyaEF00Manager.sendDP(lockConfig.dp, dpValue, 'value');
        this.log(`[THERMOSTAT] Child lock set to ${locked ? 'LOCKED' : 'UNLOCKED'} (DP${lockConfig.dp})`);

        // Update settings
        await this.setSettings({ child_lock: locked }).catch(() => {});

        return true;
      }

      // Fallback to default DP40
      if (this._isPureTuyaDP && this.tuyaEF00Manager) {
        const dpValue = locked ? 1 : 0;
        await this.tuyaEF00Manager.sendDP(40, dpValue, 'value');
        this.log(`[THERMOSTAT] Child lock set to ${locked ? 'LOCKED' : 'UNLOCKED'} (DP40 default)`);
        await this.setSettings({ child_lock: locked }).catch(() => {});
        return true;
      }

      this.log(`[THERMOSTAT] Child lock command ignored (no Tuya DP manager)`);
      return false;
    } catch (err) {
      this.error(`[THERMOSTAT] Child lock failed: ${err.message}`);
      return false;
    }
  }

  /**
   * Set window detection state
   * @param {boolean} enabled - true to enable, false to disable
   */
  async setWindowDetection(enabled) {
    try {
      const settings = this.getSettings?.() || {};
      const store = this.getStore?.() || {};
      const data = this.getData?.() || {};

      const manufacturerName = settings.zb_manufacturer_name ||
                               store.manufacturerName ||
                               data.manufacturerName || '';

      const mfrLower = normalizeCI(manufacturerName);
      const detectionConfig = UnifiedThermostatBase.WINDOW_DETECTION_DP_MAP[mfrLower];

      if (detectionConfig && this._isPureTuyaDP && this.tuyaEF00Manager) {
        const dpValue = enabled ? 1 : 0;
        await this.tuyaEF00Manager.sendDP(detectionConfig.dp, dpValue, 'value');
        this.log(`[THERMOSTAT] Window detection set to ${enabled ? 'ENABLED' : 'DISABLED'} (DP${detectionConfig.dp})`);

        // Update settings
        await this.setSettings({ window_detection: enabled }).catch(() => {});

        return true;
      }

      // Fallback to default DP8
      if (this._isPureTuyaDP && this.tuyaEF00Manager) {
        const dpValue = enabled ? 1 : 0;
        await this.tuyaEF00Manager.sendDP(8, dpValue, 'value');
        this.log(`[THERMOSTAT] Window detection set to ${enabled ? 'ENABLED' : 'DISABLED'} (DP8 default)`);
        await this.setSettings({ window_detection: enabled }).catch(() => {});
        return true;
      }

      this.log(`[THERMOSTAT] Window detection command ignored (no Tuya DP manager)`);
      return false;
    } catch (err) {
      this.error(`[THERMOSTAT] Window detection failed: ${err.message}`);
      return false;
    }
  }

  /**
   * Get child lock/window detection diagnostics
   */
  getChildLockWindowDetectionInfo() {
    const settings = this.getSettings?.() || {};
    const store = this.getStore?.() || {};
    const data = this.getData?.() || {};

    const manufacturerName = settings.zb_manufacturer_name ||
                             store.manufacturerName ||
                             data.manufacturerName || '';

    const mfrLower = normalizeCI(manufacturerName);
    const lockConfig = UnifiedThermostatBase.CHILD_LOCK_DP_MAP[mfrLower];
    const windowConfig = UnifiedThermostatBase.WINDOW_DETECTION_DP_MAP[mfrLower];

    return {
      manufacturerName,
      childLock: {
        configured: !!lockConfig,
        dp: lockConfig?.dp || 40,
        type: lockConfig?.type || 'lock',
        currentValue: settings.child_lock || false,
        notes: lockConfig?.notes || 'default DP40'
      },
      windowDetection: {
        configured: !!windowConfig,
        dp: windowConfig?.dp || 8,
        type: windowConfig?.type || 'boolean',
        currentValue: settings.window_detection || false,
        notes: windowConfig?.notes || 'default DP8'
      }
    };
  }
}

module.exports = UnifiedThermostatBase;
