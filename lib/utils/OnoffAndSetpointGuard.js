'use strict';

/**
 * P3384 / Tuya Cloud 21313:
 *  - #2820 "Missing Capability Listener: onoff": register an onoff listener
 *    when the capability is present, even if the DP map was late or empty.
 *  - #2763 thermostat exposing ambient only: when a known setpoint DP is
 *    seen, add target_temperature additively (never remove ambient).
 *
 * Known setpoint DPs are the documented Tuya thermostat set DPs, not ambient.
 * Source: common Tuya thermostat profiles (DP 2 / 16 / 24 family) plus
 * Moes ZHT-S01 DP 111 (Z2M herdsman moes.ts, model ZHT-S01).
 */

const SETPOINT_DPS = Object.freeze([2, 16, 111]);
const AMBIENT_DPS = Object.freeze([3, 24, 117]);

function isSetpointDp(dp) {
  const n = Number(dp);
  return SETPOINT_DPS.includes(n);
}

function isAmbientDp(dp) {
  const n = Number(dp);
  return AMBIENT_DPS.includes(n);
}

/**
 * Register the onoff listener once. The setFn receives the boolean the user
 * asked for. Returns true when a listener was installed this call.
 */
function ensureOnoffListener(device, setFn) {
  if (!device || typeof device.hasCapability !== 'function') {return false;}
  if (!device.hasCapability('onoff')) {return false;}
  if (device._p3384OnoffListenerReady) {return false;}
  if (typeof device.registerCapabilityListener !== 'function') {return false;}
  const writer = typeof setFn === 'function' ? setFn : async () => {};
  device.registerCapabilityListener('onoff', async (value) => writer(!!value));
  device._p3384OnoffListenerReady = true;
  return true;
}


const NON_SETPOINT_CLASSES = Object.freeze(['fan', 'light', 'socket', 'curtain', 'camera', 'lock', 'doorbell', 'vacuumcleaner', 'remote', 'garagedoor', 'speaker']);

/**
 * P3714 (forum #2385, diag 40dbe834): fan DP 2 is preset_mode ("normal") and
 * DP 16 is light brightness, not a thermostat setpoint. Do not add
 * target_temperature on non-climate WiFi drivers.
 * Source: tuya-local calibo_smart_ceiling_fan.yaml (DP2 preset, DP16 brightness).
 */
function isNonSetpointDriver(device) {
  const driver = device && device.driver;
  const id = String((driver && (driver.id || (driver.manifest && driver.manifest.id))) || '').toLowerCase();
  const cls = String((driver && ((driver.manifest && driver.manifest.class) || driver.class)) || '').toLowerCase();
  if (NON_SETPOINT_CLASSES.includes(cls)) {return true;}
  if (id === 'wifi_fan' || id === 'wifi_ewelink_fan' || id.startsWith('wifi_fan')) {return true;}
  return false;
}

async function ensureSetpointCapability(device, dp, options) {
  if (!device || !isSetpointDp(dp)) {return { added: false, reason: 'not-setpoint-dp' };}
  if (isNonSetpointDriver(device)) {return { added: false, reason: 'non-setpoint-driver' };}
  if (device._p3714SetpointListenerReady) {return { added: false, reason: 'listener-ready' };}
  if (typeof device.hasCapability === 'function' && device.hasCapability('target_temperature')) {
    return { added: false, reason: 'already-present' };
  }
  if (typeof device.addCapability !== 'function') {return { added: false, reason: 'no-add' };}
  await device.addCapability('target_temperature');
  if (options && typeof options.onAdded === 'function') {
    await options.onAdded(device);
  }
  device._p3714SetpointListenerReady = true;
  return { added: true, reason: 'added' };
}

/**
 * P3718 (forum #2385): devices paired before P3714 may already carry an orphan
 * target_temperature capability (added from fan DP2/DP16 misread as setpoint).
 * Capabilities are never removed, so register an acknowledgement listener:
 * touching the tile then succeeds as a no-op instead of Homey raising
 * "Missing Capability Listener: target_temperature". No DP is written.
 */
function ensureOrphanSetpointAckListener(device) {
  if (!device || typeof device.hasCapability !== 'function') {return false;}
  if (!device.hasCapability('target_temperature')) {return false;}
  if (device._p3718OrphanSetpointAckReady) {return false;}
  if (typeof device.registerCapabilityListener !== 'function') {return false;}
  device.registerCapabilityListener('target_temperature', async (value) => {
    if (typeof device.log === 'function') {
      device.log(`[P3718] orphan target_temperature acknowledged (${value}); no setpoint DP on this driver`);
    }
    return value;
  });
  device._p3718OrphanSetpointAckReady = true;
  return true;
}

module.exports = {
  SETPOINT_DPS,
  AMBIENT_DPS,
  isSetpointDp,
  isAmbientDp,
  ensureOnoffListener,
  ensureSetpointCapability,
  ensureOrphanSetpointAckListener,
  isNonSetpointDriver,
};
