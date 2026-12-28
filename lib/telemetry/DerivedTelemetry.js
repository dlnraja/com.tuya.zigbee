'use strict';

/**
 * P3464 / t1102u - derived telemetry: values CALCULATED from real measurements only.
 *
 * WHY: users asked for "missing" capabilities (dew point on a temp+humidity sensor,
 * how long a radar has seen somebody). These are computed from the device's own
 * measured reports, never invented, and are always stamped origin=calculated through
 * DataProvenance, so the tile title reads "Dew point . f calculated" and never looks
 * like a sensor reading. Nothing is added when a real input is missing:
 *   - no humidity or no temperature -> no dew point (TS020C has no thermometer: nothing);
 *   - an estimated/calculated/predicted input never feeds a calculation;
 *   - presence duration only for the exact HOBEIAN + ZG-204ZK couple.
 *
 * Dew point: Magnus formula with Alduchov & Eskridge (1996) coefficients
 *   (J. Appl. Meteor. 35, 601-609): b = 17.625, c = 243.04 C, valid -40..50 C,
 *   error < 0.4 C for 1..100 %RH. Same formula as HA's "thermal_comfort" and
 *   "dew_point" template integrations.
 *
 * CPU/memory: in-memory pair of the last real T/RH per device, no store writes, no timer
 * for climate; one 60 s interval per radar only while presence is on, cleared on clear
 * and on destroy.
 *
 * Gate: app setting "derived_estimates" (settings page toggle).
 */

const DEW_CAP = 'measure_temperature.dew_point';
const DURATION_CAP = 'measure_presence_duration';
const SETTING_KEY = 'derived_estimates';
// WHY: master (9.x smart/dynamic) on by default; stable/bastien keep it opt-in.
const DEFAULT_ENABLED = false;
const PAIR_MAX_GAP_MS = 30 * 60 * 1000;
const DEW_MIN_STEP = 0.1;
const DURATION_TICK_MS = 60 * 1000;
const DURATION_MAX_MIN = 1440;

// WHY: soil sensors report soil moisture in measure_humidity (dew point would be nonsense);
// generic / DIY / universal drivers have no proven meaning for either input.
const CLIMATE_DRIVER_DENY = /soil|diy|generic|universal|bulb/i;

const DEW_TITLE = {
  en: 'Dew point', fr: 'Point de rosée', nl: 'Dauwpunt', de: 'Taupunkt',
  it: 'Punto di rugiada', es: 'Punto de rocío', sv: 'Daggpunkt', no: 'Duggpunkt', da: 'Dugpunkt',
};

/** Magnus dew point in C (1 decimal), or null outside the validity range. */
function dewPoint(tempC, rh) {
  const t = Number(tempC);
  const h = Number(rh);
  if (!Number.isFinite(t) || !Number.isFinite(h)) {return null;}
  if (t < -40 || t > 60 || h <= 0 || h > 100) {return null;}
  const b = 17.625;
  const c = 243.04;
  const g = Math.log(h / 100) + (b * t) / (c + t);
  const td = (c * g) / (b - g);
  if (!Number.isFinite(td)) {return null;}
  return Math.round(Math.min(td, t) * 10) / 10;
}

function isEnabled(device) {
  try {
    const v = device && device.homey && device.homey.settings && device.homey.settings.get(SETTING_KEY);
    if (v === true) {return true;}
    if (v === false) {return false;}
  } catch (_e) { /* default */ }
  return DEFAULT_ENABLED;
}

function has(device, cap) {
  try { return typeof device.hasCapability === 'function' && device.hasCapability(cap); } catch (_e) { return false; }
}

function isDestroyed(device) {
  return !device || device._destroyed === true || device.__deleted === true;
}

/**
 * Feed one REAL (measured) sample. Returns the calculated dew point written, or null.
 * @param {object} device Homey device
 * @param {string} capability exact capability id (sub-capabilities are ignored)
 * @param {*} value calibrated value as committed to Homey
 * @param {(cap:string, value:number, origin:string, reason:string)=>Promise<any>} write
 */
