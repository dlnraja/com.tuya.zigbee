'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {
const UnifiedPlugBase = require('../../lib/devices/UnifiedPlugBase');
const { spmVariant, decodePhase } = require('../../lib/tuya/SpmPhaseDecoder');

// P3064: Moes ZM7LT3 three-phase CT meter. Exact couples from zigbee-herdsman-converters
// src/devices/moes.ts (Koen Kanters and contributors, MIT) - facts re-expressed, no code copied.
// DP1 energy, DP2 exported energy, DP9 total power, DP6/7/8 = 18-byte per-phase struct
// (same layout as lib/tuya/TuyaPhaseLongV2), DP47/48 reactive/apparent, DP49 Hz, DP51 combined
// energy, DP53 power factor, DP10 alarm bits.
const MOES_ZM7LT3 = new Set(['_tze284_cf4b5ktf', '_tze28c1000000_cf4b5ktf']);
function isMoesZm7lt3(mfr) { return MOES_ZM7LT3.has(String(mfr || '').trim().toLowerCase()); }
// P3071: SDM01V1-GT (s4sa1mcx), SDM02V1-GT (x8diwkqb), ATMS10013Z3 (a14rjslz), SPM01V1-GT (d2zfgtij):
// DP6/7/8 = per-phase V/A/W struct (zhc tuya.ts phaseVariant2WithPhase / phaseVariant3, own decoder);
// the meter's own DP29 total wins over the phase sum once it is seen.
const GT_PHASE_RE = /_(s4sa1mcx|x8diwkqb|a14rjslz|d2zfgtij)$/i;
function isGtPhase(mfr) { return GT_PHASE_RE.test(String(mfr || '').trim()); }

class EnergyMeter3PhaseDevice extends UnifiedPlugBase {
  // WHY(P2518): mains DIN meter - never phantom battery / plug onoff
  get mainsPowered() { return true; }

  get plugCapabilities() {
    return [
      'measure_power',
      'meter_power',
      'measure_voltage',
      'measure_current',
      'measure_power.phase_total',
      'measure_power.phase1',
      'measure_power.phase2',
      'measure_power.phase3',
      'meter_power.exported',
    ];
  }

