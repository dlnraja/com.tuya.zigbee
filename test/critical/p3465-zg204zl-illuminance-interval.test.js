'use strict';
// WHY(P3465 / lead L1, forum 140352 #761 #828): ZG-204ZL lux stayed frozen between motions.
// On _TZE200_3towulqd|TS0601 the lux report interval is DP105 (minutes 1-720, ZHA tuya_motion.py
// TuyaZG-204ZL, facts only). The existing illuminance_interval setting is written to DP105 on a user
// change for this exact couple only; other ZG-204ZL manufacturers and other configs are untouched.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const configsMod = require('../../drivers/presence_sensor_radar/configs.js');
const SENSOR_CONFIGS = configsMod.SENSOR_CONFIGS || configsMod;

function fakeRadar(mfr, pid, config) {
  const Cls = require('../../drivers/presence_sensor_radar/device.js');
  const d = Object.create(Cls.prototype);
  const settings = { zb_manufacturer_name: mfr, zb_product_id: pid, zb_model_id: pid };
  const sent = [];
  d.log = () => {};
  d.error = () => {};
  d.getSetting = (k) => settings[k];
  d.getData = () => ({ manufacturerName: mfr, modelId: pid, productId: pid });
  d._cachedRadarConfig = config;
  d._getRadarConfig = () => d._cachedRadarConfig;
  d._sendRadarDP = async (dp, value, type) => { sent.push({ dp, value, type }); return true; };
  d._armRadarDynCapGuards = () => {};
  d._healRadarPhantomCaps = async () => {};
  return { d, sent };
}

describe('P3465 ZG-204ZL illuminance interval on DP105', () => {
  it('writes DP105 (clamped minutes) for _TZE200_3towulqd|TS0601', async () => {
    const { d, sent } = fakeRadar('_TZE200_3towulqd', 'TS0601', SENSOR_CONFIGS.HOBEIAN_ZG204ZL);
    await d.onSettings({ oldSettings: { illuminance_interval: 10 }, newSettings: { illuminance_interval: 900 }, changedKeys: ['illuminance_interval'] });
    assert.deepStrictEqual(sent.filter((s) => s.dp === 105), [{ dp: 105, value: 720, type: 'value' }]);
  });

  it('does not write DP105 for another ZG-204ZL manufacturer or another config', async () => {
    const a = fakeRadar('_TZE200_s6hzw8g2', 'TS0601', SENSOR_CONFIGS.HOBEIAN_ZG204ZL);
    await a.d.onSettings({ oldSettings: {}, newSettings: { illuminance_interval: 5 }, changedKeys: ['illuminance_interval'] });
    assert.strictEqual(a.sent.filter((s) => s.dp === 105).length, 0);
    const b = fakeRadar('_TZE200_3towulqd', 'TS0601', SENSOR_CONFIGS.HOBEIAN_ZG204ZE);
    await b.d.onSettings({ oldSettings: {}, newSettings: { illuminance_interval: 5 }, changedKeys: ['illuminance_interval'] });
    assert.strictEqual(b.sent.filter((s) => s.dp === 105).length, 0);
  });

  it('keeps DP105 internal on RX (no capability)', () => {
    assert.strictEqual(SENSOR_CONFIGS.HOBEIAN_ZG204ZL.dpMap[105].cap, null);
  });
});
