'use strict';
// WHY(P3464 / t1102u): compensate missing capabilities with CALCULATED values from real
// reports only. Dew point (Magnus, Alduchov & Eskridge 1996) needs a measured temperature
// AND a measured humidity on the same device; presence duration is computed from real
// presence edges of the exact HOBEIAN + ZG-204ZK couple. Every derived value is stamped
// origin=calculated (DataProvenance) and never feeds another calculation. Nothing is
// fabricated when an input is missing (TS020C has no thermometer -> no dew point).
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const Derived = require('../../lib/telemetry/DerivedTelemetry');
const DeviceTelemetryEstimator = require('../../lib/utils/DeviceTelemetryEstimator');

function fakeDevice({ driverId = 'climate_sensor', caps = ['measure_temperature', 'measure_humidity'], setting, couple } = {}) {
  const values = {};
  const store = {};
  const options = {};
  const capSet = new Set(caps);
  const timers = new Set();
  const d = {
    driver: { id: driverId },
    homey: {
      settings: { get: (k) => k === Derived.SETTING_KEY ? setting : undefined },
      setInterval: (fn, ms) => { const t = { fn, ms, unref() {} }; timers.add(t); return t; },
      clearInterval: (t) => { timers.delete(t); },
      flow: { getDeviceTriggerCard: () => null },
    },
    log() {}, error() {},
    getSetting: () => undefined,
    hasCapability: (c) => capSet.has(c),
    addCapability: async (c) => { capSet.add(c); },
    getCapabilityValue: (c) => values[c],
    getCapabilityOptions: (c) => options[c] || {},
    setCapabilityOptions: async (c, o) => { options[c] = o; },
    getStoreValue: (k) => store[k],
    setStoreValue: async (k, v) => { store[k] = v; },
    getClass: () => 'sensor',
    async safeSetCapabilityValue(cap, value, meta) {
      if (!capSet.has(cap)) {return false;}
      values[cap] = value;
      await DeviceTelemetryEstimator.record(this, cap, value, meta && typeof meta === 'object' ? meta : {});
      return true;
    },
  };
  if (couple !== undefined) {d._isExactZg204ZkCouple = () => couple;}
  // Only the 60 s presence tick (the estimator keeps its own 15 min refresh interval).
  const ticks = () => [...timers].filter((t) => t.ms === 60000);
  return { d, values, store, options, capSet, timers, ticks };
}

