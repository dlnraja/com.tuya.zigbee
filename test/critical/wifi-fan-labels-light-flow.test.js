'use strict';
// Forum 140352 #2396-#2398 (@Seba): distinct labels and light-only Flow actions.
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

const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '../..');
const read = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));

function flowDriver() {
  const WiFiFanDriver = require('../../drivers/wifi_fan/driver');
  const cards = {};
  const listeners = {};
  for (const a of read('drivers/wifi_fan/driver.flow.compose.json').actions) {
    cards[a.id] = { registerRunListener(fn) { listeners[a.id] = fn; } };
  }
  const driver = Object.create(WiFiFanDriver.prototype);
  driver.homey = { flow: { getActionCard: (id) => cards[id] } };
  driver.log = () => {};
  return { driver, listeners };
}

describe('WiFi fan distinct labels and light Flow actions', () => {
  it('labels an already-paired fan without new data and keeps other options', async () => {
    const fan = makeFan({ caps: ['onoff', 'dim', 'onoff.light', 'dim.light', 'onoff.reverse'] });
    fan.homey = { i18n: { getLanguage: () => 'de' } };
    fan.options = {
      onoff: { title: 'Eingeschaltet', preventInsights: true },
      'onoff.light': {},
      'onoff.reverse': { title: { en: 'Eingeschaltet' } },
      dim: { title: 'Dimmlevel', step: 0.2 },
      'dim.light': { title: { en: 'Dim level' } },
    };
    await FanLightProfile.queueSync(fan, null);
    assert.strictEqual(fan.options.onoff.title.de, 'Ventilator');
    assert.strictEqual(fan.options['onoff.light'].title.de, 'Licht');
    assert.strictEqual(fan.options['onoff.reverse'].title.de, 'Rückwärtslauf');
    assert.strictEqual(fan.options.dim.title.de, 'Lüftergeschwindigkeit');
    assert.strictEqual(fan.options['dim.light'].title.de, 'Lichthelligkeit');
    assert.strictEqual(fan.options.onoff.preventInsights, true);
    assert.strictEqual(fan.options.dim.step, 0.2);

    let writes = 0;
    fan.setCapabilityOptions = async (c, o) => { writes++; fan.options[c] = o; };
    await fan._onData({ dps: { ...SEBA_REPORT } });
    await FanLightProfile.queueSync(fan, null);
    const lightWrites = writes;
    await fan._onData({ dps: { ...SEBA_REPORT } });
    assert.strictEqual(writes, lightWrites);
    assert.deepStrictEqual([...fan.caps].sort(),
      ['dim', 'dim.light', 'light_temperature', 'onoff', 'onoff.light', 'onoff.reverse'].sort());
  });

  it('preserves custom names and falls back to a localized string if translations are rejected', async () => {
    const fan = makeFan({
      caps: ['onoff', 'dim', 'onoff.light'],
      store: { p3570_cap_titles: { 'onoff.light': { text: 'Ceiling light' } } },
    });
    fan.homey = { i18n: { getLanguage: () => 'de' } };
    fan.options.dim = { title: { en: 'Bedroom fan speed' } };
    fan.setCapabilityOptions = async (c, o) => {
      if (c === 'onoff' && typeof o.title !== 'string') {throw new Error('unsupported title');}
      fan.options[c] = o;
    };
    await FanLightProfile.queueSync(fan, null);
    assert.strictEqual(fan.options.onoff.title, 'Ventilator');
    assert.strictEqual(fan.options.dim.title.en, 'Bedroom fan speed');
    assert.strictEqual(fan.options['onoff.light'].title.en, 'Ceiling light');
  });

  it('bounds repeated label writes when Homey does not retain the title', async () => {
    const fan = makeFan();
    let writes = 0;
    fan.setCapabilityOptions = async () => { writes++; };
    for (let i = 0; i < 10; i++) {await FanLightProfile.queueSync(fan, null);}
    assert.ok(writes <= 6, `too many writes: ${writes}`);
  });

  for (const light of [15, 9, 20]) {
    it(`controls only the light on DP${light}`, async () => {
      const store = light === 20 ? { fan_light_switch_dp: 20 } : {};
      const fan = makeFan({ store });
      if (light !== 20) {
        await fan._onData({ dps: light === 15 ? { ...SEBA_REPORT } : { 1: true, 9: false } });
      } else {
        fan.caps.add('onoff.light');
      }
      const { driver, listeners } = flowDriver();
      await driver.onInit();
      assert.strictEqual(await listeners.wifi_fan_light_on({ device: fan }), true);
      assert.strictEqual(fan.values['onoff.light'], true);
      assert.strictEqual(await listeners.wifi_fan_light_off({ device: fan }), true);
      assert.strictEqual(fan.values['onoff.light'], false);
      assert.deepStrictEqual(fan.writes, [[light, true], [light, false]]);
    });
  }

  it('reports Flow errors for fans without a light and for blocked commands', async () => {
    const { driver, listeners } = flowDriver();
    await driver.onInit();
    const plain = makeFan();
    await assert.rejects(listeners.wifi_fan_light_on({ device: plain }), /No light detected/);
    assert.deepStrictEqual(plain.writes, []);
    const fan = makeFan({ caps: ['onoff', 'onoff.light'] });
    fan._setDP = async () => false;
    await assert.rejects(listeners.wifi_fan_light_off({ device: fan }), /could not be sent/);
  });

  it('declares matching labels in compose and app manifests', () => {
    const compose = read('drivers/wifi_fan/driver.compose.json');
    const app = read('app.json').drivers.find((d) => d.id === 'wifi_fan');
    for (const cap of ['onoff', 'dim', 'onoff.light', 'dim.light', 'onoff.reverse']) {
      assert.ok(compose.capabilitiesOptions[cap].title.en);
      assert.deepStrictEqual(app.capabilitiesOptions[cap], compose.capabilitiesOptions[cap]);
    }
  });
});
