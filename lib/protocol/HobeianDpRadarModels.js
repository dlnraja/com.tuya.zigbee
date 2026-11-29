'use strict';

/**
 * P3432 - HOBEIAN-branded mmWave radars that speak Tuya DP (0xEF00) under their
 * OWN Zigbee identity (manufacturerName "HOBEIAN" / "AOYAN", modelId "ZG-204ZK", ...).
 *
 * WHY (forum 140352 #2283, HOBEIAN ZG-204ZK "pairs but completely dead"):
 * every Tuya-DP heuristic in the protocol layer keyed on TS0601 / _TZE*. These radars
 * carry neither, and they ALSO interview a native sensor cluster (IAS Zone 0x0500 per
 * zigpy/zha tests/data/devices/hobeian-zg-204zk.json, or Occupancy 0x0406 per
 * zha-device-handlers#4837). IntelligentProtocolDetect then returned HYBRID with
 * isTuyaDP=false / preferDpTx=false ("ef00_and_zcl_present"), so the DP path was
 * second-class: sleepy DP queries were skipped as "passive", the EF00 manager declared
 * itself "not needed" whenever Homey did not expose 0xEF00 by name, and only the
 * native IAS Zone was left (deCONZ#8573: stuck at 0x0001 after enroll).
 * Z2M hobeian.ts drives all of them with tuya.modernExtend.tuyaBase({dp: true}).
 *
 * Keyed on the exact (brand, modelId) pair - never on manufacturerName alone.
 * Models listed here are the radar modelIds already routed by
 * drivers/presence_sensor_radar/configs.js getSensorConfig() (no invented ids).
 */

const HOBEIAN_DP_BRANDS = new Set(['hobeian', 'heobian', 'aoyan', 'hysyiot']);

const HOBEIAN_DP_RADAR_MODELS = Object.freeze([
  'ZG-204ZK', 'AY-204ZX', 'ZG-204ZP', 'TZ-24G-MZ',
  'ZG-204ZH', 'AY208Z', 'ZG-204ZX', 'HS204ZX',
  'ZG-204ZE', 'ZG-204ZQ', 'ZG-204ZM', 'AY205Z',
  'ZG-302ZM', 'ZG-302ZL', 'ZG-204ZV', 'AY204T', 'HS204ZV',
]);

function isHobeianDpRadar(mfr, modelId) {
  const brand = String(mfr || '').trim().toLowerCase();
  if (!HOBEIAN_DP_BRANDS.has(brand)) {return false;}
  const model = String(modelId || '').trim().toUpperCase();
  if (!model) {return false;}
  // WHY: 'TZ-24G-MZ G1' (deCONZ#8668) is the same radar - prefix match on the model token
  return HOBEIAN_DP_RADAR_MODELS.some((m) => model === m || model.startsWith(`${m} `));
}

module.exports = { isHobeianDpRadar, HOBEIAN_DP_RADAR_MODELS, HOBEIAN_DP_BRANDS };
