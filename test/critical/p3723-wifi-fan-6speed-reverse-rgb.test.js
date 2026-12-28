'use strict';
// Forum 140352 #2393 (@Seba): 6-speed auto-range, DP8/DP4 reverse direction, CCT enum & HSV color.
const assert = require('assert');
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const WiFiFanDevice = require('../../drivers/wifi_fan/device');
const FanLightProfile = require('../../lib/tuya-local/FanLightProfile');

// Exact diagnostic DP report from forum 140352 #2388/#2389/#2393 (@Seba).
const SEBA_REPORT = { 1: false, 2: 'normal', 3: 6, 8: 'forward', 15: false, 16: 64, 17: 0, 22: 'off' };

function makeFan(opts = {}) {
  const initialCaps = opts.caps || ['onoff', 'dim'];
  const store = opts.store ? { ...opts.store } : {};
  const settings = { fan_speed_min: 0, fan_speed_max: 100, ...opts.settings };
  const fan = Object.create(WiFiFanDevice.prototype);
  const caps = new Set(initialCaps);
  fan.caps = caps;
  fan.store = store;
  fan.values = {};
  fan.options = {};
  fan.listeners = {};
  fan.writes = [];
  fan.driver = { id: 'wifi_fan', manifest: { id: 'wifi_fan', class: 'fan' } };
  fan.homey = {};
  fan._genericMapped = true;
  fan.log = () => {};
  fan.error = () => {};
  fan.getSettings = () => ({ ...settings });
  fan.getSetting = (k) => settings[k];
  fan.getStoreValue = (k) => store[k];
  fan.setStoreValue = async (k, v) => { store[k] = v; };
  fan.hasCapability = (c) => caps.has(c);
  fan.getCapabilities = () => [...caps];
  fan.addCapability = async (c) => { caps.add(c); };
  fan.getCapabilityValue = (c) => c in fan.values ? fan.values[c] : null;
  fan.setCapabilityValue = async (c, v) => { fan.values[c] = v; };
  fan.safeSetCapabilityValue = async (c, v) => { fan.values[c] = v; };
  fan.getCapabilityOptions = (c) => fan.options[c] || {};
  fan.setCapabilityOptions = async (c, o) => { fan.options[c] = o; };
  fan.registerCapabilityListener = (c, fn) => { fan.listeners[c] = fn; };
  fan._client = { setDP: async (dp, value) => { fan.writes.push([Number(dp), value]); } };
  return fan;
}

