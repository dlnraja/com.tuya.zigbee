'use strict';

/**
 * P2306 / P2351 / P2373 / P2480 / P2481 / P2482 - Soft-fail ManagerDrivers.getDriver for foreign driver IDs.
 *
 * WHY: Homey flow serializer embeds tokens from other apps / classes:
 *   - Hue `ZG9101SAC_HP` (Gmail crash 9.0.730 / 9.0.743)
 *   - `homey:virtualdriverzigbee:driver` (9.0.677)
 *   - Homey device **class** names as driver IDs: `light` (Gmail crash 9.0.746),
 *     `motionsensor` (Gmail crash 9.0.891 / 9.0.895 Homey Pro 2026 -> process kill)
 *
 * HOW: wrap getDriver (+ _getDriverManifest) to return null instead of throw.
 * P2481: **preempt** known-bad IDs before calling Homey (Gmail 9.0.891 still threw
 * from inside safeGetDriver when only catch-path soft-fail was active; 9.0.895
 * hit unpatched _getDriverManifest -> Invalid Driver ID).
 * P2482: never preempt **our own** driver folder IDs that collide with Homey class
 * names (`pirsensor`, `siren`, `doorbell`) - else legitimate getDriver soft-fails.
 * Install early after Homey require AND again on live this.homey.drivers in onInit.
 *
 * Track: BOTH (crash reliability).
 */

/** Homey SDK device classes sometimes leak into serializer as "driver IDs". */
const HOMEY_DEVICE_CLASSES = new Set([
  'light', 'socket', 'sensor', 'button', 'thermostat', 'lock', 'fan',
  'heater', 'kettle', 'coffeemachine', 'garagedoor', 'windowcoverings',
  'curtain', 'blinds', 'amplifier', 'tv', 'speaker', 'other', 'homealarm',
  'doorbell', 'sunshade', 'vacuumcleaner', 'dishwasher', 'washer', 'dryer',
  'stove', 'bicycle', 'scooter', 'remote', 'camera', 'gamesconsole',
  'airpurifier', 'humidifier', 'diffuser', 'cooktop', 'oven', 'fridge',
  // WHY(P2480/P2481): Homey Pro 2026 serializer used legacy class as driver ID
  'motionsensor', 'lightsensor', 'smokedetector', 'smokealarm', 'co2sensor',
  'humiditysensor', 'temperaturesensor', 'watersensor', 'contactsensor',
  'vibrationsensor', 'pirsensor', 'airquality', 'motionsensorzigbee',
  'watersensor', 'leaksensor', 'doorsensor', 'windowsensor', 'occupancysensor',
]);

/** Lazy set of our driver folder IDs (lowercase). P2482 Contre quoi. */
let _ownDriverIds = null;

function getOwnDriverIds() {
  if (_ownDriverIds) {return _ownDriverIds;}
  _ownDriverIds = new Set();
  try {
    const fs = require('fs');
    const path = require('path');
    const driversDir = path.join(__dirname, '..', '..', 'drivers');
    for (const name of fs.readdirSync(driversDir)) {
      try {
        if (fs.statSync(path.join(driversDir, name)).isDirectory()) {
          _ownDriverIds.add(String(name).toLowerCase());
        }
      } catch (_) { /* skip */ }
    }
  } catch (_) {
    // Minimal fallback if drivers/ unreadable under Homey bundle edge cases
    ['pirsensor', 'siren', 'doorbell', 'plug', 'smartplug', 'fingerbot',
      'soilsensor', 'humidifier', 'doorwindowsensor'].forEach((id) => _ownDriverIds.add(id));
  }
  return _ownDriverIds;
}

function isForeignDriverId(driverId) {
  const id = String(driverId || '');
  const idLower = id.toLowerCase();
  // WHY(P2482): own driver IDs win over Homey class name collisions
  if (getOwnDriverIds().has(idLower)) {return false;}
  return (
    /virtualdriverzigbee/i.test(id)
    || /homey:virtual/i.test(id)
    || /homey:/i.test(id)
    || /^ZG\d/i.test(id)
    || /^LCT\d/i.test(id)
    || /^LLC\d/i.test(id)
    || /^SML\d/i.test(id)
    || HOMEY_DEVICE_CLASSES.has(idLower)
  );
}

function shouldSoftFail(driverId, err) {
  const msg = String((err && err.message) || err || '');
  return (
    // WHY(P2480): Homey throws BOTH forms during HomeySerializer.parse
    /Invalid Driver ID/i.test(msg)
    || /Driver Not Initialized/i.test(msg)
    || isForeignDriverId(driverId)
  );
}

