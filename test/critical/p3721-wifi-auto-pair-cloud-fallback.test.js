'use strict';
// Forum 140352 #2384/#2390: automatic pairing logged "Devices total=0" while the LAN saw a device.
const assert = require('assert');
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const Auth = require('../../lib/tuya-local/TuyaSmartLifeAuth');
const { recoverAutoPair } = require('../../lib/tuya-local/AutoPairFallback');
const { matchCloudToLan } = require('../../lib/tuya-local/TuyaPairingOrchestrator');

const KEY = '0123456789abcdef';

function makeAuth(handler) {
  const logs = [];
  const calls = [];
  const auth = new Auth({ region: 'eu', log: (...a) => logs.push(a.join(' ')) });
  auth.accessId = 'test-access';
  auth.accessKey = 'test-secret';
  auth.tokenInfo = { access_token: 'test-token', uid: 'test-user' };
  auth._signedRequest = async (method, fullPath) => {
    const [path, qs] = fullPath.split('?');
    const query = Object.fromEntries(new URLSearchParams(qs || ''));
    calls.push({ path, query });
    return handler(path, query) || { success: false, code: 1106, msg: 'permission deny' };
  };
  return { auth, logs, calls };
}

describe('P3721 WiFi automatic pairing cloud fallbacks', () => {
  it('uses the v2 project device list when legacy lists are empty or refused', async () => {
    const { auth, calls } = makeAuth((path) => {
      if (path === '/v1.0/iot-01/associated-users/devices') {return { success: true, result: { devices: [], has_more: false } };}
      if (path === '/v2.0/cloud/thing/device') {
        return { success: true, result: [{ id: 'dev-a', name: 'Default', customName: 'Plug', localKey: KEY, category: 'cz', isOnline: true }] };
      }
      return null;
    });
    const res = await auth.getDevicesWithLocalKeys();
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.devices.length, 1);
    assert.strictEqual(res.devices[0].local_key, KEY);
    assert.strictEqual(res.devices[0].name, 'Plug');
    assert.strictEqual(res.devices[0].online, true);
    assert.strictEqual(calls.find((c) => c.path === '/v2.0/cloud/thing/device').query.page_size, '20');
  });

  it('paginates the v2 list with last_id and stops on a repeated page', async () => {
    const page = Array.from({ length: 20 }, (_, i) => ({ id: `dev-${  i}`, localKey: KEY }));
    const { auth, calls } = makeAuth((path, q) => {
      if (path !== '/v2.0/cloud/thing/device') {return null;}
      if (!q.last_id) {return { success: true, result: page };}
      return { success: true, result: [{ id: 'dev-last', localKey: KEY }] };
    });
    const res = await auth.getDevicesWithLocalKeys();
    assert.strictEqual(res.devices.length, 21);
    assert.strictEqual(calls.filter((c) => c.path === '/v2.0/cloud/thing/device')[1].query.last_id, 'dev-19');

    const loop = makeAuth((path) => path === '/v2.0/cloud/thing/device' ? { success: true, result: page } : null);
    const again = await loop.auth.getDevicesWithLocalKeys();
    assert.strictEqual(again.devices.length, 20);
    assert.ok(loop.calls.filter((c) => c.path === '/v2.0/cloud/thing/device').length <= 3);
  });

  it('does not call v2 when the legacy list already returns local keys', async () => {
    const { auth, calls } = makeAuth((path) => {
      if (path === '/v1.0/iot-01/associated-users/devices') {
        return { success: true, result: { devices: [{ id: 'dev-a', local_key: KEY }], has_more: false } };
      }
      return null;
    });
    const res = await auth.getDevicesWithLocalKeys();
    assert.strictEqual(res.devices.length, 1);
    assert.strictEqual(calls.some((c) => c.path === '/v2.0/cloud/thing/device'), false);
  });

  it('looks up a LAN-discovered device directly when every cloud list is empty', async () => {
    const { auth } = makeAuth((path) => {
      if (path === '/v1.0/devices/dev-lan') {return { success: true, result: { id: 'dev-lan', name: 'Lamp', local_key: KEY, category: 'dj' } };}
      return null;
    });
    const devRes = await auth.getDevicesWithLocalKeys();
    assert.strictEqual(devRes.devices.length, 0);
    const lan = [{ id: 'dev-lan', ip: 'lan-address', version: '3.5' }];
    const matched = { devices: matchCloudToLan(devRes.devices, lan), cloud_count: 0, lan_count: 1 };
    const driver = { log: () => {}, _loadSharingSession: () => null };
    const out = await recoverAutoPair(driver, auth, devRes, matched, Auth);
    assert.strictEqual(out.matched.devices[0].local_key, KEY);
    assert.strictEqual(out.matched.devices[0].ip, 'lan-address');
    assert.strictEqual(out.matched.cloud_count, 1);
    assert.strictEqual(out.message, undefined);
  });

  it('falls back to a saved Smart Life session when IoT returns nothing', async () => {
    const { auth } = makeAuth(() => null);
    const devRes = await auth.getDevicesWithLocalKeys();
    const sharing = {
      _mode: 'sharing',
      getDevicesWithLocalKeys: async () => ({ success: true, devices: [{ id: 'dev-s', name: 'Shared', local_key: KEY }] }),
    };
    const FakeAuth = { fromSharingSession: () => sharing };
    const driver = { log: () => {}, _loadSharingSession: () => ({ saved: true }), _saveSharingSession: () => {} };
    const out = await recoverAutoPair(driver, auth, devRes, { devices: [], cloud_count: 0, lan_count: 0 }, FakeAuth);
    assert.strictEqual(out.auth, sharing);
    assert.strictEqual(out.region, 'smartlife');
    assert.strictEqual(out.matched.devices.length, 1);
  });

  it('explains an empty result and logs only error codes', async () => {
    const { auth, logs } = makeAuth(() => null);
    const devRes = await auth.getDevicesWithLocalKeys();
    const driver = { log: () => {}, _loadSharingSession: () => null };
    const out = await recoverAutoPair(driver, auth, devRes, { devices: [], cloud_count: 0, lan_count: 1 }, Auth);
    assert.ok(out.message.includes('1106'));
    assert.ok(out.message.includes('Smart Life Login'));
    const text = logs.join(String.fromCharCode(10));
    assert.ok(text.includes('associated=error:1106'));
    assert.ok(!text.includes('test-user'));
    assert.ok(!text.includes('test-token'));
  });
});
