'use strict';
// WHY(P3458 / forum #2293 Robert + diags 625ef5ce + c69cd2d7 on 9.0.1651,
// morning 0955e51a + f98aae6e): P3452 stopped new DP124/settings writes as
// measure_battery, but a stale 10 % stayed on the tile. This heal clears that
// 10 once on exact ZG-204ZK couples until a real DP121 or ZCL 0x0001 report
// latches p3458_zg204zk_battery_trusted. Never invents a %. Modelled on P3448.
// Sources: Z2M hobeian.ts DP121 battery (no DP124); P3452 WHY (DP124 const 10
// blocked the real DP121 80 % as a jump).
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');

function fakeRadar(mfr, pid, caps, opts) {
  const Cls = require('../../drivers/presence_sensor_radar/device.js');
  const d = Object.create(Cls.prototype);
  const values = { ...caps };
  const store = { ...(opts && opts.store) };
  const settings = {
    zb_manufacturer_name: mfr,
    zb_product_id: pid,
    zb_model_id: pid,
  };
  d.log = () => {};
  d.getSetting = (k) => settings[k];
  d.getStoreValue = (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : undefined);
  d.setStoreValue = async (k, v) => { store[k] = v; return true; };
  d.getData = () => ({ manufacturerName: mfr, modelId: pid, productId: pid });
  d.hasCapability = (c) => Object.prototype.hasOwnProperty.call(values, c);
  d.getCapabilityValue = (c) => values[c];
  d.safeSetCapabilityValue = async (c, v) => { values[c] = v; return true; };
  d.setCapabilityValue = async () => { throw new Error('raw setCapabilityValue must not be used'); };
  return { d, values, store };
}

describe('P3458 ZG-204ZK stale measure_battery=10 heal', () => {
  it('clears stale 10 on the exact HOBEIAN ZG-204ZK couple and on the Tuya mfr', async () => {
    const a = fakeRadar('HOBEIAN', 'ZG-204ZK', { measure_battery: 10 });
    assert.strictEqual(await a.d._healZg204zkStaleBattery10(), true);
    assert.strictEqual(a.values.measure_battery, null);

    const b = fakeRadar('_TZE200_ka8l86iu', 'TS0601', { measure_battery: 10 });
    assert.strictEqual(await b.d._healZg204zkStaleBattery10(), true);
    assert.strictEqual(b.values.measure_battery, null);

    const c = fakeRadar('_TZE284_zbfmvj13', 'ZG-204ZK', { measure_battery: 10 });
    assert.strictEqual(await c.d._healZg204zkStaleBattery10(), true);
    assert.strictEqual(c.values.measure_battery, null);
  });

  it('keeps a real % and never touches other radar couples', async () => {
    const real = fakeRadar('HOBEIAN', 'ZG-204ZK', { measure_battery: 80 });
    assert.strictEqual(await real.d._healZg204zkStaleBattery10(), false);
    assert.strictEqual(real.values.measure_battery, 80);

    const other = fakeRadar('_TZE200_3towulqd', 'ZG-204ZL', { measure_battery: 10 });
    assert.strictEqual(await other.d._healZg204zkStaleBattery10(), false);
    assert.strictEqual(other.values.measure_battery, 10);
  });

  it('after a real DP121 / 0x0001 report, a genuine 10 % is kept', async () => {
    const { d, values, store } = fakeRadar('_TZE200_ka8l86iu', 'ZG-204ZK', { measure_battery: 10 });
    assert.strictEqual(d._markZg204zkBatteryTrusted('dp121'), true);
    assert.strictEqual(store.p3458_zg204zk_battery_trusted, true);
    assert.strictEqual(await d._healZg204zkStaleBattery10(), false);
    assert.strictEqual(values.measure_battery, 10);
  });

  it('UnifiedBatteryHandler accepts a real DP121 80 % even if the stale 10 is still stored', () => {
    const UBH = require('../../lib/battery/UnifiedBatteryHandler');
    const Handler = UBH.UnifiedBatteryHandler || UBH;
    const { d, values } = fakeRadar('HOBEIAN', 'ZG-204ZK', { measure_battery: 10 });
    const h = Object.create(Handler.prototype);
    h.device = d;
    h._profile = null;
    h.lastValue = 10;
    h._lastBattUpdate = Date.now() - 1000;
    h._applySmoothing = (p) => p;
    h._updateHealth = () => {};
    h._updateBatteryHealthIntelligence = () => {};
    h._safeSetCap = async (c, v) => { values[c] = v; return true; };
    d.emit = () => {};
    d.error = () => {};
    h._updateBattery(80, { source: 'tuya-dp-121' });
    assert.strictEqual(values.measure_battery, 80);
    assert.strictEqual(d.getStoreValue('p3458_zg204zk_battery_trusted'), true);
  });
});
