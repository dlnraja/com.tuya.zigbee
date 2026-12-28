'use strict';
/**
 * P3718 lot 2026-12-28 (Dylan: "repond et fix tout"):
 *  1. Marcos HOBEIAN ZG-302ZM-1CH (_TZE200_khzbklyh/TS0601, forum #2381):
 *     couple moved presence_sensor_radar ([0,61184], never matches his ZCL
 *     interview) -> motion_sensor_switch ([0,6], IAS 1280 + DP101).
 *  2. Wi-Fi pair (Seba #2382/#2385, Victor #2384): doEasy / doSmartLife cloud
 *     / doIoT success opens list_devices (no Next button on configure view);
 *     list_devices throws actionable counters instead of silent [];
 *     wifi_fan orphan target_temperature gets an ack listener.
 *  3. Seba TS130F shutters (#2383): movetime direct write, calibration
 *     sequence on rejection, read-back log, global onSettings deadline.
 *  4. tuyapi crashes v9.0.1768: invalid key length RangeError + socket
 *     ECONNRESET re-emitted as unlistened 'error' crashing the app.
 */
const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('events');

const ROOT = path.resolve(__dirname, '..', '..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const { describe, it } = typeof globalThis.describe === 'function' ? globalThis : require('node:test');

describe('P3718 Marcos couple placement', () => {
  it('motion_sensor_switch is the single owner in compose + app.json, endpoints [0,6]', () => {
    const owners = [];
    for (const d of fs.readdirSync(path.join(ROOT, 'drivers'))) {
      const p = path.join('drivers', d, 'driver.compose.json');
      if (!fs.existsSync(path.join(ROOT, p))) { continue; }
      const z = readJson(p).zigbee;
      if (z && (z.manufacturerName || []).some((x) => String(x).toLowerCase() === '_tze200_khzbklyh')
        && (z.productId || []).some((x) => String(x).toUpperCase() === 'TS0601')) { owners.push(d); }
    }
    assert.deepStrictEqual(owners, ['motion_sensor_switch']);
    const app = readJson('app.json');
    const appOwners = app.drivers.filter((d) => d.zigbee
      && (d.zigbee.manufacturerName || []).some((x) => String(x).toLowerCase() === '_tze200_khzbklyh')
      && (d.zigbee.productId || []).some((x) => String(x).toUpperCase() === 'TS0601')).map((d) => d.id);
    assert.deepStrictEqual(appOwners, ['motion_sensor_switch']);
    const motion = readJson('drivers/motion_sensor_switch/driver.compose.json');
    assert.deepStrictEqual(motion.zigbee.endpoints['1'].clusters, [0, 6]);
    assert.ok(motion.zigbee.manufacturerName.includes('_TZE200_khzbklyh'), 'exact wire form');
    const radar = readJson('drivers/presence_sensor_radar/driver.compose.json');
    assert.ok(!(radar.zigbee.manufacturerName || []).some((x) => String(x).toLowerCase() === '_tze200_khzbklyh'),
      'moved out of presence_sensor_radar');
    const sacred = readJson('config/architecture/publish-sacred-keep-couples.json').couples;
    assert.ok(sacred.some((c) => c.mfr === '_TZE200_khzbklyh' && c.pid === 'TS0601' && c.driverId === 'motion_sensor_switch'), 'sacred-keep pin');
    const pins = readJson('config/architecture/couple-driver-pins.json').pins;
    assert.ok(pins.some((c) => (c.mfr || []).includes('_TZE200_khzbklyh') && c.pid === 'TS0601' && c.driver === 'motion_sensor_switch'), 'couple-driver pin');
    const reported = readJson('data/leads/reported-couples.json').couples;
    assert.ok(reported.some((c) => c.mfr === '_TZE200_khzbklyh' && c.pid === 'TS0601'), 'reported-couples entry');
  });

  it('IAS Zone 1280 and DP101 drive alarm_motion', () => {
    const devPath = path.join(ROOT, 'drivers', 'motion_sensor_switch', 'device.js');
    const origLoad = Module._load;
    Module._load = function patchedLoad(request) {
      if (request === '../../lib/devices/UnifiedSwitchBase') { return class FakeBase {}; }
      if (request === '../../lib/mixins/VirtualButtonMixin') { return (B) => B; }
      if (request === '../../lib/mixins/PhysicalButtonMixin') { return (B) => B; }
      if (request === '../../lib/mixins/SonoffEwelinkMixin') {
        return { setupSonoffEwelink: async () => {}, handleSonoffEwlSettings: async () => {} };
      }
      if (request === '../../lib/utils/SleepyDeviceInit') {
        return { fireAndForget: async () => null, ZCL_TIMEOUT_MS: 5000 };
      }
      return origLoad.apply(this, arguments);
    };
    let DeviceClass;
    try {
      delete require.cache[require.resolve(devPath)];
      DeviceClass = require(devPath);
    } finally {
      Module._load = origLoad;
      delete require.cache[require.resolve(devPath)];
    }
    const proto = DeviceClass.prototype;
    const events = [];
    const iasCl = { bind: async () => {}, zoneEnrollResponse: async () => {}, on: () => {} };
    const ep1 = { clusters: { iasZone: iasCl }, handleFrame: () => 'orig' };
    const fakeDev = {
      _motionIasWired: false,
      hasCapability: (c) => c === 'alarm_motion',
      safeSetCapabilityValue: async (cap, val, meta) => { events.push({ cap, val, src: meta && meta.source }); },
      _applyMotionState: proto._applyMotionState,
      _setupMotionIasFallback: proto._setupMotionIasFallback,
      dpMappings: null,
    };
    fakeDev._setupMotionIasFallback({ endpoints: { 1: ep1 } });
    iasCl.onZoneStatusChangeNotification({ zoneStatus: { alarm1: true } });
    assert.deepStrictEqual(events[events.length - 1], { cap: 'alarm_motion', val: true, src: 'iasZone' });
    ep1.handleFrame(1280, Buffer.from([0x19, 0x02, 0x00, 0x00, 0x00]), {});
    assert.deepStrictEqual(events[events.length - 1], { cap: 'alarm_motion', val: false, src: 'iasZone_raw' });
    const src = fs.readFileSync(devPath, 'utf8');
    assert.ok(src.includes("101: { capability: 'alarm_motion', type: 'bool' }"), 'DP101 -> alarm_motion');
  });
});

function loadPairScript() {
  const html = fs.readFileSync(path.join(ROOT, 'drivers', 'wifi_generic', 'pair', 'configure.html'), 'utf8');
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m, 'script block present');
  const elems = {};
  const makeEl = (id) => ({
    id, value: '', textContent: '', innerHTML: '', disabled: false, dataset: {}, style: {},
    options: [], selectedIndex: 0, checked: false,
    appendChild(o) { this.options.push(o); },
    addEventListener() { /* noop */ },
    classList: { add() { /* noop */ }, remove() { /* noop */ } },
  });
  const getEl = (id) => { if (!elems[id]) { elems[id] = makeEl(id); } return elems[id]; };
  const shownViews = [];
  const Homey = {
    ready() { /* noop */ },
    showView(v) { shownViews.push(v); },
    on() { /* noop */ },
    emit(evt, payload, cb) {
      if (evt === 'login') { cb(null, { success: true, count: 3, lan_count: 2, region: 'eu' }); }
      else if (evt === 'suggest_driver') { cb(null, { hints: [] }); }
      else if (evt === 'getSavedCredentials') { cb(null, { hasSaved: false, hasSecret: false }); }
      else if (cb) { cb(null, {}); }
    },
  };
  const ctx = {
    Homey,
    document: {
      getElementById: getEl,
      createElement: () => makeEl('opt'),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() { /* noop */ },
      body: { insertBefore() { /* noop */ }, firstChild: null },
    },
    setTimeout, clearTimeout,
  };
  vm.runInNewContext(m[1], ctx);
  return { ctx, elems, getEl, shownViews };
}

