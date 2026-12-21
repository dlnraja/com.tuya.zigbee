'use strict';
// P3661 (forum #2351 / #2352, diag 7075adf4, _TZ3210_zdrhqmo0 / TS0502B under dimmable_recessed_led):
// 1) changeDimLevel() fell through returning undefined on dim-only lights, RGB-only lights, and RGBW lights before first light_mode report.
// 2) changeOnOff() / changeDimLevel() did not call markAppCommand(1, ...), allowing PhysicalButtonMixin to misclassify app commands as physical presses.
// 3) readColorControlAttributes() did not guard missing 0x0300 cluster.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const Module = require('module');
const path = require('path');

// On case-insensitive filesystems (Windows), require('./util') in lib/TuyaZigBeeLightDevice.js
// resolves to lib/Util.js instead of lib/util/index.js. Shim only when calculateLevelControlTransitionTime is missing.
const lightPath = path.join(__dirname, '..', '..', 'lib', 'TuyaZigBeeLightDevice.js');
const utilIndexPath = path.join(__dirname, '..', '..', 'lib', 'util', 'index.js');
const origLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  const loaded = origLoad.apply(this, arguments);
  if (request === './util' && parent && parent.filename === lightPath && (!loaded || typeof loaded.calculateLevelControlTransitionTime !== 'function')) {
    return origLoad.call(this, utilIndexPath, parent, isMain);
  }
  return loaded;
};
const TuyaZigBeeLightDevice = require(lightPath);
Module._load = origLoad;
const { CLUSTER } = require('zigbee-clusters');

function makeLight({
  caps = { onoff: true, dim: 0.5 },
  levelCluster = null,
  onOffCluster = null,
  colorCluster = null,
  hasLevel = true,
  hasColor = false,
  ef00 = null,
} = {}) {
  const calls = [];
  const capSet = [];
  const marked = [];
  const lc = levelCluster || {
    moveToLevel: async (cmd) => { calls.push(['moveToLevel', cmd]); return { ok: 'moveToLevel' }; },
    moveToLevelWithOnOff: async (cmd) => { calls.push(['moveToLevelWithOnOff', cmd]); return { ok: 'moveToLevelWithOnOff' }; },
    readAttributes: async () => ({ currentLevel: 127 }),
  };
  const oo = onOffCluster || {
    setOn: async () => { calls.push(['setOn']); return { ok: 'on' }; },
    setOff: async () => { calls.push(['setOff']); return { ok: 'off' }; },
  };
  const cc = colorCluster || {
    readAttributes: async () => { calls.push(['colorRead']); return {}; },
  };

  const dev = Object.create(TuyaZigBeeLightDevice.prototype);
  dev.log = () => {};
  dev.debug = () => {};
  dev.error = () => {};
  dev.hasCapability = (c) => Object.prototype.hasOwnProperty.call(caps, c);
  dev.getCapabilityValue = (c) => caps[c];
  dev.setCapabilityValue = async (c, v) => { caps[c] = v; capSet.push([c, v]); };
  dev.markAppCommand = (gang, val) => { marked.push([gang, val]); };
  dev.getClusterEndpoint = (cluster) => {
    if (cluster === CLUSTER.LEVEL_CONTROL) { return hasLevel ? 1 : null; }
    if (cluster === CLUSTER.COLOR_CONTROL) { return hasColor ? 1 : null; }
    if (cluster === CLUSTER.ON_OFF) { return 1; }
    return null;
  };
  dev.tuyaEF00Manager = ef00;
  dev.zclNode = {
    endpoints: {
      1: {
        clusters: {
          levelControl: lc,
          onOff: oo,
          colorControl: cc,
        },
      },
    },
  };
  return { dev, caps, calls, capSet, marked };
}

