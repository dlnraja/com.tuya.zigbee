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


const PROFILE = 'ZG_204ZV_MULTISENSOR';
const PROFILE_KEY = 'radar_zg204zv_profile';
const BATTERY_KEY = 'radar_zg204zv_battery';
const CAPS = ['measure_temperature', 'measure_humidity', 'measure_luminance', 'measure_battery'];
const ZV_MODELS = new Set(['ZG-204ZV', 'AY204T', 'HS204ZV']);
const CORROBORATING_DPS = [104, 105, 108, 109, 110];

function read(fn) {
  try { return fn(); } catch (_e) { return undefined; }
}
function text(v) { return typeof v === 'string' ? v.trim().toUpperCase() : ''; }
function brand(v) { return ['HOBEIAN', 'HEOBIAN'].includes(text(v)); }
function stored(d, k) { return read(() => d.getStoreValue && d.getStoreValue(k)); }
function setting(d, k) { return read(() => d.getSetting && d.getSetting(k)); }
function save(d, k, v) {
  try {
    const p = d.setStoreValue && d.setStoreValue(k, v);
    if (p && typeof p.catch === 'function') {p.catch(() => {});}
  } catch (_e) { /* persistence is optional */ }
}
function present(v) { return v !== undefined && v !== null && v !== ''; }
function percent(v) {
  if (typeof v !== 'number' && !(typeof v === 'string' && v.trim() !== '')) {return null;}
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}
function recoverable(cfg) {
  const n = (cfg && cfg.configName) || 'DEFAULT';
  return n === 'DEFAULT' || n === 'HOBEIAN_ZG204ZM_FALLBACK' || n === 'HOBEIAN_ZG204ZM';
}
function isBrandDevice(d, mfr, cfg) {
  if (brand(mfr)) {return true;}
  // WHY: if the manufacturer is late, use only identity stored on this device.
  if (((cfg && cfg.configName) || 'DEFAULT') !== 'DEFAULT') {return false;}
  return brand(read(() => d.getData && d.getData().manufacturerName))
    || brand(read(() => d.zclNode && d.zclNode.manufacturerName))
    || brand(read(() => d.node && d.node.manufacturerName))
    || brand(stored(d, 'manufacturerName'));
}
function conflictingModel(d) {
  const m = text(setting(d, 'zb_product_id'));
  // WHY: Homey's own product setting is the authoritative interview identity.
  return /^(ZG-|HS[0-9]|AY-?[0-9]|TZ-)/.test(m) && !ZV_MODELS.has(m);
}
function explicitModel(d) {
  const all = read(() => d.getSettings && d.getSettings()) || {};
  const data = read(() => d.getData && d.getData()) || {};
  const values = [
    setting(d, 'zb_product_id'), all.zb_product_id,
    setting(d, 'zb_model_id'), all.zb_model_id,
    stored(d, 'zb_product_id'), stored(d, 'zb_model_id'),
    stored(d, 'modelId'), stored(d, 'productId'),
    data.productId, data.modelId,
    read(() => d.zclNode.modelId), read(() => d.node.modelId),
    read(() => d.zclNode.endpoints[1].clusters.basic.modelId),
  ];
  return values.map(text).find((v) => ZV_MODELS.has(v)) || '';
}
function seen(d, n) {
  return !!(d._zg204zvSeen && d._zg204zvSeen.has(n)) || present(stored(d, 'dp_' + n + '_value'));
}
function signature(d) {
  // WHY: ZG-204ZM uses DP101 as motion and DP121 as battery. The climate family reports
  // temperature on DP111 together with calibration, indicator or battery DPs.
  if (seen(d, 121)) {return false;}
  return seen(d, 111) && CORROBORATING_DPS.some((n) => seen(d, n));
}
function remember(d) {
  if (d._zg204zvRemembered) {return;}
  d._zg204zvRemembered = true;
  if (stored(d, PROFILE_KEY) !== true) {save(d, PROFILE_KEY, true);}
}

function resolve(d, mfr, resolved, getSensorConfig) {
  try {
    const name = (resolved && resolved.configName) || 'DEFAULT';
    if (name === PROFILE) {
      if (brand(mfr)) {remember(d);}
      return resolved;
    }
    if (!recoverable(resolved) || !isBrandDevice(d, mfr, resolved) || conflictingModel(d)) {return resolved;}
    if (stored(d, PROFILE_KEY) === true || d._zg204zvLearned === true) {
      d._zg204zvRemembered = true;
      return getSensorConfig('HOBEIAN', 'ZG-204ZV');
    }
    const model = explicitModel(d);
    if (model) {
      remember(d);
      return getSensorConfig('HOBEIAN', model);
    }
    // WHY(forum #2395): EF00 persists received DPs, so an existing paired device can recover at boot.
    let detected = false;
    if (!d._zg204zvStoredChecked) {
      d._zg204zvStoredChecked = true;
      detected = signature(d);
    } else if (d._zg204zvSeen && d._zg204zvSeen.has(111)) {
      detected = signature(d);
    }
    if (detected) {
      d._zg204zvLearned = true;
      remember(d);
      if (d.log) {d.log('[RADAR] ZG-204ZV climate profile recovered from received datapoints');}
      return getSensorConfig('HOBEIAN', 'ZG-204ZV');
    }
  } catch (_e) { /* keep the original resolution */ }
  return resolved;
}

