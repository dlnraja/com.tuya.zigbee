'use strict';
const { ciGet: _ciGet } = require('../utils/TuyaNormalizer');

/**
 * EnrichedDPMappings - v5.6.0
 *
 * COMPREHENSIVE DP MAPPINGS from community research:
 * - Zigbee2MQTT (zigbee-herdsman-converters)
 * - ZHA (zha-device-handlers quirks)
 * - Blakadder Zigbee database
 * - Tuya official DP documentation
 *
 * MANUFACTURER NAME PATTERNS:
 * +-------------+-------------------------------------------------------------+
 * | Pattern     | Description                                                 |
 * +-------------+-------------------------------------------------------------+
 * | _TZE200_*   | Tuya MCU v1 (TS0601) - uses 0xEF00 cluster                 |
 * | _TZE204_*   | Tuya MCU v2 (TS0601) - uses 0xEF00 cluster                 |
 * | _TZE284_*   | Tuya MCU v3 (TS0601) - uses 0xEF00 cluster, newer          |
 * | _TZ3000_*   | Standard Zigbee - uses ZCL clusters (genOnOff, etc.)       |
 * | _TZ3210_*   | Standard Zigbee v2 - uses ZCL clusters                     |
 * | _TYZB01_*   | Legacy Zigbee - mixed cluster support                      |
 * +-------------+-------------------------------------------------------------+
 *
 * DP DATA TYPES:
 * - 0x00 (RAW): Raw bytes
 * - 0x01 (BOOL): Boolean (0/1)
 * - 0x02 (VALUE): 4-byte integer (Big Endian)
 * - 0x03 (STRING): Variable length string
 * - 0x04 (ENUM): 1-byte enumeration
 * - 0x05 (BITMAP): 1/2/4 byte bitmap
 */

// ===========================================================================
// CONVERTERS - Transform raw DP values to Homey capabilities
// ===========================================================================

const CONVERTERS = {
  // Direct passthrough
  raw: (v) => v,

  // Boolean converters
  boolean: (v) => Boolean(v),
  booleanInvert: (v) => !v,

  // Numeric converters
  divideBy10: (v) => Number(v) / 10,
  divideBy100: (v) => Number(v) / 100,
  divideBy1000: (v) => Number(v) / 1000,
  multiplyBy2: (v) => Number(v) * 2,  // Battery 0-50 -> 0-100
  multiplyBy10: (v) => Number(v) * 10, // v5.5.999: Humidity raw 9 -> 90% (Peter_van_Werkhoven ZG-204ZV)

  // Temperature converters (various formats)
  tempCelsius: (v) => Number(v) / 10,        // Decidegree to degree
  tempCelsius100: (v) => Number(v) / 100,    // Centidegree to degree
  tempFahrenheitToCelsius: (v) => (Number(v) / 10 - 32) * 5 / 9,

  // Humidity converters
  humidityPercent: (v) => Math.min(100, Math.max(0, Number(v))),
  humidityDivide10: (v) => Number(v) / 10,

  // Battery converters
  batteryPercent: (v) => Math.min(100, Math.max(0, Number(v))),
  batteryDouble: (v) => Math.min(100, Number(v) * 2),  // 0-50 -> 0-100
  batteryVoltage: (v) => Number(v) / 1000,  // mV to V
  batteryState: (v) => ({ 0: 10, 1: 50, 2: 100 }[Number(v)] ?? Number(v)),

  // Illuminance converters
  illuminanceLux: (v) => Number(v),
  illuminanceLog: (v) => Math.pow(10, (Number(v) / 10000) - 1),  // ZCL log scale

  // Position converters (curtains/covers)
  positionPercent: (v) => Math.min(100, Math.max(0, Number(v))),
  positionInvert: (v) => 100 - Math.min(100, Math.max(0, Number(v))),

  // Distance converters (radar)
  distanceMeters: (v) => Number(v) / 100,
  distanceCentimeters: (v) => Number(v),

  // Time converters
  timeSeconds: (v) => Number(v),
  timeMinutes: (v) => Number(v) / 60,

  // Power converters
  powerWatts: (v) => Number(v) / 10,
  powerWatts100: (v) => Number(v) / 100,
  energyKwh: (v) => Number(v) / 100,
  energyKwh1000: (v) => Number(v) / 1000,
  voltageVolts: (v) => Number(v) / 10,
  currentAmps: (v) => Number(v) / 1000,

  // Enum converters
  enum: (v, mapping) => mapping?.[v] ?? v,
};

// ===========================================================================
// CLIMATE SENSORS - Temperature/Humidity
// Source: Z2M tuya.ts + ZHA quirks
// ===========================================================================

const CLIMATE_SENSOR_DPS = {
  // v6.0.0: Unified Presence/MMWave Radar DPs (from Z2M #2411, #3122)
  'presence_mmwave': {
    1: { capability: 'alarm_motion', converter: CONVERTERS.boolean },
    101: { capability: 'measure_luminance', converter: CONVERTERS.raw },
    102: { capability: 'radar_sensitivity', converter: CONVERTERS.raw, setting: 'sensitivity' },
    104: { capability: 'radar_fading_time', converter: CONVERTERS.raw, setting: 'fading_time' },
    105: { capability: 'radar_detection_delay', converter: CONVERTERS.raw, setting: 'detection_delay' },
    106: { capability: 'target_distance', converter: CONVERTERS.distanceMeters },
  },

  // v6.0.0: Advanced Soil Sensor (Z2M _TZE284_oitavov2)
  'soil_advanced': {
    1: { capability: 'measure_temperature', converter: CONVERTERS.tempCelsius },
    2: { capability: 'measure_humidity', converter: CONVERTERS.raw },
    3: { capability: 'measure_temperature.soil', converter: CONVERTERS.tempCelsius },
    4: { capability: 'measure_moisture', converter: CONVERTERS.raw },
    14: { capability: 'measure_battery', converter: CONVERTERS.batteryPercent },
    15: { capability: 'measure_battery.alt', converter: CONVERTERS.batteryPercent },
  },
  STANDARD: {
    1: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'temperature' },
    2: { capability: 'measure_humidity', converter: 'raw', type: 'VALUE', name: 'humidity' },
    4: { capability: 'measure_battery', converter: 'raw', type: 'VALUE', name: 'battery' },
    9: { capability: null, converter: 'enum', type: 'ENUM', name: 'temperature_unit', values: { 0: 'celsius', 1: 'fahrenheit' } },
  },

  // _TZE284_ series (newer MCU)
  TZE284: {
    1: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'temperature' },
    2: { capability: 'measure_humidity', converter: 'raw', type: 'VALUE', name: 'humidity' },
    4: { capability: 'measure_battery', converter: 'multiplyBy2', type: 'VALUE', name: 'battery' }, // 0-50 -> 0-100
    9: { capability: null, converter: 'enum', type: 'ENUM', name: 'temperature_unit' },
    10: { capability: null, converter: 'divideBy10', type: 'VALUE', name: 'max_temp_alarm' },
    11: { capability: null, converter: 'divideBy10', type: 'VALUE', name: 'min_temp_alarm' },
    12: { capability: null, converter: 'raw', type: 'VALUE', name: 'max_humidity_alarm' },
    13: { capability: null, converter: 'raw', type: 'VALUE', name: 'min_humidity_alarm' },
    14: { capability: 'alarm_generic', converter: 'enum', type: 'ENUM', name: 'temp_alarm', values: { 0: 'lower', 1: 'upper', 2: 'cancel' } },
    15: { capability: 'alarm_generic', converter: 'enum', type: 'ENUM', name: 'humidity_alarm', values: { 0: 'lower', 1: 'upper', 2: 'cancel' } },
  },

  // ZT08 weather station (_TZE284_hodyryli) - Z2M tuya.ts / GH #513
  // DP3 is battery_state enum 0/1/2 -> 10/50/100%, NOT a 0-100 percent and NOT DP4x2.
  ZT08: {
    1: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'temperature' },
    2: { capability: 'measure_humidity', converter: 'raw', type: 'VALUE', name: 'humidity' },
    3: { capability: 'measure_battery', converter: 'batteryState', type: 'ENUM', name: 'battery_state' },
    17: { capability: null, converter: 'boolean', type: 'BOOL', name: 'time_format' },
    38: { capability: 'measure_temperature.probe', converter: 'divideBy10', type: 'VALUE', name: 'external_temperature' },
  },

  // Round LCD sensors (ZTH01, ZTH02)
  LCD_ROUND: {
    1: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'temperature' },
    2: { capability: 'measure_humidity', converter: 'raw', type: 'VALUE', name: 'humidity' },
    4: { capability: 'measure_battery', converter: 'raw', type: 'VALUE', name: 'battery' },
    9: { capability: null, converter: 'enum', type: 'ENUM', name: 'temperature_unit' },
    17: { capability: null, converter: 'raw', type: 'VALUE', name: 'temp_report_interval' },
    18: { capability: null, converter: 'raw', type: 'VALUE', name: 'humidity_report_interval' },
    19: { capability: null, converter: 'divideBy10', type: 'VALUE', name: 'temp_sensitivity' },
    20: { capability: null, converter: 'raw', type: 'VALUE', name: 'humidity_sensitivity' },
    101: { capability: null, converter: 'enum', type: 'ENUM', name: 'time_format', values: { 0: '12h', 1: '24h' } },
  },
};

