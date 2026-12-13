'use strict';

/**
 * P3578 IoT inference engine - shared constants (pure data, zero requires).
 *
 * DP priors are STATISTICAL conventions observed across Tuya TS0601 families (Zigbee2MQTT
 * zigbee-herdsman-converters src/lib/tuya.ts + src/devices/tuya.ts, ZHA zhaquirks/tuya, deCONZ
 * devices/tuya/*.json). They are weights, never device identities: no manufacturerName / productId
 * appears here and none may ever be added.
 */

const DT = Object.freeze({ RAW: 0, BOOL: 1, VALUE: 2, STRING: 3, ENUM: 4, BITMAP: 5 });
const DT_NAME = Object.freeze(['raw', 'bool', 'value', 'string', 'enum', 'bitmap']);

// ZCL clusters watched by the injector (id -> zigbee-clusters NAME).
const WATCHED_CLUSTERS = Object.freeze({
  0x0001: 'powerConfiguration', 0x0006: 'onOff', 0x0008: 'levelControl', 0x0102: 'windowCovering',
  0x0201: 'thermostat', 0x0300: 'colorControl', 0x0400: 'illuminanceMeasurement',
  0x0402: 'temperatureMeasurement', 0x0405: 'relativeHumidity', 0x0406: 'occupancySensing',
  0x0500: 'iasZone', 0x0702: 'metering', 0x0B04: 'electricalMeasurement', 0xEF00: 'tuya',
});
// Alternate names some zigbee-clusters builds / app clusters register.
const ALT_NAMES = Object.freeze({ 0xEF00: ['tuya', 'manuSpecificTuya', 'tuyaSpecific'] });

function lux(v) { return Number.isFinite(v) && v >= 0 && v < 0xFFFF ? v === 0 ? 0 : Math.round(10 ** ((v - 1) / 10000)) : undefined; }

// cluster NAME -> attr -> [capability, convert]. Clusters NOT listed here (metering, electrical,
// windowCovering, colorControl) are recommendation-only: their divisor / inversion is device specific.
const ZCL_ROUTES = Object.freeze({
  powerConfiguration: { batteryPercentageRemaining: ['measure_battery', (v) => Number.isFinite(v) && v >= 0 && v <= 200 ? Math.round(v / 2) : undefined] },
  onOff: { onOff: ['onoff', (v) => typeof v === 'boolean' ? v : undefined] },
  levelControl: { currentLevel: ['dim', (v) => Number.isFinite(v) && v >= 0 && v <= 254 ? Math.round((v / 254) * 100) / 100 : undefined] },
  temperatureMeasurement: { measuredValue: ['measure_temperature', (v) => Number.isFinite(v) && v !== -32768 && v > -5000 && v < 15000 ? Math.round(v) / 100 : undefined] },
  relativeHumidity: { measuredValue: ['measure_humidity', (v) => Number.isFinite(v) && v >= 0 && v <= 10000 ? Math.round(v) / 100 : undefined] },
  illuminanceMeasurement: { measuredValue: ['measure_luminance', lux] },
  occupancySensing: { occupancy: ['alarm_motion', (v) => {
    if (v && typeof v === 'object' && 'occupied' in v) { return !!v.occupied; }
    return Number.isFinite(Number(v)) ? (Number(v) & 1) === 1 : undefined;
  }] },
  thermostat: {
    localTemperature: ['measure_temperature', (v) => Number.isFinite(v) && v !== -32768 ? Math.round(v) / 100 : undefined],
    occupiedHeatingSetpoint: ['target_temperature', (v) => Number.isFinite(v) && v > 0 && v < 5000 ? Math.round(v) / 100 : undefined],
  },
});

// IAS zoneType (ZCL 8.2.2.2.1.3) -> capability. Fallback order when the zone type is unknown.
const IAS_ZONE_CAP = Object.freeze({
  0x000d: 'alarm_motion', 0x0015: 'alarm_contact', 0x0028: 'alarm_smoke', 0x002a: 'alarm_water',
  0x002b: 'alarm_co', 0x002d: 'alarm_vibration',
  motionSensor: 'alarm_motion', contactSwitch: 'alarm_contact', fireSensor: 'alarm_smoke',
  waterSensor: 'alarm_water', carbonMonoxideSensor: 'alarm_co', vibrationMovementSensor: 'alarm_vibration',
});
const IAS_FALLBACK = Object.freeze(['alarm_motion', 'alarm_contact', 'alarm_water', 'alarm_smoke', 'alarm_co', 'alarm_gas', 'alarm_vibration', 'alarm_generic']);

