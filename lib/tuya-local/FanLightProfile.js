'use strict';

/**
 * Forum 140352 #2388/#2389: many WiFi ceiling fans use DP15 (light), DP16
 * (brightness) and DP17 (color temperature); older ones use DP9 for the light.
 * Sources:
 *  - make-all/tuya-local devices/ovlaim_ceiling_fan_light.yaml
 *  - make-all/tuya-local #999 (k-welker, Tuya Cloud data model)
 *  - Home Assistant community, neilbacon, Fanco ceiling fans & LocalTuya
 * Detection is based on reported DPs only; no product identifiers are assumed.
 */
const CapabilityMapCache = require('../utils/CapabilityMapCache');

const STORE = 'wifi_fan_light_profile';

const TITLES = {
  'onoff.light': { en: 'Light', fr: 'Lumi\u00e8re' },
  'dim.light': { en: 'Light brightness', fr: 'Luminosit\u00e9' },
  'light_temperature': { en: 'Light color temperature', fr: 'Temp\u00e9rature de couleur' },
};

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}
function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) {return 0;}
  return Math.max(0, Math.min(1, n));
}
function readStore(device, key) {
  try { return typeof device.getStoreValue === 'function' ? device.getStoreValue(key) : undefined; } catch (_e) { return undefined; }
}
function writeStore(device, key, value) {
  try {
    if (typeof device.setStoreValue === 'function') {
      Promise.resolve(device.setStoreValue(key, value)).catch(() => {});
    }
  } catch (_e) { /* soft */ }
}
async function setOptions(device, cap, patch) {
  if (typeof device.setCapabilityOptions !== 'function') {return;}
  try {
    const cur = (typeof device.getCapabilityOptions === 'function' && device.getCapabilityOptions(cap)) || {};
    await device.setCapabilityOptions(cap, { ...cur, ...patch });
  } catch (e) {
    device.log?.('[WIFI-FAN] capability options skipped:', e && e.message);
  }
}

function lightDp(device) {
  return device._fanLight && device._fanLight.light === 15 ? 15 : 9;
}

function mappingsFor(device) {
  const st = device._fanLight;
  const map = {};
  map[String(st.light)] = {
    capability: 'onoff.light', writable: true,
    transform: (v) => !!v, reverseTransform: (v) => !!v,
  };
  if (st.light === 15 && st.brightness) {
    map['16'] = {
      capability: 'dim.light', writable: true,
      transform: (v) => isNum(v) ? clamp01(v / device._fanLight.max) : undefined,
      reverseTransform: (v) => Math.round(clamp01(v) * device._fanLight.max),
    };
  }
  if (st.light === 15 && st.colorTemp) {
    // Tuya temp_value: 0 = warm .. max = cold. Homey: 0 = cold .. 1 = warm.
    map['17'] = {
      capability: 'light_temperature', writable: true,
      transform: (v) => isNum(v) ? 1 - clamp01(v / device._fanLight.max) : undefined,
      reverseTransform: (v) => Math.round((1 - clamp01(v)) * device._fanLight.max),
    };
  }
  return map;
}

