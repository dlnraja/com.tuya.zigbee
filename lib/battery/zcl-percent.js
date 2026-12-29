'use strict';

/**
 * Single entry point for ZCL powerConfiguration battery normalization.
 *
 * `batteryPercentageRemaining` is specified on a 0-200 scale (0.5% steps), but a
 * large part of the Tuya fleet reports 0-100 directly and several manufacturers
 * report on a 0-50 scale. UnifiedBatteryHandler owns that per-manufacturer quirk
 * table; drivers must call through here instead of doing their own arithmetic so
 * the quirk list only has to be maintained in one place.
 */

let UnifiedBatteryHandler = null;
try {
  UnifiedBatteryHandler = require('./UnifiedBatteryHandler');
} catch (err) {
  UnifiedBatteryHandler = null;
}

const SENTINELS = new Set([255, 0xFFFF]);

function clampPercent(value) {
  return Math.min(100, Math.max(0, Math.round(value)));
}

/**
 * Reads `zb_manufacturer_name` without throwing while the device is torn down.
 * @param {object} device Homey device instance
 * @returns {string}
 */
function manufacturerOf(device) {
  try {
    return (device && typeof device.getSetting === 'function' && device.getSetting('zb_manufacturer_name')) || '';
  } catch (err) {
    return '';
  }
}

/**
 * @param {number} raw Raw `batteryPercentageRemaining` attribute value
 * @param {{manufacturer?: string, batteryType?: string}} [options]
 * @returns {number|null} 0-100 percentage, or null when the report is a sentinel
 */
function normalizeZclBatteryPercent(raw, options = {}) {
  const value = Number(raw);
  if (!Number.isFinite(value) || SENTINELS.has(value)) {return null;}

  if (UnifiedBatteryHandler && typeof UnifiedBatteryHandler.normalizeZigbeeValue === 'function') {
    const normalized = UnifiedBatteryHandler.normalizeZigbeeValue(value, {
      manufacturer: options.manufacturer || '',
      batteryType: options.batteryType || 'CR2032',
      treat200AsSentinel: options.treat200AsSentinel === true
        || options.profile?.zcl200IsPercent === false,
    });
    return Number.isFinite(normalized) ? clampPercent(normalized) : null;
  }

  // WHY (P216): Tuya often already sends 0-100. Blind /2 turns 100% into 50%.
  if (value <= 100) {return clampPercent(value);}
  if (value <= 200) {return clampPercent(value / 2);}
  return null;
}

/**
 * Converts a raw ZCL `batteryVoltage` report to a percentage using the
 * non-linear discharge curves. Linear voltage-to-percent mapping is banned
 * because it reports ~50% for a cell that is nearly flat.
 *
 * @param {number} raw Voltage in V, 100mV steps (ZCL spec) or mV
 * @param {{batteryType?: string, temperature?: number}} [options]
 * @returns {number|null} 0-100 percentage, or null when unusable
 */
function normalizeZclBatteryVoltagePercent(raw, options = {}) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || SENTINELS.has(value)) {return null;}
  if (!UnifiedBatteryHandler || typeof UnifiedBatteryHandler.calculateFromVoltage !== 'function') {return null;}

  const volts = typeof UnifiedBatteryHandler.normalizeVoltage === 'function'
    ? UnifiedBatteryHandler.normalizeVoltage(value)
    : value;
  if (!Number.isFinite(volts)) {return null;}

  const percent = UnifiedBatteryHandler.calculateFromVoltage(
    volts,
    options.batteryType || '3V_2100',
    options.temperature,
  );
  return Number.isFinite(percent) ? clampPercent(percent) : null;
}

// Water leak drivers sharing UnifiedSensorBase. Keyed by driver because diagnostics
// do not always contain the manufacturer/product pair.
const WATER_DRIVERS = new Set(['water_leak_sensor', 'water_leak_aoyan_ay222z', 'water_leak_blitzwolf_bw_is9']);
const WATER_PERCENT_KEY = 'water_battery_percentage_seen';

function isWaterLeak(device) {
  try { return !!device && WATER_DRIVERS.has(device.driver?.id); } catch (_e) { return false; }
}

function isValidZclPercentage(raw) {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') {return false;}
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 200;
}

function waterPercentageKnown(device) {
  if (!isWaterLeak(device)) {return false;}
  if (device._waterBatteryPercentageSeen === true) {return true;}
  try { return device.getStoreValue?.(WATER_PERCENT_KEY) === true; } catch (_e) { return false; }
}

function markWaterPercentage(device) {
  if (!isWaterLeak(device) || waterPercentageKnown(device)) {return;}
  device._waterBatteryPercentageSeen = true;
  try {
    Promise.resolve(device.setStoreValue?.(WATER_PERCENT_KEY, true)).catch(() => {});
  } catch (_e) { /* in-memory priority still applies */ }
}

// WHY: batteryVoltage (0x0020) is emitted before batteryPercentageRemaining (0x0021)
// in the same report. Give the percentage a chance to arrive before using voltage.
const pendingWaterVoltage = new WeakMap();
function handleWaterVoltage(device, owner, callback) {
  if (!isWaterLeak(device)) {return false;}
  if (waterPercentageKnown(device)) {return true;}
  let pending = pendingWaterVoltage.get(device);
  if (!pending) { pending = new Map(); pendingWaterVoltage.set(device, pending); }
  const existing = pending.has(owner);
  pending.set(owner, callback);
  if (existing) {return true;}
  const { safeSetTimeout } = require('../utils/safe-timers');
  safeSetTimeout(device, () => {
    const cb = pending.get(owner);
    pending.delete(owner);
    if (!cb || device._destroyed || waterPercentageKnown(device)) {return;}
    try { Promise.resolve(cb()).catch(() => {}); } catch (_e) { /* fallback only */ }
  }, 1000);
  return true;
}

function normalizeWaterZclBattery(device, raw) {
  if (!isValidZclPercentage(raw)) {return null;}
  return normalizeZclBatteryPercent(Number(raw), { manufacturer: manufacturerOf(device) });
}

module.exports = {
  isWaterLeak,
  isValidZclPercentage,
  waterPercentageKnown,
  markWaterPercentage,
  handleWaterVoltage,
  normalizeWaterZclBattery,
  normalizeZclBatteryPercent,
  normalizeZclBatteryVoltagePercent,
  manufacturerOf,
  clampPercent,
};
