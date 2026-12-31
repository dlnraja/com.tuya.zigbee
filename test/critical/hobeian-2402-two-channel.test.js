'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { EventEmitter } = require('events');
const { describe, it } = global.describe && global.it ? global : require('node:test');
const ROOT = path.resolve(__dirname, '../..');
const h = require('../../lib/zigbee/HobeianTwoChannelSwitch');

function loadDriver() {
  const file = path.join(ROOT, 'drivers/motion_sensor_switch/device.js');
  class Base {
    async onNodeInit({ zclNode }) { this.zclNode = zclNode; }
    _handleDP(dp, v) { this.base.push([dp, v]); }
    async _setGangOnOff(g, v) { this.base.push(['send', g, v]); }
  }
  const identity = (B) => B;
  const stubs = {
    '../../lib/devices/UnifiedSwitchBase': Base,
    '../../lib/mixins/VirtualButtonMixin': identity,
    '../../lib/mixins/PhysicalButtonMixin': identity,
    '../../lib/mixins/SonoffEwelinkMixin': { setupSonoffEwelink: async () => {}, handleSonoffEwlSettings: async () => {} },
    '../../lib/utils/SleepyDeviceInit': {
      fireAndForget() { return Promise.resolve(); }, ZCL_TIMEOUT_MS: 1000,
    },
  };
  const orig = Module._load;
  Module._load = function (request, parent, ...rest) {
    if (parent && parent.filename === file && Object.prototype.hasOwnProperty.call(stubs, request)) {return stubs[request];}
    return orig.call(this, request, parent, ...rest);
  };
  try {
    delete require.cache[file];
    return require(file);
  } finally { Module._load = orig; }
}

function fixture(mfr = '_TZE200_ahpcyzth', pid = 'TS0601') {
  const D = loadDriver();
  const d = Object.create(D.prototype);
  const caps = new Set(['onoff', 'alarm_motion', 'button.1']);
  const values = {};
  const listeners = {};
  const commands = [];
  const endpoints = {};
  for (const g of [1, 2]) {
    const onOff = new EventEmitter();
    onOff.setOn = async () => { commands.push([g, true]); };
    onOff.setOff = async () => { commands.push([g, false]); };
    endpoints[g] = { clusters: { onOff }, handleFrame() { return 'forwarded'; } };
  }
  endpoints[1].clusters.iasZone = new EventEmitter();
  Object.assign(d, {
    base: [], driver: { id: 'motion_sensor_switch' },
    getData: () => ({ manufacturerName: mfr, productId: pid }),
    getSetting: () => null, getStoreValue: () => null,
    hasCapability: (c) => caps.has(c),
    addCapability: async (c) => { caps.add(c); },
    getCapabilityValue: (c) => values[c],
    safeSetCapabilityValue: async (c, v) => { values[c] = v; },
    registerCapabilityListener: (c, fn) => { listeners[c] = fn; },
    configureAttributeReporting: async () => {},
    initPhysicalButtonDetection: async () => {},
    initVirtualButtons: async () => {},
    log() {}, error(e) { throw e; },
  });
  return { d, node: { endpoints }, caps, values, listeners, commands };
}

describe('HOBEIAN two-channel motion switch (forum #2402)', () => {
  it('pairs only with Motion Sensor Switch, whose required clusters the device advertises', () => {
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const owners = app.drivers.filter((d) => (d.zigbee?.manufacturerName || []).some((m) => m.toLowerCase() === '_tze200_ahpcyzth'));
    assert.deepStrictEqual(owners.map((d) => d.id), ['motion_sensor_switch']);
    const reported = [0, 3, 4, 5, 6, 10, 32, 1280];
    for (const c of owners[0].zigbee.endpoints['1'].clusters) {assert.ok(reported.includes(c));}
    const { lookup } = require('../../lib/pairing/UserMisattributionRegistry');
    assert.strictEqual(lookup('_TZE200_ahpcyzth', 'TS0601').canonicalDriver, 'motion_sensor_switch');
  });

  it('controls and receives both relays independently and receives IAS presence', async () => {
    const f = fixture();
    await f.d.onNodeInit({ zclNode: f.node });
    assert.strictEqual(f.d.gangCount, 2);
    assert.ok(f.caps.has('onoff.gang2'));
    await f.d._setGangOnOff(1, true);
    await f.listeners['onoff.gang2'](true);
    await f.d._setGangOnOff(1, false);
    assert.deepStrictEqual(f.commands, [[1, true], [2, true], [1, false]]);
    assert.strictEqual(f.values.onoff, false);
    assert.strictEqual(f.values['onoff.gang2'], true);

    const ep = f.node.endpoints;
    ep[2].clusters.onOff.emit('attr.onOff', false);
    assert.strictEqual(f.values['onoff.gang2'], false);
    ep[1].clusters.iasZone.onZoneStatusChangeNotification({ zoneStatus: 1 });
    assert.strictEqual(f.values.alarm_motion, true);
    assert.strictEqual(ep[1].handleFrame(1280, Buffer.from([9, 1, 0, 4, 0, 0, 10])), 'forwarded');
    assert.strictEqual(f.values.alarm_motion, false);
    assert.strictEqual(f.values.alarm_tamper, true);
    ep[1].handleFrame(6, Buffer.from([8, 2, 10, 0, 0, 16, 1]));
    assert.strictEqual(f.values.onoff, true);
    f.d._handleDP(1, 0);
    assert.strictEqual(f.values.alarm_motion, false);
    f.d._handleDP(101, 0);
    f.d._handleDP(102, 1);
    assert.strictEqual(f.values.onoff, false);
    assert.strictEqual(f.values['onoff.gang2'], true);
    h.cleanup(f.d);
    assert.strictEqual(ep[2].clusters.onOff.listenerCount('attr.onOff'), 0);
  });

  it('reports an error when the second channel cannot be controlled', async () => {
    const f = fixture();
    await f.d.onNodeInit({ zclNode: f.node });
    f.node.endpoints[2].clusters.onOff.setOn = async () => { throw new Error('timeout'); };
    await assert.rejects(() => f.listeners['onoff.gang2'](true), /channel 2 write failed/);
    assert.deepStrictEqual(f.commands, []);
  });

  it('leaves the single-channel device and other products unchanged', async () => {
    const f = fixture('_TZE200_khzbklyh');
    assert.strictEqual(f.d.gangCount, 1);
    assert.strictEqual(f.d.dpMappings[101].capability, 'alarm_motion');
    f.d._handleDP(101, 1);
    await f.d._setGangOnOff(1, true);
    assert.deepStrictEqual(f.d.base, [[101, 1], ['send', 1, true]]);
    assert.strictEqual(h.matches(fixture('_TZE200_ahpcyzth', 'TS0209').d), false);
    assert.strictEqual(h.matches(fixture('_tze200_AHPCYZTH', 'ts0601').d), true);
  });

  it('supports existing devices on the radar driver', async () => {
    const f = fixture();
    f.d.driver.id = 'presence_sensor_radar';
    f.d.addCapability('alarm_human');
    f.values.onoff = false;
    await h.setup(f.d, f.node);
    f.node.endpoints[1].clusters.iasZone.emit('attr.zoneStatus', { alarm1: true });
    assert.strictEqual(f.values.alarm_human, true);
    await f.listeners['onoff.gang2'](true);
    assert.deepStrictEqual(f.commands, [[2, true]]);
  });
});
