'use strict';
// P3556 (diag 8e224a69, SGS01Z _TZE284_aao3yzhs, forum #2302): the soil
// moisture tile froze at 22 % (v9.0.1677: 24 %, v9.0.1682: 32 %) while
// temperature and battery kept moving. Mechanism, confirmed by replay
// (/tmp/sgs01z-replay.js): lib/filter/SanityFilter.js rejects any value
// further than max(|median| x 0.60, 1) from the median AND 1.5x that from
// the EMA, returns the median, and - crucially - a rejected value NEVER
// enters the history, so the median never moves again: a permanent freeze
// (for M = 22, every raw value < 8.8 or > 35.2 is rejected). PR #707 only
// changed the frozen value (24 -> 32), it did not unfreeze anything.
// P3020: require('homey') resolves to the Homey CLI here; install the SDK-shaped
// stub before loading the driver class (see test/_support/homey-stub.js).
require('../_support/homey-stub');
const { describe, it } = require('node:test');
const assert = require('node:assert');
const path = require('path');

const SanityFilter = require('../../lib/filter/SanityFilter');
const SoilSensorDevice = require('../../drivers/soil_sensor/device.js');
const { SoilMoistureInference } = require('../../lib/IntelligentSensorInference');
const TuyaDPDataLogger = require('../../lib/tuya/TuyaDPDataLogger.js');

const tick = () => new Promise((r) => setImmediate(r));

function fakeSoilDevice(mfr, useFilter) {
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
  // Production filter config (app.js): maxDeviation 0.60. Only
  // measure_humidity.soil is routed through the filter here: production
  // DP5 reports are minutes apart, while this test issues them in the same
  // millisecond, which would trip the temperature ROC guard (out of scope).
  device._sanityFilter = useFilter ? new SanityFilter({ maxDeviation: 0.60 }) : null;
  device.safeSetCapabilityValue = (cap, value) => {
    const filtered = device._sanityFilter && cap === 'measure_humidity.soil'
      ? device._sanityFilter.filter('sgs01z-test', cap, value)
      : value;
    device._capValues[cap] = filtered;
    device._capabilitySets.push([cap, filtered]);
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

// Real reports are minutes apart; F5 drops an identical moisture DP < 1000 ms
// after the previous one, so age the dedupe stamp between simulated reports.
function moistureDP(device, dp, value) {
  device._handleDP(dp, value);
  if (device._lastMoistureDp) {device._lastMoistureDp.at -= 2000;}
}

describe('P3556 SanityFilter unfreezes on a repeated step change (F1)', () => {
  it('reproduces the freeze, then unfreezes on the 3rd identical rejection', () => {
    // Production config: maxDeviation 0.60 (app.js).
    const filter = new SanityFilter({ maxDeviation: 0.60 });
    const reasons = [];
    filter.on('discard', (e) => reasons.push(e.reason));
    // Stable history at 32 % (the v9.0.1682 frozen value after #707).
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 32), 32);
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 32), 32);
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 32), 32);
    // Watering: DP3 = 70 % repeated. Unpatched code returns 32 forever.
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 70), 32);
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 70), 32);
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 70), 70);
    // Once accepted, the new level sticks.
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 70), 70);
    assert.deepStrictEqual(reasons, ['OUTLIER_DEVIATION', 'OUTLIER_DEVIATION', 'OUTLIER_STREAK_ACCEPT']);
  });

  it('a lone spike stays rejected and does not build a streak', () => {
    const filter = new SanityFilter({ maxDeviation: 0.60 });
    filter.filter('dev1', 'measure_humidity.soil', 32);
    filter.filter('dev1', 'measure_humidity.soil', 32);
    filter.filter('dev1', 'measure_humidity.soil', 32);
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 70), 32);
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 32), 32);
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 70), 32);
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 33), 33);
  });

  it('near-equal repeats (+/-2, sensor jitter) count as one step', () => {
    const filter = new SanityFilter({ maxDeviation: 0.60 });
    filter.filter('dev1', 'measure_humidity.soil', 32);
    filter.filter('dev1', 'measure_humidity.soil', 32);
    filter.filter('dev1', 'measure_humidity.soil', 32);
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 70), 32);
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 71), 32);
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 69), 69);
  });

  it('scattered values never accumulate a streak', () => {
    const filter = new SanityFilter({ maxDeviation: 0.60 });
    filter.filter('dev1', 'measure_humidity.soil', 32);
    filter.filter('dev1', 'measure_humidity.soil', 32);
    filter.filter('dev1', 'measure_humidity.soil', 32);
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 70), 32);
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 80), 32);
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 90), 32);
    assert.strictEqual(filter.filter('dev1', 'measure_humidity.soil', 32), 32);
  });
});