async function sync(device, dps) {
  if (device._destroyed) {return;}
  const report = dps && typeof dps === 'object' ? dps : {};
  let st = device._fanLight;
  if (!st) {
    const saved = readStore(device, STORE);
    if (saved && (saved.light === 15 || saved.light === 9)) {
      st = { light: saved.light, brightness: !!saved.brightness, colorTemp: !!saved.colorTemp, max: saved.max === 1000 ? 1000 : 100 };
    }
  }
  const legacyLight = typeof report['9'] === 'boolean';
  if (typeof report['15'] === 'boolean' && !legacyLight && (!st || st.light === 15)) {
    if (!st) {st = { light: 15, brightness: false, colorTemp: false, max: 100 };}
  } else if (!st && legacyLight) {
    st = { light: 9, brightness: false, colorTemp: false, max: 100 };
  }
  if (!st) {return;}
  if (st.light === 15) {
    if (isNum(report['16'])) {st.brightness = true;}
    if (isNum(report['17'])) {st.colorTemp = true;}
    // WHY: firmwares use either 0-100 or 0-1000; a value above 100 proves the wider scale.
    if ((isNum(report['16']) && report['16'] > 100) || (isNum(report['17']) && report['17'] > 100)) {
      st.max = 1000;
    }
  }
  device._fanLight = st;
  const map = mappingsFor(device);
  if (!Object.prototype.hasOwnProperty.call(device, 'dpMappings')) {
    Object.defineProperty(device, 'dpMappings', { value: { ...device.dpMappings }, writable: true, configurable: true });
  }
  if (st.light === 15) {device.dpMappings['9'] = { capability: null };}
  Object.assign(device.dpMappings, map);
  CapabilityMapCache.invalidate(device);

  const serialized = JSON.stringify(st);
  if (device._fanLightPersisted !== serialized) {
    device._fanLightPersisted = serialized;
    if (JSON.stringify(readStore(device, STORE) || null) !== serialized) {
      writeStore(device, STORE, { ...st });
    }
  }

  const registered = device._fanLightListeners || (device._fanLightListeners = new Set());
  for (const [dp, cfg] of Object.entries(map)) {
    const cap = cfg.capability;
    try {
      if (!device.hasCapability(cap)) {
        await device.addCapability(cap);
        await setOptions(device, cap, { title: TITLES[cap] });
      }
      if (!registered.has(cap)) {
        device.registerCapabilityListener(cap, async (value) => {
          await device._setDP(Number(dp), cfg.reverseTransform(value), { capability: cap, userAction: true });
        });
        registered.add(cap);
      }
    } catch (e) {
      device.log?.('[WIFI-FAN] light capability skipped:', cap, e && e.message);
    }
  }
}

function queueSync(device, dps) {
  const prev = device._fanLightQueue || Promise.resolve();
  const next = prev.then(() => sync(device, dps)).catch((e) => {
    device.log?.('[WIFI-FAN] light detection skipped:', e && e.message);
  });
  device._fanLightQueue = next;
  return next;
}

/**
 * Older versions added target_temperature to fans (DP2/DP16 misread as setpoints).
 * Capabilities are never removed: relabel that leftover slider and make it drive
 * the fan speed (DP3), like the main speed slider.
 */
async function migrateLegacySlider(device) {
  if (!device || typeof device.hasCapability !== 'function') {return;}
  if (device.hasCapability('dim')) {
    const cur = (typeof device.getCapabilityOptions === 'function' && device.getCapabilityOptions('dim')) || {};
    if (!cur.title) {await setOptions(device, 'dim', { title: { en: 'Fan speed', fr: 'Vitesse du ventilateur' } });}
  }
  if (!device.hasCapability('target_temperature')) {return;}
  const settings = (typeof device.getSettings === 'function' ? device.getSettings() : null) || {};
  if (Number(settings.packed_setpoint_dp) > 0) {return;}
  if (device._fanLegacySliderReady) {return;}
  device._fanLegacySliderReady = true;
  device.registerCapabilityListener('target_temperature', async (value) => {
    const n = Number(value);
    if (!Number.isFinite(n)) {throw new Error('Invalid fan speed');}
    const speed = device.dpMappings['3'];
    await device._setDP(3, speed.reverseTransform(clamp01(n / 100)), { capability: 'dim', userAction: true });
  });
  device._p3718OrphanSetpointAckReady = true;
  await setOptions(device, 'target_temperature', {
    title: { en: 'Fan speed (legacy slider)', fr: 'Vitesse du ventilateur (ancien curseur)' },
    units: '%', min: 0, max: 100, step: 1, decimals: 0,
  });
}

async function mirrorLegacySlider(device, dps) {
  if (!device._fanLegacySliderReady || !dps || dps['3'] === undefined) {return;}
  try {
    const v = device.dpMappings['3'].transform(dps['3']);
    if (typeof v === 'number' && Number.isFinite(v)) {
      await device.safeSetCapabilityValue('target_temperature', Math.round(clamp01(v) * 100));
    }
  } catch (_e) { /* soft */ }
}

module.exports = { STORE, lightDp, queueSync, migrateLegacySlider, mirrorLegacySlider };
