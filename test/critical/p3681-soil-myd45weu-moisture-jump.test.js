'use strict';

/**
 * P3681 (GH #850 @gorper, _TZE204_myd45weu diag 295f3f9f):
 * 1) SoilMoistureInference jump-clamping (P3537/P3556) is scoped strictly to
 *    _TZE284_aao3yzhs (SGS01Z). Other soil probes (e.g. _TZE204_myd45weu QT-07S)
 *    pass real DP3 step changes (0% -> 97% -> 0%) straight through at constant temp.
 * 2) _updateWaterAlarm(moistureOverride) evaluates alarm_water against the live
 *    incoming moisture reading instead of the stale capability value while the
 *    async safeSetCapabilityValue promise is still pending.
 */

require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SoilSensorDevice = require('../../drivers/soil_sensor/device.js');
const { SoilMoistureInference } = require('../../lib/IntelligentSensorInference');

const ROOT = path.join(__dirname, '..', '..');

function fakeSoilDevice(mfr, opts = {}) {
  const device = Object.create(SoilSensorDevice.prototype);
  device.__soilGuard = null;
  device._aaoBattState = undefined;
  device._destroyed = false;
  device._capabilitySets = [];
  device._capValues = {};
  device._previousMoisture = null;
  device._previousTemperature = null;
  device._previousBattery = null;
  device.getSetting = (key) => {
    if (key === 'zb_manufacturer_name') {return mfr;}
    if (key === 'soil_warning_threshold') {return 30;}
    return undefined;
  };
  device.getData = () => ({ manufacturerName: mfr, modelId: 'TS0601' });
  device.getStoreValue = () => undefined;
  device.setStoreValue = () => Promise.resolve();
  device.getCapabilityValue = (cap) => cap in device._capValues ? device._capValues[cap] : null;
  device.log = () => {};
  device.error = () => {};
  device.hasCapability = () => true;
  device._triggerMoistureFlows = () => {};
  device._triggerTemperatureFlows = () => {};
  device.safeSetCapabilityValue = (cap, value) => {
    if (!opts.deferMoistureTile || cap !== 'measure_humidity.soil') {
      device._capValues[cap] = value;
    }
    device._capabilitySets.push([cap, value]);
    return Promise.resolve();
  };
  device._soilInference = new SoilMoistureInference(device, {
    maxMoistureJump: 25,
    dryThreshold: 20,
    wetThreshold: 80,
  });
  return device;
}

function setsFor(device, capName) {
  return device._capabilitySets.filter(([cap]) => cap === capName).map(([, v]) => v);
}

describe('P3681 soil_sensor _TZE204_myd45weu DP3 pass-through & live water alarm', () => {
  it('_TZE204_myd45weu passes 0 -> 97 -> 0 at constant 20 C without clamping', () => {
    const device = fakeSoilDevice('_TZE204_myd45weu');
    assert.strictEqual(device.isAao3yzhsVariant, false);
    device._handleDP(5, 200); // 20.0 C
    device._handleDP(3, 0);
    device._handleDP(3, 97);
    device._handleDP(3, 0);
    assert.deepStrictEqual(setsFor(device, 'measure_humidity.soil'), [0, 97, 0]);
    assert.deepStrictEqual(setsFor(device, 'alarm_water'), [true, false, true]);
  });

  it('other non-aao3yzhs probes (e.g. _TZE200_ga1maeof) pass large step changes straight through', () => {
    const device = fakeSoilDevice('_TZE200_ga1maeof');
    assert.strictEqual(device.isAao3yzhsVariant, false);
    device._handleDP(5, 210);
    device._handleDP(3, 5);
    device._handleDP(3, 95);
    assert.deepStrictEqual(setsFor(device, 'measure_humidity.soil'), [5, 95]);
    assert.strictEqual(device.getCapabilityValue('measure_humidity.soil'), 95);
    assert.deepStrictEqual(setsFor(device, 'alarm_water'), [true, false]);
  });

  it('_TZE284_aao3yzhs (SGS01Z) retains P3537/P3556 jump smoothing', () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs');
    assert.strictEqual(device.isAao3yzhsVariant, true);
    device._handleDP(5, 227); // 22.7 C
    device._handleDP(3, 18);
    device._handleDP(5, 231); // 23.1 C
    device._handleDP(3, 97);
    assert.deepStrictEqual(setsFor(device, 'measure_humidity.soil'), [18, 28]);
    assert.strictEqual(device.getCapabilityValue('measure_humidity.soil'), 28);
  });

  it('_updateWaterAlarm uses live moistureOverride even while tile write is still pending', () => {
    const device = fakeSoilDevice('_TZE204_myd45weu', { deferMoistureTile: true });
    // Simulate stale tile = 0 while new DP3 = 97 arrives before safeSetCapabilityValue settles
    device._capValues['measure_humidity.soil'] = 0;
    device._handleDP(3, 97);
    assert.deepStrictEqual(setsFor(device, 'measure_humidity.soil'), [97]);
    assert.deepStrictEqual(setsFor(device, 'alarm_water'), [false]);

    // Simulate stale tile = 97 while new DP3 = 0 arrives
    device._capValues['measure_humidity.soil'] = 97;
    device._handleDP(3, 0);
    assert.deepStrictEqual(setsFor(device, 'alarm_water'), [false, true]);
  });

  it('_updateWaterAlarm() without argument still falls back to capability value', () => {
    const device = fakeSoilDevice('_TZE204_myd45weu');
    device._capValues['measure_humidity.soil'] = 12;
    device._updateWaterAlarm();
    assert.deepStrictEqual(setsFor(device, 'alarm_water'), [true]);
    device._capValues['measure_humidity.soil'] = 65;
    device._updateWaterAlarm();
    assert.deepStrictEqual(setsFor(device, 'alarm_water'), [true, false]);
  });

  it('source lock: isAao3yzhsVariant guards validateMoisture and _updateWaterAlarm receives validatedMoisture', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers', 'soil_sensor', 'device.js'), 'utf8');
    assert.ok(src.includes('if (this._soilInference && this.isAao3yzhsVariant)'), 'validateMoisture must be gated by isAao3yzhsVariant');
    assert.ok(src.includes('this._updateWaterAlarm(validatedMoisture);'), '_updateWaterAlarm must receive validatedMoisture');
    assert.ok(src.includes('_updateWaterAlarm(moistureOverride)'), '_updateWaterAlarm must accept moistureOverride');
    assert.ok(src.includes('if (this.isAao3yzhsVariant)'), 'resyncMoisture must also be guarded by isAao3yzhsVariant');
  });
});
