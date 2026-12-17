'use strict';
// WHY(P3634 / #767 hardening): P3631 stopped the forced magic-query and
// aborted the requestAllDPs cascade after a timeout, but verification found
// five holes: (1) a direct periodic requestAllDPs() still sent the first
// dataQuery frame, (2) cascade abort only matched literal "timeout",
// (3) sleepy detection keyed only on measure_battery && !mainsPowered,
// (4) breaker/cascade were regex-tested, not behavioural, (5) the IO facade
// and the 30-min periodic query bypassed the gate entirely. These tests
// drive the real manager/facade/helper - no source regex.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');

const { isSleepyBattery, isNoAnswerError } = require('../../lib/zigbee/sleepyBattery');
const TuyaEF00Manager = require('../../lib/tuya/TuyaEF00Manager');

function mkManager(deviceExtra = {}, clusterExtra = {}) {
  const calls = { dataQuery: 0, command: 0, getData: 0 };
  const cluster = Object.assign({
    dataQuery: async () => { calls.dataQuery++; },
    command: async () => { calls.command++; },
    getData: async () => { calls.getData++; },
  }, clusterExtra);
  const device = Object.assign({
    homey: { setTimeout, clearTimeout, setInterval, clearInterval },
    log: () => {}, error: () => {},
    hasCapability: (c) => c === 'measure_battery',
    mainsPowered: false,
    getSetting: () => null,
    getStoreValue: () => null,
    setStoreValue: async () => {},
    zclNode: { endpoints: { 1: { clusters: { tuya: cluster } } } },
  }, deviceExtra);
  const mgr = new TuyaEF00Manager(device);
  mgr.tuyaCluster = cluster;
  return { mgr, calls, device };
}

describe('P3634 sleepy-battery verdict (explicit signals)', () => {
  it('battery without measure_battery but manifest batteries = sleepy', () => {
    assert.strictEqual(isSleepyBattery({
      hasCapability: () => false,
      driver: { manifest: { energy: { batteries: ['CR2032'] } } },
    }), true);
  });
  it('mains with phantom measure_battery = not sleepy', () => {
    assert.strictEqual(isSleepyBattery({
      hasCapability: (c) => c === 'measure_battery' || c === 'measure_power',
    }), false);
    assert.strictEqual(isSleepyBattery({
      hasCapability: (c) => c === 'measure_battery', mainsPowered: true,
    }), false);
  });
  it('explicit battery wins over measured power', () => {
    assert.strictEqual(isSleepyBattery({
      hasCapability: () => true, mainsPowered: false,
      driver: { manifest: { energy: { batteries: ['AA'] } } },
    }), true);
  });
  it('forceActive battery = not sleepy; unknown = not sleepy', () => {
    assert.strictEqual(isSleepyBattery({
      hasCapability: () => true, mainsPowered: false, forceActiveTuyaMode: true,
    }), false);
    assert.strictEqual(isSleepyBattery({ hasCapability: () => false }), false);
  });
  it('no-answer errors broad, unsupported excluded', () => {
    for (const m of ['Timeout', 'route error', 'MAC_NO_ACK', 'no response from device',
      'delivery failed', 'device unreachable', 'APS timeout']) {
      assert.strictEqual(isNoAnswerError(new Error(m)), true, m);
    }
    assert.strictEqual(isNoAnswerError(Object.assign(
      new Error('UNSUPPORTED_ATTRIBUTE'), { status: 0x86 })), false);
    assert.strictEqual(isNoAnswerError(new Error('unexpected property dp')), false);
  });
});

describe('P3634 requestAllDPs behavioural gates', () => {
  it('direct periodic call: zero frames sent to sleepy battery', async () => {
    const { mgr, calls } = mkManager();
    assert.strictEqual(await mgr.requestAllDPs(), false);
    assert.deepStrictEqual(calls, { dataQuery: 0, command: 0, getData: 0 });
    assert.strictEqual(mgr._lastRequestSkipReason, 'sleepy');
  });

  it('awake window: one dataQuery sent, no cascade', async () => {
    const { mgr, calls } = mkManager();
    assert.strictEqual(await mgr.requestAllDPs({ awake: true }), true);
    assert.deepStrictEqual(calls, { dataQuery: 1, command: 0, getData: 0 });
  });

  it('TX breaker: awake call still blocked, force bypasses', async () => {
    const { mgr, calls } = mkManager();
    mgr._automatedTxNotBefore = Date.now() + 60000;
    assert.strictEqual(await mgr.requestAllDPs({ awake: true }), false);
    assert.strictEqual(calls.dataQuery, 0);
    assert.strictEqual(mgr._lastRequestSkipReason, 'unreachable');
    assert.strictEqual(await mgr.requestAllDPs({ force: true }), true);
    assert.strictEqual(calls.dataQuery, 1);
  });

  it('cascade aborts after non-timeout radio error', async () => {
    const { mgr, calls } = mkManager({}, {
      dataQuery: async () => { calls.dataQuery++; throw new Error('route error: no ack'); },
    });
    assert.strictEqual(await mgr.requestAllDPs({ awake: true }), false);
    assert.deepStrictEqual(calls, { dataQuery: 1, command: 0, getData: 0 });
    assert.strictEqual(mgr._lastRequestSkipReason, 'sleepy-timeout');
  });

  it('unsupported error still falls through to next shape', async () => {
    const { mgr, calls } = mkManager({}, {
      dataQuery: async () => {
        calls.dataQuery++;
        throw Object.assign(new Error('UNSUPPORTED_ATTRIBUTE'), { status: 0x86 });
      },
    });
    assert.strictEqual(await mgr.requestAllDPs({ awake: true }), true);
    assert.strictEqual(calls.command, 1);
  });

  it('mains device with measure_battery: periodic call sends', async () => {
    const { mgr, calls } = mkManager({ mainsPowered: true });
    assert.strictEqual(await mgr.requestAllDPs(), true);
    assert.strictEqual(calls.dataQuery, 1);
  });
});
