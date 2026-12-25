'use strict';
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
/**
 * P3698 - HYSYIOT HS118Z rainwater/light sensor (forum #2376 @JohanP)
 * Sources:
 *   - Koenkk/zigbee-herdsman-converters PR #13297 & #13301 (src/devices/hobeian.ts, ZG-223Z whitelabel)
 *   - zigpy/zha-device-handlers PR #6009 (HOBEIAN ZG-223Z / HYSYIOT HS118Z quirk)
 *   - Homey Community topic 140352 post #2376 (@JohanP, 2026-12-25)
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { includesCI } = require('../../lib/utils/CaseInsensitiveMatcher');

const ROOT = path.join(__dirname, '..', '..');

function loadJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

describe('P3698 HYSYIOT HS118Z rain_sensor pairing and runtime', function () {
  this.timeout?.(30000);

  it('rain_sensor compose and app.json include HYSYIOT + HS118Z; water_leak drivers do not', () => {
    const rain = loadJson('drivers/rain_sensor/driver.compose.json');
    const leak = loadJson('drivers/water_leak_sensor/driver.compose.json');
    const leakTuya = loadJson('drivers/water_leak_sensor_tuya/driver.compose.json');

    assert.ok(includesCI(rain.zigbee.manufacturerName, 'HYSYIOT'), 'rain_sensor compose must list HYSYIOT');
    assert.ok(includesCI(rain.zigbee.productId, 'HS118Z'), 'rain_sensor compose must list HS118Z');
    assert.ok(!includesCI(leak.zigbee.manufacturerName, 'HYSYIOT'), 'water_leak_sensor must not list HYSYIOT');
    assert.ok(!includesCI(leak.zigbee.productId, 'HS118Z'), 'water_leak_sensor must not list HS118Z');
    assert.ok(!includesCI(leakTuya.zigbee.manufacturerName, 'HYSYIOT'), 'water_leak_sensor_tuya must not list HYSYIOT');
    assert.ok(!includesCI(leakTuya.zigbee.productId, 'HS118Z'), 'water_leak_sensor_tuya must not list HS118Z');

    const app = loadJson('app.json');
    const appRain = (app.drivers || []).find((d) => d.id === 'rain_sensor');
    assert.ok(appRain, 'rain_sensor must exist in app.json');
    assert.ok(includesCI(appRain.zigbee.manufacturerName, 'HYSYIOT'), 'app.json rain_sensor must list HYSYIOT');
    assert.ok(includesCI(appRain.zigbee.productId, 'HS118Z'), 'app.json rain_sensor must list HS118Z');
  });

  it('sacred-keep, reported-couples, and DeviceFingerprintDB pin HYSYIOT|HS118Z -> rain_sensor', () => {
    const sacred = loadJson('config/architecture/publish-sacred-keep-couples.json');
    const sacredArr = Array.isArray(sacred) ? sacred : sacred.couples;
    assert.ok(
      sacredArr.some((c) => c.mfr === 'HYSYIOT' && c.pid === 'HS118Z' && c.driverId === 'rain_sensor'),
      'publish-sacred-keep-couples.json must pin HYSYIOT|HS118Z -> rain_sensor'
    );

    const reported = loadJson('data/leads/reported-couples.json');
    const repArr = Array.isArray(reported) ? reported : reported.couples;
    assert.ok(
      repArr.some((c) => c.mfr === 'HYSYIOT' && c.pid === 'HS118Z'),
      'reported-couples.json must record HYSYIOT|HS118Z'
    );

    const fpdb = fs.readFileSync(path.join(ROOT, 'lib', 'DeviceFingerprintDB.js'), 'utf8');
    assert.ok(fpdb.includes("'HYSYIOT|HS118Z'"), 'DeviceFingerprintDB must include HYSYIOT|HS118Z');
    assert.ok(fpdb.includes("'HS118Z':"), 'DeviceFingerprintDB must include HS118Z model entry');
  });

  it('rain_sensor dpMappings routes HYSYIOT|HS118Z DPs and clears alarm_water on dry payloads', () => {
    const RainSensorDevice = require('../../drivers/rain_sensor/device');
    const mock = Object.create(RainSensorDevice.prototype);
    mock.getSetting = (k) => (k === 'zb_manufacturer_name' ? 'HYSYIOT' : k === 'zb_product_id' ? 'HS118Z' : '');
    const map = mock.dpMappings;

    assert.strictEqual(map[1].capability, 'alarm_water');
    assert.strictEqual(map[102].capability, 'measure_luminance');
    assert.strictEqual(map[104].capability, 'measure_battery');
    assert.strictEqual(map[2], undefined, 'DP 2 is sensitivity setting on HS118Z, not humidity');
    assert.strictEqual(map[101], undefined, 'DP 101 is illuminance_sampling setting on HS118Z, not lux');

    // Dry values must clear alarm_water to false (including Buffer([0]) and enum 'none')
    for (const dry of [0, '0', false, 'false', 'none', 'normal', 'dry', Buffer.from([0])]) {
      assert.strictEqual(map[1].transform(dry), false, 'expected dry payload to map to false: ' + String(dry));
    }
    // Wet values must set alarm_water to true
    for (const wet of [1, '1', true, 'true', 'raining', 'wet', Buffer.from([1])]) {
      assert.strictEqual(map[1].transform(wet), true, 'expected wet payload to map to true: ' + String(wet));
    }
    assert.strictEqual(map[102].transform(1), 1);
    assert.strictEqual(map[102].transform(4000), 4000);
    assert.strictEqual(map[104].transform(100), 100);
  });

  it('_setupIASZone syncs initial dry/wet zoneStatus without sticking alarm_water true', async () => {
    const RainSensorDevice = require('../../drivers/rain_sensor/device');
    const calls = [];
    const mock = Object.create(RainSensorDevice.prototype);
    mock.log = () => {};
    mock.error = () => {};
    mock.hasCapability = (c) => c === 'alarm_water';
    mock.safeSetCapabilityValue = async (c, v) => { calls.push([c, v]); };
    mock.configureAttributeReporting = async () => {};
    mock.homey = {};

    const iasCluster = {
      on: () => {},
      readAttributes: async () => ({ zoneStatus: { alarm1: false, alarm2: false } })
    };
    await mock._setupIASZone({ endpoints: { 1: { clusters: { iasZone: iasCluster } } } });
    assert.deepStrictEqual(calls, [['alarm_water', false]]);

    const callsWet = [];
    mock.safeSetCapabilityValue = async (c, v) => { callsWet.push([c, v]); };
    iasCluster.readAttributes = async () => ({ zoneStatus: 1 });
    await mock._setupIASZone({ endpoints: { 1: { clusters: { iasZone: iasCluster } } } });
    assert.deepStrictEqual(callsWet, [['alarm_water', true]]);
  });
});
