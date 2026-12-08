'use strict';

/**
 * P3522 - NEO/Nous NAS-WV03B / NAS-WV03B2 / L14 gallon valves leave climate_sensor
 * for water_valve_smart (zhc neo.ts, same DP map as master P3037/P3436).
 * Exact couples |TS0601 only. Sonoff SWV pids must not stay on this Tuya driver.
 */

const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const lc = (arr) => new Set((arr || []).map((x) => String(x).toLowerCase()));

const MOVED = [
  '_tze204_a9ojznj8', '_tze284_a9ojznj8',
  '_tze204_rzrrjkz2', '_tze284_rzrrjkz2',
  '_tze204_uab532m0', '_tze284_uab532m0',
  '_tze284_nnhwcvbk',
];
const ADD_ONLY = ['_tze204_nnhwcvbk'];
const ALL = MOVED.concat(ADD_ONLY);
const LITRE = ['_tze204_z7a2jmyy', '_tze284_z7a2jmyy'];
const SWV = ['SWV-ZN', 'SWV-ZNE', 'SWV-ZFE', 'SWV-ZNU', 'SWV-ZFU', 'SWV-ZF2'];

const cacheBefore = new Set(Object.keys(require.cache));
const originalLoad = Module._load;
Module._load = function loadWithHomeyMocks(request, parent, isMain) {
  if (request === 'homey') { return { Device: class {}, Driver: class {}, App: class {} }; }
  if (request === 'homey-zigbeedriver') {
    return { ZigBeeDevice: class { constructor() { this.log = () => {}; this.error = () => {}; } }, ZigBeeDriver: class {} };
  }
  if (request === 'zigbee-clusters') {
    return { Cluster: class {}, ZCLDataTypes: {} };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const Device = require('../../drivers/water_valve_smart/device');
Module._load = originalLoad;
for (const k of Object.keys(require.cache)) { if (!cacheBefore.has(k)) { delete require.cache[k]; } }

function fake(mfr) {
  const d = Object.create(Device.prototype);
  d.getSetting = (k) => (k === 'zb_manufacturer_name' ? mfr : null);
  d.getData = () => ({});
  d.log = () => {};
  d.error = () => {};
  return d;
}

describe('P3522 NEO sprinkler move climate_sensor -> water_valve_smart', () => {
  it('exact mfrs sit on water_valve_smart (compose + app.json), gone from climate_sensor', () => {
    const app = read('app.json');
    const drv = (id) => app.drivers.find((d) => d.id === id);
    const sources = [
      { wv: read('drivers/water_valve_smart/driver.compose.json'), cs: read('drivers/climate_sensor/driver.compose.json') },
      { wv: drv('water_valve_smart'), cs: drv('climate_sensor') },
    ];
    for (const src of sources) {
      const wv = lc(src.wv.zigbee.manufacturerName);
      const cs = lc(src.cs.zigbee.manufacturerName);
      assert.ok(src.wv.zigbee.productId.includes('TS0601'), 'TS0601 missing on water_valve_smart');
      for (const s of SWV) {
        assert.ok(!src.wv.zigbee.productId.includes(s), `${s} must not stay on water_valve_smart (Sonoff, zhc sonoff.ts)`);
      }
      for (const m of ALL) {
        assert.ok(wv.has(m), `${m} missing on water_valve_smart`);
        assert.ok(!cs.has(m), `${m} still on climate_sensor`);
      }
    }
  });

  it('gallon models use the NEO DP map (DP1 valve, DP11 battery %, DP15 internal); litre models keep meter_water', () => {
    for (const mfr of ALL) {
      const m = fake(mfr).dpMappings;
      assert.equal(m[1].capability, 'onoff', mfr);
      assert.equal(m[11].capability, 'measure_battery', mfr);
      assert.equal(m[15].capability, null, mfr);
    }
    for (const mfr of LITRE) {
      const m = fake(mfr).dpMappings;
      assert.equal(m[1].capability, 'onoff', mfr);
      assert.equal(m[15].capability, 'meter_water', mfr);
    }
  });
});
