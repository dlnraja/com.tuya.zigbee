'use strict';
/* global describe, it */
/**
 * P3135 (t719u/t721u/t722u/t723u): capability coherence ratchet.
 * A = drivers exposing enable_power_estimation with onoff but no estimated-energy path (same setting => same caps).
 * B = driver capabilities not mapped by the Homey HomeKit bridge (compensate per docs/rules/HOMEKIT_CAPABILITY_RULES.md).
 * C = real DPs mapped to capability:null with no setting/flow (compensate with custom/sub-capability, setting or flow).
 * Counts may only go down. Lower the baseline when you fix entries.
 */
// Dual-runner (P3020): run under both mocha and node:test (was bare mocha globals:
// `node --test` failed with "describe is not defined", so the file never ran in the
// node:test strict job). Behaviour and assertions unchanged.
const { describe, it } = require('./_support/dual-runner');
const assert = require('assert');
const path = require('path');
const audit = require('../scripts/ci/capability-coherence-audit');
// P3422 (2026-11-28): B 346 -> 349 = ir_blaster_zs06 (exact-pair split of ir_blaster, same capability set) adds the same
// HomeKit-unmapped volume_up/volume_down/channel_up/channel_down entries ir_blaster already has (net +3, stale slack 1).
// P3547 (2026-12-09): B 349 -> 350 = presence_sensor_radar_zg205za (exact-pair split of presence_sensor_radar, same
// capability set) adds the same HomeKit-unmapped alarm_human entry the parent already has (net +1).
// P3548 (2026-12-09): B 350 -> 353 = appartme_aprm04005 (new exact driver) adds child_lock, window_detection and
// window_open, none mapped by the HomeKit bridge (net +3).
// A tightened 27 -> 9 (current count).
// P3436 (2026-11-29): C 184 -> 179 = NEO sprinkler DP3/5/6/19/104 (and the new DP109) exposed as water_valve_smart flow cards.
const BASE = {"A":9,"B":353,"C":179};

describe('P3135 capability coherence audit (ratchet)', () => {
  const r = audit.run(path.join(__dirname, '..'));
  it('A: same setting => same caps (power estimation)', () => {
    assert.ok(r.A.length <= BASE.A, `A grew ${r.A.length} > ${BASE.A}: ${r.A.join(',')}`);
  });
  it('B: HomeKit-unmapped capabilities do not grow', () => {
    assert.ok(r.B.length <= BASE.B, `B grew ${r.B.length} > ${BASE.B}`);
  });
  it('C: real DPs without exposed capability/setting/flow do not grow', () => {
    assert.ok(r.C.length <= BASE.C, `C grew ${r.C.length} > ${BASE.C}`);
  });
  it('HomeKit map keeps system caps and excludes non-bridged ones', () => {
    assert.ok(audit.HK.has('onoff') && !audit.HK.has('measure_voltage'));
  });
});
