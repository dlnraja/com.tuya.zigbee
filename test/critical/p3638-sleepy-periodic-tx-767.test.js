'use strict';
// WHY(P3638 / #767): Dec 18 diagnostic on v9.0.1718 showed 51% TX error rate on
// sleepy ZG-106Z / _TZ3000_7y90pany. Audit found 4 remaining unguarded TX paths:
// (1) UnifiedSensorBase._setupCapabilityPollingFallback (15-60m ZCL poll timer
//     armed whenever configureReporting fails while asleep) + boot ZCL read/cfg,
// (2) PeriodicAutoEnricherMixin (10m + 4h ZCL readAttributes on all sensors),
// (3) TuyaEF00Manager._startWatchdogPing (4h basic.readAttributes router ping)
//     and scheduleDailySync (3 AM time sync on clockless sleepy sensors),
// (4) illuminance_sensor boot configureReporting retried on every app restart.
// Behavioural tests drive the real modules with no source regex.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');

const PeriodicAutoEnricherMixin = require('../../lib/mixins/PeriodicAutoEnricherMixin');
const TuyaEF00Manager = require('../../lib/tuya/TuyaEF00Manager');
const { UnifiedSensorBase } = require('../../lib/devices/UnifiedSensorBase');
const IlluminanceSensorDevice = require('../../drivers/illuminance_sensor/device');

function mkSleepySensor(extra = {}) {
  const intervals = [];
  const timeouts = [];
  const reads = [];
  const cfgCalls = [];
  const illuminanceCluster = {
    on: () => {},
    readAttributes: async (attrs) => { reads.push({ cluster: 'illuminanceMeasurement', attrs }); return {}; },
    configureReporting: async (cfg) => { cfgCalls.push(cfg); },
  };
  const powerCluster = {
    on: () => {},
    readAttributes: async (attrs) => { reads.push({ cluster: 'powerConfiguration', attrs }); return {}; },
    configureReporting: async (cfg) => { cfgCalls.push(cfg); },
  };
  const basicCluster = {
    readAttributes: async (attrs) => { reads.push({ cluster: 'basic', attrs }); return {}; },
  };
  const device = Object.assign({
    _destroyed: false,
    mainsPowered: false,
    powerType: 'BATTERY',
    driver: {
      id: 'illuminance_sensor',
      manifest: { id: 'illuminance_sensor', class: 'sensor', energy: { batteries: ['CR2450', 'CR2032'] } },
    },
    homey: {
      setInterval: (fn, ms) => { const h = { fn, ms }; intervals.push(h); return h; },
      clearInterval: () => {},
      setTimeout: (fn, ms) => { const h = { fn, ms }; timeouts.push(h); return h; },
      clearTimeout: () => {},
    },
    log: () => {},
    error: () => {},
    hasCapability: (c) => c === 'measure_luminance' || c === 'measure_battery',
    getCapabilityValue: () => null,
    safeSetCapabilityValue: async () => {},
    getSetting: (k) => k === 'zb_model_id' ? 'ZG-106Z' : k === 'zb_manufacturer_name' ? '_TZ3000_7y90pany' : null,
    getSettings: () => ({ zb_model_id: 'ZG-106Z', zb_manufacturer_name: '_TZ3000_7y90pany' }),
    getData: () => ({ modelId: 'ZG-106Z', manufacturerName: '_TZ3000_7y90pany' }),
    getStore: () => ({}),
    getStoreValue: () => null,
    setStoreValue: async () => {},
    isFirstInit: () => false,
    zclNode: {
      endpoints: {
        1: {
          clusters: {
            basic: basicCluster,
            illuminanceMeasurement: illuminanceCluster,
            powerConfiguration: powerCluster,
          },
        },
      },
    },
  }, extra);
  return { device, intervals, timeouts, reads, cfgCalls, illuminanceCluster, powerCluster, basicCluster };
}

