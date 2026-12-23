'use strict';
// P3685 (2026-12-23): HYSYIOT HS208Z (_TZD200_sjjp9bti | TS0202) PIR + 24GHz mmWave multi-sensor
// Sources:
// - Koenkk/zigbee-herdsman-converters src/devices/tuya.ts HS208Z PR#13363 (olegos37)
// - Koenkk/zigbee2mqtt#33597 (emattias, DP105 motion_state re-entry)
// - JohanBendz/com.tuya.zigbee#1617 (espbraa-cloud, Homey Zigbee interview)
// - zigpy/zha-device-handlers#5350 (MarcosPepe)
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');

function makeDp(dp, datatype, bytes) {
  return { dp, datatype, data: Buffer.from(bytes) };
}

function makeInt32Bytes(n) {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n, 0);
  return b;
}

function ownsHs208z(drv) {
  const mfrs = (drv.zigbee && drv.zigbee.manufacturerName) || [];
  const pids = (drv.zigbee && drv.zigbee.productId) || [];
  return mfrs.some((m) => m.toLowerCase() === '_tzd200_sjjp9bti')
    && pids.some((p) => p.toLowerCase() === 'ts0202');
}

describe('P3685 HYSYIOT HS208Z (_TZD200_sjjp9bti | TS0202) on pir_mmwave_sensor', () => {
  it('registers _TZD200_sjjp9bti|TS0202 exclusively on pir_mmwave_sensor with subset EP1 clusters', () => {
    const compose = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/pir_mmwave_sensor/driver.compose.json'), 'utf8'));
    assert.ok(compose.zigbee.manufacturerName.includes('_TZD200_sjjp9bti'));
    assert.ok(compose.zigbee.productId.includes('TS0202'));

    // JohanBendz#1617 interview EP1 inputClusters: [0, 3, 1, 1280, 1026, 1029, 1024, 57346, 61184]
    const interviewClusters = new Set([0, 3, 1, 1280, 1026, 1029, 1024, 57346, 61184]);
    for (const c of compose.zigbee.endpoints['1'].clusters) {
      assert.ok(interviewClusters.has(c), `EP1 cluster ${c} must be a subset of HS208Z interview`);
    }

    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const owners = app.drivers.filter(ownsHs208z);
    assert.deepStrictEqual(owners.map((d) => d.id), ['pir_mmwave_sensor']);
  });

  it('decodes HS208Z DP105 motion_state, DP110 temp, DP111 humidity, DP11 lux, DP102 vibration, DP4 battery', async () => {
    const PirMmwaveDevice = require(path.join(ROOT, 'drivers/pir_mmwave_sensor/device.js'));
    const setCalls = [];
    const caps = new Set(['alarm_motion', 'measure_battery', 'measure_luminance', 'measure_temperature', 'measure_humidity', 'alarm_tamper']);

    const fake = Object.create(PirMmwaveDevice.prototype);
    fake.log = () => {};
    fake.error = () => {};
    fake.getData = () => ({ manufacturerName: '_TZD200_sjjp9bti', modelId: 'TS0202' });
    fake.getSetting = () => 20;
    fake.hasCapability = (c) => caps.has(c);
    fake.safeSetCapabilityValue = async (cap, val) => { setCalls.push([cap, val]); };

    assert.strictEqual(fake._isHs208z(), true);

    await fake.processResponse(makeDp(105, 4, [1]));
    await fake.processResponse(makeDp(105, 4, [2]));
    await fake.processResponse(makeDp(105, 4, [3]));
    await fake.processResponse(makeDp(105, 4, [0]));

    await fake.processResponse(makeDp(110, 2, makeInt32Bytes(225)));
    await fake.processResponse(makeDp(110, 2, makeInt32Bytes(-55)));
    await fake.processResponse(makeDp(111, 2, makeInt32Bytes(48)));
    await fake.processResponse(makeDp(11, 2, makeInt32Bytes(320)));
    await fake.processResponse(makeDp(102, 1, [1]));
    await fake.processResponse(makeDp(102, 1, [0]));
    await fake.processResponse(makeDp(4, 2, makeInt32Bytes(85)));

    assert.deepStrictEqual(setCalls, [
      ['alarm_motion', true],
      ['alarm_motion', true],
      ['alarm_motion', true],
      ['alarm_motion', false],
      ['measure_temperature', 22.5],
      ['measure_temperature', -5.5],
      ['measure_humidity', 48],
      ['measure_luminance', 320],
      ['alarm_tamper', true],
      ['alarm_tamper', false],
      ['measure_battery', 85],
    ]);
  });

  it('preserves non-HS208Z (_TZ3000_3towulqd) DP110=measure_battery and DP106=measure_luminance', async () => {
    const PirMmwaveDevice = require(path.join(ROOT, 'drivers/pir_mmwave_sensor/device.js'));
    const setCalls = [];

    const fake = Object.create(PirMmwaveDevice.prototype);
    fake.log = () => {};
    fake.error = () => {};
    fake.getData = () => ({ manufacturerName: '_TZ3000_3towulqd', modelId: 'TS0225' });
    fake.getSetting = () => 20;
    fake.hasCapability = () => true;
    fake.safeSetCapabilityValue = async (cap, val) => { setCalls.push([cap, val]); };

    assert.strictEqual(fake._isHs208z(), false);
    await fake.processResponse(makeDp(1, 1, [1]));
    await fake.processResponse(makeDp(106, 2, makeInt32Bytes(150)));
    await fake.processResponse(makeDp(110, 2, makeInt32Bytes(90)));

    assert.deepStrictEqual(setCalls, [
      ['alarm_motion', true],
      ['measure_luminance', 150],
      ['measure_battery', 90],
      ['alarm_battery', false],
    ]);
  });

  it('routes HS208Z onSettings to verified DPs 12/123/101/107', async () => {
    const PirMmwaveDevice = require(path.join(ROOT, 'drivers/pir_mmwave_sensor/device.js'));
    const writes = [];
    const fake = Object.create(PirMmwaveDevice.prototype);
    fake.log = () => {};
    fake.error = () => {};
    fake.getData = () => ({ manufacturerName: '_TZD200_sjjp9bti', modelId: 'TS0202' });
    fake.writeTuyaData = async (dp, dt, val) => { writes.push([dp, dt, val]); };

    await fake.onSettings({
      newSettings: { fading_time: 60, motion_detection_sensitivity: 7, illuminance_interval: 15, indicator: true },
      changedKeys: ['fading_time', 'motion_detection_sensitivity', 'illuminance_interval', 'indicator'],
    });

    assert.deepStrictEqual(writes, [
      [12, 2, 60],
      [123, 2, 7],
      [101, 2, 15],
      [107, 1, 1],
    ]);
  });
});
