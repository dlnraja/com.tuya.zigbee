'use strict';
/**
 * P3705 (forum #2383 Seba _TZ3000_1dd0d5yi / TS130F):
 * WallCurtainSwitchDevice must handle movetime (0xF003 calibrationTime),
 * calibration_mode (0xF001 calibrationMode), reverse (0xF002 motorReversal),
 * and has_state cleanly with named+numeric fallback and never reject onSettings
 * when firmware returns READ_ONLY / UNSUPPORTED_ATTRIBUTE.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let runnerDescribe = global.describe;
let runnerIt = global.it;
if (typeof runnerDescribe !== 'function' || typeof runnerIt !== 'function') {
  const nodeTest = require('node:test');
  runnerDescribe = nodeTest.describe;
  runnerIt = nodeTest.it;
}

const devicePath = path.join(__dirname, '../../drivers/wall_curtain_switch/device.js');

function loadWallCurtainProto() {
  const src = fs.readFileSync(devicePath, 'utf8');
  assert.ok(src.includes('calibrationTime'), 'wall_curtain_switch/device.js must handle calibrationTime');
  assert.ok(src.includes('calibrationMode'), 'wall_curtain_switch/device.js must handle calibrationMode');
  assert.ok(src.includes('motorReversal'), 'wall_curtain_switch/device.js must handle motorReversal');

  // Instantiate class via lightweight mock of parent modules
  const Module = require('module');
  const origLoad = Module._load;
  const mockTimers = [];
  class FakeBase {
    constructor() {
      this._settings = { movetime: 30, reverse: false, calibration_mode: false, invert_position: false };
      this._caps = new Set(['windowcoverings_set', 'windowcoverings_state']);
      this._logs = [];
      this._removedCaps = [];
    }
    log(...args) { this._logs.push(args.join(' ')); }
    getSetting(k) { return this._settings[k]; }
    async setSettings(obj) { Object.assign(this._settings, obj); }
    hasCapability(c) { return this._caps.has(c); }
    async addCapability(c) { this._caps.add(c); }
    async removeCapability(c) { this._removedCaps.push(c); }
    async onSettings() {}
  }

  delete require.cache[require.resolve(devicePath)];
  Module._load = function (request) {
    if (request.endsWith('TuyaZigbeeDevice')) {return FakeBase;}
    if (request.endsWith('PhysicalButtonMixin') || request.endsWith('VirtualButtonMixin')) {return (Base) => Base;}
    if (request.endsWith('LazyDeviceClass')) {
      return { lazyDeviceClass: (mod, factory) => { mod.exports = factory(); } };
    }
    if (request.endsWith('safe-timers')) {
      return { safeSetTimeout: (_ctx, fn, ms) => { if (ms === 1500) { mockTimers.push({ fn, ms }); return 1; } return setTimeout(fn, ms); }, safeClearTimeout: (_ctx, t) => clearTimeout(t) };
    }
    if (request.endsWith('CoverIdleSettle')) {
      return { trackCover: () => {} };
    }
    return origLoad.apply(this, arguments);
  };
  try {
    const Cls = require(devicePath);
    return { Cls, mockTimers };
  } finally {
    Module._load = origLoad;
  }
}

runnerDescribe('P3705: TS130F wall_curtain_switch onSettings (movetime, calibration_mode, reverse, has_state)', () => {
  runnerIt('writes calibrationTime = Math.round(movetime * 10) for integer and decimal movetime', async () => {
    const { Cls } = loadWallCurtainProto();
    const writes = [];
    const dev = new Cls();
    dev.zclNode = {
      endpoints: {
        1: {
          clusters: {
            windowCovering: {
              writeAttributes: async (attrs) => { writes.push(attrs); },
            },
          },
        },
      },
    };

    await dev.onSettings({ oldSettings: { movetime: 30 }, newSettings: { movetime: 18.3 }, changedKeys: ['movetime'] });
    assert.deepStrictEqual(writes, [{ calibrationTime: 183 }]);
  });

  runnerIt('falls back to numeric 0xF003 when named attr fails, and never throws when firmware rejects both', async () => {
    const { Cls } = loadWallCurtainProto();
    const writes = [];
    const dev = new Cls();
    dev.zclNode = {
      endpoints: {
        1: {
          clusters: {
            windowCovering: {
              writeAttributes: async (attrs) => {
                writes.push(attrs);
                if ('calibrationTime' in attrs) {throw new Error('Invalid attribute name');}
                throw new Error('READ_ONLY');
              },
            },
          },
        },
      },
    };

    await dev.onSettings({ oldSettings: { movetime: 30 }, newSettings: { movetime: 25 }, changedKeys: ['movetime'] });
    // P3718: direct rejection now retries inside calibration mode
    // (Start -> calibrationTime -> End) before giving up.
    assert.deepStrictEqual(writes, [
      { calibrationTime: 250 },
      { 0xF003: 250 },
      { calibrationMode: 'Start' },
      { calibrationMode: 0 },
      { 0xF001: 0 },
      { calibrationTime: 250 },
      { 0xF003: 250 },
      { calibrationMode: 'End' },
      { calibrationMode: 1 },
      { 0xF001: 1 },
    ]);
  });

  runnerIt('writes calibrationMode Start/End and reads back calibrationTime when calibration ends', async () => {
    const { Cls, mockTimers } = loadWallCurtainProto();
    const writes = [];
    const dev = new Cls();
    dev.zclNode = {
      endpoints: {
        1: {
          clusters: {
            windowCovering: {
              writeAttributes: async (attrs) => { writes.push(attrs); },
              readAttributes: async () => ({ calibrationTime: 215, motorReversal: 'On' }),
            },
          },
        },
      },
    };

    await dev.onSettings({ oldSettings: { calibration_mode: false }, newSettings: { calibration_mode: true }, changedKeys: ['calibration_mode'] });
    await dev.onSettings({ oldSettings: { calibration_mode: true }, newSettings: { calibration_mode: false }, changedKeys: ['calibration_mode'] });
    assert.deepStrictEqual(writes, [{ calibrationMode: 'Start' }, { calibrationMode: 'End' }]);
    // P3718 adds a separate settings deadline timer; check the calibration read-back timer.
    const calibrationTimers = mockTimers.filter((t) => t.ms === 1500);
    assert.strictEqual(calibrationTimers.length, 1);
    await calibrationTimers[0].fn();
    // wait microtasks
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(dev._settings.movetime, 21.5);
    assert.strictEqual(dev._settings.reverse, true);
  });

  runnerIt('writes motorReversal and adds windowcoverings_state via has_state without ever removing it', async () => {
    const { Cls } = loadWallCurtainProto();
    const writes = [];
    const dev = new Cls();
    dev.zclNode = {
      endpoints: {
        1: {
          clusters: {
            windowCovering: {
              writeAttributes: async (attrs) => { writes.push(attrs); },
            },
          },
        },
      },
    };

    await dev.onSettings({ oldSettings: { reverse: false }, newSettings: { reverse: true }, changedKeys: ['reverse'] });
    assert.deepStrictEqual(writes, [{ motorReversal: 'On' }]);

    await dev.onSettings({ oldSettings: { has_state: true }, newSettings: { has_state: false }, changedKeys: ['has_state'] });
    assert.strictEqual(dev.hasCapability('windowcoverings_state'), true);
    assert.deepStrictEqual(dev._removedCaps, []);

    const absent = new Cls();
    absent._caps.delete('windowcoverings_state');
    await absent._configureStateCapability(false);
    assert.strictEqual(absent.hasCapability('windowcoverings_state'), false);
    await absent.onSettings({ oldSettings: { has_state: true }, newSettings: { has_state: false }, changedKeys: ['has_state'] });
    assert.strictEqual(absent.hasCapability('windowcoverings_state'), false);

    await absent.onSettings({ oldSettings: { has_state: false }, newSettings: { has_state: true }, changedKeys: ['has_state'] });
    assert.strictEqual(absent.hasCapability('windowcoverings_state'), true);
    await dev.onSettings({ oldSettings: { has_state: false }, newSettings: { has_state: true }, changedKeys: ['has_state'] });
    assert.strictEqual(dev.hasCapability('windowcoverings_state'), true);
    assert.deepStrictEqual(dev._removedCaps, []);
    assert.deepStrictEqual(absent._removedCaps, []);
  });
});
