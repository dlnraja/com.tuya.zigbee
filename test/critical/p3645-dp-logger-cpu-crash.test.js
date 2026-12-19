'use strict';

// P3645: prevent CPU Warning Limit crash & ghost measure_temperature on chatty
// profile-exclusive EF00 devices (e.g. sound_sensor_tuya / ZY-N1 reporting DP1 ~3-4x/s).

const assert = require('assert');
const path = require('path');

let describeFn = global.describe;
let itFn = global.it;
if (typeof describeFn !== 'function' || typeof itFn !== 'function') {
  ({ describe: describeFn, it: itFn } = require('node:test'));
}

const TuyaDPDataLogger = require(path.join(__dirname, '..', '..', 'lib', 'tuya', 'TuyaDPDataLogger.js'));
const TuyaEF00Manager = require(path.join(__dirname, '..', '..', 'lib', 'tuya', 'TuyaEF00Manager.js'));
const IntelligentDPAutoDiscovery = require(path.join(__dirname, '..', '..', 'lib', 'sensors', 'IntelligentDPAutoDiscovery.js'));

function makeFakeDevice(opts = {}) {
  const caps = new Set(opts.capabilities || ['measure_noise', 'alarm_generic']);
  const storeCalls = [];
  const capSetCalls = [];
  const capAddCalls = [];
  return {
    _dpProfileExclusive: Boolean(opts.profileExclusive),
    dpMappings: opts.dpMappings || null,
    storeCalls,
    capSetCalls,
    capAddCalls,
    log() {},
    error() {},
    getCapabilities() { return [...caps]; },
    hasCapability(c) { return caps.has(c); },
    async addCapability(c) { capAddCalls.push(c); caps.add(c); },
    async setCapabilityValue(c, v) { capSetCalls.push({ c, v }); },
    async safeSetCapabilityValue(c, v) { capSetCalls.push({ c, v }); return true; },
    async setStoreValue(k, v) { storeCalls.push({ k, v }); },
    getStoreValue() { return null; },
    getData() { return { id: 'dev-1', manufacturerName: '_TZE204_r6kfl9ta', modelId: 'TS0601' }; },
    getSettings() { return {}; },
    driver: { id: 'sound_sensor_tuya', manifest: { capabilities: ['measure_noise', 'alarm_generic'] } },
  };
}

describeFn('P3645: DP logger profile-exclusive guard & chatty-sensor CPU throttle', () => {
  itFn('TuyaDPDataLogger skips ghost measure_temperature & discovery on _dpProfileExclusive devices', () => {
    const dev = makeFakeDevice({ profileExclusive: true });
    const logger = new TuyaDPDataLogger(dev);
    const t0 = 1700000000000;
    for (let i = 0; i < 40; i++) {
      logger._logDP(1, 25 + (i % 5), 'uint32', { timestamp: t0 + (i * 300) });
    }
    assert.strictEqual(dev.capAddCalls.length, 0, 'must never add ghost capabilities on profile-exclusive devices');
    assert.strictEqual(dev.capSetCalls.length, 0, 'must never write measure_temperature from DP1 on profile-exclusive devices');
    assert.strictEqual(dev.hasCapability('measure_temperature'), false);
    // 40 packets across 12s (< 30s) -> only 1 burst of 3 store writes, not 40x3 = 120
    assert.strictEqual(dev.storeCalls.length, 3, 'per-DP store writes must be throttled to 30s');
    logger.cleanup();
  });

  itFn('TuyaEF00Manager._persistDpKpiThrottled caps KPI store writes to once per 30s per DP', () => {
    const dev = makeFakeDevice({ profileExclusive: true });
    const mgr = new TuyaEF00Manager(dev);
    for (let i = 0; i < 50; i++) {
      mgr._persistDpKpiThrottled(1, 28 + (i % 3));
    }
    assert.strictEqual(dev.storeCalls.length, 3, '50 rapid DP1 frames must emit only 1 burst of 3 KPI store writes');
    mgr._persistDpKpiThrottled(8, 1);
    assert.strictEqual(dev.storeCalls.length, 6, 'a distinct DP must still write its first KPI snapshot immediately');
  });

  itFn('IntelligentDPAutoDiscovery throttles in-window re-inference after 20 samples', () => {
    const dev = makeFakeDevice({ profileExclusive: false });
    const t0 = 1700000000000;
    const disc = new IntelligentDPAutoDiscovery(dev, { startTime: t0 });
    let inferCalls = 0;
    const origInfer = disc._inferDPType.bind(disc);
    disc._inferDPType = (...args) => { inferCalls++; return origInfer(...args); };

    // Feed 50 rapid DP1 samples 200ms apart (10s total)
    for (let i = 0; i < 50; i++) {
      disc.recordDP(1, 200 + (i % 10), { dpType: 'value', timestamp: t0 + (i * 200) });
    }
    assert.ok(inferCalls <= 25, `expected throttled re-inference after 20 samples, got ${inferCalls}`);
  });
});