// ===========================================================================
// SOIL SENSORS
// Source: Z2M #26734, ZHA quirks
// ===========================================================================

const SOIL_SENSOR_DPS = {
  // _TZE284_myd45weu, _TZE284_aao3yzhs, _TZE284_hdml1aav
  STANDARD: {
    2: { capability: null, converter: 'enum', type: 'ENUM', name: 'temperature_unit' },
    3: { capability: 'measure_humidity', converter: 'raw', type: 'VALUE', name: 'soil_moisture' },
    5: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'temperature' },
    14: { capability: null, converter: 'enum', type: 'ENUM', name: 'battery_state', values: { 0: 'low', 1: 'medium', 2: 'high' } },
    15: { capability: 'measure_battery', converter: 'raw', type: 'VALUE', name: 'battery' },
    20: { capability: 'measure_ec', converter: 'raw', type: 'VALUE', name: 'ec_conductivity' },
    22: { capability: 'measure_ec', converter: 'raw', type: 'VALUE', name: 'fertilizer_ec' },
  },

  // Alternative mapping (some models, e.g. _TZE284_oitavov2)
  ALT: {
    1: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'temperature' },
    3: { capability: 'measure_humidity', converter: 'raw', type: 'VALUE', name: 'soil_moisture' },
    5: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'temperature' },
    15: { capability: 'measure_battery', converter: 'multiplyBy2', type: 'VALUE', name: 'battery' },
  },

  // EC/Fertilizer variant (e.g. _TZE284_hdml1aav Flower Care)
  EC: {
    3: { capability: 'measure_humidity', converter: 'raw', type: 'VALUE', name: 'soil_moisture' },
    5: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'temperature' },
    15: { capability: 'measure_battery', converter: 'multiplyBy2', type: 'VALUE', name: 'battery' },
    20: { capability: 'measure_ec', converter: 'raw', type: 'VALUE', name: 'ec_conductivity' },
    22: { capability: 'measure_ec', converter: 'raw', type: 'VALUE', name: 'fertilizer_ec' },
  },
};

// ===========================================================================
// PRESENCE/RADAR SENSORS
// Source: Z2M tuya.ts fp-moe, ZY-M100, ZG-204ZM
// ===========================================================================

const PRESENCE_SENSOR_DPS = {
  // ZY-M100 style radars (_TZE200_ar0slwnd)
  ZY_M100: {
    1: { capability: 'alarm_motion', converter: 'boolean', type: 'BOOL', name: 'presence' },
    2: { capability: null, converter: 'raw', type: 'VALUE', name: 'sensitivity', min: 0, max: 9 },
    3: { capability: null, converter: 'divideBy100', type: 'VALUE', name: 'min_range' },
    4: { capability: null, converter: 'divideBy100', type: 'VALUE', name: 'max_range' },
    9: { capability: null, converter: 'divideBy100', type: 'VALUE', name: 'target_distance' },
    101: { capability: null, converter: 'raw', type: 'VALUE', name: 'detection_delay' },
    102: { capability: null, converter: 'raw', type: 'VALUE', name: 'fading_time' },
    104: { capability: 'measure_luminance', converter: 'raw', type: 'VALUE', name: 'illuminance' },
  },

  // P3658b GH#683: HOBEIAN ZG-204ZV 4-in-1 battery multi-sensor (2xAAA)
  ZG_204ZV: {
    1: { capability: 'alarm_motion', converter: 'boolean', type: 'BOOL', name: 'presence' },
    101: { capability: 'measure_humidity', converter: 'raw', type: 'VALUE', name: 'humidity' },
    106: { capability: 'measure_luminance', converter: 'raw', type: 'VALUE', name: 'illuminance' },
    110: { capability: 'measure_battery', converter: 'raw', type: 'VALUE', name: 'battery' },
    111: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'temperature' },
  },

  // ZG-204ZM multi-sensor (_TZE200_rhgsbacq moved to ZG_204ZV)
  // v5.5.821: Updated from JohanBendz PR #1306 + Hubitat deviceProfileV4
  ZG_204ZM: {
    1: { capability: 'alarm_motion', converter: 'boolean', type: 'BOOL', name: 'presence' },
    4: { capability: 'measure_battery', converter: 'raw', type: 'VALUE', name: 'battery' },
    9: { capability: null, converter: 'raw', type: 'VALUE', name: 'sensitivity' },
    15: { capability: 'measure_battery', converter: 'raw', type: 'VALUE', name: 'battery_alt' },
    101: { capability: 'measure_humidity', converter: 'divideBy10', type: 'VALUE', name: 'humidity' },
    102: { capability: null, converter: 'raw', type: 'VALUE', name: 'illuminance_interval' },
    103: { capability: null, converter: 'raw', type: 'VALUE', name: 'temp_sensitivity' },
    104: { capability: null, converter: 'raw', type: 'VALUE', name: 'humidity_sensitivity' },
    105: { capability: null, converter: 'raw', type: 'VALUE', name: 'temp_report_interval' },
    106: { capability: 'measure_luminance', converter: 'raw', type: 'VALUE', name: 'illuminance' },
    107: { capability: null, converter: 'raw', type: 'VALUE', name: 'humidity_report_interval' },
    111: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'temperature' },
  },

  // v5.5.821: HOBEIAN 10G Multi-sensor from PR #1306
  // Source: https://github.com/kkossev/Hubitat/blob/deviceProfileV4/Drivers/Tuya%20Zigbee%20mmWave%20Sensor/deviceProfilesV4_mmWave.json
  HOBEIAN_10G: {
    1: { capability: 'alarm_motion', converter: 'boolean', type: 'BOOL', name: 'presence' },
    9: { capability: null, converter: 'raw', type: 'VALUE', name: 'sensitivity', min: 1, max: 9 },
    101: { capability: 'measure_humidity', converter: 'divideBy10', type: 'VALUE', name: 'humidity' },
    106: { capability: 'measure_luminance', converter: 'raw', type: 'VALUE', name: 'illuminance' },
    111: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'temperature' },
  },

  // v5.5.999: HOBEIAN ZG-204ZL/ZG-204ZV Multi-sensor (PIR + Temp/Humidity)
  // Peter_van_Werkhoven Jan 2026: Humidity showing 9% instead of 90% - needs multiplyBy10
  // Source: Forum feedback, Z2M GitHub #12364
  ZG_204ZL: {
    1: { capability: 'alarm_motion', converter: 'boolean', type: 'BOOL', name: 'occupancy' },
    2: { capability: 'measure_humidity', converter: 'multiplyBy10', type: 'VALUE', name: 'humidity' },
    3: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'temperature' },
    4: { capability: 'measure_battery', converter: 'raw', type: 'VALUE', name: 'battery' },
    9: { capability: null, converter: 'raw', type: 'VALUE', name: 'sensitivity' },
    10: { capability: null, converter: 'raw', type: 'VALUE', name: 'keep_time' },
    12: { capability: 'measure_luminance', converter: 'raw', type: 'VALUE', name: 'illuminance' },
    101: { capability: 'measure_humidity', converter: 'raw', type: 'VALUE', name: 'humidity_alt' },
    111: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'temperature_alt' },
  },

  // FP1/FP2 style radars (_TZE204_ztc6ggyl)
  FP_STYLE: {
    1: { capability: 'alarm_motion', converter: 'boolean', type: 'BOOL', name: 'presence' },
    2: { capability: null, converter: 'raw', type: 'VALUE', name: 'sensitivity' },
    3: { capability: null, converter: 'raw', type: 'VALUE', name: 'keep_time' },
    4: { capability: null, converter: 'divideBy100', type: 'VALUE', name: 'detection_distance' },
    6: { capability: null, converter: 'enum', type: 'ENUM', name: 'motion_state', values: { 0: 'none', 1: 'large', 2: 'small', 3: 'breathing' } },
    9: { capability: null, converter: 'divideBy100', type: 'VALUE', name: 'distance' },
    102: { capability: 'measure_luminance', converter: 'raw', type: 'VALUE', name: 'illuminance' },
    104: { capability: null, converter: 'enum', type: 'ENUM', name: 'indicator' },
  },

  // mmWave radars (_TZE204_sxm7l9xa)
  MMWAVE: {
    1: { capability: 'alarm_motion', converter: 'boolean', type: 'BOOL', name: 'presence' },
    2: { capability: null, converter: 'raw', type: 'VALUE', name: 'sensitivity', min: 1, max: 10 },
    3: { capability: null, converter: 'raw', type: 'VALUE', name: 'keep_time' },
    4: { capability: null, converter: 'divideBy100', type: 'VALUE', name: 'max_distance' },
    101: { capability: null, converter: 'enum', type: 'ENUM', name: 'presence_state', values: { 0: 'none', 1: 'presence' } },
    102: { capability: 'measure_luminance', converter: 'raw', type: 'VALUE', name: 'illuminance' },
    103: { capability: null, converter: 'divideBy100', type: 'VALUE', name: 'target_distance' },
  },

  // v5.5.518: LeapMMW 5.8G radar (_TZ321C_fkzihax8, _TZ321C_4slreunp)
  // Source: Z2M #23853, #23913 - Uses IAS Zone + Tuya DPs
  // Device reports occupancy via IAS Zone (1280) AND radar data via Tuya DPs
  LEAPMW_5G8: {
    101: { capability: null, converter: 'raw', type: 'VALUE', name: 'entry_sensitivity', min: 10, max: 100 },
    102: { capability: null, converter: 'divideBy100', type: 'VALUE', name: 'entry_distance' },
    103: { capability: null, converter: 'raw', type: 'VALUE', name: 'departure_delay', min: 5, max: 7200 },
    104: { capability: null, converter: 'divideBy100', type: 'VALUE', name: 'entry_filter_time' },
    105: { capability: null, converter: 'divideBy10', type: 'VALUE', name: 'block_time' },
    107: { capability: 'measure_luminance', converter: 'divideBy10', type: 'VALUE', name: 'illuminance' },
    108: { capability: null, converter: 'enum', type: 'ENUM', name: 'debug_mode', values: { 0: 'off', 1: 'on' } },
    109: { capability: 'measure_luminance.distance', converter: 'divideBy100', type: 'VALUE', name: 'debug_distance' },
    110: { capability: null, converter: 'raw', type: 'VALUE', name: 'debug_countdown' },
    111: { capability: null, converter: 'enum', type: 'ENUM', name: 'radar_scene', values: { 0: 'custom', 1: 'toilet', 2: 'kitchen', 3: 'hallway', 4: 'bedroom', 5: 'livingroom', 6: 'meetingroom', 7: 'default' } },
    112: { capability: null, converter: 'enum', type: 'ENUM', name: 'sensor_mode', values: { 0: 'normal', 1: 'occupied', 2: 'unoccupied' } },
    114: { capability: null, converter: 'enum', type: 'ENUM', name: 'status_indication', values: { 0: 'off', 1: 'on' } },
    115: { capability: null, converter: 'raw', type: 'VALUE', name: 'radar_sensitivity', min: 10, max: 100 },
    116: { capability: null, converter: 'divideBy100', type: 'VALUE', name: 'minimum_range' },
    117: { capability: null, converter: 'divideBy100', type: 'VALUE', name: 'maximum_range' },
    119: { capability: 'measure_luminance.distance', converter: 'divideBy100', type: 'VALUE', name: 'target_distance' },
    120: { capability: null, converter: 'enum', type: 'ENUM', name: 'distance_report_mode', values: { 0: 'normal', 1: 'occupancy_detection' } },
  },

  // v5.9.0: HOBEIAN radar (_TZE204_laokfqwu)
  // Source: User diagnostics & Z2M converters
  LAOKFQWU: {
    1: { capability: 'alarm_motion', converter: 'boolean', type: 'BOOL', name: 'presence' },
    2: { capability: null, converter: 'raw', type: 'VALUE', name: 'sensitivity' },
    9: { capability: 'measure_luminance.distance', converter: 'divideBy100', type: 'VALUE', name: 'distance' },
    102: { capability: 'measure_luminance', converter: 'raw', type: 'VALUE', name: 'illuminance' },
    103: { capability: null, converter: 'divideBy100', type: 'VALUE', name: 'target_distance' },
  },
};

