'use strict';

// P3721b: Forum 140352 #2388/#2389 (wifi_fan light + CCT) and #2390 (Tuya Cloud v2 thing/device failover)
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');

const WiFiFanDevice = require('../../drivers/wifi_fan/device.js');
const { DEVICE_LIST_APIS } = require('../../lib/tuya-local/TuyaAuthCatalog.js');
const TuyaSmartLifeAuth = require('../../lib/tuya-local/TuyaSmartLifeAuth.js');

function makeFanDevice(initialStore = {}, initialCaps = ['onoff', 'dim']) {
  const dev = Object.create(WiFiFanDevice.prototype);
  const store = { ...initialStore };
  const caps = new Map(initialCaps.map((c) => [c, null]));
  const listeners = new Map();
  const sent = [];
  const capOpts = {};

  dev.log = () => {};
  dev.error = () => {};
  dev._fanQuirkState = { lightUserOn: false };
  dev._fanLightListeners = new Set();
  dev.getStoreValue = (k) => store[k];
  dev.setStoreValue = async (k, v) => { store[k] = v; };
  dev.hasCapability = (c) => caps.has(c);
  dev.addCapability = async (c) => { caps.set(c, null); };
  dev.setCapabilityOptions = async (c, o) => { capOpts[c] = o; };
  dev.registerCapabilityListener = (c, fn) => { listeners.set(c, fn); };
  dev._setLocalCapabilityValue = async (c, v) => { caps.set(c, v); };
  dev._setDP = async (dp, val, meta) => { sent.push({ dp, val, meta }); };

  return { dev, store, caps, listeners, sent, capOpts };
}

