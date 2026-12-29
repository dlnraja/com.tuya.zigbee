'use strict';
// Forum 140352 #2395 - recover HOBEIAN ZG-204ZV on an already paired device.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const Radar = require('../../drivers/presence_sensor_radar/device.js');
const Zg = require('../../lib/protocol/Zg204zvRx.js');
const batteryMod = require('../../lib/battery/UnifiedBatteryHandler.js');
const Battery = batteryMod.UnifiedBatteryHandler || batteryMod;

const ALL = ['alarm_motion', 'measure_luminance', 'alarm_human', 'measure_temperature',
  'measure_humidity', 'measure_battery', 'measure_temperature.dew_point', 'tuya_battery_low'];

function fake(opts = {}) {
  const d = Object.create(Radar.prototype);
  const caps = new Set(opts.caps || ALL);
  const values = { alarm_motion: false, alarm_human: false, measure_battery: 0, tuya_battery_low: true };
  const options = { 'measure_temperature.dew_point': { title: { en: 'Dew point' }, units: '\u0192' } };
  const store = { ...opts.store || {} };
  const settings = { zb_manufacturer_name: 'HOBEIAN', ...opts.settings || {} };
  d.log = () => {};
  d.error = () => {};
  d.driver = { id: 'presence_sensor_radar' };
  d.getSetting = (k) => settings[k];
  d.getSettings = () => ({ ...settings });
  d.setSettings = async (o) => { Object.assign(settings, o); };
  d.getStoreValue = (k) => store[k];
  d.getStore = () => ({ ...store });
  d.setStoreValue = async (k, v) => { store[k] = v; };
  d.getData = () => ({});
  d.hasCapability = (c) => caps.has(c);
  d.getCapabilities = () => [...caps];
  d.getCapabilityValue = (c) => c in values ? values[c] : null;
  d.getCapabilityOptions = (c) => options[c] || {};
  d.setCapabilityOptions = async (c, o) => { options[c] = { ...o }; };
  d.addCapability = async (c) => { caps.add(c); };
  d.setCapabilityValue = async (c, v) => { values[c] = v; };
  d.safeSetCapabilityValue = d.setCapabilityValue;
  d._setAlarmOrSafeCapability = d.setCapabilityValue;
  d._p3470FlushPendingOnWake = () => {};
  d._sendTimeSyncIfNeeded = () => {};
  d.updateRadioActivity = () => {};
  d._armRadarDynCapGuards = () => {};
  d._healRadarPhantomCaps = async () => {};
  d._applyRadarCapabilityProfile = async () => {};
  d._healZg204zkStaleBattery10 = async () => {};
  d._ensureInference = () => ({ updatePresenceDP: (v) => !!v, updateLux: (v) => v });
  d._nudgeCeilingDistanceArmFromLux = () => {};
  d._smartPresenceUnderOccupiedActive = () => false;
  d._gatePresenceAgainstFalsePositive = (v) => v;
  d._commitPresenceAndFlows = (v) => { values.alarm_motion = !!v; values.alarm_human = !!v; };
  d.values = values;
  d.store = store;
  d.settings = settings;
  d.caps = caps;
  return d;
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('P3728 HOBEIAN ZG-204ZV profile recovery', () => {
  it('prefers the Homey product id over a generic or stale stored model', () => {
    for (const modelId of ['TS0601', 'ZG-204ZM']) {
      const d = fake({ store: { modelId }, settings: { zb_product_id: 'ZG-204ZV' } });
      assert.strictEqual(d._getRadarConfig().configName, 'ZG_204ZV_MULTISENSOR');
      assert.strictEqual(d.store.radar_zg204zv_profile, true);
    }
    const d = fake({ store: { radar_zg204zv_profile: true } });
    assert.strictEqual(d._getRadarConfig().configName, 'ZG_204ZV_MULTISENSOR');
  });

  it('recovers from previously stored datapoints before the first report', async () => {
    const d = fake({ store: { dp_111_value: 72, dp_108_value: true, dp_110_value: 30 } });
    assert.strictEqual(d._getRadarConfig().configName, 'ZG_204ZV_MULTISENSOR');
    await d._handleDP(1, 0);
    await d._handleDP(101, 91);
    assert.strictEqual(d.values.alarm_motion, false);
    assert.strictEqual(d.values.measure_humidity, 91);
    await Zg.restore(d);
    assert.strictEqual(d.values.measure_battery, 30);
  });

  for (const entry of ['_handleDP', 'onTuyaDP']) {
    it('learns the climate datapoints and preserves presence through ' + entry, async () => {
      const d = fake({ caps: ['alarm_motion', 'alarm_human', 'measure_luminance'] });
      assert.strictEqual(d._getRadarConfig().configName, 'HOBEIAN_ZG204ZM_FALLBACK');
      let cleared = 0;
      d.homey = { clearInterval: () => { cleared++; } };
      d._pollingInterval = 1;
      d._dynamicDpMappings = { 121: { cap: 'measure_battery' } };
      await d[entry](1, 0);
      await d[entry](111, 72);
      await d[entry](101, 91);
      assert.strictEqual(d.values.alarm_motion, false);
      await d[entry](108, true);
      await flush();
      await flush();
      assert.strictEqual(d._getRadarConfig().configName, 'ZG_204ZV_MULTISENSOR');
      assert.strictEqual(d.values.measure_temperature, 7.2);
      assert.strictEqual(d.values.measure_humidity, 91);
      for (const c of ['measure_temperature', 'measure_humidity', 'measure_luminance', 'measure_battery']) {
        assert.ok(d.hasCapability(c), c);
      }
      assert.strictEqual(cleared, 1);
      assert.strictEqual(d.dpMappings[121], undefined);
      await d[entry](101, 88);
      assert.strictEqual(d.values.measure_humidity, 88);
      assert.strictEqual(d.values.alarm_motion, false);
      await d[entry](1, 1);
      assert.strictEqual(d.values.alarm_motion, true);
      await d[entry](1, 0);
      assert.strictEqual(d.values.alarm_motion, false);
      await d[entry](106, 1173);
      assert.strictEqual(d.values.measure_luminance, 1173);
    });
  }

  it('ignores calibration datapoints as battery and restores the real battery', async () => {
    const d = fake({ settings: { zb_product_id: 'ZG-204ZV' } });
    const b = Object.create(Battery.prototype);
    b.device = d;
    b._normalizeBatteryValue = (v) => v;
    b._validateBatteryValue = () => true;
    for (const dp of [104, 105]) {
      b._handleTuyaBatteryDP(dp, 0);
      b._updateBattery(0, true, { source: 'tuya-dp-' + dp });
    }
    await d.onTuyaDP(110, 30);
    assert.strictEqual(d.values.measure_battery, 30);
    assert.strictEqual(d.store.radar_zg204zv_battery, 30);
    b._updateBattery(0, true, { source: 'tuya-dp-105' });
    assert.strictEqual(d.values.measure_battery, 30);
    await Zg.syncLowBattery(d, 30);
    assert.strictEqual(d.values.tuya_battery_low, false);
  });

  it('repairs dew point units without waiting for paired climate reports', async () => {
    const d = fake({ caps: ['alarm_motion', 'alarm_human', 'measure_temperature.dew_point'],
      settings: { zb_product_id: 'ZG-204ZV' } });
    await Zg.restore(d);
    assert.strictEqual(d.getCapabilityOptions('measure_temperature.dew_point').units, '\u00b0C \u0192');
    assert.ok(d.hasCapability('measure_temperature'));
    assert.strictEqual(await Zg.repairDewPoint(d), false);
  });

  it('requests a single refresh only while the awake sensor is missing readings', async () => {
    const d = fake({ settings: { zb_product_id: 'ZG-204ZV' } });
    let queries = 0;
    d.zclNode = { endpoints: { 1: { clusters: { tuya: { dataQuery: async () => { queries++; } } } } } };
    await d._handleDP(1, 0);
    await d._handleDP(1, 0);
    await new Promise((resolve) => setTimeout(resolve, 650));
    assert.strictEqual(queries, 1);
  });

  it('leaves explicit and unidentified ZG-204ZM sensors on their own profile', async () => {
    const explicit = fake({ settings: { zb_product_id: 'ZG-204ZM' }, store: { radar_zg204zv_profile: true } });
    assert.strictEqual(explicit._getRadarConfig().configName, 'HOBEIAN_ZG204ZM');
    await explicit._handleDP(101, 1);
    assert.strictEqual(explicit.values.alarm_motion, true);

    const unknown = fake();
    await unknown._handleDP(121, 55);
    await unknown._handleDP(1, 1);
    assert.strictEqual(unknown._getRadarConfig().configName, 'HOBEIAN_ZG204ZM_FALLBACK');
    await unknown._handleDP(111, 72);
    await unknown._handleDP(108, true);
    assert.strictEqual(unknown._getRadarConfig().configName, 'HOBEIAN_ZG204ZM_FALLBACK');

    const zh = fake({ settings: { zb_product_id: 'ZG-204ZH' }, store: { dp_111_value: 72, dp_108_value: true } });
    assert.strictEqual(zh._getRadarConfig().configName, 'HOBEIAN_ZG204ZH');
  });
});
