'use strict';

/**
 * Forum 140352 #2388/#2389/#2393: many WiFi ceiling fans use DP15 (light), DP16
 * (brightness), DP17 (color temperature), DP18/19/24 (HSV color) and DP8/DP4
 * (direction forward/reverse); older ones use DP9 for the light.
 * Sources:
 *  - make-all/tuya-local devices/ovlaim_ceiling_fan_light.yaml
 *  - make-all/tuya-local #999 (k-welker, Tuya Cloud data model)
 *  - Home Assistant community, neilbacon, Fanco ceiling fans & LocalTuya
 * Detection is based on reported DPs only; no product identifiers are assumed.
 */
const CapabilityMapCache = require('../utils/CapabilityMapCache');

const STORE = 'wifi_fan_light_profile';
const SPEED_STORE = 'wifi_fan_speed_profile';
const DIR_STORE = 'wifi_fan_direction_profile';

const DIR_DPS = Object.freeze([8, 4]);
const COLOR_DPS = Object.freeze([18, 19, 24]);
const WORK_MODE_DPS = Object.freeze([21, 18]);

const CCT_LADDERS = Object.freeze([
  ['cool', 'neutral', 'warm'],
  ['cold', 'white', 'warm'],
  ['cw', 'nw', 'ww'],
  ['white', 'mix', 'yellow'],
  ['cool_white', 'natural_white', 'warm_white'],
]);

const TITLES = {
  'onoff.light': { en: 'Light', fr: 'Lumi\u00e8re', nl: 'Licht', de: 'Licht' },
  'dim.light': { en: 'Light brightness', fr: 'Luminosit\u00e9', nl: 'Lichthelderheid', de: 'Lichthelligkeit' },
  'light_temperature': { en: 'Light color temperature', fr: 'Temp\u00e9rature de couleur', nl: 'Kleurtemperatuur', de: 'Farbtemperatur' },
  'onoff.reverse': { en: 'Reverse direction', fr: 'Sens invers\u00e9', nl: 'Omgekeerde richting', de: 'R\u00fcckw\u00e4rtslauf' },
  'light_hue': { en: 'Light color', fr: 'Couleur de la lumi\u00e8re', nl: 'Lichtkleur', de: 'Lichtfarbe' },
  'light_saturation': { en: 'Light saturation', fr: 'Saturation de la lumi\u00e8re', nl: 'Verzadiging', de: 'S\u00e4ttigung' },
};