  /**
   * WHY(P2518): Z2M ATMS100133Z / dikb3dp6 3P4W - DP1=energy NOT onoff (plug base wrong).
   * Contre quoi: inheriting UnifiedPlugBase DP1->onoff breaks RX energy for a14rjslz.
   * DP 23: exported kWh ÷100 · DP 29: total W ÷10 · phase scalars 103-115 family
   */
  get dpMappings() {
    const base = super.dpMappings || {};
    // Strip plug-centric DPs that collide with 3-phase meter semantics
    const {
      1: _dropOnOff,
      9: _dropUsb,
      7: _dropLock,
      11: _dropCountdown,
      14: _dropPon,
      121: _dropPonAlt,
      ...rest
    } = base;
    // #108: Nous D4Z (_TZE200/_TZE204/_TZE284_loejka0i) numbers its DPs differently from the
    // ATMS/dikb3dp6 family below (phase A voltage on 102, not 103). Layout from
    // zigbee-herdsman-converters nous.ts (Koen Kanters and contributors); own mapping.
    const mfr = String(this.getSetting?.('zb_manufacturer_name') || '').toLowerCase();
    // WHY(P3564): SDM01V1-GT (_s4sa1mcx) / SDM02V1-GT (_x8diwkqb) send DP29 total power in plain W
    // (zhc tuya.ts tuyaDatapoints [29, "power", raw]; forum 140352#2311 verified 682 -> 682 W), not W/10.
    // Their DP101 locate / DP102-103 report interval / DP108,117,126 per-phase PF must never land on the
    // generic 103-114 scalar slots (DP103 = report interval was read as phase A voltage).
    if (/_(s4sa1mcx|x8diwkqb)$/.test(mfr)) {
      return {
        ...rest,
        1: { capability: 'meter_power', divisor: 100 },
        23: { capability: 'meter_power.exported', divisor: 100 },
        29: { capability: 'measure_power', divisor: 1 },
        32: { capability: null, internal: 'ac_frequency', divisor: 100 },
        50: { capability: null, internal: 'power_factor' },
        53: { capability: null, internal: 'energy_a', divisor: 100 },
        54: { capability: null, internal: 'energy_b', divisor: 100 },
        55: { capability: null, internal: 'energy_c', divisor: 100 },
        57: { capability: null, internal: 'energy_produced_a', divisor: 100 },
        58: { capability: null, internal: 'energy_produced_b', divisor: 100 },
        59: { capability: null, internal: 'energy_produced_c', divisor: 100 },
        101: { capability: null, internal: 'device_locating' },
        102: { capability: null, internal: 'update_frequency' },
        103: { capability: null, internal: 'update_frequency_alt' },
        108: { capability: null, internal: 'power_factor_a' },
        117: { capability: null, internal: 'power_factor_b' },
        126: { capability: null, internal: 'power_factor_c' },
      };
    }
    if (spmVariant(mfr) === 'spm02') {
      // SPM02 (Z2M tuya.ts, Koen Kanters & contributors): DP1/DP2 energy, DP6/7/8 packed V/I/P per phase
      return {
        ...rest,
        1: { capability: 'meter_power', divisor: 100 },
        2: { capability: 'meter_power.exported', divisor: 100 },
        6: { capability: null, internal: 'spm_phase_a' },
        7: { capability: null, internal: 'spm_phase_b' },
        8: { capability: null, internal: 'spm_phase_c' },
      };
    }
    if (isMoesZm7lt3(mfr)) {
      return {
        ...rest,
        1: { capability: 'meter_power', divisor: 100 },
        2: { capability: 'meter_power.exported', divisor: 100 },
        6: { capability: null, internal: 'moes_phase_1' },
        7: { capability: null, internal: 'moes_phase_2' },
        8: { capability: null, internal: 'moes_phase_3' },
        9: { capability: 'measure_power', divisor: 1 },
        10: { capability: null, internal: 'alarm_status' },
        47: { capability: null, internal: 'power_reactive' },
        48: { capability: null, internal: 'power_apparent' },
        49: { capability: null, internal: 'ac_frequency', divisor: 100 },
        51: { capability: null, internal: 'combined_energy', divisor: 100 },
        53: { capability: null, internal: 'power_factor', divisor: 100 },
      };
    }
    if (mfr.endsWith('_loejka0i')) {
      return {
        ...rest,
        1: { capability: 'meter_power', divisor: 100 },
        2: { capability: 'meter_power.exported', divisor: 100 },
        15: { capability: null, internal: 'power_factor' },
        101: { capability: null, internal: 'ac_frequency', divisor: 100 },
        102: { capability: 'measure_voltage', divisor: 10 },
        103: { capability: 'measure_current', divisor: 1000 },
        104: { capability: 'measure_power.phase1', divisor: 1 },
        105: { capability: null, internal: 'voltage_b', divisor: 10 },
        106: { capability: null, internal: 'current_b', divisor: 1000 },
        107: { capability: 'measure_power.phase2', divisor: 1 },
        108: { capability: null, internal: 'voltage_c', divisor: 10 },
        109: { capability: null, internal: 'current_c', divisor: 1000 },
        110: { capability: 'measure_power.phase3', divisor: 1 },
        111: { capability: 'measure_power', divisor: 1 },
      };
    }
    return {
      ...rest,
      // Forward active energy (kWh)
      1: { capability: 'meter_power', smartDivisor: true, defaultDivisor: 100 },
      // Reverse / exported energy
      23: { capability: 'meter_power.exported', divisor: 100 },
      // Total energy alternate (some firmwares)
      24: { capability: 'meter_power', smartDivisor: true, defaultDivisor: 100 },
      // Total active power (W) - primary Homey energy tile
      29: { capability: 'measure_power', divisor: 10 },
      30: { capability: null, internal: 'power_reactive' },
      32: { capability: null, internal: 'ac_frequency', divisor: 100 },
      50: { capability: null, internal: 'power_factor' },
      // Phase A scalars only -> primary V/A (avoid B/C thrashing same Homey caps - P2519)
      103: { capability: 'measure_voltage', smartDivisor: true, defaultDivisor: 10 },
      104: { capability: 'measure_current', smartDivisor: true, defaultDivisor: 1000 },
      105: { capability: 'measure_power.phase1', divisor: 1 },
      // Phase B/C power only (no overwrite of primary V/A)
      109: { capability: null, internal: 'voltage_b', divisor: 10 },
      110: { capability: null, internal: 'current_b', divisor: 1000 },
      111: { capability: 'measure_power.phase2', divisor: 1 },
      112: { capability: null, internal: 'voltage_c', divisor: 10 },
      113: { capability: null, internal: 'current_c', divisor: 1000 },
      114: { capability: 'measure_power.phase3', divisor: 1 },
      // Keep plug electrical DPs as fallback for hybrid firmwares
      17: { capability: 'measure_current', smartDivisor: true },
      18: { capability: 'measure_power', smartDivisor: true },
      19: { capability: 'measure_voltage', smartDivisor: true },
      20: { capability: 'meter_power', smartDivisor: true },
    };
  }