describe('P3723 WiFi fan 6-speed auto-range, reverse direction, CCT enum & HSV color', () => {
  it('auto-learns 1-6 speed range from @Seba report with DEFAULT settings (0/100) and persists across restart', async () => {
    const fan = makeFan();
    await fan._onData({ dps: { ...SEBA_REPORT } });
    assert.deepStrictEqual(FanLightProfile.speedRange(fan), { min: 1, max: 6, asText: false });
    assert.strictEqual(fan.values.dim, 1);

    const rev = fan.dpMappings['3'].reverseTransform;
    assert.strictEqual(rev(0), 1);
    assert.strictEqual(rev(0.2), 2);
    assert.strictEqual(rev(0.4), 3);
    assert.strictEqual(rev(0.6), 4);
    assert.strictEqual(rev(0.8), 5);
    assert.strictEqual(rev(1), 6);

    const restarted = makeFan({ caps: [...fan.caps], store: fan.store });
    assert.deepStrictEqual(restarted._getFanSpeedRange(), { min: 1, max: 6 });
    assert.strictEqual(restarted.dpMappings['3'].reverseTransform(0.6), 4);
  });

  it('keeps plain fans at 0-100, auto-widens when DP3 > 6, and honors explicit user settings', async () => {
    const plain = makeFan();
    await plain._onData({ dps: { 1: true, 3: 2 } });
    assert.deepStrictEqual([...plain.caps], ['onoff', 'dim']);
    assert.strictEqual(FanLightProfile.speedRange(plain), null);
    assert.strictEqual(plain.values.dim, 0.02);

    const widened = makeFan();
    await widened._onData({ dps: { ...SEBA_REPORT } });
    assert.strictEqual(FanLightProfile.speedRange(widened).max, 6);
    await widened._onData({ dps: { 1: true, 2: 'normal', 3: 50 } });
    assert.deepStrictEqual(FanLightProfile.speedRange(widened), { min: 0, max: 100, asText: false });
    assert.strictEqual(widened.dpMappings['3'].reverseTransform(0.5), 50);

    const override = makeFan({ settings: { fan_speed_min: 1, fan_speed_max: 3 } });
    await override._onData({ dps: { ...SEBA_REPORT } });
    assert.deepStrictEqual(override._getFanSpeedRange(), { min: 1, max: 3 });
    assert.strictEqual(override.dpMappings['3'].reverseTransform(1), 3);
  });

  it('auto-learns string numeric speed values and writes strings back via _setDP', async () => {
    const fan = makeFan();
    await fan._onData({ dps: { 1: true, 2: 'normal', 3: '4', 8: 'forward' } });
    assert.deepStrictEqual(FanLightProfile.speedRange(fan), { min: 1, max: 6, asText: true });
    assert.strictEqual(FanLightProfile.speedAsText(fan), true);
    await fan._setDP(3, 5, { capability: 'dim', userAction: true });
    assert.deepStrictEqual(fan.writes, [[3, '5']]);
  });

  it('adds reverse direction on DP8 and DP4, toggles forward/reverse, and persists across restart', async () => {
    const fan8 = makeFan();
    await fan8._onData({ dps: { ...SEBA_REPORT } });
    assert.strictEqual(fan8.hasCapability('onoff.reverse'), true);
    assert.strictEqual(fan8.values['onoff.reverse'], false);
    await fan8.listeners['onoff.reverse'](true);
    await fan8.listeners['onoff.reverse'](false);
    assert.deepStrictEqual(fan8.writes, [[8, 'reverse'], [8, 'forward']]);

    const restarted = makeFan({ caps: [...fan8.caps], store: fan8.store });
    await restarted._onData({ dps: { 8: 'reverse' } });
    assert.strictEqual(restarted.values['onoff.reverse'], true);
    await restarted.listeners['onoff.reverse'](false);
    assert.deepStrictEqual(restarted.writes, [[8, 'forward']]);

    const fan4 = makeFan();
    await fan4._onData({ dps: { 1: true, 3: 3, 4: 'reverse' } });
    assert.strictEqual(fan4.hasCapability('onoff.reverse'), true);
    assert.strictEqual(fan4.values['onoff.reverse'], true);
    await fan4.listeners['onoff.reverse'](false);
    assert.deepStrictEqual(fan4.writes, [[4, 'forward']]);
  });

  it('supports string enum CCT on DP17 and 12-hex-char HSV color on DP24', async () => {
    const cct = makeFan();
    await cct._onData({ dps: { 15: true, 16: 80, 17: 'warm' } });
    assert.strictEqual(cct.values.light_temperature, 1);
    await cct.listeners.light_temperature(0);
    await cct.listeners.light_temperature(0.5);
    assert.deepStrictEqual(cct.writes, [[17, 'cool'], [17, 'neutral']]);

    const rgb = makeFan();
    await rgb._onData({ dps: { 15: true, 16: 80, 24: '00f003e803e8' } });
    assert.strictEqual(rgb.hasCapability('light_hue'), true);
    assert.strictEqual(rgb.hasCapability('light_saturation'), true);
    assert.ok(Math.abs(rgb.values.light_hue - (240 / 360)) < 0.001);
    assert.strictEqual(rgb.values.light_saturation, 1);
    assert.strictEqual(rgb.values['dim.light'], 0.8);

    await rgb.listeners.light_hue(0.5);
    assert.deepStrictEqual(rgb.writes, [[24, '00b403e80320']]);
  });
});