describe('P3721b wifi_fan light/CCT and Tuya Cloud v2 failover', () => {
  it('handles wifi_fan DP 9/10/11 (numeric 100 scale) RX/TX and ignores countdown int on DP9', async () => {
    const { dev, store, caps, listeners, sent } = makeFanDevice();

    // Countdown int on DP9 must NOT create onoff.light
    await dev._handleFanLightDps({ 9: 60 });
    assert.strictEqual(caps.has('onoff.light'), false);

    await dev._handleFanLightDps({ 9: true, 10: 50, 11: 25 });
    assert.strictEqual(caps.get('onoff.light'), true);
    assert.strictEqual(caps.get('dim.light'), 0.5);
    assert.strictEqual(caps.get('light_temperature'), 0.75);
    assert.strictEqual(store.fan_light_switch_dp, 9);
    assert.strictEqual(store.fan_light_dim_dp, 10);
    assert.strictEqual(store.fan_light_temp_dp, 11);

    await listeners.get('onoff.light')(false);
    await listeners.get('dim.light')(0.8);
    await listeners.get('light_temperature')(0.2);

    assert.deepStrictEqual(sent.map((x) => [x.dp, x.val]), [
      [9, false],
      [10, 80],
      [11, 80],
    ]);
  });

  it('handles wifi_fan DP 15/16/17 (Calibo/fsd enum CCT) RX/TX', async () => {
    const { dev, store, caps, listeners, sent } = makeFanDevice();
    await dev._handleFanLightDps({ 15: true, 16: 250, 17: 'warm' });
    assert.strictEqual(caps.get('onoff.light'), true);
    assert.strictEqual(caps.get('dim.light'), 0.25);
    assert.strictEqual(caps.get('light_temperature'), 1);
    assert.deepStrictEqual(store.fan_light_temp_ladder, ['cool', 'neutral', 'warm']);

    await listeners.get('light_temperature')(0);
    assert.strictEqual(sent[0].dp, 17);
    assert.strictEqual(sent[0].val, 'cool');
  });

  it('handles wifi_fan DP 20/22/23 (1000 scale) and re-arms stored listeners on restart', async () => {
    const { dev, store, caps, listeners, sent } = makeFanDevice();
    await dev._handleFanLightDps({ 20: false, 22: 600, 23: 500 });
    assert.strictEqual(caps.get('onoff.light'), false);
    assert.strictEqual(caps.get('dim.light'), 0.6);
    assert.strictEqual(caps.get('light_temperature'), 0.5);
    assert.strictEqual(store.fan_light_dim_max, 1000);
    assert.strictEqual(store.fan_light_temp_max, 1000);

    // Simulate restart with persisted store & existing capabilities
    const restarted = makeFanDevice(store, ['onoff', 'dim', 'onoff.light', 'dim.light', 'light_temperature']);
    restarted.dev._initFanLightCapabilities();
    assert.ok(restarted.listeners.has('onoff.light'));
    assert.ok(restarted.listeners.has('dim.light'));
    assert.ok(restarted.listeners.has('light_temperature'));

    await restarted.listeners.get('onoff.light')(true);
    await restarted.listeners.get('dim.light')(0.5);
    await restarted.listeners.get('light_temperature')(0.25);
    assert.deepStrictEqual(restarted.sent.map((x) => [x.dp, x.val]), [
      [20, true],
      [22, 500],
      [23, 750],
    ]);
  });

  it('TuyaAuthCatalog includes cloud_thing_v2 (/v2.0/cloud/thing/device)', () => {
    const entry = DEVICE_LIST_APIS.find((a) => a.id === 'cloud_thing_v2');
    assert.ok(entry, 'cloud_thing_v2 present in DEVICE_LIST_APIS');
    assert.strictEqual(entry.method, 'GET');
    assert.strictEqual(entry.path, '/v2.0/cloud/thing/device');
    assert.strictEqual(entry.kind, 'v2_thing');
  });

  it('TuyaSmartLifeAuth fetches devices via /v2.0/cloud/thing/device fallback', async () => {
    const auth = new TuyaSmartLifeAuth({ region: 'eu', autoRegion: false });
    auth.accessId = 'id';
    auth.accessKey = 'key';
    auth.log = () => {};
    auth.tokenInfo = { uid: 'u1', access_token: 'tok' };
    auth._authenticatedRequest = async (_method, reqPath) => {
      if (reqPath === '/v2.0/cloud/thing/device') {
        return {
          success: true,
          result: [{ id: 'bf123', name: 'Fan Light', local_key: 'abc123', category: 'fsd' }],
          has_more: false,
        };
      }
      return { success: true, result: [] };
    };
    const res = await auth.getDevicesWithLocalKeys();
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.devices.length, 1);
    assert.strictEqual(res.devices[0].id, 'bf123');
    assert.strictEqual(res.withKeys, 1);
  });

  it('TuyaSmartLifeAuth autoRegion fails over eu -> we when 0 devices returned', async () => {
    const auth = new TuyaSmartLifeAuth({ region: 'eu', autoRegion: true });
    auth.accessId = 'id';
    auth.accessKey = 'key';
    auth.log = () => {};
    auth.tokenInfo = { uid: 'u1', access_token: 'tok' };
    const tried = [];
    auth.loginWithApiKey = async () => {
      tried.push(auth.region);
      auth.tokenInfo = { uid: 'u1', access_token: 'tok' };
      return { success: true };
    };
    auth._authenticatedRequest = async (_method, reqPath) => {
      if (auth.region === 'we' && reqPath === '/v2.0/cloud/thing/device') {
        return {
          success: true,
          result: [{ id: 'bfwe1', name: 'Plug WE', local_key: 'keywe' }],
          has_more: false,
        };
      }
      return { success: true, result: [] };
    };
    const res = await auth.getDevicesWithLocalKeys();
    assert.strictEqual(res.success, true);
    assert.strictEqual(auth.region, 'we');
    assert.ok(tried.includes('we'), 'tried western europe region');
    assert.strictEqual(res.devices[0].id, 'bfwe1');
  });

  it('TuyaSmartLifeAuth surfaces actionable error messages for codes 28841002, 1106, and 2406', async () => {
    for (const [code, re] of [
      ['28841002', /trial expired/i],
      ['1106', /permission denied/i],
      ['2406', /invalid/i],
    ]) {
      const auth = new TuyaSmartLifeAuth({ region: 'eu', autoRegion: false });
      auth.accessId = 'id';
      auth.accessKey = 'key';
      auth.log = () => {};
      auth.tokenInfo = { uid: 'u1', access_token: 'tok' };
      auth._authenticatedRequest = async () => ({ success: false, code, msg: 'err' });
      const res = await auth.getDevicesWithLocalKeys();
      assert.strictEqual(res.success, false, `code ${code} returns success=false`);
      assert.match(res.error, re);
      assert.ok(res.error.includes(code));
    }
  });
});
