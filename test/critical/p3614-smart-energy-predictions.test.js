'use strict';
// P3614: Energy measurement, forecasting, self-calibration & predictive health upgrades
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const PredictiveHealthEngine = require(path.join(ROOT, 'lib', 'features', 'PredictiveHealthEngine'));
const EnergyHistoryStore = require(path.join(ROOT, 'lib', 'features', 'EnergyHistoryStore'));
const LocalSmartEnergyLearner = require(path.join(ROOT, 'lib', 'telemetry', 'LocalSmartEnergyLearner'));
const PowerSelfCalibration = require(path.join(ROOT, 'lib', 'energy', 'PowerSelfCalibration'));

function makeHomeyStub() {
  return {
    log: () => {},
    setInterval: (fn, ms) => setInterval(fn, ms),
    getEnergyHistory: async () => ({}),
    setEnergyHistory: async () => {},
  };
}

function makeDevice(caps = {}, store = {}, settings = {}) {
  const s = { ...store };
  const c = { ...caps };
  const set = { ...settings };
  return {
    getCapabilityValue: (k) => c[k],
    getStoreValue: (k) => (s[k] === undefined ? null : s[k]),
    setStoreValue: async (k, v) => { s[k] = v; },
    getSetting: (k) => set[k],
    _store: s,
  };
}

describe('P3614 PredictiveHealthEngine intelligence & forecasting', () => {
  it('computes daysRemaining and attaches alerts to real deviceId in analyzeDevice()', () => {
    const engine = new PredictiveHealthEngine(makeHomeyStub());
    const id = 'dev-sensor-1';
    const baseTs = Date.now() - (5 * 24 * 3600000);
    const dev = { history: [], metadata: {} };
    engine._deviceMetrics.set(id, dev);
    // Drain 1% per 24h -> at 10%, expect 10 days remaining, critical battery + poor signal alerts
    dev.history.push(
      { timestamp: baseTs, batteryPercent: 14, rssi: -88, errorCount: 1, temperature: 21 },
      { timestamp: baseTs + 24 * 3600000, batteryPercent: 13, rssi: -89, errorCount: 1, temperature: 21.1 },
      { timestamp: baseTs + 48 * 3600000, batteryPercent: 12, rssi: -90, errorCount: 1, temperature: 21.0 },
      { timestamp: baseTs + 72 * 3600000, batteryPercent: 11, rssi: -91, errorCount: 1, temperature: 21.2 },
      { timestamp: baseTs + 96 * 3600000, batteryPercent: 10, rssi: -92, errorCount: 1, temperature: 21.1 },
    );

    const analysis = engine.analyzeDevice(id);
    assert.strictEqual(analysis.battery.daysRemaining, 10);
    assert.ok(analysis.alerts.some((a) => a.type === 'battery_critical'), 'Expected battery_critical alert on deviceId');
    assert.ok(analysis.alerts.some((a) => a.type === 'signal_poor'), 'Expected signal_poor alert on deviceId');
    assert.strictEqual(analysis.reliability.uptime, 100);
    engine.destroy();
  });

  it('resets battery regression after battery replacement jump and handles zero-time span safely', () => {
    const engine = new PredictiveHealthEngine(makeHomeyStub());
    const id = 'dev-batt-swap';
    const h0 = Date.now() - (5 * 24 * 3600000);
    engine._deviceMetrics.set(id, {
      history: [
        { timestamp: h0, batteryPercent: 20 },
        { timestamp: h0 + 24 * 3600000, batteryPercent: 15 },
        // Battery swapped to 100% then slowly draining 2% per 24h
        { timestamp: h0 + 48 * 3600000, batteryPercent: 100 },
        { timestamp: h0 + 72 * 3600000, batteryPercent: 98 },
        { timestamp: h0 + 96 * 3600000, batteryPercent: 96 },
      ],
      metadata: {},
    });
    const days = engine.predictBatteryLife(id);
    assert.strictEqual(days, 48);

    engine._deviceMetrics.set('zero-span', {
      history: [
        { timestamp: h0, batteryPercent: 80 },
        { timestamp: h0, batteryPercent: 79 },
        { timestamp: h0, batteryPercent: 78 },
      ],
      metadata: {},
    });
    assert.strictEqual(engine.predictBatteryLife('zero-span'), null);
    engine.destroy();
  });

  it('clamps reliability uptime to [0,100] and detects leave-last-out outliers across metrics', () => {
    const engine = new PredictiveHealthEngine(makeHomeyStub());
    const id = 'dev-anomaly';
    const baseTs = Date.now() - 60000;
    engine._deviceMetrics.set(id, {
      history: [
        { timestamp: baseTs + 1000, temperature: 20.0, powerW: 50, errorCount: 100 },
        { timestamp: baseTs + 2000, temperature: 20.1, powerW: 51, errorCount: 100 },
        { timestamp: baseTs + 3000, temperature: 19.9, powerW: 49, errorCount: 100 },
        { timestamp: baseTs + 4000, temperature: 20.0, powerW: 50, errorCount: 101 },
        { timestamp: baseTs + 5000, temperature: 20.0, powerW: 1500, errorCount: 101 },
      ],
      metadata: {},
    });
    const analysis = engine.analyzeDevice(id);
    assert.ok(analysis.reliability.uptime >= 0 && analysis.reliability.uptime <= 100);
    assert.strictEqual(analysis.reliability.errorRate, 20);
    assert.ok(analysis.anomalies.some((a) => a.capability === 'powerW'), JSON.stringify(analysis.anomalies));
    engine.destroy();
  });
});

