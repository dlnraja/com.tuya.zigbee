'use strict';
const { ciGet: _ciGet } = require('../utils/TuyaNormalizer');

/**
 * UnifiedBatteryHandler v8.3.0 - PHOENIX SOVEREIGN
 *
 * FUSION COMPLÈTE : v8 runtime-adaptive + v5 BatteryManagerV4/V5 courbes non-linéaires
 * + v1.0 BatteryHealthIntelligence (discharge curves, lifecycle, manufacturing date, health scoring)
 *
 * Features fusionnées:
 * - v8: Runtime adaptive (ZCL, Tuya DP, IAS, mains, kinetic) - CONSOMMÉ
 * - v5: BATTERY_SPECS (15+ types, courbes de décharge précises) - AJOUTÉ
 * - v5: calculateFromVoltage() interpolation linéaire + température - AJOUTÉ
 * - v5: BatteryProfileDatabase lookup par manufacturer/productId - AJOUTÉ
 * - v5: DEVICE_BATTERY_MAP (30+ device type -> battery type) - AJOUTÉ
 * - v5: Active polling par type d'appareil - AJOUTÉ
 * - v5: Exponential Moving Average smoothing - AJOUTÉ
 * - v5: Health monitoring (drain rate, estimated days) - AJOUTÉ
 * - v5: validateAndCorrectPercentage cross-validation - AJOUTÉ
 * - v1.0: BatteryHealthIntelligence (non-linear curves, lifecycle, mfg date, health score) - AJOUTÉ
 * - v1.0: Flow cards (battery_health_changed, battery_needs_replacement, calibrate) - AJOUTÉ
 * - v1.0: Capabilities (measure_battery_health, cycles, temperature, IR, text_battery_status) - AJOUTÉ
 *
 * [WARN] RULE: NEVER have both measure_battery + alarm_battery on same device (SDK v3)
 * [WARN] RULE: Linear formulas like (voltage - 2.5) / 0.5 are STRICTLY BANNED
 * [WARN] RULE: Use non-linear profiles like '3V_2100' or '1.5V_AA'
 */

// ===============================================================================
// BATTERY DPs (Tuya) - merged from historic app versions, Z2M/ZHA patterns,
// Homey forum diagnostics, and issue #439 follow-up work.
// ===============================================================================
const BATTERY_CORE_PERCENT_DPS = [4, 15, 101];
const BATTERY_EXTENDED_PERCENT_DPS = [10, 21, 100, 102, 104, 105, 121];
const BATTERY_PROFILE_ONLY_PERCENT_DPS = [2, 7, 13];
const BATTERY_PERCENT_DPS = [
  ...BATTERY_CORE_PERCENT_DPS,
  ...BATTERY_EXTENDED_PERCENT_DPS,
];
const BATTERY_STATE_DPS = [3, 14];
const BATTERY_DPS = [
  ...BATTERY_PERCENT_DPS,
  ...BATTERY_STATE_DPS,
];
const VOLTAGE_DPS = [33, 35, 247];
const STORED_BATTERY_KEYS = [
  'last_battery_percentage',
  'last_battery_percent',
  'lastBatteryPercentage',
  'battery_percentage',
  'batteryPercent',
  'batteryLevel',
  'battery',
];
const STORED_VOLTAGE_KEYS = [
  'battery_voltage',
  'batteryVoltage',
  'last_battery_voltage',
  'lastBatteryVoltage',
  'battery_voltage_mv',
];

// v1.0: Battery Health Intelligence integration
let BatteryHealthIntelligence;
try {
  BatteryHealthIntelligence = require('./BatteryHealthIntelligence');
} catch (_e) {
  BatteryHealthIntelligence = null;
}
// v9.0.412 (P92.120): negative cache for unsupported ZCL ops
const { readAttributesSmart } = require('../zigbee/UnsupportedRegistry');
let BatteryHealthFlowHandler;
try {
  BatteryHealthFlowHandler = require('../flow/BatteryHealthFlowHandler');
} catch (_e) {
  BatteryHealthFlowHandler = null;
}

class UnifiedBatteryHandler {

  // =============================================================================
  // v5 BATTERY_SPECS - 15+ types avec courbes de décharge non-linéaires
  // Basé sur BatteryManagerV4 + BatteryManagerV5 + BatteryProfileDatabase
  // =============================================================================
  static BATTERY_SPECS = {
    // --- Tuya Generic 3V Lithium (used by 5+ drivers) ---------------------
    '3V_2100': {
      type: 'Lithium Coin Cell', chemistry: 'Li-MnO2', cells: 1,
      nominal: 3.0, capacity: 220, fresh: 3.3, full: 3.0, low: 2.5, dead: 2.1,
      selfDischarge: 1, tempCoeff: -0.003,
      curve: [
        { v: 3.30, p: 100 }, { v: 3.10, p: 98 }, { v: 3.00, p: 95 },
        { v: 2.95, p: 90 }, { v: 2.90, p: 85 }, { v: 2.85, p: 75 },
        { v: 2.80, p: 65 }, { v: 2.75, p: 50 }, { v: 2.70, p: 40 },
        { v: 2.60, p: 25 }, { v: 2.50, p: 15 }, { v: 2.40, p: 8 },
        { v: 2.30, p: 4 }, { v: 2.20, p: 2 }, { v: 2.10, p: 0 }
      ]
    },
    '3V_2500': {
      type: 'Lithium Coin Cell', chemistry: 'Li-MnO2', cells: 1,
      nominal: 3.0, capacity: 220, fresh: 3.3, full: 3.0, low: 2.5, dead: 2.5,
      selfDischarge: 1, tempCoeff: -0.003,
      curve: [
        { v: 3.30, p: 100 }, { v: 3.10, p: 98 }, { v: 3.00, p: 95 },
        { v: 2.95, p: 90 }, { v: 2.90, p: 85 }, { v: 2.85, p: 75 },
        { v: 2.80, p: 65 }, { v: 2.75, p: 50 }, { v: 2.70, p: 40 },
        { v: 2.60, p: 25 }, { v: 2.50, p: 15 }, { v: 2.40, p: 8 },
        { v: 2.30, p: 4 }, { v: 2.20, p: 2 }, { v: 2.00, p: 0 }
      ]
    },
    // --- Lithium Coin Cells (3V nominal) ----------------------------------
    'CR2032': {
      type: 'Lithium Coin Cell', chemistry: 'Li-MnO2', cells: 1,
      nominal: 3.0, capacity: 220, fresh: 3.3, full: 3.0, low: 2.5, dead: 2.0,
      selfDischarge: 1, tempCoeff: -0.003,
      curve: [
        { v: 3.30, p: 100 }, { v: 3.10, p: 98 }, { v: 3.00, p: 95 },
        { v: 2.95, p: 90 }, { v: 2.90, p: 85 }, { v: 2.85, p: 75 },
        { v: 2.80, p: 65 }, { v: 2.75, p: 50 }, { v: 2.70, p: 40 },
        { v: 2.60, p: 25 }, { v: 2.50, p: 15 }, { v: 2.40, p: 8 },
        { v: 2.30, p: 4 }, { v: 2.20, p: 2 }, { v: 2.00, p: 0 }
      ]
    },
    'CR2450': {
      type: 'Lithium Coin Cell', chemistry: 'Li-MnO2', cells: 1,
      nominal: 3.0, capacity: 620, fresh: 3.3, full: 3.0, low: 2.5, dead: 2.0,
      selfDischarge: 1, tempCoeff: -0.003,
      curve: [
        { v: 3.30, p: 100 }, { v: 3.10, p: 98 }, { v: 3.00, p: 95 },
        { v: 2.95, p: 90 }, { v: 2.90, p: 85 }, { v: 2.85, p: 75 },
        { v: 2.80, p: 65 }, { v: 2.75, p: 50 }, { v: 2.70, p: 40 },
        { v: 2.60, p: 25 }, { v: 2.50, p: 15 }, { v: 2.40, p: 8 },
        { v: 2.30, p: 4 }, { v: 2.00, p: 0 }
      ]
    },
    'CR2477': {
      type: 'Lithium Coin Cell', chemistry: 'Li-MnO2', cells: 1,
      nominal: 3.0, capacity: 1000, fresh: 3.3, full: 3.0, low: 2.5, dead: 2.0,
      selfDischarge: 1, tempCoeff: -0.003,
      curve: [
        { v: 3.30, p: 100 }, { v: 3.00, p: 95 }, { v: 2.90, p: 85 },
        { v: 2.80, p: 70 }, { v: 2.70, p: 50 }, { v: 2.60, p: 30 },
        { v: 2.50, p: 15 }, { v: 2.40, p: 8 }, { v: 2.00, p: 0 }
      ]
    },
    'CR123A': {
      type: 'Lithium Photo', chemistry: 'Li-MnO2', cells: 1,
      nominal: 3.0, capacity: 1500, fresh: 3.3, full: 3.0, low: 2.5, dead: 2.0,
      selfDischarge: 1, tempCoeff: -0.003,
      curve: [
        { v: 3.30, p: 100 }, { v: 3.15, p: 95 }, { v: 3.00, p: 90 },
        { v: 2.90, p: 80 }, { v: 2.80, p: 65 }, { v: 2.70, p: 45 },
        { v: 2.60, p: 25 }, { v: 2.50, p: 12 }, { v: 2.40, p: 5 },
        { v: 2.00, p: 0 }
      ]
    },
    'CR1632': {
      type: 'Lithium Coin Cell', chemistry: 'Li-MnO2', cells: 1,
      nominal: 3.0, capacity: 140, fresh: 3.3, full: 3.0, low: 2.5, dead: 2.0,
      selfDischarge: 1, tempCoeff: -0.003,
      curve: [
        { v: 3.30, p: 100 }, { v: 3.00, p: 95 }, { v: 2.90, p: 85 },
        { v: 2.80, p: 70 }, { v: 2.70, p: 50 }, { v: 2.60, p: 30 },
        { v: 2.50, p: 15 }, { v: 2.00, p: 0 }
      ]
    },
    // --- Alkaline (1.5V nominal per cell) ---------------------------------
    'AAA': {
      type: 'Alkaline', chemistry: 'Zn-MnO2', cells: 1,
      nominal: 1.5, capacity: 1200, fresh: 1.65, full: 1.55, low: 1.1, dead: 0.9,
      selfDischarge: 3, tempCoeff: -0.004,
      curve: [
        { v: 1.65, p: 100 }, { v: 1.55, p: 95 }, { v: 1.50, p: 90 },
        { v: 1.45, p: 80 }, { v: 1.40, p: 70 }, { v: 1.35, p: 60 },
        { v: 1.30, p: 50 }, { v: 1.25, p: 40 }, { v: 1.20, p: 30 },
        { v: 1.15, p: 20 }, { v: 1.10, p: 12 }, { v: 1.05, p: 6 },
        { v: 1.00, p: 3 }, { v: 0.90, p: 0 }
      ]
    },
    'AA': {
      type: 'Alkaline', chemistry: 'Zn-MnO2', cells: 1,
      nominal: 1.5, capacity: 2850, fresh: 1.65, full: 1.55, low: 1.1, dead: 0.9,
      selfDischarge: 3, tempCoeff: -0.004,
      curve: [
        { v: 1.65, p: 100 }, { v: 1.55, p: 95 }, { v: 1.50, p: 90 },
        { v: 1.45, p: 80 }, { v: 1.40, p: 70 }, { v: 1.35, p: 60 },
        { v: 1.30, p: 50 }, { v: 1.25, p: 40 }, { v: 1.20, p: 30 },
        { v: 1.15, p: 20 }, { v: 1.10, p: 12 }, { v: 1.05, p: 6 },
        { v: 1.00, p: 3 }, { v: 0.90, p: 0 }
      ]
    },
    'C': {
      type: 'Alkaline', chemistry: 'Zn-MnO2', cells: 1,
      nominal: 1.5, capacity: 8000, fresh: 1.65, full: 1.55, low: 1.1, dead: 0.9,
      selfDischarge: 3, tempCoeff: -0.004,
      curve: [
        { v: 1.65, p: 100 }, { v: 1.55, p: 95 }, { v: 1.50, p: 88 },
        { v: 1.45, p: 78 }, { v: 1.40, p: 68 }, { v: 1.35, p: 55 },
        { v: 1.30, p: 42 }, { v: 1.25, p: 30 }, { v: 1.20, p: 20 },
        { v: 1.10, p: 8 }, { v: 0.90, p: 0 }
      ]
    },
    'D': {
      type: 'Alkaline', chemistry: 'Zn-MnO2', cells: 1,
      nominal: 1.5, capacity: 17000, fresh: 1.65, full: 1.55, low: 1.1, dead: 0.9,
      selfDischarge: 3, tempCoeff: -0.004,
      curve: [
        { v: 1.65, p: 100 }, { v: 1.55, p: 95 }, { v: 1.50, p: 88 },
        { v: 1.45, p: 78 }, { v: 1.40, p: 68 }, { v: 1.35, p: 55 },
        { v: 1.30, p: 42 }, { v: 1.25, p: 30 }, { v: 1.20, p: 20 },
        { v: 1.10, p: 8 }, { v: 0.90, p: 0 }
      ]
    },
    '9V': {
      type: 'Alkaline', chemistry: 'Zn-MnO2', cells: 6,
      nominal: 9.0, capacity: 565, fresh: 9.6, full: 9.0, low: 7.2, dead: 5.4,
      selfDischarge: 3, tempCoeff: -0.024,
      curve: [
        { v: 9.60, p: 100 }, { v: 9.30, p: 95 }, { v: 9.00, p: 88 },
        { v: 8.70, p: 78 }, { v: 8.40, p: 65 }, { v: 8.10, p: 50 },
        { v: 7.80, p: 35 }, { v: 7.50, p: 22 }, { v: 7.20, p: 12 },
        { v: 6.60, p: 5 }, { v: 5.40, p: 0 }
      ]
    },
    // --- Multi-Cell (common in Zigbee) ------------------------------------
    '2xAAA': {
      type: 'Alkaline Multi-Cell', chemistry: 'Zn-MnO2', cells: 2,
      nominal: 3.0, capacity: 1200, fresh: 3.30, full: 3.10, low: 2.20, dead: 1.80,
      selfDischarge: 3, tempCoeff: -0.008,
      curve: [
        { v: 3.30, p: 100 }, { v: 3.10, p: 95 }, { v: 3.00, p: 90 },
        { v: 2.90, p: 80 }, { v: 2.80, p: 70 }, { v: 2.70, p: 60 },
        { v: 2.60, p: 50 }, { v: 2.50, p: 40 }, { v: 2.40, p: 30 },
        { v: 2.30, p: 20 }, { v: 2.20, p: 12 }, { v: 2.00, p: 5 },
        { v: 1.80, p: 0 }
      ]
    },
    '2xAA': {
      type: 'Alkaline Multi-Cell', chemistry: 'Zn-MnO2', cells: 2,
      nominal: 3.0, capacity: 2850, fresh: 3.30, full: 3.10, low: 2.20, dead: 1.80,
      selfDischarge: 3, tempCoeff: -0.008,
      curve: [
        { v: 3.30, p: 100 }, { v: 3.10, p: 95 }, { v: 3.00, p: 90 },
        { v: 2.90, p: 80 }, { v: 2.80, p: 70 }, { v: 2.70, p: 60 },
        { v: 2.60, p: 50 }, { v: 2.50, p: 40 }, { v: 2.40, p: 30 },
        { v: 2.30, p: 20 }, { v: 2.20, p: 12 }, { v: 2.00, p: 5 },
        { v: 1.80, p: 0 }
      ]
    },
    '4xAAA': {
      type: 'Alkaline Multi-Cell', chemistry: 'Zn-MnO2', cells: 4,
      nominal: 6.0, capacity: 1200, fresh: 6.60, full: 6.20, low: 4.40, dead: 3.60,
      selfDischarge: 3, tempCoeff: -0.016,
      curve: [
        { v: 6.60, p: 100 }, { v: 6.20, p: 95 }, { v: 6.00, p: 90 },
        { v: 5.80, p: 80 }, { v: 5.60, p: 70 }, { v: 5.40, p: 60 },
        { v: 5.20, p: 50 }, { v: 5.00, p: 40 }, { v: 4.80, p: 30 },
        { v: 4.60, p: 20 }, { v: 4.40, p: 12 }, { v: 4.00, p: 5 },
        { v: 3.60, p: 0 }
      ]
    },
    // --- Lithium-ion Rechargeable (3.7V nominal) --------------------------
    'Li-ion': {
      type: 'Lithium-ion Rechargeable', chemistry: 'Li-ion', cells: 1,
      nominal: 3.7, capacity: 2600, fresh: 4.20, full: 4.10, low: 3.30, dead: 2.80,
      selfDischarge: 2, tempCoeff: -0.002,
      curve: [
        { v: 4.20, p: 100 }, { v: 4.15, p: 98 }, { v: 4.10, p: 95 },
        { v: 4.00, p: 88 }, { v: 3.90, p: 78 }, { v: 3.80, p: 65 },
        { v: 3.70, p: 50 }, { v: 3.60, p: 35 }, { v: 3.50, p: 22 },
        { v: 3.40, p: 12 }, { v: 3.30, p: 5 }, { v: 3.00, p: 2 },
        { v: 2.80, p: 0 }
      ]
    },
    'Li-polymer': {
      type: 'Lithium-polymer Rechargeable', chemistry: 'Li-po', cells: 1,
      nominal: 3.7, capacity: 1200, fresh: 4.20, full: 4.10, low: 3.30, dead: 3.00,
      selfDischarge: 2, tempCoeff: -0.002,
      curve: [
        { v: 4.20, p: 100 }, { v: 4.15, p: 97 }, { v: 4.10, p: 93 },
        { v: 4.00, p: 85 }, { v: 3.90, p: 73 }, { v: 3.80, p: 58 },
        { v: 3.70, p: 42 }, { v: 3.60, p: 28 }, { v: 3.50, p: 16 },
        { v: 3.40, p: 8 }, { v: 3.30, p: 3 }, { v: 3.00, p: 0 }
      ]
    },
    '18650': {
      type: 'Lithium-ion 18650', chemistry: 'Li-ion', cells: 1,
      nominal: 3.7, capacity: 3400, fresh: 4.20, full: 4.10, low: 3.30, dead: 2.50,
      selfDischarge: 2, tempCoeff: -0.002,
      curve: [
        { v: 4.20, p: 100 }, { v: 4.10, p: 95 }, { v: 4.00, p: 88 },
        { v: 3.90, p: 78 }, { v: 3.80, p: 65 }, { v: 3.70, p: 50 },
        { v: 3.60, p: 35 }, { v: 3.50, p: 22 }, { v: 3.40, p: 12 },
        { v: 3.30, p: 5 }, { v: 3.00, p: 2 }, { v: 2.50, p: 0 }
      ]
    }
  };

