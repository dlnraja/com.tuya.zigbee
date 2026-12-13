'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {


const UnifiedPlugBase = require('../../lib/devices/UnifiedPlugBase');
const { getDeviceConfig, transformDpValue, ENERGY_CONFIGS } = require('../../lib/configs/IntelligentDeviceConfig');
const { setupSonoffEnergy } = require('../../lib/mixins/SonoffEnergyMixin');
// P3580: module-level helper for _p3574LazyAuthority (the onNodeInit const was block-scoped -> ReferenceError swallowed, authority never attached lazily)
const { includesCI: _includesCI } = require('../../lib/utils/TuyaNormalizer');
const VirtualButtonMixin = require('../../lib/mixins/VirtualButtonMixin');
const PhysicalButtonMixin = require('../../lib/mixins/PhysicalButtonMixin');

/**
 * +==============================================================================+
 * |      ENERGY MONITOR PLUG - v5.5.255 INTELLIGENT ENERGY MANAGEMENT           |
 * +==============================================================================+
 * |  - Auto-detects energy meter type per manufacturerName                       |
 * |  - Supports ZCL (TS011F) and Tuya DP (TS0601) protocols                     |
 * |  - Dynamic divisors for power/voltage/current/energy                         |
 * |  - Intelligent mode for mixed protocol devices                        |
 * +==============================================================================+
 */

// ===============================================================================
// ENERGY DEVICE CONFIGURATION DATABASE
// ===============================================================================