// ===========================================================================
// THERMOSTATS / TRV
// Source: Z2M tuya_thermostat
// ===========================================================================

const THERMOSTAT_DPS = {
  // Standard TRV (_TZE200_ckud7u2l)
  TRV_STANDARD: {
    2: { capability: 'target_temperature', converter: 'divideBy10', type: 'VALUE', name: 'target_temp' },
    3: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'current_temp' },
    4: { capability: null, converter: 'enum', type: 'ENUM', name: 'mode', values: { 0: 'off', 1: 'manual', 2: 'auto', 3: 'comfort', 4: 'eco' } },
    7: { capability: null, converter: 'boolean', type: 'BOOL', name: 'child_lock' },
    13: { capability: 'measure_battery', converter: 'raw', type: 'VALUE', name: 'battery' },
    14: { capability: null, converter: 'raw', type: 'VALUE', name: 'dim.valve' },
    101: { capability: null, converter: 'boolean', type: 'BOOL', name: 'window_detection' },
    102: { capability: null, converter: 'boolean', type: 'BOOL', name: 'window_open' },
    103: { capability: null, converter: 'boolean', type: 'BOOL', name: 'boost' },
    104: { capability: null, converter: 'raw', type: 'VALUE', name: 'dim.valve_alt' },
  },

  // Wall thermostat (_TZE200_aoclfnxz)
  WALL_THERMOSTAT: {
    1: { capability: 'onoff', converter: 'boolean', type: 'BOOL', name: 'switch' },
    2: { capability: 'target_temperature', converter: 'divideBy10', type: 'VALUE', name: 'target_temp' },
    3: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'current_temp' },
    4: { capability: null, converter: 'enum', type: 'ENUM', name: 'mode', values: { 0: 'manual', 1: 'auto', 2: 'away' } },
    6: { capability: null, converter: 'boolean', type: 'BOOL', name: 'child_lock' },
    101: { capability: null, converter: 'divideBy10', type: 'VALUE', name: 'floor_temp' },
    102: { capability: null, converter: 'enum', type: 'ENUM', name: 'sensor_type', values: { 0: 'internal', 1: 'external', 2: 'both' } },
  },

  // AVATTO ME167 TRV (_TZE284_o3x45p96, _TZE200_p3dbf6qs, _TZE204_eekpf0ft)
  // Source: Z2M issues #24197, #24706, ZHA #3559
  ME167: {
    2: { capability: 'target_temperature', converter: 'divideBy10', type: 'VALUE', name: 'target_temp' },
    3: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'current_temp' },
    4: { capability: null, converter: 'enum', type: 'ENUM', name: 'mode', values: { 0: 'auto', 1: 'manual', 2: 'off', 3: 'on' } },
    5: { capability: null, converter: 'enum', type: 'ENUM', name: 'system_mode', values: { 0: 'off', 1: 'heat' } },
    7: { capability: null, converter: 'boolean', type: 'BOOL', name: 'child_lock' },
    35: { capability: 'alarm_battery', converter: 'boolean', type: 'BOOL', name: 'battery_low' },
    36: { capability: null, converter: 'boolean', type: 'BOOL', name: 'frost_protection' },
    39: { capability: null, converter: 'divideBy10', type: 'VALUE', name: 'calibration_temp' },
    47: { capability: null, converter: 'raw', type: 'VALUE', name: 'dim.valve' },
    101: { capability: null, converter: 'boolean', type: 'BOOL', name: 'window_detection' },
    102: { capability: null, converter: 'boolean', type: 'BOOL', name: 'window_open' },
    103: { capability: null, converter: 'boolean', type: 'BOOL', name: 'boost' },
    104: { capability: 'measure_battery', converter: 'raw', type: 'VALUE', name: 'battery' },
  },

  // Moes BRT-100 TRV (_TZE200_b6wax7g0)
  BRT100: {
    2: { capability: 'target_temperature', converter: 'divideBy10', type: 'VALUE', name: 'target_temp' },
    3: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'current_temp' },
    4: { capability: null, converter: 'enum', type: 'ENUM', name: 'mode', values: { 0: 'auto', 1: 'manual', 2: 'temporary_manual', 3: 'holiday' } },
    7: { capability: null, converter: 'boolean', type: 'BOOL', name: 'child_lock' },
    13: { capability: 'measure_battery', converter: 'raw', type: 'VALUE', name: 'battery' },
    14: { capability: null, converter: 'raw', type: 'VALUE', name: 'dim.valve' },
    101: { capability: null, converter: 'boolean', type: 'BOOL', name: 'window_detection' },
    102: { capability: null, converter: 'boolean', type: 'BOOL', name: 'window_open' },
    103: { capability: null, converter: 'boolean', type: 'BOOL', name: 'boost' },
    104: { capability: null, converter: 'enum', type: 'ENUM', name: 'comfort_temp' },
    105: { capability: null, converter: 'enum', type: 'ENUM', name: 'eco_temp' },
    106: { capability: null, converter: 'divideBy10', type: 'VALUE', name: 'max_temp' },
    107: { capability: null, converter: 'divideBy10', type: 'VALUE', name: 'min_temp' },
  },
};

