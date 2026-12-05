'use strict';
const { nativeSetTimeout, nativeClearTimeout } = require('../utils/nativeTimer');

/**
 * P3490 - give windowcoverings_state back to "idle" once a move really ended.
 *
 * Why: Homey's windowcoverings_state (up / idle / down) is a command button, not a
 * status, and a motor that only reports a position never says "stopped". The
 * optimistic "up" / "down" written after a command then stays forever, so flows
 * (and Apple Home / Matter bridges) cannot tell a moving cover from a parked one.
 * Same user story as the Somfy TaHoma app, community topic 35206: #2760 Freek6952
 * (state goes up/down, then flows cannot tell up / idle / down), #2764 and #2767
 * Adrian Rockall (buttons are commands, the position is the status). Own wording,
 * no code copied (see CREDITS).
 *
 * Rules (never break a motor):
 * - writes only the string 'idle', never null / undefined;
 * - only when the capability currently holds 'up' or 'down';
 * - only after CoverMotionTracker says the move ended: a position report reached
 *   the target or stopped changing ("settled"), the device or the user said stop,
 *   a command failed, or the travel budget ran out;
 * - "settled" is trusted only when a position report was seen (a state-only motor
 *   that echoes DP1 would otherwise flip to idle mid-travel); such motors wait for
 *   the travel budget;
 * - a short grace delay lets the optimistic write of the same command land first
 *   and re-checks that no new move started meanwhile;
 * - setCapabilityValue from the app never calls our own capability listener, so
 *   this cannot send a stop to the motor (P2393 / P2399 are about the Homey UI).
 */

const GRACE_MS = 1500;

function _timers(device) {
  const h = device && device.homey;
  if (h && typeof h.setTimeout === 'function' && typeof h.clearTimeout === 'function') {
    return { set: (fn, ms) => h.setTimeout(fn, ms), clear: (t) => h.clearTimeout(t) };
  }
  return { set: (fn, ms) => nativeSetTimeout(fn, ms), clear: (t) => nativeClearTimeout(t) };
}

/**
 * Decide whether a finished move may write idle now (after the grace delay).
 * Pure, easy to test. `current` is the state at write time.
 * "settled" with no position ever seen is a state-only echo: not trusted, see delayFor().
 */
function shouldWriteIdle(info, current, positionSeen) {
  if (current !== 'up' && current !== 'down') {return false;}
  if (!info) {return false;}
  if (info.reason === 'settled') {return positionSeen === true;}
  return true;
}

/**
 * Wait before the write. A state-only motor that "settled" (its DP1 echo, no position) is
 * given the rest of the travel budget instead of the short grace.
 */
function delayFor(info, positionSeen, budgetMs, graceMs = GRACE_MS) {
  if (info && info.reason === 'settled' && !positionSeen) {
    const rest = (Number(budgetMs) || 0) - (Number(info.durationMs) || 0);
    return Math.max(graceMs, rest);
  }
  return graceMs;
}

function cancelIdleSettle(device) {
  if (device && device._coverIdleT) {
    _timers(device).clear(device._coverIdleT);
    device._coverIdleT = null;
  }
}

/**
 * Called from the tracker's onFinished. Schedules one idle write after GRACE_MS.
 * @returns {boolean} true when a write was scheduled
 */
function scheduleIdleSettle(device, info, opts = {}) {
  try {
    if (!device || device._destroyed || typeof device.hasCapability !== 'function') {return false;}
    if (!device.hasCapability('windowcoverings_state')) {return false;}
    const tracker = device._coverMotion;
    if (!info) {return false;}
    const positionSeen = !!(tracker && typeof tracker.position === 'number');
    cancelIdleSettle(device);
    const t = _timers(device);
    const grace = Number.isFinite(opts.graceMs) ? opts.graceMs : GRACE_MS;
    const wait = delayFor(info, positionSeen, tracker && tracker.budgetMs, grace);
    // The state is judged at write time: the optimistic "up" / "down" of the command that just
    // ended may only land after this call (instant "reached" on a cover already at the target).
    device._coverIdleT = t.set(() => {
      device._coverIdleT = null;
      try {
        if (device._destroyed) {return;}
        if (device._coverMotion && device._coverMotion.moving) {return;} // a new move started
        // the position gate for a state-only "settled" already was the longer wait (delayFor)
        if (!shouldWriteIdle(info, device.getCapabilityValue('windowcoverings_state'), true)) {return;}
        const write = typeof device.safeSetCapabilityValue === 'function'
          ? device.safeSetCapabilityValue.bind(device)
          : device.setCapabilityValue.bind(device);
        Promise.resolve(write('windowcoverings_state', 'idle')).catch(() => {});
        if (typeof device.log === 'function') {device.log(`[COVER] P3490 move ended (${info.reason}) -> windowcoverings_state idle`);}
      } catch (_e) { /* soft */ }
    }, wait);
    return true;
  } catch (_e) { return false; }
}

/**
 * For drivers that are not UnifiedCoverBase (ZCL curtain modules, wall switches): lazily
 * create the shared tracker on the device and feed it. Never throws, never writes anything
 * except through scheduleIdleSettle.
 * @param {'command'|'state'|'position'|'failed'} kind
 */
function trackCover(device, kind, value) {
  try {
    if (!device || device._destroyed) {return;}
    if (!device._coverMotion) {
      const M = require('./CoverMotionTracker');
      let budgetMs;
      try { budgetMs = require('./CoverTahomaActions').travelBudgetMs(device) + 5000; } catch (_e) { budgetMs = undefined; }
      device._coverMotion = M.trackerForDevice(device, { budgetMs, onFinished: (info) => scheduleIdleSettle(device, info) });
    }
    const t = device._coverMotion;
    if (kind === 'command') {t.noteCommand(value);}
    else if (kind === 'failed') {t.noteFailed(value);}
    else if (kind === 'state') {t.noteState(value);}
    else if (kind === 'position') {t.notePosition(value);}
  } catch (_e) { /* optional feature: never break the cover */ }
}

module.exports = { GRACE_MS, shouldWriteIdle, delayFor, scheduleIdleSettle, cancelIdleSettle, trackCover };