const ENERGY_DEVICE_CONFIGS = {
  // Type A: Standard Tuya DP Energy (TS0601) - DP 17/18/19/20
  'TUYA_DP_STANDARD': {
    sensors: [
      '_TZE200_byzdayie', '_TZE200_fsb6zw01', '_TZE200_ewxhg6o9',
      '_TZE204_byzdayie', '_TZE204_fsb6zw01'
    ],
    protocol: 'tuya',
    dpMap: {
      1: { cap: 'onoff', type: 'bool' },
      17: { cap: 'measure_current', smartDivisor: true },     // mA -> A
      18: { cap: 'measure_power', smartDivisor: true },         // dW -> W
      19: { cap: 'measure_voltage', smartDivisor: true },       // dV -> V
      20: { cap: 'meter_power', smartDivisor: true },          // Wh*100 -> kWh
      23: { cap: 'meter_power.exported', divisor: 100 },       // Energy produced/exported (kWh ÷ 100)
    }
  },

  // Type B: Tuya DP Alt Energy - DP 9/16/17/18/19
  'TUYA_DP_ALT': {
    sensors: [
      '_TZE200_bkkmqmyo', '_TZE200_eaac7dkw', '_TZE204_bkkmqmyo',
      '_TZE200_lsanae15', '_TZE204_lsanae15', '_TZE200_tz32mtza'
    ],
    protocol: 'tuya',
    dpMap: {
      1: { cap: 'onoff', type: 'bool' },
      9: { cap: 'meter_power', smartDivisor: true },           // Total energy
      16: { cap: 'onoff', type: 'bool' },                // Switch state alt
      17: { cap: 'meter_power', smartDivisor: true },          // Energy channel
      18: { cap: 'measure_power', smartDivisor: true },         // Power
      19: { cap: 'measure_current', smartDivisor: true },     // Current mA
      20: { cap: 'measure_voltage', smartDivisor: true },       // Voltage
      23: { cap: 'meter_power.exported', divisor: 100 },       // Energy produced/exported (kWh ÷ 100)
    }
  },

  // Type C: ZCL Electrical Measurement (TS011F standard + Sonoff)
  'ZCL_ELECTRICAL': {
    sensors: [
      '_TZ3000_cphmq0q7', '_TZ3000_dpo1ysak', '_TZ3000_ew3ldmgx',
      '_TZ3000_gjnozsaz', '_TZ3000_gvn91tmx', '_TZ3000_hkuahi4e',
      '_TZ3000_iv6ph5tr', '_TZ3000_jvovfwyk', '_TZ3000_kdi2o9m6',
      '_TZ3000_mlswgkc3', '_TZ3000_okaz9tjs', '_TZ3000_ps3dmato',
      '_TZ3000_qeuvnohg', '_TZ3000_rdtixbnu', '_TZ3000_typdpbpg',
      '_TZ3000_upjrsxh1', '_TZ3000_w0qqde0g', '_TZ3210_w0qqde0g', '_TZ3000_waho4ber',
      '_TZ3000_zloso4jk', '_TZ3000_5f43h46b', '_TZ3000_cehuw1lw',
      '_TZ3000_g5xawfcq', '_TZ3000_hdopuwv6', '_TZ3000_mraovvmm',
      '_TZ3000_ss98ec5d', '_TZ3000_uwkja6z1', '_TZ3000_yujkchbz',
      '_TZ3000_wzmuk9ai', '_TZ3000_ww6drja5',
      '_TZ3210_xzhnra8x',  // v5.11.17: Reports in Watts/Volts (divisor 1)
      'SONOFF', 'Sonoff',  // Sonoff S60ZBTPF/S60ZBTPG/S60ZBTPE
    ],
    protocol: 'zcl',
    clusters: {
      electrical: 0x0B04,
      metering: 0x0702,
    },
    zclAttrs: {
      power: { cluster: 0x0B04, attr: 'activePower', divisor: 10 },
      voltage: { cluster: 0x0B04, attr: 'rmsVoltage', divisor: 10 },
      current: { cluster: 0x0B04, attr: 'rmsCurrent', divisor: 1000 },
      energy: { cluster: 0x0702, attr: 'currentSummDelivered', divisor: 100 },
    }
  },

  // Type D: ZCL with different divisors (Silvercrest/Lidl)
  'ZCL_SILVERCREST': {
    sensors: [
      '_TZ3000_1obwwnmq', '_TZ3000_vtscrpmw', '_TZ3000_ksw8qtmt',
      '_TZ3000_u5u4cakc'
    ],
    protocol: 'zcl',
    clusters: {
      electrical: 0x0B04,
    },
    zclAttrs: {
      power: { cluster: 0x0B04, attr: 'activePower', divisor: 1 },    // No divisor
      voltage: { cluster: 0x0B04, attr: 'rmsVoltage', divisor: 10 },
      current: { cluster: 0x0B04, attr: 'rmsCurrent', divisor: 1000 },
    }
  },

  // Type E: BlitzWolf / Nous style (different DP order)
  'TUYA_BLITZWOLF': {
    sensors: [
'_TZE200_wfxuhoea'],
    protocol: 'tuya',
    dpMap: {
      1: { cap: 'onoff', type: 'bool' },
      9: { cap: 'meter_power', smartDivisor: true },
      17: { cap: 'measure_voltage', smartDivisor: true },       // Voltage first
      18: { cap: 'measure_current', smartDivisor: true },     // Then current
      19: { cap: 'measure_power', smartDivisor: true },         // Then power
      23: { cap: 'meter_power.exported', divisor: 100 },       // Energy produced/exported (kWh ÷ 100)
    }
  },

  // Type F: 3-Phase Energy Meter
  'TUYA_3PHASE': {
    sensors: [
      '_TZE200_nphsqjnz', '_TZE204_nphsqjnz', '_TZE200_v9hkz2up'
    ],
    protocol: 'tuya',
    dpMap: {
      1: { cap: 'onoff', type: 'bool' },
      6: { cap: null, internal: 'report_interval' },
      101: { cap: 'measure_power', smartDivisor: true },        // Total power
      102: { cap: 'measure_power.phase_a', smartDivisor: true },
      103: { cap: 'measure_power.phase_b', smartDivisor: true },
      104: { cap: 'measure_power.phase_c', smartDivisor: true },
      105: { cap: 'measure_voltage', smartDivisor: true },
      106: { cap: 'measure_voltage.phase_a', smartDivisor: true },
      107: { cap: 'measure_voltage.phase_b', smartDivisor: true },
      108: { cap: 'measure_voltage.phase_c', smartDivisor: true },
      109: { cap: 'meter_power', smartDivisor: true },
      23: { cap: 'meter_power.exported', divisor: 100 },       // Energy produced/exported (kWh ÷ 100)
    }
  },
};

// Build manufacturer -> config lookup
const ENERGY_CONFIG_MAP = {};
for (const [configName, config] of Object.entries(ENERGY_DEVICE_CONFIGS)) {
  for (const mfr of config.sensors || []) {
    ENERGY_CONFIG_MAP[mfr] = { ...config, configName };
  }
}

// Get config for manufacturer
function getEnergyConfig(manufacturerName) {
  return ENERGY_CONFIG_MAP[manufacturerName] || ENERGY_DEVICE_CONFIGS.TUYA_DP_STANDARD;
}

class EnergyMonitorPlugDevice extends PhysicalButtonMixin(VirtualButtonMixin(UnifiedPlugBase)) {

  get mainsPowered() { return true; }
  // v9.7.3: Specialized Energy Monitoring Plug
  // Leverages UnifiedPlugBase for hybrid ZCL/Tuya orchestration while
  // maintaining specialized manufacturer-specific DP/ZCL configurations.