// ===========================================================================
// CURTAIN/COVER MOTORS
// Source: Z2M cover_switch
// ===========================================================================

const COVER_DPS = {
  // Standard curtain motor (_TZE200_cowvfni3)
  STANDARD: {
    1: { capability: 'windowcoverings_state', converter: 'enum', type: 'ENUM', name: 'control', values: { 0: 'open', 1: 'stop', 2: 'close' } },
    2: { capability: 'dim', converter: 'positionPercent', type: 'VALUE', name: 'position' },
    3: { capability: 'dim', converter: 'positionPercent', type: 'VALUE', name: 'position_alt' },
    5: { capability: null, converter: 'enum', type: 'ENUM', name: 'direction', values: { 0: 'forward', 1: 'reverse' } },
    7: { capability: null, converter: 'enum', type: 'ENUM', name: 'work_state', values: { 0: 'opening', 1: 'closing', 2: 'stop' } },
    101: { capability: 'windowcoverings_tilt_set', converter: 'positionPercent', type: 'VALUE', name: 'tilt' },
  },

  // Inverted position (_TZE200_nv6nxo0c)
  INVERTED: {
    1: { capability: 'windowcoverings_state', converter: 'enum', type: 'ENUM', name: 'control', values: { 0: 'open', 1: 'stop', 2: 'close' } },
    2: { capability: 'dim', converter: 'positionInvert', type: 'VALUE', name: 'position' },
    7: { capability: null, converter: 'enum', type: 'ENUM', name: 'work_state', values: { 0: 'opening', 1: 'closing', 2: 'stop' } },
  },

  // AM43 style motor
  AM43: {
    1: { capability: 'windowcoverings_state', converter: 'enum', type: 'ENUM', name: 'control', values: { 0: 'open', 1: 'stop', 2: 'close' } },
    2: { capability: 'dim', converter: 'positionPercent', type: 'VALUE', name: 'position' },
    3: { capability: 'measure_battery', converter: 'raw', type: 'VALUE', name: 'battery' },
    5: { capability: null, converter: 'enum', type: 'ENUM', name: 'direction' },
  },
};

// ===========================================================================
// SWITCHES & DIMMERS
// Source: Z2M switch, dimmer
// ===========================================================================

const SWITCH_DPS = {
  // Multi-gang switches
  MULTIGANG: {
    1: { capability: 'onoff', converter: 'boolean', type: 'BOOL', name: 'switch_1' },
    2: { capability: 'onoff.1', converter: 'boolean', type: 'BOOL', name: 'switch_2' },
    3: { capability: 'onoff.2', converter: 'boolean', type: 'BOOL', name: 'switch_3' },
    4: { capability: 'onoff.3', converter: 'boolean', type: 'BOOL', name: 'switch_4' },
    5: { capability: 'onoff.4', converter: 'boolean', type: 'BOOL', name: 'switch_5' },
    6: { capability: 'onoff.5', converter: 'boolean', type: 'BOOL', name: 'switch_6' },
    7: { capability: null, converter: 'raw', type: 'VALUE', name: 'countdown_1' },
    8: { capability: null, converter: 'raw', type: 'VALUE', name: 'countdown_2' },
    9: { capability: null, converter: 'raw', type: 'VALUE', name: 'countdown_3' },
    10: { capability: null, converter: 'raw', type: 'VALUE', name: 'countdown_4' },
  },

  /** P2485 Z2M colored backlight 4-gang (7ytnacie / hewlydpz TZE204) */
  COLORED_4GANG: {
    1: { capability: 'onoff', converter: 'boolean', type: 'BOOL', name: 'state_l1' },
    2: { capability: 'onoff.1', converter: 'boolean', type: 'BOOL', name: 'state_l2' },
    3: { capability: 'onoff.2', converter: 'boolean', type: 'BOOL', name: 'state_l3' },
    4: { capability: 'onoff.3', converter: 'boolean', type: 'BOOL', name: 'state_l4' },
    7: { capability: null, converter: 'raw', type: 'VALUE', name: 'countdown_l1' },
    8: { capability: null, converter: 'raw', type: 'VALUE', name: 'countdown_l2' },
    9: { capability: null, converter: 'raw', type: 'VALUE', name: 'countdown_l3' },
    10: { capability: null, converter: 'raw', type: 'VALUE', name: 'countdown_l4' },
    13: { capability: 'onoff', converter: 'boolean', type: 'BOOL', name: 'master' },
    14: { capability: 'power_on_behavior', converter: 'enum', type: 'ENUM', name: 'power_on' },
    15: { capability: null, converter: 'enum', type: 'ENUM', name: 'indicator_mode' },
    16: { capability: null, converter: 'boolean', type: 'BOOL', name: 'backlight_switch' },
    101: { capability: null, converter: 'boolean', type: 'BOOL', name: 'child_lock' },
    102: { capability: null, converter: 'raw', type: 'VALUE', name: 'backlight_pct' },
    103: { capability: null, converter: 'enum', type: 'ENUM', name: 'on_color' },
    104: { capability: null, converter: 'enum', type: 'ENUM', name: 'off_color' },
  },

  /** P2485 Homeetec simple 4-gang (_TZE200_hewlydpz) - backlight bool on DP7 */
  SIMPLE_4GANG_BL7: {
    1: { capability: 'onoff', converter: 'boolean', type: 'BOOL', name: 'state_l1' },
    2: { capability: 'onoff.1', converter: 'boolean', type: 'BOOL', name: 'state_l2' },
    3: { capability: 'onoff.2', converter: 'boolean', type: 'BOOL', name: 'state_l3' },
    4: { capability: 'onoff.3', converter: 'boolean', type: 'BOOL', name: 'state_l4' },
    7: { capability: null, converter: 'boolean', type: 'BOOL', name: 'backlight_mode' },
  },

  /** P2485 Z2M colored 3-gang rkbxtclc */
  COLORED_3GANG: {
    1: { capability: 'onoff', converter: 'boolean', type: 'BOOL', name: 'state_l1' },
    2: { capability: 'onoff.1', converter: 'boolean', type: 'BOOL', name: 'state_l2' },
    3: { capability: 'onoff.2', converter: 'boolean', type: 'BOOL', name: 'state_l3' },
    7: { capability: null, converter: 'raw', type: 'VALUE', name: 'countdown_l1' },
    8: { capability: null, converter: 'raw', type: 'VALUE', name: 'countdown_l2' },
    9: { capability: null, converter: 'raw', type: 'VALUE', name: 'countdown_l3' },
    13: { capability: 'onoff', converter: 'boolean', type: 'BOOL', name: 'master' },
    14: { capability: 'power_on_behavior', converter: 'enum', type: 'ENUM', name: 'power_on' },
    15: { capability: null, converter: 'enum', type: 'ENUM', name: 'indicator_mode' },
    16: { capability: null, converter: 'boolean', type: 'BOOL', name: 'backlight_switch' },
    101: { capability: null, converter: 'boolean', type: 'BOOL', name: 'child_lock' },
    102: { capability: null, converter: 'raw', type: 'VALUE', name: 'backlight_pct' },
    103: { capability: null, converter: 'enum', type: 'ENUM', name: 'on_color' },
    104: { capability: null, converter: 'enum', type: 'ENUM', name: 'off_color' },
  },

  // Dimmer switches
  DIMMER: {
    1: { capability: 'onoff', converter: 'boolean', type: 'BOOL', name: 'switch' },
    2: { capability: 'dim', converter: 'divideBy1000', type: 'VALUE', name: 'brightness', min: 0, max: 1000 },
    3: { capability: null, converter: 'raw', type: 'VALUE', name: 'min_brightness' },
    4: { capability: null, converter: 'enum', type: 'ENUM', name: 'led_mode', values: { 0: 'off', 1: 'on', 2: 'relay' } },
    5: { capability: null, converter: 'raw', type: 'VALUE', name: 'power_on_state' },
  },
};