function softLog(logFn, ctx, line) {
  try {
    (logFn || ctx?.error || ctx?.log || console.error).call(ctx, line);
  } catch (_) { /* noop */ }
}

/**
 * P3568 (Gmail crash 9.0.1693, Homey Pro mini 2025): "Cannot read properties of null (reading 'getDeviceById')
 * at Object.fromJSON (homey-apps-sdk-v3/lib/SDK.js) <- HomeySerializer.parse <- HomeyClient._onMessage".
 * WHY: the SDK Device reviver dereferences the getDriver() result. Returning null (P2351/P2481 soft-fail) only
 * turned the old "Invalid Driver ID" crash into a TypeError inside the same IPC parse -> process crash again.
 * Inside the serializer we now hand back an inert stub driver: getDeviceById() retries the real driver (it may
 * finish initialising later) and otherwise yields null, so the message resolves to "no device" instead of
 * killing the app. Every other caller still gets null (unchanged contract, P2351/P2481 tests).
 */
function isSerializerCall() {
  try {
    const stack = String(new Error().stack || '');
    return /homey-serializer|HomeySerializer|fromJSON/.test(stack);
  } catch (_) { return false; }
}

function makeStubDriver(driverId, origGet, foreign) {
  const stub = {
    id: String(driverId || ''),
    __p3568StubDriver: true,
    getDeviceById(deviceId) {
      if (!foreign && typeof origGet === 'function') {
        try {
          const real = origGet(driverId);
          if (real && real !== stub && typeof real.getDeviceById === 'function') {
            return real.getDeviceById(deviceId);
          }
        } catch (_) { /* still not available */ }
      }
      return null;
    },
    getDevice() { return null; },
    getDevices() { return []; },
    ready() { return Promise.resolve(); },
  };
  return stub;
}

function softFailValue(driverId, origGet, foreign) {
  return isSerializerCall() ? makeStubDriver(driverId, origGet, foreign) : null;
}

function installSafeGetDriver(target, logFn, opts = {}) {
  if (!target || typeof target.getDriver !== 'function') {return false;}
  if (target.__p2351SafeGetDriver && !opts.force) {return true;}

  const origGet = (target.__p2351OrigGetDriver || target.getDriver).bind(target);
  target.__p2351OrigGetDriver = origGet;

  target.getDriver = function safeGetDriver(driverId) {
    // WHY(P2481): never call Homey for known-bad IDs - catch-path alone still
    // crashed Homey Pro 2026 when message form differed / patch race.
    if (isForeignDriverId(driverId)) {
      softLog(logFn, this, `[P2481] getDriver preempt soft-fail: ${driverId}`);
      return softFailValue(driverId, origGet, true);
    }
    try {
      return origGet(driverId);
    } catch (err) {
      if (shouldSoftFail(driverId, err)) {
        softLog(logFn, this, `[P2351/P2373] getDriver soft-fail: ${driverId} (${err && err.message})`);
        return softFailValue(driverId, origGet, false);
      }
      throw err;
    }
  };

  if (typeof target._getDriverManifest === 'function') {
    const origManifest = (target.__p2351OrigManifest || target._getDriverManifest).bind(target);
    target.__p2351OrigManifest = origManifest;
    target._getDriverManifest = function safeGetDriverManifest(driverId) {
      if (isForeignDriverId(driverId)) {
        softLog(logFn, this, `[P2481] _getDriverManifest preempt soft-fail: ${driverId}`);
        return null;
      }
      try {
        return origManifest(driverId);
      } catch (err) {
        if (shouldSoftFail(driverId, err)) {
          softLog(logFn, this, `[P2351/P2373] _getDriverManifest soft-fail: ${driverId}`);
          return null;
        }
        throw err;
      }
    };
  }

  target.__p2351SafeGetDriver = true;
  return true;
}

function installFromHomeyModule() {
  try {
    const Homey = require('homey');
    const candidates = [
      Homey?.ManagerDrivers?.prototype,
      Homey?.managers?.drivers,
      Homey?.Driver?.prototype && Homey?.ManagerDrivers,
    ].filter(Boolean);
    let ok = false;
    for (const c of candidates) {
      if (installSafeGetDriver(c, null, { force: false })) {ok = true;}
    }
    return ok;
  } catch (_) { /* best-effort */ }
  return false;
}

module.exports = {
  installSafeGetDriver,
  installFromHomeyModule,
  shouldSoftFail,
  isForeignDriverId,
  getOwnDriverIds,
  HOMEY_DEVICE_CLASSES,
  isSerializerCall,
  makeStubDriver,
};