  // v5.11.25: Override ZCL energy divisors for devices that report in actual units
  get zclEnergyDivisors() {
    const mfr = this.getSetting?.('zb_manufacturer_name') || this.getData()?.manufacturerName || '';
    const directUnitMfrs = ['_TZ3210_xzhnra8x', '_TZ3210_w0qqde0g'];
    
    // Get base divisors from parent (handles user scaling)
    const baseDivisors = super.zclEnergyDivisors;
    
    // Override for specific devices that don't need the /10 or /1000 base divisors
    if (directUnitMfrs.includes(mfr)) {
      const powerScale = parseFloat(this.getSetting?.('power_scale')) || 1;
      const voltageScale = parseFloat(this.getSetting?.('voltage_scale')) || 1;
      const currentScale = parseFloat(this.getSetting?.('current_scale')) || 1;
      
      return {
        ...baseDivisors,
        power: 1 / powerScale,
        voltage: 1 / voltageScale,
        current: 1000 / currentScale // Current is still usually mA -> A
      };
    }
      
    return baseDivisors;
  }

  /**
   * v5.5.255: Get energy device configuration
   */
  _getEnergyConfig() {
    if (!this._energyConfig) {
      const mfr = this.getSetting?.('zb_manufacturer_name') || this.getData()?.manufacturerName || '';
      this._energyConfig = getEnergyConfig(mfr);
    }
    return this._energyConfig;
  }

  /**
   * v5.5.255: Dynamic capabilities based on config
   */
  get plugCapabilities() {
    const config = this._getEnergyConfig();
    const caps = ['onoff'];

    // Add capabilities from DP mappings
    if (config.dpMap) {
      for (const dp of Object.values(config.dpMap)) {
        if (dp.cap && !caps.includes(dp.cap) && !dp.cap.includes('.')) {
          caps.push(dp.cap);
        }
      }
    }

    // Add capabilities from ZCL attributes
    if (config.zclAttrs) {
      const attrToCap = {
        power: 'measure_power',
        voltage: 'measure_voltage',
        current: 'measure_current',
        energy: 'meter_power',
      };
      for (const [attr, capName] of Object.entries(attrToCap)) {
        if (config.zclAttrs[attr] && !caps.includes(capName)) {
          caps.push(capName);
        }
      }
    }

    // Ensure energy capabilities are present
    const energyCaps = ['measure_power', 'meter_power', 'measure_voltage', 'measure_current'];
    for (const cap of energyCaps) {
      if (!caps.includes(cap)) {caps.push(cap);}
    }

    return caps;
  }

  /**
   * v5.5.255: INTELLIGENT DP MAPPINGS from config database
   */
  get dpMappings() {
    const config = this._getEnergyConfig();

    if (config.protocol === 'zcl') {
      return { 1: { capability: 'onoff', transform: (v) => !!v } };
    }

    const mappings = {};
    const dpMap = config.dpMap || {};

    for (const [dpId, dpConfig] of Object.entries(dpMap)) {
      const dp = parseInt(dpId);
      if (dpConfig.type === 'bool') {
        mappings[dp] = { capability: dpConfig.cap, transform: (v) => !!v };
      } else if (dpConfig.cap) {
        mappings[dp] = { capability: dpConfig.cap, divisor: dpConfig.divisor || 1 };
      } else if (dpConfig.internal) {
        mappings[dp] = { capability: null, internal: dpConfig.internal };
      }
    }
    return mappings;
  }

  async onNodeInit({ zclNode }) {
    // Auto-fix: Remove battery capabilities for mains-powered devices
    await this.removeCapability('measure_battery').catch(() => {});
    await this.removeCapability('alarm_battery').catch(() => {});
    await this._safeInvoke(async () => { // v9.7.3: Unified initialization chain
      await super.onNodeInit({ zclNode  });
      const mfr = this.getSetting?.('zb_manufacturer_name') || this.getData()?.manufacturerName || '';
      const config = this._getEnergyConfig();
      this.log(`[ENERGY] Specialized Config: ${config.configName || 'TUYA_DP_STANDARD'}`);
      // v5.13.1: Initialize physical and virtual buttons
      // P3567 port of P3400 (#559): exact-couple ZCL scale authority (TS011F reports plain V/W/mA, 1/100 kWh),
      // also marks real reports measured and covers 0 W / 0 A under load (energy-derived average)
      try {
        const { includesCI } = require('../../lib/utils/TuyaNormalizer');
        let authMfr = mfr;
        if (!authMfr && typeof this.getManufacturerName === 'function') { authMfr = this.getManufacturerName() || ''; } // P3574
        if (includesCI(['_TZ3210_xzhnra8x', '_TZ3210_w0qqde0g'], authMfr) && !this._zclAuthority) {
          const { ZclScaleAuthority } = require('../../lib/energy/ZclScaleAuthority');
          this._zclAuthority = new ZclScaleAuthority(this);
          this._zclAuthority.attach(zclNode || this.zclNode);
        }
      } catch (e) { this.log('[ENERGY] P3567 authority skipped:', e && e.message); }
      await this.initPhysicalButtonDetection(zclNode);
      await this.initVirtualButtons();
      this.log('[ENERGY] [OK] v9.7.3 Energy monitor plug ready');
    }, 'onNodeInit');
  }

