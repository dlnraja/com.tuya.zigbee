'use strict';
// WHY(P3467 port / GH#632): on this branch _TZE204_ltwbm23f / _TZE284_ltwbm23f / _TZE204_qyr2m29i
// pair as device_radiator_valve but fell into Profile A ("standard"): DP3 read as setpoint, DP4
// (setpoint) shown as temperature, DP15 (window open 0/1) painted as battery 0/1 %, DP6 (battery)
// ignored. Port of the master TRV602Z profile, exact couples only. Sources: zhc tuya.ts TRV602Z
// tuyaDatapoints (2 mode off=0/auto=4/heat=5, 4 setpoint /10, 5 local temp /10, 6 battery raw,
// 7 child lock, 15 window); ZHA tuya_trv.py _TZE204_ltwbm23f (.tuya_battery(dp_id=6)).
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
  d.safeSetCapabilityValue = async (c, v) => { values[c] = v; return true; };
  return { d, values };
}

describe('P3467 port: TRV602Z profile on exact couples', () => {
  it('routes the three TRV602Z couples to their own profile, nothing else', () => {
    for (const m of ['_TZE204_ltwbm23f', '_TZE284_ltwbm23f', '_TZE204_qyr2m29i']) {
      assert.strictEqual(fakeTrv(m, {}).d.dpProfile, 'trv602z', m);
    }
    assert.strictEqual(fakeTrv('_TZE200_rxq4iti9', {}).d.dpProfile, 'me167');
    assert.strictEqual(fakeTrv('_TZE200_4eeyebrt', {}).d.dpProfile, 'standard');
  });

  it('maps DP4 setpoint, DP5 temperature, DP6 battery and never DP15 as battery', () => {
    const m = fakeTrv('_TZE204_ltwbm23f', {}).d.dpMappings;
    assert.strictEqual(m[4].capability, 'target_temperature');
    assert.strictEqual(m[4].divisor, 10);
    assert.strictEqual(m[5].capability, 'measure_temperature');
    assert.strictEqual(m[5].divisor, 10);
    assert.strictEqual(m[6].capability, 'measure_battery');
    assert.strictEqual(m[6].transform(0), null, 'DP6 = 0 is a placeholder, skipped');
    assert.strictEqual(m[6].transform(87), 87);
    assert.notStrictEqual(m[15].capability, 'measure_battery');
    assert.strictEqual(m[2].transform(0), 'off');
    assert.strictEqual(m[2].transform(4), 'auto');
    assert.strictEqual(m[2].transform(5), 'heat');
  });

  it('clears a stale measure_battery 0 and the low flag; keeps a real % and other profiles', async () => {
    const t = fakeTrv('_TZE204_ltwbm23f', { measure_battery: 0, tuya_battery_low: true });
    assert.strictEqual(await t.d._healTrv602zPlaceholderBattery(), true);
    assert.strictEqual(t.values.measure_battery, null);
    assert.strictEqual(t.values.tuya_battery_low, false);
    const real = fakeTrv('_TZE204_ltwbm23f', { measure_battery: 87 });
    assert.strictEqual(await real.d._healTrv602zPlaceholderBattery(), false);
    assert.strictEqual(real.values.measure_battery, 87);
    const other = fakeTrv('_TZE200_rxq4iti9', { measure_battery: 0, tuya_battery_low: true });
    assert.strictEqual(await other.d._healTrv602zPlaceholderBattery(), false);
    assert.strictEqual(other.values.measure_battery, 0);
  });
});