describe('P3464 derived telemetry (calculated, never fabricated)', () => {
  it('Magnus dew point matches reference values and rejects invalid inputs', () => {
    assert.strictEqual(Derived.dewPoint(20, 50), 9.3);
    assert.strictEqual(Derived.dewPoint(25, 100), 25);
    assert.strictEqual(Derived.dewPoint(0, 80), -3.0);
    assert.strictEqual(Derived.dewPoint(20, 0), null);
    assert.strictEqual(Derived.dewPoint(20, 120), null);
    assert.strictEqual(Derived.dewPoint(NaN, 50), null);
  });

  it('adds a calculated dew point once a real temperature and a real humidity arrive', async () => {
    const { d, values, store, options, capSet } = fakeDevice({ setting: true });
    await d.safeSetCapabilityValue('measure_temperature', 20);
    assert.strictEqual(capSet.has(Derived.DEW_CAP), false, 'one input is not enough');
    await d.safeSetCapabilityValue('measure_humidity', 50);
    assert.strictEqual(capSet.has(Derived.DEW_CAP), true);
    assert.strictEqual(values[Derived.DEW_CAP], 9.3);
    assert.strictEqual(store[`telemetry_${Derived.DEW_CAP}_origin`], 'calculated');
    const title = (options[Derived.DEW_CAP] && options[Derived.DEW_CAP].title) || {};
    assert.ok(/Dew point/.test(title.en || ''), 'dew point title');
    assert.ok(/calculated/.test(title.en || ''), 'tile says calculated, not a sensor reading');
  });

  it('never derives from an estimated input', async () => {
    const { d, capSet } = fakeDevice({ setting: true });
    await d.safeSetCapabilityValue('measure_temperature', 20);
    await d.safeSetCapabilityValue('measure_humidity', 50, { origin: 'estimated' });
    assert.strictEqual(capSet.has(Derived.DEW_CAP), false);
  });

  it('does nothing on a motion sensor without temperature (TS020C) or a soil sensor', async () => {
    const pir = fakeDevice({ driverId: 'pir_sensor_2', caps: ['alarm_motion', 'measure_luminance', 'measure_battery'], setting: true });
    await pir.d.safeSetCapabilityValue('measure_luminance', 120);
    assert.strictEqual(pir.capSet.has(Derived.DEW_CAP), false);
    assert.strictEqual(pir.capSet.has('measure_temperature'), false, 'no temperature invented');
    const soil = fakeDevice({ driverId: 'soil_sensor', setting: true });
    await soil.d.safeSetCapabilityValue('measure_temperature', 18);
    await soil.d.safeSetCapabilityValue('measure_humidity', 40);
    assert.strictEqual(soil.capSet.has(Derived.DEW_CAP), false);
  });

  it('honours the app setting when it is switched off', async () => {
    const { d, capSet } = fakeDevice({ setting: false });
    await d.safeSetCapabilityValue('measure_temperature', 20);
    await d.safeSetCapabilityValue('measure_humidity', 50);
    assert.strictEqual(capSet.has(Derived.DEW_CAP), false);
  });

  it('ZG-204ZK: presence duration is calculated from real presence edges, one timer only while present', async () => {
    const r = fakeDevice({ driverId: 'presence_sensor_radar', caps: ['alarm_motion', 'alarm_human', 'measure_battery'], setting: true, couple: true });
    await r.d.safeSetCapabilityValue('alarm_human', true);
    assert.strictEqual(r.capSet.has(Derived.DURATION_CAP), true);
    assert.strictEqual(r.values[Derived.DURATION_CAP], 0);
    assert.strictEqual(r.store[`telemetry_${Derived.DURATION_CAP}_origin`], 'calculated');
    assert.strictEqual(r.ticks().length, 1);
    r.d.__p3464Presence.since -= 5 * 60000;
    for (const t of r.ticks()) {t.fn();}
    await new Promise((res) => setImmediate(res));
    assert.strictEqual(r.values[Derived.DURATION_CAP], 5);
    await r.d.safeSetCapabilityValue('alarm_human', false);
    assert.strictEqual(r.values[Derived.DURATION_CAP], 0);
    assert.strictEqual(r.ticks().length, 0, 'timer cleared when presence ends');
  });

  it('presence duration is not added on another radar couple', async () => {
    const r = fakeDevice({ driverId: 'presence_sensor_radar', caps: ['alarm_motion', 'alarm_human'], setting: true, couple: false });
    await r.d.safeSetCapabilityValue('alarm_human', true);
    assert.strictEqual(r.capSet.has(Derived.DURATION_CAP), false);
    assert.strictEqual(r.ticks().length, 0);
  });

  it('destroy() clears the presence timer', async () => {
    const r = fakeDevice({ driverId: 'presence_sensor_radar', caps: ['alarm_human'], setting: true, couple: true });
    await r.d.safeSetCapabilityValue('alarm_human', true);
    assert.strictEqual(r.ticks().length, 1);
    r.d.__deviceTelemetryEstimator.destroy();
    assert.strictEqual(r.ticks().length, 0);
  });

  it('derived capabilities bypass the 5 s anti-flood window (a dropped clear would freeze the tile)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'tuya', 'TuyaZigbeeDevice.js'), 'utf8');
    assert.ok(/'measure_presence_duration': 1\b/.test(src), 'presence duration window');
    assert.ok(/'measure_temperature\.dew_point': 1\b/.test(src), 'dew point window');
  });

  it('settings page exposes the derived_estimates toggle', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', '..', 'settings', 'index.html'), 'utf8');
    assert.ok(html.includes("setToggle('derived_estimates'"), 'toggle present');
    assert.ok(/Homey\.get\('derived_estimates'/.test(html), 'toggle loaded');
  });
});