describe('P3638 sleepy-battery periodic & boot TX suppression (#767)', () => {
  it('PeriodicAutoEnricherMixin: zero timers and zero ZCL reads on sleepy sensor', async () => {
    const { device, intervals, timeouts, reads } = mkSleepySensor();
    Object.assign(device, PeriodicAutoEnricherMixin);
    device.initPeriodicAutoEnricher();
    assert.strictEqual(intervals.length, 0);
    assert.strictEqual(timeouts.length, 0);
    await device._refreshExistingValues();
    assert.strictEqual(reads.length, 0);
  });

  it('PeriodicAutoEnricherMixin: still arms timers on mains-powered device', () => {
    const { device, intervals, timeouts } = mkSleepySensor({ mainsPowered: true, powerType: 'AC' });
    Object.assign(device, PeriodicAutoEnricherMixin);
    device.initPeriodicAutoEnricher();
    assert.strictEqual(intervals.length, 1);
    assert.strictEqual(timeouts.length, 1);
  });

  it('UnifiedSensorBase._setupCapabilityPollingFallback: zero timers on sleepy sensor', () => {
    const { device, intervals, powerCluster } = mkSleepySensor();
    UnifiedSensorBase.prototype._setupCapabilityPollingFallback.call(
      device, powerCluster, 'powerConfiguration', 'measure_battery', (v) => v, 'batteryPercentageRemaining', { maxInterval: 900 }
    );
    assert.strictEqual(intervals.length, 0);
    assert.strictEqual(device._capPollTimers, undefined);
  });

  it('UnifiedSensorBase._setupCapabilityPollingFallback: still arms on mains device', () => {
    const { device, intervals, powerCluster } = mkSleepySensor({ mainsPowered: true, powerType: 'AC' });
    UnifiedSensorBase.prototype._setupCapabilityPollingFallback.call(
      device, powerCluster, 'powerConfiguration', 'measure_battery', (v) => v, 'batteryPercentageRemaining', { maxInterval: 900 }
    );
    assert.strictEqual(intervals.length, 1);
  });

  it('TuyaEF00Manager._startWatchdogPing: zero 4h basic.readAttributes timer on sleepy sensor', () => {
    const { device, intervals } = mkSleepySensor();
    const mgr = new TuyaEF00Manager(device);
    mgr._startWatchdogPing(device.zclNode);
    assert.strictEqual(intervals.length, 0);
  });

  it('TuyaEF00Manager._startWatchdogPing: still arms on mains router', () => {
    const { device, intervals } = mkSleepySensor({ mainsPowered: true, powerType: 'AC' });
    const mgr = new TuyaEF00Manager(device);
    mgr._startWatchdogPing(device.zclNode);
    assert.strictEqual(intervals.length, 1);
  });

  it('TuyaEF00Manager.scheduleDailySync: skips 3 AM sync on clockless sleepy sensor, keeps TRV', () => {
    const sleepy = mkSleepySensor();
    const mgrSleepy = new TuyaEF00Manager(sleepy.device);
    mgrSleepy.scheduleDailySync(sleepy.device.zclNode);
    assert.strictEqual(sleepy.timeouts.length, 0);

    const trv = mkSleepySensor({
      forceActiveTuyaMode: true,
      driver: { id: 'thermostat_trv', manifest: { id: 'thermostat_trv', class: 'thermostat', energy: { batteries: ['AA', 'AA'] } } },
    });
    const mgrTrv = new TuyaEF00Manager(trv.device);
    mgrTrv.scheduleDailySync(trv.device.zclNode);
    assert.strictEqual(trv.timeouts.length, 1);
  });

  it('illuminance_sensor._setupIlluminanceCluster: skips configureReporting on non-first sleepy boot, allows first init', async () => {
    const nonFirst = mkSleepySensor({ isFirstInit: () => false });
    await IlluminanceSensorDevice.prototype._setupIlluminanceCluster.call(nonFirst.device, nonFirst.device.zclNode);
    assert.strictEqual(nonFirst.cfgCalls.length, 0);

    const firstInit = mkSleepySensor({ isFirstInit: () => true });
    await IlluminanceSensorDevice.prototype._setupIlluminanceCluster.call(firstInit.device, firstInit.device.zclNode);
    assert.strictEqual(firstInit.cfgCalls.length, 1);
  });
});
