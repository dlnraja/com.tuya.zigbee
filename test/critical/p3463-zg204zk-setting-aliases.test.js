'use strict';
// WHY(P3463 / forum 140352 #2295): Robert's settings screenshots at 16:31 Europe/Paris
// changed Detection range, Departure delay, Radar sensitivity and Entry sensitivity.
// Diag 831546c9 later the same evening still had DP4=5.00 m, DP102=60 s, DP123=5,
// because those lookalike settings have no DP on HOBEIAN + ZG-204ZK. Canonical
// settings are static_detection_distance (max 5 m, /100), fading_time,
// static_detection_sensitivity (DP2) and motion_detection_sensitivity (DP123).
// Z2M hobeian.ts ZG-204ZK (facts only).
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const configsMod = require('../../drivers/presence_sensor_radar/configs.js');
const SENSOR_CONFIGS = configsMod.SENSOR_CONFIGS || configsMod;

function fakeRadar(mfr, pid, opts) {
  const Cls = require('../../drivers/presence_sensor_radar/device.js');
  const d = Object.create(Cls.prototype);
  const settings = {
    zb_manufacturer_name: mfr,
    zb_product_id: (opts && opts.productId) || pid,
    zb_model_id: (opts && opts.modelId) || pid,
  };
  const sent = [];
  d.log = () => {};
  d.error = () => {};
  d.getSetting = (k) => settings[k];
  d.getData = () => ({
    manufacturerName: mfr,
    modelId: settings.zb_model_id,
    productId: settings.zb_product_id,
  });
  d._cachedRadarConfig = (opts && opts.config) || SENSOR_CONFIGS.HOBEIAN_ZG204ZK;
  d._getRadarConfig = () => d._cachedRadarConfig;
  d._sendRadarDP = async (dp, value, type) => {
    sent.push({ dp, value, type });
    return true;
  };
  d._armRadarDynCapGuards = () => {};
  d._healRadarPhantomCaps = async () => {};
  return { d, sent, settings };
}

describe('P3463 ZG-204ZK lookalike setting aliases', () => {
  it('maps Detection range 6 m onto DP4 clamped at the 5 m hardware max', async () => {
    const { d, sent } = fakeRadar('HOBEIAN', 'ZG-204ZK', { modelId: 'TS0601', productId: 'ZG-204ZK' });
    await d.onSettings({
      oldSettings: { detection_range: 8 },
      newSettings: { detection_range: 6 },
      changedKeys: ['detection_range'],
    });
    const hit = sent.find((s) => s.dp === 4);
    assert.ok(hit, 'detection_range must write ZG-204ZK DP4');
    assert.strictEqual(hit.value, 500);
  });

  it('maps Departure delay onto DP102 fading_time and Entry sensitivity onto DP123', async () => {
    const { d, sent } = fakeRadar('HOBEIAN', 'ZG-204ZK', { modelId: 'TS0601', productId: 'ZG-204ZK' });
    await d.onSettings({
      oldSettings: { departure_delay: 30, entry_sensitivity: 0, radar_sensitivity: 5 },
      newSettings: { departure_delay: 180, entry_sensitivity: 8, radar_sensitivity: 8 },
      changedKeys: ['departure_delay', 'entry_sensitivity', 'radar_sensitivity'],
    });
    assert.strictEqual(sent.find((s) => s.dp === 102).value, 180);
    assert.strictEqual(sent.find((s) => s.dp === 123).value, 8);
    assert.strictEqual(sent.find((s) => s.dp === 2).value, 8);
  });

  it('lets an explicit Presence Keep Time win over Departure delay in the same save', async () => {
    const { d, sent } = fakeRadar('HOBEIAN', 'ZG-204ZK', { modelId: 'TS0601', productId: 'ZG-204ZK' });
    await d.onSettings({
      oldSettings: { fading_time: 60, departure_delay: 30 },
      newSettings: { fading_time: 120, departure_delay: 30 },
      changedKeys: ['fading_time', 'departure_delay'],
    });
    const fades = sent.filter((s) => s.dp === 102);
    assert.strictEqual(fades.length, 1);
    assert.strictEqual(fades[0].value, 120);
  });

  it('does not invent a detection-mode DP, and does not alias on a ZG-204ZL couple', async () => {
    const zk = fakeRadar('HOBEIAN', 'ZG-204ZK', { modelId: 'TS0601', productId: 'ZG-204ZK' });
    await zk.d.onSettings({
      oldSettings: { motion_detection_mode: '1' },
      newSettings: { motion_detection_mode: '1' },
      changedKeys: ['motion_detection_mode'],
    });
    assert.strictEqual(zk.sent.length, 0);

    const zl = fakeRadar('_TZE200_3towulqd', 'ZG-204ZL', { config: SENSOR_CONFIGS.HOBEIAN_ZG204ZL });
    await zl.d.onSettings({
      oldSettings: { detection_range: 8, departure_delay: 30 },
      newSettings: { detection_range: 6, departure_delay: 180 },
      changedKeys: ['detection_range', 'departure_delay'],
    });
    assert.strictEqual(zl.sent.length, 0);
  });
});
