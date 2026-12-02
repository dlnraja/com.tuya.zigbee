'use strict';

/**
 * Moes ZHT-S01 sacred couple and core DP map.
 * Source (single reliable): Zigbee2MQTT / zigbee-herdsman-converters
 *   src/devices/moes.ts model "ZHT-S01"
 *   fingerprint TS0601 + _TZE284_rlytpmij
 *   https://www.zigbee2mqtt.io/devices/ZHT-S01.html
 *
 * Core capabilities only (additive on wall_thermostat, which already
 * exposes them). Schedule / floor / fault DPs are not invented as new
 * published capabilities here.
 */

const { equalsCI } = require('../utils/CaseInsensitiveMatcher');

const MFRS = Object.freeze(['_TZE284_rlytpmij']);
const PID = 'TS0601';

const DATA_POINTS = Object.freeze({
  onOff: 1,          // system_mode heat/off as boolean
  preset: 2,
  currentTemperature: 117, // local_temperature /10 (air / internal)
  targetTemperature: 111,  // current_heating_setpoint /10
  childlock: 39,
});

/**
 * P3471: Tervix 119710 "Pro Line Zigbee+RF wireless room thermostat", exact couple
 * _TZE284_xr5yfele|TS0601. Source (single reliable): zigbee-herdsman-converters
 * src/devices/tuya.ts model "119710" (vendor Tervix)
 *   https://github.com/Koenkk/zigbee-herdsman-converters/blob/master/src/devices/tuya.ts
 * Same core layout family as ZHT-S01 (DP1 heat/off bool, DP39 lock, temperatures in tenths)
 * but on other DP numbers: DP16 = room temperature /10, DP50 = heating setpoint /10.
 * Without this the generic BHT map read DP16 as the setpoint (room temperature shown as target).
 */
const TERVIX_119710_DATA_POINTS = Object.freeze({
  onOff: 1,
  preset: 2,
  currentTemperature: 16,
  targetTemperature: 50,
  childlock: 39,
});

const PROFILES = Object.freeze({
  _tze284_rlytpmij: DATA_POINTS,
  _tze284_xr5yfele: TERVIX_119710_DATA_POINTS,
});

/** Core DP map of the exact couple (null when the couple is not one of ours). */
function dataPointsFor(mfr, pid) {
  const product = String(pid || 'TS0601');
  if (!equalsCI(product, PID) && product !== '') {return null;}
  return PROFILES[String(mfr || '').toLowerCase()] || null;
}

/** ZHT-S01 or Tervix 119710 exact couple: wall_thermostat runs the per-couple core map path. */
function isCoreMapCouple(mfr, pid) {
  return dataPointsFor(mfr, pid) !== null;
}

function isZhtS01Couple(mfr, pid) {
  const manufacturer = String(mfr || '');
  const product = String(pid || 'TS0601');
  if (!equalsCI(product, PID) && product !== '') {return false;}
  return MFRS.some((name) => equalsCI(manufacturer, name));
}

function scaleTemp(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) {return null;}
  return Math.round(n) / 10;
}

function unscaleTemp(degrees) {
  const n = Number(degrees);
  if (!Number.isFinite(n)) {return null;}
  return Math.round(n * 10);
}

module.exports = {
  MFRS,
  PID,
  DATA_POINTS,
  TERVIX_119710_DATA_POINTS,
  dataPointsFor,
  isCoreMapCouple,
  isZhtS01Couple,
  scaleTemp,
  unscaleTemp,
};
