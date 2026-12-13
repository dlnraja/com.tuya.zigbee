'use strict';
// P3567 (issue #559, _TZ3210_w0qqde0g TS011F, Haozee HT-SP-ZB-01 per zhc tuya.ts whitelabel): user diag 2026-12-12 on
// 9.0.1693 - voltage right, energy counter rising (+0.07 kWh in 12 min) but W and A stayed 0, and the 5-min
// SmartEnergy audit logged all four caps "silent" because ZCL writes never reached it.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');
const { EventEmitter } = require('events');

const { ZclScaleAuthority, ENERGY_MIN_WINDOW_MS, ENERGY_AVG_FRESH_MS } = require(path.join(__dirname, '..', '..', 'lib', 'energy', 'ZclScaleAuthority.js'));
const DIRECT = { power: 1, voltage: 1, current: 1000, energy: 100 };

function rig({ onoff = true } = {}) {
  const values = { onoff };
  const store = {};
  const reported = [];
  const clock = { t: 1000 };
  const elec = new EventEmitter();
  const meter = new EventEmitter();
  const auth = new ZclScaleAuthority(null, () => clock.t);
  const dev = {
    zclEnergyDivisors: DIRECT,
    smartEnergy: { _markReported: (c) => reported.push(c) },
    hasCapability: () => true,
    getCapabilityValue: (c) => values[c],
    setStoreValue: async (k, v) => { store[k] = v; },
    log: () => {},
    async safeSetCapabilityValue(c, v) { values[c] = auth.correct(c, v); return true; },
  };
  auth.device = dev;
  auth.attach({ endpoints: { 1: { clusters: { electricalMeasurement: elec, metering: meter } } } });
  return { values, store, reported, clock, elec, meter, dev, auth };
}

describe('P3567 #559 w0qqde0g: measured marking + energy-derived fallback for 0 W / 0 A', () => {
  it('real reports are marked measured for SmartEnergy audit and the estimator', () => {
    const r = rig();
    r.elec.emit('attr.rmsVoltage', 231);
    r.elec.emit('attr.activePower', 120);
    assert.deepStrictEqual(r.reported.sort(), ['measure_power', 'measure_voltage']);
    assert.ok(r.dev._energyRealCaps.has('measure_power'));
    assert.strictEqual(r.store.telemetry_measure_power_origin, 'measured');
    assert.strictEqual(r.values.measure_power, 120);
  });

  it('0 W / 0 A while the energy counter rises -> energy-derived average (diag replay 3203 -> 3210 in 12 min)', async () => {
    const r = rig();
    r.elec.emit('attr.rmsVoltage', 230);
    r.meter.emit('attr.currentSummationDelivered', 3203);
    r.clock.t += 12 * 60 * 1000;
    r.meter.emit('attr.currentSummationDelivered', 3210);
    // 0.07 kWh over 12 min = 350 W
    assert.strictEqual(r.auth.energyAverageW(), 350);
    r.elec.emit('attr.activePower', 0);
    r.elec.emit('attr.rmsCurrent', 0);
    assert.strictEqual(r.values.measure_power, 350);
    assert.strictEqual(r.values.measure_current, Math.round((350 / 230) * 1000) / 1000);
    // a 0 written by any other writer (poll / estimator) is corrected too
    await r.dev.safeSetCapabilityValue('measure_power', 0);
    assert.strictEqual(r.values.measure_power, 350);
    // the substituted value is never stamped measured
    assert.ok(!r.reported.includes('measure_power'));
  });

  it('a real 0 is kept when the plug is off, the counter is flat, or the average is stale', async () => {
    const off = rig({ onoff: false });
    off.meter.emit('attr.currentSummationDelivered', 3203);
    off.clock.t += ENERGY_MIN_WINDOW_MS;
    off.meter.emit('attr.currentSummationDelivered', 3210);
    off.elec.emit('attr.activePower', 0);
    assert.strictEqual(off.values.measure_power, 0);

    const flat = rig();
    flat.meter.emit('attr.currentSummationDelivered', 3203);
    flat.clock.t += ENERGY_MIN_WINDOW_MS;
    flat.meter.emit('attr.currentSummationDelivered', 3203);
    flat.elec.emit('attr.activePower', 0);
    assert.strictEqual(flat.values.measure_power, 0);

    const stale = rig();
    stale.meter.emit('attr.currentSummationDelivered', 3203);
    stale.clock.t += ENERGY_MIN_WINDOW_MS;
    stale.meter.emit('attr.currentSummationDelivered', 3210);
    stale.clock.t += ENERGY_AVG_FRESH_MS + 1;
    stale.elec.emit('attr.activePower', 0);
    assert.strictEqual(stale.values.measure_power, 0);
  });

  it('no average before a 10-min window and a counter reset re-anchors', () => {
    const r = rig();
    r.meter.emit('attr.currentSummationDelivered', 3203);
    r.clock.t += 2 * 60 * 1000;
    r.meter.emit('attr.currentSummationDelivered', 3205);
    assert.strictEqual(r.auth.energyAverageW(), null);
    r.meter.emit('attr.currentSummationDelivered', 10);
    r.clock.t += ENERGY_MIN_WINDOW_MS;
    // re-anchored on 0.1 kWh: flat window, no negative or huge jump from the old anchor
    assert.strictEqual(r.auth.noteEnergy(0.1), 0);
    assert.strictEqual(r.auth.energyAverageW(), null);
  });

  it('plug_energy_monitor still attaches the authority for the exact couple', () => {
    const src = require('fs').readFileSync(path.join(__dirname, '..', '..', 'drivers', 'plug_energy_monitor', 'device.js'), 'utf8');
    assert.ok(/_TZ3210_w0qqde0g/.test(src) && /ZclScaleAuthority/.test(src));
  });
});