  // =============================================================================
  // v5 DEVICE -> BATTERY TYPE MAPPING (30+ device types)
  // =============================================================================
  static DEVICE_BATTERY_MAP = {
    'button': 'CR2032', 'remote': 'CR2032', 'scene_switch': 'CR2032', 'smart_knob': 'CR2032',
    'motion': 'CR2450', 'pir': 'CR2450', 'radar': 'Li-ion', 'presence': 'Li-ion',
    'climate': '2xAAA', 'temperature': 'CR2032', 'humidity': 'CR2032',
    'soil': '2xAAA', 'air_quality': 'Li-ion',
    'contact': 'CR2032', 'door': 'CR2032', 'window': 'CR1632',
    'vibration': 'CR2032', 'water': 'CR2032', 'leak': 'CR2032',
    'smoke': 'CR123A', 'gas': 'Li-ion',
    'trv': '2xAA', 'thermostat': '2xAA', 'lock': '4xAAA', 'siren': '2xAA', 'sos': 'CR2032'
  };

  // =============================================================================
  // v5 Polling intervals per device type (seconds)
  // =============================================================================
  static INTERVALS = {
    button: 43200, remote: 43200, sensor_motion: 14400,
    sensor_climate: 7200, sensor_contact: 21600, sensor_water: 14400,
    sensor_soil: 3600, trv: 7200, thermostat: 7200,
    lock: 10800, siren: 21600, default: 14400
  };

