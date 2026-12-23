'use strict';
// P3681 (GH#850): _TZE204_myd45weu|TS0601 (QT-07S) soil moisture step changes
// (0% -> 97% when dipped in water, 97% -> 0% when removed) at steady room
// temperature (20 C) were clamped to 10% / 87% by SoilMoistureInference
// (P3537), which was meant for _TZE284_aao3yzhs (SGS01Z) single-frame glitches.
// Both ZHA (zhaquirks/tuya/tuya_sensor.py) and Z2M (TS0601_soil / #23476)
// map DP3 directly without jump clamping. Also verify _updateWaterAlarm uses
// the newly reported moisture rather than the stale pre-write capability value.
require('../_support/homey-stub');
const { describe, it } = require('node:test');
const assert = require('node:assert');

const SoilSensorDevice = require('../../drivers/soil_sensor/device.js');
const { SoilMoistureInference } = require('../../lib/IntelligentSensorInference');

function makeSoilDevice(mfr) {
  const device = Object.create(SoilSensorDevice.prototype);
  device.__soilGuard = null;
  device._aaoBattState = undefined;
  device._capabilitySets = [];
  device._capValues = {};
  device._previousMoisture = null;
  device._previousTemperature = null;
  device._previousBattery = null;
  device._destroyed = false;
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
  device.hasCapability = (cap) => cap === 'measure_humidity.soil' || cap === 'measure_temperature' || cap === 'alarm_water';
  device.safeSetCapabilityValue = (cap, value) => {
    device._capValues[cap] = value;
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

function soilSets(device) {
  return device._capabilitySets.filter(([cap]) => cap === 'measure_humidity.soil').map(([, v]) => v);
}

describe('P3681 soil_sensor real moisture step changes (#850)', () => {
  it('_TZE204_myd45weu accepts 0% -> 97% -> 0% at steady 20 C without clamping', () => {
    const device = makeSoilDevice('_TZE204_myd45weu');
    device._handleDP(5, 20);
    device._handleDP(3, 0);
    if (device._lastMoistureDp) {device._lastMoistureDp.at -= 34000;}
    device._handleDP(5, 20);
    device._handleDP(3, 97);
    if (device._lastMoistureDp) {device._lastMoistureDp.at -= 34000;}
    device._handleDP(3, 0);
    assert.deepStrictEqual(soilSets(device), [0, 97, 0]);
    assert.strictEqual(device.getCapabilityValue('measure_humidity.soil'), 0);
  });

  it('_TZE284_aao3yzhs keeps P3537 jump smoothing for single-frame glitches', () => {
    const device = makeSoilDevice('_TZE284_aao3yzhs');
    device._handleDP(5, 227);
    device._handleDP(3, 18);
    if (device._lastMoistureDp) {device._lastMoistureDp.at -= 66000;}
    device._handleDP(5, 231);
    device._handleDP(3, 97);
    assert.deepStrictEqual(soilSets(device), [18, 28]);
    assert.strictEqual(device.getCapabilityValue('measure_humidity.soil'), 28);
  });

  it('_updateWaterAlarm evaluates the newly reported moisture value immediately', () => {
    const device = makeSoilDevice('_TZE204_myd45weu');
    // Simulate async safeSetCapabilityValue where getCapabilityValue still holds the old value synchronously.
    device._capValues['measure_humidity.soil'] = 0;
    const alarmSets = [];
    device.safeSetCapabilityValue = (cap, value) => {
      if (cap === 'alarm_water') {alarmSets.push(value);}
      return Promise.resolve().then(() => { device._capValues[cap] = value; });
    };
    device._handleDP(3, 97);
    assert.deepStrictEqual(alarmSets, [false]);
  });
});
