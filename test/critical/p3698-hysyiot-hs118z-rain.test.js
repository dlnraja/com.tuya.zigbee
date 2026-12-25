'use strict';
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
/**
 * P3698 (stable-v5 runtime) - HYSYIOT HS118Z rainwater/light sensor (forum #2376 @JohanP)
 * Note: stable-v5 app.json is within 40 B of budget ceiling, so manifest expansion is master/bastien-home only.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

describe('P3698 HYSYIOT HS118Z rain_sensor runtime (stable-v5)', function () {
  this.timeout?.(30000);

  it('DeviceFingerprintDB pins HYSYIOT|HS118Z -> rain_sensor', () => {
    const fpdb = fs.readFileSync(path.join(ROOT, 'lib', 'DeviceFingerprintDB.js'), 'utf8');
    assert.ok(fpdb.includes("'HYSYIOT|HS118Z'"));
    assert.ok(fpdb.includes("'HS118Z':"));
  });

  it('rain_sensor dpMappings routes HYSYIOT|HS118Z DPs and clears alarm_water on dry payloads', () => {
    const RainSensorDevice = require('../../drivers/rain_sensor/device');
    const mock = Object.create(RainSensorDevice.prototype);
    mock.getSetting = (k) => (k === 'zb_manufacturer_name' ? 'HYSYIOT' : k === 'zb_product_id' ? 'HS118Z' : '');
    const map = mock.dpMappings;

    assert.strictEqual(map[1].capability, 'alarm_water');
    assert.strictEqual(map[102].capability, 'measure_luminance');
    assert.strictEqual(map[104].capability, 'measure_battery');
    for (const dry of [0, '0', false, 'false', 'none', 'normal', 'dry', Buffer.from([0])]) {
      assert.strictEqual(map[1].transform(dry), false);
    }
    for (const wet of [1, '1', true, 'true', 'raining', 'wet', Buffer.from([1])]) {
      assert.strictEqual(map[1].transform(wet), true);
    }
  });

  it('_setupIASZone syncs initial dry/wet zoneStatus without sticking alarm_water true', async () => {
    const RainSensorDevice = require('../../drivers/rain_sensor/device');
    const calls = [];
    const mock = Object.create(RainSensorDevice.prototype);
    mock.log = () => { /* noop */ };
    mock.error = () => { /* noop */ };
    mock.hasCapability = (c) => c === 'alarm_water';
    mock.safeSetCapabilityValue = async (c, v) => { calls.push([c, v]); };
    mock.configureAttributeReporting = async () => { /* noop */ };
    mock.homey = {};

    const iasCluster = {
      on: () => { /* noop */ },
      readAttributes: async () => ({ zoneStatus: { alarm1: false, alarm2: false } })
    };
    await mock._setupIASZone({ endpoints: { 1: { clusters: { iasZone: iasCluster } } } });
    assert.deepStrictEqual(calls, [['alarm_water', false]]);
  });
});
