'use strict';

// P3452 - diags 0955e51a + f98aae6e (HOBEIAN ZG-204ZK _TZE200_ka8l86iu, app 9.0.1649):
// generic battery DPs 2/4/102 are radar settings on this profile, DP124 (const 10) was auto-read as battery.
const assert = require('assert');
const testApi = global.describe && global.it ? global : require('node:test');
const { describe, it } = testApi;

const UBH = require('../../lib/battery/UnifiedBatteryHandler');
const Handler = UBH.UnifiedBatteryHandler || UBH;
const configsMod = require('../../drivers/presence_sensor_radar/configs.js');
const SENSOR_CONFIGS = configsMod.SENSOR_CONFIGS || configsMod;

function makeHandler(device) {
  const h = Object.create(Handler.prototype);
  h.device = device;
  h._profile = null;
  h.lastValue = null;
  h.updates = [];
  h._normalizeBatteryValue = (v) => Number(v);
  h._validateBatteryValue = () => true;
  h._updateBattery = (p, _f, meta) => { h.updates.push([p, meta && meta.source]); };
  return h;
}

function radarDevice(cfg) {
  return { log: () => {}, _getRadarConfig: () => cfg, get dpMappings() { return cfg.dpMap; } };
}

describe('P3452 ZG-204ZK battery DP ownership', () => {
  for (const key of ['HOBEIAN_ZG204ZK', 'KA8L86IU_BATTERY']) {
    it(`${key}: DP2/DP4/DP102 settings never reach measure_battery, DP121 does`, () => {
      const h = makeHandler(radarDevice(SENSOR_CONFIGS[key]));
      h._handleTuyaBatteryDP(2, 6);
      h._handleTuyaBatteryDP(4, 500);
      h._handleTuyaBatteryDP(102, 60);
      h._handleTuyaBatteryDP(121, 80);
      assert.deepStrictEqual(h.updates, [[80, 'tuya-dp-121']]);
    });

    it(`${key}: DP124 is mapped internal so DP-AUTO cannot guess battery`, () => {
      const e = SENSOR_CONFIGS[key].dpMap[124];
      assert.ok(e && e.cap === null && e.internal, 'DP124 must be an internal entry');
    });
  }

  it('devices without an explicit DP role keep the legacy battery DP path', () => {
    const h = makeHandler({ log: () => {}, dpMappings: { 4: {} } });
    h._handleTuyaBatteryDP(4, 55);
    h._handleTuyaBatteryDP(15, 70);
    assert.deepStrictEqual(h.updates.map(u => u[0]), [55, 70]);
  });

  it('a DP map that names battery keeps it, and a battery profile dpId wins over the map', () => {
    const h = makeHandler({ log: () => {}, dpMappings: { 4: { capability: 'measure_battery' }, 102: { cap: null, setting: 'fading_time' } } });
    h._handleTuyaBatteryDP(4, 40);
    h._profile = { dpId: 102 };
    h._handleTuyaBatteryDP(102, 30);
    assert.deepStrictEqual(h.updates.map(u => u[0]), [40, 30]);
  });
});
