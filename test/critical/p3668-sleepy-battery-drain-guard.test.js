'use strict';
// WHY(P3668): Eliminate remaining sleepy-battery TX drain paths across all 3 tracks
// (bastien-home, master, stable-v5) found during Bastien's TS0043 (_TZ3000_vsxvaj9i)
// 14% -> 2% battery drain / 38% TX error audit:
// (1) ZigbeeProtocolPatchManager: _hardenReporting, _patchLegrand, _patchXiaomi/_xiaomiPing
// (2) BaseUnifiedDevice: hardcoded '5.5.824' lastConfiguredVersion + _shouldConfigureReporting,
//     _fallbackClusterBinding, setupStandardBatteryMonitoring, configureStandardBatteryReporting
// (3) ZigbeeResilience: needsRebind / rebind('silence') on battery devices
// (4) RawClusterFallback: cluster.bind / _deferClusterRead on sleepy devices after first init
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');

const ZigbeeProtocolPatchManager = require('../../lib/zigbee/ZigbeeProtocolPatchManager');
const BaseUnifiedDevice = require('../../lib/devices/BaseUnifiedDevice');
const { ZigbeeResilience } = require('../../lib/reliability/ZigbeeResilience');
const RawClusterFallback = require('../../lib/clusters/RawClusterFallback');

function mkDevice(extra = {}) {
  const calls = {
    configureReporting: [],
    readAttributes: [],
    bind: [],
    intervals: [],
    timeouts: [],
    store: new Map(),
    caps: new Map(),
    listeners: new Map(),
  };

  function makeCluster(name) {
    return {
      NAME: name,
      listenerCount: () => 0,
      on: (evt, fn) => {
        const list = calls.listeners.get(`${name}.${evt}`) || [];
        list.push(fn);
        calls.listeners.set(`${name}.${evt}`, list);
      },
      bind: async () => { calls.bind.push(name); },
      configureReporting: async (cfg) => { calls.configureReporting.push({ name, cfg }); },
      readAttributes: async (attrs) => { calls.readAttributes.push({ name, attrs }); return {}; },
    };
  }

  const clusters = {
    basic: makeCluster('basic'),
    onOff: makeCluster('onOff'),
    powerConfiguration: makeCluster('powerConfiguration'),
    temperatureMeasurement: makeCluster('temperatureMeasurement'),
    msTemperatureMeasurement: makeCluster('msTemperatureMeasurement'),
    relativeHumidity: makeCluster('relativeHumidity'),
  };

  const device = Object.assign({
    _destroyed: false,
    mainsPowered: false,
    powerType: 'BATTERY',
    driver: {
      id: 'button_wireless_3',
      manifest: { id: 'button_wireless_3', class: 'button', energy: { batteries: ['CR2032'] } },
    },
    homey: {
      setInterval: (fn, ms) => { const h = { fn, ms }; calls.intervals.push(h); return h; },
      clearInterval: () => {},
      setTimeout: (fn, ms) => { const h = { fn, ms }; calls.timeouts.push(h); return h; },
      clearTimeout: () => {},
    },
    log: () => {},
    error: () => {},
    hasCapability: (c) => c === 'measure_battery' || c === 'measure_temperature',
    getSetting: (k) => {
      if (k === 'zb_manufacturer_name') {return '_TZ3000_vsxvaj9i';}
      if (k === 'zb_model_id') {return 'TS0043';}
      return null;
    },
    getStoreValue: (k) => calls.store.get(k),
    setStoreValue: async (k, v) => { calls.store.set(k, v); },
    safeSetCapabilityValue: async (k, v) => { calls.caps.set(k, v); },
    _shouldThrottleBattery: () => false,
    isFirstInit: () => false,
    zclNode: { endpoints: { 1: { clusters } } },
  }, extra);

  return { device, calls, clusters };
}

