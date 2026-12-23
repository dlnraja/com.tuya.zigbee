'use strict';
// P3684 (GH#850, _TZE204_myd45weu / TS0601 QT-07S): even after P3681 scoped
// SoilMoistureInference jump-smoothing to SGS01Z (_TZE284_aao3yzhs), L14
// SanityFilter (app.js: maxDeviation 0.60) still rejected a single watering or
// water-cup step change (0% -> 97% or 97% -> 0%) after 3 steady readings,
// returning the old median until 3 consecutive identical frames arrived.
// Also ensures measure_humidity.soil bypasses the 5s throttle via SIGNIFICANT.
// Sources:
//   - zigpy/zha-device-handlers zhaquirks/tuya/tuya_sensor.py (DP3 direct)
//   - Koenkk/zigbee2mqtt#23476 (TS0601_soil QT-07S 0% <-> 97-100% jumps)
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('node:assert');

const SanityFilter = require('../../lib/filter/SanityFilter');
const TuyaZigbeeDevice = require('../../lib/tuya/TuyaZigbeeDevice');
const SoilSensorDevice = require('../../drivers/soil_sensor/device.js');
const DeviceTelemetryEstimator = require('../../lib/utils/DeviceTelemetryEstimator');

function makeSoilDevice(mfr) {
  const device = Object.create(SoilSensorDevice.prototype);
  device.__soilGuard = null;
  device._aaoBattState = undefined;
  device._destroyed = false;
  device._capValues = {};
  device._capHistory = [];
  device._capUpdateTracker = {};
  device._eventDedup = { shouldProcess: () => true };
  device._previousMoisture = null;
  device._previousTemperature = null;
  device._previousBattery = null;
  device._soilInference = null;
  device._sanity = new SanityFilter({ maxDeviation: 0.60 });
  Object.defineProperty(device, 'sanityFilter', { get: () => device._sanity });
  device.getSetting = (key) => key === 'zb_manufacturer_name' ? mfr : undefined;
  device.getData = () => ({ id: `dev-${mfr}`, manufacturerName: mfr, productId: 'TS0601' });
  device.getStoreValue = () => undefined;
  device.setStoreValue = () => Promise.resolve();
  device.getCapabilityValue = (cap) => cap in device._capValues ? device._capValues[cap] : null;
  device.hasCapability = (cap) => ['measure_humidity.soil', 'measure_temperature', 'alarm_water', 'measure_battery'].includes(cap);
  device.log = () => {};
  device.error = () => {};
  device._blockBizarreValue = () => false;
  device._applyCalibration = (_cap, v) => v;
  device._triggerCustomFlowsIfNeeded = () => Promise.resolve();

  const origProto = Object.getPrototypeOf(TuyaZigbeeDevice.prototype);
  const origSet = origProto.setCapabilityValue;
  const origRecord = DeviceTelemetryEstimator.record;
  device._installSuperStub = () => {
    origProto.setCapabilityValue = async function (cap, val) {
      this._capValues[cap] = val;
      this._capHistory.push([cap, val]);
    };
    DeviceTelemetryEstimator.record = () => Promise.resolve();
  };
  device._restoreSuperStub = () => {
    origProto.setCapabilityValue = origSet;
    DeviceTelemetryEstimator.record = origRecord;
  };
  return device;
}

async function sendDp3(device, value, ageMs = 6000) {
  if (device._capUpdateTracker['measure_humidity.soil']) {
    device._capUpdateTracker['measure_humidity.soil'].time -= ageMs;
  }
  device._handleDP(3, value);
  if (device._lastMoistureDp) { device._lastMoistureDp.at -= ageMs; }
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
}

describe('P3684 soil_sensor SanityFilter bypass on non-SGS01Z probes (#850)', () => {
  it('accepts single 0% -> 97% -> 0% step changes on _TZE204_myd45weu after 3 steady readings', async () => {
    const dev = makeSoilDevice('_TZE204_myd45weu');
    dev._installSuperStub();
    try {
      // Seed 3 dry readings in SanityFilter history (median=0, threshold=1.0)
      dev._sanity.filter('dev-_TZE204_myd45weu', 'measure_humidity.soil', 0);
      dev._sanity.filter('dev-_TZE204_myd45weu', 'measure_humidity.soil', 0);
      dev._sanity.filter('dev-_TZE204_myd45weu', 'measure_humidity.soil', 0);
      await sendDp3(dev, 0);
      assert.strictEqual(dev.getCapabilityValue('measure_humidity.soil'), 0);

      // Single water-cup test frame: 97% must land immediately (not rejected as OUTLIER_DEVIATION)
      await sendDp3(dev, 97);
      assert.strictEqual(dev.getCapabilityValue('measure_humidity.soil'), 97);

      // Seed 3 wet readings in SanityFilter history (median=97) then pull out of water (0%)
      dev._sanity.filter('dev-_TZE204_myd45weu', 'measure_humidity.soil', 97);
      dev._sanity.filter('dev-_TZE204_myd45weu', 'measure_humidity.soil', 97);
      dev._sanity.filter('dev-_TZE204_myd45weu', 'measure_humidity.soil', 97);
      await sendDp3(dev, 0);
      assert.strictEqual(dev.getCapabilityValue('measure_humidity.soil'), 0);
    } finally {
      dev._restoreSuperStub();
    }
  });

  it('bypasses 5s throttle for rapid measure_humidity.soil changes via SIGNIFICANT', async () => {
    const dev = makeSoilDevice('_TZE204_myd45weu');
    dev._installSuperStub();
    try {
      await dev.safeSetCapabilityValue('measure_humidity.soil', 0, { skipSanityFilter: true });
      assert.strictEqual(dev.getCapabilityValue('measure_humidity.soil'), 0);
      // Immediate second write (0ms elapsed < 5000ms throttle) with delta >= 2 must bypass throttle
      await dev.safeSetCapabilityValue('measure_humidity.soil', 97, { skipSanityFilter: true });
      assert.strictEqual(dev.getCapabilityValue('measure_humidity.soil'), 97);
    } finally {
      dev._restoreSuperStub();
    }
  });

  it('keeps SanityFilter outlier protection active on SGS01Z _TZE284_aao3yzhs (P3556 guard)', async () => {
    const dev = makeSoilDevice('_TZE284_aao3yzhs');
    dev._installSuperStub();
    try {
      // Seed 3 steady readings around 20% through real safeSetCapabilityValue
      await dev.safeSetCapabilityValue('measure_humidity.soil', 20);
      dev._capUpdateTracker['measure_humidity.soil'].time -= 10000;
      await dev.safeSetCapabilityValue('measure_humidity.soil', 21);
      dev._capUpdateTracker['measure_humidity.soil'].time -= 10000;
      await dev.safeSetCapabilityValue('measure_humidity.soil', 20);
      dev._capUpdateTracker['measure_humidity.soil'].time -= 10000;
      // Single spike to 97% via SGS01Z _handleDP must still be rejected by SanityFilter to median 20%
      await sendDp3(dev, 97);
      assert.strictEqual(dev.getCapabilityValue('measure_humidity.soil'), 20);
    } finally {
      dev._restoreSuperStub();
    }
  });
});
