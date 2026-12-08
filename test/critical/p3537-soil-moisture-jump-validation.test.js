'use strict';
// P3537 (diag 8e224a69, SGS01Z _TZE284_aao3yzhs): soil moisture jumped DP3
// 18 % -> 97 % in 66 s (21:59:46 -> 22:00:52) while temperature only moved
// 22.7 -> 23.1 C. Frame bytes verified: DP3 raw 0x12 = 18 then 0x61 = 97,
// DP5 raw 0xe3 = 227 then 0xe7 = 231 — the device itself sent 97, so this is
// NOT a divisor/parse bug (Z2M TS0601_soil maps DP3 to moisture %, raw).
// The SoilMoistureInference engine (maxMoistureJump 25, created in
// onNodeInit, header promises "Smooths erratic sensor readings") was never
// called in drivers/soil_sensor/device.js — unlike the sibling soil drivers
// (device_air_purifier_soil, sensor_lcdtemphumidsensor_soil), which validate
// DP3 through it. The fix wires it up in the DP2/3/107 moisture branch:
// a jump > 40 with no recent temperature activity is smoothed to last +/- 10
// instead of hitting measure_humidity.soil and the soil_wet flow.
// P3020: require('homey') resolves to the Homey CLI here; install the SDK-shaped
// stub before loading the driver class (see test/_support/homey-stub.js).
require('../_support/homey-stub');
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SoilSensorDevice = require('../../drivers/soil_sensor/device.js');
const { SoilMoistureInference } = require('../../lib/IntelligentSensorInference');
const gate = require('../../tools/ci/reported-couples-publish-survival.js');

const ROOT = path.join(__dirname, '..', '..');

function fakeSoilDevice(mfr) {
  const device = Object.create(SoilSensorDevice.prototype);
  device.__soilGuard = null;
  device._aaoBattState = undefined;
  device._capabilitySets = [];
  device._capValues = {};
  device._previousMoisture = null;
  device._previousTemperature = null;
  device._previousBattery = null;
  device.getSetting = (key) => (key === 'zb_manufacturer_name' ? mfr : undefined);
  device.getData = () => ({ manufacturerName: mfr });
  device.getStoreValue = () => undefined;
  device.setStoreValue = () => Promise.resolve();
  device.getCapabilityValue = (cap) => (cap in device._capValues ? device._capValues[cap] : null);
  device.log = () => {};
  device.hasCapability = () => true;
  device.safeSetCapabilityValue = (cap, value) => {
    device._capValues[cap] = value;
    device._capabilitySets.push([cap, value]);
    return Promise.resolve();
  };
  // As onNodeInit does: the inference engine with a 25-point max jump.
  device._soilInference = new SoilMoistureInference(device, {
    maxMoistureJump: 25,
    dryThreshold: 20,
    wetThreshold: 80,
  });
  return device;
}

function soilSets(device) {
  return device._capabilitySets.filter(([cap]) => cap === 'measure_humidity.soil').map(([, v]) => v);
}

describe('P3537 SGS01Z moisture jump is smoothed (diag 8e224a69)', () => {
  it('replays the diag: DP3 18 -> 97 in 66 s becomes 28, never 97', () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs');
    device._handleDP(5, 227); // temp 22.7 C, as in the 21:59:46 frame
    device._handleDP(3, 18); // DP3 = 18 %
    assert.deepStrictEqual(soilSets(device), [18]);
    device._handleDP(5, 231); // temp 23.1 C, as in the 22:00:52 frame
    device._handleDP(3, 97); // DP3 = 97 % — smoothed, not applied raw
    assert.deepStrictEqual(soilSets(device), [18, 28]);
    assert.strictEqual(device.getCapabilityValue('measure_humidity.soil'), 28);
  });

  it('small changes pass through unchanged', () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs');
    device._handleDP(3, 40);
    device._handleDP(3, 45);
    assert.deepStrictEqual(soilSets(device), [40, 45]);
  });

  it('the first reading passes through unchanged (no history to compare)', () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs');
    device._handleDP(3, 97);
    assert.deepStrictEqual(soilSets(device), [97]);
  });

  it('a jump over 25 but at most 40 is accepted (environmental change)', () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs');
    device._handleDP(3, 18);
    device._handleDP(3, 50);
    assert.deepStrictEqual(soilSets(device), [18, 50]);
  });

  it('the same validation applies to the alt moisture DP2', () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs');
    device._handleDP(3, 20);
    device._handleDP(2, 90);
    assert.deepStrictEqual(soilSets(device), [20, 30]);
  });
});

describe('P3537 SGS01Z couple is pinned for the next Test build payload', () => {
  it('_TZE284_aao3yzhs|TS0601 is listed, pinned and survives publish compaction', () => {
    const reported = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'leads', 'reported-couples.json'), 'utf8')).couples;
    assert.ok(reported.some((c) => c.mfr === '_TZE284_aao3yzhs' && c.pid === 'TS0601'), 'reported-couples lists aao3yzhs');
    const sacred = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'architecture', 'publish-sacred-keep-couples.json'), 'utf8')).couples;
    assert.ok(sacred.some((c) => c.mfr === '_TZE284_aao3yzhs' && c.pid === 'TS0601' && c.driverId === 'soil_sensor'), 'sacred-keep pins aao3yzhs to soil_sensor');
    const ssot = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'architecture', 'soil-sensor-couples-ssot.json'), 'utf8')).verifiedCouples;
    assert.ok(ssot.some((c) => c.mfr === '_TZE284_aao3yzhs' && c.pid === 'TS0601'), 'soil SSOT lists aao3yzhs');
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const r = gate.check({ root: ROOT, manifest, reported });
    assert.deepStrictEqual(r.dropped, []);
  });
});