// Alias for older call sites (MULTI_GANG typo/name)
SWITCH_DPS.MULTI_GANG = SWITCH_DPS.MULTIGANG;

// ===========================================================================
// SMART PLUGS WITH ENERGY MONITORING
// Source: Z2M TS011F, TS0121
// ===========================================================================

const PLUG_DPS = {
  // Energy monitoring plugs
  ENERGY: {
    1: { capability: 'onoff', converter: 'boolean', type: 'BOOL', name: 'switch' },
    9: { capability: null, converter: 'raw', type: 'VALUE', name: 'countdown' },
    17: { capability: null, converter: 'raw', type: 'VALUE', name: 'add_energy' },
    18: { capability: 'measure_current', converter: 'currentAmps', type: 'VALUE', name: 'current' },
    19: { capability: 'measure_power', converter: 'powerWatts', type: 'VALUE', name: 'power' },
    20: { capability: 'measure_voltage', converter: 'voltageVolts', type: 'VALUE', name: 'voltage' },
    21: { capability: null, converter: 'raw', type: 'VALUE', name: 'test_bit' },
    22: { capability: null, converter: 'raw', type: 'VALUE', name: 'voltage_coe' },
    23: { capability: null, converter: 'raw', type: 'VALUE', name: 'current_coe' },
    24: { capability: null, converter: 'raw', type: 'VALUE', name: 'power_coe' },
    25: { capability: null, converter: 'raw', type: 'VALUE', name: 'electricity_coe' },
    26: { capability: 'meter_power', converter: 'energyKwh100', type: 'VALUE', name: 'energy' },
  },

  // v5.6.0: 3-Phase Energy Meter (Z2M SPM02V3 - _TZE200_dikb3dp6)
  // Source: Z2M tuya.ts chunk 150
  THREE_PHASE: {
    1: { capability: 'meter_power', converter: 'energyKwh100', type: 'VALUE', name: 'energy' },
    23: { capability: null, converter: 'energyKwh100', type: 'VALUE', name: 'produced_energy' },
    29: { capability: 'measure_power', converter: 'raw', type: 'VALUE', name: 'power' },
    32: { capability: null, converter: 'divideBy100', type: 'VALUE', name: 'ac_frequency' },
    50: { capability: null, converter: 'raw', type: 'VALUE', name: 'power_factor' },
    102: { capability: null, converter: 'raw', type: 'VALUE', name: 'update_frequency' },
    103: { capability: 'measure_voltage', converter: 'divideBy10', type: 'VALUE', name: 'voltage_a' },
    104: { capability: 'measure_current', converter: 'divideBy1000', type: 'VALUE', name: 'current_a' },
    105: { capability: null, converter: 'raw', type: 'VALUE', name: 'power_a' },
    108: { capability: null, converter: 'raw', type: 'VALUE', name: 'power_factor_a' },
    109: { capability: null, converter: 'energyKwh100', type: 'VALUE', name: 'energy_a' },
    110: { capability: null, converter: 'energyKwh100', type: 'VALUE', name: 'energy_produced_a' },
    112: { capability: null, converter: 'divideBy10', type: 'VALUE', name: 'voltage_b' },
    113: { capability: null, converter: 'divideBy1000', type: 'VALUE', name: 'current_b' },
    114: { capability: null, converter: 'raw', type: 'VALUE', name: 'power_b' },
    117: { capability: null, converter: 'raw', type: 'VALUE', name: 'power_factor_b' },
    118: { capability: null, converter: 'energyKwh100', type: 'VALUE', name: 'energy_b' },
    119: { capability: null, converter: 'energyKwh100', type: 'VALUE', name: 'energy_produced_b' },
    121: { capability: null, converter: 'divideBy10', type: 'VALUE', name: 'voltage_c' },
    122: { capability: null, converter: 'divideBy1000', type: 'VALUE', name: 'current_c' },
    123: { capability: null, converter: 'raw', type: 'VALUE', name: 'power_c' },
  },

  // v5.6.0: 2-Channel Power Meter (Z2M PJ-1203A - _TZE204_81yrt3lo)
  // Source: Z2M tuya.ts chunk 170
  TWO_CHANNEL: {
    6: { capability: 'measure_voltage', converter: 'divideBy10', type: 'VALUE', name: 'voltage' },
    7: { capability: 'measure_power', converter: 'raw', type: 'VALUE', name: 'power_a' },
    8: { capability: null, converter: 'raw', type: 'VALUE', name: 'power_b' },
    9: { capability: 'measure_current', converter: 'divideBy1000', type: 'VALUE', name: 'current_a' },
    10: { capability: null, converter: 'divideBy1000', type: 'VALUE', name: 'current_b' },
    101: { capability: 'meter_power', converter: 'energyKwh100', type: 'VALUE', name: 'energy_a' },
    102: { capability: null, converter: 'energyKwh100', type: 'VALUE', name: 'energy_b' },
    111: { capability: null, converter: 'raw', type: 'VALUE', name: 'update_frequency' },
  },

  // v5.6.0: DIN Rail Energy Meter (Z2M TS0601_din - _TZE200_lsanae15)
  // Source: Z2M tuya.ts chunk 100
  DIN_RAIL: {
    1: { capability: 'meter_power', converter: 'energyKwh100', type: 'VALUE', name: 'energy' },
    6: { capability: null, converter: 'raw', type: 'RAW', name: 'phase_data' },
    10: { capability: null, converter: 'enum', type: 'ENUM', name: 'fault', values: { 0: 'clear', 1: 'over_current', 2: 'over_power', 4: 'over_voltage', 8: 'wrong_frequency' } },
    16: { capability: 'onoff', converter: 'boolean', type: 'BOOL', name: 'switch' },
    17: { capability: null, converter: 'raw', type: 'RAW', name: 'threshold' },
    18: { capability: null, converter: 'raw', type: 'STRING', name: 'meter_id' },
    20: { capability: null, converter: 'boolean', type: 'BOOL', name: 'clear_fault' },
  },
};

// ===========================================================================
// SMOKE/GAS/CO DETECTORS
// Source: Z2M smoke, gas
// ===========================================================================

const SAFETY_SENSOR_DPS = {
  // Smoke detector
  SMOKE: {
    1: { capability: 'alarm_smoke', converter: 'enum', type: 'ENUM', name: 'smoke', values: { 0: false, 1: true } },
    2: { capability: null, converter: 'raw', type: 'VALUE', name: 'smoke_concentration' },
    14: { capability: 'measure_battery', converter: 'raw', type: 'VALUE', name: 'battery' },
    15: { capability: null, converter: 'boolean', type: 'BOOL', name: 'tamper' },
    16: { capability: null, converter: 'boolean', type: 'BOOL', name: 'fault' },
    101: { capability: null, converter: 'boolean', type: 'BOOL', name: 'silence' },
  },

  // Gas detector
  GAS: {
    1: { capability: 'alarm_gas', converter: 'enum', type: 'ENUM', name: 'gas', values: { 0: false, 1: true } },
    2: { capability: null, converter: 'raw', type: 'VALUE', name: 'gas_concentration' },
    6: { capability: null, converter: 'boolean', type: 'BOOL', name: 'fault' },
    8: { capability: null, converter: 'raw', type: 'VALUE', name: 'sensitivity' },
    9: { capability: null, converter: 'boolean', type: 'BOOL', name: 'self_test' },
  },

  // CO detector
  CO: {
    1: { capability: 'alarm_co', converter: 'enum', type: 'ENUM', name: 'co', values: { 0: false, 1: true } },
    2: { capability: 'measure_co', converter: 'raw', type: 'VALUE', name: 'co_concentration' },
    14: { capability: 'measure_battery', converter: 'raw', type: 'VALUE', name: 'battery' },
    15: { capability: null, converter: 'boolean', type: 'BOOL', name: 'tamper' },
  },
};

