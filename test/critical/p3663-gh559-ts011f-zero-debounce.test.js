'use strict';
// P3663 (issue #559, _TZ3210_w0qqde0g / TS011F, plug_energy_monitor):
// Under a steady ~2000 W load the plug intermittently sends isolated 0 A / 0 W reports.
// Hold transient zeroes for ZERO_CONFIRM_MS (11 s) after >= 2 consecutive non-zero samples,
// prefer fresh measured current in zeroSubstitute(), and suppress external 0 writes during hold.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');
const { EventEmitter } = require('events');

const {
  ZclScaleAuthority,
  ENERGY_MIN_WINDOW_MS,
  ZERO_CONFIRM_MS,
  ZERO_HOLD_MAX_MS,
  STEADY_MIN_SAMPLES,
} = require(path.join(__dirname, '..', '..', 'lib', 'energy', 'ZclScaleAuthority.js'));

const DIRECT = { power: 1, voltage: 1, current: 1000, energy: 100 };

function rig({ onoff = true } = {}) {
  const values = { onoff };
  const store = {};
  const clock = { t: 100000 };
  const elec = new EventEmitter();
  const meter = new EventEmitter();
  const auth = new ZclScaleAuthority(null, () => clock.t);
  const dev = {
    zclEnergyDivisors: DIRECT,
    smartEnergy: { _markReported: () => {} },
    hasCapability: () => true,
    getCapabilityValue: (c) => values[c],
    setStoreValue: async (k, v) => { store[k] = v; },
    log: () => {},
    async safeSetCapabilityValue(c, v) { values[c] = auth.correct(c, v); return true; },
  };
  auth.device = dev;
  auth.attach({ endpoints: { 1: { clusters: { electricalMeasurement: elec, metering: meter } } } });
  return { values, store, clock, elec, meter, dev, auth };
}

describe('P3663 #559 TS011F ZclScaleAuthority zero-debounce', () => {
  it('isolated 0 A spike under steady 8.30 A load is held (never drops to 0.76 A energy avg or 0 W)', () => {
    assert.strictEqual(ZERO_CONFIRM_MS, 11000);
    assert.strictEqual(ZERO_HOLD_MAX_MS, 15 * 60 * 1000);
    assert.strictEqual(STEADY_MIN_SAMPLES, 2);

    const r = rig();
    r.elec.emit('attr.rmsVoltage', 230);
    // Low energy-derived average (~175 W -> ~0.76 A)
    r.meter.emit('attr.currentSummationDelivered', 1000);
    r.clock.t += ENERGY_MIN_WINDOW_MS;
    r.meter.emit('attr.currentSummationDelivered', 1003); // 0.03 kWh / 10 min = 180 W (~0.78 A)
    r.elec.emit('attr.rmsCurrent', 8300);
    r.clock.t += 2000;
    r.elec.emit('attr.rmsCurrent', 8300);
    r.elec.emit('attr.activePower', 0);
    assert.strictEqual(r.values.measure_current, 8.3);
    assert.strictEqual(r.values.measure_power, 1909);

    // Transient 0 A spike
    r.clock.t += 2000;
    r.elec.emit('attr.rmsCurrent', 0);
    assert.strictEqual(r.values.measure_current, 8.3);
    assert.strictEqual(r.values.measure_power, 1909);
  });

  it('isolated 0 W spike under steady 2000 W real power is held during < 11 s', () => {
    const r = rig();
    r.elec.emit('attr.rmsVoltage', 230);
    r.elec.emit('attr.activePower', 2000);
    r.clock.t += 2000;
    r.elec.emit('attr.activePower', 2010);
    r.clock.t += 5000;
    r.elec.emit('attr.activePower', 0);
    assert.strictEqual(r.values.measure_power, 2010);
  });

  it('sustained 0 A for >= ZERO_CONFIRM_MS (11 s) is accepted and transitions measure_power to 0 W', () => {
    const r = rig();
    r.elec.emit('attr.rmsVoltage', 230);
    r.elec.emit('attr.rmsCurrent', 5000);
    r.clock.t += 2000;
    r.elec.emit('attr.rmsCurrent', 5000);
    r.elec.emit('attr.activePower', 0);
    assert.strictEqual(r.values.measure_power, 1150);

    // First 0 A starts debounce window
    r.clock.t += 1000;
    r.elec.emit('attr.rmsCurrent', 0);
    assert.strictEqual(r.values.measure_current, 5);
    assert.strictEqual(r.values.measure_power, 1150);

    // Still inside 11 s window -> held
    r.clock.t += ZERO_CONFIRM_MS - 1;
    r.elec.emit('attr.rmsCurrent', 0);
    assert.strictEqual(r.values.measure_current, 5);

    // At >= 11 s -> accepted as real 0
    r.clock.t += 1;
    r.elec.emit('attr.rmsCurrent', 0);
    assert.strictEqual(r.values.measure_current, 0);
    assert.strictEqual(r.values.measure_power, 0);
  });

  it('turning plug OFF immediately accepts 0 A / 0 W and clears hold', () => {
    const r = rig();
    r.elec.emit('attr.rmsVoltage', 230);
    r.elec.emit('attr.rmsCurrent', 4000);
    r.clock.t += 1000;
    r.elec.emit('attr.rmsCurrent', 4000);
    r.elec.emit('attr.activePower', 920);
    r.clock.t += 1000;
    r.elec.emit('attr.activePower', 920);

    r.values.onoff = false;
    r.auth.noteOnOff(false);
    r.elec.emit('attr.rmsCurrent', 0);
    r.elec.emit('attr.activePower', 0);
    assert.strictEqual(r.values.measure_current, 0);
    assert.strictEqual(r.values.measure_power, 0);
  });

  it('15-minute safety cap releases hold cleanly when non-zero sample is stale', () => {
    const r = rig();
    r.elec.emit('attr.rmsVoltage', 230);
    r.elec.emit('attr.activePower', 1500);
    r.clock.t += 1000;
    r.elec.emit('attr.activePower', 1500);
    r.clock.t += ZERO_HOLD_MAX_MS + 1;
    r.elec.emit('attr.activePower', 0);
    assert.strictEqual(r.values.measure_power, 0);
  });

  it('zeroSubstitute prefers fresh measured current over energy average, falls back when stale', () => {
    const r = rig();
    r.elec.emit('attr.rmsVoltage', 230);
    r.meter.emit('attr.currentSummationDelivered', 3203);
    r.clock.t += ENERGY_MIN_WINDOW_MS;
    r.meter.emit('attr.currentSummationDelivered', 3210); // 420 W (~1.826 A)
    r.elec.emit('attr.rmsCurrent', 8300);
    assert.strictEqual(r.auth.zeroSubstitute('measure_current'), 8.3);

    // Once current is stale (> 120s), fall back to energy-derived average
    r.clock.t += 121 * 1000;
    assert.strictEqual(r.auth.zeroSubstitute('measure_current'), Math.round((420 / 230) * 1000) / 1000);
  });

  it('correct() suppresses external 0 A / 0 W writes during an active steady-load hold', () => {
    const r = rig();
    r.elec.emit('attr.rmsCurrent', 7500);
    r.clock.t += 1000;
    r.elec.emit('attr.rmsCurrent', 7500);
    r.elec.emit('attr.activePower', 1725);
    r.clock.t += 1000;
    r.elec.emit('attr.activePower', 1725);

    assert.strictEqual(r.auth.correct('measure_current', 0), 7.5);
    assert.strictEqual(r.auth.correct('measure_power', 0), 1725);
  });
});
