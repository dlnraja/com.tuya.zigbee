'use strict';
// P3574 (issue #559, _TZ3210_w0qqde0g TS011F, Haozee HT-SP-ZB-01): after the 9.0.1694 update the user saw
// 22.8 V again and still 0 W / 0 A. Production zclEnergyDivisors kept voltage /10 for this couple while the
// P3400/P3567 tests used a plain-volt divisor, so the authority rejected every real rmsVoltage report
// (228 / 10 = 22.8 < 50 V) and never cached it. Sources: deCONZ tuya/_TZ3000_TS011F_smart_plug.json lists
// _TZ3210_w0qqde0g with state/voltage "Item.val = Attr.val"; Hubitat kkossev Tuya Zigbee Metering Plug
// getVoltageDiv() = 1 for ZCL TS011F; zhc tuya.ts TS011F_electrical_measurement uses the device divisor.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const ROOT = path.join(__dirname, '..', '..');
const { ZclScaleAuthority } = require(path.join(ROOT, 'lib', 'energy', 'ZclScaleAuthority.js'));
const BASE_SRC = fs.readFileSync(path.join(ROOT, 'lib', 'devices', 'UnifiedPlugBase.js'), 'utf8');
const DEV_SRC = fs.readFileSync(path.join(ROOT, 'drivers', 'plug_energy_monitor', 'device.js'), 'utf8');

function divisorsGetter() {
  const UnifiedPlugBase = require(path.join(ROOT, 'lib', 'devices', 'UnifiedPlugBase.js'));
  const d = Object.getOwnPropertyDescriptor(UnifiedPlugBase.prototype, 'zclEnergyDivisors');
  return d && d.get;
}

function fakeDevice(settings, helperMfr) {
  return {
    getSetting: (k) => settings[k],
    getManufacturerName: () => helperMfr || '',
  };
}

describe('P3574 #559 w0qqde0g: plain-volt divisor + late authority attach', () => {
  it('zclEnergyDivisors gives voltage /1 and power /1 for _TZ3210_w0qqde0g, /10 kept for other plugs', () => {
    const get = divisorsGetter();
    assert.ok(typeof get === 'function', 'zclEnergyDivisors getter present');
    const w = get.call(fakeDevice({ zb_manufacturer_name: '_TZ3210_w0qqde0g' }));
    assert.strictEqual(w.voltage, 1);
    assert.strictEqual(w.power, 1);
    assert.strictEqual(w.current, 1000);
    assert.strictEqual(w.energy, 100);
    const other = get.call(fakeDevice({ zb_manufacturer_name: '_TZ3000_abcdefgh' }));
    assert.strictEqual(other.voltage, 10);
    assert.strictEqual(other.power, 10);
  });

  it('empty zb_manufacturer_name falls back to the identity helper', () => {
    const get = divisorsGetter();
    const w = get.call(fakeDevice({}, '_TZ3210_w0qqde0g'));
    assert.strictEqual(w.voltage, 1);
    assert.strictEqual(w.power, 1);
  });

  it('replay: raw rmsVoltage 228 is cached and written as 228 V; a later /10 writer cannot show 22.8 V', () => {
    const get = divisorsGetter();
    const divisors = get.call(fakeDevice({ zb_manufacturer_name: '_TZ3210_w0qqde0g' }));
    const values = {};
    const clock = { t: 1000 };
    const elec = new EventEmitter();
    const auth = new ZclScaleAuthority(null, () => clock.t);
    const dev = {
      zclEnergyDivisors: divisors,
      hasCapability: () => true,
      getCapabilityValue: (c) => values[c],
      setStoreValue: async () => {},
      log: () => {},
      async safeSetCapabilityValue(c, v) { values[c] = auth.correct(c, v); return true; },
    };
    auth.device = dev;
    auth.attach({ endpoints: { 1: { clusters: { electricalMeasurement: elec } } } });
    // legacy hardcoded /10 writer registered after the authority
    elec.on('attr.rmsVoltage', (v) => dev.safeSetCapabilityValue('measure_voltage', v / 10));
    elec.emit('attr.rmsVoltage', 228);
    assert.strictEqual(values.measure_voltage, 228);
    assert.ok(auth.last.measure_voltage, 'voltage cached by the authority');
    clock.t += 10 * 60 * 1000;
    dev.safeSetCapabilityValue('measure_voltage', 22.8); // poll path out of window
    assert.strictEqual(values.measure_voltage, 228);
  });

  it('device.js attaches the authority late on the first energy write and in onNodeInit via the helper', () => {
    assert.match(DEV_SRC, /_p3574LazyAuthority\(capability\)\s*\{/);
    assert.match(DEV_SRC, /if \(!this\._zclAuthority\) \{ this\._p3574LazyAuthority\(capability\); \}/);
    assert.match(DEV_SRC, /authMfr = this\.getManufacturerName\(\)/);
    assert.match(BASE_SRC, /voltage: \(isDirectVolt \? 1 : 10\) \/ voltageScale/);
  });
});
