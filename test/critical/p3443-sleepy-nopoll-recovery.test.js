'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const testApi = global.describe && global.it ? global : require('node:test');
const { describe, it } = testApi;

const DataRecoveryManager = require('../../lib/tuya/DataRecoveryManager');
const DRM = DataRecoveryManager.DataRecoveryManager || DataRecoveryManager;

function fakeDevice(cfg, extra = {}) {
  const calls = [];
  return {
    calls,
    homey: { setTimeout: () => 1, clearTimeout: () => {} },
    dpMappings: { 1: {}, 4: {}, 121: {} },
    _getRadarConfig: () => cfg,
    tuyaDataQuery: async (dps) => { calls.push(dps); },
    getCapabilities: () => [],
    ...extra,
  };
}

describe('P3443 sleepy no-poll radar: no recovery DP blast, no +60 s burst (diag 95bd1464 ZG-204ZK)', () => {
  it('skips Strategy 1 DP query and periodic checks for a battery needsPolling:false profile', async () => {
    const dev = fakeDevice({ configName: 'HOBEIAN_ZG204ZK', battery: true, needsPolling: false });
    const m = new DRM(dev);
    assert.strictEqual(m._isNoPollSleepyProfile(), true);
    await m._strategyTuyaDPQuery();
    assert.strictEqual(dev.calls.length, 0);
    let periodic = 0;
    m._startPeriodicRecovery = () => { periodic++; };
    m._scheduleRecoveryCheck = () => {};
    await m.initialize();
    assert.strictEqual(periodic, 0);
  });

  it('keeps the old behaviour for polled, mains or unknown profiles', async () => {
    for (const [cfg, extra] of [
      [{ configName: 'X', battery: true, needsPolling: true }, {}],
      [{ configName: 'X', battery: true, needsPolling: false }, { mainsPowered: true }],
      [null, {}],
    ]) {
      const dev = fakeDevice(cfg, extra);
      const m = new DRM(dev);
      assert.strictEqual(m._isNoPollSleepyProfile(), false);
      let periodic = 0;
      m._startPeriodicRecovery = () => { periodic++; };
      m._scheduleRecoveryCheck = () => {};
      await m.initialize();
      assert.strictEqual(periodic, 1);
    }
  });

  it('UnifiedSensorBase second-retry burst is gated on the same profile flag', () => {
    const src = fs.readFileSync(path.join(ROOT, 'lib/devices/UnifiedSensorBase.js'), 'utf8');
    assert.match(src, /P3443\] DP burst skipped \(sleepy no-poll profile\)/);
    assert.match(src, /rc\.needsPolling === false && this\.mainsPowered !== true/);
  });

  it('ZG-204ZK profile still says battery + needsPolling:false (RX path untouched)', () => {
    const cfg = require('../../drivers/presence_sensor_radar/configs.js');
    const all = cfg.SENSOR_CONFIGS || cfg;
    const zk = all.HOBEIAN_ZG204ZK;
    assert.ok(zk, 'HOBEIAN_ZG204ZK config');
    assert.strictEqual(zk.needsPolling, false);
    assert.strictEqual(zk.battery, true);
    assert.strictEqual(zk.dpMap[1].cap, 'alarm_motion');
  });
});

describe('P3443 changelog notes never carry CI markers', () => {
  it('drops [skip ci] from subject heads', () => {
    const C = require('../../scripts/automation/changelog-entry.js');
    const out = C.precise(['fix(P3421): calibration keeps the P3067 floor under the P3412 standby anchor [skip ci]']);
    assert.doesNotMatch(out.en, /skip ci/i);
    assert.doesNotMatch(out.fr, /skip ci/i);
  });
});
