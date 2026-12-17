'use strict';

/**
 * P3634 / #767: single sleepy-battery verdict for every TX gate.
 *
 * WHY: the P3631 fix keyed only on hasCapability('measure_battery') &&
 * !mainsPowered. A battery device whose driver never added measure_battery
 * (or stripped it) was unprotected, and a mains device carrying a phantom
 * measure_battery with mainsPowered unset lost its magic-query. Explicit
 * signals already maintained elsewhere win, in this order:
 *   mains:   mainsPowered/_mainsPowered === true, powerType AC/DC/MAINS/USB,
 *            power_source setting mains/ac/usb, measured-power capability
 *            without any battery signal.
 *   battery: mainsPowered/_mainsPowered === false, powerType BATTERY,
 *            power_source setting battery, energy.batteries (device or
 *            driver manifest), measure_battery/alarm_battery capability.
 * forceActiveTuyaMode devices (TRV/thermostat/climate) are never sleepy.
 */

function _safe(fn, fallback) {
  try { return fn(); } catch (_e) { return fallback; }
}

function _setting(device, key) {
  return _safe(() => (typeof device.getSetting === 'function' ? device.getSetting(key) : null), null);
}

function _hasCap(device, cap) {
  return _safe(() => typeof device.hasCapability === 'function' && device.hasCapability(cap) === true, false);
}

function _batteries(device) {
  const own = _safe(() => device.getEnergy?.()?.batteries, null);
  if (Array.isArray(own) && own.length) { return own; }
  const manifest = _safe(() => device.driver?.manifest?.energy?.batteries, null);
  if (Array.isArray(manifest) && manifest.length) { return manifest; }
  return null;
}

function powerSignals(device) {
  if (!device || typeof device !== 'object') {
    return { mains: false, battery: false, forceActive: false, sleepyBattery: false };
  }
  const powerType = String(device.powerType || '').toUpperCase();
  const setting = String(_setting(device, 'power_source') || '').toLowerCase();
  const batteries = _batteries(device);
  const batteryCap = _hasCap(device, 'measure_battery') || _hasCap(device, 'alarm_battery');

  let mains = device.mainsPowered === true
    || device._mainsPowered === true
    || ['AC', 'DC', 'MAINS', 'USB'].includes(powerType)
    || ['mains', 'ac', 'usb'].includes(setting);
  const battery = device.mainsPowered === false
    || device._mainsPowered === false
    || powerType === 'BATTERY'
    || setting === 'battery'
    || !!batteries
    || batteryCap;

  // Measured power with no battery signal at all = mains hardware; a phantom
  // measure_battery on such a device must not disable its queries. When a
  // real battery signal coexists (batteries list / explicit false), battery
  // wins and this branch does not fire.
  if (!mains && !batteries && device.mainsPowered !== false && device._mainsPowered !== false
    && (_hasCap(device, 'measure_power') || _hasCap(device, 'meter_power'))) {
    mains = true;
  }

  const forceActive = device.forceActiveTuyaMode === true;
  return {
    mains,
    battery,
    forceActive,
    sleepyBattery: battery && !mains && !forceActive,
  };
}

function isSleepyBattery(device) {
  return powerSignals(device).sleepyBattery;
}

/**
 * Radio did-not-answer errors: aborting a TX cascade is right for all of
 * these, not only literal "timeout". Unsupported-attribute/cluster errors
 * deliberately do NOT match - the next payload shape may still work.
 */
const NO_ANSWER_RE = /timeout|timed?\s*out|no response|not responding|unreachable|route error|network[^.]{0,24}(fail|error)|delivery failed|no[_ ]ack|ack[^.]{0,16}(fail|timeout)|aps[^.]{0,16}(fail|timeout)|mac[^.]{0,16}(fail|timeout)|device[^.]{0,16}(offline|asleep|sleeping)|sleepy/i;

function isNoAnswerError(err) {
  if (!err) { return false; }
  const msg = String(err.message || err);
  if (/unsupported/i.test(msg) || err.status === 0x86 || err.status === 0x81) { return false; }
  return NO_ANSWER_RE.test(msg);
}

module.exports = { powerSignals, isSleepyBattery, isNoAnswerError };