describe('P3661 TuyaZigBeeLightDevice changeDimLevel fallback, markAppCommand & 0x0300 guard', () => {
  it('dim-only light (no light_mode / light_temperature) calls levelControl.moveToLevel and returns result', async () => {
    const r = makeLight({ caps: { onoff: true, dim: 0.2 } });
    const res = await r.dev.changeDimLevel(0.5);
    assert.deepStrictEqual(res, { ok: 'moveToLevel' });
    assert.strictEqual(r.calls.length, 1);
    assert.strictEqual(r.calls[0][0], 'moveToLevel');
    assert.strictEqual(r.calls[0][1].level, 127);
  });

  it('changeDimLevel(0) calls changeOnOff(false) and sets onoff false', async () => {
    const r = makeLight({ caps: { onoff: true, dim: 0.5 } });
    const res = await r.dev.changeDimLevel(0);
    assert.deepStrictEqual(res, { ok: 'off' });
    assert.strictEqual(r.calls[0][0], 'setOff');
    assert.strictEqual(r.caps.onoff, false);
  });

  it('dimming up while onoff === false prefers moveToLevelWithOnOff and updates onoff true', async () => {
    const r = makeLight({ caps: { onoff: false, dim: 0.1 } });
    const res = await r.dev.changeDimLevel(0.6);
    assert.deepStrictEqual(res, { ok: 'moveToLevelWithOnOff' });
    assert.strictEqual(r.calls[0][0], 'moveToLevelWithOnOff');
    assert.strictEqual(r.caps.onoff, true);
  });

  it('reciprocal fallback: moveToLevel rejection retries moveToLevelWithOnOff and vice versa', async () => {
    const calls1 = [];
    const r1 = makeLight({
      caps: { onoff: true, dim: 0.5 },
      levelCluster: {
        moveToLevel: async () => { calls1.push('moveToLevel'); throw new Error('unsupported'); },
        moveToLevelWithOnOff: async (cmd) => { calls1.push('moveToLevelWithOnOff'); return cmd; },
      },
    });
    const res1 = await r1.dev.changeDimLevel(0.5);
    assert.deepStrictEqual(calls1, ['moveToLevel', 'moveToLevelWithOnOff']);
    assert.strictEqual(res1.level, 127);

    const calls2 = [];
    const r2 = makeLight({
      caps: { onoff: false, dim: 0.5 },
      levelCluster: {
        moveToLevelWithOnOff: async () => { calls2.push('moveToLevelWithOnOff'); throw new Error('unsupported'); },
        moveToLevel: async (cmd) => { calls2.push('moveToLevel'); return cmd; },
      },
    });
    const res2 = await r2.dev.changeDimLevel(0.5);
    assert.deepStrictEqual(calls2, ['moveToLevelWithOnOff', 'moveToLevel']);
    assert.strictEqual(res2.level, 127);
    assert.strictEqual(r2.caps.onoff, true);
  });

  it('RGBW light with light_mode === null falls through to fallback and dims via levelControl', async () => {
    const r = makeLight({
      caps: { onoff: true, dim: 0.4, light_mode: null, light_temperature: 0.5, light_hue: 0.2, light_saturation: 0.8 },
    });
    const res = await r.dev.changeDimLevel(0.75);
    assert.deepStrictEqual(res, { ok: 'moveToLevel' });
    assert.strictEqual(r.calls[0][0], 'moveToLevel');
    assert.strictEqual(r.calls[0][1].level, Math.round(0.75 * 254));
  });

  it('0xEF00-only fallback sends DP2 value when levelControl cluster is absent', async () => {
    const sent = [];
    const r = makeLight({
      caps: { onoff: false, dim: 0.2 },
      hasLevel: false,
      ef00: { sendDP: async (dp, val, type) => { sent.push([dp, val, type]); return { ok: 'dp' }; } },
    });
    const res = await r.dev.changeDimLevel(0.5);
    assert.deepStrictEqual(res, { ok: 'dp' });
    assert.deepStrictEqual(sent, [[2, 500, 'value']]);
    assert.strictEqual(r.caps.onoff, true);
  });

  it('changeOnOff and changeDimLevel both call markAppCommand(1, ...)', async () => {
    const r = makeLight({ caps: { onoff: true, dim: 0.5 } });
    await r.dev.changeOnOff(true);
    await r.dev.changeOnOff(false);
    await r.dev.changeDimLevel(0.4);
    await r.dev.changeDimLevel(0);
    assert.deepStrictEqual(r.marked, [[1, true], [1, false], [1, true], [1, false], [1, false]]);
  });

  it('readColorControlAttributes skips read when 0x0300 colorControl cluster is missing', async () => {
    const r = makeLight({ caps: { onoff: true, dim: 0.5 }, hasColor: false });
    const res = await r.dev.readColorControlAttributes();
    assert.strictEqual(res, undefined);
    assert.strictEqual(r.calls.length, 0);
  });
});
