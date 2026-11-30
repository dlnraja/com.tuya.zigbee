'use strict';
// WHY(P3462 / diag 831546c9 on Universal Tuya 9.0.1653, same ZG-204ZK device):
// P3458 force-accept of DP121 missed the real Homey identity (zb_manufacturer_name=HOBEIAN,
// zb_product_id=ZG-204ZK, zb_model_id=TS0601). getModelId() prefers the generic Tuya pid
// TS0601, and HOBEIAN is not on the TZE SSOT list, so 90 percent was rejected as a 10->90
// jump. DP-AUTO also rewrote measure_battery=10 from DP124 when _dynamicDpMappings
// shadowed config.dpMap. Sources: Z2M hobeian.ts (DP121 battery, no DP124); P3439
// zb_product_id order; P3452 internal DP124; P3458 force-accept.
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
    zb_product_id: (opts && opts.productId) || pid,
    zb_model_id: (opts && opts.modelId) || pid,
  };
  d.log = () => {};
  d.getSetting = (k) => settings[k];
  d.getStoreValue = (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : undefined);
  d.setStoreValue = async (k, v) => { store[k] = v; return true; };
  d.getData = () => ({
    manufacturerName: mfr,
    modelId: settings.zb_model_id,
    productId: settings.zb_product_id,
  });
  d.hasCapability = (c) => Object.prototype.hasOwnProperty.call(values, c);
  d.getCapabilityValue = (c) => values[c];
  d.safeSetCapabilityValue = async (c, v) => { values[c] = v; return true; };
  d.setCapabilityValue = async () => { throw new Error('raw setCapabilityValue must not be used'); };
  return { d, values, store, settings };
}

function ubhAccept(d, values, percent) {
  const UBH = require('../../lib/battery/UnifiedBatteryHandler');
  const Handler = UBH.UnifiedBatteryHandler || UBH;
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
  h._updateBattery(percent, false, { source: 'tuya-dp-121', estimated: false });
  return values.measure_battery;
}

describe('P3462 ZG-204ZK DP-AUTO and TS0601 identity', () => {
  it('treats HOBEIAN + zb_product_id ZG-204ZK as the exact couple even when zb_model_id is TS0601', () => {
    const { d } = fakeRadar('HOBEIAN', 'ZG-204ZK', { measure_battery: 10 }, { modelId: 'TS0601', productId: 'ZG-204ZK' });
    assert.strictEqual(d._isExactZg204ZkCouple(), true);
  });

  it('UnifiedBatteryHandler accepts a real DP121 90 percent after a stale 10 on that Homey identity', () => {
    const { d, values } = fakeRadar('HOBEIAN', 'ZG-204ZK', { measure_battery: 10 }, { modelId: 'TS0601', productId: 'ZG-204ZK' });
    assert.strictEqual(ubhAccept(d, values, 90), 90);
  });

  it('dpMappings still exposes DP124 internal when a generic dynamic map shadows it', () => {
    const { d } = fakeRadar('HOBEIAN', 'ZG-204ZK', { measure_battery: 10 }, { modelId: 'TS0601', productId: 'ZG-204ZK' });
    d._dynamicDpMappings = { 1: { cap: 'alarm_motion' } };
    const e = d.dpMappings[124] || d.dpMappings['124'];
    assert.ok(e && e.cap === null && e.internal, 'config.dpMap DP124 must win over a shadowing dynamic map');
  });

  it('still rejects a different radar couple', () => {
    const { d } = fakeRadar('_TZE200_3towulqd', 'ZG-204ZL', { measure_battery: 10 });
    assert.strictEqual(d._isExactZg204ZkCouple(), false);
  });
});