// ===========================================================================
// WATER LEAK SENSORS
// ===========================================================================

const WATER_SENSOR_DPS = {
  STANDARD: {
    1: { capability: 'alarm_water', converter: 'enum', type: 'ENUM', name: 'water_leak', values: { 0: false, 1: true } },
    4: { capability: 'measure_battery', converter: 'raw', type: 'VALUE', name: 'battery' },
  },
};

// ===========================================================================
// AIR QUALITY SENSORS
// Source: Z2M air quality
// ===========================================================================

const AIR_QUALITY_DPS = {
  STANDARD: {
    2: { capability: 'measure_co2', converter: 'raw', type: 'VALUE', name: 'co2' },
    18: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'temperature' },
    19: { capability: 'measure_humidity', converter: 'raw', type: 'VALUE', name: 'humidity' },
    20: { capability: 'measure_formaldehyde', converter: 'divideBy100', type: 'VALUE', name: 'formaldehyde' },
    21: { capability: 'measure_voc', converter: 'raw', type: 'VALUE', name: 'voc' },
    22: { capability: 'measure_pm25', converter: 'raw', type: 'VALUE', name: 'pm25' },
  },
  // WHY(P2538): Z2M TS0601_airbox / PM2.5_airbox - COMPREHENSIVE was a dangling alias
  AIRBOX: {
    2: { capability: 'measure_co2', converter: 'raw', type: 'VALUE', name: 'co2' },
    18: { capability: 'measure_temperature', converter: 'divideBy10', type: 'VALUE', name: 'temperature' },
    19: { capability: 'measure_humidity', converter: 'raw', type: 'VALUE', name: 'humidity' },
    21: { capability: 'measure_voc', converter: 'divideBy100', type: 'VALUE', name: 'voc' },
    22: { capability: 'measure_formaldehyde', converter: 'divideBy100', type: 'VALUE', name: 'formaldehyde' },
  },
};
AIR_QUALITY_DPS.COMPREHENSIVE = AIR_QUALITY_DPS.AIRBOX;

// ===========================================================================
// SIRENS
// v5.5.821: Source: JohanBendz PR #1333, Z2M siren converters
// ===========================================================================

const SIREN_DPS = {
  STANDARD: {
    1: { capability: 'onoff', converter: 'boolean', type: 'BOOL', name: 'alarm' },
    5: { capability: null, converter: 'enum', type: 'ENUM', name: 'alarm_type', values: { 0: 'burglar', 1: 'fire', 2: 'sos', 3: 'door', 4: 'water', 5: 'motion' } },
    6: { capability: null, converter: 'enum', type: 'ENUM', name: 'alarm_volume', values: { 0: 'low', 1: 'medium', 2: 'high', 3: 'mute' } },
    7: { capability: null, converter: 'raw', type: 'VALUE', name: 'alarm_duration', min: 0, max: 1800 },
    13: { capability: 'measure_battery', converter: 'raw', type: 'VALUE', name: 'battery' },
    14: { capability: 'alarm_battery', converter: 'boolean', type: 'BOOL', name: 'battery_low' },
    15: { capability: 'alarm_tamper', converter: 'boolean', type: 'BOOL', name: 'tamper' },
    101: { capability: null, converter: 'enum', type: 'ENUM', name: 'charge_state', values: { 0: 'not_charging', 1: 'charging' } },
  },
};

// ===========================================================================
// MANUFACTURER -> DP MAPPING RESOLUTION
// ===========================================================================

