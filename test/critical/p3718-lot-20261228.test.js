'use strict';
// P3718 port: TS130F calibration sequence and tuyapi crash guards.
const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const path = require('path');
const { EventEmitter } = require('events');
const ROOT = path.resolve(__dirname, '..', '..');
const { describe, it } = typeof globalThis.describe === 'function' ? globalThis : require('node:test');

function loadWallCurtain() {
  const devicePath = path.join(ROOT, 'drivers', 'wall_curtain_switch', 'device.js');
  const origLoad = Module._load;
  class FakeBase {
    constructor() {
      this._settings = { movetime: 30 };
      this._caps = new Set(['windowcoverings_set', 'windowcoverings_state']);
      this._logs = [];
    }
    log(...args) { this._logs.push(args.join(' ')); }
    getSetting(k) { return this._settings[k]; }
    async setSettings(obj) { Object.assign(this._settings, obj); }
    hasCapability(c) { return this._caps.has(c); }
    async addCapability(c) { this._caps.add(c); }
    async onSettings() {}
  }
  delete require.cache[require.resolve(devicePath)];
  Module._load = function patchedLoad(request) {
    if (request.endsWith('TuyaZigbeeDevice')) { return FakeBase; }
    if (request.endsWith('PhysicalButtonMixin') || request.endsWith('VirtualButtonMixin')) { return (B) => B; }
    if (request.endsWith('LazyDeviceClass')) {
      return { lazyDeviceClass: (mod, factory) => { mod.exports = factory(); } };
    }
    if (request.endsWith('safe-timers')) {
      return { safeSetTimeout: (_ctx, fn, ms) => setTimeout(fn, ms), safeClearTimeout: (_ctx, t) => clearTimeout(t) };
    }
    if (request.endsWith('CoverIdleSettle')) { return { trackCover: () => {} }; }
    return origLoad.apply(this, arguments);
  };
  try {
    return require(devicePath);
  } finally {
    Module._load = origLoad;
    delete require.cache[require.resolve(devicePath)];
  }
}

function curtainDev(Cls, cover) {
  const dev = new Cls();
  dev.zclNode = { endpoints: { 1: { clusters: { windowCovering: cover } } } };
  return dev;
}

describe('P3718 TS130F movetime calibration sequence', () => {
  it('direct write accepted with matching read-back, no calibration sequence', async () => {
    const Cls = loadWallCurtain();
    const writes = [];
    let stored = 300;
    const dev = curtainDev(Cls, {
      writeAttributes: async (attrs) => { writes.push(attrs); if ('calibrationTime' in attrs) { stored = attrs.calibrationTime; } },
      readAttributes: async () => ({ calibrationTime: stored }),
    });
    await dev.onSettings({ oldSettings: { movetime: 30 }, newSettings: { movetime: 18.3 }, changedKeys: ['movetime'] });
    assert.deepStrictEqual(writes, [{ calibrationTime: 183 }]);
    assert.ok(dev._logs.some((l) => l.includes('calibrationTime accepted: 183')), dev._logs.join(' | '));
  });

  it('rejection outside calibration mode falls back to Start -> time -> End and read-back accepts', async () => {
    const Cls = loadWallCurtain();
    const writes = [];
    let calibrating = false;
    let stored = 300;
    const dev = curtainDev(Cls, {
      writeAttributes: async (attrs) => {
        writes.push(attrs);
        if (attrs.calibrationMode === 'Start') { calibrating = true; return; }
        if (attrs.calibrationMode === 'End') { calibrating = false; return; }
        if ('calibrationTime' in attrs || 0xF003 in attrs) {
          if (!calibrating) { throw new Error('READ_ONLY outside calibration'); }
          stored = attrs.calibrationTime != null ? attrs.calibrationTime : attrs[0xF003];
        }
      },
      readAttributes: async () => ({ calibrationTime: stored }),
    });
    await dev.onSettings({ oldSettings: { movetime: 30 }, newSettings: { movetime: 25 }, changedKeys: ['movetime'] });
    assert.deepStrictEqual(writes, [
      { calibrationTime: 250 },
      { 0xF003: 250 },
      { calibrationMode: 'Start' },
      { calibrationTime: 250 },
      { calibrationMode: 'End' },
    ]);
    assert.strictEqual(stored, 250);
    assert.ok(dev._logs.some((l) => l.includes('accepted after calibration sequence')), dev._logs.join(' | '));
  });

  it('total rejection logs rejected and never throws', async () => {
    const Cls = loadWallCurtain();
    const dev = curtainDev(Cls, {
      writeAttributes: async () => { throw new Error('UNSUPPORTED_ATTRIBUTE'); },
      readAttributes: async () => ({ calibrationTime: 300 }),
    });
    await dev.onSettings({ oldSettings: { movetime: 30 }, newSettings: { movetime: 25 }, changedKeys: ['movetime'] });
    assert.ok(dev._logs.some((l) => l.includes('rejected after calibration sequence')), dev._logs.join(' | '));
  });

  it('silent device: onSettings returns at the global deadline', async () => {
    const Cls = loadWallCurtain();
    const dev = curtainDev(Cls, {
      writeAttributes: () => new Promise(() => {}), // never answers
      readAttributes: () => new Promise(() => {}),
    });
    dev._coverSettingsDeadlineMs = 150;
    const t0 = Date.now();
    // The driver unrefs its deadline timer because a live Homey app keeps the
    // event loop alive. Keep this test process alive until the deadline fires.
    const keepAlive = setInterval(() => {}, 1000);
    let elapsed;
    try {
      await dev.onSettings({ oldSettings: { movetime: 30 }, newSettings: { movetime: 25 }, changedKeys: ['movetime'] });
      elapsed = Date.now() - t0;
    } finally {
      clearInterval(keepAlive);
    }
    assert.ok(elapsed < 2000, `onSettings must return near deadline, took ${elapsed}ms`);
    assert.ok(dev._logs.some((l) => l.includes('settings deadline')), dev._logs.join(' | '));
  });
});