  // P3567 (port of P3400, #559): every energy write passes the scale authority (no-op for other couples)
  // WHY(P3574 #559): the P3400 authority was only created in onNodeInit when zb_manufacturer_name was
  // already filled; when identity lands later it was never attached and /10 voltage writes stayed visible.
  // Attach it on the first energy write instead (one try per minute, exact couples only, no re-pair).
  _p3574LazyAuthority(capability) {
    if (this._zclAuthority || !/^(measure_power|measure_voltage|measure_current|meter_power)$/.test(String(capability))) { return; }
    const t = Date.now();
    if (this._p3574LastTry && t - this._p3574LastTry < 60000) { return; }
    this._p3574LastTry = t;
    try {
      let mfr = this.getSetting?.('zb_manufacturer_name') || '';
      if (!mfr && typeof this.getManufacturerName === 'function') { mfr = this.getManufacturerName() || ''; }
      if (!_includesCI(['_TZ3210_xzhnra8x', '_TZ3210_w0qqde0g'], mfr) || !this.zclNode) { return; }
      const { ZclScaleAuthority } = require('../../lib/energy/ZclScaleAuthority');
      this._zclAuthority = new ZclScaleAuthority(this);
      this._zclAuthority.attach(this.zclNode);
      this.log('[ENERGY] P3574 scale authority attached late');
    } catch (_e) { /* soft */ }
  }

  async safeSetCapabilityValue(capability, value) {
    if (!this._zclAuthority) { this._p3574LazyAuthority(capability); }
    const a = this._zclAuthority;
    if (capability === 'onoff') { // P3595: calculated W is only valid while ON; poll again right after an on/off change
      try {
        if (a && typeof a.noteOnOff === 'function') { a.noteOnOff(value); }
        if (this._p3595Poll) { this._p3595Poll.kick(); }
      } catch (_e) { /* soft */ }
    }
    return super.safeSetCapabilityValue(capability, a ? a.correct(capability, value) : value);
  }

  // P3595 (#559): active, settable poll of haElectricalMeasurement (Z2M electricityMeasurementPoll equivalent).
  // Only when the driver declares measurement_poll_interval (or the exact couple) and the node has the cluster; otherwise the
  // legacy 120 s poll of UnifiedPlugBase stays in charge (unchanged behaviour for every other plug).
  _startEnergyPoll(zclNode) {
    try {
      const ep = zclNode && zclNode.endpoints && zclNode.endpoints[1];
      const c = (ep && ep.clusters) || {};
      const elec = c.haElectricalMeasurement || c.electricalMeasurement || c[0x0B04];
      const declared = typeof this.getSetting === 'function' && this.getSetting('measurement_poll_interval') !== undefined;
      // stable-v5 has no manifest budget left for new settings: the exact couples still get the default 60 s poll
      let mfr = (typeof this.getSetting === 'function' && this.getSetting('zb_manufacturer_name')) || '';
      if (!mfr && typeof this.getManufacturerName === 'function') { mfr = this.getManufacturerName() || ''; }
      const couple = _includesCI(['_TZ3210_xzhnra8x', '_TZ3210_w0qqde0g'], mfr);
      if ((declared || couple) && elec && typeof elec.readAttributes === 'function') {
        if (!this._p3595Poll) {
          const { MeasurementPoll } = require('../../lib/energy/MeasurementPoll');
          this._p3595Poll = new MeasurementPoll(this);
        }
        this._p3595Poll.start(zclNode);
        return;
      }
    } catch (e) { this.log('[POLL][P3595] skipped:', e && e.message); }
    return super._startEnergyPoll(zclNode);
  }

  async onSettings(ev) {
    const r = await super.onSettings(ev);
    try {
      const keys = (ev && ev.changedKeys) || [];
      if (this._p3595Poll && keys.includes('measurement_poll_interval')) { this._p3595Poll.reconfigure(ev.newSettings); }
    } catch (_e) { /* soft */ }
    return r;
  }

  async onUninit() {
    if (this._p3595Poll) { this._p3595Poll.stop(); }
    return super.onUninit();
  }

  onDeleted() {
    if (this._p3595Poll) { this._p3595Poll.stop(); }
    super.onDeleted();
    this.log('Device deleted, cleaning up');
  }
}

module.exports = EnergyMonitorPlugDevice;
return module.exports;
});