const MANUFACTURER_DP_PROFILES = {
  // Climate sensors
  '_TZE284_vvmbj46n': { profile: CLIMATE_SENSOR_DPS.TZE284, type: 'climate' },
  '_TZE284_hodyryli': { profile: CLIMATE_SENSOR_DPS.ZT08, type: 'climate' },
  // P3660 forum #2346: _TZE284_1wnh8bqp / _TZE204_1wnh8bqp ZT08-style climate sensor (DP3 battery_state enum)
  '_TZE284_1wnh8bqp': { profile: CLIMATE_SENSOR_DPS.ZT08, type: 'climate' },
  '_TZE204_1wnh8bqp': { profile: CLIMATE_SENSOR_DPS.ZT08, type: 'climate' },
  '_TZE200_vvmbj46n': { profile: CLIMATE_SENSOR_DPS.STANDARD, type: 'climate' },
  '_TZE200_yjjdcqsq': { profile: CLIMATE_SENSOR_DPS.LCD_ROUND, type: 'climate' },
  '_TZE204_yjjdcqsq': { profile: CLIMATE_SENSOR_DPS.LCD_ROUND, type: 'climate' },
  '_TZE284_yjjdcqsq': { profile: CLIMATE_SENSOR_DPS.LCD_ROUND, type: 'climate' },
  '_TZE200_bjawzodf': { profile: CLIMATE_SENSOR_DPS.STANDARD, type: 'climate' },
  '_TZE284_5m4nchbm': { profile: CLIMATE_SENSOR_DPS.TZE284, type: 'climate', powerSource: 'mains' }, // Router!
  '_TZE200_utkemkbs': { profile: CLIMATE_SENSOR_DPS.STANDARD, type: 'climate' },
  '_TZE204_utkemkbs': { profile: CLIMATE_SENSOR_DPS.STANDARD, type: 'climate' },

  // Soil sensors
  '_TZE284_myd45weu': { profile: SOIL_SENSOR_DPS.STANDARD, type: 'soil' },
  '_TZE204_myd45weu': { profile: SOIL_SENSOR_DPS.STANDARD, type: 'soil' },
  '_TZE284_aao3yzhs': { profile: SOIL_SENSOR_DPS.STANDARD, type: 'soil' },
  '_TZE200_myd45weu': { profile: SOIL_SENSOR_DPS.STANDARD, type: 'soil' },
  // v5.8.31: QT-07S variants - temp /100 (centidegrees!) per ZHA quirk + INTERVIEW_RESEARCH
  '_TZE284_oitavov2': { profile: SOIL_SENSOR_DPS.ALT, type: 'soil' },
  '_TZE284_sgabhwa6': { profile: SOIL_SENSOR_DPS.ALT, type: 'soil' },

  // Presence/radar sensors
  '_TZE200_ar0slwnd': { profile: PRESENCE_SENSOR_DPS.ZY_M100, type: 'radar' },
  // P3658b GH#683: HOBEIAN ZG-204ZV 4-in-1 (2xAAA, DP110 battery, DP101 raw humidity)
  '_TZE200_rhgsbacq': { profile: PRESENCE_SENSOR_DPS.ZG_204ZV, type: 'radar_multi' },
  '_TZE204_rhgsbacq': { profile: PRESENCE_SENSOR_DPS.ZG_204ZV, type: 'radar_multi' },
  '_TZE284_rhgsbacq': { profile: PRESENCE_SENSOR_DPS.ZG_204ZV, type: 'radar_multi' },
  '_TZE204_sxm7l9xa': { profile: PRESENCE_SENSOR_DPS.MMWAVE, type: 'radar' },
  '_TZE200_ztc6ggyl': { profile: PRESENCE_SENSOR_DPS.FP_STYLE, type: 'radar' },
  '_TZE204_ztc6ggyl': { profile: PRESENCE_SENSOR_DPS.FP_STYLE, type: 'radar' },
  '_TZE200_ya4ft0w4': { profile: PRESENCE_SENSOR_DPS.ZY_M100, type: 'radar' },
  // v5.5.518: LeapMMW 5.8G radar - IAS Zone + Tuya DP (Z2M #23853, #23913)
  '_TZ321C_fkzihax8': { profile: PRESENCE_SENSOR_DPS.LEAPMW_5G8, type: 'radar_ias' },
  '_TZ321C_4slreunp': { profile: PRESENCE_SENSOR_DPS.LEAPMW_5G8, type: 'radar_ias' },
  '_TZE204_laokfqwu': { profile: PRESENCE_SENSOR_DPS.LAOKFQWU, type: 'radar' },

  // Thermostats - Standard TRV
  '_TZE200_ckud7u2l': { profile: THERMOSTAT_DPS.TRV_STANDARD, type: 'trv' },
  '_TZE200_aoclfnxz': { profile: THERMOSTAT_DPS.WALL_THERMOSTAT, type: 'thermostat' },
  
  // Thermostats - AVATTO ME167 TRV (ManuelKugler forum Jan 2026, ZHA #3559)
  '_TZE284_o3x45p96': { profile: THERMOSTAT_DPS.ME167, type: 'trv' },
  '_TZE200_p3dbf6qs': { profile: THERMOSTAT_DPS.ME167, type: 'trv' },
  '_TZE204_p3dbf6qs': { profile: THERMOSTAT_DPS.ME167, type: 'trv' },
  '_TZE204_eekpf0ft': { profile: THERMOSTAT_DPS.ME167, type: 'trv' },
  '_TZE200_ymldrmzx': { profile: THERMOSTAT_DPS.ME167, type: 'trv' },
  '_TZE284_ymldrmzx': { profile: THERMOSTAT_DPS.ME167, type: 'trv' },
  
  // Thermostats - Moes BRT-100 TRV
  '_TZE200_b6wax7g0': { profile: THERMOSTAT_DPS.BRT100, type: 'trv' },
  '_TZE204_b6wax7g0': { profile: THERMOSTAT_DPS.BRT100, type: 'trv' },

  // Covers
  '_TZE200_cowvfni3': { profile: COVER_DPS.STANDARD, type: 'cover' },
  '_TZE200_nv6nxo0c': { profile: COVER_DPS.INVERTED, type: 'cover' },
  '_TZE200_fzo2pocs': { profile: COVER_DPS.STANDARD, type: 'cover' },
  // Longsam M3 Curtain Motor - INVERTED position (Z2M #26660, #25428)
  // Position inverted: set 20 -> becomes 80 (100-value)
  '_TZE204_xu4a5rhj': { profile: COVER_DPS.INVERTED, type: 'cover' },
  '_tze204_xu4a5rhj': { profile: COVER_DPS.INVERTED, type: 'cover' },

  // Plugs
  '_TZE200_plug_energy': { profile: PLUG_DPS.ENERGY, type: 'plug' },

  // Safety
  '_TZE200_smoke': { profile: SAFETY_SENSOR_DPS.SMOKE, type: 'smoke' },
  '_TZE200_gas': { profile: SAFETY_SENSOR_DPS.GAS, type: 'gas' },

  // v5.5.821: New devices from JohanBendz PRs
  // PR #1306: HOBEIAN 10G Multi-sensor radar
  // NOTE: _TZE200_rhgsbacq already mapped to ZG_204ZM above (more complete profile with battery DPs)
  
  // PR #1333: Siren _TZE200_t1blo2bj
  '_TZE200_t1blo2bj': { profile: SIREN_DPS.STANDARD, type: 'siren' },
  '_TZE204_t1blo2bj': { profile: SIREN_DPS.STANDARD, type: 'siren' },
  
  // v5.5.953: HOBEIAN ZG-204ZL/ZG-204ZV Multi-sensor (PIR + Temp/Humidity)
  // Peter_van_Werkhoven #1265: Device has temp/humidity - humidity uses RAW values
  '_TZE200_3towulqd': { profile: PRESENCE_SENSOR_DPS.ZG_204ZL, type: 'pir_multi' },
  '_tze200_3towulqd': { profile: PRESENCE_SENSOR_DPS.ZG_204ZL, type: 'pir_multi' },
  '_TZE204_3towulqd': { profile: PRESENCE_SENSOR_DPS.ZG_204ZL, type: 'pir_multi' },
  '_TZE200_1ibpyhdc': { profile: PRESENCE_SENSOR_DPS.ZG_204ZL, type: 'pir_multi' },
  '_TZE200_bh3n6gk8': { profile: PRESENCE_SENSOR_DPS.ZG_204ZL, type: 'pir_multi' },
  
  // PR #1332: HOBEIAN ZG-227Z Temperature/Humidity sensor
  'HOBEIAN': { profile: CLIMATE_SENSOR_DPS.STANDARD, type: 'climate' },
  
  // Rain sensor _TZ3210_tgvtvdoc / TS0207 (PR #983)
  '_TZ3210_tgvtvdoc': { profile: null, type: 'rain_sensor', notes: 'Uses IAS Zone cluster' },
  
  // AVATTO 1 gang dimmer _TZE204_5cuocqty (PR #981)
  '_TZE204_5cuocqty': { profile: SWITCH_DPS.DIMMER, type: 'dimmer' },
  '_TZE200_5cuocqty': { profile: SWITCH_DPS.DIMMER, type: 'dimmer' },

  // v5.6.0: New fingerprints from Z2M/ZHA analysis (Jan 2026)
  
  // 3-Phase Energy Meters (SPM02V3)
  '_TZE200_dikb3dp6': { profile: PLUG_DPS.THREE_PHASE, type: 'energy_meter_3phase' },
  '_TZE204_dikb3dp6': { profile: PLUG_DPS.THREE_PHASE, type: 'energy_meter_3phase' },
  '_TZE284_dikb3dp6': { profile: PLUG_DPS.THREE_PHASE, type: 'energy_meter_3phase' },
  
  // 2-Channel Power Meters (PJ-1203A)
  '_TZE204_81yrt3lo': { profile: PLUG_DPS.TWO_CHANNEL, type: 'energy_meter_2ch' },
  '_TZE284_81yrt3lo': { profile: PLUG_DPS.TWO_CHANNEL, type: 'energy_meter_2ch' },
  
  // DIN Rail Energy Meters
  '_TZE200_lsanae15': { profile: PLUG_DPS.DIN_RAIL, type: 'energy_meter_din' },
  '_TZE204_lsanae15': { profile: PLUG_DPS.DIN_RAIL, type: 'energy_meter_din' },
  '_TZE200_rhblgy0z': { profile: PLUG_DPS.DIN_RAIL, type: 'energy_meter_din' },
  '_TZE204_rhblgy0z': { profile: PLUG_DPS.DIN_RAIL, type: 'energy_meter_din' },
  
  // Additional TRV fingerprints from Z2M
  '_TZE200_hvaxb2tc': { profile: THERMOSTAT_DPS.ME167, type: 'trv' },
  '_TZE284_madl8ejv': { profile: THERMOSTAT_DPS.TRV_STANDARD, type: 'trv' },
  
  // Fall Detection Radars
  '_TZE204_ztqnh5cg': { profile: PRESENCE_SENSOR_DPS.MMWAVE, type: 'radar_fall' },
  '_TZE284_ztqnh5cg': { profile: PRESENCE_SENSOR_DPS.MMWAVE, type: 'radar_fall' },
  
  // 3-Gang Colored Backlight Switch (Z2M TS0601_3gang_rkbxtclc)
  '_TZE204_rkbxtclc': { profile: SWITCH_DPS.COLORED_3GANG, type: 'switch_3gang_rgb' },
  // P2485 4-gang EF00 family (was misrouted curtain/illuminance/dimmer)
  '_TZE204_7ytnacie': { profile: SWITCH_DPS.COLORED_4GANG, type: 'switch_4gang_rgb' },
  '_TZE204_hewlydpz': { profile: SWITCH_DPS.COLORED_4GANG, type: 'switch_4gang_rgb' },
  '_TZE200_hewlydpz': { profile: SWITCH_DPS.SIMPLE_4GANG_BL7, type: 'switch_4gang' },
  '_TZE200_shkxsgis': { profile: SWITCH_DPS.MULTIGANG, type: 'switch_4gang' },
  '_TZE204_shkxsgis': { profile: SWITCH_DPS.MULTIGANG, type: 'switch_4gang' },
  '_TZE204_aagrxlbd': { profile: SWITCH_DPS.MULTIGANG, type: 'switch_4gang' },
  // v5.8.35: Z2M enrichment - 29 new manufacturer profiles
  '_TZE284_9yapgbuv': { profile: CLIMATE_SENSOR_DPS.TZE284, type: 'climate' },
  '_TZE284_hodyryli': { profile: CLIMATE_SENSOR_DPS.ZT08, type: 'climate' },
  '_TZE204_w2vunxzm': { profile: CLIMATE_SENSOR_DPS.STANDARD, type: 'climate_pressure' },
  'DHT0001': { profile: CLIMATE_SENSOR_DPS.STANDARD, type: 'climate' },
  'DHTA001': { profile: CLIMATE_SENSOR_DPS.STANDARD, type: 'climate' },
  '_TZE284_8b9zpaav': { profile: AIR_QUALITY_DPS.COMPREHENSIVE, type: 'air_quality' },
  '_TZE284_it9utkro': { profile: AIR_QUALITY_DPS.COMPREHENSIVE, type: 'air_quality' },
  '_TZE284_pzm3wab5': { profile: PRESENCE_SENSOR_DPS.MMWAVE, type: 'radar' },
  '_TZE284_twybxdzl': { profile: PRESENCE_SENSOR_DPS.MMWAVE, type: 'radar' },
  '_TZE284_hgeqeyuv': { profile: PRESENCE_SENSOR_DPS.MMWAVE, type: 'radar' },
  '_TZE200_juzago6i': { profile: PRESENCE_SENSOR_DPS.ZG_204ZM, type: 'radar' },
  '_TZE284_vceqncho': { profile: PRESENCE_SENSOR_DPS.MMWAVE, type: 'radar' },
  '_TZE284_who1jxwd': { profile: PRESENCE_SENSOR_DPS.MMWAVE, type: 'radar' },
  'B3876M9': { profile: PRESENCE_SENSOR_DPS.ZY_M100, type: 'radar' },
  '_TZE204_debczeci': { profile: PRESENCE_SENSOR_DPS.ZG_204ZL, type: 'pir' },
  '_TZE284_tre6haif': { profile: PRESENCE_SENSOR_DPS.ZG_204ZL, type: 'pir' },
  '_TZE284_noixx2uz': { profile: THERMOSTAT_DPS.TRV_STANDARD, type: 'trv' },
  '_TZE204_wc2w9t1s': { profile: THERMOSTAT_DPS.TRV_STANDARD, type: 'trv' },
  '_TZE284_68utemio': { profile: SWITCH_DPS.DIMMER, type: 'dimmer' },
  '_TZE200_dcnsggvz': { profile: SWITCH_DPS.DIMMER, type: 'dimmer' },
  '_TZE200_tgeqdjgk': { profile: SWITCH_DPS.DIMMER, type: 'dimmer' },
  '_TZE284_hdml1aav': { profile: SOIL_SENSOR_DPS.EC, type: 'soil' },
  '_TZE200_ioxkjvuz': { profile: SAFETY_SENSOR_DPS.GAS, type: 'gas' },
  '_TZE204_qaxkdgyt': { profile: SAFETY_SENSOR_DPS.GAS, type: 'gas' },
  '_TZE210_inpjmc0h': { profile: COVER_DPS.STANDARD, type: 'cover' },
  '_TZE284_ikul00sx': { profile: SWITCH_DPS.DIMMER, type: 'fan' },
  '_TZE204_ad2jkxwh': { profile: SWITCH_DPS.MULTI_GANG, type: 'switch_6gang' },
  '_TZE204_72bewjky': { profile: SWITCH_DPS.MULTI_GANG, type: 'switch_6gang' },
  'TZE204_7sjncirf': { profile: SWITCH_DPS.MULTI_GANG, type: 'switch_6gang' },
  // ZHA legacy TRV fingerprints
  '_TYST11_jeaxp72v': { profile: THERMOSTAT_DPS.TRV_STANDARD, type: 'trv' },
  '_TYST11_kfvq6avy': { profile: THERMOSTAT_DPS.TRV_STANDARD, type: 'trv' },
  '_TYST11_zivfvd7h': { profile: THERMOSTAT_DPS.TRV_STANDARD, type: 'trv' },
  '_TYST11_hhrtiq0x': { profile: THERMOSTAT_DPS.TRV_STANDARD, type: 'trv' },
  '_TYST11_ps5v5jor': { profile: THERMOSTAT_DPS.TRV_STANDARD, type: 'trv' },
  '_TYST11_owwdxjbx': { profile: THERMOSTAT_DPS.TRV_STANDARD, type: 'trv' },
  '_TYST11_8daqwrsj': { profile: THERMOSTAT_DPS.TRV_STANDARD, type: 'trv' },
  '_TYST11_czk78ptr': { profile: THERMOSTAT_DPS.TRV_STANDARD, type: 'trv' },
  '_TYST11_ckud7u2l': { profile: THERMOSTAT_DPS.TRV_STANDARD, type: 'trv' },
  '_TYST11_ywdxldoj': { profile: THERMOSTAT_DPS.TRV_STANDARD, type: 'trv' },
  '_TYST11_cwnjrr72': { profile: THERMOSTAT_DPS.TRV_STANDARD, type: 'trv' },
  '_TYST11_2atgpdho': { profile: THERMOSTAT_DPS.TRV_STANDARD, type: 'trv' },
  '_TYST11_wmcdj3aq': { profile: COVER_DPS.STANDARD, type: 'cover' },
  '_TYST11_d0yu2xgi': { profile: SIREN_DPS.STANDARD, type: 'siren' },
};