describe('P3718 Wi-Fi pair navigation', () => {
  it('doEasy success opens list_devices', () => {
    const { ctx, getEl, shownViews } = loadPairScript();
    getEl('ez_email').value = 'user@example.com';
    getEl('ez_pw').value = 'secret';
    getEl('ez_cc').value = '33';
    getEl('ez_schema').value = 'smartlife';
    ctx.doEasy();
    assert.deepStrictEqual(shownViews, ['list_devices']);
  });

  it('doSmartLife cloud branch success opens list_devices', () => {
    const { ctx, getEl, shownViews } = loadPairScript();
    getEl('sl_aid').value = 'access-id';
    getEl('sl_as').value = 'access-secret';
    getEl('sl_reg').value = 'eu';
    getEl('sl_schema').value = 'smartlife';
    ctx.doSmartLife();
    assert.deepStrictEqual(shownViews, ['list_devices']);
  });

  it('doIoT success opens list_devices', () => {
    const { ctx, getEl, shownViews } = loadPairScript();
    getEl('iot_aid').value = 'access-id';
    getEl('iot_as').value = 'access-secret';
    getEl('iot_reg').value = 'eu';
    ctx.doIoT();
    assert.deepStrictEqual(shownViews, ['list_devices']);
  });

  it('all wifi pair copies are identical to the wifi_generic source', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers', 'wifi_generic', 'pair', 'configure.html'), 'utf8');
    let checked = 0;
    for (const d of fs.readdirSync(path.join(ROOT, 'drivers'))) {
      const f = path.join(ROOT, 'drivers', d, 'pair', 'configure.html');
      if (!d.startsWith('wifi_') || !fs.existsSync(f)) { continue; }
      assert.strictEqual(fs.readFileSync(f, 'utf8'), src, `${d} pair copy drifted`);
      checked++;
    }
    assert.ok(checked >= 50, `expected >=50 wifi pair copies, got ${checked}`);
  });

  it('list_devices throws actionable counters when discovered devices have no local_key', async () => {
    const drvPath = path.join(ROOT, 'lib', 'tuya-local', 'TuyaLocalDriver.js');
    const origLoad = Module._load;
    delete require.cache[drvPath];
    Module._load = function patchedLoad(request, parent, isMain) {
      if (request === 'homey') { return { Driver: class Driver {} }; }
      if (request === 'qrcode') { return { toDataURL: async () => '' }; }
      return origLoad.call(this, request, parent, isMain);
    };
    let TuyaLocalDriver;
    try {
      TuyaLocalDriver = require(drvPath);
    } finally {
      Module._load = origLoad;
      delete require.cache[drvPath];
    }
    const drv = Object.create(TuyaLocalDriver.prototype);
    drv.id = 'wifi_fan';
    drv.log = () => {};
    drv.error = () => {};
    drv.homey = { settings: { get: () => null, set: () => {} }, i18n: { getLanguage: () => 'en' } };
    drv._auth = {
      getDevicesWithLocalKeys: async () => ({
        success: true,
        devices: [
          { id: 'bf1', name: 'Fan', category: 'fs', local_key: '' },
          { id: 'bf2', name: 'Fan 2', category: 'fs' },
        ],
      }),
    };
    drv._matchCloudAndLan = async (devices) => ({ devices, cloud_count: devices.length, lan_count: 0 });
    const handlers = {};
    await drv.onPair({ setHandler(name, fn) { handlers[name] = fn; } });
    await handlers.smartlife_get_devices();
    await assert.rejects(
      () => handlers.list_devices(),
      (err) => Boolean(err
        && err.message.includes('Found 2 device(s)')
        && err.message.includes('2 without a Local Key')
        && err.message.includes('Add this device')),
    );
  });

  it('wifi_fan orphan target_temperature gets an ack listener, absent cap does not', async () => {
    const { ensureOrphanSetpointAckListener } = require('../../lib/utils/OnoffAndSetpointGuard');
    const listeners = {};
    const dev = {
      hasCapability: (c) => c === 'target_temperature',
      registerCapabilityListener: (cap, fn) => { listeners[cap] = fn; },
      log: () => {},
    };
    assert.strictEqual(ensureOrphanSetpointAckListener(dev), true);
    assert.strictEqual(await listeners.target_temperature(21), 21);
    assert.strictEqual(ensureOrphanSetpointAckListener(dev), false, 'idempotent');
    const clean = {
      hasCapability: () => false,
      registerCapabilityListener: () => { throw new Error('must not register'); },
    };
    assert.strictEqual(ensureOrphanSetpointAckListener(clean), false);
  });
});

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