describe('P3614 EnergyHistoryStore bucket average & predictEnergy forecasting', () => {
  it('computes exact arithmetic mean inside 5-min bucket and ignores invalid readings', () => {
    const store = new EnergyHistoryStore(makeHomeyStub(), { bucketSizeMs: 300000 });
    const ts = Math.floor(Date.now() / 300000) * 300000;
    store.recordReading('plug-1', 100, ts + 1000);
    store.recordReading('plug-1', 100, ts + 2000);
    store.recordReading('plug-1', 100, ts + 3000);
    store.recordReading('plug-1', 200, ts + 4000);
    store.recordReading('plug-1', -50, ts + 5000);
    store.recordReading('plug-1', Number.NaN, ts + 6000);

    const recent = store.getRecent('plug-1', 10);
    assert.strictEqual(recent.length, 1);
    assert.strictEqual(recent[0].powerW, 125);
    assert.strictEqual(recent[0].samples, 4);
    store.destroy();
  });

  it('forecasts rising energy demand with recency weighting and confidence', () => {
    const store = new EnergyHistoryStore(makeHomeyStub(), { bucketSizeMs: 300000 });
    const baseTs = Date.now() - (10 * 300000);
    const powers = [10, 10, 10, 10, 50, 50, 50, 50];
    for (let i = 0; i < powers.length; i++) {
      store.recordReading('plug-trend', powers[i], baseTs + (i * 300000));
    }
    const forecast = store.predictEnergy('plug-trend', 24);
    assert.strictEqual(forecast.trend, 'rising');
    assert.ok(forecast.avgPowerW > 30 && forecast.avgPowerW < 45, `Unexpected avgPowerW=${forecast.avgPowerW}`);
    assert.ok(forecast.predictedKwh > 0.7 && forecast.predictedKwh < 1.1);
    assert.strictEqual(forecast.horizonHours, 24);
    assert.strictEqual(forecast.samples, 8);
    assert.ok(forecast.confidence > 0.3 && forecast.confidence <= 1);
    store.destroy();
  });
});

describe('P3614 LocalSmartEnergyLearner & PowerSelfCalibration precision', () => {
  it('ignores null/empty/boolean settings, supports zero-spec learned plugs & period forecast', async () => {
    const dev = makeDevice(
      { dim: 0.5 },
      {},
      { power_dim_gamma: null, dim_power_gamma: '' }
    );
    const learner = new LocalSmartEnergyLearner(dev);
    // Cold dim^1.75 preserved (not coerced to 0 by null/'' setting)
    assert.ok(learner.estimateSmartPowerW({ isOn: true, specW: 10 }) < 4);

    // Plug (resolveSpecWatts('plug') === 0) uses learned EMA directly instead of shrinking toward 0
    for (let i = 0; i < 4; i++) {
      await learner.observeMeasuredPower(120, { isOn: true });
    }
    const plugDev = makeDevice({}, dev._store, {});
    const plugLearner = new LocalSmartEnergyLearner(plugDev);
    const est = plugLearner.estimateSmartPowerW({ isOn: true, driverClass: 'plug' });
    assert.strictEqual(est, 120);

    // Standby-aware period forecast (24h @ 50% duty -> (120 * 0.5 + 0.5 * 0.5) * 24 / 1000 = 1.446 kWh)
    const day = plugLearner.predictPeriodKwh({ hours: 24, powerW: 120, standbyW: 0.5, onRatio: 0.5 });
    assert.strictEqual(day.avgPowerW, 60.25);
    assert.strictEqual(day.kwh, 1.446);
  });

  it('dampens both upward spikes and downward 0 W dropouts on trusted high-load buckets', () => {
    const cal = new PowerSelfCalibration();
    for (let i = 0; i < 3; i++) {
      cal.learn({ on: true, dim: 1, watts: 200 });
    }
    assert.strictEqual(cal.estimate({ on: true, dim: 1 }), 200);
    // Single 0 W dropout glitch on 200 W bucket -> dampened to 190 W (ALPHA/4 = 0.05) instead of 160 W (ALPHA = 0.2)
    cal.learn({ on: true, dim: 1, watts: 0 });
    assert.strictEqual(cal.estimate({ on: true, dim: 1 }), 190);
  });
});