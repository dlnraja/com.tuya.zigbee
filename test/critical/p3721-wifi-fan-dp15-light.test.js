'use strict';
// Forum 140352 #2388/#2389: WiFi fan light on DP15/16/17 and leftover temperature slider.
const assert = require('assert');
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const TuyaLocalDevice = require('../../lib/tuya-local/TuyaLocalDevice');
const WiFiFanDevice = require('../../drivers/wifi_fan/device');

const REPORT = { 1: false, 2: 'normal', 3: 6, 8: 'forward', 15: false, 16: 64, 17: 0, 22: 'off' };

function makeFan(initial = ['onoff', 'dim'], store = {}) {
  const fan = Object.create(WiFiFanDevice.prototype);
  const caps = new Set(initial);
  fan.caps = caps;
  fan.values = {};
  fan.options = {};
  fan.listeners = {};
  fan.writes = [];
  fan.store = store;
  fan.driver = { id: 'wifi_fan', manifest: { id: 'wifi_fan', class: 'fan' } };
  fan.homey = {};
  fan._genericMapped = true;
  fan.log = () => {};
  fan.error = () => {};
  fan.getSettings = () => ({});
  fan.getSetting = (k) => ({ fan_speed_min: 1, fan_speed_max: 6 })[k];
  fan.getStoreValue = (k) => store[k];
  fan.setStoreValue = async (k, v) => { store[k] = v; };
  fan.hasCapability = (c) => caps.has(c);
  fan.getCapabilities = () => [...caps];
  fan.addCapability = async (c) => { caps.add(c); };
  fan.getCapabilityValue = (c) => c in fan.values ? fan.values[c] : null;
  fan.setCapabilityValue = async (c, v) => { fan.values[c] = v; };
  fan.getCapabilityOptions = (c) => fan.options[c] || {};
  fan.setCapabilityOptions = async (c, o) => { fan.options[c] = o; };
  fan.registerCapabilityListener = (c, fn) => { fan.listeners[c] = fn; };
  fan._client = { setDP: async (dp, value) => { fan.writes.push([Number(dp), value]); } };
  return fan;
}

describe('P3721 WiFi fan DP15 light and legacy slider', () => {
  it('adds light, brightness and color temperature to an existing fan and writes the right DPs', async () => {
    const fan = makeFan();
    await fan._onData({ dps: { ...REPORT } });
    assert.strictEqual(fan.hasCapability('onoff.light'), true);
    assert.strictEqual(fan.hasCapability('dim.light'), true);
    assert.strictEqual(fan.hasCapability('light_temperature'), true);
    assert.strictEqual(fan.values['onoff.light'], false);
    assert.strictEqual(fan.values['dim.light'], 0.64);
    assert.strictEqual(fan.values.light_temperature, 1);
    assert.strictEqual(fan.hasCapability('target_temperature'), false);

    await fan.listeners['onoff.light'](true);
    await fan.listeners['dim.light'](0.5);
    await fan.listeners.light_temperature(0);
    await fan.listeners.light_temperature(1);
    assert.deepStrictEqual(fan.writes, [[15, true], [16, 50], [17, 100], [17, 0]]);

    await fan._onData({ dps: { 15: true, 17: 100 } });
    assert.strictEqual(fan.values['onoff.light'], true);
    assert.strictEqual(fan.values.light_temperature, 0);
  });

  it('restores the learned light mapping after a restart without re-pairing', async () => {
    const first = makeFan();
    await Promise.all([
      first._onData({ dps: { ...REPORT } }),
      first._onData({ dps: { ...REPORT } }),
    ]);
    const second = makeFan([...first.caps], first.store);
    await second._onData({ dps: { 15: true } });
    assert.strictEqual(second.values['onoff.light'], true);
    await second.listeners['onoff.light'](false);
    assert.deepStrictEqual(second.writes, [[15, false]]);
  });

  it('keeps DP9 for legacy fans and adds nothing to a fan without a light', async () => {
    const legacy = makeFan();
    await legacy._onData({ dps: { 1: true, 3: 2, 9: true } });
    await legacy.listeners['onoff.light'](false);
    assert.deepStrictEqual(legacy.writes, [[9, false]]);
    assert.strictEqual(legacy.hasCapability('light_temperature'), false);

    const plain = makeFan();
    await plain._onData({ dps: { 1: true, 3: 2 } });
    assert.deepStrictEqual([...plain.caps], ['onoff', 'dim']);
  });

  it('switches to the 0-1000 scale when the fan reports values above 100', async () => {
    const fan = makeFan();
    await fan._onData({ dps: { ...REPORT, 16: 500, 17: 250 } });
    assert.strictEqual(fan.values['dim.light'], 0.5);
    assert.strictEqual(fan.values.light_temperature, 0.75);
    await fan.listeners.light_temperature(0.5);
    assert.deepStrictEqual(fan.writes, [[17, 500]]);
  });

  it('relabels the leftover temperature slider and uses it for fan speed', async () => {
    const fan = makeFan(['onoff', 'dim', 'target_temperature']);
    const orig = TuyaLocalDevice.prototype.onInit;
    TuyaLocalDevice.prototype.onInit = async function () {};
    try { await fan.onInit(); } finally { TuyaLocalDevice.prototype.onInit = orig; }
    assert.strictEqual(fan.hasCapability('target_temperature'), true);
    assert.strictEqual(fan.options.dim.title.en, 'Fan speed');
    assert.strictEqual(fan.options.target_temperature.title.en, 'Fan speed (legacy slider)');
    assert.strictEqual(fan.options.target_temperature.units, '%');
    await fan.listeners.target_temperature(100);
    await fan.listeners.target_temperature(0);
    assert.deepStrictEqual(fan.writes, [[3, 6], [3, 1]]);
    await fan._onData({ dps: { ...REPORT, 3: 6 } });
    assert.strictEqual(fan.values.target_temperature, 100);
  });
});