  async onNodeInit({ zclNode }) {
    // Strip phantom battery on mains 3-phase DIN meters
    await this.removeCapability('measure_battery').catch(() => {});
    await this.removeCapability('alarm_battery').catch(() => {});

    // --- Attribute Reporting Configuration (ZCL hybrid path) ---
    try {
      await this.configureAttributeReporting([
        {
          cluster: 'haElectricalMeasurement',
          attributeName: 'activePower',
          minInterval: 10,
          maxInterval: 300,
          minChange: 5,
        },
        {
          cluster: 'haElectricalMeasurement',
          attributeName: 'rmsVoltage',
          minInterval: 30,
          maxInterval: 600,
          minChange: 1,
        },
        {
          cluster: 'haElectricalMeasurement',
          attributeName: 'rmsCurrent',
          minInterval: 30,
          maxInterval: 600,
          minChange: 10,
        },
      ]);
      this.log('Attribute reporting configured successfully');
    } catch (err) {
      this.log('Attribute reporting config failed (device may not support it):', err.message);
    }

    await super.onNodeInit({ zclNode });

    // v9.0.416 (P92.124): per-phase power via haElectricalMeasurement on
    // endpoints 1/2/3 -> measure_power.phase1/2/3 (declared in the compose
    // but never fed). Falls back silently on single-endpoint devices.
    for (let ep = 1; ep <= 3; ep++) {
      const cap = `measure_power.phase${ep}`;
      if (!this.hasCapability(cap)) { continue; }
      const cluster = zclNode.endpoints[ep] && zclNode.endpoints[ep].clusters
        && (zclNode.endpoints[ep].clusters.electricalMeasurement
          || zclNode.endpoints[ep].clusters.haElectricalMeasurement
          || zclNode.endpoints[ep].clusters[0x0B04]);
      if (cluster && typeof cluster.on === 'function') {
        try {
          cluster.on('attr.activePower', (v) => {
            // haElectricalMeasurement activePower is in 0.1W units on most
            // Tuya 3-phase meters (Z2M acPower divisor 10)
            this.safeSetCapabilityValue(cap, v / 10).catch(() => {});
          });
          this.log(`[ENERGY-3PH] phase${ep} ZCL listener attached`);
        } catch (e) {
          this.log(`[ENERGY-3PH] phase${ep} listener failed: ${e.message}`);
        }
      }
    }
    this.log('[ENERGY-3PH]  Ready');
  }

