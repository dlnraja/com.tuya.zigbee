'use strict';
// WHY(P3639 / forum #2327, Z2M #13332 HACucoo, ZHA #5386 kgws):
// Verify TS0601 / _TZE204_r6kfl9ta (Tuya ZY-N1 / TZ-SC sound detector) fingerprint,
// DP1/DP101 decoding, startup dataQuery, and 5 s throttled DP1 refresh on DP8/DP101 transitions.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SoundSensorTuyaDevice = require('../../drivers/sound_sensor_tuya/device');
const ROOT = path.join(__dirname, '..', '..');

function makeDevice(overrides = {}) {
  const caps = new Map([['measure_noise', null], ['alarm_generic', false]]);
  const store = new Map();
  const sent = [];
  const queries = [];
  const dev = Object.create(SoundSensorTuyaDevice.prototype);
  dev._destroyed = false;
  dev._dpProfileCache = null;
  dev.log = () => {};
  dev.hasCapability = (c) => caps.has(c);
  dev.getCapabilities = () => [...caps.keys()];
  dev.getCapabilityValue = (c) => caps.get(c);
  dev.safeSetCapabilityValue = (c, v) => { caps.set(c, v); return Promise.resolve(); };
  dev.getStoreValue = (k) => store.get(k);
  dev.setStoreValue = async (k, v) => { store.set(k, v); };
  dev.getSetting = (k) => (overrides.settings && overrides.settings[k]) ?? (k === 'report_threshold' ? '3_db' : undefined);
  dev.getData = () => ({ manufacturerName: '_TZE204_r6kfl9ta', productId: 'TS0601' });
  dev.tuyaEF00Manager = {
    sendDP: async (dp, value, type) => { sent.push({ dp, value, type }); return true; },
    requestAllDPs: async (opts) => { queries.push(opts); return true; },
  };
  dev._caps = caps;
  dev._sent = sent;
  dev._queries = queries;
  return dev;
}

describe('P3639 sound_sensor_tuya (TS0601 / _TZE204_r6kfl9ta, ZY-N1 / TZ-SC)', () => {
  it('compose declares TS0601 + _TZE204_r6kfl9ta with measure_noise and alarm_generic', () => {
    const compose = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'drivers/sound_sensor_tuya/driver.compose.json'), 'utf8'),
    );
    assert.ok(compose.zigbee.manufacturerName.includes('_TZE204_r6kfl9ta'));
    assert.ok(compose.zigbee.productId.includes('TS0601'));
    assert.ok(compose.capabilities.includes('measure_noise'));
    assert.ok(compose.capabilities.includes('alarm_generic'));
  });

  it('decodes DP1 (dB) and DP101 (noise_state inSet [0,2,3]) and ignores DP12 battery', () => {
    const dev = makeDevice();
    assert.strictEqual(dev.mainsPowered, true);
    dev._onProfileDP(1, 58);
    assert.strictEqual(dev._caps.get('measure_noise'), 58);
    for (const active of [0, 2, 3]) {
      dev._onProfileDP(101, active);
      assert.strictEqual(dev._caps.get('alarm_generic'), true, `DP101=${active} must be true`);
    }
    for (const quiet of [1, 4, 5, 6, 7, 8, 9]) {
      dev._onProfileDP(101, quiet);
      assert.strictEqual(dev._caps.get('alarm_generic'), false, `DP101=${quiet} must be false`);
    }
    dev._onProfileDP(12, 89);
    assert.strictEqual(dev._caps.has('measure_battery'), false);
  });

  it('queries DP1 on DP8/DP101 change, throttled to 5 s, without looping on repeated values', async () => {
    const dev = makeDevice();
    dev._zyn1LastQueryMs = 0;
    dev._onProfileDP(8, 2);
    assert.strictEqual(dev._queries.length, 1);
    // Repeated same DP8 value must not trigger another query even after 5 s
    dev._zyn1LastQueryMs = Date.now() - 10000;
    dev._onProfileDP(8, 2);
    assert.strictEqual(dev._queries.length, 1);
    // Different DP101 value within 5 s must be throttled
    dev._zyn1LastQueryMs = Date.now();
    dev._onProfileDP(101, 0);
    assert.strictEqual(dev._queries.length, 1);
    // After 5 s, a new DP101 state triggers a query
    dev._zyn1LastQueryMs = Date.now() - 6000;
    dev._onProfileDP(101, 1);
    assert.strictEqual(dev._queries.length, 2);
  });

  it('onSettings writes DP102, DP13, DP16, DP18, DP20, DP22, DP23, DP103', async () => {
    const dev = makeDevice();
    await dev.onSettings({
      oldSettings: {},
      newSettings: {
        report_threshold: '5_db',
        report_mode: 'realtime',
        noise_lower_limit: 20,
        collect_time: 15,
        noise_upper_limit: 55,
        noise_hold_time: 10,
        noise_delay: 2,
        indicator: false,
      },
      changedKeys: [
        'report_threshold',
        'report_mode',
        'noise_lower_limit',
        'collect_time',
        'noise_upper_limit',
        'noise_hold_time',
        'noise_delay',
        'indicator',
      ],
    });
    assert.deepStrictEqual(dev._sent, [
      { dp: 102, value: 2, type: 'enum' },
      { dp: 13, value: 1, type: 'enum' },
      { dp: 16, value: 20, type: 'value' },
      { dp: 18, value: 15, type: 'value' },
      { dp: 20, value: 55, type: 'value' },
      { dp: 22, value: 10, type: 'value' },
      { dp: 103, value: 2, type: 'value' },
      { dp: 23, value: false, type: 'bool' },
    ]);
  });
});
