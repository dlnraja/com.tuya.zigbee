'use strict';
// WHY(P3470 / forum 140352 #2294 #2297): the HOBEIAN ZG-204ZK is a sleepy battery sensor.
// A Presence Keep Time saved while it sleeps could be lost, and the next DP102 report from the
// sensor (still 60 s) was written straight back into the Homey setting, so the user's value
// silently reverted and lying still dropped presence after about a minute. ZHA PR #5123 test
// note (PeterB-arch): "it is battery powered and sleeps, so values may need to be set once".
// DPs per Z2M hobeian.ts ZG-204ZK: 2 static sensitivity, 4 distance /100, 102 fading_time, 123 motion sensitivity.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const configsMod = require('../../drivers/presence_sensor_radar/configs.js');
const SENSOR_CONFIGS = configsMod.SENSOR_CONFIGS || configsMod;

const tick = () => new Promise((r) => setImmediate(r));

function fakeRadar(mfr, pid, opts) {
  const Cls = require('../../drivers/presence_sensor_radar/device.js');
  const d = Object.create(Cls.prototype);
  const settings = Object.assign({
    zb_manufacturer_name: mfr,
    zb_product_id: (opts && opts.productId) || pid,
    zb_model_id: (opts && opts.modelId) || pid,
    fading_time: 60,
    static_detection_sensitivity: 6,
  }, (opts && opts.settings) || {});
  const store = {};
  const sent = [];
  const settingWrites = [];
  d.log = () => {};
  d.error = () => {};
  d.getSetting = (k) => settings[k];
  d.setSettings = async (o) => { settingWrites.push(o); Object.assign(settings, o); };
  d.getStoreValue = (k) => store[k];
  d.setStoreValue = async (k, v) => { store[k] = v; };
  d.getData = () => ({ manufacturerName: mfr, modelId: settings.zb_model_id, productId: settings.zb_product_id });
  d._cachedRadarConfig = (opts && opts.config) || SENSOR_CONFIGS.HOBEIAN_ZG204ZK;
  d._getRadarConfig = () => d._cachedRadarConfig;
  d._radarDirectMode = () => false;
  d._sendRadarDP = async (dp, value, type) => { sent.push({ dp, value, type }); return !(opts && opts.asleep); };
  d._armRadarDynCapGuards = () => {};
  d._healRadarPhantomCaps = async () => {};
  return { d, sent, settings, store, settingWrites };
}

const ZK = ['HOBEIAN', 'ZG-204ZK', { modelId: 'TS0601', productId: 'ZG-204ZK', asleep: true }];

describe('P3470 ZG-204ZK pending settings survive sleep and stale echoes', () => {
  it('keeps the saved Presence Keep Time when the sensor still reports the old DP102', async () => {
    const { d, sent, settings, store } = fakeRadar(...ZK);
    await d.onSettings({ oldSettings: { fading_time: 60 }, newSettings: { fading_time: 180 }, changedKeys: ['fading_time'] });
    settings.fading_time = 180; // Homey applies the user's save after onSettings resolves
    assert.strictEqual(store.p3470_zg204zk_pending_dp['102'].tx, 180);
    d._p3470LastTx['102'] = 0; // more than a minute later the sensor wakes and reports
    d._handleStaticDP(102, 60, SENSOR_CONFIGS.HOBEIAN_ZG204ZK.dpMap[102], SENSOR_CONFIGS.HOBEIAN_ZG204ZK);
    await tick(); await tick();
    assert.strictEqual(settings.fading_time, 180, 'stale DP102=60 must not overwrite the user value');
    const resend = sent.filter((s) => s.dp === 102);
    assert.strictEqual(resend.length, 2, 'value re-sent while the sensor is awake');
    assert.strictEqual(resend[1].value, 180);
  });

  it('clears the pending value once the sensor echoes it back', async () => {
    const { d, settings, store } = fakeRadar(...ZK);
    await d.onSettings({ oldSettings: { fading_time: 60 }, newSettings: { fading_time: 180 }, changedKeys: ['fading_time'] });
    d._handleStaticDP(102, 180, SENSOR_CONFIGS.HOBEIAN_ZG204ZK.dpMap[102], SENSOR_CONFIGS.HOBEIAN_ZG204ZK);
    assert.strictEqual(store.p3470_zg204zk_pending_dp['102'], undefined);
    assert.strictEqual(settings.fading_time, 180);
  });

  it('flushes other pending settings when any DP shows the sensor is awake', async () => {
    const { d, sent } = fakeRadar(...ZK);
    await d.onSettings({ oldSettings: { static_detection_sensitivity: 6 }, newSettings: { static_detection_sensitivity: 9 }, changedKeys: ['static_detection_sensitivity'] });
    d._p3470LastTx['2'] = 0;
    assert.strictEqual(d._p3470FlushPendingOnWake(1), 1);
    await tick(); await tick();
    const dp2 = sent.filter((s) => s.dp === 2);
    assert.strictEqual(dp2.length, 2);
    assert.strictEqual(dp2[1].value, 9);
    assert.strictEqual(d._p3470FlushPendingOnWake(1), 0, 'at most one re-send per minute per DP');
  });

  it('gives up after 6 tries so the device value wins again', async () => {
    const { d, settings, store } = fakeRadar(...ZK);
    await d.onSettings({ oldSettings: { fading_time: 60 }, newSettings: { fading_time: 180 }, changedKeys: ['fading_time'] });
    store.p3470_zg204zk_pending_dp['102'].tries = 6;
    d._handleStaticDP(102, 60, SENSOR_CONFIGS.HOBEIAN_ZG204ZK.dpMap[102], SENSOR_CONFIGS.HOBEIAN_ZG204ZK);
    assert.strictEqual(store.p3470_zg204zk_pending_dp['102'], undefined);
    assert.strictEqual(settings.fading_time, 60);
  });

  it('never stores pending values for another couple (ZG-204ZL _TZE200_3towulqd)', async () => {
    const { d, store } = fakeRadar('_TZE200_3towulqd', 'ZG-204ZL', { config: SENSOR_CONFIGS.HOBEIAN_ZG204ZL, asleep: true });
    await d.onSettings({ oldSettings: { fading_time: 60 }, newSettings: { fading_time: 180 }, changedKeys: ['fading_time'] });
    assert.strictEqual(store.p3470_zg204zk_pending_dp, undefined);
  });
});
