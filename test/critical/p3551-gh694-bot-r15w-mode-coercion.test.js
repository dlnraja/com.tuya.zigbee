'use strict';
// P3551 (GH#694 residual): Beok BOT-R15W _TZE284_agcxaw3f has no auto/cool over Zigbee
// (zhc tuya.ts BOT-R15W: DP1 bool heat/off only), but Homey still offers auto/cool
// because thermostat_mode values are driver-level. P3512 already sent DP1=true for
// auto/cool; the displayed value stayed auto/cool while the device heated.
// Fix: the bot_r15w TX listener coerces the displayed value back to heat/off.
// Negative control: on unpatched code safeSetCapabilityValue is never called for
// auto/cool, so the coercion assertions below fail.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

function trv(mfr) {
  const Dev = require('../../drivers/device_radiator_valve/device');
  const d = Object.create(Dev.prototype);
  const sent = [];
  const coerced = [];
  const listeners = {};
  let modeValue = 'off';
  d.log = () => {}; d.error = () => {};
  d.homey = {}; // live-device guard: the coercion only runs with a Homey runtime
  d.getSetting = (k) => (k === 'zb_manufacturer_name' ? mfr : undefined);
  d.getStoreValue = () => undefined;
  d.setStoreValue = async () => {};
  d.getData = () => ({});
  d.hasCapability = (c) => ['target_temperature', 'thermostat_mode', 'button_child_lock', 'onoff'].includes(c);
  d.registerCapabilityListener = (c, fn) => { listeners[c] = fn; };
  d._sendTuyaDP = async (dp, value, type) => { sent.push([dp, value, type]); return true; };
  d.safeSetCapabilityValue = async (cap, value) => { coerced.push([cap, value]); if (cap === 'thermostat_mode') { modeValue = value; } };
  d.getCapabilityValue = (cap) => (cap === 'thermostat_mode' ? modeValue : undefined);
  return { d, sent, coerced, listeners, getMode: () => modeValue };
}

describe('P3551 GH#694 BOT-R15W mode coercion (no auto/cool over Zigbee)', () => {
  it('auto/cool TX heat on DP1 AND coerce the displayed value to heat', async () => {
    const { d, sent, coerced, listeners, getMode } = trv('_TZE284_agcxaw3f');
    d._setupTRVListeners();
    await listeners.thermostat_mode('auto');
    await listeners.thermostat_mode('cool');
    assert.deepStrictEqual(sent, [[1, true, 'bool'], [1, true, 'bool']]);
    assert.deepStrictEqual(coerced, [['thermostat_mode', 'heat'], ['thermostat_mode', 'heat']]);
    assert.strictEqual(getMode(), 'heat');
  });

  it('heat/off are real states: no coercion', async () => {
    const { d, sent, coerced, listeners } = trv('_TZE284_agcxaw3f');
    d._setupTRVListeners();
    await listeners.thermostat_mode('heat');
    await listeners.thermostat_mode('off');
    assert.deepStrictEqual(sent, [[1, true, 'bool'], [1, false, 'bool']]);
    assert.deepStrictEqual(coerced, []);
  });

  it('other profiles are untouched: TRV602Z auto stays auto (DP2 enum 4), no coercion', async () => {
    const { d, sent, coerced, listeners } = trv('_TZE204_ltwbm23f');
    d._setupTRVListeners();
    await listeners.thermostat_mode('auto');
    await listeners.thermostat_mode('cool');
    assert.deepStrictEqual(sent, [[2, 4, 'enum'], [2, 5, 'enum']]);
    assert.deepStrictEqual(coerced, []);
  });

  it('LCD lux variant carries the dedicated GH#674 icon (visual check: same LCD temp/humidity device + luminance)', () => {
    const icon = fs.readFileSync(path.join(ROOT, 'drivers/lcdtemphumidluxsensor/assets/icon.svg'), 'utf8');
    const ref = fs.readFileSync(path.join(ROOT, 'drivers/lcdtemphumidsensor/assets/icon.svg'), 'utf8');
    assert.strictEqual(icon, ref);
    assert.ok(icon.includes('GH#674'));
  });
});