describe('P3556 end to end: repeated DP3=70 follows the tile (F1+F2)', () => {
  it('watering unfreezes the tile frozen at 32 and resyncs the inference', async () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs', true);
    moistureDP(device, 3, 32);
    moistureDP(device, 3, 32);
    moistureDP(device, 3, 32);
    assert.deepStrictEqual(soilSets(device), [32, 32, 32]);
    assert.strictEqual(device.getCapabilityValue('measure_humidity.soil'), 32);

    // 1st watering report: validated 70, rejected by the filter, tile 32.
    moistureDP(device, 3, 70);
    await tick();
    assert.strictEqual(device.getCapabilityValue('measure_humidity.soil'), 32);
    // F2: the inference resyncs on the displayed 32 instead of ratcheting to 70.
    assert.strictEqual(device._soilInference._lastValidMoisture, 32);

    // 2nd identical report: still rejected, still 32.
    moistureDP(device, 3, 70);
    await tick();
    assert.strictEqual(device.getCapabilityValue('measure_humidity.soil'), 32);
    assert.strictEqual(device._soilInference._lastValidMoisture, 32);

    // 3rd identical report: the streak accepts it, the tile follows.
    moistureDP(device, 3, 70);
    await tick();
    assert.strictEqual(device.getCapabilityValue('measure_humidity.soil'), 70);
    assert.strictEqual(device._soilInference._lastValidMoisture, 70);

    // The new level sticks.
    moistureDP(device, 3, 70);
    await tick();
    assert.strictEqual(device.getCapabilityValue('measure_humidity.soil'), 70);
    assert.deepStrictEqual(soilSets(device), [32, 32, 32, 32, 32, 70, 70]);
  });
});

describe('P3556 resyncMoisture tracks the displayed tile (F2)', () => {
  it('after resync, the next jump is measured from the tile, not the ratchet', () => {
    const inf = new SoilMoistureInference({ log() {} }, { maxMoistureJump: 25 });
    assert.strictEqual(inf.validateMoisture(32, null), 32);
    // Jump 32 -> 70 is accepted (<= 40), the inference now believes 70...
    assert.strictEqual(inf.validateMoisture(70, null), 70);
    assert.strictEqual(inf._lastValidMoisture, 70);
    // ...but the tile stayed at 32 (filter gel): resync on the displayed value.
    inf.resyncMoisture(32);
    assert.strictEqual(inf._lastValidMoisture, 32);
    // From the tile's 32, a 97 % report is a 65-point jump: smoothed to 42.
    // Without the resync it would have been accepted raw (jump 27 from 70).
    assert.strictEqual(inf.validateMoisture(97, null), 42);
  });

  it('resyncMoisture ignores garbage and clamps to 0-100', () => {
    const inf = new SoilMoistureInference({ log() {} }, { maxMoistureJump: 25 });
    inf.validateMoisture(50, null);
    inf.resyncMoisture(NaN);
    assert.strictEqual(inf._lastValidMoisture, 50);
    inf.resyncMoisture('70');
    assert.strictEqual(inf._lastValidMoisture, 50);
    inf.resyncMoisture(150);
    assert.strictEqual(inf._lastValidMoisture, 100);
    inf.resyncMoisture(-5);
    assert.strictEqual(inf._lastValidMoisture, 0);
  });
});