describe('P3668 sleepy-battery TX drain guards', () => {
  it('ZigbeeProtocolPatchManager skips reporting and keepalive TX on sleepy battery devices', () => {
    const { device, calls } = mkDevice();
    const mgr = new ZigbeeProtocolPatchManager(device);
    mgr._hardenReporting();
    mgr._patchLegrand();
    mgr._patchXiaomi();
    mgr._xiaomiPing();
    assert.strictEqual(calls.configureReporting.length, 0);
    assert.strictEqual(calls.readAttributes.length, 0);
    assert.strictEqual(calls.intervals.length, 0);
  });

  it('ZigbeeProtocolPatchManager keeps reporting active on mains-powered devices', () => {
    const { device, calls } = mkDevice({
      mainsPowered: true,
      powerType: 'AC',
      driver: { id: 'switch_1gang', manifest: { id: 'switch_1gang', class: 'socket' } },
      hasCapability: (c) => c === 'onoff',
    });
    const mgr = new ZigbeeProtocolPatchManager(device);
    mgr._hardenReporting();
    mgr._patchLegrand();
    assert.strictEqual(calls.configureReporting.length, 2);
    assert.strictEqual(calls.configureReporting[0].name, 'onOff');
    assert.strictEqual(calls.configureReporting[1].name, 'onOff');
  });

  it('BaseUnifiedDevice._shouldConfigureReporting skips sleepy battery devices and matches current version on mains', () => {
    const sleepy = mkDevice();
    assert.strictEqual(BaseUnifiedDevice.prototype._shouldConfigureReporting.call(sleepy.device), false);

    const mains = mkDevice({
      mainsPowered: true,
      powerType: 'AC',
      driver: { id: 'switch_1gang', manifest: { id: 'switch_1gang', class: 'socket' } },
      hasCapability: (c) => c === 'onoff',
      _getCurrentAppVersion: BaseUnifiedDevice.prototype._getCurrentAppVersion,
    });
    const version = mains.device._getCurrentAppVersion();
    assert.ok(typeof version === 'string' && version.length > 0 && version !== '5.5.824');
    mains.calls.store.set('lastConfiguredVersion', version);
    mains.calls.store.set('hasReceivedData', true);
    assert.strictEqual(BaseUnifiedDevice.prototype._shouldConfigureReporting.call(mains.device), false);

    mains.calls.store.set('lastConfiguredVersion', '5.5.824');
    assert.strictEqual(BaseUnifiedDevice.prototype._shouldConfigureReporting.call(mains.device), true);
  });

  it('BaseUnifiedDevice skips fallback bind and active battery setup on sleepy devices after first init', async () => {
    const sleepy = mkDevice();
    await BaseUnifiedDevice.prototype._fallbackClusterBinding.call(sleepy.device);
    const mon = await BaseUnifiedDevice.prototype.setupStandardBatteryMonitoring.call(sleepy.device);
    assert.strictEqual(mon, false);
    assert.strictEqual(sleepy.calls.bind.length, 0);
    assert.strictEqual(sleepy.calls.readAttributes.length, 0);
    assert.strictEqual(sleepy.calls.configureReporting.length, 0);

    const first = mkDevice({ isFirstInit: () => true });
    await BaseUnifiedDevice.prototype._fallbackClusterBinding.call(first.device);
    const firstMon = await BaseUnifiedDevice.prototype.setupStandardBatteryMonitoring.call(first.device);
    assert.strictEqual(firstMon, true);
    assert.ok(first.calls.bind.length > 0);
    assert.strictEqual(first.calls.readAttributes.length, 1);
    assert.strictEqual(first.calls.configureReporting.length, 1);
  });

  it('BaseUnifiedDevice.configureStandardBatteryReporting keeps passive listener without TX on sleepy devices', async () => {
    const sleepy = mkDevice();
    await BaseUnifiedDevice.prototype.configureStandardBatteryReporting.call(sleepy.device);
    assert.strictEqual(sleepy.calls.configureReporting.length, 0);
    const listeners = sleepy.calls.listeners.get('powerConfiguration.attr.batteryPercentageRemaining') || [];
    assert.strictEqual(listeners.length, 1);
    await listeners[0](160);
    assert.strictEqual(sleepy.calls.caps.get('measure_battery'), 80);

    const skipProfile = mkDevice({
      mainsPowered: true,
      powerType: 'AC',
      isFirstInit: () => true,
      getDeviceProfile: () => ({ skipBatteryReporting: true }),
    });
    await BaseUnifiedDevice.prototype.configureStandardBatteryReporting.call(skipProfile.device);
    assert.strictEqual(skipProfile.calls.configureReporting.length, 0);
  });

  it('ZigbeeResilience suppresses silence-driven rebind on sleepy battery devices only', async () => {
    let t = 1e9;
    let rebindCalls = 0;
    const sleepyDev = mkDevice({ _reconfigureAttributeReporting: async () => { rebindCalls++; } }).device;
    const zrSleepy = new ZigbeeResilience(sleepyDev, { now: () => t });
    zrSleepy.noteRx(t);
    t += 10 * 3600 * 1000;
    assert.strictEqual(zrSleepy.needsRebind(), false);
    assert.deepStrictEqual(await zrSleepy.rebind('silence'), []);
    assert.strictEqual(rebindCalls, 0);

    let mainsCalls = 0;
    const mainsDev = mkDevice({
      mainsPowered: true,
      powerType: 'AC',
      driver: { id: 'switch_1gang', manifest: { id: 'switch_1gang', class: 'socket' } },
      hasCapability: () => false,
      _reconfigureAttributeReporting: async () => { mainsCalls++; },
    }).device;
    const zrMains = new ZigbeeResilience(mainsDev, { now: () => t });
    zrMains.noteRx(t);
    t += 5 * 600 * 1000;
    assert.strictEqual(zrMains.needsRebind(), true);
    assert.deepStrictEqual(await zrMains.rebind('silence'), ['reporting']);
    assert.strictEqual(mainsCalls, 1);
  });

  it('RawClusterFallback skips bind and deferred read/config TX on sleepy devices while staying passive', async () => {
    const { device, calls, clusters } = mkDevice();
    const fallback = new RawClusterFallback(device);
    await fallback._attachListener(clusters.temperatureMeasurement, 'temperatureMeasurement', 1, 'temp_key');
    assert.strictEqual(calls.bind.length, 0);
    assert.strictEqual(calls.timeouts.length, 0);
    assert.strictEqual(calls.readAttributes.length, 0);
    assert.strictEqual(calls.configureReporting.length, 0);

    const listeners = calls.listeners.get('temperatureMeasurement.attr') || [];
    assert.strictEqual(listeners.length, 1);
    listeners[0]('measuredValue', 2150);
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(calls.caps.get('measure_temperature'), 21.5);
  });

  it('RawClusterFallback keeps bind and deferred read/config active on mains and first init', async () => {
    const mains = mkDevice({
      mainsPowered: true,
      powerType: 'AC',
      driver: { id: 'switch_1gang', manifest: { id: 'switch_1gang', class: 'socket' } },
      hasCapability: (c) => c === 'measure_temperature',
    });
    const fbMains = new RawClusterFallback(mains.device);
    await fbMains._attachListener(mains.clusters.temperatureMeasurement, 'temperatureMeasurement', 1, 'temp_mains');
    assert.strictEqual(mains.calls.bind.length, 1);
    assert.strictEqual(mains.calls.timeouts.length, 1);

    const first = mkDevice({ isFirstInit: () => true });
    const fbFirst = new RawClusterFallback(first.device);
    await fbFirst._attachListener(first.clusters.temperatureMeasurement, 'temperatureMeasurement', 1, 'temp_first');
    assert.strictEqual(first.calls.bind.length, 1);
    assert.strictEqual(first.calls.timeouts.length, 1);
  });
});