// Unknown-DP hypothesis catalogue. range = plausible raw values, typ = typical raw band.
// div = raw / div. mono = must be monotonic non-decreasing (energy counters). stable = low variance.
const HYPOTHESES = Object.freeze([
  { cap: 'measure_temperature', dt: [DT.VALUE], div: 10, range: [-400, 1000], typ: [-200, 450] },
  { cap: 'measure_temperature', dt: [DT.VALUE], div: 100, range: [-4000, 10000], typ: [1500, 4500] },
  { cap: 'measure_humidity', dt: [DT.VALUE], div: 1, range: [0, 100], typ: [15, 100] },
  { cap: 'measure_humidity', dt: [DT.VALUE], div: 10, range: [0, 1000], typ: [150, 1000] },
  { cap: 'measure_battery', dt: [DT.VALUE], div: 1, range: [0, 100], typ: [1, 100] },
  { cap: 'measure_luminance', dt: [DT.VALUE], div: 1, range: [0, 100000], typ: [1, 2000] },
  { cap: 'measure_co2', dt: [DT.VALUE], div: 1, range: [300, 5000], typ: [380, 2500] },
  { cap: 'measure_voltage', dt: [DT.VALUE], div: 10, range: [900, 2600], typ: [1800, 2600], stable: true },
  { cap: 'measure_current', dt: [DT.VALUE], div: 1000, range: [0, 32000], typ: [1, 16000] },
  { cap: 'measure_power', dt: [DT.VALUE], div: 10, range: [0, 40000], typ: [1, 30000] },
  { cap: 'measure_power', dt: [DT.VALUE], div: 1, range: [0, 4000], typ: [1, 3600] },
  { cap: 'meter_power', dt: [DT.VALUE], div: 100, range: [0, 0x7FFFFFFF], typ: [0, 0x7FFFFFFF], mono: true },
  { cap: 'dim', dt: [DT.VALUE], div: 1000, range: [0, 1000], typ: [1, 1000] },
  { cap: 'dim', dt: [DT.VALUE], div: 255, range: [0, 255], typ: [1, 255] },
  { cap: 'windowcoverings_set', dt: [DT.VALUE], div: 100, range: [0, 100], typ: [0, 100] },
  { cap: 'target_temperature', dt: [DT.VALUE], div: 10, range: [0, 400], typ: [50, 350] },
  { cap: 'target_temperature', dt: [DT.VALUE], div: 2, range: [0, 80], typ: [10, 70] },
  { cap: 'alarm_motion', dt: [DT.BOOL] },
  { cap: 'alarm_contact', dt: [DT.BOOL] },
  { cap: 'alarm_water', dt: [DT.BOOL] },
  { cap: 'alarm_smoke', dt: [DT.BOOL] },
  { cap: 'alarm_tamper', dt: [DT.BOOL] },
  { cap: 'alarm_battery', dt: [DT.BOOL] },
  { cap: 'onoff', dt: [DT.BOOL] },
]);

// dp -> { capability: prior 0..1 } (statistical weights, see header).
const DP_PRIORS = Object.freeze({
  1: { onoff: 0.25, alarm_motion: 0.2, alarm_contact: 0.15, measure_temperature: 0.2, alarm_water: 0.1, alarm_smoke: 0.1 },
  2: { measure_humidity: 0.3, windowcoverings_set: 0.25, target_temperature: 0.2, dim: 0.25 },
  3: { measure_temperature: 0.3, windowcoverings_set: 0.2 },
  4: { measure_battery: 0.5 },
  12: { measure_luminance: 0.3 },
  15: { measure_battery: 0.5 },
  17: { meter_power: 0.3 },
  18: { measure_current: 0.4, measure_temperature: 0.2 },
  19: { measure_power: 0.4, measure_humidity: 0.2 },
  20: { measure_voltage: 0.5 },
  101: { meter_power: 0.1, measure_luminance: 0.1, measure_temperature: 0.1 },
  102: { measure_luminance: 0.15, measure_temperature: 0.1 },
  103: { measure_temperature: 0.15 },
  104: { measure_luminance: 0.15 },
  105: { measure_humidity: 0.1 },
  106: { measure_luminance: 0.15 },
});

// WHY: a controllable capability written from a guess could mislead flows -> stricter threshold.
const READ_ONLY_CAP = /^(measure_[a-z0-9_]+|meter_[a-z0-9_]+|alarm_[a-z0-9_]+)$/;

module.exports = { DT, DT_NAME, WATCHED_CLUSTERS, ALT_NAMES, ZCL_ROUTES, IAS_ZONE_CAP, IAS_FALLBACK, HYPOTHESES, DP_PRIORS, READ_ONLY_CAP, lux };
