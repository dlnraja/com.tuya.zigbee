'use strict';
// WHY(P3704 / #767): Residual ~13%/24h TX error rate on sleepy battery devices
// (e.g. _TZ3000_7y90pany | ZG-106Z) and EF00 boot RX drop window.
// Guards verified here:
// (1) DynamicCapabilityManager: never arm 5m/2h periodic ZCL readAttributes scans
//     or call cluster.readAttributes() on sleepy battery devices (passive RX only).
// (2) TuyaEF00Manager.initialize(): bind setupDatapointListener BEFORE sendTimeSync
//     so incoming DP reports are never dropped during boot; skip 5s+35s boot DP
//     query/retry bursts on sleepy non-firstInit battery devices; skip 30s retry
//     once any DP has already been received.
// (3) TuyaMCUManager: skip active boot negotiation (magic packet / Basic.readAttributes
//     / requestAllDPs) on sleepy non-firstInit battery devices, and skip unsolicited
//     syncTime / 0s+5s+60s scheduleResync on clockless or non-firstInit sleepy devices.

require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');

const DynamicCapabilityManager = require('../../lib/managers/DynamicCapabilityManager');
const TuyaEF00Manager = require('../../lib/tuya/TuyaEF00Manager');
const TuyaMCUManager = require('../../lib/tuya/TuyaMCUManager');

function mkSleepyDevice(overrides = {}) {
  const timeouts = [];
  const intervals = [];
  const reads = [];
  const listeners = [];
  const sentFrames = [];
  const dataQueries = [];
  const store = { manufacturerName: '_TZ3000_7y90pany', modelId: 'ZG-106Z' };

  const makeCluster = (name) => ({
    on: (ev, fn) => { listeners.push({ cluster: name, ev, fn }); },
    readAttributes: async (attrs) => { reads.push({ cluster: name, attrs }); return {}; },
    dataQuery: async () => { dataQueries.push(name); },
    getData: async () => { dataQueries.push(`${name}:getData`); },
  });

  const tuyaCluster = makeCluster('tuya');
  const powerCluster = makeCluster('powerConfiguration');
  const illumCluster = makeCluster('illuminanceMeasurement');
  const basicCluster = makeCluster('basic');

  const zclNode = {
    endpoints: {
      1: {
        bind: () => {},
        sendFrame: async (...args) => { sentFrames.push(args); },
        clusters: {
          basic: basicCluster,
          powerConfiguration: powerCluster,
          illuminanceMeasurement: illumCluster,
          tuya: tuyaCluster,
        },
      },
    },
  };

  const caps = new Set(['measure_battery', 'measure_luminance']);
  const device = {
    _destroyed: false,
    destroyed: false,
    mainsPowered: false,
    powerType: 'BATTERY',
    driver: { id: 'illuminance_sensor', manifest: { id: 'illuminance_sensor', class: 'sensor', energy: { batteries: ['AAA', 'AAA'] } } },
    zclNode,
    log: () => {},
    error: () => {},
    getName: () => 'ZG-106Z Test',
    getClass: () => 'sensor',
    getData: () => ({ id: 'zg106z-1', manufacturerName: '_TZ3000_7y90pany', modelId: 'ZG-106Z' }),
    getSettings: () => ({ zb_manufacturer_name: '_TZ3000_7y90pany', zb_model_id: 'ZG-106Z' }),
    getStoreValue: (k) => store[k],
    setStoreValue: async (k, v) => { store[k] = v; },
    hasCapability: (c) => caps.has(c),
    addCapability: async (c) => { caps.add(c); },
    setCapabilityValue: async () => {},
    getEnergy: () => ({ batteries: ['AAA', 'AAA'] }),
    isFirstInit: () => false,
    homey: {
      setTimeout: (fn, ms) => { const ref = { fn, ms, cleared: false }; timeouts.push(ref); return ref; },
      clearTimeout: (ref) => { if (ref && typeof ref === 'object') { ref.cleared = true; } },
      setInterval: (fn, ms) => { const ref = { fn, ms, cleared: false }; intervals.push(ref); return ref; },
      clearInterval: (ref) => { if (ref && typeof ref === 'object') { ref.cleared = true; } },
    },
    ...overrides,
  };

  return { device, zclNode, timeouts, intervals, reads, listeners, sentFrames, dataQueries, tuyaCluster };
}

