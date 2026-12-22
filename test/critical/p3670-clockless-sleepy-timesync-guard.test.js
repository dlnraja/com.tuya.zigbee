'use strict';
// WHY(P3670): Diag 23607d1e-9a8e-4227-976d-74357cc454a4 (v9.0.1731, forum #2360)
// showed two button_emergency_sos devices running GlobalTimeSyncEngine.syncTime()
// with no EF00 cluster and burning 38s through the fallback chain before logging
// "[TIME] Sync failed: no TX path". Clockless sleepy battery devices must not arm
// unsolicited periodic timers or send unsolicited time sync TX, while device-initiated
// mcuSyncTime requests and clocked/mains devices continue to work normally.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');

const { isSleepyNoClock } = require('../../lib/zigbee/TimeClusterPolicy');
const GlobalTimeSyncEngine = require('../../lib/tuya/GlobalTimeSyncEngine');

function mkDevice(extra = {}) {
  const intervals = [];
  const txCalls = [];
  const device = Object.assign({
    _destroyed: false,
    mainsPowered: false,
    powerType: 'BATTERY',
    driver: {
      id: 'button_emergency_sos',
      manifest: { id: 'button_emergency_sos', class: 'button', energy: { batteries: ['CR2032'] } },
    },
    homey: {
      setInterval: (fn, ms) => { const h = { fn, ms }; intervals.push(h); return h; },
      clearInterval: () => {},
      setTimeout: (fn) => { fn(); return {}; },
      clearTimeout: () => {},
    },
    log: () => {},
    error: () => {},
    hasCapability: (c) => c === 'measure_battery',
    getSetting: () => '',
    getSettings: () => ({}),
    getData: () => ({}),
    getStore: () => ({}),
    getStoreValue: () => null,
    setStoreValue: async () => {},
    tuyaEF00Manager: null,
  }, extra);

  return { device, intervals, txCalls };
}

describe('P3670 clockless sleepy GlobalTimeSyncEngine guards', () => {
  it('TimeClusterPolicy.isSleepyNoClock classifies button_emergency_sos and contact_sensor as clockless', () => {
    assert.strictEqual(isSleepyNoClock({
      driver: { id: 'button_emergency_sos', manifest: { id: 'button_emergency_sos' } },
      getSettings: () => ({}),
      getData: () => ({}),
      getStore: () => ({}),
    }), true);
    assert.strictEqual(isSleepyNoClock({
      driver: { id: 'button_emergency_sos', manifest: { id: 'button_emergency_sos', class: 'button' } },
      getSettings: () => ({}),
      getData: () => ({}),
      getStore: () => ({}),
    }), true);
    assert.strictEqual(isSleepyNoClock({
      driver: { id: 'contact_sensor', manifest: { id: 'contact_sensor', class: 'sensor' } },
      getSettings: () => ({}),
      getData: () => ({}),
      getStore: () => ({}),
    }), true);

    for (const id of ['lcdtemphumidsensor', 'thermostat_trv', 'climate_sensor_zt08']) {
      assert.strictEqual(isSleepyNoClock({
        driver: { id, manifest: { id, class: 'sensor' } },
        getSettings: () => ({}),
        getData: () => ({}),
        getStore: () => ({}),
      }), false, id);
    }
  });

  it('schedulePeriodicSync skips timer on button_emergency_sos and contact_sensor, keeps climate_sensor_zt08', () => {
    const sos = mkDevice();
    new GlobalTimeSyncEngine(sos.device).schedulePeriodicSync({});
    assert.strictEqual(sos.intervals.length, 0);

    const contact = mkDevice({
      driver: { id: 'contact_sensor', manifest: { id: 'contact_sensor', class: 'sensor', energy: { batteries: ['CR2032'] } } },
    });
    new GlobalTimeSyncEngine(contact.device).schedulePeriodicSync({});
    assert.strictEqual(contact.intervals.length, 0);

    const zt08 = mkDevice({
      driver: { id: 'climate_sensor_zt08', manifest: { id: 'climate_sensor_zt08', class: 'sensor', energy: { batteries: ['AAA'] } } },
    });
    new GlobalTimeSyncEngine(zt08.device).schedulePeriodicSync({});
    assert.strictEqual(zt08.intervals.length, 1);
  });

  it('syncTime skips unsolicited force sync on clockless sleepy devices but honors device-requested sync', async () => {
    const { device, txCalls } = mkDevice();
    const zclNode = {
      endpoints: {
        1: {
          clusters: {
            tuya: {
              mcuSyncTime: async (payload) => { txCalls.push(payload); return true; },
            },
          },
        },
      },
    };
    const engine = new GlobalTimeSyncEngine(device);

    const skipped = await engine.syncTime(zclNode, { force: true });
    assert.deepStrictEqual(skipped, { skipped: 'clockless_sleepy' });
    assert.strictEqual(txCalls.length, 0);

    const reqByFlag = await engine.syncTime(zclNode, { force: true, deviceRequested: true });
    assert.strictEqual(reqByFlag.success, true);
    assert.strictEqual(txCalls.length, 1);

    const reqBySeq = await engine.syncTime(zclNode, { sequenceNumber: 1, force: true });
    assert.strictEqual(reqBySeq.success, true);
    assert.strictEqual(txCalls.length, 2);
  });

  it('syncTime fast-exits with no_ef00_tx_path when no EF00 cluster or manager TX path exists', async () => {
    const { device } = mkDevice({
      mainsPowered: true,
      powerType: 'AC',
      driver: { id: 'presence_sensor_radar', manifest: { id: 'presence_sensor_radar', class: 'sensor' } },
      hasCapability: () => false,
    });
    const engine = new GlobalTimeSyncEngine(device);
    const res = await engine.syncTime({ endpoints: { 1: { clusters: {} } } }, { force: true });
    assert.deepStrictEqual(res, { success: false, skipped: 'no_ef00_tx_path' });
  });

  it('syncTime continues to succeed on mains presence_sensor_radar and clocked lcdtemphumidsensor', async () => {
    const calls = [];
    const zclNode = {
      endpoints: {
        1: {
          clusters: {
            tuya: {
              mcuSyncTime: async (payload) => { calls.push(payload); return true; },
            },
          },
        },
      },
    };

    const radar = mkDevice({
      mainsPowered: true,
      powerType: 'AC',
      driver: { id: 'presence_sensor_radar', manifest: { id: 'presence_sensor_radar', class: 'sensor' } },
      hasCapability: () => false,
    });
    const r1 = await new GlobalTimeSyncEngine(radar.device).syncTime(zclNode, { force: true });
    assert.strictEqual(r1.success, true);

    const lcd = mkDevice({
      driver: { id: 'lcdtemphumidsensor', manifest: { id: 'lcdtemphumidsensor', class: 'sensor', energy: { batteries: ['AAA'] } } },
    });
    const r2 = await new GlobalTimeSyncEngine(lcd.device).syncTime(zclNode, { force: true });
    assert.strictEqual(r2.success, true);
    assert.strictEqual(calls.length, 2);
  });
});
