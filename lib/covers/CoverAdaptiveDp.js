'use strict';

/**
 * CoverAdaptiveDp - runtime-adaptive choice between candidate DPs that a source lists for
 * the same meaning but where it stays unclear which one a given unit really reports.
 *
 * WHY(P3495): zhc (zemismart.ts, ZM25RX-08/30) maps BOTH DP13 and DP103 to "battery" for the
 * exact couples _TZE200_7eue9vhc and _TZE200_bv1jcqqu. Nothing proves which of the two a unit
 * really sends, so no static guess: both are read like zhc does, and the choice is locked only
 * once real frames confirm it (>= LOCK_AFTER valid 0..100 frames on one candidate while the
 * other candidate never reported). The lock is logged, stored by the device and reversible
 * (reset()). Only the battery value goes through here: windowcoverings_set, windowcoverings_state
 * and measure_battery stay the standard Homey capabilities (Apple Home / Siri bridges).
 */

const LOCK_AFTER = 2;

function _valid(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
}

class BatteryDpLock {
  /**
   * @param {number[]} candidates DPs listed by the source for this value
   * @param {number|null} [locked] DP restored from the device store
   */
  constructor(candidates, locked = null) {
    this.candidates = Array.from(new Set((candidates || []).map(Number).filter(Number.isFinite)));
    this.locked = this.candidates.includes(Number(locked)) ? Number(locked) : null;
    this.seen = {};
    for (const c of this.candidates) {this.seen[c] = 0;}
  }

  isCandidate(dpId) { return this.candidates.includes(Number(dpId)); }

  /**
   * @returns {{accept: boolean, lockedNow: boolean, reason: string}}
   *   accept: write measure_battery from this frame; lockedNow: the lock was just set.
   */
  note(dpId, value) {
    const dp = Number(dpId);
    if (!this.isCandidate(dp)) {return { accept: false, lockedNow: false, reason: 'not-candidate' };}
    if (!_valid(value)) {return { accept: false, lockedNow: false, reason: 'out-of-range' };}
    this.seen[dp] += 1;
    if (this.locked !== null) {
      return { accept: dp === this.locked, lockedNow: false, reason: dp === this.locked ? 'locked' : 'other-dp-ignored' };
    }
    const others = this.candidates.filter((c) => c !== dp).reduce((n, c) => n + this.seen[c], 0);
    if (this.seen[dp] >= LOCK_AFTER && others === 0) {
      this.locked = dp;
      return { accept: true, lockedNow: true, reason: 'confirmed' };
    }
    return { accept: true, lockedNow: false, reason: 'observing' };
  }

  /** Undo the lock and the observation (e.g. after a firmware change). */
  reset() {
    this.locked = null;
    for (const c of this.candidates) {this.seen[c] = 0;}
  }
}

module.exports = { BatteryDpLock, LOCK_AFTER };