// Case-insensitive lookup map for fast O(1) matching of casing variants
const _CI_PROFILES = new Map();
for (const [key, val] of Object.entries(MANUFACTURER_DP_PROFILES)) {
  _CI_PROFILES.set(key.toLowerCase(), val);
}

// ===========================================================================
// MAIN CLASS
// ===========================================================================

class EnrichedDPMappings {

  /**
   * Get DP profile for manufacturer+productId couple.
   * WHY: one mfr ships many pids; refuse mfr-only lock.
   * Case-insensitive fallback ensures _TZE200_ / _tze200_ case variants hit.
   */
  static getProfile(manufacturerName, productId) {
    const mfr = manufacturerName ? String(manufacturerName) : '';
    const pid = productId ? String(productId) : '';
    if (!mfr) { return null; }
    if (pid) {
      let couple = MANUFACTURER_DP_PROFILES[`${mfr}|${pid}`];
      if (!couple) {
        couple = _CI_PROFILES.get(`${mfr.toLowerCase()}|${pid.toLowerCase()}`)
          || _CI_PROFILES.get(`${mfr.toLowerCase()}|${pid.toUpperCase()}`);
      }
      if (couple) { return couple; }
    }
    let profile = _ciGet(MANUFACTURER_DP_PROFILES, mfr);
    if (!profile) {
      profile = _CI_PROFILES.get(mfr.toLowerCase()) || null;
    }
    if (!profile) { return null; }
    const models = profile.modelIds;
    if (!models || !pid) { return profile; }
    if (Array.isArray(models)) {
      const pidUpper = pid.toUpperCase();
      if (models.some((m) => String(m).toUpperCase() === pidUpper)) {
        return profile;
      }
      return null;
    }
    return profile;
  }

  /**
   * Get converter function
   */
  static getConverter(converterName) {
    if (typeof converterName === 'function') {return converterName;}
    return CONVERTERS[converterName] || CONVERTERS.raw;
  }

  /**
   * Parse DP value using profile
   */
  static parseDP(manufacturerName, dp, rawValue, productId) {
    const profile = this.getProfile(manufacturerName, productId);
    if (!profile?.profile?.[dp]) {return { value: rawValue, capability: null };}

    const dpConfig = profile.profile[dp];
    const converter = typeof dpConfig.converter === 'function' ? dpConfig.converter : this.getConverter(dpConfig.converter);
    const value = converter(rawValue, dpConfig.values);

    return {
      value,
      capability: dpConfig.capability,
      name: dpConfig.name,
      type: dpConfig.type,
    };
  }

  /**
   * Get all DPs for manufacturer
   */
  static getDPsForManufacturer(manufacturerName, productId) {
    const profile = this.getProfile(manufacturerName, productId);
    return profile?.profile || null;
  }

  /**
   * Get device type for manufacturer
   */
  static getDeviceType(manufacturerName, productId) {
    const profile = this.getProfile(manufacturerName, productId);
    return profile?.type || 'unknown';
  }
}

// Export everything
module.exports = EnrichedDPMappings;
module.exports.CONVERTERS = CONVERTERS;
module.exports.CLIMATE_SENSOR_DPS = CLIMATE_SENSOR_DPS;
module.exports.SOIL_SENSOR_DPS = SOIL_SENSOR_DPS;
module.exports.PRESENCE_SENSOR_DPS = PRESENCE_SENSOR_DPS;
module.exports.THERMOSTAT_DPS = THERMOSTAT_DPS;
module.exports.COVER_DPS = COVER_DPS;
module.exports.SWITCH_DPS = SWITCH_DPS;
module.exports.PLUG_DPS = PLUG_DPS;
module.exports.SAFETY_SENSOR_DPS = SAFETY_SENSOR_DPS;
module.exports.WATER_SENSOR_DPS = WATER_SENSOR_DPS;
module.exports.AIR_QUALITY_DPS = AIR_QUALITY_DPS;
module.exports.SIREN_DPS = SIREN_DPS;
module.exports.MANUFACTURER_DP_PROFILES = MANUFACTURER_DP_PROFILES;
