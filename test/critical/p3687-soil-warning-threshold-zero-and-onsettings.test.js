'use strict';

/**
 * P3687 (GH #850 @gorper, soil_sensor _TZE204_myd45weu):
 * 1) Explicit soil_warning_threshold = 0 disables alarm_water (previously `|| 30`
 *    coerced 0 to 30, making it impossible to turn off the red Water Shortage badge).
 * 2) Unset threshold (undefined / null / '') still defaults cleanly to 30%.
 * 3) onSettings immediately recalculates alarm_water when soil_warning_threshold
 *    changes without waiting for a new Zigbee DP report.
 */

require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SoilSensorDevice = require('../../drivers/soil_sensor/device.js');

const ROOT = path.join(__dirname, '..', '..');

function fakeSoilDevice(threshold, opts = {}) {
  const device = Object.create(SoilSensorDevice.prototype);
  device.__soilGuard = null;
  device._aaoBattState = undefined;
  device._destroyed = false;
  device._capabilitySets = [];
  device._capValues = {};
  if ('initialMoisture' in opts) {
    device._capValues['measure_humidity.soil'] = opts.initialMoisture;
  }
  device.getSetting = (key) => {
    if (key === 'zb_manufacturer_name') {return '_TZE204_myd45weu';}
    if (key === 'soil_warning_threshold') {return threshold;}
    return undefined;
  };
  device.getData = () => ({ manufacturerName: '_TZE204_myd45weu', modelId: 'TS0601' });
  device.getStoreValue = () => undefined;
  device.setStoreValue = () => Promise.resolve();
  device.getCapabilityValue = (cap) => cap in device._capValues ? device._capValues[cap] : null;
  device.log = () => {};
  device.error = () => {};
  device.hasCapability = () => true;
  device._triggerMoistureFlows = () => {};
  device._triggerTemperatureFlows = () => {};
  device.safeSetCapabilityValue = (cap, value) => {
    device._capValues[cap] = value;
    device._capabilitySets.push([cap, value]);
    return Promise.resolve();
  };
  return device;
}

function alarmSets(device) {
  return device._capabilitySets.filter(([cap]) => cap === 'alarm_water').map(([, v]) => v);
}

describe('P3687 soil_sensor soil_warning_threshold=0 & onSettings recalculation', () => {
  it('soil_warning_threshold = 0 disables alarm_water even at 0% moisture', () => {
    const dev = fakeSoilDevice(0, { initialMoisture: 0 });
    dev._handleDP(3, 0);
    dev._updateWaterAlarm();
    assert.deepStrictEqual(alarmSets(dev), [false, false]);
    assert.strictEqual(dev.getCapabilityValue('alarm_water'), false);
  });

  it('unset threshold (undefined, null, empty string) still defaults to 30%', () => {
    for (const raw of [undefined, null, '']) {
      const devDry = fakeSoilDevice(raw, { initialMoisture: 29 });
      devDry._updateWaterAlarm();
      assert.deepStrictEqual(alarmSets(devDry), [true]);

      const devOk = fakeSoilDevice(raw, { initialMoisture: 30 });
      devOk._updateWaterAlarm();
      assert.deepStrictEqual(alarmSets(devOk), [false]);
    }
  });

  it('custom non-zero threshold triggers strictly below the configured value', () => {
    const dev = fakeSoilDevice(15);
    dev._handleDP(3, 10);
    dev._handleDP(3, 15);
    dev._handleDP(3, 20);
    assert.deepStrictEqual(alarmSets(dev), [true, false, false]);
  });

  it('onSettings immediately clears or sets alarm_water when soil_warning_threshold changes', async () => {
    const dev = fakeSoilDevice(30, { initialMoisture: 10 });
    dev._updateWaterAlarm();
    assert.deepStrictEqual(alarmSets(dev), [true]);

    await dev.onSettings({
      oldSettings: { soil_warning_threshold: 30 },
      newSettings: { soil_warning_threshold: 0 },
      changedKeys: ['soil_warning_threshold'],
    });
    assert.deepStrictEqual(alarmSets(dev), [true, false]);

    dev._capValues['measure_humidity.soil'] = 35;
    await dev.onSettings({
      oldSettings: { soil_warning_threshold: 0 },
      newSettings: { soil_warning_threshold: 50 },
      changedKeys: ['soil_warning_threshold'],
    });
    assert.deepStrictEqual(alarmSets(dev), [true, false, true]);
  });

  it('onSettings ignores unrelated setting keys for alarm_water', async () => {
    const dev = fakeSoilDevice(30, { initialMoisture: 10 });
    await dev.onSettings({
      oldSettings: { temperature_calibration: 0 },
      newSettings: { temperature_calibration: 1.5 },
      changedKeys: ['temperature_calibration'],
    });
    assert.deepStrictEqual(alarmSets(dev), []);
  });

  it('source lock: threshold > 0 guard and onSettings recalculation present', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers', 'soil_sensor', 'device.js'), 'utf8');
    assert.ok(src.includes('const alarm = threshold > 0 && moisture < threshold;'), 'must gate alarm on threshold > 0');
    assert.ok(src.includes("changedKeys.includes('soil_warning_threshold')"), 'onSettings must watch soil_warning_threshold');
    assert.ok(src.includes('this._updateWaterAlarm(null, newSettings?.soil_warning_threshold);'), 'onSettings must pass new threshold');
    assert.ok(!src.includes("this.getSetting('soil_warning_threshold') || 30"), 'must not coerce explicit 0 to 30');
  });
});