async function onMeasuredClimate(device, capability, value, write, now = Date.now()) {
  if (capability !== 'measure_temperature' && capability !== 'measure_humidity') {return null;}
  if (!isEnabled(device) || isDestroyed(device)) {return null;}
  if (!has(device, 'measure_temperature') || !has(device, 'measure_humidity')) {return null;}
  try { if (CLIMATE_DRIVER_DENY.test(String((device.driver && device.driver.id) || ''))) {return null;} } catch (_e) { return null; }
  const v = Number(value);
  if (!Number.isFinite(v)) {return null;}
  const st = device.__p3464Climate || (device.__p3464Climate = { t: null, tAt: 0, h: null, hAt: 0 });
  if (capability === 'measure_temperature') { st.t = v; st.tAt = now; } else { st.h = v; st.hAt = now; }
  if (st.t === null || st.h === null) {return null;}
  // WHY: a fresh temperature with a humidity from hours ago gives a wrong dew point.
  if (Math.abs(st.tAt - st.hAt) > PAIR_MAX_GAP_MS) {return null;}
  const td = dewPoint(st.t, st.h);
  if (td === null) {return null;}
  // WHY(forum #2392): repair dew point tiles created without a unit, even when the value is unchanged.
  if (has(device, DEW_CAP) && typeof device.getCapabilityOptions === 'function') {
    try {
      const opts = device.getCapabilityOptions(DEW_CAP) || {};
      const units = opts.units;
      if (!units || (typeof units === 'string' && !units.replace(/[\s\u2248\u0192\u2192]/g, ''))) {
        await require('./DataProvenance').applyProvenanceUx(device, DEW_CAP, 'calculated', null);
      }
    } catch (_e) { /* unit is cosmetic */ }
  }
  // WHY: compare with the committed tile value (not a private copy) so a write the
  // anti-flood layer dropped is retried on the next real sample.
  let cur = null;
  try { cur = has(device, DEW_CAP) ? device.getCapabilityValue(DEW_CAP) : null; } catch (_e) { cur = null; }
  if (typeof cur === 'number' && Math.abs(td - cur) < DEW_MIN_STEP) {return null;}
  if (!has(device, DEW_CAP)) {
    if (typeof device.addCapability !== 'function') {return null;}
    try { await device.addCapability(DEW_CAP); } catch (_e) { return null; }
    try {
      if (typeof device.setCapabilityOptions === 'function') {
        await device.setCapabilityOptions(DEW_CAP, { title: { ...DEW_TITLE }, decimals: 1, units: '\u00b0C' });
      }
    } catch (_e) { /* title is cosmetic */ }
  }
  await write(DEW_CAP, td, 'calculated', 'dew-point-magnus');
  return td;
}

function presenceCapOf(device) {
  return has(device, 'alarm_human') ? 'alarm_human' : 'alarm_motion';
}

function presenceGate(device) {
  if (!isEnabled(device) || isDestroyed(device)) {return false;}
  try {
    if (String((device.driver && device.driver.id) || '') !== 'presence_sensor_radar') {return false;}
    return typeof device._isExactZg204ZkCouple === 'function' && device._isExactZg204ZkCouple() === true;
  } catch (_e) { return false; }
}

function stopDuration(device) {
  const st = device && device.__p3464Presence;
  if (!st || !st.timer) {return;}
  try {
    const clear = device.homey && typeof device.homey.clearInterval === 'function'
      ? device.homey.clearInterval.bind(device.homey) : clearInterval;
    clear(st.timer);
  } catch (_e) { /* soft */ }
  st.timer = null;
}

/**
 * Feed one REAL presence edge (alarm_human, or alarm_motion when the device has no
 * alarm_human). Starts / ends the presence session and keeps measure_presence_duration
 * (minutes, calculated) up to date once a minute while somebody is present.
 */
async function onMeasuredPresence(device, capability, value, write, now = Date.now()) {
  if (typeof value !== 'boolean') {return null;}
  if (capability !== presenceCapOf(device)) {return null;}
  if (!presenceGate(device)) {return null;}
  const st = device.__p3464Presence || (device.__p3464Presence = { since: null, timer: null, last: null });
  if (!has(device, DURATION_CAP)) {
    if (typeof device.addCapability !== 'function') {return null;}
    try { await device.addCapability(DURATION_CAP); } catch (_e) { return null; }
  }
  const push = async (minutes) => {
    let cur = null;
    try { cur = device.getCapabilityValue(DURATION_CAP); } catch (_e) { cur = null; }
    if (cur === minutes) {return;}
    st.last = minutes;
    await write(DURATION_CAP, minutes, 'calculated', 'presence-session');
  };
  if (value === true) {
    if (st.since === null) {st.since = now;}
    await push(Math.min(DURATION_MAX_MIN, Math.floor((now - st.since) / 60000)));
    if (!st.timer) {
      const setI = device.homey && typeof device.homey.setInterval === 'function'
        ? device.homey.setInterval.bind(device.homey) : setInterval;
      st.timer = setI(() => {
        if (isDestroyed(device) || st.since === null) { stopDuration(device); return; }
        const m = Math.min(DURATION_MAX_MIN, Math.floor((Date.now() - st.since) / 60000));
        push(m).catch(() => {});
      }, DURATION_TICK_MS);
      if (st.timer && typeof st.timer.unref === 'function') {st.timer.unref();}
    }
    return st.last;
  }
  st.since = null;
  stopDuration(device);
  await push(0);
  return 0;
}

function destroy(device) {
  stopDuration(device);
  if (device) { device.__p3464Climate = null; }
}

module.exports = {
  dewPoint, onMeasuredClimate, onMeasuredPresence, destroy, isEnabled,
  DEW_CAP, DURATION_CAP, SETTING_KEY, DEFAULT_ENABLED, PAIR_MAX_GAP_MS, CLIMATE_DRIVER_DENY,
};