  // WHY: SPM02 and the *-GT meters share the packed V/A/W phase struct; DP29 (if sent) owns the total.
  _handleSpmPhase(dpn, rawValue) {
    const r = decodePhase(rawValue);
    if (!r.ok) { this.log(`[SPM02] DP${dpn} ignored (${r.reason})`); return undefined; }
    const n = dpn - 5;
    this._spmPhasePower = this._spmPhasePower || {};
    this._spmPhasePower[n] = r.power;
    this.safeSetCapabilityValue(`measure_power.phase${n}`, r.power).catch(() => { });
    if (n === 1) {
      this.safeSetCapabilityValue('measure_voltage', r.voltage).catch(() => { });
      this.safeSetCapabilityValue('measure_current', r.current).catch(() => { });
    }
    if (this._dp29Seen) {return undefined;}
    const total = Object.values(this._spmPhasePower).reduce((a, b) => a + b, 0);
    this.safeSetCapabilityValue('measure_power', total).catch(() => { });
    this.safeSetCapabilityValue('measure_power.phase_total', total).catch(() => { });
    return undefined;
  }

  // WHY(P2518): DP29 total W -> measure_power + mirror phase_total for 3ph UI
  _handleDP(dpId, rawValue) {
    const mfr = this.getSetting?.('zb_manufacturer_name') || this._protocolInfo?.mfr;
    const dpn = Number(dpId);
    if (dpn === 29) {this._dp29Seen = true;}
    if ((dpn === 6 || dpn === 7 || dpn === 8) && (spmVariant(mfr) === 'spm02' || isGtPhase(mfr))) {
      return this._handleSpmPhase(dpn, rawValue);
    }
    if (isMoesZm7lt3(mfr)) {
      if (dpn === 6 || dpn === 7 || dpn === 8) {
        // WHY: decodePhase accepts the 18-byte V2 struct first, so the Moes layout lands here.
        const r = decodePhase(rawValue);
        if (!r.ok) { this.log(`[ZM7LT3] DP${dpn} ignored (${r.reason})`); return undefined; }
        const n = dpn - 5;
        this.safeSetCapabilityValue(`measure_power.phase${n}`, r.power).catch(() => { });
        if (n === 1) {
          this.safeSetCapabilityValue('measure_voltage', r.voltage).catch(() => { });
          this.safeSetCapabilityValue('measure_current', r.current).catch(() => { });
        }
        this._moesPhasePower = this._moesPhasePower || {};
        this._moesPhasePower[n] = r.power;
        // WHY: DP9 is the meter's own total; the phase sum is only a fallback until DP9 arrives.
        if (!this._moesTotalSeen) {
          const total = Object.values(this._moesPhasePower).reduce((a, b) => a + b, 0);
          this.safeSetCapabilityValue('measure_power', total).catch(() => { });
          this.safeSetCapabilityValue('measure_power.phase_total', total).catch(() => { });
        }
        return undefined;
      }
      if (dpn === 9) {
        this._moesTotalSeen = true;
        super._handleDP(dpId, rawValue);
        const watts = this.getCapabilityValue('measure_power');
        if (typeof watts === 'number' && Number.isFinite(watts) && this.hasCapability('measure_power.phase_total')) {
          this.safeSetCapabilityValue('measure_power.phase_total', watts).catch(() => { });
        }
        return undefined;
      }
    }
    super._handleDP(dpId, rawValue);
    if (Number(dpId) === 29 && this.hasCapability('measure_power.phase_total')) {
      const watts = this.getCapabilityValue('measure_power');
      if (typeof watts === 'number' && Number.isFinite(watts)) {
        this.safeSetCapabilityValue('measure_power.phase_total', watts).catch(() => {});
      }
    }
  }

  async onDeleted() {
    this._destroyed = true;
    await super.onDeleted();
    this.log('Device deleted, cleaning up');
  }
}
module.exports = EnergyMeter3PhaseDevice;
module.exports.isMoesZm7lt3 = isMoesZm7lt3;
module.exports.isGtPhase = isGtPhase;
return module.exports;
});
