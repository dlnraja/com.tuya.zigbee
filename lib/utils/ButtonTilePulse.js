'use strict';

/**
 * P3576 - Button tile pulse, extracted from ensureGangUiCapabilities.js.
 *
 * WHY: HomeyButtonUiCharter needed pulseButtonCapability() and lazily required
 * ensureGangUiCapabilities, which itself lazily required HomeyButtonUiCharter:
 * a require() cycle (lib/utils SCC of 2). This leaf module has no lib deps
 * except safe-timers, so both callers depend on it and the cycle is gone.
 * ensureGangUiCapabilities still re-exports the same function (back-compat).
 */

/**
 * Pulse Homey button.N maintenance tile so physical press is visible in UI.
 */
function pulseButtonCapability(device, gang = 1, ms = 500) {
  if (!device || typeof device.hasCapability !== 'function') {return false;}
  const caps = [];
  if (device.hasCapability(`button.${gang}`)) {caps.push(`button.${gang}`);}
  if (gang === 1 && device.hasCapability('button')) {caps.push('button');}
  if (caps.length === 0) {return false;}
  const set = typeof device.safeSetCapabilityValue === 'function'
    ? (c, v) => device.safeSetCapabilityValue(c, v)
    : typeof device.setCapabilityValue === 'function'
      ? (c, v) => device.setCapabilityValue(c, v)
      : null;
  if (!set) {return false;}
  for (const cap of caps) {
    Promise.resolve(set(cap, true)).catch(() => {});
  }
  // WHY: always safeSetTimeout - bare setTimeout fails TITAN CI (Homey destroy races)
  try {
    const { safeSetTimeout } = require('./safe-timers');
    safeSetTimeout(device, () => {
      if (device._destroyed) {return;}
      for (const cap of caps) {
        Promise.resolve(set(cap, false)).catch(() => {});
      }
    }, ms);
  } catch (_e) {
    /* no bare setTimeout fallback - leave pulse high briefly rather than CI fail */
  }
  return true;
}

module.exports = { pulseButtonCapability };
