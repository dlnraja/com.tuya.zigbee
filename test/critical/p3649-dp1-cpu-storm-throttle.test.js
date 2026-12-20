'use strict';
// P3649 (forum #2343, CPU Warning Limit Reached on 3-4 Hz sound_sensor_tuya DP1 stream):
// Verify all 5 hot-path throttles under a 200-frame varying numeric DP1 burst over 10s:
//   1. TuyaEF00Manager KPI setStoreValue throttled (>= 60s per key, first write immediate)
//   2. TuyaDPDataLogger setStoreValue throttled (>= 60s per key) + sampled console logging
//   3. IntelligentDPAutoDiscovery short-circuits on _dpProfileExclusive + throttles _inferDPType
//   4. dp-log-sampler.shouldLogChange enforces 5s change floor on continuous analog bursts
//   5. UniversalThrottleManager defines measure_noise >= 3000ms + UniversalFlowCardLoader
//      rate-limits numeric tuya_dp_received Flow triggers & lastDPValues store writes.
const { describe, it } = require('../_support/dual-runner');
const assert = require('node:assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const TuyaEF00Manager = require(path.join(ROOT, 'lib/tuya/TuyaEF00Manager'));
const TuyaDPDataLogger = require(path.join(ROOT, 'lib/tuya/TuyaDPDataLogger'));
const IntelligentDPAutoDiscovery = require(path.join(ROOT, 'lib/sensors/IntelligentDPAutoDiscovery'));
const UniversalFlowCardLoader = require(path.join(ROOT, 'lib/flow/UniversalFlowCardLoader'));
const dpLogSampler = require(path.join(ROOT, 'lib/utils/dp-log-sampler'));
const UniversalThrottleManager = require(path.join(ROOT, 'lib/utils/UniversalThrottleManager'));

function makeMockDevice(opts = {}) {
  const store = {};
  const storeCalls = [];
  const logs = [];
  return {
    _dpProfileExclusive: Boolean(opts.profileExclusive),
    dpMappings: opts.dpMappings || { 1: { capability: 'measure_noise' } },
    homey: { app: { developerDebugMode: false } },
    getData: () => ({ id: 'dev-sound-1', modelId: 'TS0601', manufacturerName: '_TZE204_r6kfl9ta' }),
    getCapabilities: () => ['measure_noise'],
    hasCapability: (c) => c === 'measure_noise',
    getSetting: () => undefined,
    getStoreValue: (k) => store[k],
    setStoreValue: async (k, v) => {
      storeCalls.push({ key: k, value: v });
      store[k] = v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v;
    },
    log: (...args) => logs.push(args.join(' ')),
    error: () => {},
    store,
    storeCalls,
    logs,
  };
}

function withFakeNow(fn) {
  const realNow = Date.now;
  let cur = 1700000000000;
  Date.now = () => cur;
  try {
    return fn({
      now: () => cur,
      advance: (ms) => { cur += ms; },
      set: (ts) => { cur = ts; },
    });
  } finally {
    Date.now = realNow;
  }
}

describe('P3649 DP1 high-frequency analog stream CPU/IPC throttle', () => {
  it('throttles TuyaEF00Manager KPI setStoreValue writes across 200 varying dB frames in 10s', () => {
    withFakeNow((clock) => {
      const dev = makeMockDevice({ profileExclusive: true });
      const mgr = new TuyaEF00Manager(dev);
      mgr._log = () => {};
      mgr._error = () => {};
      mgr._isRecentDuplicateDP = () => false;
      mgr.dpMappings = dev.dpMappings;

      for (let i = 0; i < 200; i++) {
        clock.advance(50); // 200 frames over 10s
        mgr._applyDPValue(1, 35 + (i % 50));
      }

      // First frame persists 3 KPI keys (last_data_received, dp_1_value, dp_1_timestamp);
      // remaining 199 frames within 60s must not rewrite the store.
      assert.strictEqual(dev.storeCalls.length, 3, `expected 3 KPI store writes, got ${dev.storeCalls.length}`);

      // After 60s cooldown, next frame persists again
      clock.advance(60000);
      mgr._applyDPValue(1, 62);
      assert.strictEqual(dev.storeCalls.length, 6);
    });
  });

  it('throttles TuyaDPDataLogger store writes & stdout logs across 200 varying dB frames in 10s', () => {
    const dev = makeMockDevice({ profileExclusive: true });
    const logger = new TuyaDPDataLogger(dev);
    const t0 = 1700000000000;

    for (let i = 0; i < 200; i++) {
      logger._logDP(1, 40 + (i % 45), 'value', { timestamp: t0 + (i * 50) });
    }

    // In-memory state stays 100% real-time
    assert.strictEqual(logger.receivedDPs[1].value, 40 + (199 % 45));
    assert.strictEqual(logger.receivedDPs[1].count, 200);
    // Store writes bounded to first frame (3 keys) instead of 600
    assert.ok(dev.storeCalls.length <= 3, `expected <= 3 logger store writes, got ${dev.storeCalls.length}`);
    // Console logs bounded by dp-log-sampler 5s floor instead of 200 lines
    assert.ok(dev.logs.length <= 10, `expected <= 10 logger console lines, got ${dev.logs.length}`);
  });

  it('short-circuits IntelligentDPAutoDiscovery on _dpProfileExclusive devices and throttles non-exclusive ones', () => {
    const t0 = 1700000000000;

    // 1. Profile-exclusive driver (e.g. sound_sensor_tuya): 0 inferences
    const exclDev = makeMockDevice({ profileExclusive: true });
    const exclDisc = new IntelligentDPAutoDiscovery(exclDev);
    let exclInferences = 0;
    const origExcl = exclDisc._inferDPType.bind(exclDisc);
    exclDisc._inferDPType = (...args) => { exclInferences += 1; return origExcl(...args); };

    for (let i = 0; i < 200; i++) {
      exclDisc.recordDP(1, 40 + (i % 45), { dpType: 'value', timestamp: t0 + (i * 50) });
    }
    assert.strictEqual(exclInferences, 0, `expected 0 inferences on profileExclusive device, got ${exclInferences}`);

    // 2. Non-exclusive device: throttled to <= 6 inferences across 200 frames in 10s
    const genDev = makeMockDevice({ profileExclusive: false, dpMappings: {} });
    const genDisc = new IntelligentDPAutoDiscovery(genDev);
    let genInferences = 0;
    const origGen = genDisc._inferDPType.bind(genDisc);
    genDisc._inferDPType = (...args) => { genInferences += 1; return origGen(...args); };

    for (let i = 0; i < 200; i++) {
      genDisc.recordDP(1, 40 + (i % 45), { dpType: 'value', timestamp: t0 + (i * 50) });
    }
    assert.ok(genInferences >= 1 && genInferences <= 6, `expected 1..6 inferences on non-exclusive device, got ${genInferences}`);
  });

  it('enforces a 5s continuous-change floor in dp-log-sampler.shouldLogChange', () => {
    const owner = {};
    const t0 = 1700000000000;
    let logged = 0;
    for (let i = 0; i < 200; i++) {
      if (dpLogSampler.shouldLogChange(owner, 'rx:1', String(40 + i), false, t0 + (i * 50))) {
        logged += 1;
      }
    }
    assert.ok(logged >= 1 && logged <= 10, `expected 1..10 sampled logs across 200 varying values in 10s, got ${logged}`);
  });

  it('defines measure_noise throttle >= 3000ms in UniversalThrottleManager', () => {
    const win = UniversalThrottleManager.getThrottleWindow('measure_noise');
    assert.ok(win >= 3000, `expected measure_noise throttle >= 3000ms, got ${win}`);
  });

  it('rate-limits numeric tuya_dp_received Flow triggers & lastDPValues store writes while keeping booleans immediate', async () => {
    const realNow = Date.now;
    let cur = 1700000000000;
    Date.now = () => cur;
    try {
      const dev = makeMockDevice({ profileExclusive: true });
      let flowTriggers = 0;
      const fakeCard = {
        _isDeviceCard: true,
        trigger: async () => { flowTriggers += 1; return true; },
      };
      const loader = new UniversalFlowCardLoader({
        flow: {
          getDeviceTriggerCard: () => fakeCard,
          getTriggerCard: () => fakeCard,
        },
        log: () => {},
      });
      loader.log = () => {};

      for (let i = 0; i < 200; i++) {
        cur += 50; // 200 varying dB frames over 10s
        await loader.triggerDPReceived(dev, 1, 35 + (i % 55), 'value');
      }

      // 10s / 3s throttle => at most 4-5 IPC triggers instead of 200
      assert.ok(flowTriggers >= 1 && flowTriggers <= 5, `expected 1..5 Flow triggers in 10s, got ${flowTriggers}`);
      // Store writes: 1 for lastDPValues + 1 for lastDPTypes = 2 instead of 201
      assert.strictEqual(dev.storeCalls.length, 2, `expected 2 store writes (lastDPValues + lastDPTypes), got ${dev.storeCalls.length}`);

      // Discrete boolean transitions still trigger & persist immediately
      const beforeTriggers = flowTriggers;
      const beforeWrites = dev.storeCalls.length;
      await loader.triggerDPReceived(dev, 2, true, 'bool');
      await loader.triggerDPReceived(dev, 2, false, 'bool');
      assert.strictEqual(flowTriggers, beforeTriggers + 2);
      assert.ok(dev.storeCalls.length >= beforeWrites + 2);
    } finally {
      Date.now = realNow;
    }
  });
});
