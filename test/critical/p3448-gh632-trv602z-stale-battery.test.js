'use strict';
// WHY(P3448 / GH#632 rocosol comment 7262253726): TRV602Z _TZE204_ltwbm23f showed
// measure_battery 0 + tuya_battery_low true on fresh cells (Developer Tools PDF, both set at
// pairing). P3439 skips new DP6 = 0 reports; this heal clears the stale 0 left by older builds.
// Sources: zhc tuya.ts TRV602Z tuyaDatapoints [6, "battery", raw];
// ZHA zhaquirks/tuya/tuya_trv.py _TZE204_ltwbm23f .tuya_battery(dp_id=6).
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');

function fakeTrv(mfr, caps) {
  const Cls = require('../../drivers/device_radiator_valve/device.js');
  const d = Object.create(Cls.prototype);
  const values = { ...caps };
  d._resolveMfr = () => mfr;
  d.getSetting = () => undefined;
  d.log = () => {};
  d.hasCapability = (c) => Object.prototype.hasOwnProperty.call(values, c);
  d.getCapabilityValue = (c) => values[c];
  // P3453: heal goes through the safe path (TITAN raw-set gate)
  d.safeSetCapabilityValue = async (c, v) => { values[c] = v; return true; };
  d.setCapabilityValue = async () => { throw new Error('raw setCapabilityValue must not be used'); };
  return { d, values };
}

describe('P3448 GH#632 TRV602Z stale placeholder battery', () => {
  it('clears measure_battery 0 and the derived low flag on the exact couple', async () => {
    const { d, values } = fakeTrv('_TZE204_ltwbm23f', { measure_battery: 0, tuya_battery_low: true });
    assert.strictEqual(await d._healTrv602zPlaceholderBattery(), true);
    assert.strictEqual(values.measure_battery, null);
    assert.strictEqual(values.tuya_battery_low, false);
  });

  it('keeps a real % and never touches other TRV profiles', async () => {
    const real = fakeTrv('_TZE204_ltwbm23f', { measure_battery: 87, tuya_battery_low: false });
    assert.strictEqual(await real.d._healTrv602zPlaceholderBattery(), false);
    assert.strictEqual(real.values.measure_battery, 87);
    const other = fakeTrv('_TZE200_rxq4iti9', { measure_battery: 0, tuya_battery_low: true });
    assert.strictEqual(await other.d._healTrv602zPlaceholderBattery(), false);
    assert.strictEqual(other.values.measure_battery, 0);
    assert.strictEqual(other.values.tuya_battery_low, true);
  });

  it('a new DP6 = 0 is still skipped and a real DP6 % passes (P3439 contract)', () => {
    const { d } = fakeTrv('_TZE284_ltwbm23f', {});
    const m = d.dpMappings[6];
    assert.strictEqual(m.transform(0), null);
    assert.strictEqual(m.transform(100), 100);
  });
});
