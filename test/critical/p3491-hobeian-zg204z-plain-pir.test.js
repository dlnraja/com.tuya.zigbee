'use strict';
/**
 * P3491 - HOBEIAN ZG-204Z (forum 140352 #2299 DomLAJO interview): plain PIR, not a DP radar.
 * Interview: in 0x0000 0x0003 0x0500 0x0406 0xEF00 0x0001, no out clusters, zoneType motionSensor,
 * occupancySensorType pir. Z2M zigbee-herdsman-converters hobeian.ts ZG-204Z has no tuyaBase and no DP:
 * motion = ssIasZone alarm_1, battery = genPowerCfg, exposes battery/voltage/sensitivity/keep_time/occupancy,
 * no illuminance. Before: modelId ZG-204Z fell to the HOBEIAN brand-only ZG204ZM_FALLBACK (luminance + EF00
 * DP map, 60 s dataQuery on a sleepy battery node, noIasMotion).
 */
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const cfgMod = require('../../drivers/presence_sensor_radar/configs.js');
const { getSensorConfig } = cfgMod;
const SENSOR_CONFIGS = cfgMod.SENSOR_CONFIGS || cfgMod;

function fakeRadar(mfr, pid, calls) {
  const Cls = require('../../drivers/presence_sensor_radar/device.js');
  const d = Object.create(Cls.prototype);
  const settings = { zb_manufacturer_name: mfr, zb_product_id: pid, zb_model_id: pid };
  d.log = () => {};
  d.error = () => {};
  d.getSetting = (k) => settings[k];
  d.getStoreValue = () => undefined;
  d.getData = () => ({ manufacturerName: mfr, modelId: pid, productId: pid });
  d.hasCapability = () => false;
  d.getCapabilityValue = () => null;
  d._cachedRadarConfig = getSensorConfig(mfr, pid);
  d._getRadarConfig = () => d._cachedRadarConfig;
  void calls;
  return d;
}

describe('P3491 HOBEIAN ZG-204Z plain PIR routing', () => {
  it('routes the exact modelId ZG-204Z (any case) to its own IAS PIR config', () => {
    for (const m of ['ZG-204Z', 'zg-204z', ' ZG-204Z ']) {
      assert.strictEqual(getSensorConfig('HOBEIAN', m).configName, 'HOBEIAN_ZG204Z', m);
    }
  });

  it('keeps every sibling on its own config (no prefix capture)', () => {
    const want = {
      'ZG-204ZK': 'HOBEIAN_ZG204ZK', 'ZG-204ZL': 'HOBEIAN_ZG204ZL', 'ZG-204ZM': 'HOBEIAN_ZG204ZM',
      'ZG-204ZH': 'HOBEIAN_ZG204ZH', 'ZG-204ZQ': 'HOBEIAN_ZG204ZQ', 'ZG-204ZE': 'HOBEIAN_ZG204ZE',
      'ZG-204ZX': 'HOBEIAN_ZG204ZX', 'ZG-204ZV': 'ZG_204ZV_MULTISENSOR',
    };
    for (const [pid, name] of Object.entries(want)) {
      assert.strictEqual(getSensorConfig('HOBEIAN', pid).configName, name, pid);
    }
    assert.strictEqual(getSensorConfig('HOBEIAN', '').configName, 'HOBEIAN_ZG204ZM_FALLBACK', 'brand only stays soft');
  });

  it('config follows Z2M: IAS primary, battery from 0x0001, no lux, no DP, no poll, IAS motion not ignored', () => {
    const c = SENSOR_CONFIGS.HOBEIAN_ZG204Z;
    assert.strictEqual(c.modelId, 'ZG-204Z');
    assert.deepStrictEqual(c.sensors, [], 'HOBEIAN is a brand, never a manufacturer key');
    assert.strictEqual(c.useIasZone, true);
    assert.strictEqual(c.zclBattery, true);
    assert.strictEqual(c.hasIlluminance, false);
    assert.strictEqual(c.noTemperature, true);
    assert.strictEqual(c.noHumidity, true);
    assert.strictEqual(c.hasRelay, false);
    assert.strictEqual(c.needsPolling, false);
    assert.strictEqual(c.noDpQuery, true);
    assert.notStrictEqual(c.noIasMotion, true, 'motion arrives via IAS zoneStatus');
    assert.deepStrictEqual(c.dpMap, {}, 'no DP invented: Z2M defines none for ZG-204Z');
  });

  it('capabilities: motion + battery, no luminance, no relay button', () => {
    const d = fakeRadar('HOBEIAN', 'ZG-204Z');
    const caps = d.sensorCapabilities;
    assert.ok(caps.includes('alarm_motion'));
    assert.ok(caps.includes('measure_battery'));
    assert.ok(!caps.includes('measure_luminance'));
    assert.ok(!caps.includes('button.1'));
    assert.ok(!caps.includes('measure_temperature') && !caps.includes('measure_humidity'));
  });

  it('never transmits an EF00 query or time sync to the sleepy PIR', async () => {
    const d = fakeRadar('HOBEIAN', 'ZG-204Z');
    let tx = 0;
    const tuya = { dataQuery: async () => { tx++; }, command: async () => { tx++; } };
    const zclNode = { endpoints: { 1: { clusters: { tuya } } } };
    await d._requestDPRefresh(zclNode);
    await d._sendTimeSync(zclNode);
    assert.strictEqual(tx, 0);
  });

  it('the radar siblings still query on boot (gate is exact to ZG-204Z)', async () => {
    const d = fakeRadar('HOBEIAN', 'ZG-204ZM');
    let q = 0;
    const tuya = { dataQuery: async () => { q++; } };
    await d._requestDPRefresh({ endpoints: { 1: { clusters: { tuya } } } });
    assert.strictEqual(q, 1);
  });
});

describe('P3491 ZG-204 family coverage: exactly one driver per Z2M couple', () => {
  const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
  const owners = (mfr, pid) => app.drivers.filter((x) => x.zigbee
    && (x.zigbee.manufacturerName || []).some((m) => m.toLowerCase() === mfr.toLowerCase())
    && (x.zigbee.productId || []).includes(pid)).map((x) => x.id);

  it('HOBEIAN + every Z2M ZG-204* model id resolves to presence_sensor_radar only', () => {
    for (const pid of ['ZG-204Z', 'ZG-204ZE', 'ZG-204ZH', 'ZG-204ZK', 'ZG-204ZL', 'ZG-204ZM', 'ZG-204ZQ', 'ZG-204ZV', 'ZG-204ZX']) {
      assert.deepStrictEqual(owners('HOBEIAN', pid), ['presence_sensor_radar'], pid);
    }
  });
});
