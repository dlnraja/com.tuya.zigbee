'use strict';
// P3520: GiEX QT06_2 / GX02 irrigation valves (zhc giex.ts QT06_2 + lib/legacy.ts dataPoints.giexWaterValve).
// The valve state is DP2, DP1 is the irrigation mode, battery % is DP108. The generic valve map read DP1 as
// on/off and wrote the valve command to DP1 (which switched the mode instead of the valve).
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..');
const QT06_2 = ['_TZE200_a7sghmms', '_TZE204_a7sghmms', '_TZE200_7ytb3h8u', '_TZE204_7ytb3h8u', '_TZE284_7ytb3h8u'];
const sent = [];

function load(driver) {
  const file = path.join(ROOT, 'drivers', driver, 'device.js');
  if (!fs.readFileSync(file, 'utf8').includes('GIEX_QT06_2_MFRS')) { return null; }
  const before = new Set(Object.keys(require.cache));
  const orig = Module._load;
  Module._load = function stub(request, parent, isMain) {
    if (request === 'homey') { return { Device: class {}, Driver: class {} }; }
    if (request === 'homey-zigbeedriver') {
      return { ZigBeeDevice: class { constructor() { this.log = () => {}; this.error = () => {}; } }, ZigBeeDriver: class {} };
    }
    if (request === 'zigbee-clusters') {
      return { Cluster: class {}, ZCLDataTypes: { uint8: 0x20, uint16: 0x21, uint32: 0x23, int8: 0x28, int16: 0x29, int32: 0x2b, enum8: 0x30, bitmap8: 0x18, buffer: 0x41, string: 0x42 } };
    }
    if (/lib\/zigbee\/Ef00OnlyInterview$/.test(request)) {
      return { forcePureTuyaDp: () => true, sendEf00DpMaxFallback: async (dev, dp, value, type) => { sent.push({ dp, value, type }); return true; } };
    }
    return orig.call(this, request, parent, isMain);
  };
  let Device;
  try { Device = require(file); } finally {
    Module._load = orig;
    for (const k of Object.keys(require.cache)) { if (!before.has(k)) { delete require.cache[k]; } }
  }
  return Device;
}

function fake(Device, mfr) {
  const d = Object.create(Device.prototype);
  d.getSetting = (k) => (k === 'zb_manufacturer_name' ? mfr : null);
  d.getData = () => ({});
  d.log = () => {};
  return d;
}

function composeDriversFor(mfr, pid) {
  const out = [];
  for (const id of fs.readdirSync(path.join(ROOT, 'drivers'))) {
    const p = path.join(ROOT, 'drivers', id, 'driver.compose.json');
    if (!fs.existsSync(p)) { continue; }
    const z = JSON.parse(fs.readFileSync(p, 'utf8')).zigbee || {};
    const m = (z.manufacturerName || []).map((x) => String(x).toLowerCase());
    if (m.includes(mfr.toLowerCase()) && (z.productId || []).includes(pid)) { out.push(id); }
  }
  return out;
}

describe('P3520 GiEX QT06_2 valve DP profile', () => {
  const drivers = ['water_valve_smart', 'water_valve_garden'].map((d) => [d, load(d)]).filter(([, D]) => D);

  it('water_valve_smart carries the profile on every branch', () => {
    assert.ok(drivers.some(([d]) => d === 'water_valve_smart'));
  });

  for (const [driver, Device] of drivers) {
    for (const mfr of QT06_2) {
      it(`${driver} ${mfr}: DP2 valve, DP1 mode stays internal, DP108 battery`, () => {
        const m = fake(Device, mfr).dpMappings;
        assert.equal(m[2].capability, 'onoff');
        assert.equal(m[2].transform(true), true);
        assert.equal(m[2].transform(0), false);
        assert.equal(m[1], undefined, 'DP1 is the irrigation mode, never the valve');
        assert.equal(m[108].capability, 'measure_battery');
        assert.equal(m[108].transform(87), 87);
        assert.equal(m[108].transform(140), 100);
        assert.equal(m[108].transform('x'), null);
        assert.equal(m[111], undefined);
        assert.equal(m[106], undefined, 'DP106 is not a valid temperature (zhc)');
      });
    }

    it(`${driver}: valve TX goes to DP2 for QT06_2 only`, async () => {
      sent.length = 0;
      const d = fake(Device, '_TZE284_7ytb3h8u');
      assert.equal(await d._setOnOff(true), true);
      assert.deepEqual(sent, [{ dp: 2, value: true, type: 'bool' }]);
    });

    it(`${driver}: substring look-alikes and other valves keep their previous map`, () => {
      const other = fake(Device, '_TZE284_a7sghmms');
      assert.equal(other.isGiexQt06, false, 'not in the zhc QT06_2 fingerprint');
      const generic = fake(Device, '_TZE200_unknownvalve').dpMappings;
      assert.notEqual((generic[2] || {}).capability, 'onoff');
    });
  }

  it('each QT06_2 couple pairs on exactly one valve driver that carries the profile', () => {
    for (const mfr of ['_TZE200_7ytb3h8u', '_TZE204_7ytb3h8u', '_TZE284_7ytb3h8u', '_TZE200_a7sghmms', '_TZE204_a7sghmms']) {
      const ds = composeDriversFor(mfr, 'TS0601');
      assert.equal(ds.length, 1, `${mfr}: ${ds.join(',')}`);
      assert.ok(drivers.some(([d]) => d === ds[0]), `${mfr} on ${ds[0]} without the GiEX profile`);
    }
  });

  it('Apple Home / Siri: valve drivers keep a standard class and the standard onoff capability', () => {
    for (const [driver] of drivers) {
      const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers', driver, 'driver.compose.json'), 'utf8'));
      assert.ok(['other', 'socket', 'button'].includes(c.class), `${driver} class ${c.class}`);
      assert.ok(c.capabilities.includes('onoff'));
      assert.ok(c.capabilities.includes('measure_battery'));
    }
  });
});