describe('P3718 tuyapi crash guards', () => {
  it('normalizeLocalKey rejects invalid lengths, accepts ascii16 and hex32', () => {
    const { normalizeLocalKey, isValidLocalKey } = require('../../lib/tuya-local/UdpDiscoveryKeys');
    assert.strictEqual(normalizeLocalKey('0123456789abcdef'), '0123456789abcdef');
    assert.strictEqual(normalizeLocalKey(Buffer.from('0123456789abcdef').toString('hex')), '0123456789abcdef');
    assert.strictEqual(normalizeLocalKey('short'), null);
    assert.strictEqual(normalizeLocalKey('0123456789abcdefg'), null);
    assert.strictEqual(normalizeLocalKey('é'.repeat(16)), null, '16 multibyte chars = 32 utf8 bytes');
    assert.strictEqual(isValidLocalKey('0123456789abcdef'), true);
    assert.strictEqual(isValidLocalKey('nope'), false);
    assert.strictEqual(isValidLocalKey(''), false);
    assert.strictEqual(isValidLocalKey(null), false);
  });

  it('client connect with invalid key emits auth-error, never reaches the cipher', async () => {
    const TuyaLocalClient = require('../../lib/tuya-local/TuyaLocalClient');
    let constructed = 0;
    TuyaLocalClient.__TuyAPI = class { constructor() { constructed++; } };
    try {
      const logs = [];
      const client = new TuyaLocalClient({ id: 'p3718-bad-key', key: 'too-short', ip: '192.0.2.1', log: (m) => logs.push(String(m)) });
      const authErrors = [];
      client.on('auth-error', (e) => authErrors.push(e));
      await client.connect(); // must not throw
      assert.strictEqual(constructed, 0, 'TuyAPI must not be constructed with an invalid key');
      assert.strictEqual(authErrors.length, 1);
      assert.ok(authErrors[0].message.includes('Invalid local_key length'));
      await client.destroy();
    } finally {
      delete TuyaLocalClient.__TuyAPI;
    }
  });

  it('socket ECONNRESET re-emitted by tuyapi does not crash without an error listener', async () => {
    const TuyaLocalClient = require('../../lib/tuya-local/TuyaLocalClient');
    class FakeTuyAPI extends EventEmitter {
      async find() {}
      async connect() {
        const err = new Error('read ECONNRESET');
        err.code = 'ECONNRESET';
        this.emit('error', new Error('Error from socket: ' + err.message));
        this.emit('connected');
        return true;
      }
      async disconnect() {}
    }
    TuyaLocalClient.__TuyAPI = FakeTuyAPI;
    try {
      const logs = [];
      const client = new TuyaLocalClient({
        id: 'p3718-econnreset', key: '0123456789abcdef', ip: '192.0.2.2',
        log: (...a) => logs.push(a.join(' ')),
      });
      // deliberately NO client.on('error') - the HybridManager crash shape
      await client.connect(); // must not throw
      assert.ok(logs.some((l) => l.includes('ECONNRESET')), logs.join(' | '));
      await client.destroy();
    } finally {
      delete TuyaLocalClient.__TuyAPI;
    }
  });

  it('probeLocalCredentials rejects invalid key without constructing tuyapi', async () => {
    const { probeLocalCredentials } = require('../../lib/tuya-local/TuyaPairingOrchestrator');
    const res = await probeLocalCredentials({ id: 'bf123', key: 'bad', ip: '192.0.2.3' }, () => {});
    assert.strictEqual(res.ok, false);
    assert.ok(res.reason.includes('invalid local_key length'), res.reason);
  });

  it('gateway options reject invalid key length', () => {
    const TuyaZigbeeBridge = require('../../lib/tuya-local/TuyaZigbeeBridge');
    assert.throws(
      () => TuyaZigbeeBridge.buildGatewayTuyApiOptions({ gatewayId: 'gw1', gatewayKey: 'bad' }),
      /Invalid gateway local_key length/,
    );
    const ok = TuyaZigbeeBridge.buildGatewayTuyApiOptions({ gatewayId: 'gw1', gatewayKey: '0123456789abcdef' });
    assert.strictEqual(ok.key, '0123456789abcdef');
  });
});
