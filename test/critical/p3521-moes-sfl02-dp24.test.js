'use strict';
// P3521: Moes SFL02-Z-1 (zhc moes.ts, whitelabel Nova Digital TPZ-1) relay state is DP24, DP1 is the static
// scene_1 action and DP18 the switch/scene mode. The generic gang map used DP1 for the relay (RX and TX)
// and the switch_1gang energy map read DP18 as watts.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..');
const SFL02 = ['_TZE200_stvgmdjz', '_TZE284_stvgmdjz', '_TZE200_ydkqbmpt', '_TZE200_z3u99qxt'];
const sent = [];
const superCalls = [];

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
    return { sendEf00DpMaxFallback: async (dev, dp, value, type) => { sent.push({ dp, value, type }); return true; } };
  }
  if (/lib\/devices\/UnifiedSwitchBase$/.test(request)) {
    return class Base {
      get dpMappings() { return { 1: { capability: 'onoff' }, 14: { capability: 'power_on_behavior' } }; }
      async _setGangOnOff(gang, value) { superCalls.push({ gang, value }); }
    };
  }
  return orig.call(this, request, parent, isMain);
};
let Device;
try { Device = require('../../drivers/switch_1gang/device'); } finally {
  Module._load = orig;
  for (const k of Object.keys(require.cache)) { if (!before.has(k)) { delete require.cache[k]; } }
}

function fake(mfr) {
  const d = Object.create(Device.prototype);
  d.getSetting = (k) => (k === 'zb_manufacturer_name' ? mfr : null);
  d.getData = () => ({});
  d.log = () => {};
  d.markAppCommand = () => {};
  return d;
}

describe('P3521 Moes SFL02-Z-1 relay on DP24', () => {
  for (const mfr of SFL02) {
    it(`${mfr}: DP24 is the relay, DP1 scene action and DP18 mode stay internal, no energy DPs`, () => {
      const m = fake(mfr).dpMappings;
      assert.equal(m[24].capability, 'onoff');
      assert.equal(m[24].transform(1), true);
      assert.equal(m[24].transform(false), false);
      assert.equal(m[1], undefined, 'DP1 is the scene action, never the relay');
      assert.equal(m[18], undefined, 'DP18 is the switch/scene mode, never watts');
      for (const dp of [17, 19, 20]) { assert.equal(m[dp], undefined, `DP${dp}`); }
    });
  }

  it('SFL02 TX writes DP24, never the base DP1 cascade', async () => {
    sent.length = 0; superCalls.length = 0;
    await fake('_TZE284_stvgmdjz')._setGangOnOff(1, true);
    assert.deepEqual(sent, [{ dp: 24, value: true, type: 'bool' }]);
    assert.equal(superCalls.length, 0);
  });

  it('other 1-gang switches keep the base map, energy DPs and TX path (additive)', async () => {
    sent.length = 0; superCalls.length = 0;
    const d = fake('_TZE200_someotherswitch');
    const m = d.dpMappings;
    assert.equal(m[1].capability, 'onoff');
    assert.equal(m[18].capability, 'measure_power');
    assert.equal(m[24], undefined);
    await d._setGangOnOff(1, false);
    assert.deepEqual(superCalls, [{ gang: 1, value: false }]);
    assert.equal(sent.length, 0);
  });

  it('Apple Home / Siri: switch_1gang keeps its standard class and onoff', () => {
    const c = require(path.join(ROOT, 'drivers/switch_1gang/driver.compose.json'));
    assert.ok(['socket', 'light', 'button'].includes(c.class), c.class);
    assert.ok(c.capabilities.includes('onoff'));
  });
});
