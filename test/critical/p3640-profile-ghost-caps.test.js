'use strict';
// WHY(P3640 / forum #2334 Victor TZ-SC _TZE204_r6kfl9ta): Z2M ZY-N1 and ZHA #5386 expose only
// DP1 dB, DP8 class, DP101 noise + settings. The generic EF00 map misread setting DPs as
// temperature/humidity/luminance and dynamically added ghost caps that init never removed
// (old cleanup only removed caps present in the manifest). Profile-exclusive devices must
// own every DP and strip off-profile caps at init, mirrors kept, empty profile protected.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const { EventEmitter } = require('events');

const SoundSensorTuyaDevice = require('../../drivers/sound_sensor_tuya/device');
const TuyaDpProfileDevice = require('../../lib/devices/TuyaDpProfileDevice');
const BaseUnifiedDevice = require('../../lib/devices/BaseUnifiedDevice');
const TuyaEF00Manager = require('../../lib/tuya/TuyaEF00Manager');

function makeSoundDevice(extraCaps) {
  const caps = new Set(['measure_noise', 'alarm_generic', ...extraCaps]);
  const dev = Object.create(SoundSensorTuyaDevice.prototype);
  dev._destroyed = false;
  dev._dpProfileCache = null;
  dev.log = () => {};
  dev.hasCapability = (c) => caps.has(c);
  dev.getCapabilities = () => [...caps];
  dev.addCapability = async (c) => { caps.add(c); };
  dev.removeCapability = async (c) => { caps.delete(c); };
  dev.registerCapabilityListener = () => {};
  dev.getSetting = () => undefined;
  dev.getData = () => ({ manufacturerName: '_TZE204_r6kfl9ta', productId: 'TS0601' });
  dev.driver = { manifest: { capabilities: ['measure_noise', 'alarm_generic'] } };
  dev.tuyaEF00Manager = new EventEmitter();
  dev._caps = caps;
  return dev;
}

describe('P3640 profile-exclusive ghost capabilities (sound_sensor_tuya)', () => {
  it('init strips dynamically added ghost caps absent from the manifest', async () => {
    const orig = BaseUnifiedDevice.prototype.onNodeInit;
    BaseUnifiedDevice.prototype.onNodeInit = async function () {};
    try {
      const dev = makeSoundDevice(['measure_temperature', 'measure_humidity', 'measure_luminance', 'radar_sensitivity']);
      await TuyaDpProfileDevice.prototype.onNodeInit.call(dev, { zclNode: {} });
      assert.strictEqual(dev._dpProfileExclusive, true);
      assert.deepStrictEqual([...dev._caps].sort(), ['alarm_generic', 'measure_noise']);
    } finally {
      BaseUnifiedDevice.prototype.onNodeInit = orig;
    }
  });

  it('empty/unknown profile never strips capabilities', async () => {
    const orig = BaseUnifiedDevice.prototype.onNodeInit;
    BaseUnifiedDevice.prototype.onNodeInit = async function () {};
    try {
      const dev = makeSoundDevice(['measure_temperature']);
      dev._dpProfileCache = { capabilities: [], dps: {} };
      await TuyaDpProfileDevice.prototype.onNodeInit.call(dev, { zclNode: {} });
      assert.ok(dev._caps.has('measure_temperature'));
    } finally {
      BaseUnifiedDevice.prototype.onNodeInit = orig;
    }
  });

  it('EF00 manager skips learner/variant/battery/generic map but still emits dpReport', async () => {
    const calls = { learner: 0, variant: 0, battery: 0, dpReport: [] };
    const device = {
      _dpProfileExclusive: true,
      intelligentAdapter: { recordTuyaDP: () => { calls.learner += 1; } },
      variantManager: { processDP: async () => { calls.variant += 1; } },
      setStoreValue: async () => {},
      getSetting: () => undefined,
      getData: () => ({ manufacturerName: '_TZE204_r6kfl9ta' }),
      homey: { flow: { getDeviceTriggerCard: () => null } },
    };
    const mgr = Object.create(TuyaEF00Manager.prototype);
    EventEmitter.call(mgr);
    mgr.device = device;
    mgr._log = () => {};
    mgr._error = () => {};
    mgr._getDPContext = () => '';
    mgr._isRecentDuplicateDP = () => false;
    mgr._forwardToBatteryManager = () => { calls.battery += 1; };
    mgr.on('dpReport', (e) => calls.dpReport.push(e.dpId));
    await mgr.handleDatapoint({ dp: 1, value: 58, dpType: 2 });
    await mgr.handleDatapoint({ dp: 18, value: 5, dpType: 2 });
    await mgr.handleDatapoint({ dp: 14, value: 2, dpType: 4 });
    assert.deepStrictEqual(calls.dpReport, [1, 18, 14]);
    assert.strictEqual(calls.learner, 0);
    assert.strictEqual(calls.variant, 0);
    assert.strictEqual(calls.battery, 0);
  });
});
