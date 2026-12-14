'use strict';
// P3603 stable-v5 port (GH#773, TS0501B 1-channel LED dimmer _TZ3210_f8dqbuze / _TZ3210_4zinq6io, user interview EP1
// 0/3/4/5/6/8/768/4096/61184 + EP242 GP proxy).
// 1. Publish survival: the reported-couples replay showed _TZ3210_f8dqbuze|TS0501B listed in
//    led_controller_dimmable but DROPPED by the prepare-publish compaction -> sacred-keep pin + ledger.
// 2. _TZ3210_4zinq6io|TS0501B was in no TS0501B driver. Sources: ZHA zhaquirks/tuya/ts0501bs.py
//    DimmableLedController (exact couple, same signature), Blakadder Tuya_TS0501B, zhc tuya.ts
//    zigbeeModel TS0501B (tuyaLight = ZCL onOff + levelControl).
// 3. Dim TX: Tuya DP2 was tried first and an inert EF00 accepts it without error, so ZCL levelControl
//    never ran. ZCL first for non-TS0601 models; Tuya DP stays the fallback.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const COUPLES = ['_TZ3210_f8dqbuze', '_TZ3210_4zinq6io'];

function fakeLed(modelId, { level = true, tuya = true } = {}) {
  const Dev = require('../../drivers/led_controller_dimmable/device');
  const d = Object.create(Dev.prototype);
  const calls = [];
  const listeners = {};
  d.log = () => {}; d.error = () => {};
  d.registerCapabilityListener = (c, fn) => { listeners[c] = fn; };
  d._ledModelId = modelId;
  d._onOffCluster = { setOn: async () => { calls.push('setOn'); }, setOff: async () => { calls.push('setOff'); } };
  d._levelCluster = level ? {
    moveToLevelWithOnOff: async (a) => { calls.push(['zcl', a.level]); },
    moveToLevel: async (a) => { calls.push(['zclMove', a.level]); },
  } : null;
  d._tuyaCluster = tuya ? {} : null;
  d._sendTuyaDP = async (dp, v) => { calls.push(['dp', dp, v]); };
  d._registerCapabilityListeners();
  return { d, calls, listeners };
}

describe('P3603 GH#773 TS0501B LED dimmer couples + ZCL-first dim', () => {
  it('both couples are listed in led_controller_dimmable (compose and app.json) with TS0501B', () => {
    const compose = readJson('drivers/led_controller_dimmable/driver.compose.json');
    const app = readJson('app.json').drivers.find((x) => x.id === 'led_controller_dimmable');
    for (const z of [compose.zigbee, app.zigbee]) {
      assert.ok(z.productId.includes('TS0501B'));
      for (const m of COUPLES) { assert.ok(z.manufacturerName.includes(m), m); }
    }
  });

  it('no other driver claims the TS0501B couples (no mfr x pid collision)', () => {
    const app = readJson('app.json');
    for (const m of COUPLES) {
      const lc = m.toLowerCase();
      const owners = app.drivers.filter((x) => x.zigbee && [].concat(x.zigbee.productId || []).includes('TS0501B')
        && [].concat(x.zigbee.manufacturerName || []).map(String).map((v) => v.toLowerCase()).includes(lc)).map((x) => x.id);
      assert.deepStrictEqual(owners, ['led_controller_dimmable'], m);
    }
  });

  it('couples are pinned so the publish compaction keeps them, and are in the reported-couples ledger', () => {
    const pins = readJson('config/architecture/publish-sacred-keep-couples.json').couples;
    const led = readJson('data/leads/reported-couples.json').couples;
    for (const m of COUPLES) {
      assert.ok(pins.some((c) => c.mfr === m && c.pid === 'TS0501B' && c.driverId === 'led_controller_dimmable'), m);
      assert.ok(led.some((c) => c.mfr === m && c.pid === 'TS0501B'), m);
    }
  });

  it('TS0501B dims through ZCL levelControl first and sends no Tuya DP when ZCL succeeds', async () => {
    const { calls, listeners } = fakeLed('TS0501B');
    await listeners.dim(0.5);
    assert.deepStrictEqual(calls[0], ['zcl', 127]);
    assert.ok(!calls.some((c) => Array.isArray(c) && c[0] === 'dp'));
  });

  it('TS0501B falls back to Tuya DP2 when every ZCL strategy fails', async () => {
    const { d, calls, listeners } = fakeLed('TS0501B');
    d._levelCluster = { moveToLevelWithOnOff: async () => { throw new Error('UNSUP'); }, moveToLevel: async () => { throw new Error('UNSUP'); }, writeAttributes: async () => { throw new Error('RO'); } };
    d._onOffCluster = { setOn: async () => { throw new Error('UNSUP'); } };
    await listeners.dim(0.5);
    assert.deepStrictEqual(calls[0], ['dp', 2, 500]);
  });

  it('TS0601_led (pure DP) keeps Tuya DP first; no levelControl -> Tuya DP', async () => {
    const a = fakeLed('TS0601_LED');
    await a.listeners.dim(0.5);
    assert.deepStrictEqual(a.calls[0], ['dp', 2, 500]);
    const b = fakeLed('TS0501B', { level: false });
    await b.listeners.dim(0.5);
    assert.deepStrictEqual(b.calls[0], ['dp', 2, 500]);
  });
});