describe('P3556 logger does not write driver-owned DPs (F3)', () => {
  function fakeLoggerDevice(dpMappings) {
    const device = {
      homey: {},
      log() {},
      error() {},
      tuyaEF00Manager: null,
      zclNode: undefined,
      getData: () => ({ ieeeAddress: '00:00:00:00:00:00:00:00', manufacturerName: '_TZE284_aao3yzhs', modelId: 'TS0601' }),
      getCapabilities: () => ['measure_temperature'],
      hasCapability: (cap) => cap === 'measure_temperature',
      getSetting: () => undefined,
      getStoreValue: () => null,
      setStoreValue: async () => {},
      dpMappings,
      _sets: [],
      setCapabilityValue: async (cap, value) => { device._sets.push([cap, value]); },
    };
    return device;
  }

  it('DP3 owned by the soil driver no longer flickers measure_temperature', () => {
    const device = fakeLoggerDevice({ 3: { capability: 'measure_humidity.soil' } });
    const logger = new TuyaDPDataLogger(device);
    logger._autoUpdateCapability(3, 97);
    assert.deepStrictEqual(device._sets, []);
  });

  it('control: without driver ownership, DP3 still maps to measure_temperature', () => {
    const device = fakeLoggerDevice({});
    const logger = new TuyaDPDataLogger(device);
    logger._autoUpdateCapability(3, 97);
    assert.deepStrictEqual(device._sets, [['measure_temperature', 9.7]]);
  });

  it('the guard is per-DP: an unowned DP is still written', () => {
    const device = fakeLoggerDevice({ 3: { capability: 'measure_humidity.soil' } });
    const logger = new TuyaDPDataLogger(device);
    logger._autoUpdateCapability(18, 97);
    assert.deepStrictEqual(device._sets, [['measure_temperature', 9.7]]);
  });
});

describe('P3556 temperature activity is real (F4)', () => {
  it('a real temperature move lets a big moisture jump through', () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs', false);
    device._handleDP(3, 18);
    device._handleDP(5, 227); // 22.7 C
    device._handleDP(5, 255); // 25.5 C: a real 2.8 C move (cold water)
    device._handleDP(3, 97);
    assert.deepStrictEqual(soilSets(device), [18, 97]);
  });

  it('a 0.4 C drift does NOT count as temperature activity (P3537 lock)', () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs', false);
    device._handleDP(5, 227); // 22.7 C, as in the 21:59:46 frame
    device._handleDP(3, 18);
    device._handleDP(5, 231); // 23.1 C, as in the 22:00:52 frame
    device._handleDP(3, 97);
    assert.deepStrictEqual(soilSets(device), [18, 28]);
  });
});

describe('P3556 duplicate moisture deliveries are ignored (F5)', () => {
  it('triple delivery of DP3=97 ratchets only once', () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs', false);
    device._handleDP(3, 18);
    device._handleDP(3, 97); // smoothed 18 -> 28 (jump 79 > 40)
    // The same frame delivered twice more within 50 ms (P0/P1/P3 paths).
    device._handleDP(3, 97);
    device._handleDP(3, 97);
    assert.deepStrictEqual(soilSets(device), [18, 28]);
    assert.strictEqual(device._soilInference._lastValidMoisture, 28);
  });

  it('distinct values always pass, and the same value passes after the window', () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs', false);
    device._handleDP(3, 70);
    device._handleDP(3, 70); // duplicate < 1000 ms: dropped
    device._handleDP(3, 71); // distinct: passes
    assert.deepStrictEqual(soilSets(device), [70, 71]);
    device._lastMoistureDp.at -= 2000; // > 1000 ms later
    device._handleDP(3, 70);
    assert.deepStrictEqual(soilSets(device), [70, 71, 70]);
  });
});