async function repairDewPoint(d) {
  try {
    const cap = 'measure_temperature.dew_point';
    if (!d.hasCapability || !d.hasCapability(cap) || typeof d.getCapabilityOptions !== 'function'
        || typeof d.setCapabilityOptions !== 'function') {return false;}
    const cur = d.getCapabilityOptions(cap) || {};
    const units = cur.units;
    if (typeof units !== 'string' && units != null) {return false;}
    if (units && units.replace(/[\s\u2248\u0192\u2192]/g, '')) {return false;}
    if (d._zg204zvDewRepair) {return d._zg204zvDewRepair;}
    const provenance = require('../telemetry/DataProvenance');
    const base = provenance.buildProvenanceCapabilityOptions(
      { ...cur, units: '\u00b0C' }, 'calculated', null);
    d._zg204zvDewRepair = Promise.resolve().then(() => d.setCapabilityOptions(cap, base))
      .then(() => true).catch(() => false).finally(() => { d._zg204zvDewRepair = null; });
    return await d._zg204zvDewRepair;
  } catch (_e) { return false; }
}

async function syncLowBattery(d, pct) {
  try {
    const value = percent(pct);
    if (value === null || d._destroyed || !d.hasCapability || !d.hasCapability('measure_battery')
        || !d.hasCapability('tuya_battery_low')) {return;}
    await require('../battery/SmartBatteryLowAlarm').applyFromPercent(d, value, { emitFlows: false });
  } catch (_e) { /* next report retries */ }
}

async function restore(d) {
  try {
    if (!d || d._destroyed || d.mainsPowered || !isZg204zv(d)) {return;}
    if (d._zg204zvRestoreAll) {return await d._zg204zvRestoreAll;}
    d._zg204zvRestoreAll = (async () => {
      d._zg204zvRestoring = d._zg204zvRestoring || new Map();
      for (const cap of CAPS) {
        if (d.hasCapability(cap)) {
          if (d._zg204zvRestoring.has(cap)) {await d._zg204zvRestoring.get(cap);}
          continue;
        }
        let p = d._zg204zvRestoring.get(cap);
        if (!p) {
          p = Promise.resolve().then(() => d.addCapability(cap)).finally(() => d._zg204zvRestoring.delete(cap));
          d._zg204zvRestoring.set(cap, p);
        }
        try { await p; } catch (_e) { /* retry on the corresponding report */ }
      }
      if (d._destroyed) {return;}
      await repairDewPoint(d);
      if (!d._zg204zvBatteryDpSeen && d.hasCapability('measure_battery')) {
        let saved = percent(stored(d, BATTERY_KEY));
        if (saved === null) {saved = percent(stored(d, 'dp_110_value'));}
        const current = d.getCapabilityValue && d.getCapabilityValue('measure_battery');
        const lastSource = stored(d, 'last_battery_source');
        // WHY: restore only a previously received DP110 value; never invent a battery level.
        if (saved !== null && (current === null || current === undefined
            || (current === 0 && saved > 0) || lastSource === 'tuya-dp-104' || lastSource === 'tuya-dp-105')) {
          if (typeof d.safeSetCapabilityValue === 'function') {await d.safeSetCapabilityValue('measure_battery', saved);}
        }
        if (saved !== null) {await syncLowBattery(d, saved);}
      }
    })().catch(() => {}).finally(() => { d._zg204zvRestoreAll = null; });
    return await d._zg204zvRestoreAll;
  } catch (_e) { /* next report retries */ }
}

function wakeRefresh(d) {
  if (d._zg204zvWakeQueried || d._destroyed) {return;}
  const missing = CAPS.some((c) => !d.hasCapability?.(c) || d.getCapabilityValue?.(c) == null);
  if (!missing && !d._zg204zvRecovered) {return;}
  const node = d.zclNode;
  const tuya = read(() => node.endpoints[1].clusters.tuya || node.endpoints[1].clusters[61184]);
  if (!tuya || typeof tuya.dataQuery !== 'function') {return;}
  d._zg204zvWakeQueried = true;
  // WHY: one read-only query while the sleepy sensor is awake; no periodic polling.
  const timer = setTimeout(() => {
    if (d._destroyed) {return;}
    try { Promise.resolve(tuya.dataQuery()).catch(() => {}); } catch (_e) { /* passive reports remain */ }
  }, 500);
  if (timer && timer.unref) {timer.unref();}
}

