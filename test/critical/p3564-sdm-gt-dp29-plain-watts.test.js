'use strict';
/**
 * P3564: SDM01V1-GT (_TZE284_s4sa1mcx) and SDM02V1-GT (_x8diwkqb) report DP29 total power in plain W
 * (zhc tuya.ts [29, "power", raw]; forum 140352#2311 verified 682 -> 682 W) and use DP102/103 as report
 * interval, so the generic DP29 /10 and DP103 -> measure_voltage slots must not apply to them.
 */
require('../_support/homey-stub').install();
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');
const fs = require('fs');

const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'drivers', 'energy_meter_3phase', 'device.js'), 'utf8');

function mappingsFor(mfr) {
  const Device = require('../../drivers/energy_meter_3phase/device.js');
  const d = Object.create(Device.prototype);
  d.getSetting = (k) => (k === 'zb_manufacturer_name' ? mfr : null);
  return Object.getOwnPropertyDescriptor(Device.prototype, 'dpMappings').get.call(d);
}

describe('P3564 SDM-GT DP29 plain watts', () => {
  it('source carries the exact GT mfr guard', () => {
    assert.match(SRC, /_\(s4sa1mcx\|x8diwkqb\)\$/);
  });
  it('s4sa1mcx: DP29 divisor 1, DP103 is not voltage, energy /100', () => {
    const m = mappingsFor('_TZE284_s4sa1mcx');
    assert.equal(m[29].capability, 'measure_power');
    assert.equal(m[29].divisor, 1);
    assert.ok(!m[103] || !m[103].capability, 'DP103 must not write a capability');
    assert.equal(m[1].capability, 'meter_power');
    assert.equal(m[1].divisor, 100);
    assert.equal(m[23].capability, 'meter_power.exported');
    for (const dp of [104, 105, 109, 110, 111, 112, 113, 114]) {
      assert.ok(!m[dp] || !m[dp].capability || m[dp].capability === null, 'DP' + dp + ' must not write a capability');
    }
  });
  it('x8diwkqb gets the same plain-watt total', () => {
    assert.equal(mappingsFor('_TZE204_x8diwkqb')[29].divisor, 1);
  });
  it('other 3-phase meters keep DP29 /10 (ATMS / dikb3dp6 family)', () => {
    const m = mappingsFor('_TZE204_dikb3dp6');
    assert.equal(m[29].divisor, 10);
    assert.equal(m[103].capability, 'measure_voltage');
  });
});