const FAN_SPEED_TITLE = {
  en: 'Fan speed',
  fr: 'Vitesse du ventilateur',
  nl: 'Ventilatorsnelheid',
  de: 'L\u00fcftergeschwindigkeit',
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
function persistIfChanged(device, cacheField, storeKey, value) {
  const serialized = JSON.stringify(value);
  if (device[cacheField] === serialized) {return;}
  device[cacheField] = serialized;
  if (JSON.stringify(readStore(device, storeKey) || null) !== serialized) {
    writeStore(device, storeKey, { ...value });
  }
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
async function setCapValue(device, cap, value) {
  if (typeof device.safeSetCapabilityValue === 'function') {
    await device.safeSetCapabilityValue(cap, value);
  } else if (typeof device.setCapabilityValue === 'function') {
    await device.setCapabilityValue(cap, value);
  }
}
function ensureOwnDpMappings(device) {
  if (!Object.prototype.hasOwnProperty.call(device, 'dpMappings')) {
    Object.defineProperty(device, 'dpMappings', { value: { ...device.dpMappings }, writable: true, configurable: true });
  }
}

function isDirectionToken(v) {
  return typeof v === 'string' && /^(forward|reverse)$/i.test(v.trim());
}
function isFanModeToken(v) {
  return typeof v === 'string' && /^(normal|nature|natural|sleep|fresh|smart|breeze)$/i.test(v.trim());
}
function cctLadderFor(token) {
  if (typeof token !== 'string') {return null;}
  const t = token.trim().toLowerCase();
  return CCT_LADDERS.find((l) => l.includes(t)) || null;
}
function parseHsvHex(v) {
  if (typeof v !== 'string' || !/^[0-9a-f]{12}$/i.test(v)) {return null;}
  const h = parseInt(v.slice(0, 4), 16);
  const s = parseInt(v.slice(4, 8), 16);
  const val = parseInt(v.slice(8, 12), 16);
  if (h > 360 || s > 1000 || val > 1000) {return null;}
  return { h: h / 360, s: s / 1000, v: val / 1000 };
}
function hex4(n) {
  return Math.max(0, Math.round(n)).toString(16).padStart(4, '0');
}
function formatHsvHex(h01, s01, v01) {
  return hex4(clamp01(h01) * 360) + hex4(clamp01(s01) * 1000) + hex4(clamp01(v01) * 1000);
}
function hasCeilingFanSig(device, report) {
  if (isDirectionToken(report['8']) || isDirectionToken(report['4'])) {return true;}
  if (typeof report['15'] === 'boolean') {return true;}
  if (isFanModeToken(report['2'])) {return true;}
  if (device._fanLight && device._fanLight.light === 15) {return true;}
  return Boolean(device._fanDir && device._fanDir.dp);
}

function lightDp(device) {
  return device._fanLight && device._fanLight.light === 15 ? 15 : 9;
}

function speedRange(device) {
  if (!device) {return null;}
  if (!device._fanSpeedRange) {
    const saved = readStore(device, SPEED_STORE);
    if (saved && isNum(saved.min) && isNum(saved.max) && saved.max > saved.min) {
      device._fanSpeedRange = { min: saved.min, max: saved.max, asText: !!saved.asText };
    }
  }
  return device._fanSpeedRange || null;
}

function speedAsText(device) {
  const r = speedRange(device);
  return Boolean(r && r.asText);
}

function syncSpeedRange(device, report) {
  speedRange(device);
  if (!Object.prototype.hasOwnProperty.call(report, '3')) {return;}
  const raw = report['3'];
  if (raw === null || raw === undefined || typeof raw === 'boolean') {return;}
  if (typeof raw === 'string' && raw.trim() === '') {return;}
  const num = Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {return;}
  const asText = typeof raw === 'string';
  if (num > 6) {
    device._fanSpeedRange = { min: 0, max: 100, asText };
    persistIfChanged(device, '_fanSpeedPersisted', SPEED_STORE, device._fanSpeedRange);
  } else if (num >= 1 && num <= 6 && !(device._fanSpeedRange && device._fanSpeedRange.max > 6) && hasCeilingFanSig(device, report)) {
    device._fanSpeedRange = { min: 1, max: 6, asText };
    persistIfChanged(device, '_fanSpeedPersisted', SPEED_STORE, device._fanSpeedRange);
  }
}

async function ensureCapAndListener(device, cap, writer) {
  const registered = device._fanLightListeners || (device._fanLightListeners = new Set());
  if (!device.hasCapability(cap)) {
    await device.addCapability(cap);
    if (TITLES[cap]) {await setOptions(device, cap, { title: TITLES[cap] });}
  }
  if (!registered.has(cap)) {
    device.registerCapabilityListener(cap, writer);
    registered.add(cap);
  }
}

async function syncDirection(device, report) {
  if (!device._fanDir) {
    const saved = readStore(device, DIR_STORE);
    if (saved && DIR_DPS.includes(saved.dp)) {
      device._fanDir = { dp: saved.dp };
    }
  }
  for (const dp of DIR_DPS) {
    if (isDirectionToken(report[String(dp)])) {
      device._fanDir = { dp };
      break;
    }
  }
  if (!device._fanDir || !DIR_DPS.includes(device._fanDir.dp)) {return;}
  persistIfChanged(device, '_fanDirPersisted', DIR_STORE, { dp: device._fanDir.dp });
  const dp = device._fanDir.dp;
  const cfg = {
    capability: 'onoff.reverse',
    writable: true,
    transform: (v) => String(v || '').trim().toLowerCase() === 'reverse',
    reverseTransform: (v) => v ? 'reverse' : 'forward',
  };
  ensureOwnDpMappings(device);
  device.dpMappings[String(dp)] = cfg;
  CapabilityMapCache.invalidate(device);
  try {
    await ensureCapAndListener(device, 'onoff.reverse', async (value) => {
      await device._setDP(dp, cfg.reverseTransform(value), { capability: 'onoff.reverse', userAction: true });
    });
  } catch (e) {
    device.log?.('[WIFI-FAN] reverse capability skipped:', e && e.message);
  }
}

function loadSavedLight(device) {
  const saved = readStore(device, STORE);
  if (!saved || (saved.light !== 15 && saved.light !== 9)) {return null;}
  const st = {
    light: saved.light,
    brightness: !!saved.brightness,
    colorTemp: !!saved.colorTemp,
    max: saved.max === 1000 ? 1000 : 100,
  };
  if (Array.isArray(saved.cctLadder) && saved.cctLadder.length >= 2) {
    st.cctLadder = saved.cctLadder;
  }
  if (COLOR_DPS.includes(saved.colorDp)) {
    st.colorDp = saved.colorDp;
  }
  if (WORK_MODE_DPS.includes(saved.workModeDp)) {
    st.workModeDp = saved.workModeDp;
  }
  return st;
}

function detectDp15LightProps(st, report) {
  if (st.light !== 15) {return;}
  if (isNum(report['16'])) {st.brightness = true;}
  if (typeof report['17'] === 'string') {
    const ladder = cctLadderFor(report['17']);
    if (ladder) {
      st.colorTemp = true;
      st.cctLadder = ladder;
    }
  } else if (isNum(report['17'])) {
    st.colorTemp = true;
    delete st.cctLadder;
  }
  // WHY: firmwares use either 0-100 or 0-1000; a value above 100 proves the wider scale.
  if ((isNum(report['16']) && report['16'] > 100) || (isNum(report['17']) && report['17'] > 100)) {
    st.max = 1000;
  }
}

function detectLightFeatures(device, st, report) {
  let hsvParsed = null;
  detectDp15LightProps(st, report);
  for (const cdp of COLOR_DPS) {
    const parsed = parseHsvHex(report[String(cdp)]);
    if (parsed) {
      st.colorDp = cdp;
      hsvParsed = parsed;
      device._fanHsv = parsed;
      break;
    }
  }
  for (const wdp of WORK_MODE_DPS) {
    const wv = report[String(wdp)];
    if (wdp !== st.colorDp && typeof wv === 'string' && /^(white|colour)$/i.test(wv.trim())) {
      st.workModeDp = wdp;
      break;
    }
  }
  return hsvParsed;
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
    if (Array.isArray(st.cctLadder) && st.cctLadder.length >= 2) {
      const ladder = st.cctLadder;
      map['17'] = {
        capability: 'light_temperature', writable: true,
        transform: (v) => {
          const idx = ladder.indexOf(String(v || '').trim().toLowerCase());
          return idx < 0 ? undefined : idx / (ladder.length - 1);
        },
        reverseTransform: (v) => {
          const idx = Math.max(0, Math.min(ladder.length - 1, Math.round(clamp01(v) * (ladder.length - 1))));
          return ladder[idx];
        },
      };
    } else {
      // Tuya temp_value: 0 = warm .. max = cold. Homey: 0 = cold .. 1 = warm.
      map['17'] = {
        capability: 'light_temperature', writable: true,
        transform: (v) => isNum(v) ? 1 - clamp01(v / device._fanLight.max) : undefined,
        reverseTransform: (v) => Math.round((1 - clamp01(v)) * device._fanLight.max),
      };
    }
  }
  return map;
}

function resolveColorV(device, prev) {
  const dim = typeof device.getCapabilityValue === 'function' ? device.getCapabilityValue('dim.light') : null;
  if (isNum(dim)) {return clamp01(dim);}
  return isNum(prev.v) && prev.v > 0 ? clamp01(prev.v) : 1;
}

async function syncColor(device, st, hsvParsed) {
  if (!st.colorDp) {return;}
  const colorDp = st.colorDp;
  for (const cap of ['light_hue', 'light_saturation']) {
    try {
      await ensureCapAndListener(device, cap, async (value) => {
        const prev = device._fanHsv || { h: 0, s: 1, v: 1 };
        const next = {
          h: cap === 'light_hue' ? clamp01(value) : prev.h,
          s: cap === 'light_saturation' ? clamp01(value) : prev.s,
          v: resolveColorV(device, prev),
        };
        device._fanHsv = next;
        if (st.workModeDp) {
          await device._setDP(st.workModeDp, 'colour', { capability: cap, userAction: true });
        }
        await device._setDP(colorDp, formatHsvHex(next.h, next.s, next.v), { capability: cap, userAction: true });
      });
    } catch (e) {
      device.log?.('[WIFI-FAN] color capability skipped:', cap, e && e.message);
    }
  }
  if (hsvParsed) {
    try {
      await setCapValue(device, 'light_hue', hsvParsed.h);
      await setCapValue(device, 'light_saturation', hsvParsed.s);
    } catch (_e) { /* soft */ }
  }
}

function resolveLightState(device, report) {
  let st = device._fanLight || loadSavedLight(device);
  const legacyLight = typeof report['9'] === 'boolean';
  if (typeof report['15'] === 'boolean' && !legacyLight && (!st || st.light === 15)) {
    if (!st) {st = { light: 15, brightness: false, colorTemp: false, max: 100 };}
  } else if (!st && legacyLight) {
    st = { light: 9, brightness: false, colorTemp: false, max: 100 };
  }
  return st;
}

async function applyLightState(device, st, report) {
  const hsvParsed = detectLightFeatures(device, st, report);
  device._fanLight = st;
  const map = mappingsFor(device);
  ensureOwnDpMappings(device);
  if (st.light === 15) {device.dpMappings['9'] = { capability: null };}
  Object.assign(device.dpMappings, map);
  CapabilityMapCache.invalidate(device);
  persistIfChanged(device, '_fanLightPersisted', STORE, st);
  for (const [dp, cfg] of Object.entries(map)) {
    const cap = cfg.capability;
    try {
      await ensureCapAndListener(device, cap, async (value) => {
        await device._setDP(Number(dp), cfg.reverseTransform(value), { capability: cap, userAction: true });
      });
    } catch (e) {
      device.log?.('[WIFI-FAN] light capability skipped:', cap, e && e.message);
    }
  }
  await syncColor(device, st, hsvParsed);
}

async function sync(device, dps) {
  if (device._destroyed) {return;}
  try {
    await syncProfile(device, dps);
  } finally {
    await syncTitles(device);
  }
}

async function syncProfile(device, dps) {
  const report = dps && typeof dps === 'object' ? dps : {};
  const st = resolveLightState(device, report);
  if (st) {
    await applyLightState(device, st, report);
  }
  await syncDirection(device, report);
  syncSpeedRange(device, report);
}

function queueSync(device, dps) {
  const prev = device._fanLightQueue || Promise.resolve();
  const next = prev.then(() => sync(device, dps)).catch((e) => {
    device.log?.('[WIFI-FAN] light detection skipped:', e && e.message);
  });
  device._fanLightQueue = next;
  return next;
}

// Forum 140352 #2396-#2398 (@Seba): labels must also reach already-paired fans.
// Tuya Local (ovlaim_ceiling_fan_light.yaml) and LocalTuya (Fanco setup) expose the
// fan and its light as separate entities. Homey does not generate Flow cards for sub-capabilities.
const ALL_TITLES = {
  onoff: { en: 'Fan', fr: 'Ventilateur', nl: 'Ventilator', de: 'Ventilator' },
  dim: FAN_SPEED_TITLE,
  ...TITLES,
};
const GENERIC_TITLES = new Set([
  'turned on', 'turned off', 'turn on', 'on', 'off', 'on/off',
  'eingeschaltet', 'ausgeschaltet', 'ein', 'an', 'aus', 'allumé', 'allumée', 'éteint',
  'ingeschakeld', 'uitgeschakeld', 'aan', 'uit', 'encendido',
  'dim level', 'dimmlevel', 'dimmniveau', 'dimniveau',
  'niveau de luminosité', 'niveau de variation', 'luminosité', 'nivel de intensidad',
]);

function normalizedTitle(t) {
  if (t && typeof t === 'object') {t = t.en || Object.values(t)[0];}
  return typeof t === 'string' ? t.trim().toLowerCase() : '';
}
function languageOf(device) {
  try {
    const i18n = device.homey && device.homey.i18n;
    const lang = i18n && (typeof i18n.getLanguage === 'function' ? i18n.getLanguage() : i18n.language);
    return typeof lang === 'string' ? lang.toLowerCase().split(/[-_]/)[0] : 'en';
  } catch (_e) { return 'en'; }
}
function isGenericTitle(cap, title, wanted) {
  if (!title) {return true;}
  const n = normalizedTitle(title);
  if (!n || n === cap.toLowerCase()) {return true;}
  if (GENERIC_TITLES.has(n)) {
    // A generic "Luminosité" is already the French light-brightness label.
    return !Object.values(wanted).some((v) => v.toLowerCase() === n);
  }
  return Object.values(wanted).some((v) => v.toLowerCase() === n);
}

async function syncTitles(device) {
  if (!device || device._destroyed || typeof device.hasCapability !== 'function'
      || typeof device.setCapabilityOptions !== 'function') {return;}
  const attempts = device._fanTitleAttempts || (device._fanTitleAttempts = new Map());
  const custom = readStore(device, 'p3570_cap_titles') || {};
  const lang = languageOf(device);
  for (const [cap, defaults] of Object.entries(ALL_TITLES)) {
    if (!device.hasCapability(cap)) {continue;}
    try {
      const cur = (typeof device.getCapabilityOptions === 'function' && device.getCapabilityOptions(cap)) || {};
      const override = custom && custom[cap];
      let wanted = { ...defaults };
      let localized = wanted[lang] || wanted.en;
      if (override && typeof override.text === 'string' && override.text.trim()) {
        wanted = { en: override.text };
        if (lang !== 'en') {wanted[lang] = override.text;}
        localized = override.text;
      } else if (!isGenericTitle(cap, cur.title, wanted)) {
        continue;
      }
      // Homey may return only the title in the user's language.
      if (typeof cur.title === 'string' && (cur.title === localized || cur.title === wanted.en)) {continue;}
      if (cur.title && typeof cur.title === 'object' && cur.title.en === wanted.en
          && (lang === 'en' || cur.title[lang] === localized)) {continue;}
      // WHY: setCapabilityOptions rebuilds Flow cards; bound retries if Homey does not persist a label.
      const count = attempts.get(cap) || 0;
      if (count >= 3) {continue;}
      attempts.set(cap, count + 1);
      try {
        await device.setCapabilityOptions(cap, { ...cur, title: wanted });
      } catch (_e) {
        const latest = (typeof device.getCapabilityOptions === 'function' && device.getCapabilityOptions(cap)) || cur;
        await device.setCapabilityOptions(cap, { ...latest, title: localized });
      }
    } catch (e) {
      device.log?.('[WIFI-FAN] capability title skipped:', cap, e && e.message);
    }
  }
}

async function setLightFromFlow(device, value) {
  if (!device || device._destroyed) {throw new Error('Fan is not available');}
  await queueSync(device, null);
  if (!device.hasCapability?.('onoff.light')) {
    throw new Error('No light detected on this fan');
  }
  let dp = lightDp(device);
  const stored = Number(readStore(device, 'fan_light_switch_dp'));
  if (!loadSavedLight(device) && [9, 15, 20].includes(stored)) {dp = stored;}
  const on = !!value;
  const result = await device._setDP(dp, on, { capability: 'onoff.light', userAction: true });
  if (result === false) {throw new Error('The fan light command could not be sent');}
  try { await setCapValue(device, 'onoff.light', on); } catch (e) {
    device.log?.('[WIFI-FAN] light state update skipped:', e && e.message);
  }
  return true;
}

function registerLightFlowCards(driver) {
  for (const [id, value] of [['wifi_fan_light_on', true], ['wifi_fan_light_off', false]]) {
    try {
      const card = driver.homey?.flow?.getActionCard(id);
      if (card) {
        card.registerRunListener(async (args) => setLightFromFlow(args && args.device, value));
      }
    } catch (e) {
      driver.log?.('[WIFI-FAN-DRV] light flow registration failed:', id, e && e.message);
    }
  }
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
    if (!cur.title) {await setOptions(device, 'dim', { title: FAN_SPEED_TITLE });}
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

module.exports = {
  STORE,
  SPEED_STORE,
  DIR_STORE,
  lightDp,
  speedRange,
  speedAsText,
  queueSync,
  migrateLegacySlider,
  mirrorLegacySlider,
  syncTitles,
  setLightFromFlow,
  registerLightFlowCards,
};
