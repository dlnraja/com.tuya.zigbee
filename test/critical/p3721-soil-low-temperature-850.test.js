'use strict';
// GH#850: QT-07S reports whole degrees on DP5. Z2M TS0601_soil passes DP5 raw;
// ZHA tuya_temperature(dp_id=5) and deCONZ _TZE200_myd45weu_soil_sensor.json also
// forward the reported value. Relative outlier filtering must not hide cold readings.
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

async function replay(seq, realBounds = false) {
  const dev = makeSoilDevice('_TZE204_myd45weu');
  dev._installSuperStub();
  if (realBounds) { dev._blockBizarreValue = TuyaZigbeeDevice.prototype._blockBizarreValue; }
  const origNow = Date.now;
  let now = origNow();
  Date.now = () => now;
  const out = [];
  try {
    for (const v of seq) {
      now += 600000;
      dev._handleDP(5, v);
      for (let i = 0; i < 4; i++) { await new Promise((r) => setImmediate(r)); }
      out.push(dev.getCapabilityValue('measure_temperature'));
    }
  } finally {
    Date.now = origNow;
    dev._restoreSuperStub();
  }
  return out;
}

describe('P3721 soil_sensor low temperatures (#850)', () => {
  it('shows gradual cooling through 6 C, zero and negative temperatures', async () => {
    const seq = [10, 10, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0, -1, -2, -5];
    assert.deepStrictEqual(await replay(seq), seq);
  });

  it('shows a sudden cold reading and a sudden warm reading immediately', async () => {
    const seq = [20, 20, 20, 6, 5, 5, 5, 4, 3, 2, 1, 0, -5, 20];
    assert.deepStrictEqual(await replay(seq), seq);
  });

  it('still rejects physically impossible temperatures', async () => {
    assert.deepStrictEqual(await replay([8, 8, 8, -50, 90, 3], true), [8, 8, 8, 8, 8, 3]);
  });
});
