'use strict';

/**
 * Forum 140352 #2392 - HOBEIAN ZG-204ZV multisensor.
 * Z2M hobeian.ts and deCONZ hobeian_presence_temperature_humidity_lightlevel_sensor.json
 * read lux from DP106 and battery from DP110. ZHA tuya_motion.py also documents the
 * standard ZCL clusters, which remain the fallback until the corresponding DP arrives.
 */
function isZg204zv(device) {
  try {
    const cfg = device && typeof device._getRadarConfig === 'function' ? device._getRadarConfig() : null;
    return !!cfg && cfg.configName === 'ZG_204ZV_MULTISENSOR';
  } catch (_e) { return false; }
}

function isInvalidZcl(capability, value) {
  if (capability !== 'measure_battery' && capability !== 'measure_luminance') {return false;}
  if (value === null || value === undefined || value === '') {return true;}
  const n = Number(value);
  if (!Number.isFinite(n)) {return true;}
  // ZCL unknown sentinels: batteryPercentageRemaining 0xFF, illuminance measuredValue 0xFFFF.
  if (capability === 'measure_battery') {return n < 0 || n > 200;}
  return n < 0 || n >= 0xFFFF;
}

function ignoreZcl(device, capability, value) {
  if (capability !== 'measure_battery' && capability !== 'measure_luminance') {return false;}
  if (!isZg204zv(device)) {return false;}
  if (isInvalidZcl(capability, value)) {return true;}
  if (capability === 'measure_battery') {return device._zg204zvBatteryDpSeen === true;}
  return !!device._luxDpSeenAt;
}

module.exports = { isZg204zv, isInvalidZcl, ignoreZcl };
