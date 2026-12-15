'use strict';
const { describe, it } = require('../_support/dual-runner');
const assert = require('node:assert/strict');
const { coerceIasZoneStatus } = require('../../lib/tuya/DataRecoveryManager');

describe('P3606 coerceIasZoneStatus', () => {
  it('coerces numeric bitmasks and zigbee-clusters Bitmap objects', () => {
    assert.equal(coerceIasZoneStatus(0), false);
    assert.equal(coerceIasZoneStatus(1), true);
    assert.equal(coerceIasZoneStatus(2), true);
    assert.equal(coerceIasZoneStatus(3), true);
    assert.equal(coerceIasZoneStatus(4), false);
    assert.equal(coerceIasZoneStatus({ alarm1: true, alarm2: false }), true);
    assert.equal(coerceIasZoneStatus({ alarm1: false, alarm2: true }), true);
    assert.equal(coerceIasZoneStatus({ alarm1: false, alarm2: false }), false);
    assert.equal(coerceIasZoneStatus({ valueOf: () => 1 }), true);
    assert.equal(coerceIasZoneStatus({ valueOf: () => 0 }), false);
    assert.equal(coerceIasZoneStatus(null), null);
    assert.equal(coerceIasZoneStatus(undefined), null);
  });
});