  // =============================================================================
  // v5.5.42 BatteryProfileDatabase intégrée - lookup manufacturer/productId
  // =============================================================================
  static BATTERY_PROFILES = {
    '_TZE284_oitavov2':    { chemistry: 'CR2032', source: 'tuya_dp', dpId: 15, algorithm: 'direct', notes: 'QT-07S Soil sensor' },
    '_TZE284_aao3yzhs':   { chemistry: 'CR2032', source: 'tuya_dp', dpId: 15, algorithm: 'direct', notes: 'Soil variant' },
    '_TZE200_myd45weu':   { chemistry: 'CR2450', source: 'tuya_dp', dpId: 15, algorithm: 'direct', notes: 'Soil _TZE200' },
    '_TZE204_myd45weu':   { chemistry: 'CR2450', source: 'tuya_dp', dpId: 15, algorithm: 'direct', notes: 'Soil _TZE204' },
    '_TZE284_myd45weu':   { chemistry: 'CR2450', source: 'tuya_dp', dpId: 15, algorithm: 'direct', notes: 'Soil _TZE284' },
    '_TZE284_vvmbj46n':   { chemistry: 'CR2032', source: 'tuya_dp', dpId: 4, algorithm: 'multiply_2', notes: 'TH05Z LCD Climate' },
    '_TZE200_vvmbj46n':   { chemistry: 'CR2032', source: 'tuya_dp', dpId: 4, algorithm: 'multiply_2', notes: 'ONENUO TH05Z' },
    '_TZE200_bjawzodf':   { chemistry: 'CR2032', source: 'tuya_dp', dpId: 4, algorithm: 'multiply_2', notes: 'Climate standard' },
    '_TZE200_a8sdabtg':   { chemistry: 'CR2032', source: 'tuya_dp', dpId: 4, algorithm: 'direct', notes: 'Climate direct' },
    '_TZ3000_0dumfk2z':   { chemistry: 'CR2032', source: 'tuya_dp', dpId: 101, algorithm: 'direct', skipZcl: true, notes: 'SOS button' },
    '_TZ3000_fdr5rqsn':   { chemistry: 'CR2032', source: 'tuya_dp', dpId: 101, algorithm: 'direct', skipZcl: true, notes: 'SOS variant' },
    '_TZ3000_mcxw5ehu':   { chemistry: 'AAA', source: 'zcl', algorithm: 'alkaline_curve', notes: 'PIR 2xAAA' },
    '_TZ3000_kmh5qpmb':   { chemistry: 'CR123A', source: 'zcl', algorithm: 'lithium_flat', notes: 'PIR CR123A' },
    '_TZ3000_26fmupbb':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', notes: 'Contact sensor' },
    '_TZ3000_decxrtwa':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', notes: 'Contact sensor' },
    '_TZ3000_fxwsnmhb':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', notes: 'Water leak' },
    '_TZ3400_keyjqthh':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', notes: '1-button scene' },
    '_TZ3000_bi6lpsew':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', notes: 'Scene switch' },
    '_TZ3000_b4awzgct':   { chemistry: 'CR2450', source: 'zcl', algorithm: 'cr2450_curve', zcl200IsPercent: true, notes: 'SH-SC07 TS0041 (Z2M whitelabel; CR2450)' },
    '_TZ3000_mrpevh8p':   { chemistry: 'CR2450', source: 'zcl', algorithm: 'cr2450_curve', zcl200IsPercent: true, notes: 'SH-SC07 / RSH-SC021 (Z2M#6225, Johan#1120, Peter #2230)' },
    '_TZ3000_5bpeda8u':   { chemistry: 'CR2450', source: 'zcl', algorithm: 'cr2450_curve', zcl200IsPercent: true, notes: 'SH-SC07 sibling' },
    // WHY(P2638): Moes Star Ring / Bastien axpdxqgu - SmartHomeScene + ZHA TuyaNoBindPower - CR2032, skip report storm
    '_TZ3000_adndolvx':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, skipReporting: true, notes: 'HA T455202 Chinese TS0041 phantom EP' },
    '_TZ3000_itb0omhv':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, skipReporting: true, notes: 'HA T455202 sibling' },
    '_TZ3000_x7mej5oc':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, skipReporting: true, notes: 'ZHA#1557 phantom EP' },
    '_TZ3000_axpdxqgu':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'direct', zcl200IsPercent: true, skipReporting: true, notes: 'Moes Star Ring TS0041 (Z2M#25720/#8072, ZHA 0041TO)' },
    // WHY(P2706 / Bastien): black TS0042/43 - prefer ZCL % not CR2032 voltage (0-84% ceiling)
    '_TZ3000_dzwgk7e2':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'direct', zcl200IsPercent: true, skipReporting: true, notes: 'Bastien TS0042 sticky 2-btn' },
    '_TZ3000_vsxvaj9i':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'direct', zcl200IsPercent: true, skipReporting: true, notes: 'Bastien TS0043 sticky 3-btn (0-84% voltage false ceiling)' },
    '_TZ3000_yj6k7vfo':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: 'TS0041 four-endpoint scene button' },
    '_TZ3000_u3nv1jwk':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: 'TS0044/TS004F 4-button scene switch' },
    '_TZ3000_kfu8zapd':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: 'TS004F 4-button scene switch' },
    '_TZ3000_xabckq1v':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: 'TS004F 4-button scene switch' },
    '_TZ3000_czuyt8lz':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: 'TS004F 4-button scene switch' },
    '_TZ3000_b3mgfu0d':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: 'TS004F 4-button scene switch' },
    '_TZ3000_rco1yzb1':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: 'TS004F 4-button scene switch' },
    '_TZ3000_qja6nq5z':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: 'TS004F smart knob' },
    '_TZ3000_gwkzibhs':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: 'TS004F smart knob' },
    '_TZ3000_a7ouggvs':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: 'Zemismart ZB-L03C-H 3-button CR2032' },
    '_TZ3000_qzjcsmar':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: 'Zemismart 3-button wall remote' },
    '_TZ3000_bczr4e10':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: '3-button scene remote' },
    '_TZ3000_famkxci2':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: '3-button scene remote' },
    '_TZ3000_mjwg6a52':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: '3-button scene remote' },
    '_TZ3000_mutfmn4u':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: '3-button scene remote' },
    '_TZ3000_ngsph3oj':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: '3-button scene remote' },
    '_TZ3000_uyjmm0et':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: '3-button scene remote' },
    '_TZ3000_i5j6k7l8':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: '3-button scene remote' },
    '_TZ3000_1kmurvlx':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: '3-button scene remote' },
    '_TZ3000_tzvbimpq':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: 'TS0042 2-button wireless remote' },
    '_TZ3000_wkai4ga5':   { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true, notes: 'TS0044 4-button scene remote' },
    '_TZE200_rhgsbacq':   { chemistry: 'AAA', source: 'tuya_dp', dpId: 110, algorithm: 'direct', notes: 'HOBEIAN ZG-204ZV 4-in-1 2xAAA' },
    '_TZE204_sxm7l9xa':   { chemistry: 'USB', source: 'none', algorithm: null, notes: '24GHz radar USB' },
    '_TZ3000_h1ipgkwn':   { chemistry: 'MAINS', source: 'none', algorithm: null, notes: '2-gang switch mains' },
    'LELLKI':             { chemistry: 'MAINS', source: 'none', algorithm: null, notes: 'USB outlet mains' }
  };

  /**
   * v5: Lookup battery profile par manufacturerName + productId
   */
  static lookupBatteryProfile(manufacturerName, productId) {
    if (manufacturerName) {
      const exact = _ciGet(UnifiedBatteryHandler.BATTERY_PROFILES, manufacturerName);
      if (exact) {
        return { source: 'manufacturer', ...exact };
      }
      let equalsIgnoreCase;
      try {
        ({ equalsIgnoreCase } = require('../utils/TuyaNormalizer'));
      } catch (_e) {
        equalsIgnoreCase = null;
      }
      if (equalsIgnoreCase) {
        for (const [key, profile] of Object.entries(UnifiedBatteryHandler.BATTERY_PROFILES)) {
          if (equalsIgnoreCase(key, manufacturerName)) {
            return { source: 'manufacturer', ...profile };
          }
        }
      }
    }
    // Fallback par productId pattern
    if (productId) {
      const pid = String(productId).toUpperCase();
      const defaults = {
        'TS0601': { chemistry: 'CR2032', source: 'tuya_dp', dpId: 4, algorithm: 'direct' },
        'TS0001': { chemistry: 'MAINS', source: 'none', algorithm: null },
        'TS0002': { chemistry: 'MAINS', source: 'none', algorithm: null },
        'TS0003': { chemistry: 'MAINS', source: 'none', algorithm: null },
        'TS0004': { chemistry: 'MAINS', source: 'none', algorithm: null },
        'TS011F': { chemistry: 'MAINS', source: 'none', algorithm: null },
        'TS0201': { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve' },
        'TS0202': { chemistry: 'AAA', source: 'zcl', algorithm: 'alkaline_curve' },
        'TS0203': { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve' },
        'TS0041': { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true },
        'TS0042': { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true },
        'TS0043': { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true },
        'TS0044': { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true },
        'TS004F': { chemistry: 'CR2032', source: 'zcl', algorithm: 'cr2032_curve', zcl200IsPercent: true },
        'TS0215A': { chemistry: 'CR2032', source: 'tuya_dp', dpId: 101, algorithm: 'direct' }
      };
      for (const [pattern, profile] of Object.entries(defaults)) {
        if (pid.startsWith(pattern)) {return { source: 'productId', ...profile };}
      }
    }
    return null;
  }

  static getTuyaBatteryDPs(options = {}) {
    const dps = new Set(BATTERY_DPS);
    const profile = options.profile || null;

    if (profile?.dpId !== null && profile?.dpId !== undefined) {
      dps.add(Number(profile.dpId));
    }
    if (profile?.dpIdState !== null && profile?.dpIdState !== undefined) {
      dps.add(Number(profile.dpIdState));
    }
    if (options.includeProfileOnly === true) {
      for (const dp of BATTERY_PROFILE_ONLY_PERCENT_DPS) {
        dps.add(dp);
      }
    }

    return [...dps]
      .filter(dp => Number.isFinite(dp) && dp > 0)
      .sort((a, b) => a - b);
  }

  static getTuyaVoltageDPs() {
    return [...VOLTAGE_DPS];
  }

  static isTuyaBatteryDP(dp, options = {}) {
    return UnifiedBatteryHandler.getTuyaBatteryDPs(options).includes(Number(dp));
  }

  static isTuyaVoltageDP(dp) {
    return VOLTAGE_DPS.includes(Number(dp));
  }

  static coerceNumericValue(value) {
    if (value === null || value === undefined) {return null;}
    if (typeof value === 'boolean') {return value ? 1 : 0;}
    if (typeof value === 'number') {
      if (Number.isFinite(value)) {return value;}
      return null;
    }
    if (typeof value === 'string' && value.trim() !== '') {
      const numeric = Number(value);
      return Number.isFinite(numeric) ? numeric : null;
    }
    if (Buffer.isBuffer(value)) {
      if (value.length === 0) {return null;}
      if (value.length <= 4) {return value.readUIntBE(0, value.length);}
      return value[value.length - 1];
    }
    if (Array.isArray(value)) {
      return UnifiedBatteryHandler.coerceNumericValue(Buffer.from(value));
    }
    if (typeof value === 'object') {
      return UnifiedBatteryHandler.coerceNumericValue(value.value ?? value.dpValue ?? value.data ?? value.raw);
    }
    return null;
  }

  static normalizeVoltage(rawVoltage) {
    try {
      const { normalizeVoltagePrecise } = require('./BatteryChemistryCurves');
      const v = normalizeVoltagePrecise(rawVoltage);
      if (v != null) {return v;}
    } catch (_e) { /* soft */ }
    const raw = UnifiedBatteryHandler.coerceNumericValue(rawVoltage);
    if (!Number.isFinite(raw) || raw <= 0) {return null;}

    if (raw >= 800 && raw <= 6000) {return raw / 1000;}
    if (raw > 100 && raw <= 600) {return raw / 100;}
    if (raw >= 20 && raw <= 60) {return raw / 10;}
    if (raw >= 0.8 && raw <= 15) {return raw;}
    return null;
  }

  static normalizeStoredBattery(value) {
    const numeric = UnifiedBatteryHandler.coerceNumericValue(value);
    if (!Number.isFinite(numeric)) {return null;}
    if (numeric === 255 || numeric === 0xFFFF || numeric < 0 || numeric > 200) {return null;}
    return numeric > 100 ? Math.round(numeric / 2) : Math.round(numeric);
  }

  static normalizeBatteryType(batteryType) {
    if (!batteryType) {return 'CR2032';}
    const key = String(batteryType).trim();
    // P2710: chemistry aliases (NiMH, LiFePO4, Homey 1.5V_*, curve algos -> specs)
    try {
      const { normalizeChemistryKey, EXTRA_SPECS } = require('./BatteryChemistryCurves');
      const n = normalizeChemistryKey(key);
      if (UnifiedBatteryHandler.BATTERY_SPECS[n] || EXTRA_SPECS[n]) {return n;}
    } catch (_e) { /* soft */ }
    const aliases = {
      cr2032: 'CR2032',
      '3v_2100': '3V_2100',
      '3v_2500': '3V_2500',
      cr2450: 'CR2450',
      cr123a: 'CR123A',
      aaa: 'AAA',
      aaa_alkaline: '2xAAA',
      aa: 'AA',
      aa_alkaline: '2xAA',
      lipo: 'Li-ion',
      li_ion: 'Li-ion',
      lithium_ion: 'Li-ion',
      unknown: 'CR2032',
    };
    return aliases[key.toLowerCase()] || key;
  }

  /**
   * v5 + P2710: Calculate percentage from voltage - chemistry curves + température
   * @param {number} voltage - Tension en volts (ou raw - normalizeVoltagePrecise)
   * @param {string} batteryType - Type de batterie (CR2032, AA, Li-ion, LiFePO4, NiMH...)
   * @param {number} temperature - Température ambiante en °C (défaut 20)
   * @returns {number} Pourcentage 0-100
   */
  static calculateFromVoltage(voltage, batteryType = 'CR2032', temperature = 20) {
    const normalizedType = UnifiedBatteryHandler.normalizeBatteryType(batteryType);
    let volts = Number(voltage);
    try {
      const { normalizeVoltagePrecise } = require('./BatteryChemistryCurves');
      const nv = normalizeVoltagePrecise(voltage);
      if (nv != null) {volts = nv;}
    } catch (_e) { /* soft */ }
    if (!Number.isFinite(volts)) {return null;}

    const specs = UnifiedBatteryHandler.BATTERY_SPECS[normalizedType]
      || UnifiedBatteryHandler.BATTERY_SPECS.CR2032;
    if (!specs?.curve) {return null;}

    let compensatedVoltage = volts;
    if (temperature < 20 && specs.tempCoeff) {
      compensatedVoltage = volts + (specs.tempCoeff * (20 - temperature));
    }

    if (compensatedVoltage >= specs.fresh) {return 100;}
    if (compensatedVoltage <= specs.dead) {return 0;}

    const curve = specs.curve;
    for (let i = 0; i < curve.length - 1; i++) {
      const high = curve[i];
      const low = curve[i + 1];
      if (compensatedVoltage >= low.v && compensatedVoltage <= high.v) {
        const vRange = high.v - low.v;
        const pRange = high.p - low.p;
        const vOffset = compensatedVoltage - low.v;
        const percentage = low.p + (vOffset / vRange) * pRange;
        return Math.round(Math.max(0, Math.min(100, percentage)));
      }
    }
    return compensatedVoltage > curve[0].v ? 100 : 0;
  }

  /**
   * v5 + P2710: Convertir Tuya DP / algorithme profil -> pourcentage
   */
  static calculateFromTuyaDP(dpValue, algorithm = 'direct', options = {}) {
    if (dpValue === null || dpValue === undefined || isNaN(dpValue)) {return null;}
    const batteryType = options.batteryType || options.chemistry || 'CR2032';
    switch (algorithm) {
      case 'multiply_2': return Math.round(Math.max(0, Math.min(100, dpValue * 2)));
      case 'divide_2': return Math.round(Math.max(0, Math.min(100, dpValue / 2)));
      case 'div2': return Math.round(Math.max(0, Math.min(100, dpValue / 2)));
      case 'enum3':
      case 'battery_state':
        return { 0: 10, 1: 50, 2: 100 }[Number(dpValue)] ?? null;
      case 'enum4':
        return { 0: 5, 1: 20, 2: 60, 3: 100 }[Number(dpValue)] ?? null;
      case 'low_bool':
        return Number(dpValue) ? 10 : 100;
      case 'millivolt':
      case 'mv':
      case 'cr2032_curve':
      case 'cr2450_curve':
      case 'alkaline_curve':
      case 'lithium_flat':
      case 'voltage_curve': {
        const voltage = UnifiedBatteryHandler.normalizeVoltage(dpValue);
        const chem = algorithm === 'alkaline_curve' ? options.batteryType || '2xAAA'
          : algorithm === 'cr2450_curve' ? 'CR2450'
          : algorithm === 'lithium_flat' ? 'CR2032'
          : batteryType;
        return voltage === null ? null
          : UnifiedBatteryHandler.calculateFromVoltage(voltage, chem, options.temperature);
      }
      case 'direct':
      default: return Math.round(Math.max(0, Math.min(100, dpValue)));
    }
  }

  // Z2M #11470: Manufacturers that legitimately use value 200 (not a sentinel)
  static BATTERY_200_WHITELIST = new Set(['_TZ3000_lqmvrwa2']);

  // v9.0.365: Manufacturers known to report battery on a 0-50 scale (50 = 100%).
  // Doubling is applied ONLY for these - never as a generic heuristic.
  static BATTERY_0_50_SCALE_MFRS = new Set(['_TZE284_vvmbj46n', '_TZE200_vvmbj46n']);

  static normalizeTuyaBatteryValue(dp, value, options = {}) {
    const dpId = Number(dp);
    const raw = UnifiedBatteryHandler.coerceNumericValue(value);
    if (!Number.isFinite(dpId) || !Number.isFinite(raw)) {return null;}

    const profile = options.profile || null;
    const lastValue = options.lastValue === null || options.lastValue === undefined
      ? null
      : Number(options.lastValue);
    const hasLastValue = Number.isFinite(lastValue);
    const profileMatches =
      Number(profile?.dpId) === dpId ||
      Number(profile?.dpIdState) === dpId ||
      options.profileMatch === true;
    const stateMode = options.stateMode || profile?.stateMode || null;

    if (UnifiedBatteryHandler.isTuyaVoltageDP(dpId)) {
      const voltage = UnifiedBatteryHandler.normalizeVoltage(value);
      if (voltage === null) {return null;}
      const batteryType = options.batteryType || profile?.chemistry || 'CR2032';
      return UnifiedBatteryHandler.calculateFromVoltage(voltage, batteryType, options.temperature);
    }

    if (BATTERY_STATE_DPS.includes(dpId) || (profileMatches && profile?.algorithm === 'enum3')) {
      if (typeof value === 'boolean' || stateMode === 'low_bool' || profile?.algorithm === 'low_bool') {
        if (raw === 1) {return 10;}
        return hasLastValue ? Math.max(20, Math.round(lastValue)) : 100;
      }
      if (raw >= 0 && raw <= 2) {
        return raw === 0 ? 10 : raw === 1 ? 50 : 100;
      }
      return null;
    }

    if (raw === 255 || raw === 0xFFFF || raw < 0) {return null;}

    if (profileMatches && profile?.algorithm) {
      const profileResult = UnifiedBatteryHandler.calculateFromTuyaDP(raw, profile.algorithm, {
        batteryType: options.batteryType || profile.chemistry,
        temperature: options.temperature,
      });
      if (profileResult !== null) {return profileResult;}
    }

    const percentDp =
      BATTERY_PERCENT_DPS.includes(dpId) ||
      (profileMatches && BATTERY_PROFILE_ONLY_PERCENT_DPS.includes(dpId));
    if (!percentDp) {return null;}

    if (BATTERY_EXTENDED_PERCENT_DPS.includes(dpId) && raw <= 2 && !profileMatches) {
      return null;
    }
    if (raw > 200) {return null;}

    return raw > 100 ? Math.round(raw / 2) : Math.round(raw);
  }

  static normalizeZigbeeValue(rawValue, options = {}) {
    if (rawValue === null || rawValue === undefined || isNaN(rawValue)) {return null;}
    const treat200AsSentinel = options.treat200AsSentinel === true;
    const manufacturer = options.manufacturer || '';

    // v9.0.89: Filter ZCL sentinels before voltage heuristics.
    // 255 must stay "unknown", not become a fake 2.55V battery reading.
    if (rawValue === 255 || rawValue === 0xFFFF) {return null;}  // 255/65535 = unknown/invalid
    if (rawValue === 200) {
        // Z2M pattern: filter 200 only for profiles that explicitly mark it unavailable.
        if (treat200AsSentinel && !UnifiedBatteryHandler.BATTERY_200_WHITELIST.has(manufacturer)) {
            return null; // 200 = "not available" sentinel
        }
        return 100; // ZCL standard 200 = 100%
    }

    // v9.0.87: Smart Heuristic for Voltage sent as Percentage (Z2M/ZHA quirk)
    // Some sensors send 3000 (meaning 3000mV) in the percentage attribute
    if (rawValue > 200 && rawValue < 4000) {
        const voltage = rawValue > 1000 ? rawValue / 1000 : rawValue / 10;
        return UnifiedBatteryHandler.calculateFromVoltage(voltage, options.batteryType || 'CR2032');
    }

    // v9.0.87: 0-50 scale anomaly (TZE200_vvmbj46n and similar)
    // Some Tuya devices report 0-50 where 50 = 100%
    // v9.0.365: CURATED ONLY - a generic 0-50 doubling misreads genuinely
    // discharged devices (a real 40% report became 80%). Only manufacturers
    // known to use the 0-50 scale are doubled; everyone else passes through.
    if (rawValue > 0 && rawValue <= 50 && manufacturer) {
      const mfrLower = String(manufacturer).toLowerCase();
      let is050 = UnifiedBatteryHandler.BATTERY_0_50_SCALE_MFRS.has(manufacturer);
      if (!is050) {
        for (const known of UnifiedBatteryHandler.BATTERY_0_50_SCALE_MFRS) {
          if (String(known).toLowerCase() === mfrLower) { is050 = true; break; }
        }
      }
      if (is050) {
        return Math.min(100, Math.round(rawValue * 2));
      }
    }

    if (rawValue > 100 && rawValue < 200) {return Math.round(rawValue / 2);}  // ZCL 0-200 scale -> 0-100%
    if (rawValue >= 0 && rawValue <= 100) {return Math.round(rawValue);}       // Already 0-100% - return as-is

    // Out of range - clamp to 0-100
    return Math.round(Math.max(0, Math.min(100, rawValue)));
  }

  // =============================================================================
  // CONSTRUCTEUR
  // =============================================================================

  constructor(device) {
    this.device = device;
    this.homey = device?.homey || globalThis;
    this.source = null;       // 'zcl' | 'tuya' | 'unknown'
    this.lastValue = null;
    this.lastVoltage = null;
    this.initialized = false;
    this._destroyed = false;

    // L14: all capability writes prefer safeSetCapabilityValue (SanityFilter + flow)

    // v5: Battery type auto-détecté
    this.batteryType = null;

    // v5: Temperature ambiante (pour compensation)
    this.temperature = 20;

    // v5: Smoothing (EMA)
    this.smoothingFactor = 0.3;
    this.lastSmoothedValue = null;

    // v5: Health monitoring
    this.health = {
      drainRate: null,
      estimatedDays: null,
      lastUpdate: null,
      history: []
    };

    // v5: Polling
    this._pollingInterval = null;

    // v5: Anti-flood
    this._lastBattUpdate = 0;

    // v5: Profile cache
    this._profile = null;

    // v5: Store battery sur arrêt
    this._storeInterval = null;

    // v1.0: Battery Health Intelligence
    this.batteryHealthIntelligence = null;

    // v1.0: Previous health status for flow card triggers
    this._previousHealthStatusCode = null;
  }

  /**
   * L14 commit gate - prefer safeSetCapabilityValue (SanityFilter + anti-flood + flows).
   * P209: measure_battery tagged with multi-protocol source when known.
   */
  async _safeSetCap(capability, value, meta = {}) {
    if (!this.device || value === undefined || value === null) {return;}
    if (typeof this.device.hasCapability === 'function' && !this.device.hasCapability(capability)) {return;}
    try {
      if (capability === 'measure_battery') {
        try {
          const { commitBatteryPercent } = require('./MultiProtocolBatteryPercent');
          const r = await commitBatteryPercent(this.device, value, {
            protocol: meta.source || this._lastBatterySource || 'zcl',
            estimated: meta.estimated,
            batteryType: this.batteryType,
          });
          if (r?.ok) {return;}
        } catch (_e) { /* fall through */ }
      }
      if (typeof this.device.safeSetCapabilityValue === 'function') {
        await this.device.safeSetCapabilityValue(capability, value, {
          source: meta.source || (capability === 'measure_battery' ? 'zcl' : undefined),
        });
        return;
      }
      if (typeof this.device.setCapabilityValue === 'function') {
        await this.device.setCapabilityValue(capability, value);
      }
    } catch (_e) { /* non-critical */ }
  }

  _safeSetCapFireAndForget(capability, value) {
    this._safeSetCap(capability, value).catch(() => {});
  }

  // =============================================================================
  // INITIALIZATION (v8 runtime-adaptive + v5 enrichi)
  // =============================================================================

  /**
   * Initialize battery handling - fusion v8 runtime-adaptive + v5 enrichi
   */
  async initialize(zclNode) {
    if (this.initialized) {return;}

    this.device.log('[BATTERY-UNIFIED] [BAT] Initializing Phoenix Sovereign v8.3.0...');

    // v5: Detect battery type from device driver
    this.batteryType = this._detectBatteryType();
    this.device.log(`[BATTERY-UNIFIED] [STAT] Battery type: ${this.batteryType}`);

    // v5: Lookup profile from BatteryProfileDatabase
    const settings = this.device.getSettings?.() || {};
    const mfr = settings.zb_manufacturer_name || '';
    const modelId = settings.zb_model_id || '';
    this._profile = UnifiedBatteryHandler.lookupBatteryProfile(mfr, modelId);
    if (this._profile) {
      this.device.log(`[BATTERY-UNIFIED] [LIST] Profile found: ${this._profile.notes || 'generic'} (${this._profile.source})`);
    }

    // v1.0: Initialize Battery Health Intelligence
    await this._initBatteryHealthIntelligence();

    // v8: Detect ALL available energy sources
    const hasZclBattery = this._hasZclBatteryCluster(zclNode);
    const isTuyaDP = this._isTuyaDPDevice();
    const hasIasZone = this._hasIasZoneCluster(zclNode);
    const isMains = this.device.mainsPowered === true || this._profile?.chemistry === 'MAINS' || this._profile?.chemistry === 'USB';
    const isKinetic = this._isKineticDevice();

    this.device.log(`[BATTERY-UNIFIED] Detection: ZCL=${hasZclBattery} TuyaDP=${isTuyaDP} IAS=${hasIasZone} Mains=${isMains} Kinetic=${isKinetic}`);

    // v8: Runtime capability adaptation
    await this._adaptBatteryCapabilities(hasZclBattery, isTuyaDP, hasIasZone, isMains, isKinetic);

    // Restore stored battery value
    await this._restoreStoredBattery();

    // Setup sources
    const sources = [];
    const hasBatteryCap = this.device.hasCapability?.('measure_battery') === true;
    const hasAlarmCap = this.device.hasCapability?.('alarm_battery') === true;
    const isBatteryDriven = !isMains && !isKinetic && (hasBatteryCap || hasAlarmCap);

    if (hasZclBattery || (isBatteryDriven && hasBatteryCap)) {
      await this._setupZclBattery(zclNode);
      sources.push('zcl');
    }

    if (isTuyaDP || (isBatteryDriven && hasBatteryCap)) {
      this._setupTuyaBattery();
      sources.push('tuya');
    }

    if (hasIasZone || (isBatteryDriven && hasAlarmCap)) {
      this._setupIasZoneBattery(zclNode);
      sources.push('ias');
    }

    this.source = sources.length > 0 ? sources.join('+') : isMains ? 'mains' : isKinetic ? 'kinetic' : 'unknown';
    this.device.log(`[BATTERY-UNIFIED] [OK] Energy source(s): ${this.source}`);

    if (sources.length === 0 && !isMains && !isKinetic) {
      this._setDefaultBattery();
    }

    // v5: Start active polling - sleepy remotes report on wake, never on a timer
    this._startPolling();

    // v5: Periodic store saver (every 5 min)
    this._storeInterval = this._setInterval(() => {
      if (this._destroyed) {return;}
      if (this.lastValue !== null) {
        this.device.setStoreValue?.('last_battery_percentage', this.lastValue).catch(() => {});
      }
      if (this.lastVoltage !== null) {
        this.device.setStoreValue?.('battery_voltage', this.lastVoltage).catch(() => {});
      }
    }, 300000);

    this.initialized = true;
  }

  // =============================================================================
  // v5: BATTERY TYPE DETECTION
  // =============================================================================

  _detectBatteryType() {
    const settings = this.device.getSettings?.() || {};
    const driverId = (this.device.driver?.id || '').toLowerCase();

    // 1. User setting override
    if (settings.battery_type && settings.battery_type !== 'auto') {
      return settings.battery_type;
    }

    // 2. Profile lookup first
    const mfr = settings.zb_manufacturer_name || '';
    const modelId = settings.zb_model_id || '';
    const profile = UnifiedBatteryHandler.lookupBatteryProfile(mfr, modelId);
    if (profile?.chemistry && !['MAINS', 'USB', 'NONE'].includes(profile.chemistry)) {
      return profile.chemistry;
    }

    // 3. Driver-based detection (DEVICE_BATTERY_MAP)
    for (const [keyword, batteryType] of Object.entries(UnifiedBatteryHandler.DEVICE_BATTERY_MAP)) {
      if (driverId.includes(keyword)) {
        return batteryType;
      }
    }

    // 4. Voltage-based fallback
    if (this.lastVoltage) {
      if (this.lastVoltage > 3.8) {return 'Li-ion';}
      if (this.lastVoltage > 3.2) {return 'CR2032';}
      if (this.lastVoltage > 2.8 && this.lastVoltage < 3.2) {return '2xAAA';}
      if (this.lastVoltage > 1.3 && this.lastVoltage < 1.7) {return 'AAA';}
    }

    return 'CR2032'; // Safe default
  }

  /**
   * v5: Detect device type for polling interval
   */
  _detectDeviceType() {
    const driverId = (this.device.driver?.id || '').toLowerCase();
    for (const keyword of Object.keys(UnifiedBatteryHandler.INTERVALS)) {
      if (driverId.includes(keyword.replace('sensor_', ''))) {
        return keyword;
      }
    }
    return 'default';
  }

  // =============================================================================
  // v8: Runtime capability adaptation (conservé)
  // =============================================================================

  async _adaptBatteryCapabilities(hasZcl, hasTuya, hasIas, isMains, isKinetic) {
    try {
      const hasMeasure = this.device.hasCapability?.('measure_battery');
      const hasAlarm = this.device.hasCapability?.('alarm_battery');

      if (isMains || isKinetic) {
        if (hasMeasure) {
          await this.device.removeCapability('measure_battery').catch(() => {});
          this.device.log('[BATTERY-UNIFIED] [PWR] Removed measure_battery (mains/kinetic)');
        }
        if (hasAlarm) {
          await this.device.removeCapability('alarm_battery').catch(() => {});
          this.device.log('[BATTERY-UNIFIED] [PWR] Removed alarm_battery (mains/kinetic)');
        }
        return;
      }

      if (hasZcl || hasTuya) {
        if (!hasMeasure) {
          await this.device.addCapability('measure_battery').catch(() => {});
          this.device.log('[BATTERY-UNIFIED] + Added measure_battery');
        }
        if (hasAlarm) {
          await this.device.removeCapability('alarm_battery').catch(() => {});
          this.device.log('[BATTERY-UNIFIED] - Removed alarm_battery (SDK v3)');
        }
        return;
      }

      if (hasIas && !hasZcl && !hasTuya) {
        if (!hasAlarm) {
          await this.device.addCapability('alarm_battery').catch(() => {});
          this.device.log('[BATTERY-UNIFIED] + Added alarm_battery (IAS only)');
        }
        if (hasMeasure) {
          await this.device.removeCapability('measure_battery').catch(() => {});
          this.device.log('[BATTERY-UNIFIED] - Removed measure_battery (SDK v3)');
        }
        return;
      }
    } catch (err) {
      this.device.log('[BATTERY-UNIFIED] Capability adaptation error:', err.message);
    }
  }

  // =============================================================================
  // v5: Restore stored battery
  // =============================================================================

  async _restoreStoredBattery() {
    try {
      let stored = null;
      for (const key of STORED_BATTERY_KEYS) {
        stored = UnifiedBatteryHandler.normalizeStoredBattery(await this.device.getStoreValue?.(key));
        if (stored !== null) {break;}
      }

      let storedVoltage = null;
      for (const key of STORED_VOLTAGE_KEYS) {
        storedVoltage = UnifiedBatteryHandler.normalizeVoltage(await this.device.getStoreValue?.(key));
        if (storedVoltage !== null) {break;}
      }

      if (stored !== null) {
        const current = this.device.getCapabilityValue?.('measure_battery');
        if (current === null || current === undefined) {
          this.device.log(`[BATTERY-UNIFIED] [SYNC] Restored stored battery: ${stored}%`);
          this.lastValue = stored;
          if (this.device.hasCapability?.('measure_battery')) {
            await this._safeSetCap('measure_battery', stored);
          }
        }
      }
      if (storedVoltage !== null) {
        this.lastVoltage = storedVoltage;
      }
    } catch { /* ignore */ }
  }

  // =============================================================================
  // v5: Active polling
  // =============================================================================

  _startPolling() {
    try {
      const { shouldProactivePowerCfgRead } = require('../zigbee/PowerClusterPolicy');
      if (!shouldProactivePowerCfgRead(this.device)) {
        this.device.log('[BATTERY-UNIFIED] Sleepy remote - skip PowerCfg poll timer (listen on wake/report)');
        return;
      }
    } catch (_e) { /* policy optional in unit tests */ }

    const deviceType = this._detectDeviceType();
    const baseSec = UnifiedBatteryHandler.INTERVALS[deviceType] || UnifiedBatteryHandler.INTERVALS.default;
    let intervalMs = baseSec * 1000;
    // P2689 - adaptive poll cadence by SOC + chemistry (accus vs coin)
    try {
      const { resolvePollIntervalMs } = require('./SmartBatteryAdaptivePrecision');
      const adaptive = resolvePollIntervalMs({
        chemistry: this.batteryType || this._profile?.chemistry,
        percent: this.lastValue ?? this.device.getCapabilityValue?.('measure_battery'),
        baseIntervalSec: baseSec,
        deviceClass: deviceType,
        sleepy: false,
        skipProactive: false,
      });
      if (adaptive == null) {
        this.device.log('[BATTERY-UNIFIED] P2689 adaptive - no proactive poll for this chemistry/class');
        return;
      }
      intervalMs = adaptive;
    } catch (_e) { /* soft */ }
    this.device.log(`[BATTERY-UNIFIED] [TIME] Polling interval: ${(intervalMs / 3600000).toFixed(2)}h (type: ${deviceType}, P2689)`);

    if (this._pollingInterval) {
      clearInterval(this._pollingInterval);
    }

    this._pollingInterval = this._setInterval(() => {
      if (this._destroyed) {return;}
      this._poll().catch(e => this.device.log('[BATTERY] Poll error:', e.message));
    }, intervalMs);
  }

  _setInterval(fn, ms) {
    const scheduler = this.homey && typeof this.homey.setInterval === 'function'
      ? this.homey
      : globalThis;
    return scheduler.setInterval(fn, ms);
  }

  _clearInterval(timer) {
    const scheduler = this.homey && typeof this.homey.clearInterval === 'function'
      ? this.homey
      : globalThis;
    return scheduler.clearInterval(timer);
  }

  async _poll() {
    try {
      if (this.source?.includes('zcl')) {
        const ep = this._findEndpointByCluster(['powerConfiguration', 'genPowerCfg', 0x0001, '0x0001', 1], this.device.zclNode);
        const cluster = ep?.clusters?.powerConfiguration || ep?.clusters?.genPowerCfg || ep?.clusters?.[1];
        if (cluster) {
          // v9.0.412 (P92.120): smart read - genPowerCfg attrs the device
          // already rejected (UNSUPPORTED_ATTRIBUTE, classic on Tuya) are
          // skipped silently and the Tuya DP path takes over immediately.
          const requestDpFallback = async (device) => {
            if (device.tuyaEF00Manager) {
              for (const dp of UnifiedBatteryHandler.getTuyaBatteryDPs({ profile: this._profile })) {
                await device.tuyaEF00Manager.requestDP(dp).catch(() => {});
              }
            }
          };
          const attrs = await readAttributesSmart(this.device, cluster, 'genPowerCfg',
            ['batteryPercentageRemaining', 'batteryVoltage'], {
              onFallback: requestDpFallback,
              fallbackLabel: 'tuya-dp',
            });
          if (attrs.batteryPercentageRemaining !== undefined) {
            const percent = UnifiedBatteryHandler.normalizeZigbeeValue(attrs.batteryPercentageRemaining, {
              batteryType: this.batteryType,
              treat200AsSentinel: this._profile?.zcl200IsPercent === false,
            });
            if (percent !== null) {this._updateBattery(percent, false, { source: 'poll-zcl-percentage', estimated: false });}
          }
          if (attrs.batteryVoltage !== undefined) {
            const voltage = UnifiedBatteryHandler.normalizeVoltage(attrs.batteryVoltage);
            if (voltage !== null) {this._updateVoltage(voltage);}
          }
        }
      }
      if (this.source?.includes('tuya') && this.device.tuyaEF00Manager) {
        for (const dp of UnifiedBatteryHandler.getTuyaBatteryDPs({ profile: this._profile })) {
          await this.device.tuyaEF00Manager.requestDP(dp).catch(() => {});
        }
      }
    } catch { /* silent (sleeping device) */ }
  }

  // =============================================================================
  // v8: Find endpoint by cluster (conservé)
  // =============================================================================

  _findEndpointByCluster(clusterKeys, zclNode) {
    try {
      if (!zclNode?.endpoints) {return null;}
      const keys = Array.isArray(clusterKeys) ? clusterKeys : [clusterKeys];
      for (const epKey of Object.keys(zclNode.endpoints)) {
        const ep = zclNode.endpoints[epKey];
        if (!ep?.clusters) {continue;}
        for (const key of keys) {
          if (ep.clusters[key] || ep.clusters[Number(key)] || ep.clusters[String(key)]) {
            return ep;
          }
        }
      }
      return null;
    } catch { return null; }
  }

  // =============================================================================
  // v8: Detection helpers (conservés)
  // =============================================================================

  _hasIasZoneCluster(zclNode) {
    try {
      const ep = this._findEndpointByCluster(['iasZone', 'ssIasZone', 0x0500, '0x0500'], zclNode);
      if (!ep?.clusters) {return false;}
      return !!(ep.clusters.iasZone || ep.clusters.ssIasZone || ep.clusters[0x0500] || ep.clusters['0x0500']);
    } catch { return false; }
  }

  _isKineticDevice() {
    try {
      const settings = this.device.getSettings?.() || {};
      const modelId = (settings.zb_model_id || '').toUpperCase();
      const energy = this.device.getEnergy?.();
      if (energy?.batteries?.length > 0) {return false;}
      const driverId = (this.device.driver?.id || '').toLowerCase();
      if (driverId.includes('battery') || driverId.includes('button_wireless') || driverId.includes('remote')) {return false;}
      const hasBatteryCaps = this.device.hasCapability?.('measure_battery') || this.device.hasCapability?.('alarm_battery');
      if (hasBatteryCaps) {return false;}
      const kineticModels = ['TS0044', 'TS0046'];
      return kineticModels.includes(modelId);
    } catch { return false; }
  }

  _hasZclBatteryCluster(zclNode) {
    try {
      const ep = this._findEndpointByCluster(['powerConfiguration', 'genPowerCfg', 0x0001, '0x0001', 1], zclNode);
      if (!ep?.clusters) {return false;}
      return !!(ep.clusters.powerConfiguration || ep.clusters.genPowerCfg || ep.clusters[0x0001] || ep.clusters['0x0001'] || ep.clusters[1]);
    } catch { return false; }
  }

  _isTuyaDPDevice() {
    try {
      const settings = this.device.getSettings?.() || {};
      const store = this.device.getStore?.() || {};
      const modelId = settings.zb_model_id || settings.zb_modelId || store.modelId || '';
      const mfr = settings.zb_manufacturer_name || settings.zb_manufacturerName || store.manufacturerName || '';
      return modelId.toUpperCase() === 'TS0601' || mfr.toUpperCase().startsWith('_TZE');
    } catch { return false; }
  }

  // =============================================================================
  // v8: ZCL battery setup (conservé + v5 normalize)
  // =============================================================================

  async _setupZclBattery(zclNode) {
    try {
      const ep = this._findEndpointByCluster(['powerConfiguration', 'genPowerCfg', 0x0001, '0x0001', 1], zclNode);
      const cluster = ep?.clusters?.powerConfiguration || ep?.clusters?.genPowerCfg || ep?.clusters?.[1];
      if (!cluster) {
        this.device.log('[BATTERY-UNIFIED] [WARN] ZCL battery cluster missing');
        return;
      }

      try {
        // v9.0.412 (P92.120): skip attrs already known unsupported on this
        // device (persisted negative cache) - kills the per-boot flood of
        // UNSUPPORTED_ATTRIBUTE on Tuya devices without genPowerCfg attrs.
        const attrs = await readAttributesSmart(this.device, cluster, 'genPowerCfg',
          ['batteryPercentageRemaining', 'batteryVoltage'], { fallbackLabel: 'tuya-dp' });
        if (attrs.batteryPercentageRemaining !== undefined) {
          const percent = UnifiedBatteryHandler.normalizeZigbeeValue(attrs.batteryPercentageRemaining, {
            batteryType: this.batteryType,
            treat200AsSentinel: this._profile?.zcl200IsPercent === false,
          });
          if (percent !== null) {
            this._updateBattery(percent, false, { source: 'zcl-read-percentage', estimated: false });
          }
        }
        if (attrs.batteryVoltage !== undefined) {
          const voltage = UnifiedBatteryHandler.normalizeVoltage(attrs.batteryVoltage);
          if (voltage !== null) {this._updateVoltage(voltage);}
        }
      } catch { /* normal for sleeping */ }

      cluster.on('attr.batteryPercentageRemaining', (value) => {
        const water = require('./zcl-percent');
        if (water.isWaterLeak(this.device) && !water.isValidZclPercentage(value)) {return;}
        const percent = UnifiedBatteryHandler.normalizeZigbeeValue(value, {
          batteryType: this.batteryType,
          treat200AsSentinel: this._profile?.zcl200IsPercent === false,
        });
        if (percent !== null) {
          this._updateBattery(percent, false, { source: 'zcl-report-percentage', estimated: false });
        }
      });

      cluster.on('attr.batteryVoltage', (value) => {
        const voltage = UnifiedBatteryHandler.normalizeVoltage(value);
        if (voltage !== null) {this._updateVoltage(voltage);}
      });

      try {
        // P2689 / Z2M-style: adaptive minChange by SOC - skip entirely for skipReporting profiles
        if (this._profile?.skipReporting || this._profile?.skipBatteryReporting) {
          this.device.log('[BATTERY-UNIFIED] P2689 skip configureReporting (profile skipReporting)');
        } else {
          const { buildAdaptiveReportingConfig } = require('./SmartBatteryAdaptivePrecision');
          const cfg = buildAdaptiveReportingConfig({
            chemistry: this.batteryType || this._profile?.chemistry,
            percent: this.lastValue ?? this.device.getCapabilityValue?.('measure_battery'),
          });
          await cluster.configureReporting({
            batteryPercentageRemaining: {
              minInterval: cfg.minInterval,
              maxInterval: cfg.maxInterval,
              minChange: cfg.minChange,
            },
          });
          this.device.log(`[BATTERY-UNIFIED] P2689 reporting band=${cfg.band} minChange=${cfg.minChange}`);
        }
      } catch { /* normal for sleepy */ }

      this.device.log('[BATTERY-UNIFIED] [OK] ZCL battery configured');
    } catch (err) {
      this.device.error('[BATTERY-UNIFIED] ZCL setup failed:', err.message);
    }
  }

  // =============================================================================
  // v8: Tuya DP battery setup (conservé + v5 profile-aware)
  // =============================================================================

  _setupTuyaBattery() {
    let attempts = 0;
    const bindManager = () => {
      const ef00Manager = this.device.tuyaEF00Manager;
      if (ef00Manager) {
        UnifiedBatteryHandler.getTuyaBatteryDPs({ profile: this._profile, includeProfileOnly: true }).forEach(dp => {
          ef00Manager.on(`dp-${dp}`, (value) => this._handleTuyaBatteryDP(dp, value));
        });
        UnifiedBatteryHandler.getTuyaVoltageDPs().forEach(dp => {
          ef00Manager.on(`dp-${dp}`, (value) => this._handleTuyaVoltageDP(dp, value));
        });
        this.device.log('[BATTERY-UNIFIED] [OK] Tuya DP listeners registered');
        return true;
      }
      return false;
    };

    if (!bindManager()) {
      const checkInterval = this._setInterval(() => { if (this._destroyed) {return;} attempts++;
        if (bindManager()) {
          this._clearInterval(checkInterval);
        } else if (attempts > 30) {
          this._clearInterval(checkInterval);
          this.device.log('[BATTERY-UNIFIED] [WARN] Tuya DP battery listeners NOT registered (no EF00 manager found)');
        } }, 500);
    }

    (this.device.homey?.setTimeout ? this.device.homey.setTimeout.bind(this.device.homey) : globalThis.setTimeout)(() => {
      if (this._destroyed) {return;}
      if (this.lastValue === null) { this._setDefaultBattery(); }
    }, 5000);
  }

  _handleTuyaBatteryDP(dp, value) {
    const zgRx = this.device && typeof this.device._getRadarConfig === 'function'
      ? require('../protocol/Zg204zvRx') : null;
    if (zgRx && zgRx.rejectBattery(this.device, dp)) {
      this.device.log('[BATTERY-UNIFIED] [P3452] DP' + dp + ' skipped (device DP map: not battery)');
      return;
    }
    // WHY(P3452 / diags 0955e51a + f98aae6e HOBEIAN ZG-204ZK 9.0.1649): the generic battery DP list
    // (2/4/102...) also caught the radar's settings - DP2 static sensitivity 6 became "94 %", DP102
    // fading_time 60 became "60 %", DP4 distance 500 was "inverted". When the device's own DP map
    // gives this DP a non-battery role, that map wins.
    if (this._p3452DpOwnedByNonBattery(dp)) {
      this.device.log(`[BATTERY-UNIFIED] [P3452] DP${dp} skipped (device DP map: not battery)`);
      return;
    }
    // v9.1.0: Use normalization to handle inconsistent reporting patterns
    const percent = this._normalizeBatteryValue(value, dp);

    // Validate the normalized value
    if (!this._validateBatteryValue(percent, this.lastValue)) {
      this.device.log(`[BATTERY-UNIFIED] [WARN] Tuya DP${dp}: Rejected invalid value ${value} -> ${percent}`);
      return;
    }

    this.device.log(`[BATTERY-UNIFIED] [A] Tuya DP${dp}: ${percent}%`);
    this._updateBattery(percent, false, { source: `tuya-dp-${dp}`, estimated: false });
  }

  /**
   * P3452: true when the device's explicit DP map (dpMappings or radar config dpMap) maps this DP
   * to something that is not battery. A battery profile that names this DP keeps it.
   */
  _p3452DpOwnedByNonBattery(dp) {
    try {
      const n = Number(dp);
      const prof = this._profile || null;
      if (prof && (Number(prof.dpId) === n || Number(prof.dpIdState) === n)) {return false;}
      const d = this.device || {};
      const maps = [];
      if (d.dpMappings && typeof d.dpMappings === 'object') {maps.push(d.dpMappings);}
      if (typeof d._getRadarConfig === 'function') {
        const cfg = d._getRadarConfig();
        if (cfg && cfg.dpMap && typeof cfg.dpMap === 'object') {maps.push(cfg.dpMap);}
      }
      for (const m of maps) {
        const e = m[n] !== undefined ? m[n] : m[String(n)];
        if (!e || typeof e !== 'object') {continue;}
        // only an entry that states its role counts ({} placeholders keep the legacy path)
        const explicit = 'cap' in e || 'capability' in e || !!e.setting || !!e.internal;
        if (!explicit) {continue;}
        const cap = e.cap !== undefined ? e.cap : e.capability;
        const tag = `${cap || ''} ${e.setting || ''} ${e.internal || ''} ${e.type || ''}`;
        return !/batt/i.test(tag);
      }
    } catch (_e) { /* fall through: keep legacy behaviour */ }
    return false;
  }

  _handleTuyaVoltageDP(dp, value) {
    const voltage = UnifiedBatteryHandler.normalizeVoltage(value);
    if (voltage !== null) {
      this.device.log(`[BATTERY-UNIFIED] [A] Tuya voltage DP${dp}: ${voltage}V`);
      this._updateVoltage(voltage);
    }
  }

  // =============================================================================
  // v8: IAS Zone battery (conservé)
  // =============================================================================

  _setupIasZoneBattery(zclNode) {
    try {
      const ep = this._findEndpointByCluster(['iasZone', 'ssIasZone', 0x0500, '0x0500'], zclNode);
      const cluster = ep?.clusters?.iasZone || ep?.clusters?.ssIasZone || ep?.clusters[0x0500] || ep?.clusters['0x0500'];
      if (!cluster) {
        this.device.log('[BATTERY-UNIFIED] [WARN] IAS Zone cluster missing');
        return;
      }

      cluster.on('attr.zoneStatus', (status) => {
        // P3398: Bitmap -> number; `status & 0x08` on the object was always 0.
        const zsBits = require('../zigbee/ZoneStatusRx').zoneStatusBits(status);
        if (zsBits) {this._updateBatteryAlarm(zsBits.battery);}
      });

      this.device.log('[BATTERY-UNIFIED] [OK] IAS Zone battery listener configured');
    } catch (err) {
      this.device.log('[BATTERY-UNIFIED] IAS Zone setup error:', err.message);
    }
  }

  _updateBatteryAlarm(isLow) {
    if (this.device.hasCapability?.('alarm_battery')) {
      this._safeSetCapFireAndForget('alarm_battery', isLow);
      this.device.log(`[BATTERY-UNIFIED] [BAT] Battery alarm: ${isLow ? 'LOW' : 'OK'}`);
    }
    if (isLow && this.device.hasCapability?.('measure_battery') && this.lastValue === null) {
      this._updateBattery(5, true, { source: 'ias-low-alarm-estimate', estimated: true });
    }
  }

  // =============================================================================
  // v8: Default battery restore (conservé)
  // =============================================================================

  _setDefaultBattery() {
    if (this.device.hasCapability?.('measure_battery')) {
      const current = this.device.getCapabilityValue?.('measure_battery');
      if (current === null || current === undefined) {
        let storedPercent = null;
        for (const key of STORED_BATTERY_KEYS) {
          storedPercent = UnifiedBatteryHandler.normalizeStoredBattery(this.device.getStoreValue?.(key));
          if (storedPercent !== null) {break;}
        }
        if (storedPercent !== null) {
          this.device.log(`[BATTERY-UNIFIED] [SYNC] Restored stored battery: ${storedPercent}%`);
          this._updateBattery(storedPercent, true, {
            source: 'stored',
            estimated: this.device.getStoreValue?.('last_battery_estimated') === true,
          });
        } else {
          this.device.log('[BATTERY-UNIFIED] Battery unknown - leaving unset until first report');
        }
      }
    }
  }

  // =============================================================================
  // v8: _updateBattery + v5: Smoothing (EMA), Health, Anti-flood
  // =============================================================================

  _updateBattery(percent, force = false, meta = {}) {
    if (force && typeof force === 'object') {
      meta = force;
      force = meta.force === true;
    }

    const numericPercent = Number(percent);
    if (!Number.isFinite(numericPercent)) {return;}

    const source = meta.source || null;
    // WHY: a real reported percentage takes priority over voltage estimates on water sensors.
    if (/^(poll-zcl-percentage|zcl-read-percentage|zcl-report-percentage|tuya-dp-)/.test(String(source || ''))) {
      require('./zcl-percent').markWaterPercentage(this.device);
    }
    // WHY(forum #2392): ZG-204ZV battery is DP110 (Z2M, deCONZ); ZCL and voltage are fallbacks only.
    if (this.device && this.device._zg204zvBatteryDpSeen === true
        && /^(zcl|poll-zcl|voltage)/i.test(String(source || ''))
        && require('../protocol/Zg204zvRx').isZg204zv(this.device)) {
      return;
    }
    if (this.device && /^tuya-dp-\d+$/.test(String(source || ''))
        && typeof this.device._getRadarConfig === 'function'
        && require('../protocol/Zg204zvRx').rejectBattery(this.device, String(source).slice(8))) {
      return;
    }
    const hasEstimatedFlag = Object.prototype.hasOwnProperty.call(meta, 'estimated');
    const isEstimated = meta.estimated === true;

    // WHY(P3458 / diags 0955e51a + 625ef5ce): a stale measure_battery=10 (DP124)
    // made the 50% jump guard reject the real DP121 80%. A real DP121 or ZCL
    // 0x0001 report on the exact ZG-204ZK couples must always paint, and it
    // latches battery-trusted so a later genuine 10 % is not cleared.
    if (!force && this.device && typeof this.device._isExactZg204ZkCouple === 'function'
      && this.device._isExactZg204ZkCouple()
      && (source === 'tuya-dp-121' || /^zcl/i.test(String(source || '')))
      && isEstimated !== true) {
      force = true;
    }

    const percentValue = Math.max(0, Math.min(100, Math.round(numericPercent)));
    const prev = this.device.getCapabilityValue?.('measure_battery');

    // Anti-flood & Anti-fluctuation (v8 & v9.0.86)
    if (!force) {
      if (prev === percentValue) {return;}
      const now = Date.now();
      const elapsed = now - this._lastBattUpdate;
      const previous = Number(prev);
      const hasPrevious = prev !== null && prev !== undefined && Number.isFinite(previous);
      const change = hasPrevious ? Math.abs(percentValue - previous) : 100;
      
      // v9.0.87: Reject sudden >50% drops/spikes unless value is 0 (dead battery)
      // Also trigger flow card for user notification (battery anomaly detection)
      if (hasPrevious && change > 50 && percentValue > 0 && elapsed < 86400000) {
        // WHY: Card battery_anomaly_detected is NOT in app/flow compose - getDeviceTriggerCard
        // spams FLOW-GUARD Invalid Flow Card ID (ec514112 / 9.0.558). Log only.
        this.device.log(`[BATTERY-UNIFIED] [WARN] Rejected abnormal battery fluctuation: ${prev}% -> ${percentValue}%`);
        return;
      }

      // P2689 - dynamic throttle by SOC band (1% when critical/low; coarser when high)
      try {
        const { shouldAcceptBatterySample } = require('./SmartBatteryAdaptivePrecision');
        const decision = shouldAcceptBatterySample({
          prev: previous,
          next: percentValue,
          lastTs: this._lastBattUpdate,
          now,
          force,
        });
        if (!decision.accept) {return;}
      } catch (_e) {
        if (elapsed < 300000 && change < 2) {return;}
      }
      this._lastBattUpdate = now;
    }

    // v5: Exponential Moving Average smoothing
    const smoothed = this._applySmoothing(percentValue, force);

    this.lastValue = smoothed;

    // v5: Update health monitoring
    this._updateHealth(smoothed);

    if (this.device.hasCapability?.('measure_battery')) {
      this._safeSetCap('measure_battery', parseFloat(smoothed)).catch(err => {
        this.device.error('[BATTERY-UNIFIED] Failed to set battery:', err.message);
      });
      try {
        const card = this.device.homey?.flow?.getDeviceTriggerCard?.('battery_percent_changed');
        if (card) {
          card.trigger(this.device, { percent: parseFloat(smoothed) }, {}).catch(() => {});
        }
      } catch (_e) { /* optional */ }
    }

    // v5: Store periodically (defensive)
    this.device.setStoreValue?.('last_battery_percentage', Math.round(smoothed)).catch(() => {});
    this.device.setStoreValue?.('last_battery_time', Date.now()).catch(() => {});
    if (source) {
      this.device.setStoreValue?.('last_battery_source', source).catch(() => {});
    }

    if (source && this.device && typeof this.device._markZg204zkBatteryTrusted === 'function'
      && (source === 'tuya-dp-121' || /^zcl/i.test(String(source || '')))
      && isEstimated !== true) {
      try { this.device._markZg204zkBatteryTrusted(source); } catch (_eP3458) { /* soft */ }
    }

    if (hasEstimatedFlag) {
      this.device.setStoreValue?.('last_battery_estimated', isEstimated).catch(() => {});
    }

    // v1.0: Feed to Battery Health Intelligence
    this._updateBatteryHealthIntelligence(smoothed);

    // v10.11.0: feed the PredictiveHealthEngine - it was instantiated and
    // its flow cards registered, but recordMetrics() was NEVER called
    // (predictions ran on empty history). Wire real battery samples in.
    try {
      const engine = this.device.safeApp?.predictiveHealthEngine
        || this.device.homey?.app?.predictiveHealthEngine;
      if (engine && typeof engine.recordMetrics === 'function') {
        engine.recordMetrics(this.device.getData().id, {
          batteryPercent: smoothed,
          source: source || 'unknown',
          estimated: isEstimated === true
        });
      }
    } catch { /* non-critical */ }

    this.device.emit?.('battery_update', smoothed);
  }

  /**
   * v5: Exponential Moving Average smoothing
   * Permet les sauts > 20% (remplacement de batterie), sinon lisse à max 5%/step
   * v10.7.0: symmetric for genuine COLLAPSES too - a fast CR2032 voltage
   * collapse (>20% drop between two reports) is real and must surface
   * immediately, not be smoothed for days. And lastSmoothedValue is
   * persisted so an app restart doesn't force-accept the next sample.
   */
  _applySmoothing(newPercentage, force = false) {
    // v10.7.0: restore persisted smoothed value after restart
    if (this.lastSmoothedValue === null && !this._smoothedRestored) {
      this._smoothedRestored = true;
      const stored = Number(this.device.getStoreValue?.('last_battery_percentage'));
      if (Number.isFinite(stored) && stored >= 0 && stored <= 100) {
        this.lastSmoothedValue = stored;
      }
    }

    if (force || this.lastSmoothedValue === null) {
      this.lastSmoothedValue = newPercentage;
      return newPercentage;
    }

    // Large jump > 20% = battery replacement, accept immediately
    if (newPercentage > this.lastSmoothedValue + 20) {
      this.device.log(`[BATTERY-UNIFIED] [SYNC] Battery replacement detected: ${this.lastSmoothedValue}% -> ${newPercentage}%`);
      this.lastSmoothedValue = newPercentage;
      return newPercentage;
    }

    // v10.7.0: large DROP > 20% = genuine cell collapse (coin cells fall off
    // a cliff at end of life) - accept immediately so low-battery alarms
    // fire on time. The 24h anti-flap in _updateBattery still guards noise.
    if (newPercentage < this.lastSmoothedValue - 20) {
      this.device.log(`[BATTERY-UNIFIED] [DOWN] Battery collapse detected: ${this.lastSmoothedValue}% -> ${newPercentage}%`);
      this.lastSmoothedValue = newPercentage;
      return newPercentage;
    }

    // EMA smoothing
    const smoothed = this.lastSmoothedValue +
      this.smoothingFactor * (newPercentage - this.lastSmoothedValue);
    const result = Math.round(smoothed);

    // Limit max jump to 5% (prevent spikes)
    const maxJump = 5;
    if (Math.abs(result - this.lastSmoothedValue) > maxJump) {
      const direction = result > this.lastSmoothedValue ? 1 : -1;
      this.lastSmoothedValue = this.lastSmoothedValue + (direction * maxJump);
      return this.lastSmoothedValue;
    }

    this.lastSmoothedValue = result;
    return result;
  }

  // =============================================================================
  // v5: Health monitoring
  // =============================================================================

  _updateHealth(percentage) {
    const now = Date.now();
    this.health.history.push({ time: now, percentage });
    if (this.health.history.length > 30) { this.health.history.shift(); }

    if (this.health.history.length >= 2) {
      const oldest = this.health.history[0];
      const newest = this.health.history[this.health.history.length - 1];
      const daysDiff = (newest.time - oldest.time) / (1000 * 60 * 60 * 24);
      const percentDiff = oldest.percentage - newest.percentage;

      if (daysDiff > 0 && percentDiff > 0) {
        this.health.drainRate = percentDiff / daysDiff;
        this.health.estimatedDays = Math.round(percentage / this.health.drainRate);
      }
    }
    this.health.lastUpdate = now;
  }

  // =============================================================================
  // v8: _updateVoltage (conservé)
  // =============================================================================

  _updateVoltage(voltage) {
    this.lastVoltage = voltage;
    this.device.setStoreValue?.('battery_voltage', voltage).catch(() => {});

    if (this.device.hasCapability?.('measure_voltage')) {
      this._safeSetCapFireAndForget('measure_voltage', parseFloat(voltage));
    }

    // v1.0: Feed voltage to health intelligence for voltage-level analysis
    this._updateVoltageHealthIntelligence(voltage);

    const waterBattery = require('./zcl-percent');
    if (waterBattery.isWaterLeak(this.device)) {
      if (!(voltage > 0)) {return;}
      waterBattery.handleWaterVoltage(this.device, 'unified', () => {
        if (this._destroyed) {return;}
        const fromV = UnifiedBatteryHandler.calculateFromVoltage(voltage, this.batteryType, this.temperature);
        if (fromV === null || fromV === undefined || !Number.isFinite(fromV)) {return;}
        this._updateBattery(fromV, false, { source: 'voltage-derived', estimated: true });
      });
      return;
    }

    // P2710: chemistry curve % from voltage - always compute; fuse with ZCL % when present
    if (voltage > 0) {
      const fromV = UnifiedBatteryHandler.calculateFromVoltage(voltage, this.batteryType, this.temperature);
      if (fromV === null || fromV === undefined) {return;}
      try {
        const { fusePercentAndVoltage } = require('./SmartBatteryAdaptivePrecision');
        const fused = fusePercentAndVoltage({
          zclPercent: this.lastValue,
          voltagePercent: fromV,
          chemistry: this.batteryType || this._profile?.chemistry,
          preferVoltageOnFlatZcl: true,
        });
        if (fused.percent != null) {
          this._updateBattery(fused.percent, false, {
            source: fused.source === 'zcl' && this.lastValue != null ? 'voltage-confirm' : fused.source || 'voltage-derived',
            estimated: fused.source !== 'zcl',
            confidence: fused.confidence,
          });
          return;
        }
      } catch (_e) { /* soft */ }
      if (this.lastValue === null) {
        this._updateBattery(fromV, false, { source: 'voltage-derived', estimated: false });
      }
    }
  }

  // =============================================================================
  // v8: checkMainsPowered (conservé + v5 profile-aware)
  // =============================================================================

  async checkMainsPowered() {
    const zclNode = this.device.zclNode;
    const driverId = (this.device.driver?.id || '').toLowerCase();

    // Priority 1: Explicit mains flag
    if (this.device.mainsPowered === true) {
      this.device.log('[BATTERY-UNIFIED] [PWR] Explicit mainsPowered=true');
      await this._removeBatteryCaps();
      return true;
    }

    // Priority 1b: v5 Profile says MAINS or USB
    if (this._profile && (this._profile.chemistry === 'MAINS' || this._profile.chemistry === 'USB')) {
      this.device.log(`[BATTERY-UNIFIED] [PWR] Profile says ${this._profile.chemistry}`);
      await this._removeBatteryCaps();
      return true;
    }

    // Priority 2: Known mains drivers
    const mainsDrivers = [
      'switch_', 'socket', 'plug', 'bulb_', 'dimmer', 'device_din_rail',
      'ceiling_fan', 'air_purifier', 'air_quality', 'curtain_motor',
      'switch_usb_dongle', 'device_floor_heating', 'device_radiator_valve'
    ];
    if (mainsDrivers.some(id => driverId.startsWith(id) || driverId.includes(id))) {
      const hasBatteryCaps = this.device.hasCapability?.('measure_battery') || this.device.hasCapability?.('alarm_battery');
      if (!hasBatteryCaps) {
        this.device.log('[BATTERY-UNIFIED] [PWR] Mains-powered driver:', driverId);
        return true;
      }
      this.device.log('[BATTERY-UNIFIED] [PWR] Mains driver with battery backup:', driverId);
      return false;
    }

    // Priority 3: Energy config
    try {
      const energy = this.device.getEnergy?.();
      if (energy?.batteries?.length === 0 && this.device.powerType === 'MAINS') {
        await this._removeBatteryCaps();
        return true;
      }
    } catch { /* optional */ }

    // Priority 4: Temperature sensor in plug/socket
    if (driverId.includes('plug') || driverId.includes('socket')) {
      const hasTemp = this.device.hasCapability?.('measure_temperature');
      const hasBattery = this.device.hasCapability?.('measure_battery') || this.device.hasCapability?.('alarm_battery');
      if (hasTemp && !hasBattery) {return true;}
    }

    return false;
  }

  async _removeBatteryCaps() {
    if (this.device.hasCapability?.('measure_battery')) {
      await this.device.removeCapability('measure_battery').catch(() => {});
    }
    if (this.device.hasCapability?.('alarm_battery')) {
      await this.device.removeCapability('alarm_battery').catch(() => {});
    }
  }

  // =============================================================================
  // v5: GETTERS enrichis
  // =============================================================================

  getValue() { return this.lastValue; }
  getVoltage() { return this.lastVoltage; }
  getSource() { return this.source; }
  getBatteryType() { return this.batteryType; }

  /**
   * v5: Status text
   */
  getStatus() {
    if (this.lastValue === null) {return 'unknown';}
    if (this.lastValue > 80) {return 'good';}
    if (this.lastValue > 50) {return 'medium';}
    if (this.lastValue > 20) {return 'low';}
    if (this.lastValue > 10) {return 'critical';}
    return 'dead';
  }

  /**
   * v5: Health report complet
   */
  getHealthReport() {
    return {
      current: this.lastValue,
      voltage: this.lastVoltage,
      batteryType: this.batteryType,
      status: this.getStatus(),
      source: this.source,
      smoothing: { enabled: true, factor: this.smoothingFactor, lastSmoothed: this.lastSmoothedValue },
      health: {
        drainRate: this.health.drainRate ? `${this.health.drainRate.toFixed(1)}%/day` : null,
        estimatedDays: this.health.estimatedDays,
        historySize: this.health.history.length,
        lastUpdate: this.health.lastUpdate
      },
      specs: UnifiedBatteryHandler.BATTERY_SPECS[this.batteryType] ? {
        type: UnifiedBatteryHandler.BATTERY_SPECS[this.batteryType].type,
        chemistry: UnifiedBatteryHandler.BATTERY_SPECS[this.batteryType].chemistry,
        capacity: `${UnifiedBatteryHandler.BATTERY_SPECS[this.batteryType].capacity}mAh`,
        cells: UnifiedBatteryHandler.BATTERY_SPECS[this.batteryType].cells
      } : null,
      profile: this._profile ? { algorithm: this._profile.algorithm, notes: this._profile.notes } : null
    };
  }

  // =============================================================================
  // v1.0: BATTERY HEALTH INTELLIGENCE INTEGRATION
  // =============================================================================

  /**
   * v1.0: Initialize BatteryHealthIntelligence with detected battery type.
   */
  async _initBatteryHealthIntelligence() {
    if (!BatteryHealthIntelligence) {
      this.device.log('[BATTERY-HEALTH] BatteryHealthIntelligence module not available, skipping');
      return;
    }

    try {
      this.batteryHealthIntelligence = new BatteryHealthIntelligence(this.device, {
        batteryType: this.batteryType,
        temperature: this.temperature || 20
      });

      await this.batteryHealthIntelligence.initialize();

      // Store reference on device for flow card access
      this.device.batteryHealthIntelligence = this.batteryHealthIntelligence;

      // Initialize previous status tracking
      this._previousHealthStatusCode = this.batteryHealthIntelligence.healthStatusCode;

      this.device.log('[BATTERY-HEALTH] BatteryHealthIntelligence initialized successfully');
    } catch (err) {
      this.device.error('[BATTERY-HEALTH] Failed to initialize:', err.message);
      this.batteryHealthIntelligence = null;
    }
  }

  /**
   * v1.0: Feed battery percentage updates to health intelligence.
   * Updates capabilities: measure_battery_health, measure_battery_cycles,
   * text_battery_status, measure_battery_internal_resistance.
   * Triggers flow cards on status changes.
   *
   * @param {number} percentage - Smoothed battery percentage
   */
  _updateBatteryHealthIntelligence(percentage) {
    if (!this.batteryHealthIntelligence) {return;}
    if (percentage === null || percentage === undefined) {return;}

    try {
      // Feed the reading to health intelligence (uses voltage if available)
      const voltage = this.lastVoltage;
      const report = this.batteryHealthIntelligence.update(voltage, percentage, {
        temperature: this.temperature || 20
      });

      // --- Update new capabilities --------------------------------------
      if (this.device.hasCapability?.('measure_battery_health')) {
        this._safeSetCapFireAndForget('measure_battery_health', report.healthScore);
      }

      if (this.device.hasCapability?.('measure_battery_cycles')) {
        this._safeSetCapFireAndForget('measure_battery_cycles', report.cycleCount);
      }

      if (this.device.hasCapability?.('text_battery_status')) {
        this._safeSetCapFireAndForget('text_battery_status', report.healthStatus);
      }

      if (this.device.hasCapability?.('measure_battery_internal_resistance') && report.internalResistanceEstimate !== null) {
        this._safeSetCapFireAndForget('measure_battery_internal_resistance', report.internalResistanceEstimate);
      }

      // --- Flow card triggers ------------------------------------------
      if (BatteryHealthFlowHandler) {
        // Trigger health_changed if status level transitioned
        if (report.healthStatusCode !== this._previousHealthStatusCode) {
          BatteryHealthFlowHandler.triggerHealthChanged(this.device, report, this._previousHealthStatusCode).catch(() => {});

          // Trigger needs_replacement when entering Poor or Replace
          if (report.healthStatusCode === 'POOR' || report.healthStatusCode === 'REPLACE') {
            BatteryHealthFlowHandler.triggerNeedsReplacement(this.device, report).catch(() => {});
          }

          this._previousHealthStatusCode = report.healthStatusCode;
        }
      }
    } catch (err) {
      this.device.error('[BATTERY-HEALTH] Update error:', err.message);
    }
  }

  /**
   * v1.0: Feed voltage-level updates to health intelligence.
   * Handles voltage-specific analysis (internal resistance, self-discharge).
   *
   * @param {number} voltage - Measured voltage
   */
  _updateVoltageHealthIntelligence(voltage) {
    if (!this.batteryHealthIntelligence) {return;}
    if (voltage === null || voltage === undefined || isNaN(voltage)) {return;}

    try {
      // Update temperature if available
      if (this.temperature) {
        this.batteryHealthIntelligence.setTemperature(this.temperature);
      }

      // Feed voltage for manufacturing date estimation and internal resistance
      this.batteryHealthIntelligence.update(voltage, null, {
        temperature: this.temperature || 20
      });
    } catch (err) {
      this.device.error('[BATTERY-HEALTH] Voltage update error:', err.message);
    }
  }

  // =============================================================================
  // CLEANUP
  // =============================================================================

  destroy() {
    this._destroyed = true;
    if (this._pollingInterval) {
      this._clearInterval(this._pollingInterval);
      this._pollingInterval = null;
    }
    if (this._storeInterval) {
      this._clearInterval(this._storeInterval);
      this._storeInterval = null;
    }
    // v1.0: Cleanup Battery Health Intelligence
    if (this.batteryHealthIntelligence) {
      this.batteryHealthIntelligence.destroy();
      this.batteryHealthIntelligence = null;
    }
    this.device.log('[BATTERY-UNIFIED] [STOP] Destroyed');
  }

  /**
   * Force stop monitoring
   */
  stopMonitoring() {
    this.destroy();
  }

  // ===============================================================================
  // v9.1.0: BATTERY REPORTING NORMALIZATION (Issue #4)
  // Fixes inconsistent battery level reporting on battery-powered devices
  // ===============================================================================

  /**
   * Known Tuya battery reporting patterns and their corrections
   * Based on community reports and Z2M device definitions
   */
  static BATTERY_REPORTING_PATTERNS = {
    // Devices that report 0-200 instead of 0-100
    'multiply_2': {
      detect: (value) => value > 100 && value <= 200,
      correct: (value) => Math.round(value / 2),
      notes: 'Device reports 0-200 scale'
    },
    // Devices that report 0-400 instead of 0-100
    'multiply_4': {
      detect: (value) => value > 200 && value <= 400,
      correct: (value) => Math.round(value / 4),
      notes: 'Device reports 0-400 scale'
    },
    // Devices that report inverted (100=empty, 0=full)
    'inverted': {
      detect: (value, lastValue) => lastValue !== null && Math.abs(value - lastValue) > 50,
      correct: (value) => 100 - value,
      notes: 'Device reports inverted battery level'
    },
    // Devices that report voltage as battery percentage (tightened: 25-36 range only)
    'voltage_as_percent': {
      detect: (value, lastValue) => {
        // Only match if value looks like a voltage (2.5-3.6V as integer 25-36)
        // AND lastValue was clearly in a different range (percentage)
        if (value >= 25 && value <= 36 && lastValue !== null && lastValue > 40) {return true;}
        return false;
      },
      correct: (value) => {
        // 25-36 maps to 0-100% (2.5V=0%, 3.6V=100%)
        return Math.round(((value - 25) / 11) * 100);
      },
      notes: 'Device reports voltage (25-36 = 2.5-3.6V) as battery percentage'
    },
    // Devices that report with 0.5% steps
    'half_percent': {
      detect: (value) => value % 0.5 === 0 && value === Math.floor(value),
      correct: (value) => Math.round(value),
      notes: 'Device reports with 0.5% steps'
    }
  };

  /**
   * Normalize battery value based on known Tuya patterns
   * Called before updating battery to handle common reporting inconsistencies
   */
  _normalizeBatteryValue(value, dpId = null) {
    const normalized = UnifiedBatteryHandler.normalizeTuyaBatteryValue(dpId, value, {
      profile: this._profile,
      profileMatch: this._profile &&
        (Number(this._profile.dpId) === Number(dpId) || Number(this._profile.dpIdState) === Number(dpId)),
      batteryType: this.batteryType,
      lastValue: this.lastValue,
      temperature: this.temperature,
    });
    if (normalized !== null) {return normalized;}

    if (value === null || value === undefined || typeof value !== 'number') {
      return value;
    }

    if (value === 255 || value === 0xFFFF || value < 0) {
      return null;
    }

    // Check profile-specific algorithm first
    if (this._profile && this._profile.algorithm) {
      const profileResult = UnifiedBatteryHandler.calculateFromTuyaDP(value, this._profile.algorithm, {
        batteryType: this.batteryType || this._profile.chemistry,
        temperature: this.temperature,
      });
      if (profileResult !== null) {
        this.device.log(`[BATTERY-NORM] Profile algorithm '${this._profile.algorithm}': ${value} -> ${profileResult}`);
        return profileResult;
      }
    }

    // Check for known reporting patterns
    for (const [patternName, pattern] of Object.entries(UnifiedBatteryHandler.BATTERY_REPORTING_PATTERNS)) {
      if (pattern.detect(value, this.lastValue)) {
        const normalized = pattern.correct(value);
        this.device.log(`[BATTERY-NORM] Pattern '${patternName}' detected: ${value} -> ${normalized} (${pattern.notes})`);
        return normalized;
      }
    }

    // Ensure value is within valid range
    return Math.max(0, Math.min(100, Math.round(value)));
  }

  /**
   * Validate battery value for sanity
   * Returns true if value is reasonable, false if suspicious
   */
  _validateBatteryValue(value, previousValue = null) {
    if (value === null || value === undefined || typeof value !== 'number') {
      return false;
    }

    // Basic range check
    if (value < 0 || value > 100) {
      this.device.log(`[BATTERY-VALID] Value out of range: ${value}`);
      return false;
    }

    // Sudden drop check (more than 50% in one update - v9.0.77: relaxed from 30%)
    // Legitimate drops of 30-50% happen with dying batteries
    if (previousValue !== null && previousValue > 30) {
      const drop = previousValue - value;
      if (drop > 50) {
        this.device.log(`[BATTERY-VALID] Suspicious drop: ${previousValue}% -> ${value}% (${drop}% drop)`);
        return false;
      }
    }

    // Sudden increase check (more than 20% without battery replacement)
    if (previousValue !== null && value > previousValue + 20) {
      // This could be a battery replacement, but log it
      this.device.log(`[BATTERY-VALID] Large increase detected: ${previousValue}% -> ${value}% (possible battery replacement)`);
    }

    return true;
  }

  /**
   * Get battery reporting diagnostics
   * Returns information about current battery reporting state
   */
  getBatteryReportingDiagnostics() {
    const settings = this.device.getSettings?.() || {};
    const store = this.device.getStore?.() || {};
    const data = this.device.getData?.() || {};

    const manufacturerName = settings.zb_manufacturer_name ||
                             store.manufacturerName ||
                             data.manufacturerName || '';

    return {
      currentValue: this.lastValue,
      lastVoltage: this.lastVoltage,
      batteryType: this.batteryType,
      source: this.source,
      manufacturerName,
      hasProfile: !!this._profile,
      profileAlgorithm: this._profile?.algorithm || null,
      health: {
        drainRate: this.health.drainRate,
        estimatedDays: this.health.estimatedDays,
        historyLength: this.health.history.length
      },
      smoothing: {
        enabled: true,
        factor: this.smoothingFactor,
        lastSmoothed: this.lastSmoothedValue
      }
    };
  }

  // ===========================================================================
  // v9.0.240 (P58): BatteryCore v2 bridge - chemistry-aware ops delegate here
  // These methods let consumers tap the BatteryCore library (curve interp,
  // exponential smoothing, Kalman, SOH, etc.) without rewriting call sites.
  // ===========================================================================
  static BatteryCore = null;
  static getCore() {
    if (!UnifiedBatteryHandler.BatteryCore) {
      try {
        UnifiedBatteryHandler.BatteryCore = require('./BatteryCore');
      } catch (_e) { UnifiedBatteryHandler.BatteryCore = null; }
    }
    return UnifiedBatteryHandler.BatteryCore;
  }
  /** Chemistry-aware voltage -> percent (uses BatteryCore CHEMISTRY_PROFILES). */
  static voltageToPercentChemistry(voltage_mV, chemistry = 'Coin Cell', temperature_c = 20) {
    const core = UnifiedBatteryHandler.getCore();
    if (!core) {return null;}
    const profile = core.getProfile ? core.getProfile(chemistry) : null;
    if (!profile) {return null;}
    return core.voltageToPercentTempCompensated
      ? core.voltageToPercentTempCompensated(voltage_mV, profile.curve, temperature_c)
      : null;
  }
  /** Auto-detect chemistry from voltage + optional hints. */
  static autoDetectChemistry(voltage_mV, hints = {}) {
    const core = UnifiedBatteryHandler.getCore();
    return core && core.detectChemistry ? core.detectChemistry(voltage_mV, hints) : null;
  }
  /** Exponential smoothing (Holt-Winters-style) for noisy battery readings. */
  static smoothEma(currentValue, previousEma, alpha = 0.3) {
    const core = UnifiedBatteryHandler.getCore();
    return core && core.exponentialSmoothing
      ? core.exponentialSmoothing(currentValue, previousEma, alpha)
      : currentValue;
  }
  /** State-of-health: returns ratio (0..1) given cycles + chemistry. */
  static stateOfHealth(cycleCount, chemistry) {
    const core = UnifiedBatteryHandler.getCore();
    return core && core.stateOfHealth
      ? core.stateOfHealth(cycleCount, chemistry)
      : 1.0;
  }
  /** Anti-flood gate - should we commit this new battery value? */
  static shouldCommitBatteryValue(newValue, lastValue, options = {}) {
    const core = UnifiedBatteryHandler.getCore();
    return core && core.antiFloodCheck
      ? core.antiFloodCheck(newValue, lastValue, options)
      : true;
  }
  /** Normalize raw ZCL percent to 0..100, handling 0xFF/200/255 sentinels. */
  static normalizeZclPercentV2(rawValue) {
    const core = UnifiedBatteryHandler.getCore();
    return core && core.normalizeZclPercent
      ? core.normalizeZclPercent(rawValue)
      : UnifiedBatteryHandler.normalizeStoredBattery(rawValue);
  }
  /** Cascade fallback: try sources in priority order, return first valid. */
  static cascadeBatterySources(sources) {
    const core = UnifiedBatteryHandler.getCore();
    if (!core || !core.cascade) {return null;}
    // Normalize input: each source may be a value or a {name,value,confidence} object
    const normalized = (sources || [])
      .filter(s => s !== null && s !== undefined)
      .map((s, i) => {
        if (typeof s === 'object' && 'value' in s) {
          return { name: s.name || `src${i}`, value: s.value, confidence: s.confidence ?? 0.8 };
        }
        return { name: `src${i}`, value: s, confidence: 0.8 };
      });
    if (normalized.length === 0) {return null;}
    return core.cascade(normalized);
  }
}

module.exports = UnifiedBatteryHandler;

// P2710: merge LiFePO4 / NiMH / Li-SOCl2 / Homey 1.5V_* precision curves
try {
  const { EXTRA_SPECS } = require('./BatteryChemistryCurves');
  Object.assign(UnifiedBatteryHandler.BATTERY_SPECS, EXTRA_SPECS);
} catch (_e) { /* soft */ }