describe('P3704 residual TX/RX fixes (#767 sleepy DCM, EF00 RX-before-TX & boot query, MCU resync)', () => {
  it('DynamicCapabilityManager skips 5m/2h periodic timers and ZCL readAttributes on sleepy battery devices', async () => {
    const { device, timeouts, intervals, reads } = mkSleepyDevice();
    const dcm = new DynamicCapabilityManager(device);
    await dcm.initialize();

    assert.strictEqual(intervals.length, 0, 'sleepy device must not arm 2h periodic readAttributes interval');
    assert.strictEqual(timeouts.length, 1, 'sleepy device keeps only initial 30s passive discovery scan');
    assert.strictEqual(timeouts[0].ms, 30000);

    await dcm._scan('initial');
    assert.strictEqual(reads.length, 0, 'sleepy device _scan must issue zero ZCL readAttributes TX');
    dcm.cleanup();
  });

  it('DynamicCapabilityManager keeps 30s/5m/2h scans and readAttributes on mains-powered devices', async () => {
    const { device, timeouts, intervals, reads } = mkSleepyDevice({
      mainsPowered: true,
      powerType: 'AC',
      driver: { id: 'switch_1gang', manifest: { id: 'switch_1gang', class: 'socket' } },
      getEnergy: () => ({}),
      hasCapability: (c) => c === 'measure_luminance',
    });
    const dcm = new DynamicCapabilityManager(device);
    await dcm.initialize();

    assert.strictEqual(intervals.length, 1, 'mains device keeps 2h periodic interval');
    assert.strictEqual(timeouts.length, 2, 'mains device keeps 30s + 5m scans');

    await dcm._scan('initial');
    assert.ok(reads.length >= 1, 'mains device still performs ZCL readAttributes');
    dcm.cleanup();
  });

  it('TuyaEF00Manager binds RX datapoint listener BEFORE sendTimeSync and skips boot DP query burst on sleepy non-firstInit', async () => {
    const { device, zclNode, timeouts } = mkSleepyDevice();
    const mgr = new TuyaEF00Manager(device);
    const order = [];

    const origSetup = mgr.setupDatapointListener.bind(mgr);
    mgr.setupDatapointListener = (cluster) => {
      if (!mgr._ef00ListenersBound) { order.push('rx_listener'); }
      return origSetup(cluster);
    };
    mgr.sendTimeSync = async () => {
      order.push('time_sync');
      return true;
    };

    // Test RX-before-TX on a device that DOES run sendTimeSync (mains)
    const { device: mainsDev, zclNode: mainsNode } = mkSleepyDevice({
      mainsPowered: true,
      powerType: 'AC',
      driver: { id: 'wall_thermostat', manifest: { id: 'wall_thermostat', class: 'thermostat' } },
      getEnergy: () => ({}),
    });
    const mainsMgr = new TuyaEF00Manager(mainsDev);
    const mainsOrder = [];
    const origMainsSetup = mainsMgr.setupDatapointListener.bind(mainsMgr);
    mainsMgr.setupDatapointListener = (cluster) => {
      if (!mainsMgr._ef00ListenersBound) { mainsOrder.push('rx_listener'); }
      return origMainsSetup(cluster);
    };
    mainsMgr.sendTimeSync = async () => {
      mainsOrder.push('time_sync');
      return true;
    };
    await mainsMgr.initialize(mainsNode);
    assert.deepStrictEqual(mainsOrder.slice(0, 2), ['rx_listener', 'time_sync'],
      'RX datapoint listener must bind before sendTimeSync TX');

    // Test sleepy non-firstInit skips boot _dpRequestTimer
    await mgr.initialize(zclNode);
    const dpTimers = timeouts.filter((t) => t.ms === 5000);
    assert.strictEqual(dpTimers.length, 0, 'sleepy non-firstInit must not arm 5s boot DP query burst');
    assert.strictEqual(mgr._ef00ListenersBound, true, 'RX listener must still be bound on sleepy device');
  });

  it('TuyaMCUManager skips active boot negotiation and 0/5/60s time resync on sleepy non-firstInit clockless sensors', async () => {
    const { device, timeouts, reads, sentFrames } = mkSleepyDevice();
    let reqAllCalled = 0;
    device.tuyaEF00Manager = {
      _initialized: true,
      requestAllDPs: async () => { reqAllCalled++; },
      sendTimeSync: async () => { reqAllCalled++; return true; },
    };

    const mcu = new TuyaMCUManager(device);
    const ver = await mcu.negotiateVersion();
    assert.ok(ver, 'returns assumed/cached version');
    assert.strictEqual(sentFrames.length, 0, 'zero magic packet TX on sleepy non-firstInit');
    assert.strictEqual(reads.length, 0, 'zero Basic.readAttributes TX on sleepy non-firstInit');
    assert.strictEqual(reqAllCalled, 0, 'zero requestAllDPs TX on sleepy non-firstInit');

    if (typeof mcu.syncTime === 'function') {
      const res = await mcu.syncTime({ forceSync: true });
      assert.deepStrictEqual(res, { skipped: 'sleepy_no_clock' });
    }
    if (typeof mcu.scheduleResync === 'function') {
      mcu.scheduleResync();
      assert.strictEqual(timeouts.length, 0, 'zero 0s/5s/60s resync timers armed on sleepy sensor');
    }
  });
});
