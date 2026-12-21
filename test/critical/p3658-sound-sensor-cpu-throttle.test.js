'use strict';

// P3658 (diag bc04612a / v9.0.1724): prevent recurring "CPU Warning Limit Reached"
// crash on chatty EF00 sensors like sound_sensor_tuya (_TZE204_r6kfl9ta / ZY-N1)
// reporting changing DP1 dB values every ~1-2s plus duplicate Zigbee retransmissions.

require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const TuyaEF00Manager = require(path.join(ROOT, 'lib/tuya/TuyaEF00Manager'));
const SoundSensorTuyaDevice = require(path.join(ROOT, 'drivers/sound_sensor_tuya/device'));

function makeFakeDevice() {
  const caps = new Map([['measure_noise', null], ['alarm_generic', false]]);
  const logs = [];
  const capWrites = [];
  return {
    _dpProfileExclusive: true,
    destroyed: false,
    homey: { app: { developerDebugMode: false } },
    logs,
    capWrites,
    log(...args) { logs.push(args.join(' ')); },
    error() {},
    getCapabilities() { return [...caps.keys()]; },
    hasCapability(c) { return caps.has(c); },
    getCapabilityValue(c) { return caps.get(c); },
    safeSetCapabilityValue(c, v) { caps.set(c, v); capWrites.push({ c, v }); return Promise.resolve(); },
    setStoreValue() { return Promise.resolve(); },
    getStoreValue() { return null; },
    getData() { return { id: 'dev-sound', manufacturerName: '_TZE204_r6kfl9ta', modelId: 'TS0601' }; },
    getSettings() { return {}; },
    driver: { id: 'sound_sensor_tuya', manifest: { capabilities: ['measure_noise', 'alarm_generic'] } },
  };
}

describe('P3658: sound_sensor_tuya CPU crash throttle (RX frame dedup + measure_noise throttle)', () => {
  it('TuyaEF00Manager._isDuplicateRxFrame drops identical (dp, transid, raw) within 500ms', async () => {
    const dev = makeFakeDevice();
    const mgr = new TuyaEF00Manager(dev);
    const buf36 = Buffer.from([0, 0, 0, 36]);
    const buf42 = Buffer.from([0, 0, 0, 42]);

    let dpReports = 0;
    mgr.on('dpReport', () => { dpReports += 1; });

    // First frame with transid=70 processes normally
    await mgr.handleDatapoint({ dp: 1, transid: 70, datatype: 2, data: buf36 });
    assert.strictEqual(dpReports, 1);

    // Retransmission 66ms later with identical (dp, transid, raw) is dropped before pipeline
    await mgr.handleDatapoint({ dp: 1, transid: 70, datatype: 2, data: Buffer.from([0, 0, 0, 36]) });
    assert.strictEqual(dpReports, 1, 'identical (dp, transid, raw) retransmission must be dropped');

    // Different transid with new value passes immediately
    await mgr.handleDatapoint({ dp: 1, transid: 71, datatype: 2, data: buf42 });
    assert.strictEqual(dpReports, 2);

    // Frames without transid are never falsely dropped by _isDuplicateRxFrame
    assert.strictEqual(mgr._isDuplicateRxFrame(1, undefined, buf36), false);
    assert.strictEqual(mgr._isDuplicateRxFrame(1, null, buf36), false);
  });

  it('sound_sensor_tuya throttles steady-state measure_noise to 5s but passes >=10 dB jumps and alarm_generic immediately', () => {
    const origNow = Date.now;
    let fakeNow = 1700000000000;
    Date.now = () => fakeNow;
    try {
      const caps = new Map([['measure_noise', null], ['alarm_generic', false]]);
      const writes = [];
      const dev = Object.create(SoundSensorTuyaDevice.prototype);
      dev._destroyed = false;
      dev._dpProfileCache = null;
      dev.log = () => {};
      dev.hasCapability = (c) => caps.has(c);
      dev.getCapabilities = () => [...caps.keys()];
      dev.getCapabilityValue = (c) => caps.get(c);
      dev.safeSetCapabilityValue = (c, v) => { caps.set(c, v); writes.push({ c, v, t: fakeNow }); return Promise.resolve(); };
      dev.tuyaEF00Manager = { requestAllDPs: async () => true };

      // 1. First reading passes immediately
      dev._onProfileDP(1, 36);
      assert.strictEqual(writes.length, 1);
      assert.strictEqual(writes[0].v, 36);

      // 2. Small jitter within 5s is throttled
      fakeNow += 1000;
      dev._onProfileDP(1, 39);
      fakeNow += 1000;
      dev._onProfileDP(1, 37);
      fakeNow += 1000;
      dev._onProfileDP(1, 41);
      assert.strictEqual(writes.length, 1, 'small dB jitter within 5s must be throttled');

      // 3. Large jump >= 10 dB bypasses throttle immediately
      fakeNow += 500;
      dev._onProfileDP(1, 52);
      assert.strictEqual(writes.length, 2, '>=10 dB jump must update immediately');
      assert.strictEqual(writes[1].v, 52);

      // 4. After 5s elapsed, normal reading updates again
      fakeNow += 5000;
      dev._onProfileDP(1, 50);
      assert.strictEqual(writes.length, 3);
      assert.strictEqual(writes[2].v, 50);

      // 5. alarm_generic (DP101) is never throttled
      fakeNow += 100;
      dev._onProfileDP(101, 0);
      fakeNow += 100;
      dev._onProfileDP(101, 1);
      const alarmWrites = writes.filter((w) => w.c === 'alarm_generic');
      assert.strictEqual(alarmWrites.length, 2);
      assert.strictEqual(alarmWrites[0].v, true);
      assert.strictEqual(alarmWrites[1].v, false);
    } finally {
      Date.now = origNow;
    }
  });
});