function afterSwitch(d) {
  try {
    if (d._dynamicDpMappings && typeof d._dynamicDpMappings === 'object') {
      const clean = { ...d._dynamicDpMappings };
      // DP121 is the battery datapoint of ZG-204ZM, not of ZG-204ZV.
      delete clean[121];
      d._dynamicDpMappings = clean;
    }
    if (d._pollingInterval) {
      if (d.homey && typeof d.homey.clearInterval === 'function') {d.homey.clearInterval(d._pollingInterval);}
      else {clearInterval(d._pollingInterval);}
      d._pollingInterval = null;
    }
    d._zg204zvRecovered = true;
    Promise.resolve().then(() => restore(d)).catch(() => {});
  } catch (_e) { /* profile itself is already corrected */ }
}

function observe(d, dpId, value) {
  try {
    if (!d || typeof d._getRadarConfig !== 'function') {return;}
    const n = Number(dpId);
    if (![101, 104, 105, 108, 109, 110, 111, 121].includes(n)) {return;}
    if (d._cachedRadarConfig && d._cachedRadarConfig.configName === PROFILE) {return;}
    const before = d._getRadarConfig();
    if (!before || before.configName === PROFILE || !recoverable(before)) {return;}
    if (conflictingModel(d)) {return;}
    const mfr = require('../helpers/ManufacturerNameHelper').getManufacturerName(d);
    if (!isBrandDevice(d, mfr, before)) {return;}
    d._zg204zvSeen = d._zg204zvSeen || new Map();
    d._zg204zvSeen.set(n, value);
    if (!signature(d)) {return;}
    d._zg204zvLearned = true;
    remember(d);
    const after = d._getRadarConfig();
    if (!after || after.configName !== PROFILE) {return;}
    const pending = new Map(d._zg204zvSeen);
    d._zg204zvSeen.clear();
    // Replay earlier measurements in this burst; the current DP is handled by its caller.
    Promise.resolve().then(async () => {
      if (d._zg204zvRestoreAll) {await d._zg204zvRestoreAll;}
      for (const id of [109, 101, 111, 110]) {
        if (id === n || !pending.has(id) || d._destroyed) {continue;}
        if (d._zg204zvReceived && d._zg204zvReceived.has(id)) {continue;}
        const cfg = d._getRadarConfig();
        const mapping = cfg.dpMap && cfg.dpMap[id];
        if (mapping) {
          const raw = pending.get(id);
          const parsed = d._parseValue ? d._parseValue(raw) : raw;
          await d._handleStaticDP(id, parsed, mapping, cfg);
        }
      }
    }).catch(() => {});
  } catch (_e) { /* normal dispatch continues */ }
}

function ignoreUnresolvedHumidity(d, config, dp, value) {
  try {
    if (!config || config.configName !== 'HOBEIAN_ZG204ZM_FALLBACK' || Number(dp) !== 101) {return false;}
    // WHY: before the signature completes, a humidity percentage must not become a presence alarm.
    const n = d._parseValue ? d._parseValue(value) : Number(value);
    if (typeof n !== 'number' || !Number.isFinite(n)) {return false;}
    const evidence = [104, 105, 109, 111].some((id) => seen(d, id));
    return evidence && !seen(d, 121);
  } catch (_e) { return false; }
}

function onReport(d, config, dp) {
  try {
    if (!d || !config || config.configName !== PROFILE) {return;}
    const n = Number(dp);
    if ([101, 106, 109, 110, 111].includes(n)) {
      d._zg204zvReceived = d._zg204zvReceived || new Set();
      d._zg204zvReceived.add(n);
    }
    if (!d._zg204zvRuntimeRestored) {
      d._zg204zvRuntimeRestored = true;
      // Repair cosmetic dew point metadata independently of climate reporting.
      if (d.hasCapability && d.hasCapability('measure_temperature.dew_point')) {
        repairDewPoint(d).catch(() => {});
      }
    }
    wakeRefresh(d);
  } catch (_e) { /* normal dispatch continues */ }
}

function rejectBattery(d, dp) {
  try {
    if (!d || typeof d._getRadarConfig !== 'function') {return false;}
    const n = Number(dp);
    const cfg = d._getRadarConfig();
    if (cfg && cfg.configName === PROFILE) {return n !== 110 && n !== 10;}
    if (cfg && recoverable(cfg) && [101, 104, 105].includes(n)) {
      const mfr = require('../helpers/ManufacturerNameHelper').getManufacturerName(d);
      if (brand(mfr) && !conflictingModel(d)
          && d._zg204zvSeen && [104, 105, 108, 109, 110, 111].some((id) => d._zg204zvSeen.has(id))) {
        return true;
      }
    }
  } catch (_e) { /* keep existing behavior */ }
  return false;
}

function recordBattery(d, value) {
  const pct = percent(value);
  if (pct === null) {return;}
  if (stored(d, BATTERY_KEY) !== pct) {save(d, BATTERY_KEY, pct);}
}

module.exports = {
  isZg204zv, isInvalidZcl, ignoreZcl, resolve, observe, onReport, afterSwitch,
  restore, repairDewPoint, rejectBattery, recordBattery, syncLowBattery, ignoreUnresolvedHumidity,
};
